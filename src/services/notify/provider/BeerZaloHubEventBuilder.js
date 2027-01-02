/**
 * BeerZaloHubEventBuilder — Dựng event Phase 2K cho BeerZaloHub
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Biến "sự thật nghiệp vụ" của BeerPOS (một bút toán sổ công nợ) thành ĐÚNG
 *  hợp đồng event mà BeerZaloHub chấp nhận.
 *
 * ⚠️ VÌ SAO FILE NÀY TỒN TẠI:
 *  Hợp đồng event là HỢP ĐỒNG giữa hai hệ thống. Nó phải nằm ở MỘT chỗ,
 *  và phải được kiểm thử. Nếu mỗi nơi dựng payload riêng, hợp đồng sẽ trôi
 *  dạt vào 5 biến thể khác nhau trong 5 tháng tới.
 *
 * ⚠️ NGUYÊN TẮC: KHÔNG SUY DIỄN
 *  1. `balanceBefore` / `balanceAfter` chỉ được gửi khi BeerPOS THỰC SỰ có.
 *     Không có → không gửi (không gửi `0`, không gửi số âm đoán).
 *  2. Không gửi thông tin ngân hàng (số tài khoản, tên người gửi, raw
 *     payload SePay), API key hay token. Metadata là WHITELIST.
 *  3. `customerId` là STRING — BeerPOS lưu INTEGER, nhưng việc ép kiểu phải
 *     xảy ra ở RANH GIỚI một cách tường minh, không xảy ra âm thầm bên
 *     trong BeerZaloHub.
 *
 * ⚠️ HỢP ĐỒNG (giữ nguyên tên để không phá Phase 2B):
 *   {
 *     eventId, eventType, source, occurredAt,
 *     customer: { customerId, customerName },
 *     transaction: { transactionId, amount, balanceBefore?, balanceAfter?, currency },
 *     metadata: { paymentMethod?, transactionType?, source?, businessDate?, referenceType?, title?, note? }
 *   }
 */

/**
 * Nguồn event — BeerZaloHub chỉ chấp nhận đúng giá trị này.
 * Nó là một phần của ràng buộc UNIQUE(source, event_id) phía nhận.
 */
const SOURCE = 'beerpos';

/**
 * Currency — Phase 2B/2K chỉ dùng VND.
 */
const CURRENCY = 'VND';

/**
 * 5 loại event Phase 2K.
 */
const EVENT_TYPES = {
  PAYMENT_RECEIVED_SEPAY: 'PAYMENT_RECEIVED_SEPAY',
  PAYMENT_RECORDED_MANUALLY: 'PAYMENT_RECORDED_MANUALLY',
  DEBT_CREATED: 'DEBT_CREATED',
  DEBT_ADJUSTED: 'DEBT_ADJUSTED',
  PAYMENT_REVERSED: 'PAYMENT_REVERSED',
  /**
   * Vỏ thất lạc tại khách. KHÔNG phải sự kiện công nợ: không có `amount`,
   * không có số dư, không có bút toán. Nó đi cùng hàng đợi thông báo để
   * tới được nhóm Zalo của khách.
   */
  KEG_LOST: 'KEG_LOST',
  /**
   * Nhắc khuyến mãi cuối tháng. KHÔNG phải sự kiện công nợ, không transaction.
   * Mang block `promo` với số liệu tại thời điểm gửi.
   */
  PROMO_REMINDER: 'PROMO_REMINDER'
};

/**
 * Loại bút toán của BeerPOS → loại event Phase 2K.
 *
 * ⚠️ `OPENING_BALANCE` và `ORDER_DEBT` CỐ Ý KHÔNG CÓ MAPPING:
 *   - migrate số dư đầu kỳ không phải sự kiện khách hàng cần nhận tin;
 *   - một đơn hàng trở thành nợ không phải là "thanh toán".
 * Ánh xạ chúng sẽ sinh ra một tin nhắn nói về điều không xảy ra.
 *
 * ⚠️ `CREDIT` cũng không có mapping:
 *   Tiền khách chuyển DƯ (nợ lại hệ thống) KHÔNG phải thay đổi công nợ của
 *   khách theo hướng giảm — số dư đã âm. Tin nhắn "đã nhận 2.000.000đ" khi
 *   số dư là âm sẽ SAI. Bút toán CREDIT chỉ là hiện thứ trung gian của
 *   luồng SePay và không sinh thông báo riêng.
 */
