/**
 * Sản phẩm đã lưu trữ không được đưa vào cảnh báo tồn thấp.
 * Box 23 lít đã archived, tồn âm giữ nguyên nhưng không còn hiện cảnh báo.
 */
const request = require('supertest');
const express = require('express');
const db = require('../database');

let app;
let archivedId;
let activeId;

beforeAll(() => {
  app = express();
  app.use('/dashboard', require('../routes/dashboard'));
  app.use('/api/stock', require('../routes/api/stock'));

  archivedId = db.prepare(
    "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) VALUES ('archived-neg-stock', 'Hàng đã lưu trữ tồn âm', -4, 1000, 2000, 'keg', 1)"
  ).run().lastInsertRowid;
  activeId = db.prepare(
    "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) VALUES ('active-low-stock', 'Hàng đang bán tồn thấp', 1, 1000, 2000, 'keg', 0)"
  ).run().lastInsertRowid;
});

afterAll(() => {
  db.prepare('DELETE FROM products WHERE id IN (?, ?)').run(archivedId, activeId);
});

test('dashboard và cảnh báo kho bỏ qua hàng đã lưu trữ', async () => {
  const dash = await request(app).get('/dashboard/data');
  expect(dash.status).toBe(200);
  const dashIds = (dash.body.lowStockProducts || []).map((p) => p.id);
  expect(dashIds).not.toContain(archivedId);
  expect(dashIds).toContain(activeId);

  const alerts = await request(app).get('/api/stock/alerts?threshold=10');
  expect(alerts.status).toBe(200);
  const alertIds = alerts.body.products.map((p) => p.id);
  expect(alertIds).not.toContain(archivedId);
  expect(alertIds).toContain(activeId);
});
