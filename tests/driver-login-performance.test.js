/**
 * Hiệu năng tải trang đăng nhập Driver Portal.
 *
 * Trang /auth/driver từng nạp ~182 KB CSS blocking và 2 module push không
 * cần thiết khi chưa có phiên. Test khoá lại để tối ưu không làm thay đổi
 * luồng đăng nhập hay làm mất样式.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('Driver login — critical rendering path', () => {
  const html = read('views/driver/login.html');
  const core = read('public/js/driver/core.js');

  test('không nạp CSS của portal hoặc design-system trên trang login', () => {
    expect(html).not.toContain('/css/driver.css');
    expect(html).not.toContain('/css/driver-system.css');
    expect(html).not.toContain('/css/design-system.css');
  });

  test('chỉ nạp stylesheet blocking tối thiểu cho login (driver-login + glass)', () => {
    const links = html.match(/<link[^>]+rel="stylesheet"[^>]*>/g) || [];
    expect(links).toHaveLength(2);
    expect(links[0]).toContain('/css/driver-login.css');
    expect(links[1]).toContain('/css/glass-system.css');
  });

  test('login CSS tự nạp token + icon cần thiết, không redirect 302 khi import', () => {
    const css = read('public/css/driver-login.css');
    expect(css).not.toMatch(/@import\s+url\(/);
    expect(css).toContain('--brand-accent');
    expect(css).toContain('.ds-auth');
    expect(css).toContain('.ds-btn--primary');
    expect(css).toContain('.ds-input');
    expect(css).toContain('.ico');
  });

  test('trang login không tự nạp module push/service worker', () => {
    expect(core).toMatch(/if \(isLoginPage\(\)\) return;/);
    const loadNotify = core.slice(
      core.indexOf('function loadNotifyModules'),
      core.indexOf('// ── Token', core.indexOf('function loadNotifyModules'))
    );
    expect(loadNotify).toMatch(/isLoginPage\(\)/);
  });
});
