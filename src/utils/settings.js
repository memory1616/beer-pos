/**
 * settings.js — Truy cập bảng `settings` dùng chung
 * ─────────────────────────────────────────────────────────────────────────────
 * Trước đây mỗi service tự viết một hàm `getSetting`/`setSetting` riêng.
 * Audit phát hiện **4 biến thể** khác nhau về hành vi:
 *
 *   1. Trả `String(row.value)`, coi `''` là "không có" → fallback.
 *   2. Trả `String(row.value)`, `''` vẫn được giữ.
 *   3. Trả giá trị RAW (không ép String), `''` vẫn được giữ.
 *   4. `NotificationService`/`ZaloOAuthService` dùng `require()` lười (lazy).
 *
 * ⚠️ KHÔNG được gộp vội: khác nhau ở kiểu trả về sẽ đổi hành vi nghiệp vụ
 *    (ví dụ `parseFloat(getSetting(k, '0.9'))` với giá trị `''`).
 *
 * Module này cung cấp các biến thể **tên rõ ràng** để gọi đúng ý:
 *   - `getSettingString()` — ép String, `''` → fallback   (nhóm phổ biến nhất)
 *   - `getSettingRaw()`   — giữ nguyên kiểu trong DB, `''` vẫn giữ
 *   - `getSettingStringKeepEmpty()` — ép String, `''` vẫn được giữ
 *   - `setSetting()`      — upsert vào bảng `settings`
 *
 * Dùng chung giúp:
 *   - Sửa 1 chỗ áp dụng cho mọi service (giảm lỗi lệch hành vi).
 *   - Test dễ hơn (mock 1 nơi).
 */

const db = require('../../database');
const logger = require('./logger');

/**
 * Đọc 1 setting, ép về chuỗi.
 *
 * ⚠️ `''` (chuỗi rỗng) được coi là KHÔNG CÓ giá trị → trả `fallback`.
 *    Đây là hành vi của nhóm phổ biến nhất (AuditService, DebtCommandService,
 *    DebtLedgerService, DebtOnCreateService, DriverCashService).
 *
 * @param {string} key
 * @param {*} [fallback=null]
 * @returns {string|*}
 */
function getSettingString(key, fallback = null) {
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
 * Đọc 1 setting, giữ nguyên kiểu dữ liệu trong DB (không ép String).
 *
 * ⚠️ Khác `getSettingString`: chuỗi rỗng `''` vẫn được trả về (không phải
 *    fallback). Dùng khi giá trị rỗng có ý nghĩa riêng (ví dụ mốc thời gian
 *    chưa có trong `DebtSepayService`).
 *
 * @param {string} key
 * @param {*} [fallback=null]
 * @returns {*}
 */
function getSettingRaw(key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row || row.value === undefined || row.value === null) {
      return fallback;
    }
    return row.value;
  } catch (_) {
    return fallback;
  }
}

/**
 * Đọc 1 setting, ép về chuỗi, nhưng **giữ** chuỗi rỗng `''` (không phải fallback).
 *
 * ⚠️ Khác `getSettingString`: `''` vẫn được trả về. Dùng khi chuỗi rỗng là giá
 *    trị hợp lệ (ví dụ `NotificationService`, `OmiCallService`).
 *
 * @param {string} key
 * @param {*} [fallback='']
 * @returns {string|*}
 */
function getSettingStringKeepEmpty(key, fallback = '') {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row || row.value === null || row.value === undefined) {
      return fallback;
    }
    return String(row.value);
  } catch (_) {
    return fallback;
  }
}

/**
 * Ghi (upsert) 1 setting.
 *
 * @param {string} key
 * @param {*} value
 * @returns {boolean} true nếu ghi thành công, false nếu lỗi
 */
function setSetting(key, value) {
  try {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, value === null || value === undefined ? '' : String(value));
    return true;
  } catch (e) {
    logger.error('[SETTINGS] setSetting error', { key, error: e.message });
    return false;
  }
}

module.exports = {
  getSettingString,
  getSettingRaw,
  getSettingStringKeepEmpty,
  setSetting,
};
