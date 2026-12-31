/**
 * SalaryExpense — Tự ghi chi phí nhân công khi đánh dấu ĐÃ TRẢ LƯƠNG.
 * ─────────────────────────────────────────────────────────────────────────────
 * Quy tắc nghiệp vụ:
 *  - Trả lương 1 kỳ → đúng 1 bút toán trong `expenses`:
 *      category = loại nhân công đang có trong hệ thống (vd 'Nhân Công'
 *      — khớp đúng hoa/thường với expense_categories để màn hình Chi phí
 *      gom đúng chip), type = 'other' (như các bút toán nhân công cũ),
 *      is_auto = 1, amount = số THỰC TRẢ của kỳ (đã trừ ứng lương),
 *      description = ghi chú chi tiết (tên, kỳ, ngày công / doanh số…).
 *  - Đánh dấu trả lại / sửa lương khi đã trả → CẬP NHẬT bút toán cũ,
 *    không tạo trùng (unique index một phần theo ref_key, migration 085).
 *  - Bỏ đánh dấu đã trả → bút toán được archived = 1 (giữ vết đối soát,
 *    không hiện trong báo cáo chi phí vì mọi báo cáo lọc archived = 0).
 *  - Số thực trả ≤ 0 → không ghi bút toán (chi phí phải > 0).
 *
 * Helper CHỈ chạy SQL thuần — gọi từ trong transaction của service
 * (better-sqlite3: transaction lồng nhau = savepoint). Service tự emit
 * socket sau khi transaction commit.
 */

const db = require('../../database');

let refColsReady = false;

/** Đảm bảo cột liên kết ref_* tồn tại (phòng khi migration 085 chưa chạy). */
function ensureRefCols() {
  if (refColsReady) return;
  try {
    const cols = db.prepare('PRAGMA table_info(expenses)').all().map((c) => c.name);
    if (!cols.length) return; // bảng chưa tạo (DB mới tinh) — thử lại lượt sau
    if (!cols.includes('ref_type')) db.exec('ALTER TABLE expenses ADD COLUMN ref_type TEXT');
    if (!cols.includes('ref_id')) db.exec('ALTER TABLE expenses ADD COLUMN ref_id INTEGER');
    if (!cols.includes('ref_key')) db.exec('ALTER TABLE expenses ADD COLUMN ref_key TEXT');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_ref_key_active
      ON expenses(ref_key) WHERE ref_key IS NOT NULL AND COALESCE(archived, 0) = 0`);
    refColsReady = true;
  } catch (_) {
    /* để lượt gọi sau thử lại */
  }
}

/**
 * Tên category nhân công ĐANG CÓ trong hệ thống.
 * DB thật dùng 'Nhân Công' (expense_categories + các bút toán cũ),
 * trong khi code mặc định dùng 'Nhân công' — phân biệt hoa/thường khiến
 * dòng lương không gom vào chip “Nhân Công” ở màn hình Chi phí.
 * Ưu tiên: expense_categories -> category đã dùng trong expenses -> mặc định.
 */
let _cachedLaborCategory = null;
function resolveLaborCategory() {
  if (_cachedLaborCategory) return _cachedLaborCategory;
  try {
    const row = db.prepare(
      `SELECT name FROM expense_categories
       WHERE lower(name) IN ('nhân công', 'nhan cong') ORDER BY id LIMIT 1`
    ).get();
    if (row && row.name) { _cachedLaborCategory = row.name; return _cachedLaborCategory; }
  } catch (_) { /* bảng chưa có */ }
  try {
    const row2 = db.prepare(
      `SELECT category FROM expenses
       WHERE lower(category) IN ('nhân công', 'nhan cong') AND category IS NOT NULL AND category <> ''
       ORDER BY id DESC LIMIT 1`
    ).get();
    if (row2 && row2.category) { _cachedLaborCategory = row2.category; return _cachedLaborCategory; }
  } catch (_) { /* bảng chưa có */ }
  _cachedLaborCategory = 'Nhân công';
  return _cachedLaborCategory;
}

/** Số tiền → chuỗi VNĐ gọn (đã gồm hậu tố "đ" ở nơi dùng) */
function fmt(amount) {
  const n = Math.round(Number(amount) || 0);
  return n.toLocaleString('vi-VN');
}

/** Khoá chống trùng theo người + kỳ lương */
function buildRefKey(refType, personId, year, month) {
  const mm = String(month).padStart(2, '0');
  return `${refType}:${personId}:${year}-${mm}`;
}

function getActiveExpense(refKey) {
  ensureRefCols();
  return (
    db
      .prepare(
        `SELECT * FROM expenses
         WHERE ref_key = ? AND COALESCE(archived, 0) = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(refKey) || null
  );
}

