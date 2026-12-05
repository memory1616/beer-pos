/**
 * FallbackProvider — chuỗi provider với fallback an toàn
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Cho phép BeerPOS chuyển nhà cung cấp thông báo sang BeerZaloHub mà
 *  vẫn ĐẢM BẢO khách hàng luôn nhận được thông báo công nợ.
 *
 *  Chuỗi mặc định: `beer_zalo_hub` → `omicall`.
 *  Nếu BeerZaloHub không khả dụng (session Zalo hết hạn, connector chết,
 *  BeerZaloHub không trả lời) → tự động gửi qua OmniCall.
 *
 * ⚠️ VÌ SAO CẦN LỚP NÀY:
 *  Đây là BƯỚC CHUYỂN ĐỔI (cutover), không phải bước "chuyển hẳn". Cắm
 *  OmniCall ngay lập tức là rủi ro: một lần session Zalo hết hạn giữa
 *  chừng là toàn bộ khách hàng không nhận được thông báo công nợ. Lớp này
 *  biến việc "chuyển" thành việc "chuyển có dự phòng".
 *
 * ⚠️ QUY TẮC FALLBACK — CỰC KỲ QUAN TRỌNG:
 *
 *  1. CHỈ fallback khi lỗi là TẠM THỜI hoặc lỗi HẠ TẦNG.
 *     Lỗi VĨNH VIỄN (sai cấu hình, thiếu quyền, nội dung không hợp lệ)
 *     → KHÔNG fallback. Fallback sẽ che giấu lỗi cấu hình và làm hỏng
 *     luôn nhiều lần.
 *
 *  2. TUYỆT ĐỐI KHÔNG fallback khi trạng thái là `unknown`.
 *     `unknown` = "không biết đã gửi hay chưa". Nếu fallback, khách có
 *     thể nhận TRÙNG thông báo. Đây là lỗi nghiêm trọng nhất, và mọi
 *     thiết kế đều phải ưu tiên "chưa gửi" hơn "gửi trùng".
 *
 *  3. Mỗi provider trong chuỗi được thử ĐÚNG MỘT LẦN.
 *     Không có vòng lặp, không retry nội bộ — retry là việc của worker
 *     qua hàng đợi bền vững (`debt_notification_jobs`).
 *
 *  4. Chuỗi được cấu hình, không hardcode hoàn toàn.
 *     `debt_notify_fallback_chain` trong settings.
 */

const {
  BaseNotificationProvider,
  DELIVERY_STATUS,
  ERROR_CODES,
  makeResult,
  makeUnknownResult,
} = require('./NotificationProvider');
const logger = require('../../../utils/logger');

/**
 * Chuỗi fallback MẶC ĐỊNH.
 *
 * ⚠️ Thứ tự này có ý nghĩa:
 *  - `beer_zalo_hub` đứng đầu vì đó là hướng đi mới;
 *  - `omicall` đứng sau vì đó là kênh đang chạy production, đã được
 *    kiểm chứng thực tế — và là chốt chặn cuối cùng.
 */
const DEFAULT_CHAIN = ['beer_zalo_hub', 'omicall'];

/**
 * Lỗi VÀO được coi là "tạm thời" — đủ điều kiện fallback.
 *
 * ⚠️ `CONFIG_ERROR` CỐ Ý KHÔNG nằm ở đây.
 * Lỗi cấu hình là lỗi VĨNH VIỄN: BeerZaloHub chưa được cấu hình (secret
 * thiếu/quá ngắn, endpoint trả 503) là một lỗi CẦN SỬA, không phải một
 * lỗi hạ tầng thoáng qua. Fallback trong tình huống đó sẽ giấu lỗi cấu
 * hình đi sau một dòng "đã gửi thành công" của OmniCall — đúng cái điều mà
 * cutover guide CP9 §6 và ma trận CP10 §9.2 cấm ("Lỗi cấu hình → Rejected,
 * Không gọi OmniCall").
 */
const FALLBACK_ELIGIBLE_CODES = new Set([
  ERROR_CODES.TEMPORARY_ERROR,
  ERROR_CODES.UNKNOWN_ERROR,
]);

