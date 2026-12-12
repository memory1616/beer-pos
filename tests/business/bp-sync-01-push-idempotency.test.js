/**
 * BP-SYNC-01 — POST /api/sync/push phai DEDUP theo sync_id
 * -----------------------------------------------------------------------------
 * `/api/sync/batch` co dedup 2 tang (RAM + bang `sync_dedup`).
 * `/api/sync/push` — endpoint MA Service Worker (`public/sw.v2.js`) va
 * `public/sync.js` thuc te goi.
 *
 * B6.1-D: hop dong idempotency:
 *  - Cung sync_id + cung entity/entity_id/action → `duplicates`.
 *  - Cung sync_id + entity KHAC → `conflicts` (khong ack nham thao tac).
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function createCustomer() {
  seq += 1;
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH Sync', `0902${String(seq).padStart(6, '0')}`, 'Test');
  return Number(info.lastInsertRowid);
}

function uniqueSyncId() {
  return `test-sync-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

describe('BP-SYNC-01 — /api/sync/push dedup theo sync_id', () => {
  test('gui cung mot sync_id 2 lan → lan 2 bi bao duplicate, khong ghi trung', async () => {
    const custId = createCustomer();
    const syncId = uniqueSyncId();
    const payload = {
      changes: [{
        sync_id: syncId,
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH Sync', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    };

    const first = await request(app).post('/api/sync/push').send(payload);
    expect(first.status).toBe(200);
    expect(first.body.synced).toBe(1);
    expect(first.body.duplicates || []).toHaveLength(0);

    const second = await request(app).post('/api/sync/push').send(payload);
    expect(second.status).toBe(200);
    expect(second.body.synced).toBe(0);
    expect(second.body.duplicates).toHaveLength(1);
    expect(second.body.duplicates[0].sync_id).toBe(syncId);
    expect(second.body.applied).toHaveLength(0);
  });

  test('duplicates khong lam doi ton kho / so du', async () => {
    const custId = createCustomer();
    const syncId = uniqueSyncId();
    const payload = {
      changes: [{
        sync_id: syncId,
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH Sync', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    };
    await request(app).post('/api/sync/push').send(payload);
    const after1 = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    await request(app).post('/api/sync/push').send(payload);
    const after2 = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    expect(JSON.stringify(after2)).toBe(JSON.stringify(after1));
  });

  test('client CU khong gui sync_id → van xu ly duoc, khong 500', async () => {
    const custId = createCustomer();
    const res = await request(app).post('/api/sync/push').send({
      changes: [{
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH No SyncId', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(1);
  });

  test('sync_id da dung cho entity KHAC → khong coi la duplicate', async () => {
    const c1 = createCustomer();
    const c2 = createCustomer();
    const syncId = uniqueSyncId();
    const base = { entity: 'customer', action: 'update', client_updated_at: new Date().toISOString() };

    const r1 = await request(app).post('/api/sync/push').send({
      changes: [{ ...base, sync_id: syncId, entity_id: c1, data: { id: c1, name: 'A' } }],
    });
    const r2 = await request(app).post('/api/sync/push').send({
      changes: [{ ...base, sync_id: syncId, entity_id: c2, data: { id: c2, name: 'B' } }],
    });

    expect(r1.body.synced).toBe(1);
    // B6.1-D (hợp đồng idempotency mới): `sync_id` là duy nhất toàn cục.
    // Tái sử dụng cho entity khác → `conflicts` (KHÔNG ack nhầm thao tác),
    // không phải `duplicates` và không ghi.
    expect(r2.body.synced).toBe(0);
    expect(r2.body.conflicts).toHaveLength(1);
    expect(r2.body.conflicts[0].reason).toBe('sync_id_reused_for_other_operation');
  });
});
