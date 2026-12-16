const express = require('express');
const { PAID_QUANTITY_SQL } = require('../../src/services/rewardDeduction');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { syncKegInventory } = require('./products');
const { DebtService, PromotionService } = require('../../src/services');
const { updateCustomerKegBalance } = require('./payments');
const { deleteSaleRestoringInventory } = require('../../src/services/saleDelete');
const socketServer = require('../../src/socket/socketServer');
const PushService = require('../../src/services/PushService');
const DebtOnCreateService = require('../../src/services/debt/DebtOnCreateService');
const AuditService = require('../../src/services/AuditService');
const KegBalanceService = require('../../src/services/KegBalanceService');
const RegionService = require('../../src/services/RegionService');
const PreOrderSQL = require('../../src/services/PreOrderSQL');
const RewardEngine = require('../../src/services/RewardEngine');
const { quoteImmediateGifts, applyExtraGifts } = require('../../src/services/immediateGift');
const deferredGift = require('../../src/services/deferredProductGift');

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
      profit: 0,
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
  try {
    const DeliveryService = require('../../src/services/DeliveryService');
    DeliveryService.ensureRecord(saleId, driverUsername);
  } catch (deliveryErr) {
    logger.error('[api/sales] ensureRecord failed', {
      saleId,
      driverUsername,
      error: deliveryErr.message,
    });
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

  // 3. Web Push — chỉ khi admin đã bật tính năng
  try {
    if (PushService.isEnabled()) {
      await PushService.notifyNewOrder({ driverUsername, ...payload });
    }
  } catch (pushErr) {
    logger.error('[api/sales] PushService.notifyNewOrder failed', {
      saleId,
      driverUsername,
      error: pushErr.message,
    });
  }
}

