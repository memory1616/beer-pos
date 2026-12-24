/**
 * Dashboard: báo cáo "Vỏ thu - Tiền mặt thu" + xoá tài xế đã khoá
 * ─────────────────────────────────────────────────────────────────────────────
 * Yêu cầu (2026-11-29):
 *  1. Bỏ chart + mục "Bán gần đây" khỏi dashboard admin.
 *  2. Thay bằng báo cáo vỏ thu / tiền mặt thu của TỪNG TÀI XẾ (theo ngày).
 *  3. Thêm chức năng xoá tài xế đã khoá (xoá hồ sơ + tài khoản, GIỮ lịch sử).
 */

process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const db = require('../database');
const DriverCollectionReportService = require('../src/services/DriverCollectionReportService');
const DriverDeleteService = require('../src/services/DriverDeleteService');

jest.setTimeout(20000);

const ROOT = path.join(__dirname, '..');
const TEST_DATE = '2026-11-29';

const DRIVER_A = 'test_dash_report_a';
const DRIVER_B = 'test_dash_report_b';
const LOCKED_DRIVER = 'test_dash_report_locked';

let custId;
let driverAProfileId = null;
let lockedProfileId = null;

function makeSale(opts = {}) {
  const r = db
    .prepare(
      `INSERT INTO sales (customer_id, total, type, date, created_on, sale_time,
                          driver_username, archived, deleted, return_kegs)
       VALUES (?, 100000, 'sale', ?, ?, '10:00:00', ?, 0, 0, ?)`
    )
    .run(
      custId,
      opts.date || TEST_DATE,
      opts.createdOn || TEST_DATE,
      opts.driver === undefined ? DRIVER_A : opts.driver,
      opts.returnKegs || 0
    );
  return r.lastInsertRowid;
}

function makeDelivery(opts = {}) {
  const r = db
    .prepare(
      `INSERT INTO delivery_records (sale_id, customer_id, driver_username, status,
                                     scheduled_date, completed_at, collected_kegs, delivered_liters)
       VALUES (?, ?, ?, 'DELIVERED', ?, ?, ?, ?)`
    )
    .run(
      opts.saleId || null,
      custId,
      opts.driver || DRIVER_A,
      opts.date || TEST_DATE,
      opts.date || TEST_DATE,
      opts.kegs || 0,
      opts.liters || 0
    );
  return r.lastInsertRowid;
}

/** Thêm chi tiết sản phẩm cho 1 đơn (dùng cho cột "Hàng cần giao"). */
function makeSaleItem(saleId, productName, quantity) {
  let productId = db.prepare('SELECT id FROM products WHERE name = ?').get(productName);
  if (!productId) {
    const ins = db
      .prepare(
        `INSERT INTO products (name, slug, stock, cost_price, sell_price, type)
         VALUES (?, ?, 0, 0, 0, 'keg')`
      )
      .run(productName, 'test-' + productName.toLowerCase().replace(/\s+/g, '-'));
    productId = { id: ins.lastInsertRowid };
  }
  return db
    .prepare(
      `INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price, profit)
       VALUES (?, ?, ?, 10000, 0, 0)`
    )
    .run(saleId, productId.id, quantity).lastInsertRowid;
}

/** Thêm chi tiết sản phẩm cho 1 phiếu giao (dùng cho cột "Giao hôm nay"). */
function _makeDeliveryItem(deliveryId, productName, deliveredQty) {
  return db
    .prepare(
      `INSERT INTO delivery_record_items
         (delivery_id, product_name, expected_quantity, delivered_quantity)
       VALUES (?, ?, ?, ?)`
    )
    .run(deliveryId, productName, deliveredQty, deliveredQty).lastInsertRowid;
}

