/**
 * KegLossNotifyService — Thông báo vỏ thất lạc qua Zalo (BeerZaloHub)
 * ─────────────────────────────────────────────────────────────────────────────
 * MỤC TIÊU
 *  Khi đối soát vỏ tại khách kết luận CÓ thất lạc, đẩy một sự kiện `KEG_LOST`
 *  vào hàng đợi thông báo bền vững (`debt_notification_jobs`) để worker gửi
 *  tới nhóm Zalo của khách.
 *
 * ⚠️ VÌ SAO DÙNG LẠI HÀNG ĐỢI THÔNG BÁO
 *  Nhóm Zalo của khách, mapping khách ↔ nhóm, policy bật/tắt, retry có backoff,
 *  lịch sử gửi và màn hình theo dõi job đều đã tồn tại cho thông báo công nợ.
 *  Một cơ chế gửi thứ hai sẽ là bản sao của tất cả những vấn đề đó.
 *
 * ⚠️ VÌ SAO KHÔNG PHẢI SỰ KIỆN CÔNG NỢ
 *  Vỏ thất lạc KHÔNG đổi số dư nợ. Vì vậy job KHÔNG mang `amount`/số dư theo
 *  nghĩa bút toán; nó mang số liệu vỏ ở các cột `keg_*` riêng, và adapter dựng
 *  sự kiện `KEG_LOST` từ đó. Nhét số vỏ vào cột tiền sẽ làm phía nhận kiểm tra
 *  tính nhất quán sổ cái trên những con số không phải tiền.
 *
 * ⚠️ NỘI DUNG TIN
 *  Nội dung tin do BeerZaloHub render từ `message_templates` (code
 *  `KEG_LOST_NOTICE`) → chủ quán sửa được tuỳ ý, KHÔNG cần deploy.
 *
 * ⚠️ FAIL-OPEN
 *  Đây là thông báo phụ, chạy SAU khi bản ghi đối soát đã commit. Lỗi gửi
 *  KHÔNG được làm hỏng nghiệp vụ đối soát.
 */

const db = require('../../../database');
const logger = require('../../utils/logger');
const { getSettingString, setSetting } = require('../../utils/settings');
const { normalizeOccurredAt } = require('../notify/provider/BeerZaloHubEventBuilder');

/** Loại event của job — trùng tên với sự kiện phía BeerZaloHub. */
const JOB_EVENT_TYPE = 'keg_lost';

/**
 * Cờ bật/tắt thông báo vỏ thất lạc.
 *
 * Mặc định BẬT (`keg_lost_notify_enabled` seed = '1' ở migration 081).
 * Việc gửi thật vẫn còn phụ thuộc mapping nhóm của khách và policy
 * `KEG_LOST` phía BeerZaloHub (mặc định TẮT) → hai lớp chặn.
 *
 * @returns {boolean}
 */
function isEnabled() {
  const v = getSettingString('keg_lost_notify_enabled', '1');
  return v === '1' || v === 'true';
}

/**
 * Bật/tắt thông báo vỏ thất lạc (lưu trong bảng `settings`).
 * Rollback nhanh: `setEnabled(false)` → đặt `keg_lost_notify_enabled = '0'`.
 *
 * @param {boolean} enabled
 * @returns {boolean} trạng thái mới
 */
function setEnabled(enabled) {
  const val = enabled ? '1' : '0';
  setSetting('keg_lost_notify_enabled', val);
  return val === '1';
}

/**
 * Đọc tên khách. Không bao giờ đoán: thiếu tên thì trả chuỗi rỗng và caller
 * vẫn gửi được (phía nhận lấy tên từ mapping nhóm nếu cần).
 *
 * @param {number} customerId
 * @returns {string}
 */
function getCustomerName(customerId) {
  try {
    const row = db.prepare('SELECT name FROM customers WHERE id = ?').get(parseInt(customerId));
    return row && row.name ? String(row.name) : '';
  } catch (_) {
    return '';
  }
}

/**
 * Ghi job vỏ thất lạc vào hàng đợi.
 *
 * ⚠️ Idempotency: `transaction_id` của job là `keg_reconciliation_id`. Key của
 * hàng đợi là `keg_lost:tx:<id>:grp:<...>` → gọi lại (retry, double-submit)
 * KHÔNG tạo job thứ hai.
 *
 * @param {object} row - bản ghi `keg_reconciliations` đã commit
 * @returns {{success:boolean, jobId?:number|null, status?:string, error?:string}}
 */
