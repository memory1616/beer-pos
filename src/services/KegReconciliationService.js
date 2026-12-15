/**
 * KegReconciliationService — Kiểm đếm & đối soát vỏ tại khách khi giao hàng
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH
 *  Tài xế đến cửa hàng, đếm vỏ NGUYÊN đang tồn trong kho khách (T) và số vỏ
 *  RỖNG thu hồi (R). Hệ thống lấy N = tổng vỏ khách đang chịu trách nhiệm và
 *  G = số vỏ giao thêm theo hóa đơn, rồi tự tính số vỏ thất lạc.
 *
 * CÔNG THỨC (KHÔNG được thay đổi)
 *  TOTAL_AFTER = N + G - R
 *  FULL_AFTER  = T + G
 *  LOST        = TOTAL_AFTER - FULL_AFTER  ≡  N - R - T
 *  (G triệt tiêu; vẫn lấy G để hiển thị/đối chiếu.)
 *
 * NGUYÊN TẮC (2026-12-15)
 *  - KHÔNG cộng dồn lũy kế: mỗi lần kiểm đếm là bản ghi ĐỘC LẬP tính trên số
 *    dư hiện tại của khách. Không ghi vào `keg_stats.lost`.
 *  - KHÔNG tự thay đổi số dư vỏ (customers.keg_balance / keg_stats).
 *    Số dư do luồng giao hàng hiện có cập nhật (thu vỏ qua phiếu giao).
 *  - 1 phiếu giao / hóa đơn chỉ đối soát 1 lần (UNIQUE delivery_id/sale_id).
 *  - Bản ghi bất biến; quản lý điều chỉnh bằng adjustment_* kèm lý do.
 *  - `client_token` chống double-submit + retry offline (idempotent).
 *  - Toàn bộ thao tác ghi trong 1 transaction (atomic).
 */

const db = require('../../database');
const logger = require('../utils/logger');
const AuditService = require('./AuditService');
const AuditLogService = require('./AuditLogService');
const KegLossNotifyService = require('./keg/KegLossNotifyService');

const STATUS = Object.freeze({
  OK: 'OK',
  LOST: 'LOST',
  ANOMALY: 'ANOMALY',
});

const STATUS_LABELS = Object.freeze({
  OK: 'Không thất lạc',
  LOST: 'Có thất lạc',
  ANOMALY: 'Dữ liệu bất thường',
});

/** Ép số nguyên không âm; trả null nếu không hợp lệ (âm / NaN). */
function toCount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (!Number.isInteger(n)) return null;
  if (n < 0) return null;
  return n;
}

/**
 * Tính kết quả đối soát từ các biến nghiệp vụ. Thuần túy, không đụng DB.
 *
 * @param {{holdingBefore:number, deliveredKegs:number, returnedEmpty:number, fullInStock:number}} input
 * @returns {{totalAfter:number, fullAfter:number, lostKegs:number, status:string}}
 */
function computeReconciliation(input) {
  const N = Number(input.holdingBefore) || 0;
  const G = Number(input.deliveredKegs) || 0;
  const R = Number(input.returnedEmpty) || 0;
  const T = Number(input.fullInStock) || 0;

  const totalAfter = N + G - R;
  const fullAfter = T + G;
  const lostKegs = totalAfter - fullAfter; // ≡ N - R - T

  // LOST < 0 → dữ liệu bất thường (không ghi nhận thất lạc âm).
  // LOST = 0 → không thất lạc. LOST > 0 → có thất lạc.
  let status = STATUS.OK;
  if (lostKegs < 0) status = STATUS.ANOMALY;
  else if (lostKegs > 0) status = STATUS.LOST;

  return { totalAfter, fullAfter, lostKegs, status };
}

/** Số vỏ khách đang chịu trách nhiệm HIỆN TẠI (N). */
function getCustomerHolding(customerId) {
  const row = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(parseInt(customerId));
  return row ? Number(row.keg_balance) || 0 : 0;
}

/**
 * Vỏ tồn kho khách có BẮT BUỘC nhập không?
 * Hiện tại: KHÔNG (tuỳ chọn). Sau này bật bằng setting
 * `keg_full_in_stock_required` = '1' — không cần sửa giao diện.
 */
