/**
 * NotificationProviderFactory — Chọn provider theo cấu hình
 * ─────────────────────────────────────────────────────────────────────────────
 * CP11 — OMNICALL DECOMMISSION
 *
 * Provider hiện có:
 *  - 'mock'    : MockZaloAdapter — mô phỏng cho LOCAL DEVELOPMENT / test.
 *  - 'gateway' : GatewayAdapter — BeerPOS Zalo Gateway (dịch vụ độc lập).
 *  - 'beer_zalo_hub': BeerZaloHubAdapter — provider CHÍNH, đẩy SỰ KIỆN công
 *                    nợ sang BeerZaloHub (inbox + hàng đợi + mapping nhóm Zalo
 *                    + Manual Group Relay dự phòng).
 *  - 'disabled': không gửi thông báo nào (tắt hoàn toàn).
 *
 * ⚠️ OmniCall ĐÃ BỊ GỠ KHỎI RUNTIME (CP11.1):
 *  - `PROVIDERS.OMICALL` không còn tồn tại.
 *  - `PROVIDERS.FALLBACK` (`beer_zalo_hub_with_fallback`) không còn tồn tại:
 *    không có chuỗi dự phòng về OmniCall nữa.
 *  - Tên provider đã bị loại bỏ vẫn được nhận ra để báo lỗI RÕ RÀNG thay
 *    vì âm thầm rơi về `mock` (xem `DECOMMISSIONED_PROVIDERS`).
 *
 * Provider tương lai:
 *  - Chỉ được thêm vào SAU khi có API hợp lệ & được xác minh thực tế.
 *    Không viết connector giả lập, không reverse-engineer giao thức riêng tư,
 *    không điều khiển app Zalo.
 *
 * ƯU TIÊN CẤU HÌNH:
 *  1. `process.env.NOTIFICATION_PROVIDER` (dễ ghi đè khi chạy local/test)
 *  2. `settings.debt_notify_provider` (cấu hình trong UI)
 *  3. Mặc định: 'beer_zalo_hub' — hệ thống điều phối DUY NHẤT.
 *
 * ⚠️ Vì sao mặc định là 'beer_zalo_hub' chứ không phải 'mock'?
 *  Mặc định 'mock' sẽ khiến hệ thống NGỪNG gửi tin thật khi ai đó cài lại /
 *  deploy mà quên set biến môi trường → mất thông báo cho khách.
 *
 * ⚠️ Provider MOCK mô phỏng — KHÔNG gửi tin thật vào Zalo.
 */

const logger = require('../../../utils/logger');
const db = require('../../../../database');
const { MockZaloAdapter } = require('./MockZaloAdapter');
const { GatewayAdapter } = require('./GatewayAdapter');
const { BeerZaloHubAdapter } = require('./BeerZaloHubAdapter');

/** Tên provider hợp lệ. */
const PROVIDERS = {
  MOCK: 'mock',
  GATEWAY: 'gateway',
  BEER_ZALO_HUB: 'beer_zalo_hub',
  DISABLED: 'disabled',
};

/**
 * Tên provider ĐÃ BỊ LOẠI BỎ (CP11).
 *
 * ⚠️ Chúng được giữ lại ở đây KHÔNG phải để dùng lại, mà để báo lỗI RÕ
 *    RÀNG khi cấu hình cũ còn sót lại trong DB / env / UI:
 *
 *    `debt_notify_provider = 'omicall'` còn nằm trong production sau khi
 *    deploy → hệ thống phải báo "provider này đã bị gỡ" chứ không được im
 *    lặng rơi về `mock` (mất thông báo) hay tự rơi về BeerZaloHub (đổi hành
 *    vi ngoài ý muốn).
 *
 * @type {ReadonlySet<string>}
 */
const DECOMMISSIONED_PROVIDERS = new Set([
  'omicall',
  'fallback',
  'beer_zalo_hub_with_fallback',
]);

const registry = new Map();

/**
 * Lỗi ném ra khi cấu hình trỏ tới provider không hợp lệ / đã bị gỡ.
 *
 * ⚠️ Đây là lỗi CẤU HÌNH, không phải lỗi tạm thời → KHÔNG được retry.
 */
class ProviderConfigurationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ProviderConfigurationError';
    this.code = 'PROVIDER_CONFIG_ERROR';
    this.details = details;
  }
}

/**
 * Provider "disabled" — không gửi thông báo nào.
 *
 * ⚠️ Nó TỰ trả về một kết quả THẤT BẠI rõ ràng thay vì ném lỗi: lỗi cấu
 *    hình provider là lỗi VĨNH VIỄN, và worker đã xử lý lỗi vĩnh viễn bằng
 *    cách đánh dấu job là failed (không retry mù).
 */
class DisabledProvider {
  constructor() {
    this.name = PROVIDERS.DISABLED;
    this.available = false;
    this.reason = 'Thông báo công nợ đã bị tắt (provider = disabled).';
  }

  async sendMessage() {
    return {
      success: false,
      providerMessageId: null,
      errorCode: 'CONFIG_ERROR',
      errorMessage: this.reason,
      acceptedAt: null,
      deliveryStatus: 'failed',
      retryable: false,
      raw: null,
    };
  }

  async testConnection() {
    return {
      success: true,
      provider: this.name,
      available: false,
      message: this.reason,
      checkedAt: new Date().toISOString(),
    };
  }

  getProviderStatus() {
    return {
      provider: this.name,
      available: false,
      reason: this.reason,
      simulated: false,
      features: { sendMessage: false, testConnection: true, deliveryConfirmation: false },
    };
  }
}

