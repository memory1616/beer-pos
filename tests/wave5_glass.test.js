const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const glass = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');

describe('Wave 5 delivery/driver glass rollout', () => {
  test('delivery giữ placeholder injected data', () => {
    const html = read('views/delivery.html');
    expect(html).toContain('var data = {{DELIVERY_DATA}};');
    expect(html).toContain('/css/glass-system.css');
    expect(html).toMatch(/<body[^>]*glass-page/);
  });

  test('driver portal nạp glass layer cuối, giữ shell/sync/core', () => {
    const html = read('views/driver/index.html');
    expect(html).toContain('/css/glass-system.css');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toMatch(/<body[^>]*ds-app[^>]*glass-page/);
    expect(html).toContain('/js/driver/core.js');
    expect(html).toContain('/js/driver/sync.js');
  });

  test('driver login dùng glass G1/G3 qua selector có sẵn', () => {
    const html = read('views/driver/login.html');
    expect(html).toContain('/css/glass-system.css');
    expect(html).toMatch(/<body[^>]*glass-page/);
    expect(html).toContain('id="loginForm"');
    expect(glass).toContain('.ds-auth__card');
    expect(glass).toContain('.ds-input');
  });

  test('delivery list G3, stats G2, shell G1/G3', () => {
    expect(glass).toContain('.stat-box');
    expect(glass).toContain('.delivery-page .card');
    expect(glass).toContain('.settings-card');
    expect(glass).toContain('.ds-appbar');
    expect(glass).toContain('.ds-card');
    expect(glass).toContain('.ds-nav');
  });

  test('không đổi logic driver/sync/API', () => {
    const expected = {
      'public/js/driver/core.js': '38b4ae850803c159415b872a76cd4355ee4dd21d8d5dae41e805d5b70f515c63',
      'public/js/driver/shell.js': 'e48165cb9661be43b7d026addca02fc286cda9f2e8872eb8385aad7a96ea9526',
      'public/js/driver/home.js': '989bfd98011e8a869411d1b46b6e7d6229d30941f282979edc1b1da6bb072c8b',
      'public/js/driver/sync.js': '707e62c63e1cbe08fd89ee8845f34378a2e88043bc50c6525394f08fc6be53d0',
      'public/js/driver/api-shim.js': 'e154ded7c675758b9d88a0e7dddba3fef8ccf58ff7329d18482500de1350363c',
      'public/js/driver/keg-receipt.js': '51b6d2018372666f26215865552de1938001fabf89fa766a9184114860dc44dc',
    };
    Object.entries(expected).forEach(([file, digest]) => expect(hash(file)).toBe(digest));
  });
});
