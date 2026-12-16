'use strict';

/**
 * Gửi một dòng cảnh báo vận hành qua Zalo OA đã lưu trong settings.
 * Chỉ đọc database. Không chạy migration.
 * node scripts/ops/send-ops-alert.js "nội dung"
 */
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const text = process.argv.slice(2).join(' ').trim();
if (!text) process.exit(0);

const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, '..', '..', 'database.sqlite');

const db = new Database(dbPath, { readonly: true, fileMustExist: true });

function setting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row && row.value ? String(row.value) : '';
}

(async () => {
  const accessToken = setting('zalo_oa_access_token');
  const userId = setting('zalo_report_user_id');
  const secretKey = setting('zalo_oa_secret_key');
  if (!accessToken || !userId) {
    console.error('Chua cau hinh Zalo OA hoac nguoi nhan bao cao');
    process.exit(1);
  }

  const headers = {
    'Content-Type': 'application/json',
    access_token: accessToken,
  };
  if (secretKey) {
    headers['X-Appsecret-Proof'] = crypto
      .createHmac('sha256', secretKey)
      .update(accessToken)
      .digest('hex');
  }

  const res = await fetch('https://openapi.zalo.me/v3.0/oa/message/cs', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      recipient: { user_id: userId },
      message: { text: ('[Beer POS] ' + text).slice(0, 2000) },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || (body.error && body.error !== 0)) {
    console.error(body.message || ('HTTP ' + res.status));
    process.exit(1);
  }
})().catch((err) => {
  console.error(err && err.message ? err.message : 'khong gui duoc');
  process.exit(1);
});
