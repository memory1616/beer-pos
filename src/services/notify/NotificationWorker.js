/**
 * NotificationWorker — Worker gửi thông báo công nợ nền
 * ─────────────────────────────────────────────────────────────────────────────
 * Vòng lặp:
 *   1. Phục hồi job bị kẹt (lease hết hạn) — đảm bảo không mất job sau restart.
 *   2. Lease một lô job đang chờ (khóa để 2 worker không xử lý trùng).
 *   3. Gửi qua provider được cấu hình.
 *   4. Cập nhật trạng thái + ghi lịch sử vào `debt_notifications`.
 *
 * Nguyên tắc:
 *  - KHÔNG busy-wait: dùng setTimeout lặp lại (không setInterval chồng nhau).
 *  - KHÔNG tạo nhiều timer không được clear: `stop()` clear sạch.
 *  - KHÔNG gây CPU 100%: mỗi vòng có batch limit + interval tối thiểu.
 *  - Lỗi provider KHÔNG làm hỏng tiến trình (mọi lỗi bị bắt & log).
 *  - Job 'unknown' KHÔNG retry mù (nguy cơ gửi trùng).
 */

const logger = require('../../utils/logger');
const NotificationJobService = require('./NotificationJobService');
const ProviderFactory = require('./provider');
const { DELIVERY_STATUS } = require('./provider/NotificationProvider');

/** Trạng thái worker. */
const WORKER_STATE = {
  STOPPED: 'stopped',
  RUNNING: 'running',
};

/** Singleton. */
let _instance = null;

/**
 * Idempotency key cho job thông báo.
 *
 * - Có transaction_id → key ổn định (chống gửi trùng khi webhook retry).
 * - Không có transaction_id → key theo khách + job (mỗi job một key).
 * Format giữ nguyên `payment-notification:<txId>` để không tạo job trùng
 * với các job đã ghi trước đây.
 */
function buildNotificationIdempotencyKey(job = {}) {
  if (job.event_type === 'keg_lost' || job.phase2k_event_type === 'KEG_LOST') {
    const reconId = job.keg_reconciliation_id ?? job.id;
    return `keg-lost-notification:${reconId}`;
  }
  const txId = job.transaction_id;
  if (txId !== null && txId !== undefined && txId !== '' && !Number.isNaN(Number(txId))) {
    return `payment-notification:${Number(txId)}`;
  }
  return `payment-notification:${job.customer_id}:${job.id}`;
}

class NotificationWorker {
  constructor(opts = {}) {
    this.workerId = String(opts.workerId || `notify-worker-${process.pid}`);
    this.intervalMs = Math.min(
      Math.max(parseInt(opts.intervalMs, 10) || this._defaultInterval(), 1000),
      10 * 60 * 1000
    );
    this.batchSize = Math.min(
      Math.max(parseInt(opts.batchSize, 10) || this._defaultBatch(), 1),
      50
    );
    this.state = WORKER_STATE.STOPPED;
    this.timer = null;
    this.running = false;
    /** Đếm số job đã xử lý (để test / chẩn đoán). */
    this.stats = { processed: 0, sent: 0, failed: 0, retried: 0, noGroup: 0, unknown: 0 };
  }

  _defaultInterval() {
    try {
      const db = require('../../../database');
      const row = db
        .prepare("SELECT value FROM settings WHERE key = 'debt_notify_worker_interval_ms'")
        .get();
      const v = parseInt(row && row.value, 10);
      return Number.isFinite(v) && v > 0 ? v : 15000;
    } catch (_) {
      return 15000;
    }
  }

  _defaultBatch() {
    try {
      const db = require('../../../database');
      const row = db
        .prepare("SELECT value FROM settings WHERE key = 'debt_notify_job_batch_size'")
        .get();
      const v = parseInt(row && row.value, 10);
      return Number.isFinite(v) && v > 0 ? v : 10;
    } catch (_) {
      return 10;
    }
  }

  /** Worker có đang chạy không. */
  isRunning() {
    return this.state === WORKER_STATE.RUNNING;
  }