// POST /api/sales - Tạo hóa đơn mới (với transaction)
router.post('/', async (req, res) => {
  const { customerId, items, deliverKegs = 0, returnKegs = 0, debt = false, staffId } = req.body;

  // ═══════════════════════════════════════════════════════════════════════
  // ĐẶT HÀNG TRƯỚC (PRE-ORDER)
  // ═══════════════════════════════════════════════════════════════════════
  // Admin có thể tạo đơn cho ngày giao mong muốn. Đơn đặt trước:
  //  - CHƯA ghi nhận doanh thu, CHƯA hiện cho tài xế.
  //  - Được hệ thống đẩy vào giao hàng lúc 07:00 sáng ngày giao.
  //
  // ⚠️ CHỈ ADMIN được đặt trước (tài xế chỉ giao đơn trong ngày).
  const requesterRole = req.user?.role || 'ADMIN';
  const rawPreorderDate = req.body?.preorderDate;
  const wantsPreorder = rawPreorderDate !== undefined && rawPreorderDate !== null && String(rawPreorderDate).trim() !== '';

  if (wantsPreorder && requesterRole !== 'ADMIN') {
    logger.warn('[api/sales] Non-admin tried to create pre-order', {
      requester: req.user?.username,
      role: requesterRole,
    });
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được tạo đơn đặt trước',
      code: 'PREORDER_FORBIDDEN',
    });
  }

  let preorderDate = null;
  let preorderSaleTime = null;
  if (wantsPreorder) {
    const PreOrderService = require('../../src/services/PreOrderService');
    const check = PreOrderService.validateScheduleDate(rawPreorderDate);
    if (!check.valid) {
      return res.status(400).json({
        error: check.error,
        code: 'INVALID_PREORDER_DATE',
      });
    }
    preorderDate = PreOrderService.normalizeScheduleDate(rawPreorderDate);
    // ⚠️ Đơn ĐẶT TRƯỚC: giờ bán = 00:00:00 ngày giao (chưa giao → chưa có
    // giờ thực tế). Giúp đơn đứng đầu danh sách giao hàng.
    preorderSaleTime = PreOrderService.getSaleTime(preorderDate);
  }

  // driverUsername: tài xế phụ trách đơn.
  //  - Driver Portal tự tạo đơn → forward từ routes/api/driverSale.js.
  //  - Admin gán đơn cho tài xế cụ thể qua UI (mới) → truyền driverUsername.
  // Gán NGAY LÚC INSERT → đơn atomic, không có khoảng trống thời gian mà
  // đơn chưa gán tài xế (gây lệch dữ liệu giữa trang "Bán hàng" và
  // trang "Giao hàng").
  //
  // ⚠️ Bảo mật: chỉ ADMIN mới được gán tài xế (tài xế tự gán đơn của mình).
  // Tài xế gán tài xế khác → 403.
  let driverUsername =
    typeof req.body?.driverUsername === 'string' && req.body.driverUsername.trim()
      ? req.body.driverUsername.trim()
      : null;

  // Admin/tài xế chỉ định tài xế TAY → đơn sẽ được đánh dấu 'MANUAL'.
  const explicitDriver = !!driverUsername;

  if (requesterRole !== 'ADMIN' && driverUsername && driverUsername !== req.user?.username) {
    logger.warn('[api/sales] Driver tried to assign another driver', {
      requester: req.user?.username,
      target: driverUsername,
    });
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được gán đơn cho tài xế khác',
      code: 'DRIVER_ASSIGN_FORBIDDEN',
    });
  }

  // Admin gán tài xế → validate tài xế có tồn tại & đang hoạt động
  if (requesterRole === 'ADMIN' && driverUsername) {
    const driverRow = db
      .prepare(
        `SELECT username FROM app_users
         WHERE username = ? AND role = 'DRIVER' AND active = 1`
      )
      .get(driverUsername);
    if (!driverRow) {
      return res.status(400).json({
        error: `Tài xế "${driverUsername}" không tồn tại hoặc đã bị khoá`,
        code: 'DRIVER_NOT_FOUND',
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // SNAPSHOT KHU VỰC + TỰ ĐỘNG ĐIỀU PHỐ
  // ═══════════════════════════════════════════════════════════════════════
  //  - Lấy regionId từ khách hàng.
  //  - Xác định tài xế phụ trách theo bảng phân công HIỆN HÀNH.
  //  - Lưu cả 3: region_id, region_name, region_driver_username.
  //  → Đổi phân công sau này KHÔNG làm thay đổi lịch sử đơn cũ.
  //
  // ⚠️ Tài xế chỉ được tạo đơn cho khách thuộc khu vực MÌNH phụ trách.
  const regionSnapshot = RegionService.resolveForCustomer(customerId);

  if (requesterRole !== 'ADMIN' && regionSnapshot.regionId) {
    const owns = RegionService.driverOwnsRegion(req.user?.username, regionSnapshot.regionId);
    if (!owns) {
      logger.warn('[api/sales] Driver tried to create order outside assigned region', {
        requester: req.user?.username,
        customerId,
        regionId: regionSnapshot.regionId,
      });
      return res.status(403).json({
        error: 'Khách hàng không thuộc khu vực bạn phụ trách',
        code: 'DRIVER_REGION_FORBIDDEN',
      });
    }
  }

  // ── TỰ ĐỘNG ĐIỀU PHỐ ───────────────────────────────────────────────────
  // Đơn KHÔNG cần Admin chọn tài xế: server tự gán tài xế đang phụ trách
  // khu vực của khách hàng. Ưu tiên:
  //   1. Tài xế được chỉ định tường minh trong body (Admin/tài xế chọn tay).
  //   2. Nếu không có → tự động lấy tài xế phụ trách khu vực của khách.
  //
  // Trường hợp không gán được:
  //   - Khách chưa có khu vực        → Admin cần phân công khu vực cho khách.
  //   - Khu vực chưa có tài xế        → đơn nằm hàng đợi "chờ điều phố" của Admin.
  let autoDispatch = null;
  if (!driverUsername) {
    autoDispatch = RegionService.autoDispatchForCustomer(customerId);
    if (autoDispatch.driverUsername) {
      driverUsername = autoDispatch.driverUsername;
      logger.info('[api/sales] auto-dispatch by region', {
        saleCustomerId: customerId,
        regionId: autoDispatch.regionId,
        regionName: autoDispatch.regionName,
        driverUsername,
        requesterRole,
      });
    } else if (autoDispatch.reason) {
      logger.info('[api/sales] auto-dispatch skipped', {
        saleCustomerId: customerId,
        reason: autoDispatch.reason,
        requesterRole,
      });
    }
  }

  // ========== STAFF DISCOUNT HELPER ==========
  function getStaffDiscountForProduct(sid, prodId, prodType) {
    if (!sid) return 0;
    // Ưu tiên: product_id cụ thể > product_type
    const productDiscount = db.prepare(`
      SELECT discount_percent FROM staff_product_discounts
      WHERE staff_id = ? AND product_id = ? AND active = 1
    `).get(sid, prodId);
    if (productDiscount) return productDiscount.discount_percent;

    const typeDiscount = db.prepare(`
      SELECT discount_percent FROM staff_type_discounts
      WHERE staff_id = ? AND product_type = ? AND active = 1
    `).get(sid, prodType || 'keg');
    return typeDiscount ? typeDiscount.discount_percent : 0;
  }

  // ========== PRE-VALIDATION ==========
  logger.info('[SALE POST] Body:', JSON.stringify(req.body, null, 2));
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Danh sách sản phẩm trống' });
  }
  for (let i = 0; i < items.length; i++) {
    if (!items[i].productId && !items[i].productSlug) {
      return res.status(400).json({ error: `Sản phẩm thứ ${i + 1}: Thiếu mã sản phẩm (productId hoặc productSlug)` });
    }
    if (!items[i].quantity || items[i].quantity <= 0) {
      return res.status(400).json({ error: `Sản phẩm thứ ${i + 1}: Số lượng phải lớn hơn 0` });
    }
  }

  logger.info('[SALE CREATE]', { customerId, itemsCount: items.length, items: items });

  // ═══════════════════════════════════════════════════════════════════════
  // CHẶN ĐƠN TRÙNG — 1 KHÁCH / 1 NGÀY GIAO = 1 ĐƠN
  // ═══════════════════════════════════════════════════════════════════════
  // Ngày giao của đơn MỚI:
  //   - Đơn đặt trước → `preorder_date` (ngày giao mong muốn).
  //   - Đơn thường      → `created_on` (ngày lập đơn, giờ VN).
  //
  // ⚠️ Nguyên nhân: trước đây KHÔNG có check nào → tài xế có thể tạo 2 đơn
  //    cho cùng 1 khách trong cùng 1 ngày (đã xảy ra 28/11: đơn đặt trước
  //    bị xoá nhầm rồi tạo lại đơn thường cho cùng khách) → giao 2 lần cho
  //    1 khách, số liệu vỏ/lít sai.
  //
  // Vượt khoá: Admin/tài xế truyền `force: true` (ghi log audit).
  const DuplicateSaleCheck = require('../../src/services/DuplicateSaleCheck');
  const duplicateDeliveryDate = preorderDate || db.getVietnamDateStr();
  const duplicateCheck = DuplicateSaleCheck.checkDuplicateSale({
    customerId,
    deliveryDate: duplicateDeliveryDate,
    force: req.body?.force === true,
    actor: req.user?.username || null,
  });
  if (duplicateCheck.duplicate) {
    logger.warn('[api/sales] duplicate sale blocked', {
      requester: req.user?.username,
      customerId,
      deliveryDate: duplicateDeliveryDate,
      existingSaleId: duplicateCheck.sale?.id,
      existingPreorderStatus: duplicateCheck.sale?.preorder_status,
    });
    return res.status(409).json({
      error: duplicateCheck.error,
      code: duplicateCheck.code,
      duplicateSaleId: duplicateCheck.sale?.id || null,
      duplicateSaleDate: duplicateCheck.sale?.date || null,
      duplicatePreorderStatus: duplicateCheck.sale?.preorder_status || null,
      deliveryDate: duplicateDeliveryDate,
    });
  }

  try {
    let total = 0;
    let profit = 0;
    const saleItems = [];

    // Pre-load all products in ONE query (resolve by id or slug) - include archived for historical sales
    const productQueries = items.map(i => i.productId || i.productSlug).filter(Boolean);
    const productMap = {};
    if (productQueries.length > 0) {
      const allProducts = db.prepare('SELECT * FROM products').all();
      allProducts.forEach(p => { productMap[p.id] = p; productMap[p.slug] = p; });
    }

    // ========== STOCK VALIDATION ==========
    // Cho phép bán âm kho (stock có thể < 0). Chỉ kiểm tra sản phẩm có tồn tại.
    const missingProducts = [];
    for (const item of items) {
      const queryKey = item.productId || item.productSlug;
      const product = productMap[queryKey];
      if (!product) {
        missingProducts.push(`Sản phẩm không tìm thấy: ${queryKey}`);
      }
    }
    if (missingProducts.length > 0) {
      return res.status(400).json({
        error: 'Sản phẩm không tồn tại',
        details: missingProducts,
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    // Pre-load customer prices in ONE query
    const productIds = items.map(i => {
      const prod = productMap[i.productId || i.productSlug];
      return prod ? prod.id : null;
    }).filter(Boolean);
    const priceMap = customerId ? buildPriceMapForCustomer(customerId, productIds) : { byId: {}, bySlug: {} };

    // Get customer's current keg balance (if customerId is provided)
    let currentKegBalance = 0;
    let newKegBalance = 0;

    for (const item of items) {
      const queryKey = item.productId || item.productSlug;
      const product = productMap[queryKey];
      if (!product) return res.status(400).json({ error: 'Không tìm thấy sản phẩm: ' + queryKey });

      // Determine effective price: customer price > product sell_price > 0
      let basePrice = item.price !== undefined && item.price !== null && item.price > 0
        ? item.price
        : getEffectivePrice(product, priceMap);

      // Apply staff discount if staffId is provided
      let staffDiscountPercent = 0;
      if (staffId) {
        staffDiscountPercent = getStaffDiscountForProduct(staffId, product.id, product.type);
        if (staffDiscountPercent > 0) {
          basePrice = basePrice * (1 - staffDiscountPercent / 100);
        }
      }

      const costPrice = product.cost_price || 0;

      saleItems.push({
        productId: product.id,
        productSlug: product.slug,
        productName: product.name,
        quantity: item.quantity,
        price: basePrice,
        cost_price: costPrice,
        profit: 0,
        type: product.type || 'keg',
        staffDiscountPercent // lưu lại để hiển thị
      });
    }

    // ========== KHA TRUOT BIA THUONG (SSOT: RewardEngine) ==========
    // Quyen loi thuong cua khach (vang/den) duoc xac dinh TU DONG.
    //   - Bia thuong nam BEN TRONG so luong dat (khong cong them vao don).
    //   - Phan tinh tien giam di -> doanh thu + cong no chi ghi nhan phan con lai.
    //   - So luong GIAO thuc te = MAX(so luong dat, luong thuong).
    //
    // ⚠️ ĐƠN ĐẶT TRƯỚC (2026-12-01): cũng áp dụng thưởng NGAY khi tạo.
    //    Trước đây đơn đặt trước bị bỏ qua (`!preorderDate`) ở CẢ khâu áp
    //    dụng lẫn ghi nhận claim → đơn đặt trước KHÔNG BAO GIỜ được trả
    //    thưởng, và `reward_history` không có → khách mất thưởng tháng đó.
    let rewardEntitlements = { yellowReward: 0, blackReward: 0, totalReward: 0 };
    if (customerId) {
      rewardEntitlements = RewardEngine.resolveEntitlements(customerId);
    }
    const hasReward = rewardEntitlements.totalReward > 0;

    if (hasReward) {
      const plan = RewardEngine.applyToOrderItems(
        saleItems.map((it) => ({
          productId: it.productId,
          productName: it.productName,
          quantity: it.quantity,
          price: it.price,
          type: it.type,
        })),
        rewardEntitlements
      );

      /**
       * SSOT (DECISION-01 BP-BIZ-03): ghep theo `plan.items`, KHONG theo
       * `saleItems.forEach`.
       *
       * `computeOrderRewardPlan` them MOT DONG RIENG (`isRewardRow: true`)
       * khi khach co quyen loi thuong loai bia ma khach KHONG dat. Vong loop
       * cu chi duyet N dong goc nen dong thuong rieng khong bao gio duoc ghep
       * → thuong khong bao gio duoc giao, ton kho khong bi tru, deliver_kegs
       * thieu.
       *
       * `plan.items` giu nguyen THU TU cac dong goc, va cac dong thuong rieng
       * nam CUOI mang → ghep 1-1 theo chi so la duy nhat.
       */
      const rewardExtraItems = [];
      let baseIdx = 0;
      plan.items.forEach((p) => {
        if (p.isRewardRow) {
          // Dong thuong rieng -> giu lai, chen sau khi xu ly het dong goc.
          rewardExtraItems.push(p);
          return;
        }
        const it = saleItems[baseIdx];
        baseIdx += 1;
        if (!it) return;
        it.paidQuantity = p.paidQuantity;
        it.rewardQuantity = p.rewardQuantity;
        it.deliveredQuantity = p.deliveredQuantity;
        it.purchasedQuantity = p.purchasedQuantity;
        // Loi nhuan tinh tren phan TINH TIEN (khong tinh loi nhuan tren bia thuong).
        it.profit = (it.price - it.cost_price) * p.paidQuantity;
      });

      // Cac dong thuong rieng (khach khong dat loai bia do) -> them vao don.
      rewardExtraItems.forEach((p) => {
        const product = p.beerType === 'black'
          ? PromotionService._findRewardProduct('black')
          : PromotionService._findRewardProduct('gold');
        if (!product) return;
        saleItems.push({
          productId: product.id,
          productSlug: product.slug || '',
          productName: product.name,
          quantity: 0,
          price: 0,
          cost_price: product.cost_price || 0,
          profit: 0,
          type: 'keg',
          paidQuantity: 0,
          rewardQuantity: p.rewardQuantity,
          deliveredQuantity: p.deliveredQuantity,
          purchasedQuantity: 0,
          isRewardOnly: true,
          staffDiscountPercent: 0,
        });
      });
    } else {
      // Khong co thuong -> toan bo so luong la phan tinh tien va mua.
      saleItems.forEach((it) => {
        it.paidQuantity = it.quantity;
        it.rewardQuantity = 0;
        it.deliveredQuantity = it.quantity;
        it.purchasedQuantity = it.quantity;
        it.profit = (it.price - it.cost_price) * it.quantity;
      });
    }

    saleItems.splice(0, saleItems.length, ...mergeImmediateGifts(saleItems, customerId, preorderDate || db.getBusinessDateStr(), null));

    // Tinh tong/doanh thu/loi nhuan tren PHAN TINH TIEN.
    total = 0;
    profit = 0;
    for (const item of saleItems) {
      const paidQty = Number(item.paidQuantity) || 0;
      total += item.price * paidQty;
      profit += item.profit || 0;
    }

    // ========== MAX DEBT CHECK ==========
    // Mô hình mới: mọi đơn có khách đều tính nợ (ghi khi TẠO đơn).
    // Hạn mức công nợ chỉ CẢNH BÁO trừ khi bật `debt_max_limit_enabled=1`
    // (mặc định TẮT → không chặn bán hàng).
    let debtLimitWarning = null;
    if (customerId && total > 0) {
      const limitEnabled = DebtOnCreateService.isMaxLimitEnabled();
      const maxDebt = DebtOnCreateService.getMaxDebt();

      const customer = db.prepare('SELECT debt FROM customers WHERE id = ?').get(customerId);
      const currentDebt = customer ? (customer.debt || 0) : 0;
      const newTotalDebt = currentDebt + total;

      if (newTotalDebt > maxDebt) {
        debtLimitWarning = {
          currentDebt,
          orderTotal: total,
          newTotalDebt,
          maxDebt,
          limitExceeded: true,
        };
        if (limitEnabled) {
          return res.status(400).json({
            error: `Vượt hạn mức công nợ!`,
            details: debtLimitWarning,
          });
        }
      }
    }

    // ========== KHUYẾN MÃI QUÁN MỚI ==========
    // QUY TẮC 2026-11-23 (sửa lỗi tặng trùng):
    //   Thưởng "N tặng M" của tháng mở quán KHÔNG được tặng ngay trong đơn.
    //   Nó giống hệt thưởng doanh số: được tính theo TỔNG sản lượng tháng mở quán
    //   rồi trả vào ĐƠN HÀNG ĐẦU TIÊN CỦA THÁNG KẾ TIẾP (xem block
    //   "TỰ ĐỘNG GẮN THƯỞNG" bên dưới, nhánh program === 'NEW_CUSTOMER').
    //
    //   Trước đây đơn tạo gọi `calculateNewShopPromotion()` → cộng lít tặng
    //   (price=0) NGAY vào đơn + `deliver_kegs` + trừ kho. Sau đó tháng sau
    //   auto-claim lại gắn thêm lần nữa (promo_type='NEW_SHOP_BONUS') →
    //   TẶNG TRÙNG 2 LẦN cho cùng 1 tháng.
    //
    //   → Ở ĐÂY chỉ gắn NHÃN `NEW_SHOP` (để báo cáo/dashboard nhận biết khách
    //     đang trong tháng mở quán) và KHÔNG cộng lít tặng, KHÔNG trừ kho.
    let promoInfo = null;
    if (customerId) {
      // Lấy customer.promotion_enabled
      const custPromo = db.prepare('SELECT promotion_enabled FROM customers WHERE id = ?').get(customerId);
      const promoEnabled = custPromo ? (custPromo.promotion_enabled !== 0) : true;

      if (promoEnabled) {
        const newShopCheck = PromotionService.isNewShopEligible(customerId);
        if (newShopCheck.eligible) {
          // Nhãn đơn thuộc tháng mở quán — KHÔNG kèm lít tặng.
          promoInfo = { freeGold: 0, freeBlack: 0, totalFree: 0, promoType: 'NEW_SHOP' };
          logger.info('[NEW SHOP] Đơn thuộc tháng mở quán — thưởng sẽ trả ở đơn đầu tiên tháng sau');
        }
      } else {
        logger.info('[PROMO] Customer', customerId, 'has promotions disabled — skipping new shop promo');
      }
    }

    // Calculate keg quantity — SỐ LƯỢNG GIAO THỰC TẾ.
    // ⚠️ Bia thưởng nằm BÊN TRONG số lượng giao (mô hình mới):
    //    `deliveredQuantity` = MAX(so luong dat, luong thuong) cho từng sản phẩm.
    //    → KHÔNG cộng dồn `promoFreeTotal` (như cũ) vì sẽ giao thừa.
    const promoFreeTotal = promoInfo ? promoInfo.totalFree : 0;
    const kegQuantity = saleItems
      .filter(item => item.type === 'keg')
      .reduce((sum, item) => sum + (Number(item.deliveredQuantity) || 0), 0);
    // Ưu tiên số lượng giao thực tế đã tính (đã bao gồm phần thưởng vượt số đặt).
    const finalDeliverKegs = kegQuantity > 0
      ? kegQuantity
      : (deliverKegs > 0 ? deliverKegs : 0);

    if (customerId) {
      const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
      currentKegBalance = customer ? customer.keg_balance : 0;
      newKegBalance = currentKegBalance + finalDeliverKegs - returnKegs;
    }

    // ========== STRICT TRANSACTION ==========
    const createSale = db.transaction(() => {
      // Insert sale with Vietnam-local date and time
      //
      // ⚠️ `date` = NGÀY NGHIỆP VỤ (cutoff 19:00 → đơn tạo sau 19h thuộc ngày mai).
      //    `created_on` = ngày LỊCH THỰC (dùng cho Driver Portal giữ đơn hôm nay).
      const createdOn = db.getVietnamDateStr();
      // Đơn ĐẶT TRƯỚC: `date` = ngày giao mong muốn (để khi release, doanh thu
      // rơi đúng vào ngày giao). Đơn thường: `date` = ngày nghiệp vụ như cũ.
      const saleDate = preorderDate || db.getBusinessDateStr();
      // Đơn ĐẶT TRƯỚC → giờ bán = 00:00:00 ngày giao.
      // Đơn thường → giờ thực tế (giờ VN) như cũ.
      const saleTime = preorderSaleTime || db.getVietnamTimeStr();
      // Trạng thái điều phố: AUTO (tự gán) / MANUAL (Admin chọn tay) /
      // UNASSIGNED (không tìm được tài xế → chờ Admin điều phố).
      const dispatchStatus = RegionService.computeDispatchStatus({
        driverUsername,
        autoDispatch,
        explicitDriver,
      });
      const preorderStatus = preorderDate ? 'SCHEDULED' : null;
      const saleResult = db.prepare('INSERT INTO sales (customer_id, sales_id, date, created_on, sale_time, total, profit, deliver_kegs, return_kegs, keg_balance_after, type, promo_free_liters, promo_type, driver_username, is_credit, region_id, region_name, region_driver_username, dispatch_status, preorder_status, preorder_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(customerId, staffId || null, saleDate, createdOn, saleTime, total, profit, finalDeliverKegs, returnKegs, newKegBalance, 'sale', promoFreeTotal, promoInfo ? promoInfo.promoType : null, driverUsername, debt && customerId ? 1 : 0, regionSnapshot.regionId, regionSnapshot.regionName, driverUsername || regionSnapshot.driverUsername, dispatchStatus, preorderStatus, preorderDate);
      const saleId = saleResult.lastInsertRowid;

      if (!saleId) throw new Error('Sale creation failed — no lastInsertRowid');

      // Update customer last_order_date (if customerId)
      if (customerId) {
        db.prepare("UPDATE customers SET last_order_date = datetime('now', '+7 hours') WHERE id = ?").run(customerId);

        // Ghi first_order_date nếu là đơn đầu tiên
        PromotionService.setFirstOrderDate(customerId);

        // Cập nhật sản lượng mua trong tháng (chỉ tính keg, KHÔNG tính bia thưởng)
        // KHÔNG cộng sản lượng cho khách có promotion_enabled = 0
        // BIA INOX V2: tính riêng yellowVolume và blackVolume từ saleItems
        //
        // ⚠️ Mô hình mới: sản lượng mua = `purchasedQuantity` (= phần TÍNH TIỀN).
        //    KHÔNG dùng `quantity` (số lượng đặt) và KHÔNG dùng tổng xuất kho.
        let paidLiters = 0;
        let yellowLiters = 0;
        let blackLiters = 0;
        for (const item of saleItems) {
          if (item.type !== 'keg') continue;
          const q = Number(item.purchasedQuantity) || 0;
          if (q <= 0) continue;
          paidLiters += q;
          if (PromotionService.classifyBeer(item.productName) === 'black') {
            blackLiters += q;
          } else {
            yellowLiters += q;
          }
        }
        if (paidLiters > 0 && !preorderDate) {
          // ⚠️ Đơn ĐẶT TRƯỚC: KHÔNG cộng sản lượng lúc tạo.
          // Sản lượng chỉ được cộng khi PreOrderService release đơn vào ngày
          // giao (07:00 sáng) → khớp đúng với doanh thu.
          // (PreOrderService.addMonthlyVolume() lo phần này.)
          // Check promotion_enabled
          const custForStats = db.prepare('SELECT promotion_enabled FROM customers WHERE id = ?').get(customerId);
          if (!custForStats || custForStats.promotion_enabled !== 0) {
            db.prepare("UPDATE customers SET monthly_purchased_liters = monthly_purchased_liters + ? WHERE id = ?").run(paidLiters, customerId);
            // Also update customer_monthly_stats (BIA INOX V2: truyền yellow/black riêng)
            //
            // ⚠️ Dùng NGÀY NGHIỆP VỤ (`saleDate`) chứ không phải `new Date()`:
            //    đơn tạo sau 19:00 thuộc ngày mai → sản lượng tính vào tháng
            //    của ngày mai. Nhất quán với `saleDelete.js` (đọc `sales.date`)
            //    nên khi xoá đơn KHÔNG bị lệch số liệu tháng.
            const bizParts = saleDate.split('-');
            const bizYear = Number(bizParts[0]);
            const bizMonth = Number(bizParts[1]);
            PromotionService.updateCustomerMonthlyStats(customerId, paidLiters, bizYear, bizMonth, yellowLiters, blackLiters);
          } else {
            logger.info('[PROMO] Customer', customerId, 'has promotions disabled — skipping monthly stats update');
          }
        } else if (paidLiters > 0 && preorderDate) {
          logger.info('[api/sales] pre-order — sản lượng chờ tới ngày giao', {
            saleId,
            customerId,
            preorderDate,
            liters: paidLiters,
          });
        }
      }

      // Update products and insert sale_items (reuse pre-loaded data — no extra queries)
      const stmtUpdateStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
      const stmtInsertSaleItem = db.prepare(`INSERT INTO sale_items
          (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time, paid_quantity, reward_quantity, reward_source, reward_month, reward_year, delivered_quantity)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const item of saleItems) {
        // Trừ kho theo SỐ LƯỢNG THỰC TẾ GIAO (deliveredQuantity).
        // Mô hình mới: bia thưởng nằm BÊN TRONG số lượng giao → xuất kho đúng
        // số lượng sẽ giao cho khách (bao gồm phần thưởng vượt số lượng đặt).
        const deliveredQty = Number(item.deliveredQuantity) || 0;
        const stockOut = deliveredQty > 0 ? deliveredQty : 0;
        if (stockOut > 0) {
          stmtUpdateStock.run(stockOut, item.productId);
        }
        // `quantity`      = số lượng khách ĐẶT
        // `paid_quantity` = số lượng TÍNH TIỀN (= purchasedQuantity)
        // `reward_quantity` = lượng thưởng GIAO thực tế
        stmtInsertSaleItem.run(
            saleId, item.productId, item.productSlug, item.quantity, item.price,
            item.cost_price, item.profit, item.price,
            item.paidQuantity || 0,
            item.rewardQuantity || 0,
            item.rewardSource || (item.rewardQuantity > 0 ? 'MONTHLY_BONUS' : null),
            rewardEntitlements.month || null,
            rewardEntitlements.year || null,
            Number(item.deliveredQuantity) || 0
          );
      }

      // ========== KHUYẾN MÃI QUÁN MỚI: KHÔNG TẶNG NGAY TRONG ĐƠN ==========
      // QUY TẮC 2026-11-23: thưởng "N tặng M" của tháng mở quán được trả vào
      // ĐƠN ĐẦU TIÊN CỦA THÁNG KẾ TIẾP (giống hệt thưởng doanh số), KHÔNG
      // tặng ngay trong đơn của tháng mở quán.
      //
      // Block cũ từng:
      //   1. Tìm sản phẩm bia vàng / bia đen đầu tiên
      //   2. UPDATE products SET stock = stock - ? (trừ kho NGAY)
      //   3. INSERT sale_items với price = 0 (lít tặng NGAY trong đơn)
      //   4. AuditService.logStock('promo_new_shop')
      //
      // → ĐÃ XOÁ (2026-11-23) vì gây TẶNG TRÙNG: đơn tháng mở quán đã tặng
      //   ngay, tháng sau auto-reward lại gắn tiếp 'NEW_SHOP_BONUS' → 2 lần.
      //
      // Hiện tại `promoInfo` chỉ mang NHÃN `promoType = 'NEW_SHOP'` để báo cáo
      // nhận biết đơn thuộc tháng mở quán. Lít tặng thực sự được gắn bởi
      // block "TỰ ĐỘNG GẮN THƯỞNG" (promo_type = 'NEW_SHOP_BONUS').

      // ========== HARD VALIDATION: verify ALL sale_items were inserted ==========
      const insertedCount = db.prepare('SELECT COUNT(*) as count FROM sale_items WHERE sale_id = ?').get(saleId);
      // saleItems + promo items
      const expectedCount = saleItems.length + (promoInfo ? ((promoInfo.freeGold > 0 ? 1 : 0) + (promoInfo.freeBlack > 0 ? 1 : 0)) : 0);
      if (insertedCount.count !== expectedCount) {
        throw new Error(`CRITICAL: sale_items insert mismatch — expected ${expectedCount}, got ${insertedCount.count}`);
      }

      // Update customer keg balance (only for registered customers)
      if (customerId && (finalDeliverKegs !== 0 || returnKegs !== 0)) {
        updateCustomerKegBalance(customerId, finalDeliverKegs, returnKegs);
      }

      // Get synced totals from source tables
      const inventoryResult = db.prepare(db.SQL_KEG_WAREHOUSE_RAW_STOCK).get();
      const totalHolding = db.prepare("SELECT COALESCE(SUM(keg_balance), 0) as total FROM customers").get();

      db.prepare(`
        UPDATE keg_stats
        SET inventory = ?, customer_holding = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `).run(inventoryResult.total, totalHolding.total);

      return saleId;
    });

    const saleId = createSale();

    if (!saleId) throw new Error('Sale creation returned null');

    // ── SỔ CÔNG NỢ: ghi nợ NGAY khi tạo đơn ──────────────────────────
    // Mô hình nghiệp vụ mới (2026-11-13):
    //   Khách có đơn trong ngày = ĐANG NỢ, cho tới khi nhập thanh toán.
    //   → Mọi đơn có khách đều ghi bút toán ORDER_DEBT tại thời điểm tạo.
    //   → Bút toán gắn `idempotency_key = order_debt:sale:<saleId>` nên
    //     mỗi đơn CHỈ CÓ 1 bút toán (an toàn khi retry / webhook lặp).
    //   → Đơn cũ (trước khi bật) KHÔNG bị backfill — chỉ đơn mới tính nợ.
    //
    // Vẫn đánh dấu `sales.is_credit = 1` để đối soát & UI cũ nhận biết
    // đơn này đã ghi vào sổ công nợ.
    let debtResult = null;
    if (customerId && total > 0) {
      try {
        db.prepare('UPDATE sales SET is_credit = 1 WHERE id = ?').run(saleId);
      } catch (debtMarkErr) {
        logger.error('[SALE DEBT] Mark credit sale error:', debtMarkErr.message);
      }

      debtResult = DebtOnCreateService.recordOrderDebtSafely({
        saleId,
        customerId,
        amount: total,
        actor: (req.user && req.user.username) || 'system',
      });

      if (!debtResult || !debtResult.success) {
        logger.error(
          '[SALE DEBT] Ghi nợ thất bại:',
          debtResult && debtResult.error ? debtResult.error : 'unknown'
        );
      } else if (debtResult.skipped) {
        logger.info('[SALE DEBT] Bỏ qua ghi nợ:', debtResult.reason);
      } else {
        logger.info(
          '[SALE DEBT] Đã ghi nợ:',
          debtResult.transactionId,
          'số dư mới =',
          debtResult.balanceAfter
        );
      }
    }

    logger.info('[SALE CREATED]', { saleId, itemsInserted: saleItems.length, total, profit, debt: !!debtResult, promo: promoInfo });
    recordDeferredFor(customerId, saleId);

    // ========== GHI NHẬN ĐÃ TRẢ THƯỞNG VÀO ĐƠN HÀNG ĐẦU TIÊN TRONG THÁNG ==========
    // Mô hình mới (2026-12-01): bia thưởng đã được ÁP DỤNG NGAY TRONG ĐƠN
    // (xem block "KHA TRUOT BIA THUONG" phía trên) theo công thức chuẩn:
    //   bia thưởng nằm BÊN TRONG số lượng giao.
    //
    // Block này CHỈ ghi nhận "đã trả thưởng" (reward_history + monthly_stats)
    // để:
    //   - KHÔNG trả thưởng 2 lần cho cùng 1 tháng.
    //   - Báo cáo thưởng + customer history phản ánh đúng.
    // KHÔNG tạo thêm sale_item, KHÔNG cộng thêm stock, KHÔNG cộng công nợ.
    let autoRewardResult = null;
    // ⚠️ ĐƠN ĐẶT TRƯỚC (2026-12-01): cũng ghi nhận claim khi tạo.
    //    Quyết định nghiệp vụ: đơn đặt trước ĐƯỢC coi là "đơn hàng đầu tiên"
    //    của kỳ thưởng → trả thưởng ngay. Trước đây bị bỏ qua → khách mất
    //    thưởng vĩnh viễn (vì `reward_history` cũng không được ghi).
    if (customerId) {
      // Kiểm tra tháng trả thưởng (tháng trước) có nằm trong thời gian áp dụng KM không
      // B6/B9: Dùng local time của server. Server đã set TZ=Asia/Ho_Chi_Minh (server.js:3).
      //        src/services/index.js cũng lock TZ để defense-in-depth cho backfill scripts.
      const now = new Date();
      const rewardMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const rewardMonthEnd = new Date(rewardMonth.getFullYear(), rewardMonth.getMonth() + 1, 0, 23, 59, 59, 999);

      const settings = PromotionService.getSystemPromotionSettings();
      const isRewardMonthValid = (() => {
        if (!settings.startDate && !settings.endDate) return true;
        const promoStart = settings.startDate ? new Date(settings.startDate) : null;
        const promoEnd = settings.endDate ? new Date(settings.endDate) : null;
        // Tháng trả thưởng phải nằm trong khoảng thời gian KM
        if (promoEnd && rewardMonth > promoEnd) return false;
        if (promoStart && rewardMonthEnd < promoStart) return false;
        return true;
      })();

      if (!isRewardMonthValid) {
        logger.info('[AUTO REWARD] Bo qua vi thang tra thuong (thang', rewardMonth.getMonth() + 1, '/', rewardMonth.getFullYear(), ') nam ngoai thoi gian KM');
      } else {
        const rewardMonthNum = rewardMonth.getMonth() + 1;
        const rewardYear = rewardMonth.getFullYear();

        // Sử dụng determinePromotionProgram để kiểm tra xem tháng đó có thuộc chương trình nào không
        const program = PromotionService.determinePromotionProgram(customerId, rewardYear, rewardMonthNum);

        if (program === 'NONE') {
          logger.info('[AUTO REWARD] Bo qua vi khach', customerId, 'khong du dieu kien thuong thang', rewardMonthNum, '/', rewardYear);
        } else {
          // QUAN TRỌNG: Dùng reward_history thay vì sales.promo_type vì khi xóa đơn,
          // promo_type bị reset nhưng reward_history cũng bị xóa → kiểm tra chính xác hơn
          const claimedThisMonth = db.prepare(`
            SELECT COUNT(*) as cnt FROM reward_history
            WHERE customer_id = ? AND note LIKE ?
          `).get(customerId, `%tháng ${rewardMonthNum}/${rewardYear}%`);

          if (!claimedThisMonth || claimedThisMonth.cnt === 0) {
            const rewardInfo = PromotionService.getRewardForPrevMonth(customerId);
            if (rewardInfo && rewardInfo.eligible && rewardInfo.rewardLiters > 0) {
              // Đơn này đã được áp thưởng trong lúc tạo (block KHA TRUOT BIA THUONG)
              // → chỉ ghi nhận, KHÔNG gắn thêm.
              autoRewardResult = RewardEngine.recordClaim(customerId, saleId, {
                yellowReward: rewardInfo.yellowReward,
                blackReward: rewardInfo.blackReward,
                tier: rewardInfo.tier,
                month: rewardInfo.rewardMonth,
                year: rewardInfo.rewardYear,
                source: program === 'NEW_CUSTOMER' ? 'NEW_SHOP_BONUS' : 'MONTHLY_BONUS',
              });
              if (autoRewardResult && autoRewardResult.success) {
                logger.info('[AUTO REWARD] Da ghi nhan tra thuong vao don', customerId, ': y=' + (rewardInfo.yellowReward || 0) + 'L b=' + (rewardInfo.blackReward || 0) + 'L - thang', rewardInfo.rewardMonth, '/', rewardInfo.rewardYear);
              }
            }
          } else {
            logger.info('[AUTO REWARD] Bo qua vi khach', customerId, 'da co reward_history thang', rewardMonthNum, '/', rewardYear);
          }
        }
      }
    }

    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    socketServer.emitOrderCreated(sale);

    // ── ĐẨY THÔNG BÁO TÀI XẾ ─────────────────────────────────────────────
    // Gửi khi đơn được gán cho tài xế KHÁC người tạo:
    //   - Admin chỉ định tài xế tay, HOẶC
    //   - Đơn được TỰ ĐỘNG điều phố theo khu vực (auto-dispatch).
    // Không gửi khi chính tài xế tạo đơn của mình (đã thấy ngay trong app).
    // Không chặn luồng tạo đơn: lỗi push chỉ được log.
    if (driverUsername && driverUsername !== req.user?.username) {
      try {
        await notifyAssignedDriver(saleId, driverUsername);
      } catch (pushErr) {
        logger.error('[api/sales] Failed to push notify to driver', {
          saleId,
          driverUsername,
          error: pushErr.message,
        });
      }
    }

    res.json({
      success: true,
      id: saleId,
      total,
      profit,
      debtCreated: debtResult?.success && !debtResult?.skipped,
      newDebt: debtResult?.balanceAfter ?? null,
      debtSkipped: debtResult?.skipped ? debtResult.reason : null,
      debtLimitWarning,
      promo: promoInfo,
      autoReward: autoRewardResult,
      // Đặt hàng trước — thông tin cho UI hiển thị xác nhận
      preorder: preorderDate
        ? {
            status: 'SCHEDULED',
            date: preorderDate,
            releaseHour: (() => {
              try {
                const PreOrderService = require('../../src/services/PreOrderService');
                return PreOrderService.getReleaseHour();
              } catch (_) {
                return 7;
              }
            })(),
          }
        : null,
    });
  } catch (err) {
    logger.error('[SALE ERROR]', err);
    logger.error('Sale error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Sale failed: ' + err.message });
  }
});

// POST /api/sales/update-kegs - Cập nhật vỏ (với transaction)
router.post('/update-kegs', (req, res) => {
  const { saleId, customerId, deliver = 0, returned = 0 } = req.body;

  if (!saleId || !customerId) {
    return res.status(400).json({ error: 'Thiếu thông tin' });
  }

  try {
    const sale = db.prepare('SELECT deliver_kegs, return_kegs FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });

    // ── KHOÁ THEO NGÀY GIAO (2026-11-27) ────────────────────────────────
    // Đơn đã giao/đã thu vỏ qua nhiều ngày → KHÔNG được sửa số liệu vỏ.
    // Quản lý (ADMIN/MANAGER) có thể vượt khoá với `force: true`.
    const DeliveryService = require('../../src/services/DeliveryService');
    const linked = db
      .prepare('SELECT * FROM delivery_records WHERE sale_id = ? ORDER BY id DESC LIMIT 1')
      .get(saleId);
    if (linked) {
      const force = req.body && req.body.force === true;
      const editCheck = DeliveryService.canEditConfirmed(linked, req.user, { force });
      if (!editCheck.allowed) {
        return res.status(403).json({
          error: editCheck.error,
          code: editCheck.code,
          deliveryDate: editCheck.deliveryDate,
          daysPassed: editCheck.daysPassed,
        });
      }
    }

    const prevDeliver = sale.deliver_kegs || 0;
    const prevReturned = sale.return_kegs || 0;

    const deltaDeliver = deliver - prevDeliver;
    const deltaReturn  = returned - prevReturned;

    // Validation: cannot return more than customer holds.
    // customer holds = current_balance + (newDeliver - prevDeliver)
    // because prevDeliver is ALREADY included in currentKegBalance
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    const currentKegBalance = customer.keg_balance || 0;
    const netNewDeliver = deliver - prevDeliver;
    const maxAllowedReturn = currentKegBalance + netNewDeliver;
    if (returned > maxAllowedReturn) {
      return res.status(400).json({
        error: `Không thể thu ${returned} vỏ. Khách chỉ giữ tối đa ${maxAllowedReturn} vỏ (${currentKegBalance} hiện tại + ${netNewDeliver} giao thêm).`
      });
    }

    const newKegBalance = currentKegBalance + deltaDeliver - deltaReturn;

    // Thunk: deltaReturn > 0 → thu thêm → cộng vào empty_collected
    //       deltaReturn < 0 → giảm thu → trừ khỏi empty_collected
    const newlyCollected = Math.max(0, deltaReturn);
    const newlyReturnedToCustomer = Math.max(0, -deltaReturn); // giảm thu → trả vỏ lại cho khách

    const updateKegs = db.transaction(() => {
      // 1. Update hóa đơn
      db.prepare('UPDATE sales SET deliver_kegs = ?, return_kegs = ?, keg_balance_after = ? WHERE id = ?')
        .run(deliver, returned, newKegBalance, saleId);

      // 2. Update balance khách
      updateCustomerKegBalance(customerId, deltaDeliver, deltaReturn);

      // 3. Update keg_stats.empty_collected
      //    newlyCollected > 0   → thu thêm → empty_collected += newlyCollected
      //    newlyReturnedToCustomer > 0 → giảm thu → empty_collected -= newlyReturnedToCustomer
      //    ⚠️ CHO PHÉP ÂM: thu vỏ rỗng từ khách BÙ ĐƯỢC vào số âm (vỏ tạm ứng
      //       trước nhà máy). Xem src/services/KegBalanceService.js.
      if (newlyCollected > 0 || newlyReturnedToCustomer > 0) {
        const newEmpty = KegBalanceService.peekEmptyCollected(
          newlyCollected - newlyReturnedToCustomer
        );
        db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
          .run(newEmpty);
      }

      // 4. Ghi log thu vỏ (chỉ khi thu thêm, không ghi khi giảm thu)
      if (newlyCollected > 0) {
        const updatedStats = db.prepare('SELECT inventory, empty_collected, customer_holding FROM keg_stats WHERE id = 1').get();
        const customer2 = db.prepare('SELECT name FROM customers WHERE id = ?').get(customerId);
        AuditService.logKeg({
          type: 'collect',
          quantity: newlyCollected,
          customerId,
          customerName: customer2?.name || '',
          inventoryAfter: updatedStats?.inventory || 0,
          emptyAfter: updatedStats?.empty_collected || 0,
          holdingAfter: updatedStats?.customer_holding || 0,
          note: `Thu vỏ qua đơn hàng #${saleId}`,
          req,
        });
      }
    });

    updateKegs();

    // Đồng bộ chiều ngược: nếu đơn này có phiếu giao (delivery_records),
    // cập nhật `collected_kegs` cho khớp với `sales.return_kegs`.
    // Nếu không, màn Giao hàng sẽ hiển thị số vỏ thu khác với modal giao/thu vỏ
    // ở màn Bán hàng → tồn vỏ khách bị lệch.
    //
    // ⚠️ QUAN TRỌNG: phải gọi `autoDeliverOnKegCollection` để đơn chuyển
    // sang "ĐÃ GIAO" khi tài xế thu vỏ từ MÀN BÁN HÀNG (đường này).
    // Nếu chỉ UPDATE `collected_kegs` bằng raw SQL → đơn kẹt ở "Chờ giao"
    // dù đã thu vỏ (bug gặp thực tế ở đơn #1170).
    try {
      if (linked) {
        const prevCollected = linked.collected_kegs || 0;

        db.prepare(
          "UPDATE delivery_records SET collected_kegs = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(returned, linked.id);

        // Tự chuyển ĐÃ GIAO nếu đơn đang chờ/đang giao và chưa xác nhận số liệu.
        const autoResult = DeliveryService.autoDeliverOnKegCollection(
          linked,
          returned,
          req.user && req.user.username ? req.user.username : null
        );

        if (autoResult.autoDeliver) {
          try {
            const DebtOrderIntegration = require('../../src/services/debt/DebtOrderIntegration');
            DebtOrderIntegration.onDeliveryStatusChanged({
              saleId,
              fromStatus: autoResult.fromStatus,
              toStatus: autoResult.toStatus,
              actor: req.user && req.user.username ? req.user.username : null,
            });
          } catch (debtErr) {
            logger.error('[api/sales] debt integration error (auto delivered)', {
              error: debtErr.message,
            });
          }
        }

        logger.info('[api/sales] Đồng bộ vỏ thu cho phiếu giao', {
          deliveryId: linked.id,
          saleId,
          prevCollected,
          collected: returned,
          autoDelivered: autoResult.autoDeliver,
        });
      }
    } catch (e) {
      logger.error('Sync delivery collected_kegs error', { error: e.message });
    }

    socketServer.emitKegUpdated();
    socketServer.emitOrderUpdated({ id: saleId, returned: true });
    res.json({ success: true, message: 'Đã cập nhật vỏ', newBalance: newKegBalance });
  } catch (err) {
    logger.error('Update kegs error', { error: err.message });
    res.status(500).json({ error: 'Cập nhật thất bại: ' + err.message });
  }
});

// GET /api/sales - Lấy danh sách hóa đơn (phân trang, mặc định tháng hiện tại)
router.get('/', (req, res) => {
  // PERFORMANCE: ?fields=id,date,total,profit reduces payload for list views
  const { fields, month, status } = req.query;
  // Phân trang: PHẢI ép về số nguyên — req.query trả string, và giá trị
  // undefined/rỗng làm SQLite ném "datatype mismatch" khi bind vào LIMIT ?.
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
  let saleFields = 's.*';
  if (fields) {
    const requestedFields = fields.split(',').map(f => f.trim()).filter(Boolean);
    const allowed = ['id','date','total','profit','customer_id','deliver_kegs','return_kegs','keg_balance_after','type','status','note','payment_status','distance_km','duration_min','route_index','route_polyline','returned_amount','returned_quantity','returned_profit','preorder_status','preorder_date','preorder_released_at','driver_username'];
    const valid = requestedFields.filter(f => allowed.includes(f));
    if (valid.length > 0) saleFields = 's.' + valid.join(', s.');
  }
  
  let whereClause = "WHERE s.type IN ('sale', 'replacement', 'damage_return') AND s.archived = 0";
  const params = [];
  
  if (month) {
    whereClause += " AND strftime('%Y-%m', s.date) = ?";
    params.push(month);
  }
  
  // Filter theo status (mặc định chỉ lấy completed)
  if (status && status !== 'all') {
    whereClause += " AND s.status = ?";
    params.push(status);
  } else if (!status) {
    // Mặc định hiển thị hóa đơn chưa trả + đơn đổi bia lỗi
    whereClause += " AND (s.status IS NULL OR s.status != 'returned' OR s.type IN ('replacement', 'damage_return'))";
  }
  
  // Get total count
  const totalCount = db.prepare(`SELECT COUNT(*) as count FROM sales s ${whereClause}`).get(...params);
  
  // Get paginated sales
  const offset = (page - 1) * limit;
  const sales = db.prepare(`
    SELECT ${saleFields}, COALESCE(c.name, 'Khách lẻ') as customer_name,
      (SELECT COALESCE(SUM(si.quantity), 0) FROM sale_items si WHERE si.sale_id = s.id) as items_qty
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    ${whereClause}
    ORDER BY datetime(s.date) DESC, s.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  
  res.json({ 
    sales, 
    total: totalCount.count,
    page,
    limit,
    totalPages: Math.ceil(totalCount.count / limit)
  });
});

// GET /api/sales/walkin-kegs - Lấy đơn bán cho khách lẻ (không có customer_id)
router.get('/walkin-kegs', (req, res) => {
  try {
    const { month } = req.query;
    // Ép số nguyên — chuỗi rỗng/undefined làm LIMIT ? ném "datatype mismatch".
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));

    let whereClause = `
      WHERE s.type = 'sale'
        AND s.archived = 0
        AND (s.customer_id IS NULL OR s.customer_id = 0)
    `;
    const params = [];

    if (month) {
      whereClause += " AND strftime('%Y-%m', s.date) = ?";
      params.push(month);
    }

    const totalCount = db.prepare(`
      SELECT COUNT(*) as count FROM sales s ${whereClause}
    `).get(...params);

    const offset = (page - 1) * limit;
    const sales = db.prepare(`
      SELECT
        s.id,
        s.date,
        s.total,
        s.profit,
        s.deliver_kegs,
        s.return_kegs,
        s.type,
        s.note,
        s.archived,
        s.customer_id,
        s.keg_balance_after,
        (SELECT GROUP_CONCAT(si.quantity || 'x ' || COALESCE(p.name, si.product_slug, 'SP'), ' | ')
         FROM sale_items si
         LEFT JOIN products p ON si.product_id = p.id
         WHERE si.sale_id = s.id) as items_summary,
        (SELECT SUM(si.quantity) FROM sale_items si WHERE si.sale_id = s.id) as items_qty
      FROM sales s
      ${whereClause}
      ORDER BY datetime(s.date) DESC
      LIMIT ? OFFSET ?
    `).all(...params, parseInt(limit), parseInt(offset));

    res.json({
      sales,
      total: totalCount.count,
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(totalCount.count / limit)
    });
  } catch (err) {
    logger.error('Walkin kegs error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách: ' + err.message });
  }
});

// GET /api/sales/walkin-kegs/summary - Tổng hợp số vỏ keg của khách lẻ
router.get('/walkin-kegs/summary', (req, res) => {
  try {
    const totalDelivered = db.prepare(`
      SELECT COALESCE(SUM(deliver_kegs), 0) as total FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
    `).get();

    const totalReturned = db.prepare(`
      SELECT COALESCE(SUM(return_kegs), 0) as total FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
    `).get();

    const notCollected = totalDelivered.total - totalReturned.total;

    const monthly = db.prepare(`
      SELECT
        strftime('%Y-%m', date) as month,
        COALESCE(SUM(deliver_kegs), 0) as delivered,
        COALESCE(SUM(return_kegs), 0) as returned
      FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      GROUP BY strftime('%Y-%m', date)
      ORDER BY month DESC
      LIMIT 12
    `).all();

    res.json({
      totalDelivered: totalDelivered.total,
      totalReturned: totalReturned.total,
      notCollected,
      monthly
    });
  } catch (err) {
    logger.error('Walkin kegs summary error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy tổng hợp: ' + err.message });
  }
});

// GET /api/sales/export - Xuất toàn bộ dữ liệu bán hàng (đặt TRƯỚC /:id để tránh bị shadow)
router.get('/export', (req, res) => {
  try {
    const sales = db.prepare('SELECT * FROM sales ORDER BY datetime(date) DESC').all();
    const saleItems = db.prepare('SELECT * FROM sale_items').all();
    res.json({ sales, sale_items: saleItems });
  } catch (err) {
    logger.error('[EXPORT ERROR]', err);
    res.status(500).json({ error: 'Export failed: ' + err.message });
  }
});

// GET /api/sales/:id - Lấy chi tiết hóa đơn
router.get('/:id', (req, res) => {
  const sale = db.prepare(`SELECT s.*, COALESCE(c.name, 'Khách lẻ') as customer_name, c.debt_code as customer_debt_code FROM sales s LEFT JOIN customers c ON s.customer_id = c.id WHERE s.id = ?`).get(req.params.id);
  if (!sale) return res.status(404).json({ error: 'Not found' });
  const items = db.prepare(`
    SELECT si.*, p.name, p.slug as product_slug, p.type
    FROM sale_items si
    JOIN products p ON p.id = si.product_id AND p.archived = 0
    WHERE si.sale_id = ?
  `).all(req.params.id);
  res.json({ ...sale, items });
});

// POST /api/sales/replacement - Đổi bia lỗi (xuất bù, không tính tiền)
// gift=true: toàn bộ số lượng là tặng uống thử → trừ stock + cộng vỏ keg vào kho vỏ rỗng ngay
router.post('/replacement', (req, res) => {
  const { customer_id, product_id, quantity, reason, gift, giftGuestName } = req.body;
  logger.info('[replacement] request', { customer_id, product_id, quantity, isGift: !!gift });

  // driverUsername: set bởi Driver Portal (forward từ driverSale.js) để
  // đơn đổi lỗi của tài xế xuất hiện ngay trong "ĐƠN GẦN ĐÂY".
  let driverUsername =
    typeof req.body?.driverUsername === 'string' && req.body.driverUsername.trim()
      ? req.body.driverUsername.trim()
      : null;

  // ── TỰ ĐỘNG ĐIỀU PHỐ THEO KHU VỰC ───────────────────────────────────
  // Đơn đổi bia lỗi cũng cần tài xế phụ trách khu vực của khách để theo
  // dõi việc giao bù. Ưu tiên tài xế được chỉ định tường minh.
  let replacementRegion = null;
  if (!driverUsername && customer_id) {
    replacementRegion = RegionService.autoDispatchForCustomer(customer_id);
    if (replacementRegion.driverUsername) {
      driverUsername = replacementRegion.driverUsername;
    }
  }

  if (!product_id || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Thiếu thông tin cần thiết' });
  }

  const isGift = !!gift;
  const isGuest = !customer_id;

  if (!isGift && isGuest) {
    return res.status(400).json({ error: 'Vui lòng chọn khách hàng' });
  }

  try {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);
    logger.info('[replacement] product found', { productId: product?.id, name: product?.name });
    if (!product) {
      return res.status(400).json({ error: 'Không tìm thấy sản phẩm' });
    }

    // Lấy tên khách hàng từ database
    let customerName = null;
    if (customer_id) {
      const customer = db.prepare('SELECT name FROM customers WHERE id = ?').get(customer_id);
      customerName = customer?.name || null;
    } else if (isGift && giftGuestName) {
      customerName = giftGuestName;
    }

    const note = isGift
      ? `${reason || 'Bia hư'} — 🎁 Tặng uống thử`
      : reason || 'Đổi bia lỗi';

    const doReplacement = db.transaction(() => {
      const createdOn = db.getVietnamDateStr();
      const saleDate = db.getBusinessDateStr();
      const replacementDispatchStatus = RegionService.computeDispatchStatus({
        driverUsername,
        autoDispatch: replacementRegion,
        explicitDriver: !!driverUsername && !replacementRegion?.driverUsername,
      });
      const result = db.prepare(`
        INSERT INTO sales (customer_id, total, type, note, date, created_on, driver_username,
                           region_id, region_name, region_driver_username, dispatch_status)
        VALUES (?, 0, 'replacement', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        customer_id || null,
        note,
        saleDate,
        createdOn,
        driverUsername,
        replacementRegion ? replacementRegion.regionId : null,
        replacementRegion ? replacementRegion.regionName : null,
        driverUsername || (replacementRegion ? replacementRegion.driverUsername : null),
        replacementDispatchStatus
      );
      const saleId = result.lastInsertRowid;
      logger.info('[replacement] sale inserted', { saleId });

      db.prepare(`
        INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price, profit)
        VALUES (?, ?, ?, 0, ?, 0)
      `).run(saleId, product_id, quantity, product.cost_price);

      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(quantity, product_id);

      // Cộng vỏ bình vào kho vỏ rỗng (khách mang vỏ lại)
      // ⚠️ CHỈ sản phẩm bình (keg) mới có vỏ bình. Bia chai nhựa (pet) / hộp
      //    (box) KHÔNG được cộng vào kho vỏ keg (lỗi 2026-12-11: đổi bia PET
      //    bị tính là vỏ keg). Xem tests/pet-not-counted-as-keg.test.js.
      if (product.type === 'keg') {
        const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
        const newEmpty = (stats?.empty_collected || 0) + quantity;
        db.prepare('UPDATE keg_stats SET empty_collected = ? WHERE id = 1').run(newEmpty);
        AuditService.logKeg({
          type: isGift ? 'gift' : 'replacement',
          quantity,
          exchanged: quantity,
          purchased: 0,
          customerId: customer_id || null,
          customerName,
          inventoryAfter: product.stock - quantity,
          emptyAfter: newEmpty,
          holdingAfter: 0,
          note,
          req,
        });
      }

      return saleId;
    });

    const saleId = doReplacement();
    logger.info('[replacement] transaction done', { saleId });

    // syncKegInventory MUST be outside transaction to avoid rollback on failure
    try {
      syncKegInventory();
    } catch (syncErr) {
      logger.error('syncKegInventory failed after replacement', { error: syncErr.message, saleId });
    }

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'replacement', saleId });

    const message = isGift
      ? `Đã đổi ${quantity} bia + tặng uống thử — vỏ keg đã vào kho vỏ rỗng`
      : `Đã đổi ${quantity} bia lỗi cho khách — vỏ đổi đã vào kho vỏ rỗng`;

    logger.info('[replacement] success', { saleId, message });
    res.json({ success: true, id: saleId, message });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Tạo đơn đổi bia thất bại: ' + err.message });
  }
});

