/**
 * BeerZaloHubClient — HTTP client tới BeerZaloHub Integration API
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Đây là ĐIỂM LIÊN LẠC DUY NHẤT giữa BeerPOS và BeerZaloHub. Không có
 *  logic nghiệp vụ nào nằm ở đây — chỉ gọi HTTP, ký HMAC, quản lý timeout
 *  và chuẩn hoá lỗi.
 *
 * ⚠️ NGUYÊN TẮC BẤT DI BẤT DỊCH:
 *  1. KHÔNG BAO GIỜ throw ra ngoài (luôn trả về object kết quả) → lỗi
 *     BeerZaloHub KHÔNG BAO GIỜ làm hỏng giao dịch thanh toán đã commit.
 *  2. KHÔNG log secret, KHÔNG log chữ ký.
 *  3. Timeout luôn có (không treo worker vô hạn).
 *  4. Phân biệt rõ "chưa nhận" với "không xác định" — vì một lần retry mù
 *     có thể tạo thông báo trùng.
 *
 * ⚠️ HỢP ĐỒNG KÝ (giống hệt phía nhận — `src/middleware/integration-auth.js`):
 *   signature = HMAC-SHA256(secret, timestamp + "." + rawBody)
 *   gửi qua  X-Integration-Timestamp: <unix giây>
 *              X-Integration-Signature: sha256=<hex>
 *
 * ⚠️ CHỮ KÝ PHẢI PHẢI TRÊN ĐÚNG BYTE THÔ:
 *   JSON đã parse rồi serialize lại KHÔNG phải cùng byte sequence (thứ tự
 *   khoá, định dạng số, khoảng trắng đều đổi). Vì vậy client serialize MỘT
 *   lần rồi gửi CHÍNH buffer đó — không serialize lần hai.
 *
 * CẤU HÌNH (ưu tiên):
 *  1. Biến môi trường `BEERZALOHUB_URL` / `BEERZALOHUB_INTEGRATION_SECRET`
 *  2. `settings.beerzalohub_url` / `settings.beerzalohub_integration_secret`
 *
 * Đổi kênh gửi: ghi `settings.debt_notify_provider` sang provider hợp lệ khác.
 */

const crypto = require('node:crypto');
const { setSetting, getSettingStringKeepEmpty: getSetting } = require('../../../utils/settings');
const logger = require('../../../utils/logger');

const DEFAULT_URL = 'http://localhost:3180';
const DEFAULT_TIMEOUT_MS = 10000;
const DEBT_EVENTS_PATH = '/api/v1/integrations/beerpos/debt-events';

/**
 * Độ dài tối thiểu của secret (khớp phía nhận: 32 ký tự = 256 bit).
 * Secret ngắn không đủ entropy để chống dò mật offline.
 */
const MIN_SECRET_LENGTH = 32;

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Bỏ dấu "/" cuối base URL. */
function normalizeBaseUrl(raw) {
  const base = String(raw || '').trim() || DEFAULT_URL;
  return base.replace(/\/+$/, '');
}

/**
 * Cấu hình hiện tại.
 *
 * ⚠️ `configured` KHÔNG nói "secret đúng" — nó nói "có secret đủ độ dài".
 * Secret quá ngắn bị coi như chưa cấu hình, vì gửi bằng secret yếu thì tệ
 * hơn là không gửi.
 */
function getConfig() {
  const envUrl = String(process.env.BEERZALOHUB_URL || '').trim();
  const envSecret = String(process.env.BEERZALOHUB_INTEGRATION_SECRET || '').trim();

  const baseUrl = normalizeBaseUrl(envUrl || getSetting('beerzalohub_url', DEFAULT_URL));
  const secret = envSecret || getSetting('beerzalohub_integration_secret', '').trim();

  const timeoutMs = Math.min(
    Math.max(
      parseInt(process.env.BEERZALOHUB_TIMEOUT_MS, 10) ||
        parseInt(getSetting('beerzalohub_timeout_ms', ''), 10) ||
        DEFAULT_TIMEOUT_MS,
      1000
    ),
    120000
  );

  return {
    baseUrl,
    secret,
    timeoutMs,
    configured: secret.length >= MIN_SECRET_LENGTH,
    secretLength: secret.length
  };
}

/**
 * Cấu hình cho UI (KHÔNG lộ secret dạng rõ).
 */
function getPublicConfig() {
  const cfg = getConfig();
  return {
    baseUrl: cfg.baseUrl,
    timeoutMs: cfg.timeoutMs,
    configured: cfg.configured,
    secretLength: cfg.secretLength,
    secretMasked: cfg.secret ? cfg.secret.slice(0, 4) + '••••••' + cfg.secret.slice(-4) : ''
  };
}

