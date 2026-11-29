/* eslint-disable */
// Audit helper: row counts for tables that no code references.
const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join(__dirname, '..', '..', 'database.sqlite'), { readonly: true });
const t = ['inventory_movements', 'shell_movements', 'keg_transactions_log_old', 'action_logs', 'audit_logs', 'audit_log'];
for (const x of t) {
  const ex = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(x);
  if (!ex) {
    console.log(x + ': (khong ton tai)');
    continue;
  }
  const c = db.prepare(`SELECT COUNT(*) c FROM ${x}`).get().c;
  console.log(`${x}: ${c} rows`);
}
db.close();
