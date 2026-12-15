/**
 * BeerZaloHubMappingClient - HTTP client toi Mapping Write API cua BeerZaloHub
 * -----------------------------------------------------------------------------
 * MUC TIEU:
 *  Ghi va huy lien ket khach hang <-> nhom Zalo o phia BeerZaloHub.
 *
 * * TACH BIET HOAN TOAN voi `BeerZaloHubClient` (Integration API):
 *  - `BeerZaloHubClient`        -> HMAC, ky SU KIEN, `/api/v1/integrations/...`.
 *  - `BeerZaloHubCatalogClient` -> Bearer, DOC, `/api/v1/zalo/*`.
 *  - `BeerZaloHubMappingClient` -> Bearer, GHI, `/api/v1/mappings*`.
 *
 *  Credential cung KHAC NHAU:
 *  - Integration API: `BEERZALOHUB_INTEGRATION_SECRET` (khoa ky).
 *  - Catalog:         `BEERPOS_CATALOG_SECRET` (chi doc).
 *  - Mapping write:   `BEERPOS_MAPPING_SECRET` (ghi, 2 endpoint).
 *
 *  Ly do tach: "chi doc" va "ghi" la hai quyen han khac nhau. Mot secret
 *  doc duoc cham vao API ghi se bien credential "an toan" thanh credential
 *  "co the lam hong du lieu".
 *
 * * NGUYEN TAC BAT DI BAT DIS (giong `BeerZaloHubCatalogClient`):
 *  1. KHONG BAO GIO throw ra ngoai - luon tra ve object ket qua.
 *  2. KHONG log secret.
 *  3. Timeout luon co.
 *  4. Phan biet "chua nhan" (ket noi that bai -> retry an toan) voi
 *     "khong xac dinh" (timeout -> KHONG retry mu).
 *
 * * FAIL-CLOSED:
 *  Chua cau hinh `BEERPOS_MAPPING_SECRET` -> client KHONG gui request nao
 *  va tra ve `MAPPING_NOT_CONFIGURED`. KHONG fallback sang secret tich hop,
 *  secret catalog hay admin key.
 *
 * * HOP DONG MAPPING:
 *  - `POST /api/v1/mappings`                    -> tao lien ket
 *  - `POST /api/v1/mappings/:mappingId/disable` -> huy lien ket
 *
 *  Disable LUON theo `mappingId`, KHONG BAO GIO theo `group_id`:
 *  BeerZaloHub ho tro 1 nhom phuc vu NHIEU khach hang (C2.9), nen
 *  `group_id` KHONG dinh danh duoc mapping nao. Disable theo group_id se
 *  tat nham mapping cua khach khac.
 */

const { getSettingStringKeepEmpty: getSetting } = require('../../../utils/settings');
const logger = require('../../../utils/logger');

const DEFAULT_URL = 'http://localhost:3180';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAPPINGS_PATH = '/api/v1/mappings';

/**
 * Do dai toi thieu cua secret (khop phia nhan: 32 ky tu = 256 bit).
 */
const MIN_SECRET_LENGTH = 32;

/**
 * Ma loi cua client.
 */
const MAPPING_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: 'MAPPING_NOT_CONFIGURED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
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
 * * `configured` KHONG noi "secret dung" - no noi "co secret du do dai".
 *   Secret qua ngan bi coi nhu chua cau hinh.
 */