// POST /api/sales/:id/return - Trả hàng (hoàn tiền, hoàn kho, điều chỉnh vỏ)
router.post('/:id/return', (req, res) => {
  const saleId = req.params.id;
  const { returnType = 'stock_return', reason, addToInventory = true } = req.body; // 'stock_return' hoặc 'damage_return'
  
  try {
    // Lấy thông tin hóa đơn
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    
    // Kiểm tra nếu đã trả hàng rồi
    if (sale.status === 'returned') {
      return res.status(400).json({ error: 'Hóa đơn này đã được trả hàng' });
    }
    
    // Lấy chi tiết sản phẩm trong hóa đơn
    const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    
    
    if (returnType === 'stock_return') {
      // Trả lại kho - cộng lại tồn kho sản phẩm
      const stmtRestoreStock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
      for (const item of items) {
        stmtRestoreStock.run(item.quantity, item.product_id);
        // Audit log — product stock returned
        const customerName = sale.customer_id
          ? (stmtCustomerName.get(sale.customer_id) || {}).name
          : null;
        AuditService.logStock({
          productId: item.product_id,
          type: 'restore',
          quantity: item.quantity,
          reason: 'return',
          refId: saleId,
          refType: 'sale',
          customerName,
          note: 'Trả hàng hoàn kho',
          req,
        });
      }
    } else if (returnType === 'damage_return') {
      // Bia lỗi - ghi nhận vào bảng hàng lỗi, không cộng kho
      //
      // ⚠️ BUG FIX (2026-11-25): `totalReturnProfit` TRƯỚC đây được cộng ở đây
      // nhưng CHƯA BAO GIỜ khai báo trong handler này (biến cùng tên chỉ tồn
      // tại ở handler `POST /:id/return-items`) → ReferenceError → API trả 500
      // mỗi lần trả bia lỗi, dù DB đã cập nhật stock/damaged.
      //
      // Handler này set `profit = 0` cho đơn (xem UPDATE sales bên dưới) nên
      // lợi nhuận hàng lỗi không cần cộng dồn — chỉ cần ghi nhận kho lỗi.
      for (const item of items) {
        db.prepare('UPDATE products SET damaged_stock = damaged_stock + ? WHERE id = ?').run(item.quantity, item.product_id);
        db.prepare('INSERT INTO damaged_products (product_id, quantity, reason) VALUES (?, ?, ?)').run(
          item.product_id, item.quantity, reason || 'Bia lỗi/hư'
        );
      }
    }
    
    // Cập nhật số vỏ: khách trả lại vỏ đã giao, thu hồi vỏ đã thu trước đó
    const deliverKegs = sale.deliver_kegs || 0;
    const returnKegs = sale.return_kegs || 0;
    
    // Cập nhật tồn kho vỏ của khách hàng nếu có
    if (sale.customer_id) {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id);
      if (customer) {
        // Trừ đi số vỏ đã giao, cộng lại số vỏ đã thu
        updateCustomerKegBalance(sale.customer_id, -deliverKegs, returnKegs);
      }
    }
    
    // THÊM MỚI: Cộng vỏ vào kho vỏ rỗng nếu addToInventory = true
    let inventoryBalance = null;
    if (addToInventory && deliverKegs > 0) {
      // Lấy số vỏ rỗng hiện tại từ keg_stats
      const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
      const newEmpty = (stats?.empty_collected || 0) + deliverKegs;
      
      // Cập nhật kho vỏ rỗng
      db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEmpty);
      
      // Ghi log kho vỏ
        AuditService.logKeg({
          type: 'collect_return',
          quantity: deliverKegs,
          inventoryAfter: 0,
          emptyAfter: newEmpty,
          holdingAfter: 0,
          note: reason || 'Thu vỏ từ đơn trả hàng',
          req,
        });

        inventoryBalance = newEmpty;
    }
    
    // Cập nhật trạng thái hóa đơn với loại return (bao gồm cập nhật lợi nhuận)
    db.prepare("UPDATE sales SET status = 'returned', type = ?, total = 0, profit = 0 WHERE id = ?").run(returnType, saleId);

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'sale_return', saleId });
    res.json({
      success: true,
      message: returnType === 'stock_return' ? 'Đã trả hàng (trả lại kho)' : 'Đã ghi nhận bia lỗi',
      returnedAmount: sale.total,
      returnedItems: items.length,
      returnedKegs: deliverKegs,
      returnType,
      inventoryBalance
    });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message });
    res.status(500).json({ error: 'Trả hàng thất bại' });
  }
});

