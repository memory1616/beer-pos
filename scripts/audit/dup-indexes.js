/* eslint-disable */
// Audit helper: detect duplicate/redundant indexes on the same table+columns.
const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', '..', 'database.sqlite'), {
  readonly: true,
});
const rows = db
  .prepare(
    "SELECT tbl_name, name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
  )
  .all();

const map = {};
for (const r of rows) {
  const cols = r.sql
    .replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+\S+\s+ON\s+\S+\s*\(/i, '')
    .replace(/\)\s*;?\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const key = r.tbl_name + ' | ' + cols;
  (map[key] = map[key] || []).push(r.name);
}
let n = 0;
for (const [k, v] of Object.entries(map)) {
  if (v.length > 1) {
    console.log('DUPLICATE: ' + k + '  ->  ' + v.join(', '));
    n++;
  }
}
console.log('duplicate groups: ' + n);
db.close();
