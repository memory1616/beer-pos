/**
 * Thêm / sửa / xóa đơn phải đi cùng sổ liên quan.
 *
 * Ba lỗ còn lại:
 *  - Đồng bộ offline tin số vỏ máy khách gửi, và khi thiếu số đó thì cộng
 *    mọi dòng trừ chai nhựa. Sửa đơn offline không đổi tồn vỏ khách.
 *  - Xóa đơn từ đồng bộ offline không đảo công nợ.
 *  - Xóa đơn để lại lần kiểm đếm vỏ thất lạc trên trang chủ.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');
const DebtOnCreateService = require('../src/services/debt/DebtOnCreateService');

jest.setTimeout(30000);

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  // Phiên ADMIN giả lập cho harness nghiệp vụ (sale qua sync bắt buộc có phiên).
  app.use((req, res, next) => { req.user = { role: 'ADMIN', username: 'sync-test' }; next(); });
  app.use('/api/sync', require('../routes/api/sync'));
  app.use('/dashboard', require('../routes/dashboard'));
});

let seq = 0;
function uniq(prefix) {
  seq += 1;
  return prefix + '_' + Date.now() + '_' + seq;
}

function makeCustomer(balance = 0) {
  return Number(
    db.prepare(
      `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
       VALUES (?, '', 0, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(uniq('KH_LEDGER'), balance).lastInsertRowid
  );
}

function makeProduct(type, name) {
  const slug = uniq('sp');
  return {
    id: Number(
      db.prepare(
        `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
         VALUES (?, ?, 100, 1000, 15000, ?, 0)`
      ).run(slug, name || slug, type).lastInsertRowid
    ),
    slug,
  };
}

function balance(customerId) {
  return Number(db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId).keg_balance);
}

function debtOf(customerId) {
  return Number(db.prepare('SELECT debt FROM customers WHERE id = ?').get(customerId).debt);
}

let saleSeq = 9_400_000;
function nextSaleId() {
  saleSeq += 1;
  while (db.prepare('SELECT id FROM sales WHERE id = ?').get(saleSeq)) saleSeq += 1;
  return saleSeq;
}

function push(changes) {
  return request(app).post('/api/sync/push').send({ changes });
}

function saleChange({ action, saleId, customerId, items, deliverKegs, returnKegs, total }) {
  const data = {
    id: saleId,
    customer_id: customerId,
    date: db.getBusinessDateStr(),
    total: total == null ? 150000 : total,
    profit: 0,
    items,
  };
  if (deliverKegs !== undefined) data.deliver_kegs = deliverKegs;
  if (returnKegs !== undefined) data.return_kegs = returnKegs;
  return {
    sync_id: uniq('sync'),
    entity: 'sale',
    entity_id: saleId,
    action,
    data,
    client_updated_at: new Date(Date.now() + 120000).toISOString(),
  };
}

test('đồng bộ tạo đơn: thùng không vào sổ vỏ dù máy khách gửi số vỏ gồm cả thùng', async () => {
  const customerId = makeCustomer(0);
  const keg = makeProduct('keg', 'Bình 10L');
  const box = makeProduct('box', 'Thùng 24');
  const saleId = nextSaleId();

  const res = await push([
    saleChange({
      action: 'create',
      saleId,
      customerId,
      deliverKegs: 14,
      items: [
        { product_id: keg.id, product_slug: keg.slug, quantity: 10, price: 15000 },
        { product_id: box.id, product_slug: box.slug, quantity: 4, price: 15000 },
      ],
    }),
  ]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(balance(customerId)).toBe(10);
  expect(db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId).deliver_kegs).toBe(10);
});

test('đồng bộ tạo đơn: sản phẩm không có loại không bị coi là vỏ', async () => {
  const customerId = makeCustomer(0);
  const bare = makeProduct(null, 'Hàng chưa phân loại');
  const saleId = nextSaleId();

  const res = await push([
    saleChange({
      action: 'create',
      saleId,
      customerId,
      deliverKegs: 5,
      items: [{ product_id: bare.id, product_slug: bare.slug, quantity: 5, price: 15000 }],
    }),
  ]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(balance(customerId)).toBe(0);
  expect(db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId).deliver_kegs).toBe(0);
});

test('đồng bộ sửa đơn: đổi số bình thì tồn vỏ khách đổi theo, thùng vẫn không tính', async () => {
  const customerId = makeCustomer(0);
  const keg = makeProduct('keg', 'Bình sửa');
  const box = makeProduct('box', 'Thùng sửa');
  const saleId = nextSaleId();
  const item = (product, quantity) => ({
    product_id: product.id,
    product_slug: product.slug,
    quantity,
    price: 15000,
  });

  await push([
    saleChange({
      action: 'create',
      saleId,
      customerId,
      deliverKegs: 10,
      items: [item(keg, 10)],
    }),
  ]);
  expect(balance(customerId)).toBe(10);

  const res = await push([
    saleChange({
      action: 'update',
      saleId,
      customerId,
      deliverKegs: 10,
      items: [item(keg, 6), item(box, 4)],
    }),
  ]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(balance(customerId)).toBe(6);
  expect(db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId).deliver_kegs).toBe(6);
});

test('đồng bộ sửa đơn đổi khách: vỏ rời khách cũ sang khách mới', async () => {
  const oldCustomer = makeCustomer(0);
  const newCustomer = makeCustomer(0);
  const keg = makeProduct('keg', 'Bình đổi khách');
  const saleId = nextSaleId();
  const items = [{ product_id: keg.id, product_slug: keg.slug, quantity: 3, price: 15000 }];

  await push([
    saleChange({ action: 'create', saleId, customerId: oldCustomer, deliverKegs: 3, items }),
  ]);
  const res = await push([
    saleChange({ action: 'update', saleId, customerId: newCustomer, deliverKegs: 3, items }),
  ]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(balance(oldCustomer)).toBe(0);
  expect(balance(newCustomer)).toBe(3);
});

test('đồng bộ sửa đơn tính lại sản lượng khuyến mãi theo số bình mới', async () => {
  const customerId = makeCustomer(0);
  const keg = makeProduct('keg', 'Bình sản lượng');
  const saleId = nextSaleId();
  const item = (quantity) => [{ product_id: keg.id, product_slug: keg.slug, quantity, price: 15000 }];

  await push([saleChange({ action: 'create', saleId, customerId, deliverKegs: 10, items: item(10) })]);
  expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(customerId).monthly_purchased_liters)).toBe(10);

  const res = await push([saleChange({ action: 'update', saleId, customerId, deliverKegs: 4, items: item(4) })]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(Number(db.prepare('SELECT monthly_purchased_liters FROM customers WHERE id = ?').get(customerId).monthly_purchased_liters)).toBe(4);
});

test('đồng bộ xóa đơn đảo công nợ của đơn đó', async () => {
  const customerId = makeCustomer(0);
  const saleId = nextSaleId();
  db.prepare(
    `INSERT INTO sales (id, customer_id, date, total, profit, type, status, payment_status, deliver_kegs, return_kegs, created_at, updated_at)
     VALUES (?, ?, '2026-12-17', 150000, 0, 'sale', 'completed', 'unpaid', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run(saleId, customerId);
  const recorded = DebtOnCreateService.recordOrderDebtSafely({
    saleId,
    customerId,
    amount: 150000,
    actor: 'test',
    force: true,
  });
  expect(recorded.success).toBe(true);
  expect(debtOf(customerId)).toBe(150000);

  const res = await push([
    {
      sync_id: uniq('sync-del'),
      entity: 'sale',
      entity_id: saleId,
      action: 'delete',
      data: { id: saleId },
      client_updated_at: new Date(Date.now() + 120000).toISOString(),
    },
  ]);

  expect(res.status).toBe(200);
  expect(res.body.failed || []).toEqual([]);
  expect(debtOf(customerId)).toBe(0);
  expect(db.prepare('SELECT status FROM order_debts WHERE sale_id = ?').get(saleId).status).toBe('cancelled');
});

test('xóa đơn thì ô thất lạc không còn tính lần kiểm đếm của đơn đó', async () => {
  const customerId = makeCustomer(4);
  db.prepare('UPDATE customers SET name = ? WHERE id = ?').run('Khách test xóa thất lạc', customerId);
  const saleId = Number(
    db.prepare(
      `INSERT INTO sales (date, type, customer_id, driver_username, total, profit,
                          deliver_kegs, return_kegs, payment_status, delivery_status,
                          created_at, updated_at)
       VALUES (datetime('now'), 'sale', ?, 'test-driver', 0, 0, 0, 0, 'unpaid', 'PENDING',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(customerId).lastInsertRowid
  );
  const deliveryId = Number(
    db.prepare(
      `INSERT INTO delivery_records (sale_id, customer_id, driver_username, status,
                                     scheduled_date, expected_kegs, collected_kegs,
                                     created_at, updated_at)
       VALUES (?, ?, 'test-driver', 'DELIVERED', date('now'), 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(saleId, customerId).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO keg_reconciliations (
       delivery_id, sale_id, customer_id, driver_username,
       holding_before, delivered_kegs, returned_empty, full_in_stock,
       total_after, full_after, lost_kegs, status, client_token
     ) VALUES (?, ?, ?, 'test-driver', 4, 0, 0, 0, 4, 0, 4, 'LOST', ?)`
  ).run(deliveryId, saleId, customerId, 'gap-lost-' + saleId);

  const before = await request(app).get('/dashboard/data');
  const listedBefore = (before.body.kegState.lostCustomers || []).find(
    (row) => row.name === 'Khách test xóa thất lạc'
  );
  expect(listedBefore).toEqual({ name: 'Khách test xóa thất lạc', kegs: 4 });

  const { deleteSaleRestoringInventory } = require('../src/services/saleDelete');
  const deleted = deleteSaleRestoringInventory(saleId);
  expect(deleted.ok).toBe(true);

  const after = await request(app).get('/dashboard/data');
  const listedAfter = (after.body.kegState.lostCustomers || []).find(
    (row) => row.name === 'Khách test xóa thất lạc'
  );
  expect(listedAfter).toBeUndefined();
});
