/**
 * profitCalc.js — Chuẩn hoá tính lợi nhuận từ 2027-01-01.
 *
 * Công thức lợi nhuận kinh tế mới (áp dụng cho đơn/phiếu phát sinh từ nay,
 * KHÔNG tính lại dữ liệu cũ):
 *
 *   profit = doanh thu phần tính tiền - giá vốn của TOÀN BỘ số lượng giao
 *          = price * paidQuantity - cost_price * deliveredQuantity
 *
 * Nhờ vậy chi phí bia thưởng / tặng kèm / đổi bù (đã giao nhưng không tính
 * tiền) được trừ vào lợi nhuận thay vì bị bỏ qua như trước đây
 * (trước: profit = (price - cost_price) * paidQuantity, dòng thưởng = 0).
 *
 * Quy ước số lượng cho dòng legacy (delivered_quantity = 0 mặc định):
 *   delivered = delivered_quantity > 0 ? delivered_quantity : quantity
 *   paid      = paid_quantity (đường ghi mới luôn set đủ paid/delivered)
 */

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function paidQuantityOf(item) {
  if (!item) return 0;
  if (item.paidQuantity != null) return Math.max(0, num(item.paidQuantity));
  if (item.paid_quantity != null) {
    // Mirror PAID_QUANTITY_SQL cho dòng DB legacy:
    // dòng có thưởng -> paid_quantity (có thể 0); dòng thường -> paid hoặc quantity.
    const hasReward = item.reward_source != null || num(item.reward_quantity) > 0 ||
      item.isRewardRow || item.isRewardOnly;
    if (hasReward) return Math.max(0, num(item.paid_quantity));
    return Math.max(0, num(item.paid_quantity) || num(item.quantity));
  }
  return Math.max(0, num(item.quantity));
}

function deliveredQuantityOf(item) {
  if (!item) return 0;
  const delivered = item.deliveredQuantity != null ? item.deliveredQuantity : item.delivered_quantity;
  if (delivered != null && num(delivered) > 0) return num(delivered);
  return Math.max(0, num(item.quantity));
}

function costPriceOf(item) {
  if (!item) return 0;
  if (item.cost_price != null) return num(item.cost_price);
  if (item.costPrice != null) return num(item.costPrice);
  return 0;
}

function computeLineProfit(item) {
  const price = num(item && item.price);
  const paidQty = paidQuantityOf(item);
  const deliveredQty = deliveredQuantityOf(item);
  return price * paidQty - costPriceOf(item) * deliveredQty;
}

function computeLineRevenue(item) {
  return num(item && item.price) * paidQuantityOf(item);
}

function computeTotals(items) {
  let total = 0;
  let profit = 0;
  for (const item of items || []) {
    total += computeLineRevenue(item);
    profit += computeLineProfit(item);
  }
  return { total, profit };
}

/**
 * Tìm các dòng bán dưới giá vốn (chỉ dòng tính tiền) để cảnh báo —
 * trước đây hệ thống lặng lẽ ghi nhận lợi nhuận âm.
 */
function findBelowCostItems(items) {
  const out = [];
  for (const item of items || []) {
    const price = num(item.price);
    const cost = costPriceOf(item);
    const paidQty = paidQuantityOf(item);
    if (price > 0 && paidQty > 0 && cost > 0 && price < cost) {
      out.push({
        productId: item.productId != null ? item.productId : item.product_id,
        productName: item.productName || item.product_name || '',
        price,
        cost_price: cost,
        paidQuantity: paidQty,
      });
    }
  }
  return out;
}

/**
 * SQL fragment (alias `si`) cho số lượng giao thực tế của một dòng sale_items.
 * Legacy (delivered_quantity = 0) → fallback về quantity.
 */
const DELIVERED_QUANTITY_SQL =
  'CASE WHEN COALESCE(si.delivered_quantity, 0) > 0 THEN si.delivered_quantity ELSE si.quantity END';

function computeWeightedAvgCost(currentStock, currentCost, qty, unitPrice) {
  const stock = num(currentStock);
  const cost = num(currentCost);
  const q = num(qty);
  const price = num(unitPrice);
  if (q <= 0) return cost;
  if (stock <= 0 || cost <= 0) return price;
  return (stock * cost + q * price) / (stock + q);
}

module.exports = {
  num,
  computeWeightedAvgCost,
  paidQuantityOf,
  deliveredQuantityOf,
  costPriceOf,
  computeLineProfit,
  computeLineRevenue,
  computeTotals,
  findBelowCostItems,
  DELIVERED_QUANTITY_SQL,
};