/** Đọc setting `debt_notify_provider`. */
function getConfiguredProviderName() {
  const fromEnv = String(process.env.NOTIFICATION_PROVIDER || '').trim().toLowerCase();
  if (fromEnv) return fromEnv;

  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('debt_notify_provider');
    const val = row && row.value ? String(row.value).trim().toLowerCase() : '';
    if (val) return val;
  } catch (_) {
    /* ignore */
  }

  // Mặc định: BeerZaloHub — hệ thống điều phối duy nhất.
  return PROVIDERS.BEER_ZALO_HUB;
}

/**
 * Chuỗi fallback KHÔNG CÒN tồn tại sau CP11.
 *
 * ⚠️ Hàm này được GIỮ LẠI như một "cổng chặn" để các caller cũ không gọi
 *    nhầm vào logic đã bị gỡ. Nó KHÔNG dựng chuỗi provider nào — chuỗi
 *    dự phòng về OmniCall không còn được phép tồn tại.
 *
 * @returns {string[]} luôn rỗng
 */
function getConfiguredFallbackChain() {
  return [];
}

/** Tạo instance provider theo tên (không cache). */
function createProvider(name) {
  switch (name) {
    case PROVIDERS.GATEWAY:
      return new GatewayAdapter();
    case PROVIDERS.BEER_ZALO_HUB:
      return new BeerZaloHubAdapter();
    case PROVIDERS.MOCK:
      return new MockZaloAdapter();
    case PROVIDERS.DISABLED:
      return new DisabledProvider();
    default:
      /**
       * FAIL-CLOSED: một tên provider lạ KHÔNG được âm thầm rơi về mock.
       * Rơi về mock = hệ thống "thành công" mà không gửi gì cả.
       */
      throw new ProviderConfigurationError(
        `Provider "${name}" không hợp lệ. Hợp lệ: ${Object.values(PROVIDERS).join(', ')}`,
        { provider: name }
      );
  }
}

/**
 * Lấy provider đang cấu hình (singleton theo tên).
 *
 * ⚠️ Tên provider đã bị GỠ (OmniCall, chuỗi fallback) → ném lỗi cấu hình
 *    RÕ RÀNG, KHÔNG rơi về provider khác.
 *
 * @param {string} [name] - ép dùng provider cụ thể
 */
function getProvider(name) {
  const target = String(name || getConfiguredProviderName() || PROVIDERS.BEER_ZALO_HUB)
    .trim()
    .toLowerCase();

  if (DECOMMISSIONED_PROVIDERS.has(target)) {
    throw new ProviderConfigurationError(
      `Provider "${target}" đã bị loại bỏ (CP11). Hệ thống điều phối duy nhất là ` +
        `"${PROVIDERS.BEER_ZALO_HUB}". Hãy cập nhật debt_notify_provider / NOTIFICATION_PROVIDER.`,
      { provider: target, decommissioned: true }
    );
  }

  if (!registry.has(target)) {
    const instance = createProvider(target);
    registry.set(target, instance);
    logger.info('[NOTIFY] Provider khởi tạo', {
      provider: target,
      simulated: target === PROVIDERS.MOCK,
    });
  }
  return registry.get(target);
}

/** Xoá cache provider (dùng trong test / sau khi đổi cấu hình). */
function resetProviders() {
  registry.clear();
}

/**
 * Tên provider đang dùng (để ghi vào DB).
 */
function getProviderName() {
  return String(getConfiguredProviderName() || PROVIDERS.BEER_ZALO_HUB).trim().toLowerCase();
}

/**
 * Provider có phải bản mô phỏng không (để UI cảnh báo).
 */
function isSimulated(name) {
  return String(name || getProviderName()).trim().toLowerCase() === PROVIDERS.MOCK;
}

/**
 * Provider có phải Gateway không.
 *
 * ⚠️ Với Gateway, `gateway_groups` là nguồn sự thật (source of truth) về
 *    liên kết khách ↔ nhóm. BeerPOS giữ `debt_customer_groups` chỉ để
 *    tương thích & dự phòng → KHÔNG được chặn job chỉ vì thiếu group cục bộ.
 */
function isGateway(name) {
  return String(name || getProviderName()).trim().toLowerCase() === PROVIDERS.GATEWAY;
}

/**
 * Provider có phải BeerZaloHub không.
 *
 * ⚠️ Với BeerZaloHub, việc tra cứu nhóm Zalo KHÔNG nằm ở BeerPOS:
 *    `customer_mappings` phía BeerZaloHub là nguồn sự thật. BeerPOS giữ
 *    `debt_customer_groups` chỉ để tương thích & dự phòng → KHÔNG được
 *    chặn job chỉ vì thiếu group cục bộ.
 *
 *    Đây là LÝ DO adapter phải đẩy SỰ KIỆN chứ không phải tin nhắn: nhóm
 *    Zalo chỉ biết ở phía nhận.
 */
function isBeerZaloHub(name) {
  const target = String(name || getProviderName()).trim().toLowerCase();
  return target === PROVIDERS.BEER_ZALO_HUB;
}

/**
 * Chuỗi fallback KHÔNG còn tồn tại (CP11).
 *
 * ⚠️ Hàm này luôn trả về `false`. Nó được giữ lại vì nhiều call site cũ vẫn
 *    hỏi "có đang chạy chuỗi fallback không" — và câu trả lời đúng là "không".
 *
 * @param {string} [_name]
 * @returns {boolean}
 */
function isFallback(_name) {
  return false;
}

module.exports = {
  PROVIDERS,
  DECOMMISSIONED_PROVIDERS,
  ProviderConfigurationError,
  getProvider,
  getProviderName,
  getConfiguredProviderName,
  getConfiguredFallbackChain,
  isSimulated,
  isGateway,
  isBeerZaloHub,
  isFallback,
  resetProviders,
  createProvider
};