// POST /api/sales/:id/return-items - Trả một phần hàng (chọn sản phẩm và số lượng)
router.post('/:id/return-items', (req, res) => {
  const saleId = req.params.id;
  const { items: returnItems, returnType = 'stock_return', reason, addToInventory = true } = req.body;
  
  if (!returnItems || !Array.isArray(returnItems) || returnItems.length === 0) {
    return res.status(400).json({ error: 'Danh sách sản phẩm trống' });
  }
  
  try {
    // Lấy thông tin hóa đơn
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    
    // Lấy chi tiết sản phẩm trong hóa đơn
    const saleItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    
    let totalReturnAmount = 0;
    let totalReturnQty = 0;
    let returnedKegs = 0;

    const stmtProductType = db.prepare('SELECT type FROM products WHERE id = ?');
    const stmtStockIn = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
    const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
    for (const returnItem of returnItems) {
      const { productId, quantity } = returnItem;
      
      // Tìm sản phẩm trong hóa đơn
      const saleItem = saleItems.find(si => si.product_id === productId);
      if (!saleItem) {
        return res.status(400).json({ error: 'Sản phẩm không có trong hóa đơn' });
      }
      
      // Kiểm tra số lượng trả không vượt quá số lượng đã mua
      const maxQty = saleItem.quantity;
      if (quantity > maxQty) {
        return res.status(400).json({ error: `Số lượng trả (${quantity}) vượt quá số lượng mua (${maxQty})` });
      }
      
      // Tính tiền hoàn
      const itemAmount = saleItem.price * quantity;
      totalReturnAmount += itemAmount;
      totalReturnQty += quantity;
      // Sổ vỏ CHỈ tính sản phẩm bình (keg) — bia chai nhựa (pet) / hộp (box)
      // không có vỏ bình. Trước đây cộng mọi loại → trả PET vẫn cộng khống vỏ
      // keg vào kho và trừ khống tồn vỏ của khách
      // (xem tests/pet-not-counted-as-keg.test.js).
      const productType = stmtProductType.get(productId);
      if ((productType?.type || 'keg') === 'keg') {
        returnedKegs += quantity;
      }
      
      // Xử lý kho tùy loại return
      if (returnType === 'stock_return') {
        // Trả lại kho - cộng lại tồn kho
        stmtStockIn.run(quantity, productId);
        // Audit log — partial return
        const customerName = sale.customer_id
          ? (stmtCustomerName.get(sale.customer_id) || {}).name
          : null;
        AuditService.logStock({
          productId: productId,
          type: 'restore',
          quantity: quantity,
          reason: 'return',
          refId: saleId,
          refType: 'sale',
          customerName,
          note: 'Trả hàng một phần hoàn kho',
          req,
        });
      } else if (returnType === 'damage_return') {
        // Bia lỗi - ghi nhận vào bảng hàng lỗi
        db.prepare('UPDATE products SET damaged_stock = damaged_stock + ? WHERE id = ?').run(quantity, productId);
        db.prepare('INSERT INTO damaged_products (product_id, quantity, reason) VALUES (?, ?, ?)').run(
          productId, quantity, reason || 'Bia lỗi/hư'
        );
      }
    }
    
    // Số vỏ = đúng số bình (keg) được trả, KHÔNG suy theo tỷ lệ trên tổng số
    // lượng mọi loại sản phẩm (PET trước đây làm phồng số vỏ).
    // Cập nhật tồn kho vỏ của khách hàng
    if (sale.customer_id && returnedKegs > 0) {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id);
      if (customer) {
        updateCustomerKegBalance(sale.customer_id, 0, returnedKegs);
      }
    }
    
    // THÊM MỚI: Cộng vỏ vào kho vỏ rỗng nếu addToInventory = true
    let inventoryBalance = null;
    if (addToInventory && returnedKegs > 0) {
      // Lấy số vỏ rỗng hiện tại từ keg_stats
      const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
      const newEmpty = (stats?.empty_collected || 0) + returnedKegs;
      
      // Cập nhật kho vỏ rỗng
      db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEmpty);
      
      // Ghi log kho vỏ
      AuditService.logKeg({
        type: 'collect_return',
        quantity: returnedKegs,
        inventoryAfter: 0,
        emptyAfter: newEmpty,
        holdingAfter: 0,
        note: reason || 'Thu vỏ từ đơn trả hàng',
        req,
      });

      inventoryBalance = newEmpty;
    }
    
    // Cập nhật hóa đơn gốc: trừ tiền, trừ lợi nhuận và đánh dấu có partial return
    const currentReturnAmount = sale.returned_amount || 0;
    const currentReturnQty = sale.returned_quantity || 0;
    const currentReturnProfit = sale.returned_profit || 0;
    
    // Tính lợi nhuận của hàng trả
    let totalReturnProfit = 0;
    for (const returnItem of returnItems) {
      const saleItem = saleItems.find(si => si.product_id === returnItem.productId);
      if (saleItem) {
        const ratio = returnItem.quantity / saleItem.quantity;
        totalReturnProfit += (saleItem.profit || 0) * ratio;
      }
    }
    
    db.prepare(`
      UPDATE sales 
      SET total = total - ?, 
          profit = profit - ?,
          returned_amount = ?,
          returned_quantity = ?,
          returned_profit = ?,
          status = CASE WHEN (returned_amount + ?) >= total THEN 'returned' ELSE status END
      WHERE id = ?
    `).run(
      totalReturnAmount, 
      totalReturnProfit,
      currentReturnAmount + totalReturnAmount, 
      currentReturnQty + totalReturnQty,
      currentReturnProfit + totalReturnProfit,
      totalReturnAmount, 
      saleId
    );

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'partial_return', saleId });
    res.json({
      success: true,
      message: returnType === 'stock_return' ? 'Đã trả hàng (trả lại kho)' : 'Đã ghi nhận bia lỗi',
      returnedAmount: totalReturnAmount,
      returnedQuantity: totalReturnQty,
      returnedKegs,
      inventoryBalance
    });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message });
    res.status(500).json({ error: 'Trả hàng thất bại: ' + err.message });
  }
});

