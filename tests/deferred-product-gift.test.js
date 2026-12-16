const Database = require('better-sqlite3');
const migration = require('../database/migrations/082_promo_programs');
const store = require('../src/services/PromoProgramStore');
const { quoteDeferredProductGifts, applyDeferredGifts, claimedProgramIds, recordDeferredClaims } = require('../src/services/deferredProductGift');
const { payoutFromPrograms } = require('../src/services/promoPayout');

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
    CREATE TABLE reward_history (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER,
      reward_tier TEXT,
      reward_liters INTEGER,
      reward_yellow_liters INTEGER,
      reward_black_liters INTEGER,
      note TEXT
    );
  `);
  migration.up(db);
  return db;
}

const customer = { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };

test('chương trình tháng sau tặng đúng sản phẩm, mua 40 theo mốc chỉ tặng 1', () => {
  const db = dbWithPrograms();
  const id = store.createProgram(db, {
    name: 'Tặng thùng tháng sau',
    kind: 'tier',
    pay_timing: 'next_month',
    delivery: 'extra',
    enabled: 1,
    tiers: [
      { rank: 1, buys: [{ measure: 'product', product_id: 8, quantity: 20 }], gifts: [{ product_id: 8, beer_color: null, quantity: 1 }] },
      { rank: 2, buys: [{ measure: 'product', product_id: 8, quantity: 40 }], gifts: [{ product_id: 8, beer_color: null, quantity: 1 }] },
    ],
  });
  const gifts = quoteDeferredProductGifts(db, {
    customer,
    earningYear: 2026,
    earningMonth: 12,
    measures: { productQty: { 8: 40 }, kegYellow: 0, kegBlack: 0, kegTotal: 0 },
    claimedProgramIds: [],
    isCreationMonth: false,
  });
  expect(gifts).toEqual([{ programId: id, productId: 8, quantity: 1, delivery: 'extra' }]);
  const applied = applyDeferredGifts([{ productId: 8, quantity: 10, paidQuantity: 10, price: 1000 }], gifts);
  expect(applied[0].paidQuantity).toBe(10);
  expect(applied[0].deliveredQuantity).toBe(11);
});

test('quà theo sản phẩm không bị cộng thành lít vàng', () => {
  const program = {
    enabled: 1,
    code: null,
    customer_flag: null,
    pay_timing: 'next_month',
    starts_on: null,
    ends_on: null,
    kind: 'repeat',
    tiers: [{
      rank: 1,
      buys: [{ measure: 'keg_total', product_id: null, quantity: 10 }],
      gifts: [{ product_id: 8, beer_color: null, quantity: 1 }],
    }],
  };
  const payout = payoutFromPrograms({
    programs: [program],
    customer,
    isCreationMonth: false,
    earningYear: 2026,
    earningMonth: 12,
    kegYellow: 10,
    kegBlack: 0,
  });
  expect(payout.yellowReward).toBe(0);
});

test('đã trả thì tháng sau không trả lại', () => {
  const db = dbWithPrograms();
  const id = store.createProgram(db, {
    name: 'Một lần',
    kind: 'repeat',
    pay_timing: 'next_month',
    delivery: 'inside',
    enabled: 1,
    tiers: [{
      rank: 1,
      buys: [{ measure: 'product', product_id: 8, quantity: 20 }],
      gifts: [{ product_id: 8, beer_color: null, quantity: 1 }],
    }],
  });
  recordDeferredClaims(db, 5, 12, 2026, 90, [id]);
  const gifts = quoteDeferredProductGifts(db, {
    customer,
    earningYear: 2026,
    earningMonth: 12,
    measures: { productQty: { 8: 20 }, kegYellow: 0, kegBlack: 0, kegTotal: 0 },
    claimedProgramIds: claimedProgramIds(db, 5, 12, 2026),
    isCreationMonth: false,
  });
  expect(gifts).toEqual([]);
  const again = quoteDeferredProductGifts(db, {
    customer,
    earningYear: 2026,
    earningMonth: 12,
    measures: { productQty: { 8: 20 }, kegYellow: 0, kegBlack: 0, kegTotal: 0 },
    claimedProgramIds: claimedProgramIds(db, 5, 12, 2026, 90),
    isCreationMonth: false,
  });
  expect(again[0].quantity).toBe(1);
});
