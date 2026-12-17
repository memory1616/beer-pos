/**
 * SỬA ĐƠN (`PUT /api/sales/:id`) — sản lượng khuyến mãi phải cập nhật.
 *
 * BUG (audit 2026-12-15): khi Admin/tài xế sửa đơn (đổi số lượng giao) thì
 * sản lượng khuyến mãi KHÔNG được cập nhật đúng:
 *   E1. Sản lượng tháng bị hoàn theo `paid_quantity || quantity` cho cả dòng
 *       THƯỞNG → trừ thừa khi `paid_quantity = 0` (đơn bị thưởng trọn).
 *   E2. Body thiếu `customerId` (client cũ / màn tài xế) → bỏ qua điều chỉnh
 *       sản lượng VÀ ghi `sales.customer_id = NULL`.
 *   E3. Sửa đơn đặt trước `SCHEDULED` vẫn cộng sản lượng dù lúc tạo không cộng
 *       (chỉ cộng khi release) → cộng đôi.
 *   E4. Bộ đếm tháng hiện tại so bằng ngày LỊCH (`getVietnamDateStr`) trong khi
 *       lúc tạo đơn dùng ngày NGHIỆP VỤ (`getBusinessDateStr`).
 *
 * Đồng thời kiểm tra bia thưởng (reward_quantity) vẫn được áp khi sửa đơn.
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(30000);

const CID = 999981;
const GOLD_ID = 990081;
const GOLD_PRICE = 30000;

function bizYM() {
  return db.getBusinessDateStr().split('-').slice(0, 2).map(Number);
}

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'Update Promo Test', '0909333333', '2026-01-01', 1, 1)`
  ).run(CID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-update-promo', 'keg', 0, 100000, 1000, ?)`
  ).run(GOLD_ID, GOLD_PRICE);
}

function cleanup() {
  db.prepare(`DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`).run(CID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(CID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(CID);
  db.prepare(`UPDATE customers SET monthly_purchased_liters = 0, reward_claimed = 0 WHERE id = ?`).run(CID);
}

/** Cho khách quyền lợi thưởng tháng trước: sản lượng đủ tier + pending_rewards. */
function grantReward(liters) {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 15);
  const year = prev.getFullYear();
  const month = prev.getMonth() + 1;
  const date = `${year}-${String(month).padStart(2, '0')}-15`;
  const saleId = db
    .prepare(`INSERT INTO sales (customer_id, date, total, profit, type, archived) VALUES (?, ?, 0, 0, 'sale', 0)`)
    .run(CID, date).lastInsertRowid;
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, delivered_quantity)
     VALUES (?, ?, 'bia-vang-update-promo', ?, ?, 1000, 0, ?, ?)`
  ).run(saleId, GOLD_ID, 500, GOLD_PRICE, 500, 500);
  db.prepare(
    `INSERT OR REPLACE INTO pending_rewards
      (customer_id, reward_month, reward_year, reward_liters, reward_yellow_liters, reward_black_liters, mode, reward_tier, product_id)
     VALUES (?, ?, ?, ?, ?, 0, 'MIXED', ?, ?)`
  ).run(CID, month, year, liters, liters, `BONUS_${liters}L`, GOLD_ID);
  return { year, month };
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { username: 'update_promo_admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../routes/api/sales'));
  return app;
}

function makeSale(customerId, qty, opts = {}) {
  const saleId = db
    .prepare(
      `INSERT INTO sales (customer_id, date, total, profit, type, archived, preorder_status)
       VALUES (?, ?, 0, 0, 'sale', 0, ?)`
    )
    .run(customerId, db.getBusinessDateStr(), opts.preorderStatus || null).lastInsertRowid;
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, reward_quantity, delivered_quantity)
     VALUES (?, ?, 'bia-vang-update-promo', ?, ?, 1000, 0, ?, 0, ?)`
  ).run(saleId, GOLD_ID, qty, GOLD_PRICE, qty, qty);
  db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(qty, GOLD_ID);
  return saleId;
}

function seedStats(customerId, liters) {
  const [y, m] = bizYM();
  db.prepare(
    `INSERT OR REPLACE INTO customer_monthly_stats
       (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
     VALUES (?, ?, ?, ?, ?, 0)`
  ).run(customerId, y, m, liters, liters);
  db.prepare('UPDATE customers SET monthly_purchased_liters = ? WHERE id = ?').run(liters, customerId);
}