const EVENT_TYPE_BY_TRANSACTION_TYPE = {
  PAYMENT: EVENT_TYPES.PAYMENT_RECORDED_MANUALLY,
  MANUAL_DEBT: EVENT_TYPES.DEBT_CREATED,
  ADJUSTMENT: EVENT_TYPES.DEBT_ADJUSTED,
  REVERSAL: EVENT_TYPES.PAYMENT_REVERSED
};

/**
 * Bảng dấu của bút toán → dấu của số dư công nợ.
 *
 * Khớp với `LEDGER_DIRECTION_BY_EVENT_TYPE` phía BeerZaloHub:
 *   balanceAfter = balanceBefore + direction * amount
 */
const BALANCE_DIRECTION_BY_EVENT_TYPE = {
  [EVENT_TYPES.PAYMENT_RECEIVED_SEPAY]: -1,
  [EVENT_TYPES.PAYMENT_RECORDED_MANUALLY]: -1,
  [EVENT_TYPES.PAYMENT_REVERSED]: 1,
  [EVENT_TYPES.DEBT_CREATED]: 1,
  [EVENT_TYPES.DEBT_ADJUSTED]: -1
};

/**
 * Nguồn ghi bút toán của BeerPOS → `paymentMethod` trong metadata.
 *
 * ⚠️ Đây là metadata KHÔNG NHẠY CẢM: nó nói "sự kiện này đến từ đâu", không
 * nói "ai đã chuyển tiền và qua tài khoản nào".
 *
 * ⚠️ `SEPAY` và `COMMAND` là nguồn dùng ở TẦNG THÔNG BÁO (không phải ở tầng
 * ledger) — xem giải thích cùng bảng trong `Phase2KEventWiring`.
 */
/**
 * ⚠️ `DRIVER_CASH` → `'manual'` (KHÔNG phải `'driver_cash'`):
 *   BeerZaloHub chỉ có template cho `sepay` / `manual` / `command`.
 *   Gửi `paymentMethod: 'driver_cash'` (2026-12-30, job 202 / tx 693,
 *   khách Bến Củi 2.150.000đ) → BeerZaloHub tiếp nhận (202) nhưng không
 *   dựng được tin → tin không tới nhóm Zalo dù BeerPOS báo "Đã gửi".
 *   Thu tiền mặt tại điểm giao về bản chất là nhân viên/tài xế ghi tay
 *   một khoản tiền mặt — cùng nhóm template `manual`. Nguồn gốc vẫn
 *   truy vết được qua `metadata.source = 'DRIVER_CASH'`.
 */
const PAYMENT_METHOD_BY_SOURCE = {
  SYSTEM: 'sepay',
  SEPAY: 'sepay',
  MANUAL_UI: 'manual',
  ZALO: 'command',
  COMMAND: 'command',
  DRIVER_CASH: 'manual',
  POS: 'pos',
  RECONCILIATION: 'reconciliation',
  MIGRATION: 'migration'
};

/**
 * Chuẩn hoá `paymentMethod` về tập giá trị BeerZaloHub có template.
 * `driver_cash` (và mọi biến thể hoa/thường, khoảng trắng) → `manual`.
 * Chỉ áp dụng ở ranh giới gửi sang BeerZaloHub; `source` giữ nguyên
 * `DRIVER_CASH` để truy vết nghiệp vụ.
 *
 * @param {string|null} method
 * @returns {string|null}
 */
function normalizePaymentMethod(method) {
  if (!method) return null;
  const m = String(method).trim().toLowerCase();
  if (!m) return null;
  if (m === 'driver_cash' || m === 'drivercash' || m === 'cash') return 'manual';
  return m;
}

