/**
 * Bia chai nhựa (PET) KHÔNG được tính là vỏ keg
 * ─────────────────────────────────────────────────────────────────────────────
 * BUG (2026-12-11):
 *   • POST /api/sales/replacement cộng THẲNG `quantity` vào
 *     `keg_stats.empty_collected` mà không kiểm tra `products.type` → đổi bia
 *     PET bị tính là vỏ bình.
 *   • POST /api/sales/:id/return-items tính số vỏ theo tỷ lệ trên TỔNG số lượng
 *     của MỌI loại sản phẩm (kể cả PET) → trả PET vẫn cộng khống vỏ keg vào kho
 *     và trừ khống tồn vỏ của khách.
 *
 * Quy tắc: chỉ sản phẩm `type = 'keg'` mới đụng tới sổ vỏ (keg_stats,
 * customers.keg_balance).
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../routes/api/sales'));
  return app;
}

let app;
beforeAll(() => {
  app = buildApp();
});

let seq = 0;
const created = { customers: [], products: [], sales: [] };

function createCustomer(balance = 0) {
  seq += 1;
  const r = db
    .prepare(
      `INSERT INTO customers (name, phone, address, keg_balance, created_at)
       VALUES (?, ?, ?, ?, datetime('now'))`
    )
    .run('KH Pet', `0909${String(seq).padStart(6, '0')}`, 'Test', balance);
  const id = Number(r.lastInsertRowid);
  created.customers.push(id);
  return id;
}

function createProduct(type, name) {
  seq += 1;
  const r = db
    .prepare(
      `INSERT INTO products (slug, name, stock, cost_price, sell_price, type)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(`test-${type}-${seq}-${Date.now()}`, name, 1000, 1000, 15000, type);
  const id = Number(r.lastInsertRowid);
  created.products.push(id);
  return id;
}

function createSale(customerId, deliverKegs) {
  const r = db
    .prepare(
      `INSERT INTO sales (customer_id, date, created_on, total, profit, deliver_kegs, return_kegs, type)
       VALUES (?, ?, ?, ?, 0, ?, 0, 'sale')`
    )
    .run(customerId, '2026-12-11', '2026-12-11', 300000, deliverKegs);
  const id = Number(r.lastInsertRowid);
  created.sales.push(id);
  return id;
}

function addSaleItem(saleId, productId, quantity, price = 15000) {
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price, profit)
     VALUES (?, ?, ?, ?, 1000, 0)`
  ).run(saleId, productId, quantity, price);
}

function getEmptyCollected() {
  const s = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
  return s ? s.empty_collected || 0 : 0;
}

function getCustomerBalance(customerId) {
  const c = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
  return c ? c.keg_balance || 0 : 0;
}

afterAll(() => {
  for (const saleId of created.sales) {
    db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(saleId);
    db.prepare('DELETE FROM delivery_records WHERE sale_id = ?').run(saleId);
    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  }
  for (const id of created.customers) {
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
  }
  for (const id of created.products) {
    db.prepare('DELETE FROM prices WHERE product_id = ?').run(id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
  }
});

describe('Đổi bia lỗi (/api/sales/replacement) — sổ vỏ', () => {
  test('đổi bia PET KHÔNG cộng vào kho vỏ rỗng', async () => {
    const customerId = createCustomer(0);
    const petId = createProduct('pet', 'Bia Pet Test');
    const before = getEmptyCollected();

    const res = await request(app).post('/api/sales/replacement').send({
      customer_id: customerId,
      product_id: petId,
      quantity: 6,
      reason: 'TEST đổi bia PET',
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    if (res.body.id) created.sales.push(res.body.id);
    expect(getEmptyCollected()).toBe(before);
  });

  test('đổi bia bình (keg) VẪN cộng vào kho vỏ rỗng đúng số lượng', async () => {
    const customerId = createCustomer(0);
    const kegId = createProduct('keg', 'Bia Keg Test');
    const before = getEmptyCollected();

    const res = await request(app).post('/api/sales/replacement').send({
      customer_id: customerId,
      product_id: kegId,
      quantity: 3,
      reason: 'TEST đổi bia keg',
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    if (res.body.id) created.sales.push(res.body.id);
    expect(getEmptyCollected()).toBe(before + 3);
  });
});

describe('Trả hàng một phần (/api/sales/:id/return-items) — sổ vỏ', () => {
  test('trả PET KHÔNG cộng vỏ keg và KHÔNG trừ tồn vỏ khách', async () => {
    const customerId = createCustomer(10);
    const kegId = createProduct('keg', 'Bia Keg Return Test');
    const petId = createProduct('pet', 'Bia Pet Return Test');
    const saleId = createSale(customerId, 10);
    addSaleItem(saleId, kegId, 10);
    addSaleItem(saleId, petId, 10);

    const beforeEmpty = getEmptyCollected();
    const beforeBalance = getCustomerBalance(customerId);

    const res = await request(app)
      .post(`/api/sales/${saleId}/return-items`)
      .send({
        items: [{ productId: petId, quantity: 10 }],
        returnType: 'stock_return',
        addToInventory: true,
        reason: 'TEST trả PET',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(getEmptyCollected()).toBe(beforeEmpty);
    expect(getCustomerBalance(customerId)).toBe(beforeBalance);
  });

  test('trả keg VẪN cộng vỏ keg theo đúng số keg trả', async () => {
    const customerId = createCustomer(10);
    const kegId = createProduct('keg', 'Bia Keg Return Test 2');
    const petId = createProduct('pet', 'Bia Pet Return Test 2');
    const saleId = createSale(customerId, 10);
    addSaleItem(saleId, kegId, 10);
    addSaleItem(saleId, petId, 10);

    const beforeEmpty = getEmptyCollected();
    const beforeBalance = getCustomerBalance(customerId);

    const res = await request(app)
      .post(`/api/sales/${saleId}/return-items`)
      .send({
        items: [{ productId: kegId, quantity: 5 }],
        returnType: 'stock_return',
        addToInventory: true,
        reason: 'TEST trả keg',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(getEmptyCollected()).toBe(beforeEmpty + 5);
    expect(getCustomerBalance(customerId)).toBe(beforeBalance - 5);
  });
});
