/**
 * BP-SEC-05 — GET /api/settings lo secret (P0)
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01:
 *   routes/api/settings.js: `SELECT * FROM settings` → tra TOAN BO bang settings
 *   (bao gom zalo_oa_access_token, zalo_oa_secret_key, telegram_bot_token,
 *   sepay secret, ...) cho BAT KY ai goi GET /api/settings.
 *
 * Fix: loc secret theo allowlist pattern, KHONG tra ve gia tri; chi tra
 * danh sach khoa + do dai co the che (de UI biet da cau hinh chua).
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const { hashPassword } = require('../../src/utils/password');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession } = require('../../middleware/api-gate');
const {
  isSecretSettingKey,
  redactSettings,
  SECRET_KEY_PATTERNS
} = require('../../middleware/settings-redaction');

jest.setTimeout(25000);

const ADMIN_USERNAME = 'sec_settings_admin';
const ADMIN_PASSWORD = 'SecSettingsAdmin123';
const DRIVER_USERNAME = 'sec_settings_driver';
const DRIVER_PASSWORD = 'SecSettingsDriver123';

const SECRET_PROBE_KEY = '__sec_secret_probe__';
const PUBLIC_PROBE_KEY = '__sec_public_probe__';

let adminToken;
let driverToken;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);
  app.use('/api/settings', require('../../routes/api/settings'));
  return app;
}

let app;

beforeAll(() => {
  app = buildApp();

  db.prepare(
    'INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name) VALUES (?, ?, ?, 1, ?)'
  ).run(ADMIN_USERNAME, hashPassword(ADMIN_PASSWORD), 'ADMIN', 'Sec Admin');
  db.prepare(
    'INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name) VALUES (?, ?, ?, 1, ?)'
  ).run(DRIVER_USERNAME, hashPassword(DRIVER_PASSWORD), 'DRIVER', 'Sec Driver');

  const { login } = require('../../middleware/auth');
  adminToken = login(ADMIN_USERNAME, ADMIN_PASSWORD).token;
  driverToken = login(DRIVER_USERNAME, DRIVER_PASSWORD).token;

  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    SECRET_PROBE_KEY,
    'SUPER-SECRET-VALUE'
  );
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    PUBLIC_PROBE_KEY,
    'public-value'
  );
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'zalo_oa_access_token',
    'ZA-ACCESS-TOKEN-SHOULD-NOT-LEAK'
  );
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
    db.prepare('DELETE FROM settings WHERE key IN (?, ?)').run(SECRET_PROBE_KEY, PUBLIC_PROBE_KEY);
    db.prepare('DELETE FROM settings WHERE key = ?').run('zalo_oa_access_token');
  } catch (_) {}
});

describe('BP-SEC-05 — nhan dien secret theo pattern', () => {
  test('cac key secret bi nhan dien', () => {
    expect(isSecretSettingKey('zalo_oa_access_token')).toBe(true);
    expect(isSecretSettingKey('zalo_oa_refresh_token')).toBe(true);
    expect(isSecretSettingKey('zalo_oa_secret_key')).toBe(true);
    expect(isSecretSettingKey('telegram_bot_token')).toBe(true);
    expect(isSecretSettingKey('api_key')).toBe(true);
    expect(isSecretSettingKey('some_api_key')).toBe(true);
    expect(isSecretSettingKey('admin_password')).toBe(true);
    expect(isSecretSettingKey('private_key')).toBe(true);
    expect(isSecretSettingKey('client_secret')).toBe(true);
    expect(isSecretSettingKey('credential_x')).toBe(true);
    expect(isSecretSettingKey('__sec_secret_probe__')).toBe(true);
  });

  test('cac key khong phai secret bi giu nguyen', () => {
    expect(isSecretSettingKey('delivery_cost_per_km')).toBe(false);
    expect(isSecretSettingKey('qr_template')).toBe(false);
    expect(isSecretSettingKey('__sec_public_probe__')).toBe(false);
    expect(isSecretSettingKey('qr_account_no')).toBe(false);
  });

  test('redactSettings khong lo gia tri secret', () => {
    const out = redactSettings({
      [SECRET_PROBE_KEY]: 'SUPER-SECRET-VALUE',
      [PUBLIC_PROBE_KEY]: 'public-value'
    });
    expect(out[SECRET_PROBE_KEY]).not.toBe('SUPER-SECRET-VALUE');
    expect(String(out[SECRET_PROBE_KEY])).not.toContain('SUPER-SECRET');
    expect(out[PUBLIC_PROBE_KEY]).toBe('public-value');
  });

  test('co it nhat mot pattern secret', () => {
    expect(SECRET_KEY_PATTERNS.length).toBeGreaterThan(0);
  });
});

describe('BP-SEC-05 — GET /api/settings khong lo secret', () => {
  test('anonymous → 401', async () => {
    const res = await request(app).get('/api/settings');
    expect(res.status).toBe(401);
  });

  test('DRIVER → 403', async () => {
    const res = await request(app)
      .get('/api/settings')
      .set('Authorization', 'Bearer ' + driverToken);
    expect(res.status).toBe(403);
  });

  test('ADMIN → 200 va KHONG chua gia tri secret', async () => {
    const res = await request(app)
      .get('/api/settings')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(200);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('SUPER-SECRET-VALUE');
    expect(body).not.toContain('ZA-ACCESS-TOKEN-SHOULD-NOT-LEAK');
    // Kha nang bi lo rat thap nhung van phai co "dau hieu" secret da bi che.
    expect(res.body[SECRET_PROBE_KEY]).toBeDefined();
    expect(res.body[SECRET_PROBE_KEY]).not.toBe('SUPER-SECRET-VALUE');
  });

  test('setting khong phai secret van tra dung gia tri', async () => {
    const res = await request(app)
      .get('/api/settings')
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.body[PUBLIC_PROBE_KEY]).toBe('public-value');
  });
});

describe('BP-SEC-05 — GET /api/settings/:key khong lo secret', () => {
  test('lay secret → gia tri bi che', async () => {
    const res = await request(app)
      .get('/api/settings/' + SECRET_PROBE_KEY)
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(200);
    expect(res.body.value).not.toBe('SUPER-SECRET-VALUE');
  });

  test('lay setting thuong → gia tri nguyen ven', async () => {
    const res = await request(app)
      .get('/api/settings/' + PUBLIC_PROBE_KEY)
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(200);
    expect(res.body.value).toBe('public-value');
  });
});
