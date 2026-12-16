const Database = require('better-sqlite3');
const migration = require('../database/migrations/082_promo_programs');
const store = require('../src/services/PromoProgramStore');
const { payoutFromPrograms } = require('../src/services/promoPayout');

function programsFor(edit) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE promotion_settings (
      id INTEGER PRIMARY KEY,
      new_shop_gold_buy INTEGER,
      new_shop_gold_free INTEGER
    );
    INSERT INTO promotion_settings (id, new_shop_gold_buy, new_shop_gold_free) VALUES (1, 10, 1);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, archived INTEGER DEFAULT 0);
  `);
  migration.up(db);
  if (edit) edit(db);
  return { db, programs: store.listPrograms(db) };
}

const customer = { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };

test('tháng mở quán mua 300 lít chỉ tặng 30, không cộng mốc 20', () => {
  const { programs } = programsFor();
  const got = payoutFromPrograms({
    programs, customer, isCreationMonth: true, earningYear: 2026, earningMonth: 12, kegYellow: 300, kegBlack: 0,
  });
  expect(got.yellowReward).toBe(30);
  expect(got.blackReward).toBe(0);
});

test('350 vàng và 200 đen tặng 40 vàng', () => {
  const { programs } = programsFor();
  const got = payoutFromPrograms({
    programs, customer, isCreationMonth: false, earningYear: 2026, earningMonth: 11, kegYellow: 350, kegBlack: 200,
  });
  expect(got.yellowReward).toBe(40);
  expect(got.blackReward).toBe(0);
});

test('nâng mốc cao lên 600 thì 550 lít không còn 40', () => {
  const { programs } = programsFor((db) => {
    const monthly = store.listPrograms(db).find((p) => p.code === 'monthly_volume');
    store.updateProgram(db, monthly.id, {
      ...monthly,
      colorThresholds: [
        { threshold: 300, reward: 20, sort_order: 1 },
        { threshold: 600, reward: 40, sort_order: 2 },
      ],
    });
  });
  const got = payoutFromPrograms({
    programs, customer, isCreationMonth: false, earningYear: 2026, earningMonth: 11, kegYellow: 350, kegBlack: 200,
  });
  expect(got.yellowReward).toBe(20);
});

test('cờ khách tắt đúng chương trình', () => {
  const { programs } = programsFor();
  const monthlyOff = payoutFromPrograms({
    programs,
    customer: { ...customer, reward_enabled: 0 },
    isCreationMonth: false,
    earningYear: 2026,
    earningMonth: 11,
    kegYellow: 500,
    kegBlack: 0,
  });
  expect(monthlyOff.totalReward).toBe(0);
  const shopOff = payoutFromPrograms({
    programs,
    customer: { ...customer, new_shop_enabled: 0 },
    isCreationMonth: true,
    earningYear: 2026,
    earningMonth: 12,
    kegYellow: 300,
    kegBlack: 0,
  });
  expect(shopOff.totalReward).toBe(0);
});

test('ghi sản phẩm vàng lần đầu và không ghi đè', () => {
  const { db } = programsFor();
  store.rememberGiftProduct(db, 'new_shop', 'gold', 44);
  store.rememberGiftProduct(db, 'new_shop', 'gold', 99);
  expect(db.prepare('SELECT gold_product_id FROM promo_programs WHERE code = ?').get('new_shop').gold_product_id).toBe(44);
});