/**
 * Lưu cấu hình vào bảng `settings`.
 * `secret` undefined/null → giữ nguyên giá trị cũ.
 *
 * ⚠️ CHỈ ghi secret khi ADMIN xác nhận rõ ràng. Không tự động đồng bộ.
 */
function saveConfig(patch = {}) {
  try {
    if (patch.secret !== undefined && patch.secret !== null) {
      const value = String(patch.secret).trim();
      setSetting('beerzalohub_integration_secret', value);
    }
    if (patch.baseUrl !== undefined && patch.baseUrl !== null) {
      setSetting('beerzalohub_url', normalizeBaseUrl(patch.baseUrl));
    }
    if (patch.timeoutMs !== undefined && patch.timeoutMs !== null) {
      const t = parseInt(patch.timeoutMs, 10);
      if (Number.isFinite(t) && t >= 1000 && t <= 120000) {
        setSetting('beerzalohub_timeout_ms', String(t));
      }
    }
    return { success: true };
  } catch (e) {
    logger.error('[BEERZALOHUB] saveConfig error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * fetch có timeout (Node 18+ có fetch global).
 */
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tính chữ ký HMAC-SHA256.
 *
 * @param {string} secret
 * @param {number} timestamp - unix giây
 * @param {Buffer|string} rawBody
 * @returns {string} `sha256=<hex>`
 */
function computeSignature(secret, timestamp, rawBody) {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
  const digest = crypto
    .createHmac('sha256', secret)
    .update(String(timestamp), 'utf8')
    .update('.', 'utf8')
    .update(body)
    .digest('hex');
  return `sha256=${digest}`;
}

/**
 * Gửi MỘT event Phase 2K tới Integration API của BeerZaloHub.
 *
 * @param {object} event - event đã dựng bởi BeerZaloHubEventBuilder
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:boolean, status:number, data:object|null,
 *   error:string|null, code:string|null, networkError:boolean, timeout:boolean}>}
 */
async function sendDebtEvent(event, opts = {}) {
  const cfg = getConfig();

  if (!cfg.configured) {
    return {
      ok: false,
      status: 0,
      data: null,
      error:
        cfg.secretLength > 0
          ? `Secret tích hợp BeerZaloHub quá ngắn (${cfg.secretLength}/${MIN_SECRET_LENGTH} ký tự)`
          : 'Chưa cấu hình secret tích hợp BeerZaloHub',
      code: 'BEERZALOHUB_NOT_CONFIGURED',
      networkError: false,
      timeout: false
    };
  }

  /**
   * Serialize MỘT lần. Buffer này được gửi NGUYÊN VẸN — ký trên đúng byte
   * mà phía nhận sẽ đọc.
   */
  const rawBody = Buffer.from(JSON.stringify(event), 'utf8');
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = computeSignature(cfg.secret, timestamp, rawBody);

  const url = cfg.baseUrl + DEBT_EVENTS_PATH;

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-integration-timestamp': String(timestamp),
        'x-integration-signature': signature
      },
      body: rawBody,
      timeout: opts.timeoutMs || cfg.timeoutMs
    });
  } catch (e) {
    /**
     * Phân biệt 2 tình huống (quyết định có retry hay không):
     *  - TIMEOUT: BeerZaloHub có thể ĐÃ nhận & đã lưu event → không xác định
     *    được kết quả → KHÔNG retry mù (nguy cơ thông báo trùng).
     *  - KẾT NỐI THẤT BẠI (refused / DNS / network down): BeerZaloHub CHƯA
     *    hề nhận yêu cầu → có thể retry an toàn.
     */
    const isTimeout = e && (e.name === 'AbortError' || /abort/i.test(e.message || ''));
    logger.error('[BEERZALOHUB] Không gọi được BeerZaloHub', {
      url,
      method: 'POST',
      timeout: !!isTimeout,
      error: e && e.message
    });
    return {
      ok: false,
      status: 0,
      data: null,
      error: isTimeout
        ? `BeerZaloHub timeout sau ${opts.timeoutMs || cfg.timeoutMs}ms`
        : `Không kết nối được BeerZaloHub: ${(e && e.message) || 'unknown'}`,
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: !!isTimeout
    };
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { raw: text };
    }
  }

  /**
   * 202 = event MỚI, đã lưu bền vững.
   * 200 = event TRÙNG (đã lưu trước đó) → KHÔNG phải lỗi, KHÔNG tạo job mới.
   * Cả hai đều là "đã nhận" → dispatcher đánh dấu hàng đã gửi.
   */
  if (res.status === 202 || res.status === 200) {
    return {
      ok: true,
      status: res.status,
      data,
      error: null,
      code: null,
      networkError: false,
      timeout: false
    };
  }

  const code = (data && data.code) || null;
  const message = (data && (data.message || data.error)) || `HTTP ${res.status}`;
  logger.warn('[BEERZALOHUB] BeerZaloHub từ chối yêu cầu', {
    url,
    status: res.status,
    code
  });

  return {
    ok: false,
    status: res.status,
    data,
    error: message,
    code,
    networkError: false,
    timeout: false
  };
}

