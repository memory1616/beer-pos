/**
 * Ô "Thất lạc" trên dashboard = tổng vỏ thất lạc của lần kiểm đếm
 * mới nhất từng khách, sau điều chỉnh. Không cộng dồn các lần trước.
 */
const request = require('supertest');
const express = require('express');
const db = require('../database');

let app;
let customerA;
let customerB;
const saleIds = [];
const deliveryIds = [];

function makeDelivery(customerId) {
  const saleId = db.prepare(
    `INSERT INTO sales (date, type, customer_id, driver_username, total, profit,
                        deliver_kegs, return_kegs, payment_status, delivery_status,
                        created_at, updated_at)
     VALUES (datetime('now'), 'sale', ?, 'test-driver', 0, 0, 0, 0, 'unpaid', 'PENDING',
             CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run(customerId).lastInsertRowid;
  saleIds.push(saleId);
  const deliveryId = db.prepare(
    `INSERT INTO delivery_records (sale_id, customer_id, driver_username, status,
                                   scheduled_date, expected_kegs, collected_kegs,
                                   created_at, updated_at)
     VALUES (?, ?, 'test-driver', 'PENDING', date('now'), 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run(saleId, customerId).lastInsertRowid;
  deliveryIds.push(deliveryId);
  return { saleId, deliveryId };
}

function insertRecon({ customerId, lost, adjustment = 0, status = 'LOST' }) {
  const { saleId, deliveryId } = makeDelivery(customerId);
  db.prepare(
    `INSERT INTO keg_reconciliations (
       delivery_id, sale_id, customer_id, driver_username,
       holding_before, delivered_kegs, returned_empty, full_in_stock,
       total_after, full_after, lost_kegs, status, adjustment_kegs, client_token
     ) VALUES (?, ?, ?, 'test-driver', ?, 0, 0, 0, ?, 0, ?, ?, ?, ?)`
  ).run(
    deliveryId,
    saleId,
    customerId,
    Math.max(lost, 0),
    Math.max(lost, 0),
    lost,
    status,
    adjustment,
    'dash-lost-' + deliveryId
  );
}

beforeAll(() => {
  app = express();
  app.use('/dashboard', require('../routes/dashboard'));
  customerA = db.prepare(
    `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
     VALUES ('Khách test thất lạc A', '', 0, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run().lastInsertRowid;
  customerB = db.prepare(
    `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
     VALUES ('Khách test thất lạc B', '', 0, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run().lastInsertRowid;
});

afterAll(() => {
  db.prepare('DELETE FROM customers WHERE id IN (?, ?)').run(customerA, customerB);
  if (deliveryIds.length) {
    db.prepare(
      `DELETE FROM delivery_records WHERE id IN (${deliveryIds.map(() => '?').join(',')})`
    ).run(...deliveryIds);
  }
  if (saleIds.length) {
    db.prepare(`DELETE FROM sales WHERE id IN (${saleIds.map(() => '?').join(',')})`).run(...saleIds);
  }
});

test('dashboard lấy lần kiểm đếm mới nhất của từng khách, bỏ qua lần cũ và số âm', async () => {
  const before = await request(app).get('/dashboard/data');
  expect(before.status).toBe(200);
  const base = before.body.kegState.lostKegs || 0;

  insertRecon({ customerId: customerA, lost: 9 });
  insertRecon({ customerId: customerA, lost: 2, adjustment: -1 });
  insertRecon({ customerId: customerB, lost: -3, status: 'ANOMALY' });

  const after = await request(app).get('/dashboard/data');
  expect(after.status).toBe(200);
  expect(after.body.kegState.lostKegs).toBe(base + 1);
  const listed = after.body.kegState.lostCustomers || [];
  expect(listed.find((row) => row.name === 'Khách test thất lạc A')).toEqual({
    name: 'Khách test thất lạc A',
    kegs: 1,
  });
  expect(listed.find((row) => row.name === 'Khách test thất lạc B')).toBeUndefined();
  expect(after.body.kegState).toHaveProperty('inventory');
  expect(after.body.kegState).toHaveProperty('customerHolding');
  expect(after.body.kegState).toHaveProperty('emptyCollected');
});
