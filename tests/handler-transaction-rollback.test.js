/**
 * HỒI QUY: các handler ghi nhiều bước phải là TRANSACTION.
 * ─────────────────────────────────────────────────────────────────────────────
 * Kiểm tra rollback bằng trigger SQLite (ép lỗi ở lệnh ghi CUỐI) cho:
 *   - POST /api/devices/adjust   (điều chỉnh số tủ)
 *   - DELETE /api/expenses/categories/:id (chuyển chi phí + xoá loại)
 *   - POST /api/sessions/revoke-all (xoá toàn bộ phiên)
 *
 * Nếu không có transaction, lệnh ghi ĐẦU đã áp dụng và lỗi ở lệnh sau để lại
 * dữ liệu nửa vời.
 */
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Zxcv@1234';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');

const db = require('../database');
const { ROLE_ADMIN } = require('../middleware/permissions');

jest.setTimeout(20000);

function buildApp() {
  const { requireAuth } = require('../middleware/auth');
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/devices', require('../routes/api/devices'));
  app.use('/devices', require('../routes/devices'));
  app.use('/api/expenses', require('../routes/api/expenses'));
  app.use('/api/sessions', requireAuth, require('../routes/api/sessions'));
  return app;
}

const app = buildApp();

let adminToken;
let categoryId;

function createSession(username, role) {
  const crypto = require('crypto');
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(
    `INSERT OR REPLACE INTO auth_sessions
     (token, username, created_at, expires_at, last_active, role, app_user_id)
     VALUES (?, ?, datetime('now'), ?, ?, ?, ?)`
  ).run(token, username, Date.now() + 60000, Date.now(), role, null);
  return token;
}

beforeAll(() => {
  adminToken = createSession('tx_admin', ROLE_ADMIN);

  const cat = db
    .prepare('INSERT INTO expense_categories (name, icon) VALUES (?, ?)')
    .run('TX_TEST_CAT', 'x');
  categoryId = cat.lastInsertRowid;
  db.prepare(
    `INSERT INTO expenses (date, category, type, amount, description) VALUES (date('now'), ?, 'other', 1000, 'tx')`
  ).run('TX_TEST_CAT');
});

afterAll(() => {
  try {
    db.exec('DROP TRIGGER IF EXISTS tx_fail_devices');
    db.exec('DROP TRIGGER IF EXISTS tx_fail_expense_cat');
    db.exec('DROP TRIGGER IF EXISTS tx_fail_sessions');
    db.prepare("DELETE FROM expenses WHERE category IN ('TX_TEST_CAT', 'Khác') AND description = 'tx'").run();
    db.prepare('DELETE FROM expense_categories WHERE id = ?').run(categoryId);
    db.prepare("DELETE FROM auth_sessions WHERE username = 'tx_admin'").run();
  } catch (_) {
    /* ignore */
  }
  try {
    db.close();
  } catch (_) {
    /* ignore */
  }
});

afterEach(() => {
  db.exec('DROP TRIGGER IF EXISTS tx_fail_devices');
  db.exec('DROP TRIGGER IF EXISTS tx_fail_expense_cat');
  db.exec('DROP TRIGGER IF EXISTS tx_fail_sessions');
});

describe('POST /api/devices/adjust — rollback', () => {
  test('không đổi số tủ khi lệnh ghi cuối lỗi', async () => {
    const before = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE type = 'horizontal'").get().c;
    // Trigger lỗi khi INSERT tủ đứng (lệnh ghi CUỐI của handler).
    db.exec(`
      CREATE TRIGGER tx_fail_devices BEFORE INSERT ON devices
      WHEN NEW.type = 'vertical'
      BEGIN SELECT RAISE(ABORT, 'forced'); END;
    `);

    const res = await request(app)
      .post('/devices/adjust')
      .send({ horizontal: before + 2, vertical: 3 });

    expect(res.body.success).toBe(false);
    const after = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE type = 'horizontal'").get().c;
    expect(after).toBe(before);
  });
});

describe('DELETE /api/expenses/categories/:id — rollback', () => {
  test('không chuyển chi phí sang "Khác" khi xoá loại lỗi', async () => {
    const moved = db
      .prepare("SELECT COUNT(*) AS c FROM expenses WHERE category = 'Khác' AND description = 'tx'")
      .get().c;
    expect(moved).toBe(0);

    // Trigger lỗi khi DELETE expense_categories (lệnh ghi CUỐI).
    db.exec(`
      CREATE TRIGGER tx_fail_expense_cat BEFORE DELETE ON expense_categories
      BEGIN SELECT RAISE(ABORT, 'forced'); END;
    `);

    const res = await request(app).delete(`/api/expenses/categories/${categoryId}`);
    expect(res.status).toBe(500);

    // UPDATE (chuyển sang "Khác") phải đã bị rollback.
    const stillThere = db
      .prepare("SELECT COUNT(*) AS c FROM expenses WHERE category = 'TX_TEST_CAT' AND description = 'tx'")
      .get().c;
    expect(stillThere).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM expense_categories WHERE id = ?').get(categoryId).c).toBe(1);
  });
});

describe('POST /api/sessions/revoke-all — rollback', () => {
  test('không xoá phiên nào khi lệnh xoá cuối lỗi', async () => {
    // Tạo thêm 2 phiên khác để có nhiều lệnh xoá.
    createSession('tx_revoke_a', ROLE_ADMIN);
    createSession('tx_revoke_b', ROLE_ADMIN);
    const before = db.prepare('SELECT COUNT(*) AS c FROM auth_sessions').get().c;

    // Trigger lỗi ở lần xoá thứ 2 trở đi.
    db.exec(`
      CREATE TRIGGER tx_fail_sessions BEFORE DELETE ON auth_sessions
      WHEN (SELECT COUNT(*) FROM auth_sessions) < ${before}
      BEGIN SELECT RAISE(ABORT, 'forced'); END;
    `);

    const res = await request(app)
      .post('/api/sessions/revoke-all')
      .set('Authorization', 'Bearer ' + adminToken)
      .send({ scope: 'all' });

    expect(res.status).toBe(500);
    expect(db.prepare('SELECT COUNT(*) AS c FROM auth_sessions').get().c).toBe(before);
  });
});