// GET /api/export - Backup: full export of all sales and sale_items
// DELETE /api/sales/:id - Xóa hóa đơn và hoàn kho (SOFT-DELETE)
router.delete('/:id', (req, res) => {
  const saleId = req.params.id;
  logger.info('[ORDER DELETE] 🚀 DELETE /api/sales/' + saleId + ' called');

  try {
    const result = deleteSaleRestoringInventory(saleId);

    if (!result.ok) {
      if (result.code === 'not_found') {
        logger.info('[ORDER DELETE] ❌ Sale not found:', saleId);
        return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
      }
      if (result.code === 'already_deleted') {
        logger.info('[ORDER DELETE] ⚠️ Sale already deleted:', saleId);
        return res.status(400).json({ error: 'Hóa đơn đã được xóa trước đó' });
      }
      if (result.code === 'returned') {
        logger.info('[ORDER DELETE] ⚠️ Sale already returned:', saleId);
        return res.status(400).json({ error: 'Hóa đơn đã được trả hàng trước đó' });
      }
      if (result.code === 'transaction_failed') {
        logger.info('[ORDER DELETE] ❌ Transaction failed:', saleId);
        return res.status(500).json({ error: 'Xóa hóa đơn thất bại - transaction error' });
      }
      return res.status(500).json({ error: 'Xóa hóa đơn thất bại' });
    }

    // ── Hoàn công nợ nếu đơn có ghi nợ ──────────────────────
    // SỔ CÔNG NỢ: tạo bút toán REVERSAL (KHÔNG xoá bút toán gốc).
    const saleBeforeDelete = db
      .prepare('SELECT customer_id FROM sales WHERE id = ?')
      .get(saleId);
    if (saleBeforeDelete && saleBeforeDelete.customer_id) {
      const debtResult = DebtService.reverseDebtForSale(parseInt(saleId, 10));
      if (debtResult.success && debtResult.refundedAmount > 0) {
        logger.info('[ORDER DELETE] Debt reversed for sale', saleId, ':', debtResult.refundedAmount);
        const io = req.app.get('io');
        if (io) {
          io.to('admin').emit('debt:updated', {
            customerId: saleBeforeDelete.customer_id,
            action: 'reversed',
            saleId: parseInt(saleId, 10),
            refundedAmount: debtResult.refundedAmount,
          });
        }
      }
    }

    // CRITICAL: Emit events để tất cả clients refresh
    logger.info('[ORDER DELETE] ✅ Emitting events after successful soft-delete');
    socketServer.emitOrderDeleted(parseInt(saleId, 10));
    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'sale_deleted', saleId: parseInt(saleId, 10) });

    res.json({ success: true, message: 'Đã xóa hóa đơn và hoàn kho', saleId: parseInt(saleId, 10) });
  } catch (err) {
    logger.error('Delete sale error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Xóa hóa đơn thất bại: ' + err.message });
  }
});

