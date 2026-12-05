/**
 * BeerZaloHubTestSendClient - HTTP client toi TEST-SEND WRITE API cua BeerZaloHub
 * -----------------------------------------------------------------------------
 * MUC TIEU:
 *  Gui tin nhan KIEM TRA (controlled test send) vao mot nhom Zalo that, de
 *  nhan vien BeerPOS kiem tra duong gui tin co that hay khong.
 *
 * TACH BIET HOAN TOAN voi cac client khac:
 *  - `BeerZaloHubClient`        -> HMAC, ky SU KIEN, `/api/v1/integrations/...`.
 *  - `BeerZaloHubCatalogClient` -> Bearer, DOC, `/api/v1/zalo/*`.
 *  - `BeerZaloHubMappingClient` -> Bearer, GHI 2 endpoint, `/api/v1/mappings*`.
 *  - `BeerZaloHubTestSendClient`-> Bearer, GHI 1 endpoint, `/api/v1/test-send`.
 *
 * Credential cung KHAC NHAU:
 *  - Integration API: `BEERZALOHUB_INTEGRATION_SECRET` (khoa ky).
 *  - Catalog:         `BEERPOS_CATALOG_SECRET` (chi doc).
 *  - Mapping write:   `BEERPOS_MAPPING_SECRET` (ghi 2 endpoint).
 *  - Test send:       `BEERPOS_TEST_SEND_SECRET` (ghi 1 endpoint - GHI THAT).
 *
 * Ly do tach: day la endpoint DUY NHAT GHI VAO MOT Nhom Zalo THAT. Neu
 * dung chung secret catalog (chi doc) thi bi loi quyen. Neu dung chung secret
 * mapping (2 endpoint ghi) thi "ghi vao nhom that" bi lan sang mot quyen
 * khac. Mot credential - MOT Y NGHIA - la nguyen tac da chot.
 *
 * NGUYEN TAC BAT DI BAT DIS (giong cac client khac):
 *  1. KHONG BAO GIO throw ra ngoai - luon tra ve object ket qua.
 *  2. KHONG log secret.
 *  3. Timeout luon co.
 *  4. Phan biet "chua nhan" (ket noi that bai -> retry an toan) voi
 *     "khong xac dinh" (timeout -> KHONG retry mu).
 *
 * FAIL-CLOSED:
 *  Chua cau hinh `BEERPOS_TEST_SEND_SECRET` -> client KHONG gui request nao
 *  va tra ve `TEST_SEND_NOT_CONFIGURED`. KHONG fallback sang secret tich hop,
 *  secret catalog, secret mapping hay admin key.
 *
 * HOP DONG TEST-SEND:
 *  - `POST /api/v1/test-send` voi body `{ conversationId, testId, confirmed }`.
 *  - `conversationId` la UUID của CONVERSATION trong BeerZaloHub (catalogId),
 *    KHONG phai native group id. Nhom duoc tra o phia nhan.
 *  - `confirmed` phai literally `true` - dau hieu "toi xac nhan gui tin that".
 *  - `testId` la ma kiem tra tu cho nguoi? moi, de phia nhan tu choi trung.
 *
 * ⚠️ KET QUA "ACCEPTED" KHONG PHAI "DELIVERED":
 *  BeerZaloHub tra 200 = "provider da nhan tin", KHONG chung minh tin da
 *  toi nhom Zalo. Client giu nguyen ranh giới nay.
 */

const { getSettingStringKeepEmpty: getSetting } = require('../../../utils/settings');
const logger = require('../../../utils/logger');

const DEFAULT_URL = 'http://localhost:3180';
const DEFAULT_TIMEOUT_MS = 15_000;
const TEST_SEND_PATH = '/api/v1/test-send';

/**
 * Do dai toi thieu cua secret (khop phia nhan: 32 ky tu = 256 bit).
 */
const MIN_SECRET_LENGTH = 32;

/**
 * Ma loi cua client.
 */
const TEST_SEND_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: 'TEST_SEND_NOT_CONFIGURED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  INVALID_REQUEST: 'INVALID_REQUEST',
  UNAVAILABLE: 'UNAVAILABLE',
  TIMEOUT: 'TIMEOUT',
  SERVER_ERROR: 'SERVER_ERROR'
});

