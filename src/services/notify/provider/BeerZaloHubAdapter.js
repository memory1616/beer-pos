/**
 * BeerZaloHubAdapter — Gửi sự kiện công nợ sang BeerZaloHub
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Cho phép BeerPOS phát sự kiện công nợ (thanh toán SePay, thanh toán ghi
 *  tay, phát sinh nợ, điều chỉnh, đảo giao dịch) sang BeerZaloHub, nơi hệ
 *  thống mapping khách ↔ nhóm Zalo và HÀNG ĐỢI gửi tin nằm.
 *
 * ⚠️ VÌ SAO ĐÂY LÀ MỘT PROVIDER ADAPTER, KHÔNG PHẢI MỘT HỆ THỐNG THỨ HAI:
 *  Adapter này CÀI ĐẶT interface `BaseNotificationProvider` sẵn có. Nó
 *  KHÔNG tạo hàng đợi riêng, KHÔNG tạo bảng riêng, KHÔNG có worker riêng.
 *  Job vẫn nằm trong `debt_notification_jobs`, worker vẫn là
 *  `NotificationWorker`, retry vẫn dùng backoff sẵn có.
 *
 * ⚠️ VÌ SAO ADAPTER NÀY "HẸP" HƠN CÁC ADAPTER KHÁC:
 *  BeerZaloHub là một dịch vụ HTTP RIÊNG BIỆT có inbox, hàng đợi và worker
 *  riêng. Vì vậy adapter KHÔNG gửi "tin nhắn" theo nghĩa đen — nó BÀN GIAO
 *  sự kiện (enqueue) và trả về trạng thái "đã tiếp nhận". BeerZaloHub tự lo
 *  phần còn lại (mapping, render, gửi, retry, lịch sử).
 *
 * ⚠️ KHÔNG KHẲNG ĐỊNH QUÁ MỨC:
 *  BeerZaloHub trả 202 = "đã nhận & đã lưu bền vững". Đó KHÔNG phải bằng
 *  chứng tin nhắn đã tới nhóm Zalo. Vì vậy `deliveryStatus` là
 *  'accepted', KHÔNG BAO GIỜ 'delivered'.
 *
 * ⚠️ AN TOÀN DỮ LIỆU:
 *  - BeerZaloHub chưa cấu hình / secret quá ngắn → lỗi VĨNH VIỄN (admin
 *    phải cấu hình), không retry mù.
 *  - Timeout → KHÔNG xác định được kết quả → không retry mù (nguy cơ gửi
 *    trùng) → trạng thái `unknown`.
 *  - Kết nối thất bại (refused/DNS/down) → BeerZaloHub CHƯA nhận → retry an
 *    toàn.
 *  - 400/422 (payload sai) → VĨNH VIỀN.
 *  - 409 (trùng event id với payload khác) → VĨNH VIỀN.
 *  - 5xx/429 → TẠM THỜI.
 */

const BeerZaloHubClient = require('./BeerZaloHubClient');
const EventBuilder = require('./BeerZaloHubEventBuilder');
const Phase2KWiring = require('../../debt/Phase2KEventWiring');
const logger = require('../../../utils/logger');
const {
  BaseNotificationProvider,
  DELIVERY_STATUS,
  ERROR_CODES,
  makeResult,
  makeUnknownResult
} = require('./NotificationProvider');

/**
 * Phân loại lỗi BeerZaloHub → errorCode + retryable.
 *
 * @param {object} res - kết quả từ BeerZaloHubClient
 * @returns {{errorCode:string, retryable:boolean, unknown?:boolean}}
 */