function isFullInStockRequired() {
  try {
    const { getSettingString } = require('../utils/settings');
    const v = getSettingString('keg_full_in_stock_required', '0');
    return v === '1' || v === 'true';
  } catch (_) {
    return false;
  }
}

/** Số vỏ giao thêm theo hóa đơn (G): ưu tiên sales.deliver_kegs. */
function getDeliveredKegs(saleId) {
  const id = parseInt(saleId);
  if (!id) return 0;
  const row = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(id);
  return row ? Number(row.deliver_kegs) || 0 : 0;
}

/**
 * Số vỏ khách đang chịu trách nhiệm TRƯỚC chuyến giao (N).
 *
 * ⚠️ `customers.keg_balance` là số dư HIỆN TẠI, đã phản ánh cả vỏ giao đi
 * (cộng lúc tạo đơn) lẫn vỏ thu về (trừ lúc thu). Nếu lấy thẳng nó làm N thì
 * công thức N − R − T sẽ báo thất lạc đúng bằng số vỏ vừa giao → phải hoàn lại:
 *
 * N_trước = holdingHiệnTại − giaoĐiĐãGhi + thuVềĐãGhi
 *
 * @param {number} customerId
 * @param {number} deliveredKegs - G: vỏ giao đi theo hóa đơn của phiếu này
 * @param {number} [returnedKegs] - R đã ghi nhận (sales.return_kegs / phiếu giao)
 * @returns {number}
 */
function getHoldingBeforeDelivery(customerId, deliveredKegs, returnedKegs) {
  const current = getCustomerHolding(customerId);
  const g = Number(deliveredKegs) || 0;
  const r = Number(returnedKegs) || 0;
  return Math.max(0, current - g + r);
}

/**
 * Lấy số liệu đầu vào tự động cho phiếu giao (để hiển thị trước khi nhập).
 *
 * @param {number} deliveryId
 * @param {string} [driverUsername] - giới hạn theo tài xế nếu có
 * @returns {object|null}
 */
function getContext(deliveryId, driverUsername) {
  const delivery = db
    .prepare(
      `SELECT dr.id, dr.sale_id, dr.customer_id, dr.collected_kegs, dr.status,
              dr.scheduled_date, dr.completed_at, dr.reconciled_at,
              c.name AS customer_name, c.keg_balance AS customer_keg_balance
       FROM delivery_records dr
       LEFT JOIN customers c ON c.id = dr.customer_id
       WHERE dr.id = ?${driverUsername ? ' AND dr.driver_username = ?' : ''}`
    )
    .get(...(driverUsername ? [parseInt(deliveryId), driverUsername] : [parseInt(deliveryId)]));
  if (!delivery) return null;

  const deliveredKegs = getDeliveredKegs(delivery.sale_id);
  const returnedKegs = db.prepare('SELECT return_kegs FROM sales WHERE id = ?').get(delivery.sale_id);
  const holdingBefore = getHoldingBeforeDelivery(
    delivery.customer_id,
    deliveredKegs,
    returnedKegs ? returnedKegs.return_kegs : delivery.collected_kegs
  );
  const existing = db
    .prepare('SELECT * FROM keg_reconciliations WHERE delivery_id = ?')
    .get(delivery.id);

  return {
    delivery_id: delivery.id,
    sale_id: delivery.sale_id,
    customer_id: delivery.customer_id,
    customer_name: delivery.customer_name || '',
    holding_before: holdingBefore,
    delivered_kegs: deliveredKegs,
    collected_kegs: delivery.collected_kegs || 0,
    delivery_status: delivery.status,
    already_reconciled: !!existing,
    existing: existing ? decorate(existing) : null,
    // Cờ cấu hình: hiện tại tồn kho khách là TUỲ CHỌN, sau này bật bắt buộc
    // bằng setting `keg_full_in_stock_required` = '1' (không cần sửa UI).
    full_in_stock_required: isFullInStockRequired(),
  };
}

/**
 * Tạo bản ghi đối soát vỏ cho 1 phiếu giao. ATOMIC, 1 lần/phiếu, idempotent
 * theo `client_token`.
 *
 * @param {object} opts
 * @param {number} opts.deliveryId
 * @param {number} opts.returnedEmpty - R (vỏ rỗng thu hồi)
 * @param {number} opts.fullInStock   - T (vỏ nguyên tồn trong kho khách)
 * @param {string} opts.driverUsername
 * @param {string} [opts.note]
 * @param {string} [opts.clientToken]
 * @param {object} [opts.req]
 * @returns {{success:boolean, error?:string, code?:string, data?:object, duplicate?:boolean}}
 */
