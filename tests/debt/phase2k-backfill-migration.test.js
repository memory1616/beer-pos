/**
 * Migration 076 — Backfill dữ liệu sự kiện Phase 2K cho job cũ
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH:
 *  Job ghi vào `debt_notification_jobs` mà KHÔNG có dữ liệu Phase 2K
 *  (`transaction_type` / `phase2k_event_type` / `payment_method` = NULL) →
 *  worker dựng event thất bại với lỗi VĨNH VIỄN → thông báo không bao giờ
 *  tới khách.
 *
 * PHẠM VI TEST:
 *  1. Job thiếu dữ liệu → được điền lại từ `debt_transactions`.
 *  2. Job ĐÃ có dữ liệu → KHÔNG bị ghi đè.
 *  3. Job không trỏ tới bút toán thật → giữ nguyên NULL (không bịa).
 *  4. Loại bút toán không có ánh xạ → giữ nguyên NULL (không bịa).
 *  5. Idempotent — chạy hai lần cho cùng kết quả.
 */
process.env.NODE_ENV = 'test';

const db = require('../../database');
const migration = require('../../database/migrations/076_backfill_phase2k_notification_job_event_data');

jest.setTimeout(20000);

let seq = 0;
const createdCustomers = [];
const createdTransactions = [];
const createdJobs = [];

function makeCustomer() {
  seq += 1;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(`__PHASE2K_BACKFILL_${Date.now()}_${seq}`);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeTransaction(customerId, transactionType, source) {
  const info = db
    .prepare(
      `INSERT INTO debt_transactions
         (customer_id, transaction_type, amount, direction, balance_before, balance_after,
          source, created_at)
       VALUES (?, ?, 100000, 'DECREASE', 500000, 400000, ?, CURRENT_TIMESTAMP)`
    )
    .run(customerId, transactionType, source);
  createdTransactions.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeJob(customerId, transactionId, overrides = {}) {
  const info = db
    .prepare(
      `INSERT INTO debt_notification_jobs
         (customer_id, transaction_id, event_type, provider, status, amount,
          balance_before, balance_after, source, idempotency_key,
          transaction_type, phase2k_event_type, payment_method)
       VALUES (?, ?, 'payment', 'beer_zalo_hub', 'failed', 100000, 500000, 400000, ?,
               ?, ?, ?, ?)`
    )
    .run(
      customerId,
      transactionId,
      overrides.source ?? 'MANUAL_UI',
      `__PHASE2K_BACKFILL_JOB_${Date.now()}_${seq}`,
      overrides.transactionType ?? null,
      overrides.eventType ?? null,
      overrides.paymentMethod ?? null
    );
  createdJobs.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function readJob(id) {
  return db.prepare('SELECT * FROM debt_notification_jobs WHERE id = ?').get(id);
}

afterAll(() => {
  for (const id of createdJobs) {
    try {
      db.prepare('DELETE FROM debt_notification_jobs WHERE id = ?').run(id);
    } catch (_) {
      /* ignore */
    }
  }
  for (const id of createdTransactions) {
    try {
      db.prepare('DELETE FROM debt_transactions WHERE id = ?').run(id);
    } catch (_) {
      /* ignore */
    }
  }
  for (const id of createdCustomers) {
    try {
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    } catch (_) {
      /* ignore */
    }
  }
});

describe('Migration 076 — backfill dữ liệu sự kiện Phase 2K', () => {
  test('job lệnh `-` thiếu dữ liệu → được điền lại từ bút toán', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'MANUAL_DEBT', 'MANUAL_UI');
    const jobId = makeJob(custId, txId, { source: 'COMMAND' });

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBe('MANUAL_DEBT');
    expect(job.phase2k_event_type).toBe('DEBT_CREATED');
    /**
     * `source` của job là 'COMMAND' (lệnh Zalo) → nhãn 'command'.
     * `source` của bút toán là 'MANUAL_UI' → chỉ là dự phòng.
     */
    expect(job.payment_method).toBe('command');
  });

  test('job thanh toán SePay → PAYMENT_RECEIVED_SEPAY + nhãn "chuyển khoản"', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'PAYMENT', 'SYSTEM');
    const jobId = makeJob(custId, txId, { source: 'SEPAY' });

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECEIVED_SEPAY');
    expect(job.payment_method).toBe('sepay');
  });

  /**
   * `source` của JOB được ưu tiên hơn `source` của bút toán.
   *
   * Trên production đã thấy rõ: job `source=COMMAND` ↔ bút toán
   * `source=MANUAL_UI`. Nếu lấy source của bút toán thì lệnh Zalo sẽ bị
   * gắn nhãn "ghi tay" (manual) — nhãn sai cho khách.
   */
  test('source của JOB được ưu tiên hơn source của bút toán', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'PAYMENT', 'MANUAL_UI');
    const jobId = makeJob(custId, txId, { source: 'COMMAND' });

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.payment_method).toBe('command');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
  });

  test('job ĐÃ có dữ liệu → KHÔNG bị ghi đè', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'MANUAL_DEBT', 'MANUAL_UI');
    const jobId = makeJob(custId, txId, {
      source: 'COMMAND',
      transactionType: 'PAYMENT',
      eventType: 'PAYMENT_RECORDED_MANUALLY',
      paymentMethod: 'manual'
    });

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(job.payment_method).toBe('manual');
  });

  test('job không trỏ tới bút toán thật → giữ nguyên NULL (không bịa)', () => {
    const custId = makeCustomer();
    const jobId = makeJob(custId, null);

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBeNull();
    expect(job.phase2k_event_type).toBeNull();
    expect(job.payment_method).toBeNull();
  });

  test('loại bút toán không có ánh xạ → giữ nguyên NULL (không bịa)', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'ORDER_DEBT', 'POS');
    const jobId = makeJob(custId, txId);

    migration.up(db);

    const job = readJob(jobId);
    expect(job.transaction_type).toBeNull();
    expect(job.phase2k_event_type).toBeNull();
    expect(job.payment_method).toBeNull();
  });

  test('idempotent — chạy hai lần cho cùng kết quả', () => {
    const custId = makeCustomer();
    const txId = makeTransaction(custId, 'MANUAL_DEBT', 'MANUAL_UI');
    const jobId = makeJob(custId, txId, { source: 'COMMAND' });

    migration.up(db);
    const first = readJob(jobId);

    migration.up(db);
    const second = readJob(jobId);

    expect(second.transaction_type).toBe(first.transaction_type);
    expect(second.phase2k_event_type).toBe(first.phase2k_event_type);
    expect(second.payment_method).toBe(first.payment_method);
  });
});
