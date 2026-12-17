/**
 * Sổ vỏ chỉ tính bình keg.
 *
 * Tài xế xác nhận giao từng cộng mọi dòng trừ chai nhựa (kể cả thùng)
 * vào số vỏ giao, rồi ghi đè deliver_kegs và tồn vỏ khách.
 * Thùng và chai nhựa vẫn là hàng phải giao, nhưng không phải vỏ keg.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');
const DeliveryService = require('../src/services/DeliveryService');

jest.setTimeout(25000);

let seq = 0;
function uniq(prefix) {
  seq += 1;
  return prefix + '_' + Date.now() + '_' + seq;
}

const created = { customers: [], products: [], sales: [], deliveries: [] };

function makeCustomer(balance) {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
       VALUES (?, '', 0, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(uniq('KH_VO'), balance);
  created.customers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeProduct(type) {
  const info = db
    .prepare(
      `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
       VALUES (?, ?, 100, 1000, 15000, ?, 0)`
    )
    .run(uniq('sp_' + type), 'SP ' + type, type);
  created.products.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeSale(customerId, driver, deliverKegs) {
  const info = db
    .prepare(
      `INSERT INTO sales (date, type, customer_id, driver_username, total, profit,
                          deliver_kegs, return_kegs, payment_status, delivery_status,
                          created_at, updated_at)
       VALUES (datetime('now'), 'sale', ?, ?, 100000, 0, ?, 0, 'unpaid', 'PENDING',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(customerId, driver, deliverKegs);
  created.sales.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function addItem(saleId, productId, quantity) {
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, quantity, delivered_quantity, price, cost_price, profit)
     VALUES (?, ?, ?, ?, 15000, 1000, 0)`
  ).run(saleId, productId, quantity, quantity);
}

function buildApp(username) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { username, role: 'DRIVER' };
    next();
  });
  app.use('/api/sales', require('../routes/api/sales'));
  app.use('/api/driver', require('../routes/api/driver'));
  return app;
}

function buildAdminApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../routes/api/sales'));
  return app;
}

afterAll(() => {
  for (const id of created.deliveries) {
    try { db.prepare('DELETE FROM delivery_record_items WHERE delivery_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM delivery_records WHERE id = ?').run(id); } catch (_) {}
  }
  for (const id of created.sales) {
    try { db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM sales WHERE id = ?').run(id); } catch (_) {}
  }
  for (const id of created.customers) {
    try { db.prepare('DELETE FROM customers WHERE id = ?').run(id); } catch (_) {}
  }
  for (const id of created.products) {
    try { db.prepare('DELETE FROM products WHERE id = ?').run(id); } catch (_) {}
  }
});

describe('Sổ vỏ chỉ tính bình keg', () => {
  test('phiếu giao: expected_kegs bỏ thùng và chai nhựa', () => {
    const driver = uniq('drv');
    const customerId = makeCustomer(10);
    const kegId = makeProduct('keg');
    const boxId = makeProduct('box');
    const petId = makeProduct('pet');
    const saleId = makeSale(customerId, driver, 10);
    addItem(saleId, kegId, 10);
    addItem(saleId, boxId, 4);
    addItem(saleId, petId, 6);

    const rec = DeliveryService.ensureRecord(saleId, driver);
    expect(rec.success).toBe(true);
    created.deliveries.push(rec.delivery.id);
    expect(rec.delivery.expected_kegs).toBe(10);

    const items = db
      .prepare('SELECT COUNT(*) AS n FROM delivery_record_items WHERE delivery_id = ?')
      .get(rec.delivery.id);
    expect(items.n).toBe(3);
  });

  test('sửa đơn thêm thùng không tăng expected_kegs', () => {
    const driver = uniq('drv');
    const customerId = makeCustomer(8);
    const kegId = makeProduct('keg');
    const boxId = makeProduct('box');
    const saleId = makeSale(customerId, driver, 8);
    addItem(saleId, kegId, 8);
    const rec = DeliveryService.ensureRecord(saleId, driver);
    created.deliveries.push(rec.delivery.id);

    addItem(saleId, boxId, 3);
    const synced = DeliveryService.syncRecordWithSaleItems(saleId);
    expect(synced.success).toBe(true);

    const row = db.prepare('SELECT expected_kegs FROM delivery_records WHERE id = ?').get(rec.delivery.id);
    expect(row.expected_kegs).toBe(8);
  });

  test('tài xế gửi số giao gồm thùng thì tồn vỏ khách không tăng', async () => {
    const driver = uniq('drv');
    const customerId = makeCustomer(10);
    const kegId = makeProduct('keg');
    const boxId = makeProduct('box');
    const saleId = makeSale(customerId, driver, 10);
    addItem(saleId, kegId, 10);
    addItem(saleId, boxId, 4);

    const app = buildApp(driver);
    const res = await request(app)
      .post('/api/driver/sales/' + saleId + '/kegs')
      .send({ deliver: 14, returned: 0 });

    expect(res.status).toBe(200);
    const sale = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId);
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    expect(sale.deliver_kegs).toBe(10);
    expect(customer.keg_balance).toBe(10);
  });

  test('đơn chỉ có thùng không nhận số vỏ client gửi lên', async () => {
    const customerId = makeCustomer(0);
    const boxId = makeProduct('box');
    const app = buildAdminApp();
    const before = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId).keg_balance;

    const res = await request(app).post('/api/sales').send({
      customerId,
      deliverKegs: 4,
      items: [{ productId: boxId, quantity: 4, price: 15000 }],
    });

    expect(res.status).toBe(200);
    const saleId = res.body.sale?.id ?? res.body.id;
    created.sales.push(saleId);
    const sale = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId);
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    expect(sale.deliver_kegs).toBe(0);
    expect(customer.keg_balance).toBe(before);
  });

  test('sản phẩm không có loại không được tính là vỏ', async () => {
    const customerId = makeCustomer(0);
    const info = db
      .prepare(
        `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
         VALUES (?, ?, 100, 1000, 15000, NULL, 0)`
      )
      .run(uniq('sp_none'), 'SP khong loai');
    const productId = info.lastInsertRowid;
    created.products.push(productId);

    const app = buildAdminApp();
    const res = await request(app).post('/api/sales').send({
      customerId,
      deliverKegs: 5,
      items: [{ productId, quantity: 5, price: 15000 }],
    });

    expect(res.status).toBe(200);
    const saleId = res.body.sale?.id ?? res.body.id;
    created.sales.push(saleId);
    const sale = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId);
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    expect(sale.deliver_kegs).toBe(0);
    expect(customer.keg_balance).toBe(0);
  });

  test('lưu lại đúng số vỏ đã thu không bị từ chối', async () => {
    const customerId = makeCustomer(2);
    const saleId = makeSale(customerId, 'admin', 0);
    db.prepare('UPDATE sales SET return_kegs = 8 WHERE id = ?').run(saleId);

    const app = buildAdminApp();
    const res = await request(app).post('/api/sales/update-kegs').send({
      saleId,
      customerId,
      deliver: 0,
      returned: 8,
    });

    expect(res.status).toBe(200);
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    const sale = db.prepare('SELECT return_kegs FROM sales WHERE id = ?').get(saleId);
    expect(customer.keg_balance).toBe(2);
    expect(sale.return_kegs).toBe(8);
  });

  test('trả sản phẩm không có loại không trừ vỏ khách', async () => {
    const customerId = makeCustomer(6);
    const info = db
      .prepare(
        `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
         VALUES (?, ?, 100, 1000, 15000, NULL, 0)`
      )
      .run(uniq('sp_ret'), 'SP tra khong loai');
    const productId = info.lastInsertRowid;
    created.products.push(productId);
    const saleId = makeSale(customerId, 'admin', 0);
    db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price, profit)
       VALUES (?, ?, 4, 15000, 1000, 0)`
    ).run(saleId, productId);

    const app = buildAdminApp();
    const res = await request(app).post('/api/sales/' + saleId + '/return-items').send({
      items: [{ productId, quantity: 4 }],
      returnType: 'stock_return',
      addToInventory: true,
      reason: 'TEST tra san pham khong loai',
    });

    expect(res.status).toBe(200);
    const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    expect(customer.keg_balance).toBe(6);
  });
});
