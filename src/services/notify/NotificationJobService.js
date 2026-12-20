/**
 * NotificationJobService — Hàng đợi bền vững cho thông báo công nợ
 * ─────────────────────────────────────────────────────────────────────────────
 * Mô hình: TRANSACTIONAL OUTBOX (đơn giản hoá cho SQLite, 1 tiến trình).
 *
 *   Payment Service
 *     → tạo bút toán (transaction đã commit)
 *     → enqueueNotificationJob()   [ghi 1 dòng vào debt_notification_jobs]
 *     → NotificationWorker          [lease → gửi → cập nhật trạng thái]
 *     → Provider Adapter
 *
 * Tính chất:
 *  - BỀN VỮNG: job nằm trong DB → không mất khi restart.
 *  - IDEMPOTENT: `idempotency_key` = transaction_id + event_type + group_id,
 *    UNIQUE → 1 payment chỉ tạo được 1 job cho đúng 1 nhóm.
 *  - SNAPSHOT: group_id + nội dung tin nhắn được chụp lại tại thời điểm tạo
 *    job → retry KHÔNG dựng lại nội dung từ số dư công nợ mới.
 *
 * Trạng thái job:
 *   queued     — vừa tạo, chờ worker
 *   processing — worker đã lease
 *   sent       — provider đã xác nhận tiếp nhận (accepted)
 *   retry      — lỗi tạm thời, sẽ thử lại
 *   failed     — lỗi vĩnh viễn hoặc hết số lần retry
 *   no_group   — khách chưa được liên kết Group ID hợp lệ
 *   cancelled  — bị huỷ theo thao tác quản trị
 *   unknown    — không xác định được kết quả (timeout) → KHÔNG retry mù
 */

const db = require('../../../database');
const { getSettingRaw: getSetting } = require('../../utils/settings');
const logger = require('../../utils/logger');
const { PLATFORMS } = require('../debt/constants');

// ── Hằng số ──────────────────────────────────────────────────────────────────

const JOB_STATUS = {
  QUEUED: 'queued',
  PROCESSING: 'processing',
  SENT: 'sent',
  RETRY: 'retry',
  FAILED: 'failed',
  NO_GROUP: 'no_group',
  CANCELLED: 'cancelled',
  UNKNOWN: 'unknown',
};

/** Các trạng thái KHÔNG được gửi lại tự động. */
const TERMINAL_STATUSES = [JOB_STATUS.SENT, JOB_STATUS.FAILED, JOB_STATUS.CANCELLED];

/** Event type của job. */
const JOB_EVENT_TYPES = {
  PAYMENT: 'payment',
  MANUAL_DEBT: 'manual_debt',
  /**
   * Vỏ thất lạc tại khách khi đối soát.
   *
   * ⚠️ KHÔNG phải sự kiện công nợ: job KHÔNG mang `amount`/số dư theo nghĩa
   * bút toán, mà mang số liệu vỏ ở các cột `keg_*`. Adapter BeerZaloHub dựng
   * sự kiện `KEG_LOST` từ đó.
   */
  KEG_LOST: 'keg_lost',

  /**
   * Gửi link vị trí cho khách theo yêu cầu từ trang admin.
   * KHÔNG phải sự kiện công nợ và KHÔNG có amount/số dư.
   */
  LOCATION_SHARE: 'location_share',
};

/**
 * Tên provider Gateway.
 *
 * ⚠️ Khi provider = gateway, mapping khách ↔ nhóm nằm ở Gateway
 *    (`gateway_groups`) — BeerPOS KHÔNG chặn job chỉ vì thiếu group cục bộ.
 */
const PROVIDER_GATEWAY = 'gateway';

/**
 * Tên provider BeerZaloHub (Phase 2K).
 *
 * ⚠️ Khi provider = beer_zalo_hub, mapping khách ↔ nhóm Zalo nằm ở
 *    BeerZaloHub (`customer_mappings`) — BeerPOS KHÔNG chặn job chỉ vì thiếu
 *    group cục bộ. Adapter đẩy SỰ KIỆN, không phải tin nhắn.
 */
const PROVIDER_BEER_ZALO_HUB = 'beer_zalo_hub';

/**
 * ⚠️ CHUỖI FALLBACK KHÔNG CÒN TỒN TẠI (CP11).
 *
 * `beer_zalo_hub_with_fallback` (BeerZaloHub → OmniCall) đã bị gỡ khỏi
 * runtime. Không còn nhánh dự phòng nào ở phía BeerPOS: khi connector
 * Zalo mất session, việc dự phòng là **Manual Group Relay** ở phía
 * BeerZaloHub (nhân viên chép & xác nhận), KHÔNG phải một provider khác.
 *
 * Hằng số này được giữ lại CHỈ để các job CŨ đã ghi trong DB vẫn được
 * nhận diện khi đọc lại (một job cũ có `provider =
 * 'beer_zalo_hub_with_fallback'` không được coi là job hỏng dữ liệu).
 */
