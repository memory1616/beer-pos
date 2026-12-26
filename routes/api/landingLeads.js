/**
 * Landing Leads API — khách tiềm năng từ form báo giá ngoài trang chủ.
 *
 *  POST   /api/landing-leads          PUBLIC (chỉ POST, đã ngoại lệ ở api-gate)
 *                                      → lưu lead + báo chủ quán qua OpsAlertService
 *  GET    /api/landing-leads          ADMIN — danh sách lead
 *  POST   /api/landing-leads/:id/contacted  ADMIN — đánh dấu đã liên hệ
 *  POST   /api/landing-leads/:id/convert    ADMIN — chuyển thành khách thật (1 chạm)
 *  POST   /api/landing-leads/:id/dismiss    ADMIN — bỏ qua lead
 *
 * Lead KHÔNG tự thành khách: chỉ khi admin bấm "Chuyển khách" mới tạo
 * dòng trong `customers` (kèm giá mặc định + mã Sepay như POST /customers).
 */

const express = require('express');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { ROLE_ADMIN } = require('../../middleware/permissions');
const socketServer = require('../../src/socket/socketServer');

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized', loginRequired: true });
  }
  if (req.user.role !== ROLE_ADMIN) {
    return res.status(403).json({
      error: 'Chỉ quản trị viên mới được truy cập chức năng này',
      code: 'ADMIN_ONLY',
    });
  }
  next();
}

// ── Validate / chuẩn hoá ─────────────────────────────────────────────────────

function cleanText(value, max) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}

/** Chuẩn hoá số điện thoại VN về dạng 0xxxxxxxxx; không hợp lệ → null. */
function normalizeVnPhone(raw) {
  let digits = String(raw ?? '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+84')) digits = '0' + digits.slice(3);
  else if (digits.startsWith('84') && digits.length === 11) digits = '0' + digits.slice(2);
  digits = digits.replace(/\D/g, '');
  return /^0[35789]\d{8}$/.test(digits) ? digits : null;
}

const VALID_VOLUMES = new Set([
  '100-300 lít/tháng',
  '300-500 lít/tháng',
  '500-1000 lít/tháng',
  'Trên 1000 lít/tháng',
  'Chưa rõ',
]);

function validateLead(body = {}) {
  const errors = {};
  const storeName = cleanText(body.store_name || body.storeName, 120);
  const phone = normalizeVnPhone(body.phone);
  const area = cleanText(body.area, 120) || null;
  const volumeRaw = cleanText(body.volume, 60);
  const volume = VALID_VOLUMES.has(volumeRaw) ? volumeRaw : (volumeRaw || null);
  const note = cleanText(body.note, 500) || null;

  if (storeName.length < 2) errors.store_name = 'Vui lòng nhập tên quán';
  if (!phone) errors.phone = 'Số điện thoại chưa đúng (10 số, bắt đầu bằng 0)';

  return { ok: Object.keys(errors).length === 0, errors, data: { storeName, phone, area, volume, note } };
}

// ── Chống spam nhẹ: cùng IP tối đa 5 lần / 15 phút (bộ nhớ tiến trình) ───────
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 5;
const hitsByIp = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const entry = hitsByIp.get(ip);
  if (!entry || now - entry.start > WINDOW_MS) {
    hitsByIp.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_PER_WINDOW;
}

