/**
 * Migration: Backfill dữ liệu sự kiện Phase 2K cho job cũ (076)
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH — LỖI "Không đủ dữ liệu để dựng sự kiện Phase 2K":
 *  Một số job được ghi vào `debt_notification_jobs` mà KHÔNG có dữ liệu
 *  Phase 2K (`transaction_type` / `phase2k_event_type` / `payment_method`
 *  đều NULL). Khi worker dựng event từ job đó → không suy ra được loại
 *  event → lỗi VĨNH VIỄN (`INVALID_CONTENT`, `retryable = false`) → thông
 *  báo KHÔNG BAO GIỜ tới khách.
 *
 *  Nguyên nhân gốc đã được sửa trong code (đường dispatch truyền
 *  `transactionType` + `paymentMethod` + `phase2kEventType`). Migration này
 *  xử lý phần dữ liệu ĐÃ nằm trong DB — những job cũ đã ghi trước khi
 *  code được sửa sẽ không tự hồi sinh.
 *
 * ⚠️ AN TOÀN — BACKFILL CHỈ ĐỌC TỪ BÚT TOÁN, KHÔNG ĐOÁN:
 *  - `transaction_type` lấy TỪ `debt_transactions.transaction_type` của
 *    chính bút toán đó (nguồn sự thật), KHÔNG suy ra từ `event_type`.
 *  - Chỉ backfill job CÓ `transaction_id` trỏ tới một bút toán thật.
 *  - Job không có bút toán → giữ nguyên NULL (không bịa).
 *  - `phase2k_event_type` chỉ được điền khi suy ra được TỪ loại bút toán +
 *    phương thức thanh toán — đúng bằng quy tắc của `Phase2KEventWiring`.
 *  - `payment_method` lấy từ `source` của JOB (tầng thông báo) — ưu tiên hơn
 *    `source` của bút toán, vì `source` ở tầng thông báo mới là nguồn ĐÃ sinh
 *    ra thông báo. Trên production đã thấy rõ: job `source=SEPAY` ↔ bút toán
 *    `source=SYSTEM`, và job `source=COMMAND` ↔ bút toán `source=MANUAL_UI`.
 *    `source` của bút toán chỉ là dự phòng khi job không có source.
 *
 * ⚠️ IDEMPOTENT: chỉ ghi vào dòng có cột NULL, và chạy lại nhiều lần cho
 *    cùng kết quả.
 *
 * ⚠️ KHÔNG đụng tới trạng thái job: job `failed` vẫn là `failed`. Việc gửi
 *    lại là quyết định của vận hành (retry / gửi tay), không phải của
 *    migration — migration không được gửi tin nhắn cho khách.
 */

