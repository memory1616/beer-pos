/**
 * Số 2 + Số 3:
 *  - Landing lead: form public lưu lead, admin xem/chuyển khách (1 chạm, không trùng).
 *  - Ops alert: chống spam theo khoá, endpoint nội bộ cần OPS_ALERT_SECRET.
 *  - API gate: chỉ POST /api/landing-leads được qua khi chưa đăng nhập.
 */
'use strict';

const express = require('express');
const request = require('supertest');
const db = require('../database');
const landingLeads = require('../routes/api/landingLeads');
const OpsAlertService = require('../src/services/OpsAlertService');
const { requireApiSession } = require('../middleware/api-gate');
const installInternalOpsAlert = require('../routes/internalOpsAlert');

function buildLeadApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.headers['x-test-role'] === 'admin') {
      req.user = { role: 'ADMIN', username: 'test-admin' };
    }
    next();
  });
  app.use('/api/landing-leads', landingLeads);
  return app;
}

function randomVnPhone() {
  const suffix = String(Math.floor(1000000 + Math.random() * 9000000));
  return '090' + suffix;
}

describe('Landing leads (số 2)', () => {
  const app = buildLeadApp();
  const phone = randomVnPhone();
  let leadId = null;

  test('validate: chuẩn hoá +84 và từ chối số điện thoại sai', () => {
    expect(landingLeads.normalizeVnPhone('+84 901 234 567')).toBe('0901234567');
    expect(landingLeads.normalizeVnPhone('0901234567')).toBe('0901234567');
    expect(landingLeads.normalizeVnPhone('12345')).toBeNull();
    expect(landingLeads.normalizeVnPhone('0201234567')).toBeNull();
  });

  test('POST public lưu lead mới', async () => {
    const res = await request(app)
      .post('/api/landing-leads')
      .send({
        store_name: 'Quán Test Lead',
        phone,
        area: 'TP. Tây Ninh',
        volume: '300-500 lít/tháng',
        note: 'Muốn thử bia đen',
      });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    leadId = res.body.id;
    expect(leadId).toBeTruthy();

    const row = db.prepare('SELECT * FROM landing_leads WHERE id = ?').get(leadId);
    expect(row.phone).toBe(phone);
    expect(row.status).toBe('new');
  });

  test('POST trùng số trong 24h không tạo bản trùng', async () => {
    const res = await request(app)
      .post('/api/landing-leads')
      .send({ store_name: 'Quán Test Lead', phone });
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.id).toBe(leadId);
  });

  test('POST thiếu tên quán bị từ chối 400', async () => {
    const res = await request(app).post('/api/landing-leads').send({ phone: randomVnPhone() });
    expect(res.status).toBe(400);
    expect(res.body.errors.store_name).toBeTruthy();
  });

  test('GET khi chưa đăng nhập (không phải admin) bị chặn', async () => {
    const res = await request(app).get('/api/landing-leads');
    expect(res.status).toBe(401);
  });

  test('Admin xem danh sách, đánh dấu đã liên hệ', async () => {
    const list = await request(app).get('/api/landing-leads?status=new').set('x-test-role', 'admin');
    expect(list.status).toBe(200);
    expect(list.body.leads.some((l) => l.id === leadId)).toBe(true);

    const done = await request(app)
      .post(`/api/landing-leads/${leadId}/contacted`)
      .set('x-test-role', 'admin')
      .send({});
    expect(done.status).toBe(200);
    const row = db.prepare('SELECT status FROM landing_leads WHERE id = ?').get(leadId);
    expect(row.status).toBe('contacted');
  });

  test('Chuyển thành khách 1 chạm — bấm lại không tạo trùng', async () => {
    const res = await request(app)
      .post(`/api/landing-leads/${leadId}/convert`)
      .set('x-test-role', 'admin')
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.customerId).toBeTruthy();
    const customerId = res.body.customerId;

    const again = await request(app)
      .post(`/api/landing-leads/${leadId}/convert`)
      .set('x-test-role', 'admin')
      .send({});
    expect(again.status).toBe(200);
    expect(again.body.customerId).toBe(customerId);
    expect(again.body.duplicate).toBe(true);

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    expect(customer.phone).toBe(phone);
    expect(customer.name).toBe('Quán Test Lead');
  });
});

describe('API gate — ngoại lệ lead public', () => {
  test('chỉ POST /api/landing-leads qua được khi chưa đăng nhập', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', requireApiSession);
    app.use('/api/landing-leads', landingLeads);

    const postRes = await request(app)
      .post('/api/landing-leads')
      .send({ store_name: 'Quán Gate', phone: randomVnPhone() });
    expect(postRes.status).toBe(200);

    const getRes = await request(app).get('/api/landing-leads');
    expect(getRes.status).toBe(401);
  });
});

describe('Ops alerts (số 3)', () => {
  test('normalizeKey giữ ký tự an toàn', () => {
    expect(OpsAlertService.normalizeKey('Health Beer-POS!!')).toBe('health-beer-pos');
    expect(OpsAlertService.normalizeKey('')).toBe('ops');
  });

  test('chưa cấu hình kênh nào → NO_CHANNEL, không crash', async () => {
    // DB test không có token Telegram/Zalo OA/webhook nào được cấu hình.
    const result = await OpsAlertService.sendOpsAlert({
      key: 'test-no-channel',
      text: 'kiểm tra kênh',
      force: true,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('NO_CHANNEL');
  });

  test('endpoint nội bộ: thiếu secret → 503, sai secret → 401', async () => {
    const app = express();
    app.use(express.json());
    installInternalOpsAlert(app);

    const prev = process.env.OPS_ALERT_SECRET;
    try {
      delete process.env.OPS_ALERT_SECRET;
      const noSecret = await request(app)
        .post('/internal/ops-alert')
        .send({ key: 'x', text: 'hello' });
      expect(noSecret.status).toBe(503);

      process.env.OPS_ALERT_SECRET = 'test-secret-at-least-16-chars';
      const wrong = await request(app)
        .post('/internal/ops-alert')
        .set('X-Ops-Alert-Secret', 'sai-roi')
        .send({ key: 'x', text: 'hello' });
      expect(wrong.status).toBe(401);

      const unauthNoText = await request(app)
        .post('/internal/ops-alert')
        .set('X-Ops-Alert-Secret', 'test-secret-at-least-16-chars')
        .send({ key: 'x' });
      expect(unauthNoText.status).toBe(400);
    } finally {
      if (prev === undefined) delete process.env.OPS_ALERT_SECRET;
      else process.env.OPS_ALERT_SECRET = prev;
    }
  });
});
