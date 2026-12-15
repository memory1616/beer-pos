/**
 * THÔNG BÁO VỎ THẤT LẠC QUA ZALO (KEG_LOST)
 * ─────────────────────────────────────────────────────────────────────────────
 * Kiểm:
 *   1. Một lần đối soát CÓ thất lạc tạo job `keg_lost` mang đủ số liệu vỏ.
 *   2. Không thất lạc → KHÔNG tạo job.
 *   3. Adapter BeerZaloHub dựng được sự kiện `KEG_LOST` từ chính dòng job đó,
 *      và sự kiện đó KHÔNG có `transaction` (vỏ không phải công nợ).
 *   4. Job vỏ KHÔNG đi nhầm vào đường dựng sự kiện công nợ.
 *   5. Chạy lại (retry) KHÔNG tạo job thứ hai (idempotent).
 */
process.env.NODE_ENV = 'test';

const db = require('../database');
const KegLossNotifyService = require('../src/services/keg/KegLossNotifyService');
const { BeerZaloHubAdapter } = require('../src/services/notify/provider/BeerZaloHubAdapter');

jest.setTimeout(20000);

const SETTINGS = [
  'debt_notify_provider',
  'beerzalohub_events_enabled',
  'keg_lost_notify_enabled'
];

const saved = {};
const createdJobs = [];

function setSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));
}

/** Một dòng `keg_reconciliations` đã commit (đủ các cột service đọc). */
function reconciliationRow(overrides = {}) {
  const id = overrides.id ?? Math.floor(Date.now() % 1000000) + 800000;
  return {
    id,
    delivery_id: 1024,
    sale_id: 2048,
    customer_id: 9,
    customer_name: 'Quán Bảy Mập',
    driver_username: 'taixe01',
    holding_before: 120,
    delivered_kegs: 150,
    returned_empty: 100,
    full_in_stock: 158,
    total_after: 170,
    full_after: 158,
    lost_kegs: 12,
    status: 'LOST',
    note: null,
    created_at: '2026-12-15 13:15:00',
    ...overrides
  };
}

function readJob(jobId) {
  return db.prepare('SELECT * FROM debt_notification_jobs WHERE id = ?').get(jobId);
}

beforeAll(() => {
  SETTINGS.forEach((k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    saved[k] = row ? row.value : null;
  });

  setSetting('debt_notify_provider', 'beer_zalo_hub');
  setSetting('beerzalohub_events_enabled', '1');
  setSetting('keg_lost_notify_enabled', '1');
});

afterAll(() => {
  SETTINGS.forEach((k) => {
    if (saved[k] === null || saved[k] === undefined) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    } else {
      setSetting(k, saved[k]);
    }
  });
  for (const id of createdJobs) {
    try {
      db.prepare('DELETE FROM debt_notification_jobs WHERE id = ?').run(id);
    } catch (_) {
      /* ignore */
    }
  }
});