/**
 * Lỗi KHÔNG đủ điều kiện fallback — lỗi VĨNH VIỄN.
 *
 * Fallback với các lỗi này sẽ che giấu lỗi cấu hình: admin sẽ thấy
 * "gửi thành công" qua OmniCall trong khi BeerZaloHub hỏng vĩnh viễn.
 */
const NON_FALLBACK_CODES = new Set([
  ERROR_CODES.INVALID_GROUP,
  ERROR_CODES.INVALID_CONTENT,
  ERROR_CODES.PERMISSION_DENIED,
  ERROR_CODES.CONFIG_ERROR,
]);

/**
 * Có được phép fallback sang provider kế tiếp không?
 *
 * @param {object} result ProviderResult của provider vừa thử
 * @returns {boolean}
 */
function isFallbackEligible(result) {
  if (!result || result.success) return false;

  /**
   * ⚠️ QUY TẮC 2 — trạng thái `unknown` không bao giờ fallback.
   *
   * `unknown` nghĩa là "không biết khách đã nhận tin hay chưa". Gửi lại
   * qua kênh khác là bảo đảm gửi trùng thông báo công nợ — một sự cố
   * đối với khách hàng. Bỏ qua cơ hội gửi là hậu quả nhẹ hơn nhiều so
   * với gửi trùng.
   */
  if (result.deliveryStatus === DELIVERY_STATUS.UNKNOWN) return false;

  if (NON_FALLBACK_CODES.has(result.errorCode)) return false;

  return FALLBACK_ELIGIBLE_CODES.has(result.errorCode);
}

/**
 * Adapter chuỗi provider.
 */
class FallbackProvider extends BaseNotificationProvider {
  /**
   * @param {object} opts
   * @param {Array<{name: string, instance: object}>} opts.chain các provider theo thứ tự
   * @param {string} [opts.name] tên provider ghi vào DB
   */
  constructor(opts = {}) {
    super({
      name: opts.name || 'fallback',
      available: true,
      reason: 'Chuỗi provider có fallback tự động.',
    });

    this.chain = Array.isArray(opts.chain) ? opts.chain.filter((p) => p && p.instance) : [];

    /**
     * Provider CHÍNH — provider được ghi vào DB và hiển thị trên UI.
     * Đây là provider đầu tiên trong chuỗi: khi nó hoạt động, người dùng
     * không thấy sự khác biệt so với việc dùng provider đó trực tiếp.
     */
    this.primary = this.chain[0] ? this.chain[0].instance : null;
  }

  /**
   * Chuỗi provider dưới dạng tên (để hiển thị/ghi log).
   * @returns {string[]}
   */
  getChainNames() {
    return this.chain.map((p) => p.name);
  }

