/**
 * Settings Redaction — lo secret khoi API response (BP-SEC-05, P0)
 * -----------------------------------------------------------------------------
 * ## Root cause
 *
 * `GET /api/settings` tra `SELECT * FROM settings` — toan bo bang, gom ca:
 *   - `zalo_oa_access_token`, `zalo_oa_refresh_token`, `zalo_oa_secret_key`
 *   - `telegram_bot_token`
 *   - secret Sepay / BeerZaloHub integration
 *   - moi khoa co chua `secret` / `token` / `password` / `key`
 *
 * Bat ky ai goi endpoint nay (ke ca anonymous truoc DECISION-01) deu lay duoc
 * credential dang plaintext.
 *
 * ## Fix
 *
 * Loc theo allowlist PATTERN. Co 2 muc:
 *   1. Tien khoa khop pattern secret → gia tri bi CHE (khong tra plaintext).
 *   2. Cac khoa khac → tra nguyen.
 *
 * `POST /api/settings` va `POST /api/settings/batch` van ghi duoc secret
 * (can cho nghiep vu) — nhung chi ADMIN moi goi duoc sau BP-SEC-01.
 */

/**
 * Pattern nhan dien secret. Khop mot phan (substring), case-insensitive.
 */
const SECRET_KEY_PATTERNS = Object.freeze([
  'secret',
  'api_key',
  'apikey',
  'token',
  'password',
  'passwd',
  'private_key',
  'privatekey',
  'credential',
  'access_key',
  'secret_key'
]);

/**
 * Placeholder thay the gia tri secret.
 * Chi ra "co gia tri" ma khong lo gi.
 */
const REDACTED_PLACEHOLDER = '[REDACTED]';

/**
 * Khoa setting nao la secret?
 *
 * @param {string} key
 * @returns {boolean}
 */
function isSecretSettingKey(key) {
  if (typeof key !== 'string' || !key) return false;
  const lower = key.toLowerCase();
  return SECRET_KEY_PATTERNS.some((pattern) => lower.includes(pattern));
}

/**
 * Che gia tri secret trong mot object settings.
 *
 * @param {Record<string, any>} settings
 * @returns {Record<string, any>} object moi, khong sua object goc
 */
function redactSettings(settings) {
  const out = {};
  if (!settings || typeof settings !== 'object') return out;
  for (const [key, value] of Object.entries(settings)) {
    if (isSecretSettingKey(key)) {
      out[key] = value === undefined || value === null || value === '' ? '' : REDACTED_PLACEHOLDER;
    } else {
      out[key] = value;
    }
  }
  return out;
}

module.exports = {
  SECRET_KEY_PATTERNS,
  REDACTED_PLACEHOLDER,
  isSecretSettingKey,
  redactSettings
};
