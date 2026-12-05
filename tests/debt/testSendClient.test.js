/**
 * TEST — BeerZaloHubTestSendClient (BeerPOS → BeerZaloHub Test-Send API)
 * ---------------------------------------------------------------------------
 * Pham vi test:
 *  - Cau hinh: secret rieng, fail-closed khi chua cau hinh.
 *  - `sendTestMessage`: bearer auth, body dung hop dong, parse response.
 *  - Ma loi cua phia nhan duoc giu nguyen (khong ghi de bang ma HTTP tong quat).
 *  - Timeout → phan biet voi ket noi that bai (KHONG retry mu).
 *  - KHONG bao gio log secret.
 *  - KHONG bao gio fallback sang secret khac.
 */

const BeerZaloHubTestSendClient = require('../../src/services/notify/provider/BeerZaloHubTestSendClient');

const TEST_SEND_SECRET = 'test_send_secret_value_that_is_long_enough_32';
const OTHER_SECRET = 'another_secret_value_that_is_long_enough_32';

/**
 * Tao mot fake fetch tra ve mot response gia.
 */
function fakeResponse({ status = 200, body = null, text = null } = {}) {
  const payload = text !== null ? text : body !== null ? JSON.stringify(body) : '';
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => payload
  };
}

describe('BeerZaloHubTestSendClient', () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env.BEERZALOHUB_URL = 'http://127.0.0.1:3180';
    process.env.BEERPOS_TEST_SEND_SECRET = TEST_SEND_SECRET;
    delete process.env.BEERZALOHUB_TEST_SEND_TIMEOUT_MS;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  // ── Cau hinh ──────────────────────────────────────────────────────────────

  test('getConfig: doc secret tu env, bao configured=true', () => {
    const cfg = BeerZaloHubTestSendClient.getConfig();
    expect(cfg.configured).toBe(true);
    expect(cfg.baseUrl).toBe('http://127.0.0.1:3180');
    expect(cfg.secret).toBe(TEST_SEND_SECRET);
  });

  test('getConfig: chua co secret → configured=false (fail-closed)', () => {
    delete process.env.BEERPOS_TEST_SEND_SECRET;
    const cfg = BeerZaloHubTestSendClient.getConfig();
    expect(cfg.configured).toBe(false);
    expect(cfg.secret).toBe('');
  });

  test('getConfig: secret qua ngan (<32) → configured=false', () => {
    process.env.BEERPOS_TEST_SEND_SECRET = 'short';
    const cfg = BeerZaloHubTestSendClient.getConfig();
    expect(cfg.configured).toBe(false);
  });

  test('getPublicConfig: KHONG lo secret dang ro', () => {
    const pub = BeerZaloHubTestSendClient.getPublicConfig();
    expect(pub.configured).toBe(true);
    expect(pub.secret).toBeUndefined();
    expect(JSON.stringify(pub)).not.toContain(TEST_SEND_SECRET);
  });

  // ── sendTestMessage ──────────────────────────────────────────────────────

  test('sendTestMessage: gui Bearer token + body dung hop dong', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({
        status: 200,
        body: {
          data: {
            outcome: 'accepted',
            testId: 'ts-1',
            providerMessageId: 'mock-1',
            delivered: false
          }
        }
      });
    };

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: '11111111-1111-4111-8111-111111111111', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:3180/api/v1/test-send');
    expect(calls[0].options.method).toBe('POST');
    expect(calls[0].options.headers.Authorization).toBe(`Bearer ${TEST_SEND_SECRET}`);

    const body = JSON.parse(calls[0].options.body);
    expect(body.conversationId).toBe('11111111-1111-4111-8111-111111111111');
    expect(body.testId).toBe('ts-1');
    expect(body.confirmed).toBe(true);
  });

  test('sendTestMessage: chua cau hinh secret → KHONG gui request nao', async () => {
    delete process.env.BEERPOS_TEST_SEND_SECRET;
    const fetchImpl = jest.fn();

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('TEST_SEND_NOT_CONFIGURED');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('sendTestMessage: confirmed khong phai true → gui confirmed=false', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push(options);
      return fakeResponse({ status: 200, body: { data: { outcome: 'accepted' } } });
    };

    await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1' },
      { fetchImpl }
    );

    expect(JSON.parse(calls[0].body).confirmed).toBe(false);
  });

  // ── Ma loi ────────────────────────────────────────────────────────────────

  test('ma loi co kiem soat tu phia nhan duoc giu nguyen', async () => {
    const fetchImpl = async () =>
      fakeResponse({
        status: 409,
        body: { error: 'DUPLICATE_TEST_ID', message: 'Test id đã tồn tại' }
      });

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.code).toBe('DUPLICATE_TEST_ID');
  });

  test('ma loi HTTP chung duoc map sang ma client', async () => {
    const fetchImpl = async () => fakeResponse({ status: 500, body: { message: 'boom' } });

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('SERVER_ERROR');
    expect(res.networkError).toBe(false);
  });

  test('2xx nhung body khong phai JSON → INVALID_RESPONSE (khong coi la thanh cong)', async () => {
    const fetchImpl = async () => fakeResponse({ status: 200, text: '<html>oops</html>' });

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('INVALID_RESPONSE');
  });

  // ── Mang ──────────────────────────────────────────────────────────────────

  test('timeout → code TIMEOUT, timeout=true (KHONG retry mu)', async () => {
    const fetchImpl = async () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    };

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('TIMEOUT');
    expect(res.timeout).toBe(true);
    expect(res.networkError).toBe(true);
  });

  test('ket noi that bai → code UNAVAILABLE, timeout=false (retry an toan)', async () => {
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };

    const res = await BeerZaloHubTestSendClient.sendTestMessage(
      { conversationId: 'x', testId: 'ts-1', confirmed: true },
      { fetchImpl }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('UNAVAILABLE');
    expect(res.timeout).toBe(false);
    expect(res.networkError).toBe(true);
  });

  // ── Tach bien ─────────────────────────────────────────────────────────────

  test('secret test-send KHONG bi dung lam secret catalog (client tach biet)', () => {
    // Client nay chi doc BEERPOS_TEST_SEND_SECRET. Secret catalog khong
    // duoc dung o day - neu bi dung, secret do se lo ra ngoai qua header.
    process.env.BEERPOS_TEST_SEND_SECRET = TEST_SEND_SECRET;
    process.env.BEERPOS_CATALOG_SECRET = OTHER_SECRET;

    const cfg = BeerZaloHubTestSendClient.getConfig();
    expect(cfg.secret).toBe(TEST_SEND_SECRET);
    expect(cfg.secret).not.toBe(OTHER_SECRET);
  });

  test('client KHONG bao gio throw ra ngoai', async () => {
    const fetchImpl = async () => {
      throw new Error('network down');
    };

    await expect(
      BeerZaloHubTestSendClient.sendTestMessage(
        { conversationId: 'x', testId: 'ts-1', confirmed: true },
        { fetchImpl }
      )
    ).resolves.toBeDefined();
  });
});
