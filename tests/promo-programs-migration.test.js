const Database = require('better-sqlite3');
const migration = require('../database/migrations/082_promo_programs');

function freshDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE promotion_settings (
      id INTEGER PRIMARY KEY,
      new_shop_gold_buy INTEGER,
      new_shop_gold_free INTEGER
    );
    INSERT INTO promotion_settings (id, new_shop_gold_buy, new_shop_gold_free) VALUES (1, 10, 1);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT,
      archived INTEGER DEFAULT 0
    );
    CREATE TABLE sales (id INTEGER PRIMARY KEY, note TEXT);
  `);
  return db;
}

function program(db, code) {
  return db.prepare('SELECT * FROM promo_programs WHERE code = ?').get(code);
}

test('seed quán mới, thưởng tháng, và G8 khi đúng một sản phẩm', () => {
  const db = freshDb();
  db.prepare('INSERT INTO products (name, archived) VALUES (?, 0)').run('Bia Lon G8');
  migration.up(db);

  const shop = program(db, 'new_shop');
  expect(shop.kind).toBe('repeat');
  expect(shop.pay_timing).toBe('next_month');
  expect(shop.delivery).toBe('inside');
  expect(shop.customer_flag).toBe('new_shop_enabled');
  expect(shop.name).toBe('Quán mới');
  const shopTier = db.prepare('SELECT id FROM promo_tiers WHERE program_id = ?').get(shop.id);
  const shopBuy = db.prepare('SELECT * FROM promo_buy_lines WHERE tier_id = ?').get(shopTier.id);
  const shopGift = db.prepare('SELECT * FROM promo_gift_lines WHERE tier_id = ?').get(shopTier.id);
  expect(shopBuy.measure).toBe('keg_total');
  expect(shopBuy.quantity).toBe(10);
  expect(shopGift.beer_color).toBe('gold');
  expect(shopGift.quantity).toBe(1);

  const monthly = program(db, 'monthly_volume');
  expect(monthly.kind).toBe('keg_color');
  expect(monthly.delivery).toBe('inside');
  expect(monthly.customer_flag).toBe('reward_enabled');
  expect(monthly.name).toBe('Thưởng tháng');
  const thresholds = db.prepare(
    'SELECT threshold, reward FROM promo_color_thresholds WHERE program_id = ? ORDER BY sort_order'
  ).all(monthly.id);
  expect(thresholds).toEqual([
    { threshold: 300, reward: 20 },
    { threshold: 500, reward: 40 },
  ]);

  const g8 = program(db, 'bia_lon_g8');
  expect(g8.kind).toBe('repeat');
  expect(g8.pay_timing).toBe('immediate');
  expect(g8.delivery).toBe('extra');
  expect(g8.customer_flag).toBeNull();
  expect(g8.enabled).toBe(1);
  expect(g8.name).toBe('Bia Lon G8');
  const product = db.prepare("SELECT id FROM products WHERE name = 'Bia Lon G8'").get();
  const g8Tier = db.prepare('SELECT id FROM promo_tiers WHERE program_id = ?').get(g8.id);
  const g8Buy = db.prepare('SELECT * FROM promo_buy_lines WHERE tier_id = ?').get(g8Tier.id);
  const g8Gift = db.prepare('SELECT * FROM promo_gift_lines WHERE tier_id = ?').get(g8Tier.id);
  expect(g8Buy.quantity).toBe(20);
  expect(g8Buy.product_id).toBe(product.id);
  expect(g8Gift.quantity).toBe(1);
  expect(g8Gift.product_id).toBe(product.id);
});

test('G8 tắt khi không có hoặc có nhiều sản phẩm', () => {
  const none = freshDb();
  migration.up(none);
  expect(program(none, 'bia_lon_g8').enabled).toBe(0);
  const tier = none.prepare('SELECT id FROM promo_tiers WHERE program_id = ?').get(program(none, 'bia_lon_g8').id);
  expect(none.prepare('SELECT product_id FROM promo_buy_lines WHERE tier_id = ?').get(tier.id).product_id).toBeNull();

  const many = freshDb();
  many.prepare('INSERT INTO products (name, archived) VALUES (?, 0)').run('Bia Lon G8 A');
  many.prepare('INSERT INTO products (name, archived) VALUES (?, 0)').run('bia lon g8 b');
  migration.up(many);
  expect(program(many, 'bia_lon_g8').enabled).toBe(0);
});

test('chạy lại không nhân đôi và không đụng sales', () => {
  const db = freshDb();
  db.prepare('INSERT INTO sales (note) VALUES (?)').run('giữ');
  migration.up(db);
  migration.up(db);
  expect(db.prepare('SELECT COUNT(*) AS c FROM promo_programs').get().c).toBe(3);
  expect(db.prepare('SELECT note FROM sales').get().note).toBe('giữ');
});

test('runner 082 được xuất', () => {
  const runners = require('../database/migration');
  expect(typeof runners.runPromoProgramsMigration).toBe('function');
});
