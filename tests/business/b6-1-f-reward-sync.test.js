/**
 * B6.1-F — Reward & paid quantity khi đồng bộ đơn offline.
 *
 * Ma trận: audit/B6_1_F_REWARD_QUANTITY_REPORT.md (§8).
 * Server là SSOT: `normalizeSaleRewards` dùng lại `RewardEngine`.
 *
 * Các test thưởng mock `RewardEngine.resolveEntitlements` để deterministic
 * (cùng cách tests/business/bp-biz-03-reward-row.test.js).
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
function createCustomer({ promotionEnabled = 1 } = {}) {
  seq += 1;
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, promotion_enabled, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`
  ).run('KH B6.1-F', `0905${String(seq).padStart(6, '0')}`, 'Test', promotionEnabled);
  return Number(info.lastInsertRowid);
}
function createProduct({ name = null, stock = 500, price = 20000 } = {}) {
  seq += 1;
  const pname = name || `Bia F ${seq}`;
  const slug = `b61f_${Date.now()}_${seq}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, 'keg', ?, ?, ?, datetime('now'))`
  ).run(pname, slug, stock, price, Math.floor(price / 2));
  return { id: Number(info.lastInsertRowid), slug, name: pname, price };
}
function uniqueSyncId() { return `b61f-${Date.now()}-${Math.floor(Math.random() * 1e9)}`; }
let saleSeq = 8_300_000;
function nextSaleId() { saleSeq += 1; return saleSeq; }

function push(changes) { return request(app).post('/api/sync/push').send({ changes }); }

function saleChange({ saleId, customerId, items, date = '2026-12-12', total = 0, profit = 0 }) {
  return {
    sync_id: uniqueSyncId(), entity: 'sale', entity_id: saleId, action: 'create',
    data: { id: saleId, customer_id: customerId, date, total, profit, items },
    client_updated_at: new Date().toISOString(),
  };
}
function itemsOf(saleId) {
  return db.prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id').all(saleId);
}
function monthlyStats(customerId, year, month) {
  return db.prepare('SELECT * FROM customer_monthly_stats WHERE customer_id = ? AND year = ? AND month = ?')
    .get(customerId, year, month);
}

function mockEntitlements(ent) {
  jest.spyOn(require('../../src/services/RewardEngine'), 'resolveEntitlements')
    .mockReturnValue({ eligible: true, tier: 'TEST', month: 11, year: 2026, ...ent });
}

describe('B6.1-F reward/paid quantity qua sync', () => {
  test('1. đơn offline thường → paid = delivered = quantity, không thưởng', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = nextSaleId();
    const res = await push([saleChange({
      saleId, customerId: c, total: 40000, profit: 20000,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 2, price: 20000, cost_price: 10000, profit: 20000 }],
    })]);
    expect(res.body.applied).toHaveLength(1);
    const [row] = itemsOf(saleId);
    expect(Number(row.paid_quantity)).toBe(2);
    expect(Number(row.reward_quantity)).toBe(0);
    expect(Number(row.delivered_quantity)).toBe(2);
    expect(row.reward_source).toBeNull();
    // sản lượng tháng được cộng
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(2);
  });

  test('2+3. thưởng bia vàng → dòng có reward_quantity, reward_source, paid giảm', async () => {
    const gold = createProduct({ name: 'Bia Vàng Inox' });
    const c = createCustomer();
    mockEntitlements({ yellowReward: 5, blackReward: 0, totalReward: 5 });
    const saleId = nextSaleId();
    const res = await push([saleChange({
      saleId, customerId: c, total: 999999, profit: 999999,
      items: [{ product_id: gold.id, product_slug: gold.slug, quantity: 10, price: 20000, cost_price: 10000 }],
    })]);
    expect(res.body.applied).toHaveLength(1);
    const [row] = itemsOf(saleId);
    expect(Number(row.reward_quantity)).toBe(5);
    expect(Number(row.paid_quantity)).toBe(5);
    expect(Number(row.delivered_quantity)).toBe(10);
    expect(row.reward_source).toBe('MONTHLY_BONUS');
    expect(Number(row.reward_month)).toBe(11);
    expect(Number(row.reward_year)).toBe(2026);
    // server-authoritative total (không tin 999999 của client)
    const sale = db.prepare('SELECT total FROM sales WHERE id = ?').get(saleId);
    expect(Number(sale.total)).toBe(5 * 20000);
    // sản lượng tháng = phần TÍNH TIỀN
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(5);
  });

  test('4+5. thưởng hỗn hợp vàng + đen → tách theo loại bia', async () => {
    const gold = createProduct({ name: 'Bia Vàng Inox' });
    const black = createProduct({ name: 'Bia Đen Inox' });
    const c = createCustomer();
    mockEntitlements({ yellowReward: 2, blackReward: 3, totalReward: 5 });
    const saleId = nextSaleId();
    await push([saleChange({
      saleId, customerId: c,
      items: [
        { product_id: gold.id, product_slug: gold.slug, quantity: 10, price: 20000 },
        { product_id: black.id, product_slug: black.slug, quantity: 10, price: 25000 },
      ],
    })]);
    const rows = itemsOf(saleId);
    const g = rows.find(r => r.product_id === gold.id);
    const b = rows.find(r => r.product_id === black.id);
    expect(Number(g.reward_quantity)).toBe(2);
    expect(Number(g.paid_quantity)).toBe(8);
    expect(Number(b.reward_quantity)).toBe(3);
    expect(Number(b.paid_quantity)).toBe(7);
    const stats = monthlyStats(c, 2026, 12);
    expect(Number(stats.purchased_yellow_liters)).toBe(8);
    expect(Number(stats.purchased_black_liters)).toBe(7);
    expect(Number(stats.purchased_liters)).toBe(15);
  });

  test('6+7. mốc 300L/500L: sản lượng sync được cộng vào tháng', async () => {
    const c = createCustomer();
    const p = createProduct();
    // Đơn 1: 200L → tháng 12
    const s1 = nextSaleId();
    await push([saleChange({
      saleId: s1, customerId: c,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 200, price: 20000 }],
    })]);
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(200);
    // Đơn 2: +150L → 350L (vượt mốc 300L)
    const s2 = nextSaleId();
    await push([saleChange({
      saleId: s2, customerId: c,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 150, price: 20000 }],
    })]);
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(350);
  });

  test('8. đơn rơi qua biên tháng → cộng vào đúng tháng của ngày nghiệp vụ', async () => {
    const c = createCustomer();
    const p = createProduct();
    const s1 = nextSaleId();
    await push([saleChange({
      saleId: s1, customerId: c, date: '2026-12-31',
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 10, price: 20000 }],
    })]);
    const s2 = nextSaleId();
    await push([saleChange({
      saleId: s2, customerId: c, date: '2027-01-01',
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 7, price: 20000 }],
    })]);
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(10);
    expect(Number(monthlyStats(c, 2027, 1).purchased_liters)).toBe(7);
  });

  test('9+10. gửi trùng / retry → sản lượng tháng chỉ cộng MỘT lần', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = nextSaleId();
    const change = saleChange({
      saleId, customerId: c,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 5, price: 20000 }],
    });
    const r1 = await push([change]);
    const r2 = await push([change]);
    const r3 = await push([change]);
    expect(r1.body.applied).toHaveLength(1);
    expect(r2.body.duplicates).toHaveLength(1);
    expect(r3.body.duplicates).toHaveLength(1);
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(5);
    expect(itemsOf(saleId)).toHaveLength(1);
  });

  test('11. payload thưởng sai (unknown product) → failed, không tạo sale', async () => {
    const c = createCustomer();
    const saleId = nextSaleId();
    const res = await push([saleChange({
      saleId, customerId: c,
      items: [{ product_id: 999999999, quantity: 1, price: 1000, reward_quantity: 5 }],
    })]);
    expect(res.body.failed).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
  });

  test('12. rollback: dòng lỗi giữa chừng → không sale, không cộng sản lượng', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = nextSaleId();
    const res = await push([saleChange({
      saleId, customerId: c,
      items: [
        { product_id: p.id, product_slug: p.slug, quantity: 3, price: 20000 },
        { product_id: p.id, product_slug: p.slug, quantity: null, price: 20000 },
      ],
    })]);
    expect(res.body.failed).toHaveLength(1);
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeUndefined();
    expect(monthlyStats(c, 2026, 12)).toBeUndefined();
  });

  test('13. monthly_stats cập nhật đúng một lần (không nhân đôi khi update)', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = nextSaleId();
    await push([saleChange({
      saleId, customerId: c,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 4, price: 20000 }],
    })]);
    // Gửi update cùng đơn (entity_id đã tồn tại) với sync_id mới
    const upd = await push([{
      sync_id: uniqueSyncId(), entity: 'sale', entity_id: saleId, action: 'update',
      data: { id: saleId, customer_id: c, date: '2026-12-12', items: [{ product_id: p.id, product_slug: p.slug, quantity: 4, price: 20000 }] },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(upd.body.applied).toHaveLength(1);
    expect(Number(monthlyStats(c, 2026, 12).purchased_liters)).toBe(4);
  });

  test('14. khách tắt khuyến mãi → không cộng sản lượng tháng', async () => {
    const c = createCustomer({ promotionEnabled: 0 });
    const p = createProduct();
    const saleId = nextSaleId();
    await push([saleChange({
      saleId, customerId: c,
      items: [{ product_id: p.id, product_slug: p.slug, quantity: 6, price: 20000 }],
    })]);
    expect(monthlyStats(c, 2026, 12)).toBeUndefined();
    // sale vẫn được tạo
    expect(db.prepare('SELECT id FROM sales WHERE id = ?').get(saleId)).toBeDefined();
  });

  test('15. báo cáo tách paid và promotional: PAID_QUANTITY_SQL đúng cho dòng thưởng', async () => {
    const { PAID_QUANTITY_SQL } = require('../../src/services/rewardDeduction');
    const c = createCustomer();
    const gold = createProduct({ name: 'Bia Vàng Inox' });
    mockEntitlements({ yellowReward: 5, blackReward: 0, totalReward: 5 });
    const saleId = nextSaleId();
    await push([saleChange({
      saleId, customerId: c,
      items: [{ product_id: gold.id, product_slug: gold.slug, quantity: 10, price: 20000 }],
    })]);
    const paid = db.prepare(`SELECT ${PAID_QUANTITY_SQL} AS q FROM sale_items si WHERE si.sale_id = ?`).get(saleId);
    expect(Number(paid.q)).toBe(5); // không phải 0, không phải 10
  });

  test('16. hóa đơn hiển thị đúng promotional quantities (API /api/sales/:id)', async () => {
    const gold = createProduct({ name: 'Bia Vàng Inox' });
    const c = createCustomer();
    mockEntitlements({ yellowReward: 5, blackReward: 0, totalReward: 5 });
    const saleId = nextSaleId();
    await push([saleChange({
      saleId, customerId: c,
      items: [{ product_id: gold.id, product_slug: gold.slug, quantity: 10, price: 20000 }],
    })]);
    const appSales = express();
    appSales.use(express.json());
    appSales.use((req, _res, next) => { req.user = { id: 1, username: 'admin', role: 'ADMIN' }; next(); });
    appSales.use('/api/sales', require('../../routes/api/sales'));
    const res = await request(appSales).get(`/api/sales/${saleId}`);
    expect(res.status).toBe(200);
    const item = (res.body.items || res.body.sale?.items || []).find(i => Number(i.product_id) === gold.id);
    expect(item).toBeDefined();
    expect(Number(item.reward_quantity)).toBe(5);
    expect(Number(item.paid_quantity)).toBe(5);
  });

  test('17. đơn gửi entity_id = null nhưng có data.id → vẫn ghi sale_items đúng sale', async () => {
    const c = createCustomer();
    const p = createProduct();
    const saleId = nextSaleId();
    const res = await push([{
      sync_id: uniqueSyncId(), entity: 'sale', entity_id: null, action: 'create',
      data: { id: saleId, customer_id: c, date: '2026-12-12', total: 20000, items: [{ product_id: p.id, product_slug: p.slug, quantity: 1, price: 20000 }] },
      client_updated_at: new Date().toISOString(),
    }]);
    expect(res.body.applied).toHaveLength(1);
    expect(itemsOf(saleId)).toHaveLength(1);
  });
});
