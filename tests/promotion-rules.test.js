const {
  evaluateRepeat,
  evaluateHighestTier,
  earningMonthInWindow,
  instantInWindow,
  programApplies,
} = require('../src/services/promotionRules');

function measures(productId, qty) {
  return { productQty: { [productId]: qty }, kegYellow: 0, kegBlack: 0, kegTotal: 0 };
}

function kegMeasures(total) {
  return { productQty: {}, kegYellow: 0, kegBlack: 0, kegTotal: total };
}

function flags(on) {
  return { promotion_enabled: on, new_shop_enabled: on, reward_enabled: on };
}

const openMonth = { isCreationMonth: true, orderDate: null, earningYear: 2026, earningMonth: 12 };

test('20 thùng tặng 1, 19 tặng 0, 45 tặng 2', () => {
  const tier = {
    buys: [{ measure: 'product', productId: 8, quantity: 20 }],
    gifts: [{ productId: 8, beerColor: null, quantity: 1 }],
  };
  expect(evaluateRepeat(tier, measures(8, 20)).times).toBe(1);
  expect(evaluateRepeat(tier, measures(8, 19)).gifts).toEqual([]);
  expect(evaluateRepeat(tier, measures(8, 45)).gifts[0].quantity).toBe(2);
});

test('mua 10 A và 5 B, chỉ đủ B một lần thì tặng 1', () => {
  const tier = {
    buys: [
      { measure: 'product', productId: 1, quantity: 10 },
      { measure: 'product', productId: 2, quantity: 5 },
    ],
    gifts: [{ productId: 3, beerColor: null, quantity: 1 }],
  };
  const got = evaluateRepeat(tier, {
    productQty: { 1: 20, 2: 5 },
    kegYellow: 0,
    kegBlack: 0,
    kegTotal: 0,
  });
  expect(got.times).toBe(1);
});

test('mốc 500 không cộng mốc 300', () => {
  const tiers = [
    {
      rank: 1,
      buys: [{ measure: 'keg_total', productId: null, quantity: 300 }],
      gifts: [{ productId: null, beerColor: 'gold', quantity: 20 }],
    },
    {
      rank: 2,
      buys: [{ measure: 'keg_total', productId: null, quantity: 500 }],
      gifts: [{ productId: null, beerColor: 'gold', quantity: 40 }],
    },
  ];
  expect(evaluateHighestTier(tiers, kegMeasures(500)).gifts[0].quantity).toBe(40);
  expect(evaluateHighestTier(tiers, kegMeasures(299)).tier).toBeNull();
});

test('hết hạn 31/12 vẫn nhận sản lượng tháng 12', () => {
  expect(earningMonthInWindow(2026, 12, null, '2026-12-31')).toBe(true);
  expect(earningMonthInWindow(2027, 1, null, '2026-12-31')).toBe(false);
  expect(instantInWindow('2026-12-31', null, '2026-12-31')).toBe(true);
  expect(instantInWindow('2027-01-01', null, '2026-12-31')).toBe(false);
});

test('tắt khuyến mãi khách thì G8 không áp', () => {
  const g8 = {
    enabled: 1,
    code: 'bia_lon_g8',
    customerFlag: null,
    payTiming: 'immediate',
    startsOn: null,
    endsOn: null,
  };
  expect(programApplies(g8, {
    promotion_enabled: 0,
    new_shop_enabled: 1,
    reward_enabled: 1,
  }, {
    isCreationMonth: false,
    orderDate: '2026-12-16',
    earningYear: null,
    earningMonth: null,
  })).toBe(false);
});

test('tháng mở quán chỉ quán mới, tháng sau chỉ thưởng sản lượng', () => {
  const shop = {
    enabled: 1,
    code: 'new_shop',
    customerFlag: 'new_shop_enabled',
    payTiming: 'next_month',
    startsOn: null,
    endsOn: null,
  };
  const monthly = {
    enabled: 1,
    code: 'monthly_volume',
    customerFlag: 'reward_enabled',
    payTiming: 'next_month',
    startsOn: null,
    endsOn: null,
  };
  expect(programApplies(shop, flags(1), openMonth)).toBe(true);
  expect(programApplies(monthly, flags(1), openMonth)).toBe(false);
  expect(programApplies(monthly, flags(1), { ...openMonth, isCreationMonth: false })).toBe(true);
});
