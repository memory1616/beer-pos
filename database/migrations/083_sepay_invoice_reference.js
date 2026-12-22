/**
 * Migration 083 — lưu mã hóa đơn trích được từ nội dung chuyển khoản Sepay.
 *
 * ADDITIVE — chỉ thêm 2 cột nullable vào sepay_transactions:
 *   - invoice_sale_id: sales.id lấy từ "HD<id>" trong nội dung giao dịch.
 *   - invoice_match_status: kết quả đối chiếu hóa đơn (matched/conflict/...).
 * Không đụng dữ liệu kinh doanh; rollback best-effort bằng DROP COLUMN.
 */

const migration = {
  id: 83,
  name: 'sepay_invoice_reference',

  up: (db) => {
    const cols = db.prepare('PRAGMA table_info(sepay_transactions)').all().map((c) => c.name);
    if (!cols.includes('invoice_sale_id')) {
      db.exec('ALTER TABLE sepay_transactions ADD COLUMN invoice_sale_id INTEGER');
    }
    if (!cols.includes('invoice_match_status')) {
      db.exec('ALTER TABLE sepay_transactions ADD COLUMN invoice_match_status TEXT');
    }
  },

  down: (db) => {
    const dropIfExists = (col) => {
      try {
        db.exec(`ALTER TABLE sepay_transactions DROP COLUMN ${col}`);
      } catch (_) {
        /* rollback best-effort */
      }
    };
    dropIfExists('invoice_match_status');
    dropIfExists('invoice_sale_id');
  },
};

module.exports = migration;
