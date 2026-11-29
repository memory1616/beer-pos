/* eslint-disable */
// Audit helper: benchmark hot queries + show their query plan.
// Read-only. Evidence collector for docs/audit/REPOSITORY_AUDIT.md.
const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', '..', 'database.sqlite'), {
  readonly: true,
});

const counts = {};
for (const t of ['sales', 'sale_items', 'customers', 'products', 'delivery_records', 'driver_cash_collections', 'driver_keg_receipts', 'debt_transactions']) {
  try {
    counts[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
  } catch (_) {
    counts[t] = 'n/a';
  }
}
console.log('row counts:', counts);

const Q = [
  ['driver report: kegs by driver', `SELECT s.driver_username, SUM(s.return_kegs) FROM sales s WHERE s.type IN ('sale','replacement') AND s.archived=0 AND s.deleted=0 AND COALESCE(s.driver_username,'')!='' AND COALESCE(DATE(s.created_on), DATE(s.date))=? GROUP BY s.driver_username`, ['2026-11-29']],
  ['driver report: goods by driver', `SELECT s.driver_username, SUM(si.quantity) FROM sales s JOIN sale_items si ON si.sale_id=s.id LEFT JOIN products p ON p.id=si.product_id WHERE s.type IN ('sale','replacement') AND s.archived=0 AND s.deleted=0 AND COALESCE(s.driver_username,'')!='' AND COALESCE(DATE(s.created_on), DATE(s.date))=? GROUP BY s.driver_username, p.slug`, ['2026-11-29']],
  ['sales history range', `SELECT * FROM sales WHERE date >= ? AND date <= ? AND type='sale' AND archived=0 ORDER BY date DESC`, ['2026-11-01', '2026-11-30']],
  ['customers page', `SELECT * FROM customers WHERE archived=0 ORDER BY name LIMIT 100 OFFSET 0`, []],
  ['delivery pending', `SELECT * FROM delivery_records WHERE status='PENDING' ORDER BY scheduled_date`, []],
  ['cash by driver/date', `SELECT driver_username, SUM(amount) FROM driver_cash_collections WHERE business_date=? AND status!='reversed' GROUP BY driver_username`, ['2026-11-29']],
];

for (const [label, q, params] of Q) {
  console.log('\n-- ' + label);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + q).all(...params);
  plan.forEach((p) => console.log('   plan: ' + p.detail));
  const stmt = db.prepare(q);
  stmt.all(...params); // warm
  const t0 = process.hrtime.bigint();
  const N = 50;
  for (let i = 0; i < N; i++) stmt.all(...params);
  const t1 = process.hrtime.bigint();
  console.log(`   avg over ${N} runs: ${(Number(t1 - t0) / 1e6 / N).toFixed(3)} ms`);
}
db.close();
