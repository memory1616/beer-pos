/**
 * Migration: Phase 2K — cột sự kiện trên debt_notification_jobs (074)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  Phase 2K thêm provider `beer_zalo_hub`. Provider này KHÔNG gửi tin nhắn —
 *  nó đẩy SỰ KIỆN công nợ sang BeerZaloHub (inbox + hàng đợi + mapping
 *  nhóm Zalo nằm ở phía nhận).
 *
 *  Để dựng được event Phase 2K, adapter cần biết:
 *    - loại bút toán của BeerPOS (PAYMENT / MANUAL_DEBT / ADJUSTMENT /
 *      REVERSAL) để suy ra loại event;
 *    - loại event Phase 2K, khi luồng đã biết trước (ví dụ SePay);
 *    - phương thức thanh toán ('sepay' | 'manual' | 'command' | ...);
 *    - thời điểm nghiệp vụ (`occurred_at`) và ngày nghiệp vụ (`business_date`);
 *    - ghi chú của bút toán.
 *
 *  TẤT CẢ những thứ này đều KHÔNG có trong bảng hiện tại. `source` đã có,
 *  nhưng `source` của BeerPOS là nguồn GHI BÚT TOÁN ('SEPAY'/'SYSTEM'/
 *  'MANUAL_UI'), không phải phương thức thanh toán — và SePay dùng
 *  'SYSTEM', nên không đủ để phân biệt SePay với thanh toán ghi tay.
 *
 * ADDITIVE — chỉ thêm CỘT nullable, KHÔNG sửa/xoá dữ liệu lịch sử.
 * Rollback: SQLite không hỗ trợ DROP COLUMN trên mọi phiên bản → rollback
 * an toàn là để nguyên cột (nullable, không ảnh hưởng hành vi cũ).
 */

const migration = {
  id: 74,
  name: 'phase2k_notification_job_event_columns',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 074] ${m}`);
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

    const cols = db.prepare('PRAGMA table_info(debt_notification_jobs)').all().map((c) => c.name);

    /**
     * Thêm cột nếu chưa có. Tất cả đều nullable + không có DEFAULT, nên
     * các dòng cũ giữ nguyên giá trị NULL và không bị "bịa" dữ liệu.
     */
    const addCol = (name, ddl) => {
      if (!cols.includes(name)) {
        db.exec(`ALTER TABLE debt_notification_jobs ADD COLUMN ${name} ${ddl}`);
        cols.push(name);
        log(`  + debt_notification_jobs.${name}`);
      }
    };

    /**
     * Loại bút toán BeerPOS: PAYMENT | MANUAL_DEBT | ADJUSTMENT | REVERSAL.
     * Dùng để suy ra loại event Phase 2K.
     */
    addCol('transaction_type', 'TEXT');

    /**
     * Loại event Phase 2K, khi luồng ĐÃ biết trước (SePay → PAYMENT_RECEIVED_SEPAY).
     * NULL nghĩa là "suy ra từ transaction_type + source".
     */
    addCol('phase2k_event_type', 'TEXT');

    /**
     * Phương thức thanh toán: 'sepay' | 'manual' | 'command' | 'driver_cash'...
     */
    addCol('payment_method', 'TEXT');

    /**
     * Thời điểm nghiệp vụ (ISO 8601) — trường `occurredAt` của event.
     */
    addCol('occurred_at', 'TEXT');

    /**
     * Ngày nghiệp vụ (YYYY-MM-DD, cutoff 19:00) của bút toán.
     */
    addCol('business_date', 'TEXT');

    /**
     * Ghi chú của bút toán — đi vào metadata của event (đã cắt ngắn).
     */
    addCol('note', 'TEXT');

    /**
     * Index phục vụ tra cứu theo loại event (báo cáo Phase 2K).
     */
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_debt_notify_jobs_phase2k
      ON debt_notification_jobs(phase2k_event_type)
    `);

    /**
     * Seed setting: bật/tắt việc đẩy sự kiện sang BeerZaloHub.
     *
     * ⚠️ Mặc định '0' (TẮT). Phase 2K là giai đoạn THỬ NGHIỆM — không có
     * quyền tự bật gửi thật. Admin phải bật TAY sau khi cấu hình secret và
     * URL. Cùng nguyên tắc với `notification_policies` phía BeerZaloHub: các
     * loại event Phase 2K mặc định OFF.
     */
    db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    ).run('beerzalohub_events_enabled', '0');
  },

  down: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 074 DOWN] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    try {
      db.exec('DROP INDEX IF EXISTS idx_debt_notify_jobs_phase2k');
    } catch (_) {
      /* ignore */
    }

    /**
     * ⚠️ SQLite không hỗ trợ `DROP COLUMN` trước 3.35.0, và không phải mọi
     * bản build đều có nó. Cột là nullable nên để lại KHÔNG làm hỏng gì:
     * mọi code cũ đọc cột có sẵn, và các cột mới chỉ được đọc bởi adapter
     * Phase 2K — vốn cũng chưa được bật.
     */
    log('Cột Phase 2K được giữ lại (nullable) — xem header file để biết lý do.');
  }
};

module.exports = migration;