// GET /api/sales/archived - Get archived sales
router.get('/archived/list', (req, res) => {
  try {
    const sales = db.prepare(`
      SELECT s.*, COALESCE(c.name, 'Khách lẻ') as customer_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      WHERE s.archived = 1
      ORDER BY datetime(s.date) DESC
    `).all();
    res.json(sales);
  } catch (err) {
    logger.error('Error fetching archived sales', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách hóa đơn đã xóa' });
  }
});

// POST /api/sales/:id/restore - Restore archived sale
router.post('/:id/restore', (req, res) => {
  const saleId = req.params.id;

  try {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND archived = 1').get(saleId);
    if (!sale) {
      return res.status(404).json({ error: 'Không tìm thấy hóa đơn đã xóa' });
    }

    // Restore archived sale
    db.prepare('UPDATE sales SET archived = 0 WHERE id = ?').run(saleId);

    // B9: Dọn phiếu giao "mồ" còn sót từ lần xoá trước.
    // Khi đơn bị xoá, `saleDelete.js` đã xoá delivery_records → nhưng với dữ
    // liệu cũ (trước khi có fix) thì dr còn tồn tại với status='DELIVERED'.
    // → Sau khi khôi phục, trang Giao hàng vẫn lọc đơn này đi (đơn KHÔNG hiện)
    // trong khi trang Admin ĐÃ hiện → LỆCH 2 TRANG.
    // Fix: xoá phiếu giao cũ + reset delivery_status của đơn.
    try {
      const drIds = db
        .prepare('SELECT id FROM delivery_records WHERE sale_id = ?')
        .all(saleId)
        .map((r) => r.id);
      const stmtDelDrItems = db.prepare('DELETE FROM delivery_record_items WHERE delivery_id = ?');
      const stmtDelDrEvents = db.prepare('DELETE FROM delivery_events WHERE delivery_id = ?');
      for (const drId of drIds) {
        stmtDelDrItems.run(drId);
        stmtDelDrEvents.run(drId);
      }
      if (drIds.length) {
        db.prepare('DELETE FROM delivery_records WHERE sale_id = ?').run(saleId);
      }
      db.prepare('UPDATE sales SET delivery_status = NULL WHERE id = ?').run(saleId);
      if (drIds.length) {
        logger.info('[Sales] Cleaned stale delivery_records on restore:', saleId, drIds.length);
      }
    } catch (drErr) {
      logger.error('[Sales] Clean delivery_records on restore error:', drErr.message);
    }

    // B8: Rebuild customer_monthly_stats sau khi restore để đảm bảo
    //     purchased_liters đồng bộ với sales.archived = 0.
    //     Không ghi đè reward_claimed (sync-volume đã có logic backup).
    if (sale.customer_id && sale.type === 'sale') {
      try {
        // ⚠️ Parse thẳng 'YYYY-MM-DD' (tháng nghiệp vụ của đơn), KHÔNG dùng
        //    new Date(...) vì phụ thuộc múi giờ máy chủ.
        const saleParts = String(sale.date || '').split('-');
        const year = Number(saleParts[0]);
        const month = Number(saleParts[1]);

        // Backup reward_claimed
        const backup = db.prepare(`
          SELECT customer_id, year, month, reward_claimed, reward_claimed_at,
                 reward_claimed_liters, reward_claimed_sale_id
          FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?
        `).get(sale.customer_id, year, month);

        // Xóa stats của tháng đó
        db.prepare(`
          DELETE FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?
        `).run(sale.customer_id, year, month);

        // Tính lại từ sales (chia vàng/đen bằng PromotionService.classifyBeer
        // để khớp đúng quy tắc với lúc tạo đơn / sync-volume).
        const rows = db.prepare(`
          SELECT p.name AS product_name, ${PAID_QUANTITY_SQL} AS quantity
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          JOIN products p ON p.id = si.product_id
          WHERE s.customer_id = ?
            AND s.archived = 0
            AND s.type = 'sale'
            AND si.price > 0
            AND p.type = 'keg'
            AND CAST(strftime('%Y', s.date) AS INTEGER) = ?
            AND CAST(strftime('%m', s.date) AS INTEGER) = ?
            AND ${PreOrderSQL.COUNTED_FILTER}
        `).all(sale.customer_id, year, month);

        let total = 0, yellow = 0, black = 0;
        for (const r of rows) {
          const q = Number(r.quantity) || 0;
          total += q;
          if (PromotionService.classifyBeer(r.product_name) === 'black') black += q;
          else yellow += q;
        }
        db.prepare(`
          INSERT INTO customer_monthly_stats (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(sale.customer_id, year, month, total, yellow, black);

        // Restore reward_claimed
        if (backup && backup.reward_claimed) {
          db.prepare(`
            UPDATE customer_monthly_stats SET
              reward_claimed = ?,
              reward_claimed_at = ?,
              reward_claimed_liters = ?,
              reward_claimed_sale_id = ?
            WHERE customer_id = ? AND year = ? AND month = ?
          `).run(
            backup.reward_claimed,
            backup.reward_claimed_at,
            backup.reward_claimed_liters,
            backup.reward_claimed_sale_id,
            sale.customer_id, year, month
          );
        }

        // Cập nhật customers.monthly_purchased_liters (bộ đếm THÁNG HIỆN TẠI)
        const nowParts = db.getVietnamDateStr().split('-');
        const isCurrentMonth = Number(nowParts[0]) === year && Number(nowParts[1]) === month;
        if (isCurrentMonth) {
          db.prepare('UPDATE customers SET monthly_purchased_liters = ? WHERE id = ?')
            .run(total, sale.customer_id);
        }

        logger.info('[Sales] Restored stats for customer', { saleId, customerId: sale.customer_id, year, month, total, yellow, black });
      } catch (statsErr) {
        logger.error('Restore stats error', { error: statsErr.message, saleId });
        // Không fail restore vì lỗi stats - log và tiếp tục
      }
    }

    logger.info('[Sales] Restored from archive', { saleId });
    socketServer.emitOrderCreated(sale);
    res.json({ success: true, message: 'Đã khôi phục hóa đơn', archived: false });
  } catch (err) {
    logger.error('Restore sale error', { error: err.message });
    res.status(500).json({ error: 'Khôi phục hóa đơn thất bại' });
  }
});

// PUT /api/sales/:id - Cập nhật hóa đơn
router.put('/:id', (req, res) => {
  const saleId = req.params.id;
  logger.info(`[api/sales] PUT /${saleId} called, body has items=${Array.isArray(req.body?.items) ? req.body.items.length : 'N/A'}`);
  const { items, customerId } = req.body;

  try {
    const currentSale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!currentSale) {
      logger.warn(`[api/sales] Sale not found: ${saleId}`);
      return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    }
    logger.info(`[api/sales] Sale found: type=${currentSale.type}, current total=${currentSale.total}`);

    // P0.2: Chặn sửa đơn có MONTHLY_BONUS / NEW_SHOP_BONUS để bảo toàn reward_history,
    //        customer_monthly_stats, stock và promo_type. Nếu cần sửa, phải xóa đơn rồi tạo lại.
    const isMonthlyBonus =
      currentSale.promo_type === 'MONTHLY_BONUS' ||
      currentSale.promo_type === 'NEW_SHOP_BONUS' ||
      (currentSale.reward_liters_used || 0) > 0 ||
      (currentSale.note && /Trả\s+(thưởng sản lượng|Thưởng quán mới)\s+tháng\s+\d+\/\d+/i.test(currentSale.note));
    if (isMonthlyBonus) {
      logger.warn(`[api/sales] Refuse to edit MONTHLY_BONUS sale ${saleId}`);
      return res.status(400).json({
        error: 'Đơn hàng đã gắn thưởng sản lượng, không thể sửa. Vui lòng xóa đơn rồi tạo lại.',
        code: 'MONTHLY_BONUS_PROTECTED'
      });
    }

    // ── KHOÁ THEO NGÀY GIAO (2026-11-27) ────────────────────────────────
    // Đơn đã giao/đã thu vỏ qua nhiều ngày → KHÔNG được sửa (kể cả số vỏ
    // giao/thu trong `deliver_kegs` / `return_kegs`).
    // Quản lý (ADMIN/MANAGER) vượt khoá được với `force: true`.
    {
      const DeliveryService = require('../../src/services/DeliveryService');
      const linked = db
        .prepare('SELECT * FROM delivery_records WHERE sale_id = ? ORDER BY id DESC LIMIT 1')
        .get(saleId);
      if (linked) {
        const force = req.body && req.body.force === true;
        const editCheck = DeliveryService.canEditConfirmed(linked, req.user, { force });
        if (!editCheck.allowed) {
          logger.warn('[api/sales] PUT blocked — date lock', {
            saleId,
            deliveryId: linked.id,
            code: editCheck.code,
          });
          return res.status(403).json({
            error: editCheck.error,
            code: editCheck.code,
            deliveryDate: editCheck.deliveryDate,
            daysPassed: editCheck.daysPassed,
          });
        }
      }
    }

    const oldItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);

    // ⚠️ Khách HIỆU LỰC của đơn: ưu tiên `customerId` trong body, nếu không có
    //    thì dùng khách HIỆN TẠI của đơn. Client cũ / một số màn (tài xế) có thể
    //    không gửi `customerId` → trước đây đơn bị ghi customer_id = NULL, bỏ
    //    qua điều chỉnh sản lượng tháng và không áp thưởng.
    const effectiveCustomerId = customerId || currentSale.customer_id || null;

    // ⚠️ Sản lượng mua CŨ (theo `paid_quantity`) — PHẢI tính TRƯỚC khi xóa
    //    `sale_items` cũ (dùng để hoàn lại sản lượng tháng khi sửa đơn).
    //
    //    Cùng quy tắc với `saleDelete.js` / `PAID_QUANTITY_SQL` (SSOT):
    //      - Dòng CÓ thưởng → CHỈ `paid_quantity` (có thể = 0 khi thưởng trọn).
    //        Nếu fallback `quantity` sẽ TRỪ THỪA sản lượng chưa từng được cộng.
    //      - Dòng thường → `paid_quantity`, fallback `quantity` (dữ liệu legacy).
    const oldPaidRows = db.prepare(`
      SELECT si.paid_quantity, si.reward_quantity, si.reward_source,
             si.quantity, p.name AS product_name, p.type
      FROM sale_items si
      LEFT JOIN products p ON p.id = si.product_id
      WHERE si.sale_id = ? AND si.price > 0
    `).all(saleId);
    let oldPaid = 0;
    let oldYellow = 0;
    let oldBlack = 0;
    for (const it of oldPaidRows) {
      if (it.type && it.type !== 'keg') continue;
      const hasReward = it.reward_source !== null && it.reward_source !== undefined
        || (Number(it.reward_quantity) || 0) > 0;
      const q = hasReward
        ? (Number(it.paid_quantity) || 0)
        : ((Number(it.paid_quantity) || 0) || (Number(it.quantity) || 0));
      if (q <= 0) continue;
      oldPaid += q;
      if (PromotionService.classifyBeer(it.product_name) === 'black') oldBlack += q;
      else oldYellow += q;
    }

    // ⚠️ DECISION-01 BP-BIZ-02: hoàn kho cũ + `DELETE FROM sale_items` đã được
    //    CHUYỂN xuống trong `applyUpdate()` (transaction) — validate TRƯỚC, mutate SAU.

    // ── CHUẨN BỊ DÒNG SẢN PHẨM MỚI ──────────────────────────────
    // Resolve sản phẩm + giá TRƯỚC khi tính kha trừ thưởng (SSOT: RewardEngine).
    const preparedItems = [];
    for (const item of items || []) {
      const queryKey = item.productId || item.productSlug;
      const product = resolveProduct(queryKey);
      if (!product) {
        logger.warn(`[api/sales] Product not found: ${queryKey}`);
        return res.status(400).json({ error: 'Không tìm thấy sản phẩm: ' + queryKey });
      }
      // Luôn dùng item.price từ frontend — đây là giá đã được UI tính theo khách hàng
      const price = item.price || product.sell_price || 0;
      preparedItems.push({
        productId: product.id,
        productSlug: product.slug,
        productName: product.name,
        quantity: Math.max(0, Number(item.quantity) || 0),
        price,
        cost_price: product.cost_price || 0,
        type: product.type || 'keg',
      });
    }

    // ========== KHA TRUOT BIA THUONG (SSOT: RewardEngine) ==========
    // ⚠️ Mô hình mới (2026-12-01): khi SỬA đơn cũng phải áp dụng công thức
    //    như lúc TẠO đơn, nếu không:
    //      - doanh thu/cong no tinh tren `quantity` (dinh tinh) ≠ `paid_quantity`
    //      - xuat kho khong dung so luong GIAO thuc te
    //    Đơn đã gắn thưởng bị chặn sửa ở trên (MONTHLY_BONUS_PROTECTED)
    //    → đơn sửa được luôn là đơn CHƯA gắn thưởng.
    const rewardEntitlements = customerId
      ? RewardEngine.resolveEntitlements(customerId)
      : { yellowReward: 0, blackReward: 0, totalReward: 0 };

    const planned = preparedItems.map((it) => ({
      ...it,
      paidQuantity: it.quantity,
      purchasedQuantity: it.quantity,
      deliveredQuantity: it.quantity,
      rewardQuantity: 0,
    }));

    if (rewardEntitlements.totalReward > 0) {
      const plan = RewardEngine.applyToOrderItems(preparedItems, rewardEntitlements);
      // Ghép 1-1 theo thứ tự (computeOrderRewardPlan giữ nguyên thứ tự dòng gốc).
      plan.items.forEach((p, idx) => {
        const base = planned[idx];
        if (!base) return;
        base.paidQuantity = p.paidQuantity;
        base.purchasedQuantity = p.purchasedQuantity;
        base.deliveredQuantity = p.deliveredQuantity;
        base.rewardQuantity = p.rewardQuantity;
        base.beerType = p.beerType;
      });
    }

    planned.splice(0, planned.length, ...mergeImmediateGifts(planned, effectiveCustomerId || customerId, currentSale.date, currentSale.id));

    // ── TÍNH TỔNG / LỢI NHUẬN (thuần tính toán, ngoài transaction) ──
    let newTotal = 0;
    let newProfit = 0;
    for (const item of planned) {
      const costPrice = item.cost_price || 0;
      newTotal += item.price * item.paidQuantity;
      newProfit += (item.price - costPrice) * item.paidQuantity;
    }

    // ── XỬ LÝ KHUYẾN MÃI QUÁN MỚI (nếu có) ─────────────────
    // QUY TẮC 2026-11-23: KHÔNG tặng ngay khi sửa đơn.
    // Thưởng quán mới được trả ở ĐƠN ĐẦU TIÊN THÁNG KẾ TIẾP (như thưởng doanh số).
    // Nếu sửa đơn vẫn cộng lít tặng → tặng trùng (đã xảy ra ở đơn 1145).
    let promoInfo = null;
    if (customerId) {
      const newShopCheck = PromotionService.isNewShopEligible(customerId);
      if (newShopCheck.eligible) {
        // Chỉ giữ nhãn `NEW_SHOP`, KHÔNG cộng lít tặng / KHÔNG trừ kho.
        promoInfo = { freeGold: 0, freeBlack: 0, totalFree: 0, promoType: 'NEW_SHOP' };
      }
    }

    // ── SẢN LƯỢNG MUA THÁNG (tính trước — ghi trong transaction) ─────────
    // ⚠️ Sửa đơn phải cập nhật lại sản lượng tháng theo `paid_quantity`
    //    (phần TÍNH TIỀN), giống lúc tạo đơn. Nếu không, sản lượng tháng
    //    sẽ lệch với đơn → tính thưởng sai tier.
    //
    // ⚠️ Khách của đơn: ưu tiên `customerId` trong body, nếu không có thì
    //    dùng khách HIỆN TẠI của đơn.
    let statsDelta = null;
    if (effectiveCustomerId && currentSale.type === 'sale') {
      // ⚠️ Phải dùng THÁNG NGHIỆP VỤ CỦA ĐƠN (`sales.date`), KHÔNG phải tháng
      //    hiện tại: sửa đơn của tháng cũ mà trừ vào tháng hiện tại thì số liệu
      //    tháng hiện tại bị sai và không bao giờ trả lại được (MAX(0, ...)).
      //    Parse thẳng chuỗi 'YYYY-MM-DD' để tránh lệch múi giờ.
      const saleParts = String(currentSale.date || '').split('-');
      const bizYear = Number(saleParts[0]);
      const bizMonth = Number(saleParts[1]);
      // ⚠️ Bộ đếm `customers.monthly_purchased_liters` là của THÁNG NGHIỆP VỤ
      //    hiện tại (lúc tạo đơn dùng `getBusinessDateStr`), không phải tháng
      //    lịch → so sánh cùng nguồn để không lệch quanh mốc 19:00.
      const nowParts = db.getBusinessDateStr().split('-');
      const isCurrentMonth =
        bizYear === Number(nowParts[0]) &&
        bizMonth === Number(nowParts[1]);

      // ⚠️ Đơn đặt trước CHƯA release: lúc tạo KHÔNG cộng sản lượng (chỉ cộng
      //    khi PreOrderService release). Sửa đơn lúc này cũng KHÔNG được đụng
      //    vào sản lượng, nếu không sẽ cộng đôi khi release.
      const isPendingPreorder = currentSale.preorder_status === 'SCHEDULED';

      let newPaid = 0;
      let newYellow = 0;
      let newBlack = 0;
      for (const it of planned) {
        if (it.type !== 'keg') continue;
        const q = Number(it.paidQuantity) || 0;
        if (q <= 0) continue;
        newPaid += q;
        if (PromotionService.classifyBeer(it.productName) === 'black') newBlack += q;
        else newYellow += q;
      }
      if (!isPendingPreorder) {
        statsDelta = {
          customerId: effectiveCustomerId,
          // Đơn cũ thuộc khách CŨ → hoàn sản lượng vào đúng khách đó.
          oldCustomerId: currentSale.customer_id || effectiveCustomerId,
          bizYear, bizMonth, newPaid, newYellow, newBlack, isCurrentMonth,
        };
      } else {
        logger.info('[SALE UPDATE] pre-order chưa release — không điều chỉnh sản lượng tháng', { saleId });
      }
    }

    /**
     * SSOT (DECISION-01 BP-BIZ-02): MUTATION phai ATOMIC.
     *
     * Truoc day handler khong co transaction bao quanh: hoan kho → xoa
     * `sale_items` → tru kho → insert `sale_items`. Mot loi giua chung
     * (VD. constraint, exception) lam ton kho va `sale_items` LECH NHAU.
     *
     * `db.transaction()` cua better-sqlite3 tu dong rollback toan bo neu
     * function throw.
     *
     * LƯU Ý: validate (resolve sản phẩm) đã chạy TRƯỚC khối này → request
     * sai trả 400 mà KHÔNG đụng vào dữ liệu.
     */
    let kegUpdate = null;
    const applyUpdate = db.transaction(() => {
      // ── HOÀN KHO CŨ ──
      // ⚠️ SSOT (2026-12-01): hoàn kho theo `delivered_quantity` (số lượng THỰC
      // TẾ giao), KHÔNG phải `quantity` (số lượng khách đặt) — vì bia thưởng
      // có thể vượt số đặt → trả kho đúng số lượng đã xuất.
      const stmtRestoreStock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      if (currentSale.type === 'sale') {
        for (const item of oldItems) {
          const restoreQty = Number(item.delivered_quantity) || Number(item.quantity) || 0;
          if (restoreQty > 0) {
            stmtRestoreStock.run(restoreQty, item.product_id);
          }
        }
      }

      // ── XÓA sale_items CŨ ──
      db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(saleId);

      // ── TRỪ KHO + INSERT sale_items MỚI ──
      const stmtStockOut = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
      const stmtInsertItem = db.prepare(`INSERT INTO sale_items
          (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time,
           paid_quantity, reward_quantity, reward_source, delivered_quantity)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const item of planned) {
        const product = { id: item.productId, slug: item.productSlug, cost_price: item.cost_price };

        // Trừ kho theo SỐ LƯỢNG GIAO THỰC TẾ (deliveredQuantity) — SSOT.
        if (currentSale.type === 'sale') {
          const stockOut = Number(item.deliveredQuantity) || 0;
          if (stockOut > 0) {
            stmtStockOut.run(stockOut, product.id);
          }
        }

        const costPrice = item.cost_price || 0;
        // Lợi nhuận tính trên phần TÍNH TIỀN (không tính lợi nhuận trên bia thưởng).
        const itemProfit = (item.price - costPrice) * item.paidQuantity;

        stmtInsertItem.run(
            saleId, product.id, product.slug, item.quantity, item.price, costPrice, itemProfit, item.price,
            item.paidQuantity, item.rewardQuantity,
            item.rewardSource || (item.rewardQuantity > 0 ? 'MONTHLY_BONUS' : null),
            item.deliveredQuantity
          );
      }

      // ── CẬP NHẬT VỎ BÌNH NẾU THAY ĐỔI ──────────────────────────────
      // Chỉ xử lý với đơn bán (type === 'sale')
      if (currentSale.type === 'sale') {
        // Tính số vỏ mới = tổng lít bia (không tính PET) trong sale_items MỚI.
        // ⚠️ Đọc từ DB (sau khi đã insert items) để số vỏ giao luôn khớp với
        //    số bia thực tế của đơn.
        // ⚠️ SSOT: số vỏ giao = số lượng THỰC TẾ GIAO = SUM(`delivered_quantity`)
        //    (KHÔNG phải sản lượng mua `paid_quantity` — bia thưởng vượt số đặt
        //    vẫn phải giao).
        const newKegQty = db.prepare(`
          SELECT COALESCE(SUM(COALESCE(si.delivered_quantity, si.quantity)), 0) AS qty
          FROM sale_items si
          LEFT JOIN products p ON p.id = si.product_id
          WHERE si.sale_id = ? AND p.type = 'keg'
        `).get(saleId).qty;

        const oldDeliverKegs = currentSale.deliver_kegs || 0;
        const oldReturnKegs  = currentSale.return_kegs || 0;
        const deltaDeliver = newKegQty - oldDeliverKegs;

        if (deltaDeliver !== 0) {
          // Tồn vỏ hiện tại của khách (đơn khách lẻ không theo dõi balance → 0)
          let currentKegBalance = 0;
          if (effectiveCustomerId) {
            const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(effectiveCustomerId);
            currentKegBalance = customer ? (customer.keg_balance || 0) : 0;
          }
          const newKegBalance = effectiveCustomerId ? (currentKegBalance + deltaDeliver) : 0;

          // 1. Cập nhật đơn hàng với số vỏ mới
          db.prepare('UPDATE sales SET deliver_kegs = ?, return_kegs = ?, keg_balance_after = ? WHERE id = ?')
            .run(newKegQty, oldReturnKegs, newKegBalance, saleId);

          // 2. Cập nhật balance khách
          if (effectiveCustomerId) {
            updateCustomerKegBalance(effectiveCustomerId, deltaDeliver, 0);
          }

          // 3. Cập nhật keg_stats.inventory = inventory - delta (vỏ giao thêm → kho giảm)
          // Cho phép inventory âm (bán âm kho)
          const stats = db.prepare('SELECT inventory FROM keg_stats WHERE id = 1').get();
          const currentInventory = stats?.inventory || 0;
          const newInventory = currentInventory - deltaDeliver;
          db.prepare('UPDATE keg_stats SET inventory = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
            .run(newInventory);

          kegUpdate = { deltaDeliver, newKegQty, newKegBalance };
        }

        // Ghi nhận first_order_date nếu đây là đơn đầu tiên của khách
        if (effectiveCustomerId) {
          PromotionService.setFirstOrderDate(effectiveCustomerId);
        }
      }

      // ── CẬP NHẬT hóa đơn ──
      // ⚠️ `customer_id` = khách HIỆU LỰC (body hoặc khách hiện tại của đơn) —
      //    không được ghi NULL chỉ vì client cũ không gửi `customerId`.
      db.prepare('UPDATE sales SET customer_id = ?, total = ?, profit = ?, promo_type = ?, promo_free_liters = ? WHERE id = ?')
        .run(effectiveCustomerId, newTotal, newProfit, promoInfo ? promoInfo.promoType : null, promoInfo ? promoInfo.totalFree : 0, saleId);

      // ── CẬP NHẬT sản lượng tháng (SSOT) ──
      if (statsDelta) {
        try {
          const statsCustomerId = statsDelta.customerId;
          const oldCustomerId = statsDelta.oldCustomerId || statsCustomerId;
          // 1. Hoàn lại phần sản lượng cũ (theo `paid_quantity` của dòng CŨ)
          if (oldPaid > 0) {
            // Bộ đếm `customers.monthly_purchased_liters` chỉ đại diện THÁNG
            // HIỆN TẠI → chỉ trừ khi đơn thuộc tháng hiện tại.
            if (statsDelta.isCurrentMonth) {
              db.prepare('UPDATE customers SET monthly_purchased_liters = MAX(0, monthly_purchased_liters - ?) WHERE id = ?')
                .run(oldPaid, oldCustomerId);
            }
            PromotionService.updateCustomerMonthlyStats(oldCustomerId, -oldPaid, statsDelta.bizYear, statsDelta.bizMonth, -oldYellow, -oldBlack);
          }

          // 2. Cộng lại phần sản lượng MỚI
          if (statsDelta.newPaid > 0) {
            if (statsDelta.isCurrentMonth) {
              db.prepare('UPDATE customers SET monthly_purchased_liters = monthly_purchased_liters + ? WHERE id = ?')
                .run(statsDelta.newPaid, statsCustomerId);
            }
            PromotionService.updateCustomerMonthlyStats(statsCustomerId, statsDelta.newPaid, statsDelta.bizYear, statsDelta.bizMonth, statsDelta.newYellow, statsDelta.newBlack);
          }
        } catch (statsErr) {
          logger.error('[SALE UPDATE] Monthly stats error', { error: statsErr.message, saleId });
        }
      }
    });

    applyUpdate();

    // ⚠️ Side-effect ngoài DB (không rollback được) → đặt SAU transaction.
    if (kegUpdate) {
      logger.info(`[SALE UPDATE] Keg balance: customer=${effectiveCustomerId}, delta=${kegUpdate.deltaDeliver}, newBalance=${kegUpdate.newKegBalance}`);
      const io = req.app.get('io');
      if (io) io.to('admin').emit('keg:updated', {});
    }

    // ── GHI NHẬN THƯỞNG (nếu đơn sửa được áp dụng thưởng) ──────────────
    // ⚠️ Sửa đơn cũng có thể là "đơn hàng đầu tiên" của kỳ thưởng → nếu đã
    //    áp thưởng vào `sale_items` thì PHẢI ghi `reward_history`, nếu không
    //    khách sẽ bị trả thưởng lần 2 ở đơn tiếp theo (query chống trùng dựa
    //    trên `reward_history`).
    if (effectiveCustomerId && rewardEntitlements.totalReward > 0) {
      const rewardAppliedToItems = planned.some((it) => (Number(it.rewardQuantity) || 0) > 0);
      if (rewardAppliedToItems) {
        const rewardInfo = PromotionService.getRewardForPrevMonth(effectiveCustomerId);
        if (rewardInfo && rewardInfo.eligible && rewardInfo.rewardLiters > 0) {
          const claim = RewardEngine.recordClaim(effectiveCustomerId, saleId, {
            yellowReward: rewardInfo.yellowReward,
            blackReward: rewardInfo.blackReward,
            tier: rewardInfo.tier,
            month: rewardInfo.rewardMonth,
            year: rewardInfo.rewardYear,
            source: rewardInfo.mode === 'NEW_SHOP' ? 'NEW_SHOP_BONUS' : 'MONTHLY_BONUS',
          });
          if (claim && claim.success) {
            logger.info('[api/sales] Đã ghi nhận thưởng khi sửa đơn', {
              saleId, customerId, rewardLiters: rewardInfo.rewardLiters,
            });
          }
        }
      }
    }
    recordDeferredFor(effectiveCustomerId, saleId);

    // ── ĐỒNG BỘ PHIẾU GIAO (delivery_records) với đơn vừa sửa ────────────
    // ⚠️ QUAN TRỌNG: Trang Giao hàng của tài xế hiển thị "Cần giao: N"
    // lấy từ `delivery_record_items.expected_quantity` — bản SAO CHÉP tại thời
    // điểm phiếu giao được tạo. Nếu Admin sửa đơn (đổi số lượng) mà KHÔNG
    // cập nhật lại bảng này → tài xế vẫn thấy số lượng CŨ → giao thiếu/thừa.
    //
    // → Đồng bộ `expected_quantity` theo sale_items mới, và cập nhật
    //   `delivery_records.expected_kegs` cho khớp.
    try {
      const DeliveryService = require('../../src/services/DeliveryService');
      DeliveryService.syncRecordWithSaleItems(saleId);
    } catch (syncErr) {
      logger.error('[SALE UPDATE] Sync delivery items error', { error: syncErr.message, saleId });
    }

    // ── Điều chỉnh công nợ nếu đơn có ghi nợ ─────────────────
    // Dùng SỔ CÔNG NỢ (ledger): tạo bút toán ADJUSTMENT gắn với đơn,
    // KHÔNG sửa/xoá bút toán gốc. Chỉ áp dụng khi đơn đã ghi công nợ
    // (tức đã DELIVERED và đã có bút toán ORDER_DEBT).
    if (effectiveCustomerId && newTotal !== currentSale.total) {
      try {
        const debtAdjust = require('../../src/services/debt/DebtOrderIntegration').adjustOrderDebtAfterChange(
          saleId,
          {
            actor: (req.user && req.user.username) || 'system',
            reason: `Sửa đơn #${saleId}: ${newTotal - currentSale.total > 0 ? '+' : ''}${newTotal - currentSale.total}`,
          }
        );
        if (debtAdjust && debtAdjust.success && !debtAdjust.skipped) {
          logger.info('[SALE UPDATE] Debt adjusted for sale', saleId, ': diff=', debtAdjust.diff);
          const io = req.app.get('io');
          if (io) {
            io.to('admin').emit('debt:updated', {
              customerId: effectiveCustomerId,
              newDebt: debtAdjust.balanceAfter,
              action: 'adjusted',
              saleId: parseInt(saleId),
            });
          }
        }
      } catch (debtErr) {
        logger.error('[SALE UPDATE] Debt adjust error:', debtErr.message);
      }
    }

    // Emit socket event để UI refresh
    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('keg:updated', {});
      io.to('admin').emit('sale:updated', { saleId: parseInt(saleId) });
    }

    const updatedSale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    logger.info(`[api/sales] Sale updated successfully: id=${saleId}, newTotal=${newTotal}, deliver_kegs=${updatedSale.deliver_kegs}`);
    socketServer.emitOrderUpdated(updatedSale);
    res.json({ success: true, total: newTotal, profit: newProfit, deliver_kegs: updatedSale.deliver_kegs });
  } catch (err) {
    logger.error('Update sale error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Cập nhật thất bại: ' + err.message });
  }
});

