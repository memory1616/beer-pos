/**
 * B6.1-A — Offline sync sale integrity.
 * Ma trận: audit/B6_1_SYNC_TEST_MATRIX.md (11 kịch bản).
 *
 * Mục tiêu: không partial write, không ghi trùng khi retry, không mất queue.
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

let seq = 0;
function createCustomer() {
  seq += 1;
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH B6.1', `0903${String(seq).padStart(6, '0')}`, 'Test');
  return Number(info.lastInsertRowid);
}

function createProduct({ stock = 100, price = 20000 } = {}) {
  seq += 1;
  const slug = `b61_p_${Date.now()}_${seq}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, 'keg', ?, ?, ?, datetime('now'))`
  ).run(`Bia B6.1 ${seq}`, slug, stock, price, Math.floor(price / 2));
  return { id: Number(info.lastInsertRowid), slug, price };
}

function uniqueSyncId() {
  return `b61-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function chat(overrides = {}) {
  return {
    sync_id: uniqueSyncId(),
    entity: 'sale',
    entity_id: null,
    action: 'create',
    data: {},
    client_updated_at: new Date().toISOString(),
    ...overrides,
  };
}

async function push(changes) {
  return request(app).post('/api/sync/push').send({ changes });
}

function countSaleItems(saleId) {
  return db.prepare('SELECT COUNT(*) AS c FROM sale_items WHERE sale_id = ?').get(saleId).c;
}

describe('B6.1-A sale sync integrity', () => {
  test('1. đơn hợp lệ nhiều dòng hàng', async () => {
    const c = createCustomer();
    const p1 = createProduct();
    const p2 = createProduct();
    const saleId = 8_100_001;
    const res = await push([chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 600000, profit: 200000,
        items: [
          { product_id: p1.id, product_slug: p1.slug, quantity: 10, price: p1.price, cost_price: 10000, profit: 100000 },
          { product_id: p2.id, product_slug: p2.slug, quantity: 10, price: p2.price, cost_price: 10000, profit: 100000 },
        ],
      },
    })]);

    expect(res.body.failed).toHaveLength(0);
    expect(res.body.applied).toHaveLength(1);
    expect(countSaleItems(saleId)).toBe(2);
  });

  test('2. đơn có dòng thưởng (reward) — trong phạm vi B6.1-A', async () => {
    // ⚠️ B6.1-A KHÔNG xử lý trường thưởng (reward processing bị loại trừ).
    // Test này xác nhận: payload thưởng không làm hỏng sync và dòng hàng vẫn
    // được lưu. Việc lưu `reward_quantity/reward_source` thuộc batch sau.
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_002;
    const res = await push([chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 0, profit: 0,
        items: [{ product_id: p.id, product_slug: p.slug, quantity: 10, price: 0, cost_price: 10000, profit: 0, reward_quantity: 10 }],
      },
    })]);
    expect(res.body.applied).toHaveLength(1);
    expect(countSaleItems(saleId)).toBe(1);
    const row = db.prepare('SELECT quantity FROM sale_items WHERE sale_id = ?').get(saleId);
    expect(Number(row.quantity)).toBe(10);
    // known gap (batch thưởng sau): reward_quantity hiện = 0
    const rewardRow = db.prepare('SELECT reward_quantity FROM sale_items WHERE sale_id = ?').get(saleId);
    expect(Number(rewardRow.reward_quantity)).toBe(0);
  });

  test('3. đơn có sản phẩm trả lại', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_003;
    const res = await push([chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 100000, profit: 40000,
        return_kegs: 5,
        items: [{ product_id: p.id, product_slug: p.slug, quantity: 10, price: p.price, cost_price: 10000, profit: 40000 }],
      },
    })]);
    expect(res.body.applied).toHaveLength(1);
    const sale = db.prepare('SELECT return_kegs FROM sales WHERE id = ?').get(saleId);
    expect(Number(sale.return_kegs)).toBe(5);
    expect(countSaleItems(saleId)).toBe(1);
  });

  test('4. product_id không tồn tại → failed, KHÔNG tạo sale', async () => {
    const c = createCustomer();
    const saleId = 8_100_004;
    const res = await push([chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 100000, profit: 40000,
        items: [{ product_id: 999999999, quantity: 1, price: 1000 }],
      },
    })]);
    expect(res.body.applied).toHaveLength(0);
    expect(res.body.failed).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
    expect(countSaleItems(saleId)).toBe(0);
  });

  test('5. thiếu items (client cũ) → vẫn xử lý nhưng có cảnh báo, không crash', async () => {
    const c = createCustomer();
    const saleId = 8_100_005;
    const res = await push([chat({
      entity_id: saleId,
      data: { id: saleId, customer_id: c, date: '2026-12-12', total: 50000, profit: 10000 },
    })]);
    // Backward compatible: không chặn cứng khi chưa bật SYNC_STRICT_SALE_ITEMS.
    expect(res.body.applied).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeDefined();
  });

  test('6. items rỗng → failed, KHÔNG tạo sale', async () => {
    const c = createCustomer();
    const saleId = 8_100_006;
    const res = await push([chat({
      entity_id: saleId,
      data: { id: saleId, customer_id: c, date: '2026-12-12', total: 1, profit: 0, items: [] },
    })]);
    expect(res.body.applied).toHaveLength(0);
    expect(res.body.failed).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
  });

  test('7. lỗi DB khi chèn item → rollback toàn bộ (không sale mồ côi)', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_007;
    // Dòng thứ 2 có quantity NULL → NOT NULL constraint lỗi giữa transaction.
    const res = await push([chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 100, profit: 0,
        items: [
          { product_id: p.id, product_slug: p.slug, quantity: 1, price: 1000 },
          { product_id: p.id, product_slug: p.slug, quantity: null, price: 1000 },
        ],
      },
    })]);
    expect(res.body.failed).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
    expect(countSaleItems(saleId)).toBe(0);
  });

  test('8. gửi trùng sync request → lần 2 là duplicate, không ghi thêm', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_008;
    const change = chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 20000, profit: 5000,
        items: [{ product_id: p.id, product_slug: p.slug, quantity: 1, price: 20000 }],
      },
    });
    const r1 = await push([change]);
    const r2 = await push([change]);
    expect(r1.body.applied).toHaveLength(1);
    expect(r2.body.duplicates).toHaveLength(1);
    expect(r2.body.applied).toHaveLength(0);
    expect(countSaleItems(saleId)).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales WHERE id = ?').get(saleId).c).toBe(1);
  });

  test('9. retry sau timeout (không nhận ack) → không tạo đơn thứ 2', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_009;
    const change = chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 30000, profit: 9000,
        items: [{ product_id: p.id, product_slug: p.slug, quantity: 2, price: 15000 }],
      },
    });
    await push([change]);          // lần 1 (client mất ack)
    await push([change]);          // lần 2 retry
    await push([change]);          // lần 3
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales WHERE id = ?').get(saleId).c).toBe(1);
    expect(countSaleItems(saleId)).toBe(1);
  });

  test('10. đồng bộ song song cùng sync_id → chỉ ghi 1 lần', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_010;
    const change = chat({
      entity_id: saleId,
      data: {
        id: saleId, customer_id: c, date: '2026-12-12', total: 40000, profit: 10000,
        items: [{ product_id: p.id, product_slug: p.slug, quantity: 2, price: 20000 }],
      },
    });
    const [a, b] = await Promise.all([push([change]), push([change])]);
    const applied = a.body.applied.length + b.body.applied.length;
    expect(applied).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM sales WHERE id = ?').get(saleId).c).toBe(1);
    expect(countSaleItems(saleId)).toBe(1);
  });

  test('11. đối soát offline ↔ online: total/profit/số item khớp sau push', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = 8_100_011;
    const items = [
      { product_id: p.id, product_slug: p.slug, quantity: 3, price: 20000, cost_price: 10000, profit: 30000 },
      { product_id: p.id, product_slug: p.slug, quantity: 2, price: 20000, cost_price: 10000, profit: 20000 },
    ];
    const total = items.reduce((s, i) => s + i.price * i.quantity, 0);
    const profit = items.reduce((s, i) => s + i.profit, 0);

    await push([chat({
      entity_id: saleId,
      data: { id: saleId, customer_id: c, date: '2026-12-12', total, profit, items },
    })]);

    const sale = db.prepare('SELECT total, profit FROM sales WHERE id = ?').get(saleId);
    expect(Number(sale.total)).toBe(total);
    expect(Number(sale.profit)).toBe(profit);
    expect(countSaleItems(saleId)).toBe(2);
    const serverItemsSum = db.prepare('SELECT SUM(quantity) AS q FROM sale_items WHERE sale_id = ?').get(saleId).q;
    expect(Number(serverItemsSum)).toBe(5);
  });
});
