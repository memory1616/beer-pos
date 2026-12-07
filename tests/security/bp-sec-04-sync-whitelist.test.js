/**
 * BP-SEC-04 — SQL injection qua tham so `entity` trong /api/sync (P0)
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01:
 *   routes/api/sync.js: `const tableName = ENTITY_TO_TABLE[entity] || (entity + 's');`
 *   → noi suy truc tiep user input vao SQL:
 *     `SELECT updated_at FROM ${tableName} WHERE id = ?`
 *
 * Hai endpoint bi anh huong:
 *   - POST /api/sync/push  (KHONG validate entity → gap hoan toan)
 *   - POST /api/sync/batch (co validate danh sach nhung van fallback `entity+'s'`)
 *
 * Fix: whitelist CUNG DIA list. Khong co fallback. Khong noi suy ten bang.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const {
  ALLOWED_SYNC_ENTITIES,
  resolveSyncTable,
  isAllowedSyncEntity
} = require('../../middleware/sync-guard');

jest.setTimeout(25000);

const INJECTION = "customers WHERE 1=1 UNION SELECT password_hash FROM app_users--";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;

beforeAll(() => {
  app = buildApp();
});

describe('BP-SEC-04 — whitelist entity la danh sach cung dia', () => {
  test('danh sach entity cho phep la co dinh', () => {
    expect(Array.isArray(ALLOWED_SYNC_ENTITIES)).toBe(true);
    expect(ALLOWED_SYNC_ENTITIES.length).toBeGreaterThan(0);
    expect(ALLOWED_SYNC_ENTITIES).toContain('customer');
    expect(ALLOWED_SYNC_ENTITIES).toContain('product');
    expect(ALLOWED_SYNC_ENTITIES).toContain('sale');
    expect(ALLOWED_SYNC_ENTITIES).toContain('expense');
    expect(ALLOWED_SYNC_ENTITIES).toContain('payment');
    expect(ALLOWED_SYNC_ENTITIES).toContain('keg_transaction');
  });

  test('resolveSyncTable tra ve ten bang hop le hoac null', () => {
    expect(resolveSyncTable('customer')).toBe('customers');
    expect(resolveSyncTable('sale')).toBe('sales');
    expect(resolveSyncTable('keg_transaction')).toBe('keg_transactions_log');
  });

  test('resolveSyncTable tra null cho entity la / injection', () => {
    expect(resolveSyncTable(INJECTION)).toBeNull();
    expect(resolveSyncTable('users')).toBeNull();
    expect(resolveSyncTable('sqlite_master')).toBeNull();
    expect(resolveSyncTable('customer; DROP TABLE sales')).toBeNull();
    expect(resolveSyncTable('')).toBeNull();
    expect(resolveSyncTable('CUSTOMER')).toBeNull();
    expect(resolveSyncTable(undefined)).toBeNull();
    expect(resolveSyncTable(null)).toBeNull();
    expect(resolveSyncTable({})).toBeNull();
  });

  test('isAllowedSyncEntity chan injection', () => {
    expect(isAllowedSyncEntity('customer')).toBe(true);
    expect(isAllowedSyncEntity(INJECTION)).toBe(false);
  });
});

describe('BP-SEC-04 — POST /api/sync/push tu choi entity la', () => {
  test('entity injection bi tu choi, khong chay SQL', async () => {
    const before = db.prepare("SELECT COUNT(*) AS c FROM app_users").get().c;

    const res = await request(app)
      .post('/api/sync/push')
      .send({
        changes: [
          {
            entity: INJECTION,
            entity_id: 1,
            action: 'update',
            data: {},
            client_updated_at: '2020-01-01'
          }
        ]
      });

    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed.length).toBe(1);
    expect(res.body.failed[0].reason).toBe('invalid_entity');

    const after = db.prepare("SELECT COUNT(*) AS c FROM app_users").get().c;
    expect(after).toBe(before);
  });

  test('entity khong ton tai trong whitelist bi tu choi', async () => {
    const res = await request(app)
      .post('/api/sync/push')
      .send({
        changes: [{ entity: 'sqlite_master', entity_id: 1, action: 'update', data: {} }]
      });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed[0].reason).toBe('invalid_entity');
  });

  test('entity hop le van duoc xu ly binh thuong', async () => {
    const res = await request(app)
      .post('/api/sync/push')
      .send({
        changes: [
          {
            entity: 'customer',
            entity_id: 999999999,
            action: 'update',
            data: { id: 999999999, name: 'x' },
            client_updated_at: '2020-01-01'
          }
        ]
      });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(1);
  });
});

describe('BP-SEC-04 — POST /api/sync/batch tu choi entity la', () => {
  test('entity injection bi bao loi "Invalid entity"', async () => {
    const res = await request(app)
      .post('/api/sync/batch')
      .send({
        items: [
          {
            syncId: 'sec04-inject-1',
            entity: INJECTION,
            action: 'update',
            data: { id: 1 }
          }
        ]
      });

    expect(res.status).toBe(200);
    expect(res.body.summary.succeeded).toBe(0);
    expect(res.body.summary.failed).toBe(1);
    expect(res.body.results[0].error).toBe('Invalid entity');
  });
});
