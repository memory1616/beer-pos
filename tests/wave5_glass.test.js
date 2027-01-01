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
      'public/js/driver/core.js': '303ca8e3a7400088cd0093d2d23c6e451901397dd7cd073be679c7c45ec8b6d1',
      'public/js/driver/shell.js': '1713956fe1a2c7247e385bda554f75a8bf46eb3c3d4c866daa4354c99cef26b4',
      'public/js/driver/home.js': '17934b9353daca24d8dc3b94efaeafdf9770943ed4a3ff0ecc45b1c4b7e703ef',
      'public/js/driver/sync.js': '7dbdb5f7c8985b95ef1c2c5b3c7a0724b97dfcc465017965d6c2b55237817062',
      'public/js/driver/api-shim.js': '2ec37023afdb9f66bd66d800076fd5494180f92933b35e872f433575140006a4',
      'public/js/driver/keg-receipt.js': 'c9bc7e98bdbdfcc105370d2cf49d352d19fad571248312b81c58eea1ef683c03',
    };
    Object.entries(expected).forEach(([file, digest]) => expect(hash(file)).toBe(digest));
  });
});
