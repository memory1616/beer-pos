/**
 * Migration 088: Gỡ hoàn toàn BeerPOS Zalo Gateway (cổng 3100) khỏi cấu hình runtime.
 * - debt_notify_provider='gateway' -> 'beer_zalo_hub'
 * - Xoá settings notify_gateway_url / notify_gateway_api_key / notify_gateway_timeout_ms / notify_gateway_max_length
 * - Job queued/retry của gateway: có phase2k_event_type -> chuyển sang beer_zalo_hub;
 *   không có dữ liệu sự kiện -> đánh dấu failed (không gửi lại qua kênh đã gỡ).
 * Lịch sử đã gửi trong debt_notifications giữ nguyên.
 */
const migration = {
  id: 88,
  name: 'remove_beerpos_zalo_gateway',
  up: (db) => {
    const log = (m) => { try { console.log(`[MIGRATION 088] ${m}`); } catch (_) {} };
    const hasTable = (name) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (hasTable('settings')) {
      db.prepare(`UPDATE settings SET value='beer_zalo_hub' WHERE key='debt_notify_provider' AND value='gateway'`).run();
      db.prepare(`DELETE FROM settings WHERE key IN ('notify_gateway_url','notify_gateway_api_key','notify_gateway_timeout_ms','notify_gateway_max_length')`).run();
      log('Đã chuyển cấu hình gateway cũ sang BeerZaloHub và xoá setting của gateway.');
    }
    if (hasTable('debt_notification_jobs')) {
      const cols = db.prepare(`PRAGMA table_info(debt_notification_jobs)`).all().map((c) => c.name);
      const hasP2k = cols.includes('phase2k_event_type');
      if (hasP2k) {
        const conv = db.prepare(`UPDATE debt_notification_jobs SET provider='beer_zalo_hub' WHERE status IN ('queued','retry') AND provider='gateway' AND phase2k_event_type IS NOT NULL`).run();
        if (conv && conv.changes) log(`Đã chuyển ${conv.changes} job gateway có dữ liệu sự kiện sang beer_zalo_hub.`);
      }
      const fail = db.prepare(`UPDATE debt_notification_jobs SET status='failed', last_error='Provider gateway đã bị gỡ (migration 088) - job không có dữ liệu sự kiện BeerZaloHub', locked_until=NULL, locked_by=NULL WHERE status IN ('queued','retry') AND provider='gateway'`).run();
      if (fail && fail.changes) log(`Đã đánh dấu failed ${fail.changes} job gateway không đủ dữ liệu để chuyển kênh.`);
    }
  },
  down: (db) => {
    const log = (m) => { try { console.log(`[MIGRATION 088 down] ${m}`); } catch (_) {} };
    log('Không khôi phục gateway cũ (chủ ý gỡ vĩnh viễn).');
  },
};
module.exports = migration;