function createReconciliation(opts = {}) {
  const deliveryId = parseInt(opts.deliveryId);
  const driverUsername = opts.driverUsername;
  const clientToken = opts.clientToken ? String(opts.clientToken).trim().slice(0, 120) : null;

  if (!deliveryId || Number.isNaN(deliveryId)) {
    return { success: false, code: 'INVALID_DELIVERY', error: 'ID phiếu giao không hợp lệ' };
  }
  if (!driverUsername) {
    return { success: false, code: 'NO_DRIVER', error: 'Thiếu thông tin tài xế' };
  }

  // T = null: tài xế BỎ TRỐNG ô tồn kho khách → KHÔNG tính thất lạc
  // (sẽ bắt buộc nhập ở giai đoạn sau, qua setting `keg_full_in_stock_required`).
  const R = toCount(opts.returnedEmpty);
  const T = toCount(opts.fullInStock);
  const tBlank = opts.fullInStock === undefined || opts.fullInStock === null || opts.fullInStock === '';
  if (R === null) {
    return { success: false, code: 'INVALID_RETURNED', error: 'Số vỏ rỗng thu hồi phải là số nguyên không âm' };
  }
  if (T === null && !tBlank) {
    return { success: false, code: 'INVALID_FULL', error: 'Số vỏ nguyên tồn kho phải là số nguyên không âm' };
  }
  if (T === null && isFullInStockRequired()) {
    return { success: false, code: 'INVALID_FULL', error: 'Vui lòng nhập số vỏ tồn kho khách' };
  }

  try {
    const run = db.transaction(() => {
      // ── 0. Idempotency theo client_token (retry offline / double-submit) ──
      if (clientToken) {
        const dup = db
          .prepare('SELECT * FROM keg_reconciliations WHERE client_token = ?')
          .get(clientToken);
        if (dup) return { duplicate: true, row: dup };
      }

      // ── 1. Đọc phiếu giao (scope theo tài xế) ────────────────────────────
      const delivery = db
        .prepare(
          `SELECT dr.*, c.name AS customer_name, c.keg_balance AS customer_keg_balance
           FROM delivery_records dr
           LEFT JOIN customers c ON c.id = dr.customer_id
           WHERE dr.id = ? AND dr.driver_username = ?`
        )
        .get(deliveryId, driverUsername);

      if (!delivery) {
        const err = new Error('Không tìm thấy phiếu giao');
        err.code = 'NOT_FOUND';
        throw err;
      }
      if (!delivery.customer_id) {
        const err = new Error('Phiếu giao không có khách hàng — không thể kiểm đếm vỏ');
        err.code = 'NO_CUSTOMER';
        throw err;
      }

      // ── 2. Chống đối soát trùng ──────────────────────────────────────────
      const existing = db
        .prepare('SELECT id FROM keg_reconciliations WHERE delivery_id = ? OR (sale_id IS NOT NULL AND sale_id = ?)')
        .get(deliveryId, delivery.sale_id || null);
      if (existing) {
        const err = new Error('Phiếu giao này đã được đối soát vỏ — mỗi hóa đơn chỉ đối soát một lần');
        err.code = 'ALREADY_RECONCILED';
        throw err;
      }

      // ── 3. Số liệu tự động ──────────────────────────────────────────────
      // N = số vỏ khách giữ TRƯỚC chuyến giao (đã hoàn lại phần giao/thu của
      // đơn này khỏi số dư hiện tại).
      const G = getDeliveredKegs(delivery.sale_id);
      const saleRow = delivery.sale_id
        ? db.prepare('SELECT return_kegs FROM sales WHERE id = ?').get(delivery.sale_id)
        : null;
      const N = getHoldingBeforeDelivery(
        delivery.customer_id,
        G,
        saleRow ? saleRow.return_kegs : delivery.collected_kegs
      );

      // ── 4. Validation nghiệp vụ ─────────────────────────────────────────
      // N là số vỏ TRƯỚC chuyến giao → tối đa có thể thu/tồn = N + G.
      const maxHolding = N + G;
      if (R > maxHolding) {
        const err = new Error(
          `Không thể thu ${R} vỏ rỗng — khách đang chịu trách nhiệm tối đa ${maxHolding} vỏ`
        );
        err.code = 'RETURN_EXCEEDS_HOLDING';
        throw err;
      }
      // T bỏ trống (null) → không xét ràng buộc tồn kho, không tính thất lạc.
      if (T !== null && T > maxHolding) {
        const err = new Error(
          `Tồn vỏ nguyên (${T}) không thể vượt tổng vỏ khách đang chịu trách nhiệm (${maxHolding})`
        );
        err.code = 'FULL_EXCEEDS_HOLDING';
        throw err;
      }

      // ── 5. Tính toán ─────────────────────────────────────────────────────
      // T bỏ trống → không đối soát thất lạc: lưu T=0, LOST=0, status OK nhưng
      // đánh dấu note để phân biệt với trường hợp đếm được đúng 0 vỏ nguyên.
      const counted = T !== null;
      const Tvalue = counted ? T : 0;
      const calc = counted
        ? computeReconciliation({
            holdingBefore: N,
            deliveredKegs: G,
            returnedEmpty: R,
            fullInStock: Tvalue,
          })
        : { totalAfter: N + G - R, fullAfter: G, lostKegs: 0, status: STATUS.OK };
      const noteText = [
        opts.note ? String(opts.note).trim() : '',
        counted ? '' : 'Chưa đếm tồn kho khách',
      ].filter(Boolean).join(' · ');

      // ── 6. Ghi bản ghi (bất biến) ─────────────────────────────────────────
      const info = db
        .prepare(
          `INSERT INTO keg_reconciliations
             (delivery_id, sale_id, customer_id, customer_name, driver_username,
              holding_before, delivered_kegs, returned_empty, full_in_stock,
              total_after, full_after, lost_kegs, status, note, client_token,
              created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          deliveryId,
          delivery.sale_id || null,
          delivery.customer_id,
          delivery.customer_name || '',
          driverUsername,
          N,
          G,
          R,
          Tvalue,
          calc.totalAfter,
          calc.fullAfter,
          calc.lostKegs,
          calc.status,
          noteText ? noteText.slice(0, 1000) : null,
          clientToken,
          AuditService.businessTimestamp()
        );

      const row = db
        .prepare('SELECT * FROM keg_reconciliations WHERE id = ?')
        .get(info.lastInsertRowid);
      return { duplicate: false, row };
    });

    const result = run();

    if (result.duplicate) {
      return {
        success: true,
        duplicate: true,
        message: 'Đã ghi nhận trước đó (gửi lại)',
        data: decorate(result.row),
      };
    }

    // Audit log hệ thống (ngoài transaction chính, FAIL-OPEN).
    try {
      AuditLogService.record({
        action: 'KEG_RECONCILIATION',
        actorUsername: driverUsername,
        actorRole: 'DRIVER',
        entity: 'delivery',
        entityId: String(deliveryId),
        description:
          `Kiểm đếm vỏ phiếu giao #${deliveryId}: N=${result.row.holding_before}, ` +
          `G=${result.row.delivered_kegs}, R=${result.row.returned_empty}, ` +
          `T=${result.row.full_in_stock} → thất lạc ${result.row.lost_kegs} (${result.row.status})`,
        req: opts.req,
        status: 'success',
      });
    } catch (_) {
      /* fail-open */
    }

    /**
     * Thông báo vỏ thất lạc qua Zalo (FAIL-OPEN, sau khi đã commit).
     *
     * ⚠️ Chạy SAU transaction: bản ghi đối soát là sự thật nghiệp vụ, còn
     * thông báo là việc phụ. Một lỗi mạng / cấu hình KHÔNG được làm hỏng
     * lần kiểm đếm đã ghi.
     *
     * ⚠️ Không `await`: worker gửi tin chạy nền, không chặn phản hồi cho
     * tài xế. Job đã nằm bền trong DB nên không mất khi tiến trình dừng.
     */
    try {
      KegLossNotifyService.notifyLostKegs(result.row);
    } catch (_) {
      /* fail-open */
    }

    return { success: true, data: decorate(result.row) };
  } catch (err) {
    if (err && err.code && ['NOT_FOUND', 'NO_CUSTOMER', 'ALREADY_RECONCILED', 'RETURN_EXCEEDS_HOLDING', 'FULL_EXCEEDS_HOLDING'].includes(err.code)) {
      return { success: false, code: err.code, error: err.message };
    }
    logger.error('[KegReconciliation] create error', { error: err.message });
    return { success: false, code: 'ERROR', error: 'Lỗi khi đối soát vỏ: ' + err.message };
  }
}

