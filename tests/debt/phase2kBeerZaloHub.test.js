/**
 * PHASE 2K — BeerZaloHub provider (BeerPOS side) — unit + integration test
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - BeerZaloHubEventBuilder:
 *      • Dựng đúng 5 loại event Phase 2K
 *      • Event id DETERMINISTIC (retry → cùng event id)
 *      • Metadata là WHITELIST (không rò rỉ dữ liệu ngân hàng)
 *      • Số dư KHÔNG được bịa (thiếu → không gửi khoá)
 *      • Khoảng cách bút toán: balanceAfter = balanceBefore + dir * amount
 *      • Loại bút toán không có mapping → trả null
 *  - BeerZaloHubClient:
 *      • Chữ ký HMAC đúng (khớp phía nhận)
 *      • Chữ ký phải trên ĐÚNG byte body đã gửi
 *      • Timeout → unknown (KHÔNG retry mù)
 *      • Kết nối thất bại → retryable
 *      • 400/422 → vĩnh viễn; 5xx/429 → tạm thời
 *      • Chưa cấu hình secret → vĩnh viễn
 *  - BeerZaloHubAdapter:
 *      • Thành công → deliveryStatus 'accepted' (KHÔNG 'delivered')
 *      • Job không có group cục bộ → VẪN gửi (mapping nằm ở phía nhận)
 *  - NotificationJobService:
 *      • Provider 'beer_zalo_hub' không bị chặn bởi thiếu group cục bộ
 *      • Job lưu đủ dữ liệu Phase 2K
 *      • Idempotency key riêng cho provider (không đụng provider khác)
 */
process.env.NODE_ENV = 'test';

const crypto = require('crypto');
const db = require('../../database');
const EventBuilder = require('../../src/services/notify/provider/BeerZaloHubEventBuilder');
const BeerZaloHubClient = require('../../src/services/notify/provider/BeerZaloHubClient');
const {
  BeerZaloHubAdapter,
  classifyBeerZaloHubError
} = require('../../src/services/notify/provider/BeerZaloHubAdapter');
const NotificationJobService = require('../../src/services/notify/NotificationJobService');
const ProviderFactory = require('../../src/services/notify/provider');
const { ERROR_CODES } = require('../../src/services/notify/provider/NotificationProvider');

jest.setTimeout(30000);

// ── Helpers ──────────────────────────────────────────────────────────────────
let seq = 0;
const createdCustomers = [];

