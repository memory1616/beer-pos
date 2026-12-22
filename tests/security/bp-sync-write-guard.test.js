process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../../database');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession } = require('../../middleware/api-gate');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function uniqueId() {
  seq += 1;
  return 9_700_000 + seq;
}

function createProduct() {
  const id = uniqueId();
  db.prepare(`
    INSERT INTO products (id, slug, name, stock, sell_price, cost_price, type)
    VALUES (?, ?, ?, ?, ?, ?, 'keg')
  `).run(id, `guard_p_${id}`, `Guard product ${id}`, 10, 20000, 10000);
  return id;
}

function createCustomer() {
  const id = uniqueId();
  db.prepare(`
    INSERT INTO customers (id, name, phone, keg_balance, debt)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, `Guard customer ${id}`, `0904${String(seq).padStart(6, '0')}`, 5, 0);
  return id;
}

function push(entity, entityId, action, data) {
  return request(app).post('/api/sync/push').send({
    changes: [{
      sync_id: `guard-${entity}-${entityId}-${Date.now()}-${seq}`,
      entity,
      entity_id: entityId,
      action,
      data,
      client_updated_at: new Date().toISOString(),
    }],
  });
}

function stockOf(id) {
  return Number(db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock);
}

function kegBalanceOf(id) {
  return Number(db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(id).keg_balance);
}

function debtLedgerCount() {
  return db.prepare("SELECT COUNT(*) AS c FROM debt_transactions WHERE transaction_type = 'PAYMENT'").get().c;
}

describe('anonymous sync writes to core data are rejected', () => {
  test('product change cannot change stock without a session', async () => {
    const id = createProduct();
    const before = stockOf(id);

    const res = await push('product', id, 'update', { id, stock: 999 });

    expect([401, 403, 422]).toContain(res.status);
    expect(stockOf(id)).toBe(before);
  });

  test('payment change cannot create a payment without a session', async () => {
    const customerId = createCustomer();
    const paymentId = uniqueId();
    const before = debtLedgerCount();

    const res = await push('payment', paymentId, 'create', {
      id: paymentId, customer_id: customerId, amount: 500000,
      date: '2026-12-22', note: 'anonymous attempt',
    });

    expect([401, 403, 422]).toContain(res.status);
    expect(debtLedgerCount()).toBe(before);
    expect(db.prepare('SELECT id FROM payments WHERE id = ?').get(paymentId)).toBeUndefined();
  });

  test('keg transaction change cannot change customer keg balance without a session', async () => {
    const customerId = createCustomer();
    const before = kegBalanceOf(customerId);
    const txId = uniqueId();

    const res = await push('keg_transaction', txId, 'create', {
      id: txId, customer_id: customerId, type: 'return', quantity: 50,
      date: '2026-12-22', note: 'anonymous attempt',
    });

    expect([401, 403, 422]).toContain(res.status);
    expect(kegBalanceOf(customerId)).toBe(before);
    expect(db.prepare('SELECT id FROM keg_transactions_log WHERE id = ?').get(txId)).toBeUndefined();
  });
});