  /**
   * Bắt đầu worker.
   * @param {object} [opts] { immediate: chạy 1 vòng ngay không }
   */
  start(opts = {}) {
    if (this.state === WORKER_STATE.RUNNING) {
      return { success: true, alreadyRunning: true };
    }
    this.state = WORKER_STATE.RUNNING;
    logger.info('[NOTIFY_WORKER] Worker đã khởi động', {
      workerId: this.workerId,
      intervalMs: this.intervalMs,
      batchSize: this.batchSize,
    });

    const tick = async () => {
      if (this.state !== WORKER_STATE.RUNNING) return;
      try {
        await this.runOnce();
      } catch (e) {
        logger.error('[NOTIFY_WORKER] Vòng lặp lỗi', { error: e.message });
      }
      // Lên lịch vòng tiếp theo (KHÔNG setInterval → không chồng vòng).
      if (this.state === WORKER_STATE.RUNNING) {
        this.timer = setTimeout(tick, this.intervalMs);
        if (this.timer.unref) this.timer.unref();
      }
    };

    if (opts.immediate !== false) {
      // Chạy vòng đầu tiên ngay (không chặn start).
      setImmediate(tick);
    } else {
      this.timer = setTimeout(tick, this.intervalMs);
      if (this.timer.unref) this.timer.unref();
    }

    return { success: true };
  }

  /** Dừng worker & clear timer. */
  stop() {
    this.state = WORKER_STATE.STOPPED;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    logger.info('[NOTIFY_WORKER] Worker đã dừng', { workerId: this.workerId });
    return { success: true };
  }

  /**
   * Chạy 1 vòng xử lý.
   * @returns {Promise<object>} thống kê vòng
   */
  async runOnce() {
    if (this.running) {
      return { skipped: true, reason: 'ALREADY_RUNNING' };
    }
    this.running = true;

    const summary = { processed: 0, sent: 0, failed: 0, retried: 0, noGroup: 0, unknown: 0 };

    try {
      // 1. Phục hồi job bị kẹt.
      NotificationJobService.recoverStaleJobs();

      // 1b. Dọn job mồ côi (khách đã bị xoá) — tránh nghẽn hàng đợi.
      NotificationJobService.purgeOrphanJobs();

      // 2. Lease job.
      const jobs = NotificationJobService.leaseJobs({
        limit: this.batchSize,
        workerId: this.workerId,
      });
      if (!jobs.length) {
        return summary;
      }

      // 3. Gửi từng job (TUẦN TỰ để không dồn ép provider).
      for (const job of jobs) {
        const res = await this.processJob(job);
        summary.processed += 1;
        if (res.status === 'sent') summary.sent += 1;
        else if (res.status === 'retry') summary.retried += 1;
        else if (res.status === 'failed') summary.failed += 1;
        else if (res.status === 'no_group') summary.noGroup += 1;
        else if (res.status === 'unknown') summary.unknown += 1;

        this.stats.processed += 1;
        this.stats[res.status] = (this.stats[res.status] || 0) + 1;
      }
    } catch (e) {
      logger.error('[NOTIFY_WORKER] runOnce error', { error: e.message });
    } finally {
      this.running = false;
    }

    return summary;
  }

