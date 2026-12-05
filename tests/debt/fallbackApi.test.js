process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const debtLedgerRouter = require('../../routes/api/debtLedger');
const ProviderFactory = require('../../src/services/notify/provider');

jest.setTimeout(25000);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const username = req.headers['x-test-user'];
  if (username) {
    req.user = {
      username: String(username),
      role: req.headers['x-test-role'] || 'ADMIN'
    };
  }
  next();
});
app.use('/api/debt-ledger', debtLedgerRouter);

const ADMIN = { 'x-test-user': 'admin', 'x-test-role': 'ADMIN' };
const STAFF = { 'x-test-user': 'staff_a', 'x-test-role': 'STAFF' };

const KEYS = ['debt_notify_provider', 'debt_notify_fallback_chain'];
const saved = {};

beforeAll(() => {
  KEYS.forEach((k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    saved[k] = row ? row.value : null;
  });
});

afterAll(() => {
  KEYS.forEach((k) => {
    if (saved[k] === null || saved[k] === undefined) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    } else {
      db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(k, saved[k]);
    }
  });
  ProviderFactory.resetProviders();
});

afterEach(() => {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('debt_notify_provider', 'omicall');
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('debt_notify_fallback_chain', 'beer_zalo_hub,omicall');
  ProviderFactory.resetProviders();
});

describe('Cấu hình chuỗi dự phòng', () => {
  it('GET /notify/settings trả về chuỗi dự phòng + danh sách provider', async () => {
    const res = await request(app).get('/api/debt-ledger/notify/settings').set(ADMIN);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.fallbackChain)).toBe(true);
    expect(res.body.data.fallbackChain).toEqual(['beer_zalo_hub', 'omicall']);
    expect(res.body.data.providerOptions).toContain('beer_zalo_hub_with_fallback');
  });

  it('POST /notify/fallback/chain lưu được chuỗi', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: ['beer_zalo_hub', 'omicall'] });

    expect(res.status).toBe(200);
    expect(res.body.data.chain).toEqual(['beer_zalo_hub', 'omicall']);

    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('debt_notify_fallback_chain');
    expect(row.value).toBe('beer_zalo_hub,omicall');
  });

  it('chuỗi rỗng → 400', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: [] });

    expect(res.status).toBe(400);
  });

  it('provider không hợp lệ trong chuỗi → 400', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: ['khong_ton_tai'] });

    expect(res.status).toBe(400);
  });

  it('chuỗi chỉ chứa chính nó → 400 (tránh đệ quy vô hạn)', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: ['beer_zalo_hub_with_fallback'] });

    expect(res.status).toBe(400);
  });

  it('STAFF không được đổi chuỗi → 403', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(STAFF)
      .send({ chain: ['beer_zalo_hub', 'omicall'] });

    expect(res.status).toBe(403);
  });
});

describe('Trạng thái chuỗi dự phòng', () => {
  it('GET /notify/fallback/status trả về từng thành viên', async () => {
    const res = await request(app).get('/api/debt-ledger/notify/fallback/status').set(STAFF);

    expect(res.status).toBe(200);
    expect(res.body.data.chain).toEqual(['beer_zalo_hub', 'omicall']);
    expect(res.body.data.reachability).toHaveLength(2);
    expect(res.body.data.reachability[0].provider).toBe('beer_zalo_hub');
  });

  it('báo đúng khi đang dùng chuỗi dự phòng', async () => {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('debt_notify_provider', 'beer_zalo_hub_with_fallback');
    ProviderFactory.resetProviders();

    const res = await request(app).get('/api/debt-ledger/notify/fallback/status').set(STAFF);

    expect(res.status).toBe(200);
    expect(res.body.data.isFallback).toBe(true);
    expect(res.body.data.provider).toBe('beer_zalo_hub_with_fallback');
  });
});