function enqueueForReconciliation(row = {}) {
  const reconId = parseInt(row.id, 10);
  const customerId = parseInt(row.customer_id, 10);

  if (!reconId || !customerId) {
    return { success: false, error: 'Thiếu id đối soát hoặc id khách' };
  }

  try {
    const NotificationJobService = require('../notify/NotificationJobService');
    const ProviderFactory = require('../notify/provider');
    const Phase2KWiring = require('../debt/Phase2KEventWiring');

    /**
     * Cờ `beerzalohub_events_enabled` là cờ của luồng sự kiện công nợ.
     * Vỏ thất lạc vẫn cần nó, vì cùng một adapter BeerZaloHub nhận cả hai
     * loại sự kiện và cùng một cấu hình URL/secret.
     */
    if (!Phase2KWiring.isPhase2kEventsEnabled()) {
      logger.info('[KEG_LOSS_NOTIFY] Bỏ qua — beerzalohub_events_enabled đang TẮT', { reconId });
      return { success: true, status: 'skipped', error: 'EVENTS_DISABLED' };
    }

    /**
     * ⚠️ CHỈ gửi được qua BeerZaloHub.
     *
     * Hợp đồng sự kiện `KEG_LOST` (và mẫu tin sửa được) chỉ tồn tại ở phía
     * nhận BeerZaloHub. Với provider khác, job sẽ mang nội dung RỖNG và đi
     * tới nhóm của khách như một tin trống — tệ hơn là không gửi.
     */
    const providerName = String(ProviderFactory.getProviderName() || '').toLowerCase();
    if (providerName !== 'beer_zalo_hub') {
      logger.info('[KEG_LOSS_NOTIFY] Bỏ qua — provider không phải beer_zalo_hub', {
        reconId,
        provider: providerName,
      });
      return { success: true, status: 'skipped', error: 'PROVIDER_NOT_BEERZALOHUB' };
    }

    const result = NotificationJobService.enqueueJob({
      customerId,
      customerName: row.customer_name || getCustomerName(customerId),
      // ⚠️ KHÔNG gán reconId vào `transaction_id` — cột này là khoá ngoại ngữ
      // nghĩa tới `debt_transactions.id` (nếu gán chung sẽ đụng ID với bảng
      // công nợ khi có truy vấn/migration JOIN theo transaction_id). Danh tính
      // của sự kiện KEG_LOST nằm ở `kegReconciliationId`.
      transactionId: null,
      eventType: JOB_EVENT_TYPE,
      // Nội dung cho Zalo do BeerZaloHub render từ template của nó.
      content: null,
      amount: 0,
      applied: 0,
      credit: 0,
      balanceBefore: null,
      balanceAfter: null,
      source: 'KEG_RECONCILIATION',
      provider: ProviderFactory.getProviderName(),
      phase2kEventType: 'KEG_LOST',
      // Chuẩn hoá sang ISO 8601 có múi giờ (+07:00) theo hợp đồng BeerZaloHub.
      occurredAt: normalizeOccurredAt(row.created_at),
      note: row.note || null,

      // ── Số liệu vỏ (cột riêng, nullable) ────────────────────────────────
      kegLostKegs: Number(row.lost_kegs) || 0,
      kegHoldingBefore: Number(row.holding_before) || 0,
      kegDeliveredKegs: Number(row.delivered_kegs) || 0,
      kegReturnedEmpty: Number(row.returned_empty) || 0,
      kegFullInStock: row.full_in_stock === null || row.full_in_stock === undefined
        ? null
        : Number(row.full_in_stock),
      kegDeliveryId: row.delivery_id ?? null,
      kegReconciliationId: reconId,
      kegDriverUsername: row.driver_username || null,
    });

    if (result && result.success) {
      logger.info('[KEG_LOSS_NOTIFY] Đã tạo job thông báo vỏ thất lạc', {
        reconId,
        jobId: result.jobId,
        status: result.status,
        duplicate: !!result.duplicate,
      });
    } else {
      logger.warn('[KEG_LOSS_NOTIFY] Không tạo được job', {
        reconId,
        error: result && result.error,
      });
    }

    return result;
  } catch (e) {
    logger.error('[KEG_LOSS_NOTIFY] enqueue error', { reconId, error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Điểm vào từ luồng đối soát: quyết định có thông báo hay không rồi ghi job.
 *
 * Chỉ thông báo khi:
 *  - bản ghi là CÓ thất lạc (`status = LOST`) và `lost_kegs > 0`;
 *  - chức năng đang bật.
 *
 * FAIL-OPEN: không bao giờ ném ra ngoài.
 *
 * @param {object} row - bản ghi `keg_reconciliations` đã commit
 * @returns {{success:boolean, status?:string, jobId?:number|null, error?:string}|null}
 */
function notifyLostKegs(row = {}) {
  try {
    if (!isEnabled()) return { success: true, status: 'skipped', error: 'DISABLED' };

    const lost = Number(row.lost_kegs) || 0;
    if (String(row.status) !== 'LOST' || lost <= 0) return null;

    return enqueueForReconciliation(row);
  } catch (e) {
    logger.error('[KEG_LOSS_NOTIFY] notifyLostKegs error', { error: e.message });
    return { success: false, error: e.message };
  }
}

module.exports = {
  JOB_EVENT_TYPE,
  isEnabled,
  setEnabled,
  enqueueForReconciliation,
  notifyLostKegs,
};
