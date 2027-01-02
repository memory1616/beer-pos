/**
 * NotificationProviderFactory — Chọn provider theo cấu hình
 * ─────────────────────────────────────────────────────────────────────────────
 * Provider hợp lệ:
 *  - 'beer_zalo_hub': BeerZaloHubAdapter — provider CHÍNH, đẩy SỰ KIỆN công
 *                    nợ sang BeerZaloHub (inbox + hàng đợi + mapping nhóm Zalo
 *                    + Manual Group Relay dự phòng khi connector mất session).
 *  - 'mock'         : MockZaloAdapter — mô phỏng cho LOCAL DEVELOPMENT / test.
 *  - 'disabled'     : không gửi thông báo nào (tắt hoàn toàn).
 *
 * ƯU TIÊN CẤU HÌNH:
 *  1. `process.env.NOTIFICATION_PROVIDER` (dễ ghi đè khi chạy local/test)
 *  2. `settings.debt_notify_provider` (cấu hình trong UI)
 *  3. Mặc định: 'beer_zalo_hub'.
 *
 * Tên provider lạ (kể cả giá trị cũ của kênh đã gỡ) -> ném ProviderConfigurationError,
 * KHÔNG âm thầm rơi về 'mock'. Migration 087/088 chuyển cấu hình cũ trong DB sang 'beer_zalo_hub'.
 */

const logger = require('../../../utils/logger');
const db = require('../../../../database');
const { MockZaloAdapter } = require('./MockZaloAdapter');
const { BeerZaloHubAdapter } = require('./BeerZaloHubAdapter');

/** Tên provider hợp lệ. */
const PROVIDERS = {
  MOCK: 'mock',
  BEER_ZALO_HUB: 'beer_zalo_hub',
  DISABLED: 'disabled',
};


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

/** Tạo instance provider theo tên (không cache). */
function createProvider(name) {
  switch (name) {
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
 * ⚠️ Tên provider không hợp lệ → ném lỗi cấu hình RÕ RÀNG, KHÔNG rơi về provider khác.
 *
 * @param {string} [name] - ép dùng provider cụ thể
 */
function getProvider(name) {
  const target = String(name || getConfiguredProviderName() || PROVIDERS.BEER_ZALO_HUB)
    .trim()
    .toLowerCase();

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

module.exports = {
  PROVIDERS,
  ProviderConfigurationError,
  getProvider,
  getProviderName,
  getConfiguredProviderName,
  isSimulated,
  isBeerZaloHub,
  resetProviders,
  createProvider
};