const PROVIDER_FALLBACK = 'beer_zalo_hub_with_fallback';

// ── Helpers ──────────────────────────────────────────────────────────────────

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Sinh idempotency key: transaction_id + event_type + group_id.
 * - Có transaction_id → key ổn định (chống tạo job trùng khi webhook retry).
 * - Không có transaction_id → dùng khoá dự phòng theo thời điểm + khách.
 */
function buildIdempotencyKey(opts = {}) {
  const eventType = opts.eventType || JOB_EVENT_TYPES.PAYMENT;
  const groupId = opts.groupId ? String(opts.groupId).trim() : 'NO_GROUP';
  // Với sự kiện vỏ thất lạc, danh tính là kegReconciliationId (không dùng
  // transaction_id để tránh trùng ID với bảng debt_transactions).
  const entityId =
    eventType === JOB_EVENT_TYPES.KEG_LOST || eventType === JOB_EVENT_TYPES.LOCATION_SHARE
      ? (opts.kegReconciliationId ?? opts.transactionId)
      : opts.transactionId;

  const numericEntityId = Number(entityId);
  const usableEntityId =
    entityId !== null &&
    entityId !== undefined &&
    entityId !== '' &&
    (eventType === JOB_EVENT_TYPES.LOCATION_SHARE || !Number.isNaN(numericEntityId));

  // LOCATION_SHARE dùng transactionId dạng text (location_share:cust:...).
  // Dùng nguyên chuỗi làm khoá, không ép số như transaction_id của sổ công nợ.
  if (eventType === JOB_EVENT_TYPES.LOCATION_SHARE && usableEntityId) {
    return `${eventType}:tx:${String(entityId)}:grp:${groupId}`;
  }

  if (usableEntityId) {
    return `${eventType}:tx:${numericEntityId}:grp:${groupId}`;
  }
  // Không có transaction_id / kegReconciliationId → key theo thời điểm (mỗi lần gọi là 1 job riêng).
  return `${eventType}:ts:${Date.now()}:cust:${opts.customerId || 0}:grp:${groupId}`;
}

/** Đọc setting. */

// ── Truy vấn ─────────────────────────────────────────────────────────────────

/**
 * Tìm Group ID DUY NHẤT của khách (platform zalo_personal, status active).
 *
 * ⚠️ QUY TẮC NGHIỆP VỤ BẤT DI BẤT DỊCH:
 *  - 1 khách = 1 nhóm = 1 Group ID.
 *  - KHÔNG dùng `ORDER BY id DESC LIMIT 1` để "chọn nhóm mới nhất" để giải
 *    quyết dữ liệu trùng — nếu có nhiều dòng active thì đó là DỮ LIỆU LỖI và
 *    phải được báo cáo, không được âm thầm chọn 1.
 *  - Nếu không có Group ID hợp lệ → KHÔNG gửi tin.
 *
 * @returns {{groupId:string|null, groupName:string|null, rowId:number|null, ambiguous:boolean, activeCount:number}}
 */
function findCustomerGroup(customerId) {
  const custId = parseInt(customerId, 10);
  const empty = {
    groupId: null,
    groupName: null,
    rowId: null,
    ambiguous: false,
    activeCount: 0,
  };
  if (!custId || Number.isNaN(custId)) return empty;

  try {
    const rows = db
      .prepare(
        `SELECT id, group_id, group_name
           FROM debt_customer_groups
          WHERE customer_id = ? AND platform = ? AND status = 'active'
          ORDER BY id ASC`
      )
      .all(custId, PLATFORMS.ZALO_PERSONAL);

    if (!rows.length) return empty;

    // Nhiều dòng active → dữ liệu vi phạm ràng buộc 1:1 → KHÔNG gửi.
    if (rows.length > 1) {
      logger.error('[NOTIFY_JOB] Dữ liệu vi phạm 1 khách ↔ 1 nhóm — KHÔNG gửi tin', {
        customerId: custId,
        activeRows: rows.length,
        groupIds: rows.map((r) => r.group_id),
      });
      return {
        groupId: null,
        groupName: null,
        rowId: null,
        ambiguous: true,
        activeCount: rows.length,
      };
    }

    const row = rows[0];
    const gid = row.group_id ? String(row.group_id).trim() : '';
    if (!gid) return { ...empty, rowId: row.id, activeCount: 1 };

    return {
      groupId: gid,
      groupName: row.group_name ? String(row.group_name) : null,
      rowId: row.id,
      ambiguous: false,
      activeCount: 1,
    };
  } catch (e) {
    logger.error('[NOTIFY_JOB] findCustomerGroup error', { error: e.message });
    return empty;
  }
}

