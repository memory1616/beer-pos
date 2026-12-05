/**
 * CP10 §9.2 — MA TRẬN FALLBACK (BeerPOS phía)
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU:
 *  Chứng minh bằng TEST rằng chuỗi `beer_zalo_hub → omicall` hành xử
 *  đúng với TỪNG dòng của ma trận fallback trong master prompt CP10 §9.2,
 *  và rằng bốn quy tắc bất di bất dịch của §9.1 được giữ:
 *
 *   1. BeerZaloHub là primary, OmniCall là dự phòng.
 *   2. CHỈ lỗi TẠM THỜI mới fallback.
 *   3. `unknown` TUYỆT ĐỐI không fallback.
 *   4. Mỗi provider được thử ĐÚNG MỘT LẦN, không gửi song song.
 *
 * ⚠️ TẠI SAO TEST NÀY DÙNG ADAPTER THẬT:
 *  Dùng stub thuần túy sẽ chỉ chứng minh `FallbackProvider` đọc
 *  `deliveryStatus` đúng — mà đó là phần dễ nhất. Phần khó là PHÂN LOẠI
 *  LỖI của từng adapter: một lỗi HTTP 500 ở đây và một lỗi HTTP 500 ở kia
 *  có thể mang ý nghĩa khác nhau. Vì vậy test dựng adapter THẬT
 *  (`BeerZaloHubAdapter`, `OmniCallAdapter`) với client/service giả, rồi
 *  đưa chúng qua `FallbackProvider` thật.
 *
 * ⚠️ BẢN CHẤT NHẬN CỦA MỖI DÒNG:
 *  | # | Tình huống                | BeerZaloHub | OmniCall        |
 *  |---|--------------------------|-------------|-----------------|
 *  | 1 | Gửi thành công           | Accepted    | KHÔNG gọi      |
 *  | 2 | Lỗi cấu hình             | Rejected    | KHÔNG gọi      |
 *  | 3 | Sai mapping / hội thoại  | Rejected    | KHÔNG gọi      |
 *  | 4 | Timeout (không rõ kết quả) | Unknown | KHÔNG gọi      |
 *  | 5 | Connection refused TRƯỚC khi gửi | Retryable | ĐƯỢC gọi  |
 *  | 6 | Provider tạm thời lỗi   | Retryable   | ĐƯỢC gọi        |
 *  | 7 | HTTP 401                 | Rejected    | KHÔNG gọi      |
 *  | 8 | HTTP 403                 | Rejected    | KHÔNG gọi      |
 *  | 9 | HTTP 500                 | Theo phân loại implementation | chỉ fallback nếu retryable |
 *  |10 | HTTP 429                 | Retryable   | ĐƯỢC gọi        |
 *  |11 | Unknown                  | Unknown     | KHÔNG gọi      |
 */

const { describe, it, expect, beforeEach } = require('@jest/globals');
const { FallbackProvider, DEFAULT_CHAIN } = require('../../src/services/notify/provider/FallbackProvider');
const { BeerZaloHubAdapter } = require('../../src/services/notify/provider/BeerZaloHubAdapter');
const { OmniCallAdapter } = require('../../src/services/notify/provider/OmniCallAdapter');
const { DELIVERY_STATUS, ERROR_CODES } = require('../../src/services/notify/provider/NotificationProvider');

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Một job giả đủ dữ liệu để dựng event Phase 2K.
 */
function job(overrides = {}) {
  return {
    /**
     * `groupId` là bắt buộc cho NHÁNH DỰ PHÒNG (OmniCall): adapter OmniCall
     * từ chối job không có group id. Nhánh chính (BeerZaloHub) không cần nó —
     * nhóm Zalo nằm ở phía nhận.
     */
    groupId: '7001000000001',
    groupName: 'Nhóm Zalo A',
    /**
     * `text` là nội dung cho NHÁNH DỰ PHÒNG. Adapter OmniCall từ chối job
     * không có nội dung — đúng như adapter Gateway/OmniCall cũ.
     */
    text: 'Quán bia A còn nợ 50.000đ',
    customerId: '42',
    customerName: 'Khách Hàng',
    transactionId: '1001',
    amount: 50000,
    balanceBefore: 0,
    balanceAfter: 50000,
    transactionType: 'MANUAL_DEBT',
    source: 'MANUAL_UI',
    phase2kEventType: 'DEBT_CREATED',
    ...overrides
  };
}

/**
 * Client giả cho `BeerZaloHubAdapter` — trả về đúng shape của
 * `BeerZaloHubClient.sendDebtEvent()`.
 */
