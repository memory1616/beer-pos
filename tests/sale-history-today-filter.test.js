/**
 * BỘ LỌC "HÔM NAY" cho danh sách ĐƠN GẦN ĐÂY (2026-11-29)
 * ─────────────────────────────────────────────────────────────────────────────
 * Yêu cầu: thêm bộ lọc "hôm nay" cho 2 trang:
 *   - Admin:    GET /sale/history?today=1
 *   - Tài xế:   GET /api/driver/sale/history?today=1
 *
 * Quy tắc:
 *   - Lọc theo `created_on` (ngày LẬP đơn thực tế, giờ VN) — KHÔNG phải
 *     `sales.date` (với đơn ĐẶT TRƯỚC, `date` là ngày GIAO tương lai).
 *   - ƯU TIÊN đơn trong ngày: khi bật bộ lọc, đơn hôm nay nằm trước.
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(20000);

let adminApp;
let driverApp;

const TEST_DRIVER = 'test_filter_today_driver';
const DRIVER_B = 'test_filter_today_driver_b';
const PASSWORD = 'FilterToday123';

let custId;
let productId;

function today(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

function makeSale(opts = {}) {
  const dateStr = opts.date || today();
  const createdOn = opts.createdOn || dateStr;
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, type, date, created_on, sale_time, driver_username, archived, deleted) " +
        "VALUES (?, 100000, 'sale', ?, ?, ?, ?, 0, 0)"
    )
    .run(
      custId,
      dateStr,
      createdOn,
      opts.saleTime || '10:00:00',
      opts.driver === undefined ? TEST_DRIVER : opts.driver
    );
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
  ).run(saleId, productId);
  return saleId;
}

function cleanup() {
  try {
    db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(
      custId
    );
    db.prepare('DELETE FROM sales WHERE customer_id = ?').run(custId);
  } catch (_) {
    /* best-effort */
  }
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/sale', require('../routes/sales'));

  driverApp = express();
  driverApp.use(express.json());
  driverApp.use((req, res, next) => {
    req.user = { username: TEST_DRIVER, role: 'DRIVER' };
    next();
  });
  driverApp.use('/api/driver/sale', require('../routes/api/driverSale'));

  const cust = db
    .prepare(
      "INSERT INTO customers (name, phone, address, keg_balance, debt, created_at) " +
        "VALUES ('KHÁCH TEST FILTER TODAY', '0900000099', 'Địa chỉ', 0, 0, datetime('now'))"
    )
    .run();
  custId = cust.lastInsertRowid;

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_filter_today_sku', 'Bia Filter Today', 1000, 11000, 20000, 'keg', 0)"
    )
    .run();
  productId = prod.lastInsertRowid;

  const { hashPassword } = require('../src/utils/password');
  const hash = hashPassword(PASSWORD);
  db.prepare(
    "INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name) VALUES (?, ?, 'DRIVER', 1, 'Tài xế A')"
  ).run(TEST_DRIVER, hash);
  db.prepare(
    "INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name) VALUES (?, ?, 'DRIVER', 1, 'Tài xế B')"
  ).run(DRIVER_B, hash);
});

afterEach(() => cleanup());

afterAll(() => {
  cleanup();
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?)').run(TEST_DRIVER, DRIVER_B);
  } catch (_) {
    /* best-effort */
  }
});

describe('GET /sale/history — bộ lọc hôm nay (Admin)', () => {
  test('today=1 → chỉ trả đơn lập trong ngày hôm nay', async () => {
    const idToday = makeSale({ date: today(), createdOn: today() });
    const idOld = makeSale({ date: today(-3), createdOn: today(-3) });

    const res = await request(adminApp).get('/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(idToday);
    expect(ids).not.toContain(idOld);
  });

  test('không có today → vẫn trả đơn cũ (bộ lọc tháng mặc định)', async () => {
    const idOld = makeSale({ date: today(-3), createdOn: today(-3) });

    const res = await request(adminApp).get('/sale/history?limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(idOld);
  });

  test('đơn ĐẶT TRƯỚC (date = ngày mai) lập hôm nay → vẫn nằm trong bộ lọc hôm nay', async () => {
    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, type, date, created_on, sale_time, driver_username, archived, deleted, preorder_status, preorder_date) " +
          "VALUES (?, 100000, 'sale', ?, ?, '09:00:00', ?, 0, 0, 'SCHEDULED', ?)"
      )
      .run(custId, today(1), today(), TEST_DRIVER, today(1));
    const preorderId = r.lastInsertRowid;
    db.prepare(
      'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
    ).run(preorderId, productId);

    const res = await request(adminApp).get('/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(preorderId);
  });

  // ── ĐƠN ĐẶT TRƯỚC lập HÔM QUA, giao HÔM NAY (2026-11-30) ────────────
  // Đơn đặt trước đã RELEASED có:
  //   created_on   = hôm qua  (ngày lập đơn)
  //   preorder_date = hôm nay  (NGÀY GIAO)
  // → Bộ lọc "hôm nay" phải lấy theo NGÀY GIAO, không theo ngày lập đơn.
  test('đơn ĐẶT TRƯỚC lập hôm qua, giao HÔM NAY (đã release) → vẫn thấy', async () => {
    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, type, date, created_on, sale_time, driver_username, archived, deleted, preorder_status, preorder_date) " +
          "VALUES (?, 100000, 'sale', ?, ?, '09:00:00', ?, 0, 0, 'RELEASED', ?)"
      )
      .run(custId, today(), today(-1), TEST_DRIVER, today());
    const preorderId = r.lastInsertRowid;
    db.prepare(
      'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
    ).run(preorderId, productId);

    const res = await request(adminApp).get('/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(preorderId);
  });

  test('đơn ĐẶT TRƯỚC lập hôm qua, giao NGÀY KHÁC → không thấy trong bộ lọc hôm nay', async () => {
    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, type, date, created_on, sale_time, driver_username, archived, deleted, preorder_status, preorder_date) " +
          "VALUES (?, 100000, 'sale', ?, ?, '09:00:00', ?, 0, 0, 'RELEASED', ?)"
      )
      .run(custId, today(2), today(-1), TEST_DRIVER, today(2));
    const preorderId = r.lastInsertRowid;
    db.prepare(
      'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
    ).run(preorderId, productId);

    const res = await request(adminApp).get('/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).not.toContain(preorderId);
  });
});