// POST /api/sales/:id/restore-inventory - Hoàn kho cho đơn hàng đã xóa (archived)
router.post('/:id/restore-inventory', (req, res) => {
  const saleId = req.params.id;

  try {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) {
      return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    }

    // Kiểm tra xem đơn đã hoàn kho chưa (archived = 1)
    if (sale.archived !== 1) {
      return res.status(400).json({ error: 'Chỉ áp dụng cho đơn hàng đã xóa (archived)' });
    }

    const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    if (items.length === 0) {
      return res.status(400).json({ error: 'Không có sản phẩm trong đơn hàng này' });
    }

    // Hoàn kho sản phẩm
    const restoreTx = db.transaction(() => {
      const stmtStockIn = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
      for (const item of items) {
        stmtStockIn.run(item.quantity, item.product_id);

        // Ghi audit log
        const customer = sale.customer_id
          ? stmtCustomerName.get(sale.customer_id)
          : null;
        AuditService.logStock({
          productId: item.product_id,
          type: 'restore',
          quantity: item.quantity,
          reason: 'manual_restore',
          refId: saleId,
          refType: 'sale',
          customerName: customer ? customer.name : null,
          note: 'Hoàn kho thủ công cho đơn đã xóa',
          req,
        });
      }
    });

    restoreTx();

    logger.info('[Sales] Restored inventory for archived sale', { saleId, itemsCount: items.length });
    res.json({
      success: true,
      message: `Đã hoàn kho ${items.length} sản phẩm cho đơn hàng #${saleId}`,
      restoredItems: items.length
    });
  } catch (err) {
    logger.error('Restore inventory error', { error: err.message });
    res.status(500).json({ error: 'Hoàn kho thất bại: ' + err.message });
  }
});

