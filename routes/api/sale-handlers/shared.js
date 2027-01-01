'use strict';
const { PAID_QUANTITY_SQL } = require('../../../src/services/rewardDeduction');
const db = require('../../../database');
const logger = require('../../../src/utils/logger');
const { syncKegInventory } = require('../products');
const { DebtService, PromotionService } = require('../../../src/services');
const { updateCustomerKegBalance } = require('../payments');
const { deleteSaleRestoringInventory } = require('../../../src/services/saleDelete');
const socketServer = require('../../../src/socket/socketServer');
const PushService = require('../../../src/services/PushService');
const DebtOnCreateService = require('../../../src/services/debt/DebtOnCreateService');
const AuditService = require('../../../src/services/AuditService');
const KegBalanceService = require('../../../src/services/KegBalanceService');
const RegionService = require('../../../src/services/RegionService');
const PreOrderSQL = require('../../../src/services/PreOrderSQL');
const RewardEngine = require('../../../src/services/RewardEngine');
const { quoteImmediateGifts, applyExtraGifts } = require('../../../src/services/immediateGift');
const deferredGift = require('../../../src/services/deferredProductGift');
const profitCalc = require('../../../src/services/profitCalc');

// ========== HELPER: Resolve product by id (numeric) or slug ==========
function deferredGiftsFor(customerId, saleId) {
  if (!customerId) return [];
  const earning = deferredGift.previousEarningMonth();
  const start = new Date(earning.year, earning.month - 1, 1);
  const end = new Date(earning.year, earning.month, 0, 23, 59, 59, 999);
  if (!PromotionService._isMonthInPromotionPeriod(start, end)) return [];
  const customer = db.prepare('SELECT promotion_enabled, new_shop_enabled, reward_enabled FROM customers WHERE id = ?').get(customerId);
  return deferredGift.quoteDeferredProductGifts(db, {
    customer,
    earningYear: earning.year,
    earningMonth: earning.month,
    measures: deferredGift.loadEarningMeasures(db, customerId, earning.year, earning.month),
    claimedProgramIds: deferredGift.claimedProgramIds(db, customerId, earning.month, earning.year, saleId),
    isCreationMonth: PromotionService.determinePromotionProgram(customerId, earning.year, earning.month) === 'NEW_CUSTOMER',
  });
}

function recordDeferredFor(customerId, saleId) {
  if (!customerId || !saleId) return;
  const gifts = deferredGiftsFor(customerId, saleId);
  const earning = deferredGift.previousEarningMonth();
  deferredGift.recordDeferredClaims(db, customerId, earning.month, earning.year, saleId, gifts.map((gift) => gift.programId));
}

function mergeImmediateGifts(items, customerId, orderDate, saleId) {
  const customer = customerId
    ? db.prepare('SELECT promotion_enabled, new_shop_enabled, reward_enabled FROM customers WHERE id = ?').get(customerId)
    : { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };
  const gifts = quoteImmediateGifts(db, { customer, orderDate: orderDate || db.getBusinessDateStr(), items });
  const withDeferred = deferredGift.applyDeferredGifts(applyExtraGifts(items, gifts), deferredGiftsFor(customerId, saleId));
  return withDeferred.map((item) => {
    if (!item.isRewardRow) return item;
    const product = item.productId ? db.prepare('SELECT * FROM products WHERE id = ?').get(item.productId) : null;
    return {
      ...item,
      productSlug: product ? (product.slug || '') : '',
      productName: product ? product.name : '',
      cost_price: product ? (product.cost_price || 0) : 0,
      // Lợi nhuận kinh tế: dòng thưởng riêng không thu tiền → profit = -cost*delivered.
      profit: profitCalc.computeLineProfit({
        price: 0,
        cost_price: product ? (product.cost_price || 0) : 0,
        paidQuantity: 0,
        deliveredQuantity: Number(item.deliveredQuantity) || Number(item.rewardQuantity) || 0,
        quantity: Number(item.quantity) || 0,
      }),
      type: product ? (product.type || 'box') : 'box',
      isRewardOnly: true,
    };
  });
}

function resolveProduct(query) {
  if (!query) return null;
  const numId = parseInt(query);
  if (!isNaN(numId) && numId > 0) {
    return db.prepare('SELECT * FROM products WHERE id = ?').get(numId);
  }
  return db.prepare('SELECT * FROM products WHERE slug = ?').get(String(query));
}