function classifyBeerZaloHubError(res = {}) {
  const status = res.status || 0;
  const code = res.code || '';

  // Chưa cấu hình / secret quá ngắn → VĨNH VIỄN (admin phải cấu hình).
  if (code === 'BEERZALOHUB_NOT_CONFIGURED') {
    return { errorCode: ERROR_CODES.CONFIG_ERROR, retryable: false };
  }

  // Lỗi mạng.
  //  - TIMEOUT → có thể ĐÃ nhận → không xác định → KHÔNG retry mù.
  //  - Kết nối thất bại → CHƯA nhận → retry an toàn.
  if (res.networkError) {
    if (res.timeout) {
      return { errorCode: ERROR_CODES.TIMEOUT, retryable: false, unknown: true };
    }
    return { errorCode: ERROR_CODES.TEMPORARY_ERROR, retryable: true };
  }

  // Sai chữ ký / chưa cấu hình phía nhận → VĨNH VIỄN.
  if (status === 401 || status === 403) {
    return { errorCode: ERROR_CODES.PERMISSION_DENIED, retryable: false };
  }

  if (status === 503) {
    return { errorCode: ERROR_CODES.CONFIG_ERROR, retryable: false };
  }

  // Payload sai → VĨNH VIỄN.
  if (status === 400 || status === 422) {
    return { errorCode: ERROR_CODES.INVALID_CONTENT, retryable: false };
  }

  // Trùng event id với payload khác → VĨNH VIỄN.
  if (status === 409) {
    return { errorCode: ERROR_CODES.INVALID_CONTENT, retryable: false };
  }

  // Rate limit → TẠM THỜI.
  if (status === 429) {
    return { errorCode: ERROR_CODES.TEMPORARY_ERROR, retryable: true };
  }

  // 5xx → TẠM THỜI.
  if (status >= 500) {
    return { errorCode: ERROR_CODES.TEMPORARY_ERROR, retryable: true };
  }

  return { errorCode: ERROR_CODES.UNKNOWN_ERROR, retryable: true };
}

/**
 * Adapter BeerZaloHub.
 */
class BeerZaloHubAdapter extends BaseNotificationProvider {
  /**
   * @param {object} [opts]
   * @param {object} [opts.client] - client để test (mặc định BeerZaloHubClient)
   * @param {object} [opts.builder] - builder để test
   */
  constructor(opts = {}) {
    super({
      name: 'beer_zalo_hub',
      available: true,
      reason: 'BeerZaloHub Integration API (inbox + hàng đợi + mapping nhóm Zalo).'
    });
    this.client = opts.client || BeerZaloHubClient;
    this.builder = opts.builder || EventBuilder;
  }

  /**
   * Bàn giao sự kiện công nợ cho BeerZaloHub.
   *
   * @param {object} msg { customerId, paymentId, text, transactionId, amount, ... }
   * @returns {Promise<ProviderResult>}
   */
  async sendMessage(msg = {}) {
    const customerId = String(msg.customerId ?? '').trim();

    if (!customerId) {
      return makeResult({
        success: false,
        errorCode: ERROR_CODES.INVALID_CONTENT,
        errorMessage: 'Thiếu customerId để dựng sự kiện',
        retryable: false
      });
    }

    /**
     * Dựng event từ sự thật nghiệp vụ trên job.
     *
     * ⚠️ Job của BeerPOS có `transaction_id` (id bút toán) + `event_type` +
     * số dư. Đó là đủ để dựng event Phase 2K — KHÔNG cần dựng lại nội dung
     * tin nhắn. `content_snapshot` là nội dung cho Zalo, do BeerZaloHub tự
     * render từ template của nó: render hai lần ở hai nơi sẽ tạo ra hai
     * nguồn sự thật cho cùng một câu chữ.
     */
    const event = this.buildEventFromJob(msg);

    if (!event) {
      return makeResult({
        success: false,
        errorCode: ERROR_CODES.INVALID_CONTENT,
        errorMessage: 'Không đủ dữ liệu để dựng sự kiện Phase 2K',
        retryable: false
      });
    }

    let res;
    try {
      res = await this.client.sendDebtEvent(event);
    } catch (e) {
      // Client không bao giờ throw, nhưng bọc để adapter an toàn tuyệt đối.
      logger.error('[NOTIFY_BZH] sendMessage exception', { error: e.message });
      return makeResult({
        success: false,
        errorCode: ERROR_CODES.UNKNOWN_ERROR,
        errorMessage: e.message,
        retryable: true
      });
    }

    if (res && res.ok) {
      const data = res.data || {};
      logger.info('[NOTIFY_BZH] BeerZaloHub đã tiếp nhận sự kiện', {
        eventId: event.eventId,
        eventType: event.eventType,
        customerId,
        status: res.status,
        duplicate: !!data.duplicate
      });

      return makeResult({
        success: true,
        providerMessageId: data.eventId ? `bzh_${data.eventId}` : null,
        acceptedAt: new Date().toISOString(),
        // ⚠️ BeerZaloHub mới chỉ "tiếp nhận" — KHÔNG phải 'delivered'.
        deliveryStatus: DELIVERY_STATUS.ACCEPTED,
        raw: {
          eventId: event.eventId,
          eventType: event.eventType,
          status: res.status,
          duplicate: !!data.duplicate
        }
      });
    }

    const cls = classifyBeerZaloHubError(res || {});
    const errorText = (res && res.error) || 'BeerZaloHub không nhận yêu cầu';

    if (cls.unknown) {
      // Không xác định được → KHÔNG retry mù (nguy cơ gửi trùng).
      return makeUnknownResult({
        errorCode: cls.errorCode,
        errorMessage: errorText,
        raw: { status: res && res.status, code: res && res.code }
      });
    }

    logger.warn('[NOTIFY_BZH] BeerZaloHub từ chối sự kiện', {
      eventId: event.eventId,
      eventType: event.eventType,
      status: res && res.status,
      code: res && res.code,
      retryable: cls.retryable
    });

    return makeResult({
      success: false,
      errorCode: cls.errorCode,
      errorMessage: errorText,
      retryable: cls.retryable,
      raw: { status: res && res.status, code: res && res.code }
    });
  }

