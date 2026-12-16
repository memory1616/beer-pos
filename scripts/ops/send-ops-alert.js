'use strict';

/**
 * Gửi một dòng cảnh báo vận hành qua kênh báo cáo đã cấu hình (Zalo OA).
 * Không in token. Cron/watchdog gọi: node scripts/ops/send-ops-alert.js "nội dung"
 */
const text = process.argv.slice(2).join(' ').trim();
if (!text) process.exit(0);

const { sendVia } = require('../../src/services/NotificationService');
const { getSettingStringKeepEmpty: getSetting } = require('../../src/utils/settings');

(async () => {
  const channel = getSetting('report_notify_channel') || 'zalo';
  const result = await sendVia(channel, '[Beer POS] ' + text);
  if (!result.ok) {
    console.error(result.error || 'khong gui duoc');
    process.exit(1);
  }
})().catch((err) => {
  console.error(err && err.message ? err.message : 'khong gui duoc');
  process.exit(1);
});
