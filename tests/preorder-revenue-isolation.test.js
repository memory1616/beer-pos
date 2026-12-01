/**
 * ĐƠN ĐẶT TRƯỚC CHƯA RELEASE KHÔNG ĐƯỢC TÍNH DOANH THU
 * ─────────────────────────────────────────────────────────────────────────────
 * Vấn đề: `PreOrderSQL.COUNTED_FILTER` (loại đơn `SCHEDULED`) chỉ được
 * dùng ở ~1/3 nơi tính doanh thu. Phần còn lại cộng doanh thu của đơn
 * đặt trước CHƯA GIAO → dashboard/báo cáo sai, và đơn giao tháng sau
 * lọt vào tháng hiện tại.
 *
 * Spec: docs/superpowers/specs/2026-11-30-preorder-revenue-isolation-design.md
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');
const { vietnamToday, vietnamDate } = require('./helpers/vietnamDate');

jest.setTimeout(20000);

let adminApp;

const PENDING_TOTAL = 555000;
let custId;
let productId;

/** Tạo 1 đơn đặt trước. */
function makePreorder(preorderDate, createdOn, status, total = PENDING_TOTAL) {
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted, preorder_status, preorder_date) " +
        "VALUES (?, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0, ?, ?)"
    )
    .run(custId, total, Math.round(total / 5), preorderDate, createdOn, status, preorderDate);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 50, 10000)'
  ).run(saleId, productId);
  return saleId;
}

/** Tạo 1 đơn thường. */
function makeSale(dateStr, createdOn, total = 100000) {
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted) " +
        "VALUES (?, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0)"
    )
    .run(custId, total, Math.round(total / 5), dateStr, createdOn);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
  ).run(saleId, productId);
  return saleId;
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/dashboard', require('../routes/dashboard'));
  adminApp.use('/report', require('../routes/reportData'));
  adminApp.use('/analytics', require('../routes/analytics'));
  adminApp.use('/api/analytics', require('../routes/api/analytics'));
  adminApp.use('/api/batch', require('../routes/api/batch'));
  adminApp.use('/customers', require('../routes/customers'));
  adminApp.use('/api/sales', require('../routes/api/sales'));
  adminApp.use('/api/customers', require('../routes/api/customers'));
  adminApp.use('/api/state', require('../routes/api/state'));

  const cust = db
    .prepare(
      "INSERT INTO customers (name, phone, address, keg_balance, debt, created_at) " +
        "VALUES ('KHÁCH TEST PREORDER REVENUE', '0900000777', 'Địa chỉ', 0, 0, datetime('now'))"
    )
    .run();
  custId = cust.lastInsertRowid;

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_preorder_rev_sku', 'Bia Preorder Rev', 1000, 11000, 20000, 'keg', 0)"
    )
    .run();
  productId = prod.lastInsertRowid;
});

afterEach(() => {
  db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(
    custId
  );
  db.prepare('DELETE FROM sales WHERE customer_id = ?').run(custId);
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
  } catch (_) {
    /* best-effort */
  }
});

describe('GET /dashboard/data — không tính đơn đặt trước chưa release', () => {
  test('todayStats KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue);
  });

  test('todayStats KHÔNG chứa đơn SCHEDULED lập hôm qua, giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue);
  });

  test('todayStats VẪN chứa đơn RELEASED giao hôm nay (không loại nhầm)', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue + PENDING_TOTAL);
  });

  test('monthStats KHÔNG chứa đơn SCHEDULED giao tháng sau', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.monthStats.revenue;

    makePreorder(vietnamDate(30), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.monthStats.revenue).toBe(beforeRevenue);
  });

  test('monthStats KHÔNG chứa đơn RELEASED giao tháng sau (đơn giao tương lai)', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.monthStats.revenue;

    makePreorder(vietnamDate(30), vietnamToday(), 'RELEASED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.monthStats.revenue).toBe(beforeRevenue);
  });

  test('topProducts KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeQty = before.body.topProducts.map((p) => p.total_qty);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.topProducts.map((p) => p.total_qty)).toEqual(beforeQty);
  });

  test('topCustomers KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeTotals = before.body.topCustomers.map((c) => c.total);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.topCustomers.map((c) => c.total)).toEqual(beforeTotals);
  });
});

describe('GET /report/data — không tính đơn đặt trước chưa release', () => {
  test('totalRevenue KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRevenue = before.body.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.totalRevenue).toBe(beforeRevenue);
  });

  test('totalRevenue VẪN chứa đơn RELEASED', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRevenue = before.body.totalRevenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.totalRevenue).toBe(beforeRevenue + PENDING_TOTAL);
  });

  test('totalRevenue KHÔNG chứa đơn SCHEDULED giao tháng sau', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRevenue = before.body.totalRevenue;

    makePreorder(vietnamDate(30), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.totalRevenue).toBe(beforeRevenue);
  });

  test('todayDeliveries KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeKegs = before.body.todayDeliveries.totalKegs;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.todayDeliveries.totalKegs).toBe(beforeKegs);
  });

  test('daily KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeDaily = JSON.stringify(before.body.daily);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(JSON.stringify(after.body.daily)).toBe(beforeDaily);
  });

  test('profitByProduct KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRows = JSON.stringify(before.body.profitByProduct);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(JSON.stringify(after.body.profitByProduct)).toBe(beforeRows);
  });

  test('profitByCustomer KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRows = JSON.stringify(before.body.profitByCustomer);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(JSON.stringify(after.body.profitByCustomer)).toBe(beforeRows);
  });
});

