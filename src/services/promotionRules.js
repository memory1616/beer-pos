function idOf(line) {
  if (!line) return null;
  return line.productId != null ? line.productId : line.product_id;
}

function measureOf(line, measures) {
  const bag = measures || {};
  if (line.measure === 'product') {
    const qty = bag.productQty && bag.productQty[idOf(line)];
    return Math.max(0, Number(qty) || 0);
  }
  if (line.measure === 'keg_yellow') return Math.max(0, Number(bag.kegYellow) || 0);
  if (line.measure === 'keg_black') return Math.max(0, Number(bag.kegBlack) || 0);
  if (line.measure === 'keg_total') return Math.max(0, Number(bag.kegTotal) || 0);
  return 0;
}

function scaleGifts(gifts, times) {
  if (!times) return [];
  return (gifts || []).map((gift) => ({
    productId: idOf(gift),
    beerColor: gift.beerColor != null ? gift.beerColor : gift.beer_color,
    quantity: gift.quantity * times,
  }));
}

function buyTimes(buys, measures) {
  if (!buys || buys.length === 0) return 0;
  let times = Infinity;
  for (const line of buys) {
    const need = Number(line.quantity) || 0;
    if (need <= 0) return 0;
    times = Math.min(times, Math.floor(measureOf(line, measures) / need));
  }
  return Number.isFinite(times) ? times : 0;
}

function evaluateRepeat(tier, measures) {
  const times = buyTimes(tier && tier.buys, measures);
  return { times, gifts: scaleGifts(tier && tier.gifts, times) };
}

function tierMet(tier, measures) {
  const buys = (tier && tier.buys) || [];
  if (buys.length === 0) return false;
  return buys.every((line) => {
    const need = Number(line.quantity) || 0;
    return need > 0 && measureOf(line, measures) >= need;
  });
}

function evaluateHighestTier(tiers, measures) {
  const ordered = (tiers || []).slice().sort((a, b) => a.rank - b.rank);
  let winner = null;
  for (const tier of ordered) {
    if (tierMet(tier, measures)) winner = tier;
  }
  if (!winner) return { tier: null, gifts: [] };
  return { tier: winner, gifts: scaleGifts(winner.gifts, 1) };
}

function monthBounds(year, month) {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  return { start, end };
}

function earningMonthInWindow(year, month, startsOn, endsOn) {
  const { start, end } = monthBounds(year, month);
  if (endsOn && start > endsOn) return false;
  if (startsOn && end < startsOn) return false;
  return true;
}

function dateOnly(isoDate) {
  if (!isoDate) return null;
  return String(isoDate).slice(0, 10);
}

function instantInWindow(isoDate, startsOn, endsOn) {
  const day = dateOnly(isoDate);
  if (!day) return !startsOn && !endsOn;
  if (startsOn && day < startsOn) return false;
  if (endsOn && day > endsOn) return false;
  return true;
}

function flagOff(customer, flag) {
  if (!flag) return false;
  return customer && customer[flag] === 0;
}

function programApplies(program, customer, context) {
  const ctx = context || {};
  if (!program || program.enabled !== 1) return false;
  if (customer && customer.promotion_enabled === 0) return false;
  if (flagOff(customer, program.customerFlag)) return false;
  if (program.code === 'new_shop' && !ctx.isCreationMonth) return false;
  if (program.code === 'monthly_volume' && ctx.isCreationMonth) return false;
  if (program.payTiming === 'immediate') {
    return instantInWindow(ctx.orderDate, program.startsOn, program.endsOn);
  }
  if (program.payTiming === 'next_month') {
    return earningMonthInWindow(ctx.earningYear, ctx.earningMonth, program.startsOn, program.endsOn);
  }
  return true;
}

module.exports = {
  measureOf,
  evaluateRepeat,
  evaluateHighestTier,
  earningMonthInWindow,
  instantInWindow,
  programApplies,
};
