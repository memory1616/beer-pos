/**
 * BP-SEC-01 — API mutation không yêu cầu đăng nhập (P0)
 * ─────────────────────────────────────────────────────────────────────────────
 * Regression test cho cổng xác thực API tập trung.
 *
 * Trước khi sửa:
 *   - `optionalAuth` KHÔNG trả 401;
 *   - `apiGuard` coi `role === null` là "không phải DRIVER" → request đi qua;
 *   - các router admin mount KHÔNG có `requireAuth`.
 *   → anonymous có thể ĐỌC và GHI toàn bộ dữ liệu.
 *
 * Sau khi sửa:
 *   - mọi API ngoài allowlist PUBLIC phải có phiên đăng nhập hợp lệ;
 *   - allowlist PUBLIC là TƯỜNG MINH (ping / discover / auth-me / sync);
 *   - nhóm ADMIN-ONLY (backup, settings) trả 403 cho DRIVER, 401 cho anonymous;
 *   - endpoint PUBLIC vẫn trả 200 cho anonymous.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../../database');
const { hashPassword } = require('../../src/utils/password');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession } = require('../../middleware/api-gate');

jest.setTimeout(25000);

const ADMIN_USERNAME = 'sec_gate_admin';
const ADMIN_PASSWORD = 'SecGateAdmin123';
const DRIVER_USERNAME = 'sec_gate_driver';
const DRIVER_PASSWORD = 'SecGateDriver123';

let adminToken;
let driverToken;

/**
 * App test — mirror đúng thứ tự mount của `server.js`:
 *   app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession)
 * rồi mới tới các router API.
 */
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());

  // Route public đặt SAU cổng gate, giống server.js (ping/discover/auth-me).
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);

  app.use('/api/customers', require('../../routes/api/customers'));
  app.use('/api/sales', require('../../routes/api/sales'));
  app.use('/api/settings', require('../../routes/api/settings'));
  app.use('/api/sync', require('../../routes/api/sync'));

  app.get('/api/ping', (_req, res) => res.json({ ok: true }));
  app.get('/api/discover', (_req, res) => res.json({ cloud: true }));
  app.get('/api/auth/me', (_req, res) => res.status(401).json({ loggedIn: false }));

  return app;
}

let app;

beforeAll(() => {
  app = buildApp();

  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'ADMIN', 1, 'Sec Admin')`
  ).run(ADMIN_USERNAME, hashPassword(ADMIN_PASSWORD));

  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'DRIVER', 1, 'Sec Driver')`
  ).run(DRIVER_USERNAME, hashPassword(DRIVER_PASSWORD));

  const { login } = require('../../middleware/auth');
  adminToken = login(ADMIN_USERNAME, ADMIN_PASSWORD).token;
  driverToken = login(DRIVER_USERNAME, DRIVER_PASSWORD).token;
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
  } catch (_) {}
});

// ═══════════════════════════════════════════════════════════════════════════
describe('BP-SEC-01 — anonymous bị chặn khỏi API admin', () => {
  test('GET /api/customers không có phiên → 401', async () => {
    const res = await request(app).get('/api/customers');
    expect(res.status).toBe(401);
    expect(res.body.loginRequired).toBe(true);
  });

  test('GET /api/sales không có phiên → 401', async () => {
    const res = await request(app).get('/api/sales');
    expect(res.status).toBe(401);
  });

  test('POST /api/customers không có phiên → 401 (không tạo được khách)', async () => {
    const before = db.prepare('SELECT COUNT(*) AS c FROM customers').get().c;
    const res = await request(app)
      .post('/api/customers')
      .send({ name: '__ANON_CUSTOMER__', phone: '0900000000' });
    expect(res.status).toBe(401);

    const after = db.prepare('SELECT COUNT(*) AS c FROM customers').get().c;
    expect(after).toBe(before);
  });

  test('POST /api/sales không có phiên → 401', async () => {
    const res = await request(app)
      .post('/api/sales')
      .send({ customer_id: 1, total: 1000 });
    expect(res.status).toBe(401);
  });

  test('token sai (không tồn tại trong DB) → 401', async () => {
    const res = await request(app)
      .get('/api/customers')
      .set('Authorization', 'Bearer not-a-real-session-token');
    expect(res.status).toBe(401);
  });

  test('phiên ADMIN hợp lệ → vẫn đọc được', async () => {
    const res = await request(app)
      .get('/api/customers')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('BP-SEC-01 — allowlist PUBLIC tường minh', () => {
  test('GET /api/ping không có phiên → 200', async () => {
    const res = await request(app).get('/api/ping');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('GET /api/discover không có phiên → 200', async () => {
    const res = await request(app).get('/api/discover');
    expect(res.status).toBe(200);
  });

  test('GET /api/auth/me không có phiên → 401 từ chính handler (không bị gate chặn)', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.loggedIn).toBe(false);
  });

  test('GET /api/sync/status không có phiên → 200 (sync là public, có whitelist entity)', async () => {
    const res = await request(app).get('/api/sync/status');
    expect(res.status).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('BP-SEC-01 — nhóm ADMIN-ONLY', () => {
  test('GET /api/settings anonymous → 401', async () => {
    const res = await request(app).get('/api/settings');
    expect(res.status).toBe(401);
  });

  test('GET /api/settings với phiên DRIVER → 403', async () => {
    const res = await request(app)
      .get('/api/settings')
      .set('Authorization', 'Bearer ' + driverToken);
    expect(res.status).toBe(403);
  });

  test('GET /api/settings với phiên ADMIN → 200', async () => {
    const res = await request(app)
      .get('/api/settings')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(200);
  });

  test('POST /api/settings anonymous → 401', async () => {
    const res = await request(app)
      .post('/api/settings')
      .send({ key: '__sec_probe__', value: 'x' });
    expect(res.status).toBe(401);
  });
});
