/**
 * Phase2KEventWiring — Nối sự kiện sổ công nợ của BeerPOS sang hợp đồng Phase 2K
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Biến "bút toán của BeerPOS" thành "loại event Phase 2K + dữ liệu đầy đủ"
 *  để hàng đợi (`debt_notification_jobs`) mang theo, và adapter
 *  `BeerZaloHubAdapter` đẩy đi.
 *
 * ⚠️ VÌ SAO CÓ MODULE NÀY:
 *  Có 4 nơi ghi bút toán (SePay, lệnh Zalo `+`/`-`, ghi tay trên UI, điều
 *  chỉnh/đảo). Nếu mỗi nơi tự ánh xạ loại bút toán → loại event, sẽ có 4
 *  bản ánh xạ và 4 chỗ lệch nhau. Quy tắc ở đây, MỘT chỗ.
 *
 * ⚠️ NGUYÊN TẮC:
 *  1. Không có bước nào "đoán" dấu của số tiền. Số tiền CÓ DẤU đến từ
 *     `signedAmount` trong ctx của transactional outbox — tức là từ chính
 *     `direction` mà ledger đã dùng để tính số dư. Một nguồn sự thật.
 *  2. Loại bút toán không có ánh xạ → KHÔNG tạo event (trả null).
 *  3. Provider không phải `beer_zalo_hub` → KHÔNG làm gì cả (hàm này chỉ
 *     phục vụ Phase 2K; các provider khác không cần dữ liệu này).
 *  4. Bật/tắt toàn cục: `beerzalohub_events_enabled` mặc định '0' (TẮT).
 *     Không có quyền tự bật gửi thật.
 */

const EventBuilder = require('../notify/provider/BeerZaloHubEventBuilder');
const { getSettingString } = require('../../utils/settings');

/**
 * Đọc tiêu đề thông báo từ cài đặt của người dùng.
 *
 * ⚠️ VÌ SAO tiêu đề đi KÈM sự kiện:
 *   Đây là CÀI ĐẶT của từng quán, không phải của hệ thống. Quán "Bia Tươi
 *   Gia Huy" muốn tiêu đề "Bia Tươi Gia Huy — Cập nhật công nợ", quán khác
 *   muốn tên riêng. Nếu BeerZaloHub tự đặt tiêu đề, nó sẽ nói tên quán
 *   của MỘT quán khác — lỗi mà khách đọc thấy ngay.
 *
 * ⚠️ VÌ SAO trả `null` khi chưa có cài đặt:
 *   Phía nhận có sẵn một tiêu đề mặc định. Gửi `null` nghĩa là "không có
 *   gì để nói", và phía nhận tự lo. Gửi chuỗi rỗng nghĩa là "tiêu đề rỗng",
 *   và đó là một nội dung sai.
 *
 * @returns {string|null}
 */
function readNotifyTitle() {
  const title = getSettingString('debt_notify_title', null);
  return title ? String(title).trim() || null : null;
}

/**
 * ⚠️ Provider factory được require LAZILY (trong hàm), không ở đầu file.
 *
 * Lý do: `provider/index.js` → `BeerZaloHubAdapter` → `Phase2KEventWiring`
 * → `provider/index.js` là một VÒNG require. Nếu require ở đầu file, khi
 * vòng này chạy, `provider/index.js` chưa export xong → `ProviderFactory`
 * sẽ là object RỖNG → `isBeerZaloHub()` ném lỗi "không phải hàm".
 *
 * Require trong hàm giải quyết đúng: tại thời điểm GỌI, module graph đã
 * hoàn tất và export đã đầy đủ.
 */

