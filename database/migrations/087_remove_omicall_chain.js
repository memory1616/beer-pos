/**
 * Migration 087: Gỡ hoàn toàn kênh cũ khỏi cấu hình runtime.
 * - debt_notify_provider: omicall/fallback/beer_zalo_hub_with_fallback -> beer_zalo_hub
 * - debt_notify_channel: omicall_zalo_personal -> beerzalo_hub_zalo_personal
 * - Xoá settings omicall_api_key / omicall_base_url / debt_notify_fallback_chain
 * - Job còn ở hàng đợi (queued) thuộc provider cũ -> beer_zalo_hub để worker xử lý tiếp.
 * Lịch sử đã gửi trong debt_notifications giữ nguyên (bằng chứng đối soát).
 */
const migration = {
  id: 87,
  name: 'remove_omicall_chain',
  up: (db) => {
    const log = (m) => { try { console.log(`[MIGRATION 087] ${m}`); } catch (_) {} };
    const hasTable = (name) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (hasTable('settings')) {
      db.prepare(`UPDATE settings SET value='beer_zalo_hub' WHERE key='debt_notify_provider' AND value IN ('omicall','fallback','beer_zalo_hub_with_fallback','beer_zalo_hub_with_fallback_chain')`).run();
      db.prepare(`UPDATE settings SET value='beerzalo_hub_zalo_personal' WHERE key='debt_notify_channel' AND value='omicall_zalo_personal'`).run();
      db.prepare(`DELETE FROM settings WHERE key IN ('omicall_api_key','omicall_base_url','debt_notify_fallback_chain')`).run();
      log('Đã chuyển cấu hình thông báo cũ sang BeerZaloHub và xoá setting của kênh đã gỡ.');
    }
    if (hasTable('debt_notification_jobs')) {
      const info = db.prepare(`UPDATE debt_notification_jobs SET provider='beer_zalo_hub' WHERE status='queued' AND provider IN ('omicall','fallback','beer_zalo_hub_with_fallback')`).run();
      if (info && info.changes) log(`Đã chuyển ${info.changes} job queued của provider cũ sang beer_zalo_hub.`);
    }
  },
  down: (db) => {
    const log = (m) => { try { console.log(`[MIGRATION 087 down] ${m}`); } catch (_) {} };
    log('Không khôi phục kênh cũ (chủ ý gỡ vĩnh viễn).');
  },
};
module.exports = migration;
