/**
 * BP-BIZ-04 — POST /api/kegs/return nem `ReferenceError: newState is not defined`
 * -----------------------------------------------------------------------------
 * Handler goi `processReturn()` (da COMMIT) roi `socketServer.emitKegUpdated(newState)`
 * nhung `newState` CHUA BAO GIO duoc khai bao trong handler nay.
 * → HTTP 500 DU DB DA CAP NHAT → UI tuong ton "that bai" nhung kho da doi.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/kegs', require('../../routes/api/kegs'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function createCustomerWithBalance(balance = 10) {
  seq += 1;
  const cust = db.prepare(
    `INSERT INTO customers (name, phone, address, keg_balance, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`
  ).run('KH Keg', `0901${String(seq).padStart(6, '0')}`, 'Test', balance);
  return Number(cust.lastInsertRowid);
}

function createSale(customerId, deliverKegs = 10) {
  const sale = db.prepare(
    `INSERT INTO sales (customer_id, date, created_on, total, profit, deliver_kegs, return_kegs, type)
     VALUES (?, ?, ?, ?, 0, ?, 0, 'sale')`
  ).run(customerId, '2026-12-06', '2026-12-06', deliverKegs * 10000, deliverKegs);
  return Number(sale.lastInsertRowid);
}

describe('BP-BIZ-04 — tra vo khong ReferenceError', () => {
  test('tra vo thanh cong → HTTP 200 va balance giam dung', async () => {
    const custId = createCustomerWithBalance(10);
    const saleId = createSale(custId, 10);

    const res = await request(app).post('/api/kegs/return').send({
      sale_id: saleId,
      returned_kegs: 3,
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.returned_kegs).toBe(3);
    expect(Number(res.body.new_balance)).toBe(7);

    const after = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(custId);
    expect(Number(after.keg_balance)).toBe(7);
  });

  test('tra vo that bai → HTTP 500 (khong ReferenceError)', async () => {
    const custId = createCustomerWithBalance(10);
    const saleId = createSale(custId, 10);

    const res = await request(app).post('/api/kegs/return').send({
      sale_id: saleId,
      returned_kegs: 3,
    });

    // Neu lai `ReferenceError: newState is not defined` → status 500
    expect(res.status).not.toBe(500);
  });
});
