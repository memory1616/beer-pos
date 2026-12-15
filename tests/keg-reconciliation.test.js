/**
 * TEST — Kiểm đếm vỏ tại khách & đối soát thất lạc (2026-12-15)
 * ─────────────────────────────────────────────────────────────────────────────
 * Công thức (KHÔNG đổi):
 *   TOTAL_AFTER = N + G - R
 *   FULL_AFTER  = T + G
 *   LOST        = TOTAL_AFTER - FULL_AFTER  ≡  N - R - T
 *
 * Nguyên tắc: vỏ thất lạc KHÔNG cộng dồn lũy kế; mỗi lần kiểm đếm là bản ghi
 * độc lập; mỗi phiếu/hóa đơn chỉ đối soát 1 lần; điều chỉnh không ghi đè.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');
const KegRecon = require('../src/services/KegReconciliationService');
const { vietnamToday } = require('./helpers/vietnamDate');

jest.setTimeout(25000);

let seq = 0;
function uniq(prefix) {
  seq += 1;
  return prefix + '_' + Date.now() + '_' + seq;
}

const createdCustomers = [];
const createdSales = [];
const createdDeliveries = [];
const createdRecons = [];

function makeCustomer(name, kegBalance) {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
       VALUES (?, '', 0, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name, kegBalance || 0);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeSale(customerId, driverUsername, deliverKegs) {
  const info = db
    .prepare(
      `INSERT INTO sales (date, type, customer_id, driver_username, total, profit,
                          deliver_kegs, return_kegs, payment_status, delivery_status,
                          created_at, updated_at)
       VALUES (datetime('now'), 'sale', ?, ?, 1000000, 500000, ?, 0, 'unpaid', 'PENDING',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(customerId, driverUsername, deliverKegs || 0);
  createdSales.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeDelivery(saleId, customerId, driverUsername, expectedKegs) {
  const info = db
    .prepare(
      `INSERT INTO delivery_records (sale_id, customer_id, driver_username, status,
                                     scheduled_date, expected_kegs, collected_kegs,
                                     created_at, updated_at)
       VALUES (?, ?, ?, 'PENDING', ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(saleId, customerId, driverUsername, vietnamToday(), expectedKegs);
  createdDeliveries.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function buildApp(role, username) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { username, role };
    next();
  });
  app.use('/api/driver', require('../routes/api/driver'));
  app.use('/api/admin', require('../routes/api/admin'));
  return app;
}

afterAll(() => {
  createdRecons.forEach((id) => {
    try { db.prepare('DELETE FROM keg_reconciliations WHERE id = ?').run(id); } catch (_) {}
  });
  createdDeliveries.forEach((id) => {
    try { db.prepare('DELETE FROM delivery_events WHERE delivery_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM delivery_records WHERE id = ?').run(id); } catch (_) {}
  });
  createdSales.forEach((id) => {
    try { db.prepare('DELETE FROM sales WHERE id = ?').run(id); } catch (_) {}
  });
  createdCustomers.forEach((id) => {
    try { db.prepare('DELETE FROM customers WHERE id = ?').run(id); } catch (_) {}
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. CÔNG THỨC THUẦN (ví dụ bắt buộc trong đặc tả)
// ═══════════════════════════════════════════════════════════════════════════
describe('computeReconciliation — công thức nghiệp vụ', () => {
  test('ví dụ bắt buộc: N=200, G=100, R=89, T=10 → TOTAL=211, FULL=110, LOST=101', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 200, deliveredKegs: 100, returnedEmpty: 89, fullInStock: 10,
    });
    expect(r.totalAfter).toBe(211);
    expect(r.fullAfter).toBe(110);
    expect(r.lostKegs).toBe(101);
    expect(r.status).toBe('LOST');
  });

  test('ví dụ đối chiếu: N=200, G=100, R=89, T=100 → LOST=11', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 200, deliveredKegs: 100, returnedEmpty: 89, fullInStock: 100,
    });
    expect(r.totalAfter).toBe(211);
    expect(r.fullAfter).toBe(200);
    expect(r.lostKegs).toBe(11);
  });

  test('đếm đủ tồn kho: N=120, G=150, R=100, T=20 → không thất lạc', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 120, deliveredKegs: 150, returnedEmpty: 100, fullInStock: 20,
    });
    expect(r.totalAfter).toBe(170);
    expect(r.fullAfter).toBe(170);
    expect(r.lostKegs).toBe(0);
    expect(r.status).toBe('OK');
  });

  test('BỎ TRỐNG tồn kho (T=0) với cùng số liệu → báo thất lạc oan 20 vỏ', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 120, deliveredKegs: 150, returnedEmpty: 100, fullInStock: 0,
    });
    expect(r.lostKegs).toBe(20);
    expect(r.status).toBe('LOST');
  });

  test('G triệt tiêu: LOST không phụ thuộc số vỏ giao thêm', () => {
    const a = KegRecon.computeReconciliation({
      holdingBefore: 200, deliveredKegs: 0, returnedEmpty: 89, fullInStock: 10,
    });
    const b = KegRecon.computeReconciliation({
      holdingBefore: 200, deliveredKegs: 1234, returnedEmpty: 89, fullInStock: 10,
    });
    expect(a.lostKegs).toBe(b.lostKegs);
    expect(a.lostKegs).toBe(101);
  });

  test('không thất lạc → status OK', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 50, deliveredKegs: 10, returnedEmpty: 0, fullInStock: 50,
    });
    expect(r.lostKegs).toBe(0);
    expect(r.status).toBe('OK');
  });

  test('LOST âm → status ANOMALY (không ghi nhận thất lạc âm)', () => {
    const r = KegRecon.computeReconciliation({
      holdingBefore: 10, deliveredKegs: 0, returnedEmpty: 2, fullInStock: 20,
    });
    expect(r.lostKegs).toBe(-12);
    expect(r.status).toBe('ANOMALY');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. API TÀI XẾ
// ═══════════════════════════════════════════════════════════════════════════
describe('POST /api/driver/deliveries/:id/keg-recon', () => {
  // `holdingBefore` = số vỏ khách giữ TRƯỚC chuyến giao. Vì đơn bán đã cộng
  // vỏ giao vào `customers.keg_balance` ngay khi tạo, số dư thật của khách
  // trong DB = holdingBefore + deliverKegs.
  function setup(holdingBefore = 100, deliverKegs = 20) {
    const driver = uniq('__KREC_DRV');
    const customerId = makeCustomer(uniq('__KREC_C'), holdingBefore + deliverKegs);
    const saleId = makeSale(customerId, driver, deliverKegs);
    const deliveryId = makeDelivery(saleId, customerId, driver, deliverKegs);
    const app = buildApp('DRIVER', driver);
    return { driver, customerId, saleId, deliveryId, app };
  }

  it('không thất lạc: N=100, G=20, R=10, T=90 → LOST=0', async () => {
    const { deliveryId, app } = setup(100, 20);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 90 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(0);
    expect(res.body.data.status).toBe('OK');
    // TOTAL_AFTER = 100+20-10 = 110 ; FULL_AFTER = T+G = 90+20 = 110
    expect(res.body.data.total_after).toBe(110);
    expect(res.body.data.full_after).toBe(110);
  });

  it('thất lạc 1 vỏ', async () => {
    const { deliveryId, app } = setup(100, 20);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 89 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(1);
    expect(res.body.data.status).toBe('LOST');
  });

  it('thất lạc nhiều vỏ', async () => {
    const { deliveryId, app } = setup(200, 100);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 89, fullInStock: 10 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(101);
    expect(res.body.data.status).toBe('LOST');
  });

  it('BỎ TRỐNG tồn kho → không tính thất lạc, ghi chú "Chưa đếm tồn kho khách"', async () => {
    const { deliveryId, app } = setup(120, 30);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 100 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(0);
    expect(res.body.data.status).toBe('OK');
    expect(res.body.data.note).toContain('Chưa đếm tồn kho khách');
  });

  it('tồn nguyên bằng 0', async () => {
    const { deliveryId, app } = setup(100, 20);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 40, fullInStock: 0 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(60); // 100 - 40 - 0
  });

  it('không có vỏ thu hồi (R=0)', async () => {
    const { deliveryId, app } = setup(100, 20);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 100 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.lost_kegs).toBe(0);
  });

  it('nhập số âm → từ chối 400', async () => {
    const { deliveryId, app } = setup(100, 20);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: -5, fullInStock: 10 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RETURNED');
    const res2 = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: -1 });
    expect(res2.status).toBe(400);
    expect(res2.body.code).toBe('INVALID_FULL');
  });

  it('thu hồi vượt số dư → từ chối 400', async () => {
    const { deliveryId, app } = setup(50, 0);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 60, fullInStock: 0 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('RETURN_EXCEEDS_HOLDING');
  });

  it('tồn nguyên vượt số dư → từ chối 400', async () => {
    const { deliveryId, app } = setup(50, 0);
    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 80 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FULL_EXCEEDS_HOLDING');
  });

  it('đối soát trùng hóa đơn → 409 lần 2', async () => {
    const { deliveryId, app } = setup(100, 20);
    const r1 = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 100 });
    expect(r1.status).toBe(201);
    createdRecons.push(r1.body.data.id);

    const r2 = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 100 });
    expect(r2.status).toBe(409);
    expect(r2.body.code).toBe('ALREADY_RECONCILED');
  });

  it('double-submit cùng clientToken → chỉ 1 bản ghi (idempotent)', async () => {
    const { deliveryId, app } = setup(100, 20);
    const token = uniq('tok');
    const r1 = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 100, clientToken: token });
    expect(r1.status).toBe(201);
    createdRecons.push(r1.body.data.id);

    const r2 = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 10, fullInStock: 100, clientToken: token });
    expect(r2.status).toBe(200);
    expect(r2.body.duplicate).toBe(true);
    expect(r2.body.data.id).toBe(r1.body.data.id);
  });

  it('KHÔNG cộng dồn lũy kế: 2 khách độc lập, mỗi bản ghi tính trên số dư riêng', async () => {
    const s1 = setup(100, 0);
    const r1 = await request(s1.app)
      .post(`/api/driver/deliveries/${s1.deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 90 });
    createdRecons.push(r1.body.data.id);
    expect(r1.body.data.lost_kegs).toBe(10);

    const s2 = setup(100, 0);
    const r2 = await request(s2.app)
      .post(`/api/driver/deliveries/${s2.deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 95 });
    createdRecons.push(r2.body.data.id);
    // Không phải 10+5 = 15: lần 2 độc lập, tính theo số dư hiện tại
    expect(r2.body.data.lost_kegs).toBe(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. ĐỒNG BỘ / HAI THIẾT BỊ
// ═══════════════════════════════════════════════════════════════════════════
describe('Đồng bộ offline & hai thiết bị cùng cập nhật 1 khách', () => {
  it('gửi lại cùng token sau offline không tạo bản ghi thứ 2', async () => {
    const driver = uniq('__KREC_OFF_DRV');
    const customerId = makeCustomer(uniq('__KREC_OFF_C'), 80);
    const saleId = makeSale(customerId, driver, 10);
    const deliveryId = makeDelivery(saleId, customerId, driver, 10);
    const app = buildApp('DRIVER', driver);
    const token = uniq('offlineToken');

    // Thiết bị offline → lưu queue → gửi lại nhiều lần
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
        .send({ returnedEmpty: 5, fullInStock: 75, clientToken: token });
      if (i === 0) {
        expect(res.status).toBe(201);
        createdRecons.push(res.body.data.id);
      } else {
        expect(res.status).toBe(200);
        expect(res.body.duplicate).toBe(true);
      }
    }
    const count = db
      .prepare('SELECT COUNT(*) AS c FROM keg_reconciliations WHERE delivery_id = ?')
      .get(deliveryId).c;
    expect(count).toBe(1);
  });

  it('2 phiếu giao cùng khách: đối soát độc lập, không ghi đè nhau', async () => {
    const driver = uniq('__KREC_2DEV_DRV');
    const customerId = makeCustomer(uniq('__KREC_2DEV_C'), 120);
    const saleA = makeSale(customerId, driver, 0);
    const delA = makeDelivery(saleA, customerId, driver, 0);
    const saleB = makeSale(customerId, driver, 0);
    const delB = makeDelivery(saleB, customerId, driver, 0);
    const app = buildApp('DRIVER', driver);

    const rA = await request(app)
      .post(`/api/driver/deliveries/${delA}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 100 });
    createdRecons.push(rA.body.data.id);
    const rB = await request(app)
      .post(`/api/driver/deliveries/${delB}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 110 });
    createdRecons.push(rB.body.data.id);

    expect(rA.body.data.lost_kegs).toBe(20);
    expect(rB.body.data.lost_kegs).toBe(10);
    // Cả 2 bản ghi cùng tồn tại
    const count = db
      .prepare('SELECT COUNT(*) AS c FROM keg_reconciliations WHERE customer_id = ?')
      .get(customerId).c;
    expect(count).toBeGreaterThanOrEqual(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. ĐIỀU CHỈNH CỦA QUẢN LÝ (không ghi đè số liệu gốc)
// ═══════════════════════════════════════════════════════════════════════════
describe('Quản lý điều chỉnh chênh lệch', () => {
  it('điều chỉnh kèm lý do KHÔNG đổi lost_kegs gốc', async () => {
    const driver = uniq('__KREC_ADJ_DRV');
    const customerId = makeCustomer(uniq('__KREC_ADJ_C'), 100);
    const saleId = makeSale(customerId, driver, 0);
    const deliveryId = makeDelivery(saleId, customerId, driver, 0);
    const driverApp = buildApp('DRIVER', driver);
    const adminApp = buildApp('ADMIN', uniq('__KREC_ADMIN'));

    const r = await request(driverApp)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 90 });
    createdRecons.push(r.body.data.id);
    expect(r.body.data.lost_kegs).toBe(10);

    const adj = await request(adminApp)
      .post(`/api/admin/keg-reconciliations/${r.body.data.id}/adjust`)
      .send({ adjustmentKegs: -2, reason: 'Vỏ thất lạc được tìm thấy trong kho khách' });
    expect(adj.status).toBe(200);
    expect(adj.body.data.lost_kegs).toBe(10);        // gốc KHÔNG đổi
    expect(adj.body.data.adjustment_kegs).toBe(-2);
    expect(adj.body.data.lost_effective).toBe(8);    // sau điều chỉnh
  });

  it('điều chỉnh thiếu lý do → từ chối', async () => {
    const driver = uniq('__KREC_ADJ2_DRV');
    const customerId = makeCustomer(uniq('__KREC_ADJ2_C'), 100);
    const saleId = makeSale(customerId, driver, 0);
    const deliveryId = makeDelivery(saleId, customerId, driver, 0);
    const driverApp = buildApp('DRIVER', driver);
    const adminApp = buildApp('ADMIN', uniq('__KREC_ADMIN2'));

    const r = await request(driverApp)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 90 });
    createdRecons.push(r.body.data.id);

    const adj = await request(adminApp)
      .post(`/api/admin/keg-reconciliations/${r.body.data.id}/adjust`)
      .send({ adjustmentKegs: -2, reason: '   ' });
    expect(adj.status).toBe(400);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. BẢO VỆ HỆ THỐNG HIỆN CÓ: đối soát KHÔNG đụng số dư vỏ
// ═══════════════════════════════════════════════════════════════════════════
describe('Không ảnh hưởng số dư vỏ hiện có', () => {
  it('customers.keg_balance và keg_stats.lost KHÔNG đổi sau kiểm đếm', async () => {
    const driver = uniq('__KREC_SAFE_DRV');
    const customerId = makeCustomer(uniq('__KREC_SAFE_C'), 100);
    const saleId = makeSale(customerId, driver, 0);
    const deliveryId = makeDelivery(saleId, customerId, driver, 0);
    const app = buildApp('DRIVER', driver);

    const before = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    const lostBefore = db.prepare('SELECT lost FROM keg_stats WHERE id = 1').get();

    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 0, fullInStock: 70 });
    createdRecons.push(res.body.data.id);

    const after = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
    const lostAfter = db.prepare('SELECT lost FROM keg_stats WHERE id = 1').get();
    expect(after.keg_balance).toBe(before.keg_balance);
    expect(lostAfter.lost).toBe(lostBefore.lost); // KHÔNG cộng dồn vào lost lũy kế
  });

  it('GET context trả N và G tự động trước khi nhập', async () => {
    const driver = uniq('__KREC_CTX_DRV');
    // Số dư hiện tại 180 = 150 khách giữ trước giao + 30 vỏ của đơn này.
    const customerId = makeCustomer(uniq('__KREC_CTX_C'), 180);
    const saleId = makeSale(customerId, driver, 30);
    const deliveryId = makeDelivery(saleId, customerId, driver, 30);
    const app = buildApp('DRIVER', driver);

    const res = await request(app).get(`/api/driver/deliveries/${deliveryId}/keg-recon`);
    expect(res.status).toBe(200);
    expect(res.body.holding_before).toBe(150); // TRƯỚC chuyến giao, không gồm 30 vỏ
    expect(res.body.delivered_kegs).toBe(30);
    expect(res.body.already_reconciled).toBe(false);
  });

  it('ví dụ thực tế: giữ 120, giao 150, thu 100, tồn 20 → KHÔNG thất lạc', async () => {
    const driver = uniq('__KREC_REAL_DRV');
    // Số dư hiện tại = 120 + 150 (đơn đã cộng vỏ giao) = 270.
    const customerId = makeCustomer(uniq('__KREC_REAL_C'), 270);
    const saleId = makeSale(customerId, driver, 150);
    const deliveryId = makeDelivery(saleId, customerId, driver, 150);
    const app = buildApp('DRIVER', driver);

    const ctx = await request(app).get(`/api/driver/deliveries/${deliveryId}/keg-recon`);
    expect(ctx.body.holding_before).toBe(120);

    const res = await request(app)
      .post(`/api/driver/deliveries/${deliveryId}/keg-recon`)
      .send({ returnedEmpty: 100, fullInStock: 20 });
    expect(res.status).toBe(201);
    createdRecons.push(res.body.data.id);
    expect(res.body.data.holding_before).toBe(120);
    expect(res.body.data.lost_kegs).toBe(0);
    expect(res.body.data.status).toBe('OK');
  });
});