/**
 * Điều chỉnh chênh lệch (quản lý) — KHÔNG ghi đè số liệu gốc.
 *
 * @param {number} id
 * @param {object} opts
 * @param {number} opts.adjustmentKegs
 * @param {string} opts.reason - BẮT BUỘC
 * @param {string} opts.actor
 * @param {object} [opts.req]
 */
function adjustReconciliation(id, opts = {}) {
  const reconId = parseInt(id);
  if (!reconId) return { success: false, error: 'ID đối soát không hợp lệ' };

  const delta = Number(opts.adjustmentKegs);
  if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
    return { success: false, error: 'Số điều chỉnh phải là số nguyên khác 0' };
  }
  const reason = opts.reason ? String(opts.reason).trim() : '';
  if (!reason) {
    return { success: false, error: 'Phải nhập lý do điều chỉnh' };
  }

  const row = db.prepare('SELECT * FROM keg_reconciliations WHERE id = ?').get(reconId);
  if (!row) return { success: false, error: 'Không tìm thấy bản ghi đối soát' };

  try {
    db.prepare(
      `UPDATE keg_reconciliations
         SET adjustment_kegs = ?, adjustment_reason = ?, adjusted_by = ?, adjusted_at = ?
       WHERE id = ?`
    ).run(delta, reason.slice(0, 1000), opts.actor || 'system', AuditService.businessTimestamp(), reconId);

    try {
      AuditLogService.record({
        action: 'KEG_RECONCILIATION_ADJUST',
        actorUsername: opts.actor || 'system',
        entity: 'keg_reconciliation',
        entityId: String(reconId),
        description: `Điều chỉnh đối soát vỏ #${reconId}: ${delta} vỏ — lý do: ${reason}`,
        req: opts.req,
        status: 'success',
      });
    } catch (_) {
      /* fail-open */
    }

    const updated = db.prepare('SELECT * FROM keg_reconciliations WHERE id = ?').get(reconId);
    return { success: true, data: decorate(updated) };
  } catch (err) {
    logger.error('[KegReconciliation] adjust error', { error: err.message });
    return { success: false, error: 'Lỗi khi điều chỉnh: ' + err.message };
  }
}

