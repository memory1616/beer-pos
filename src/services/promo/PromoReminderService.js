/**
 * PromoReminderService — Nhắc khuyến mãi cuối tháng qua Zalo (PROMO_REMINDER)
 * Đúng ngày còn 7 ngày cuối tháng: quét khách đã tham gia khuyến mãi sản lượng
 * tháng này (đã nhập > 0L trong tháng, chưa đạt mốc TỔNG 500L), xếp 1 job/khách/tháng
 * vào hàng đợi bền vững với lịch gửi giãn cách
 * 2–4 phút/tin trong khung 08:00–20:30 VN. Trước khi gửi, worker kiểm tra lại:
 * khách đã đạt mốc giữa lúc chờ thì hủy tin, không gửi thừa.
 * Mặc định TẮT (promo_reminder_enabled='0' ở migration 086) tới khi
 * BeerZaloHub có template/policy PROMO_REMINDER.
 */
const db = require('../../../database');
const logger = require('../../utils/logger');
const { getSettingString } = require('../../utils/settings');
const promotionCalc = require('../promotionCalc');

const JOB_EVENT_TYPE = 'promo_reminder';
const VN_OFFSET_MS = 7 * 3600 * 1000;
// Chỉ gửi 1 lần duy nhất: đúng ngày còn 7 ngày để hết tháng.
const REMIND_DAYS_LEFT = 7;

function vnParts(date) {
  const d = new Date(new Date(date).getTime() + VN_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}
function fromVnParts({ year, month, day, hour = 8, minute = 0, second = 0 }) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - VN_OFFSET_MS);
}
function daysInMonth(year, month) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }
function daysLeftInMonth(date) {
  const p = vnParts(date);
  return daysInMonth(p.year, p.month) - p.day;
}
function isCreationMonthFor(customer, date) {
  if (!customer || !customer.created_at) return false;
  const c = vnParts(new Date(customer.created_at));
  const n = vnParts(date);
  return c.year === n.year && c.month === n.month;
}

function getConfig() {
  const num = (k, def) => { const v = parseInt(getSettingString(k, String(def)), 10); return Number.isFinite(v) ? v : def; };
  const gapMin = Math.max(0, num('promo_reminder_send_gap_min_seconds', 120));
  let gapMax = Math.max(0, num('promo_reminder_send_gap_max_seconds', 240));
  if (gapMax < gapMin) gapMax = gapMin;
  return {
    enabled: getSettingString('promo_reminder_enabled', '0') === '1',
    gapMinSeconds: gapMin,
    gapMaxSeconds: gapMax,
  };
}
function isEnabled() { return getConfig().enabled; }

function evaluateRewardForReminder(reward, opts = {}) {
  const yellowVolume = Number(reward && reward.yellowVolume) || 0;
  const blackVolume = Number(reward && reward.blackVolume) || 0;
  const totalLiters = Number(reward && (reward.totalVolume != null ? reward.totalVolume : reward.monthlyLiters)) || (yellowVolume + blackVolume) || 0;
  const hasSplit = yellowVolume > 0 || blackVolume > 0 || Math.abs((yellowVolume + blackVolume) - totalLiters) < 0.001;
  const progress = promotionCalc.getNextTierProgress(
    hasSplit ? yellowVolume : totalLiters,
    hasSplit ? blackVolume : 0,
    opts.thresholds || undefined
  );
  const litersToNext = progress.nextThreshold ? progress.litersToNext : 0;
  const nextReward = progress.nextThreshold ? progress.nextReward : 0;
  const currentReward = progress.currentReward;
  // Tham gia khuyến mãi sản lượng tháng = đã nhập > 0L trong tháng.
  // Đã đạt mốc 500L (không còn mốc kế) thì không nhắc nữa.
  const eligible = !opts.isCreationMonth && totalLiters > 0 && !!progress.nextThreshold && litersToNext > 0
    && nextReward > currentReward;
  return {
    eligible,
    nextThreshold: progress.nextThreshold || 0,
    litersToNext,
    totalLiters,
    nextReward,
    currentReward,
  };
}

function clampToSendWindow(date) {
  const p = vnParts(date);
  const mins = p.hour * 60 + p.minute + p.second / 60;
  if (mins < 8 * 60) return fromVnParts({ ...p, hour: 8, minute: 0, second: 0 });
  if (mins >= 20 * 60 + 30) {
    return fromVnParts({ year: p.year, month: p.month, day: p.day + 1, hour: 8, minute: 0, second: 0 });
  }
  return new Date(date);
}

/** Lịch gửi: tin đầu tại start (đã clamp khung giờ), các tin sau cách nhau ngẫu nhiên gapMin..gapMax giây. */
function buildSchedule(count, start, randomFn = Math.random, opts = {}) {
  const gapMin = opts.gapMinSeconds != null ? Number(opts.gapMinSeconds) : 120;
  const gapMax = opts.gapMaxSeconds != null ? Number(opts.gapMaxSeconds) : 240;
  const times = [];
  if (!count || count <= 0) return times;
  let cur = clampToSendWindow(start);
  times.push(cur);
  for (let i = 1; i < count; i++) {
    const gapSec = gapMin + (randomFn() * Math.max(0, gapMax - gapMin));
    cur = clampToSendWindow(new Date(cur.getTime() + gapSec * 1000));
    times.push(cur);
  }
  return times;
}

let _promoService = null;
function defaultRewardFn(customerId, year, month) {
  if (!_promoService) {
    const PS = require('../PromotionService');
    try { _promoService = new PS(); } catch (_) { _promoService = PS; }
  }
  return _promoService.calculateMonthlyRewardAt(customerId, { year, month });
}