// ── POST /api/landing-leads (PUBLIC) ─────────────────────────────────────────
router.post('/', (req, res) => {
  // Honeypot: trường "website" bị ẩn — bot điền vào thì giả vờ nhận thành công.
  if (String(req.body?.website || '').trim()) {
    return res.json({ success: true, id: null });
  }

  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ success: false, error: 'Bạn gửi quá nhiều lần, vui lòng thử lại sau ít phút' });
  }

  const { ok, errors, data } = validateLead(req.body || {});
  if (!ok) {
    return res.status(400).json({ success: false, errors, error: Object.values(errors)[0] });
  }

  try {
    // Trùng số điện thoại trong 24 giờ + lead còn đang mở → không tạo bản trùng.
    const recent = db
      .prepare(
        `SELECT id FROM landing_leads
          WHERE phone = ? AND status IN ('new', 'contacted')
            AND created_at >= datetime('now', '-1 day')
          ORDER BY id DESC LIMIT 1`
      )
      .get(data.phone);
    if (recent) {
      return res.json({ success: true, id: recent.id, duplicate: true });
    }

    const info = db
      .prepare(
        `INSERT INTO landing_leads (store_name, phone, area, volume, note, source, status)
         VALUES (?, ?, ?, ?, ?, 'landing', 'new')`
      )
      .run(data.storeName, data.phone, data.area, data.volume, data.note);
    const leadId = info.lastInsertRowid;

    // Báo chủ quán ngay (không chặn response nếu kênh thông báo lỗi).
    const OpsAlertService = require('../../src/services/OpsAlertService');
    OpsAlertService.sendOpsAlert({
      key: `lead-${leadId}`,
      force: true,
      text:
        `🍺 KHÁCH TIỀM NĂNG MỚI từ landing\n` +
        `Quán: ${data.storeName}\n` +
        `SĐT: ${data.phone}${data.area ? `\nKhu vực: ${data.area}` : ''}` +
        `${data.volume ? `\nSản lượng dự kiến: ${data.volume}` : ''}` +
        `${data.note ? `\nGhi chú: ${data.note}` : ''}` +
        `\nVào admin → Khách tiềm năng để gọi lại.`,
    }).catch((e) => logger.warn('[LEADS] Gửi cảnh báo lead lỗi', { error: e.message }));

    return res.json({ success: true, id: leadId });
  } catch (err) {
    logger.error('[LEADS] Lưu lead lỗi', { error: err.message });
    return res.status(500).json({ success: false, error: 'Chưa gửi được, vui lòng gọi hotline 0974 012 652' });
  }
});

// ── Các endpoint ADMIN ───────────────────────────────────────────────────────
router.get('/', requireAdmin, (req, res) => {
  try {
    const status = String(req.query.status || '').trim();
    const allowed = ['new', 'contacted', 'converted', 'dismissed'];
    const where = allowed.includes(status) ? 'WHERE l.status = ?' : '';
    const params = allowed.includes(status) ? [status] : [];
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 300);

    const leads = db
      .prepare(
        `SELECT l.*, c.name AS converted_customer_name
           FROM landing_leads l
           LEFT JOIN customers c ON c.id = l.converted_customer_id
           ${where}
          ORDER BY l.id DESC LIMIT ?`
      )
      .all(...params, limit);

    const counts = {};
    for (const row of db.prepare('SELECT status, COUNT(*) AS c FROM landing_leads GROUP BY status').all()) {
      counts[row.status] = row.c;
    }
    res.json({ success: true, leads, counts });
  } catch (err) {
    logger.error('[LEADS] Liệt kê lỗi', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi tải danh sách khách tiềm năng' });
  }
});

function parseLeadId(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!id || Number.isNaN(id)) {
    res.status(400).json({ error: 'ID không hợp lệ' });
    return null;
  }
  return id;
}

router.post('/:id/contacted', requireAdmin, (req, res) => {
  const id = parseLeadId(req, res);
  if (!id) return;
  const lead = db.prepare('SELECT * FROM landing_leads WHERE id = ?').get(id);
  if (!lead) return res.status(404).json({ error: 'Không tìm thấy khách tiềm năng' });
  if (lead.status === 'converted' || lead.status === 'dismissed') {
    return res.status(400).json({ error: 'Lead đã đóng, không thể đánh dấu liên hệ' });
  }
  db.prepare(
    `UPDATE landing_leads SET status = 'contacted', updated_at = datetime('now') WHERE id = ?`
  ).run(id);
  res.json({ success: true });
});

