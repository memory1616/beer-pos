process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../../database');
const { optionalAuth, apiGuard, attachSanitizer } = require('../../middleware/permissions');
const { requireApiSession } = require('../../middleware/api-gate');
const { hashPassword } = require('../../src/utils/password');

jest.setTimeout(25000);

const ADMIN_USER = 'sync_guard_admin';
const DRIVER_USER = 'sync_guard_driver';
const PASSWORD = 'SyncGuard123';
let adminToken;
let driverToken;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', optionalAuth, apiGuard, attachSanitizer, requireApiSession);
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => {
  app = buildApp();
  const db = require('../../database');
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'ADMIN', 1, 'Sync Guard Admin')`
  ).run(ADMIN_USER, hashPassword(PASSWORD));
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'DRIVER', 1, 'Sync Guard Driver')`
  ).run(DRIVER_USER, hashPassword(PASSWORD));
  const { login } = require('../../middleware/auth');
  adminToken = login(ADMIN_USER, PASSWORD).token;
  driverToken = login(DRIVER_USER, PASSWORD).token;
});

afterAll(() => {
  const db = require('../../database');
  try {
    db.prepare('DELETE FROM auth_sessions WHERE username IN (?, ?)').run(ADMIN_USER, DRIVER_USER);
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?)').run(ADMIN_USER, DRIVER_USER);
  } catch (_) {}
});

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
  test('mixed restricted and sale changes still applies the valid sale', async () => {
    const customerId = createCustomer();
    const product = createProduct();
    const saleId = uniqueId();
    const restrictedId = uniqueId();
    // Sale đã đăng nhập (DRIVER) hợp lệ; product vẫn cần ADMIN nên bị chặn.
    const res = await request(app).post('/api/sync/push')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
      changes: [
        {
          sync_id: `guard-mixed-restricted-${Date.now()}`,
          entity: 'product',
          entity_id: restrictedId,
          action: 'update',
          data: { id: restrictedId, stock: 999 },
          client_updated_at: new Date().toISOString(),
        },
        {
          sync_id: `guard-mixed-sale-${Date.now()}`,
          entity: 'sale',
          entity_id: saleId,
          action: 'create',
          data: {
            id: saleId,
            customer_id: customerId,
            date: '2026-12-22',
            total: 20000,
            profit: 5000,
            items: [{
              product_id: product,
              product_slug: `guard_p_${product}`,
              quantity: 1,
              price: 20000,
            }],
          },
          client_updated_at: new Date().toISOString(),
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body.applied).toHaveLength(1);
    expect(res.body.failed).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity: 'product', reason: 'SYNC_WRITE_FORBIDDEN' }),
    ]));
    expect(stockOf(product)).toBe(10);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeDefined();
  });

  test('ADMIN session can apply a restricted product write through sync', async () => {
    const id = createProduct();
    const res = await request(app)
      .post('/api/sync/push')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        changes: [{
          sync_id: `guard-admin-product-${Date.now()}`,
          entity: 'product',
          entity_id: id,
          action: 'update',
          data: { id, stock: 42 },
          client_updated_at: new Date().toISOString(),
        }],
      });

    expect(res.body.synced).toBe(1);
    expect(stockOf(id)).toBe(42);
  });

  test('DRIVER session cannot apply a restricted product write through sync', async () => {
    const id = createProduct();
    const res = await request(app)
      .post('/api/sync/push')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        changes: [{
          sync_id: `guard-driver-product-${Date.now()}`,
          entity: 'product',
          entity_id: id,
          action: 'update',
          data: { id, stock: 777 },
          client_updated_at: new Date().toISOString(),
        }],
      });

    expect([403, 200]).toContain(res.status);
    if (res.status === 200) {
      expect(res.body.failed).toEqual(expect.arrayContaining([
        expect.objectContaining({ reason: 'SYNC_WRITE_FORBIDDEN' }),
      ]));
    }
    expect(stockOf(id)).toBe(10);
  });

  test('product change cannot change stock without a session', async () => {
    const id = createProduct();
    const before = stockOf(id);

    const res = await push('product', id, 'update', { id, stock: 999 });

    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'SYNC_WRITE_FORBIDDEN' }),
    ]));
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

    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'SYNC_WRITE_FORBIDDEN' }),
    ]));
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

    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'SYNC_WRITE_FORBIDDEN' }),
    ]));
    expect(kegBalanceOf(customerId)).toBe(before);
    expect(db.prepare('SELECT id FROM keg_transactions_log WHERE id = ?').get(txId)).toBeUndefined();
  });
});