  /**
   * Gửi tin, lần lượt qua từng provider trong chuỗi.
   *
   * @param {object} msg
   * @returns {Promise<object>} ProviderResult
   */
  async sendMessage(msg = {}) {
    if (this.chain.length === 0) {
      return makeResult({
        success: false,
        errorCode: ERROR_CODES.CONFIG_ERROR,
        errorMessage: 'Chuỗi provider rỗng — không có provider nào để gửi',
        retryable: false,
      });
    }

    let lastResult = null;
    let lastError = null;

    for (let i = 0; i < this.chain.length; i += 1) {
      const { name, instance } = this.chain[i];
      const isLast = i === this.chain.length - 1;

      try {
        const result = await instance.sendMessage(msg);
        lastResult = result;

        if (result && result.success) {
          /**
           * Thành công. Nếu đây không phải provider đầu tiên thì đã có
           * fallback xảy ra — ghi lại để operator biết nhánh nào đang
           * thực sự gửi tin.
           */
          if (i > 0) {
            logger.warn('[NOTIFY_FALLBACK] Đã fallback sang provider khác', {
              primary: this.chain[0].name,
              used: name,
              attempt: i + 1,
            });
          }

          return {
            ...result,
            raw: {
              ...(result.raw || {}),
              fallbackChain: this.getChainNames(),
              providerUsed: name,
              fallbackUsed: i > 0,
            },
          };
        }

        /**
         * Thất bại. Có fallback được không?
         */
        if (!isFallbackEligible(result)) {
          logger.error('[NOTIFY_FALLBACK] Lỗi không cho phép fallback — dừng chuỗi', {
            provider: name,
            errorCode: result && result.errorCode,
            deliveryStatus: result && result.deliveryStatus,
          });

          return {
            ...result,
            raw: {
              ...((result && result.raw) || {}),
              fallbackChain: this.getChainNames(),
              providerUsed: name,
              fallbackUsed: false,
              fallbackBlocked: true,
            },
          };
        }

        logger.warn('[NOTIFY_FALLBACK] Provider tạm thời lỗi — thử provider kế tiếp', {
          provider: name,
          errorCode: result && result.errorCode,
          next: this.chain[i + 1] ? this.chain[i + 1].name : null,
        });
      } catch (e) {
        /**
         * Provider NÉM exception. Theo hợp đồng, adapter không được ném —
         * nhưng nếu nó vẫn ném (lỗi lập trình trong adapter), ta coi đó
         * là lỗi TẠM THỜI và tiếp tục chuỗi, vì dừng ở đây sẽ mất thông
         * báo của khách.
         */
        lastError = e;
        logger.error('[NOTIFY_FALLBACK] Provider ném exception — thử provider kế tiếp', {
          provider: name,
          error: e && e.message,
        });

        if (isLast) {
          return makeResult({
            success: false,
            errorCode: ERROR_CODES.UNKNOWN_ERROR,
            errorMessage: e && e.message ? e.message : 'Provider ném exception',
            retryable: true,
          });
        }
      }
    }

    /**
     * Hết chuỗi mà không có provider nào thành công.
     *
     * ⚠️ Nếu lần cuối cho ra `unknown`, trả về `unknown` — KHÔNG retry mù.
     */
    if (lastResult) {
      return {
        ...lastResult,
        raw: {
          ...(lastResult.raw || {}),
          fallbackChain: this.getChainNames(),
          providerUsed: this.chain[this.chain.length - 1].name,
          fallbackUsed: true,
        },
      };
    }

    return makeUnknownResult({
      errorCode: ERROR_CODES.UNKNOWN_ERROR,
      errorMessage:
        lastError && lastError.message
          ? lastError.message
          : 'Không provider nào gửi được thông báo',
      raw: { fallbackChain: this.getChainNames() },
    });
  }

  /**
   * Kiểm tra kết nối — hỏi TẤT CẢ provider trong chuỗi.
   *
   * @param {object} opts
   * @returns {Promise<object>}
   */
  async testConnection(opts = {}) {
    const results = [];

    for (const { name, instance } of this.chain) {
      try {
        const res = await instance.testConnection(opts);
        results.push({ provider: name, ...res });
      } catch (e) {
        results.push({
          provider: name,
          success: false,
          message: e && e.message ? e.message : 'Lỗi kiểm tra kết nối',
        });
      }
    }

    const primary = results[0] || null;
    const anySuccess = results.some((r) => r.success);

    return {
      success: anySuccess,
      provider: this.name,
      available: this.available,
      message:
        primary && primary.success
          ? `Provider chính "${primary.provider}" kết nối thành công`
          : `Không provider nào kết nối được: ${results
              .map((r) => `${r.provider}: ${r.success ? 'OK' : 'LỖI'}`)
              .join(', ')}`,
      checkedAt: new Date().toISOString(),
      chain: results,
    };
  }

  /**
   * Trạng thái provider.
   * @returns {object}
   */
  getProviderStatus() {
    const chain = this.chain.map(({ name, instance }) => {
      try {
        return { provider: name, ...instance.getProviderStatus() };
      } catch (e) {
        return { provider: name, available: false, reason: e && e.message };
      }
    });

    return {
      provider: this.name,
      available: this.available,
      reason: 'Chuỗi provider có fallback tự động.',
      simulated: chain.length > 0 && chain.every((p) => p.simulated === true),
      chain,
      features: {
        sendMessage: true,
        testConnection: true,
        deliveryConfirmation: false,
        fallback: true,
      },
    };
  }
}

module.exports = {
  FallbackProvider,
  isFallbackEligible,
  DEFAULT_CHAIN,
};
