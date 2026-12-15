/**
 * CustomerGroupCatalogService - dieu phoi lien ket khach hang <-> nhom Zalo
 * -----------------------------------------------------------------------------
 * MUC TIEU:
 *  Dam bao hai he thong (BeerPOS va BeerZaloHub) LUON nhat quan ve lien
 *  ket cua mot khach hang, va theo DUNG thu tu da duyet (C2.8).
 *
 * * MO HIN: BeerPOS la MIRROR, BeerZaloHub la NGUON SU THAT.
 *   - `debt_customer_groups` (BeerPOS) giu lai ban sao de tuong thich va
 *     du phong.
 *   - `customer_mappings` (BeerZaloHub) la noi mapping co hieu luc.
 *   - `mapping_id` (cot them bang migration 075) la KHOA doi chieu giua hai
 *     ben. Khong co no, BeerPOS chi co `group_id` - va `group_id` KHONG phai
 *     dinh danh mapping (mot nhom co the phuc vu nhieu khach, C2.9).
 *
 * * THU TU LINK (C2.8) - BAT BI BAT DIS:
 *   1. BeerPOS tao dong mirror voi `status='inactive'` va `mapping_id=NULL`.
 *      => Mapping o BeerPOS CHUA duoc phep gui tin.
 *   2. BeerZaloHub tao mapping (`POST /api/v1/mappings`).
 *   3. BeerPOS luu `mapping_id` va chuyen `status='active'`.
 *   => Chi khi buoc 3 xong, mapping moi "san sang gui".
 *
 *   Vi sao thu tu nay? Neu tao mapping o BeerZaloHub truoc, roi BeerPOS
 *   that bai, thi BeerZaloHub co mapping khong ai giu - khach hang do se
 *   khong bao gio duoc thong bao, va khong ai biet mapping do ton tai.
 *
 * * THU TU UNLINK (C2.8):
 *   1. BeerZaloHub disable DUNG `mapping_id` (`POST /api/v1/mappings/:id/disable`).
 *   2. BeerPOS soft-unlink cuc bo (`status='inactive'`, KHONG xoa dong).
 *
 *   Neu BeerZaloHub loi hoac timeout -> ABORT. Dong mirror giu nguyen
 *   `status='active'` va `mapping_id`. Ly do: neu ta unlink local truoc, mot
 *   retry sau se khong con mapping_id de disable - va mapping o BeerZaloHub
 *   se bi "treo" khong bao gio duoc tat. Giu nguyen mapping_id la de retry
 *   duoc an toan.
 *
 * * TIMEOUT / RETRY:
 *   - Link lai CUNG (customer, conversation) khi da co mapping -> idempotent,
 *     KHONG tao mapping trung.
 *   - Link lai voi conversation KHAC -> bi tu choi, vi BeerZaloHub cung se
 *     tu choi (CUSTOMER_ALREADY_MAPPED) va mot mapping trung la rui ro.
 *   - Unlink: disable theo `mapping_id` DUY NHAT. Neu `mapping_id` bi dung
 *     cho nhieu dong (du lieu hong) -> tu choi, vi khong biet disable mapping
 *     nao la dung.
 *
 * * CANH BAO TON TAI (C2.9):
 *   1 nhom Zalo co the phuc vu NHIEU khach hang o BeerZaloHub. BeerPOS van
 *   giu rang buoc 1 khach = 1 nhom nhu hien tai. Nhung khi thao tac tren
 *   BeerZaloHub, service nay KHONG BAO GIO sua hoac disable mapping thuoc
 *   khach hang khac.
 *
 * * NGUYEN TAC BAT DI BAT DIS:
 *   1. KHONG BAO GIO xoa vat ly dong mirror - chi doi `status`.
 *   2. KHONG BAO GIO gui `groupId` len BeerZaloHub khi tao mapping.
 *   3. KHONG BAO GIO tu "chon mapping khac" khi mapping hien hanh khong dung.
 *   4. MOI thay doi deu ghi audit log, ke ca ca thay doi that bai.
 */

const db = require('../../../database');
const logger = require('../../utils/logger');
const DebtAuditService = require('../debt/DebtAuditService');
const { PLATFORMS, GROUP_STATUS, AUDIT_ACTIONS } = require('../debt/constants');

// ── Ma loi ────────────────────────────────────────────────────────────────────

