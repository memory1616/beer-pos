/**
 * saleRewardNormalizer.js — B6.1-F
 *
 * Chuẩn hoá thưởng cho đơn hàng ĐỒNG BỘ TỪ OFFLINE.
 *
 * Nguyên tắc:
 *   - Server là SSOT. Client offline chỉ gửi dữ liệu thô (product_id, quantity,
 *     price, cost_price).
 *   - KHÔNG tự viết lại công thức thưởng: dùng `RewardEngine` (SSOT) giống
 *     `routes/api/sales.js` (block "KHA TRUOT BIA THUONG").
 *
 * Kết quả trả về đủ các cột cần ghi vào `sale_items`:
 *   paid_quantity, reward_quantity, reward_source, reward_month, reward_year,
 *   delivered_quantity.
 */

const db = require('../../database');
const RewardEngine = require('../services/RewardEngine');
const profitCalc = require('../services/profitCalc');

/**
 * @param {object} params
 * @param {number|null} params.customerId
 * @param {Array<object>} params.items  items thô từ client
 * @returns {{
 *   items: Array<object>,
 *   rewardApplied: boolean,
 *   total: number|null,
 *   profit: number|null,
 *   paidLiters: number,
 *   yellowLiters: number,
 *   blackLiters: number,
 *   entitlements: object
 * }}
 */
function normalizeSaleRewards({ customerId, items }) {
  const raw = items || [];
  const productStmt = db.prepare('SELECT id, name, slug, type, cost_price FROM products WHERE id = ?');

  const resolved = raw.map((it) => {
    const product = productStmt.get(it.product_id) || {};
    return {
      productId: it.product_id,
      productSlug: it.product_slug || product.slug || null,
      productName: product.name || '',
      type: product.type || '',
      quantity: Math.max(0, Number(it.quantity) || 0),
      price: Math.max(0, Number(it.price) || 0),
      // Server là SSOT giá vốn: dùng products.cost_price trong DB, bỏ qua cost_price/profit client.
      costPrice: Number(product.cost_price) || 0,
      profit: 0,
      paidQuantity: Math.max(0, Number(it.quantity) || 0),
      rewardQuantity: 0,
      deliveredQuantity: Math.max(0, Number(it.quantity) || 0),
      purchasedQuantity: Math.max(0, Number(it.quantity) || 0),
    };
  });

  // Không có khách → không có quyền lợi thưởng (giống online: chỉ áp khi customerId).
  const entitlements = customerId
    ? RewardEngine.resolveEntitlements(customerId)
    : { yellowReward: 0, blackReward: 0, totalReward: 0, month: null, year: null };
  const hasReward = Number(entitlements.totalReward) > 0;

  const outItems = [];
  let rewardApplied = false;

  if (hasReward) {
    const plan = RewardEngine.applyToOrderItems(
      resolved.map((it) => ({
        productId: it.productId,
        productName: it.productName,
        quantity: it.quantity,
        price: it.price,
        type: it.type,
      })),
      entitlements
    );

    const rewardExtraItems = [];
    let baseIdx = 0;
    plan.items.forEach((p) => {
      if (p.isRewardRow) { rewardExtraItems.push(p); return; }
      const it = resolved[baseIdx];
      baseIdx += 1;
      if (!it) return;
      it.paidQuantity = Number(p.paidQuantity) || 0;
      it.rewardQuantity = Number(p.rewardQuantity) || 0;
      it.deliveredQuantity = Number(p.deliveredQuantity) || 0;
      it.purchasedQuantity = Number(p.purchasedQuantity) || 0;
      it.profit = profitCalc.computeLineProfit({
        price: it.price, cost_price: it.costPrice,
        paidQuantity: it.paidQuantity, deliveredQuantity: it.deliveredQuantity, quantity: it.quantity,
      });
      if (it.rewardQuantity > 0) rewardApplied = true;
    });

    // Dòng thưởng riêng (khách không đặt loại bia đó nhưng có quyền lợi).
    rewardExtraItems.forEach((p) => {
      const product = p.beerType === 'black'
        ? require('../services/index').PromotionService._findRewardProduct('black')
        : require('../services/index').PromotionService._findRewardProduct('gold');
      if (!product) return;
      resolved.push({
        productId: product.id,
        productSlug: product.slug || '',
        productName: product.name,
        type: 'keg',
        quantity: 0,
        price: 0,
        costPrice: Number(product.cost_price) || 0,
        profit: profitCalc.computeLineProfit({
          price: 0, cost_price: Number(product.cost_price) || 0,
          paidQuantity: 0, deliveredQuantity: Number(p.deliveredQuantity) || 0, quantity: 0,
        }),
        paidQuantity: 0,
        rewardQuantity: Number(p.rewardQuantity) || 0,
        deliveredQuantity: Number(p.deliveredQuantity) || 0,
        purchasedQuantity: 0,
        isRewardOnly: true,
      });
      if ((Number(p.rewardQuantity) || 0) > 0) rewardApplied = true;
    });
  }

  // Tính lại profit từng dòng theo công thức kinh tế mới cho mọi đường
  // (kể cả không thưởng) — không bao giờ dùng profit client gửi lên.
  resolved.forEach((it) => {
    it.profit = profitCalc.computeLineProfit({
      price: it.price, cost_price: it.costPrice,
      paidQuantity: it.paidQuantity, deliveredQuantity: it.deliveredQuantity, quantity: it.quantity,
    });
  });

  const rewardSource = rewardApplied ? 'MONTHLY_BONUS' : null;
  const rewardMonth = rewardApplied ? (entitlements.month || null) : null;
  const rewardYear = rewardApplied ? (entitlements.year || null) : null;

  resolved.forEach((it) => {
    outItems.push({
      product_id: it.productId,
      product_slug: it.productSlug,
      quantity: it.quantity,
      price: it.price,
      cost_price: it.costPrice,
      profit: it.profit,
      paid_quantity: it.paidQuantity,
      reward_quantity: it.rewardQuantity,
      reward_source: rewardSource,
      reward_month: rewardMonth,
      reward_year: rewardYear,
      delivered_quantity: it.deliveredQuantity,
      type: it.type || '',
    });
  });

  // Sản lượng mua trong tháng = phần TÍNH TIỀN của dòng keg (giống online).
  let paidLiters = 0;
  let yellowLiters = 0;
  let blackLiters = 0;
  for (const it of resolved) {
    if (it.type !== 'keg') continue;
    const q = Number(it.purchasedQuantity) || 0;
    if (q <= 0) continue;
    paidLiters += q;
    if (RewardEngine.classifyBeer(it.productName) === 'black') blackLiters += q;
    else yellowLiters += q;
  }

  // Luôn tính lại total/profit phía server cho MỌI đơn có items (không tin client),
  // kể cả đơn không thưởng — đơn không có items giữ null để caller fallback dữ liệu cũ.
  let total = null;
  let profit = null;
  if (resolved.length > 0) {
    const totals = profitCalc.computeTotals(resolved.map((it) => ({
      price: it.price, cost_price: it.costPrice,
      paidQuantity: it.paidQuantity, deliveredQuantity: it.deliveredQuantity, quantity: it.quantity,
    })));
    total = totals.total;
    profit = totals.profit;
  }

  return {
    items: outItems,
    rewardApplied,
    total,
    profit,
    paidLiters,
    yellowLiters,
    blackLiters,
    entitlements,
  };
}

module.exports = { normalizeSaleRewards };