/**
 * Loại event Phase 2K theo (loại bút toán, phương thức thanh toán).
 *
 * ⚠️ `PAYMENT` là trường hợp KHÓ: cùng một loại bút toán vừa có thể đến từ
 * SePay vừa có thể do nhân viên ghi tay. Không thể phân biệt chỉ từ loại
 * bút toán → phải dựa vào `paymentMethod`.
 *
 * ⚠️ `OPENING_BALANCE`, `ORDER_DEBT` và `CREDIT` CỐ Ý KHÔNG CÓ ÁNH XẠ:
 *   - migrate số dư đầu kỳ không phải sự kiện khách hàng;
 *   - một đơn hàng trở thành nợ không phải là "thanh toán";
 *   - tiền khách chuyển DƯ không làm giảm công nợ của khách.
 */
const PHASE2K_EVENT_TYPE_BY_TRANSACTION_TYPE = {
  PAYMENT: 'PAYMENT_RECEIVED_SEPAY', // sẽ đổi theo paymentMethod
  MANUAL_DEBT: 'DEBT_CREATED',
  ADJUSTMENT: 'DEBT_ADJUSTED',
  REVERSAL: 'PAYMENT_REVERSED'
};

/**
 * Phương thức thanh toán → loại event PAYMENT tương ứng.
 */
const PAYMENT_EVENT_TYPE_BY_METHOD = {
  sepay: 'PAYMENT_RECEIVED_SEPAY',
  manual: 'PAYMENT_RECORDED_MANUALLY',
  command: 'PAYMENT_RECORDED_MANUALLY',
  driver_cash: 'PAYMENT_RECORDED_MANUALLY',
  pos: 'PAYMENT_RECORDED_MANUALLY',
  reconciliation: 'PAYMENT_RECORDED_MANUALLY'
};

/**
 * Phương thức thanh toán theo nguồn ghi bút toán của BeerPOS.
 *
 * ⚠️ `SYSTEM` là nguồn của SePay — nhưng KHÔNG phải nguồn DUY NHẤT: cron
 * đối soát cũng ghi bằng `SYSTEM`. Vì vậy nguồn ghi KHÔNG đủ để kết luận
 * "đây là SePay" — người gọi phải nói rõ bằng `paymentMethod`.
 *
 * ⚠️ `SEPAY` và `COMMAND` là nguồn dùng ở TẦNG THÔNG BÁO (không phải ở
 * tầng ledger): `DebtNotifyService` ghi job với `source` là nguồn mà
 * NGUỒN ĐÓ dùng để sinh thông báo — `SEPAY` cho thanh toán SePay, `COMMAND`
 * cho lệnh `+`/`-` từ Zalo. Không có hai khoá này thì job đi qua đường
 * dispatch sẽ bị gắn nhãn tiền mặt, và một thanh toán SePay sẽ thành
 * `PAYMENT_RECORDED_MANUALLY` — tin nhắn sai nhãn cho khách.
 */
const PAYMENT_METHOD_BY_SOURCE = {
  SYSTEM: 'sepay',
  SEPAY: 'sepay',
  MANUAL_UI: 'manual',
  ZALO: 'command',
  COMMAND: 'command',
  // BeerZaloHub chỉ có template cho `sepay`/`manual`/`command`; `driver_cash`
  // bị tiếp nhận (202) nhưng không dựng được tin (job 202/tx 693, 2026-12-30).
  // Nguồn gốc vẫn truy vết qua `source=DRIVER_CASH`.
  DRIVER_CASH: 'manual',
  POS: 'pos',
  RECONCILIATION: 'reconciliation',
  MIGRATION: 'migration'
};

/**
 * Chuẩn hoá nguồn ghi bút toán về phương thức thanh toán.
 *
 * @param {string|null} source
 * @returns {string|null}
 */
function paymentMethodForSource(source) {
  if (!source) return null;
  return PAYMENT_METHOD_BY_SOURCE[String(source).toUpperCase()] || null;
}

/**
 * Chuẩn hoá paymentMethod về tập BeerZaloHub có template.
 * Người gọi truyền tường minh 'driver_cash' (DriverCashService) cũng phải
 * về 'manual' — nếu không job ghi `driver_cash` và lại mất tin.
 */
