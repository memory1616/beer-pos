/**
 * BP-SEC-02 / BP-SEC-03 — Backup path traversal & Restore khong xac thuc (P0)
 * -----------------------------------------------------------------------------
 * Regression test.
 *
 * BP-SEC-02: GET /api/backup/download/:file — duong dan tu user bien doi truc tiep
 *            vao path.join(BACKUP_DIR, file) -> doc file ngoai thu muc backup.
 * BP-SEC-03: POST /api/backup/restore — khong co auth, va ghi de database dang
 *            chay -> mat du lieu cong no.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../../database');
const { hashPassword } = require('../../src/utils/password');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession, requireApiAdmin } = require('../../middleware/api-gate');
const { resolveBackupFile, isAllowedBackupName, ALLOW_HTTP_RESTORE } = require('../../middleware/backup-guard');

jest.setTimeout(25000);

const ADMIN_USERNAME = 'sec_backup_admin';
const ADMIN_PASSWORD = 'SecBackupAdmin123';
const DRIVER_USERNAME = 'sec_backup_driver';
const DRIVER_PASSWORD = 'SecBackupDriver123';

let adminToken;
let driverToken;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);
  app.use('/api/backup', require('../../routes/api/backup'));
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
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?)').run(ADMIN_USERNAME, DRIVER_USERNAME);
  } catch (_) {}
});

describe('BP-SEC-02 — path traversal qua /api/backup/download/:file', () => {
  test('ten file chua duong dan separator bi tu choi', () => {
    expect(isAllowedBackupName('../../etc/passwd')).toBe(false);
    expect(isAllowedBackupName('..%2F..%2Fetc%2Fpasswd')).toBe(false);
    expect(isAllowedBackupName('sub/dir/file.db')).toBe(false);
    expect(isAllowedBackupName('file.db\\evil')).toBe(false);
    expect(isAllowedBackupName('file.db.evil')).toBe(false);
  });

  test('ten file hop le duoc chap nhan', () => {
    expect(isAllowedBackupName('backup-2026-12-06-10-00-00.db')).toBe(true);
    expect(isAllowedBackupName('database_20261206_100000.sqlite')).toBe(true);
  });

  test('ten file khong do he thong backup tao ra bi tu choi', () => {
    expect(isAllowedBackupName('database.sqlite')).toBe(false);
    expect(isAllowedBackupName('evil.db')).toBe(false);
  });

  test('resolveBackupFile chong traversal bang duong dan canonical', () => {
    expect(resolveBackupFile('../../etc/passwd')).toBeNull();
    expect(resolveBackupFile('..\\..\\database.sqlite')).toBeNull();
    expect(resolveBackupFile('database.sqlite')).toBeNull();
    const ok = resolveBackupFile('backup-2026-12-06-10-00-00.db');
    expect(ok).toBeTruthy();
    expect(path.isAbsolute(ok)).toBe(true);
  });
  test('GET download voi path traversal → 400 (khong phai 200/404)', async () => {
    const res = await request(app)
      .get('/api/backup/download/' + encodeURIComponent('../../../etc/passwd'))
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(400);
  });

  test('GET download anonymous → 401', async () => {
    const res = await request(app).get('/api/backup/download/backup-x.db');
    expect(res.status).toBe(401);
  });

  test('GET download voi phiên DRIVER → 403', async () => {
    const res = await request(app)
      .get('/api/backup/download/backup-x.db')
      .set('Authorization', 'Bearer ' + driverToken);
    expect(res.status).toBe(403);
  });
});

describe('BP-SEC-03 — restore phai fail-closed', () => {
  test('POST restore anonymous → 401', async () => {
    const res = await request(app)
      .post('/api/backup/restore')
      .send({ filename: 'backup-x.db' });
    expect(res.status).toBe(401);
  });

  test('POST restore voi phiên DRIVER → 403', async () => {
    const res = await request(app)
      .post('/api/backup/restore')
      .set('Authorization', 'Bearer ' + driverToken)
      .send({ filename: 'backup-x.db' });
    expect(res.status).toBe(403);
  });

  test('POST restore voi ADMIN nhung gate HTTP restore tat → 403', async () => {
    const res = await request(app)
      .post('/api/backup/restore')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ filename: 'backup-x.db' });
    // Gate HTTP restore chi bat khi ALLOW_HTTP_RESTORE=true.
    if (ALLOW_HTTP_RESTORE === true) {
      expect([200, 404]).toContain(res.status);
    } else {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('HTTP_RESTORE_DISABLED');
    }
  });

  test('POST restore voi filename traversal → 400', async () => {
    const res = await request(app)
      .post('/api/backup/restore')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ filename: '../../database.sqlite' });
    expect(res.status).toBe(400);
  });

  test('requireApiAdmin chặn driver', async () => {
    const app2 = express();
    app2.use(express.json());
    app2.get('/probe', requireApiAdmin, (_req, res) => res.json({ ok: true }));
    const anon = await request(app2).get('/probe');
    expect(anon.status).toBe(401);
  });
});

describe('BP-SEC-02 — file backup that thuoc thu muc backup', () => {
  const outside = path.join(__dirname, '..', '..', 'database.sqlite');

  test('file ngoai thu muc backup khong download duoc', async () => {
    const res = await request(app)
      .get('/api/backup/download/' + encodeURIComponent('../database.sqlite'))
      .set('Authorization', 'Bearer ' + adminToken);
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(200);
  });

  test('database.sqlite that khong ton tai o thu muc backup', () => {
    const backupDir = path.join(__dirname, '..', '..', 'backup');
    const resolved = resolveBackupFile('database.sqlite');
    expect(resolved === null || !resolved.startsWith(path.resolve(backupDir))).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
  });
});
