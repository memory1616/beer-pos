'use strict';
const {
  PAID_QUANTITY_SQL,
  db,
  logger,
  PromotionService,
  updateCustomerKegBalance,
  socketServer,
  AuditService,
  KegBalanceService,
  PreOrderSQL
} = require('./shared');

function register_post_update_kegs(router) {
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
    const DeliveryService = require('../../../src/services/DeliveryService');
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

    // Số vỏ thu được phép = tồn hiện tại + số đã thu trên chính đơn này
    // + phần giao thêm. Tồn hiện tại đã trừ prevReturned, nên lần lưu lại
    // cùng một số thu không được bị chặn.
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    const currentKegBalance = customer.keg_balance || 0;
    const netNewDeliver = deliver - prevDeliver;
    const maxAllowedReturn = currentKegBalance + prevReturned + netNewDeliver;
    if (returned > maxAllowedReturn) {
      return res.status(400).json({
        error: `Không thể thu ${returned} vỏ. Khách chỉ giữ tối đa ${maxAllowedReturn} vỏ (${currentKegBalance} hiện tại + ${prevReturned} đã thu trên đơn + ${netNewDeliver} giao thêm).`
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
            const DebtOrderIntegration = require('../../../src/services/debt/DebtOrderIntegration');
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

}

function register_post_saleId_collect_kegs(router) {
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

}

function register_post_sync_volume(router) {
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

}

module.exports = {
  register_post_update_kegs,
  register_post_saleId_collect_kegs,
  register_post_sync_volume
};