function makeCashCollection(opts = {}) {
  const r = db
    .prepare(
      `INSERT INTO driver_cash_collections
         (collection_no, driver_username, customer_id, customer_name, amount,
          applied_amount, credit_amount, business_date, status)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    )
    .run(
      opts.collectionNo,
      opts.driver || DRIVER_A,
      custId,
      opts.customerName == null ? 'KHÁCH TEST' : opts.customerName,
      opts.amount || 0,
      opts.amount || 0,
      opts.date || TEST_DATE,
      opts.status || 'recorded'
    );
  return r.lastInsertRowid;
}

function cleanup() {
  try {
    db.prepare('DELETE FROM driver_cash_collections WHERE driver_username IN (?, ?, ?)').run(
      DRIVER_A,
      DRIVER_B,
      LOCKED_DRIVER
    );
    db.prepare("DELETE FROM driver_cash_collections WHERE collection_no LIKE 'TT-MODAL-%'").run();
    db.prepare('DELETE FROM driver_keg_receipts WHERE driver_username IN (?, ?, ?)').run(
      DRIVER_A,
      DRIVER_B,
      LOCKED_DRIVER
    );
    db.prepare('DELETE FROM delivery_records WHERE driver_username IN (?, ?, ?)').run(
      DRIVER_A,
      DRIVER_B,
      LOCKED_DRIVER
    );
    db.prepare('DELETE FROM sales WHERE customer_id = ?').run(custId);
  } catch (_) {
    /* best-effort */
  }
}

beforeAll(() => {
  const cust = db
    .prepare(
      `INSERT INTO customers (name, phone, address, keg_balance, debt, created_at)
       VALUES ('KHÁCH TEST DASH REPORT', '0900000777', 'Địa chỉ', 0, 0, datetime('now'))`
    )
    .run();
  custId = cust.lastInsertRowid;

  const { hashPassword } = require('../src/utils/password');
  const hash = hashPassword('DashReport123');

  const mkUser = (username, fullName, active) => {
    db.prepare(
      `INSERT OR REPLACE INTO app_users (username, password_hash, full_name, role, active)
       VALUES (?, ?, ?, 'DRIVER', ?)`
    ).run(username, hash, fullName, active);
    return db.prepare('SELECT id FROM app_users WHERE username = ?').get(username).id;
  };

  const idA = mkUser(DRIVER_A, 'Tài xế A', 1);
  const idB = mkUser(DRIVER_B, 'Tài xế B', 1);
  const idLocked = mkUser(LOCKED_DRIVER, 'Tài xế Đã Khoá', 0);

  const mkProfile = (appUserId, username, fullName, active) => {
    db.prepare(
      `INSERT INTO driver_staff (app_user_id, username, full_name, monthly_salary, active)
       VALUES (?, ?, ?, 0, ?)`
    ).run(appUserId, username, fullName, active);
    return db.prepare('SELECT id FROM driver_staff WHERE username = ?').get(username).id;
  };

  driverAProfileId = mkProfile(idA, DRIVER_A, 'Tài xế A', 1);
  mkProfile(idB, DRIVER_B, 'Tài xế B', 1);
  lockedProfileId = mkProfile(idLocked, LOCKED_DRIVER, 'Tài xế Đã Khoá', 0);
});

/**
 * Tái tạo lại hồ sơ + tài khoản của tài xế đã khoá.
 * Bắt buộc: test "xoá tài xế đã khoá" xoá hẳn hồ sơ → test sau cần có
 * lại dữ liệu để xoá tiếp.
 */
function resetLockedDriver() {
  const { hashPassword } = require('../src/utils/password');
  const hash = hashPassword('DashReport123');
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, full_name, role, active)
     VALUES (?, ?, ?, 'DRIVER', 0)`
  ).run(LOCKED_DRIVER, hash, 'Tài xế Đã Khoá');
  const userId = db.prepare('SELECT id FROM app_users WHERE username = ?').get(LOCKED_DRIVER).id;
  db.prepare(
    `INSERT OR REPLACE INTO driver_staff (app_user_id, username, full_name, monthly_salary, active)
     VALUES (?, ?, ?, 0, 0)`
  ).run(userId, LOCKED_DRIVER, 'Tài xế Đã Khoá');
  lockedProfileId = db
    .prepare('SELECT id FROM driver_staff WHERE username = ?')
    .get(LOCKED_DRIVER).id;
}

beforeEach(() => {
  cleanup();
  resetLockedDriver();
});