function normalizePaymentMethod(method) {
  if (!method) return null;
  const m = String(method).trim().toLowerCase();
  if (!m) return null;
  if (m === 'driver_cash' || m === 'drivercash' || m === 'cash') return 'manual';
  return m;
}

/**
 * Suy ra loại event Phase 2K.
 *
 * @param {object} params
 * @param {string} params.transactionType
 * @param {string|null} [params.paymentMethod]
 * @param {string|null} [params.source]
 * @returns {string|null}
 */
function resolvePhase2kEventType({ transactionType, paymentMethod = null, source = null }) {
  const type = String(transactionType || '').toUpperCase();
  const method = paymentMethod || paymentMethodForSource(source);

  if (type === 'PAYMENT') {
    return PAYMENT_EVENT_TYPE_BY_METHOD[method] || 'PAYMENT_RECORDED_MANUALLY';
  }

  return PHASE2K_EVENT_TYPE_BY_TRANSACTION_TYPE[type] || null;
}

/**
 * Provider hiện tại có phải BeerZaloHub không?
 *
 * ⚠️ Sau CP11 chỉ còn MỘT provider thật: `beer_zalo_hub`. Chuỗi fallback
 * `beer_zalo_hub_with_fallback` đã bị gỡ khỏi runtime, nên không còn nhánh
 * nào cần dữ liệu Phase 2K ngoài BeerZaloHub.
 *
 * @returns {boolean}
 */
function isBeerZaloHubProvider() {
  try {
    // Lazy require — xem giải thích ở đầu file.
    const ProviderFactory = require('../notify/provider');
    return ProviderFactory.isBeerZaloHub();
  } catch (_) {
    return false;
  }
}

/**
 * Đọc cờ bật/tắt toàn cục cho việc đẩy sự kiện sang BeerZaloHub.
 *
 * ⚠️ Mặc định '0' (TẮT) — Phase 2K là giai đoạn thử nghiệm.
 *
 * @returns {boolean}
 */
function isPhase2kEventsEnabled() {
  try {
    // Lazy require — xem giải thích ở đầu file.
    const db = require('../../../database');
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(
      'beerzalohub_events_enabled'
    );
    return !!(row && String(row.value) === '1');
  } catch (_) {
    return false;
  }
}

/**
 * Dựng dữ liệu Phase 2K cho một job thông báo.
 *
 * ⚠️ Hàm này trả về `null` khi:
 *   - provider hiện tại KHÔNG phải `beer_zalo_hub` (các provider khác không
 *     cần dữ liệu này, và việc điền vào chỉ là rác);
 *   - cờ `beerzalohub_events_enabled` đang TẮT;
 *   - loại bút toán không có ánh xạ sang event Phase 2K.
 *
 * @param {object} ctx - ctx của transactional outbox (từ DebtLedgerService)
 * @param {object} [opts]
 * @param {string} [opts.transactionType] - ghi đè loại bút toán
 * @param {string} [opts.paymentMethod] - ghi đè phương thức thanh toán
 * @param {string} [opts.phase2kEventType] - ghi đè loại event (đã biết trước)
 * @returns {object|null} các trường để ghi vào `debt_notification_jobs`
 */
function buildPhase2kJobFields(ctx = {}, opts = {}) {
  if (!isBeerZaloHubProvider()) return null;
  if (!isPhase2kEventsEnabled()) return null;

  const transactionType = opts.transactionType || ctx.transactionType || null;
  const source = ctx.source || null;
  const paymentMethod = normalizePaymentMethod(opts.paymentMethod || paymentMethodForSource(source));
  const phase2kEventType =
    opts.phase2kEventType || resolvePhase2kEventType({ transactionType, paymentMethod, source });

  if (!phase2kEventType) return null;

  return {
    transactionType,
    phase2kEventType,
    paymentMethod,
    occurredAt: ctx.occurredAt || null,
    businessDate: ctx.businessDate || null,
    note: ctx.description || ctx.note || null
  };
}