/** Gắn nhãn + số sau điều chỉnh cho UI. */
function decorate(row) {
  if (!row) return null;
  const adjustment = row.adjustment_kegs || 0;
  return {
    ...row,
    status_label: STATUS_LABELS[row.status] || row.status,
    lost_effective: (row.lost_kegs || 0) + adjustment,
  };
}

/** Lịch sử đối soát của 1 khách (mới nhất trước). */
function listByCustomer(customerId, limit = 50) {
  const rows = db
    .prepare(
      `SELECT * FROM keg_reconciliations
       WHERE customer_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(parseInt(customerId), Math.min(200, Math.max(1, parseInt(limit) || 50)));
  return rows.map(decorate);
}

/** Lịch sử đối soát của 1 tài xế (mới nhất trước). */
function listByDriver(driverUsername, limit = 50) {
  const rows = db
    .prepare(
      `SELECT * FROM keg_reconciliations
       WHERE driver_username = ? ORDER BY id DESC LIMIT ?`
    )
    .all(driverUsername, Math.min(200, Math.max(1, parseInt(limit) || 50)));
  return rows.map(decorate);
}

/** Lấy 1 bản ghi theo phiếu giao (kèm cho panel tài xế). */
function getByDelivery(deliveryId) {
  const row = db
    .prepare('SELECT * FROM keg_reconciliations WHERE delivery_id = ?')
    .get(parseInt(deliveryId));
  return row ? decorate(row) : null;
}

module.exports = {
  STATUS,
  STATUS_LABELS,
  computeReconciliation,
  getCustomerHolding,
  getHoldingBeforeDelivery,
  getDeliveredKegs,
  getContext,
  isFullInStockRequired,
  createReconciliation,
  adjustReconciliation,
  listByCustomer,
  listByDriver,
  getByDelivery,
};