// ── Tạo job ──────────────────────────────────────────────────────────────────

/**
 * Tạo notification job cho 1 sự kiện thanh toán.
 *
 * @param {object} opts
 * @param {number} opts.customerId
 * @param {string} [opts.customerName]
 * @param {number|null} [opts.transactionId] - id bút toán debt_transactions
 * @param {string} [opts.eventType]
 * @param {string} [opts.content]   - nội dung tin nhắn (snapshot)
 * @param {number} [opts.amount]
 * @param {number} [opts.applied]
 * @param {number} [opts.credit]
 * @param {number} [opts.balanceBefore]
 * @param {number} [opts.balanceAfter]
 * @param {string} [opts.source]
 * @param {string} [opts.provider]   - provider sẽ dùng (snapshot)
 * @param {string} [opts.transactionType] - loại bút toán BeerPOS (Phase 2K)
 * @param {string} [opts.phase2kEventType] - loại event Phase 2K (nếu đã biết)
 * @param {string} [opts.paymentMethod] - 'sepay' | 'manual' | 'command' ...
 * @param {string} [opts.occurredAt] - thời điểm nghiệp vụ (ISO 8601)
 * @param {string} [opts.businessDate] - ngày nghiệp vụ (YYYY-MM-DD)
 * @param {string} [opts.note] - ghi chú của bút toán
 * @param {number} [opts.kegLostKegs] - số vỏ thất lạc (event KEG_LOST)
 * @param {number} [opts.kegHoldingBefore] - N: vỏ khách đang chịu trước chuyến giao
 * @param {number} [opts.kegDeliveredKegs] - G: vỏ giao thêm theo hoá đơn
 * @param {number} [opts.kegReturnedEmpty] - R: vỏ rỗng thu hồi
 * @param {number|null} [opts.kegFullInStock] - T: vỏ nguyên tồn kho khách
 * @param {number} [opts.kegDeliveryId] - phiếu giao nguồn
 * @param {number} [opts.kegReconciliationId] - bản ghi đối soát nguồn
 * @param {string} [opts.kegDriverUsername] - tài xế đã kiểm đếm
 * @returns {{success:boolean, jobId?:number, status?:string, error?:string, duplicate?:boolean, groupId?:string|null}}
 */