function getConfig() {
  const envUrl = String(process.env.BEERZALOHUB_URL || '').trim();
  const envSecret = String(process.env.BEERPOS_MAPPING_SECRET || '').trim();

  const baseUrl = normalizeBaseUrl(envUrl || getSetting('beerzalohub_url', DEFAULT_URL));
  const secret = envSecret || String(getSetting('beerpos_mapping_secret', '') || '').trim();

  const timeoutMs = Math.min(
    Math.max(
      parseInt(process.env.BEERZALOHUB_MAPPING_TIMEOUT_MS, 10) ||
        parseInt(getSetting('beerzalohub_mapping_timeout_ms', ''), 10) ||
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
  if (status === 401) return MAPPING_ERROR_CODES.UNAUTHORIZED;
  if (status === 403) return MAPPING_ERROR_CODES.FORBIDDEN;
  if (status === 404) return MAPPING_ERROR_CODES.NOT_FOUND;
  if (status === 409) return MAPPING_ERROR_CODES.CONFLICT;
  if (status === 400 || status === 422) return MAPPING_ERROR_CODES.INVALID_RESPONSE;
  if (status >= 500) return MAPPING_ERROR_CODES.SERVER_ERROR;
  return MAPPING_ERROR_CODES.UNAVAILABLE;
}

/**
 * Thuc hien MOT request toi Mapping Write API.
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
async function request({ method = 'GET', path, body = undefined, fetchImpl, timeoutMs }) {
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
          ? `Secret mapping BeerZaloHub qua ngan (${cfg.secretLength}/${MIN_SECRET_LENGTH} ky tu)`
          : 'Chua cau hinh secret mapping BeerZaloHub',
      code: MAPPING_ERROR_CODES.NOT_CONFIGURED,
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
    logger.error('[BZH_MAPPING] Khong goi duoc BeerZaloHub', {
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
      code: isTimeout ? MAPPING_ERROR_CODES.TIMEOUT : MAPPING_ERROR_CODES.UNAVAILABLE,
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
        code: MAPPING_ERROR_CODES.INVALID_RESPONSE,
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
   * (`MAPPING_ALREADY_EXISTS`, `CUSTOMER_ALREADY_MAPPED`,
   * `MAPPING_CUSTOMER_MISMATCH`...). Neu ta ghi de bang ma HTTP tong quat
   * thi UI mat thong tin can thiet: "da ton tai" khac han "khach da co
   * lien ket hien hanh", va "sai khach hang" khac han "loi server".
   */
  const code =
    typeof serverCode === 'string' && serverCode.length > 0
      ? serverCode
      : statusToCode(res.status);

  logger.warn('[BZH_MAPPING] BeerZaloHub tu choi yeu cau', {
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
 * Tao lien ket.
 *
 * * KHONG BAO GIO gui `groupId`.
 *   `groupId` la dinh danh nhom Zalo, khong phai dinh danh mapping.
 *   BeerPOS khong duoc quyet dinh khach thuoc nhom nao - phia nhan giu
 *   mapping va tu tra cua.
 *
 * @param {object} params
 * @param {string} params.customerId
 * @param {string} [params.customerName]
 * @param {string} params.conversationId - id cua `conversations` (catalogId)
 * @param {object} [opts] { fetchImpl, timeoutMs }
 */
async function createMapping(params = {}, opts = {}) {
  const body = {
    customerId: String(params.customerId ?? '').trim(),
    customerName: params.customerName ?? null,
    conversationId: String(params.conversationId ?? '').trim()
  };

  return request({ method: 'POST', path: MAPPINGS_PATH, body, ...opts });
}

/**
 * Huy lien ket - THEO `mappingId`.
 *
 * @param {string} mappingId
 * @param {object} [params] { customerId, reason }
 * @param {object} [opts] { fetchImpl, timeoutMs }
 */
async function disableMapping(mappingId, params = {}, opts = {}) {
  const id = encodeURIComponent(String(mappingId ?? '').trim());

  const body = {};
  if (params.customerId) body.customerId = String(params.customerId).trim();
  if (params.reason) body.reason = String(params.reason).trim();

  return request({
    method: 'POST',
    path: `${MAPPINGS_PATH}/${id}/disable`,
    body,
    ...opts
  });
}

/**
 * Mapping hiện hành của một khách trên BeerZaloHub.
 *
 * Dùng để gắn lại `mapping_id` khi mirror BeerPOS còn group nhưng mất id,
 * và để gỡ đúng mapping đang gửi tin.
 *
 * @param {string|number} customerId
 * @param {object} [opts]
 */
async function getCurrentMapping(customerId, opts = {}) {
  const id = encodeURIComponent(String(customerId ?? '').trim());
  return request({
    method: 'GET',
    path: `${MAPPINGS_PATH}/customer/${id}`,
    ...opts
  });
}

/**
 * Đọc mẫu tin cảnh báo vỏ thiếu (`KEG_LOST_NOTICE`).
 *
 * @param {object} [opts]
 */
async function getKegLostNotice(opts = {}) {
  return request({ method: 'GET', path: '/api/v1/notices/keg-lost', ...opts });
}

/**
 * Lưu nội dung mẫu tin cảnh báo vỏ thiếu.
 *
 * @param {string} body
 * @param {object} [opts]
 */
async function updateKegLostNotice(body, opts = {}) {
  return request({
    method: 'PUT',
    path: '/api/v1/notices/keg-lost',
    body: { body: String(body ?? '') },
    ...opts
  });
}

module.exports = {
  DEFAULT_URL,
  DEFAULT_TIMEOUT_MS,
  MIN_SECRET_LENGTH,
  MAPPINGS_PATH,
  MAPPING_ERROR_CODES,
  getConfig,
  getPublicConfig,
  createMapping,
  disableMapping,
  getCurrentMapping,
  getKegLostNotice,
  updateKegLostNotice
};
