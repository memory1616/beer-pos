/**
 * THÔNG BÁO CÔNG NỢ ZALO QUA OMICALL — unit test
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - Migration 062: bảng `debt_notifications`.
 *  - DebtNotifyService:
 *      • buildPaymentMessage (đủ/thiếu/dư)
 *      • notifyPayment: tìm convId từ debt_customer_groups, ghi log sent/failed
 *      • Bỏ qua khi khách chưa liên kết nhóm / chưa bật
 *      • Idempotent: không gửi 2 lần cho cùng transaction_id
 */
process.env.NODE_ENV = 'test';

const db = require('../../database');
const DebtNotifyService = require('../../src/services/debt/DebtNotifyService');
const ProviderFactory = require('../../src/services/notify/provider');

jest.setTimeout(20000);

// ── Helpers ──────────────────────────────────────────────────────────────────
let seq = 0;
const createdCustomers = [];
const createdGroups = [];

function makeCustomer(nameSuffix) {
  seq += 1;
  const name = `__NOTIFY_TEST_${nameSuffix}_${Date.now()}_${seq}`;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeGroup(customerId, groupId) {
  const info = db
    .prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status)
       VALUES (?, 'zalo_personal', ?, ?, 'active')`
    )
    .run(customerId, groupId, `Group ${groupId}`);
  createdGroups.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function readSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

const savedSettings = {};
function snapshotSettings() {
  ['debt_notify_enabled', 'debt_notify_channel',
    'debt_notify_manual_debt', 'debt_notify_title', 'debt_notify_provider'].forEach((k) => {
    savedSettings[k] = readSetting(k);
  });
}

function restoreSettings() {
  Object.keys(savedSettings).forEach((k) => {
    const v = savedSettings[k];
    if (v === null || v === undefined) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    } else {
      setSetting(k, v);
    }
  });
}

/** Mock fetch trả về JSON. */
function mockFetch(handler) {
  global.fetch = jest.fn(handler);
  return global.fetch;
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

// ── Setup / teardown ─────────────────────────────────────────────────────────
beforeAll(() => {
  snapshotSettings();
  setSetting('debt_notify_enabled', '1');
  setSetting('debt_notify_channel', 'beerzalo_hub_zalo_personal');
  setSetting('debt_notify_manual_debt', '0');
  setSetting('debt_notify_title', 'BIA TƯƠI — Cập nhật công nợ');
  //    MÔ PHỎNG ('mock'): nó giữ nguyên toàn bộ luồng của DebtNotifyService
  //    (dựng nội dung → gửi → ghi log) mà không cần nhà cung cấp thật.
  //    Provider thật (BeerZaloHub) có test riêng.
  setSetting('debt_notify_provider', 'mock');
  ProviderFactory.resetProviders();
});

afterAll(() => {
  restoreSettings();
  ProviderFactory.resetProviders();
  if (global.fetch && global.fetch.mockRestore) global.fetch.mockRestore();
  createdGroups.forEach((id) => db.prepare('DELETE FROM debt_customer_groups WHERE id = ?').run(id));
  createdCustomers.forEach((id) => db.prepare('DELETE FROM customers WHERE id = ?').run(id));
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. Migration 062
// ═══════════════════════════════════════════════════════════════════════════
describe('Migration 062 — bảng debt_notifications', () => {
  it('tạo bảng debt_notifications', () => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_notifications'")
      .get();
    expect(row).toBeTruthy();
  });

  it('migration 087 đã gỡ cấu hình kênh cũ', () => {
    expect(readSetting('omicall_api_key')).toBeNull();
    expect(readSetting('omicall_base_url')).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. DebtNotifyService — nội dung tin nhắn
// ═══════════════════════════════════════════════════════════════════════════
describe('DebtNotifyService — nội dung tin nhắn', () => {
  it('trả đúng: đã nhận + còn nợ', () => {
    const msg = DebtNotifyService.buildPaymentMessage({
      customerName: 'Anh Hùng',
      amount: 100000,
      balanceBefore: 500000,
      balanceAfter: 400000,
    });
    expect(msg).toContain('Anh Hùng');
    expect(msg).toContain('100.000đ');
    expect(msg).toContain('400.000đ');
    expect(msg).toContain('Còn nợ');
  });

  it('trả đủ: số dư 0', () => {
    const msg = DebtNotifyService.buildPaymentMessage({
      customerName: 'Chị Lan',
      amount: 200000,
      balanceBefore: 200000,
      balanceAfter: 0,
    });
    expect(msg).toContain('Đã trả hết công nợ');
  });

  it('trả dư: nêu tiền còn dư', () => {
    const msg = DebtNotifyService.buildPaymentMessage({
      customerName: 'Anh Tuấn',
      amount: 300000,
      balanceBefore: 100000,
      balanceAfter: -200000,
      credit: 200000,
    });
    expect(msg).toContain('dư');
    expect(msg).toContain('200.000đ');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. DebtNotifyService — gửi & ghi log
// ═══════════════════════════════════════════════════════════════════════════
describe('DebtNotifyService — notifyPayment', () => {
  beforeEach(() => {
      db.prepare("DELETE FROM debt_notifications WHERE customer_name LIKE '__NOTIFY_TEST_%' OR group_id LIKE 'CONV_%'").run();
  });

  it('gửi thành công + ghi log status=sent', async () => {
    const customerId = makeCustomer('sent');
    makeGroup(customerId, 'CONV_SENT');

    const res = await DebtNotifyService.notifyPayment({
      customerId,
      customerName: 'Test Sent',
      amount: 50000,
      balanceBefore: 100000,
      balanceAfter: 50000,
      source: 'TEST',
      transactionId: null,
    });

    expect(res.status).toBe('sent');

    const log = db
      .prepare('SELECT * FROM debt_notifications WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(customerId);
    expect(log.status).toBe('sent');
    expect(log.group_id).toBe('CONV_SENT');
    expect(log.content).toContain('Test Sent');
  });

  it('khách chưa liên kết nhóm → skipped, ghi log lý do', async () => {
    const customerId = makeCustomer('nogroup');
    const fetchMock = mockFetch(async () => jsonResponse({}));

    const res = await DebtNotifyService.notifyPayment({
      customerId,
      customerName: 'Test NoGroup',
      amount: 10000,
      balanceBefore: 10000,
      balanceAfter: 0,
    });

    expect(res.status).toBe('skipped');
    expect(res.error).toBe('NO_GROUP');
    expect(fetchMock).not.toHaveBeenCalled();

    const log = db
      .prepare('SELECT * FROM debt_notifications WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(customerId);
    expect(log.status).toBe('skipped');
  });

  it('lỗi API → failed, KHÔNG throw', async () => {
    const customerId = makeCustomer('failed');
    makeGroup(customerId, 'CONV_FAIL');

    // Provider mô phỏng bị ép kịch bản lỗi vĩnh viễn.
    const provider = ProviderFactory.getProvider('mock');
    provider.setGroupScenario('CONV_FAIL', 'permanent');

    const res = await DebtNotifyService.notifyPayment({
      customerId,
      customerName: 'Test Failed',
      amount: 10000,
      balanceBefore: 10000,
      balanceAfter: 0,
    });

    expect(res.status).toBe('failed');

    const log = db
      .prepare('SELECT * FROM debt_notifications WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(customerId);
    expect(log.status).toBe('failed');
    expect(log.error).toBeTruthy();
  });

  it('tắt thông báo → skipped, không gọi API', async () => {
    const customerId = makeCustomer('disabled');
    makeGroup(customerId, 'CONV_DISABLED');
    const fetchMock = mockFetch(async () => jsonResponse({}));

    setSetting('debt_notify_enabled', '0');
    const res = await DebtNotifyService.notifyPayment({
      customerId,
      amount: 10000,
      balanceBefore: 10000,
      balanceAfter: 0,
    });
    setSetting('debt_notify_enabled', '1');

    expect(res.status).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('idempotent: cùng transaction_id không gửi 2 lần', async () => {
    const customerId = makeCustomer('idem');
    makeGroup(customerId, 'CONV_IDEM');

    const provider = ProviderFactory.getProvider('mock');

    const payload = {
      customerId,
      customerName: 'Test Idem',
      amount: 10000,
      balanceBefore: 10000,
      balanceAfter: 0,
      transactionId: 987654321,
    };

    const r1 = await DebtNotifyService.notifyPayment(payload);
    const r2 = await DebtNotifyService.notifyPayment(payload);

    expect(r1.status).toBe('sent');
    expect(r2.status).toBe('skipped');
    expect(r2.error).toBe('ALREADY_NOTIFIED');

    // Provider mô phỏng đếm số tin đã "gửi" cho group này → phải đúng 1.
    // ⚠️ KHÔNG dùng `sentCount`: nó tích luỹ trên toàn provider nên bị ảnh
    //    hưởng bởi các test trước trong cùng file.
    const sentForGroup = provider
      .getOutbox()
      .filter((r) => r.groupId === 'CONV_IDEM');
    expect(sentForGroup.length).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. DebtNotifyService — lịch sử
// ═══════════════════════════════════════════════════════════════════════════
describe('DebtNotifyService — lịch sử', () => {
  it('listHistory trả về items + total', () => {
    const res = DebtNotifyService.listHistory({ limit: 10 });
    expect(res).toHaveProperty('items');
    expect(res).toHaveProperty('total');
    expect(Array.isArray(res.items)).toBe(true);
  });

  it('getSummary trả về số liệu', () => {
    const s = DebtNotifyService.getSummary();
    expect(typeof s.total).toBe('number');
    expect(typeof s.sent).toBe('number');
  });
});