describe('KegLossNotifyService', () => {
  test('có thất lạc → tạo job keg_lost mang đủ số liệu vỏ', () => {
    const row = reconciliationRow();
    const res = KegLossNotifyService.notifyLostKegs(row);

    expect(res).toBeTruthy();
    expect(res.success).toBe(true);
    expect(res.jobId).toBeTruthy();
    createdJobs.push(res.jobId);

    const job = readJob(res.jobId);
    expect(job.event_type).toBe('keg_lost');
    expect(job.phase2k_event_type).toBe('KEG_LOST');
    expect(job.keg_lost_kegs).toBe(12);
    expect(job.keg_holding_before).toBe(120);
    expect(job.keg_delivered_kegs).toBe(150);
    expect(job.keg_returned_empty).toBe(100);
    expect(job.keg_full_in_stock).toBe(158);
    expect(job.keg_delivery_id).toBe(1024);
    expect(job.keg_reconciliation_id).toBe(row.id);
    expect(job.keg_driver_username).toBe('taixe01');
    // transaction_id là id đối soát → khoá danh tính của sự kiện.
    expect(job.transaction_id).toBe(row.id);
  });

  test('không thất lạc → KHÔNG tạo job', () => {
    const row = reconciliationRow({ status: 'OK', lost_kegs: 0 });
    const res = KegLossNotifyService.notifyLostKegs(row);
    expect(res).toBeNull();
  });

  test('đang tắt → không tạo job', () => {
    setSetting('keg_lost_notify_enabled', '0');
    try {
      const res = KegLossNotifyService.notifyLostKegs(reconciliationRow());
      expect(res).toEqual({ success: true, status: 'skipped', error: 'DISABLED' });
    } finally {
      setSetting('keg_lost_notify_enabled', '1');
    }
  });

  test('provider không phải BeerZaloHub → không tạo job (tránh tin rỗng)', () => {
    setSetting('debt_notify_provider', 'mock');
    try {
      const res = KegLossNotifyService.notifyLostKegs(reconciliationRow({ id: 833001 }));
      expect(res).toEqual({ success: true, status: 'skipped', error: 'PROVIDER_NOT_BEERZALOHUB' });
    } finally {
      setSetting('debt_notify_provider', 'beer_zalo_hub');
    }
  });

  test('chạy lại cùng bản ghi → không tạo job thứ hai (idempotent)', () => {
    const row = reconciliationRow({ id: 812345 });
    const first = KegLossNotifyService.notifyLostKegs(row);
    if (first.jobId) createdJobs.push(first.jobId);

    const second = KegLossNotifyService.notifyLostKegs(row);

    expect(second.success).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(second.jobId).toBe(first.jobId);

    const count = db
      .prepare('SELECT COUNT(*) AS n FROM debt_notification_jobs WHERE keg_reconciliation_id = ?')
      .get(812345).n;
    expect(count).toBe(1);
  });
});

describe('Adapter BeerZaloHub dựng sự kiện KEG_LOST', () => {
  const adapter = new BeerZaloHubAdapter({
    client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) }
  });

  test('job vỏ → sự kiện KEG_LOST, KHÔNG có transaction', () => {
    const row = reconciliationRow({ id: 822001 });
    const res = KegLossNotifyService.notifyLostKegs(row);
    if (res.jobId) createdJobs.push(res.jobId);

    const job = readJob(res.jobId);

    const event = adapter.buildEventFromJob({
      customerId: job.customer_id,
      customerName: job.customer_name,
      transactionId: job.transaction_id,
      eventType: job.event_type,
      phase2kEventType: job.phase2k_event_type,
      kegLostKegs: job.keg_lost_kegs,
      kegHoldingBefore: job.keg_holding_before,
      kegDeliveredKegs: job.keg_delivered_kegs,
      kegReturnedEmpty: job.keg_returned_empty,
      kegFullInStock: job.keg_full_in_stock,
      kegDeliveryId: job.keg_delivery_id,
      kegReconciliationId: job.keg_reconciliation_id,
      driverUsername: job.keg_driver_username,
      occurredAt: job.occurred_at
    });

    expect(event).toBeTruthy();
    expect(event.eventType).toBe('KEG_LOST');
    expect(event.transaction).toBeUndefined();
    expect(event.keg.lostKegs).toBe(12);
    expect(event.keg.holdingBefore).toBe(120);
    expect(event.reference.deliveryId).toBe('1024');
    // eventId deterministic theo id đối soát.
    expect(event.eventId).toBe(`beerpos:KEG_LOST:tx:822001`);
  });

  test('job công nợ thường KHÔNG bị hiểu thành vỏ', () => {
    const event = adapter.buildKegLostEventFromJob({
      customerId: '9',
      eventType: 'payment',
      transactionId: 555,
      amount: 100000
    });
    expect(event).toBeNull();
  });
});
