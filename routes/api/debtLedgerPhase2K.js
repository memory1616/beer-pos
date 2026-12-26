/**
 * Sổ Công nợ Gia Huy — API Phase 2K (Catalog + Mapping của BeerZaloHub)
 * ─────────────────────────────────────────────────────────────────────────────
 * Mount tại `/api/debt-ledger/phase2k`.
 *
 * ⚠️ ADDITIVE — KHÔNG đụng vào endpoint cũ (`/notify/customer-groups*`).
 *    Endpoint cũ dùng `CustomerGroupService` (chỉ ghi local, KHÔNG gọi
 *    BeerZaloHub) và vẫn giữ nguyên hành vi để production không bị ảnh
 *    hưởng. Các endpoint dưới đây là lớp MỚI theo hợp đồng C2.8/C2.9,
 *    dùng `CustomerGroupCatalogService` + `BeerZaloHubCatalogClient` +
 *    `BeerZaloHubMappingClient`.
 *
 * MÔ HÌNH: BeerPOS là MIRROR, BeerZaloHub là NGUỒN SỰ THẬT.
 *   - `debt_customer_groups` (BeerPOS) = bản sao để tương thích & dự phòng.
 *   - `customer_mappings` (BeerZaloHub) = mapping có hiệu lực.
 *   - `mapping_id` (migration 075) = khoá đối chiếu giữa hai bên.
 *
 * THỨ TỰ LINK (C2.8) — BẤT BI BẤT DỊCH:
 *   1. BeerPOS tạo dòng mirror `status='inactive'`, `mapping_id=NULL`.
 *   2. BeerZaloHub tạo mapping (`POST /api/v1/mappings`).
 *   3. BeerPOS lưu `mapping_id` + chuyển `status='active'`.
 *   ⇒ Chỉ khi bước 3 xong, mapping mới "sẵn sàng gửi".
 *
 * THỨ TỰ UNLINK (C2.8):
 *   1. BeerZaloHub disable ĐÚNG `mapping_id`.
 *   2. BeerPOS soft-unlink cục bộ (`status='inactive'`, KHÔNG xoá dòng).
 *   ⇒ Nếu bước 1 lỗi/timeout → ABORT, giữ nguyên `mapping_id` cục bộ
 *     để retry được an toàn.
 *
 * PHÂN QUYỀN:
 *   ADMIN : toàn quyền (đọc catalog, link, unlink, trigger sync).
 *   STAFF : chỉ ĐỌC.
 */

const express = require('express');
const router = express.Router();

const logger = require('../../src/utils/logger');
const DebtPermissionService = require('../../src/services/debt/DebtPermissionService');
const CustomerGroupCatalogService = require('../../src/services/notify/CustomerGroupCatalogService');
const CatalogClient = require('../../src/services/notify/provider/BeerZaloHubCatalogClient');
const MappingClient = require('../../src/services/notify/provider/BeerZaloHubMappingClient');
const TestSendClient = require('../../src/services/notify/provider/BeerZaloHubTestSendClient');

// ── Helpers ─────────────────────────────────────────────────────────────────

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized', loginRequired: true });
  }
  next();
}

function requireAdmin(req, res, next) {
  const u = DebtPermissionService.normalizeUser(req.user);
  if (!u.isAdmin) {
    return res.status(403).json({
      success: false,
      error: 'Chỉ quản trị viên mới được thực hiện thao tác này',
      code: 'ADMIN_ONLY',
    });
  }
  next();
}

/**
 * Map mã lỗi của client/service → HTTP status.
 *
 * Ưu tiên giữ NGUYÊN mã lỗi do phía nhận gửi lên (UI cần phân biệt
 * "chưa cấu hình" với "lỗi mạng" với "sai dữ liệu").
 */
function errorStatus(code) {
  switch (code) {
    case 'CATALOG_NOT_CONFIGURED':
    case 'MAPPING_NOT_CONFIGURED':
      return 503;
    case 'UNAUTHORIZED':
    case 'FORBIDDEN':
      return 502;
    case 'NOT_FOUND':
    case 'MAPPING_NOT_FOUND':
      return 404;
    case 'CONFLICT':
    case 'MAPPING_ALREADY_EXISTS':
    case 'CUSTOMER_ALREADY_MAPPED':
    case 'CUSTOMER_ALREADY_HAS_GROUP':
    case 'GROUP_ID_TAKEN':
    case 'MAPPING_CUSTOMER_MISMATCH':
    case 'MAPPING_ID_SHARED':
      return 409;
    case 'INVALID_CUSTOMER_ID':
    case 'CUSTOMER_NOT_FOUND':
    case 'EMPTY_GROUP_ID':
      return 400;
    default:
      return 502;
  }
}

/**
 * Tạo service với client mapping (nếu đã cấu hình).
 *
 * ⚠️ Không cấu hình secret → vẫn tạo service, nhưng `link`/`unlink` sẽ
 *    fail-closed với `MAPPING_NOT_CONFIGURED` (KHÔNG ghi đè dữ liệu local).
 */
