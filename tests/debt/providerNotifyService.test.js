/**
 * TEST - ProviderNotifyService (facade "provider-aware")
 * ---------------------------------------------------------------------------
 * Pham vi test:
 *  - Chon nguon du lieu theo provider dang chay (OmniCall vs BeerZaloHub).
 *  - `toUiConversation`: doi hinh dang catalog sang hinh dang UI.
 *  - `sendTestMessage`: tra "accepted" (KHONG bao "delivered").
 *  - Timeout -> `unknown` -> KHONG retry mu.
 *  - `diagnose` / `probe` / `testConnection` theo provider.
 */

const ProviderNotifyService = require('../../src/services/notify/ProviderNotifyService');
const ProviderFactory = require('../../src/services/notify/provider');

jest.mock('../../src/services/notify/provider', () => ({
  PROVIDERS: {
    MOCK: 'mock',
    OMICALL: 'omicall',
    GATEWAY: 'gateway',
    BEER_ZALO_HUB: 'beer_zalo_hub',
    DISABLED: 'disabled',
    FALLBACK: 'beer_zalo_hub_with_fallback'
  },
  getProviderName: jest.fn(() => 'mock'),
  getProvider: jest.fn(),
  isBeerZaloHub: jest.fn(() => false),
  isSimulated: jest.fn(() => false),
  isGateway: jest.fn(() => false),
  isFallback: jest.fn(() => false),
  resetProviders: jest.fn()
}));

jest.mock('../../src/services/OmiCallService', () => ({
  listConversationsBoth: jest.fn(),
  listConversations: jest.fn(),
  sendZaloPersonalMessage: jest.fn(),
  testConnection: jest.fn(),
  probeSendEndpoints: jest.fn(),
  diagnoseAccount: jest.fn()
}));

jest.mock('../../src/services/notify/provider/BeerZaloHubCatalogClient', () => ({
  listGroups: jest.fn(),
  getConnectorStatus: jest.fn(),
  findGroupByNativeId: jest.fn(),
  getPublicConfig: jest.fn(() => ({ configured: true, baseUrl: 'http://127.0.0.1:3180', secretLength: 40 }))
}));

jest.mock('../../src/services/notify/provider/BeerZaloHubTestSendClient', () => ({
  sendTestMessage: jest.fn(),
  getPublicConfig: jest.fn(() => ({ configured: true, baseUrl: 'http://127.0.0.1:3180', secretLength: 40 }))
}));

const OmiCallService = require('../../src/services/OmiCallService');
const CatalogClient = require('../../src/services/notify/provider/BeerZaloHubCatalogClient');
const TestSendClient = require('../../src/services/notify/provider/BeerZaloHubTestSendClient');

const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';

function useOmniCall() {
  ProviderFactory.isBeerZaloHub.mockReturnValue(false);
  ProviderFactory.getProviderName.mockReturnValue('omicall');
}

function useBeerZaloHub() {
  ProviderFactory.isBeerZaloHub.mockReturnValue(true);
  ProviderFactory.getProviderName.mockReturnValue('beer_zalo_hub');
}