/**
 * Chuẩn hoá số tiền về 2 chữ số thập phân (VND là đơn vị nguyên).
 * @param {number} value
 * @returns {number}
 */
function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Cắt ngắn một chuỗi, không cắt giữa ký tự UTF-16 lứt.
 * @param {string} value
 * @param {number} max
 * @returns {string}
 */
function truncate(value, max) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  return text.slice(0, max);
}

/**
 * Một số là "số dư dùng được" khi nó là số hữu hạn.
 * @param {unknown} value
 * @returns {boolean}
 */
function isUsableBalance(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Chuẩn hoá `occurredAt` về đúng định dạng ISO 8601 có múi giờ mà BeerZaloHub
 * chấp nhận (`YYYY-MM-DDTHH:MM:SS[.sss](Z|±HH:MM)`).
 *
 * ⚠️ `AuditService.businessTimestamp()` của BeerPOS trả về giờ Việt Nam
 * dạng `YYYY-MM-DD HH:MM:SS` (dấu cách, không múi giờ). Gửi thẳng chuỗi này
 * sẽ bị BeerZaloHub từ chối HTTP 400 (`VALIDATION_ERROR`). Phải gắn đúng
 * `T` và offset `+07:00` (KHÔNG gắn `Z` vì chuỗi nguồn là giờ VN).
 *
 * @param {string|null|undefined} raw
 * @returns {string}
 */
function normalizeOccurredAt(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
        return trimmed;
      }
      const vnMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{3}))?$/.exec(trimmed);
      if (vnMatch) {
        const ms = vnMatch[3] ? `.${vnMatch[3]}` : '';
        return `${vnMatch[1]}T${vnMatch[2]}${ms}+07:00`;
      }
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) {
        return new Date(parsed).toISOString();
      }
    }
  }
  return new Date().toISOString();
}

/**
 * Dựng event id THEO QUY TẮC (deterministic).
 *
 * ```text
 *   beerpos:<eventType>:tx:<transactionId>
 * ```
 *
 * ⚠️ Tại sao phải deterministic:
 *   Một lần giao dịch có thể được gửi lại (retry, dispatcher chạy lại sau
 *   crash). Nếu event id đổi mỗi lần, phía nhận coi đó là event MỚI → tạo
 *   thông báo trùng. Event id là hàm thuần của sự thật nghiệp vụ → retry
 *   cho ra CÙNG event id → phía nhận nhận ra trùng và bỏ qua.
 *
 * @param {string} eventType
 * @param {number|string} transactionId
 * @returns {string}
 */
function buildEventId(eventType, transactionId) {
  return `${SOURCE}:${eventType}:tx:${String(transactionId)}`;
}

/**
 * Khoá danh tính của một job khi bút toán không tồn tại.
 *
 * ⚠️ Trường hợp thật (2026-12-19): khách chuyển DƯ 180.000đ khi đang có số
 * dư 0 → `applied = 0` → SePay không tạo bút toán PAYMENT → job fallback có
 * `transaction_id = NULL`, nhưng `idempotency_key` đã là khoá ổn định của
 * chính lần chuyển tiền đó (`payment:ts:<timestamp>:cust:<id>:grp:<group>`).
 * Dùng nó làm transactionId giúp event có eventId DETERMINISTIC; không bịa
 * Transaction ID và không vứt sự kiện vào lỗi VĨNH VIỄN.
 *
 * @param {string} transactionId - transaction_id của job (có thể rỗng)
 * @param {string} [fallbackId] - idempotency_key của job
 * @returns {string} khoá hợp lệ để dựng eventId
 */
function resolveTransactionId(transactionId, fallbackId) {
  const direct = String(transactionId ?? '').trim();
  if (direct) return direct;

  const fallback = String(fallbackId ?? '').trim();
  return fallback;
}