/**
 * Dựng event Phase 2K từ một job của hàng đợi.
 *
 * ⚠️ Đây là cầu nối GIỮA job và adapter. Adapter gọi hàm này khi job mang
 * đủ dữ liệu Phase 2K; nếu job cũ (không có cột Phase 2K) thì dựng từ
 * `transaction_type` + `source`.
 *
 * @param {object} job - một dòng của `debt_notification_jobs`
 * @returns {object|null}
 */
function buildPhase2kEventFromJob(job = {}) {
  const transactionType = job.transaction_type || null;
  const source = job.source || null;
  const paymentMethod = normalizePaymentMethod(job.payment_method || paymentMethodForSource(source));
  const phase2kEventType =
    job.phase2k_event_type ||
    resolvePhase2kEventType({ transactionType, paymentMethod, source });

  if (!phase2kEventType) return null;

  /**
   * ⚠️ `amount` phải tuân theo đúng quy ước hợp đồng Phase 2K:
   *   balanceAfter = balanceBefore + direction * amount
   * với direction = -1 cho thanh toán (giảm nợ) và +1 cho DEBT_CREATED /
   * PAYMENT_REVERSED (tăng nợ).
   *
   * Ngoại lệ DUY NHẤT là `DEBT_ADJUSTED`: quy ước của nó là
   *   amount = balanceBefore - balanceAfter
   * (dương khi giảm nợ, âm khi tăng nợ) — vẫn là MỘT phương trình, không
   * phải hai.
   *
   * Vì vậy số tiền ở đây luôn là giá trị TUYỆT ĐỐI, và dấu được quyết định
   * bởi LOẠI EVENT — không phải bởi hướng của bút toán.
   */
  /**
   * ⚠️ `let`, KHÔNG phải `const`: nhánh DEBT_ADJUSTED bên dưới gán lại.
   *
   * ⚠️ VÌ SAO `const` ở đây là MỘT LỖI NGẦM:
   *   Gán lại một `const` trong file KHÔNG ở strict mode KHÔNG ném lỗi — nó
   *   bị BỎ QUA âm thầm. Nghĩa là nhánh điều chỉnh chạy nhưng không có tác
   *   dụng gì, và `amount` vẫn là số tiền thô (dương) thay vì số tiền
   *   THEO QUY ƯỚC HỢP ĐỒNG (có dấu). Phía nhận kiểm tra tính nhất quán
   *   sổ cái → event bị từ chối (400) → thông báo điều chỉnh không tới
   *   khách. ESLint bắt được (`no-const-assign`).
   */
  let amount = Number(job.amount) || 0;
  const balanceBefore = job.balance_before ?? null;
  const balanceAfter = job.balance_after ?? null;

  if (phase2kEventType === 'DEBT_ADJUSTED') {
    /**
     * Điều chỉnh: amount = balanceBefore - balanceAfter (dương khi giảm nợ).
     */
    if (
      typeof balanceBefore === 'number' &&
      typeof balanceAfter === 'number'
    ) {
      amount = Math.round((balanceBefore - balanceAfter) * 100) / 100;
    }
  }

  return EventBuilder.buildEvent({
    eventType: phase2kEventType,
    customerId: job.customer_id,
    customerName: job.customer_name || null,
    transactionId: job.transaction_id,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType,
    source,
    paymentMethod,
    occurredAt: job.occurred_at || null,
    businessDate: job.business_date || null,
    note: job.note || null,
    title: readNotifyTitle(),
    fallbackTransactionId: job.idempotency_key || null
  });
}

module.exports = {
  PHASE2K_EVENT_TYPE_BY_TRANSACTION_TYPE,
  PAYMENT_EVENT_TYPE_BY_METHOD,
  PAYMENT_METHOD_BY_SOURCE,
  paymentMethodForSource,
  normalizePaymentMethod,
  resolvePhase2kEventType,
  isBeerZaloHubProvider,
  isPhase2kEventsEnabled,
  buildPhase2kJobFields,
  buildPhase2kEventFromJob,
  readNotifyTitle
};
