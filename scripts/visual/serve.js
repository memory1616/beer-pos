/**
 * Server HTTP cục bộ cho Playwright.
 * Database tạm, job nền tắt. Không đụng CSP/Helmet của production.
 */
const fs = require('fs');
const path = require('path');
const env = require('./env');

process.env.PORT = env.PORT;
process.env.HOST = env.HOST;
process.env.ADMIN_USER = env.ADMIN_USER;
process.env.ADMIN_PASSWORD = env.ADMIN_PASSWORD;
process.env.DB_PATH = env.DB_PATH;
process.env.DISABLE_BACKGROUND_JOBS = '1';
process.env.NODE_ENV = 'development';

fs.mkdirSync(path.dirname(env.DB_PATH), { recursive: true });
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(env.DB_PATH + suffix); } catch (_) { /* chưa có file */ }
}

require('../../server');

// Schema gốc được tạo SAU lượt migration đầu. Trên DB trống, migration
// thấy chưa có bảng nên bỏ qua, rồi CREATE TABLE không có cột mới.
// Chạy lại một lượt khi bảng đã có — chỉ trên database tạm của visual test.
const db = require('../../database');
const migrations = require('../../database/migration');
for (const [name, fn] of Object.entries(migrations)) {
  if (typeof fn !== 'function' || !name.startsWith('run')) continue;
  try {
    fn(db);
  } catch (err) {
    console.error('[visual] migration pass', name, err.message);
  }
}

// ALTER archived của expenses nằm trong database.js TRƯỚC CREATE TABLE.
// DB trống bỏ qua ALTER, bảng tạo sau không có cột. Chỉ bù trên DB tạm.
try {
  const expenseCols = db.prepare('PRAGMA table_info(expenses)').all();
  if (expenseCols.length && !expenseCols.some((col) => col.name === 'archived')) {
    db.exec('ALTER TABLE expenses ADD COLUMN archived INTEGER DEFAULT 0');
  }
} catch (err) {
  console.error('[visual] expenses.archived', err.message);
}
