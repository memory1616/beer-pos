/**
 * B6.1-E — Keg balance concurrency qua sync.
 *
 * Mục tiêu: sync áp DELTA (không ghi đè tuyệt đối), nên hai thiết bị cùng
 * sửa một khách không làm mất cập nhật; `keg_stats.customer_holding` đồng bộ.
 *
 * Ma trận: audit/B6_1_E_KEG_CONCURRENCY_REPORT.md (§8).
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(30000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { role: 'ADMIN', username: 'sync-test' }; next(); });
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });
afterEach(() => { jest.restoreAllMocks(); });

let seq = 0;
function createCustomer(kegBalance = 0) {
  seq += 1;
  return Number(db.prepare(
    `INSERT INTO customers (name, phone, address, keg_balance, created_at)
     VALUES (?, ?, 'Test', ?, datetime('now'))`
  ).run('KH B6.1-E', `0907${String(seq).padStart(6, '0')}`, kegBalance).lastInsertRowid);
}
function createProduct() {
  seq += 1;
  const slug = `b61e_${Date.now()}_${seq}`;
  return { id: Number(db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, 'keg', 1000, 20000, 10000, datetime('now'))`
  ).run(`Bia E ${seq}`, slug).lastInsertRowid), slug };
}
function uniqueSyncId() { return `b61e-${Date.now()}-${Math.floor(Math.random() * 1e9)}`; }
let saleSeq = 8_600_000;
function nextSaleId() {
  saleSeq += 1;
  while (db.prepare('SELECT id FROM sales WHERE id = ?').get(saleSeq)) saleSeq += 1;
  return saleSeq;
}
function push(changes) { return request(app).post('/api/sync/push').send({ changes }); }
function saleChange({ saleId, customerId, items, deliverKegs, returnKegs, kegBalanceAfter, syncId }) {
  const data = { id: saleId, customer_id: customerId, date: '2026-12-12', total: 0, profit: 0, items };
  if (deliverKegs !== undefined) data.deliver_kegs = deliverKegs;
  if (returnKegs !== undefined) data.return_kegs = returnKegs;
  if (kegBalanceAfter !== undefined) data.keg_balance_after = kegBalanceAfter;
  return {
    sync_id: syncId || uniqueSyncId(), entity: 'sale', entity_id: saleId, action: 'create',
    data, client_updated_at: new Date().toISOString(),
  };
}
function balance(customerId) {
  return Number(db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId).keg_balance);
}
function holding() {
  return Number(db.prepare('SELECT customer_holding FROM keg_stats WHERE id = 1').get().customer_holding);
}

describe('B6.1-E keg balance concurrency', () => {
  test('1. đơn giao vỏ → cộng delta vào số vỏ khách', async () => {
    const c = createCustomer(5);
    const p = createProduct();
    await push([saleChange({ saleId: nextSaleId(), customerId: c, deliverKegs: 3, items: [{ product_id: p.id, product_slug: p.slug, quantity: 3, price: 20000 }] })]);
    expect(balance(c)).toBe(8);
  });

  test('2. HAI thiết bị cùng khách (giao 2 và thu 3) → không mất cập nhật', async () => {
    const c = createCustomer(10);
    const p = createProduct();
    // Thiết bị A: giao 2 bình, snapshot cũ = 12
    await push([saleChange({ saleId: nextSaleId(), customerId: c, deliverKegs: 2, kegBalanceAfter: 12, items: [{ product_id: p.id, product_slug: p.slug, quantity: 2, price: 20000 }] })]);
    // Thiết bị B: thu 3 vỏ và giao một thùng (không phải vỏ). Snapshot cũ = 7.
    const boxSlug = `b61e_box_${Date.now()}`;
    const boxId = Number(db.prepare(
      `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
       VALUES ('Thùng test', ?, 'box', 100, 20000, 10000, datetime('now'))`
    ).run(boxSlug).lastInsertRowid);
    await push([saleChange({ saleId: nextSaleId(), customerId: c, returnKegs: 3, kegBalanceAfter: 7, items: [{ product_id: boxId, product_slug: boxSlug, quantity: 1, price: 20000 }] })]);
    // Delta: +2 -3 = -1 → 10 - 1 = 9 (KHÔNG phải 7 hay 12)
    expect(balance(c)).toBe(9);
  });

  test('3. retry cùng sync_id → không cộng vỏ hai lần', async () => {
    const c = createCustomer(0);
    const p = createProduct();
    const change = saleChange({ saleId: nextSaleId(), customerId: c, deliverKegs: 4, items: [{ product_id: p.id, product_slug: p.slug, quantity: 4, price: 20000 }] });
    await push([change]);
    await push([change]);
    await push([change]);
    expect(balance(c)).toBe(4);
  });

  test('4. keg_stats.customer_holding = SUM(keg_balance)', async () => {
    const c = createCustomer(2);
    const p = createProduct();
    await push([saleChange({ saleId: nextSaleId(), customerId: c, deliverKegs: 6, items: [{ product_id: p.id, product_slug: p.slug, quantity: 6, price: 20000 }] })]);
    const expected = Number(db.prepare('SELECT COALESCE(SUM(keg_balance), 0) t FROM customers').get().t);
    expect(holding()).toBe(expected);
  });

  test('5. không âm: thu nhiều hơn đang giữ → kẹp về 0', async () => {
    const c = createCustomer(1);
    const p = createProduct();
    await push([saleChange({ saleId: nextSaleId(), customerId: c, returnKegs: 5, items: [{ product_id: p.id, product_slug: p.slug, quantity: 1, price: 20000 }] })]);
    expect(balance(c)).toBe(0);
  });

  test('6. thiếu deliver/return_kegs → suy ra từ delivered_quantity', async () => {
    const c = createCustomer(0);
    const p = createProduct();
    await push([saleChange({ saleId: nextSaleId(), customerId: c, items: [{ product_id: p.id, product_slug: p.slug, quantity: 3, price: 20000 }] })]);
    expect(balance(c)).toBe(3);
  });

  test('7. applyKegDelta với khách không tồn tại → trả null, không crash', async () => {
    const { applyKegDelta } = require('../../src/sync/kegBalance');
    expect(applyKegDelta(999999999, 3)).toBeNull();
  });

  test('8. đơn online (không qua sync) vẫn dùng delta như cũ', async () => {
    const { updateCustomerKegBalance } = require('../../routes/api/payments');
    const c = createCustomer(3);
    const r = updateCustomerKegBalance(c, 2, 0);
    expect(r.newBalance).toBe(5);
    expect(balance(c)).toBe(5);
  });

  test('9. đơn offline KHÔNG có id → server tự cấp id, items gắn đúng sale', async () => {
    const c = createCustomer(0);
    const p = createProduct();
    const res = await push([{
      sync_id: uniqueSyncId(), entity: 'sale', entity_id: null, action: 'create',
      data: { customer_id: c, date: '2026-12-12', total: 40000, items: [{ product_id: p.id, product_slug: p.slug, quantity: 2, price: 20000 }] },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(res.body.applied).toHaveLength(1);
    const appliedId = res.body.applied[0].entity_id;
    expect(Number.isFinite(Number(appliedId))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) c FROM sale_items WHERE sale_id = ?').get(appliedId).c).toBe(1);
  });

  test('10. sync customer KHÔNG ghi đè số vỏ đã có (tránh last-writer-wins)', async () => {
    const c = createCustomer(7);
    await push([{
      sync_id: uniqueSyncId(), entity: 'customer', entity_id: c, action: 'update',
      data: { id: c, name: 'KH đổi tên', keg_balance: 0 },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(balance(c)).toBe(7);
    expect(db.prepare('SELECT name FROM customers WHERE id = ?').get(c).name).toBe('KH đổi tên');
  });
});