function enqueueJob(opts = {}) {
  const customerId = parseInt(opts.customerId, 10);
  if (!customerId || Number.isNaN(customerId)) {
    return { success: false, error: 'customerId không hợp lệ' };
  }

  const eventType = opts.eventType || JOB_EVENT_TYPES.PAYMENT;
  const group = findCustomerGroup(customerId);
  const provider = String(opts.provider || getSetting('debt_notify_provider', 'mock')).trim();

  // ── Provider GATEWAY: mapping nằm ở Gateway (`gateway_groups`) ──────────
  // Gateway tự tra Group ID từ Customer ID. BeerPOS giữ `debt_customer_groups`
  // chỉ để tương thích & dự phòng → KHÔNG chặn job khi thiếu group cục bộ.
  // Job vẫn được tạo (queued) để Gateway tra cứu & báo lại nếu chưa liên kết.
  const providerKey = provider.toLowerCase();
  const isGateway = providerKey === PROVIDER_GATEWAY;

  // ── Provider BEER_ZALO_HUB: mapping nằm ở BeerZaloHub ──────────────────
  // Adapter đẩy SỰ KIỆN công nợ; nhóm Zalo được tra ở phía nhận. Nên cũng
  // KHÔNG chặn job khi BeerPOS chưa có group cục bộ.
  const isBeerZaloHub = providerKey === PROVIDER_BEER_ZALO_HUB;

  // ── Chuỗi fallback KHÔNG còn tồn tại (CP11) ─────────────────────────────
  // Hằng số `PROVIDER_FALLBACK` chỉ còn để đọc lại job CŨ đã ghi trong DB.
  // Một job cũ KHÔNG được chặn lại (nó có thể đã gửi xong), và cũng KHÔNG
  // được gửi lại: provider chuỗi fallback không còn tồn tại.
  const isLegacyFallbackChain = providerKey === PROVIDER_FALLBACK;

  // ── Không có nhóm hợp lệ → job 'no_group' (KHÔNG gửi, KHÔNG phải lỗi) ────
  if (!group.groupId && !isGateway && !isBeerZaloHub && !isLegacyFallbackChain) {
    const reason = group.ambiguous
      ? 'Khách đang liên kết nhiều nhóm Zalo — cần sửa dữ liệu (1 khách = 1 nhóm)'
      : 'Chưa liên kết nhóm Zalo cho khách này';

    const key = buildIdempotencyKey({
      customerId,
      eventType,
      groupId: group.ambiguous ? 'AMBIGUOUS' : 'NO_GROUP',
      transactionId: opts.transactionId,
      kegReconciliationId: opts.kegReconciliationId,
    });

    const nullableMoney = (v) => (v === null || v === undefined ? null : roundMoney(v));

    try {
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO debt_notification_jobs
             (customer_id, customer_name, transaction_id, event_type,
              group_id, group_name_snapshot, content_snapshot,
              amount, applied_amount, credit_amount, balance_before, balance_after,
              provider, status, attempts, max_attempts, last_error, source, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          customerId,
          opts.customerName || null,
          opts.transactionId ?? null,
          eventType,
          null,
          null,
          opts.content || null,
          roundMoney(opts.amount),
          roundMoney(opts.applied),
          roundMoney(opts.credit),
          nullableMoney(opts.balanceBefore),
          nullableMoney(opts.balanceAfter),
          provider,
          JOB_STATUS.NO_GROUP,
          0,
          maxAttempts(),
          reason,
          opts.source || null,
          key
        );
      return {
        success: true,
        jobId: info.changes === 0 ? null : info.lastInsertRowid,
        status: JOB_STATUS.NO_GROUP,
        groupId: null,
        error: reason,
        duplicate: info.changes === 0,
      };
    } catch (e) {
      logger.error('[NOTIFY_JOB] enqueue no_group error', { error: e.message });
      return { success: false, error: e.message };
    }
  }

  // ── Có nhóm (hoặc provider=GATEWAY / BEER_ZALO_HUB) → tạo job 'queued' ───
  // Gateway & BeerZaloHub tự tra Group ID → dùng placeholder trong
  // idempotency key khi BeerPOS chưa có mapping cục bộ.
  //
  // ⚠️ Placeholder PHẢI KHÁC NHAU giữa các provider. Nếu cả hai dùng
  // 'NO_GROUP' thì một job `no_group` đã tồn tại (tạo khi provider cũ đang
  // chạy) sẽ chặn job của provider mới — và sự kiện SẼ KHÔNG BAO GIỜ được
  // đẩy đi. Đây là lý do dùng 'GATEWAY_LOOKUP' / 'BZH_LOOKUP' riêng.
  const groupKey =
    group.groupId ||
    (isGateway
      ? 'GATEWAY_LOOKUP'
      : isBeerZaloHub
        ? 'BZH_LOOKUP'
        : isLegacyFallbackChain
          ? 'FALLBACK_LOOKUP'
          : 'NO_GROUP');
  const key = buildIdempotencyKey({
    customerId,
    eventType,
    groupId: groupKey,
    transactionId: opts.transactionId,
    kegReconciliationId: opts.kegReconciliationId,
  });

  const nullableMoney = (v) => (v === null || v === undefined ? null : roundMoney(v));

  try {
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO debt_notification_jobs
           (customer_id, customer_name, transaction_id, event_type,
            group_id, group_name_snapshot, content_snapshot,
            amount, applied_amount, credit_amount, balance_before, balance_after,
            provider, status, attempts, max_attempts, source, idempotency_key,
            transaction_type, phase2k_event_type, payment_method,
            occurred_at, business_date, note,
            keg_lost_kegs, keg_holding_before, keg_delivered_kegs,
            keg_returned_empty, keg_full_in_stock, keg_delivery_id,
            keg_reconciliation_id, keg_driver_username)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        customerId,
        opts.customerName || null,
        opts.transactionId ?? null,
        eventType,
        group.groupId,
        group.groupName,
        opts.content || null,
        roundMoney(opts.amount),
        roundMoney(opts.applied),
        roundMoney(opts.credit),
        nullableMoney(opts.balanceBefore),
        nullableMoney(opts.balanceAfter),
        provider,
        JOB_STATUS.QUEUED,
        0,
        maxAttempts(),
        opts.source || null,
        key,
        // ── Dữ liệu Phase 2K (nullable, chỉ dùng khi provider =
        //    beer_zalo_hub) ─────────────────────────────────────────────────
        opts.transactionType || null,
        opts.phase2kEventType || null,
        opts.paymentMethod || null,
        opts.occurredAt || null,
        opts.businessDate || null,
        opts.note || null,
        // ── Số liệu vỏ (nullable, chỉ dùng cho event KEG_LOST) ────────────
        opts.kegLostKegs ?? null,
        opts.kegHoldingBefore ?? null,
        opts.kegDeliveredKegs ?? null,
        opts.kegReturnedEmpty ?? null,
        opts.kegFullInStock ?? null,
        opts.kegDeliveryId ?? null,
        opts.kegReconciliationId ?? null,
        opts.kegDriverUsername ?? null
      );

    // INSERT OR IGNORE → nếu key đã tồn tại thì KHÔNG có dòng mới được tạo.
    // `info.changes === 0` → job trùng → trả về job cũ (KHÔNG tạo job mới).
    if (info.changes === 0) {
      const existing = db
        .prepare('SELECT id, status FROM debt_notification_jobs WHERE idempotency_key = ?')
        .get(key);
      logger.info('[NOTIFY_JOB] Job trùng — không tạo lại', {
        key,
        jobId: existing ? existing.id : null,
        status: existing ? existing.status : null,
      });
      return {
        success: true,
        jobId: existing ? existing.id : null,
        status: existing ? existing.status : JOB_STATUS.QUEUED,
        groupId: group.groupId,
        duplicate: true,
      };
    }

    const jobId = info.lastInsertRowid;
    logger.info('[NOTIFY_JOB] Đã tạo job thông báo', {
      jobId,
      customerId,
      eventType,
      groupId: group.groupId,
      provider,
    });

    return {
      success: true,
      jobId,
      status: JOB_STATUS.QUEUED,
      groupId: group.groupId,
    };
  } catch (e) {
    logger.error('[NOTIFY_JOB] enqueue error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Ghi job thông báo BÊN TRONG một transaction đang mở (transactional outbox).
 *
 * ⚠️ Vì sao cần?
 *  Nếu bút toán thanh toán và job thông báo nằm trong CÙNG transaction thì
 *  không thể xảy ra tình huống "payment đã commit nhưng job chưa tạo" →
 *  không cần cơ chế reconciliation phức tạp.
 *
 * @param {object} opts - giống enqueueJob
 * @returns {{success:boolean, jobId?:number, status?:string, error?:string}}
 */
function insertJobInTransaction(opts = {}) {
  try {
    return enqueueJob(opts);
  } catch (e) {
    logger.error('[NOTIFY_JOB] insertJobInTransaction error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/** Số lần retry tối đa (mặc định 5). */
function maxAttempts() {
  const v = parseInt(getSetting('debt_notify_retry_max_attempts', '5'), 10);
  return Number.isFinite(v) && v > 0 ? Math.min(v, 20) : 5;
}

// ── Worker API ───────────────────────────────────────────────────────────────

/**
 * Lấy & LEASE các job đang chờ.
 *
 * Lease = đặt `status='processing'` + `locked_until` + `locked_by` trong MỘT
 * transaction → 2 worker không thể cùng xử lý 1 job.
 *
 * @param {object} opts { limit, workerId, leaseMs }
 * @returns {Array<object>} các job đã lease
 */
function leaseJobs(opts = {}) {
  const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 10, 1), 50);
  const workerId = String(opts.workerId || `worker-${process.pid}`);
  const leaseMs = Math.min(
    Math.max(parseInt(opts.leaseMs, 10) || leaseMsDefault(), 5000),
    30 * 60 * 1000
  );
  const now = new Date();
  const nowIso = now.toISOString();
  const lockedUntil = new Date(now.getTime() + leaseMs).toISOString();

  let candidates = [];
  try {
    // Job sẵn sàng:
    //  - status = 'queued' (chờ) hoặc 'retry' (đã tới giờ thử lại)
    //  - next_retry_at NULL hoặc <= now
    //  - KHÔNG bị lock còn hiệu lực
    //  - KHÁCH HÀNG vẫn còn tồn tại.
    //
    // ⚠️ Điều kiện cuối cùng rất quan trọng: khi khách bị XOÁ cứng, các job
    //    của họ vẫn nằm ở trạng thái 'queued' mãi mãi. Vì ORDER BY created_at
    //    ASC, các job mồ côi cũ nằm TRƯỚC → chúng chiếm hết LIMIT → worker
    //    KHÔNG BAO GIỜ lease được job mới → hàng đợi bị nghẽn (starvation).
    //    → Loại job mồ côi ngay tại bước quét (fail-safe, không gửi nhầm).
    candidates = db
      .prepare(
        `SELECT id FROM debt_notification_jobs
          WHERE status IN ('queued', 'retry')
            AND (next_retry_at IS NULL OR next_retry_at <= ?)
            AND (locked_until IS NULL OR locked_until <= ?)
            AND (
              customer_id IS NULL
              OR EXISTS (SELECT 1 FROM customers c WHERE c.id = debt_notification_jobs.customer_id)
            )
          ORDER BY created_at ASC, id ASC
          LIMIT ?`
      )
      .all(nowIso, nowIso, limit);
  } catch (e) {
    logger.error('[NOTIFY_JOB] leaseJobs scan error', { error: e.message });
    return [];
  }

  const leased = [];
  const leaseTx = db.transaction((ids) => {
    for (const id of ids) {
      const res = db
        .prepare(
          `UPDATE debt_notification_jobs
              SET status = 'processing',
                  locked_until = ?,
                  locked_by = ?,
                  attempts = attempts + 1,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND status IN ('queued', 'retry')
              AND (locked_until IS NULL OR locked_until <= ?)`
        )
        .run(lockedUntil, workerId, id, nowIso);
      if (res.changes === 1) {
        const job = db
          .prepare('SELECT * FROM debt_notification_jobs WHERE id = ?')
          .get(id);
        if (job) leased.push(job);
      }
    }
  });

  try {
    leaseTx(candidates.map((c) => c.id));
  } catch (e) {
    logger.error('[NOTIFY_JOB] leaseJobs error', { error: e.message });
    return [];
  }

  return leased;
}

/** Thời hạn lease mặc định (ms). */
function leaseMsDefault() {
  const v = parseInt(getSetting('debt_notify_job_lease_ms', '120000'), 10);
  return Number.isFinite(v) && v > 0 ? v : 120000;
}

/**
 * Đánh dấu job đã gửi thành công.
 */
function markSent(jobId, result = {}) {
  const id = parseInt(jobId, 10);
  if (!id) return false;
  try {
    db.prepare(
      `UPDATE debt_notification_jobs
          SET status = 'sent',
              provider_message_id = ?,
              delivery_status = ?,
              sent_at = CURRENT_TIMESTAMP,
              last_error = NULL,
              last_error_code = NULL,
              locked_until = NULL,
              locked_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    ).run(
      result.providerMessageId || null,
      result.deliveryStatus || 'accepted',
      id
    );
    return true;
  } catch (e) {
    logger.error('[NOTIFY_JOB] markSent error', { error: e.message });
    return false;
  }
}

/**
 * Đánh dấu job thất bại (retry hoặc failed).
 * @param {number} jobId
 * @param {object} result ProviderResult
 * @param {number} jobAttempts - số lần đã thử (đã tính ở lease)
 */
function markFailed(jobId, result = {}, jobAttempts = 0) {
  const id = parseInt(jobId, 10);
  if (!id) return false;

  const deliveryStatus = result.deliveryStatus || 'failed';
  const attempts = Math.max(parseInt(jobAttempts, 10) || 0, 0);
  const limit = maxAttempts();

  try {
    // Trạng thái 'unknown' → KHÔNG retry mù (nguy cơ gửi trùng).
    if (deliveryStatus === 'unknown') {
      db.prepare(
        `UPDATE debt_notification_jobs
            SET status = 'unknown',
                last_error = ?,
                last_error_code = ?,
                delivery_status = ?,
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(result.errorMessage || 'Không xác định kết quả', result.errorCode || null, deliveryStatus, id);
      return true;
    }

    const canRetry = result.retryable !== false && attempts < limit;
    if (canRetry) {
      const delay = backoffDelayMs(attempts);
      const nextRetryAt = new Date(Date.now() + delay).toISOString();
      db.prepare(
        `UPDATE debt_notification_jobs
            SET status = 'retry',
                next_retry_at = ?,
                last_error = ?,
                last_error_code = ?,
                delivery_status = ?,
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`
      ).run(
        nextRetryAt,
        result.errorMessage || 'Gửi thất bại',
        result.errorCode || null,
        deliveryStatus,
        id
      );
      logger.warn('[NOTIFY_JOB] Job sẽ thử lại', {
        jobId: id,
        attempts,
        delayMs: delay,
        error: result.errorMessage,
      });
      return true;
    }

    db.prepare(
      `UPDATE debt_notification_jobs
          SET status = 'failed',
              last_error = ?,
              last_error_code = ?,
              delivery_status = ?,
              locked_until = NULL,
              locked_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    ).run(result.errorMessage || 'Gửi thất bại', result.errorCode || null, deliveryStatus, id);
    logger.error('[NOTIFY_JOB] Job thất bại vĩnh viễn', {
      jobId: id,
      attempts,
      error: result.errorMessage,
    });
    return true;
  } catch (e) {
    logger.error('[NOTIFY_JOB] markFailed error', { error: e.message });
    return false;
  }
}

/**
 * Độ trễ retry theo exponential backoff.
 * Lần 1: 1 phút · 2: 5 phút · 3: 15 phút · 4: 60 phút · 5: 180 phút
 */
function backoffDelayMs(attempt) {
  const base = Math.max(parseInt(getSetting('debt_notify_retry_base_delay_ms', '60000'), 10) || 60000, 1000);
  // Hệ số: 1, 5, 15, 60, 180 (nhân với base/60_000 để giữ đúng ngữ nghĩa
  // khi base được cấu hình khác).
  const factors = [1, 5, 15, 60, 180];
  const idx = Math.min(Math.max(attempt - 1, 0), factors.length - 1);
  const unit = Math.min(base, 60000);
  return unit * factors[idx];
}

/**
 * Huỷ job (quản trị) — không xoá, chỉ đổi trạng thái.
 */
function cancelJob(jobId, reason = '') {
  const id = parseInt(jobId, 10);
  if (!id) return { success: false, error: 'jobId không hợp lệ' };
  try {
    const job = db.prepare('SELECT * FROM debt_notification_jobs WHERE id = ?').get(id);
    if (!job) return { success: false, error: 'Không tìm thấy job' };
    if (TERMINAL_STATUSES.includes(job.status)) {
      return {
        success: false,
        error: `Không thể huỷ job đang ở trạng thái "${job.status}"`,
      };
    }
    db.prepare(
      `UPDATE debt_notification_jobs
          SET status = 'cancelled',
              last_error = ?,
              locked_until = NULL,
              locked_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    ).run(reason || 'Huỷ bởi quản trị', id);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

/**
 * Đưa job về hàng đợi để gửi lại (thao tác quản trị).
 *
 * ⚠️ QUY TẮC:
 *  - Job 'sent' → KHÔNG cho gửi lại (tránh gửi trùng).
 *  - Job 'unknown' → cần xác minh trước → `force: true` mới cho phép.
 *  - Job 'failed' → cho phép gửi lại (reset attempts).
 */
function retryJob(jobId, opts = {}) {
  const id = parseInt(jobId, 10);
  if (!id) return { success: false, error: 'jobId không hợp lệ' };
  try {
    const job = db.prepare('SELECT * FROM debt_notification_jobs WHERE id = ?').get(id);
    if (!job) return { success: false, error: 'Không tìm thấy job' };

    if (job.status === JOB_STATUS.SENT) {
      return {
        success: false,
        error: 'Thông báo đã gửi thành công — không thể gửi lại (tránh gửi trùng)',
      };
    }
    if (job.status === JOB_STATUS.CANCELLED) {
      return { success: false, error: 'Job đã bị huỷ' };
    }
    if (job.status === JOB_STATUS.UNKNOWN && !opts.force) {
      return {
        success: false,
        error:
          'Trạng thái "không xác định" — tin có thể đã gửi. Cần xác minh trước khi gửi lại.',
        code: 'REQUIRES_VERIFICATION',
      };
    }

    db.prepare(
      `UPDATE debt_notification_jobs
          SET status = 'queued',
              attempts = 0,
              next_retry_at = NULL,
              last_error = NULL,
              last_error_code = NULL,
              locked_until = NULL,
              locked_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`
    ).run(id);

    logger.info('[NOTIFY_JOB] Job được đưa lại vào hàng đợi', { jobId: id, force: !!opts.force });
    return { success: true, jobId: id };
  } catch (e) {
    logger.error('[NOTIFY_JOB] retryJob error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Phục hồi job bị kẹt (worker chết giữa chừng → lease hết hạn).
 * Job 'processing' mà `locked_until` đã qua → về 'queued'.
 * @returns {number} số job được phục hồi
 */
function recoverStaleJobs() {
  const nowIso = new Date().toISOString();
  try {
    const res = db
      .prepare(
        `UPDATE debt_notification_jobs
            SET status = 'queued',
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE status = 'processing'
            AND locked_until IS NOT NULL
            AND locked_until <= ?`
      )
      .run(nowIso);
    if (res.changes > 0) {
      logger.warn('[NOTIFY_JOB] Đã phục hồi job bị kẹt (lease hết hạn)', {
        count: res.changes,
      });
    }
    return res.changes;
  } catch (e) {
    logger.error('[NOTIFY_JOB] recoverStaleJobs error', { error: e.message });
    return 0;
  }
}

/**
 * Dọn job MỒ CÔI — job mà khách hàng đã bị xoá.
 *
 * ⚠️ Bối cảnh: DELETE /api/customers/:id xoá cứng khách hàng nhưng các job
 *    thông báo của họ vẫn nằm ở trạng thái 'queued'. Vì leaseJobs sắp xếp theo
 *    created_at ASC, các job mồ côi cũ chiếm hết LIMIT → worker không bao giờ
 *    lease được job mới → hàng đợi bị nghẽn và các job hợp lệ bị trì hoãn.
 *
 * Hành động: chuyển job mồ côi sang trạng thái 'cancelled' (KHÔNG xoá dòng
 * dữ liệu → giữ nguyên lịch sử & idempotency_key).
 *
 * @returns {number} số job đã dọn
 */
function purgeOrphanJobs() {
  try {
    const res = db
      .prepare(
        `UPDATE debt_notification_jobs
            SET status = 'cancelled',
                last_error = 'Khách hàng không còn tồn tại',
                last_error_code = 'ORPHAN_CUSTOMER',
                locked_until = NULL,
                locked_by = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE status IN ('queued', 'retry', 'no_group')
            AND customer_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM customers c WHERE c.id = debt_notification_jobs.customer_id
            )`
      )
      .run();
    if (res.changes > 0) {
      logger.warn('[NOTIFY_JOB] Đã dọn job mồ côi (khách đã bị xoá)', {
        count: res.changes,
      });
    }
    return res.changes;
  } catch (e) {
    logger.error('[NOTIFY_JOB] purgeOrphanJobs error', { error: e.message });
    return 0;
  }
}

/**
 * Liệt kê job (cho UI).
 */
function listJobs(filters = {}) {
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 50, 1), 500);
  const offset = Math.max(parseInt(filters.offset, 10) || 0, 0);
  const where = [];
  const params = [];

  if (filters.status) {
    const statuses = String(filters.status)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (statuses.length) {
      where.push(`j.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
  }
  if (filters.customerId) {
    where.push('j.customer_id = ?');
    params.push(parseInt(filters.customerId, 10));
  }
  if (filters.transactionId) {
    where.push('j.transaction_id = ?');
    params.push(parseInt(filters.transactionId, 10));
  }
  if (filters.provider) {
    where.push('j.provider = ?');
    params.push(String(filters.provider));
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  try {
    const items = db
      .prepare(
        `SELECT j.*, c.name AS customer_ref_name
           FROM debt_notification_jobs j
           LEFT JOIN customers c ON c.id = j.customer_id
           ${whereSql}
          ORDER BY j.id DESC
          LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);
    const total = db
      .prepare(`SELECT COUNT(*) AS c FROM debt_notification_jobs j ${whereSql}`)
      .get(...params);
    return { items, total: total ? total.c : 0, limit, offset };
  } catch (e) {
    logger.error('[NOTIFY_JOB] listJobs error', { error: e.message });
    return { items: [], total: 0, limit, offset };
  }
}

/**
 * Thống kê nhanh theo trạng thái.
 */
function getSummary() {
  try {
    const rows = db
      .prepare('SELECT status, COUNT(*) AS c FROM debt_notification_jobs GROUP BY status')
      .all();
    const out = {
      total: 0,
      queued: 0,
      processing: 0,
      sent: 0,
      retry: 0,
      failed: 0,
      no_group: 0,
      cancelled: 0,
      unknown: 0,
    };
    for (const r of rows) {
      out.total += r.c;
      if (Object.prototype.hasOwnProperty.call(out, r.status)) out[r.status] = r.c;
    }
    return out;
  } catch (e) {
    logger.error('[NOTIFY_JOB] getSummary error', { error: e.message });
    return {
      total: 0,
      queued: 0,
      processing: 0,
      sent: 0,
      retry: 0,
      failed: 0,
      no_group: 0,
      cancelled: 0,
      unknown: 0,
    };
  }
}

/**
 * Job đã có bản ghi lịch sử (debt_notifications) chưa?
 * Dùng để tránh ghi lịch sử trùng.
 */
function hasHistoryRow(jobId) {
  try {
    const row = db
      .prepare('SELECT id FROM debt_notifications WHERE job_id = ? LIMIT 1')
      .get(parseInt(jobId, 10));
    return !!row;
  } catch (_) {
    return false;
  }
}

module.exports = {
  JOB_STATUS,
  JOB_EVENT_TYPES,
  TERMINAL_STATUSES,
  PROVIDER_GATEWAY,
  buildIdempotencyKey,
  findCustomerGroup,
  enqueueJob,
  insertJobInTransaction,
  leaseJobs,
  markSent,
  markFailed,
  cancelJob,
  retryJob,
  recoverStaleJobs,
  purgeOrphanJobs,
  listJobs,
  getSummary,
  hasHistoryRow,
  maxAttempts,
  backoffDelayMs,
  leaseMsDefault,
};
