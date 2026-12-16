const { evaluateRepeat, programApplies } = require('./promotionRules');
const { calculatePromotion } = require('./promotionCalc');

function viewOf(program) {
  return {
    enabled: program.enabled,
    code: program.code,
    customerFlag: program.customer_flag,
    payTiming: program.pay_timing,
    startsOn: program.starts_on,
    endsOn: program.ends_on,
  };
}

function thresholdsOf(program) {
  const ordered = (program.colorThresholds || []).slice().sort((a, b) => a.sort_order - b.sort_order);
  if (ordered.length < 2) return null;
  return {
    lowThreshold: ordered[0].threshold,
    lowReward: ordered[0].reward,
    highThreshold: ordered[ordered.length - 1].threshold,
    highReward: ordered[ordered.length - 1].reward,
  };
}

function payoutFromPrograms({ programs, customer, isCreationMonth, earningYear, earningMonth, kegYellow, kegBlack }) {
  const context = { isCreationMonth, orderDate: null, earningYear, earningMonth };
  const measures = {
    productQty: {},
    kegYellow,
    kegBlack,
    kegTotal: (Number(kegYellow) || 0) + (Number(kegBlack) || 0),
  };
  let yellowReward = 0;
  let blackReward = 0;
  let mode = null;
  for (const program of programs || []) {
    if (!programApplies(viewOf(program), customer, context)) continue;
    if (program.kind === 'keg_color') {
      const thresholds = thresholdsOf(program);
      if (!thresholds) continue;
      const calc = calculatePromotion(kegYellow, kegBlack, thresholds);
      yellowReward += calc.yellowReward;
      blackReward += calc.blackReward;
      mode = calc.mode;
    } else if (program.kind === 'repeat' && program.tiers && program.tiers[0]) {
      const result = evaluateRepeat(program.tiers[0], measures);
      for (const gift of result.gifts) {
        if (gift.productId) continue;
        if (gift.beerColor === 'black') blackReward += gift.quantity;
        else if (gift.beerColor === 'gold') yellowReward += gift.quantity;
      }
      if (program.code === 'new_shop') mode = 'NEW_SHOP';
    }
  }
  return {
    yellowReward,
    blackReward,
    totalReward: yellowReward + blackReward,
    mode,
  };
}

module.exports = { payoutFromPrograms, thresholdsOf };
