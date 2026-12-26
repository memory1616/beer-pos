/**
 * Ops Alerts API — cấu hình & kiểm tra kênh cảnh báo vận hành (chỉ ADMIN).
 *
 *  GET  /api/ops-alerts/status   — trạng thái kênh + mốc gửi gần nhất
 *  POST /api/ops-alerts/config   — { enabled?, channel?, cooldownSeconds? }
 *  POST /api/ops-alerts/test     — gửi thử 1 tin vào kênh đang cấu hình
 */

const express = require('express');
const router = express.Router();
const logger = require('../../src/utils/logger');
const { requireAdmin } = require('./admin');
const { setSetting } = require('../../src/utils/settings');
const OpsAlertService = require('../../src/services/OpsAlertService');

const VALID_CHANNELS = new Set(['telegram', 'zalo', 'webhook']);

router.get('/status', requireAdmin, (req, res) => {
  try {
    res.json({ success: true, ...OpsAlertService.getStatus() });
  } catch (err) {
    logger.error('[OPS_ALERT] status error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi đọc trạng thái cảnh báo' });
  }
});

router.post('/config', requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const updated = [];

    if (body.enabled !== undefined) {
      setSetting('ops_alert_enabled', body.enabled === true || body.enabled === '1' ? '1' : '0');
      updated.push('ops_alert_enabled');
    }
    if (body.channel !== undefined) {
      const ch = String(body.channel).trim().toLowerCase();
      if (!VALID_CHANNELS.has(ch)) {
        return res.status(400).json({ error: 'Kênh không hợp lệ (telegram | zalo | webhook)' });
      }
      setSetting('ops_alert_channel', ch);
      updated.push('ops_alert_channel');
    }
    if (body.cooldownSeconds !== undefined) {
      const n = parseInt(body.cooldownSeconds, 10);
      if (!Number.isFinite(n) || n < 0 || n > 86400) {
        return res.status(400).json({ error: 'Thời gian chờ không hợp lệ (0–86400 giây)' });
      }
      setSetting('ops_alert_cooldown_seconds', String(n));
      updated.push('ops_alert_cooldown_seconds');
    }
    if (!updated.length) return res.status(400).json({ error: 'Không có cấu hình hợp lệ' });

    res.json({ success: true, updated, status: OpsAlertService.getStatus() });
  } catch (err) {
    logger.error('[OPS_ALERT] config error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lưu cấu hình cảnh báo' });
  }
});

router.post('/test', requireAdmin, async (req, res) => {
  try {
    const result = await OpsAlertService.sendOpsAlert({
      key: 'ops-test-manual',
      force: true,
      text: '🔔 BeerPOS: đây là tin cảnh báo THỬ từ trang quản trị. Kênh thông báo vận hành đang hoạt động.',
    });
    if (result.ok && result.sent) {
      return res.json({ success: true, channel: result.channel });
    }
    return res.status(502).json({
      success: false,
      error:
        result.reason === 'NO_CHANNEL'
          ? 'Chưa cấu hình kênh nào — vào trang Báo cáo tự động để cấu hình Telegram/Zalo OA/webhook'
          : result.error || 'Gửi thử thất bại',
      reason: result.reason || null,
    });
  } catch (err) {
    logger.error('[OPS_ALERT] test error', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi gửi thử cảnh báo' });
  }
});

module.exports = router;