describe('GET /api/driver/sale/history — bộ lọc hôm nay (Tài xế)', () => {
  test('today=1 → chỉ trả đơn lập hôm nay', async () => {
    const idToday = makeSale({ date: today(), createdOn: today() });
    const idOld = makeSale({ date: today(-3), createdOn: today(-3) });

    const res = await request(driverApp).get('/api/driver/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(idToday);
    expect(ids).not.toContain(idOld);
  });

  test('today=1 → không trả đơn của tài xế khác', async () => {
    const idOther = makeSale({ date: today(), createdOn: today(), driver: DRIVER_B });

    const res = await request(driverApp).get('/api/driver/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).not.toContain(idOther);
  });

  test('đơn ĐẶT TRƯỚC lập hôm qua, giao HÔM NAY (đã release) → vẫn thấy', async () => {
    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, type, date, created_on, sale_time, driver_username, archived, deleted, preorder_status, preorder_date) " +
          "VALUES (?, 100000, 'sale', ?, ?, '09:00:00', ?, 0, 0, 'RELEASED', ?)"
      )
      .run(custId, today(), today(-1), TEST_DRIVER, today());
    const preorderId = r.lastInsertRowid;
    db.prepare(
      'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
    ).run(preorderId, productId);

    const res = await request(driverApp).get('/api/driver/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids).toContain(preorderId);
  });
});

describe('ƯU TIÊN đơn trong ngày', () => {
  test('đơn hôm nay nằm TRƯỚC đơn cũ trong danh sách', async () => {
    // Đơn cũ có `date` lớn hơn (đơn đặt trước lập 3 ngày trước, giao hôm nay).
    const idOld = makeSale({ date: today(), createdOn: today(-3) });
    const idNew = makeSale({ date: today(), createdOn: today() });

    const res = await request(adminApp).get('/sale/history?limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids.indexOf(idNew)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(idNew)).toBeLessThan(ids.indexOf(idOld));
  });

  test('trong nhóm hôm nay, đơn mới hơn nằm trước', async () => {
    const idMorning = makeSale({ date: today(), createdOn: today(), saleTime: '08:00:00' });
    const idEvening = makeSale({ date: today(), createdOn: today(), saleTime: '18:00:00' });

    const res = await request(adminApp).get('/sale/history?today=1&limit=100');
    expect(res.status).toBe(200);
    const ids = res.body.sales.map((s) => s.id);
    expect(ids.indexOf(idEvening)).toBeLessThan(ids.indexOf(idMorning));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// HÀNH VI MẶC ĐỊNH — ĐƠN GẦN ĐÂY = HÔM NAY, CHỌN THÁNG MỚI XEM THÁNG
// (2026-11-29)
// ═══════════════════════════════════════════════════════════════════════════
describe('Hành vi mặc định của bộ lọc', () => {
  const fs = require('fs');
  const path = require('path');
  const { readSalesClient } = require('./helpers/readSources');
  const salesJs = readSalesClient();

  test('mặc định saleHistoryOnlyToday = TRUE (mở trang = đơn hôm nay)', () => {
    expect(salesJs).toMatch(/var saleHistoryOnlyToday = true;/);
  });

  test('populateSaleHistoryMonthFilter: option đầu là "Hôm nay" và được chọn mặc định', () => {
    expect(salesJs).toMatch(/label:\s*'Hôm nay',\s*value:\s*'today'/);
    expect(salesJs).toMatch(/sel\.value = 'today';/);
  });

  test('chọn THÁNG → tắt lọc hôm nay (xem trong tháng)', () => {
    expect(salesJs).toMatch(
      /function filterSaleHistoryByMonth\(year, month\)[\s\S]*?saleHistoryOnlyToday = !\(year && month\);/
    );
  });

  test('chọn lại "Hôm nay" → bật lọc hôm nay', () => {
    expect(salesJs).toMatch(
      /function onSaleHistoryMonthChange\(value\)[\s\S]*?value === 'today'[\s\S]*?filterSaleHistoryByMonth\(null, null\);/
    );
  });

  test('dropdown không còn option "Tất cả" hardcode trong HTML (do JS sinh)', () => {
    const adminHtml = fs.readFileSync(path.join(__dirname, '../views/sales.html'), 'utf8');
    const driverHtml = fs.readFileSync(path.join(__dirname, '../views/driver/sale.html'), 'utf8');
    for (const html of [adminHtml, driverHtml]) {
      const selectBlock = html.match(/<select id="saleHistoryMonth"[\s\S]*?<\/select>/);
      expect(selectBlock).toBeTruthy();
      expect(selectBlock[0]).not.toMatch(/<option/);
    }
  });
});
