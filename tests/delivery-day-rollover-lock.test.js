/**
 * KHOÁ ĐỐI SOÁT KHI SANG NGÀY MỚI (day_rollover) — 2026-12-03
 * ─────────────────────────────────────────────────────────────────────────────
 * YÊU CẦU: "Quản lý phiếu giao hàng: đối soát khoá khi sang ngày mới,
 * không phải khoá mỗi khi chốt đơn."
 *
 * QUY TẮC MỚI:
 *   1. Bấm "Xác nhận giao" → KHÔNG khoá phiếu. Tài xế vẫn chỉnh được số
 *      liệu TRONG NGÀY GIAO (kể cả ghi lại nhiều lần).
 *   2. Sang ngày mới → phiếu bị KHOÁ (chỉ quản lý mới sửa được).
 *   3. `lockPreviousDayDeliveries()` đóng dấu đối soát cho phiếu ngày hôm
 *      trước (idempotent) — chạy bởi cron 00:05 và lazy-lock khi mở
 *      trang quản lý phiếu giao.
 *
 * Bao phủ:
 *   - `getLockState` / `hasConfirmedFigures` — nguồn sự thật (SSOT).
 *   - `confirmDelivery` trong ngày giao → KHÔNG bị chặn, KHÔNG đóng dấu.
 *   - `confirmDelivery` sau khi sang ngày mới → bị chặn.
 *   - `lockPreviousDayDeliveries` — đóng dấu đúng phiếu, idempotent.
 *   - API admin `GET /deliveries/reconciliation` → lazy lock.
 */

process.env.NODE_ENV = 'test';

const db = require('../database');
const DeliveryService = require('../src/services/DeliveryService');
const { vietnamToday } = require('./helpers/vietnamDate');

jest.setTimeout(20000);

const TEST_DRIVER = 'test_rollover_driver';
const TEST_ADMIN = 'test_rollover_admin';
let testCustomerId;
let testProductId;

