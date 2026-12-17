/**
 * kegBalance.js — B6.1-E
 *
 * Áp dụng thay đổi số vỏ khách từ đơn đồng bộ bằng DELTA (không ghi đè
 * giá trị tuyệt đối `keg_balance_after`).
 *
 * Vì sao: hai thiết bị offline cùng sửa một khách → nếu ghi tuyệt đối thì
 * thiết bị ghi sau thắng và mất delta của thiết bị kia (last-writer-wins).
 * Delta cộng dồn trong transaction (SQLite single-writer) nên không mất.
 *
 * Idempotency: `/api/sync/push` dedup theo `sync_id` TRƯỚC khi gọi handler
 * (cùng transaction với thay đổi) → retry không cộng hai lần.
 */

const db = require('../../database');

function kegLineQty(item) {
  if (!item || item.type !== 'keg') return 0;
  const delivered = Number(item.delivered_quantity);
  if (Number.isFinite(delivered) && delivered > 0) return delivered;
  const quantity = Number(item.quantity);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
}

/**
 * Số vỏ giao/thu của một đơn.
 *
 * Khi đơn có dòng hàng, số vỏ giao là tổng số bình keg đã giao.
 * Số `deliver_kegs` máy khách gửi không được cộng thùng hay hàng khác.
 * Đơn không kèm dòng hàng vẫn dùng số giao/thu máy khách gửi.
 *
 * @param {object} data - payload sale từ client
 * @param {{items: Array<object>}|null} normalized - kết quả normalizeSaleRewards
 * @returns {{deliver: number, return: number, fromItems?: boolean}|null}
 */
function resolveKegMovement(data, normalized) {
  const hasDeliver = data && data.deliver_kegs !== undefined && data.deliver_kegs !== null;
  const hasReturn = data && data.return_kegs !== undefined && data.return_kegs !== null;
  const returned = hasReturn ? Number(data.return_kegs) || 0 : 0;
  const items = normalized && Array.isArray(normalized.items) ? normalized.items : [];
  const fromItems = items.length > 0 && items.every((it) => Object.prototype.hasOwnProperty.call(it, 'type'));

  if (fromItems) {
    return {
      deliver: items.reduce((sum, it) => sum + kegLineQty(it), 0),
      return: returned,
      fromItems: true,
    };
  }

  if (hasDeliver || hasReturn) {
    return {
      deliver: Number(data.deliver_kegs) || 0,
      return: returned,
      fromItems: false,
    };
  }

  if (items.length > 0) {
    const deliver = items.reduce(
      (sum, it) => (it.type === 'pet' ? sum : sum + (Number(it.delivered_quantity) || 0)),
      0
    );
    return { deliver, return: 0, fromItems: false };
  }

  return null;
}

/**
 * Áp delta vỏ cho khách trong transaction hiện tại.
 *
 * @param {object} params
 * @param {number} params.customerId
 * @param {number} params.delta - (giao - thu) cần cộng vào số vỏ khách
 * @returns {{oldBalance:number,newBalance:number}|null}
 */
function applyKegDelta(customerId, delta) {
  if (!customerId || !delta) {
    // Vẫn đồng bộ lại tổng holding nếu delta = 0 nhưng cần nhất quán.
    return null;
  }
  const cust = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
  if (!cust) return null;
  const oldBalance = Number(cust.keg_balance) || 0;
  const newBalance = Math.max(0, oldBalance + delta);
  db.prepare('UPDATE customers SET keg_balance = ? WHERE id = ?').run(newBalance, customerId);
  syncCustomerHolding();
  return { oldBalance, newBalance };
}

/** Đồng bộ `keg_stats.customer_holding` = tổng số vỏ khách đang giữ. */
function syncCustomerHolding() {
  const totalHolding = db.prepare('SELECT COALESCE(SUM(keg_balance), 0) as total FROM customers').get();
  db.prepare('UPDATE keg_stats SET customer_holding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
    .run(totalHolding.total);
}

module.exports = { resolveKegMovement, applyKegDelta, syncCustomerHolding };
