/**
 * Migration 085 — liên kết bút toán chi phí nhân công với bản ghi lương.
 *
 * ADDITIVE — chỉ thêm cột nullable + index vào `expenses`:
 *   - ref_type: nguồn bút toán ('driver_salary' | 'sales_salary')
 *   - ref_id: id bản ghi trong driver_monthly_salary / sales_monthly_salary
 *   - ref_key: khoá chống trùng (vd "driver_salary:12:2026-12")
 *
 * Khi đánh dấu "đã trả lương", hệ thống tự ghi 1 bút toán chi phí
 * category='Nhân công' (is_auto=1) gắn với ref_key trên. Unique index
 * một phần (WHERE archived=0) đảm bảo mỗi kỳ lương chỉ có đúng 1 bút
 * toán đang hiệu lực — bấm trả lương lại không tạo trùng.
 * Hoàn tác trả lương → bút toán được archived=1 (giữ vết đối soát).
 */

const migration = {
  id: 85,
  name: 'salary_expense_ref',

  up: (db) => {
    const cols = db.prepare('PRAGMA table_info(expenses)').all().map((c) => c.name);
    if (!cols.includes('ref_type')) {
      db.exec('ALTER TABLE expenses ADD COLUMN ref_type TEXT');
    }
    if (!cols.includes('ref_id')) {
      db.exec('ALTER TABLE expenses ADD COLUMN ref_id INTEGER');
    }
    if (!cols.includes('ref_key')) {
      db.exec('ALTER TABLE expenses ADD COLUMN ref_key TEXT');
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_ref_key_active
      ON expenses(ref_key) WHERE ref_key IS NOT NULL AND COALESCE(archived, 0) = 0`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_expenses_ref
      ON expenses(ref_type, ref_id)`);
  },

  down: (db) => {
    db.exec(`DROP INDEX IF EXISTS idx_expenses_ref`);
    db.exec(`DROP INDEX IF EXISTS idx_expenses_ref_key_active`);
    const dropIfExists = (col) => {
      try {
        db.exec(`ALTER TABLE expenses DROP COLUMN ${col}`);
      } catch (_) {
        /* rollback best-effort */
      }
    };
    dropIfExists('ref_key');
    dropIfExists('ref_id');
    dropIfExists('ref_type');
  },
};

module.exports = migration;
