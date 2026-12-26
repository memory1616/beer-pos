/**
 * Internal ops-alert endpoint — cầu nối từ script shell (watchdog, deploy,
 * restore drill) vào OpsAlertService.
 *
 *  POST /internal/ops-alert
 *  Header: X-Ops-Alert-Secret: <OPS_ALERT_SECRET>   (≥16 ký tự, so sánh hằng số)
 *  Body:   { "key": "health-beer-pos", "text": "..." }
 *
 * Chỉ localhost nên dùng: script shell chạy trên VPS gọi 127.0.0.1:3000.
 * Chưa đặt OPS_ALERT_SECRET (hoặc quá ngắn) → 503, KHÔNG nhận cảnh báo.
 */

const crypto = require('crypto');
const logger = require('../src/utils/logger');
const OpsAlertService = require('../src/services/OpsAlertService');

function secretsMatch(provided, expected) {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(String(expected || ''));
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = function installInternalOpsAlert(app) {
  app.post('/internal/ops-alert', async (req, res) => {
    const secret = String(process.env.OPS_ALERT_SECRET || '').trim();
    if (secret.length < 16) {
      return res.status(503).json({ ok: false, error: 'OPS_ALERT_SECRET chưa được đặt (tối thiểu 16 ký tự)' });
    }
    if (!secretsMatch(req.get('x-ops-alert-secret') || '', secret)) {
      logger.warn('[OPS_ALERT] Internal endpoint bị gọi với secret sai', { ip: req.ip });
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }

    const key = String(req.body?.key || 'ops').slice(0, 120);
    const text = String(req.body?.text || '').trim().slice(0, 2000);
    if (!text) return res.status(400).json({ ok: false, error: 'Thiếu nội dung cảnh báo (text)' });

    const result = await OpsAlertService.sendOpsAlert({ key, text });
    return res.status(result.ok ? 200 : 502).json({ ok: result.ok, ...result });
  });
};
