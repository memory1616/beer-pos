/**
 * KHOÁ SỬA / XOÁ PHIẾU THU VỎ KHI QUA NGÀY (Driver Portal)
 * ─────────────────────────────────────────────────────────────────────────────
 * Quy tắc giống phiếu giao (EDIT_LOCKED_PAST_DAY):
 *   - Lập trong ngày → tài xế được sửa / xoá.
 *   - Sang ngày mới → chỉ xem / in, mọi PATCH/DELETE trả 403,
 *     số vỏ khách & keg_stats KHÔNG đổi.
 *   - Không đụng dữ liệu phiếu cũ hiện có.
 */
'use strict';

process.env.NODE_ENV = 'test';

const request = require('supertest');
const db = require('../database');
const { hashPassword } = require('../src/utils/password');
const KegReceiptService = require('../src/services/KegReceiptService');

jest.setTimeout(20000);

const TEST_DRIVER = 'test_receipt_lock_driver';
const PASSWORD = 'ReceiptLock123';
let app;
let driverToken;
let testCustomerId;

function buildApp() {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const { requireAuth } = require('../middleware/auth');
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/driver', requireAuth, require('../routes/api/driver'));
  return app;
}

function makeReceipt(offsetDays, kegs = 3) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const dash = `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
  const before = 20;
  const after = before - kegs;
  const info = db
    .prepare(
      `INSERT INTO driver_keg_receipts
         (receipt_no, customer_id, customer_name, driver_username, kegs,
          balance_before, balance_after, note, created_at, updated_at)
       VALUES (?, ?, 'KHÁCH TEST LOCK', ?, ?, ?, ?, NULL, ?, ?)`
    )
    .run(
      `PT-${ymd}-0001`,
      testCustomerId,
      TEST_DRIVER,
      kegs,
      before,
      after,
      `${dash} 10:00:00`,
      `${dash} 10:00:00`
    );
  return info.lastInsertRowid;
}

function cleanup() {
  db.prepare('DELETE FROM driver_keg_receipts WHERE driver_username = ?').run(TEST_DRIVER);
}

beforeAll(() => {
  app = buildApp();
  const hash = hashPassword(PASSWORD);
  db.prepare(
    `INSERT OR REPLACE INTO app_users (username, password_hash, role, active, full_name)
     VALUES (?, ?, 'DRIVER', 1, 'Tài xế Receipt Lock Test')`
  ).run(TEST_DRIVER, hash);
  const cust = db
    .prepare(
      `INSERT INTO customers (name, phone, address, keg_balance, debt, created_at)
       VALUES ('KHÁCH TEST RECEIPT LOCK', '0900000098', 'Địa chỉ test', 20, 0, datetime('now'))`
    )
    .run();
  testCustomerId = cust.lastInsertRowid;
  const { login } = require('../middleware/auth');
  driverToken = login(TEST_DRIVER, PASSWORD, { driverOnly: true })?.token;
  if (!driverToken) throw new Error('Không đăng nhập được DRIVER test');
});

afterAll(() => {
  cleanup();
  db.prepare('DELETE FROM customers WHERE id = ?').run(testCustomerId);
  db.prepare('DELETE FROM auth_sessions WHERE username = ?').run(TEST_DRIVER);
  db.prepare('DELETE FROM app_users WHERE username = ?').run(TEST_DRIVER);
});

describe('Phiếu thu vỏ — khoá theo ngày lập', () => {
  beforeEach(() => {
    cleanup();
    db.prepare('UPDATE customers SET keg_balance = 20 WHERE id = ?').run(testCustomerId);
  });
  afterEach(cleanup);

  test('phiếu HÔM NAY → còn sửa / xoá được', async () => {
    const id = makeReceipt(0, 3);
    const list = await request(app)
      .get('/api/driver/keg-receipts')
      .set('Authorization', `Bearer ${driverToken}`);
    expect(list.status).toBe(200);
    const r = list.body.receipts.find((x) => x.id === id);
    expect(r.editable).toBe(true);

    const patch = await request(app)
      .patch(`/api/driver/keg-receipts/${id}`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ kegs: 4, note: 'Đổi trong ngày' });
    expect(patch.status).toBe(200);
    expect(patch.body.receipt.kegs).toBe(4);

    const del = await request(app)
      .delete(`/api/driver/keg-receipts/${id}`)
      .set('Authorization', `Bearer ${driverToken}`);
    expect(del.status).toBe(200);
  });

  test('phiếu HÔM QUA → PATCH & DELETE bị chặn 403, số vỏ không đổi', async () => {
    const id = makeReceipt(-1, 3);
    const list = await request(app)
      .get('/api/driver/keg-receipts')
      .set('Authorization', `Bearer ${driverToken}`);
    const r = list.body.receipts.find((x) => x.id === id);
    expect(r.editable).toBe(false);
    expect(r.lock_code).toBe('EDIT_LOCKED_PAST_DAY');

    const patch = await request(app)
      .patch(`/api/driver/keg-receipts/${id}`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ kegs: 9, note: 'Sửa trái phép' });
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe('EDIT_LOCKED_PAST_DAY');

    const del = await request(app)
      .delete(`/api/driver/keg-receipts/${id}`)
      .set('Authorization', `Bearer ${driverToken}`);
    expect(del.status).toBe(403);
    expect(del.body.code).toBe('EDIT_LOCKED_PAST_DAY');

    const row = db.prepare('SELECT kegs, note FROM driver_keg_receipts WHERE id = ?').get(id);
    expect(row.kegs).toBe(3);
    expect(row.note).toBeNull();
    expect(db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(testCustomerId).keg_balance).toBe(20);
  });

  test('phiếu 5 NGÀY TRƯỚC → service updateReceipt/deleteReceipt cũng chặn', async () => {
    const id = makeReceipt(-5, 2);
    const upd = KegReceiptService.updateReceipt(id, { kegs: 5, driverUsername: TEST_DRIVER });
    expect(upd.success).toBe(false);
    expect(upd.code).toBe('EDIT_LOCKED_PAST_DAY');

    const del = KegReceiptService.deleteReceipt(id, TEST_DRIVER);
    expect(del.success).toBe(false);
    expect(del.code).toBe('EDIT_LOCKED_PAST_DAY');

    expect(db.prepare('SELECT COUNT(*) AS c FROM driver_keg_receipts WHERE id = ?').get(id).c).toBe(1);
  });

  test('client khóa nút Sửa / Xoá khi editable=false', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../public/js/driver/keg-receipt.js'), 'utf8');
    expect(src).toMatch(/isLocked\(receipt\)/);
    expect(src).toMatch(/!isLocked\(r\)/);
    expect(src).toMatch(/Đã qua ngày lập phiếu/);
  });
});
