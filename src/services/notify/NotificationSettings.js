/**
 * NotificationSettings — Cấu hình thông báo công nợ, KHÔNG phụ thuộc provider
 * ─────────────────────────────────────────────────────────────────────────────
 * CP11 — OMNICALL DECOMMISSION
 *
 * ⚠️ VÌ SAO MODULE NÀY TỒN TẠI:
 *  Trước CP11, cấu hình thông báo đọc qua `OmiCallService.getConfig()`. Điều
 *  đó tạo ra một phụ thuộc runtime NGƯỢC: cờ "bật/tắt thông báo" và "tiêu đề
 *  tin nhắn" — những thứ hoàn toàn không liên quan tới nhà cung cấp — lại đi
 *  qua một service của OmniCall. Khi OmniCall bị gỡ, mọi thứ dính vào nó
 *  cũng phải đi theo.
 *
 *  Module này đọc THẲNG bảng `settings` và trả về đúng những trường mà
 *  nghiệp vụ cần. Nó KHÔNG biết OmniCall tồn tại hay không.
 *
 * ⚠️ CĂN BẢN DỮ LIỆU GIỮ NGUYÊN:
 *  - `debt_notify_enabled`   — bật/tắt (đã có từ migration 062).
 *  - `debt_notify_manual_debt` — bật/tắt thông báo "ghi nợ tay".
 *  - `debt_notify_title`     — tiêu đề hiển thị trong tin nhắn.
 *  - `debt_notify_channel`   — kênh (xem `NOTIFY_CHANNELS`).
 *
 *  Không có `omicall_api_key` / `omicall_base_url` ở đây nữa: hai setting đó
 *  thuộc về OmniCall và không còn được đọc bởi bất kỳ code runtime nào.
 *  GIÁ TRỊ CŨ VẪN CÒN trong DB production (không xoá — lịch sử đối soát),
 *  nhưng chúng không còn quyền ảnh hưởng hành vi.
 *
 * ⚠️ KÊNH `omicall_zalo_personal` VẪN ĐƯỢC CHẤP NHẬN:
 *  Production đang có đúng giá trị đó trong `debt_notify_channel`. Việc nó
 *  được chấp nhận là để CP11 KHÔNG cần một thao tác ghi DB production — và
 *  để không đột ngột làm mất thông báo cho khách chỉ vì một giá trị kênh
 *  cũ. Kênh mới `beerzalo_hub_zalo_personal` là giá trị được khuyến nghị.
 */

const db = require('../../../database');
const logger = require('../../utils/logger');

/**
 * Các kênh hợp lệ.
 *
 * ⚠️ `omicall_zalo_personal` là kênh DI SẴN — giữ lại để tương thích với
 *    dữ liệu production hiện tại, nhưng KHÔNG có nghĩa là OmniCall còn
 *    hoạt động. Kênh là nhãn của KÊNH GỬI, không phải của nhà cung cấp.
 *
 * @type {ReadonlySet<string>}
 */
const NOTIFY_CHANNELS = new Set([
  'beerzalo_hub_zalo_personal',
  'omicall_zalo_personal',
  'none',
]);

/** Kênh mới — giá trị được khuyến nghị cho cấu hình mới. */
const CHANNEL_BEERZALOHUB = 'beerzalo_hub_zalo_personal';

/**
 * Đọc 1 setting (ép String, `''` → fallback).
 *
 * @param {string} key
 * @param {*} fallback
 * @returns {string|*}
 */
function readSetting(key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row || row.value === null || row.value === undefined || row.value === '') {
      return fallback;
    }
    return String(row.value);
  } catch (_) {
    return fallback;
  }
}

/**
 * Đọc cấu hình thông báo công nợ.
 *
 * @returns {{
 *   enabled: boolean,
 *   channel: string,
 *   notifyManualDebt: boolean,
 *   title: string,
 *   channelIsKnown: boolean
 * }}
 */
function getConfig() {
  const channel = String(readSetting('debt_notify_channel', CHANNEL_BEERZALOHUB)).trim();

  return {
    /**
     * Cờ bật/tắt CHUNG cho toàn hệ thống.
     */
    enabled: readSetting('debt_notify_enabled', '0') === '1',

    /**
     * Kênh gửi. `channelIsKnown = false` nghĩa là cấu hình hỏng — người gọi
     * phải BÁO LỖI, không phải gửi đi.
     */
    channel,
    channelIsKnown: NOTIFY_CHANNELS.has(channel),

    /**
     * Thông báo "ghi nợ tay" (lệnh `-`).
     */
    notifyManualDebt: readSetting('debt_notify_manual_debt', '0') === '1',

    /**
     * Tiêu đề hiển thị trong tin nhắn.
     */
    title: readSetting('debt_notify_title', 'BIA TƠI — Cập nhật công nợ'),
  };
}

/**
 * Cấu hình cho UI (KHÔNG chứa secret nào).
 *
 * @returns {object}
 */
function getPublicConfig() {
  const cfg = getConfig();
  return {
    enabled: cfg.enabled,
    channel: cfg.channel,
    channelIsKnown: cfg.channelIsKnown,
    notifyManualDebt: cfg.notifyManualDebt,
    title: cfg.title,
  };
}

/**
 * Lưu cấu hình (ADMIN).
 *
 * ⚠️ KHÔNG còn trường `apiKey` / `baseUrl` của OmniCall. Nếu client cũ gửi
 *    chúng, chúng bị BỎ QUA (không ghi ra log, không lưu) — và trả về một
 *    cảnh báo để admin biết cấu hình đó không còn tác dụng.
 *
 * @param {object} patch
 * @returns {{success: boolean, error?: string, ignored?: string[]}}
 */
function saveConfig(patch = {}) {
  const ignored = [];

  try {
    if (patch.apiKey !== undefined || patch.baseUrl !== undefined) {
      ignored.push('apiKey', 'baseUrl');
      logger.warn(
        '[NOTIFY_SETTINGS] Bỏ qua cấu hình OmniCall đã bị gỡ (CP11) — không lưu, không log giá trị'
      );
    }

    if (patch.enabled !== undefined) {
      writeSetting('debt_notify_enabled', patch.enabled ? '1' : '0');
    }

    if (patch.channel !== undefined && patch.channel !== null) {
      const channel = String(patch.channel).trim();
      if (!NOTIFY_CHANNELS.has(channel)) {
        return {
          success: false,
          error: `Kênh không hợp lệ. Hợp lệ: ${[...NOTIFY_CHANNELS].join(', ')}`,
        };
      }
      writeSetting('debt_notify_channel', channel);
    }

    if (patch.notifyManualDebt !== undefined) {
      writeSetting('debt_notify_manual_debt', patch.notifyManualDebt ? '1' : '0');
    }

    if (patch.title !== undefined && patch.title !== null) {
      writeSetting('debt_notify_title', String(patch.title));
    }

    return { success: true, ignored: ignored.length ? ignored : undefined };
  } catch (e) {
    logger.error('[NOTIFY_SETTINGS] saveConfig error', { error: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Ghi 1 setting (upsert).
 *
 * @param {string} key
 * @param {*} value
 */
function writeSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value === null || value === undefined ? '' : String(value));
}

module.exports = {
  NOTIFY_CHANNELS,
  CHANNEL_BEERZALOHUB,
  getConfig,
  getPublicConfig,
  saveConfig,
};
