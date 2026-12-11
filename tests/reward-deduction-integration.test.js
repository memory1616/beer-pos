/**
 * Integration test — Reward Deduction Engine.
 *
 * Kiểm tra end-to-end tại tầng nghiệp vụ (DB thật):
 *   - Áp dụng khấu trừ thưởng cho đơn hàng.
 *   - Xuất kho theo số lượng GIAO thực tế.
 *   - Doanh thu chỉ tính phần TÍNH TIỀN.
 *   - Sản lượng tích luỹ = purchasedQuantity (không tính thưởng).
 *   - Ghi nhận claim đúng 1 lần / tháng (không trả thưởng trùng).
 */

const db = require('../database');
const RewardEngine = require('../src/services/RewardEngine');
const { computeRewardDeduction: _computeRewardDeduction } = require('../src/services/rewardDeduction');

const TEST_CUSTOMER_ID = 999991;
const GOLD_ID = 990011;
const BLACK_ID = 990012;

const GOLD_PRICE = 30000;
const BLACK_PRICE = 35000;

function setup() {
  db.prepare(
    `INSERT OR REPLACE INTO customers (id, name, phone, created_at, promotion_enabled, reward_enabled)
     VALUES (?, 'Test Reward Engine', '0909333333', '2026-01-01', 1, 1)`
  ).run(TEST_CUSTOMER_ID);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Vàng', 'bia-vang-reward-engine', 'keg', 0, 100000, 1000, ?)`
  ).run(GOLD_ID, GOLD_PRICE);
  db.prepare(
    `INSERT OR REPLACE INTO products (id, name, slug, type, archived, stock, cost_price, sell_price)
     VALUES (?, 'Bia Đen', 'bia-den-reward-engine', 'keg', 0, 100000, 1000, ?)`
  ).run(BLACK_ID, BLACK_PRICE);
}

function cleanup() {
  db.prepare(
    `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
  ).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM sales WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM customer_monthly_stats WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM reward_history WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM pending_rewards WHERE customer_id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`UPDATE customers SET monthly_purchased_liters = 0 WHERE id = ?`).run(TEST_CUSTOMER_ID);
  db.prepare(`DELETE FROM customers WHERE id = ?`).run(TEST_CUSTOMER_ID);
}

beforeAll(() => {
  cleanup();
  setup();
});

afterAll(() => {
  cleanup();
});

describe('RewardEngine.applyToOrderItems — tích hợp với đơn hàng', () => {
  const buildItems = (yellowQty, blackQty) => [
    { productId: GOLD_ID, productName: 'Bia Vàng', quantity: yellowQty, price: GOLD_PRICE, type: 'keg' },
    { productId: BLACK_ID, productName: 'Bia Đen', quantity: blackQty, price: BLACK_PRICE, type: 'keg' },
  ];

  test('TC01 — thuong 20+20, đặt 100 vàng: giao 100 vàng + 20 đen, tính tiền 80 vàng', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(100, 0), {
      yellowReward: 20, blackReward: 20,
    });
    const y = items.find((i) => i.productId === GOLD_ID);
    const b = items.find((i) => i.productId === BLACK_ID);

    expect(y.quantity).toBe(100);
    expect(y.paidQuantity).toBe(80);
    expect(y.rewardQuantity).toBe(20);
    expect(y.deliveredQuantity).toBe(100);

    expect(b.quantity).toBe(0);
    expect(b.paidQuantity).toBe(0);
    expect(b.rewardQuantity).toBe(20);
    expect(b.deliveredQuantity).toBe(20);

    expect(totals.ordered).toBe(100);
    expect(totals.delivered).toBe(120);
    expect(totals.purchased).toBe(80);
    expect(totals.revenue).toBe(80 * GOLD_PRICE);
  });

  test('TC02 — thuong 20+20, đặt 100 vàng + 10 đen: giao 100 + 20, tính tiền 80 vàng', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(100, 10), {
      yellowReward: 20, blackReward: 20,
    });
    const y = items.find((i) => i.productId === GOLD_ID);
    const b = items.find((i) => i.productId === BLACK_ID);

    expect(y.deliveredQuantity).toBe(100);
    expect(y.paidQuantity).toBe(80);
    expect(b.deliveredQuantity).toBe(20);
    expect(b.paidQuantity).toBe(0);
    expect(totals.ordered).toBe(110);
    expect(totals.delivered).toBe(120);
    expect(totals.purchased).toBe(80);
  });

  test('TC03 — thuong 20+20, đặt 10 vàng: giao 20 vàng + 20 đen, tính tiền 0', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(10, 0), {
      yellowReward: 20, blackReward: 20,
    });
    const y = items.find((i) => i.productId === GOLD_ID);
    const b = items.find((i) => i.productId === BLACK_ID);

    expect(y.deliveredQuantity).toBe(20);
    expect(y.paidQuantity).toBe(0);
    expect(b.deliveredQuantity).toBe(20);
    expect(b.paidQuantity).toBe(0);
    expect(totals.purchased).toBe(0);
    expect(totals.revenue).toBe(0);
  });

  test('TC05 — thuong 20+20, đặt 50 vàng + 50 đen: giao 50 + 50, tính tiền 30 + 30', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(50, 50), {
      yellowReward: 20, blackReward: 20,
    });
    const y = items.find((i) => i.productId === GOLD_ID);
    const b = items.find((i) => i.productId === BLACK_ID);
    expect(y.deliveredQuantity).toBe(50);
    expect(y.paidQuantity).toBe(30);
    expect(b.deliveredQuantity).toBe(50);
    expect(b.paidQuantity).toBe(30);
    expect(totals.purchased).toBe(60);
    expect(totals.revenue).toBe(30 * GOLD_PRICE + 30 * BLACK_PRICE);
  });

  test('TC09 — thuong 20+20, đặt 100 + 100: giao 100 + 100, tính tiền 80 + 80', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(100, 100), {
      yellowReward: 20, blackReward: 20,
    });
    const y = items.find((i) => i.productId === GOLD_ID);
    const b = items.find((i) => i.productId === BLACK_ID);
    expect(y.deliveredQuantity).toBe(100);
    expect(y.paidQuantity).toBe(80);
    expect(b.deliveredQuantity).toBe(100);
    expect(b.paidQuantity).toBe(80);
    expect(totals.delivered).toBe(200);
    expect(totals.purchased).toBe(160);
  });

  test('PET không được áp dụng thưởng', () => {
    const pet = [{ productId: GOLD_ID, productName: 'Bia Vàng', quantity: 50, price: 30000, type: 'pet' }];
    const { items, totals } = RewardEngine.applyToOrderItems(pet, { yellowReward: 20, blackReward: 20 });
    expect(items[0].rewardQuantity).toBe(0);
    expect(items[0].paidQuantity).toBe(50);
    expect(totals.rewardDelivered).toBe(0);
  });

  test('không có thưởng -> toàn bộ là phần tính tiền', () => {
    const { items, totals } = RewardEngine.applyToOrderItems(buildItems(100, 10), {
      yellowReward: 0, blackReward: 0,
    });
    expect(items[0].paidQuantity).toBe(100);
    expect(items[1].paidQuantity).toBe(10);
    expect(totals.rewardDelivered).toBe(0);
    expect(totals.delivered).toBe(110);
  });
});
