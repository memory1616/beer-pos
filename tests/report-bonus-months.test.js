/**
 * GET /report/bonus-months — danh sách tháng có dữ liệu thưởng
 * ─────────────────────────────────────────────────────────────────────────────
 * Bộ chọn tháng ở tab "Trả thưởng" của trang Báo cáo cần biết những tháng
 * nào thực sự có thưởng để chỉ hiện các lựa chọn hữu ích (thay vì 12 tháng
 * trống trơn).
 *
 * Hợp đồng:
 *   - `months[]`: `{ month, year, label, needToPay, customerCount }`
 *   - `month`/`year` là THÁNG BÁO CÁO (M) — khớp với
 *     `/report/bonus-report?month=M&year=Y` (kỳ thưởng = M-1).
 *   - Mới nhất trước, tối đa 12 tháng.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(20000);

let adminApp;
let goldProductId;
let customerId;

const NOW = new Date();
const YEAR = NOW.getFullYear();
const MONTH = NOW.getMonth() + 1; // tháng hiện tại (1-12)

// Kỳ thưởng của báo cáo tháng M = tháng M-1
const REWARD_MONTH = MONTH === 1 ? 12 : MONTH - 1;
const REWARD_YEAR = MONTH === 1 ? YEAR - 1 : YEAR;

const monthStr = String(REWARD_MONTH).padStart(2, '0');
const yearStr = String(REWARD_YEAR);

function createNewShopCustomer(name) {
  const r = db
    .prepare(
      "INSERT INTO customers (name, phone, created_at, promotion_enabled, new_shop_enabled, reward_enabled, archived) " +
        "VALUES (?, '0900000998', ?, 1, 1, 1, 0)"
    )
    .run(name, `${yearStr}-${monthStr}-10 09:00:00`);
  return r.lastInsertRowid;
}

function makePurchase(customerId, quantity) {
  const date = `${yearStr}-${monthStr}-15`;
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted) " +
        "VALUES (?, ?, 0, 'sale', ?, ?, '09:00:00', 0, 0)"
    )
    .run(customerId, quantity * 10000, date, date);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price) VALUES (?, ?, ?, 10000, 5000)'
  ).run(saleId, goldProductId, quantity);
  return saleId;
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/report', require('../routes/reportData'));

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_bonus_months_sku', 'Bia Vàng Test Months', 10000, 5000, 10000, 'keg', 0)"
    )
    .run();
  goldProductId = prod.lastInsertRowid;

  db.prepare(
    "UPDATE promotion_settings SET new_shop_enabled = 1, new_shop_gold_buy = 10, new_shop_gold_free = 1 WHERE id = 1"
  ).run();
});

afterEach(() => {
  if (!customerId) return;
  db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(customerId);
  db.prepare('DELETE FROM sales WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM reward_history WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);
  customerId = null;
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(goldProductId);
  } catch (_) {
    /* best-effort */
  }
});

describe('GET /report/bonus-months', () => {
  test('trả về 200 với danh sách tháng', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.months)).toBe(true);
  });

  test('mỗi tháng có month, year, label, needToPay, customerCount', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    for (const m of res.body.months) {
      expect(typeof m.month).toBe('number');
      expect(typeof m.year).toBe('number');
      expect(typeof m.label).toBe('string');
      expect(typeof m.needToPay).toBe('number');
      expect(typeof m.customerCount).toBe('number');
    }
  });

  test('tối đa 12 tháng, mới nhất trước', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.body.months.length).toBeLessThanOrEqual(12);
    if (res.body.months.length >= 2) {
      const key = (m) => m.year * 100 + m.month;
      expect(key(res.body.months[0])).toBeGreaterThan(key(res.body.months[1]));
    }
  });

  test('khách quán mới trong kỳ → tháng tương ứng có needToPay > 0', async () => {
    customerId = createNewShopCustomer('KH BONUS MONTHS');
    makePurchase(customerId, 35); // → 3L thưởng quán mới

    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.status).toBe(200);
    const hit = res.body.months.find((m) => m.month === MONTH && m.year === YEAR);
    expect(hit).toBeTruthy();
    expect(hit.needToPay).toBeGreaterThan(0);
    expect(hit.customerCount).toBeGreaterThan(0);
  });

  test('tháng báo cáo M → kỳ thưởng M-1 (khớp với /report/bonus-report)', async () => {
    customerId = createNewShopCustomer('KH BONUS MONTHS ALIGN');
    makePurchase(customerId, 35);

    const monthsRes = await request(adminApp).get('/report/bonus-months');
    const reportRes = await request(adminApp).get(`/report/bonus-report?month=${MONTH}&year=${YEAR}`);
    expect(reportRes.status).toBe(200);

    const hit = monthsRes.body.months.find((m) => m.month === MONTH && m.year === YEAR);
    expect(hit).toBeTruthy();
    expect(hit.needToPay).toBe(reportRes.body.totalNeedToPay);
  });
});