describe('ProviderNotifyService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useOmniCall();
  });

  // ── toUiConversation ─────────────────────────────────────────────────────

  describe('toUiConversation', () => {
    test('doi hinh dang catalog sang hinh dang UI cua BeerPOS', () => {
      const out = ProviderNotifyService.toUiConversation({
        catalogId: CONVERSATION_ID,
        provider: 'zalo_connector',
        nativeGroupId: '7001000000001',
        groupName: 'Nhom Zalo A',
        groupType: 'group',
        isActive: true,
        isStale: false,
        memberCount: 12,
        lastSeenAt: '2026-01-01T00:00:00Z',
        mappedCustomerId: 42,
        mappedCustomerName: 'Khach A'
      });

      // `convId` phai la NATIVE GROUP ID - day la noi tin nhan duoc gui toi.
      expect(out.convId).toBe('7001000000001');
      expect(out.name).toBe('Nhom Zalo A');
      expect(out.convSubType).toBe('group');
      expect(out.isStale).toBe(false);
      expect(out.lastActivityAt).toBe('2026-01-01T00:00:00Z');
      expect(out.catalogId).toBe(CONVERSATION_ID);
    });

    test('nhom archived -> isStale=true', () => {
      const out = ProviderNotifyService.toUiConversation({
        nativeGroupId: 'g1',
        groupName: 'Nhom archived',
        isActive: false
      });
      expect(out.isStale).toBe(true);
      expect(out.status).toBe('archived');
      expect(out.isActive).toBe(false);
    });
  });

  // ── listConversations ───────────────────────────────────────────────────

  describe('listConversations', () => {
    test('CP11: provider KHONG phai BeerZaloHub -> fail-closed, KHONG goi OmniCall', async () => {
      const res = await ProviderNotifyService.listConversations({ page: 1, size: 50 });

      // ⚠️ CP11 — OmniCall đã bị gỡ. Facade KHÔNG được gọi
      // `OmiCallService` nữa (nó sẽ lặng lẽ dùng credential đã bị gỡ).
      expect(res.success).toBe(false);
      expect(res.code).toBe('PROVIDER_UNSUPPORTED');
      expect(String(res.error)).toMatch(/CP11|BeerZaloHub/i);
      expect(CatalogClient.listGroups).not.toHaveBeenCalled();
    });

    test('BeerZaloHub: doc catalog, KHONG goi OmniCall', async () => {
      useBeerZaloHub();
      CatalogClient.listGroups.mockResolvedValue({
        ok: true,
        data: {
          items: [
            {
              catalogId: CONVERSATION_ID,
              nativeGroupId: '7001',
              groupName: 'Nhom A',
              isActive: true,
              lastSeenAt: '2026-01-01'
            }
          ]
        }
      });

      const res = await ProviderNotifyService.listConversations({ keyword: 'Nhom' });

      expect(res.success).toBe(true);
      expect(res.conversations[0].convId).toBe('7001');
      expect(res.healedLinks).toEqual([]);
      expect(OmiCallService.listConversationsBoth).not.toHaveBeenCalled();
      expect(CatalogClient.listGroups).toHaveBeenCalled();
    });

    test('chi tra nhom DANG HOAT DONG (bo archived/inactive/isActive=false)', async () => {
      useBeerZaloHub();
      CatalogClient.listGroups.mockResolvedValue({
        ok: true,
        data: {
          items: [
            { catalogId: 'c1', nativeGroupId: 'g-active', groupName: 'Nhom dang hoat dong', status: 'active', isActive: true },
            { catalogId: 'c2', nativeGroupId: 'g-archived', groupName: 'Nhom da luu tru', status: 'archived', isActive: true },
            { catalogId: 'c3', nativeGroupId: 'g-inactive', groupName: 'Nhom vo hieu hoa', status: 'inactive', isActive: false },
            { catalogId: 'c4', nativeGroupId: 'g-legacy', groupName: 'Nhom catalog cu (khong status)', isActive: true },
          ]
        }
      });
      const res = await ProviderNotifyService.listConversations({});
      expect(res.success).toBe(true);
      expect(res.conversations.map((c) => c.convId)).toEqual(['g-active', 'g-legacy']);
      expect(res.conversations[0].status).toBe('active');
      expect(res.conversations[0].isActive).toBe(true);
      expect(res.conversations[0].isStale).toBe(false);
    });

    test('BeerZaloHub: catalog loi → tra loi CU THE, KHONG fallback sang OmniCall', async () => {
      useBeerZaloHub();
      CatalogClient.listGroups.mockResolvedValue({
        ok: false,
        error: 'Chua cau hinh secret catalog BeerZaloHub',
        code: 'CATALOG_NOT_CONFIGURED'
      });

      const res = await ProviderNotifyService.listConversations({});

      expect(res.success).toBe(false);
      expect(res.code).toBe('CATALOG_NOT_CONFIGURED');
      expect(OmiCallService.listConversationsBoth).not.toHaveBeenCalled();
    });
  });

  // ── sendTestMessage ─────────────────────────────────────────────────────

  describe('sendTestMessage', () => {
    test('CP11: provider KHONG phai BeerZaloHub -> fail-closed, KHONG gui tin', async () => {
      const res = await ProviderNotifyService.sendTestMessage({ convId: 'conv-1' });

      expect(res.success).toBe(false);
      expect(res.code).toBe('PROVIDER_UNSUPPORTED');
      expect(String(res.error)).toMatch(/CP11|BeerZaloHub/i);
    });

    test('BeerZaloHub: tra catalogId cho phia nhan, KHONG gui native id', async () => {
      useBeerZaloHub();
      CatalogClient.findGroupByNativeId.mockResolvedValue({
        ok: true,
        group: { catalogId: CONVERSATION_ID, nativeGroupId: '7001', groupName: 'Nhom A' }
      });
      TestSendClient.sendTestMessage.mockResolvedValue({
        ok: true,
        data: { outcome: 'accepted', providerMessageId: 'mock-1', testId: 'ts-1' }
      });

      const res = await ProviderNotifyService.sendTestMessage({ convId: '7001' });

      expect(res.success).toBe(true);
      // KHONG bao gi bao "delivered".
      expect(res.data.delivered).toBe(false);
      expect(res.data.outcome).toBe('accepted');

      const call = TestSendClient.sendTestMessage.mock.calls[0][0];
      expect(call.conversationId).toBe(CONVERSATION_ID);
      expect(call.confirmed).toBe(true);
      expect(call.testId).toMatch(/^beerpos-test-/);
    });

    test('BeerZaloHub: nhom khong co trong catalog → KHONG gui', async () => {
      useBeerZaloHub();
      CatalogClient.findGroupByNativeId.mockResolvedValue({ ok: true, group: null });

      const res = await ProviderNotifyService.sendTestMessage({ convId: 'khong-ton-tai' });

      expect(res.success).toBe(false);
      expect(TestSendClient.sendTestMessage).not.toHaveBeenCalled();
    });

    test('BeerZaloHub: timeout → unknown, willNotRetry=true', async () => {
      useBeerZaloHub();
      CatalogClient.findGroupByNativeId.mockResolvedValue({
        ok: true,
        group: { catalogId: CONVERSATION_ID }
      });
      TestSendClient.sendTestMessage.mockResolvedValue({
        ok: false,
        error: 'BeerZaloHub timeout sau 15000ms',
        code: 'TIMEOUT',
        timeout: true
      });

      const res = await ProviderNotifyService.sendTestMessage({ convId: '7001' });

      expect(res.success).toBe(false);
      expect(res.unknown).toBe(true);
      expect(res.willNotRetry).toBe(true);
    });
  });

  // ── testConnection / probe / diagnose ───────────────────────────────────

  test('CP11: testConnection voi provider KHONG phai BeerZaloHub -> fail-closed', async () => {
    const res = await ProviderNotifyService.testConnection({});
    expect(res.success).toBe(false);
    expect(res.code).toBe('PROVIDER_UNSUPPORTED');
    expect(String(res.error)).toMatch(/CP11|BeerZaloHub/i);
  });

  test('testConnection: BeerZaloHub dung provider, KHONG goi OmniCall', async () => {
    useBeerZaloHub();
    ProviderFactory.getProvider.mockReturnValue({
      testConnection: async () => ({ success: true, message: 'BeerZaloHub san sang' })
    });

    const res = await ProviderNotifyService.testConnection({});

    expect(res.success).toBe(true);
    expect(OmiCallService.testConnection).not.toHaveBeenCalled();
  });

  test('probe: BeerZaloHub doc trang thai connector, KHONG gui tin thu', async () => {
    useBeerZaloHub();
    CatalogClient.getConnectorStatus.mockResolvedValue({
      ok: true,
      data: { reachable: true, state: 'ready', canSend: true, lastSyncAt: '2026-01-01' }
    });

    const res = await ProviderNotifyService.probeSendEndpoints({});

    expect(res.success).toBe(true);
    expect(res.data.reachable).toBe(true);
    expect(res.data.canSend).toBe(true);
    expect(OmiCallService.probeSendEndpoints).not.toHaveBeenCalled();
  });

  test('diagnose: BeerZaloHub bao tung muc cau hinh', async () => {
    useBeerZaloHub();
    CatalogClient.listGroups.mockResolvedValue({ ok: true, data: { items: [] } });
    CatalogClient.getConnectorStatus.mockResolvedValue({
      ok: true,
      data: { reachable: true, state: 'ready', canSend: true }
    });

    const res = await ProviderNotifyService.diagnose();

    expect(res.success).toBe(true);
    expect(res.data.provider).toBe('beer_zalo_hub');
    expect(res.data.catalog.configured).toBe(true);
    expect(res.data.connector.reachable).toBe(true);
    expect(res.data.testSend.configured).toBe(true);
    expect(OmiCallService.diagnoseAccount).not.toHaveBeenCalled();
  });
});
