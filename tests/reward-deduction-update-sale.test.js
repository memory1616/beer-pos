/**
 * Integration test — SỬA ĐƠN (`PUT /api/sales/:id`) theo SSOT Reward Deduction.
 *
 * Mục tiêu: xác nhận việc sửa đơn dùng CÙNG công thức khấu trừ thưởng như
 * lúc tạo đơn:
 *   - `quantity`          = số lượng khách đặt
 *   - `paid_quantity`     = số lượng TÍNH TIỀN
 *   - `delivered_quantity`= số lượng GIAO thực tế
 *   - doanh thu = SUM(paid_quantity * price)
 *   - xuất kho theo `delivered_quantity`
 *   - hoàn kho cũ theo `delivered_quantity`
 */

const request = require('supertest');
const express = require('express');
const db = require('../database');

const TEST_CUSTOMER_ID = 999992;
const GOLD_ID = 990021;
const BLACK_ID = 990022;
const GOLD_PRICE = 30000;
const BLACK_PRICE = 35000;

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'Test Update Sale', '0909444444', '2026-01-01', 1, 1)`
  ).run(TEST_CUSTOMER_ID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-update-sale', 'keg', 0, 100000, 1000, ?)`
  ).run(GOLD_ID, GOLD_PRICE);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Đen', 'bia-den-update-sale', 'keg', 0, 100000, 1000, ?)`
  ).run(BLACK_ID, BLACK_PRICE);
}

function cleanup() {
  db.prepare(
    `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
  ).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`UPDATE customers SET monthly_purchased_liters = 0 WHERE id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM customers WHERE id = ?`).run(TEST_CUSTOMER_ID);
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sales', require('../routes/api/sales'));
  return app;
}

function makeSale(items) {
  const saleId = db
    .prepare(
      `INSERT INTO sales (customer_id, date, total, profit, type, archived) VALUES (?, ?, 0, 0, 'sale', 0)`
    )
    .run(TEST_CUSTOMER_ID, db.getBusinessDateStr()).lastInsertRowid;
  for (const it of items) {
    db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, reward_quantity, delivered_quantity)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
    ).run(saleId, it.productId, it.slug, it.quantity, it.price, 1000, it.quantity, it.quantity);
    // Mô phỏng việc tạo đơn đã trừ kho (để hoàn kho cân bằng).
    db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(it.quantity, it.productId);
  }
  return saleId;
}

let app;

beforeAll(() => {
  cleanup();
  setup();
  app = makeApp();
});

afterAll(() => {
  cleanup();
});

describe('PUT /api/sales/:id — áp dụng SSOT reward deduction', () => {
  test('sửa đơn ghi paid_quantity / delivered_quantity đúng công thức', async () => {
    const saleId = makeSale([
      { productId: GOLD_ID, slug: 'bia-vang-update-sale', quantity: 100, price: GOLD_PRICE },
    ]);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({
        customerId: TEST_CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
      });

    expect(res.status).toBe(200);

    const row = db
      .prepare(
        `SELECT quantity, paid_quantity, reward_quantity, delivered_quantity, price
         FROM sale_items WHERE sale_id = ? AND price > 0`
      )
      .get(saleId);

    // Không có thưởng (khách chưa đủ điều kiện) → toàn bộ là phần tính tiền.
    expect(row.quantity).toBe(50);
    expect(row.paid_quantity).toBe(50);
    expect(row.delivered_quantity).toBe(50);
    expect(row.reward_quantity).toBe(0);
  });

  test('sửa đơn: doanh thu = paid_quantity × price (không dùng quantity)', async () => {
    const saleId = makeSale([
      { productId: GOLD_ID, slug: 'bia-vang-update-sale', quantity: 100, price: GOLD_PRICE },
    ]);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({
        customerId: TEST_CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 60, price: GOLD_PRICE }],
      });

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(60 * GOLD_PRICE);

    const row = db
      .prepare('SELECT total FROM sales WHERE id = ?')
      .get(saleId);
    expect(row.total).toBe(60 * GOLD_PRICE);
  });

  test('sửa đơn: kho được trừ theo số lượng giao thực tế', async () => {
    const stockBefore = db.prepare('SELECT stock FROM products WHERE id = ?').get(GOLD_ID).stock;
    const saleId = makeSale([
      { productId: GOLD_ID, slug: 'bia-vang-update-sale', quantity: 100, price: GOLD_PRICE },
    ]);

    await request(app)
      .put(`/api/sales/${saleId}`)
      .send({
        customerId: TEST_CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 25, price: GOLD_PRICE }],
      });

    const stockAfter = db.prepare('SELECT stock FROM products WHERE id = ?').get(GOLD_ID).stock;
    // Đơn cũ 100L đã trừ kho lúc tạo → hoàn 100 khi sửa, rồi trừ 25 (đơn mới)
    // → tổng cộng đơn cũ bị trừ rồi hoàn lại, chỉ còn trừ 25.
    expect(stockBefore - stockAfter).toBe(25);
  });

  test('sửa đơn: sản lượng tháng được cập nhật lại theo paid_quantity', async () => {
    // Cô lập: sửa đơn giờ TÍNH LẠI cả tháng từ các đơn còn hiệu lực, nên các
    // đơn của test trước phải được dọn để kỳ vọng chỉ phụ thuộc đơn này.
    db.prepare(
      `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
    ).run(TEST_CUSTOMER_ID);
    db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
    db.prepare('UPDATE customers SET monthly_purchased_liters = 0 WHERE id = ?').run(TEST_CUSTOMER_ID);
    const saleId = makeSale([
      { productId: GOLD_ID, slug: 'bia-vang-update-sale', quantity: 100, price: GOLD_PRICE },
    ]);

    await request(app)
      .put(`/api/sales/${saleId}`)
      .send({
        customerId: TEST_CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 40, price: GOLD_PRICE }],
      });

    const row = db
      .prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?')
      .get(TEST_CUSTOMER_ID);
    expect(row.monthly_purchased_liters).toBe(40);
  });
});