/**
 * Dựng event Phase 2K từ dữ liệu bút toán của BeerPOS.
 *
 * @param {object} params
 * @param {string} params.eventType - một trong 5 loại Phase 2K
 * @param {number} params.customerId
 * @param {string} [params.customerName]
 * @param {number|string} params.transactionId
 * @param {number} params.amount - số tiền, luôn > 0
 * @param {number} [params.balanceBefore]
 * @param {number} [params.balanceAfter]
 * @param {string} [params.transactionType] - loại bút toán BeerPOS
 * @param {string} [params.source] - nguồn ghi bút toán BeerPOS
 * @param {string} [params.occurredAt] - ISO 8601 có múi giờ
 * @param {string} [params.businessDate]
 * @param {string} [params.referenceType]
 * @param {string} [params.note]
 * @param {string} [params.paymentMethod]
 * @param {string} [params.title] - tiêu đề thông báo, lấy từ setting
 *   `debt_notify_title` của BeerPOS. Đây là CÀI ĐẶT của người dùng, nên
 *   nó đi kèm sự kiện: mỗi quán một tên khác ("Bia Tươi Gia Huy — Cập
 *   nhật công nợ"). Không có title → phía nhận dùng tiêu đề mặc định.
 * @returns {object|null} event, hoặc null khi dữ liệu không đủ để dựng
 */
function buildEvent({
  eventType,
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  transactionType = null,
  source = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  paymentMethod = null,
  title = null,
  fallbackTransactionId = null
} = {}) {
  if (!Object.values(EVENT_TYPES).includes(eventType)) return null;
  // KEG_LOST/PROMO_REMINDER không phải sự kiện công nợ — bắt buộc dựng bằng builder riêng.
  if (eventType === EVENT_TYPES.KEG_LOST || eventType === EVENT_TYPES.PROMO_REMINDER) return null;

  const custId = String(customerId ?? '').trim();
  if (!custId) return null;

  const rawTxId = resolveTransactionId(
    transactionId,
    fallbackTransactionId
  );
  const txId = rawTxId.trim();
  if (!txId) return null;

  const value = roundMoney(amount);
  if (!Number.isFinite(value)) return null;

  /**
   * Metadata là WHITELIST: chỉ những khoá được phép đi qua. Mọi thứ khác
   * (kể cả khoá không xác định) bị loại bỏ ở đây, không phải ở phía nhận.
   */
  const metadata = {};
  const normalizedMethod = normalizePaymentMethod(paymentMethod);
  if (normalizedMethod) metadata.paymentMethod = truncate(normalizedMethod, 50);
  if (transactionType) metadata.transactionType = truncate(transactionType, 50);
  if (source) metadata.source = truncate(source, 50);
  if (businessDate) metadata.businessDate = truncate(businessDate, 20);
  if (referenceType) metadata.referenceType = truncate(referenceType, 50);
  if (note) metadata.note = truncate(note, 300);
  if (title) metadata.title = truncate(title, 200);

  const event = {
    eventId: buildEventId(eventType, txId),
    eventType,
    source: SOURCE,
    occurredAt: occurredAt || new Date().toISOString(),
    customer: {
      customerId: custId,
      customerName: customerName ? truncate(customerName, 200) : null
    },
    transaction: {
      transactionId: txId,
      amount: value,
      currency: CURRENCY
    },
    metadata
  };

  /**
   * Số dư chỉ được gửi khi BeerPOS THỰC SỰ có. Không có → không khoá
   * → phía nhận coi là "không xác định" và không kiểm tra được tính nhất
   * quán. Đó là HÀNH VI ĐÚNG: tin nhắn không bịa số dư.
   */
  if (isUsableBalance(balanceBefore)) event.transaction.balanceBefore = roundMoney(balanceBefore);
  if (isUsableBalance(balanceAfter)) event.transaction.balanceAfter = roundMoney(balanceAfter);

  return event;
}

/**
 * Dựng event cho bút toán SePay (PAYMENT_RECEIVED_SEPAY).
 *
 * ⚠️ `balanceAfter` ở đây là số dư CUỐI CÙNG sau khi gạch nợ VÀ ghi nhận
 * phần tiền khách nợ lại (CREDIT) — đúng như số dư mà BeerPOS hiển thị.
 * `amount` là phần ĐÃ GẠCH (applied), không phải tổng tiền chuyển: thông
 * báo phải nói số tiền ĐÃ GIẢM công nợ, không phải số tiền khách gửi.
 *
 * @param {object} params
 * @returns {object|null}
 */
