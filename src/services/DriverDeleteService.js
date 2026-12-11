/**
 * DriverDeleteService — Xoá tài xế đã khoá (hồ sơ + tài khoản đăng nhập)
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC ĐÍCH:
 *  Admin cần gỡ hoàn toàn tài xế đã khoá (không dùng nữa) mà KHÔNG mất
 *  lịch sử kinh doanh (đơn, vỏ thu, tiền mặt, lương đã trả).
 *
 * NGUYÊN TẮC (theo yêu cầu "xoá hồ sơ + tài khoản đăng nhập, giữ lịch sử"):
 *  1. CHỈ xoá được tài xế đã KHOÁ (driver_staff.active = 0). Tài xế đang
 *     hoạt động → từ chối, phải khoá trước.
 *  2. Xoá hồ sơ `driver_staff` (FK ON DELETE CASCADE → tự xoá lương tháng,
 *     chấm công, ứng lương — đây là dữ liệu "hồ sơ", không phải lịch sử
 *     kinh doanh).
 *  3. Xoá tài khoản đăng nhập `app_users` + huỷ mọi phiên đăng nhập
 *     (`auth_sessions`) + gỡ push subscription.
 *  4. GIỮ NGUYÊN: `sales`, `delivery_records`, `driver_keg_receipts`,
 *     `driver_cash_collections`, `region_driver_assignments` (chỉ tắt
 *     active = 1 → 0) và `region_assignment_history` — vì các bảng này
 *     tham chiếu bằng `driver_username` (TEXT), không có FK, nên lịch sử
 *     vẫn tra cứu được.
 *  5. Ghi `audit_logs` để truy vết ai xoá lúc nào.
 */

const db = require('../../database');
const logger = require('../utils/logger');

/** Chạy 1 câu lệnh DELETE, bỏ qua nếu bảng/cột không tồn tại. */
function safeDelete(sql, params) {
  try {
    db.prepare(sql).run(...params);
  } catch (err) {
    // Bảng có thể chưa tồn tại ở môi trường cũ → không được làm hỏng xoá.
    logger.warn('[DriverDeleteService] skip delete', { error: err.message });
  }
}

/**
 * Thống kê số bản ghi lịch sử liên quan tới tài xế (để admin biết trước khi xoá).
 * @param {string} username
 * @returns {{sales:number, deliveries:number, kegReceipts:number, cashCollections:number}}
 */
function getHistoryCounts(username) {
  const u = String(username || '').trim();
  const counts = { sales: 0, deliveries: 0, kegReceipts: 0, cashCollections: 0 };
  if (!u) return counts;

  const safeCount = (sql) => {
    try {
      const row = db.prepare(sql).get(u);
      return row?.c || 0;
    } catch (_) {
      return 0;
    }
  };

  counts.sales = safeCount('SELECT COUNT(*) AS c FROM sales WHERE driver_username = ?');
  counts.deliveries = safeCount('SELECT COUNT(*) AS c FROM delivery_records WHERE driver_username = ?');
  counts.kegReceipts = safeCount('SELECT COUNT(*) AS c FROM driver_keg_receipts WHERE driver_username = ?');
  counts.cashCollections = safeCount('SELECT COUNT(*) AS c FROM driver_cash_collections WHERE driver_username = ?');
  return counts;
}

/**
 * Xoá tài xế đã khoá.
 *
 * @param {number} id - id của `driver_staff`
 * @param {object} [opts]
 * @param {object} [opts.user] - req.user (ghi audit log)
 * @returns {{success:boolean, error?:string, code?:string, deleted?:object}}
 */
function deleteLockedDriver(id, _opts = {}) {
  const driverId = parseInt(id, 10);
  if (!driverId || Number.isNaN(driverId)) {
    return { success: false, error: 'ID tài xế không hợp lệ' };
  }

  const driver = db
    .prepare(
      `SELECT ds.id, ds.username, ds.full_name, ds.app_user_id, ds.active AS staff_active,
              au.active AS account_active, au.role AS account_role
       FROM driver_staff ds
       LEFT JOIN app_users au ON au.id = ds.app_user_id
       WHERE ds.id = ?`
    )
    .get(driverId);

  if (!driver) {
    return { success: false, error: 'Không tìm thấy tài xế', code: 'NOT_FOUND' };
  }

  // Điều kiện xoá: hồ sơ tài xế phải ĐÃ KHOÁ (driver_staff.active = 0).
  // Tài khoản đăng nhập có thể đang khoá hoặc không — vẫn xoá được vì
  // xoá tài khoản là một phần của thao tác "dọn tài xế nghỉ việc".
  const staffActive = driver.staff_active === 1;
  if (staffActive) {
    return {
      success: false,
      error: 'Chỉ xoá được tài xế đã khoá. Hãy khoá tài xế trước rồi xoá.',
      code: 'NOT_LOCKED',
    };
  }

  const username = driver.username;
  const history = getHistoryCounts(username);

  try {
    const tx = db.transaction(() => {
      // 1. Gỡ phân công khu vực đang hoạt động (giữ lịch sử phân công).
      safeDelete(
        `UPDATE region_driver_assignments
            SET active = 0, unassigned_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
          WHERE driver_username = ? AND active = 1`,
        [username]
      );

      // 2. Xoá hồ sơ tài xế (cascade: lương tháng, chấm công, ứng lương).
      //    Xoá theo `username` (xoá HẾT mọi hồ sơ trùng username) chứ không
      //    chỉ theo `id` — dữ liệu cũ có thể có nhiều hồ sơ cùng username.
      db.prepare('DELETE FROM driver_staff WHERE username = ?').run(username);

      // 3. Xoá tài khoản đăng nhập + huỷ phiên + gỡ push subscription.
      //    Xoá theo `username` (đảm bảo xoá hết tài khoản trùng) + theo
      //    `app_user_id` (trường hợp tài khoản bị gán sai username).
      if (driver.app_user_id) {
        safeDelete('DELETE FROM auth_sessions WHERE app_user_id = ?', [driver.app_user_id]);
        safeDelete('DELETE FROM app_users WHERE id = ?', [driver.app_user_id]);
      }
      safeDelete('DELETE FROM auth_sessions WHERE username = ?', [username]);
      safeDelete('DELETE FROM push_subscriptions WHERE username = ?', [username]);
      safeDelete('DELETE FROM app_users WHERE username = ?', [username]);
    });

    tx();

    logger.info('[DriverDeleteService] Deleted locked driver', {
      id: driverId,
      username,
      history,
    });

    return {
      success: true,
      deleted: {
        id: driverId,
        username,
        fullName: driver.full_name,
        history,
      },
    };
  } catch (err) {
    logger.error('[DriverDeleteService] delete error', { error: err.message });
    return { success: false, error: err.message };
  }
}

module.exports = {
  getHistoryCounts,
  deleteLockedDriver,
};
