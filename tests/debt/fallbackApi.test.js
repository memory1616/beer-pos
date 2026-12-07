/**
 * CP11 — Chuỗi fallback (BeerZaloHub → OmniCall) ĐÃ BỊ GỎ.
 *
 * ⚠️ Vì sao file test này tồn tại khi khái niệm đã bị gỡ:
 *    Nó là "cổng chặn" — chứng minh rằng endpoint cũ KHÔNG còn phục vụ
 *    chuỗi fallback nữa, và cấu hình provider đã bị gỡ KHÔNG còn xuất
 *    hiện trong danh sách provider hợp lệ.
 *
 *    Đây là hành vi CỐ Ý: client cũ (UI build trước, script dài hạn) gọi
 *    endpoint này phải nhận 410 Gone — RÕ RÀNG — chứ không phải 404 im lặng
 *    (dễ bị hiểu nhầm là sai URL) và không phải 200 với dữ liệu rỗng (dễ
 *    bị hiểu là "chưa cấu hình").
 *
 *    Khi connector Zalo mất session, việc dự phòng là **Manual Group Relay**
 *    ở phía BeerZaloHub (nhân viên chép & xác nhận).
 */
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
  ).run('debt_notify_provider', 'beer_zalo_hub');
  ProviderFactory.resetProviders();
});

describe('CP11 — danh sách provider hợp lệ', () => {
  it('GET /notify/settings KHÔNG còn trả provider đã bị gỡ', async () => {
    const res = await request(app).get('/api/debt-ledger/notify/settings').set(ADMIN);

    expect(res.status).toBe(200);
    expect(res.body.data.providerOptions).toContain('beer_zalo_hub');
    expect(res.body.data.providerOptions).not.toContain('omicall');
    expect(res.body.data.providerOptions).not.toContain('beer_zalo_hub_with_fallback');
  });

  it('GET /notify/settings trả fallbackChain RỖNG và isFallback = false', async () => {
    const res = await request(app).get('/api/debt-ledger/notify/settings').set(ADMIN);

    expect(res.status).toBe(200);
    expect(res.body.data.fallbackChain).toEqual([]);
    expect(res.body.data.isFallback).toBe(false);
  });
});

describe('CP11 — endpoint chuỗi dự phòng đã bị gỡ', () => {
  it('POST /notify/fallback/chain → 410 (Gone), KHÔNG lưu gì', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: ['beer_zalo_hub'] });

    expect(res.status).toBe(410);
    expect(res.body.success).toBe(false);
    expect(String(res.body.error)).toMatch(/fallback/i);
  });

  it('POST /notify/fallback/chain KHÔNG ghi vào settings', async () => {
    await request(app)
      .post('/api/debt-ledger/notify/fallback/chain')
      .set(ADMIN)
      .send({ chain: ['beer_zalo_hub'] });

    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('debt_notify_fallback_chain');
    expect(row ? row.value : null).toBeNull();
  });

  it('GET /notify/fallback/status → 410 (Gone)', async () => {
    const res = await request(app).get('/api/debt-ledger/notify/fallback/status').set(STAFF);

    expect(res.status).toBe(410);
    expect(res.body.success).toBe(false);
  });

  it('provider đã bị gỡ → ném lỗi cấu hình rõ ràng, KHÔNG rơi về provider khác', () => {
    expect(() => ProviderFactory.getProvider('omicall')).toThrow(
      /đã bị loại bỏ/i
    );
    expect(() => ProviderFactory.getProvider('beer_zalo_hub_with_fallback')).toThrow(
      /đã bị loại bỏ/i
    );
  });

  it('provider lạ → ném lỗi cấu hình (fail-closed, KHÔNG rơi về mock)', () => {
    expect(() => ProviderFactory.getProvider('khong_ton_tai')).toThrow(/không hợp lệ/i);
  });
});