describe('DailyReportService.queryDayStats — không tính đơn đặt trước chưa release', () => {
  const DailyReportService = require('../src/services/DailyReportService');

  test('revenue/orders KHÔNG chứa đơn SCHEDULED giao hôm nay', () => {
    const before = DailyReportService.queryDayStats(vietnamToday());
    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');
    const after = DailyReportService.queryDayStats(vietnamToday());
    expect(after.revenue).toBe(before.revenue);
    expect(after.orders).toBe(before.orders);
  });

  test('revenue VẪN chứa đơn RELEASED giao hôm nay', () => {
    const before = DailyReportService.queryDayStats(vietnamToday());
    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');
    const after = DailyReportService.queryDayStats(vietnamToday());
    expect(after.revenue).toBe(before.revenue + PENDING_TOTAL);
  });

  test('liters/topProducts KHÔNG chứa đơn SCHEDULED giao hôm nay', () => {
    const before = DailyReportService.queryDayStats(vietnamToday());
    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');
    const after = DailyReportService.queryDayStats(vietnamToday());
    expect(after.liters).toBe(before.liters);
    expect(JSON.stringify(after.topProducts)).toBe(JSON.stringify(before.topProducts));
  });
});

describe('Analytics — không tính đơn đặt trước chưa release', () => {
  test('GET /analytics/summary: today/month KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/analytics/summary');
    const beforeToday = before.body.today.revenue;
    const beforeMonth = before.body.month.revenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/analytics/summary');
    expect(after.body.today.revenue).toBe(beforeToday);
    expect(after.body.month.revenue).toBe(beforeMonth);
  });

  test('GET /analytics/summary: month KHÔNG chứa đơn RELEASED giao tháng sau', async () => {
    const before = await request(adminApp).get('/analytics/summary');
    const beforeMonth = before.body.month.revenue;

    makePreorder(vietnamDate(30), vietnamToday(), 'RELEASED');

    const after = await request(adminApp).get('/analytics/summary');
    expect(after.body.month.revenue).toBe(beforeMonth);
  });

  test('GET /api/analytics/profit-by-product KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/api/analytics/profit-by-product');
    const beforeRevenue = before.body.summary.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/api/analytics/profit-by-product');
    expect(after.body.summary.totalRevenue).toBe(beforeRevenue);
  });

  test('GET /api/analytics/profit-by-customer KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/api/analytics/profit-by-customer');
    const beforeRevenue = before.body.summary.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/api/analytics/profit-by-customer');
    expect(after.body.summary.totalRevenue).toBe(beforeRevenue);
  });

  test('GET /api/analytics/daily-cashflow KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/api/analytics/daily-cashflow');
    const beforeRevenue = before.body.summary.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/api/analytics/daily-cashflow');
    expect(after.body.summary.totalRevenue).toBe(beforeRevenue);
  });
});

describe('Batch + AnalyticsService — không tính đơn đặt trước chưa release', () => {
  test('AnalyticsService.getDashboardSummary("month") KHÔNG chứa đơn SCHEDULED', () => {
    const { AnalyticsService } = require('../src/services');
    const before = AnalyticsService.getDashboardSummary('month');

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = AnalyticsService.getDashboardSummary('month');
    expect(after.revenue).toBe(before.revenue);
    expect(after.orders).toBe(before.orders);
  });

  test('AnalyticsService.getDashboardSummary("month") VẪN chứa đơn RELEASED', () => {
    const { AnalyticsService } = require('../src/services');
    const before = AnalyticsService.getDashboardSummary('month');

    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');

    const after = AnalyticsService.getDashboardSummary('month');
    expect(after.revenue).toBe(before.revenue + PENDING_TOTAL);
  });

  test('AnalyticsService.getDashboardSummary("month") KHÔNG chứa đơn giao tháng sau', () => {
    const { AnalyticsService } = require('../src/services');
    const before = AnalyticsService.getDashboardSummary('month');

    makePreorder(vietnamDate(30), vietnamToday(), 'RELEASED');

    const after = AnalyticsService.getDashboardSummary('month');
    expect(after.revenue).toBe(before.revenue);
  });

  // ⚠️ Router `routes/api/batch.js` mount tại `/api/batch` và định nghĩa
  //    `router.post('/batch')` → URL thực tế là `POST /api/batch/batch`.
  test('POST /api/batch/batch type=analytics(revenue) KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'revenue', period: 'month', forceRefresh: true } }] });
    const beforeRevenue = before.body.results.analytics.data.total.revenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'revenue', period: 'month', forceRefresh: true } }] });
    expect(after.body.results.analytics.data.total.revenue).toBe(beforeRevenue);
  });

  test('POST /api/batch/batch type=analytics(products) KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'products', period: 'month', forceRefresh: true } }] });
    const beforeRows = JSON.stringify(before.body.results.analytics.data);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'products', period: 'month', forceRefresh: true } }] });
    expect(JSON.stringify(after.body.results.analytics.data)).toBe(beforeRows);
  });

  test('POST /api/batch/batch type=analytics(customers) KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'customers', period: 'month', forceRefresh: true } }] });
    const beforeRows = JSON.stringify(before.body.results.analytics.data);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp)
      .post('/api/batch/batch')
      .send({ requests: [{ type: 'analytics', params: { type: 'customers', period: 'month', forceRefresh: true } }] });
    expect(JSON.stringify(after.body.results.analytics.data)).toBe(beforeRows);
  });
});