function statsOf(customerId) {
  const [y, m] = bizYM();
  return db
    .prepare('SELECT purchased_liters FROM customer_monthly_stats WHERE customer_id = ? AND year = ? AND month = ?')
    .get(customerId, y, m);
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

afterAll(cleanup);

describe('E1: hoàn sản lượng dùng đúng quy tắc paid_quantity (dòng thưởng)', () => {
  test('dòng thưởng paid_quantity = 0 không bị trừ thừa sản lượng', async () => {
    const saleId = makeSale(CID, 50);
    // Đơn cũ: khách đặt 50, bị thưởng trọn 50 → tính tiền 0 → không cộng sản lượng.
    db.prepare(
      `UPDATE sale_items SET paid_quantity = 0, reward_quantity = 50, reward_source = 'MONTHLY_BONUS' WHERE sale_id = ?`
    ).run(saleId);
    seedStats(CID, 0);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ customerId: CID, items: [{ productId: GOLD_ID, quantity: 10, price: GOLD_PRICE }] });

    expect(res.status).toBe(200);
    // Đang là 10 (không bị trừ 50 từ dòng thưởng cũ).
    expect(Number(statsOf(CID).purchased_liters)).toBe(10);
  });
});

describe('E2: body thiếu customerId → dùng khách hiện tại của đơn', () => {
  test('sản lượng tháng vẫn được điều chỉnh và không ghi customer_id = NULL', async () => {
    const saleId = makeSale(CID, 50);
    seedStats(CID, 50);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ items: [{ productId: GOLD_ID, quantity: 20, price: GOLD_PRICE }] });

    expect(res.status).toBe(200);
    expect(Number(statsOf(CID).purchased_liters)).toBe(20);
    expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(CID).monthly_purchased_liters)).toBe(20);
    expect(db.prepare('SELECT customer_id FROM sales WHERE id = ?').get(saleId).customer_id).toBe(CID);
  });
});

describe('E3: đơn đặt trước chưa release → không điều chỉnh sản lượng', () => {
  test('sửa đơn SCHEDULED không cộng sản lượng (tránh cộng đôi khi release)', async () => {
    const saleId = makeSale(CID, 50, { preorderStatus: 'SCHEDULED' });
    seedStats(CID, 0);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ customerId: CID, items: [{ productId: GOLD_ID, quantity: 30, price: GOLD_PRICE }] });

    expect(res.status).toBe(200);
    expect(Number(statsOf(CID).purchased_liters)).toBe(0);
    expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(CID).monthly_purchased_liters)).toBe(0);
  });
});

describe('Sửa đơn tính lại cả tháng, không cộng trừ trên số đã lệch', () => {
  test('đơn trước đó chưa được cộng sản lượng thì sửa xong vẫn bằng tổng các đơn', async () => {
    const otherId = makeSale(CID, 40);
    seedStats(CID, 40);
    const saleId = makeSale(CID, 10);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ customerId: CID, items: [{ productId: GOLD_ID, quantity: 25, price: GOLD_PRICE }] });

    expect(res.status).toBe(200);
    expect(otherId).toBeGreaterThan(0);
    expect(Number(statsOf(CID).purchased_liters)).toBe(65);
    expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(CID).monthly_purchased_liters)).toBe(65);
  });
});

describe('Bia thưởng được áp đúng khi sửa đơn', () => {
  test('sửa đơn cho khách có quyền lợi thưởng → reward_quantity > 0 và sản lượng = paid', async () => {
    grantReward(20);
    const saleId = makeSale(CID, 50);
    seedStats(CID, 50);

    const res = await request(app)
      .put(`/api/sales/${saleId}`)
      .send({ customerId: CID, items: [{ productId: GOLD_ID, quantity: 70, price: GOLD_PRICE }] });

    expect(res.status).toBe(200);
    const items = db
      .prepare('SELECT quantity, paid_quantity, reward_quantity, delivered_quantity FROM sale_items WHERE sale_id = ?')
      .all(saleId);
    const reward = items.reduce((s, i) => s + (i.reward_quantity || 0), 0);
    const delivered = items.reduce((s, i) => s + (i.delivered_quantity || 0), 0);
    const paid = items.reduce((s, i) => s + (i.paid_quantity || 0), 0);

    expect(reward).toBe(40);
    expect(delivered).toBe(70);
    expect(paid).toBe(30);
    // Sản lượng tháng = phần TÍNH TIỀN (70 - 40 = 30). Tháng trước seed 500L → thưởng 40L.
    expect(Number(statsOf(CID).purchased_liters)).toBe(30);
  });
});
