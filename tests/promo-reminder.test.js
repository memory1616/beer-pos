/**
 * NHẮC KHUYẾN MÃI CUỐI THÁNG (PROMO_REMINDER)
 * Kiểm:
 *  1. Khách đã tham gia khuyến mãi sản lượng tháng này (đã nhập > 0L) → đủ điều kiện,
 *     không xét còn thiếu bao nhiêu lít tới mốc; đã đạt mốc 500L → không.
 *  2. Tháng tạo (NEW_CUSTOMER) → không nhắc sản lượng.
 *  3. Lịch gửi giãn 2–4 phút, nằm trong 08:00–20:30 (VN), không dồn tin.
 *  4. Scan 2 lần trong ngày nhắc (còn 7 ngày) → 1 job (idempotent theo tháng).
 *  5. Ngoài ngày còn đúng 7 ngày cuối tháng → không tạo job (gửi 1 lần duy nhất).
 *  6. Adapter dựng event PROMO_REMINDER deterministic, không rơi xuống công nợ;
 *     buildEvent() từ chối PROMO_REMINDER.
 *  7. Khách đạt mốc giữa lúc chờ gửi → revalidate hủy job, không gửi.
 */
process.env.NODE_ENV = 'test';
const db = require('../database');
const EventBuilder = require('../src/services/notify/provider/BeerZaloHubEventBuilder');
const { BeerZaloHubAdapter } = require('../src/services/notify/provider/BeerZaloHubAdapter');
const PromoReminderService = require('../src/services/promo/PromoReminderService');

jest.setTimeout(30000);

const SETTINGS = [
  'debt_notify_provider', 'beerzalohub_events_enabled', 'promo_reminder_enabled',
];
const saved = {};
const createdJobIds = [];
function setSetting(k, v) { db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(k, String(v)); }
function readJob(id) { return db.prepare('SELECT * FROM debt_notification_jobs WHERE id=?').get(id); }

// Số liệu thưởng giả lập trả bởi calculateMonthlyRewardAt
function rewardFake(over = {}) {
  return {
    totalVolume: 220, litersToNext: 80, nextTierLiters: 300, progressToNext: 73,
    mode: 'MIXED', totalReward: 0, nextTier: 'BONUS_20L', ...over,
  };
}
function cust(over = {}) { return { id: 910001, name: 'Quán Test', promotion_enabled: 1, archived: 0, created_at: '2024-01-01 00:00:00', ...over }; }

beforeAll(() => {
  SETTINGS.forEach((k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); saved[k] = r ? r.value : null; });
  setSetting('debt_notify_provider', 'beer_zalo_hub');
  setSetting('beerzalohub_events_enabled', '1');
  setSetting('promo_reminder_enabled', '1');
  // khách test thật trong DB (để enqueueJob/FK không lỗi)
  db.prepare(`INSERT OR REPLACE INTO customers (id,name,promotion_enabled,created_at) VALUES (910001,'Quán Test',1,'2024-01-01 00:00:00')`).run();
  db.prepare(`INSERT OR REPLACE INTO customers (id,name,promotion_enabled,created_at) VALUES (910002,'Quán Test2',1,'2024-01-01 00:00:00')`).run();
});
afterAll(() => {
  SETTINGS.forEach((k) => {
    if (saved[k] === null || saved[k] === undefined) db.prepare('DELETE FROM settings WHERE key=?').run(k);
    else setSetting(k, saved[k]);
  });
  for (const id of createdJobIds) {
    try { db.prepare('DELETE FROM debt_notifications WHERE job_id=?').run(id); db.prepare('DELETE FROM debt_notification_jobs WHERE id=?').run(id); } catch (_) {}
  }
  try { db.prepare('DELETE FROM customers WHERE id IN (910001,910002)').run(); } catch (_) {}
});

describe('evaluateRewardForReminder (thuần): chỉ mốc TỔNG 300L/500L)', () => {
  test('tổng 220 → thiếu 80 tới 300, thưởng 20', () => {
    const r = PromoReminderService.evaluateRewardForReminder(rewardFake(), { isCreationMonth: false });
    expect(r.eligible).toBe(true); expect(r.nextThreshold).toBe(300); expect(r.nextReward).toBe(20); expect(r.litersToNext).toBe(80);
  });
  test('đã tham gia (tổng > 0) thì đủ điều kiện dù thiếu bao nhiêu; tổng 149 hay 10 đều đủ', () => {
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 150 }), {}).eligible).toBe(true);
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 149 }), {}).eligible).toBe(true);
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 10 }), {}).eligible).toBe(true);
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 0 }), {}).eligible).toBe(false);
  });
  test('220 vàng + 220 đen (tổng 440) → thiếu 60 tới mốc 500, thưởng 40', () => {
    const r = PromoReminderService.evaluateRewardForReminder(rewardFake({
      yellowVolume: 220, blackVolume: 220, totalVolume: 440, totalReward: 20,
    }), {});
    expect(r.eligible).toBe(true);
    expect(r.nextThreshold).toBe(500);
    expect(r.litersToNext).toBe(60);
    expect(r.nextReward).toBe(40);
    expect(r.currentReward).toBe(20);
  });
  test('tổng ≥500 (500 vàng + 220 đen = 720) → đã đạt mốc cao nhất 500L, không nhắc', () => {
    const r = PromoReminderService.evaluateRewardForReminder(rewardFake({
      yellowVolume: 500, blackVolume: 220, totalVolume: 720, totalReward: 40,
    }), {});
    expect(r.eligible).toBe(false);
    expect(r.nextThreshold).toBe(0);
  });
  test('tổng đúng 500 → không nhắc', () => {
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 500 }), {}).eligible).toBe(false);
  });
  test('tháng tạo → không', () => {
    expect(PromoReminderService.evaluateRewardForReminder(rewardFake(), { isCreationMonth: true }).eligible).toBe(false);
  });
  test('tổng 460 → thiếu 40 tới 500, thưởng 40', () => {
    const r = PromoReminderService.evaluateRewardForReminder(rewardFake({ totalVolume: 460 }), {});
    expect(r.nextThreshold).toBe(500); expect(r.nextReward).toBe(40); expect(r.litersToNext).toBe(40);
  });
});

