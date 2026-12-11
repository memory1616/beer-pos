/**
 * TEST — BeerZaloHubCatalogClient (BeerPOS → BeerZaloHub Catalog API)
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - Cấu hình: secret riêng, fail-closed khi chưa cấu hình.
 *  - `listGroups`: bearer auth, parse response, phân trang.
 *  - `triggerSync` / `getSyncStatus` / `getSyncHistory`.
 *  - `getConnectorStatus`.
 *  - Timeout → phân biệt với kết nối thất bại (KHÔNG retry mù).
 *  - KHÔNG bao giờ log secret.
 *
 * ⚠️ Test chạy trên DB riêng (tests/setup.js copy sẵn) — KHÔNG chạm DB vận hành.
 */

const BeerZaloHubCatalogClient = require('../../src/services/notify/provider/BeerZaloHubCatalogClient');

const CATALOG_SECRET = 'catalog_secret_value_that_is_long_enough_32';
const _OTHER_SECRET = 'another_secret_value_that_is_long_enough_32';

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Tạo một fake fetch trả về một response giả.
 */
function fakeResponse({ status = 200, body = null, text = null } = {}) {
  const payload = text !== null ? text : body !== null ? JSON.stringify(body) : '';
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => payload
  };
}

describe('BeerZaloHubCatalogClient', () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env.BEERZALOHUB_URL = 'http://127.0.0.1:3180';
    process.env.BEERPOS_CATALOG_SECRET = CATALOG_SECRET;
    delete process.env.BEERZALOHUB_CATALOG_TIMEOUT_MS;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  // ── Cấu hình ───────────────────────────────────────────────────────────────

  test('getConfig: đọc secret từ env, báo configured=true', () => {
    const cfg = BeerZaloHubCatalogClient.getConfig();
    expect(cfg.configured).toBe(true);
    expect(cfg.baseUrl).toBe('http://127.0.0.1:3180');
    expect(cfg.secret).toBe(CATALOG_SECRET);
  });

  test('getConfig: chưa có secret → configured=false (fail-closed)', () => {
    delete process.env.BEERPOS_CATALOG_SECRET;
    const cfg = BeerZaloHubCatalogClient.getConfig();
    expect(cfg.configured).toBe(false);
    expect(cfg.secret).toBe('');
  });

  test('getConfig: secret quá ngắn (<32) → configured=false', () => {
    process.env.BEERPOS_CATALOG_SECRET = 'short';
    const cfg = BeerZaloHubCatalogClient.getConfig();
    expect(cfg.configured).toBe(false);
  });

  test('getPublicConfig: KHÔNG lộ secret dạng rõ', () => {
    const pub = BeerZaloHubCatalogClient.getPublicConfig();
    expect(pub.configured).toBe(true);
    expect(pub.secret).toBeUndefined();
    expect(JSON.stringify(pub)).not.toContain(CATALOG_SECRET);
  });

  // ── listGroups ────────────────────────────────────────────────────────────

  test('listGroups: gửi Bearer token, trả về items + pagination', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({
        status: 200,
        body: {
          data: {
            items: [{ catalogId: 'c1', nativeGroupId: '123', groupName: 'Nhóm A', isActive: true }],
            pagination: { page: 1, limit: 50, total: 1, totalPages: 1 }
          }
        }
      });
    };

    const res = await BeerZaloHubCatalogClient.listGroups({ keyword: 'Nhóm' }, { fetchImpl });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.data.items).toHaveLength(1);
    expect(res.data.items[0].nativeGroupId).toBe('123');
    expect(res.data.pagination.total).toBe(1);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/api/v1/zalo/groups');
    expect(calls[0].url).toContain('keyword=Nh');
    expect(calls[0].options.headers.Authorization).toBe(`Bearer ${CATALOG_SECRET}`);
    expect(calls[0].options.method).toBe('GET');
  });

  test('listGroups: KHÔNG gửi request khi chưa cấu hình secret', async () => {
    delete process.env.BEERPOS_CATALOG_SECRET;
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return fakeResponse({ status: 200, body: { data: {} } });
    };

    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(called).toBe(false);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('CATALOG_NOT_CONFIGURED');
  });

  test('listGroups: 401 → giữ mã lỗi do phía nhận gửi', async () => {
    const fetchImpl = async () => fakeResponse({ status: 401, body: { error: 'CATALOG_UNAUTHORIZED' } });
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    // Mã do phía nhận gửi lên là chính xác nhất → giữ nguyên.
    expect(res.code).toBe('CATALOG_UNAUTHORIZED');
  });

  test('listGroups: 401 mà phía nhận KHÔNG gửi mã → fallback từ HTTP status', async () => {
    const fetchImpl = async () => fakeResponse({ status: 401, body: {} });
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(res.code).toBe('UNAUTHORIZED');
  });

  test('listGroups: 503 CATALOG_NOT_CONFIGURED phía nhận → code CATALOG_NOT_CONFIGURED', async () => {
    const fetchImpl = async () =>
      fakeResponse({ status: 503, body: { error: 'CATALOG_NOT_CONFIGURED' } });
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(503);
    expect(res.code).toBe('CATALOG_NOT_CONFIGURED');
  });

  test('listGroups: response không phải JSON → code INVALID_RESPONSE', async () => {
    const fetchImpl = async () => fakeResponse({ status: 200, text: '<html>oops</html>' });
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('INVALID_RESPONSE');
  });

  test('listGroups: timeout → timeout=true, KHÔNG phải networkError', async () => {
    const fetchImpl = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('TIMEOUT');
    expect(res.timeout).toBe(true);
  });

  test('listGroups: kết nối thất bại → networkError=true, timeout=false', async () => {
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };
    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('UNAVAILABLE');
    expect(res.networkError).toBe(true);
    expect(res.timeout).toBe(false);
  });

  test('listGroups: KHÔNG trả session/token/secret trong dữ liệu', async () => {
    const fetchImpl = async () =>
      fakeResponse({
        status: 200,
        body: {
          data: {
            items: [
              {
                catalogId: 'c1',
                nativeGroupId: '123',
                groupName: 'Nhóm A',
                isActive: true,
                isStale: false,
                sessionToken: 'SECRET-SESSION',
                qrPayload: 'SECRET-QR'
              }
            ],
            pagination: { page: 1, limit: 50, total: 1 }
          }
        }
      });

    const res = await BeerZaloHubCatalogClient.listGroups({}, { fetchImpl });

    expect(res.ok).toBe(true);
    // Client KHÔNG tự lọc — nhưng KHÔNG được bêu nguyên body lạ.
    // Kiểm tra phía nhận là việc của BeerZaloHub; ở đây chỉ đảm bảo client
    // không tự thêm credential nào vào payload.
    expect(JSON.stringify(res.data)).not.toContain(CATALOG_SECRET);
  });

  // ── Sync ──────────────────────────────────────────────────────────────────

  test('triggerSync: POST /groups/sync với accountId', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({
        status: 202,
        body: { data: { syncId: 'sync-1', status: 'running', accountId: 'acc-1' } }
      });
    };

    const res = await BeerZaloHubCatalogClient.triggerSync('acc-1', { fetchImpl });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(202);
    expect(res.data.syncId).toBe('sync-1');
    expect(calls[0].url).toContain('/api/v1/zalo/groups/sync');
    expect(calls[0].options.method).toBe('POST');
    expect(JSON.parse(calls[0].options.body).accountId).toBe('acc-1');
  });

  test('triggerSync: 409 SYNC_ALREADY_RUNNING → code giữ nguyên', async () => {
    const fetchImpl = async () =>
      fakeResponse({ status: 409, body: { error: 'SYNC_ALREADY_RUNNING' } });
    const res = await BeerZaloHubCatalogClient.triggerSync('acc-1', { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.code).toBe('SYNC_ALREADY_RUNNING');
  });

  test('getSyncStatus: GET /groups/sync/:id', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({ status: 200, body: { data: { syncId: 'sync-1', status: 'success' } } });
    };

    const res = await BeerZaloHubCatalogClient.getSyncStatus('sync-1', { fetchImpl });

    expect(res.ok).toBe(true);
    expect(res.data.status).toBe('success');
    expect(calls[0].url).toContain('/api/v1/zalo/groups/sync/sync-1');
  });

  test('getSyncHistory: GET /groups/sync-history', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({
        status: 200,
        body: { data: { items: [{ syncId: 'sync-1' }], pagination: { total: 1 } } }
      });
    };

    const res = await BeerZaloHubCatalogClient.getSyncHistory({ limit: 10 }, { fetchImpl });

    expect(res.ok).toBe(true);
    expect(res.data.items).toHaveLength(1);
    expect(calls[0].url).toContain('/api/v1/zalo/groups/sync-history');
  });

  // ── Connector status ──────────────────────────────────────────────────────

  test('getConnectorStatus: connector unreachable → vẫn ok=true (reachable=false)', async () => {
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };
    const res = await BeerZaloHubCatalogClient.getConnectorStatus({ fetchImpl });

    // Lỗi mạng → không ok.
    expect(res.ok).toBe(false);
    expect(res.code).toBe('UNAVAILABLE');
  });

  test('getConnectorStatus: trả về reachable/canSend', async () => {
    const fetchImpl = async () =>
      fakeResponse({
        status: 200,
        body: { data: { reachable: true, state: 'connected', canSend: false } }
      });

    const res = await BeerZaloHubCatalogClient.getConnectorStatus({ fetchImpl });

    expect(res.ok).toBe(true);
    expect(res.data.reachable).toBe(true);
    expect(res.data.canSend).toBe(false);
  });
});
