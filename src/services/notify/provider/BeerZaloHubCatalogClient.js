/**
 * BeerZaloHubCatalogClient — HTTP client tới Catalog API của BeerZaloHub
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Đọc danh mục nhóm Zalo (group catalog) từ BeerZaloHub, để UI `/debts` của
 *  BeerPOS hiển thị danh sách nhóm thật thay vì nhập tay.
 *
 * ⚠️ TÁCH BIỆT HOÀN TOÀN với `BeerZaloHubClient` (Integration API):
 *  - `BeerZaloHubClient`  → HMAC, ký SỰ KIỆN, endpoint `/api/v1/integrations/beerpos/debt-events`.
 *  - `BeerZaloHubCatalogClient` → Bearer token, ĐỌC, endpoint `/api/v1/zalo/*`.
 *
 *  Credential cũng KHÁC NHAU:
 *  - Integration API dùng `BEERZALOHUB_INTEGRATION_SECRET`.
 *  - Catalog dùng `BEERPOS_CATALOG_SECRET` (≥32 ký tự, fail-closed).
 *
 *  Lý do không dùng chung: secret tích hợp là KHOÁ KÝ giữa hai máy chủ, nó
 *  không bao giờ đi trên dây. Catalog là một credential BẮT, được trình
 *  bày mỗi lần đọc. Trộn hai loại làm mất đúng tính chất "credential sắc /
 *  credential rộng" mà Checkpoint 2 đã chốt.
 *
 * ⚠️ NGUYÊN TẮC BẤT DI BẤT DỊCH (giống `BeerZaloHubClient`):
 *  1. KHÔNG BAO GIỜ throw ra ngoài — luôn trả về object kết quả.
 *  2. KHÔNG log secret.
 *  3. Timeout luôn có.
 *  4. Phân biệt rõ "chưa nhận" (kết nối thất bại → retry an toàn) với
 *     "không xác định" (timeout → KHÔNG retry mù).
 *
 * ⚠️ FAIL-CLOSED:
 *  Chưa cấu hình `BEERPOS_CATALOG_SECRET` → client KHÔNG gửi request nào và
 *  trả về `CATALOG_NOT_CONFIGURED`. Nó KHÔNG fallback sang secret tích hợp
 *  hay admin key.
 */

const { getSettingStringKeepEmpty: getSetting } = require('../../../utils/settings');
const logger = require('../../../utils/logger');

const DEFAULT_URL = 'http://localhost:3180';
const DEFAULT_TIMEOUT_MS = 10_000;
const CATALOG_PATH = '/api/v1/zalo';

/**
 * Độ dài tối thiểu của secret (khớp phía nhận: 32 ký tự = 256 bit).
 */
const MIN_SECRET_LENGTH = 32;

/**
 * Mã lỗi của client.
 */
const CATALOG_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: 'CATALOG_NOT_CONFIGURED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  UNAVAILABLE: 'UNAVAILABLE',
  TIMEOUT: 'TIMEOUT',
  SERVER_ERROR: 'SERVER_ERROR'
});

/** Bỏ dấu "/" cuối base URL. */
function normalizeBaseUrl(raw) {
  const base = String(raw || '').trim() || DEFAULT_URL;
  return base.replace(/\/+$/, '');
}

/**
 * Cấu hình hiện tại.
 *
 * ⚠️ `configured` KHÔNG nói "secret đúng" — nó nói "có secret đủ độ dài".
 *    Secret quá ngắn bị coi như chưa cấu hình.
 */