function loadCustomers(customers) {
  if (Array.isArray(customers)) return customers;
  return db.prepare("SELECT id, name, promotion_enabled, archived, created_at FROM customers WHERE COALESCE(promotion_enabled,1)=1 AND COALESCE(archived,0)=0").all();
}

/**
 * Quét ứng viên và xếp job giãn cách. Trả {enqueued, jobIds, candidates, skipped}.
 * opts {now, customers, rewardFn(customer), randomFn}
 */
function scanAndEnqueue(opts = {}) {
  const cfg = getConfig();
  const now = opts.now ? new Date(opts.now) : new Date();
  const p = vnParts(now);
  const daysLeft = daysLeftInMonth(now);
  if (!cfg.enabled) return { enqueued: 0, jobIds: [], candidates: 0, skipped: 'DISABLED' };
  if (daysLeft !== REMIND_DAYS_LEFT) return { enqueued: 0, jobIds: [], candidates: 0, skipped: 'NOT_REMIND_DAY' };

  try {
    const NotificationJobService = require('../notify/NotificationJobService');
    const ProviderFactory = require('../notify/provider');
    const Phase2KWiring = require('../debt/Phase2KEventWiring');
    const { normalizeOccurredAt } = require('../notify/provider/BeerZaloHubEventBuilder');
    if (!Phase2KWiring.isPhase2kEventsEnabled()) return { enqueued: 0, jobIds: [], candidates: 0, skipped: 'EVENTS_DISABLED' };
    const providerName = String(ProviderFactory.getProviderName() || '').toLowerCase();
    if (providerName !== 'beer_zalo_hub') return { enqueued: 0, jobIds: [], candidates: 0, skipped: 'PROVIDER_NOT_BEERZALOHUB' };

    const rewardFn = opts.rewardFn || ((cust) => defaultRewardFn(cust.id, p.year, p.month));
    const randomFn = opts.randomFn || Math.random;
    const candidates = [];
    for (const cust of loadCustomers(opts.customers)) {
      if (!cust || !cust.id) continue;
      if (cust.promotion_enabled === 0 || cust.promotion_enabled === '0') continue;
      if (cust.archived === 1 || cust.archived === '1') continue;
      const reward = rewardFn(cust);
      const ev = evaluateRewardForReminder(reward, {
        isCreationMonth: isCreationMonthFor(cust, now),
      });
      if (!ev.eligible) continue;
      candidates.push({ cust, ev });
    }
    if (!candidates.length) return { enqueued: 0, jobIds: [], candidates: 0 };

    const schedule = buildSchedule(candidates.length, now, randomFn, cfg);
    const jobIds = [];
    candidates.forEach((c, idx) => {
      const res = NotificationJobService.enqueueJob({
        customerId: c.cust.id,
        customerName: c.cust.name || null,
        transactionId: null,
        eventType: JOB_EVENT_TYPE,
        content: null,
        amount: 0, applied: 0, credit: 0,
        balanceBefore: null, balanceAfter: null,
        source: 'PROMO_REMINDER_SCAN',
        provider: ProviderFactory.getProviderName(),
        phase2kEventType: 'PROMO_REMINDER',
        occurredAt: normalizeOccurredAt(now),
        businessDate: `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`,
        note: null,
        promoYear: p.year,
        promoMonth: p.month,
        promoTotalLiters: c.ev.totalLiters,
        promoLitersToNext: c.ev.litersToNext,
        promoNextThreshold: c.ev.nextThreshold,
        promoNextReward: c.ev.nextReward,
        promoDaysLeft: daysLeft,
        nextRetryAt: schedule[idx].toISOString(),
      });
      if (res && res.success && res.jobId && !res.duplicate) jobIds.push(res.jobId);
    });
    logger.info('[PROMO_REMINDER] Quét xong', { candidates: candidates.length, enqueued: jobIds.length });
    return { enqueued: jobIds.length, jobIds, candidates: candidates.length };
  } catch (e) {
    logger.error('[PROMO_REMINDER] scan error', { error: e.message });
    return { enqueued: 0, jobIds: [], candidates: 0, error: e.message };
  }
}

/**
 * Kiểm tra lại ngay trước khi gửi. opts.reward cho test; mặc định tính lại
 * bằng PromotionService theo tháng của job.
 */
function revalidateJob(job, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const year = Number((job && job.promo_year) || vnParts(now).year);
  const month = Number((job && job.promo_month) || vnParts(now).month);
  let reward = opts.reward;
  let isCreation = !!opts.isCreationMonth;
  if (!reward) {
    const custId = job && job.customer_id;
    if (!custId) return { ok: false, reason: 'NO_CUSTOMER' };
    reward = defaultRewardFn(custId, year, month);
    try {
      const row = db.prepare('SELECT created_at FROM customers WHERE id=?').get(custId);
      isCreation = isCreationMonthFor(row || {}, new Date(Date.UTC(year, month - 1, 15)));
    } catch (_) {}
  }
  const ev = evaluateRewardForReminder(reward, { isCreationMonth: isCreation });
  if (!ev.eligible) return { ok: false, reason: 'NO_LONGER_ELIGIBLE', snapshot: null };
  const dLeft = daysLeftInMonth(new Date(Date.UTC(year, month - 1, vnParts(now).day)));
  return {
    ok: true,
    snapshot: {
      year, month,
      totalLiters: ev.totalLiters,
      litersToNext: ev.litersToNext,
      nextThreshold: ev.nextThreshold,
      nextReward: ev.nextReward,
      daysLeft: Math.max(0, dLeft),
    },
  };
}

module.exports = {
  JOB_EVENT_TYPE,
  getConfig, isEnabled,
  evaluateRewardForReminder, buildSchedule,
  scanAndEnqueue, revalidateJob,
};
