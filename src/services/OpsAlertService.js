/**
 * OpsAlertService — Cảnh báo vận hành tới chủ quán qua kênh thông báo sẵn có.
 *
 * Watchdog (shell), deploy và các cron nền KHÔNG tự gửi Zalo trực tiếp:
 * chúng gọi POST /internal/ops-alert (khoá bí mật OPS_ALERT_SECRET) hoặc
 * gọi service này ngay trong tiến trình Node. Việc chọn kênh nằm ở đây:
 * ưu tiên kênh đã cấu hình cho cảnh báo (`ops_alert_channel`), sau đó lần
 * lượt telegram → zalo (OA) → webhook — chỉ thử kênh đã cấu hình thật
 * trong trang "Báo cáo tự động" (`NotificationService.getChannelStatus()`).
 *
 * Chống spam: bảng `ops_alerts` lưu mốc gửi cuối theo alert_key; cùng một
 * sự cố chỉ gửi lại sau thời gian chờ (mặc định 3600 giây, cấu hình qua
 * setting `ops_alert_cooldown_seconds`).
 *
 * ⚠️ Không dùng Zalo OA cho thông báo công nợ khách — kênh zalo ở đây là
 * kênh báo cáo/cảnh báo cho CHỦ QUÁN đã cấu hình từ trước, không đụng vào
 * provider công nợ `beer_zalo_hub`.
 */

const db = require('../../database');
const logger = require('../utils/logger');
const NotificationService = require('./NotificationService');
const { getSettingStringKeepEmpty: getSetting } = require('../utils/settings');

const DEFAULT_COOLDOWN_SECONDS = 3600;
const MAX_TEXT_LENGTH = 2000;

/** Chuẩn hoá khoá sự cố: chỉ giữ ký tự an toàn, tối đa 80 ký tự. */
function normalizeKey(key) {
  const clean = String(key || 'ops')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || 'ops';
}

function getCooldownSeconds() {
  const raw = parseInt(getSetting('ops_alert_cooldown_seconds', ''), 10);
  if (Number.isFinite(raw) && raw >= 0) return Math.min(raw, 86400);
  return DEFAULT_COOLDOWN_SECONDS;
}

function isEnabled() {
  return getSetting('ops_alert_enabled', '1') !== '0';
}

/** Thời điểm gửi cuối (giây) của một khoá, hoặc 0 nếu chưa từng gửi. */
function lastSentAt(key) {
  try {
    const row = db
      .prepare('SELECT last_sent_at FROM ops_alerts WHERE alert_key = ?')
      .get(key);
    return row ? Number(row.last_sent_at) || 0 : 0;
  } catch (_) {
    return 0;
  }
}

function recordSent(key, text) {
  try {
    db.prepare(
      `INSERT INTO ops_alerts (alert_key, last_sent_at, last_text, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(alert_key) DO UPDATE SET
         last_sent_at = excluded.last_sent_at,
         last_text = excluded.last_text,
         updated_at = excluded.updated_at`
    ).run(key, Math.floor(Date.now() / 1000), String(text || '').slice(0, 500));
  } catch (e) {
    logger.warn('[OPS_ALERT] Không ghi được mốc cảnh báo', { key, error: e.message });
  }
}

/**
 * Danh sách kênh ứng viên theo thứ tự ưu tiên, chỉ gồm kênh đã cấu hình.
 * @returns {string[]}
 */
function candidateChannels() {
  let statusByKey = {};
  try {
    for (const ch of NotificationService.getChannelStatus()) {
      statusByKey[ch.key] = ch.configured === true;
    }
  } catch (_) {
    statusByKey = {};
  }
  const preferred = String(
    getSetting('ops_alert_channel', '') || getSetting('report_notify_channel', '')
  )
    .trim()
    .toLowerCase();

  const ordered = [];
  const push = (k) => {
    if (k && statusByKey[k] && !ordered.includes(k)) ordered.push(k);
  };
  push(preferred);
  push('telegram');
  push('zalo');
  push('webhook');
  return ordered;
}

