/**
 * NotificationProviderFactory — Chọn provider theo cấu hình
 * ─────────────────────────────────────────────────────────────────────────────
 * Provider hiện có:
 *  - 'mock'    : MockZaloAdapter — mô phỏng cho LOCAL DEVELOPMENT / test.
 *  - 'omicall' : OmniCallAdapter — provider đang chạy production.
 *  - 'gateway' : GatewayAdapter — BeerPOS Zalo Gateway (dịch vụ độc lập).
 *  - 'beer_zalo_hub': BeerZaloHubAdapter — Phase 2K, đẩy SỰ KIỆN công nợ
 *                    sang BeerZaloHub (inbox + hàng đợi + mapping nhóm Zalo).
 *  - 'disabled': không gửi thông báo nào (tắt hoàn toàn).
 *
 * Provider tương lai:
 *  - Chỉ được thêm vào SAU khi có API hợp lệ & được xác minh thực tế.
 *    Không viết connector giả lập, không reverse-engineer giao thức riêng tư,
 *    không điều khiển app Zalo.
 *
 * ƯU TIÊN CẤU HÌNH:
 *  1. `process.env.NOTIFICATION_PROVIDER` (dễ ghi đè khi chạy local/test)
 *  2. `settings.debt_notify_provider` (cấu hình trong UI)
 *  3. Mặc định: 'omicall' — GIỮ NGUYÊN hành vi production hiện tại.
 *
 * ⚠️ Vì sao mặc định là 'omicall' chứ không phải 'mock'?
 *  Mặc định 'mock' sẽ khiến hệ thống NGỪNG gửi tin thật khi ai đó cài lại /
 *  deploy mà quên set biến môi trường → mất thông báo cho khách. Giữ mặc định
 *  là provider đang chạy (omicall) an toàn hơn; muốn chạy local thì BẬT TẮT
 *  rõ ràng qua `NOTIFICATION_PROVIDER=mock` hoặc `debt_notify_provider=mock`.
 *
 * ⚠️ Provider MOCK mô phỏng — KHÔNG gửi tin thật vào Zalo.
 */

const logger = require('../../../utils/logger');
const db = require('../../../../database');
const { MockZaloAdapter } = require('./MockZaloAdapter');
const { OmniCallAdapter } = require('./OmniCallAdapter');
const { GatewayAdapter } = require('./GatewayAdapter');
const { BeerZaloHubAdapter } = require('./BeerZaloHubAdapter');
const { FallbackProvider, DEFAULT_CHAIN } = require('./FallbackProvider');

/** Tên provider hợp lệ. */
const PROVIDERS = {
  MOCK: 'mock',
  OMICALL: 'omicall',
  GATEWAY: 'gateway',
  BEER_ZALO_HUB: 'beer_zalo_hub',
  DISABLED: 'disabled',
  /**
   * Chuỗi provider có fallback tự động.
   *
   * ⚠️ Đây là provider dùng cho BƯỚC CHUYỂN ĐỔI: BeerZaloHub là chính,
   * OmniCall là dự phòng. Xem `FallbackProvider.js` để hiểu rõ các quy
   * tắc (đặc biệt: TUYỆT ĐỐI KHÔNG fallback khi trạng thái là `unknown`).
   */
  FALLBACK: 'beer_zalo_hub_with_fallback',
};

const registry = new Map();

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

  // Mặc định: 'omicall' — giữ nguyên hành vi production hiện tại.
  return PROVIDERS.OMICALL;
}

/**
 * Đọc chuỗi fallback từ settings.
 *
 * ⚠️ Chuỗi rỗng hoặc thiếu provider không hợp lệ → dùng chuỗi MẶC ĐỊNH.
 *  Một cấu hình hỏng không được phép làm hệ thống mất thông báo.
 *
 * @returns {string[]}
 */
function getConfiguredFallbackChain() {
  let raw = '';
  try {
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('debt_notify_fallback_chain');
    raw = row && row.value ? String(row.value) : '';
  } catch (_) {
    /* ignore */
  }

  if (!raw.trim()) return [...DEFAULT_CHAIN];

  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .filter((name) => name !== PROVIDERS.DISABLED);

  /**
   * Provider 'fallback' không thể nằm trong chính chuỗi của nó — nó sẽ
   * đệ quy vô hạn.
   */
  const withoutSelf = parsed.filter((name) => name !== PROVIDERS.FALLBACK);

  if (withoutSelf.length === 0) return [...DEFAULT_CHAIN];

  return withoutSelf;
}

/** Tạo instance provider theo tên (không cache). */
function createProvider(name) {
  switch (name) {
    case PROVIDERS.OMICALL:
      return new OmniCallAdapter();
    case PROVIDERS.GATEWAY:
      return new GatewayAdapter();
    case PROVIDERS.BEER_ZALO_HUB:
      return new BeerZaloHubAdapter();
    case PROVIDERS.FALLBACK:
      return createFallbackProvider();
    case PROVIDERS.MOCK:
    default:
      return new MockZaloAdapter();
  }
}

/**
 * Tạo chuỗi provider có fallback.
 *
 * ⚠️ Chuỗi được dựng từ CẤU HÌNH, và mỗi provider trong chuỗi là một
 *  instance RIÊNG — không dùng chung instance với provider đơn lẻ, để
 *  đổi cấu hình giữa chừng không làm provider cũ "bị dính" cấu hình mới.
 *
 * @returns {FallbackProvider}
 */
function createFallbackProvider() {
  const chain = getConfiguredFallbackChain();

  const chainInstances = chain
    .map((providerName) => {
      const instance = createProvider(providerName);
      return { name: providerName, instance };
    })
    .filter((entry) => entry.instance);

  logger.info('[NOTIFY] Khởi tạo chuỗi provider có fallback', {
    chain: chainInstances.map((c) => c.name),
  });

  return new FallbackProvider({
    name: PROVIDERS.FALLBACK,
    chain: chainInstances,
  });
}

/**
 * Lấy provider đang cấu hình (singleton theo tên).
 * @param {string} [name] - ép dùng provider cụ thể
 */
function getProvider(name) {
  const target = String(name || getConfiguredProviderName() || PROVIDERS.MOCK)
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
  return String(getConfiguredProviderName() || PROVIDERS.MOCK).trim().toLowerCase();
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

  /**
   * Chuỗi fallback CŨNG dùng BeerZaloHub làm chính, nên nó cũng "là
   * BeerZaloHub" theo nghĩa: nhóm Zalo nằm ở phía BeerZaloHub, không
   * nằm ở BeerPOS.
   */
  if (target === PROVIDERS.FALLBACK) return true;

  return target === PROVIDERS.BEER_ZALO_HUB;
}

/**
 * Provider có phải chuỗi fallback không.
 *
 * @param {string} [name]
 * @returns {boolean}
 */
function isFallback(name) {
  return String(name || getProviderName()).trim().toLowerCase() === PROVIDERS.FALLBACK;
}

module.exports = {
  PROVIDERS,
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
