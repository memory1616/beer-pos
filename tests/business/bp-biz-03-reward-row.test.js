/**
 * BP-BIZ-03 — dong BIA THUONG RIENG (khach khong dat loai bia do) bi BO SOT
 * -----------------------------------------------------------------------------
 * `computeOrderRewardPlan` them MOT DONG RIENG (`isRewardRow: true`) khi khach
 * co quyen loi thuong mot loai bia ma khach KHONG dat loai do.
 *
 * Vong loop cu ghep theo `saleItems.forEach` (chi N dong goc) va `planIdx`
 * chi tang khi gap dong KHONG phai thuong → dong thuong rieng khong bao gio
 * duoc ghep. Bug: `rewardExtraItems` duoc push nhung vong loop dung N lan →
 * chi dong goc duoc gan, dong thuong rieng mat.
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
  app.use('/api/sales', require('../../routes/api/sales'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

let seq = 0;
function createProduct({ name, type = 'keg', stock = 500, price = 10000 } = {}) {
  seq += 1;
  const slug = `${name.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}_${seq}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(name, slug, type, stock, price, price / 2);
  return { id: Number(info.lastInsertRowid), slug, name, stock, price };
}

describe('BP-BIZ-03 — dong bia thuong rieng khong bi bo sot', () => {
  test('khach dat BIA VANG, co quyen loi thuong BIA DEN → don co dong bia den price=0', async () => {
    const gold = createProduct({ name: 'Bia Vàng Inox' });
    const black = createProduct({ name: 'Bia Đen Inox' });

    // San pham thuong phai la san pham BIA DEN cua test (khong phai san pham
    // co san trong DB seed) → mock `_findRewardProduct` cho deterministic.
    jest.spyOn(
      require('../../src/services/index').PromotionService,
      '_findRewardProduct'
    ).mockImplementation((type) => (type === 'black' ? black : gold));

    const cust = db.prepare(
      `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
    ).run('KH Thuong', `0900${Date.now()}`, 'Test');
    const custId = Number(cust.lastInsertRowid);

    // Mock quyen loi thuong: 10 lit BIA DEN, khach KHONG dat bia den
    jest.spyOn(
      require('../../src/services/RewardEngine'),
      'resolveEntitlements'
    ).mockReturnValue({
      eligible: true, yellowReward: 0, blackReward: 10, totalReward: 10,
      tier: 'TEST', month: 11, year: 2026,
    });

    // San pham thuong phai la san pham BIA DEN cua test (khong phai san pham
    // co sẵn trong DB seed) → mock `_findRewardProduct` cho deterministic.

    const res = await request(app).post('/api/sales').send({
      customerId: custId,
      items: [{ productId: gold.id, quantity: 5, price: gold.price }],
    });

    expect(res.status).toBe(200);
    const saleId = res.body.sale?.id ?? res.body.id;

    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(2);

    const rewardRow = rows.find(r => r.product_id === black.id);
    expect(rewardRow).toBeDefined();
    expect(Number(rewardRow.price)).toBe(0);
    expect(Number(rewardRow.paid_quantity)).toBe(0);
    expect(Number(rewardRow.reward_quantity)).toBe(10);
    expect(Number(rewardRow.delivered_quantity)).toBe(10);
    expect(rewardRow.reward_source).toBe('MONTHLY_BONUS');

    // deliver_kegs phai gom ca phan thuong
    const sale = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId);
    expect(Number(sale.deliver_kegs)).toBe(15);

    // Ton kho bia den phai bi tru 10
    const blackAfter = db.prepare('SELECT stock FROM products WHERE id = ?').get(black.id);
    expect(Number(blackAfter.stock)).toBe(490);
  });
});
