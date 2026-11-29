/* eslint-disable */
const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join(__dirname, '..', '..', 'database.sqlite'), { readonly: true });
const tables = ['prices', 'sales', 'order_debts', 'inventory_movements', 'shell_movements', 'product_audit_log', 'customer_monthly_stats'];
for (const t of tables) {
  console.log('## ' + t);
  db.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(t)
    .forEach((x) => console.log('   ' + x.name + '  ::  ' + x.sql.replace(/\s+/g, ' ')));
}
db.close();