describe('buildSchedule (thuần): giãn 2–4 phút, khung 08:00–20:30 VN', () => {
  test('3 tin cách nhau >=120s và <=240s, giờ VN trong khung', () => {
    const start = new Date('2027-01-25T01:00:00.000Z'); // 08:00 VN
    const times = PromoReminderService.buildSchedule(3, start, () => 0.5);
    expect(times).toHaveLength(3);
    for (let i = 1; i < times.length; i++) {
      const gap = (times[i] - times[i - 1]) / 1000;
      expect(gap).toBeGreaterThanOrEqual(120); expect(gap).toBeLessThanOrEqual(240);
    }
    times.forEach((t) => { const h = new Date(t.getTime() + 7 * 3600e3).getUTCHours(); expect(h).toBeGreaterThanOrEqual(8); expect(h).toBeLessThanOrEqual(20); });
  });
  test('bắt đầu ngoài khung (21:00 VN) → dời sang 08:00 VN hôm sau', () => {
    const start = new Date('2027-01-25T14:00:00.000Z'); // 21:00 VN
    const times = PromoReminderService.buildSchedule(1, start, () => 0);
    const vn = new Date(times[0].getTime() + 7 * 3600e3);
    expect(vn.getUTCDate()).toBe(26); expect(vn.getUTCHours()).toBe(8);
  });
});

describe('scanAndEnqueue', () => {
  const inWindow = new Date('2027-01-24T01:05:00.000Z'); // còn đúng 7 ngày
  test('ngoài ngày còn 7 ngày (mùng 10, hoặc còn 6 ngày) → 0 job', () => {
    const r1 = PromoReminderService.scanAndEnqueue({
      now: new Date('2027-01-10T01:05:00.000Z'), customers: [cust()],
      rewardFn: () => rewardFake(), randomFn: () => 0,
    });
    expect(r1.enqueued).toBe(0);
    const r2 = PromoReminderService.scanAndEnqueue({
      now: new Date('2027-01-25T01:05:00.000Z'), customers: [cust()],
      rewardFn: () => rewardFake(), randomFn: () => 0,
    });
    expect(r2.enqueued).toBe(0);
  });
  test('trong cửa sổ → 1 job promo_reminder; quét lại cùng tháng (dù lên vùng mốc 500L) → vẫn 1 job', () => {
    const mk = (reward) => PromoReminderService.scanAndEnqueue({
      now: inWindow, customers: [cust()], rewardFn: () => reward, randomFn: () => 0,
    });
    const a = mk(rewardFake()); expect(a.enqueued).toBe(1); if (a.jobIds) createdJobIds.push(...a.jobIds);
    const b = mk(rewardFake({ yellowVolume: 220, blackVolume: 220, totalVolume: 440, totalReward: 20 }));
    expect(b.enqueued).toBe(0);
    const job = readJob(a.jobIds[0]);
    expect(job.event_type).toBe('promo_reminder');
    expect(job.phase2k_event_type).toBe('PROMO_REMINDER');
    expect(job.promo_liters_to_next).toBe(80);
    expect(job.next_retry_at).toBeTruthy(); // lịch gửi giãn cách
  });
  test('khách tổng 149 (thiếu 151L tới 300) nhưng đã tham gia → tạo 1 job', () => {
    const res = PromoReminderService.scanAndEnqueue({
      now: inWindow, customers: [cust({ id: 910002 })],
      rewardFn: () => rewardFake({ totalVolume: 149 }), randomFn: () => 0,
    });
    expect(res.enqueued).toBe(1); if (res.jobIds) createdJobIds.push(...res.jobIds);
  });
  test('khách chưa mua gì trong tháng (tổng 0) → không tạo', () => {
    const res = PromoReminderService.scanAndEnqueue({
      now: inWindow, customers: [cust({ id: 910002 })],
      rewardFn: () => rewardFake({ totalVolume: 0 }), randomFn: () => 0,
    });
    expect(res.enqueued).toBe(0);
  });
  test('khách tổng 720 (500 vàng + 220 đen) → đã đạt mốc 500L, không tạo job', () => {
    const res = PromoReminderService.scanAndEnqueue({
      now: inWindow, customers: [cust({ id: 910002 })],
      rewardFn: () => rewardFake({
        yellowVolume: 500, blackVolume: 220, totalVolume: 720, totalReward: 40,
      }), randomFn: () => 0,
    });
    expect(res.enqueued).toBe(0);
  });
});