function buildSepayPaymentEvent({
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null
} = {}) {
  return buildEvent({
    eventType: EVENT_TYPES.PAYMENT_RECEIVED_SEPAY,
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType: 'PAYMENT',
    source: 'SYSTEM',
    paymentMethod: 'sepay',
    occurredAt,
    businessDate,
    referenceType,
    note
  });
}

/**
 * Dựng event cho bút toán ghi tay (PAYMENT_RECORDED_MANUALLY).
 *
 * ⚠️ Không dùng chung với SePay: hai nguồn có `paymentMethod` khác nhau, và
 * người đọc tin nhắn cần biết mình đang trả tiền qua ngân hàng hay nhân
 * viên ghi tay.
 *
 * @param {object} params
 * @returns {object|null}
 */
function buildManualPaymentEvent({
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  source = 'MANUAL_UI'
} = {}) {
  return buildEvent({
    eventType: EVENT_TYPES.PAYMENT_RECORDED_MANUALLY,
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType: 'PAYMENT',
    source,
    paymentMethod: PAYMENT_METHOD_BY_SOURCE[source] || 'manual',
    occurredAt,
    businessDate,
    referenceType,
    note
  });
}

/**
 * Dựng event cho bút toán ghi nợ tay (DEBT_CREATED).
 *
 * @param {object} params
 * @returns {object|null}
 */
function buildDebtCreatedEvent({
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  source = 'MANUAL_UI'
} = {}) {
  return buildEvent({
    eventType: EVENT_TYPES.DEBT_CREATED,
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType: 'MANUAL_DEBT',
    source,
    paymentMethod: PAYMENT_METHOD_BY_SOURCE[source] || 'manual',
    occurredAt,
    businessDate,
    referenceType,
    note
  });
}

/**
 * Dựng event cho bút toán điều chỉnh (DEBT_ADJUSTED).
 *
 * ⚠️ `amount` là số tiền theo QUY ƯỚC HỢP ĐỒNG, KHÔNG phải số tiền tuyệt đối:
 *   amount = balanceBefore - balanceAfter
 * nên điều chỉnh GIẢM nợ mang số DƯƠNG, điều chỉnh TĂNG nợ mang số ÂM.
 *
 * Phía nhận dùng `direction = -1` cho loại event này:
 *   balanceAfter = balanceBefore + (-1) * amount
 *   → amount dương (giảm nợ) cho balanceAfter < balanceBefore ✓
 *   → amount âm   (tăng nợ) cho balanceAfter > balanceBefore ✓
 * Một phương trình, không phải hai.
 *
 * @param {object} params
 * @param {number} params.amount - số tiền theo quy ước hợp đồng
 * @returns {object|null}
 */
function buildDebtAdjustedEvent({
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  source = 'MANUAL_UI'
} = {}) {
  return buildEvent({
    eventType: EVENT_TYPES.DEBT_ADJUSTED,
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType: 'ADJUSTMENT',
    source,
    paymentMethod: PAYMENT_METHOD_BY_SOURCE[source] || 'manual',
    occurredAt,
    businessDate,
    referenceType,
    note
  });
}

/**
 * Dựng event cho bút toán đảo (PAYMENT_REVERSED).
 *
 * ⚠️ `amount` là số tiền BỊ ĐẢO (dương). Phía nhận dùng `direction = +1`:
 * số dư tăng lại vì tiền đã bị lấy lại.
 *
 * @param {object} params
 * @returns {object|null}
 */
function buildPaymentReversedEvent({
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  source = 'MANUAL_UI'
} = {}) {
  return buildEvent({
    eventType: EVENT_TYPES.PAYMENT_REVERSED,
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    transactionType: 'REVERSAL',
    source,
    paymentMethod: PAYMENT_METHOD_BY_SOURCE[source] || 'manual',
    occurredAt,
    businessDate,
    referenceType,
    note
  });
}

