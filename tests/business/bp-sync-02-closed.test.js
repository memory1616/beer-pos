/**
 * BP-SYNC-02 — xac nhan whitelist entity cua /api/sync van DONG
 * -----------------------------------------------------------------------------
 * BP-SYNC-02 (SQL injection qua `entity`) da duoc xu ly o Phase 1 (BP-SEC-04).
 * Task nay KHOANG lai hanh vi de chong regression: neu whitelist bi loai,
 * `/api/sync/push` lai suy ten bang tu user input.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');

jest.setTimeout(25000);

const { ALLOWED_SYNC_ENTITIES, resolveSyncTable } = require('../../middleware/sync-guard');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

describe('BP-SYNC-02 — whitelist entity van dong', () => {
  test('danh sach entity cho phep la co dinh', () => {
    expect(ALLOWED_SYNC_ENTITIES).toEqual(expect.arrayContaining([
      'customer', 'product', 'sale', 'expense', 'payment', 'keg_transaction',
    ]));
  });

  test('entity injection bi tu choi trong /push', async () => {
    const res = await request(app).post('/api/sync/push').send({
      changes: [{
        sync_id: 'inj-1',
        entity: "customers WHERE 1=1 UNION SELECT password_hash FROM app_users--",
        entity_id: 1,
        action: 'update',
        data: {},
      }],
    });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0].reason).toBe('invalid_entity');
  });

  test('resolveSyncTable tra null cho bang ngoai danh sach', () => {
    expect(resolveSyncTable('users')).toBeNull();
    expect(resolveSyncTable('sqlite_master')).toBeNull();
  });
});
