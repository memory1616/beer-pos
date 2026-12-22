const { test, expect } = require('D:/Beer/node_modules/@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const SHOT_DIR = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots');
const WORKTREE = path.join(__dirname, '..', '..');
const SCREENS = [
  { name: 'delivery', file: 'views/delivery.html', publicPath: '/delivery', substitutePlaceholder: true },
  { name: 'driver-login', file: 'views/driver/login.html', publicPath: '/driver/login', substitutePlaceholder: false },
];

const DRIVER_BODY = [
  '<header class="ds-appbar glass-surface"><span class="ds-appbar__text">',
  '<span class="ds-appbar__title">Cổng Tài xế</span>',
  '<span class="ds-appbar__sub">Tài xế minh họa</span></span></header>',
  '<main class="ds-main"><section class="ds-section">',
  '<div class="ds-card glass-surface--solid"><h2 class="ds-section__title">Ca giao hàng minh họa</h2>',
  '<p>Không dùng dữ liệu khách thật.</p></div></section></main>',
  '<nav class="ds-nav glass-surface">',
  '<a class="ds-nav__item is-active" href="#">Trang chủ</a>',
  '<a class="ds-nav__item" href="#">Đơn hàng</a></nav>',
].join('');

async function assetRoute(route, html, pathname) {
  const raw = route.request().url().split('?')[0];
  if (raw === BASE + pathname) {
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
  }
  for (const prefix of ['/css/', '/js/']) {
    if (raw.startsWith(BASE + prefix)) {
      const file = path.join(WORKTREE, 'public', raw.slice(BASE.length).replace(/^\//, ''));
      const type = prefix === '/css/' ? 'text/css' : 'application/javascript';
      if (fs.existsSync(file)) {
        return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file, 'utf8') });
      }
    }
  }
  return route.continue();
}

async function verifyAndCapture(page, viewport, theme, name) {
  await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
  await page.waitForTimeout(400);
  const info = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    hasGlassCss: Boolean(document.querySelector('link[href*="glass-system.css"]')),
    theme: document.documentElement.dataset.theme || '',
  }));
  expect(info.overflowX).toBe(false);
  expect(info.hasGlassCss).toBe(true);
  expect(info.theme).toBe(theme);
  await page.screenshot({ path: path.join(SHOT_DIR, `wave5-${name}-${viewport.width}-${theme}.png`), fullPage: false });
}

test('wave 5 glass screens — 390/1440, light/dark', async ({ browser }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      for (const screen of SCREENS) {
        const context = await browser.newContext({ viewport, colorScheme: theme === 'dark' ? 'dark' : 'light' });
        const page = await context.newPage();
        let html = fs.readFileSync(path.join(WORKTREE, screen.file), 'utf8');
        if (screen.substitutePlaceholder) {
          html = html.replace('{{DELIVERY_DATA}}', JSON.stringify({ customers: [], settings: {} }));
        }
        await page.route('**/*', (route) => assetRoute(route, html, screen.publicPath));
        await page.goto(BASE + screen.publicPath, { waitUntil: 'domcontentloaded' });
        await verifyAndCapture(page, viewport, theme, screen.name);
        await context.close();
      }

      // Driver portal: shell tĩnh minh họa, chặn script driver để tránh redirect/session thật.
      const context = await browser.newContext({ viewport, colorScheme: theme === 'dark' ? 'dark' : 'light' });
      const page = await context.newPage();
      const driverHtml = fs.readFileSync(path.join(WORKTREE, 'views/driver/index.html'), 'utf8')
        .replace('<div id="app"></div>', DRIVER_BODY)
        .replace(/<script src="\/js\/driver\/[^"]+"><\/script>/g, '');
      await page.route('**/*', (route) => assetRoute(route, driverHtml, '/driver'));
      await page.goto(BASE + '/driver', { waitUntil: 'domcontentloaded' });
      await verifyAndCapture(page, viewport, theme, 'driver-portal');
      await context.close();
    }
  }
});
