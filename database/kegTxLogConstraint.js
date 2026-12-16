'use strict';

/**
 * Bảng keg_transactions_log đã có CHECK đủ loại giao dịch thì không dựng lại.
 * Bản dựng dở (keg_transactions_log_new, 0 dòng) bị xóa. Có dòng thì giữ.
 */
function ensureKegTxLogConstraint(db, logger) {
  const log = logger || console;
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='keg_transactions_log'"
  ).get();
  const sql = (row && row.sql) || '';
  if (sql.includes("'sale_delete'")) {
    dropEmptyLeftover(db, log);
    return { migrated: false };
  }

  try {
    db.exec('DROP TABLE IF EXISTS keg_transactions_log_new');
    db.exec(`
      CREATE TABLE keg_transactions_log_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK(type IN ('deliver', 'collect', 'import', 'adjust', 'sell_empty', 'gift', 'lost', 'replacement', 'sale_delete')),
        quantity INTEGER NOT NULL,
        exchanged INTEGER DEFAULT 0,
        purchased INTEGER DEFAULT 0,
        customer_id INTEGER,
        customer_name TEXT,
        inventory_after INTEGER,
        empty_after INTEGER,
        holding_after INTEGER DEFAULT 0,
        lost_after INTEGER DEFAULT 0,
        note TEXT,
        date TEXT
      )
    `);
    db.exec(`
      INSERT INTO keg_transactions_log_new (
        id, type, quantity, exchanged, purchased, customer_id, customer_name,
        inventory_after, empty_after, holding_after, lost_after, note, date
      )
      SELECT id, type, quantity, exchanged, purchased, customer_id, customer_name,
        inventory_after, empty_after, holding_after, lost_after, note, date
      FROM keg_transactions_log
    `);
    db.exec('DROP TABLE keg_transactions_log');
    db.exec('ALTER TABLE keg_transactions_log_new RENAME TO keg_transactions_log');
    log.log('Migrated keg_transactions_log CHECK constraint');
    return { migrated: true };
  } catch (err) {
    dropEmptyLeftover(db, log);
    log.warn('keg_transactions_log constraint migration skipped: ' + (err && err.message));
    return { migrated: false, error: err && err.message };
  }
}

function dropEmptyLeftover(db, log) {
  const leftover = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='keg_transactions_log_new'"
  ).get();
  if (!leftover) return;
  const n = db.prepare('SELECT COUNT(*) AS n FROM keg_transactions_log_new').get().n;
  if (n === 0) {
    db.exec('DROP TABLE keg_transactions_log_new');
    log.log('Dropped empty keg_transactions_log_new');
    return;
  }
  log.warn('Kept keg_transactions_log_new because it still has rows: ' + n);
}

module.exports = { ensureKegTxLogConstraint };
