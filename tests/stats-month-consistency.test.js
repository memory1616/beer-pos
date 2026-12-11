/**
 * Stats tháng khi SỬA ĐƠN / KHÔI PHỤC ĐƠN / SYNC-VOLUME.
 *
 * BUG (2026-12-11, phát hiện khi audit dữ liệu production):
 *   S1. `PUT /api/sales/:id` điều chỉnh sản lượng tháng theo THÁNG HIỆN TẠI
 *       (`db.getBusinessDateStr()`), không theo tháng NGHIỆP VỤ của đơn
 *       (`sales.date`). Sửa đơn của tháng cũ → trừ nhầm vào tháng hiện tại
 *       (không bao giờ trả lại được vì MAX(0,...)) → con số tháng hiện tại bị sai.
 *   S2. `POST /api/sales/:id/restore` rebuild stats nhưng chỉ ghi
 *       `purchased_liters` → `purchased_yellow_liters` / `purchased_black_liters`
 *       mất (về 0) → báo cáo thưởng hiển thị sai sản lượng vàng/đen.
 *   S3. `POST /api/sales/sync-volume` cho một tháng CŨ ghi đè
 *       `customers.monthly_purchased_liters` (bộ đếm của THÁNG HIỆN TẠI) cho
 *       mọi khách → đang chạy tháng 12 mà sync tháng 11 là hỏng bộ đếm tháng 12.
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(30000);

const CID = 999991;
const GOLD_ID = 990041;
const BLACK_ID = 990042;
const GOLD_PRICE = 30000;
const BLACK_PRICE = 35000;

function pad(n) {
  return String(n).padStart(2, '0');
}

function currentBiz() {
  const [y, m] = db.getBusinessDateStr().split('-').map(Number);
  return { year: y, month: m };
}

function prevBiz() {
  const { year, month } = currentBiz();
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'Stats Month Test', '0909777777', '2026-01-01', 1, 1)`
  ).run(CID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-stats-month', 'keg', 0, 100000, 1000, ?)`
  ).run(GOLD_ID, GOLD_PRICE);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Đen', 'bia-den-stats-month', 'keg', 0, 100000, 1000, ?)`
  ).run(BLACK_ID, BLACK_PRICE);
}

function cleanup() {
  db.prepare(
    `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
  ).run(CID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(CID);
  db.prepare(`UPDATE customers SET monthly_purchased_liters = 0 WHERE id = ?`).run(CID);
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sales', require('../routes/api/sales'));
  return app;
}

function setStats(year, month, liters, yellow, black) {
  db.prepare(
    `INSERT OR REPLACE INTO customer_monthly_stats
       (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(CID, year, month, liters, yellow, black);
}

function getStats(year, month) {
  return db
    .prepare(
      `SELECT purchased_liters, purchased_yellow_liters, purchased_black_liters
       FROM customer_monthly_stats WHERE customer_id = ? AND year = ? AND month = ?`
    )
    .get(CID, year, month);
}

function makeSale(date, items) {
  const saleId = db
    .prepare(
      `INSERT INTO sales (customer_id, date, sale_time, total, profit, type, archived)
       VALUES (?, ?, '10:00:00', 0, 0, 'sale', 0)`
    )
    .run(CID, date).lastInsertRowid;
  for (const it of items) {
    db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, reward_quantity, delivered_quantity)
       VALUES (?, ?, 'x', ?, ?, 1000, 0, ?, 0, ?)`
    ).run(saleId, it.productId, it.quantity, it.price, it.quantity, it.quantity);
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

afterEach(() => {
  cleanup();
  setup();
});

afterAll(() => {
  cleanup();
});

describe('S1: sửa đơn điều chỉnh stats theo THÁNG CỦA ĐƠN', () => {
  test('sửa đơn tháng cũ không đụng vào stats tháng hiện tại', async () => {
    const prev = prevBiz();
    const cur = currentBiz();
    const saleId = makeSale(`${prev.year}-${pad(prev.month)}-15`, [
      { productId: GOLD_ID, quantity: 100, price: GOLD_PRICE },
    ]);
    setStats(prev.year, prev.month, 100, 100, 0);
    setStats(cur.year, cur.month, 200, 150, 50);
    db.prepare('UPDATE customers SET monthly_purchased_liters = 200 WHERE id = ?').run(CID);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ customerId: CID, items: [{ productId: GOLD_ID, quantity: 40, price: GOLD_PRICE }] });
    expect(res.status).toBe(200);

    // Tháng của đơn: 100 → 40
    expect(Number(getStats(prev.year, prev.month).purchased_liters)).toBe(40);
    // Tháng hiện tại: KHÔNG đổi
    expect(Number(getStats(cur.year, cur.month).purchased_liters)).toBe(200);
    expect(Number(getStats(cur.year, cur.month).purchased_yellow_liters)).toBe(150);
    // Bộ đếm của khách (tháng hiện tại): KHÔNG đổi
    expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(CID).monthly_purchased_liters)).toBe(200);
  });
});

describe('S2: khôi phục đơn rebuild đủ vàng/đen', () => {
  test('restore đơn đã xoá → purchased_yellow/black đúng, không mất', async () => {
    const cur = currentBiz();
    const saleId = makeSale(`${cur.year}-${pad(cur.month)}-05`, [
      { productId: GOLD_ID, quantity: 60, price: GOLD_PRICE },
      { productId: BLACK_ID, quantity: 20, price: BLACK_PRICE },
    ]);
    // Giả lập đơn đã bị xoá (archived = 1) và stats đang thiếu đơn này.
    db.prepare('UPDATE sales SET archived = 1 WHERE id = ?').run(saleId);
    setStats(cur.year, cur.month, 0, 0, 0);

    const res = await request(app).post(`/api/sales/${saleId}/restore`).send({});
    expect(res.status).toBe(200);

    const stats = getStats(cur.year, cur.month);
    expect(Number(stats.purchased_liters)).toBe(80);
    expect(Number(stats.purchased_yellow_liters)).toBe(60);
    expect(Number(stats.purchased_black_liters)).toBe(20);
  });
});

describe('S3: sync-volume tháng cũ không ghi đè bộ đếm tháng hiện tại', () => {
  test('sync tháng trước giữ nguyên customers.monthly_purchased_liters', async () => {
    const prev = prevBiz();
    const cur = currentBiz();
    const saleId = makeSale(`${prev.year}-${pad(prev.month)}-10`, [
      { productId: GOLD_ID, quantity: 50, price: GOLD_PRICE },
    ]);
    db.prepare('UPDATE customers SET monthly_purchased_liters = 123 WHERE id = ?').run(CID);

    const res = await request(app)
      .post('/api/sales/sync-volume')
      .send({ customerId: CID, year: prev.year, month: prev.month });
    expect(res.status).toBe(200);
    expect(res.body.liters).toBe(50);

    // Bộ đếm tháng hiện tại không bị ghi đè bởi số của tháng trước.
    const counter = db
      .prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?')
      .get(CID).monthly_purchased_liters;
    expect(Number(counter)).toBe(123);

    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  });
});
