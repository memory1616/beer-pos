/**
 * ProviderNotifyService - Facade "provider-aware" cho cac endpoint nhan vien
 * -----------------------------------------------------------------------------
 * Chi BeerZaloHub duoc ho tro cho cac endpoint nhan vien
 * (`/notify/conversations`, `/notify/test-send`, `/notify/test`, `/notify/probe`,
 * `/notify/diagnose`): facade lay du lieu tu NGUON SU THAT cua BeerZaloHub
 * (catalog nhom + trang thai connector) va tra ve DUNG HINH DANG ma UI dang ky
 * (`convId` = nativeGroupId, tra `accepted` chu KHONG bao "delivered").
 * Provider khac -> fail-closed, tra loi ro rang thay vi gui bang credential khong lien quan.
 */

const ProviderFactory = require('./provider');
const BeerZaloHubCatalogClient = require('./provider/BeerZaloHubCatalogClient');
const BeerZaloHubTestSendClient = require('./provider/BeerZaloHubTestSendClient');

/**
 * Provider nao duoc coi là "BeerZaloHub dang chay".
 *
 * `isBeerZaloHub()` của factory đã xử lý cả chuỗi fallback (chuỗi có
 * BeerZaloHub đứng đầu cũng coi là BeerZaloHub) - dùng lại hàm đó, không
 * viết lại điều kiện ở đây.
 */
function usesBeerZaloHub() {
  return ProviderFactory.isBeerZaloHub();
}

/**
 * The he thong co dang chay BeerZaloHub khong.
 *
 * ⚠️ Hàm này CỐ TÌNH dùng provider ĐANG CẤU HÌNH, không dùng provider
 *    đang chạy của một job cụ thể. Endpoint của nhân viên là endpoint cấu
 *    hình — nhân viên đang xem "nhóm Zalo nào hiện có", và câu trả lời phải
 *    là của hệ thống đang chạy.
 */
function activeProvider() {
  return ProviderFactory.getProviderName();
}

/**
 * Đổi một item của catalog BeerZaloHub sang hình dạng UI của BeerPOS.
 *
 * ⚠️ `convId` = `nativeGroupId` — đây là id Zalo THẬT, là nơi tin nhắn
 *    được gửi tới. KHÔNG phải `catalogId` (id UUID của hàng trong DB).
 *    Dùng nhầm hai cái này là tin nhắn đi vào hư không.
 *
 * @param {object} item
 * @returns {object}
 */
function toUiConversation(item) {
  return {
    convId: item.nativeGroupId,
    name: item.groupName,
    convSubType: 'group',
    isStale: item.isActive === false,
    lastActivityAt: item.lastSeenAt ?? null,
    /**
     * Thông tin phụ từ catalog - hữu ích cho UI và cho việc đối chiếu.
     */
    catalogId: item.catalogId,
    provider: item.provider,
    status: item.status || (item.isActive === false ? 'archived' : 'active'),
    isActive: item.isActive ?? (item.status ? String(item.status).toLowerCase() === 'active' : null),
    memberCount: item.memberCount ?? null,
    mappedCustomerId: item.mappedCustomerId ?? null,
    mappedCustomerName: item.mappedCustomerName ?? null
  };
}

/**
 * Lấy danh sách nhóm Zalo từ nguồn đúng theo provider đang chạy.
 *
 * @param {object} [opts]
 * @param {string} [opts.keyword]
 * @param {number} [opts.page]
 * @param {number} [opts.size]
 * @returns {Promise<{success:boolean, error?:string, conversations?:object[], healedLinks?:object[]}>}
 */
async function listConversations(opts = {}) {
  if (!usesBeerZaloHub()) {
    return {
      success: false,
      error:
        'Danh sách nhóm Zalo chỉ lấy được từ BeerZaloHub. Provider đang cấu hình ' +
        `("${activeProvider()}") không phải BeerZaloHub.`,
      code: 'PROVIDER_UNSUPPORTED'
    };
  }

  const keyword = String(opts.keyword || '').trim();
  const page = Number(opts.page) || 1;
  const size = Math.min(Math.max(Number(opts.size) || 100, 1), 200);

  const res = await BeerZaloHubCatalogClient.listGroups({
    keyword: keyword || undefined,
    page,
    limit: size
  });

  if (!res.ok) {
    return {
      success: false,
      error: res.error || 'Không lấy được danh sách nhóm từ BeerZaloHub',
      code: res.code || null
    };
  }

  const items = Array.isArray(res.data?.items) ? res.data.items : [];

  /**
   * Catalog không có khái niệm "conv đã chết". Nhóm `archived`
   * là nhóm đã lưu trữ ở phía nhận - nó vẫn là một nhóm thật, chỉ là không
   * còn active. Đánh dấu `isStale` cho nó để UI bỏ qua, và KHÔNG tự xóa.
   */
  // Chỉ nhóm ĐANG HOẠT ĐỘNG: bỏ archived/inactive ngay tại facade để mọi
  // nơi tiêu thụ (modal liên kết, gửi tin thử) đều không thấy nhóm chết.
  // Item thiếu cả `status` lẫn `isActive` (catalog cũ) vẫn được giữ.
  const activeItems = items.filter((item) => {
    if (item.isActive === false) return false;
    if (item.status && String(item.status).toLowerCase() !== 'active') return false;
    return true;
  });
  const conversations = activeItems.map(toUiConversation);

  return {
    success: true,
    conversations,
    /**
     * BeerZaloHub KHONG co hien tinh "tu dong va link nhom Zalo dang tro
     * vao conv da chet". Ly do: nhom Zalo o phia nhan co mot
     * id TON TAI, khong bi "chết" - agent roi nhom Zalo chi tao mot id moi
   * khi doi doi luu. Tra mang rong de UI giong nhet.
     */
    healedLinks: []
  };
}

