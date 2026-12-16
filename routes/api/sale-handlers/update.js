'use strict';
const {
  db,
  logger,
  PromotionService,
  updateCustomerKegBalance,
  socketServer,
  RewardEngine,
  recordDeferredFor,
  mergeImmediateGifts,
  resolveProduct
} = require('./shared');

function register_put_id(router) {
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
      const DeliveryService = require('../../../src/services/DeliveryService');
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
      const DeliveryService = require('../../../src/services/DeliveryService');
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
        const debtAdjust = require('../../../src/services/debt/DebtOrderIntegration').adjustOrderDebtAfterChange(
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

}

function register_patch_id_payment_status(router) {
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

}

module.exports = {
  register_put_id,
  register_patch_id_payment_status
};
