process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../database');
const { hashPassword } = require('../src/utils/password');

jest.setTimeout(25000);

const ADMIN_USERNAME = 'loc_removed_admin';
const ADMIN_PASSWORD = 'LocRemoved123';
process.env.ADMIN_PASSWORD = 'UnusedEnvAdminPassword123';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', require('../middleware/permissions').optionalAuth);
  app.use('/api/customers', require('../routes/api/customers'));
  return app;
}

let app;
let adminToken;

beforeAll(() => {
  app = buildApp();
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'ADMIN', 1, 'Location Removed Admin')`
  ).run(ADMIN_USERNAME, hashPassword(ADMIN_PASSWORD));
  const { login } = require('../middleware/auth');
  adminToken = login(ADMIN_USERNAME, ADMIN_PASSWORD).token;
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username = ?').run(ADMIN_USERNAME);
    db.prepare('DELETE FROM app_users WHERE username = ?').run(ADMIN_USERNAME);
  } catch (_) {}
});

const ADMIN = { Authorization: `Bearer ${adminToken}` };

describe('customer location API đã gỡ', () => {
  test('POST share-location-zalo trả 404', async () => {
    const res = await request(app)
      .post('/api/customers/1/share-location-zalo')
      .set({ cookie: `session_token=${adminToken}` });
    expect(res.status).toBe(404);
  });

  test('GET /api/customers/:id vẫn hoạt động', async () => {
    const customer = db
      .prepare('SELECT id FROM customers ORDER BY id LIMIT 1')
      .get();
    const id = customer ? customer.id : 1;
    const res = await request(app).get(`/api/customers/${id}`).set({ cookie: `session_token=${adminToken}` });
    expect([200, 201]).toContain(res.status);
    expect(res.status).not.toBe(404);
  });

  test('JOB_EVENT_TYPES không còn location_share', () => {
    const { JOB_EVENT_TYPES } = require('../src/services/notify/NotificationJobService');
    expect(JOB_EVENT_TYPES.LOCATION_SHARE).toBeUndefined();
    expect(Object.values(JOB_EVENT_TYPES)).not.toContain('location_share');
  });
});
