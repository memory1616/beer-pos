/**
 * Khoá hành vi "CHỈ ĐỌC" của /api/health-reports (Mục 1, 2, 4, 5, 6, 7, 8).
 *
 * NGUYÊN TẮC: mọi endpoint báo cáo dùng DB test copy, KHÔNG ghi vào
 * database.sqlite vận hành; không có route nào sửa / xoá / migration.
 */
'use strict';

const express = require('express');
const request = require('supertest');
const db = require('../database');
const healthReports = require('../routes/api/healthReports');
const csp = require('../src/http/cspDirectives');

function buildApp(role) {
  const app = express();
  app.use(express.json());
  app.use('/api/health-reports', (req, res, next) => {
    req.user = { role: role || 'ADMIN', username: role === 'DRIVER' ? 'test-driver' : 'test-admin' };
    next();
  }, healthReports);
  return app;
}

describe('/api/health-reports — báo cáo chỉ đọc', () => {
  const app = buildApp('ADMIN');

  test('CSP giữ nguyên cấu hình hiện tại và báo BP-SEC-08 OPEN', async () => {
    expect(csp.scriptSrc).toContain("'unsafe-inline'");
    const res = await request(app).get('/api/health-reports/security-status');
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body.csp.unsafeInline).toBe(true);
    const ids = res.body.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['BP-SEC-06', 'BP-SEC-08', 'BP-SEC-09']));
  });

  test('orphans: liệt kê đơn thiếu sale_items & job mồ côi, KHÔNG chỉnh sửa', async () => {
    const beforeSales = db.prepare('SELECT COUNT(*) AS c FROM sales').get().c;
    const beforeJobs = db.prepare('SELECT COUNT(*) AS c FROM debt_notification_jobs').get().c;

    const res = await request(app).get('/api/health-reports/orphans');
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body.missingSaleItems).toHaveProperty('total');
    expect(res.body.missingSaleItems).toHaveProperty('rows');
    expect(res.body.orphanDebtNotificationJobs).toHaveProperty('total');
    expect(res.body.orphanDebtNotificationJobs).toHaveProperty('rows');

    expect(db.prepare('SELECT COUNT(*) AS c FROM sales').get().c).toBe(beforeSales);
    expect(db.prepare('SELECT COUNT(*) AS c FROM debt_notification_jobs').get().c).toBe(beforeJobs);
  });

  test('sale-edit-preview: không đổi dữ liệu, trả before/after & cờ đổi loại thưởng', async () => {
    const sale = db.prepare("SELECT id, customer_id FROM sales WHERE type = 'sale' LIMIT 1").get();
    const beforeItems = db.prepare('SELECT COUNT(*) AS c FROM sale_items WHERE sale_id = ?').get(sale.id).c;
    const beforeTotal = db.prepare('SELECT total FROM sales WHERE id = ?').get(sale.id).total;

    const res = await request(app)
      .post('/api/health-reports/sale-edit-preview')
      .send({ saleId: sale.id, customerId: sale.customer_id, items: [] });
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body).toHaveProperty('before');
    expect(res.body).toHaveProperty('after');
    expect(res.body).toHaveProperty('giftTypeChanged');

    expect(db.prepare('SELECT COUNT(*) AS c FROM sale_items WHERE sale_id = ?').get(sale.id).c).toBe(beforeItems);
    expect(db.prepare('SELECT total FROM sales WHERE id = ?').get(sale.id).total).toBe(beforeTotal);
  });

  test('stock-balance: trả đối chiếu theo ngày, KHÔNG đổi tồn kho', async () => {
    const beforeStock = db.prepare('SELECT SUM(stock) AS s FROM products').get().s;
    const res = await request(app).get('/api/health-reports/stock-balance');
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body.summary).toHaveProperty('opening');
    expect(res.body.summary).toHaveProperty('closing');
    expect(Array.isArray(res.body.rows)).toBe(true);
    expect(db.prepare('SELECT SUM(stock) AS s FROM products').get().s).toBe(beforeStock);
  });

  test('driver-payroll & backup-integrity: chỉ đọc, trả cấu trúc dự kiến', async () => {
    const resPayroll = await request(app).get('/api/health-reports/driver-payroll');
    expect(resPayroll.status).toBe(200);
    expect(resPayroll.body.readOnly).toBe(true);
    expect(Array.isArray(resPayroll.body.rows)).toBe(true);

    const resBackup = await request(app).get('/api/health-reports/backup-integrity');
    expect(resBackup.status).toBe(200);
    expect(resBackup.body.readOnly).toBe(true);
  });

  test('operations-overview: chỉ đọc, trả cấu trúc tổng quan không đổi DB', async () => {
    const beforeSales = db.prepare('SELECT COUNT(*) AS c FROM sales').get().c;
    const beforeJobs = db.prepare('SELECT COUNT(*) AS c FROM debt_notification_jobs').get().c;
    const res = await request(app).get('/api/health-reports/operations-overview');
    expect(res.status).toBe(200);
    expect(res.body.readOnly).toBe(true);
    expect(res.body.services).toHaveProperty('app');
    expect(res.body.services).toHaveProperty('beerZaloHub');
    expect(res.body.sales).toHaveProperty('salesToday');
    expect(res.body.payments).toHaveProperty('sepayManual');
    expect(res.body.sync).toHaveProperty('pending');
    expect(res.body.backup).toHaveProperty('statusText');
    expect(Array.isArray(res.body.attention)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales').get().c).toBe(beforeSales);
    expect(db.prepare('SELECT COUNT(*) AS c FROM debt_notification_jobs').get().c).toBe(beforeJobs);
  });

  test('chỉ ADMIN được gọi nhóm báo cáo', async () => {
    const res = await request(buildApp('DRIVER')).get('/api/health-reports/orphans');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_ONLY');
  });
});
