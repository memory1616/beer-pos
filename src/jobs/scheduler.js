/**
 * Cron jobs nền (backup, WAL checkpoint, đối soát ngày, pre-order, báo cáo,
 * Sepay auto-poll, Zalo token, dọn audit log).
 *
 * Tách khỏi `server.js` để server.js chỉ còn bootstrap + middleware.
 * Gọi từ server.js: `require('./src/jobs/scheduler')()`.
 *
 * `DISABLE_BACKGROUND_JOBS=1` → không đăng ký job nào (test / script CLI).
 */
const path = require('path');
const fs = require('fs');
const cron = require('node-cron');
const Database = require('better-sqlite3');

const logger = require('../utils/logger');
const db = require('../../database');
const socketServer = require('../socket/socketServer');

const TZ = { timezone: 'Asia/Ho_Chi_Minh' };

module.exports = function startScheduler({ dbFile }) {
  if (process.env.DISABLE_BACKGROUND_JOBS === '1' || process.env.DISABLE_BACKGROUND_JOBS === 'true') {
    logger.info('[SCHEDULER] Background jobs disabled via DISABLE_BACKGROUND_JOBS');
    return;
  }

  // ==================== AUTO BACKUP ====================
  /**
   * Tạo bản sao lưu NHẤT QUÁN của database.
   *
   * ⚠️ KHÔNG dùng `fs.copyFile(dbPath, ...)` khi DB ở chế độ WAL!
   *   File `database.sqlite` chỉ chứa các page đã checkpoint. Mọi transaction
   *   mới ghi vào `database.sqlite-wal`. Copy mỗi file chính sẽ TẠO BẢN SAO
   *   THIẾU dữ liệu (mất đơn hàng mới nhất) — và nếu copy cả `-wal`/`-shm` riêng
   *   lệch thời điểm thì còn có thể hỏng WAL.
   *
   *   → Dùng `VACUUM INTO` (SQLite ≥ 3.27): tạo file mới chứa TOÀN BỘ dữ liệu
   *     đã commit, tự động gộp WAL, không ảnh hưởng DB đang chạy.
   */
  async function createConsistentBackup(destPath) {
    // Xóa file đích nếu đã tồn tại — VACUUM INTO không ghi đè được.
    try {
      await fs.promises.unlink(destPath);
    } catch (_) {
      /* không tồn tại → bỏ qua */
    }

    const src = new Database(dbFile, { fileMustExist: true });
    try {
      src.pragma('busy_timeout = 15000');
      src.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }
  }

  async function createBackup() {
    const backupDir = path.join(__dirname, '..', '..', 'backup');
    const now = new Date();
    const today = now.toISOString().split('T')[0];
    const hour = String(now.getHours()).padStart(2, '0');
    const minute = String(now.getMinutes()).padStart(2, '0');

    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const timestamp = `${today}-${hour}${minute}`;
    const backupFile = path.join(backupDir, `backup-${timestamp}.db`);

    try {
      // ⚠️ KHÔNG dùng `fs.copyFile(dbPath, ...)` khi DB ở chế độ WAL!
      //   → Dùng `VACUUM INTO`: tạo file mới chứa TOÀN BỘ dữ liệu đã commit,
      //     tự gộp WAL, không ảnh hưởng DB đang chạy.
      await createConsistentBackup(backupFile);

      // === Integrity check: try to open backup with SQLite ===
      let integrityOk = false;
      try {
        const BackupDb = require('better-sqlite3');
        const testDb = new BackupDb(backupFile, { readonly: true });
        const result = testDb.prepare('PRAGMA integrity_check').get();
        testDb.close();
        integrityOk = result && result.integrity_check === 'ok';
      } catch (_) {
        const stat = await fs.promises.stat(backupFile);
        integrityOk = stat.size > 10 * 1024;
      }

      if (!integrityOk) {
        logger.warn(`Backup file may be corrupted: ${backupFile}, attempting re-create...`);
        const corruptPath = backupFile.replace('.db', '.corrupt.db');
        try {
          await fs.promises.rename(backupFile, corruptPath);
        } catch (_) {}
        try {
          await fs.promises.unlink(corruptPath);
        } catch (_) {}
        // Tạo lại bằng VACUUM INTO (không copy thô để tránh thiếu dữ liệu WAL)
        await createConsistentBackup(backupFile);
        logger.info('Backup re-created successfully');
      }

      logger.info(`Auto backup: backup-${timestamp}.db (integrity: ${integrityOk ? 'OK' : 'RECHECKED'})`);
      cleanupOldBackupsAsync(backupDir);
      return { success: true, file: backupFile, integrity: integrityOk };
    } catch (e) {
      logger.error('Backup failed', { error: e.message });
      // Cảnh báo chủ quán (chống spam theo ops_alert_cooldown_seconds).
      try {
        const OpsAlertService = require('../services/OpsAlertService');
        await OpsAlertService.sendOpsAlert({
          key: 'backup-nightly',
          text: `🚨 BeerPOS: SAO LƯU ĐÊM THẤT BẠI — ${e.message}. Kiểm tra thư mục backup ngay.`,
        });
      } catch (_) {
        /* cảnh báo lỗi không được làm hỏng luồng backup */
      }
      return { success: false, error: e.message };
    }
  }

  async function cleanupOldBackupsAsync(backupDir) {
    try {
      const { pruneBackupDir } = require('../utils/backupRetention');
      pruneBackupDir(backupDir);
    } catch (e) {
      logger.error('Cleanup error', { error: e.message });
    }
  }

  cron.schedule('0 23 * * *', async () => {
    await createBackup();
  }, TZ);

  // ==================== WAL CHECKPOINT (keep WAL file small) ====================
  cron.schedule('0 */6 * * *', async () => {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      logger.info('WAL checkpoint completed (TRUNCATE mode)');
    } catch (e) {
      logger.error('WAL checkpoint failed', { error: e.message });
    }
  }, TZ);

  // ==================== MONTHLY REWARDS RESET (B17) ====================
  // Chạy 00:05 ngày 1 hàng tháng: tạo customer_monthly_stats row cho tháng mới
  // để đảm bảo đồng bộ purchased_liters, reward_claimed đúng cho mỗi khách.
  cron.schedule('12 0 1 * *', async () => {
    try {
      const { PromotionService } = require('../../src/services');
      if (PromotionService && typeof PromotionService.resetMonthlyRewards === 'function') {
        PromotionService.resetMonthlyRewards();
        logger.info('Monthly rewards reset completed');
      } else {
        logger.warn('PromotionService.resetMonthlyRewards not available');
      }
    } catch (e) {
      logger.error('Monthly rewards reset failed', { error: e.message });
    }
  }, TZ);

  // ==================== DELIVERY DAY-ROLLOVER LOCK (đóng dấu đối soát) ========
  // Nghiệp vụ (2026-12-03): "đối soát khoá khi sang ngày mới, không phải khoá
  // mỗi khi chốt đơn".
  //
  // → Khi sang ngày mới, mọi phiếu giao của NGÀY HÔM TRƯỚC được đóng dấu
  //   đối soát (`reconciled_at`) → số liệu khoá lại, chỉ quản lý mới sửa.
  //
  // Cron chạy lúc 00:05 giờ VN (sau nửa đêm → ngày mới đã bắt đầu).
  // Idempotent: chỉ đóng dấu phiếu CHƯA có `reconciled_at`.
  cron.schedule('5 0 * * *', async () => {
    try {
      const DeliveryService = require('../services/DeliveryService');
      const result = DeliveryService.lockPreviousDayDeliveries({ actor: 'system' });
      if (result && result.locked > 0) {
        logger.info('[DELIVERY] Day rollover — đã đóng dấu đối soát phiếu ngày hôm trước', {
          date: result.date,
          locked: result.locked,
        });
      }
    } catch (e) {
      logger.error('[DELIVERY] Day rollover lock error', { error: e.message });
    }
  }, TZ);

  // ==================== PRE-ORDER RELEASE (đặt hàng trước) ====================
  // Đơn đặt trước (Admin tạo cho ngày giao mong muốn) được đẩy vào giao hàng
  // lúc 07:00 sáng của NGÀY GIAO. Lúc đó: ghi nhận doanh thu, gán tài xế theo
  // khu vực, tạo phiếu giao + báo tài xế (Socket.IO + Web Push).
  //
  // Vì giờ đẩy có thể đổi trong UI mà không cần restart server, cron chạy mỗi
  // phút và so sánh với giờ đã cấu hình (`settings.preorder_release_hour`,
  // mặc định 07). Idempotent: chỉ xử lý đơn còn `preorder_status = 'SCHEDULED'`.
  cron.schedule('* * * * *', async () => {
    try {
      const PreOrderService = require('../services/PreOrderService');
      const hour = PreOrderService.getReleaseHour();
      const now = new Date();
      // Giờ Việt Nam (server đã set TZ=Asia/Ho_Chi_Minh, nhưng tính lại cho chắc).
      const vnHour = Number(
        new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(11, 13)
      );
      if (vnHour !== hour) return;

      const result = await PreOrderService.releaseDuePreOrders({});
      if (result.total > 0) {
        logger.info('[PRE-ORDER] Release done', {
          date: result.date,
          total: result.total,
          released: result.released,
          failed: result.failed,
        });
      }
    } catch (e) {
      logger.error('[PRE-ORDER] Release cron error', { error: e.message });
    }
  }, TZ);

  // ==================== DAILY REPORT NOTIFY (Zalo/Telegram) ====================
  // Gửi báo cáo bán hàng tự động mỗi tối theo giờ cấu hình trong
  // `settings.report_notify_time` (mặc định 21:30, giờ VN).
  //
  // Vì giờ gửi có thể đổi trong UI mà không cần restart server, cron chạy mỗi
  // phút và so sánh với giờ đã cấu hình. Cơ chế chống gửi trùng nằm ở
  // `ReportNotifyService.hasSent()` → lịch sử bảng `report_notifications`.
  cron.schedule('* * * * *', async () => {
    try {
      const ReportNotifyService = require('../services/ReportNotifyService');
      if (!ReportNotifyService.shouldRunNow()) return;
      await ReportNotifyService.runScheduledDailyReport();
    } catch (e) {
      logger.error('Daily report notify cron error', { error: e.message });
    }
  }, TZ);

  // ==================== SEPAY AUTO-POLL (tự động gạch nợ) ====================
  // Webhook `POST /webhook/sepay` là đường CHÍNH (real-time ~ vài giây).
  // Nhưng nếu webhook chưa cấu hình / cấu hình sai / SePay gửi lỗi → hệ thống
  // sẽ không tự gạch nợ, buộc nhân viên bấm tay "🔄 Đối soát tay (API)".
  //
  // Cron này là LƯỚI AN TOÀN: mỗi N phút (mặc định 5) tự gọi API SePay lấy giao
  // dịch mới → lưu → gạch nợ tự động. Idempotent theo `sepay_id` UNIQUE nên
  // chạy song song với webhook vẫn an toàn (không gạch 2 lần).
  //
  // Chu kỳ đọc từ `sepay_settings.auto_poll_interval_min` → có thể đổi trong
  // UI (tab 🏦 Sepay) mà không cần restart server.
  cron.schedule('* * * * *', async () => {
    try {
      const DebtSepayService = require('../services/debt/DebtSepayService');
      const settings = DebtSepayService.getSettings();

      // Chưa cấu hình API token → bỏ qua im lặng (không spam log).
      if (!settings.apiToken) return;
      if (!settings.autoPollEnabled) return;

      // Chỉ chạy khi tới chu kỳ (cron chạy mỗi phút).
      const intervalMin = Math.max(1, Number(settings.autoPollIntervalMin) || 5);
      const nowMin = Math.floor(Date.now() / 60000);
      if (nowMin % intervalMin !== 0) return;

      const result = await DebtSepayService.autoReconcile();
      if (!result || !result.success) {
        if (result && result.reason !== 'NO_API_TOKEN' && result.reason !== 'LOCKED') {
          logger.warn('[SEPAY] auto-poll chưa hoàn tất', {
            reason: result && result.reason,
            error: result && result.error,
          });
        }
        return;
      }

      // Realtime — báo admin vừa có giao dịch được gạch nợ
      if (result.added > 0 || result.settled > 0) {
        const io = socketServer.getIO();
        if (io) {
          io.to('admin').emit('debt:updated', { action: 'sepay_auto_poll' });
          io.to('admin').emit('sepay:received', {
            amount: 0,
            added: result.added,
            settled: result.settled,
            auto: true,
          });
        }
      }
    } catch (e) {
      logger.error('[SEPAY] auto-poll cron error', { error: e.message });
    }
  }, TZ);

  // ==================== ZALO OA TOKEN REFRESH ====================
  // Zalo OA access token chỉ sống 25 giờ, refresh token sống 3 tháng (dùng 1 lần).
  // Cron refresh mỗi ngày lúc 03:00 để token luôn sẵn sàng cho báo cáo tối.
  // Nếu chưa cấu hình OAuth v4 thì cron bỏ qua (không log cảnh báo mỗi ngày).
  cron.schedule('15 3 * * *', async () => {
    try {
      const row = db
        .prepare("SELECT value FROM settings WHERE key = 'zalo_oa_refresh_token'")
        .get();
      if (!row || !String(row.value || '').trim()) return; // chưa cấu hình → bỏ qua

      const NotificationService = require('../services/NotificationService');
      const result = await NotificationService.refreshZaloToken();
      if (!result.ok) {
        logger.error('[ZALO] Daily token refresh failed', { error: result.error });
      }
    } catch (e) {
      logger.error('Zalo token refresh cron error', { error: e.message });
    }
  }, TZ);

  // ==================== AUDIT LOG RETENTION (dọn log cũ) ====================
  // 3 bảng nhật ký (audit_logs, product_audit_log, keg_transactions_log) phình
  // vô hạn nếu không dọn → DB nặng, truy vấn lịch sử chậm dần.
  // Cron 03:30 mỗi đêm dọn theo policy trong settings:
  //   audit_log_retention_days (180) · stock_log_retention_days (365) · keg_log_retention_days (365)
  // Admin có thể đổi policy qua POST /api/audit-log/retention-policy.
  cron.schedule('30 3 * * *', async () => {
    try {
      const AuditRetentionService = require('../services/AuditRetentionService');
      const result = AuditRetentionService.runPurge();
      if (result.total > 0) {
        logger.info('Audit retention purge done', {
          total: result.total,
          ...result.deletedByTable,
        });
      }
    } catch (e) {
      logger.error('Audit retention purge cron error', { error: e.message });
    }
  }, TZ);

  // ==================== PROMO REMINDER SCAN (nhắc khuyến mãi cuối tháng) =====
  // 08:05 và 14:05 mỗi ngày: trong service chỉ quét đúng ngày còn 7 ngày cuối tháng,
  // khách đã tham gia khuyến mãi sản lượng tháng này (đã mua > 0L, chưa đạt 500L)
  // thì xếp 1 job duy nhất/tháng; gửi giãn cách 2–4 phút qua hàng đợi Zalo.
  cron.schedule('5 8,14 * * *', async () => {
    try {
      const PromoReminderService = require('../services/promo/PromoReminderService');
      if (!PromoReminderService.isEnabled()) return;
      const result = PromoReminderService.scanAndEnqueue({});
      if (result && result.enqueued > 0) {
        logger.info('[PROMO_REMINDER] Đã xếp tin nhắc khuyến mãi', { candidates: result.candidates, enqueued: result.enqueued });
      }
    } catch (e) {
      logger.error('[PROMO_REMINDER] scan cron error', { error: e.message });
    }
  }, TZ);

  return { createBackup };
};