/** Bo dau "/" cuoi base URL. */
function normalizeBaseUrl(raw) {
  const base = String(raw || '').trim() || DEFAULT_URL;
  return base.replace(/\/+$/, '');
}

/**
 * Cau hinh hien tai.
 *
 * `configured` KHONG noi "secret dung" - no noi "co secret du do dai".
 */
function getConfig() {
  const envUrl = String(process.env.BEERZALOHUB_URL || '').trim();
  const envSecret = String(process.env.BEERPOS_TEST_SEND_SECRET || '').trim();

  const baseUrl = normalizeBaseUrl(envUrl || getSetting('beerzalohub_url', DEFAULT_URL));
  const secret = envSecret || String(getSetting('beerpos_test_send_secret', '') || '').trim();

  const timeoutMs = Math.min(
    Math.max(
      parseInt(process.env.BEERZALOHUB_TEST_SEND_TIMEOUT_MS, 10) ||
        parseInt(getSetting('beerzalohub_test_send_timeout_ms', ''), 10) ||
        DEFAULT_TIMEOUT_MS,
      1000
    ),
    120_000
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
 * Cau hinh cho UI (KHONG lo secret dang ro).
 */
function getPublicConfig() {
  const cfg = getConfig();
  return {
    baseUrl: cfg.baseUrl,
    timeoutMs: cfg.timeoutMs,
    configured: cfg.configured,
    secretLength: cfg.secretLength,
    secretMasked: cfg.secret ? `${cfg.secret.slice(0, 4)}••••••${cfg.secret.slice(-4)}` : ''
  };
}

/**
 * Map HTTP status -> error code.
 */
function statusToCode(status) {
  if (status === 401) return TEST_SEND_ERROR_CODES.UNAUTHORIZED;
  if (status === 403) return TEST_SEND_ERROR_CODES.FORBIDDEN;
  if (status === 404) return TEST_SEND_ERROR_CODES.NOT_FOUND;
  if (status === 409) return TEST_SEND_ERROR_CODES.CONFLICT;
  if (status === 429) return TEST_SEND_ERROR_CODES.RATE_LIMITED;
  if (status === 400 || status === 422) return TEST_SEND_ERROR_CODES.INVALID_REQUEST;
  if (status >= 500) return TEST_SEND_ERROR_CODES.SERVER_ERROR;
  return TEST_SEND_ERROR_CODES.UNAVAILABLE;
}

/**
 * Thuc hien MOT request toi Test-Send API.
 *
 * @param {object} params
 * @param {string} params.method
 * @param {string} params.path (da gom query string)
 * @param {object} [params.body]
 * @param {object} [params.fetchImpl] fetch gia (test)
 * @param {number} [params.timeoutMs]
 * @returns {Promise<{ok:boolean,status:number,data:object|null,error:string|null,
 *                    code:string|null,networkError:boolean,timeout:boolean}>}
 */
async function request({ method = 'POST', path, body = undefined, fetchImpl, timeoutMs }) {
  const cfg = getConfig();

  /**
   * FAIL-CLOSED: khong co secret -> KHONG gui request nao.
   */
  if (!cfg.configured) {
    return {
      ok: false,
      status: 0,
      data: null,
      error:
        cfg.secretLength > 0
          ? `Secret test-send BeerZaloHub qua ngan (${cfg.secretLength}/${MIN_SECRET_LENGTH} ky tu)`
          : 'Chua cau hinh secret test-send BeerZaloHub',
      code: TEST_SEND_ERROR_CODES.NOT_CONFIGURED,
      networkError: false,
      timeout: false
    };
  }

  const doFetch = fetchImpl || globalThis.fetch;
  const url = cfg.baseUrl + path;

  const controller = new AbortController();
  const budget = timeoutMs || cfg.timeoutMs;
  const timer = setTimeout(() => controller.abort(), budget);

  let res;
  try {
    res = await doFetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.secret}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
  } catch (e) {
    const isTimeout = e && (e.name === 'AbortError' || /abort/i.test(e.message || ''));
    logger.error('[BZH_TEST_SEND] Khong goi duoc BeerZaloHub', {
      url,
      method,
      timeout: !!isTimeout,
      error: e && e.message
    });
    return {
      ok: false,
      status: 0,
      data: null,
      error: isTimeout
        ? `BeerZaloHub timeout sau ${budget}ms`
        : `Khong ket noi duoc BeerZaloHub: ${(e && e.message) || 'unknown'}`,
      code: isTimeout ? TEST_SEND_ERROR_CODES.TIMEOUT : TEST_SEND_ERROR_CODES.UNAVAILABLE,
      networkError: true,
      timeout: !!isTimeout
    };
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (_) {
      payload = null;
    }
  }

  if (res.ok) {
    /**
     * 2xx nhung body khong phai JSON -> response khong hop le. Day KHONG phai
     * loi mang va KHONG phai loi cau hinh - nhung no cung KHONG phai thanh
     * cong, nen khong duoc coi la `ok`.
     */
    if (text && payload === null) {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: 'BeerZaloHub tra ve response khong phai JSON',
        code: TEST_SEND_ERROR_CODES.INVALID_RESPONSE,
        networkError: false,
        timeout: false
      };
    }

    return {
      ok: true,
      status: res.status,
      data: payload?.data ?? payload ?? null,
      error: null,
      code: null,
      networkError: false,
      timeout: false
    };
  }

  /**
   * Loi HTTP.
   */
  const serverCode = (payload && (payload.error || payload.code)) || null;
  const message = (payload && (payload.message || payload.error)) || `HTTP ${res.status}`;

  /**
   * Ma loi DO PHIA NHAN gui len duoc GIU NGUYEN khi no la ma co kiem soat
   * (`DUPLICATE_TEST_ID`, `RATE_LIMITED`, `CONVERSATION_NOT_FOUND`,
   * `CONVERSATION_NOT_SENDABLE`, `CONNECTOR_NOT_READY`, `PROVIDER_MISMATCH`...).
   * Neu ta ghi de bang ma HTTP tong quat thi UI mat thong tin can thiet.
   */
  const code =
    typeof serverCode === 'string' && serverCode.length > 0
      ? serverCode
      : statusToCode(res.status);

  logger.warn('[BZH_TEST_SEND] BeerZaloHub tu choi yeu cau', {
    url,
    method,
    status: res.status,
    code
  });

  return {
    ok: false,
    status: res.status,
    data: payload,
    error: message,
    code,
    networkError: false,
    timeout: false
  };
}

