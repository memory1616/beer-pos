/* eslint-disable */
// Audit helper: dry-run migration 071 trên BẢN SAO của database.sqlite.
// Không bao giờ ghi vào DB vận hành.
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const src = path.join(root, 'database.sqlite');
const tmp = path.join(os.tmpdir(), `beer-mig071-${Date.now()}.sqlite`);

fs.copyFileSync(src, tmp);
console.log('Bản sao DB:', tmp);

const migration = require(path.join(root, 'database', 'migrations', '071_drop_duplicate_indexes'));
const db = new Database(tmp);

const dupGroups = () => {
  const rows = db
    .prepare("SELECT tbl_name, name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
    .all();
  const map = {};
  for (const r of rows) {
    const m = r.sql.match(/\(([^)]*)\)\s*$/);
    const cols = m ? m[1].replace(/\s+/g, ' ').trim() : '?';
    const k = r.tbl_name + ' | ' + cols;
    (map[k] = map[k] || []).push(r.name);
  }
  return Object.entries(map).filter(([, v]) => v.length > 1);
};

const rowCount = (t) => {
  try {
    return db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
  } catch (_) {
    return 'n/a';
  }
};

console.log('\n--- TRƯỚC ---');
const before = dupGroups();
before.forEach(([k, v]) => console.log('  DUP: ' + k + ' -> ' + v.join(', ')));
console.log('  duplicate groups:', before.length);
const tables = ['sales', 'sale_items', 'customers', 'products', 'prices', 'order_debts', 'product_audit_log', 'inventory_movements', 'shell_movements', 'delivery_records', 'debt_transactions'];
const rowsBefore = {};
tables.forEach((t) => (rowsBefore[t] = rowCount(t)));

console.log('\n--- CHẠY MIGRATION 071 ---');
migration.up(db);

console.log('\n--- SAU ---');
const after = dupGroups();
after.forEach(([k, v]) => console.log('  DUP: ' + k + ' -> ' + v.join(', ')));
console.log('  duplicate groups:', after.length);

console.log('\n--- KIỂM TRA DỮ LIỆU KHÔNG ĐỔI ---');
let dataOk = true;
tables.forEach((t) => {
  const now = rowCount(t);
  const ok = rowsBefore[t] === now;
  if (!ok) dataOk = false;
  console.log(`  ${ok ? 'OK ' : 'FAIL'} ${t}: ${rowsBefore[t]} -> ${now}`);
});

console.log('\n--- CHẠY LẠI (idempotent?) ---');
migration.up(db);
const after2 = dupGroups();
console.log('  duplicate groups sau lần 2:', after2.length, after2.length === after.length ? '(idempotent OK)' : '(KHÔNG idempotent)');

console.log('\n--- ROLLBACK (down) ---');
migration.down(db);
const afterDown = dupGroups();
console.log('  duplicate groups sau down:', afterDown.length, '(khôi phục index gốc)');

console.log('\nKẾT LUẬN:', dataOk ? 'Dữ liệu KHÔNG đổi ✅' : 'Dữ liệu ĐÃ ĐỔI ❌');

db.close();
fs.unlinkSync(tmp);
try { fs.unlinkSync(tmp + '-wal'); } catch (_) {}
try { fs.unlinkSync(tmp + '-shm'); } catch (_) {}