/**
 * Ma loi cua service.
 *
 * `MAPPING_ALREADY_EXISTS`, `CUSTOMER_ALREADY_MAPPED`,
 * `MAPPING_CUSTOMER_MISMATCH` va `MAPPING_NOT_FOUND` la ma do phia nhan
 * BeerZaloHub gui len - chung duoc giu nguyen de UI phan biet duoc.
 */
const ERROR_CODES = Object.freeze({
  INVALID_CUSTOMER_ID: 'INVALID_CUSTOMER_ID',
  CUSTOMER_NOT_FOUND: 'CUSTOMER_NOT_FOUND',
  EMPTY_GROUP_ID: 'EMPTY_GROUP_ID',
  GROUP_ID_TAKEN: 'GROUP_ID_TAKEN',
  CUSTOMER_ALREADY_HAS_GROUP: 'CUSTOMER_ALREADY_HAS_GROUP',
  MAPPING_ID_SHARED: 'MAPPING_ID_SHARED',
  MAPPING_NOT_FOUND: 'MAPPING_NOT_FOUND',
  LINK_FAILED: 'LINK_FAILED',
  UNLINK_FAILED: 'UNLINK_FAILED'
});

/**
 * Chuoi rong -> null.
 */
function trimmedOrNull(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  return s === '' ? null : s;
}

/**
 * Doi customer id thanh so nguyen.
 */
function toCustomerId(value) {
  const n = parseInt(value, 10);
  return Number.isNaN(n) || n <= 0 ? null : n;
}

/**
 * CustomerGroupCatalogService.
 */
