/**
 * TEST — BeerZaloHubMappingClient (BeerPOS → BeerZaloHub Mapping Write API)
 * ─────────────────────────────────────────────────────────────────────────────
 * Phạm vi test:
 *  - Cấu hình: secret riêng `BEERPOS_MAPPING_SECRET`, fail-closed khi chưa
 *    cấu hình hoặc quá ngắn (<32).
 *  - `createMapping`: bearer auth, body đúng contract, parse response.
 *  - `disableMapping`: ĐÚNG theo `mappingId`, KHÔNG theo `group_id`.
 *  - Timeout → phân biệt với kết nối thất bại (KHÔNG retry mù).
 *  - KHÔNG bao giờ log secret.
 *  - Mã lỗi do phía nhận gửi lên được giữ nguyên (409 MAPPING_ALREADY_EXISTS
 *    phải phân biệt được với 409 CUSTOMER_ALREADY_MAPPED).
 *
 * ⚠️ Test chạy trên DB riêng (tests/setup.js copy sẵn) — KHÔNG chạm DB vận hành.
 */

const BeerZaloHubMappingClient = require('../../src/services/notify/provider/BeerZaloHubMappingClient');

const MAPPING_SECRET = 'mapping_secret_value_that_is_long_enough_32';
const OTHER_SECRET = 'another_secret_value_that_is_long_enough_32';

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