/**
 * Gui tin nhan KIEM TRA vao mot nhom Zalo that.
 *
 * @param {object} params
 * @param {string} params.conversationId - UUID cua conversation trong BeerZaloHub
 * @param {string} params.testId - ma kiem tra tu cho nguoi
 * @param {boolean} [params.confirmed] - phai literally `true`
 * @param {object} [opts] { fetchImpl, timeoutMs }
 * @returns {Promise<object>} ket qua chuan cua client
 */
async function sendTestMessage(params = {}, opts = {}) {
  const body = {
    conversationId: String(params.conversationId ?? '').trim(),
    testId: String(params.testId ?? '').trim(),
    confirmed: params.confirmed === true
  };

  return request({ method: 'POST', path: TEST_SEND_PATH, body, ...opts });
}

/**
 * Lay danh sach nhom Zalo co the gui (phia nhan quyet dinh).
 *
 * Phai dung CATALOG scope (`BEERPOS_CATALOG_SECRET`) cho endpoint nay, vi
 * day la endpoint DOC. Client nay KHONG goi endpoint nay - no chi nho UI
 * goi qua `BeerZaloHubCatalogClient`.
 */
function listSendableGroupsHint() {
  return {
    endpoint: '/api/v1/test-send/groups',
    credential: 'BEERPOS_CATALOG_SECRET',
    note: 'Dung BeerZaloHubCatalogClient de doc danh sach nhom, khong dung client nay.'
  };
}

module.exports = {
  DEFAULT_URL,
  DEFAULT_TIMEOUT_MS,
  MIN_SECRET_LENGTH,
  TEST_SEND_PATH,
  TEST_SEND_ERROR_CODES,
  getConfig,
  getPublicConfig,
  sendTestMessage,
  listSendableGroupsHint
};
