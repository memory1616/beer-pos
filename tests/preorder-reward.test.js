/**
 * Pre-order + Reward Deduction — đơn đặt trước VẪN được trả thưởng.
 *
 * BUG (2026-12-01): `routes/api/sales.js` chặn thưởng cho đơn đặt trước ở CẢ
 *   khâu áp dụng (`!preorderDate`) lẫn ghi nhận claim → đơn đặt trước không
 *   bao giờ được trả thưởng và `reward_history` không có → khách mất thưởng
 *   vĩnh viễn.
 *
 * Quyết định nghiệp vụ: đơn đặt trước được coi là "đơn hàng đầu tiên" của
 *   kỳ thưởng → trả thưởng NGAY khi tạo.
 *
 * Kiểm chứng:
 *   P1. Đơn đặt trước có tạo được `reward_history` (ghi nhận đã trả thưởng).
 *   P2. Đơn đặt trước KHÔNG bị trả thưởng 2 lần cho cùng 1 tháng.
 *   P3. Bia thưởng nằm TRONG số lượng đặt → `paid_quantity` < `quantity`,
 *       `delivered_quantity` >= `quantity`.
 *   P4. Đơn đặt trước vẫn KHÔNG cộng sản lượng lúc tạo (chỉ cộng khi release).
 *   P5. Ghi nhận thưởng dùng note CÓ DẤU "tháng" để các query chống trả
 *       trùng (`LIKE '%tháng M/Y%'`) khớp được.
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(30000);

const ADMIN_USER = 'pre_reward_admin';
const CUSTOMER_ID = 999993;
const GOLD_ID = 990031;
const GOLD_PRICE = 30000;

function buildApp() {
  const a = express();
  a.use(express.json());
  a.use((req, res, next) => {
    req.user = { username: ADMIN_USER, role: 'ADMIN' };
    next();
  });
  a.use('/api/sales', require('../routes/api/sales'));
  return a;
}

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'PreOrder Reward Test', '0909555555', '2026-01-01', 1, 1)`
  ).run(CUSTOMER_ID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-preorder-reward', 'keg', 0, 100000, 1000, ?)`
  ).run(GOLD_ID, GOLD_PRICE);
}

function cleanup() {
  db.prepare(
    `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
  ).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(
    `UPDATE customers SET monthly_purchased_liters = 0, reward_claimed = 0, reward_claimed_at = NULL WHERE id = ?`
  ).run(CUSTOMER_ID);
}

function futureDate(daysAhead = 3) {
  const d = new Date(Date.now() + 7 * 3600 * 1000 + daysAhead * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Tạo quyền lợi thưởng cho khách: sản lượng đủ tier ở tháng trước +
 * `pending_rewards` (để `getRewardForPrevMonth` trả về eligible).
 */
function grantReward(liters = 20) {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 15);
  const year = prev.getFullYear();
  const month = prev.getMonth() + 1;
  const date = `${year}-${String(month).padStart(2, '0')}-15`;

  // Đơn tháng trước với sản lượng đủ tier (mặc định tier 300L).
  const saleId = db
    .prepare(
      `INSERT INTO sales (customer_id, date, total, profit, type, archived) VALUES (?, ?, 0, 0, 'sale', 0)`
    )
    .run(CUSTOMER_ID, date).lastInsertRowid;
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, delivered_quantity)
     VALUES (?, ?, 'bia-vang-preorder-reward', ?, ?, 1000, 0, ?, ?)`
  ).run(saleId, GOLD_ID, 500, GOLD_PRICE, 500, 500);

  db.prepare(
    `INSERT OR REPLACE INTO pending_rewards
      (customer_id, reward_month, reward_year, reward_liters, reward_yellow_liters, reward_black_liters, mode, reward_tier, product_id)
     VALUES (?, ?, ?, ?, ?, 0, 'MIXED', ?, ?)`
  ).run(CUSTOMER_ID, month, year, liters, liters, `BONUS_${liters}L`, GOLD_ID);

  return { year, month };
}

let app;

beforeAll(() => {
  cleanup();
  setup();
  app = buildApp();
});

afterAll(() => {
  cleanup();
});

beforeEach(() => {
  cleanup();
  setup();
});

describe('Đơn đặt trước + thưởng sản lượng', () => {
  test('P1: đơn đặt trước được ghi nhận trả thưởng (reward_history có bản ghi)', async () => {
    grantReward(20);

    const res = await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    expect(res.status).toBe(200);

    const history = db
      .prepare('SELECT reward_liters, note FROM reward_history WHERE customer_id = ?')
      .all(CUSTOMER_ID);
    expect(history.length).toBe(1);
    expect(history[0].reward_liters).toBe(40);
  });

  test('P5: note ghi nhận thưởng dùng "tháng" CÓ DẤU (khớp query chống trả trùng)', async () => {
    const { year, month } = grantReward(20);

    await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    const history = db
      .prepare('SELECT note FROM reward_history WHERE customer_id = ?')
      .get(CUSTOMER_ID);

    expect(history.note).toContain('tháng');
    expect(history.note).not.toContain('thang ');

    // Query chống trả trùng (dùng chung trong toàn hệ thống) phải match.
    const matched = db
      .prepare('SELECT COUNT(*) as cnt FROM reward_history WHERE customer_id = ? AND note LIKE ?')
      .get(CUSTOMER_ID, `%tháng ${month}/${year}%`);
    expect(matched.cnt).toBe(1);
  });

  test('P2: đơn đặt trước thứ 2 KHÔNG bị trả thưởng lần 2 cho cùng tháng', async () => {
    grantReward(20);

    await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 30, price: GOLD_PRICE }],
        preorderDate: futureDate(4),
      });

    const history = db
      .prepare('SELECT COUNT(*) as cnt FROM reward_history WHERE customer_id = ?')
      .get(CUSTOMER_ID);
    expect(history.cnt).toBe(1);
  });

  test('P3: bia thưởng nằm TRONG số lượng đặt (paid < quantity, delivered >= quantity)', async () => {
    grantReward(20);

    const res = await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    const row = db
      .prepare(
        `SELECT quantity, paid_quantity, reward_quantity, delivered_quantity
         FROM sale_items WHERE sale_id = ? AND product_id = ?`
      )
      .get(res.body.id, GOLD_ID);

    expect(row.quantity).toBe(50);
    // Tháng trước seed 500L vàng → mốc 500 tặng 40, không dùng số pending cũ.
    expect(row.paid_quantity).toBe(10);
    expect(row.reward_quantity).toBe(40);
    expect(row.delivered_quantity).toBe(50); // giao đúng số đặt
  });

  test('P4: đơn đặt trước KHÔNG cộng sản lượng lúc tạo (chỉ cộng khi release)', async () => {
    grantReward(20);

    await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    const cust = db
      .prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?')
      .get(CUSTOMER_ID);
    expect(cust.monthly_purchased_liters).toBe(0);
  });

  test('đơn đặt trước có gắn thưởng → sales.promo_type = MONTHLY_BONUS (chặn sửa đơn)', async () => {
    grantReward(20);

    const res = await request(app)
      .post('/api/sales')
      .send({
        customerId: CUSTOMER_ID,
        items: [{ productId: GOLD_ID, quantity: 50, price: GOLD_PRICE }],
        preorderDate: futureDate(3),
      });

    const sale = db
      .prepare('SELECT promo_type, reward_liters_used FROM sales WHERE id = ?')
      .get(res.body.id);

    expect(sale.promo_type).toBe('MONTHLY_BONUS');
    expect(sale.reward_liters_used).toBe(40);
  });
});
