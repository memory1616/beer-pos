/* eslint-disable */
// Audit helper: EXPLAIN QUERY PLAN with real parameter binding.
// Read-only. Evidence collector for docs/audit/REPOSITORY_AUDIT.md.
const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', '..', 'database.sqlite'), {
  readonly: true,
});

const HOT = [
  ['sales by customer', 'SELECT * FROM sales WHERE customer_id = ? AND type = ? AND archived = 0 ORDER BY date DESC LIMIT 50', [1, 'sale']],
  ['sales by date range', "SELECT * FROM sales WHERE date >= ? AND date <= ? AND type='sale' AND archived=0 ORDER BY date DESC", ['2026-11-01', '2026-11-30']],
  ['sale_items by sale', 'SELECT * FROM sale_items WHERE sale_id = ?', [1]],
  ['sale_items by product', 'SELECT * FROM sale_items WHERE product_id = ?', [1]],
  ['customers archived paged', 'SELECT * FROM customers WHERE archived = 0 ORDER BY name LIMIT 100 OFFSET 0', []],
  ['customers name like', 'SELECT * FROM customers WHERE archived = 0 AND lower(name) LIKE ?', ['%a%']],
  ['delivery pending', "SELECT * FROM delivery_records WHERE status='PENDING' ORDER BY scheduled_date", []],
  ['delivery by driver+date', 'SELECT * FROM delivery_records WHERE driver_username = ? AND scheduled_date = ?', ['d', '2026-11-29']],
  ['delivery by sale', 'SELECT * FROM delivery_records WHERE sale_id = ?', [1]],
  ['keg receipts by driver', 'SELECT * FROM driver_keg_receipts WHERE driver_username = ? AND date(created_at) = ?', ['d', '2026-11-29']],
  ['cash collections by driver', 'SELECT * FROM driver_cash_collections WHERE driver_username = ? AND business_date = ?', ['d', '2026-11-29']],
  ['keg tx by customer+date', 'SELECT * FROM keg_transactions_log WHERE customer_id = ? AND date >= ? ORDER BY date DESC', [1, '2026-11-01']],
  ['debt tx by customer', 'SELECT * FROM debt_transactions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100', [1]],
  ['monthly stats', 'SELECT * FROM customer_monthly_stats WHERE customer_id = ? AND year = ? AND month = ?', [1, 2026, 11]],
  ['audit_log recent', 'SELECT * FROM audit_log WHERE created_at >= ? ORDER BY created_at DESC LIMIT 200', ['2026-11-01']],
  ['products active list', 'SELECT * FROM products WHERE deleted = 0 ORDER BY name LIMIT 100', []],
  ['payments by customer', 'SELECT * FROM payments WHERE customer_id = ? ORDER BY id DESC LIMIT 50', [1]],
  ['driver keg receipts driver+created', 'SELECT * FROM driver_keg_receipts WHERE driver_username = ? ORDER BY created_at DESC LIMIT 50', ['d']],
  ['driver cash driver+date idx', 'SELECT * FROM driver_cash_collections WHERE driver_username = ? AND business_date = ? ORDER BY id DESC', ['d', '2026-11-29']],
];

for (const [label, q, params] of HOT) {
  console.log('\n-- ' + label + '\n   ' + q);
  try {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + q).all(...params);
    for (const p of plan) console.log('   ' + p.detail);
  } catch (e) {
    console.log('   ERROR: ' + e.message);
  }
}
db.close();
