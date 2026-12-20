process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const { PLATFORMS } = require('../../src/services/debt/constants');
const { requireApiAdmin } = require('../../middleware/api-gate');

const customerLocationShareRouter = require('../../routes/api/customerLocationShare');
const customersRouter = require('../../routes/api/customers');

jest.setTimeout(25000);

const ADMIN = { 'x-test-user': 'admin', 'x-test-role': 'ADMIN' };

function buildApp(router) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const username = req.headers['x-test-user'];
    if (username) req.user = { username: String(username), role: req.headers['x-test-role'] || 'ADMIN' };
    next();
  });
  app.use('/api/customers', router);
  return app;
}

const app = buildApp(customerLocationShareRouter);
const mountedApp = buildApp(customersRouter);
const adminApp = express();
adminApp.use(express.json());
adminApp.use((req, _res, next) => {
  req.user = { username: 'admin', role: req.headers['x-test-role'] || 'ADMIN' };
  next();
});
adminApp.use('/api/customers', customerLocationShareRouter);

function makeCustomer({ lat = 10.8231, lng = 106.6297, phone = '' } = {}) {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, address, debt, lat, lng, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(`__LOC_SHARE_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, phone, 'Tây Ninh', 0, lat, lng);
  return Number(info.lastInsertRowid);
}

function makeMapping(customerId, status = 'active', mappingId = null) {
  const info = db
    .prepare(
      `INSERT INTO debt_customer_groups
         (customer_id, platform, group_id, group_name, status, mapping_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(
      customerId,
      PLATFORMS.ZALO_PERSONAL,
      `group-${customerId}`,
      `Nhóm ${customerId}`,
      status,
      mappingId || `mapping-${customerId}-${Date.now()}`
    );
  return Number(info.lastInsertRowid);
}

describe('customer location share API', () => {
  it('rejects coordinates outside Vietnam bounds', async () => {
    const customerId = makeCustomer({ lat: 25, lng: 106.6297 });
    makeMapping(customerId);

    const res = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_LOCATION');
  });

  it('rejects a customer without an active Zalo mapping', async () => {
    const customerId = makeCustomer();

    const res = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_ZALO_MAPPING');
  });

  it('enqueues one deterministic job and reports queued, not delivered', async () => {
    const customerId = makeCustomer();
    makeMapping(customerId);

    const first = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);
    expect(first.status).toBe(200);
    expect(first.body.queued).toBe(true);
    expect(first.body.delivered).toBe(false);
    expect(first.body.jobId).toBeTruthy();

    const second = await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);
    expect(Number(second.body.jobId)).toBe(Number(first.body.jobId));

    const count = db
      .prepare(
        `SELECT COUNT(*) AS n FROM debt_notification_jobs
          WHERE customer_id = ? AND event_type = 'location_share'`
      )
      .get(customerId).n;
    expect(count).toBe(1);
  });

  it('does not include debt or phone in the queued content snapshot', async () => {
    const customerId = makeCustomer({ phone: '0912345678' });
    makeMapping(customerId);

    await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);

    const job = db
      .prepare(
        `SELECT content_snapshot FROM debt_notification_jobs
          WHERE customer_id = ? AND event_type = 'location_share'
          ORDER BY id DESC LIMIT 1`
      )
      .get(customerId);
    expect(job.content_snapshot).not.toMatch(/công nợ|số dư|0912345678/i);
  });

  it('works when mounted through the real customers router', async () => {
    const customerId = makeCustomer();
    makeMapping(customerId);

    const res = await request(mountedApp)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);

    expect(res.status).toBe(200);
    expect(res.body.queued).toBe(true);
  });

  it('uses the configured notification provider instead of a hard-coded one', async () => {
    const customerId = makeCustomer();
    makeMapping(customerId);
    const configured = require('../../src/services/notify/provider').getProviderName();

    await request(app)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set(ADMIN);

    const job = db
      .prepare(
        `SELECT provider FROM debt_notification_jobs
          WHERE customer_id = ? AND event_type = 'location_share'
          ORDER BY id DESC LIMIT 1`
      )
      .get(customerId);
    expect(job.provider).toBe(configured);
  });

  it('rejects a STAFF caller', async () => {
    const customerId = makeCustomer();
    makeMapping(customerId);

    const res = await request(adminApp)
      .post(`/api/customers/${customerId}/share-location-zalo`)
      .set('x-test-role', 'STAFF');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_ONLY');
  });
});