router.post('/:id/dismiss', requireAdmin, (req, res) => {
  const id = parseLeadId(req, res);
  if (!id) return;
  const lead = db.prepare('SELECT * FROM landing_leads WHERE id = ?').get(id);
  if (!lead) return res.status(404).json({ error: 'Không tìm thấy khách tiềm năng' });
  if (lead.status === 'converted') {
    return res.status(400).json({ error: 'Lead đã chuyển thành khách, không thể bỏ qua' });
  }
  db.prepare(
    `UPDATE landing_leads SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?`
  ).run(id);
  res.json({ success: true });
});

router.post('/:id/convert', requireAdmin, (req, res) => {
  const id = parseLeadId(req, res);
  if (!id) return;

  try {
    const lead = db.prepare('SELECT * FROM landing_leads WHERE id = ?').get(id);
    if (!lead) return res.status(404).json({ error: 'Không tìm thấy khách tiềm năng' });

    // Đã chuyển trước đó → trả lại khách cũ (bấm lại không tạo trùng).
    if (lead.status === 'converted' && lead.converted_customer_id) {
      const existing = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(lead.converted_customer_id);
      return res.json({ success: true, customerId: lead.converted_customer_id, customerName: existing?.name || null, duplicate: true });
    }

    // Số điện thoại đã là khách thật → gắn lead vào khách đó, KHÔNG tạo trùng.
    const byPhone = db
      .prepare('SELECT id, name FROM customers WHERE phone = ? AND archived = 0 ORDER BY id ASC LIMIT 1')
      .get(lead.phone);
    if (byPhone) {
      db.prepare(
        `UPDATE landing_leads SET status = 'converted', converted_customer_id = ?,
           converted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
      ).run(byPhone.id, id);
      return res.json({ success: true, customerId: byPhone.id, customerName: byPhone.name, linkedExisting: true });
    }

    const noteParts = [];
    if (lead.volume) noteParts.push(`Lead landing — sản lượng dự kiến: ${lead.volume}`);
    if (lead.note) noteParts.push(lead.note);
    const note = noteParts.length ? noteParts.join(' · ') : 'Lead từ landing biatuoitayninh.store';

    let customerId = null;
    const tx = db.transaction(() => {
      const info = db
        .prepare('INSERT INTO customers (name, phone, deposit, keg_balance, address, note) VALUES (?, ?, 0, 0, ?, ?)')
        .run(lead.store_name, lead.phone, lead.area || null, note);
      customerId = info.lastInsertRowid;

      // Giá mặc định cho khách mới — giống POST /api/customers.
      const products = db.prepare('SELECT id, slug, sell_price FROM products WHERE archived = 0').all();
      const insertPrice = db.prepare(
        'INSERT OR IGNORE INTO prices (customer_id, product_id, product_slug, price) VALUES (?, ?, ?, ?)'
      );
      for (const p of products) insertPrice.run(customerId, p.id, p.slug, p.sell_price || 0);

      db.prepare(
        `UPDATE landing_leads SET status = 'converted', converted_customer_id = ?,
           converted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
      ).run(customerId, id);
    });
    tx();

    // Mã Sepay để khách chuyển khoản đúng nội dung QR (ngoài transaction).
    try {
      require('../../src/services/debt/DebtSepayService').ensureCustomerDebtCode(customerId);
    } catch (e) {
      logger.error('[LEADS] Gán mã Sepay lỗi', { error: e.message });
    }

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    try {
      socketServer.emitCustomerUpdated(customer);
    } catch (_) {
      /* socket chưa sẵn sàng */
    }
    logger.info('[LEADS] Đã chuyển lead thành khách', { leadId: id, customerId });
    res.json({ success: true, customerId, customerName: lead.store_name });
  } catch (err) {
    logger.error('[LEADS] Chuyển khách lỗi', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi chuyển khách tiềm năng thành khách hàng' });
  }
});

module.exports = router;
module.exports.validateLead = validateLead;
module.exports.normalizeVnPhone = normalizeVnPhone;