const migration = {
  id: 76,
  name: 'backfill_phase2k_notification_job_event_data',

  up: (db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 076] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_notification_jobs'")
      .get();
    if (!hasTable) {
      log('Bảng debt_notification_jobs chưa tồn tại → bỏ qua.');
      return;
    }

    const cols = db.prepare('PRAGMA table_info(debt_notification_jobs)').all().map((c) => c.name);
    for (const needed of ['transaction_type', 'phase2k_event_type', 'payment_method']) {
      if (!cols.includes(needed)) {
        log(`Cột ${needed} chưa tồn tại → bỏ qua (migration 074 chưa chạy).`);
        return;
      }
    }

    /**
     * Bảng ánh xạ loại bút toán → loại event Phase 2K.
     * PHẢI KHỚP `Phase2KEventWiring` — cùng một quy tắc, một nơi.
     */
    const EVENT_TYPE_BY_TRANSACTION_TYPE = {
      PAYMENT: 'PAYMENT_RECORDED_MANUALLY',
      MANUAL_DEBT: 'DEBT_CREATED',
      ADJUSTMENT: 'DEBT_ADJUSTED',
      REVERSAL: 'PAYMENT_REVERSED'
    };

    /**
     * Nguồn của bút toán → phương thức thanh toán.
     * PHẢI KHỚP `Phase2KEventWiring.PAYMENT_METHOD_BY_SOURCE`.
     */
    const PAYMENT_METHOD_BY_SOURCE = {
      SYSTEM: 'sepay',
      SEPAY: 'sepay',
      MANUAL_UI: 'manual',
      ZALO: 'command',
      COMMAND: 'command',
      DRIVER_CASH: 'driver_cash',
      POS: 'pos',
      RECONCILIATION: 'reconciliation',
      MIGRATION: 'migration'
    };

    const paymentMethodForSource = (source) => {
      if (!source) return null;
      return PAYMENT_METHOD_BY_SOURCE[String(source).toUpperCase()] || null;
    };

    /**
     * Suy ra loại event — cùng quy tắc với wiring.
     */
    const resolveEventType = ({ transactionType, paymentMethod, source }) => {
      const type = String(transactionType || '').toUpperCase();
      if (type === 'PAYMENT') {
        const method = paymentMethod || paymentMethodForSource(source);
        if (method === 'sepay') return 'PAYMENT_RECEIVED_SEPAY';
        return 'PAYMENT_RECORDED_MANUALLY';
      }
      return EVENT_TYPE_BY_TRANSACTION_TYPE[type] || null;
    };

    /**
     * Các job cần backfill: có `transaction_id` trỏ tới bút toán thật, và
     * còn thiếu dữ liệu Phase 2K.
     */
    const rows = db
      .prepare(
        `SELECT j.id                AS job_id,
                j.transaction_type   AS job_transaction_type,
                j.phase2k_event_type AS job_event_type,
                j.payment_method     AS job_payment_method,
                j.source             AS job_source,
                t.transaction_type   AS tx_transaction_type,
                t.source             AS tx_source,
                t.business_date      AS tx_business_date,
                t.description        AS tx_description,
                t.created_at          AS tx_created_at
           FROM debt_notification_jobs j
           JOIN debt_transactions t ON t.id = j.transaction_id
          WHERE (j.event_type IS NULL OR j.event_type != 'keg_lost')
            AND (j.phase2k_event_type IS NULL OR j.phase2k_event_type != 'KEG_LOST')
            AND (
              j.transaction_type IS NULL
              OR j.phase2k_event_type IS NULL
              OR j.payment_method IS NULL
            )`
      )
      .all();

    if (!rows.length) {
      log('Không có job nào thiếu dữ liệu Phase 2K → không cần backfill.');
      return;
    }

    const update = db.prepare(
      `UPDATE debt_notification_jobs
          SET transaction_type   = COALESCE(transaction_type, ?),
              phase2k_event_type = COALESCE(phase2k_event_type, ?),
              payment_method     = COALESCE(payment_method, ?),
              business_date      = COALESCE(business_date, ?),
              note               = COALESCE(note, ?)
        WHERE id = ?`
    );

    let filled = 0;
    let skipped = 0;

    const tx = db.transaction(() => {
      for (const row of rows) {
        const transactionType = row.tx_transaction_type || row.job_transaction_type || null;

        /**
         * ⚠️ `source` của JOB được ưu tiên hơn `source` của bút toán.
         *
         * Lý do: `source` ở TẦNG THÔNG BÁO là nguồn đã sinh ra thông báo
         * (`SEPAY` cho SePay, `COMMAND` cho lệnh Zalo), còn `source` ở TẦNG
         * SỔ CÁI là nguồn ghi bút toán (`SYSTEM` cho cả cron đối soát,
         * `MANUAL_UI` cho cả lệnh Zalo). Ở production có bằng chứng rõ:
         *
         *   - job `source=SEPAY`  ↔ bút toán `source=SYSTEM`
         *   - job `source=COMMAND` ↔ bút toán `source=MANUAL_UI`
         *
         * Nếu lấy `source` của bút toán thì MỌI job SePay sẽ bị gắn
         * `payment_method='sepay'` chỉ vì may mà `SYSTEM` cũng map sang
         * `sepay` — còn job `COMMAND` sẽ bị gắn `manual` → thông báo ghi nợ
         * tay qua lệnh Zalo sẽ mang nhãn "ghi tay" thay vì nhãn đúng.
         *
         * `source` của bút toán chỉ là DỰ PHÒNG khi job không có source.
         */
        const source = row.job_source || row.tx_source || null;
        const paymentMethod = paymentMethodForSource(source);
        const eventType = resolveEventType({ transactionType, paymentMethod, source });

        /**
         * Không suy ra được loại event → giữ nguyên NULL. Không bịa.
         */
        if (!transactionType || !eventType) {
          skipped += 1;
          continue;
        }

        update.run(
          transactionType,
          eventType,
          paymentMethod,
          row.tx_business_date || null,
          row.tx_description || null,
          row.job_id
        );
        filled += 1;
      }
    });

    tx();

    log(`Đã backfill ${filled} job (bỏ qua ${skipped} job không suy ra được loại event).`);
  },

  down: (_db) => {
    const log = (m) => {
      try {
        // eslint-disable-next-line no-console
        console.log(`[MIGRATION 076 DOWN] ${m}`);
      } catch (_) {
        /* ignore */
      }
    };

    /**
     * ⚠️ Rollback KHÔNG xoá dữ liệu đã backfill: cột đó đúng, và xoá đi sẽ
     * làm các job cũ mất lại khả năng dựng event. Backfill là thao tác
     * SỬA CHỮA, không phải thao tác thêm cột — nên nó không cần rollback.
     */
    log('Backfill không cần rollback — dữ liệu đã điền là dữ liệu đúng.');
  }
};

module.exports = migration;
