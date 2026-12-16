const Database = require('better-sqlite3');
const { runMigrations, runAuditLogMigration } = require('../database/migration');

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
}

test('DB chưa có sales và auth_sessions không nâng version và không chặn audit_logs', () => {
  const db = new Database(':memory:');
  const result = runMigrations(db);

  expect(result.pending).toBe(true);
  expect(result.success).toBe(false);
  const versionRow = (() => {
    try {
      return db.prepare("SELECT value FROM sync_meta WHERE key = 'schema_version'").get();
    } catch (_) {
      return null;
    }
  })();
  expect(versionRow).toBeFalsy();

  const audit = runAuditLogMigration(db);
  expect(audit.success).toBe(true);
  expect(tableNames(db)).toContain('audit_logs');
  db.close();
});

test('khi đã có sales và auth_sessions thì 043 thêm role và ghi version', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE auth_sessions (
      token TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      last_active INTEGER NOT NULL
    );
    CREATE TABLE sales (id INTEGER PRIMARY KEY);
  `);

  const result = runMigrations(db);
  expect(result.success).toBe(true);
  const cols = db.prepare('PRAGMA table_info(auth_sessions)').all().map((col) => col.name);
  expect(cols).toEqual(expect.arrayContaining(['role', 'app_user_id']));
  const version = db.prepare("SELECT value FROM sync_meta WHERE key = 'schema_version'").get();
  expect(Number(version.value)).toBeGreaterThan(0);
  db.close();
});
