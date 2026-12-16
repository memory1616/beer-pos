const Database = require('better-sqlite3');
const migration = require('../database/migrations/082_promo_programs');
const store = require('../src/services/PromoProgramStore');

function dbWithPrograms() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE promotion_settings (
      id INTEGER PRIMARY KEY,
      new_shop_gold_buy INTEGER,
      new_shop_gold_free INTEGER
    );
    INSERT INTO promotion_settings (id, new_shop_gold_buy, new_shop_gold_free) VALUES (1, 10, 1);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, archived INTEGER DEFAULT 0);
    CREATE TABLE reward_history (id INTEGER PRIMARY KEY, note TEXT);
  `);
  db.prepare('INSERT INTO reward_history (note) VALUES (?)').run('tháng 12/2026');
  migration.up(db);
  return db;
}

test('liệt kê ba chương trình và sửa ngưỡng 500 thành 25', () => {
  const db = dbWithPrograms();
  const before = store.listPrograms(db).map((p) => p.code);
  expect(before).toEqual(['new_shop', 'monthly_volume', 'bia_lon_g8']);
  const monthly = store.listPrograms(db).find((p) => p.code === 'monthly_volume');
  store.updateProgram(db, monthly.id, {
    ...monthly,
    colorThresholds: [
      { threshold: 300, reward: 20, sort_order: 1 },
      { threshold: 500, reward: 25, sort_order: 2 },
    ],
  });
  const after = store.listPrograms(db).find((p) => p.code === 'monthly_volume');
  expect(after.colorThresholds[1].reward).toBe(25);
});

test('xóa G8 không xóa lịch sử thưởng', () => {
  const db = dbWithPrograms();
  const g8 = store.listPrograms(db).find((p) => p.code === 'bia_lon_g8');
  store.deleteProgram(db, g8.id);
  expect(store.listPrograms(db).map((p) => p.code)).toEqual(['new_shop', 'monthly_volume']);
  expect(db.prepare('SELECT COUNT(*) AS c FROM reward_history').get().c).toBe(1);
});

test('chương trình lặp với hai mốc bị từ chối', () => {
  const db = dbWithPrograms();
  const before = db.prepare('SELECT COUNT(*) AS c FROM promo_programs').get().c;
  expect(() => store.createProgram(db, {
    code: 'bad',
    name: 'Sai',
    kind: 'repeat',
    pay_timing: 'immediate',
    delivery: 'extra',
    enabled: 1,
    customer_flag: null,
    sort_order: 9,
    tiers: [
      { rank: 1, buys: [], gifts: [] },
      { rank: 2, buys: [], gifts: [] },
    ],
  })).toThrow();
  expect(db.prepare('SELECT COUNT(*) AS c FROM promo_programs').get().c).toBe(before);
});
