const PromoProgramStore = require('./PromoProgramStore');
const { evaluateRepeat, evaluateHighestTier, programApplies } = require('./promotionRules');
const { applyExtraGifts } = require('./immediateGift');
const { PAID_QUANTITY_SQL } = require('./rewardDeduction');

function previousEarningMonth(now) {
  const date = now || new Date();
  const prev = new Date(date.getFullYear(), date.getMonth() - 1, 1);
  return { year: prev.getFullYear(), month: prev.getMonth() + 1 };
}

function beerColorOf(name) {
  const text = String(name || '').toLowerCase();
  return ['guinness', 'kilkenny', 'murphy', 'black', 'đen', 'smithwick'].some((word) => text.includes(word))
    ? 'black'
    : 'gold';
}

function loadEarningMeasures(db, customerId, year, month) {
  const rows = db.prepare(`
    SELECT si.product_id AS productId, p.type AS type, p.name AS name,
           SUM(${PAID_QUANTITY_SQL}) AS quantity
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
     WHERE s.customer_id = ?
       AND s.type = 'sale'
       AND COALESCE(s.archived, 0) = 0
       AND si.price > 0
       AND strftime('%Y', s.date) = ?
       AND strftime('%m', s.date) = ?
     GROUP BY si.product_id
  `).all(customerId, String(year), String(month).padStart(2, '0'));
  const measures = { productQty: {}, kegYellow: 0, kegBlack: 0, kegTotal: 0 };
  for (const row of rows) {
    const qty = Math.max(0, Number(row.quantity) || 0);
    measures.productQty[row.productId] = qty;
    if (row.type === 'keg') {
      if (beerColorOf(row.name) === 'black') measures.kegBlack += qty;
      else measures.kegYellow += qty;
      measures.kegTotal += qty;
    }
  }
  return measures;
}

function claimNote(programId, month, year, saleId) {
  return `Quà CT ${programId} kỳ ${month}-${year} đơn ${saleId}`;
}

function claimedProgramIds(db, customerId, month, year, exceptSaleId) {
  const rows = db.prepare(
    'SELECT note FROM reward_history WHERE customer_id = ? AND note LIKE ?'
  ).all(customerId, `Quà CT % kỳ ${month}-${year} đơn %`);
  const ids = [];
  for (const row of rows) {
    const match = /^Quà CT (\d+) kỳ /.exec(row.note || '');
    if (!match) continue;
    if (exceptSaleId != null && row.note.endsWith(` đơn ${exceptSaleId}`)) continue;
    ids.push(Number(match[1]));
  }
  return ids;
}

function quoteDeferredProductGifts(db, { customer, earningYear, earningMonth, measures, claimedProgramIds, isCreationMonth }) {
  let programs = [];
  try {
    programs = PromoProgramStore.listPrograms(db);
  } catch (e) {
    if (/no such table/i.test(e.message)) return [];
    throw e;
  }
  const claimed = new Set(claimedProgramIds || []);
  const context = {
    isCreationMonth: !!isCreationMonth,
    orderDate: null,
    earningYear,
    earningMonth,
  };
  const gifts = [];
  for (const program of programs) {
    if (program.pay_timing !== 'next_month' || program.kind === 'keg_color') continue;
    if (claimed.has(program.id)) continue;
    const view = {
      enabled: program.enabled,
      code: program.code,
      customerFlag: program.customer_flag,
      payTiming: program.pay_timing,
      startsOn: program.starts_on,
      endsOn: program.ends_on,
    };
    if (!programApplies(view, customer, context)) continue;
    const result = program.kind === 'tier'
      ? evaluateHighestTier(program.tiers, measures)
      : evaluateRepeat((program.tiers || [])[0], measures);
    for (const gift of result.gifts) {
      if (!gift.productId || gift.quantity <= 0) continue;
      gifts.push({
        programId: program.id,
        productId: gift.productId,
        quantity: gift.quantity,
        delivery: program.delivery === 'inside' ? 'inside' : 'extra',
      });
    }
  }
  return gifts;
}

function applyInsideGift(items, gift) {
  const next = items.map((item) => ({ ...item }));
  const qty = Number(gift.quantity) || 0;
  const line = next.find((item) => item.productId === gift.productId && !item.isRewardRow && !item.isRewardOnly);
  if (!line) {
    next.push({
      productId: gift.productId,
      quantity: 0,
      paidQuantity: 0,
      price: 0,
      rewardQuantity: qty,
      deliveredQuantity: qty,
      isRewardRow: true,
      rewardSource: 'DEFERRED_GIFT',
    });
    return next;
  }
  const ordered = Math.max(0, Number(line.quantity) || 0);
  const delivered = Math.max(ordered, qty);
  const paid = Math.max(0, ordered - qty);
  line.paidQuantity = paid;
  line.rewardQuantity = delivered - paid;
  line.deliveredQuantity = delivered;
  if (!line.rewardSource) line.rewardSource = 'DEFERRED_GIFT';
  return next;
}

function applyDeferredGifts(items, gifts) {
  let next = (items || []).map((item) => ({ ...item }));
  for (const gift of gifts || []) {
    if (gift.delivery === 'extra') next = applyExtraGifts(next, [gift]);
    else next = applyInsideGift(next, gift);
  }
  return next;
}

function recordDeferredClaims(db, customerId, month, year, saleId, programIds) {
  if (!customerId || !saleId) return;
  const insert = db.prepare(
    `INSERT INTO reward_history
       (customer_id, reward_tier, reward_liters, reward_yellow_liters, reward_black_liters, note)
     VALUES (?, 'DEFERRED_GIFT', 0, 0, 0, ?)`
  );
  const exists = db.prepare('SELECT 1 AS ok FROM reward_history WHERE customer_id = ? AND note = ?');
  for (const programId of new Set(programIds || [])) {
    const note = claimNote(programId, month, year, saleId);
    if (!exists.get(customerId, note)) insert.run(customerId, note);
  }
}

module.exports = {
  previousEarningMonth,
  loadEarningMeasures,
  claimedProgramIds,
  quoteDeferredProductGifts,
  applyDeferredGifts,
  recordDeferredClaims,
};
