/**
 * HỒI QUY: tạo phiếu nhập + nhập kho hàng loạt phải là TRANSACTION.
 * ─────────────────────────────────────────────────────────────────────────────
 * Bối cảnh: trước đây header phiếu nhập, chi tiết, tồn kho và số vỏ rỗng
 * được ghi rời rạc. Nếu lỗi ở bước sau (vd. sản phẩm bị xoá giữa chừng) thì
 * để lại phiếu nhập "mồ" hoặc tồn kho lệch nửa vời.
 *
 * Test này dùng trigger SQLite để ép lỗi ở bước CUỐI (ghi keg_stats) rồi
 * khẳng định: KHÔNG có phiếu nhập, KHÔNG có purchase_items, tồn kho và vỏ
 * rỗng đều KHÔNG đổi.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');

const db = require('../database');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/purchases', require('../routes/api/purchases'));
  app.use('/api/stock', require('../routes/api/stock'));
  return app;
}

let app;
let productId;
let purchasesBefore;
let stockBefore;
let emptyBefore;

beforeAll(() => {
  app = buildApp();
  const prod = db
    .prepare(
      `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
       VALUES ('test_tx_rollback', 'Bia Rollback', 100, 10000, 20000, 'keg', 0)`
    )
    .run();
  productId = prod.lastInsertRowid;

  purchasesBefore = db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c;
  stockBefore = db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock;
  emptyBefore = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get().empty_collected;
});

afterAll(() => {
  try {
    db.exec('DROP TRIGGER IF EXISTS test_fail_keg_stats');
  } catch (_) {
    /* ignore */
  }
  try {
    db.prepare('DELETE FROM purchase_items WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    db.prepare('UPDATE keg_stats SET empty_collected = ? WHERE id = 1').run(emptyBefore);
  } catch (_) {
    /* ignore */
  }
  try {
    db.close();
  } catch (_) {
    /* ignore */
  }
});

beforeEach(() => {
  // Ép lỗi ở bước cuối của transaction: cập nhật keg_stats.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS test_fail_keg_stats
    BEFORE UPDATE ON keg_stats
    BEGIN
      SELECT RAISE(ABORT, 'forced failure for rollback test');
    END;
  `);
});

afterEach(() => {
  db.exec('DROP TRIGGER IF EXISTS test_fail_keg_stats');
});

describe('POST /api/purchases — rollback khi lỗi giữa chừng', () => {
  test('không để lại phiếu nhập / chi tiết / tồn kho khi keg_stats lỗi', async () => {
    const res = await request(app)
      .post('/api/purchases')
      .send({ items: [{ product_id: productId, quantity: 5, unit_price: 10000 }], note: 'test rollback' });

    expect(res.status).toBe(500);

    expect(db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c).toBe(purchasesBefore);
    expect(db.prepare('SELECT COUNT(*) AS c FROM purchase_items WHERE product_id = ?').get(productId).c).toBe(0);
    expect(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock).toBe(stockBefore);
  });

  test('khi KHÔNG lỗi: phiếu nhập + tồn kho được ghi đủ', async () => {
    db.exec('DROP TRIGGER IF EXISTS test_fail_keg_stats');
    const purchasesNow = db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c;

    const res = await request(app)
      .post('/api/purchases')
      .send({ items: [{ product_id: productId, quantity: 3, unit_price: 10000 }], note: 'test ok' });

    expect(res.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c).toBe(purchasesNow + 1);
    expect(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock).toBe(stockBefore + 3);
  });
});

describe('POST /api/stock/multiple — rollback khi lỗi giữa chừng', () => {
  test('không để lại phiếu nhập / tồn kho khi keg_stats lỗi', async () => {
    const purchasesNow = db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c;
    const stockNow = db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock;

    const res = await request(app)
      .post('/api/stock/multiple')
      .send({ items: [{ productId: productId, quantity: 4, costPrice: 10000 }], note: 'test rollback' });

    expect(res.status).toBe(500);

    expect(db.prepare('SELECT COUNT(*) AS c FROM purchases').get().c).toBe(purchasesNow);
    expect(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock).toBe(stockNow);
  });
});
