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
  'qr-settings.html': '4c67e746ff094a3b9580bfd0fcd28a409bc8a23d21774b6d5906ef0edf8ae4e3',
  'report-notify.html': '1242748d616b9330614e93138d44bea4cee5d64bfba80ffac0e8ab391bbc63cd',
  'push-notify.html': '3bd5c628dc311db4b511c900da1acf3fd0de73cfcdc716e64dbbe38612c6e756',
  'sessions.html': 'd63dda484278c451986af793714c0e1f966463db627294d3cb31c5314b5e06bf',
  'audit-log.html': 'c2b9a889e2b48e2c1780dadf1de7894f2b956204d495eecd6a938b38d00d79f5',
  'promo-settings.html': '363259d9cee588e15b1d87cc651ceb7a45ab3863612503b72ba8f94ba25b514b',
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