describe('revalidateJob: đạt mốc giữa lúc chờ → hủy', () => {
  test('reward mới tổng 500 → cancelled', () => {
    const res = PromoReminderService.revalidateJob({ customer_id: 910001 }, {
      reward: rewardFake({ totalVolume: 500 }),
    });
    expect(res.ok).toBe(false);
  });
  test('vẫn thiếu 50 tới 300 (tổng 250) → ok kèm snapshot mới', () => {
    const r = PromoReminderService.revalidateJob({ customer_id: 910001 }, { reward: rewardFake({ totalVolume: 250 }) });
    expect(r.ok).toBe(true); expect(r.snapshot.totalLiters).toBe(250); expect(r.snapshot.litersToNext).toBe(50);
    expect(r.snapshot.nextThreshold).toBe(300); expect(r.snapshot.nextReward).toBe(20);
  });
  test('220+220 vẫn thiếu 60 tới 500 → ok, snapshot theo mốc tổng', () => {
    const r = PromoReminderService.revalidateJob({ customer_id: 910002 }, {
      reward: rewardFake({ yellowVolume: 220, blackVolume: 220, totalVolume: 440, totalReward: 20 }),
    });
    expect(r.ok).toBe(true);
    expect(r.snapshot.nextThreshold).toBe(500);
    expect(r.snapshot.litersToNext).toBe(60);
    expect(r.snapshot.nextReward).toBe(40);
  });
});

describe('Event builder + adapter', () => {
  test('buildPromoReminderEvent deterministic, có block promo, không transaction', () => {
    const ev = EventBuilder.buildPromoReminderEvent({
      customerId: 910001, customerName: 'Quán Test', year: 2027, month: 1,
      totalLiters: 220, litersToNext: 80, nextThreshold: 300, nextReward: 20, daysLeft: 6,
      occurredAt: '2027-01-25T08:05:00+07:00',
    });
    expect(ev.eventType).toBe('PROMO_REMINDER');
    expect(ev.eventId).toBe('beerpos:PROMO_REMINDER:cust:910001:2027-01');
    expect(ev.promo.litersToNext).toBe(80); expect(ev.promo.nextReward).toBe(20);
    expect(ev.transaction).toBeUndefined();
  });
  test('event mốc 500 (tổng 440) chỉ mang số liệu tổng, không theo loại bia', () => {
    const ev = EventBuilder.buildPromoReminderEvent({
      customerId: 910002, customerName: 'Quan Test2', year: 2027, month: 1,
      totalLiters: 440, litersToNext: 60, nextThreshold: 500, nextReward: 40,
      daysLeft: 6, occurredAt: '2027-01-25T08:05:00+07:00',
    });
    expect(ev).toBeTruthy();
    expect(ev.promo.totalLiters).toBe(440);
    expect(ev.promo.litersToNext).toBe(60);
    expect(ev.promo.nextThreshold).toBe(500);
    expect(ev.promo.nextReward).toBe(40);
    expect(ev.promo.beerTypeToAdd).toBeUndefined();
    expect(ev.eventId).toBe('beerpos:PROMO_REMINDER:cust:910002:2027-01');
  });
  test('thiếu dữ liệu → null; buildEvent từ chối PROMO_REMINDER', () => {
    expect(EventBuilder.buildPromoReminderEvent({ customerId: 1 })).toBeNull();
    expect(EventBuilder.buildEvent({ eventType: 'PROMO_REMINDER', customerId: 1, transactionId: 1, amount: 0 })).toBeNull();
  });
  test('adapter dựng từ job promo, không rơi xuống công nợ khi thiếu số liệu', () => {
    const adapter = new BeerZaloHubAdapter({ client: { sendDebtEvent: jest.fn(), getConfig: () => ({}) } });
    const ev = adapter.buildEventFromJob({
      customerId: 910001, eventType: 'promo_reminder', phase2kEventType: 'PROMO_REMINDER',
      promoYear: 2027, promoMonth: 1, promoTotalLiters: 220, promoLitersToNext: 80,
      promoNextThreshold: 300, promoNextReward: 20, promoDaysLeft: 6,
      occurredAt: '2027-01-25T08:05:00+07:00',
    });
    expect(ev).toBeTruthy(); expect(ev.eventType).toBe('PROMO_REMINDER');
    expect(adapter.buildEventFromJob({ customerId: 910001, eventType: 'promo_reminder', phase2kEventType: 'PROMO_REMINDER' })).toBeNull();
  });
});
