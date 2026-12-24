/**
 * BÁO CÁO TRẢ THƯỞNG — PHẢI TÍNH CẢ THƯỞNG QUÁN MỚI ("10 TẶNG 1")
 * ─────────────────────────────────────────────────────────────────────────────
 * Vấn đề (2026-12-01): `/report/bonus-report` và `/report/bonus-detail`
 * loại trừ toàn bộ khách "quán mới" khỏi báo cáo:
 *   - `newShopMap` (đơn `promo_type='NEW_SHOP'`) → `return` bỏ qua khách
 *   - `reward_history WHERE reward_tier NOT LIKE 'NEW_SHOP%'` → không tính đã trả
 *
 * ⇒ Thưởng quán mới ("10 tặng 1" của tháng mở quán) biến mất khỏi báo cáo
 *   trả thưởng: không có trong "Cần trả", "Đã trả", "Còn phải trả" và không
 *   xuất hiện trong danh sách khách.
 *
 * Quy tắc nghiệp vụ (2026-11-22/23):
 *   - "Quán mới" = tháng có `created_at` HOẶC có đơn `promo_type='NEW_SHOP'`
 *   - Lít thưởng = floor((vàng + đen) / newShopGoldBuy) * newShopGoldFree
 *     (SSOT: `PromotionService.calculateNewShopMonthlyReward()`)
 *   - Tháng mở quán KHÔNG nhận thưởng doanh số (loại trừ chéo 2 nguồn)
 *   - Đã trả = có `reward_history` cho kỳ "tháng M/Y"
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(20000);

let adminApp;

const NOW = new Date();
const YEAR = NOW.getFullYear();
const MONTH = NOW.getMonth() + 1; // tháng hiện tại (1-12)

// Kỳ thưởng của báo cáo tháng M = tháng M-1 (báo cáo tháng 12/2026 → thưởng 11/2026)
const REWARD_MONTH = MONTH === 1 ? 12 : MONTH - 1;
const REWARD_YEAR = MONTH === 1 ? YEAR - 1 : YEAR;

const monthStr = String(REWARD_MONTH).padStart(2, '0');
const yearStr = String(REWARD_YEAR);

let goldProductId;
let customerId;

/** Tạo khách "quán mới" (created_at trong tháng mở quán = kỳ thưởng). */
function createNewShopCustomer(name) {
  const r = db
    .prepare(
      "INSERT INTO customers (name, phone, created_at, promotion_enabled, new_shop_enabled, reward_enabled, archived) " +
        "VALUES (?, '0900000999', ?, 1, 1, 1, 0)"
    )
    .run(name, `${yearStr}-${monthStr}-10 09:00:00`);
  return r.lastInsertRowid;
}

/** Tạo đơn mua N lít bia vàng trong tháng mở quán (price > 0 = mua thật). */
function makePurchase(customerId, quantity, dateStr) {
  const date = dateStr || `${yearStr}-${monthStr}-15`;
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted) " +
        "VALUES (?, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0)"
    )
    .run(customerId, quantity * 10000, 0, date, date);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price) VALUES (?, ?, ?, 10000, 5000)'
  ).run(saleId, goldProductId, quantity);
  return saleId;
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/report', require('../routes/reportData'));

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_ns_bonus_sku', 'Bia Vàng Test NS', 10000, 5000, 10000, 'keg', 0)"
    )
    .run();
  goldProductId = prod.lastInsertRowid;

  // Bảo đảm cấu hình KM quán mới bật với tỉ lệ 10 mua → 1 tặng
  db.prepare(
    "UPDATE promotion_settings SET new_shop_enabled = 1, new_shop_gold_buy = 10, new_shop_gold_free = 1 WHERE id = 1"
  ).run();
});

afterEach(() => {
  db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(customerId);
  db.prepare('DELETE FROM sales WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM reward_history WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(goldProductId);
  } catch (_) {
    /* best-effort */
  }
});