/**
 * Gửi một cảnh báo vận hành (nếu chưa dính thời gian chờ).
 *
 * @param {object} opts
 * @param {string} opts.key - khoá sự cố (để chống spam)
 * @param {string} opts.text - nội dung plain text
 * @param {boolean} [opts.force] - bỏ qua thời gian chờ (vd. lead mới)
 * @returns {Promise<{ok:boolean, sent:boolean, channel:string|null,
 *   reason?:string, error?:string}>}
 */
async function sendOpsAlert({ key, text, force = false } = {}) {
  const safeKey = normalizeKey(key);
  const safeText = String(text || '').trim().slice(0, MAX_TEXT_LENGTH);

  if (!safeText) return { ok: false, sent: false, channel: null, reason: 'EMPTY_TEXT' };
  if (!isEnabled()) return { ok: false, sent: false, channel: null, reason: 'DISABLED' };

  const cooldown = getCooldownSeconds();
  if (!force && cooldown > 0) {
    const last = lastSentAt(safeKey);
    if (last > 0 && Math.floor(Date.now() / 1000) - last < cooldown) {
      return { ok: true, sent: false, channel: null, reason: 'COOLDOWN', key: safeKey };
    }
  }

  const channels = candidateChannels();
  if (!channels.length) {
    logger.warn('[OPS_ALERT] Chưa cấu hình kênh nào (Telegram/Zalo OA/webhook)', { key: safeKey });
    return { ok: false, sent: false, channel: null, reason: 'NO_CHANNEL', key: safeKey };
  }

  let lastError = null;
  for (const channel of channels) {
    try {
      const result = await NotificationService.sendVia(channel, safeText, {
        title: 'Cảnh báo vận hành BeerPOS',
        meta: { alertKey: safeKey },
      });
      if (result && result.ok) {
        recordSent(safeKey, safeText);
        logger.info('[OPS_ALERT] Đã gửi cảnh báo', { key: safeKey, channel });
        return { ok: true, sent: true, channel, key: safeKey };
      }
      lastError = (result && result.error) || `HTTP ${(result && result.code) || ''}`;
      logger.warn('[OPS_ALERT] Kênh gửi thất bại, thử kênh tiếp theo', {
        key: safeKey,
        channel,
        error: lastError,
      });
    } catch (e) {
      lastError = e.message;
    }
  }

  return { ok: false, sent: false, channel: null, reason: 'ALL_CHANNELS_FAILED', error: lastError, key: safeKey };
}

/** Xoá mốc chống spam (gọi khi sự cố đã hết để lần sau báo ngay). */
function clearAlert(key) {
  try {
    db.prepare('DELETE FROM ops_alerts WHERE alert_key = ?').run(normalizeKey(key));
  } catch (_) {
    /* ignore */
  }
}

/** Trạng thái cho trang quản trị (không lộ token/secret). */
function getStatus() {
  let lastAlerts = [];
  try {
    lastAlerts = db
      .prepare(
        `SELECT alert_key, last_sent_at, substr(last_text, 1, 160) AS last_text
           FROM ops_alerts ORDER BY last_sent_at DESC LIMIT 10`
      )
      .all();
  } catch (_) {
    lastAlerts = [];
  }
  return {
    enabled: isEnabled(),
    channel: getSetting('ops_alert_channel', '') || getSetting('report_notify_channel', '') || 'telegram',
    cooldownSeconds: getCooldownSeconds(),
    secretConfigured: String(process.env.OPS_ALERT_SECRET || '').trim().length >= 16,
    candidates: candidateChannels(),
    channelStatus: (() => {
      try {
        return NotificationService.getChannelStatus();
      } catch (_) {
        return [];
      }
    })(),
    lastAlerts,
  };
}

module.exports = {
  normalizeKey,
  getCooldownSeconds,
  isEnabled,
  candidateChannels,
  sendOpsAlert,
  clearAlert,
  getStatus,
};