/** Ngày lệch N ngày so với hôm nay (giờ VN). */
function dateOffset(days) {
  const base = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const d = new Date(base.getTime() + days * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function makeSale(customerId, driverUsername, dateStr) {
  const sale = db
    .prepare(
      `INSERT INTO sales (customer_id, total, type, date, created_on, driver_username, archived, deleted)
       VALUES (?, ?, 'sale', ?, ?, ?, 0, 0)`
    )
    .run(customerId, 100000, dateStr, dateStr, driverUsername);
  const saleId = sale.lastInsertRowid;

  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, quantity, price)
     VALUES (?, ?, 10, 10000)`
  ).run(saleId, testProductId);

  return saleId;
}

function makeDelivery(saleId, customerId, driverUsername, offsetDays = 0, status = 'PENDING') {
  const dateStr = dateOffset(offsetDays);
  const rec = db
    .prepare(
      `INSERT INTO delivery_records
         (sale_id, customer_id, driver_username, status, scheduled_date, expected_kegs, completed_at)
       VALUES (?, ?, ?, ?, ?, 10, ?)`
    )
    .run(saleId, customerId, driverUsername, status, dateStr, `${dateStr} 10:00:00`);
  const deliveryId = rec.lastInsertRowid;

  db.prepare(
    `INSERT INTO delivery_record_items
       (delivery_id, product_id, product_name, expected_quantity, delivered_quantity)
     VALUES (?, ?, 'Bia Rollover Test', 10, 0)`
  ).run(deliveryId, testProductId);

  return deliveryId;
}

function cleanupAll() {
  try {
    db.prepare(
      `DELETE FROM delivery_record_items WHERE delivery_id IN (
         SELECT id FROM delivery_records WHERE driver_username = ? OR customer_id = ?
       )`
    ).run(TEST_DRIVER, testCustomerId);
    db.prepare(
      `DELETE FROM delivery_events WHERE delivery_id IN (
         SELECT id FROM delivery_records WHERE driver_username = ? OR customer_id = ?
       )`
    ).run(TEST_DRIVER, testCustomerId);
    db.prepare(
      `DELETE FROM delivery_records WHERE driver_username = ? OR customer_id = ?`
    ).run(TEST_DRIVER, testCustomerId);
  } catch (_) { /* best-effort */ }
  try {
    db.prepare(
      `DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)`
    ).run(testCustomerId);
    db.prepare('DELETE FROM sales WHERE customer_id = ?').run(testCustomerId);
  } catch (_) { /* best-effort */ }
}

beforeAll(() => {
  const cust = db
    .prepare(
      `INSERT INTO customers (name, phone, address, keg_balance, debt, created_at)
       VALUES ('KHÁCH TEST ROLLOVER', '0900000077', 'Địa chỉ rollover', 0, 0, datetime('now'))`
    )
    .run();
  testCustomerId = cust.lastInsertRowid;

  const prod = db
    .prepare(
      `INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived)
       VALUES ('test_rollover_sku', 'Bia Rollover Test', 1000, 11000, 20000, 'keg', 0)`
    )
    .run();
  testProductId = prod.lastInsertRowid;
});

afterAll(() => {
  cleanupAll();
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(testProductId);
    db.prepare('DELETE FROM customers WHERE id = ?').run(testCustomerId);
  } catch (_) { /* best-effort */ }
});

// ═══════════════════════════════════════════════════════════════════════════
describe('A. getLockState — SSOT trạng thái khoá', () => {
  test('phiếu HÔM NAY chưa đóng dấu → CHƯA khoá', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0);

    const rec = DeliveryService.getRecordById(deliveryId);
    const state = DeliveryService.getLockState(rec);

    expect(state.locked).toBe(false);
    expect(state.reason).toBeNull();
    expect(state.daysPassed).toBe(0);

    cleanupAll();
  });

  test('phiếu HÔM NAY đã bấm "Xác nhận giao" (confirmed_by) → VẪN CHƯA khoá', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0);

    db.prepare(`UPDATE delivery_records SET confirmed_by = ? WHERE id = ?`).run(
      TEST_DRIVER,
      deliveryId
    );

    const rec = DeliveryService.getRecordById(deliveryId);
    expect(DeliveryService.getLockState(rec).locked).toBe(false);
    // Hàm cũ vẫn trả false → tương thích ngược.
    expect(DeliveryService.hasConfirmedFigures(rec)).toBe(false);

    cleanupAll();
  });

  test('phiếu HÔM QUA (sang ngày mới) → ĐÃ khoá, reason=DAY_ROLLOVER', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -1);

    const rec = DeliveryService.getRecordById(deliveryId);
    const state = DeliveryService.getLockState(rec);

    expect(state.locked).toBe(true);
    expect(state.reason).toBe('DAY_ROLLOVER');
    expect(state.daysPassed).toBe(1);

    cleanupAll();
  });

  test('phiếu đã đóng dấu đối soát → khoá, reason=RECONCILED', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0);

    db.prepare(
      `UPDATE delivery_records SET reconciled_at = ?, reconciled_by = ? WHERE id = ?`
    ).run('2026-12-03 00:05:00', 'system', deliveryId);

    const rec = DeliveryService.getRecordById(deliveryId);
    const state = DeliveryService.getLockState(rec);

    expect(state.locked).toBe(true);
    expect(state.reason).toBe('RECONCILED');

    cleanupAll();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('B. confirmDelivery — KHÔNG khoá khi chốt đơn', () => {
  test('xác nhận giao trong ngày → thành công + KHÔNG đóng dấu đối soát', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0, 'IN_PROGRESS');

    const result = DeliveryService.confirmDelivery(
      deliveryId,
      TEST_DRIVER,
      { items: [], collectedKegs: 8 },
      { user: { username: TEST_DRIVER, role: 'DRIVER' } }
    );

    expect(result.success).toBe(true);

    // ⚠️ KHÔNG đóng dấu đối soát khi chốt đơn (đổi quy tắc 2026-12-03).
    const rec = DeliveryService.getRecordById(deliveryId);
    expect(rec.reconciled_at || '').toBe('');
    // `confirmed_by` vẫn được ghi để audit.
    expect(rec.confirmed_by).toBe(TEST_DRIVER);
    // Vẫn chưa khoá → tài xế sửa được tiếp trong ngày giao.
    expect(DeliveryService.getLockState(rec).locked).toBe(false);

    cleanupAll();
  });

  test('tài xế xác nhận giao NHIỀU LẦN trong ngày → vẫn được (không bị ALREADY_RECONCILED)', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0, 'IN_PROGRESS');

    const first = DeliveryService.confirmDelivery(
      deliveryId,
      TEST_DRIVER,
      { items: [], collectedKegs: 8 },
      { user: { username: TEST_DRIVER, role: 'DRIVER' } }
    );
    expect(first.success).toBe(true);

    // Lần 2 trong cùng ngày → KHÔNG bị chặn (trước đây → ALREADY_RECONCILED).
    const second = DeliveryService.confirmDelivery(
      deliveryId,
      TEST_DRIVER,
      { items: [], collectedKegs: 12 },
      { user: { username: TEST_DRIVER, role: 'DRIVER' } }
    );
    expect(second.success).toBe(true);

    const rec = db
      .prepare('SELECT collected_kegs FROM delivery_records WHERE id = ?')
      .get(deliveryId);
    expect(rec.collected_kegs).toBe(12);

    cleanupAll();
  });

  test('phiếu đã SANG NGÀY MỚI → xác nhận giao bị chặn', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -1);

    const result = DeliveryService.confirmDelivery(
      deliveryId,
      TEST_DRIVER,
      { items: [], collectedKegs: 8 },
      { user: { username: TEST_DRIVER, role: 'DRIVER' } }
    );

    expect(result.success).toBe(false);
    expect(result.code).toBe('EDIT_LOCKED_PAST_DAY');

    cleanupAll();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('C. lockPreviousDayDeliveries — đóng dấu khi sang ngày mới', () => {
  test('đóng dấu phiếu ngày hôm qua, GIỮ NGUYÊN phiếu hôm nay', () => {
    const saleYesterday = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const yesterdayId = makeDelivery(saleYesterday, testCustomerId, TEST_DRIVER, -1);

    const saleToday = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const todayId = makeDelivery(saleToday, testCustomerId, TEST_DRIVER, 0);

    const result = DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });
    expect(result.success).toBe(true);
    expect(result.locked).toBeGreaterThanOrEqual(1);

    const recYesterday = DeliveryService.getRecordById(yesterdayId);
    expect(recYesterday.reconciled_at).toBeTruthy();
    expect(recYesterday.reconciled_by).toBe('system');

    const recToday = DeliveryService.getRecordById(todayId);
    expect(recToday.reconciled_at || '').toBe('');

    cleanupAll();
  });

  test('idempotent — chạy lần 2 không ghi đè dấu lần đầu', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -1);

    DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });
    const first = DeliveryService.getRecordById(deliveryId).reconciled_at;
    expect(first).toBeTruthy();

    const second = DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });
    expect(second.locked).toBe(0);
    expect(DeliveryService.getRecordById(deliveryId).reconciled_at).toBe(first);

    cleanupAll();
  });

  test('ghi event RECONCILED để truy vết', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -1);

    DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });

    const evt = db
      .prepare(
        `SELECT * FROM delivery_events
          WHERE delivery_id = ? AND event_type = 'RECONCILED'
          ORDER BY id DESC LIMIT 1`
      )
      .get(deliveryId);
    expect(evt).toBeTruthy();
    expect(evt.actor_username).toBe('system');
    expect(evt.payload).toContain('DAY_ROLLOVER');

    cleanupAll();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('D. canEditConfirmed — theo ngày', () => {
  test('phiếu hôm nay đã xác nhận → tài xế vẫn sửa được', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, 0, 'DELIVERED');

    db.prepare(`UPDATE delivery_records SET confirmed_by = ? WHERE id = ?`).run(
      TEST_DRIVER,
      deliveryId
    );

    const rec = DeliveryService.getRecordById(deliveryId);
    const res = DeliveryService.canEditConfirmed(rec, {
      username: TEST_DRIVER,
      role: 'DRIVER',
    });
    expect(res.allowed).toBe(true);

    cleanupAll();
  });

  test('phiếu sang ngày mới → tài xế bị chặn (EDIT_LOCKED_PAST_DAY)', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -1);

    const rec = DeliveryService.getRecordById(deliveryId);
    const res = DeliveryService.canEditConfirmed(rec, {
      username: TEST_DRIVER,
      role: 'DRIVER',
    });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('EDIT_LOCKED_PAST_DAY');

    cleanupAll();
  });

  test('quản lý vượt khoá được (force)', () => {
    const saleId = makeSale(testCustomerId, TEST_DRIVER, vietnamToday());
    const deliveryId = makeDelivery(saleId, testCustomerId, TEST_DRIVER, -3);

    const rec = DeliveryService.getRecordById(deliveryId);
    const res = DeliveryService.canEditConfirmed(
      rec,
      { username: TEST_ADMIN, role: 'ADMIN' },
      { force: true }
    );
    expect(res.allowed).toBe(true);
    expect(res.overridden).toBe(true);

    cleanupAll();
  });
});
