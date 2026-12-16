/**
 * Migration 082 — chương trình khuyến mãi sửa được.
 * Thêm bảng và ba chương trình ban đầu. Không sửa đơn cũ.
 */

const migration = {
  id: 82,
  name: 'promo_programs',

  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS promo_programs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        pay_timing TEXT NOT NULL,
        delivery TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        starts_on TEXT,
        ends_on TEXT,
        customer_flag TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS promo_tiers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        program_id INTEGER NOT NULL,
        rank INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS promo_buy_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tier_id INTEGER NOT NULL,
        measure TEXT NOT NULL,
        product_id INTEGER,
        quantity REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS promo_gift_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tier_id INTEGER NOT NULL,
        product_id INTEGER,
        beer_color TEXT,
        quantity REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS promo_color_thresholds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        program_id INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        reward INTEGER NOT NULL,
        sort_order INTEGER NOT NULL
      );
    `);

    const exists = db.prepare('SELECT id FROM promo_programs WHERE code = ?');
    if (!exists.get('new_shop')) seedNewShop(db);
    if (!exists.get('monthly_volume')) seedMonthly(db);
    if (!exists.get('bia_lon_g8')) seedG8(db);
  },
};

function settingsRatio(db) {
  let row = null;
  const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='promotion_settings'").get();
  if (has) {
    row = db.prepare('SELECT new_shop_gold_buy, new_shop_gold_free FROM promotion_settings WHERE id = 1').get();
  }
  return {
    buy: row && row.new_shop_gold_buy ? Number(row.new_shop_gold_buy) : 10,
    free: row && row.new_shop_gold_free ? Number(row.new_shop_gold_free) : 1,
  };
}

function insertProgram(db, row) {
  const result = db.prepare(`
    INSERT INTO promo_programs
      (code, name, kind, pay_timing, delivery, enabled, customer_flag, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.code, row.name, row.kind, row.payTiming, row.delivery, row.enabled, row.customerFlag, row.sortOrder);
  return result.lastInsertRowid;
}

function seedNewShop(db) {
  const ratio = settingsRatio(db);
  const id = insertProgram(db, {
    code: 'new_shop',
    name: 'Quán mới',
    kind: 'repeat',
    payTiming: 'next_month',
    delivery: 'inside',
    enabled: 1,
    customerFlag: 'new_shop_enabled',
    sortOrder: 1,
  });
  const tier = db.prepare('INSERT INTO promo_tiers (program_id, rank) VALUES (?, 1)').run(id);
  db.prepare(
    'INSERT INTO promo_buy_lines (tier_id, measure, product_id, quantity) VALUES (?, ?, NULL, ?)'
  ).run(tier.lastInsertRowid, 'keg_total', ratio.buy);
  db.prepare(
    'INSERT INTO promo_gift_lines (tier_id, product_id, beer_color, quantity) VALUES (?, NULL, ?, ?)'
  ).run(tier.lastInsertRowid, 'gold', ratio.free);
}

function seedMonthly(db) {
  const id = insertProgram(db, {
    code: 'monthly_volume',
    name: 'Thưởng tháng',
    kind: 'keg_color',
    payTiming: 'next_month',
    delivery: 'inside',
    enabled: 1,
    customerFlag: 'reward_enabled',
    sortOrder: 2,
  });
  const insert = db.prepare(
    'INSERT INTO promo_color_thresholds (program_id, threshold, reward, sort_order) VALUES (?, ?, ?, ?)'
  );
  insert.run(id, 300, 20, 1);
  insert.run(id, 500, 40, 2);
}

function findG8(db) {
  const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='products'").get();
  if (!has) return [];
  return db.prepare(
    "SELECT id FROM products WHERE COALESCE(archived, 0) = 0 AND lower(name) LIKE '%bia lon g8%'"
  ).all();
}

function seedG8(db) {
  const matches = findG8(db);
  const productId = matches.length === 1 ? matches[0].id : null;
  const id = insertProgram(db, {
    code: 'bia_lon_g8',
    name: 'Bia Lon G8',
    kind: 'repeat',
    payTiming: 'immediate',
    delivery: 'extra',
    enabled: productId ? 1 : 0,
    customerFlag: null,
    sortOrder: 3,
  });
  const tier = db.prepare('INSERT INTO promo_tiers (program_id, rank) VALUES (?, 1)').run(id);
  db.prepare(
    'INSERT INTO promo_buy_lines (tier_id, measure, product_id, quantity) VALUES (?, ?, ?, 20)'
  ).run(tier.lastInsertRowid, 'product', productId);
  db.prepare(
    'INSERT INTO promo_gift_lines (tier_id, product_id, beer_color, quantity) VALUES (?, ?, NULL, 1)'
  ).run(tier.lastInsertRowid, productId);
}

module.exports = migration;