  /**
   * Dựng event Phase 2K từ một job của BeerPOS.
   *
   * @param {object} msg - tham số mà worker truyền cho `sendMessage`
   * @returns {object|null}
   */
  buildEventFromJob(msg = {}) {
    /**
     * Đường VỎ THẤT LẠC đi trước: job loại này KHÔNG có bút toán, KHÔNG có
     * số tiền, nên mọi đường dựng event công nợ bên dưới đều sai với nó.
     *
     * ⚠️ Khi job là `keg_lost` / `KEG_LOST`, PHẢI trả về trực tiếp kết quả
     * của `buildKegLostEventFromJob` (kể cả khi `null` do thiếu dữ liệu) —
     * tuyệt đối KHÔNG rơi xuống nhánh dựng sự kiện công nợ.
     */
    const isKegJob =
      msg.eventType === 'keg_lost' || msg.phase2kEventType === this.builder.EVENT_TYPES.KEG_LOST;
    if (isKegJob) {
      return this.buildKegLostEventFromJob(msg);
    }

    const isPromoJob =
      msg.eventType === 'promo_reminder' ||
      msg.phase2kEventType === this.builder.EVENT_TYPES.PROMO_REMINDER;
    if (isPromoJob) {
      return this.buildPromoReminderEventFromJob(msg);
    }

    /**
     * Đường ưu tiên: dùng wiring chung của module nghiệp vụ (`Phase2KWiring`),
     * vì đó là nơi quy tắc ánh xạ bút toán → event được định nghĩa MỘT LẦN.
     */
    const fromWiring = Phase2KWiring.buildPhase2kEventFromJob({
      customer_id: msg.customerId,
      customer_name: msg.customerName,
      transaction_id: msg.transactionId,
      amount: msg.amount,
      balance_before: msg.balanceBefore,
      balance_after: msg.balanceAfter,
      transaction_type: msg.transactionType,
      source: msg.source,
      payment_method: msg.paymentMethod,
      phase2k_event_type: msg.phase2kEventType,
      occurred_at: msg.occurredAt,
      business_date: msg.businessDate,
      note: msg.note,
      idempotency_key: msg.idempotencyKey || null
    });
    if (fromWiring) return fromWiring;

    /**
     * Đường dự phòng: job mang SẴN loại event Phase 2K (do luồng SePay trực
     * tiếp đẩy vào), nhưng thiếu số dư hoặc thiếu dữ liệu để wiring dựng
     * được. Vẫn dựng được event từ dữ liệu có sẵn.
     */
    if (msg.phase2kEventType && Object.values(this.builder.EVENT_TYPES).includes(msg.phase2kEventType)) {
      return this.builder.buildEvent({
        eventType: msg.phase2kEventType,
        customerId: msg.customerId,
        customerName: msg.customerName || null,
        transactionId: msg.transactionId ?? msg.paymentId ?? null,
        amount: msg.amount,
        balanceBefore: msg.balanceBefore ?? null,
        balanceAfter: msg.balanceAfter ?? null,
        transactionType: msg.transactionType || null,
        source: msg.source || null,
        paymentMethod: msg.paymentMethod || null,
        occurredAt: msg.occurredAt || null,
        businessDate: msg.businessDate || null,
        referenceType: msg.referenceType || null,
        note: msg.note || null,
        title: Phase2KWiring.readNotifyTitle()
      });
    }

    return null;
  }

