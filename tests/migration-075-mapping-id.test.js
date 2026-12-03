/**
 * TEST — Migration 075: `mapping_id` trên `debt_customer_groups`
 * ─────────────────────────────────────────────────────────────────────────────
 * Quyết định đã duyệt (C2.7):
 *   - ADDITIVE: chỉ thêm CỘT nullable, KHÔNG sửa/xoá dữ liệu cũ.
 *   - Rollback giữ nguyên cột (SQLite không hỗ trợ DROP COLUMN trên mọi bản).
 *   - KHÔNG tạo FK xuyên hai database.
 *   - Idempotent: chạy lại không lỗi.
 *
 * ⚠️ Test chạy trên DB riêng (tests/setup.js copy sẵn) — KHÔNG chạm DB vận hành.
 */

const Database = require('better-sqlite3');

const migration = require('../database/migrations/075_add_mapping_id_to_customer_groups');

/**
 * Tạo một DB trống với đúng shape của `debt_customer_groups` (không cần dữ liệu
 * thật — migration chỉ quan tâm tới SCHEMA).
 */
function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE debt_customer_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      platform TEXT NOT NULL DEFAULT 'zalo_personal',
      group_id TEXT NOT NULL,
      group_name TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );
  `);
  return db;
}

function columns(db) {
  return db.pragma('table_info(debt_customer_groups)').map((c) => c.name);
}

describe('Migration 075 — mapping_id trên debt_customer_groups', () => {
  test('metadata đúng: id 75, tên add_mapping_id_to_customer_groups', () => {
    expect(migration.id).toBe(75);
    expect(migration.name).toBe('add_mapping_id_to_customer_groups');
    expect(typeof migration.up).toBe('function');
    expect(typeof migration.down).toBe('function');
  });

  test('thêm cột mapping_id khi chưa có', () => {
    const db = makeDb();
    expect(columns(db)).not.toContain('mapping_id');

    migration.up(db);

    expect(columns(db)).toContain('mapping_id');
    db.close();
  });

  test('cột mapping_id NULL và không có DEFAULT (dữ liệu cũ giữ nguyên)', () => {
    const db = makeDb();
    migration.up(db);

    const info = db.pragma('table_info(debt_customer_groups)').find((c) => c.name === 'mapping_id');
    expect(info).toBeTruthy();
    expect(info.type.toUpperCase()).toBe('TEXT');
    expect(info.notnull).toBe(0);
    expect(info.dflt_value).toBeNull();

    db.close();
  });

  test('dữ liệu cũ KHÔNG bị sửa/xoá', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status)
       VALUES (1, 'zalo_personal', 'g_1', 'Nhóm 1', 'active')`
    ).run();

    migration.up(db);

    const row = db.prepare('SELECT * FROM debt_customer_groups WHERE id = 1').get();
    expect(row).toBeTruthy();
    expect(row.customer_id).toBe(1);
    expect(row.group_id).toBe('g_1');
    expect(row.group_name).toBe('Nhóm 1');
    expect(row.status).toBe('active');
    // Dòng cũ chưa có mapping ở BeerZaloHub → NULL.
    expect(row.mapping_id).toBeNull();

    db.close();
  });

  test('IDEMPOTENT: chạy lại 2 lần không lỗi, không nhân bản cột', () => {
    const db = makeDb();

    migration.up(db);
    migration.up(db);

    const mappingCols = columns(db).filter((c) => c === 'mapping_id');
    expect(mappingCols).toHaveLength(1);

    db.close();
  });

  test('bảng debt_customer_groups chưa tồn tại → bỏ qua, không lỗi', () => {
    const db = new Database(':memory:');

    expect(() => migration.up(db)).not.toThrow();

    db.close();
  });

  test('rollback GIỮ NGUYÊN cột (không DROP COLUMN)', () => {
    const db = makeDb();
    migration.up(db);
    expect(columns(db)).toContain('mapping_id');

    migration.down(db);

    // Cột vẫn còn — đây là chính sách đã thống nhất với migration 074.
    expect(columns(db)).toContain('mapping_id');

    db.close();
  });

  test('rollback không xoá dữ liệu', () => {
    const db = makeDb();
    migration.up(db);

    db.prepare(
      `INSERT INTO debt_customer_groups (customer_id, platform, group_id, group_name, status, mapping_id)
       VALUES (7, 'zalo_personal', 'g_7', 'Nhóm 7', 'active', 'map-uuid-7')`
    ).run();

    migration.down(db);

    const row = db.prepare('SELECT * FROM debt_customer_groups WHERE id = 1').get();
    expect(row).toBeTruthy();
    expect(row.mapping_id).toBe('map-uuid-7');

    db.close();
  });

  test('KHÔNG tạo foreign key xuyên hai database', () => {
    const db = makeDb();
    migration.up(db);

    const info = db.pragma('table_info(debt_customer_groups)').find((c) => c.name === 'mapping_id');
    // Không FK ⇒ không có khóa ngoại nào trỏ tới cột này.
    expect(info).toBeTruthy();
    expect(db.pragma('foreign_key_list(debt_customer_groups)')).toEqual([]);

    db.close();
  });

  test('không đụng unique index / ràng buộc 1:1 của bảng gốc', () => {
    const db = makeDb();
    db.exec(`
      CREATE UNIQUE INDEX idx_debt_customer_groups_unique
        ON debt_customer_groups(platform, group_id)
    `);

    migration.up(db);

    // Index vẫn còn nguyên.
    const indexes = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_debt_customer_groups_unique'`)
      .get();
    expect(indexes).toBeTruthy();

    db.close();
  });
});
