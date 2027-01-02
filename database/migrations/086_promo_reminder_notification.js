/**
 * Migration 086: Nhắc khuyến mãi cuối tháng (PROMO_REMINDER)
 * ADDITIVE: cột số liệu khuyến mãi nullable trên debt_notification_jobs + settings.
 * Mặc định TẮT — chỉ bật sau khi BeerZaloHub có template/policy PROMO_REMINDER.
 */
const migration = {
  id: 86,
  name: 'promo_reminder_notification',
  up: (db) => {
    const log = (m) => { try { console.log(`[MIGRATION 086] ${m}`); } catch (_) {} };
    const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='debt_notification_jobs'").get();
    if (!hasTable) { log('Bảng debt_notification_jobs chưa tồn tại → bỏ qua.'); return; }
    const cols = db.prepare('PRAGMA table_info(debt_notification_jobs)').all().map((c) => c.name);
    const addCol = (name, ddl) => {
      if (!cols.includes(name)) { db.exec(`ALTER TABLE debt_notification_jobs ADD COLUMN ${name} ${ddl}`); cols.push(name); log(`  + debt_notification_jobs.${name}`); }
    };
    addCol('promo_year', 'INTEGER');
    addCol('promo_month', 'INTEGER');
    addCol('promo_total_liters', 'REAL');
    addCol('promo_liters_to_next', 'REAL');
    addCol('promo_next_threshold', 'REAL');
    addCol('promo_next_reward', 'REAL');
    addCol('promo_days_left', 'INTEGER');
    const seed = (k, v) => db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(k, v);
    seed('promo_reminder_enabled', '0');
    seed('promo_reminder_send_gap_min_seconds', '120');
    seed('promo_reminder_send_gap_max_seconds', '240');
    // Rule cũ (thiếu ≤150L trong 7 ngày cuối) đã bỏ — dọn key thừa nếu DB cũ còn.
    try { db.prepare("DELETE FROM settings WHERE key IN ('promo_reminder_max_liters_to_go','promo_reminder_window_days')").run(); } catch (_) {}
  },
  down: (db) => {
    ['promo_reminder_enabled','promo_reminder_send_gap_min_seconds','promo_reminder_send_gap_max_seconds']
      .forEach((k) => { try { db.prepare('DELETE FROM settings WHERE key = ?').run(k); } catch (_) {} });
  },
};
module.exports = migration;