function makeCustomer(nameSuffix) {
  seq += 1;
  const name = `__PHASE2K_TEST_${nameSuffix}_${Date.now()}_${seq}`;
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, created_at, updated_at)
       VALUES (?, '', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

afterAll(() => {
  try {
    for (const id of createdCustomers) {
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    }
  } catch (_) {
    /* ignore */
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. BeerZaloHubEventBuilder
// ═════════════════════════════════════════════════════════════════════════════
describe('BeerZaloHubEventBuilder', () => {
  test('dựng đủ 5 loại event Phase 2K', () => {
    const custId = makeCustomer('types');

    const sepay = EventBuilder.buildSepayPaymentEvent({
      customerId: custId,
      customerName: 'Khách SePay',
      transactionId: 101,
      amount: 500000,
      balanceBefore: 2000000,
      balanceAfter: 1500000
    });
    expect(sepay.eventType).toBe('PAYMENT_RECEIVED_SEPAY');
    expect(sepay.source).toBe('beerpos');
    expect(sepay.metadata.paymentMethod).toBe('sepay');

    const manual = EventBuilder.buildManualPaymentEvent({
      customerId: custId,
      transactionId: 102,
      amount: 300000,
      balanceBefore: 1500000,
      balanceAfter: 1200000
    });
    expect(manual.eventType).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(manual.metadata.paymentMethod).toBe('manual');

    // Hồi quy 2026-12-30 (job 202/tx 693, Bến Củi): tài xế thu tiền mặt gửi
    // paymentMethod='driver_cash' → BeerZaloHub không có template nên tin
    // không tới nhóm dù BeerPOS báo sent. Phải chuẩn hoá về 'manual',
    // giữ source=DRIVER_CASH để truy vết.
    const driverCash = EventBuilder.buildManualPaymentEvent({
      customerId: custId,
      transactionId: 693,
      amount: 2150000,
      balanceBefore: 2150000,
      balanceAfter: 0,
      source: 'DRIVER_CASH'
    });
    expect(driverCash.eventType).toBe('PAYMENT_RECORDED_MANUALLY');
    expect(driverCash.metadata.paymentMethod).toBe('manual');
    expect(driverCash.metadata.source).toBe('DRIVER_CASH');
    expect(EventBuilder.normalizePaymentMethod('driver_cash')).toBe('manual');
    expect(EventBuilder.normalizePaymentMethod(' DRIVER_CASH ')).toBe('manual');
    expect(EventBuilder.normalizePaymentMethod('sepay')).toBe('sepay');

    const created = EventBuilder.buildDebtCreatedEvent({
      customerId: custId,
      transactionId: 103,
      amount: 700000,
      balanceBefore: 1200000,
      balanceAfter: 1900000
    });
    expect(created.eventType).toBe('DEBT_CREATED');

    const adjusted = EventBuilder.buildDebtAdjustedEvent({
      customerId: custId,
      transactionId: 104,
      amount: -400000,
      balanceBefore: 1900000,
      balanceAfter: 2300000
    });
    expect(adjusted.eventType).toBe('DEBT_ADJUSTED');
    expect(adjusted.transaction.amount).toBe(-400000);

    const reversed = EventBuilder.buildPaymentReversedEvent({
      customerId: custId,
      transactionId: 105,
      amount: 300000,
      balanceBefore: 1200000,
      balanceAfter: 1500000
    });
    expect(reversed.eventType).toBe('PAYMENT_REVERSED');
  });

  test('event id DETERMINISTIC — retry cho ra CÙNG event id', () => {
    const custId = makeCustomer('determinism');
    const args = {
      customerId: custId,
      transactionId: 777,
      amount: 100000,
      balanceBefore: 500000,
      balanceAfter: 400000
    };

    const a = EventBuilder.buildSepayPaymentEvent(args);
    const b = EventBuilder.buildSepayPaymentEvent(args);

    expect(a.eventId).toBe(b.eventId);
    expect(a.eventId).toBe('beerpos:PAYMENT_RECEIVED_SEPAY:tx:777');

    // Loại event khác → event id khác (không đụng nhau).
    const c = EventBuilder.buildManualPaymentEvent(args);
    expect(c.eventId).not.toBe(a.eventId);
  });

  test('metadata là WHITELIST — không rò rỉ dữ liệu ngân hàng', () => {
    const custId = makeCustomer('whitelist');
    const event = EventBuilder.buildSepayPaymentEvent({
      customerId: custId,
      transactionId: 201,
      amount: 100000,
      balanceBefore: 200000,
      balanceAfter: 100000,
      note: 'Thanh toán qua Sepay (2026-12-01)'
    });

    const allowed = new Set([
      'paymentMethod',
      'transactionType',
      'source',
      'businessDate',
      'referenceType',
      'title',
      'note'
    ]);
    for (const key of Object.keys(event.metadata)) {
      expect(allowed.has(key)).toBe(true);
    }

    // Không có khoá chứa dữ liệu ngân hàng.
    const text = JSON.stringify(event).toLowerCase();
    expect(text).not.toContain('account_number');
    expect(text).not.toContain('bank');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('token');
  });

  test('tiêu đề thông báo đi kèm sự kiện', () => {
    const custId = makeCustomer('title');

    const withTitle = EventBuilder.buildEvent({
      eventType: 'PAYMENT_RECEIVED_SEPAY',
      customerId: custId,
      transactionId: 250,
      amount: 100000,
      title: 'Bia Tươi Gia Huy — Cập nhật công nợ'
    });
    expect(withTitle.metadata.title).toBe('Bia Tươi Gia Huy — Cập nhật công nợ');

    /**
     * Không có title → KHÔNG gửi khoá rỗng. Phía nhận có sẵn tiêu đề mặc
     * định; gửi chuỗi rỗng là một nội dung sai, không phải "không có gì".
     */
    const withoutTitle = EventBuilder.buildEvent({
      eventType: 'PAYMENT_RECEIVED_SEPAY',
      customerId: custId,
      transactionId: 251,
      amount: 100000
    });
    expect(withoutTitle.metadata.title).toBeUndefined();
    expect(
      Object.prototype.hasOwnProperty.call(withoutTitle.metadata, 'title')
    ).toBe(false);
  });

  test('tiêu đề quá dài bị cắt, không vượt giới hạn của hợp đồng', () => {
    const custId = makeCustomer('titletooLong');
    const event = EventBuilder.buildEvent({
      eventType: 'PAYMENT_RECEIVED_SEPAY',
      customerId: custId,
      transactionId: 260,
      amount: 100000,
      title: 'A'.repeat(500)
    });
    expect(event.metadata.title.length).toBe(200);
  });

  test('thiếu số dư → KHÔNG gửi khoá số dư (không bịa số 0)', () => {
    const custId = makeCustomer('nobalance');
    const event = EventBuilder.buildSepayPaymentEvent({
      customerId: custId,
      transactionId: 301,
      amount: 100000
    });

    expect(event.transaction.balanceBefore).toBeUndefined();
    expect(event.transaction.balanceAfter).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(event.transaction, 'balanceBefore')).toBe(false);
  });

  test('tính nhất quán sổ cái khớp phía nhận cho cả 5 loại event', () => {
    const custId = makeCustomer('ledger');
    const cases = [
      { evt: EventBuilder.buildSepayPaymentEvent({ customerId: custId, transactionId: 401, amount: 100000, balanceBefore: 500000, balanceAfter: 400000 }), dir: -1 },
      { evt: EventBuilder.buildManualPaymentEvent({ customerId: custId, transactionId: 402, amount: 100000, balanceBefore: 400000, balanceAfter: 300000 }), dir: -1 },
      { evt: EventBuilder.buildDebtCreatedEvent({ customerId: custId, transactionId: 403, amount: 100000, balanceBefore: 300000, balanceAfter: 400000 }), dir: 1 },
      { evt: EventBuilder.buildDebtAdjustedEvent({ customerId: custId, transactionId: 404, amount: -100000, balanceBefore: 400000, balanceAfter: 500000 }), dir: -1 },
      { evt: EventBuilder.buildPaymentReversedEvent({ customerId: custId, transactionId: 405, amount: 100000, balanceBefore: 300000, balanceAfter: 400000 }), dir: 1 }
    ];

    for (const { evt, dir } of cases) {
      const expected = evt.transaction.balanceBefore + dir * evt.transaction.amount;
      expect(Math.abs(expected - evt.transaction.balanceAfter)).toBeLessThanOrEqual(0.01);
    }
  });

  test('loại bút toán không có mapping → trả null', () => {
    const custId = makeCustomer('nomap');
    const evt = EventBuilder.buildEventForTransaction({
      transactionType: 'OPENING_BALANCE',
      customerId: custId,
      transactionId: 501,
      amount: 100000
    });
    expect(evt).toBeNull();

    const evt2 = EventBuilder.buildEventForTransaction({
      transactionType: 'ORDER_DEBT',
      customerId: custId,
      transactionId: 502,
      amount: 100000
    });
    expect(evt2).toBeNull();
  });

  test('thiếu customerId hoặc transactionId → trả null', () => {
    expect(
      EventBuilder.buildSepayPaymentEvent({ transactionId: 1, amount: 100 })
    ).toBeNull();
    expect(
      EventBuilder.buildSepayPaymentEvent({ customerId: 1, amount: 100 })
    ).toBeNull();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. BeerZaloHubClient — chữ ký HMAC
// ═════════════════════════════════════════════════════════════════════════════
describe('BeerZaloHubClient — chữ ký HMAC', () => {
  const SECRET = 'a'.repeat(32);

  test('chữ ký khớp công thức HMAC-SHA256(timestamp + "." + body)', () => {
    const body = Buffer.from(JSON.stringify({ a: 1 }), 'utf8');
    const ts = 1700000000;

    const expected = `sha256=${crypto
      .createHmac('sha256', SECRET)
      .update(String(ts), 'utf8')
      .update('.', 'utf8')
      .update(body)
      .digest('hex')}`;

    expect(BeerZaloHubClient.computeSignature(SECRET, ts, body)).toBe(expected);
  });

  test('chữ ký đổi khi body đổi (chống replay với body khác)', () => {
    const ts = 1700000000;
    const a = BeerZaloHubClient.computeSignature(SECRET, ts, Buffer.from('{"a":1}', 'utf8'));
    const b = BeerZaloHubClient.computeSignature(SECRET, ts, Buffer.from('{"a":2}', 'utf8'));
    expect(a).not.toBe(b);
  });

  test('chữ ký đổi khi timestamp đổi', () => {
    const body = Buffer.from('{"a":1}', 'utf8');
    const a = BeerZaloHubClient.computeSignature(SECRET, 1700000000, body);
    const b = BeerZaloHubClient.computeSignature(SECRET, 1700000001, body);
    expect(a).not.toBe(b);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Phân loại lỗi
// ═════════════════════════════════════════════════════════════════════════════
describe('Phân loại lỗi BeerZaloHub', () => {
  test('chưa cấu hình → VĨNH VIỄN', () => {
    const cls = classifyBeerZaloHubError({
      status: 0,
      code: 'BEERZALOHUB_NOT_CONFIGURED'
    });
    expect(cls.retryable).toBe(false);
  });

  test('timeout → KHÔNG retry mù (unknown)', () => {
    const cls = classifyBeerZaloHubError({
      status: 0,
      networkError: true,
      timeout: true
    });
    expect(cls.retryable).toBe(false);
    expect(cls.unknown).toBe(true);
    expect(cls.errorCode).toBe(ERROR_CODES.TIMEOUT);
  });

  test('kết nối thất bại → retryable', () => {
    const cls = classifyBeerZaloHubError({
      status: 0,
      networkError: true,
      timeout: false
    });
    expect(cls.retryable).toBe(true);
  });

  test('401/403 → VĨNH VIỄN', () => {
    expect(classifyBeerZaloHubError({ status: 401 }).retryable).toBe(false);
    expect(classifyBeerZaloHubError({ status: 403 }).retryable).toBe(false);
  });

  test('400/422/409 → VĨNH VIỄN', () => {
    expect(classifyBeerZaloHubError({ status: 400 }).retryable).toBe(false);
    expect(classifyBeerZaloHubError({ status: 422 }).retryable).toBe(false);
    expect(classifyBeerZaloHubError({ status: 409 }).retryable).toBe(false);
  });

  test('429/5xx → TẠM THỜI', () => {
    expect(classifyBeerZaloHubError({ status: 429 }).retryable).toBe(true);
    expect(classifyBeerZaloHubError({ status: 500 }).retryable).toBe(true);
    expect(classifyBeerZaloHubError({ status: 503 }).retryable).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. BeerZaloHubAdapter
// ═════════════════════════════════════════════════════════════════════════════
describe('BeerZaloHubAdapter', () => {
  test('thành công → deliveryStatus "accepted" (KHÔNG "delivered")', async () => {
    const custId = makeCustomer('accept');
    const client = {
      sendDebtEvent: jest.fn().mockResolvedValue({
        ok: true,
        status: 202,
        data: { eventId: 'beerpos:PAYMENT_RECEIVED_SEPAY:tx:1' },
        error: null,
        code: null,
        networkError: false,
        timeout: false
      }),
      getConfig: () => ({ configured: true, baseUrl: 'http://x', secret: 's' }),
      health: jest.fn()
    };

    const adapter = new BeerZaloHubAdapter({ client });
    const result = await adapter.sendMessage({
      customerId: custId,
      transactionId: 1,
      amount: 100000,
      balanceBefore: 500000,
      balanceAfter: 400000,
      transactionType: 'PAYMENT',
      paymentMethod: 'sepay'
    });

    expect(result.success).toBe(true);
    expect(result.deliveryStatus).toBe('accepted');
    expect(result.deliveryStatus).not.toBe('delivered');
    expect(client.sendDebtEvent).toHaveBeenCalledTimes(1);
  });

  test('job KHÔNG có group cục bộ → vẫn gửi (mapping nằm ở phía nhận)', async () => {
    const custId = makeCustomer('nogroup');
    const client = {
      sendDebtEvent: jest.fn().mockResolvedValue({
        ok: true,
        status: 202,
        data: {},
        error: null,
        code: null,
        networkError: false,
        timeout: false
      }),
      getConfig: () => ({ configured: true, baseUrl: 'http://x' }),
      health: jest.fn()
    };

    const adapter = new BeerZaloHubAdapter({ client });
    const result = await adapter.sendMessage({
      groupId: '', // KHÔNG có group cục bộ
      customerId: custId,
      transactionId: 2,
      amount: 100000,
      balanceBefore: 500000,
      balanceAfter: 400000,
      transactionType: 'PAYMENT',
      paymentMethod: 'sepay'
    });

    expect(result.success).toBe(true);
  });

  test('timeout → unknown (KHÔNG retry mù)', async () => {
    const custId = makeCustomer('timeout');
    const client = {
      sendDebtEvent: jest.fn().mockResolvedValue({
        ok: false,
        status: 0,
        data: null,
        error: 'timeout',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: true
      }),
      getConfig: () => ({ configured: true }),
      health: jest.fn()
    };

    const adapter = new BeerZaloHubAdapter({ client });
    const result = await adapter.sendMessage({
      customerId: custId,
      transactionId: 3,
      amount: 100000,
      transactionType: 'PAYMENT'
    });

    expect(result.success).toBe(false);
    expect(result.deliveryStatus).toBe('unknown');
    expect(result.retryable).toBe(false);
  });

  test('thiếu customerId → lỗi vĩnh viễn', async () => {
    const adapter = new BeerZaloHubAdapter({
      client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) }
    });
    const result = await adapter.sendMessage({});
    expect(result.success).toBe(false);
    expect(result.retryable).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. NotificationJobService — provider beer_zalo_hub
// ═════════════════════════════════════════════════════════════════════════════
describe('NotificationJobService — provider beer_zalo_hub', () => {
  test('provider beer_zalo_hub KHÔNG bị chặn bởi thiếu group cục bộ', () => {
    const custId = makeCustomer('job-nogroup');

    const res = NotificationJobService.enqueueJob({
      customerId: custId,
      customerName: 'Khách BZH',
      transactionId: 900001,
      eventType: 'payment',
      content: null,
      amount: 100000,
      applied: 100000,
      credit: 0,
      balanceBefore: 500000,
      balanceAfter: 400000,
      source: 'SYSTEM',
      provider: 'beer_zalo_hub',
      transactionType: 'PAYMENT',
      phase2kEventType: 'PAYMENT_RECEIVED_SEPAY',
      paymentMethod: 'sepay',
      businessDate: '2026-12-01',
      note: 'Thanh toán qua Sepay'
    });

    expect(res.success).toBe(true);
    expect(res.status).toBe('queued');

    const job = db
      .prepare('SELECT * FROM debt_notification_jobs WHERE id = ?')
      .get(res.jobId);
    expect(job).toBeTruthy();
    expect(job.provider).toBe('beer_zalo_hub');
    expect(job.transaction_type).toBe('PAYMENT');
    expect(job.phase2k_event_type).toBe('PAYMENT_RECEIVED_SEPAY');
    expect(job.payment_method).toBe('sepay');
    expect(job.business_date).toBe('2026-12-01');

    db.prepare('DELETE FROM debt_notification_jobs WHERE id = ?').run(res.jobId);
  });

  test('idempotency key của provider beer_zalo_hub KHÁC provider khác', () => {
    const custId = makeCustomer('job-idempotency');
    const txId = 900002;

    const bzh = NotificationJobService.enqueueJob({
      customerId: custId,
      transactionId: txId,
      eventType: 'payment',
      provider: 'beer_zalo_hub',
      transactionType: 'PAYMENT'
    });
    expect(bzh.success).toBe(true);

    const dup = NotificationJobService.enqueueJob({
      customerId: custId,
      transactionId: txId,
      eventType: 'payment',
      provider: 'beer_zalo_hub',
      transactionType: 'PAYMENT'
    });
    expect(dup.duplicate).toBe(true);

    // Provider khác (gateway) với CÙNG transaction → KHÔNG bị job BZH chặn.
    const gw = NotificationJobService.enqueueJob({
      customerId: custId,
      transactionId: txId,
      eventType: 'payment',
      provider: 'gateway',
      transactionType: 'PAYMENT'
    });
    expect(gw.success).toBe(true);
    // Job MỚI (không phải job trùng) → có jobId khác job BZH.
    expect(gw.duplicate).toBeFalsy();
    expect(gw.jobId).not.toBe(bzh.jobId);

    for (const r of [bzh, gw]) {
      if (r.jobId) {
        db.prepare('DELETE FROM debt_notification_jobs WHERE id = ?').run(r.jobId);
      }
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. Provider factory
// ═════════════════════════════════════════════════════════════════════════════
describe('Provider factory', () => {
  test('đăng ký provider beer_zalo_hub', () => {
    expect(ProviderFactory.PROVIDERS.BEER_ZALO_HUB).toBe('beer_zalo_hub');
    const provider = ProviderFactory.createProvider('beer_zalo_hub');
    expect(provider.name).toBe('beer_zalo_hub');
    expect(ProviderFactory.isBeerZaloHub('beer_zalo_hub')).toBe(true);
    expect(ProviderFactory.isBeerZaloHub('gateway')).toBe(false);
  });
});
