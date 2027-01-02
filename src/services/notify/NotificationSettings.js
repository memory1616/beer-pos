/**
 * NotificationSettings — Cấu hình thông báo công nợ, KHÔNG phụ thuộc provider
 * Đọc THẲNG bảng `settings`: debt_notify_enabled / debt_notify_manual_debt /
 * debt_notify_title / debt_notify_channel. Kênh hợp lệ: beerzalo_hub_zalo_personal | none
 * (migration 087 đã chuyển giá trị kênh cũ trong DB sang beerzalo_hub_zalo_personal
 * và xoá các setting của kênh đã gỡ).
 */

const db = require('../../../database');
const logger = require('../../utils/logger');

/** Các kênh hợp lệ. */
const NOTIFY_CHANNELS = new Set([
  'beerzalo_hub_zalo_personal',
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
 * @param {object} patch
 * @returns {{success: boolean, error?: string}}
 */
function saveConfig(patch = {}) {
  try {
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

    return { success: true };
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
