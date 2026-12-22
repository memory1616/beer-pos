process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../database');
const { hashPassword } = require('../src/utils/password');
const { optionalAuth, apiGuard, attachSanitizer } = require('../middleware/permissions');
const { requireApiSession } = require('../middleware/api-gate');

jest.setTimeout(25000);

const ADMIN_USERNAME = 'loc_map_admin';
const ADMIN_PASSWORD = 'LocMapAdmin123';
let adminToken;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);
  app.use('/api/customers', require('../routes/api/customers'));
  return app;
}

let app;
let customerId;

beforeAll(() => {
  app = buildApp();
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'ADMIN', 1, 'Location Map Admin')`
  ).run(ADMIN_USERNAME, hashPassword(ADMIN_PASSWORD));
  adminToken = require('../middleware/auth').login(ADMIN_USERNAME, ADMIN_PASSWORD).token;
  customerId = Number(db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH map-only test', '09040000099', 'Test').lastInsertRowid);
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username = ?').run(ADMIN_USERNAME);
    db.prepare('DELETE FROM app_users WHERE username = ?').run(ADMIN_USERNAME);
    db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);
  } catch (_) {}
});

describe('customer location share route removed', () => {
  test('POST share-location-zalo returns 404 with an admin session', async () => {
    const res = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(404);
  });

  test('GET customer detail still works with an admin session', async () => {
    const res = await request(app)
      .get(`/api/customers/${customerId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).not.toBe(404);
    expect(res.body).toBeDefined();
  });
});
