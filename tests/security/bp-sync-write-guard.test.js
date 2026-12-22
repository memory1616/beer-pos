/**
 * BP-SYNC-WRITE-GUARD — /api/sync/* không được ghi thẳng tồn kho, vỏ, công nợ.
 *
 * PWA/offline vẫn dùng prefix public để pull/đồng bộ, nhưng các entity lõi
 * `product`, `payment`, `keg_transaction` phải bị từ chối trước khi chạm DB
 * khi request không có phiên xác thực.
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

const CASES = [
  {
    entity: 'product',
    change: (id) => ({
      entity: 'product', entity_id: id, action: 'update',
      data: { id, stock: 999999, name: 'Hàng lạ' }, client_updated_at: new Date().toISOString(),
    }),
    batch: (id) => ({
      syncId: `guard-product-${id}`, entity: 'product', action: 'update',
      data: { id, stock: 999999, name: 'Hàng lạ' }, client_updated_at: new Date().toISOString(),
    }),
    snapshot: () => db.prepare('SELECT id, stock FROM products ORDER BY id').all(),
    assertUnchanged: (before, after) => expect(after).toEqual(before),
  },
  {
    entity: 'customer_debt',
    change: (id) => ({
      entity: 'customer', entity_id: id, action: 'update',
      data: { id, name: 'Khách lạ', debt: 999999, deposit: 999999 },
      client_updated_at: new Date().toISOString(),
    }),
    batch: (id) => ({
      syncId: `guard-customer-debt-${id}`, entity: 'customer', action: 'update',
      data: { id, name: 'Khách lạ', debt: 999999, deposit: 999999 },
      client_updated_at: new Date().toISOString(),
    }),
    snapshot: () => ({
      customers: db.prepare('SELECT id, debt, deposit, keg_balance FROM customers ORDER BY id').all(),
      ledger: db.prepare('SELECT COUNT(*) AS c FROM debt_transactions').get().c,
    }),
    assertUnchanged: (before, after) => expect(after).toEqual(before),
  },
  {
    entity: 'payment',
    change: (id) => ({
      entity: 'payment', entity_id: id, action: 'create',
      data: { id, customer_id: 1, amount: 999999, date: '2026-12-22' }, client_updated_at: new Date().toISOString(),
    }),
    batch: (id) => ({
      syncId: `guard-payment-${id}`, entity: 'payment', action: 'create',
      data: { id, customer_id: 1, amount: 999999, date: '2026-12-22' }, client_updated_at: new Date().toISOString(),
    }),
    snapshot: () => ({
      payments: db.prepare('SELECT id, customer_id, amount FROM payments ORDER BY id').all(),
      ledger: db.prepare('SELECT COUNT(*) AS c FROM debt_transactions').get().c,
    }),
    assertUnchanged: (before, after) => expect(after).toEqual(before),
  },
  {
    entity: 'keg_transaction',
    change: (id) => ({
      entity: 'keg_transaction', entity_id: id, action: 'create',
      data: { id, customer_id: 1, type: 'return', quantity: 999999, date: '2026-12-22' }, client_updated_at: new Date().toISOString(),
    }),
    batch: (id) => ({
      syncId: `guard-keg-${id}`, entity: 'keg_transaction', action: 'create',
      data: { id, customer_id: 1, type: 'return', quantity: 999999, date: '2026-12-22' }, client_updated_at: new Date().toISOString(),
    }),
    snapshot: () => ({
      logs: db.prepare('SELECT id, customer_id, quantity FROM keg_transactions_log ORDER BY id').all(),
      keg: db.prepare('SELECT id, keg_balance FROM customers ORDER BY id').all(),
    }),
    assertUnchanged: (before, after) => expect(after).toEqual(before),
  },
];

describe.each(CASES)('BP-SYNC-WRITE-GUARD — chặn ghi lõi $entity', (item) => {
  const uniqueId = 990_000_000 + CASES.indexOf(item) + 1;

  test('POST /api/sync/push không có phiên bị từ chối và không đổi DB', async () => {
    const before = item.snapshot();
    const res = await request(app).post('/api/sync/push').send({ changes: [item.change(uniqueId)] });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0].reason).toContain('SYNC_WRITE_FORBIDDEN');
    const after = item.snapshot();
    item.assertUnchanged(before, after);
  });

  test('POST /api/sync/batch không có phiên không áp dụng thay đổi', async () => {
    const before = item.snapshot();
    const res = await request(app).post('/api/sync/batch').send({ items: [item.batch(uniqueId + 1000)] });
    expect(res.status).toBe(200);
    expect(res.body.summary.succeeded).toBe(0);
    expect(res.body.results[0]).toMatchObject({ success: false });
    expect(res.body.results[0].error).toContain('sync_write_forbidden');
    const after = item.snapshot();
    item.assertUnchanged(before, after);
  });
});
