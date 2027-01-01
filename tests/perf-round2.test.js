/**
 * Hiệu năng vòng 2 (2027-01-01): khoá các tối ưu đã thực hiện để không tái phát.
 * 1. CSS không còn @import chuỗi (tokens/theme/icons/font nạp bằng <link> song song).
 * 2. Nginx không gắn no-cache ghi đè header immutable của Express cho JS/CSS.
 * 3. Dexie không nạp sync ở <head> trang bán hàng; sales nạp tuần tự trước db.js.
 * 4. Socket.IO client không nạp sync ở dashboard/sales (realtime.js tự tải).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('perf vòng 2 — CSS @import waterfall', () => {
  test('unified/tokens/driver-system/driver/bottomnav không còn @import url(', () => {
    ['public/css/unified.css', 'public/css/tokens.css', 'public/css/driver-system.css',
     'public/css/driver.css', 'public/css/bottomnav.css'].forEach((f) => {
      expect(read(f)).not.toMatch(/@import\s+url\(/);
    });
  });

  test('trang dùng unified.css nạp font+tokens+theme+icons bằng <link> trước unified', () => {
    const html = read('views/dashboard.html');
    const iFont = html.indexOf('/fonts/be-vietnam-pro.css');
    const iTok = html.indexOf('/css/tokens.css');
    const iUni = html.indexOf('/css/unified.css');
    expect(iFont).toBeGreaterThan(-1);
    expect(iTok).toBeGreaterThan(iFont);
    expect(iUni).toBeGreaterThan(iTok);
  });

  test('trang driver nạp font+tokens+icons bằng <link> trước driver CSS', () => {
    const html = read('views/driver/index.html');
    expect(html.indexOf('/css/tokens.css')).toBeLessThan(html.indexOf('/css/driver.css'));
    expect(html.indexOf('/css/icons.css')).toBeLessThan(html.indexOf('/css/driver.css'));
  });
});

describe('perf vòng 2 — Nginx cache header & Dexie/Socket.IO', () => {
  test('Nginx không còn add_header Cache-Control no-cache cho block JS/CSS tĩnh', () => {
    const conf = read('deploy/nginx/beerpos.conf');
    expect(conf).not.toMatch(/location ~\* \\\.\(js\|css\)\$ \{[^}]*add_header Cache-Control "no-cache/s);
    // SW vẫn phải no-store tuyệt đối
    expect(conf).toContain('location = /sw.v2.js');
    expect(conf).toMatch(/no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0/);
  });

  test('sales.html không nạp Dexie sync ở head, nhưng nạp tuần tự trước db.js', () => {
    const html = read('views/sales.html');
    const head = html.split('</head>')[0];
    expect(head).not.toContain('dexie.min.js');
    const body = html.slice(html.indexOf('</head>'));
    expect(body.indexOf('dexie.min.js')).toBeLessThan(body.indexOf("loadScript('/db.js"));
    expect(body.indexOf('dexie.min.js')).toBeGreaterThan(-1);
    expect(body).not.toContain("loadScript('/socket.io/socket.io.js')");
  });

  test('driver/sale.html không nạp Dexie (không có db.js/window.db trong luồng tài xế)', () => {
    const html = read('views/driver/sale.html');
    expect(html).not.toContain('dexie.min.js');
  });

  test('dashboard.html không nạp socket.io sync blocking', () => {
    const html = read('views/dashboard.html');
    expect(html).not.toContain('<script src="/socket.io/socket.io.js"></script>');
  });

  test('server version-bust cả /core/ và /fonts/ để <link> mới có content-hash', () => {
    const src = read('src/http/appMiddleware.js');
    expect(src).toContain("path.startsWith('/core/')");
    expect(src).toContain("path.startsWith('/fonts/')");
  });
});
