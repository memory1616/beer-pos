process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../../database');
const { PLATFORMS } = require('../../src/services/debt/constants');

const mountApiRoutes = require('../../routes/api');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession } = require('../../middleware/api-gate');

jest.setTimeout(25000);

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(
  '/api',
  mountApiRoutes({
    requireAuth: (req, res, next) => next(),
    optionalAuth,
    apiGuard,
    attachSanitizer,
    requireApiSession,
    auditLog: (req, res, next) => next()
  })
);

function createSession(role) {
  const token = `test-${role.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    `INSERT INTO auth_sessions (token, username, created_at, expires_at, last_active, role)
     VALUES (?, ?, datetime('now'), ?, ?, ?)`
  ).run(token, role.toLowerCase(), Date.now() + 60 * 60 * 1000, Date.now(), role);
  return token;
}

function makeCustomerWithLocation() {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, address, lat, lng, archived, created_at, updated_at)
       VALUES (?, '', ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run('__AUTH_LOC_SHARE', 'Tây Ninh', 10.8231, 106.6297);
  const customerId = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO debt_customer_groups
       (customer_id, platform, group_id, group_name, status, mapping_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run(customerId, PLATFORMS.ZALO_PERSONAL, `auth-group-${customerId}`, 'Nhóm test', `auth-map-${customerId}`);
  return customerId;
}

describe('customer location share authorization', () => {
  it('rejects anonymous callers before touching customer data', async () => {
    const customerId = makeCustomerWithLocation();
    const res = await request(app).post(`/api/customers/${customerId}/share-location-zalo`);
    expect(res.status).toBe(401);
  });

  it('rejects driver callers', async () => {
    const customerId = makeCustomerWithLocation();
    const token = createSession('DRIVER');
    const res = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });
});