describe('Customers + Region + walkin-kegs — không tính đơn đặt trước chưa release', () => {
  test('GET /customers/data: monthly_revenue/total_revenue KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/customers/data');
    const beforeC = before.body.customers.find((c) => c.id === custId);
    const beforeMonthly = beforeC?.monthly_revenue ?? 0;
    const beforeTotal = beforeC?.total_revenue ?? 0;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/customers/data');
    const afterC = after.body.customers.find((c) => c.id === custId);
    expect(afterC?.monthly_revenue ?? 0).toBe(beforeMonthly);
    expect(afterC?.total_revenue ?? 0).toBe(beforeTotal);
  });

  test('RegionService.getStats KHÔNG chứa đơn SCHEDULED', () => {
    const RegionService = require('../src/services/RegionService');
    const regions = RegionService.listRegions({ includeInactive: true });
    const region = regions[0];
    expect(region).toBeTruthy();
    db.prepare('UPDATE customers SET region_id = ? WHERE id = ?').run(region.id, custId);
    db.prepare('UPDATE sales SET region_id = ? WHERE customer_id = ?').run(region.id, custId);

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    const before = RegionService.getStats({ year, month });
    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');
    db.prepare('UPDATE sales SET region_id = ? WHERE customer_id = ?').run(region.id, custId);
    const after = RegionService.getStats({ year, month });

    const beforeTotal = before.reduce((s, r) => s + (r.revenue || 0), 0);
    const afterTotal = after.reduce((s, r) => s + (r.revenue || 0), 0);
    expect(afterTotal).toBe(beforeTotal);
  });

  test('GET /api/sales/walkin-kegs/summary: monthly KHÔNG chứa đơn SCHEDULED khách lẻ', async () => {
    const before = await request(adminApp).get('/api/sales/walkin-kegs/summary');
    const beforeMonthly = JSON.stringify(before.body.monthly);

    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted, preorder_status, preorder_date, deliver_kegs) " +
          "VALUES (NULL, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0, 'SCHEDULED', ?, 5)"
      )
      .run(PENDING_TOTAL, Math.round(PENDING_TOTAL / 5), vietnamToday(), vietnamToday(), vietnamToday());
    const walkinId = r.lastInsertRowid;

    const after = await request(adminApp).get('/api/sales/walkin-kegs/summary');
    expect(JSON.stringify(after.body.monthly)).toBe(beforeMonthly);

    db.prepare('DELETE FROM sales WHERE id = ?').run(walkinId);
  });
});

describe('last_sale dùng ngày giao thực (không phải ngày giao tương lai)', () => {
  test('GET /api/customers/:id: last_sale_date KHÔNG là ngày tương lai của đơn đặt trước', async () => {
    const future = vietnamDate(30);
    const saleId = makePreorder(future, vietnamToday(), 'RELEASED');
    makeSale(vietnamDate(-2), vietnamDate(-2));

    const res = await request(adminApp).get(`/api/customers/${custId}`);
    expect(res.status).toBe(200);
    expect(res.body.last_sale_date).not.toBe(future);
    expect(res.body.last_sale_date).toBe(vietnamDate(-2));
    expect(res.body.last_sale_days_ago).toBeGreaterThanOrEqual(0);

    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  });

  test('GET /api/customers/:id/stats: lastSaleDate KHÔNG là ngày tương lai của đơn đặt trước', async () => {
    const future = vietnamDate(30);
    const saleId = makePreorder(future, vietnamToday(), 'RELEASED');

    const res = await request(adminApp).get(`/api/customers/${custId}/stats`);
    expect(res.status).toBe(200);
    expect(res.body.lastSaleDate).not.toBe(future);

    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  });
});

// ── D2: danh sách vẫn PHẢI hiện đơn SCHEDULED (chỉ số liệu mới bị loại) ──
describe('D2 — đơn SCHEDULED vẫn hiện trong danh sách', () => {
  test('GET /api/state?entities=sales: đơn SCHEDULED vẫn hiện (không bị lọc)', async () => {
    const saleId = makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const res = await request(adminApp).get('/api/state/full?entities=sales');
    expect(res.status).toBe(200);
    const ids = (res.body.sales || []).map((s) => s.id);
    expect(ids).toContain(saleId);

    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  });
});