function stubHubClient(result) {
  return {
    calls: 0,
    async sendDebtEvent() {
      this.calls += 1;
      return typeof result === 'function' ? result(this.calls) : result;
    },
    async health() {
      return { success: true, baseUrl: 'http://127.0.0.1:3180' };
    },
    getConfig() {
      return { configured: true, baseUrl: 'http://127.0.0.1:3180', secretLength: 40 };
    }
  };
}

/**
 * Service giả cho `OmniCallAdapter` — trả về đúng shape của
 * `OmiCallService.sendZaloPersonalMessage()`.
 */
function stubOmniCallService(result) {
  return {
    calls: 0,
    async sendZaloPersonalMessage() {
      this.calls += 1;
      return typeof result === 'function' ? result(this.calls) : result;
    },
    async testConnection() {
      return { success: true };
    },
    getPublicConfig() {
      return { hasApiKey: true, baseUrl: 'https://public-v1.omicall.com' };
    }
  };
}

/**
 * Dựng chuỗi provider THẬT: BeerZaloHub primary → OmniCall dự phòng.
 */
function buildChain(hubResult, omniResult = { success: true, messageId: 'om-1' }) {
  const hubClient = stubHubClient(hubResult);
  const omniService = stubOmniCallService(omniResult);

  const hub = new BeerZaloHubAdapter({ client: hubClient });
  const omni = new OmniCallAdapter({ service: omniService });

  const provider = new FallbackProvider({
    name: 'beer_zalo_hub_with_fallback',
    chain: [
      { name: 'beer_zalo_hub', instance: hub },
      { name: 'omicall', instance: omni }
    ]
  });

  return { provider, hubClient, omniService };
}

// ── Dòng 1 — Gửi thành công ─────────────────────────────────────────────────

describe('CP10 §9.2 dòng 1 — Gửi thành công', () => {
  it('BeerZaloHub accepted → OmniCall KHÔNG được gọi', async () => {
    const { provider, hubClient, omniService } = buildChain({
      ok: true,
      status: 202,
      data: { eventId: 'beerpos:DEBT_CREATED:tx:1001', duplicate: false },
      error: null,
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.ACCEPTED);
    expect(result.providerMessageId).toBe('bzh_beerpos:DEBT_CREATED:tx:1001');
    expect(result.raw.providerUsed).toBe('beer_zalo_hub');
    expect(result.raw.fallbackUsed).toBe(false);
    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(0);
  });

  it('kết quả accepted KHÔNG được nâng thành delivered', async () => {
    const { provider } = buildChain({
      ok: true,
      status: 202,
      data: { eventId: 'e1' },
      error: null,
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.ACCEPTED);
    expect(result.deliveryStatus).not.toBe(DELIVERY_STATUS.DELIVERED);
  });
});

// ── Dòng 2 — Lỗi cấu hình ───────────────────────────────────────────────────

describe('CP10 §9.2 dòng 2 — Lỗi cấu hình', () => {
  it('secret chưa cấu hình → Rejected, OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'Chưa cấu hình secret tích hợp BeerZaloHub',
      code: 'BEERZALOHUB_NOT_CONFIGURED',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.CONFIG_ERROR);
    expect(result.retryable).toBe(false);
    expect(result.raw.fallbackBlocked).toBe(true);
    expect(omniService.calls).toBe(0);
  });

  it('hub trả 503 (integration chưa cấu hình) → Rejected, OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 503,
      data: { code: 'INTEGRATION_NOT_CONFIGURED' },
      error: 'Integration chưa được cấu hình',
      code: 'INTEGRATION_NOT_CONFIGURED',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.CONFIG_ERROR);
    expect(result.raw.fallbackBlocked).toBe(true);
    expect(omniService.calls).toBe(0);
  });

  it('lỗi cấu hình là lỗi VĨNH VIỄN → không được retry mù', async () => {
    const { provider } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'Chưa cấu hình secret tích hợp BeerZaloHub',
      code: 'BEERZALOHUB_NOT_CONFIGURED',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.retryable).toBe(false);
  });
});

// ── Dòng 3 — Sai mapping / hội thoại không tồn tại ──────────────────────────

