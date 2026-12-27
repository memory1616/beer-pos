/**
 * PHASE 2K — JOB PHẢI MANG ĐỦ DỮ LIỆU SỰ KIỆN
 * ─────────────────────────────────────────────────────────────────────────────
 * LỖI ĐANG GẶP (production, job 48):
 *
 *   last_error = "Không đủ dữ liệu để dựng sự kiện Phase 2K"
 *   last_error_code = INVALID_CONTENT
 *   provider = beer_zalo_hub
 *   transaction_type = NULL, phase2k_event_type = NULL, payment_method = NULL
 *
 * NGUYÊN NHÂN GỐC:
 *   `Phase2KWiring.buildPhase2kJobFields()` suy ra loại event Phase 2K từ
 *   `transaction_type` (+ `source`). Nhưng nhiều đường gọi tạo job KHÔNG
 *   truyền `transaction_type` → wiring không suy ra được loại event → trả
 *   `null` → job được ghi vào DB KHÔNG có cột Phase 2K nào.
 *
 *   Lỗi này chỉ lộ ra MUỘN, ở worker, khi adapter dựng event từ job → và
 *   lúc đó nó là lỗi VĨNH VIỄN (retryable = false) → thông báo KHÔNG BAO
 *   GIỜ được gửi.
 *
 * PHẠM VI TEST:
 *   1. Job "ghi nợ tay" qua lệnh Zalo (`-`) mang đủ dữ liệu Phase 2K.
 *   2. Job "thanh toán" mang đủ dữ liệu Phase 2K.
 *   3. Job SePay mang đúng nhãn `sepay` (chuyển khoản), không phải tiền mặt.
 *   4. Adapter dựng được event từ chính dòng job đó (không lỗi nữa).
 */
process.env.NODE_ENV = 'test';

const db = require('../../database');
const DebtNotifyService = require('../../src/services/debt/DebtNotifyService');
const DebtPaymentService = require('../../src/services/debt/DebtPaymentService');
const Phase2KWiring = require('../../src/services/debt/Phase2KEventWiring');
const { BeerZaloHubAdapter } = require('../../src/services/notify/provider/BeerZaloHubAdapter');

jest.setTimeout(20000);

// ── Fixture ──────────────────────────────────────────────────────────────────

const SETTINGS = [
  'debt_notify_provider',
  'beerzalohub_events_enabled',
  'debt_notify_enabled',
  'debt_notify_manual_debt',
  'debt_notify_title'
];

const saved = {};
const createdCustomers = [];
const createdJobs = [];

function setSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));
}