/**
 * Dựng event theo LOẠI BÚT TOÁN của BeerPOS.
 *
 * Hàm này là điểm vào dùng chung: mọi nơi ghi bút toán chỉ cần truyền bút
 * toán vào, không cần biết loại event nào tương ứng.
 *
 * ⚠️ `PAYMENT` là nơi KHÓ NHẤT: cùng một loại bút toán vừa có thể đến từ
 * SePay vừa có thể do nhân viên ghi tay. Không thể phân biệt chỉ từ loại
 * bút toán → người gọi phải nói rõ qua `paymentMethod`.
 *
 * @param {object} params
 * @param {string} params.transactionType - loại bút toán BeerPOS
 * @param {string} [params.paymentMethod] - 'sepay' | 'manual' | 'command' ...
 * @returns {object|null}
 */
function buildEventForTransaction({
  transactionType,
  paymentMethod = null,
  customerId,
  customerName = null,
  transactionId,
  amount,
  balanceBefore = null,
  balanceAfter = null,
  occurredAt = null,
  businessDate = null,
  referenceType = null,
  note = null,
  source = null
} = {}) {
  const method = paymentMethod || PAYMENT_METHOD_BY_SOURCE[source] || null;

  if (transactionType === 'PAYMENT') {
    if (method === 'sepay') {
      return buildSepayPaymentEvent({
        customerId,
        customerName,
        transactionId,
        amount,
        balanceBefore,
        balanceAfter,
        occurredAt,
        businessDate,
        referenceType,
        note
      });
    }
    return buildManualPaymentEvent({
      customerId,
      customerName,
      transactionId,
      amount,
      balanceBefore,
      balanceAfter,
      occurredAt,
      businessDate,
      referenceType,
      note,
      source: source || 'MANUAL_UI'
    });
  }

  const eventType = EVENT_TYPE_BY_TRANSACTION_TYPE[transactionType];
  if (!eventType) return null;

  const common = {
    customerId,
    customerName,
    transactionId,
    amount,
    balanceBefore,
    balanceAfter,
    occurredAt,
    businessDate,
    referenceType,
    note
  };

  if (eventType === EVENT_TYPES.DEBT_CREATED) {
    return buildDebtCreatedEvent({ ...common, source: source || 'MANUAL_UI' });
  }
  if (eventType === EVENT_TYPES.DEBT_ADJUSTED) {
    return buildDebtAdjustedEvent({ ...common, source: source || 'MANUAL_UI' });
  }
  if (eventType === EVENT_TYPES.PAYMENT_REVERSED) {
    return buildPaymentReversedEvent({ ...common, source: source || 'MANUAL_UI' });
  }

  return null;
}

/**
 * Dựng event VỎ THẤT LẠC (KEG_LOST).
 *
 * ⚠️ Đây KHÔNG phải sự kiện công nợ: không `transaction`, không `amount`,
 * không số dư. Hợp đồng phía nhận có block `keg` và `reference` riêng.
 *
 * ⚠️ `eventId` phải DETERMINISTIC theo bản ghi đối soát: worker có thể gửi
 * lại cùng job sau khi mất mạng, và phía nhận chống trùng bằng `eventId`.
 * Dùng `reconciliationId` (khoá duy nhất của lần kiểm đếm), không dùng thời
 * điểm.
 *
 * @param {object} params
 * @param {number} params.customerId
 * @param {string} [params.customerName]
 * @param {number} params.reconciliationId - id bản ghi `keg_reconciliations`
 * @param {number} params.deliveryId - phiếu giao
 * @param {string} [params.driverUsername]
 * @param {number} params.lostKegs - LOST = N - R - T (> 0)
 * @param {number} params.holdingBefore - N
 * @param {number} params.deliveredKegs - G
 * @param {number} params.returnedEmpty - R
 * @param {number|null} [params.fullInStock] - T (null = tài xế bỏ trống)
 * @param {string} [params.occurredAt]
 * @param {string} [params.title]
 * @param {string} [params.note]
 * @returns {object|null}
 */