// PATCH /api/sales/:id/payment-status - Update payment_status only
router.patch('/:id/payment-status', (req, res) => {
  const saleId = req.params.id;
  const { payment_status } = req.body;

  if (!['paid', 'partial', 'unpaid'].includes(payment_status)) {
    return res.status(400).json({ error: 'payment_status phải là paid, partial hoặc unpaid' });
  }

  try {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) {
      return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    }

    db.prepare('UPDATE sales SET payment_status = ? WHERE id = ?').run(payment_status, saleId);

    res.json({ success: true, message: 'Đã cập nhật trạng thái thanh toán' });
  } catch (err) {
    logger.error('Update payment-status error', { error: err.message });
    res.status(500).json({ error: 'Lỗi cập nhật: ' + err.message });
  }
});

// POST /api/sales/:saleId/collect-kegs - Thu vỏ từ đơn khách lẻ walk-in
// Cập nhật sale.return_kegs và cộng vào keg_stats.empty_collected
router.post('/:saleId/collect-kegs', (req, res) => {
  const { saleId } = req.params;
  const { returnedKegs = 0, note } = req.body;

  if (!returnedKegs || returnedKegs < 1) {
    return res.status(400).json({ error: 'Số vỏ thu phải lớn hơn 0' });
  }

  try {
    // Lấy đơn
    const sale = db.prepare(`
      SELECT id, customer_id, deliver_kegs, return_kegs, type, archived
      FROM sales WHERE id = ? AND (customer_id IS NULL OR customer_id = 0)
    `).get(saleId);

    if (!sale) return res.status(404).json({ error: 'Không tìm thấy đơn' });
    if (sale.archived) return res.status(400).json({ error: 'Đơn đã bị xóa' });

    const newReturned = sale.return_kegs + returnedKegs;
    if (newReturned > sale.deliver_kegs) {
      return res.status(400).json({ error: 'Số vỏ thu vượt quá số vỏ đã giao (' + sale.deliver_kegs + ')' });
    }

    db.transaction(() => {
      // 1. Cập nhật return_kegs của đơn
      db.prepare('UPDATE sales SET return_kegs = ? WHERE id = ?').run(newReturned, saleId);

      // 2. Cộng vào kho vỏ rỗng
      const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
      const newEmpty = (stats?.empty_collected || 0) + returnedKegs;
      db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEmpty);

      // 3. Ghi log
      AuditService.logKeg({
        type: 'collect_return',
        quantity: returnedKegs,
        inventoryAfter: 0,
        emptyAfter: newEmpty,
        holdingAfter: 0,
        note: note || 'Thu vỏ từ đơn #' + saleId,
        req,
      });
    })();

    logger.info('[walkin-collect] Collected kegs', { saleId, returnedKegs, newReturned });
    res.json({ success: true, saleId, returnedKegs, newReturned, newEmpty: (db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get()?.empty_collected || 0) });
  } catch (err) {
    logger.error('Walkin collect-kegs error', { error: err.message });
    res.status(500).json({ error: 'Lỗi: ' + err.message });
  }
});

// POST /api/sales/sync-volume - Sync sản lượng khách hàng từ sale_items
// Chạy định kỳ hoặc khi cần thiết để đảm bảo dữ liệu chính xác
router.post('/sync-volume', (req, res) => {
  try {
    const { customerId, year, month } = req.body;
    const now = new Date();
    const targetYear = year || now.getFullYear();
    const targetMonth = month || (now.getMonth() + 1);

    // QUAN TRỌNG: backup reward_claimed_* trước khi rebuild stats
    // để tránh mất trạng thái "đã nhận thưởng" khi đồng bộ lại purchased_liters
    const backupRewardClaimed = (cid) => {
      return db.prepare(`
        SELECT customer_id, year, month,
               reward_claimed, reward_claimed_at, reward_claimed_liters, reward_claimed_sale_id
        FROM customer_monthly_stats
        WHERE year = ? AND month = ? ${cid ? 'AND customer_id = ?' : ''}
      `).all(targetYear, targetMonth, ...(cid ? [cid] : []));
    };

    // Nếu có customerId cụ thể, chỉ sync 1 khách
    if (customerId) {
      // 1. Backup reward_claimed
      const backup = backupRewardClaimed(customerId);

      // 2. Xóa stats cũ của tháng đó
      db.prepare(`
        DELETE FROM customer_monthly_stats
        WHERE customer_id = ? AND year = ? AND month = ?
      `).run(customerId, targetYear, targetMonth);

      // Bia Inox V2: cần phân biệt yellow/black
      // Lấy product_name để classify
      const rows = db.prepare(`
        SELECT s.customer_id, p.name AS product_name, ${PAID_QUANTITY_SQL} AS quantity
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        JOIN products p ON p.id = si.product_id
        WHERE s.customer_id = ?
          AND s.customer_id IS NOT NULL
          AND s.archived = 0
          AND s.type = 'sale'
          AND si.price > 0
          AND p.type = 'keg'
          AND CAST(strftime('%Y', s.date) AS INTEGER) = ?
          AND CAST(strftime('%m', s.date) AS INTEGER) = ?
          AND ${PreOrderSQL.COUNTED_FILTER}
      `).all(customerId, targetYear, targetMonth);

      let totalLiters = 0, yellowLiters = 0, blackLiters = 0;
      for (const r of rows) {
        const q = Number(r.quantity) || 0;
        totalLiters += q;
        if (PromotionService.classifyBeer(r.product_name) === 'black') blackLiters += q;
        else yellowLiters += q;
      }

      db.prepare(`
        INSERT INTO customer_monthly_stats (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(customerId, targetYear, targetMonth, totalLiters, yellowLiters, blackLiters);

      // 4. Restore reward_claimed từ backup
      const stmtRestoreReward = db.prepare(`
            UPDATE customer_monthly_stats SET
              reward_claimed = ?,
              reward_claimed_at = ?,
              reward_claimed_liters = ?,
              reward_claimed_sale_id = ?
            WHERE customer_id = ? AND year = ? AND month = ?
          `);
      for (const row of backup) {
        if (row.reward_claimed) {
          stmtRestoreReward.run(
            row.reward_claimed,
            row.reward_claimed_at,
            row.reward_claimed_liters,
            row.reward_claimed_sale_id,
            row.customer_id,
            row.year,
            row.month
          );
        }
      }

      // 5. Cập nhật customers.monthly_purchased_liters
      // ⚠️ Bộ đếm này chỉ đại diện THÁNG HIỆN TẠI. Sync một tháng cũ không
      //    được ghi đè nó bằng số của tháng cũ (sẽ hỏng số liệu tháng hiện tại).
      const nowParts = db.getVietnamDateStr().split('-');
      const isCurrentMonth =
        Number(nowParts[0]) === targetYear && Number(nowParts[1]) === targetMonth;
      const liters = db.prepare(`
        SELECT COALESCE(SUM(purchased_liters), 0) as total
        FROM customer_monthly_stats
        WHERE customer_id = ? AND year = ? AND month = ?
      `).get(customerId, targetYear, targetMonth);

      if (isCurrentMonth) {
        db.prepare(`
          UPDATE customers SET monthly_purchased_liters = ?
          WHERE id = ?
        `).run(liters.total, customerId);
      }

      logger.info('[sync-volume] Synced customer', { customerId, targetYear, targetMonth, liters: liters.total, yellow: yellowLiters, black: blackLiters });
      return res.json({ success: true, customerId, year: targetYear, month: targetMonth, liters: liters.total, yellowLiters, blackLiters });
    }

    // Sync tất cả khách
    // 1. Backup reward_claimed của tất cả khách trong tháng
    const backupAll = backupRewardClaimed(null);

    // 2. Xóa stats cũ của tháng
    db.prepare(`
      DELETE FROM customer_monthly_stats
      WHERE year = ? AND month = ?
    `).run(targetYear, targetMonth);

    // Bia Inox V2: cần phân biệt yellow/black
    const allRows = db.prepare(`
      SELECT s.customer_id, p.name AS product_name, ${PAID_QUANTITY_SQL} AS quantity
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      WHERE s.customer_id IS NOT NULL
        AND s.archived = 0
        AND s.type = 'sale'
        AND si.price > 0
        AND p.type = 'keg'
        AND CAST(strftime('%Y', s.date) AS INTEGER) = ?
        AND CAST(strftime('%m', s.date) AS INTEGER) = ?
        AND ${PreOrderSQL.COUNTED_FILTER}
    `).all(targetYear, targetMonth);

    // Group by customer
    const byCustomer = {};
    for (const r of allRows) {
      if (!byCustomer[r.customer_id]) byCustomer[r.customer_id] = { total: 0, yellow: 0, black: 0 };
      const q = Number(r.quantity) || 0;
      byCustomer[r.customer_id].total += q;
      if (PromotionService.classifyBeer(r.product_name) === 'black') byCustomer[r.customer_id].black += q;
      else byCustomer[r.customer_id].yellow += q;
    }

    const insertAll = db.prepare(`
      INSERT INTO customer_monthly_stats (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const [cid, agg] of Object.entries(byCustomer)) {
      insertAll.run(Number(cid), targetYear, targetMonth, agg.total, agg.yellow, agg.black);
    }

    // 4. Restore reward_claimed từ backup
    for (const row of backupAll) {
      if (row.reward_claimed) {
        db.prepare(`
          UPDATE customer_monthly_stats SET
            reward_claimed = ?,
            reward_claimed_at = ?,
            reward_claimed_liters = ?,
            reward_claimed_sale_id = ?
          WHERE customer_id = ? AND year = ? AND month = ?
        `).run(
          row.reward_claimed,
          row.reward_claimed_at,
          row.reward_claimed_liters,
          row.reward_claimed_sale_id,
          row.customer_id,
          row.year,
          row.month
        );
      }
    }

    // 5. Cập nhật tất cả customers
    // ⚠️ Chỉ khi đồng bộ ĐÚNG tháng hiện tại (bộ đếm là của tháng hiện tại).
    const nowPartsAll = db.getVietnamDateStr().split('-');
    const isCurrentMonthAll =
      Number(nowPartsAll[0]) === targetYear && Number(nowPartsAll[1]) === targetMonth;
    if (isCurrentMonthAll) {
      db.prepare(`
        UPDATE customers SET monthly_purchased_liters = COALESCE(
          (SELECT SUM(purchased_liters)
           FROM customer_monthly_stats
           WHERE customer_id = customers.id
             AND year = ?
             AND month = ?)
        , 0)
      `).run(targetYear, targetMonth);
    }

    const count = db.prepare(`
      SELECT COUNT(*) as cnt FROM customer_monthly_stats WHERE year = ? AND month = ?
    `).get(targetYear, targetMonth);

    logger.info('[sync-volume] Synced all customers', { year: targetYear, month: targetMonth, count: count.cnt });
    res.json({ success: true, year: targetYear, month: targetMonth, customersUpdated: count.cnt });
  } catch (err) {
    logger.error('sync-volume error', { error: err.message });
    res.status(500).json({ error: 'Lỗi sync: ' + err.message });
  }
});

module.exports = router;