class CustomerGroupCatalogService {
  /**
   * @param {object} [params]
   * @param {object} [params.client] the BeerZaloHub mapping client
   * @param {string} [params.actorId] who is performing the change
   * @param {string} [params.platform] the platform of the mirror rows
   */
  constructor({
    client = null,
    catalog = null,
    actorId = null,
    platform = PLATFORMS.ZALO_PERSONAL
  } = {}) {
    this.client = client;
    this.catalog = catalog;
    this.actorId = actorId;
    this.platform = platform;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Khach hang co ton tai khong.
   */
  customerExists(customerId) {
    try {
      const row = db
        .prepare('SELECT id, name FROM customers WHERE id = ?')
        .get(customerId);
      return row || null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Dong mirror dang co hieu luc cua khach hang.
   *
   * Khach co the con mot dong da gỡ từ lúc dùng mã nhóm cũ. Lấy dòng đó
   * trước sẽ báo "chưa đồng bộ" dù dòng active phía sau đã có mapping_id.
   * Ưu tiên dòng active, rồi dòng đã có mapping_id, rồi dòng mới nhất.
   *
   * @param {number} customerId
   * @returns {object|null}
   */
  findMirror(customerId) {
    try {
      return (
        db
          .prepare(
            `SELECT id, customer_id AS customerId, platform, group_id AS groupId,
              group_name AS groupName, status, mapping_id AS mappingId,
              created_at AS createdAt, updated_at AS updatedAt
             FROM debt_customer_groups
             WHERE customer_id = ? AND platform = ?
             ORDER BY
               CASE WHEN status = 'active' THEN 0 ELSE 1 END,
               CASE WHEN mapping_id IS NOT NULL AND mapping_id != '' THEN 0 ELSE 1 END,
               id DESC
             LIMIT 1`
          )
          .get(customerId, this.platform) || null
      );
    } catch (_) {
      return null;
    }
  }

  /**
   * Tat ca dong mirror cua khach hang.
   */
  findMirrors(customerId) {
    try {
      return db
        .prepare(
          `SELECT id, customer_id AS customerId, group_id AS groupId, group_name AS groupName,
            status, mapping_id AS mappingId
           FROM debt_customer_groups
           WHERE customer_id = ? AND platform = ?
           ORDER BY id ASC`
        )
        .all(customerId, this.platform);
    } catch (_) {
      return [];
    }
  }

  /**
   * Dong mirror nao dang GIU mapping_id nay.
   *
   * @param {string} mappingId
   * @returns {object[]}
   */
  findMirrorsByMappingId(mappingId) {
    try {
      return db
        .prepare(
          `SELECT id, customer_id AS customerId, group_id AS groupId, status, mapping_id AS mappingId
           FROM debt_customer_groups
           WHERE platform = ? AND mapping_id = ?`
        )
        .all(this.platform, mappingId);
    } catch (_) {
      return [];
    }
  }

  /**
   * Ghi audit log. FAIL-OPEN: loi ghi log khong lam hong thao tac chinh.
   */
  audit(action, customerId, before, after) {
    try {
      DebtAuditService.record({
        transactionId: null,
        action,
        actorId: this.actorId,
        beforeData: before,
        afterData: after
      });
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Ghi audit log that bai', {
        action,
        customerId,
        error: e.message
      });
    }
  }

  /**
   * Ket qua that bai chung.
   */
  fail(code, error, extra = {}) {
    return { success: false, code, error, ...extra };
  }

  // ── Trang thai ─────────────────────────────────────────────────────────────

  /**
   * Trang thai lien ket cua mot khach hang.
   *
   * `maySend` la co TRUE chi khi:
   *   - dong mirror ACTIVE, va
   *   - `mapping_id` da duoc luu (nghia la BeerZaloHub da tao mapping thanh
   *     cong).
   *
   * Mot dong mirror `status='inactive'` - du la do mot lan link that bai - KHONG
   * duoc coi la san sang gui. Day la hien thuc cua C2.8 o phia BeerPOS.
   *
   * @param {number} customerId
   * @returns {{exists:boolean, synced:boolean, maySend:boolean, mappingId:string|null,
   *            groupId:string|null, groupName:string|null, status:string|null}}
   */
  getLinkState(customerId) {
    const custId = toCustomerId(customerId);
    const empty = {
      exists: false,
      synced: false,
      maySend: false,
      mappingId: null,
      groupId: null,
      groupName: null,
      status: null
    };
    if (!custId) return empty;

    const row = this.findMirror(custId);
    if (!row) return empty;

    const mappingId = trimmedOrNull(row.mappingId);
    const active = row.status === GROUP_STATUS.ACTIVE;

    return {
      exists: true,
      synced: mappingId !== null,
      maySend: active && mappingId !== null,
      mappingId,
      groupId: row.groupId,
      groupName: row.groupName,
      status: row.status
    };
  }

  /**
   * Client mapping có đọc được mapping hiện hành không.
   *
   * Fake client trong test không có `getConfig` — coi là sẵn sàng khi đã
   * có `getCurrentMapping`. Client thật chỉ gọi khi secret đã cấu hình.
   */
  canReadRemoteMapping() {
    if (!this.client || typeof this.client.getCurrentMapping !== 'function') return false;
    if (typeof this.client.getConfig === 'function' && !this.client.getConfig().configured) {
      return false;
    }
    return true;
  }

  /**
   * Catalog có tra được nhóm theo mã Zalo không.
   */
  canReadCatalog() {
    if (!this.catalog || typeof this.catalog.findGroupByNativeId !== 'function') return false;
    if (typeof this.catalog.getConfig === 'function' && !this.catalog.getConfig().configured) {
      return false;
    }
    return true;
  }

  /**
   * Gắn lại `mapping_id` từ BeerZaloHub khi mirror còn nhóm nhưng mất id.
   *
   * Chỉ ghi khi nhóm Zalo trên hub TRÙNG group_id cục bộ. Nhóm khác là lệch
   * dữ liệu — không gắn id của nhóm khác vào dòng này.
   *
   * @param {number} customerId
   */
  async reconcileLink(customerId) {
    const local = this.getLinkState(customerId);
    const base = {
      ...local,
      hubChecked: false,
      repaired: false,
      hubSendable: local.mappingId ? local.maySend : null,
      drift: false
    };
    if (!local.exists || local.mappingId || !this.canReadRemoteMapping()) return base;

    let remote;
    try {
      remote = await this.client.getCurrentMapping(customerId);
    } catch (e) {
      logger.warn('[CATALOG_SERVICE] Khong doc duoc mapping hien hanh', { error: e.message });
      return { ...base, hubError: 'UNAVAILABLE' };
    }

    if (!remote || remote.ok !== true) {
      return { ...base, hubError: (remote && remote.code) || 'UNAVAILABLE' };
    }

    const data = remote.data || {};
    const mappingId = trimmedOrNull(data.mappingId);
    const nativeGroupId = trimmedOrNull(data.nativeGroupId);
    const hubSendable = data.sendable === true;
    const checked = {
      ...base,
      hubChecked: true,
      hubSendable,
      hubMappingId: mappingId,
      hubGroupId: nativeGroupId,
      drift: !!(
        mappingId &&
        nativeGroupId &&
        local.groupId &&
        nativeGroupId !== String(local.groupId)
      )
    };

    if (!mappingId) {
      if (local.status === GROUP_STATUS.ACTIVE && local.groupId) {
        return this.ensureMappingFromCatalog(customerId, local, checked);
      }
      return checked;
    }
    if (data.status !== 'active' || !nativeGroupId) return checked;
    if (!local.groupId || nativeGroupId !== String(local.groupId)) return checked;

    const mirror = this.findMirror(customerId);
    if (!mirror) return checked;

    try {
      const info = db
        .prepare(
          `UPDATE debt_customer_groups
              SET mapping_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND (mapping_id IS NULL OR mapping_id = '')`
        )
        .run(mappingId, mirror.id);
      if (info.changes === 0) return checked;
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Khong gan lai duoc mapping_id', { error: e.message });
      return { ...checked, hubError: 'REPAIR_FAILED' };
    }

    this.audit(
      AUDIT_ACTIONS.GROUP_LINK,
      customerId,
      { status: mirror.status, mappingId: null, groupId: mirror.groupId },
      { status: mirror.status, mappingId, groupId: mirror.groupId, stage: 'mapping_id_repaired' }
    );

    const repaired = this.getLinkState(customerId);
    return {
      ...repaired,
      hubChecked: true,
      repaired: true,
      hubSendable: true,
      hubMappingId: mappingId,
      hubGroupId: nativeGroupId,
      drift: false
    };
  }

  /**
   * Hub chưa có mapping, nhưng sổ công nợ đang gắn một nhóm và catalog
   * có đúng nhóm đó đang dùng được. Tạo mapping rồi ghi `mapping_id`.
   *
   * Không đổi `status`. Tạo mapping thất bại thì dòng local giữ nguyên,
   * để lần mở trang sau thử lại. Không gắn nhóm khác, và không gắn nhóm
   * đã ngừng hoạt động.
   *
   * @param {number} customerId
   * @param {object} local
   * @param {object} checked
   */
  async ensureMappingFromCatalog(customerId, local, checked) {
    if (!this.canReadCatalog() || !this.client || typeof this.client.createMapping !== 'function') {
      return checked;
    }

    let found;
    try {
      found = await this.catalog.findGroupByNativeId(local.groupId);
    } catch (e) {
      logger.warn('[CATALOG_SERVICE] Khong tra cuu duoc nhom trong catalog', { error: e.message });
      return { ...checked, hubError: 'UNAVAILABLE' };
    }

    if (!found || found.ok !== true) {
      return { ...checked, hubError: (found && found.code) || 'UNAVAILABLE' };
    }

    const group = found.group;
    const nativeGroupId = group && trimmedOrNull(group.nativeGroupId);
    const conversationId = group && trimmedOrNull(group.catalogId);
    if (!group || nativeGroupId !== String(local.groupId) || group.isActive !== true || !conversationId) {
      return checked;
    }

    const customer = this.customerExists(customerId);
    let remote;
    try {
      remote = await this.client.createMapping({
        customerId: String(customerId),
        customerName: (customer && customer.name) || null,
        conversationId
      });
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Khong tao duoc mapping cho lien ket cu', { error: e.message });
      return { ...checked, hubError: 'LINK_FAILED' };
    }

    if (!remote || remote.ok !== true) {
      return { ...checked, hubError: (remote && remote.code) || 'LINK_FAILED' };
    }

    const mappingId = trimmedOrNull(remote.data && (remote.data.id || remote.data.mappingId));
    if (!mappingId) return { ...checked, hubError: 'LINK_FAILED' };

    const mirror = this.findMirror(customerId);
    if (!mirror) return { ...checked, hubMappingId: mappingId, hubError: 'REPAIR_FAILED' };

    try {
      const info = db
        .prepare(
          `UPDATE debt_customer_groups
              SET mapping_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND status = 'active'
              AND group_id = ?
              AND (mapping_id IS NULL OR mapping_id = '')`
        )
        .run(mappingId, mirror.id, local.groupId);
      if (info.changes === 0) {
        return { ...checked, hubMappingId: mappingId, hubError: 'REPAIR_FAILED' };
      }
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Khong luu duoc mapping vua tao', { error: e.message });
      return { ...checked, hubMappingId: mappingId, hubError: 'REPAIR_FAILED' };
    }

    this.audit(
      AUDIT_ACTIONS.GROUP_LINK,
      customerId,
      { status: mirror.status, mappingId: null, groupId: mirror.groupId },
      {
        status: mirror.status,
        mappingId,
        groupId: mirror.groupId,
        conversationId,
        stage: 'mapping_created_from_catalog'
      }
    );

    const repaired = this.getLinkState(customerId);
    return {
      ...repaired,
      hubChecked: true,
      repaired: true,
      hubSendable: true,
      hubMappingId: mappingId,
      hubGroupId: nativeGroupId,
      drift: false
    };
  }

  /**
   * Khi mirror không có mapping_id, hỏi hub xem khách này đang có mapping
   * nào đang gửi tin. Có thì lưu id đó để disable đúng dòng.
   *
   * @param {object} existing
   * @returns {Promise<{mappingId:string|null, unreachable?:boolean, skipped?:boolean}>}
   */
  async adoptRemoteMapping(existing) {
    const owned = trimmedOrNull(existing.mappingId);
    if (owned) return { mappingId: owned };
    if (!this.canReadRemoteMapping()) return { mappingId: null, skipped: true };

    let remote;
    try {
      remote = await this.client.getCurrentMapping(existing.customerId);
    } catch (e) {
      return { mappingId: null, unreachable: true, error: e.message };
    }
    if (!remote || remote.ok !== true) {
      return {
        mappingId: null,
        unreachable: true,
        error: (remote && remote.error) || 'Khong doc duoc mapping hien hanh'
      };
    }

    const data = remote.data || {};
    const mappingId = trimmedOrNull(data.mappingId);
    if (!mappingId || data.hasCurrentMapping === false) return { mappingId: null };

    try {
      db.prepare(
        `UPDATE debt_customer_groups
            SET mapping_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND (mapping_id IS NULL OR mapping_id = '')`
      ).run(mappingId, existing.id);
    } catch (e) {
      return { mappingId: null, unreachable: true, error: e.message };
    }

    return { mappingId, adopted: true };
  }

  // ── LINK ───────────────────────────────────────────────────────────────────

  /**
   * Lien ket mot khach hang voi mot nhom Zalo.
   *
   * @param {object} params
   * @param {number} params.customerId
   * @param {string} params.groupId the native Zalo group id (mirror only)
   * @param {string} [params.groupName]
   * @param {string} params.conversationId the BeerZaloHub `catalogId`
   * @returns {Promise<{success:boolean, code?:string, error?:string, data?:object}>}
   */
  async link(params = {}) {
    const customerId = toCustomerId(params.customerId);
    if (!customerId) {
      return this.fail(ERROR_CODES.INVALID_CUSTOMER_ID, 'customerId khong hop le');
    }

    const customer = this.customerExists(customerId);
    if (!customer) {
      return this.fail(ERROR_CODES.CUSTOMER_NOT_FOUND, 'Khong tim thay khach hang');
    }

    const groupId = trimmedOrNull(params.groupId);
    if (!groupId) {
      return this.fail(ERROR_CODES.EMPTY_GROUP_ID, 'Group ID khong duoc de trong');
    }

    const conversationId = trimmedOrNull(params.conversationId);
    if (!conversationId) {
      return this.fail(ERROR_CODES.LINK_FAILED, 'Thieu conversationId cua nhom trong catalog');
    }

    /**
     * BUOC 0: KIEM TRA IDEMPOTENCY TRUOC KHI LAM GI.
     *
     * Neu khach da co mot mirror ACTIVE voi mapping_id, thi lien ket da
     * xong. Khong goi lai BeerZaloHub - goi lai se tao mapping trung hoac
     * that bai bang `CUSTOMER_ALREADY_MAPPED`.
     */
    const existing = this.findMirror(customerId);
    if (existing && existing.status === GROUP_STATUS.ACTIVE && trimmedOrNull(existing.mappingId)) {
      if (String(existing.groupId) === groupId) {
        return {
          success: true,
          alreadyLinked: true,
          data: {
            rowId: existing.id,
            mappingId: existing.mappingId,
            groupId: existing.groupId,
            groupName: existing.groupName
          }
        };
      }

      /**
       * Khach da co 1 nhom khac. Quy tac 1 khach = 1 nhom: phai go lien ket
       * cu truoc. KHONG tu sua mapping cua phia nhann.
       */
      return this.fail(
        ERROR_CODES.CUSTOMER_ALREADY_HAS_GROUP,
        'Khach hang dang duoc lien ket voi 1 nhom Zalo khac. Hay go lien ket cu truoc.',
        { data: { existing } }
      );
    }

    /**
     * BUOC 0b: KHONG DEO MOT NHOM DA THUOC KHACH KHAC.
     *
     * `idx_debt_groups_platform_gid` la UNIQUE, nen day la lop bao ve thu hai
     * sau lop rang buoc cua DB - lop nay tra ve MOT MA LOI DE UI HIEU,
     * thay vi mot loi 500 tu DB.
     */
    const owner = db
      .prepare(
        `SELECT customer_id AS customerId FROM debt_customer_groups
         WHERE platform = ? AND group_id = ? LIMIT 1`
      )
      .get(this.platform, groupId);

    if (owner && owner.customerId !== customerId) {
      return this.fail(
        ERROR_CODES.GROUP_ID_TAKEN,
        'Group ID nay da duoc lien ket cho khach hang khac',
        { data: { conflictCustomerId: owner.customerId } }
      );
    }

    /**
     * BUOC 1: TAO DONG MIRROR - `status='inactive'`, `mapping_id=NULL`.
     *
     * `inactive` la trang thai "CHUA DONG BO". Mapping o BeerPOS chua duoc
     * phep gui tin cho den khi buoc 3 chay xong.
     */
    let mirror;
    try {
      const write = db.transaction(() => {
        if (existing) {
          db.prepare(
            `UPDATE debt_customer_groups
                SET group_id = ?, group_name = ?, status = ?, mapping_id = NULL,
                    updated_at = CURRENT_TIMESTAMP
              WHERE id = ?`
          ).run(
            groupId,
            trimmedOrNull(params.groupName),
            GROUP_STATUS.INACTIVE,
            existing.id
          );
          return existing.id;
        }

        const info = db
          .prepare(
            `INSERT INTO debt_customer_groups
               (customer_id, platform, group_id, group_name, status, mapping_id)
             VALUES (?, ?, ?, ?, ?, NULL)`
          )
          .run(
            customerId,
            this.platform,
            groupId,
            trimmedOrNull(params.groupName),
            GROUP_STATUS.INACTIVE
          );
        return info.lastInsertRowid;
      });
      mirror = { id: write() };
    } catch (e) {
      if (/UNIQUE constraint/i.test(e.message)) {
        return this.fail(
          ERROR_CODES.GROUP_ID_TAKEN,
          'Vi pham rang buoc 1 khach <-> 1 nhom Zalo (group id hoac khach da bi trung)'
        );
      }
      logger.error('[CATALOG_SERVICE] Khong tao duoc dong mirror', { error: e.message });
      return this.fail(ERROR_CODES.LINK_FAILED, e.message);
    }

    this.audit(
      AUDIT_ACTIONS.GROUP_LINK,
      customerId,
      existing ? { status: existing.status, mappingId: existing.mappingId } : null,
      {
        status: GROUP_STATUS.INACTIVE,
        mappingId: null,
        groupId,
        conversationId,
        stage: 'mirror_created'
      }
    );

    /**
     * BUOC 2: TAO MAPPING O BEERZALOHUB.
     */
    if (!this.client) {
      return this.fail(
        ERROR_CODES.LINK_FAILED,
        'Chua cau hinh client mapping BeerZaloHub',
        { data: { rowId: mirror.id } }
      );
    }

    let remote;
    try {
      remote = await this.client.createMapping({
        customerId: String(customerId),
        customerName: trimmedOrNull(params.customerName) || customer.name || null,
        conversationId
      });
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Loi khi goi tao mapping', { error: e.message });
      return this.fail(ERROR_CODES.LINK_FAILED, e.message, { data: { rowId: mirror.id } });
    }

    if (!remote || remote.ok !== true) {
      const code = (remote && remote.code) || ERROR_CODES.LINK_FAILED;
      const message = (remote && remote.error) || 'Khong tao duoc mapping o BeerZaloHub';

      /**
       * Mirror van con la, `status='inactive'`, `mapping_id=NULL`. Nghĩa la:
       * BeerPOS BIET no chua dong bo, va KHONG gui tin cho khach do.
       */
      this.audit(
        AUDIT_ACTIONS.GROUP_LINK,
        customerId,
        { status: GROUP_STATUS.INACTIVE, mappingId: null },
        { stage: 'remote_failed', code, error: message, groupId }
      );

      logger.warn('[CATALOG_SERVICE] Tao mapping that bai - mirror giu inactive', {
        customerId,
        code
      });

      return this.fail(code, message, { data: { rowId: mirror.id } });
    }

    /**
     * BUOC 3: LUU `mapping_id` VA BAT TRANG THAI ACTIVE.
     *
     * Chi bay gio mapping moi "san sang gui".
     */
    const mappingId = trimmedOrNull(remote.data && (remote.data.id || remote.data.mappingId));
    if (!mappingId) {
      /**
       * BeerZaloHub noi thanh cong nhung KHONG tra ve id. Khong the lam
       * mapping active: khong co id thi khong bao gio disable duoc, va khong
       * the chung minh mapping da duoc tao.
       */
      logger.error('[CATALOG_SERVICE] BeerZaloHub khong tra ve mapping id');
      this.audit(
        AUDIT_ACTIONS.GROUP_LINK,
        customerId,
        { status: GROUP_STATUS.INACTIVE, mappingId: null },
        { stage: 'remote_failed', error: 'BeerZaloHub khong tra ve mapping id', groupId }
      );
      return this.fail(
        ERROR_CODES.LINK_FAILED,
        'BeerZaloHub khong tra ve mapping id',
        { data: { rowId: mirror.id } }
      );
    }

    try {
      db.prepare(
        `UPDATE debt_customer_groups
            SET mapping_id = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(mappingId, GROUP_STATUS.ACTIVE, mirror.id);
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Khong luu duoc mapping_id', { error: e.message });
      return this.fail(ERROR_CODES.LINK_FAILED, e.message, { data: { rowId: mirror.id } });
    }

    this.audit(
      AUDIT_ACTIONS.GROUP_LINK,
      customerId,
      { status: GROUP_STATUS.INACTIVE, mappingId: null },
      { status: GROUP_STATUS.ACTIVE, mappingId, groupId, conversationId, stage: 'linked' }
    );

    return {
      success: true,
      data: {
        rowId: mirror.id,
        mappingId,
        groupId,
        groupName: trimmedOrNull(params.groupName),
        conversationId,
        customerId
      }
    };
  }

  // ── UNLINK ─────────────────────────────────────────────────────────────────

  /**
   * Go lien ket cua mot khach hang.
   *
   * @param {object} params
   * @param {number} params.customerId
   * @param {string} [params.reason]
   * @returns {Promise<{success:boolean, code?:string, error?:string, data?:object}>}
   */
  async unlink(params = {}) {
    const customerId = toCustomerId(params.customerId);
    if (!customerId) {
      return this.fail(ERROR_CODES.INVALID_CUSTOMER_ID, 'customerId khong hop le');
    }

    const existing = this.findMirror(customerId);
    if (!existing) {
      return this.fail(ERROR_CODES.MAPPING_NOT_FOUND, 'Khong tim thay lien ket');
    }

    const adopted = await this.adoptRemoteMapping(existing);
    if (adopted.unreachable) {
      return this.fail(
        ERROR_CODES.UNLINK_FAILED,
        adopted.error || 'Khong xac nhan duoc mapping dang gui tin tren BeerZaloHub — chua go lien ket',
        { data: { rowId: existing.id } }
      );
    }
    const mappingId = trimmedOrNull(adopted.mappingId);

    /**
     * DONG COLD: `mapping_id` NULL.
     *
     * Dong nay chua bao gio duoc dong bo voi BeerZaloHub, nen KHONG co
     * mapping nao de disable. Chi unlink cuc bo + audit log canh bao.
     */
    if (!mappingId) {
      try {
        db.prepare(
          `UPDATE debt_customer_groups
              SET status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?`
        ).run(GROUP_STATUS.INACTIVE, existing.id);
      } catch (e) {
        logger.error('[CATALOG_SERVICE] Khong unlink duoc cuc bo', { error: e.message });
        return this.fail(ERROR_CODES.UNLINK_FAILED, e.message);
      }

      this.audit(
        AUDIT_ACTIONS.GROUP_UNLINK,
        customerId,
        { status: existing.status, mappingId: null },
        {
          status: GROUP_STATUS.INACTIVE,
          localOnly: true,
          reason: params.reason ?? null,
          note: 'Dong mirror chua tung duoc dong bo voi BeerZaloHub'
        }
      );

      return {
        success: true,
        localOnly: true,
        data: { rowId: existing.id, mappingId: null, groupId: existing.groupId }
      };
    }

    /**
     * `mapping_id` BI DUNG CHO NHIEU DONG.
     *
     * Do lieu hong. Khong biet disable mapping nao moi la dung - va disable
     * nham se tat lien ket cua mot khach hang KHAC (C2.9).
     */
    const holders = this.findMirrorsByMappingId(mappingId);
    if (holders.length > 1) {
      const ownerIds = holders.map((h) => h.customerId);
      logger.error('[CATALOG_SERVICE] mapping_id bi dung cho nhieu dong - tu choi unlink', {
        mappingId,
        ownerIds
      });

      this.audit(
        AUDIT_ACTIONS.GROUP_UNLINK,
        customerId,
        { status: existing.status, mappingId },
        { stage: 'refused', code: ERROR_CODES.MAPPING_ID_SHARED, mappingId }
      );

      return this.fail(
        ERROR_CODES.MAPPING_ID_SHARED,
        'mapping_id dang duoc dung cho nhieu khach hang - khong the go lien ket an toan',
        { data: { mappingId, ownerIds } }
      );
    }

    /**
     * BUOC 1: DISABLE O BEERZALOHUB - THEO `mapping_id`.
     */
    if (!this.client) {
      return this.fail(
        ERROR_CODES.UNLINK_FAILED,
        'Chua cau hinh client mapping BeerZaloHub',
        { data: { rowId: existing.id } }
      );
    }

    let remote;
    try {
      remote = await this.client.disableMapping(mappingId, {
        customerId: String(customerId),
        reason: params.reason ?? null
      });
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Loi khi goi disable mapping', { error: e.message });
      return this.fail(ERROR_CODES.UNLINK_FAILED, e.message, { data: { rowId: existing.id } });
    }

    /**
     * 404 = mapping da khong ton tai o phia nhann.
     *
     * Muc tieu cua thao tac unlink la "mapping khong con hieu luc". Neu phia
     * nhan noi khong con mapping thi muc tieu DA dat - ta unlink cuc bo.
     */
    const notFound = remote && remote.status === 404;
    const mismatch = remote && remote.code === 'MAPPING_CUSTOMER_MISMATCH';

    if (!remote || (remote.ok !== true && !notFound)) {
      const code = (remote && remote.code) || ERROR_CODES.UNLINK_FAILED;
      const message = (remote && remote.error) || 'Khong disable duoc mapping o BeerZaloHub';

      /**
       * ABORT. Dong mirror giu nguyen `status='active'` va `mapping_id`.
       *
       * Ly do: neu ta unlink cuc bo truoc, mot retry sau se khong con
       * mapping_id de disable, va mapping o BeerZaloHub se bi "treo".
       */
      this.audit(
        AUDIT_ACTIONS.GROUP_UNLINK_FAILED,
        customerId,
        { status: existing.status, mappingId },
        { stage: 'remote_failed', code, error: message, reason: params.reason ?? null }
      );

      logger.warn('[CATALOG_SERVICE] Disable mapping that bai - GIU mapping cuc bo', {
        customerId,
        mappingId,
        code
      });

      return this.fail(code, message, { data: { rowId: existing.id, mappingId } });
    }

    if (mismatch) {
      /**
       * Mapping thuoc khach hang KHAC. Khong disable, khong unlink. (C2.9)
       */
      this.audit(
        AUDIT_ACTIONS.GROUP_UNLINK,
        customerId,
        { status: existing.status, mappingId },
        { stage: 'refused', code: 'MAPPING_CUSTOMER_MISMATCH', mappingId }
      );
      return this.fail(
        'MAPPING_CUSTOMER_MISMATCH',
        'Mapping khong thuoc ve khach hang nay',
        { data: { rowId: existing.id, mappingId } }
      );
    }

    /**
     * BUOC 2: SOFT-UNLINK CUC BO.
     *
     * KHONG xoa vat ly - chi doi `status`, giu nguyen `mapping_id` de lich su
     * va doi chieu van dung.
     */
    try {
      db.prepare(
        `UPDATE debt_customer_groups
            SET status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(GROUP_STATUS.INACTIVE, existing.id);
    } catch (e) {
      logger.error('[CATALOG_SERVICE] Khong unlink duoc cuc bo', { error: e.message });
      return this.fail(ERROR_CODES.UNLINK_FAILED, e.message, { data: { rowId: existing.id } });
    }

    this.audit(
      AUDIT_ACTIONS.GROUP_UNLINK,
      customerId,
      { status: existing.status, mappingId },
      {
        status: GROUP_STATUS.INACTIVE,
        mappingId,
        reason: params.reason ?? null,
        stage: 'unlinked'
      }
    );

    return {
      success: true,
      data: { rowId: existing.id, mappingId, groupId: existing.groupId }
    };
  }
}

module.exports = CustomerGroupCatalogService;
module.exports.CustomerGroupCatalogService = CustomerGroupCatalogService;
module.exports.ERROR_CODES = ERROR_CODES;
module.exports.GROUP_STATUS = GROUP_STATUS;
module.exports.PLATFORMS = PLATFORMS;