/**
 * Gui tin kiem tra vao mot nhom Zalo that.
 *
 * @param {object} params
 * @param {string} params.convId - id nhom Zalo (native group id)
 * @param {string} [params.text] - noi dung (BeerZaloHub tu pha doi chu thoi)
  * @returns {Promise<{success:boolean, error?:string, data?:object}>}
 */
async function sendTestMessage(params = {}) {
  const convId = String(params.convId || '').trim();
  if (!convId) {
    return { success: false, error: 'Thiếu convId (Conversation ID của nhóm Zalo)' };
  }

  if (!usesBeerZaloHub()) {
    // Fail-closed: chi BeerZaloHub duoc ho tro o facade nay.
    return {
      success: false,
      error:
        'Gửi tin kiểm tra chỉ hỗ trợ BeerZaloHub. Provider đang cấu hình ' +
        `("${activeProvider()}") không phải BeerZaloHub.`,
      code: 'PROVIDER_UNSUPPORTED'
    };
  }

  /**
   * BEERZALOHUB: can `catalogId` (UUID) de goi test-send, khong phai native
   * group id. Facade tra native group id cho UI (de UI khong doi), nen o day
   * phai TRA LAI giá trị nay.
   */
  const found = await BeerZaloHubCatalogClient.findGroupByNativeId(convId);
  if (!found.ok) {
    return {
      success: false,
      error: found.error || 'Không tìm thấy nhóm Zalo trong catalog BeerZaloHub'
    };
  }

  const group = found.group;
  if (!group) {
    return {
      success: false,
      error: `Nhóm Zalo "${convId}" không có trong catalog BeerZaloHub — không gửi.`
    };
  }

  /**
   * `testId` la ma kiem tra TU CHON NGUOI - de phia nhan tu choi trung.
   * Dung `randomUUID`-like suy ra tu thoi diem + convId de moi lan bam la
   * mot lan moi (khong bao gio trung).
   */
  const testId = buildTestId(convId);

  const res = await BeerZaloHubTestSendClient.sendTestMessage({
    conversationId: group.catalogId,
    testId,
    confirmed: true
  });

  if (!res.ok) {
    return {
      success: false,
      error: res.error || 'BeerZaloHub không nhận yêu cầu gửi tin kiểm tra',
      code: res.code || null,
      /**
       * `timeout` = KHONG XAC DINH duoc tin da gui hay chua. Facade KHONG
       * cho phep gui lai tu dong - nguong "khong xac dinh" da biet.
       */
      unknown: !!res.timeout,
      willNotRetry: !!res.timeout
    };
  }

  const data = res.data || {};

  return {
    success: true,
    data: {
      /**
       * "ACCEPTED" = provider da nhan tin. KHONG phai "delivered".
       */
      outcome: data.outcome || 'accepted',
      delivered: false,
      messageId: data.providerMessageId || null,
      testId: data.testId || testId,
      provider: 'beer_zalo_hub',
      message:
        data.message ||
        'Provider đã nhận tin nhắn. Điều này KHÔNG chứng minh tin đã tới nhóm Zalo.'
    }
  };
}

/**
 * Tao ma kiem tra duy nhat cho mot lan gui.
 *
 * @param {string} convId
 * @returns {string}
 */
function buildTestId(convId) {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  const scope = String(convId || '').replace(/[^A-Za-z0-9]/g, '').slice(-8);
  return `beerpos-test-${scope || 'group'}-${stamp}-${rand}`;
}

/**
 * Kiem tra ket noi cua provider dang chay.
 *
 * @param {object} [opts]
 * @returns {Promise<{success:boolean, message?:string, error?:string}>}
 */
