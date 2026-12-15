/**
 * Migration: Thông báo vỏ thất lạc (081)
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU
 *  Khi đối soát vỏ tại khách kết luận CÓ thất lạc, hệ thống phải gửi được một
 *  tin Zalo tới nhóm của khách. Tin đó đi theo ĐÚNG luồng thông báo công nợ
 *  (`debt_notification_jobs` → `NotificationWorker` → provider), nên job cần
 *  mang theo SỐ LIỆU VỎ để adapter dựng sự kiện `KEG_LOST` ở phía nhận.
 *
 * VÌ SAO KHÔNG DÙNG LẠI CỘT CÓ SẴN
 *  - `amount` là TIỀN và đi vào sự kiện công nợ; vỏ không phải tiền.
 *  - `balance_before/after` là số dư NỢ; dùng chúng để chứa số vỏ sẽ làm
 *    `balanceAfter = balanceBefore + direction * amount` thành một lời nói dối.
 *  Vì vậy mỗi số liệu vỏ có CỘT RIÊNG, nullable, cùng tên với phía nhận.
 *
 * ADDITIVE — chỉ thêm cột nullable + setting. Không sửa/xoá dữ liệu cũ.
 */

const migration = {
  id: 81,
  name: 'keg_loss_notification',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 081] ${m}`);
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

    const addCol = (name, ddl) => {
      if (!cols.includes(name)) {
        db.exec(`ALTER TABLE debt_notification_jobs ADD COLUMN ${name} ${ddl}`);
        cols.push(name);
        log(`  + debt_notification_jobs.${name}`);
      }
    };

    // Số vỏ thất lạc của lần đối soát (LOST = N - R - T, luôn > 0 khi gửi).
    addCol('keg_lost_kegs', 'INTEGER');
    // N: vỏ khách đang chịu trách nhiệm TRƯỚC chuyến giao.
    addCol('keg_holding_before', 'INTEGER');
    // G: vỏ giao thêm theo hoá đơn.
    addCol('keg_delivered_kegs', 'INTEGER');
    // R: vỏ rỗng thu hồi.
    addCol('keg_returned_empty', 'INTEGER');
    // T: vỏ nguyên tồn trong kho khách (NULL = tài xế bỏ trống).
    addCol('keg_full_in_stock', 'INTEGER');
    // Phiếu giao mà lần đối soát thuộc về (để tra ngược bản ghi gốc).
    addCol('keg_delivery_id', 'INTEGER');
    // Bản ghi `keg_reconciliations` nguồn (khoá danh tính của sự kiện).
    addCol('keg_reconciliation_id', 'INTEGER');
    // Tài xế đã kiểm đếm (để tin nhắn nói được ai đếm).
    addCol('keg_driver_username', 'TEXT');

    /**
     * Setting bật/tắt thông báo vỏ thất lạc.
     *
     * Mặc định '1' vì đây là chức năng vận hành đã được yêu cầu, không phải
     * thử nghiệm. Việc gửi THẬT vẫn còn phụ thuộc mapping nhóm của khách và
     * policy `KEG_LOST` phía BeerZaloHub (mặc định TẮT) → hai lớp chặn.
     * Rollback: đặt về '0'.
     */
    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(
      'keg_lost_notify_enabled',
      '1'
    );
  },

  down: (db) => {
    try {
      db.prepare("DELETE FROM settings WHERE key = 'keg_lost_notify_enabled'").run();
    } catch (_) {
      /* ignore */
    }
    // Cột nullable được giữ lại: SQLite không hỗ trợ DROP COLUMN trên mọi bản.
  },
};

module.exports = migration;