describe('GET /report/bonus-report — có tính thưởng quán mới', () => {
  test('khách quán mới mua 35L → newShopNeedToPay = 3L (floor(35/10)*1)', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI TEST');
    makePurchase(customerId, 35);

    const res = await request(adminApp).get(`/report/bonus-report?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);

    expect(res.body.newShopCustomers).toBe(1);
    expect(res.body.newShopNeedToPay).toBe(3);
    expect(res.body.newShopAlreadyPaid).toBe(0);
    expect(res.body.newShopRemaining).toBe(3);
  });

  test('tổng hợp cộng thưởng quán mới vào tổng chung', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI TỔNG HỢP');
    makePurchase(customerId, 25); // → 2L

    const res = await request(adminApp).get(`/report/bonus-report?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    expect(res.body.totalNeedToPay).toBe(res.body.needToPay + res.body.newShopNeedToPay);
    expect(res.body.totalAlreadyPaid).toBe(res.body.alreadyPaid + res.body.newShopAlreadyPaid);
    expect(res.body.totalRemaining).toBe(res.body.remaining + res.body.newShopRemaining);
    // Breakdown vàng/đen của tổng phải khớp tổng 2 nguồn (để 3 số lớn đầu trang hiển thị đúng)
    expect(res.body.totalNeedToPayYellow).toBe(res.body.needToPayYellow + res.body.newShopNeedToPayYellow);
    expect(res.body.totalNeedToPayBlack).toBe(res.body.needToPayBlack + res.body.newShopNeedToPayBlack);
    expect(res.body.totalAlreadyPaidYellow).toBe(res.body.alreadyPaidYellow + res.body.newShopAlreadyPaidYellow);
    expect(res.body.totalAlreadyPaidBlack).toBe(res.body.alreadyPaidBlack + res.body.newShopAlreadyPaidBlack);
    expect(res.body.totalRemainingYellow).toBe(res.body.remainingYellow + res.body.newShopRemainingYellow);
    expect(res.body.totalRemainingBlack).toBe(res.body.remainingBlack + res.body.newShopRemainingBlack);
  });

  test('khách quán mới KHÔNG bị tính thưởng doanh số (loại trừ chéo 2 nguồn)', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI KHÔNG TRÙNG');
    makePurchase(customerId, 300); // đủ mốc 300L thưởng doanh số, nhưng là quán mới

    const res = await request(adminApp).get(`/report/bonus-report?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    // 300L → thưởng doanh số 20L KHÔNG được tính (vì là tháng mở quán)
    // 300L → thưởng quán mới floor(300/10)*1 = 30L
    expect(res.body.newShopNeedToPay).toBe(30);
  });

  test('đã trả thưởng quán mới → newShopAlreadyPaid > 0, remaining giảm', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI ĐÃ TRẢ');
    makePurchase(customerId, 35); // → 3L

    db.prepare(
      "INSERT INTO reward_history (customer_id, reward_tier, reward_liters, reward_yellow_liters, reward_black_liters, note) " +
        "VALUES (?, 'NEW_SHOP_3L', 3, 3, 0, ?)"
    ).run(customerId, `Trả Thưởng quán mới tháng ${REWARD_MONTH}/${REWARD_YEAR} - tự động qua hóa đơn đầu tiên`);

    const res = await request(adminApp).get(`/report/bonus-report?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    expect(res.body.newShopAlreadyPaid).toBe(3);
    expect(res.body.newShopRemaining).toBe(0);
    expect(res.body.newShopNeedToPay).toBe(0); // đã trả → không cần trả
  });
});

describe('GET /report/bonus-detail — khách quán mới xuất hiện trong danh sách', () => {
  test('khách quán mới có mặt trong customers_eligible với mode NEW_SHOP', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI DANH SÁCH');
    makePurchase(customerId, 35);

    const res = await request(adminApp).get(`/report/bonus-detail?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);

    const found = res.body.customers_eligible.find((c) => c.customer_id === customerId);
    expect(found).toBeTruthy();
    expect(found.mode).toBe('NEW_SHOP');
    expect(found.is_new_shop).toBe(true);
    expect(found.reward_liters).toBe(3);
    expect(found.claimed).toBe(false);
    expect(res.body.customers_unclaimed.find((c) => c.customer_id === customerId)).toBeTruthy();
  });

  test('summary có số liệu riêng cho quán mới', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI SUMMARY');
    makePurchase(customerId, 45); // → 4L

    const res = await request(adminApp).get(`/report/bonus-detail?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    expect(res.body.summary.new_shop_eligible).toBe(1);
    expect(res.body.summary.new_shop_unclaimed).toBe(1);
    expect(res.body.summary.new_shop_reward_needed).toBe(4);
  });

  test('khách quán mới đã trả → nằm trong customers_claimed', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI ĐÃ TRẢ LIST');
    makePurchase(customerId, 35);

    db.prepare(
      "INSERT INTO reward_history (customer_id, reward_tier, reward_liters, reward_yellow_liters, reward_black_liters, note) " +
        "VALUES (?, 'NEW_SHOP_3L', 3, 3, 0, ?)"
    ).run(customerId, `Trả Thưởng quán mới tháng ${REWARD_MONTH}/${REWARD_YEAR} - tự động qua hóa đơn đầu tiên`);

    const res = await request(adminApp).get(`/report/bonus-detail?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    const claimed = res.body.customers_claimed.find((c) => c.customer_id === customerId);
    expect(claimed).toBeTruthy();
    expect(claimed.claimed).toBe(true);
    expect(claimed.claimed_liters).toBe(3);
    expect(res.body.summary.new_shop_claimed).toBe(1);
  });

  test('khách quán mới KHÔNG xuất hiện 2 lần (không trùng với thưởng doanh số)', async () => {
    customerId = createNewShopCustomer('KH QUÁN MỚI KHÔNG TRÙNG LIST');
    makePurchase(customerId, 300); // đủ cả 2 mốc

    const res = await request(adminApp).get(`/report/bonus-detail?month=${MONTH}&year=${YEAR}`);
    expect(res.status).toBe(200);
    const occurrences = res.body.customers_eligible.filter((c) => c.customer_id === customerId).length;
    expect(occurrences).toBe(1);
    const item = res.body.customers_eligible.find((c) => c.customer_id === customerId);
    expect(item.mode).toBe('NEW_SHOP');
  });
});