  /**
   * Xử lý 1 job: gửi qua provider + cập nhật trạng thái + ghi lịch sử.
   */
  async processJob(job) {
    const jobId = job.id;
    const groupId = String(job.group_id || '').trim();
    const providerName = String(job.provider || '').trim().toLowerCase();
    const isBeerZaloHub = providerName === ProviderFactory.PROVIDERS.BEER_ZALO_HUB;
    //
    //    Job cũ ghi `provider = 'beer_zalo_hub_with_fallback'` vẫn phải được
    //    đọc được, nhưng KHÔNG được gửi lại — provider đó không tồn tại.
    const isLegacyFallbackChain = providerName === 'beer_zalo_hub_with_fallback';

    // Provider BEER_ZALO_HUB cũng vậy: nhóm Zalo nằm ở `customer_mappings`
    // phía BeerZaloHub. Adapter đẩy SỰ KIỆN, không phải tin nhắn — nên
    // không cần group cục bộ.
    //
    // Job cũ của chuỗi fallback vẫn phải đọc được (để đối soát), nhưng KHÔNG
    // được chặn lại vì thiếu group cục bộ — và cũng không được gửi lại.
    if (!groupId && !isBeerZaloHub && !isLegacyFallbackChain) {
      NotificationJobService.markFailed(
        jobId,
        {
          errorCode: 'INVALID_GROUP',
          errorMessage: 'Job không có Group ID',
          deliveryStatus: 'failed',
          retryable: false,
        },
        job.attempts
      );
      this._writeHistory(job, {
        status: 'skipped',
        error: 'Job không có Group ID',
      });
      return { status: 'no_group' };
    }

    // Job nhắc khuyến mãi: kiểm tra lại ngay trước khi gửi — khách đã đạt mốc
    // giữa lúc chờ thì hủy tin, không gửi thừa. Đủ điều kiện thì cập nhật
    // số liệu mới nhất xuống job để adapter dựng event đúng thời điểm gửi.
    const isPromoJob = job.event_type === 'promo_reminder' || job.phase2k_event_type === 'PROMO_REMINDER';
    let promoSnapshot = null;
    if (isPromoJob) {
      try {
        const PromoReminderService = require('../promo/PromoReminderService');
        const check = PromoReminderService.revalidateJob(job);
        if (!check.ok) {
          NotificationJobService.cancelJob(jobId, `Hủy nhắc khuyến mãi: khách không còn đủ điều kiện (${check.reason || 'NO_LONGER_ELIGIBLE'})`);
          this._writeHistory(job, { status: 'skipped', error: 'Khách đã đạt mốc 500L hoặc chưa tham gia khuyến mãi tháng này — đã hủy tin nhắc', groupId: groupId || null });
          logger.info('[NOTIFY_WORKER] Đã hủy job nhắc khuyến mãi (đạt mốc giữa lúc chờ)', { jobId, customerId: job.customer_id });
          return { status: 'cancelled' };
        }
        promoSnapshot = check.snapshot;
        NotificationJobService.updatePromoSnapshot(jobId, promoSnapshot);
      } catch (e) {
        logger.error('[NOTIFY_WORKER] Kiểm tra lại job khuyến mãi lỗi', { jobId, error: e.message });
      }
    }

    const provider = ProviderFactory.getProvider(job.provider);

    let result;
    try {
      result = await provider.sendMessage({
        groupId,
        text: job.content_snapshot || '',
        groupName: job.group_name_snapshot || null,
        // Provider tra cứu theo customerId (BeerZaloHub) → PHẢI truyền customerId.
        customerId: job.customer_id,
        paymentId: job.transaction_id ?? null,
        // Idempotency key ổn định theo giao dịch → không gửi trùng khi
        // webhook retry (SePay giữ nguyên transaction_id qua các lần retry).
        idempotencyKey: buildNotificationIdempotencyKey(job),

        // ── Dữ liệu nghiệp vụ cho adapter BEER_ZALO_HUB ──────────────────
        // Adapter này đẩy SỰ KIỆN Phase 2K, nên nó cần sự thật nghiệp vụ
        // (bút toán, số tiền, số dư), KHÔNG phải nội dung tin nhắn.
        customerName: job.customer_name || null,
        transactionId: job.transaction_id ?? null,
        amount: job.amount ?? 0,
        applied: job.applied_amount ?? 0,
        credit: job.credit_amount ?? 0,
        balanceBefore: job.balance_before ?? null,
        balanceAfter: job.balance_after ?? null,
        source: job.source || null,
        transactionType: job.transaction_type || null,
        phase2kEventType: job.phase2k_event_type || null,
        paymentMethod: job.payment_method || null,
        businessDate: job.business_date || null,
        occurredAt: job.occurred_at || null,
        note: job.note || null,
        // ── Số liệu vỏ cho event KEG_LOST (null với job công nợ) ────────
        eventType: job.event_type || null,
        kegLostKegs: job.keg_lost_kegs ?? null,
        kegHoldingBefore: job.keg_holding_before ?? null,
        kegDeliveredKegs: job.keg_delivered_kegs ?? null,
        kegReturnedEmpty: job.keg_returned_empty ?? null,
        kegFullInStock: job.keg_full_in_stock ?? null,
        kegDeliveryId: job.keg_delivery_id ?? null,
        kegReconciliationId: job.keg_reconciliation_id ?? null,
        driverUsername: job.keg_driver_username ?? null,
        // ── Số liệu khuyến mãi cho event PROMO_REMINDER (snapshot mới nhất) ──
        promoYear: promoSnapshot ? promoSnapshot.year : (job.promo_year ?? null),
        promoMonth: promoSnapshot ? promoSnapshot.month : (job.promo_month ?? null),
        promoTotalLiters: promoSnapshot ? promoSnapshot.totalLiters : (job.promo_total_liters ?? null),
        promoLitersToNext: promoSnapshot ? promoSnapshot.litersToNext : (job.promo_liters_to_next ?? null),
        promoNextThreshold: promoSnapshot ? promoSnapshot.nextThreshold : (job.promo_next_threshold ?? null),
        promoNextReward: promoSnapshot ? promoSnapshot.nextReward : (job.promo_next_reward ?? null),
        promoDaysLeft: promoSnapshot ? promoSnapshot.daysLeft : (job.promo_days_left ?? null),
      });
    } catch (e) {
      logger.error('[NOTIFY_WORKER] Provider ném exception', {
        jobId,
        error: e.message,
      });
      result = {
        success: false,
        errorCode: 'UNKNOWN_ERROR',
        errorMessage: e.message,
        retryable: true,
        deliveryStatus: DELIVERY_STATUS.FAILED,
      };
    }

    if (result && result.success) {
      NotificationJobService.markSent(jobId, result);
      this._writeHistory(job, {
        status: 'sent',
        groupId: groupId || null,
        providerMessageId: result.providerMessageId,
        deliveryStatus: result.deliveryStatus,
      });
      logger.info('[NOTIFY_WORKER] Đã gửi thông báo', {
        jobId,
        customerId: job.customer_id,
        groupId: groupId || null,
        provider: job.provider,
      });
      return { status: 'sent' };
    }

    // Thất bại → phân loại retry / failed / unknown.
    const deliveryStatus = (result && result.deliveryStatus) || DELIVERY_STATUS.FAILED;
    NotificationJobService.markFailed(jobId, result || {}, job.attempts);

    const finalStatus =
      deliveryStatus === 'unknown'
        ? 'unknown'
        : result && result.retryable !== false && job.attempts < NotificationJobService.maxAttempts()
          ? 'retry'
          : 'failed';

    this._writeHistory(job, {
      status: 'failed',
      groupId,
      error: (result && result.errorMessage) || 'Gửi thất bại',
      deliveryStatus,
    });

    logger.error('[NOTIFY_WORKER] Gửi thông báo thất bại', {
      jobId,
      customerId: job.customer_id,
      groupId,
      status: finalStatus,
      attempts: job.attempts,
      error: (result && result.errorMessage) || null,
    });

    return { status: finalStatus };
  }