// ========== HELPER: Build priceMap for a customer (productId → price) ==========
// Returns { [productId]: price, [productSlug]: price }
function buildPriceMapForCustomer(customerId, productIds) {
  if (!customerId || !productIds || productIds.length === 0) return { byId: {}, bySlug: {} };
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT pr.product_id, pr.product_slug, pr.price
    FROM prices pr
    WHERE pr.customer_id = ? AND pr.product_id IN (${placeholders})
  `).all(customerId, ...productIds);
  const byId = {};
  const bySlug = {};
  rows.forEach(r => {
    if (r.product_id) byId[r.product_id] = r.price;
    if (r.product_slug) bySlug[r.product_slug] = r.price;
  });
  return { byId, bySlug };
}

// ========== HELPER: Get effective price ==========
// Priority: 1. customer priceMap by id → 2. customer priceMap by slug → 3. product.sell_price
function getEffectivePrice(product, priceMap) {
  // 1. Customer price by numeric product ID
  if (priceMap.byId[product.id] !== undefined) {
    return priceMap.byId[product.id];
  }
  // 2. Customer price by product slug
  if (product.slug && priceMap.bySlug[product.slug] !== undefined) {
    return priceMap.bySlug[product.slug];
  }
  // 3. Fallback to product's base retail price
  const basePrice = product.sell_price || product.price || 0;
  return basePrice;
}

// Helper function to validate sale input

/**
 * Đẩy thông báo "đơn giao mới" tới tài xế được Admin gán.
 * ─────────────────────────────────────────────────────────────────────────────
 * Gồm 2 kênh (fail-safe, không chặn luồng tạo đơn):
 *  1. Socket.IO `order:assigned` → tài xế đang mở app thấy ngay (toast + âm báo).
 *  2. Web Push           → tài xế đang khoá màn hình / đóng app vẫn nhận được.
 *
 * ⚠️ Payload KHÔNG chứa tổng tiền / lợi nhuận (tài xế không được thấy).
 *
 * @param {number} saleId
 * @param {string} driverUsername
 */
const PUSH_TIMEOUT_MS = 3000;

async function notifyAssignedDriver(saleId, driverUsername) {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
  if (!sale) return;

  // ⚠️ Đơn ĐẶT TRƯỚC chưa được đẩy vào giao hàng → KHÔNG báo tài xế.
  // Phiếu giao + thông báo chỉ được tạo khi PreOrderService release đơn
  // vào ngày giao (07:00 sáng).
  if (sale.preorder_status === 'SCHEDULED') {
    logger.info('[api/sales] skip notify — pre-order chưa tới ngày giao', {
      saleId,
      preorderDate: sale.preorder_date,
    });
    return;
  }

  const customer = sale.customer_id
    ? db
        .prepare('SELECT name, phone, address FROM customers WHERE id = ?')
        .get(sale.customer_id)
    : null;

  // Số lít cần giao (bỏ PET — PET không giao vỏ)
  const litersRow = db
    .prepare(
      `SELECT COALESCE(SUM(si.quantity), 0) AS liters
       FROM sale_items si
       LEFT JOIN products p ON p.id = si.product_id
       WHERE si.sale_id = ? AND (p.type IS NULL OR p.type != 'pet')`
    )
    .get(saleId);

  const payload = {
    saleId,
    customerName: customer?.name || null,
    customerAddress: customer?.address || null,
    customerPhone: customer?.phone || null,
    kegs: sale.deliver_kegs || 0,
    liters: litersRow?.liters || 0,
    date: sale.date,
    saleTime: sale.sale_time || null,
  };

  // 1. Tạo phiếu giao cho tài xế (nếu chưa có) → đơn xuất hiện ngay ở
  //    màn "Giao hàng" của tài xế với trạng thái "Chờ giao".
  //    ⚠️ Nếu không tạo được phiếu → KHÔNG báo (tài xế sẽ không thấy đơn).
  let ensured;
  try {
    const DeliveryService = require('../../../src/services/DeliveryService');
    ensured = DeliveryService.ensureRecord(saleId, driverUsername);
    if (!ensured || !ensured.success) {
      logger.error('[api/sales] ensureRecord failed — skip notify', {
        saleId,
        driverUsername,
        error: ensured?.error || 'Không tạo được phiếu giao',
        code: ensured?.code,
      });
      return;
    }
  } catch (deliveryErr) {
    logger.error('[api/sales] ensureRecord failed — skip notify', {
      saleId,
      driverUsername,
      error: deliveryErr.message,
    });
    return;
  }

  // 2. Realtime (socket) — chỉ tới tài xế được gán
  try {
    socketServer.emitOrderAssigned(driverUsername, payload);
  } catch (socketErr) {
    logger.error('[api/sales] emitOrderAssigned failed', {
      saleId,
      error: socketErr.message,
    });
  }

  // 3. Web Push — chỉ khi admin đã bật tính năng, có giới hạn thời gian
  //    để không làm chậm HTTP response của POST /api/sales.
  if (PushService.isEnabled()) {
    let timer = null;
    try {
      const pushCall = PushService.notifyNewOrder({ driverUsername, ...payload });
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Push timeout')), PUSH_TIMEOUT_MS);
      });
      await Promise.race([pushCall, timeout]);
    } catch (pushErr) {
      logger.error('[api/sales] PushService.notifyNewOrder failed', {
        saleId,
        driverUsername,
        error: pushErr.message,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

module.exports = {
  PAID_QUANTITY_SQL,
  db,
  logger,
  syncKegInventory,
  DebtService,
  PromotionService,
  updateCustomerKegBalance,
  deleteSaleRestoringInventory,
  socketServer,
  PushService,
  DebtOnCreateService,
  AuditService,
  KegBalanceService,
  RegionService,
  PreOrderSQL,
  RewardEngine,
  quoteImmediateGifts,
  applyExtraGifts,
  deferredGift,
  deferredGiftsFor,
  recordDeferredFor,
  mergeImmediateGifts,
  profitCalc,
  resolveProduct,
  buildPriceMapForCustomer,
  getEffectivePrice,
  notifyAssignedDriver
};