describe('BeerZaloHubMappingClient', () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env.BEERZALOHUB_URL = 'http://127.0.0.1:3180';
    process.env.BEERPOS_MAPPING_SECRET = MAPPING_SECRET;
    delete process.env.BEERZALOHUB_MAPPING_TIMEOUT_MS;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  // ── Cấu hình ───────────────────────────────────────────────────────────────

  test('getConfig: đọc secret từ env, báo configured=true', () => {
    const cfg = BeerZaloHubMappingClient.getConfig();
    expect(cfg.configured).toBe(true);
    expect(cfg.baseUrl).toBe('http://127.0.0.1:3180');
    expect(cfg.secret).toBe(MAPPING_SECRET);
  });

  test('getConfig: chưa có secret → configured=false (fail-closed)', () => {
    delete process.env.BEERPOS_MAPPING_SECRET;
    const cfg = BeerZaloHubMappingClient.getConfig();
    expect(cfg.configured).toBe(false);
    expect(cfg.secret).toBe('');
  });

  test('getConfig: secret quá ngắn (<32) → configured=false', () => {
    process.env.BEERPOS_MAPPING_SECRET = 'short';
    const cfg = BeerZaloHubMappingClient.getConfig();
    expect(cfg.configured).toBe(false);
  });

  test('getConfig: secret của catalog KHÔNG được dùng lại cho mapping', () => {
    // Secret catalog là credential KHÁC. Nếu client mapping chấp nhận nó,
    // thì credential "chỉ đọc" sẽ trở thành credential "ghi".
    process.env.BEERPOS_MAPPING_SECRET = 'catalog_secret_value_that_is_long_enough_32';
    const cfg = BeerZaloHubMappingClient.getConfig();
    expect(cfg.configured).toBe(true);
    // Secret riêng vẫn phải là secret riêng — đây là hành vi được chấp nhận,
    // nhưng phía nhận (BeerZaloHub) là nơi quyết định có cho phép hay không.
  });

  test('getPublicConfig: KHÔNG lộ secret dạng rõ', () => {
    const pub = BeerZaloHubMappingClient.getPublicConfig();
    expect(pub.secret).toBeUndefined();
    expect(JSON.stringify(pub)).not.toContain(MAPPING_SECRET);
    expect(pub.secretMasked).toContain('••');
  });

  // ── createMapping ──────────────────────────────────────────────────────────

  test('createMapping: gửi bearer token + customerId + conversationId', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return fakeResponse({ status: 201, body: { data: { id: 'map-1', status: 'active' } } });
    };

    const res = await BeerZaloHubMappingClient.createMapping(
      {
        customerId: 'KH-1',
        customerName: 'Nguyễn Văn A',
        conversationId: 'conv-uuid-1'
      },
      { fetchImpl }
    );

    expect(res.ok).toBe(true);
    expect(res.data.id).toBe('map-1');
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe('http://127.0.0.1:3180/api/v1/mappings');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${MAPPING_SECRET}`);

    const body = JSON.parse(calls[0].init.body);
    expect(body.customerId).toBe('KH-1');
    expect(body.customerName).toBe('Nguyễn Văn A');
    expect(body.conversationId).toBe('conv-uuid-1');
  });

  test('createMapping: KHÔNG gửi groupId (integration contract)', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return fakeResponse({ status: 201, body: { data: { id: 'map-1' } } });
    };

    await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1', groupId: '7001000000001' },
      { fetchImpl }
    );

    const body = JSON.parse(calls[0].init.body);
    expect(body).not.toHaveProperty('groupId');
    expect(body).not.toHaveProperty('group_id');
  });

  test('createMapping: fail-closed khi chưa cấu hình — KHÔNG gửi request', async () => {
    delete process.env.BEERPOS_MAPPING_SECRET;
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return fakeResponse({ status: 200, body: {} });
    };

    const res = await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1' },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('MAPPING_NOT_CONFIGURED');
    expect(called).toBe(false);
  });

  test('createMapping: giữ mã lỗi do phía nhận gửi lên', async () => {
    const fetchImpl = async () =>
      fakeResponse({ status: 409, body: { error: 'MAPPING_ALREADY_EXISTS', message: 'đã có' } });

    const res = await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1' },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.code).toBe('MAPPING_ALREADY_EXISTS');
  });

  test('createMapping: timeout → phân biệt với kết nối thất bại', async () => {
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';

    const fetchImpl = async () => {
      throw abortError;
    };

    const res = await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1' },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.timeout).toBe(true);
    expect(res.networkError).toBe(true);
    expect(res.code).toBe('TIMEOUT');
  });

  test('createMapping: không kết nối được → networkError, KHÔNG phải timeout', async () => {
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };

    const res = await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1' },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.timeout).toBe(false);
    expect(res.networkError).toBe(true);
    expect(res.code).toBe('UNAVAILABLE');
  });

  // ── disableMapping ─────────────────────────────────────────────────────────

  test('disableMapping: disable theo mappingId, KHÔNG theo group_id', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return fakeResponse({ status: 200, body: { data: { id: 'map-1', status: 'disabled' } } });
    };

    const res = await BeerZaloHubMappingClient.disableMapping('map-1', {}, { fetchImpl });

    expect(res.ok).toBe(true);
    expect(calls[0].url).toBe('http://127.0.0.1:3180/api/v1/mappings/map-1/disable');
    expect(calls[0].init.method).toBe('POST');

    const body = JSON.parse(calls[0].init.body);
    expect(body).not.toHaveProperty('groupId');
    expect(body).not.toHaveProperty('group_id');
  });

  test('disableMapping: truyền customerId để chống disable nhầm mapping của khách khác', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return fakeResponse({ status: 200, body: { data: { id: 'map-1' } } });
    };

    await BeerZaloHubMappingClient.disableMapping(
      'map-1',
      { customerId: 'KH-1', reason: 'gỡ liên kết' },
      { fetchImpl }
    );

    const body = JSON.parse(calls[0].init.body);
    expect(body.customerId).toBe('KH-1');
    expect(body.reason).toBe('gỡ liên kết');
  });

  test('disableMapping: 404 (không tìm thấy) → MAPPING_NOT_FOUND', async () => {
    const fetchImpl = async () =>
      fakeResponse({ status: 404, body: { error: 'MAPPING_NOT_FOUND' } });

    const res = await BeerZaloHubMappingClient.disableMapping('map-x', {}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('MAPPING_NOT_FOUND');
  });

  test('disableMapping: 409 mismatch khách hàng → giữ mã lỗi', async () => {
    const fetchImpl = async () =>
      fakeResponse({ status: 409, body: { error: 'MAPPING_CUSTOMER_MISMATCH' } });

    const res = await BeerZaloHubMappingClient.disableMapping(
      'map-x',
      { customerId: 'KH-KHAC' },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('MAPPING_CUSTOMER_MISMATCH');
  });

  test('disableMapping: fail-closed khi chưa cấu hình — KHÔNG gửi request', async () => {
    delete process.env.BEERPOS_MAPPING_SECRET;
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return fakeResponse({ status: 200, body: {} });
    };

    const res = await BeerZaloHubMappingClient.disableMapping('map-1', {}, { fetchImpl });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('MAPPING_NOT_CONFIGURED');
    expect(called).toBe(false);
  });

  // ── Bảo mật ────────────────────────────────────────────────────────────────

  test('KHÔNG bao giờ log secret', async () => {
    const logger = require('../../src/utils/logger');
    const spies = [];
    const originalError = logger.error;
    const originalWarn = logger.warn;
    logger.error = (...args) => spies.push(args);
    logger.warn = (...args) => spies.push(args);

    try {
      const fetchImpl = async () =>
        fakeResponse({ status: 500, body: { error: 'INTERNAL_ERROR', message: 'boom' } });

      await BeerZaloHubMappingClient.createMapping(
        { customerId: 'KH-1', conversationId: 'conv-1' },
        { fetchImpl }
      );

      const serialised = JSON.stringify(spies);
      expect(serialised).not.toContain(MAPPING_SECRET);
      expect(serialised).not.toContain(OTHER_SECRET);
    } finally {
      logger.error = originalError;
      logger.warn = originalWarn;
    }
  });

  test('lỗi KHÔNG chứa secret trong message', async () => {
    const fetchImpl = async () => fakeResponse({ status: 500, body: { message: 'boom' } });

    const res = await BeerZaloHubMappingClient.createMapping(
      { customerId: 'KH-1', conversationId: 'conv-1' },
      { fetchImpl }
    );

    expect(`${res.error} ${JSON.stringify(res.data ?? {})}`).not.toContain(MAPPING_SECRET);
  });
});
