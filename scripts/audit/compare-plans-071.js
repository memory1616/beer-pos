/* eslint-disable */
// Audit helper: EXPLAIN QUERY PLAN trên BẢN SAO DB đã áp migration 071,
// so sánh với bản gốc → chứng minh index trùng bị drop KHÔNG làm chậm
// truy vấn (vì index còn lại có cùng tập cột).
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const src = path.join(root, 'database.sqlite');
const tmp = path.join(os.tmpdir(), `beer-mig071-cmp-${Date.now()}.sqlite`);
fs.copyFileSync(src, tmp);

const QUERIES = [
  ['sales theo khoang ngay', "SELECT * FROM sales WHERE date >= ? AND date <= ? AND type='sale' AND archived=0 ORDER BY date DESC", ['2026-11-01', '2026-11-30']],
  ['sales theo khach', 'SELECT * FROM sales WHERE customer_id = ? AND type = ? AND archived = 0 ORDER BY date DESC LIMIT 50', [1, 'sale']],
  ['prices theo khach-san pham', 'SELECT * FROM prices WHERE customer_id = ? AND product_id = ?', [1, 1]],
  ['order_debts theo sale', 'SELECT * FROM order_debts WHERE sale_id = ?', [1]],
  ['order_debts theo khach', 'SELECT * FROM order_debts WHERE customer_id = ?', [1]],
  ['product_audit_log theo san pham', 'SELECT * FROM product_audit_log WHERE product_id = ? ORDER BY created_at DESC LIMIT 50', [1]],
  ['sale_items theo sale', 'SELECT * FROM sale_items WHERE sale_id = ?', [1]],
  ['customers phan trang', 'SELECT * FROM customers WHERE archived = 0 ORDER BY name LIMIT 100 OFFSET 0', []],
];

const planOf = (db, q, params) =>
  db.prepare('EXPLAIN QUERY PLAN ' + q).all(...params).map((p) => p.detail);

const bench = (db, q, params) => {
  const stmt = db.prepare(q);
  stmt.all(...params);
  const t0 = process.hrtime.bigint();
  const N = 200;
  for (let i = 0; i < N; i++) stmt.all(...params);
  return Number(process.hrtime.bigint() - t0) / 1e6 / N;
};

const dbBefore = new Database(tmp, { readonly: true });
const before = {};
QUERIES.forEach(([label, q, params]) => {
  before[label] = { plan: planOf(dbBefore, q, params), ms: bench(dbBefore, q, params) };
});
dbBefore.close();

// Áp migration trên bản sao
const dbAfter = new Database(tmp);
require(path.join(root, 'database', 'migrations', '071_drop_duplicate_indexes')).up(dbAfter);
dbAfter.close();

const dbPost = new Database(tmp, { readonly: true });
const after = {};
QUERIES.forEach(([label, q, params]) => {
  after[label] = { plan: planOf(dbPost, q, params), ms: bench(dbPost, q, params) };
});
dbPost.close();

console.log('=== SO SÁNH PLAN + THỜI GIAN (trước / sau khi drop index trùng) ===\n');
for (const [label] of QUERIES) {
  const b = before[label];
  const a = after[label];
  const samePlan = b.plan.join(' | ') === a.plan.join(' | ');
  console.log(`-- ${label}`);
  console.log(`   plan trước: ${b.plan.join(' | ')}`);
  console.log(`   plan sau : ${a.plan.join(' | ')}`);
  console.log(`   ${samePlan ? '✅ PLAN GIỐNG NHAU' : '⚠️  PLAN KHÁC'}`);
  console.log(`   ${b.ms.toFixed(4)} ms -> ${a.ms.toFixed(4)} ms`);
  console.log('');
}

fs.unlinkSync(tmp);
try { fs.unlinkSync(tmp + '-wal'); } catch (_) {}
try { fs.unlinkSync(tmp + '-shm'); } catch (_) {}
