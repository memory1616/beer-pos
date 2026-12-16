const PromoProgramStore = require('./PromoProgramStore');
const { evaluateRepeat, evaluateHighestTier, programApplies } = require('./promotionRules');

function paidOf(item) {
  if (item.paidQuantity == null) return Math.max(0, Number(item.quantity) || 0);
  return Math.max(0, Number(item.paidQuantity) || 0);
}

function quoteImmediateGifts(db, { customer, orderDate, items }) {
  let programs = [];
  try {
    programs = PromoProgramStore.listPrograms(db);
  } catch (e) {
    if (/no such table/i.test(e.message)) return [];
    throw e;
  }
  const context = {
    isCreationMonth: false,
    orderDate: orderDate || null,
    earningYear: null,
    earningMonth: null,
  };
  const buyer = customer || { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };
  const productQty = {};
  for (const item of items || []) {
    if (item.isRewardRow || item.isRewardOnly) continue;
    const id = item.productId;
    if (id == null) continue;
    productQty[id] = (productQty[id] || 0) + paidOf(item);
  }
  const measures = { productQty, kegYellow: 0, kegBlack: 0, kegTotal: 0 };
  const totals = new Map();
  for (const program of programs) {
    if (program.pay_timing !== 'immediate' || program.delivery !== 'extra') continue;
    const view = {
      enabled: program.enabled,
      code: program.code,
      customerFlag: program.customer_flag,
      payTiming: program.pay_timing,
      startsOn: program.starts_on,
      endsOn: program.ends_on,
    };
    if (!programApplies(view, buyer, context)) continue;
    const result = program.kind === 'tier'
      ? evaluateHighestTier(program.tiers, measures)
      : evaluateRepeat((program.tiers || [])[0], measures);
    for (const gift of result.gifts) {
      if (!gift.productId || gift.quantity <= 0) continue;
      totals.set(gift.productId, (totals.get(gift.productId) || 0) + gift.quantity);
    }
  }
  return [...totals.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

function applyExtraGifts(items, gifts) {
  const next = (items || []).map((item) => ({ ...item }));
  for (const gift of gifts || []) {
    const qty = Number(gift.quantity) || 0;
    if (qty <= 0) continue;
    const line = next.find((item) => item.productId === gift.productId && !item.isRewardRow && !item.isRewardOnly);
    if (line) {
      const paid = paidOf(line);
      const hadReward = (Number(line.rewardQuantity) || 0) > 0;
      line.paidQuantity = paid;
      line.rewardQuantity = (Number(line.rewardQuantity) || 0) + qty;
      line.deliveredQuantity = paid + line.rewardQuantity;
      if (!hadReward) line.rewardSource = 'IMMEDIATE_GIFT';
      continue;
    }
    next.push({
      productId: gift.productId,
      quantity: 0,
      paidQuantity: 0,
      price: 0,
      rewardQuantity: qty,
      deliveredQuantity: qty,
      isRewardRow: true,
      rewardSource: 'IMMEDIATE_GIFT',
    });
  }
  return next;
}

module.exports = { quoteImmediateGifts, applyExtraGifts, paidOf };
