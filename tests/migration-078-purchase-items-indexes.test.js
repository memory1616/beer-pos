/**
 * Migration 078 — index cho purchase_items.
 * Chạy trên DB test cô lập (tests/setup.js copy DB thật sang thư mục tạm).
 */
process.env.NODE_ENV = 'test';

const db = require('../database');
const migration = require('../database/migrations/078_purchase_items_indexes');

function indexNames() {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='purchase_items'")
    .all()
    .map((r) => r.name);
}

afterAll(() => {
  try {
    db.close();
  } catch (_) {
    /* ignore */
  }
});

describe('migration 078 — purchase_items indexes', () => {
  test('up tạo index purchase_id và product_id (idempotent)', () => {
    migration.down(db); // bắt đầu sạch

    migration.up(db);
    expect(indexNames()).toEqual(expect.arrayContaining(['idx_purchase_items_purchase', 'idx_purchase_items_product']));

    // chạy lại không lỗi
    expect(() => migration.up(db)).not.toThrow();
  });

  test('down gỡ index an toàn', () => {
    migration.down(db);
    const names = indexNames();
    expect(names).not.toContain('idx_purchase_items_purchase');
    expect(names).not.toContain('idx_purchase_items_product');

    // chạy lại không lỗi
    expect(() => migration.down(db)).not.toThrow();

    // khôi phục trạng thái sau test (database.js cũng tạo lại ở lần require sau)
    migration.up(db);
  });

  test('truy vấn theo purchase_id vẫn trả đúng kết quả', () => {
    const p = db.prepare('INSERT INTO purchases (total_amount, note) VALUES (?, ?)').run(1000, 'test idx');
    const purchaseId = p.lastInsertRowid;
    const prodId = db.prepare('SELECT id FROM products LIMIT 1').get().id;
    db.prepare('INSERT INTO purchase_items (purchase_id, product_id, quantity, unit_price, total_price) VALUES (?, ?, ?, ?, ?)')
      .run(purchaseId, prodId, 2, 500, 1000);

    const rows = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ?').all(purchaseId);
    expect(rows).toHaveLength(1);

    db.prepare('DELETE FROM purchase_items WHERE purchase_id = ?').run(purchaseId);
    db.prepare('DELETE FROM purchases WHERE id = ?').run(purchaseId);
  });
});