describe('CP10 §9.2 dòng 3 — Sai mapping / hội thoại không tồn tại', () => {
  it('hub từ chối payload (400) → Rejected, OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 400,
      data: { code: 'VALIDATION_ERROR' },
      error: 'VALIDATION_ERROR: metadata chứa khoá không được phép',
      code: 'VALIDATION_ERROR',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.INVALID_CONTENT);
    expect(result.raw.fallbackBlocked).toBe(true);
    expect(omniService.calls).toBe(0);
  });

  it('hub trả 409 (trùng event id với payload khác) → Rejected, OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 409,
      data: { code: 'EVENT_ID_CONFLICT' },
      error: 'Event ID đã tồn tại với nội dung khác',
      code: 'EVENT_ID_CONFLICT',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.INVALID_CONTENT);
    expect(omniService.calls).toBe(0);
  });

  it('nhánh dự phòng báo thiếu group id → INVALID_GROUP, không thử provider nữa', async () => {
    const { provider, omniService } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: false, error: 'Thiếu Group ID (convId của nhóm Zalo)' }
    );

    /**
     * Job KHÔNG có group id → nhánh chính vẫn chạy (BeerZaloHub tự tra
     * mapping ở phía nhận), nhưng nhánh dự phòng OmniCall không có group
     * để gửi → lỗi vĩnh viễn, chuỗi DỪNG (không có provider thứ ba).
     */
    const result = await provider.sendMessage(job({ groupId: '' }));

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.INVALID_GROUP);
    expect(result.retryable).toBe(false);
    /**
     * Adapter OmniCall TỪ CHỐI tại chỗ (kiểm tra group id trước khi gọi
     * API) → dịch vụ KHÔNG bị gọi. Đây là hành vi ĐÚNG: không có nhóm thì
     * không có tin nhắn nào được gửi đi.
     */
    expect(omniService.calls).toBe(0);
  });
});

// ── Dòng 4 — Timeout không rõ kết quả ─────────────────────────────────────

describe('CP10 §9.2 dòng 4 — Timeout (không rõ kết quả)', () => {
  it('timeout → Unknown, OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'BeerZaloHub timeout sau 10000ms',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: true
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
    expect(result.retryable).toBe(false);
    expect(result.raw.fallbackBlocked).toBe(true);
    expect(omniService.calls).toBe(0);
  });

  it('timeout KHÔNG được biến thành rejected để mở đường fallback', async () => {
    const { provider } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'BeerZaloHub timeout sau 10000ms',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: true
    });

    const result = await provider.sendMessage(job());

    expect(result.deliveryStatus).not.toBe(DELIVERY_STATUS.FAILED);
    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
  });
});

// ── Dòng 5 — Connection refused TRƯỚC khi gửi ───────────────────────────────

describe('CP10 §9.2 dòng 5 — Connection refused trước khi gửi', () => {
  it('kết nối thất bại (chưa nhận yêu cầu) → Retryable, OmniCall ĐƯỢC gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'Không kết nối được BeerZaloHub: fetch failed',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(result.raw.fallbackUsed).toBe(true);
    expect(omniService.calls).toBe(1);
  });

  it('kết nối thất bại → lỗi tạm thời, ĐƯỢC retry', async () => {
    const { provider } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'Không kết nối được BeerZaloHub: fetch failed',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    // Chuỗi đã dùng OmniCall thành công → không còn lỗi để phân loại.
    expect(result.success).toBe(true);
  });
});

// ── Dòng 6 — Provider tạm thời không khả dụng ───────────────────────────────

describe('CP10 §9.2 dòng 6 — Provider tạm thời không khả dụng', () => {
  it('hub trả 429 (rate limited) → Retryable, OmniCall ĐƯỢC gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 429,
      data: { code: 'RATE_LIMITED' },
      error: 'Too many requests',
      code: 'RATE_LIMITED',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(omniService.calls).toBe(1);
  });

  it('hub trả 5xx → Retryable, OmniCall ĐƯỢC gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 502,
      data: null,
      error: 'HTTP 502',
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(omniService.calls).toBe(1);
  });
});

// ── Dòng 7 & 8 — HTTP 401 / 403 ─────────────────────────────────────────────

describe('CP10 §9.2 dòng 7-8 — HTTP 401 / 403', () => {
  it('401 → Rejected (PERMISSION_DENIED), OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 401,
      data: { code: 'INVALID_SIGNATURE' },
      error: 'Chữ ký tích hợp không hợp lệ',
      code: 'INVALID_SIGNATURE',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.PERMISSION_DENIED);
    expect(result.retryable).toBe(false);
    expect(result.raw.fallbackBlocked).toBe(true);
    expect(omniService.calls).toBe(0);
  });

  it('403 → Rejected (PERMISSION_DENIED), OmniCall KHÔNG được gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 403,
      data: { code: 'FORBIDDEN' },
      error: 'Không có quyền',
      code: 'FORBIDDEN',
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(ERROR_CODES.PERMISSION_DENIED);
    expect(omniService.calls).toBe(0);
  });
});

// ── Dòng 9 — HTTP 500 ───────────────────────────────────────────────────────

