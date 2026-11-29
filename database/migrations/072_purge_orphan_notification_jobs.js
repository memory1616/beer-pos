/**
 * Migration: Dọn job thông báo mồ côi (072)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  `DELETE /api/customers/:id` xoá CỨNG khách hàng nhưng KHÔNG dọn các job
 *  thông báo của khách đó trong `debt_notification_jobs`. Job vẫn nằm ở
 *  trạng thái 'queued'.
 *
 *  Hậu quả (starvation của hàng đợi):
 *   • `leaseJobs` sắp xếp theo `created_at ASC, id ASC` và giới hạn LIMIT.
 *   • Job mồ côi cũ nằm TRƯỚC → chiếm hết LIMIT mỗi vòng.
 *   • Worker lease được toàn bộ job mồ côi → không bao giờ lease được job hợp
 *     lệ của khách còn tồn tại → thông báo công nợ bị trì hoãn vô hạn.
 *
 * HÀNH ĐỘNG:
 *  Chuyển job mồ côi sang trạng thái 'cancelled' (terminal) + ghi lý do.
 *  KHÔNG xoá dòng dữ liệu → giữ nguyên lịch sử & idempotency_key.
 *
 * AN TOÀN:
 *  - ADDITIVE về mặt schema (không đổi cấu trúc bảng).
 *  - Chỉ chạm các job KHÔNG còn khách hàng tương ứng.
 *  - Idempotent: chạy lại nhiều lần cho cùng kết quả (0 job sau lần đầu).
 *  - Rollback: trả các job 'cancelled' về 'queued' CHỈ KHI khách vẫn tồn tại
 *    (an toàn — không hồi sinh job của khách đã xoá).
 */

const migration = {
  id: 72,
  name: 'purge_orphan_notification_jobs',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 072] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    // Bảng `debt_notification_jobs` chỉ tồn tại từ migration 069.
    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_notification_jobs'")
      .get();
    if (!hasTable) {
      log('Bảng debt_notification_jobs chưa tồn tại → bỏ qua.');
      return;
    }

    // Bảng `customers` luôn tồn tại.
    const res = db
      .prepare(
        `UPDATE debt_notification_jobs
            SET status = 'cancelled',
                last_error = 'Khách hàng không còn tồn tại',
                last_error_code = 'ORPHAN_CUSTOMER',
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE status IN ('queued', 'retry', 'no_group')
            AND customer_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM customers c WHERE c.id = debt_notification_jobs.customer_id
            )`
      )
      .run();

    log(`Đã huỷ ${res.changes} job mồ côi (khách hàng không còn tồn tại).`);
  },

  down: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 072 DOWN] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_notification_jobs'")
      .get();
    if (!hasTable) {
      log('Bảng debt_notification_jobs chưa tồn tại → bỏ qua.');
      return;
    }

    // Chỉ hồi sinh job của khách VẪN CÒN tồn tại.
    // Job của khách đã xoá thì không hồi sinh (khách không còn → không gửi được).
    const res = db
      .prepare(
        `UPDATE debt_notification_jobs
            SET status = 'queued',
                last_error = NULL,
                last_error_code = NULL,
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE status = 'cancelled'
            AND last_error_code = 'ORPHAN_CUSTOMER'
            AND customer_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM customers c WHERE c.id = debt_notification_jobs.customer_id
            )`
      )
      .run();

    log(`Đã hồi sinh ${res.changes} job (khách hàng vẫn tồn tại).`);
  },
};

module.exports = migration;
