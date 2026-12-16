const Database = require('better-sqlite3');
const migration = require('../database/migrations/082_promo_programs');
const store = require('../src/services/PromoProgramStore');
const { quoteImmediateGifts, applyExtraGifts } = require('../src/services/immediateGift');

function dbWithG8() {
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
  const g8 = store.listPrograms(db).find((p) => p.code === 'bia_lon_g8');
  store.updateProgram(db, g8.id, {
    ...g8,
    enabled: 1,
    tiers: [{
      rank: 1,
      buys: [{ measure: 'product', product_id: 8, quantity: 20 }],
      gifts: [{ product_id: 8, beer_color: null, quantity: 1 }],
    }],
  });
  return db;
}

function line(qty, extra) {
  return {
    productId: 8,
    quantity: qty,
    paidQuantity: qty,
    deliveredQuantity: qty,
    rewardQuantity: 0,
    price: 10000,
    type: 'box',
    ...extra,
  };
}

const customer = { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };
const orderDate = '2026-12-16';

test('20 thùng tính tiền 20 giao 21, 45 giao 47', () => {
  const db = dbWithG8();
  const twenty = applyExtraGifts(line(20) && [line(20)], quoteImmediateGifts(db, { customer, orderDate, items: [line(20)] }));
  expect(twenty[0].paidQuantity).toBe(20);
  expect(twenty[0].deliveredQuantity).toBe(21);
  expect(twenty[0].rewardQuantity).toBe(1);
  expect(twenty[0].paidQuantity * twenty[0].price).toBe(200000);

  const fortyFive = applyExtraGifts([line(45)], quoteImmediateGifts(db, { customer, orderDate, items: [line(45)] }));
  expect(fortyFive[0].paidQuantity).toBe(45);
  expect(fortyFive[0].deliveredQuantity).toBe(47);
});

test('thùng tặng không sinh thêm quà', () => {
  const db = dbWithG8();
  const once = applyExtraGifts([line(20)], quoteImmediateGifts(db, { customer, orderDate, items: [line(20)] }));
  const again = quoteImmediateGifts(db, { customer, orderDate, items: once });
  expect(again[0].quantity).toBe(1);
});

test('sửa 40 thùng xuống 19 thì hết quà', () => {
  const db = dbWithG8();
  const gifts = quoteImmediateGifts(db, { customer, orderDate, items: [line(19)] });
  const applied = applyExtraGifts([line(19)], gifts);
  expect(gifts).toEqual([]);
  expect(applied[0].deliveredQuantity).toBe(19);
});

test('tắt khuyến mãi khách thì không tặng', () => {
  const db = dbWithG8();
  const gifts = quoteImmediateGifts(db, {
    customer: { promotion_enabled: 0, new_shop_enabled: 1, reward_enabled: 1 },
    orderDate,
    items: [line(20)],
  });
  expect(gifts).toEqual([]);
});

test('đơn vừa khấu trừ bình vừa mua 20 thùng vẫn tặng 1 thùng', () => {
  const db = dbWithG8();
  const items = [
    { productId: 3, quantity: 100, paidQuantity: 70, deliveredQuantity: 100, rewardQuantity: 30, price: 12000, type: 'keg' },
    line(20),
  ];
  const applied = applyExtraGifts(items, quoteImmediateGifts(db, { customer, orderDate, items }));
  expect(applied[1].deliveredQuantity).toBe(21);
  expect(applied[0].deliveredQuantity).toBe(100);
  expect(applied[0].paidQuantity).toBe(70);
});

test('tặng sản phẩm khác thì thêm dòng quà', () => {
  const db = dbWithG8();
  const g8 = store.listPrograms(db).find((p) => p.code === 'bia_lon_g8');
  store.updateProgram(db, g8.id, {
    ...g8,
    enabled: 1,
    tiers: [{
      rank: 1,
      buys: [{ measure: 'product', product_id: 8, quantity: 20 }],
      gifts: [{ product_id: 9, beer_color: null, quantity: 1 }],
    }],
  });
  const applied = applyExtraGifts([line(20)], quoteImmediateGifts(db, { customer, orderDate, items: [line(20)] }));
  expect(applied[0].paidQuantity).toBe(20);
  expect(applied[1].isRewardRow).toBe(true);
  expect(applied[1].price).toBe(0);
  expect(applied[1].paidQuantity).toBe(0);
  expect(applied[1].deliveredQuantity).toBe(1);
});

test('hai chương trình tặng liền cộng quà', () => {
  const db = dbWithG8();
  store.createProgram(db, {
    code: 'extra',
    name: 'Thêm',
    kind: 'repeat',
    pay_timing: 'immediate',
    delivery: 'extra',
    enabled: 1,
    customer_flag: null,
    sort_order: 4,
    tiers: [{
      rank: 1,
      buys: [{ measure: 'product', product_id: 8, quantity: 20 }],
      gifts: [{ product_id: 8, beer_color: null, quantity: 1 }],
    }],
  });
  const gifts = quoteImmediateGifts(db, { customer, orderDate, items: [line(20)] });
  expect(gifts).toEqual([{ productId: 8, quantity: 2 }]);
});

test('mốc cao nhất mua 40 chỉ tặng 1, không tặng 2', () => {
  const db = dbWithG8();
  const g8 = store.listPrograms(db).find((p) => p.code === 'bia_lon_g8');
  store.updateProgram(db, g8.id, {
    ...g8,
    enabled: 1,
    kind: 'tier',
    tiers: [
      { rank: 1, buys: [{ measure: 'product', product_id: 8, quantity: 20 }], gifts: [{ product_id: 8, beer_color: null, quantity: 1 }] },
      { rank: 2, buys: [{ measure: 'product', product_id: 8, quantity: 40 }], gifts: [{ product_id: 8, beer_color: null, quantity: 1 }] },
    ],
  });
  const gifts = quoteImmediateGifts(db, { customer, orderDate, items: [line(40)] });
  expect(gifts).toEqual([{ productId: 8, quantity: 1 }]);
});

test('quà tặng liền có ngày thì chỉ tặng trong khoảng', () => {
  const db = dbWithG8();
  const g8 = store.listPrograms(db).find((p) => p.code === 'bia_lon_g8');
  store.updateProgram(db, g8.id, { ...g8, enabled: 1, starts_on: '2026-12-01', ends_on: '2026-12-31' });
  const inside = quoteImmediateGifts(db, { customer, orderDate: '2026-12-16', items: [line(20)] });
  const outside = quoteImmediateGifts(db, { customer, orderDate: '2027-02-01', items: [line(20)] });
  const missing = quoteImmediateGifts(db, { customer, orderDate: null, items: [line(20)] });
  expect(inside).toEqual([{ productId: 8, quantity: 1 }]);
  expect(outside).toEqual([]);
  expect(missing).toEqual([]);
});