afterAll(() => {
  cleanup();
  try {
    db.prepare('DELETE FROM driver_staff WHERE username IN (?, ?, ?)').run(
      DRIVER_A,
      DRIVER_B,
      LOCKED_DRIVER
    );
    db.prepare('DELETE FROM app_users WHERE username IN (?, ?, ?)').run(
      DRIVER_A,
      DRIVER_B,
      LOCKED_DRIVER
    );
    db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
  } catch (_) {
    /* best-effort */
  }
});

// ═══════════════════════════════════════════════════════════════════════
// A. DriverCollectionReportService
// ═══════════════════════════════════════════════════════════════════════
describe('A. Báo cáo vỏ thu - tiền mặt thu của từng tài xế', () => {
  test('normalizeDate chỉ nhận YYYY-MM-DD hợp lệ', () => {
    expect(DriverCollectionReportService.normalizeDate('2026-11-29')).toBe('2026-11-29');
    expect(DriverCollectionReportService.normalizeDate('2026-13-01')).toBeNull();
    expect(DriverCollectionReportService.normalizeDate('abc')).toBeNull();
    expect(DriverCollectionReportService.normalizeDate(null)).toBeNull();
  });

  test('vỏ thu trên đơn của tài xế được tính vào báo cáo', () => {
    makeSale({ driver: DRIVER_A, returnKegs: 5 });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    expect(report.success).toBe(true);
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row).toBeTruthy();
    expect(row.kegsCollected).toBe(5);
  });

  test('vỏ thu trên PHIẾU GIAO không cộng vào (chỉ tính vỏ thu trên đơn)', () => {
    // ĐỔI NGHIỆP VỤ 2026-11-29: vỏ thu = `sales.return_kegs` của đơn tạo
    // hôm nay. Phiếu giao (kể cả của đơn hôm qua giao xong hôm nay) KHÔNG
    // được cộng thêm → tránh gộp đôi.
    makeDelivery({ driver: DRIVER_A, kegs: 3 });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.kegsCollected).toBe(0);
  });

  test('KHÔNG đếm trùng: vỏ thu chỉ lấy từ đơn, không cộng thêm phiếu giao', () => {
    // Đơn hôm nay có 4 vỏ thu, phiếu giao của đơn đó cũng ghi 4 vỏ.
    // Không được cộng thành 8.
    const saleId = makeSale({ driver: DRIVER_A, returnKegs: 4 });
    makeDelivery({ driver: DRIVER_A, saleId, kegs: 4 });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.kegsCollected).toBe(4);
  });

  test('tiền mặt thu được tổng hợp theo tài xế', () => {
    makeCashCollection({ driver: DRIVER_A, amount: 100000, collectionNo: 'TT-TEST-A-1' });
    makeCashCollection({ driver: DRIVER_A, amount: 50000, collectionNo: 'TT-TEST-A-2' });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.cashCollected).toBe(150000);
    expect(row.cashCount).toBe(2);
  });

  it('liệt kê khách đã nộp tiền mặt theo tài xế, bỏ phiếu đảo và ngày khác', () => {
    makeCashCollection({
      driver: DRIVER_A, amount: 1200000, collectionNo: 'TT-MODAL-A-1',
      customerName: 'Quán Một',
    });
    makeCashCollection({
      driver: DRIVER_A, amount: 800000, collectionNo: 'TT-MODAL-A-2',
      customerName: 'Quán Một',
    });
    makeCashCollection({
      driver: DRIVER_A, amount: 50000, collectionNo: 'TT-MODAL-A-REV',
      customerName: 'Quán Ẩn', status: 'reversed',
    });
    makeCashCollection({
      driver: DRIVER_A, amount: 90000, collectionNo: 'TT-MODAL-A-OTHER',
      customerName: 'Quán Ngày Khác', date: '2026-11-28',
    });
    makeCashCollection({
      driver: DRIVER_B, amount: 300000, collectionNo: 'TT-MODAL-B-1',
      customerName: '   ',
    });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const groups = report.cashFromCustomers;

    expect(groups.map((g) => g.username)).toEqual([DRIVER_A, DRIVER_B]);
    expect(groups[0].lines).toEqual([
      { customerName: 'Quán Một', amount: 1200000 },
      { customerName: 'Quán Một', amount: 800000 },
    ]);
    expect(groups[0].total).toBe(2000000);
    expect(groups[0].total).toBe(report.drivers.find((d) => d.username === DRIVER_A).cashCollected);
    expect(groups[1].lines).toEqual([{ customerName: 'Khách không tên', amount: 300000 }]);
    expect(groups[1].fullName).toBe('Tài xế B');
    const modalSum = groups.reduce((sum, g) => sum + g.total, 0);
    expect(modalSum).toBe(report.totals.cashCollected);
  });

  test('phiếu thu vỏ độc lập (driver_keg_receipts) được tính vào vỏ thu', () => {
    db.prepare(
      `INSERT INTO driver_keg_receipts
         (receipt_no, customer_id, customer_name, driver_username, kegs,
          balance_before, balance_after, created_at)
       VALUES ('PT-TEST-1', ?, 'KHÁCH TEST', ?, 2, 0, -2, ?)`
    ).run(custId, DRIVER_B, TEST_DATE + ' 09:00:00');

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_B);
    expect(row.kegsCollected).toBe(2);
  });

  test('tài xế đã khoá vẫn xuất hiện trong báo cáo (lịch sử được giữ)', () => {
    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === LOCKED_DRIVER);
    expect(row).toBeTruthy();
    expect(row.locked).toBe(true);
  });

  test('báo cáo của ngày khác không lấy số liệu của ngày này', () => {
    makeSale({ driver: DRIVER_A, returnKegs: 7 });

    const report = DriverCollectionReportService.getReport({ date: '2026-01-01' });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.kegsCollected).toBe(0);
  });

  test('totals cộng đúng tổng của các tài xế', () => {
    makeSale({ driver: DRIVER_A, returnKegs: 2 });
    makeSale({ driver: DRIVER_B, returnKegs: 3 });
    makeCashCollection({ driver: DRIVER_A, amount: 70000, collectionNo: 'TT-TEST-T-1' });

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    expect(report.totals.kegsCollected).toBe(5);
    expect(report.totals.cashCollected).toBe(70000);
  });

  test('nhiều hồ sơ cùng username → chỉ hiện 1 dòng trong báo cáo', () => {
    // Dữ liệu cũ có thể có 2 hồ sơ `driver_staff` cùng username.
    db.prepare(
      `INSERT INTO driver_staff (app_user_id, username, full_name, monthly_salary, active)
       VALUES (NULL, ?, 'Tài xế A (hồ sơ 2)', 0, 0)`
    ).run(DRIVER_A);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const rows = report.drivers.filter((d) => d.username === DRIVER_A);
    expect(rows.length).toBe(1);
    // Có 1 hồ sơ đang khoá → báo cáo phải đánh dấu locked.
    expect(rows[0].locked).toBe(true);

    db.prepare('DELETE FROM driver_staff WHERE username = ? AND app_user_id IS NULL').run(DRIVER_A);
  });

  // ── Cột "Hàng cần giao hôm nay" (dùng để xuất kho) ──────────────────
  test('hàng cần giao = TỔNG từng loại sản phẩm của đơn tạo hôm nay', () => {
    const saleId = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    makeSaleItem(saleId, 'Bia Bom Vàng', 100);
    makeSaleItem(saleId, 'Bia Pet (Chai Nhựa)', 40);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goods.length).toBe(2);
    // Sắp xếp theo số lít giảm dần
    expect(row.goods[0].name).toBe('Bia Bom Vàng');
    expect(row.goods[0].qty).toBe(100);
    expect(row.goods[1].name).toBe('Bia Pet (Chai Nhựa)');
    expect(row.goods[1].qty).toBe(40);
    expect(row.goodsLiters).toBe(140);
  });

  // ── ĐƠN ĐẶT TRƯỚC đã RELEASED (2026-11-30) ───────────────────────────
  // Đơn đặt trước: lập HÔM QUA (created_on = 29/11), giao HÔM NAY
  // (preorder_date = 30/11). Ngày giao của đơn đã release là
  // `preorder_date` → phải xuất hiện trong báo cáo của ngày giao.
  test('đơn đặt trước đã RELEASED được tính vào báo cáo theo NGÀY GIAO', () => {
    const saleId = makeSale({
      driver: DRIVER_A,
      date: TEST_DATE,
      createdOn: '2026-11-28', // lập hôm trước
    });
    db.prepare(
      `UPDATE sales SET preorder_status = 'RELEASED', preorder_date = ? WHERE id = ?`
    ).run(TEST_DATE, saleId);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row).toBeTruthy();
    expect(row.goodsLiters).toBe(0); // chưa thêm sản phẩm
  });

  test('hàng cần giao gồm đơn đặt trước đã release (dùng để xuất kho)', () => {
    const saleId = makeSale({
      driver: DRIVER_A,
      date: TEST_DATE,
      createdOn: '2026-11-28', // lập hôm trước → giao hôm nay
    });
    db.prepare(
      `UPDATE sales SET preorder_status = 'RELEASED', preorder_date = ? WHERE id = ?`
    ).run(TEST_DATE, saleId);
    makeSaleItem(saleId, 'Bia Bom Vàng', 60);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goodsLiters).toBe(60);
    expect(row.goods[0].name).toBe('Bia Bom Vàng');
    expect(row.goods[0].qty).toBe(60);
  });

  test('vỏ thu của đơn đặt trước đã release được tính theo ngày giao', () => {
    const saleId = makeSale({
      driver: DRIVER_A,
      returnKegs: 9,
      date: TEST_DATE,
      createdOn: '2026-11-28',
    });
    db.prepare(
      `UPDATE sales SET preorder_status = 'RELEASED', preorder_date = ? WHERE id = ?`
    ).run(TEST_DATE, saleId);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.kegsCollected).toBe(9);
  });

  test('đơn đặt trước CHƯA release (SCHEDULED) không được tính vào ngày giao', () => {
    const saleId = makeSale({
      driver: DRIVER_A,
      date: TEST_DATE,
      createdOn: '2026-11-28',
    });
    db.prepare(
      `UPDATE sales SET preorder_status = 'SCHEDULED', preorder_date = ? WHERE id = ?`
    ).run(TEST_DATE, saleId);
    makeSaleItem(saleId, 'Bia Bom Vàng', 60);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goodsLiters).toBe(0);
    expect(row.kegsCollected).toBe(0);
  });

  test('nhiều đơn cùng sản phẩm → gộp thành 1 dòng tổng', () => {
    const s1 = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    makeSaleItem(s1, 'Bia Bom Vàng', 50);
    const s2 = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    makeSaleItem(s2, 'Bia Bom Vàng', 30);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goods.length).toBe(1);
    expect(row.goods[0].qty).toBe(80);
  });

  test('đơn đặt trước đã RELEASED vẫn được tính vào hàng cần giao', () => {
    const saleId = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    db.prepare("UPDATE sales SET preorder_status = 'RELEASED', preorder_date = ? WHERE id = ?")
      .run(TEST_DATE, saleId);
    makeSaleItem(saleId, 'Bia Bom Vàng', 60);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goods.length).toBe(1);
    expect(row.goods[0].qty).toBe(60);
  });

  test('đơn đặt trước còn CHỜ (SCHEDULED) KHÔNG tính vào hàng cần giao', () => {
    const saleId = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    db.prepare("UPDATE sales SET preorder_status = 'SCHEDULED' WHERE id = ?").run(saleId);
    makeSaleItem(saleId, 'Bia Bom Vàng', 60);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goods.length).toBe(0);
    expect(row.goodsLiters).toBe(0);
  });

  test('đơn của ngày khác không lọt vào hàng cần giao', () => {
    const saleId = makeSale({
      driver: DRIVER_A,
      date: '2026-01-01',
      createdOn: '2026-01-01',
      returnKegs: 0,
    });
    makeSaleItem(saleId, 'Bia Bom Vàng', 99);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_A);
    expect(row.goods.length).toBe(0);
  });

  test('totals.litersToDeliver cộng đúng tổng lít cần giao', () => {
    const s1 = makeSale({ driver: DRIVER_A, returnKegs: 0 });
    makeSaleItem(s1, 'Bia Bom Vàng', 100);
    const s2 = makeSale({ driver: DRIVER_B, returnKegs: 0 });
    makeSaleItem(s2, 'Bia Bom Đen', 50);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    expect(report.totals.litersToDeliver).toBe(150);
  });

  test('tài xế CHỈ có hàng cần giao (không vỏ thu / tiền mặt) vẫn hiện', () => {
    const saleId = makeSale({ driver: DRIVER_B, returnKegs: 0 });
    makeSaleItem(saleId, 'Bia Bom Vàng', 30);

    const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
    const row = report.drivers.find((d) => d.username === DRIVER_B);
    expect(row).toBeTruthy();
    expect(row.kegsCollected).toBe(0);
    expect(row.goods.length).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// B. DriverDeleteService — xoá tài xế đã khoá
// ═══════════════════════════════════════════════════════════════════════
describe('B. Xoá tài xế đã khoá', () => {
  test('từ chối xoá tài xế ĐANG HOẠT ĐỘNG', () => {
    const res = DriverDeleteService.deleteLockedDriver(driverAProfileId);
    expect(res.success).toBe(false);
    expect(res.code).toBe('NOT_LOCKED');
  });

  test('xoá hồ sơ + tài khoản của tài xế đã khoá', () => {
    const res = DriverDeleteService.deleteLockedDriver(lockedProfileId);
    expect(res.success).toBe(true);
    expect(res.deleted.username).toBe(LOCKED_DRIVER);

    const profile = db
      .prepare('SELECT * FROM driver_staff WHERE username = ?')
      .get(LOCKED_DRIVER);
    expect(profile).toBeUndefined();

    const user = db
      .prepare('SELECT * FROM app_users WHERE username = ?')
      .get(LOCKED_DRIVER);
    expect(user).toBeUndefined();
  });

  test('xoá tài xế nhưng GIỮ lịch sử kinh doanh (đơn, phiếu giao, tiền mặt)', () => {
    makeSale({ driver: LOCKED_DRIVER, returnKegs: 2 });
    makeDelivery({ driver: LOCKED_DRIVER, kegs: 1 });
    makeCashCollection({ driver: LOCKED_DRIVER, amount: 50000, collectionNo: 'TT-TEST-L-1' });

    const before = DriverDeleteService.getHistoryCounts(LOCKED_DRIVER);
    expect(before.sales).toBe(1);
    expect(before.deliveries).toBe(1);
    expect(before.cashCollections).toBe(1);

    const res = DriverDeleteService.deleteLockedDriver(lockedProfileId);
    expect(res.success).toBe(true);

    const after = DriverDeleteService.getHistoryCounts(LOCKED_DRIVER);
    expect(after.sales).toBe(1);
    expect(after.deliveries).toBe(1);
    expect(after.cashCollections).toBe(1);
  });

  test('xoá tài khoản → huỷ luôn phiên đăng nhập', () => {
    const userId = db
      .prepare('SELECT id FROM app_users WHERE username = ?')
      .get(LOCKED_DRIVER).id;
    db.prepare(
      `INSERT INTO auth_sessions (token, username, created_at, expires_at, last_active, role, app_user_id)
       VALUES (?, ?, datetime('now'), ?, ?, 'DRIVER', ?)`
    ).run('tok-test-purge', LOCKED_DRIVER, Date.now() + 60000, Date.now(), userId);

    const res = DriverDeleteService.deleteLockedDriver(lockedProfileId);
    expect(res.success).toBe(true);

    const sess = db
      .prepare('SELECT COUNT(*) AS c FROM auth_sessions WHERE username = ?')
      .get(LOCKED_DRIVER).c;
    expect(sess).toBe(0);
  });

  test('ID không tồn tại → báo lỗi NOT_FOUND', () => {
    const res = DriverDeleteService.deleteLockedDriver(999999);
    expect(res.success).toBe(false);
    expect(res.code).toBe('NOT_FOUND');
  });

  test('ID không hợp lệ → báo lỗi', () => {
    const res = DriverDeleteService.deleteLockedDriver('abc');
    expect(res.success).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// C. Giao diện — dashboard không còn chart / "Bán gần đây"
// ═══════════════════════════════════════════════════════════════════════
describe('C. Giao diện dashboard', () => {
  const html = fs.readFileSync(path.join(ROOT, 'views/dashboard.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/js/dashboard.js'), 'utf8');

  test('KHÔNG còn canvas revenueChart trong dashboard', () => {
    expect(html).not.toContain('id="revenueChart"');
  });

  test('KHÔNG còn khối "Bán gần đây"', () => {
    expect(html).not.toContain('Bán gần đây');
    expect(js).not.toContain("getElementById('recentSales')");
  });

  test('KHÔNG load Chart.js trên dashboard (bỏ chart)', () => {
    expect(html).not.toContain('chart.umd.min.js');
  });

  test('CÓ khối báo cáo vỏ thu - tiền mặt thu của từng tài xế', () => {
    expect(html).toContain('driverReportBody');
    expect(html).toContain('driverReportDate');
    expect(html).toContain('Báo cáo vỏ thu - tiền mặt thu');
  });

  test('dashboard.js có hàm render báo cáo tài xế + không còn renderRevenueChart', () => {
    expect(js).toContain('renderDriverCollectionReport');
    expect(js).not.toContain('renderRevenueChart');
  });

  test('cột "Giao hôm nay" có mặt, KHÔNG còn "Số lần thu" / "Chuyến giao"', () => {
    expect(html).toContain('Giao hôm nay');
    expect(html).not.toContain('Số lần thu');
    expect(html).not.toContain('Chuyến giao');
    // KPI thứ 3 đổi sang tổng lít cần giao
    expect(html).toContain('driverReportTotalLiters');
    expect(html).not.toContain('driverReportTotalDeliveries');
  });

  test('dashboard.js render TỔNG từng loại hàng cần giao', () => {
    expect(js).toContain('renderDriverGoods');
    expect(js).toContain('d.goods');
    expect(js).not.toContain('renderDriverDeliveries');
  });

  test('sales-staff.html có nút xoá tài xế đã khoá', () => {
    const staff = fs.readFileSync(path.join(ROOT, 'views/sales-staff.html'), 'utf8');
    expect(staff).toContain('purgeDriver');
    expect(staff).toContain('/purge');
  });

  test('purgeDriver được export ra window (onclick gọi được)', () => {
    // Hồi quy 2026-11-29: hàm nằm trong IIFE → onclick gọi "purgeDriver is not defined".
    const staff = fs.readFileSync(path.join(ROOT, 'views/sales-staff.html'), 'utf8');
    expect(staff).toMatch(/Object\.assign\(\s*window\s*,/);
    expect(staff).toMatch(/purgeDriver:\s*purgeDriver/);
  });

  test('MỌI hàm được gọi từ onclick phải được export ra window', () => {
    // Quét toàn bộ onclick="fn(...)" trong sales-staff.html → fn phải có trong
    // khối Object.assign(window, {...}).
    const staff = fs.readFileSync(path.join(ROOT, 'views/sales-staff.html'), 'utf8');
    const onclickFns = new Set();
    const re = /onclick="([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    while ((m = re.exec(staff)) !== null) onclickFns.add(m[1]);

    const exportBlock = staff.match(/Object\.assign\(\s*window\s*,\s*\{([\s\S]*?)\}\s*\)/);
    expect(exportBlock).toBeTruthy();

    const missing = [];
    onclickFns.forEach((fn) => {
      if (!new RegExp('(^|[\\s,{])' + fn + '\\s*:').test(exportBlock[1])) missing.push(fn);
    });
    expect(missing).toEqual([]);
  });

  it('dashboard có nút Tiền mặt thu và modal khách đã nộp', () => {
    const html = fs.readFileSync(path.join(ROOT, 'views/dashboard.html'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'public/js/dashboard.js'), 'utf8');
    expect(html).toContain('id="driverReportCashCard"');
    expect(html).toContain('<button');
    expect(html).toContain('id="driverCashModal"');
    expect(html).toContain('modal-overlay-v2');
    expect(js).toContain('function renderDriverCashModal');
    expect(js).toContain('cashFromCustomers');
    expect(js).toContain('Escape');
    expect(js).toContain('modal-detail__name');
    expect(js).toContain('modal-detail__amount');
  });
});
