/**
 * B6.1-A: Validation cho sale payload đồng bộ từ offline queue.
 *
 * Mục tiêu: từ chối payload SAI trước khi ghi bất kỳ dòng nào → không bao giờ
 * tạo ra đơn "mồ côi" (sale đã commit nhưng sale_items thiếu/lỗi).
 *
 * Tương thích ngược (B6.1-A approval §BACKWARD COMPATIBILITY):
 *  - Client CŨ có thể gửi sale không kèm `items`. Giai đoạn này KHÔNG chặn cứng
 *    (sẽ làm hỏng queue offline đang chờ), chỉ LOG cảnh báo. Cờ môi trường
 *    `SYNC_STRICT_SALE_ITEMS=1` bật chặn cứng sau khi đã quan sát telemetry.
 *  - Các `type` không phải bán hàng (ví dụ `replacement`) hợp lệ khi không có
 *    dòng hàng → luôn cho qua.
 *  - `sale_items` RỖNG (`items: []`) luôn bị coi là sai với đơn bán hàng.
 */

// Loại đơn bán hàng BẮT BUỘC có dòng hàng (trừ khi cờ strict tắt và là client cũ).
const SALE_TYPES_REQUIRING_ITEMS = Object.freeze(['sale']);

function isStrictSaleItemsEnabled() {
  return process.env.SYNC_STRICT_SALE_ITEMS === '1';
}

/**
 * Validate payload của một thay đổi `sale`.
 *
 * @param {object} params
 * @param {object} params.data      payload client gửi
 * @param {string} params.action   create | update | delete
 * @param {object} params.db       better-sqlite3 database
 * @param {function} [params.warn] callback log cảnh báo
 * @returns {{ ok: boolean, reason?: string, warnings?: string[] }}
 */
function validateSalePayload({ data, action, db, warn }) {
  const warnings = [];
  if (action === 'delete') return { ok: true, warnings };

  const payload = data || {};
  const type = payload.type || 'sale';

  // 1. Kiểu số cho các trường tài chính (nếu có mặt).
  for (const field of ['total', 'profit', 'deliver_kegs', 'return_kegs', 'keg_balance_after']) {
    const v = payload[field];
    if (v !== undefined && v !== null && !Number.isFinite(Number(v))) {
      return { ok: false, reason: `invalid_field:${field}` };
    }
  }

  // 2. `items` nếu có mặt phải là mảng.
  if (payload.items !== undefined && payload.items !== null && !Array.isArray(payload.items)) {
    return { ok: false, reason: 'invalid_items_type' };
  }

  const items = Array.isArray(payload.items) ? payload.items : null;
  const requiresItems = SALE_TYPES_REQUIRING_ITEMS.includes(type);

  // 3. Mảng items rỗng → luôn sai với đơn cần dòng hàng.
  if (requiresItems && items && items.length === 0) {
    return { ok: false, reason: 'empty_sale_items' };
  }

  // 4. Thiếu items: cảnh báo; chặn cứng chỉ khi bật strict.
  if (requiresItems && !items) {
    const msg = `sale_missing_items type=${type}`;
    if (isStrictSaleItemsEnabled()) {
      return { ok: false, reason: 'missing_sale_items' };
    }
    warnings.push(msg);
    if (typeof warn === 'function') warn(msg);
    return { ok: true, warnings };
  }

  // 5. Validate từng dòng hàng.
  if (items) {
    const productStmt = db.prepare('SELECT id FROM products WHERE id = ?');
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      if (!it.product_id) {
        return { ok: false, reason: `item_${i}_missing_product_id` };
      }
      if (!productStmt.get(it.product_id)) {
        return { ok: false, reason: `item_${i}_unknown_product:${it.product_id}` };
      }
      const qty = Number(it.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        return { ok: false, reason: `item_${i}_invalid_quantity` };
      }
      if (it.price !== undefined && it.price !== null && !Number.isFinite(Number(it.price))) {
        return { ok: false, reason: `item_${i}_invalid_price` };
      }
    }
  }

  return { ok: true, warnings };
}

module.exports = {
  SALE_TYPES_REQUIRING_ITEMS,
  isStrictSaleItemsEnabled,
  validateSalePayload,
};
