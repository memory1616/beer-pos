/**
 * BP-BIZ-01 — POST /api/payments phai ghi qua SO CONG NO (ledger SSOT)
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01:
 *   routes/api/payments.js ghi `payments` + `UPDATE customers SET debt = ...`
 *   truc tiep, KHONG ghi `debt_transactions`.
 *
 *   → `debt_transactions` la SSOT, nen so du tinh tu ledger ≠ `customers.debt`.
 *   → moi thay toan cam tay khong sinh job thong bao Zalo.
 *   → thanh toan vuot cong no duoc phep (khong chan).
 *
 * Sau DECISION-01: handler delegate sang `DebtPaymentService.recordPayment()`.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');
const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN', full_name: 'Admin' };
    next();
  });
  app.use('/api/payments', require('../../routes/api/payments'));
  return app;
}

let app;

beforeAll(() => {
  app = buildApp();
});

let counter = 0;
function createCustomer() {
  counter += 1;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, address, created_at)
       VALUES (?, ?, ?, datetime('now'))`
    )
    .run(`KH_BIZ01_${counter}`, `0900${String(counter).padStart(6, '0')}`, 'Test');
  return Number(info.lastInsertRowid);
}

/**
 * Tao mot but toan NO trong ledger, de so du cong no la THAT.
 */
function recordDebt(customerId, amount) {
  const result = DebtLedgerService.recordTransaction({
    customerId,
    transactionType: 'ORDER_DEBT',
    amount,
    direction: 'INCREASE',
    description: 'no test',
  });
  expect(result.success).toBe(true);
}

function ledgerBalance(customerId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'INCREASE' THEN amount ELSE -amount END), 0) AS b
         FROM debt_transactions WHERE customer_id = ?`
    )
    .get(customerId);
  return Number(row.b || 0);
}

describe('BP-BIZ-01 — POST /api/payments ghi qua ledger', () => {
  test('ghi MOT BUT TOAN vao debt_transactions khi thanh toan', async () => {
    const custId = createCustomer();
    recordDebt(custId, 500000);

    const res = await request(app)
      .post('/api/payments')
      .send({ customerId: custId, amount: 200000, note: 'thanh toan test' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const txns = db.prepare('SELECT * FROM debt_transactions WHERE customer_id = ?').all(custId);
    expect(txns.length).toBe(2);

    const payment = txns.find((t) => t.direction === 'DECREASE');
    expect(payment).toBeDefined();
    expect(Number(payment.amount)).toBe(200000);
    expect(payment.transaction_type).toBe('PAYMENT');
  });

  test('customers.debt khop voi so du ledger sau khi thanh toan', async () => {
    const custId = createCustomer();
    recordDebt(custId, 300000);

    await request(app).post('/api/payments').send({ customerId: custId, amount: 100000 });

    const cust = db.prepare('SELECT debt FROM customers WHERE id = ?').get(custId);
    expect(Number(cust.debt)).toBe(200000);
    expect(ledgerBalance(custId)).toBe(200000);
  });

  test('chan thanh toan VUOT so du no — ledger va customers.debt khong doi', async () => {
    const custId = createCustomer();
    recordDebt(custId, 100000);

    const res = await request(app).post('/api/payments').send({ customerId: custId, amount: 500000 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OVERPAYMENT_BLOCKED');

    const cust = db.prepare('SELECT debt FROM customers WHERE id = ?').get(custId);
    expect(Number(cust.debt)).toBe(100000);
    expect(ledgerBalance(custId)).toBe(100000);

    const txns = db.prepare('SELECT * FROM debt_transactions WHERE customer_id = ?').all(custId);
    expect(txns.length).toBe(1);
  });

  test('tra ve newDebt = so du con lai', async () => {
    const custId = createCustomer();
    recordDebt(custId, 500000);

    const res = await request(app).post('/api/payments').send({ customerId: custId, amount: 500000 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.newDebt).toBe(0);
  });

  test('khong con no → bi tu choi, khong ghi gi', async () => {
    const custId = createCustomer();

    const res = await request(app).post('/api/payments').send({ customerId: custId, amount: 100000 });

    expect(res.status).toBe(400);
    expect(ledgerBalance(custId)).toBe(0);
    const txns = db.prepare('SELECT * FROM debt_transactions WHERE customer_id = ?').all(custId);
    expect(txns.length).toBe(0);
  });

  test('bang payments (lich su thu tien legacy) van duoc ghi', async () => {
    const custId = createCustomer();
    recordDebt(custId, 500000);

    await request(app).post('/api/payments').send({ customerId: custId, amount: 120000 });

    const payments = db.prepare('SELECT * FROM payments WHERE customer_id = ?').all(custId);
    expect(payments.length).toBe(1);
    expect(Number(payments[0].amount)).toBe(120000);
  });
});