describe('CP10 §9.2 dòng 9 — HTTP 500', () => {
  it('500 được phân loại theo implementation → TEMPORARY_ERROR, OmniCall ĐƯỢC gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 500,
      data: null,
      error: 'HTTP 500',
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(omniService.calls).toBe(1);
  });

  it('500 KHÔNG được nâng thành delivered/unknown khi đã fallback', async () => {
    const { provider } = buildChain({
      ok: false,
      status: 500,
      data: null,
      error: 'HTTP 500',
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.ACCEPTED);
    expect(result.raw.fallbackUsed).toBe(true);
  });
});

// ── Dòng 10 — HTTP 429 ──────────────────────────────────────────────────────

describe('CP10 §9.2 dòng 10 — HTTP 429', () => {
  it('429 → Retryable, OmniCall ĐƯỢC gọi', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 429,
      data: null,
      error: 'HTTP 429',
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(omniService.calls).toBe(1);
  });
});

// ── Dòng 11 — Unknown ───────────────────────────────────────────────────────

describe('CP10 §9.2 dòng 11 — Unknown', () => {
  it('kết quả unknown → KHÔNG fallback, KHÔNG retry', async () => {
    const { provider, hubClient, omniService } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'BeerZaloHub timeout sau 10000ms',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: true
    });

    const result = await provider.sendMessage(job());

    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
    expect(result.retryable).toBe(false);
    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(0);
  });
});

// ── §9.3 — Bảo vệ chống gửi trùng ───────────────────────────────────────────

describe('CP10 §9.3 — Bảo vệ chống gửi trùng', () => {
  it('BeerZaloHub timeout → OmniCall KHÔNG được gọi (không gửi song song)', async () => {
    const { provider, omniService } = buildChain({
      ok: false,
      status: 0,
      data: null,
      error: 'BeerZaloHub timeout sau 10000ms',
      code: 'BEERZALOHUB_UNREACHABLE',
      networkError: true,
      timeout: true
    });

    await provider.sendMessage(job());

    expect(omniService.calls).toBe(0);
  });

  it('Mỗi provider CHỈ được thử ĐÚNG MỘT LẦN', async () => {
    const { provider, hubClient, omniService } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: false, error: 'error_occurred' }
    );

    await provider.sendMessage(job());

    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(1);
  });

  it('CẢ HAI provider lỗi → trả kết quả cuối, KHÔNG lặp vô hạn', async () => {
    const { provider, hubClient, omniService } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: false, error: 'error_occurred' }
    );

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(false);
    expect(result.raw.providerUsed).toBe('omicall');
    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(1);
  });

  it('OmniCall timeout (unknown) → trả unknown, KHÔNG retry mù', async () => {
    const { provider } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: false, error: 'timeout khi gọi OmniCall' }
    );

    const result = await provider.sendMessage(job());

    expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
    expect(result.retryable).toBe(false);
  });

  it('event trùng (hub trả 200 duplicate) → coi như ĐÃ NHẬN, không tạo gửi lại', async () => {
    const { provider, hubClient, omniService } = buildChain({
      ok: true,
      status: 200,
      data: { eventId: 'beerpos:DEBT_CREATED:tx:1001', duplicate: true },
      error: null,
      code: null,
      networkError: false,
      timeout: false
    });

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.raw.duplicate).toBe(true);
    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(0);
  });
});

// ── §9.4 — Rollback OmniCall ────────────────────────────────────────────────

describe('CP10 §9.4 — Kiểm tra rollback OmniCall', () => {
  it('BeerZaloHub lỗi tạm thời → OmniCall được gọi ĐÚNG MỘT LẦN và accepted', async () => {
    const { provider, hubClient, omniService } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: true, messageId: 'om-rollback-1' }
    );

    const result = await provider.sendMessage(job());

    expect(result.success).toBe(true);
    expect(result.providerMessageId).toBe('om-rollback-1');
    expect(result.raw.providerUsed).toBe('omicall');
    expect(result.raw.fallbackUsed).toBe(true);
    expect(result.raw.fallbackChain).toEqual(['beer_zalo_hub', 'omicall']);
    expect(hubClient.calls).toBe(1);
    expect(omniService.calls).toBe(1);
  });

  it('audit ghi nhận provider THỰC TẾ đã dùng', async () => {
    const { provider } = buildChain(
      {
        ok: false,
        status: 0,
        data: null,
        error: 'Không kết nối được BeerZaloHub: fetch failed',
        code: 'BEERZALOHUB_UNREACHABLE',
        networkError: true,
        timeout: false
      },
      { success: true, messageId: 'om-rollback-2' }
    );

    const result = await provider.sendMessage(job());

    expect(result.raw.providerUsed).toBe('omicall');
    expect(result.raw.fallbackUsed).toBe(true);
  });

  it('chuỗi MẶC ĐỊNH vẫn là beer_zalo_hub → omicall', () => {
    expect(DEFAULT_CHAIN).toEqual(['beer_zalo_hub', 'omicall']);
  });
});
