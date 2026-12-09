/**
 * Migration: Thông tin nhận lương qua ngân hàng (077)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH (2026-12-09):
 *  Chuyển lương cho nhân viên đang phải làm tay. Hiện chỉ `driver_staff`
 *  có `bank_account` (một ô số TK trần), `sales_staff` KHÔNG có gì, và
 *  không nơi nào lưu NGÂN HÀNG hay TÊN CHỦ TÀI KHOẢN → không dựng được
 *  mã QR chuyển khoản (VietQR cần bank code + số TK + tên chủ TK).
 *
 * GIẢI PHÁP:
 *  Thêm vào CẢ `sales_staff` và `driver_staff`:
 *    - bank_code         mã ngân hàng VietQR (VD: VCB, TCB, ICB)
 *    - bank_account      số tài khoản (đã có ở driver_staff → bỏ qua)
 *    - bank_account_name tên chủ tài khoản (IN HOA, không dấu)
 *
 * ADDITIVE — chỉ thêm cột (NULL mặc định → code cũ đọc vẫn chạy).
 * Rollback: chỉ gỡ cột, không đụng dữ liệu kinh doanh.
 */

const migration = {
  id: 77,
  name: 'staff_bank_payout',

  up: (db) => {
    const addColumnIfMissing = (table, column, ddl) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };

    addColumnIfMissing('sales_staff', 'bank_code', 'bank_code TEXT');
    addColumnIfMissing('sales_staff', 'bank_account', 'bank_account TEXT');
    addColumnIfMissing('sales_staff', 'bank_account_name', 'bank_account_name TEXT');

    addColumnIfMissing('driver_staff', 'bank_code', 'bank_code TEXT');
    addColumnIfMissing('driver_staff', 'bank_account_name', 'bank_account_name TEXT');
  },

  down: (db) => {
    const dropIfExists = (table, column) => {
      try {
        db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      } catch (_) {
        /* SQLite cũ không hỗ trợ DROP COLUMN → bỏ qua */
      }
    };

    dropIfExists('sales_staff', 'bank_account_name');
    dropIfExists('sales_staff', 'bank_account');
    dropIfExists('sales_staff', 'bank_code');

    dropIfExists('driver_staff', 'bank_account_name');
    dropIfExists('driver_staff', 'bank_code');
  },
};

module.exports = migration;