function buildKegLostEvent({
  customerId,
  customerName = null,
  reconciliationId,
  deliveryId,
  driverUsername = null,
  lostKegs,
  holdingBefore = 0,
  deliveredKegs = 0,
  returnedEmpty = 0,
  fullInStock = null,
  occurredAt = null,
  title = null,
  note = null
} = {}) {
  const custId = String(customerId ?? '').trim();
  if (!custId) return null;

  const reconId = String(reconciliationId ?? '').trim();
  if (!reconId) return null;

  const delId = String(deliveryId ?? '').trim();
  if (!delId) return null;

  const lost = Number(lostKegs);
  if (!Number.isInteger(lost) || lost <= 0) return null;

  const count = (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  };

  const metadata = {};
  if (title) metadata.title = truncate(title, 200);
  if (note) metadata.note = truncate(note, 300);

  return {
    eventId: buildEventId(EVENT_TYPES.KEG_LOST, reconId),
    eventType: EVENT_TYPES.KEG_LOST,
    source: SOURCE,
    occurredAt: normalizeOccurredAt(occurredAt),
    customer: {
      customerId: custId,
      customerName: customerName ? truncate(customerName, 200) : null
    },
    keg: {
      lostKegs: lost,
      holdingBefore: count(holdingBefore),
      deliveredKegs: count(deliveredKegs),
      returnedEmpty: count(returnedEmpty),
      fullInStock: Number.isInteger(fullInStock) ? fullInStock : null
    },
    reference: {
      deliveryId: delId,
      driverUsername: driverUsername ? truncate(driverUsername, 100) : null
    },
    metadata
  };
}

/**
 * Dựng event NHẮC KHUYẾN MÃI (PROMO_REMINDER).
 * eventId deterministic: beerpos:PROMO_REMINDER:cust:<id>:<YYYY-MM>
 * → retry không gửi trùng; mỗi khách tối đa 1 tin/tháng (tin là mẫu chung 300L/500L).
 */
function buildPromoReminderEvent({
  customerId,
  customerName = null,
  year,
  month,
  totalLiters,
  litersToNext,
  nextThreshold,
  nextReward,
  daysLeft,
  occurredAt = null,
  title = null,
  note = null,
} = {}) {
  const custId = String(customerId ?? '').trim();
  if (!custId) return null;
  const y = Number(year); const m = Number(month);
  const toNext = Number(litersToNext); const threshold = Number(nextThreshold);
  const reward = Number(nextReward); const total = Number(totalLiters);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  if (![toNext, threshold, reward, total].every((n) => Number.isFinite(n) && n > 0)) return null;
  const mm = String(m).padStart(2, '0');
  const metadata = {};
  if (title) metadata.title = truncate(title, 200);
  if (note) metadata.note = truncate(note, 300);
  return {
    eventId: `${SOURCE}:PROMO_REMINDER:cust:${custId}:${y}-${mm}`,
    eventType: EVENT_TYPES.PROMO_REMINDER,
    source: SOURCE,
    occurredAt: normalizeOccurredAt(occurredAt),
    customer: {
      customerId: custId,
      customerName: customerName ? truncate(customerName, 200) : null,
    },
    promo: {
      year: y,
      month: m,
      totalLiters: total,
      litersToNext: toNext,
      nextThreshold: threshold,
      nextReward: reward,
      daysLeft: Number.isFinite(Number(daysLeft)) ? Math.max(0, Number(daysLeft)) : null,
    },
    metadata,
  };
}

module.exports = {
  SOURCE,
  CURRENCY,
  EVENT_TYPES,
  EVENT_TYPE_BY_TRANSACTION_TYPE,
  PAYMENT_METHOD_BY_SOURCE,
  BALANCE_DIRECTION_BY_EVENT_TYPE,
  normalizePaymentMethod,
  normalizeOccurredAt,
  buildEventId,
  buildEvent,
  buildKegLostEvent,
  buildPromoReminderEvent,
  buildSepayPaymentEvent,
  buildManualPaymentEvent,
  buildDebtCreatedEvent,
  buildDebtAdjustedEvent,
  buildPaymentReversedEvent,
  buildEventForTransaction
};
