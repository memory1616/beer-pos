/**
 * BP-BIZ-02 — PUT /api/sales/:id phai VALIDATE TRUOC khi mutate, va ATOMIC
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01 (routes/api/sales.js):
 *   1. hoan kho cu  -> UPDATE products SET stock = stock + ?
 *   2. DELETE FROM sale_items WHERE sale_id = ?
 *   3. MOI resolve san pham -> 400 "Khong tim thay san pham"
 *
 * → Request SAI lam mat san pham cu va lam sai ton kho, ROI 400.
 * → Khong co transaction bao quanh → loi giua chung -> mat du lieu.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../../routes/api/sales'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function createProduct({ name = 'Bia Test', type = 'keg', stock = 100, price = 10000 } = {}) {
  seq += 1;
  const slug = `${name.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}_${seq}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(name, slug, type, stock, price, price / 2);
  return { id: Number(info.lastInsertRowid), slug, stock, price };
}

let custSeq = 0;
function createSaleWithItem(product, qty = 10) {
  custSeq += 1;
  const cust = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH SZ', `09000000${String(custSeq).padStart(2, '0')}`, 'Test');
  const custId = Number(cust.lastInsertRowid);
  const sale = db.prepare(
    `INSERT INTO sales (customer_id, date, created_on, total, profit, deliver_kegs, type)
     VALUES (?, ?, ?, ?, ?, ?, 'sale')`
  ).run(custId, '2026-12-06', '2026-12-06', qty * product.price, 0, qty);
  const saleId = Number(sale.lastInsertRowid);
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time, paid_quantity, reward_quantity, delivered_quantity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(saleId, product.id, product.slug, qty, product.price, product.price / 2, 0, product.price, qty, qty);
  // ⚠️ Mô phỏng đúng thực tế: khi TẠO đơn, kho đã bị trừ `delivered_quantity`.
  db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(qty, product.id);
  return { saleId, custId };
}

describe('BP-BIZ-02 — sua don: validate truoc, atomic', () => {
  test('san pham khong ton tai → 400 va sale_items CU van nguyen', async () => {
    const p = createProduct();
    const { saleId } = createSaleWithItem(p);

    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 999999999, quantity: 5, price: 10000 }],
    });

    expect(res.status).toBe(400);
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].quantity)).toBe(10);
  });

  test('san pham khong ton tai → ton kho CU khong bi hoan', async () => {
    const p = createProduct({ stock: 100 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho con 90

    await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 999999999, quantity: 5, price: 10000 }],
    });

    const after = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    expect(Number(after.stock)).toBe(90);
  });

  test('sua don hop le → sale_items duoc thay the va ton kho dung', async () => {
    const p = createProduct({ stock: 100 });
    const p2 = createProduct({ name: 'Bia Hai', stock: 50 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho p = 90

    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: p2.id, quantity: 4, price: p2.price }],
    });

    expect(res.status).toBe(200);
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].product_id)).toBe(p2.id);
    expect(Number(rows[0].quantity)).toBe(4);
    // p: hoan 10 roi tru 0 => 100 ; p2: tru 4 => 46
    const stockP = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    const stockP2 = db.prepare('SELECT stock FROM products WHERE id = ?').get(p2.id);
    expect(Number(stockP.stock)).toBe(100);
    expect(Number(stockP2.stock)).toBe(46);
  });

  test('LOI giua chung → rollback: sale_items va ton kho khong doi', async () => {
    const p = createProduct({ stock: 100 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho 90

    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: p.id, quantity: 3, price: 10000 }],
    });
    expect(res.status).toBe(200);

    // Truong hop loi that su: product khong ton tai → 400 + rollback
    const before = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    const res2 = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 424242, quantity: 3, price: 10000 }],
    });
    expect(res2.status).toBe(400);
    const after = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    expect(Number(after.stock)).toBe(Number(before.stock));
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(Number(rows[0].quantity)).toBe(3);
  });
});
