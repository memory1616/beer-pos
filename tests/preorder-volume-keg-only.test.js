/**
 * Pre-order release (đẩy đơn đặt trước) — sản lượng khuyến mãi.
 *
 * BUG (2026-12-11, khách 39 "Heineken - Bến Cầu" trên production):
 *   `PreOrderService.addMonthlyVolume()` cộng sản lượng khuyến mãi khi đơn đặt
 *   trước được release, nhưng query CHỈ lọc `si.price > 0` và THIẾU điều kiện
 *   `p.type = 'keg'`. Đơn đặt trước chỉ có BIA CHAI NHỰA (pet) vẫn bị cộng vào
 *   sản lượng tháng → stats tháng 11 ghi 550L thay vì đúng 200L (thừa 350L =
 *   400L pet − 50L keg), kéo theo báo cáo trả 40L thưởng dù khách chỉ mua 200L.
 *
 * Quy tắc: chỉ bia bình (keg) mới tính sản lượng khuyến mãi. Pet/chai/box không.
 */

process.env.NODE_ENV = 'test';

const db = require('../database');
const { PromotionService: _PromotionService } = require('../src/services');
const PreOrderService = require('../src/services/PreOrderService');

jest.setTimeout(30000);

const CUSTOMER_ID = 999992;
const KEG_ID = 990032;
const PET_ID = 990033;
const KEG_PRICE = 21000;
const PET_PRICE = 13000;

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'PreOrder Volume Test', '0909666666', '2026-01-01', 1, 1)`
  ).run(CUSTOMER_ID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-preorder-vol', 'keg', 0, 100000, 1000, ?)`
  ).run(KEG_ID, KEG_PRICE);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Pet Test', 'bia-pet-preorder-vol', 'pet', 0, 100000, 1000, ?)`
  ).run(PET_ID, PET_PRICE);
}

function cleanup() {
  db.prepare(
    `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
  ).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(CUSTOMER_ID);
  db.prepare(`UPDATE customers SET monthly_purchased_liters = 0 WHERE id = ?`).run(CUSTOMER_ID);
}

/** Tạo 1 đơn đặt trước đã SCHEDULED + items cho trước. */
function createPreOrder(date, items) {
  const saleId = db
    .prepare(
      `INSERT INTO sales (customer_id, date, sale_time, total, profit, type, archived, preorder_status, preorder_date)
       VALUES (?, ?, '00:00:00', 0, 0, 'sale', 0, 'SCHEDULED', ?)`
    )
    .run(CUSTOMER_ID, date, date).lastInsertRowid;
  for (const it of items) {
    db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, paid_quantity, delivered_quantity)
       VALUES (?, ?, 'x', ?, ?, 1000, 0, ?, ?)`
    ).run(saleId, it.productId, it.qty, it.price, it.qty, it.qty);
  }
  return saleId;
}

beforeAll(() => {
  cleanup();
  setup();
});

afterAll(() => {
  cleanup();
});

beforeEach(() => {
  cleanup();
  setup();
});

describe('Release đơn đặt trước → sản lượng khuyến mãi', () => {
  test('đơn đặt trước CHỈ có bia chai nhựa (pet) KHÔNG được cộng sản lượng', async () => {
    const date = db.getVietnamDateStr();
    const saleId = createPreOrder(date, [{ productId: PET_ID, qty: 400, price: PET_PRICE }]);

    const res = await PreOrderService.releaseNow(saleId);
    expect(res.success).toBe(true);

    const stats = db
      .prepare(
        `SELECT purchased_liters, purchased_yellow_liters FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?`
      )
      .get(CUSTOMER_ID, Number(date.slice(0, 4)), Number(date.slice(5, 7)));

    // Pet không tính sản lượng → không có dòng stats (hoặc 0L).
    expect(Number(stats ? stats.purchased_liters : 0)).toBe(0);
  });

  test('đơn đặt trước có bia thùng (keg) vẫn được cộng đúng số lít thùng', async () => {
    const date = db.getVietnamDateStr();
    const saleId = createPreOrder(date, [
      { productId: KEG_ID, qty: 50, price: KEG_PRICE },
      { productId: PET_ID, qty: 400, price: PET_PRICE },
    ]);

    const res = await PreOrderService.releaseNow(saleId);
    expect(res.success).toBe(true);

    const stats = db
      .prepare(
        `SELECT purchased_liters FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?`
      )
      .get(CUSTOMER_ID, Number(date.slice(0, 4)), Number(date.slice(5, 7)));

    expect(Number(stats ? stats.purchased_liters : 0)).toBe(50);
  });
});
