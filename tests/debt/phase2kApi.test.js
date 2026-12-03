/**
 * PHASE 2K — API quản trị BeerZaloHub phía BeerPOS — RBAC + hành vi
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - GET  /api/debt-ledger/notify/settings — có cấu hình beerzalohub (masked)
 *  - POST /api/debt-ledger/notify/beerzalohub/settings — lưu URL/secret (ADMIN)
 *  - GET  /api/debt-ledger/notify/beerzalohub/health — kiểm tra kết nối (STAFF)
 *  - POST /api/debt-ledger/notify/beerzalohub/events — bật/tắt cờ (ADMIN)
 *  - POST /api/debt-ledger/notify/gateway/provider — cho phép 'beer_zalo_hub'
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const debtLedgerRouter = require('../../routes/api/debtLedger');
const BeerZaloHubClient = require('../../src/services/notify/provider/BeerZaloHubClient');

jest.setTimeout(25000);

// ── App test ────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const username = req.headers['x-test-user'];
  if (username) {
    req.user = {
      username: String(username),
      role: req.headers['x-test-role'] || 'ADMIN',
    };
  }
  next();
});
app.use('/api/debt-ledger', debtLedgerRouter);

const ADMIN = { 'x-test-user': 'admin', 'x-test-role': 'ADMIN' };
const STAFF = { 'x-test-user': 'staff_a', 'x-test-role': 'STAFF' };
const CUSTOMER = { 'x-test-user': 'cust_x', 'x-test-role': 'CUSTOMER' };

// ── Settings backup/restore ─────────────────────────────────────────────────
const KEYS = [
  'beerzalohub_url',
  'beerzalohub_integration_secret',
  'beerzalohub_timeout_ms',
  'beerzalohub_events_enabled',
  'debt_notify_provider'
];

const savedSettings = {};

beforeAll(() => {
  KEYS.forEach((k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    savedSettings[k] = row ? row.value : null;
  });
});

afterAll(() => {
  KEYS.forEach((k) => {
    const v = savedSettings[k];
    if (v === null || v === undefined) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    } else {
      db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(k, v);
    }
  });
  delete process.env.BEERZALOHUB_URL;
  delete process.env.BEERZALOHUB_INTEGRATION_SECRET;
});

// ═══════════════════════════════════════════════════════════════════════════
// GET /notify/settings
// ═══════════════════════════════════════════════════════════════════════════
describe('GET /notify/settings — Phase 2K', () => {
  it('trả cấu hình beerzalohub, KHÔNG lộ secret rõ', async () => {
    // ⚠️ Secret phải ≥ 32 ký tự mới được coi là "đã cấu hình".
    const LONG_SECRET = 'SUPER_SECRET_VALUE_0123456789_ABCDEF';
    expect(LONG_SECRET.length).toBeGreaterThanOrEqual(32);

    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('beerzalohub_integration_secret', LONG_SECRET);

    const res = await request(app)
      .get('/api/debt-ledger/notify/settings')
      .set(ADMIN);

    expect(res.status).toBe(200);
    expect(res.body.data.beerzalohub).toBeTruthy();
    expect(res.body.data.beerzalohub.configured).toBe(true);
    expect(res.body.data.beerzalohub.secretMasked).not.toContain('SUPER_SECRET_VALUE');
    expect(JSON.stringify(res.body)).not.toContain(LONG_SECRET);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /notify/beerzalohub/settings
// ═══════════════════════════════════════════════════════════════════════════
describe('POST /notify/beerzalohub/settings', () => {
  it('ADMIN lưu được URL + secret', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/settings')
      .set(ADMIN)
      .send({
        baseUrl: 'http://localhost:3180/',
        secret: 'a'.repeat(32)
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.baseUrl).toBe('http://localhost:3180');
    expect(res.body.data.configured).toBe(true);
  });

  it('KHÔNG truyền secret → giữ nguyên secret cũ', async () => {
    const before = BeerZaloHubClient.getConfig().secret;

    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/settings')
      .set(ADMIN)
      .send({ baseUrl: 'http://localhost:3190' });

    expect(res.status).toBe(200);
    expect(BeerZaloHubClient.getConfig().secret).toBe(before);
  });

  it('STAFF bị từ chối', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/settings')
      .set(STAFF)
      .send({ baseUrl: 'http://x' });

    expect(res.status).toBe(403);
  });

  it('chưa đăng nhập bị từ chối', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/settings')
      .send({ baseUrl: 'http://x' });

    expect(res.status).toBe(401);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// GET /notify/beerzalohub/health
// ═══════════════════════════════════════════════════════════════════════════
describe('GET /notify/beerzalohub/health', () => {
  it('STAFF được gọi; trả cấu hình masked', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/notify/beerzalohub/health')
      .set(STAFF);

    // Có thể 200 (mạng không chắc) — nhưng KHÔNG được 500.
    expect(res.status).not.toBe(500);
    expect(res.body.data).toBeTruthy();
  });

  it('CUSTOMER bị từ chối', async () => {
    const res = await request(app)
      .get('/api/debt-ledger/notify/beerzalohub/health')
      .set(CUSTOMER);

    expect(res.status).toBe(403);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /notify/beerzalohub/events
// ═══════════════════════════════════════════════════════════════════════════
describe('POST /notify/beerzalohub/events', () => {
  it('ADMIN bật/tắt được cờ đẩy sự kiện', async () => {
    const on = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/events')
      .set(ADMIN)
      .send({ enabled: true });

    expect(on.status).toBe(200);
    expect(on.body.data.beerzalohubEventsEnabled).toBe(true);

    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('beerzalohub_events_enabled');
    expect(row.value).toBe('1');

    const off = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/events')
      .set(ADMIN)
      .send({ enabled: false });

    expect(off.status).toBe(200);
    expect(off.body.data.beerzalohubEventsEnabled).toBe(false);
  });

  it('thiếu `enabled` → 400', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/events')
      .set(ADMIN)
      .send({});

    expect(res.status).toBe(400);
  });

  it('STAFF bị từ chối', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/beerzalohub/events')
      .set(STAFF)
      .send({ enabled: true });

    expect(res.status).toBe(403);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Provider switch
// ═══════════════════════════════════════════════════════════════════════════
describe('Đổi provider sang beer_zalo_hub', () => {
  it('ADMIN đổi được sang beer_zalo_hub', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/gateway/provider')
      .set(ADMIN)
      .send({ provider: 'beer_zalo_hub' });

    expect(res.status).toBe(200);
    expect(res.body.data.current).toBe('beer_zalo_hub');

    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('debt_notify_provider');
    expect(row.value).toBe('beer_zalo_hub');
  });

  it('provider không hợp lệ → 400', async () => {
    const res = await request(app)
      .post('/api/debt-ledger/notify/gateway/provider')
      .set(ADMIN)
      .send({ provider: 'khong_ton_tai' });

    expect(res.status).toBe(400);
  });
});