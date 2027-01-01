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
  'qr-settings.html': '7fffeb6fa92353e918c9a1cf9756e39ee479e7f8738636546332354ffcdaedeb',
  'report-notify.html': '606b41a229a114ee2f44e3ec1d47d830ec9a1984cdc2eb36c56a8557c17c4b14',
  'push-notify.html': '643c4655eceedaa332f9bb522634255cdefcd97c01dbdfac02fcb90accae100f',
  'sessions.html': 'a46a763bbdcf23c33d2131e527ccdd04ea33154fcb5932375ff192465594f79d',
  'audit-log.html': '511b774ebbc16140cba8939114aa052ca853fdf61900de462ef7c09bdcc4f1e0',
  'promo-settings.html': '293e16aca5483aa0f04bb90c5fc4e7dd435cf0a7ab4f7a96821bb52a92f532f3',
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
