'use strict';

const Database = require('better-sqlite3');
const { ensureKegTxLogConstraint } = require('../database/kegTxLogConstraint');

function silent() {
  return { log() {}, warn() {} };
}

function liveSql(withSaleDelete) {
  const types = withSaleDelete
    ? "'deliver','collect','sale_delete'"
    : "'deliver','collect'";
  return `
    CREATE TABLE keg_transactions_log (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN (${types})),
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
      date TEXT,
      updated_at TEXT
    )
  `;
}

describe('ensureKegTxLogConstraint', () => {
  test('drops empty leftover when the live table already allows sale_delete', () => {
    const db = new Database(':memory:');
    db.exec(liveSql(true));
    db.prepare('INSERT INTO keg_transactions_log (type, quantity) VALUES (?, ?)').run('deliver', 2);
    db.exec(`
      CREATE TABLE keg_transactions_log_new (
        id INTEGER PRIMARY KEY,
        type TEXT,
        quantity INTEGER
      )
    `);

    const result = ensureKegTxLogConstraint(db, silent());

    expect(result.migrated).toBe(false);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='keg_transactions_log_new'").get()).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM keg_transactions_log').get().n).toBe(1);
    db.close();
  });

  test('keeps leftover rows instead of deleting them', () => {
    const db = new Database(':memory:');
    db.exec(liveSql(true));
    db.exec('CREATE TABLE keg_transactions_log_new (id INTEGER PRIMARY KEY, type TEXT, quantity INTEGER)');
    db.prepare('INSERT INTO keg_transactions_log_new (type, quantity) VALUES (?, ?)').run('deliver', 1);

    ensureKegTxLogConstraint(db, silent());

    expect(db.prepare('SELECT COUNT(*) AS n FROM keg_transactions_log_new').get().n).toBe(1);
    db.close();
  });

  test('rebuilds an old table and does not leave the temporary table', () => {
    const db = new Database(':memory:');
    db.exec(liveSql(false));
    db.prepare(
      'INSERT INTO keg_transactions_log (type, quantity, updated_at) VALUES (?, ?, ?)'
    ).run('deliver', 4, '2026-12-01');

    const result = ensureKegTxLogConstraint(db, silent());

    expect(result.migrated).toBe(true);
    expect(db.prepare('SELECT quantity FROM keg_transactions_log').get().quantity).toBe(4);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name='keg_transactions_log'").get().sql).toContain("'sale_delete'");
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='keg_transactions_log_new'").get()).toBeUndefined();
    db.close();
  });
});
