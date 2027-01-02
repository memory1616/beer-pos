const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['qr-settings.html', 'report-notify.html', 'push-notify.html', 'sessions.html', 'audit-log.html', 'promo-settings.html'];
const glass = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');
const read = (file) => fs.readFileSync(path.join(ROOT, 'views', file), 'utf8');
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const scriptHash = (file) => hash((read(file).match(/<script[\s\S]*?<\/script>/g) || []).join('\n'));

const SCRIPT_BASELINES = {
  'qr-settings.html': '4b77fb611bbd86ac430ac92a218a83dceb383c46597aadbff38a8ea60cbc894b',
  'report-notify.html': 'c7dedb05f06ab4e160e34037bbdab2c177c35afd379c8c4a4a6035d678cb9847',
  'push-notify.html': 'c78290d872241ab9706d1e1eb5b6abaec183d3ac9f0dcbee6dcb84c8bd120861',
  'sessions.html': 'a46a763bbdcf23c33d2131e527ccdd04ea33154fcb5932375ff192465594f79d',
  'audit-log.html': '4b04d93b828080c0629288a13ca4156a18cdba233a725e99344f72a869fb825f',
  'promo-settings.html': '201f47a701afcf365f6f6707e0f14c51fb6a41b708c68c0be02e56e02d53ed14',
};

describe('Wave 7 settings/notification glass rollout', () => {
  test.each(PAGES)('%s nạp glass layer sau design-system và có glass-page', (file) => {
    const html = read(file);
    expect(html).toContain('/css/glass-system.css');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toMatch(/<body[^>]*glass-page/);
  });

  test('settings panels G1/G3, bảng audit/session G3', () => {
    expect(glass).toContain('.settings-page .card');
    expect(glass).toContain('.settings-page .al-table');
    expect(glass).toContain('.ss-card.glass-surface--solid');
  });

  test('không đổi script cấu hình/auth/notify', () => {
    PAGES.forEach((file) => {
      expect(scriptHash(file)).toBe(SCRIPT_BASELINES[file]);
    });
  });
});