function getConfig() {
  const envUrl = String(process.env.BEERZALOHUB_URL || '').trim();
  const envSecret = String(process.env.BEERPOS_CATALOG_SECRET || '').trim();

  const baseUrl = normalizeBaseUrl(envUrl || getSetting('beerzalohub_url', DEFAULT_URL));
  const secret = envSecret || String(getSetting('beerpos_catalog_secret', '') || '').trim();

  const timeoutMs = Math.min(
    Math.max(
      parseInt(process.env.BEERZALOHUB_CATALOG_TIMEOUT_MS, 10) ||
        parseInt(getSetting('beerzalohub_catalog_timeout_ms', ''), 10) ||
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
 * Cấu hình cho UI (KHÔNG lộ secret dạng rõ).
 */
function getPublicConfig() {
  const cfg = getConfig();
  return {
    baseUrl: cfg.baseUrl,
    timeoutMs: cfg.timeoutMs,
    configured: cfg.configured,
    secretLength: cfg.secretLength
  };
}

/**
 * Map HTTP status → error code.
 *
 * 503 từ phía nhận là `CATALOG_NOT_CONFIGURED` — nghĩa là phía BeerZaloHub
 * chưa cấu hình secret. Đó là một trạng thái CẤU HÌNH, không phải lỗi mạng,
 * nên phải phân biệt được với 503 chung.
 */
function statusToCode(status) {
  if (status === 401) return CATALOG_ERROR_CODES.UNAUTHORIZED;
  if (status === 403) return CATALOG_ERROR_CODES.FORBIDDEN;
  if (status === 404) return CATALOG_ERROR_CODES.NOT_FOUND;
  if (status === 409) return CATALOG_ERROR_CODES.CONFLICT;
  if (status === 400 || status === 422) return CATALOG_ERROR_CODES.INVALID_RESPONSE;
  if (status >= 500) return CATALOG_ERROR_CODES.SERVER_ERROR;
  return CATALOG_ERROR_CODES.UNAVAILABLE;
}

/**
 * Dựng query string, bỏ qua các tham số rỗng.
 */
function buildQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Thực hiện MỘT request tới Catalog API.
 *
 * @param {object} params
 * @param {string} params.method
 * @param {string} params.path (đã gồm query string)
 * @param {object} [params.body]
 * @param {object} [params.fetchImpl] fetch giả (test)
 * @param {number} [params.timeoutMs]
 * @returns {Promise<{ok:boolean,status:number,data:object|null,error:string|null,
 *                    code:string|null,networkError:boolean,timeout:boolean}>}
 */
async function request({ method = 'GET', path, body = undefined, fetchImpl, timeoutMs }) {
  const cfg = getConfig();

  /**
   * FAIL-CLOSED: không có secret → KHÔNG gửi request nào.
   */
  if (!cfg.configured) {
    return {
      ok: false,
      status: 0,
      data: null,
      error:
        cfg.secretLength > 0
          ? `Secret catalog BeerZaloHub quá ngắn (${cfg.secretLength}/${MIN_SECRET_LENGTH} ký tự)`
          : 'Chưa cấu hình secret catalog BeerZaloHub',
      code: CATALOG_ERROR_CODES.NOT_CONFIGURED,
      networkError: false,
      timeout: false
    };
  }

  const doFetch = fetchImpl || globalThis.fetch;
  const url = cfg.baseUrl + CATALOG_PATH + path;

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
    logger.error('[BZH_CATALOG] Không gọi được BeerZaloHub', {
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
        : `Không kết nối được BeerZaloHub: ${(e && e.message) || 'unknown'}`,
      code: isTimeout ? CATALOG_ERROR_CODES.TIMEOUT : CATALOG_ERROR_CODES.UNAVAILABLE,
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
     * 2xx nhưng body không phải JSON → response không hợp lệ. Đây KHÔNG phải
     * lỗi mạng và KHÔNG phải lỗi cấu hình — nhưng nó cũng KHÔNG phải thành
     * công, nên không được coi là `ok`.
     */
    if (text && payload === null) {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: 'BeerZaloHub trả về response không phải JSON',
        code: CATALOG_ERROR_CODES.INVALID_RESPONSE,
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
   * Lỗi HTTP.
   */
  const serverCode = (payload && (payload.error || payload.code)) || null;
  const message = (payload && (payload.message || payload.error)) || `HTTP ${res.status}`;

  /**
   * 503 `CATALOG_NOT_CONFIGURED` từ phía nhận: BeerZaloHub chưa cấu hình
   * secret của nó. Giữ đúng mã để UI phân biệt với lỗi 503 chung.
   *
   * ⚠️ Mã lỗi DO PHÍA NHẬN gửi lên được GIỮ NGUYÊN khi nó là mã có kiểm soát
   *    (`SYNC_ALREADY_RUNNING`, `ACCOUNT_NOT_FOUND`, `CATALOG_NOT_CONFIGURED`...).
   *    Nếu ta ghi đè bằng mã HTTP tổng quát thì UI mất thông tin cần thiết —
   *    ví dụ "đang có sync khác chạy" khác hẳn "lỗi server".
   */
  const code =
    typeof serverCode === 'string' && serverCode.length > 0
      ? serverCode
      : statusToCode(res.status);

  logger.warn('[BZH_CATALOG] BeerZaloHub từ chối yêu cầu', {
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
 * Liệt kê danh mục nhóm.
 *
 * @param {object} [filters] { keyword, page, limit, status, provider, unmappedOnly }
 * @param {object} [opts] { fetchImpl, timeoutMs }
 */
async function listGroups(filters = {}, opts = {}) {
  const query = buildQuery({
    keyword: filters.keyword,
    page: filters.page,
    limit: filters.limit,
    status: filters.status,
    provider: filters.provider,
    unmappedOnly: filters.unmappedOnly === true ? 'true' : filters.unmappedOnly
  });

  return request({ method: 'GET', path: `/groups${query}`, ...opts });
}

/**
 * Kích hoạt một lần sync thủ công.
 *
 * ⚠️ `accountId` là TUỲ CHỌN.
 *
 *    Khi rỗng, phía nhận tự chọn tài khoản Zalo Personal đang hoạt động.
 *    Gửi một id KHÔNG tồn tại (ví dụ "default") sẽ bị từ chối với
 *    ACCOUNT_NOT_FOUND — nên client này KHÔNG bao giờ bịa id.
 *
 * @param {string} [accountId]
 * @param {object} [opts]
 */
async function triggerSync(accountId, opts = {}) {
  const id = String(accountId ?? '').trim();

  return request({
    method: 'POST',
    path: '/groups/sync',
    body: id === '' ? {} : { accountId: id },
    ...opts
  });
}

/**
 * Trạng thái một lần sync.
 *
 * @param {string} syncId
 * @param {object} [opts]
 */
async function getSyncStatus(syncId, opts = {}) {
  const id = encodeURIComponent(String(syncId ?? '').trim());
  return request({ method: 'GET', path: `/groups/sync/${id}`, ...opts });
}

/**
 * Lịch sử sync.
 *
 * @param {object} [params] { page, limit, accountId }
 * @param {object} [opts]
 */
async function getSyncHistory(params = {}, opts = {}) {
  const query = buildQuery({
    page: params.page,
    limit: params.limit,
    accountId: params.accountId
  });

  return request({ method: 'GET', path: `/groups/sync-history${query}`, ...opts });
}

/**
 * Trạng thái connector Zalo (phía nhận).
 *
 * @param {object} [opts]
 */
async function getConnectorStatus(opts = {}) {
  return request({ method: 'GET', path: '/connector/status', ...opts });
}

/**
 * Tìm một nhóm trong catalog theo native group id.
 *
 * ⚠️ Chỉ dùng để HIỂN THỊ / đối chiếu. Nó KHÔNG quyết định việc gửi tin —
 *    nhóm Zalo đích luôn được tra ở phía nhận (BeerZaloHub).
 *
 * @param {string} nativeGroupId
 * @param {object} [opts]
 */
async function findGroupByNativeId(nativeGroupId, opts = {}) {
  const res = await listGroups({ keyword: nativeGroupId, limit: 50 }, opts);
  if (!res.ok) return { ok: false, error: res.error, code: res.code, group: null };

  const items = Array.isArray(res.data?.items) ? res.data.items : [];
  const target = String(nativeGroupId ?? '').trim();
  const group = items.find((item) => String(item?.nativeGroupId ?? '') === target) || null;

  return { ok: true, group, error: null, code: null };
}

module.exports = {
  DEFAULT_URL,
  DEFAULT_TIMEOUT_MS,
  MIN_SECRET_LENGTH,
  CATALOG_PATH,
  CATALOG_ERROR_CODES,
  getConfig,
  getPublicConfig,
  listGroups,
  triggerSync,
  getSyncStatus,
  getSyncHistory,
  getConnectorStatus,
  findGroupByNativeId
};