  /**
   * Ghi hoặc cập nhật dòng lịch sử trong `debt_notifications` theo `job_id`.
   *
   * - Không tạo dòng trùng: mỗi `job_id` tối đa 1 dòng lịch sử.
   * - Nếu lần thử trước đã ghi `failed` (do đang retry) và lần retry sau gửi
   *   thành công (`sent`), cập nhật lại dòng lịch sử đó thay vì bỏ qua, để
   *   bảng Lịch sử gửi phản ánh đúng kết quả thực tế.
   */
  _writeHistory(job, opts = {}) {
    try {
      const db = require('../../../database');
      const status = opts.status || 'failed';
      const sentAt = status === 'sent' ? new Date().toISOString() : null;
      const resolvedGroupId = opts.groupId !== undefined ? opts.groupId : job.group_id || null;

      if (NotificationJobService.hasHistoryRow(job.id)) {
        db.prepare(
          `UPDATE debt_notifications
              SET status          = ?,
                  error           = ?,
                  group_id        = COALESCE(?, group_id),
                  sent_at         = COALESCE(?, sent_at),
                  delivery_status = COALESCE(?, delivery_status)
            WHERE job_id = ?`
        ).run(
          status,
          status === 'sent' ? null : (opts.error || null),
          resolvedGroupId,
          sentAt,
          opts.deliveryStatus || null,
          job.id
        );
        return null;
      }

      const isKegLost = job.event_type === 'keg_lost' || job.phase2k_event_type === 'KEG_LOST'
        || job.event_type === 'promo_reminder' || job.phase2k_event_type === 'PROMO_REMINDER';
      const info = db
        .prepare(
          `INSERT INTO debt_notifications
             (customer_id, customer_name, channel, group_id, event_type,
              amount, applied_amount, credit_amount, balance_before, balance_after,
              content, status, error, source, transaction_id, sent_at,
              job_id, provider, delivery_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          job.customer_id,
          job.customer_name || null,
          job.provider || 'mock',
          resolvedGroupId,
          job.event_type || 'payment',
          job.amount || 0,
          job.applied_amount || 0,
          job.credit_amount || 0,
          isKegLost ? null : (job.balance_before ?? 0),
          isKegLost ? null : (job.balance_after ?? 0),
          job.content_snapshot || null,
          status,
          opts.error || null,
          job.source || null,
          job.transaction_id ?? null,
          sentAt,
          job.id,
          job.provider || null,
          opts.deliveryStatus || null
        );
      return info.lastInsertRowid;
    } catch (e) {
      logger.error('[NOTIFY_WORKER] Ghi lịch sử thông báo lỗi', { error: e.message });
      return null;
    }
  }

  /** Thống kê worker. */
  getStatus() {
    return {
      state: this.state,
      workerId: this.workerId,
      intervalMs: this.intervalMs,
      batchSize: this.batchSize,
      stats: { ...this.stats },
    };
  }
}

// ── Factory ──────────────────────────────────────────────────────────────────

/** Lấy singleton worker. */
function getWorker() {
  if (!_instance) _instance = new NotificationWorker();
  return _instance;
}

/** Tạo worker riêng (dùng trong test / script chạy độc lập). */
function createWorker(opts = {}) {
  return new NotificationWorker(opts);
}

/** Dừng & xoá singleton. */
function stopWorker() {
  if (_instance) {
    _instance.stop();
    _instance = null;
  }
}

/**
 * Khởi động worker nền (gọi từ server.js).
 * Tôn trọng `NOTIFICATION_WORKER_ENABLED` / `settings.debt_notify_worker_enabled`.
 */
function startBackgroundWorker() {
  const db = require('../../../database');

  const envFlag = String(process.env.NOTIFICATION_WORKER_ENABLED || '').trim().toLowerCase();
  let enabled = envFlag !== '0' && envFlag !== 'false';
  if (!envFlag) {
    try {
      const row = db
        .prepare("SELECT value FROM settings WHERE key = 'debt_notify_worker_enabled'")
        .get();
      enabled = !row || row.value !== '0';
    } catch (_) {
      enabled = true;
    }
  }

  if (!enabled) {
    logger.info('[NOTIFY_WORKER] Worker bị tắt qua cấu hình');
    return { success: false, skipped: true, reason: 'DISABLED' };
  }
  if (process.env.DISABLE_BACKGROUND_JOBS === '1') {
    logger.info('[NOTIFY_WORKER] Worker bị tắt qua DISABLE_BACKGROUND_JOBS');
    return { success: false, skipped: true, reason: 'DISABLED' };
  }

  const worker = getWorker();
  worker.start();
  return { success: true, worker };
}

module.exports = {
  WORKER_STATE,
  NotificationWorker,
  Worker: NotificationWorker,
  getWorker,
  createWorker,
  stopWorker,
  startBackgroundWorker,
  buildNotificationIdempotencyKey,
};