/**
 * Kiểm tra BeerZaloHub còn sống không.
 *
 * ⚠️ Health endpoint của Integration API không tồn tại (router chỉ có
 * `/beerpos/debt-events` và 404 cho phần còn lại). Vì vậy "kiểm tra kết nối"
 * ở đây là một request CÓ CHỮ KÝ hợp lệ — và ta dựa vào MÃ LỖI trả về:
 *   - 400/422 → kết nối OK, nhưng payload không hợp lệ (kết nối vẫn sống);
 *   - 401/503 → KHÔNG kết nối được (sai secret / chưa cấu hình).
 */
async function health() {
  const cfg = getConfig();

  if (!cfg.configured) {
    return {
      success: false,
      status: 0,
      data: null,
      baseUrl: cfg.baseUrl,
      error: cfg.secretLength > 0 ? 'Secret quá ngắn' : 'Chưa cấu hình secret'
    };
  }

  /**
   * Một event hợp lệ về MẶC ĐỊNH (sẽ bị từ chối vì thiếu khoá bắt buộc),
   * nhưng đủ để chứng minh: mạng tới, chữ ký đúng, máy chủ sống.
   *
   * ⚠️ `occurredAt` PHẢI CỐ ĐỊNH, không dùng `new Date()`.
   *
   * Phía nhận định danh một event bằng `eventId` + HASH của payload thô. Cùng
   * một `eventId` với payload KHÁC là `409 EVENT_ID_CONFLICT` — không phải
   * lỗi mạng, mà là "cùng id, nội dung khác".
   *
   * Vì vậy một probe có `occurredAt` động sẽ đổi payload mỗi lần gọi → hash
   * đổi → 409. Lần probe ĐẦU được nhận (202), và MỌI lần probe SAU bị 409.
   *
   * Hệ quả: `health()` coi 409 là "không kết nối được" → nút "kiểm tra kết
   * nối" trong UI luôn báo lỗi, dù hệ thống hoàn toàn ổn. Đây là lỗi thật,
   * đã xảy ra trên production.
   *
   * Mốc thời gian cố định cũng làm probe DETERMINISTIC: cùng payload → cùng
   * hash → phía nhận coi là DUPLICATE (200) → vẫn chứng minh mạng + chữ ký
   * còn sống, và không ghi thêm event nào.
   */
  const probe = {
    eventId: 'beerpos:PROBE:tx:0',
    eventType: 'PAYMENT_RECEIVED_SEPAY',
    source: 'beerpos',
    occurredAt: '1970-01-01T00:00:00.000Z',
    customer: { customerId: '0', customerName: null },
    transaction: { transactionId: '0', amount: 0, currency: 'VND' },
    metadata: {}
  };

  const res = await sendDebtEvent(probe, { timeoutMs: Math.min(cfg.timeoutMs, 5000) });

  if (res.ok) {
    return { success: true, status: res.status, data: res.data, baseUrl: cfg.baseUrl };
  }

  /**
   * 400/422 = máy chủ SỐNG và đã xác thực chữ ký (nó từ chối vì LÝ DO NỘI
   * DUNG). 401/503 = không xác thực được → coi như không kết nối.
   *
   * 409 = `EVENT_ID_CONFLICT`: server ĐÃ nhận, ĐÃ xác thực chữ ký và trả lời
   * vì `eventId` đã tồn tại với nội dung khác. Đó cũng là bằng chứng máy chủ
   * sống và chữ ký đúng — nên nó cũng là "alive".
   *
   * ⚠️ Trước đây 409 bị coi là "không kết nối được", và nút "kiểm tra kết nối"
   * trong UI luôn báo lỗi. Đó là lỗi thật, đã xảy ra trên production.
   */
  const alive = res.status === 400 || res.status === 422 || res.status === 409;
  return {
    success: alive,
    status: res.status,
    data: res.data,
    baseUrl: cfg.baseUrl,
    error: alive ? null : res.error
  };
}

module.exports = {
  DEFAULT_URL,
  DEFAULT_TIMEOUT_MS,
  MIN_SECRET_LENGTH,
  DEBT_EVENTS_PATH,
  getConfig,
  getPublicConfig,
  saveConfig,
  computeSignature,
  sendDebtEvent,
  health
};