  /**
   * Dựng sự kiện VỎ THẤT LẠC từ job.
   *
   * ⚠️ Chỉ dựng khi job THỰC SỰ là loại `keg_lost` (hoặc mang
   * `phase2kEventType = KEG_LOST`) VÀ có số vỏ thất lạc > 0. Job công nợ
   * thường không có các cột này → trả null, không ảnh hưởng luồng cũ.
   *
   * @param {object} msg
   * @returns {object|null}
   */
  buildKegLostEventFromJob(msg = {}) {
    const isKegJob =
      msg.eventType === 'keg_lost' || msg.phase2kEventType === this.builder.EVENT_TYPES.KEG_LOST;
    if (!isKegJob) return null;

    return this.builder.buildKegLostEvent({
      customerId: msg.customerId,
      customerName: msg.customerName || null,
      // Khoá danh tính: id đối soát (transaction_id của job), dự phòng delivery.
      reconciliationId: msg.kegReconciliationId ?? msg.transactionId ?? null,
      deliveryId: msg.kegDeliveryId ?? null,
      driverUsername: msg.driverUsername || null,
      lostKegs: msg.kegLostKegs,
      holdingBefore: msg.kegHoldingBefore,
      deliveredKegs: msg.kegDeliveredKegs,
      returnedEmpty: msg.kegReturnedEmpty,
      fullInStock: msg.kegFullInStock ?? null,
      occurredAt: msg.occurredAt || null,
      title: Phase2KWiring.readNotifyTitle(),
      note: msg.note || null
    });
  }

  buildPromoReminderEventFromJob(msg = {}) {
    const isPromoJob =
      msg.eventType === 'promo_reminder' ||
      msg.phase2kEventType === this.builder.EVENT_TYPES.PROMO_REMINDER;
    if (!isPromoJob) return null;
    return this.builder.buildPromoReminderEvent({
      customerId: msg.customerId,
      customerName: msg.customerName || null,
      year: msg.promoYear,
      month: msg.promoMonth,
      totalLiters: msg.promoTotalLiters,
      litersToNext: msg.promoLitersToNext,
      nextThreshold: msg.promoNextThreshold,
      nextReward: msg.promoNextReward,
      daysLeft: msg.promoDaysLeft,
      occurredAt: msg.occurredAt || null,
      title: Phase2KWiring.readNotifyTitle(),
      note: msg.note || null,
    });
  }

  /** Kiểm tra BeerZaloHub còn sống không. */
  async testConnection() {
    const res = await this.client.health();

    return {
      success: !!res.success,
      provider: this.name,
      available: this.available,
      message: res.success
        ? `BeerZaloHub sẵn sàng (${res.baseUrl})`
        : `Không kết nối được BeerZaloHub (${res.baseUrl})`,
      checkedAt: new Date().toISOString(),
      baseUrl: res.baseUrl
    };
  }

  getProviderStatus() {
    const cfg = this.client.getConfig();

    return {
      provider: this.name,
      available: this.available,
      reason: 'BeerZaloHub Integration API (inbox + hàng đợi + mapping nhóm Zalo).',
      simulated: false,
      configured: cfg.configured,
      baseUrl: cfg.baseUrl,
      features: {
        sendMessage: true,
        testConnection: true,
        // BeerZaloHub hiện tại KHÔNG có API đối soát giao hàng.
        deliveryConfirmation: false
      }
    };
  }
}

module.exports = { BeerZaloHubAdapter, classifyBeerZaloHubError };
