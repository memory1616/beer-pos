/**
 * Migration 084 — Khách tiềm năng từ landing + nhật ký cảnh báo vận hành.
 *
 * ADDITIVE — chỉ tạo 2 bảng mới, không đụng dữ liệu hiện có:
 *   - landing_leads: form "nhận báo giá" trên biatuoitayninh.store.
 *     Lead KHÔNG tự thành khách — admin bấm chuyển đổi mới tạo customers.
 *   - ops_alerts: mốc gửi cảnh báo vận hành cuối cùng theo khoá sự cố,
 *     dùng để chống spam (mặc định 1 lần/giờ cho cùng 1 sự cố).
 *
 * Rollback best-effort: DROP 2 bảng.
 */

const migration = {
  id: 84,
  name: 'landing_leads_ops_alerts',

  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS landing_leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        store_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        area TEXT,
        volume TEXT,
        note TEXT,
        source TEXT NOT NULL DEFAULT 'landing',
        status TEXT NOT NULL DEFAULT 'new'
          CHECK (status IN ('new', 'contacted', 'converted', 'dismissed')),
        converted_customer_id INTEGER REFERENCES customers(id),
        converted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_landing_leads_status_created
        ON landing_leads(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_landing_leads_phone_created
        ON landing_leads(phone, created_at DESC);

      CREATE TABLE IF NOT EXISTS ops_alerts (
        alert_key TEXT PRIMARY KEY,
        last_sent_at INTEGER NOT NULL,
        last_text TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  },

  down: (db) => {
    db.exec(`
      DROP INDEX IF EXISTS idx_landing_leads_phone_created;
      DROP INDEX IF EXISTS idx_landing_leads_status_created;
      DROP TABLE IF EXISTS landing_leads;
      DROP TABLE IF EXISTS ops_alerts;
    `);
  },
};

module.exports = migration;