function makeCustomer() {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(`__PHASE2K_PAYLOAD_${Date.now()}_${createdCustomers.length + 1}`);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function readJob(jobId) {
  return db.prepare('SELECT * FROM debt_notification_jobs WHERE id = ?').get(jobId);
}

beforeAll(() => {
  SETTINGS.forEach((k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    saved[k] = row ? row.value : null;
  });

  // Provider BeerZaloHub + cờ Phase 2K BẬT → job phải mang dữ liệu sự kiện.
  setSetting('debt_notify_provider', 'beer_zalo_hub');
  setSetting('beerzalohub_events_enabled', '1');
  setSetting('debt_notify_enabled', '1');
  setSetting('debt_notify_manual_debt', '1');
  setSetting('debt_notify_title', 'Bia Tươi Gia Huy — Cập nhật công nợ');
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
  for (const id of createdCustomers) {
    try {
      db.prepare('DELETE FROM debt_notification_jobs WHERE customer_id = ?').run(id);
      db.prepare('DELETE FROM debt_transactions WHERE customer_id = ?').run(id);
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    } catch (_) {
      /* ignore */
    }
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. Lệnh `-` (ghi nợ tay) — job phải mang đủ dữ liệu Phase 2K
// ═════════════════════════════════════════════════════════════════════════════
describe('Job lệnh `-` (ghi nợ tay) mang dữ liệu Phase 2K', () => {
  test('job có transaction_type + phase2k_event_type + payment_method', () => {
    const custId = makeCustomer();

    const res = DebtNotifyService.enqueueManualDebtNotification({
      customerId: custId,
      customerName: 'Khách Lệnh',
      transactionId: 991001,
      amount: 130000,
      balanceBefore: 940000,
      balanceAfter: 1070000,
      source: 'COMMAND'
    });

    expect(res.success).toBe(true);
    expect(res.jobId).toBeTruthy();
    createdJobs.push(res.jobId);

    const job = readJob(res.jobId);
    expect(job.transaction_type).toBe('MANUAL_DEBT');
    expect(job.phase2k_event_type).toBe('DEBT_CREATED');
    expect(job.payment_method).toBe('command');
  });

  test('adapter dựng được event từ chính dòng job đó', () => {
    const custId = makeCustomer();

    const res = DebtNotifyService.enqueueManualDebtNotification({
      customerId: custId,
      customerName: 'Khách Lệnh',
      transactionId: 991002,
      amount: 130000,
      balanceBefore: 940000,
      balanceAfter: 1070000,
      source: 'COMMAND'
    });
    expect(res.success).toBe(true);
    createdJobs.push(res.jobId);

    const job = readJob(res.jobId);

    // Đây là chỗ lỗi "Không đủ dữ liệu để dựng sự kiện Phase 2K" xảy ra.
    const event = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: job.customer_id,
      customer_name: job.customer_name,
      transaction_id: job.transaction_id,
      amount: job.amount,
      balance_before: job.balance_before,
      balance_after: job.balance_after,
      transaction_type: job.transaction_type,
      source: job.source,
      payment_method: job.payment_method,
      phase2k_event_type: job.phase2k_event_type,
      occurred_at: job.occurred_at,
      business_date: job.business_date,
      note: job.note
    });

    expect(event).toBeTruthy();
    expect(event.eventType).toBe('DEBT_CREATED');
    expect(event.transaction.transactionId).toBe('991002');
    expect(event.metadata.paymentMethod).toBe('command');

    // Adapter thật cũng phải dựng được event (không rơi vào nhánh lỗi).
    const adapter = new BeerZaloHubAdapter({ client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) } });
    const built = adapter.buildEventFromJob({
      customerId: job.customer_id,
      customerName: job.customer_name,
      transactionId: job.transaction_id,
      amount: job.amount,
      balanceBefore: job.balance_before,
      balanceAfter: job.balance_after,
      transactionType: job.transaction_type,
      source: job.source,
      paymentMethod: job.payment_method,
      phase2kEventType: job.phase2k_event_type,
      occurredAt: job.occurred_at,
      businessDate: job.business_date,
      note: job.note
    });
    expect(built).toBeTruthy();
    expect(built.eventType).toBe('DEBT_CREATED');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. Job thanh toán — mang đủ dữ liệu Phase 2K
// ═════════════════════════════════════════════════════════════════════════════
describe('Job thanh toán mang dữ liệu Phase 2K', () => {
  test('thanh toán ghi tay → PAYMENT_RECORDED_MANUALLY', () => {
    const custId = makeCustomer();

    const res = DebtNotifyService.enqueuePaymentNotification({
      customerId: custId,
      customerName: 'Khách Trả Tiền',
      transactionId: 991003,
      amount: 100000,
      applied: 100000,
      credit: 0,
      balanceBefore: 500000,
      balanceAfter: 400000,
      source: 'MANUAL_UI'
    });

    expect(res.success).toBe(true);
    createdJobs.push(res.jobId);

    const job = readJob(res.jobId);
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(job.payment_method).toBe('manual');
  });

  test('thanh toán SePay → PAYMENT_RECEIVED_SEPAY + nhãn "chuyển khoản"', () => {
    const custId = makeCustomer();

    const res = DebtNotifyService.enqueuePaymentNotification({
      customerId: custId,
      customerName: 'Khách SePay',
      transactionId: 991004,
      amount: 600000,
      applied: 600000,
      credit: 0,
      balanceBefore: 600000,
      balanceAfter: 0,
      source: 'SEPAY'
    });

    expect(res.success).toBe(true);
    createdJobs.push(res.jobId);

    const job = readJob(res.jobId);
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECEIVED_SEPAY');
    expect(job.payment_method).toBe('sepay');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2b. ĐƯỜNG THẬT CỦA UI SỔ CÔNG NỢ — DebtPaymentService.recordPayment
//
// LỖI ĐANG GẶP (production 2026-12-07, job của "Tuấn Khanh - Tân Biên"):
//
//   last_error = "Không đủ dữ liệu để dựng sự kiện Phase 2K"
//   provider = beer_zalo_hub, amount = 1.460.000đ
//   transaction_type = NULL, phase2k_event_type = NULL, payment_method = NULL
//
// NGUYÊN NHÂN GỐC:
//   `DebtPaymentService.recordPayment` (đường "admin thu tiền tay" trên UI
//   Sổ công nợ) gọi `buildPaymentNotificationPayload` mà KHÔNG truyền
//   `transactionType` → `buildPhase2kJobFields` không suy ra được loại event
//   → trả `null` → job được ghi KHÔNG có cột Phase 2K nào → worker dựng
//   event thất bại với lỗi VĨNH VIỄN → thông báo KHÔNG BAO GIỜ tới khách.
//
// ⚠️ VÌ SAO TEST Ở TRÊN KHÔNG BẮT ĐƯỢC LỖI NÀY:
//   `enqueuePaymentNotification` có sẵn fallback
//   `opts.transactionType || TRANSACTION_TYPES.PAYMENT` → nên nó LUÔN ra
//   dữ liệu Phase 2K đầy đủ. Nhưng `DebtPaymentService` không gọi hàm đó —
//   nó gọi `buildPaymentNotificationPayload` (đường transactional outbox),
//   và hàm này KHÔNG có fallback.
// ═════════════════════════════════════════════════════════════════════════════
describe('DebtPaymentService.recordPayment (thu tiền tay trên UI) mang dữ liệu Phase 2K', () => {
  /** Tạo khách có công nợ để thu tiền được. */
  function makeCustomerWithDebt(amount) {
    const custId = makeCustomer();
    db.prepare(
      `INSERT INTO debt_transactions
         (customer_id, transaction_type, amount, direction, reference_type,
          balance_before, balance_after, description, created_at)
       VALUES (?, 'MANUAL_DEBT', ?, 'INCREASE', 'NONE', 0, ?, 'Ghi nợ tay test', CURRENT_TIMESTAMP)`
    ).run(custId, amount, amount);
    return custId;
  }

  test('job thu tiền tay có transaction_type + phase2k_event_type + payment_method', () => {
    const custId = makeCustomerWithDebt(1460000);

    const res = DebtPaymentService.recordPayment({
      customerId: custId,
      amount: 1460000,
      user: { username: 'admin', role: 'ADMIN' },
      note: 'Thu tiền tay'
    });

    expect(res.success).toBe(true);
    expect(res.transactionId).toBeTruthy();

    // Job được tạo trong CÙNG transaction với bút toán (outbox).
    const job = db
      .prepare('SELECT * FROM debt_notification_jobs WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(custId);
    expect(job).toBeTruthy();
    createdJobs.push(job.id);

    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(job.payment_method).toBe('manual');
  });

  test('adapter dựng được event từ job của UI Sổ công nợ', () => {
    const custId = makeCustomerWithDebt(1460000);

    const res = DebtPaymentService.recordPayment({
      customerId: custId,
      amount: 1460000,
      user: { username: 'admin', role: 'ADMIN' },
      note: 'Thu tiền tay'
    });
    expect(res.success).toBe(true);

    const job = db
      .prepare('SELECT * FROM debt_notification_jobs WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(custId);
    expect(job).toBeTruthy();
    createdJobs.push(job.id);

    // Đây là chỗ lỗi "Không đủ dữ liệu để dựng sự kiện Phase 2K" xảy ra.
    const adapter = new BeerZaloHubAdapter({ client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) } });
    const built = adapter.buildEventFromJob({
      customerId: job.customer_id,
      customerName: job.customer_name,
      transactionId: job.transaction_id,
      amount: job.amount,
      balanceBefore: job.balance_before,
      balanceAfter: job.balance_after,
      transactionType: job.transaction_type,
      source: job.source,
      paymentMethod: job.payment_method,
      phase2kEventType: job.phase2k_event_type,
      occurredAt: job.occurred_at,
      businessDate: job.business_date,
      note: job.note
    });

    expect(built).toBeTruthy();
    expect(built.eventType).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(built.metadata.paymentMethod).toBe('manual');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Wiring — suy ra loại event từ loại bút toán
// ═════════════════════════════════════════════════════════════════════════════
describe('Phase2KWiring — suy ra loại event', () => {
  test('MANUAL_DEBT → DEBT_CREATED', () => {
    expect(
      Phase2KWiring.resolvePhase2kEventType({
        transactionType: 'MANUAL_DEBT',
        paymentMethod: 'command',
        source: 'COMMAND'
      })
    ).toBe('DEBT_CREATED');
  });

  test('PAYMENT + sepay → PAYMENT_RECEIVED_SEPAY', () => {
    expect(
      Phase2KWiring.resolvePhase2kEventType({
        transactionType: 'PAYMENT',
        paymentMethod: 'sepay',
        source: 'SEPAY'
      })
    ).toBe('PAYMENT_RECEIVED_SEPAY');
  });

  test('PAYMENT + manual → PAYMENT_RECORDED_MANUALLY', () => {
    expect(
      Phase2KWiring.resolvePhase2kEventType({
        transactionType: 'PAYMENT',
        paymentMethod: 'manual',
        source: 'MANUAL_UI'
      })
    ).toBe('PAYMENT_RECORDED_MANUALLY');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. REGRESSION 2026-12-19 — job SePay chuyển DƯ (applied=0, credit>0)
//
// Production job 130 của "Bia Bụi - Suối Đá": 180.000đ vào lúc khách đang
// có số dư 0 → applied = 0, credit = 180.000. Không có bút toán PAYMENT,
// nên fallback của DebtSepayService tạo job với transaction_id = NULL.
// Adapter dựng event từ transaction_id → null → lỗi VĨNH VIỄN
// "Không đủ dữ liệu để dựng sự kiện Phase 2K".
// ═════════════════════════════════════════════════════════════════════════════
describe('Phase2K — thanh toán SePay chuyển DƯ không có bút toán PAYMENT', () => {
  test('job có idempotency_key ổn định vẫn dựng được event khi thiếu transaction_id', () => {
    const custId = makeCustomer();

    const event = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: custId,
      customer_name: 'Bia Bụi - Suối Đá',
      transaction_id: null,
      amount: 180000,
      balance_before: 0,
      balance_after: -180000,
      transaction_type: 'PAYMENT',
      source: 'SEPAY',
      payment_method: 'sepay',
      phase2k_event_type: 'PAYMENT_RECEIVED_SEPAY',
      idempotency_key: 'payment:ts:1797676829697:cust:19:grp:4914292402801048552'
    });

    expect(event).toBeTruthy();
    expect(event.eventType).toBe('PAYMENT_RECEIVED_SEPAY');
    expect(event.transaction.transactionId).toBe('payment:ts:1797676829697:cust:19:grp:4914292402801048552');
    expect(event.transaction.amount).toBe(180000);
    expect(event.transaction.balanceAfter).toBe(-180000);
  });

  test('adapter cũng dựng được event từ dòng job khuyết transaction_id', () => {
    const custId = makeCustomer();
    const adapter = new BeerZaloHubAdapter({
      client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) }
    });

    const built = adapter.buildEventFromJob({
      customerId: custId,
      customerName: 'Bia Bụi - Suối Đá',
      transactionId: null,
      amount: 180000,
      balanceBefore: 0,
      balanceAfter: -180000,
      transactionType: 'PAYMENT',
      source: 'SEPAY',
      paymentMethod: 'sepay',
      phase2kEventType: 'PAYMENT_RECEIVED_SEPAY',
      idempotencyKey: 'payment:ts:1797676829697:cust:19:grp:4914292402801048552'
    });

    expect(built).toBeTruthy();
    expect(built.transaction.transactionId).toBe('payment:ts:1797676829697:cust:19:grp:4914292402801048552');
  });

  test('không có transaction_id và idempotency_key → vẫn từ chối dựng event', () => {
    const custId = makeCustomer();

    const event = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: custId,
      transaction_id: null,
      amount: 180000,
      transaction_type: 'PAYMENT',
      phase2k_event_type: 'PAYMENT_RECEIVED_SEPAY',
      idempotency_key: null
    });

    expect(event).toBeNull();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. DEBT_ADJUSTED — số tiền THEO QUY ƯỚC HỢP ĐỒNG (có dấu)
// ═════════════════════════════════════════════════════════════════════════════
describe('Phase2KWiring — DEBT_ADJUSTED dùng số tiền có dấu', () => {
  test('điều chỉnh GIẢM nợ → amount ÂM (balanceAfter > balanceBefore)', () => {
    const custId = makeCustomer();

    const event = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: custId,
      transaction_id: 991010,
      transaction_type: 'ADJUSTMENT',
      phase2k_event_type: 'DEBT_ADJUSTED',
      amount: 400000,
      balance_before: 1000000,
      balance_after: 1400000
    });

    expect(event).toBeTruthy();
    expect(event.eventType).toBe('DEBT_ADJUSTED');

    /**
     * Quy ước hợp đồng: amount = balanceBefore - balanceAfter
     * → 1.000.000 - 1.400.000 = -400.000 (ÂM: điều chỉnh TĂNG nợ).
     *
     * Phía nhận kiểm tra: balanceAfter = balanceBefore + (-1) * amount
     * → 1.000.000 + 400.000 = 1.400.000 ✓
     */
    expect(event.transaction.amount).toBe(-400000);

    const direction = -1;
    const expected = event.transaction.balanceBefore + direction * event.transaction.amount;
    expect(Math.abs(expected - event.transaction.balanceAfter)).toBeLessThanOrEqual(0.01);
  });

  test('điều chỉnh GIẢM nợ → amount DƯƠNG (balanceAfter < balanceBefore)', () => {
    const custId = makeCustomer();

    const event = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: custId,
      transaction_id: 991011,
      transaction_type: 'ADJUSTMENT',
      phase2k_event_type: 'DEBT_ADJUSTED',
      amount: 400000,
      balance_before: 1000000,
      balance_after: 600000
    });

    expect(event).toBeTruthy();
    expect(event.transaction.amount).toBe(400000);

    const direction = -1;
    const expected = event.transaction.balanceBefore + direction * event.transaction.amount;
    expect(Math.abs(expected - event.transaction.balanceAfter)).toBeLessThanOrEqual(0.01);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. Quick-entry chọn hình thức nhận tiền → nhãn thông báo Phase 2K theo lựa chọn
// ═════════════════════════════════════════════════════════════════════════════
describe('Quick-entry — paymentMethod điều khiển nhãn thông báo', () => {
  function withJob(method, assertJob) {
    const custId = makeCustomer();
    db.prepare(
      `INSERT INTO debt_transactions
         (customer_id, transaction_type, amount, direction, reference_type,
          balance_before, balance_after, description, created_at)
       VALUES (?, 'MANUAL_DEBT', ?, 'INCREASE', 'NONE', 0, ?, 'Nợ tay test', CURRENT_TIMESTAMP)`
    ).run(custId, 500000, 500000);

    const DebtCommandService = require('../../src/services/debt/DebtCommandService');
    const result = DebtCommandService.handleMessage({
      messageId: `qe_method_${Date.now()}_${createdCustomers.length}`,
      groupId: `manual:${custId}`,
      senderId: 'admin',
      senderRole: 'ADMIN',
      content: '+200',
      customerId: custId,
      platform: 'manual',
      source: 'MANUAL_UI',
      paymentMethod: method
    });

    expect(result.success).toBe(true);
    expect(result.data.paymentMethod).toBe(
      method && method !== 'unknown' ? method : 'command'
    );

    const job = db
      .prepare('SELECT * FROM debt_notification_jobs WHERE customer_id = ? ORDER BY id DESC LIMIT 1')
      .get(custId);
    expect(job).toBeTruthy();
    createdJobs.push(job.id);
    assertJob(job);
  }

  test('mặc định (không chọn) → PAYMENT_RECORDED_MANUALLY + command', () => {
    withJob(undefined, (job) => {
      expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
      expect(job.payment_method).toBe('command');
    });
  });

  test('chọn manual → PAYMENT_RECORDED_MANUALLY + manual', () => {
    withJob('manual', (job) => {
      expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
      expect(job.payment_method).toBe('manual');
    });
  });

  test('chọn sepay → PAYMENT_RECEIVED_SEPAY + sepay', () => {
    withJob('sepay', (job) => {
      expect(job.phase2k_event_type).toBe('PAYMENT_RECEIVED_SEPAY');
      expect(job.payment_method).toBe('sepay');
    });
  });
});