function buildCatalogService(req) {
  return new CustomerGroupCatalogService({
    client: MappingClient,
    catalog: CatalogClient,
    actorId: req.user?.username || null,
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// CATALOG (đọc)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /phase2k/catalog/config — trạng thái cấu hình catalog + mapping.
 *
 * KHÔNG lộ secret dạng rõ. Dùng để UI biết nên bật/tắt nút "Liên kết".
 */
router.get('/catalog/config', requireAuth, (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        catalog: CatalogClient.getPublicConfig(),
        mapping: MappingClient.getPublicConfig(),
        testSend: TestSendClient.getPublicConfig(),
      },
    });
  } catch (e) {
    logger.error('[PHASE2K_API] catalog config error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /phase2k/catalog/groups — danh mục nhóm Zalo từ BeerZaloHub.
 *
 * Query: keyword, page, limit, status, provider, unmappedOnly
 */
router.get('/catalog/groups', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await CatalogClient.listGroups({
      keyword: req.query.keyword,
      page: req.query.page,
      limit: req.query.limit,
      // Mặc định CHỈ nhóm đang hoạt động — nhóm archived/inactive không có
      // ý nghĩa khi liên kết khách mới. Muốn xem tất cả phải truyền ?status= rõ.
      status: req.query.status || 'active',
      provider: req.query.provider,
      unmappedOnly: req.query.unmappedOnly,
    });

    if (!result.ok) {
      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
        networkError: result.networkError,
        timeout: result.timeout,
      });
    }

    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[PHASE2K_API] catalog groups error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /phase2k/catalog/connector-status — trạng thái connector Zalo phía nhận.
 */
router.get('/catalog/connector-status', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await CatalogClient.getConnectorStatus();
    if (!result.ok) {
      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
      });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[PHASE2K_API] connector status error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /phase2k/catalog/sync — kích hoạt một lần sync danh mục nhóm.
 *
 * Body: { accountId? }
 *
 * ⚠️ `accountId` là TUỲ CHỌN.
 *
 *    BeerPOS không biết UUID nội bộ của tài khoản ở phía nhận, nên nó
 *    không được bắt buộc phải gửi. Khi thiếu (hoặc là một giá trị
 *    placeholder), phía nhận tự chọn tài khoản Zalo Personal đang hoạt
 *    động.
 *
 *    Trước đây endpoint này BẮT BUỘC `accountId`, và UI gửi
 *    `accountId: 'default'` — một id không tồn tại → 404 ACCOUNT_NOT_FOUND.
 *    Nút "Đồng bộ danh mục" vì thế luôn thất bại, với lỗi trông giống
 *    "không có nhóm nào".
 */
router.post('/catalog/sync', requireAuth, requireAdmin, async (req, res) => {
  try {
    const raw = req.body?.accountId;
    const accountId = raw === undefined || raw === null ? '' : String(raw).trim();

    if (accountId.length > 160) {
      return res.status(400).json({
        success: false,
        error: 'accountId không hợp lệ',
        code: 'INVALID_ACCOUNT_ID',
      });
    }

    const result = await CatalogClient.triggerSync(accountId);
    if (!result.ok) {
      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
        networkError: result.networkError,
        timeout: result.timeout,
      });
    }
    res.json({ success: true, data: result.data });
  } catch (e) {
    logger.error('[PHASE2K_API] trigger sync error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MAPPING (ghi) — theo thứ tự C2.8
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /phase2k/mapping/:customerId — trạng thái liên kết của 1 khách.
 *
 * `maySend` = TRUE chỉ khi dòng mirror ACTIVE **và** đã có `mapping_id`
 * (tức là đã đồng bộ xong với BeerZaloHub).
 */
router.get('/mapping/:customerId', requireAuth, async (req, res) => {
  try {
    const custId = parseInt(req.params.customerId, 10);
    if (!custId || Number.isNaN(custId)) {
      return res.status(400).json({
        success: false,
        error: 'customerId không hợp lệ',
        code: 'INVALID_CUSTOMER_ID',
      });
    }

    const service = buildCatalogService(req);
    const state = await service.reconcileLink(custId);

    res.json({
      success: true,
      data: {
        ...state,
        synced: state.mappingId !== null,
        maySend: state.maySend || state.hubSendable === true,
      },
    });
  } catch (e) {
    logger.error('[PHASE2K_API] mapping state error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /phase2k/mapping — liên kết khách ↔ nhóm Zalo qua BeerZaloHub.
 *
 * Body: { customerId, groupId, groupName?, conversationId, customerName? }
 *
 * ⚠️ `conversationId` là `catalogId` của nhóm trong catalog phía nhận —
 *    KHÔNG phải `groupId` native. BeerPOS KHÔNG được quyết định khách
 *    thuộc nhóm nào; phía nhận giữ mapping và tự tra cứu.
 */
router.post('/mapping', requireAuth, requireAdmin, async (req, res) => {
  try {
    const service = buildCatalogService(req);
    const result = await service.link(req.body || {});

    if (!result.success) {
      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
        data: result.data,
      });
    }

    res.json({
      success: true,
      alreadyLinked: !!result.alreadyLinked,
      data: result.data,
    });
  } catch (e) {
    logger.error('[PHASE2K_API] link mapping error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * DELETE /phase2k/mapping/:customerId — gỡ liên kết.
 *
 * Query: reason (tuỳ chọn, ghi vào audit log phía nhận).
 *
 * ⚠️ Nếu BeerZaloHub lỗi/timeout → ABORT, giữ nguyên `mapping_id` cục bộ
 *    để retry an toàn (không để mapping "treo" ở phía nhận).
 */
router.delete('/mapping/:customerId', requireAuth, requireAdmin, async (req, res) => {
  try {
    const custId = parseInt(req.params.customerId, 10);
    if (!custId || Number.isNaN(custId)) {
      return res.status(400).json({
        success: false,
        error: 'customerId không hợp lệ',
        code: 'INVALID_CUSTOMER_ID',
      });
    }

    const service = buildCatalogService(req);
    const result = await service.unlink({
      customerId: custId,
      reason: req.query.reason || req.body?.reason || null,
    });

    if (!result.success) {
      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
        data: result.data,
      });
    }

    res.json({
      success: true,
      localOnly: !!result.localOnly,
      data: result.data,
    });
  } catch (e) {
    logger.error('[PHASE2K_API] unlink mapping error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST-SEND (ghi vào nhóm thật) — credential RIÊNG
// ═══════════════════════════════════════════════════════════════════════════

/**
 * POST /phase2k/test-send — gửi tin KIỂM TRA vào một nhóm Zalo thật.
 *
 * Body: { nativeGroupId, testId? }
 *
 * ⚠️ Đây là endpoint DUY NHẤT của BeerPOS ghi tin vào một nhóm Zalo THẬT,
 *    nên nó dùng credential RIÊNG (`BEERPOS_TEST_SEND_SECRET`) — KHÔNG dùng
 *    secret catalog (chỉ đọc) và KHÔNG dùng secret mapping (2 verb ghi).
 *
 * ⚠️ Phía nhận quyết định:
 *    - nội dung tin nhắn (BeerPOS KHÔNG gửi text tự do);
 *    - nhóm đích (qua `catalogId`, không phải native id);
 *    - chặn gửi trùng (qua `testId`).
 *
 * ⚠️ `outcome = 'accepted'` là "provider đã nhận tin" — KHÔNG phải "đã tới
 *    nhóm". Response nói rõ điều đó.
 */
router.post('/test-send', requireAuth, requireAdmin, async (req, res) => {
  try {
    const nativeGroupId = String(req.body?.nativeGroupId || req.body?.groupId || '').trim();
    if (!nativeGroupId) {
      return res.status(400).json({
        success: false,
        error: 'Thiếu nativeGroupId (Group ID của nhóm Zalo)',
        code: 'INVALID_GROUP_ID',
      });
    }

    /**
     * Phía nhận nhận `catalogId` (UUID), không phải native group id. Tra
     * cứu ở đây bằng credential catalog (chỉ đọc).
     */
    const found = await CatalogClient.findGroupByNativeId(nativeGroupId);
    if (!found.ok) {
      return res.status(errorStatus(found.code)).json({
        success: false,
        error: found.error,
        code: found.code,
        networkError: found.networkError,
        timeout: found.timeout,
      });
    }

    if (!found.group) {
      return res.status(404).json({
        success: false,
        error: `Nhóm Zalo "${nativeGroupId}" không có trong catalog BeerZaloHub`,
        code: 'CONVERSATION_NOT_FOUND',
      });
    }

    /**
     * `testId` tu cho nguoi - de phia nhan tu choi giu lai. Moi lan bam la
     * mot lan moi, nen ma luon khac.
     */
    const testId =
      String(req.body?.testId || '').trim() ||
      `beerpos-test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    const result = await TestSendClient.sendTestMessage({
      conversationId: found.group.catalogId,
      testId,
      confirmed: true,
    });

    if (!result.ok) {
      /**
       * Timeout = KHÔNG xác định được tin đã gửi hay chưa. KHÔNG cho gửi
       * lại tự động - nguy cơ gửi trùng.
       */
      if (result.timeout) {
        return res.status(504).json({
          success: false,
          error: result.error,
          code: result.code,
          data: { outcome: 'unknown', willNotRetry: true },
        });
      }

      return res.status(errorStatus(result.code)).json({
        success: false,
        error: result.error,
        code: result.code,
      });
    }

    const data = result.data || {};

    res.json({
      success: true,
      data: {
        outcome: data.outcome || 'accepted',
        testId: data.testId || testId,
        conversationId: data.conversationId || found.group.catalogId,
        providerMessageId: data.providerMessageId || null,
        /**
         * KHÔNG bao gi bao "delivered" - phia nhan cung khong bao gi vay.
         */
        delivered: false,
        message:
          data.message ||
          'Provider đã nhận tin nhắn. Điều này KHÔNG chứng minh tin đã tới nhóm Zalo.',
      },
    });
  } catch (e) {
    logger.error('[PHASE2K_API] test-send error', { error: e.message });
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;