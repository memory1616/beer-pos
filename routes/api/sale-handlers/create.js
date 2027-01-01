'use strict';
const {
  db,
  logger,
  PromotionService,
  updateCustomerKegBalance,
  socketServer,
  DebtOnCreateService,
  RegionService,
  RewardEngine,
  recordDeferredFor,
  mergeImmediateGifts,
  profitCalc,
  buildPriceMapForCustomer,
  getEffectivePrice,
  notifyAssignedDriver
} = require('./shared');

function register_post_(router) {
// POST /api/sales - Tạo hóa đơn mới (với transaction)
router.post('/', async (req, res) => {
  const { customerId, items, returnKegs = 0, debt = false, staffId } = req.body;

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
    const PreOrderService = require('../../../src/services/PreOrderService');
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
  const DuplicateSaleCheck = require('../../../src/services/DuplicateSaleCheck');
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
        type: product.type || '',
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
        // Lợi nhuận kinh tế (2027-01-01): trừ giá vốn của toàn bộ số giao
        // (gồm phần thưởng) — chi phí thưởng được ghi nhận thay vì bị bỏ qua.
        it.profit = profitCalc.computeLineProfit(it);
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
          profit: profitCalc.computeLineProfit({
            price: 0, cost_price: product.cost_price || 0,
            paidQuantity: 0, deliveredQuantity: p.deliveredQuantity, quantity: 0,
          }),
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
        it.profit = profitCalc.computeLineProfit(it);
      });
    }

    saleItems.splice(0, saleItems.length, ...mergeImmediateGifts(saleItems, customerId, preorderDate || db.getBusinessDateStr(), null));

    // Tổng doanh thu tính trên phần TÍNH TIỀN; lợi nhuận kinh tế trừ giá vốn
    // của toàn bộ số lượng giao (gồm thưởng) — xem src/services/profitCalc.js.
    // Sau mergeImmediateGifts, tính lại profit từng dòng để nhất quán
    // (dòng đã mua được cộng thêm quà extra phải trừ thêm giá vốn phần quà).
    for (const item of saleItems) {
      item.profit = profitCalc.computeLineProfit(item);
    }
    const totals = profitCalc.computeTotals(saleItems);
    total = totals.total;
    profit = totals.profit;
    const belowCostItems = profitCalc.findBelowCostItems(saleItems);
    if (belowCostItems.length > 0) {
      logger.warn('[SALE CREATE] Bán dưới giá vốn', { customerId, belowCostItems });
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
    // Số vỏ = đúng số bình keg đã giao. Không nhận deliverKegs do client gửi
    // (đơn thùng/chai hoặc sản phẩm không loại từng bị cộng thành vỏ).
    const finalDeliverKegs = kegQuantity;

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
      belowCostWarning: belowCostItems.length > 0 ? belowCostItems : null,
      promo: promoInfo,
      autoReward: autoRewardResult,
      // Đặt hàng trước — thông tin cho UI hiển thị xác nhận
      preorder: preorderDate
        ? {
            status: 'SCHEDULED',
            date: preorderDate,
            releaseHour: (() => {
              try {
                const PreOrderService = require('../../../src/services/PreOrderService');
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

}

module.exports = {
  register_post_
};