async function testConnection(_opts = {}) {
  if (!usesBeerZaloHub()) {
    // Fail-closed: chi BeerZaloHub duoc ho tro o facade nay.
    return {
      success: false,
      error:
        'Kiểm tra kết nối chỉ hỗ trợ BeerZaloHub. Provider đang cấu hình ' +
        `("${activeProvider()}") không phải BeerZaloHub.`,
      code: 'PROVIDER_UNSUPPORTED'
    };
  }

  const provider = ProviderFactory.getProvider(ProviderFactory.PROVIDERS.BEER_ZALO_HUB);
  const result = await provider.testConnection();
  return {
    success: !!result.success,
    message: result.message || null,
    error: result.success ? null : result.message || 'Không kết nối được BeerZaloHub'
  };
}

/**
 * Do cac endpoint gui tin (probe).
 *
 * ⚠️ Voi BeerZaloHub, khong co "duong gui tin" nao de do: chi co MOT provider
 *    duy nhat, va no duoc bao ve boi connector + kill-switch.
 *    Vi vay probe cua BeerZaloHub doc trang thai connector - KHONG gui gi.
 *
 * @param {object} [opts]
 * @returns {Promise<{success:boolean, data:object}>}
 */
async function probeSendEndpoints(_opts = {}) {
  if (!usesBeerZaloHub()) {
    // Fail-closed: chi BeerZaloHub duoc ho tro o facade nay.
    return {
      success: false,
      error:
        'Probe đường gửi tin chỉ hỗ trợ BeerZaloHub. Provider đang cấu hình ' +
        `("${activeProvider()}") không phải BeerZaloHub.`,
      code: 'PROVIDER_UNSUPPORTED'
    };
  }

  const res = await BeerZaloHubCatalogClient.getConnectorStatus();

  return {
    success: true,
    data: {
      provider: 'beer_zalo_hub',
      reachable: !!(res.data && res.data.reachable),
      state: (res.data && res.data.state) || null,
      canSend: !!(res.data && res.data.canSend),
      killSwitch: (res.data && res.data.killSwitch) || null,
      accountRef: (res.data && res.data.accountRef) || null,
      lastError: (res.data && res.data.lastError) || null,
      lastSyncAt: (res.data && res.data.lastSyncAt) || null,
      note:
        'BeerZaloHub có MỘT provider duy nhất. Trạng thái connector là điểm kiểm tra ' +
        'duy nhất; không có "đường gửi tin" để dò từng cái.'
    }
  };
}

/**
 * Chan doan hien trang cua provider dang chay.
 *
 * @param {object} [opts]
 * @returns {Promise<{success:boolean, data:object}>}
 */
async function diagnose() {
  if (!usesBeerZaloHub()) {
    // Fail-closed: chi BeerZaloHub duoc ho tro o facade nay.
    return {
      success: false,
      error:
        'Chẩn đoán chỉ hỗ trợ BeerZaloHub. Provider đang cấu hình ' +
        `("${activeProvider()}") không phải BeerZaloHub.`,
      code: 'PROVIDER_UNSUPPORTED'
    };
  }

  const [catalogRes, connectorRes, testSendCfg] = await Promise.all([
    BeerZaloHubCatalogClient.listGroups({ limit: 1 }),
    BeerZaloHubCatalogClient.getConnectorStatus(),
    Promise.resolve(BeerZaloHubTestSendClient.getPublicConfig())
  ]);

  const catalogOk = !!catalogRes.ok;
  const connector = connectorRes.data || {};

  return {
    success: true,
    data: {
      provider: 'beer_zalo_hub',
      catalog: {
        reachable: catalogOk,
        configured: BeerZaloHubCatalogClient.getPublicConfig().configured,
        error: catalogOk ? null : catalogRes.error || null,
        code: catalogOk ? null : catalogRes.code || null
      },
      connector: {
        reachable: !!connector.reachable,
        state: connector.state ?? null,
        canSend: !!connector.canSend,
        killSwitch: connector.killSwitch ?? null,
        lastError: connector.lastError ?? null,
        lastSyncAt: connector.lastSyncAt ?? null
      },
      testSend: {
        configured: testSendCfg.configured,
        baseUrl: testSendCfg.baseUrl,
        secretLength: testSendCfg.secretLength
      },
      note:
        'BeerZaloHub không có tenant/API-key. Nguồn sự thật là connector ' +
        'Zalo + catalog nhóm. Cấu hình thiếu được báo rõ từng mục.'
    }
  };
}

module.exports = {
  usesBeerZaloHub,
  activeProvider,
  toUiConversation,
  listConversations,
  sendTestMessage,
  testConnection,
  probeSendEndpoints,
  diagnose
};