/**
 * Ghi / cập nhật bút toán chi phí cho 1 kỳ lương ĐÃ TRẢ.
 * @returns {{action: 'created'|'updated'|'archived'|null, expense: object|null, skipped?: string}}
 */
function upsertSalaryExpense({ refType, refId, refKey, amount, description, date }) {
  ensureRefCols();
  const amt = Math.round((Number(amount) || 0) * 100) / 100;

  if (!(amt > 0)) {
    // Thực trả 0đ (vd ứng nhiều hơn lương): không có chi phí để ghi,
    // đồng thời gỡ bút toán cũ nếu có (đã archived thì thôi).
    const archived = archiveSalaryExpense(refKey);
    return { action: archived ? 'archived' : null, expense: archived, skipped: 'non_positive_amount' };
  }

  const expenseDate = date || db.getVietnamDateStr();
  const expenseTime = db.getVietnamTimeStr().slice(0, 5);
  const existing = getActiveExpense(refKey);

  const laborCategory = resolveLaborCategory();

  if (existing) {
    db.prepare(
      `UPDATE expenses
       SET category = ?, type = 'other', amount = ?, description = ?,
           date = ?, time = ?, is_auto = 1, archived = 0,
           ref_type = ?, ref_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(laborCategory, amt, description, expenseDate, expenseTime, refType, refId || null, existing.id);
    const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(existing.id);
    return { action: 'updated', expense };
  }

  const insert = db.prepare(
    `INSERT INTO expenses (category, type, amount, description, date, time, is_auto, ref_type, ref_id, ref_key)
     VALUES (?, 'other', ?, ?, ?, ?, 1, ?, ?, ?)`
  );
  const result = insert.run(laborCategory, amt, description, expenseDate, expenseTime, refType, refId || null, refKey);
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(result.lastInsertRowid);
  return { action: 'created', expense };
}

/** Lưu trữ (archived = 1) bút toán đang hiệu lực của 1 kỳ lương. */
function archiveSalaryExpense(refKey) {
  ensureRefCols();
  const existing = getActiveExpense(refKey);
  if (!existing) return null;
  db.prepare(
    `UPDATE expenses SET archived = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(existing.id);
  return db.prepare('SELECT * FROM expenses WHERE id = ?').get(existing.id);
}

/** Phát sự kiện realtime sau khi transaction đã commit (an toàn khi lỗi). */
function emitSalaryExpense(result) {
  if (!result || !result.expense) return;
  try {
    const socketServer = require('../socket/socketServer');
    const action = result.action === 'archived' ? 'deleted' : result.action;
    if (action && typeof socketServer.emitExpense === 'function') {
      socketServer.emitExpense(action, result.expense);
    }
  } catch (_) {
    /* socket lỗi không được làm hỏng nghiệp vụ lương */
  }
}

module.exports = {
  fmt,
  buildRefKey,
  resolveLaborCategory,
  getActiveExpense,
  upsertSalaryExpense,
  archiveSalaryExpense,
  emitSalaryExpense,
  ensureRefCols,
};
