const { test } = require('@playwright/test');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';

test('DS2 responsive 8 viewport x 2 theme cho 9 route tiêu biểu', async ({ browser }) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, bypassCSP: true, serviceWorkers: 'block' });
  await context.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [], items: [], orders: [], customers: [], rows: [] }) })
  );
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill('Visual-local-2026!');
  await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('button[type="submit"]').click()]);
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));

  const routes = [
    ['dashboard', '/dashboard'], ['pos', '/sale'], ['customers', '/customers'],
    ['debts', '/debts'], ['stock', '/stock'], ['report', '/report'],
    ['delivery', '/delivery'], ['driver-login', '/auth/driver'], ['design-system', '/design-system/index.html'],
  ];
  const viewports = [375, 390, 430, 768, 1024, 1366, 1440, 1920];
  const themes = ['light', 'dark'];
  const fs = require('fs');
  const path = require('path');
  const crypto = require('crypto');
  const out = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-2.0');
  const hashes = new Map();

  for (const [name, route] of routes) {
    for (const width of viewports) {
      for (const theme of themes) {
        await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
        await page.goto(`${BASE}${route}${route.includes('?') ? '&' : '?'}ds2-theme=${theme}`, { waitUntil: 'domcontentloaded' });
        await page.evaluate((mode) => {
          document.documentElement.setAttribute('data-theme', mode);
          document.documentElement.classList.remove('light', 'dark');
          document.documentElement.classList.add(mode);
        }, theme);
        await page.waitForFunction(() => document.body && document.body.children.length > 0 && document.body.innerText.trim().length > 0, null, { timeout: 10000 });
        const metrics = await page.evaluate(() => ({
          theme: document.documentElement.getAttribute('data-theme'),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        if (metrics.theme !== theme) throw new Error(`theme ${theme} on ${name}/${width}`);
        if (metrics.scrollWidth > metrics.clientWidth + 1) throw new Error(`overflow ${name}/${width}/${theme}: ${metrics.scrollWidth} > ${metrics.clientWidth}`);
        const buffer = await page.screenshot({ fullPage: false, timeout: 60000, animations: 'disabled', caret: 'hide' });
        fs.writeFileSync(path.join(out, `${name}-${width}-${theme}.png`), buffer);
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        const key = `${width}-${theme}-${hash}`;
        if (hashes.has(key)) throw new Error(`duplicate screenshot ${name}/${width}/${theme} == ${hashes.get(key)}`);
        hashes.set(key, `${name}/${width}/${theme}`);
      }
    }
  }
  await page.close();
  await context.close();
});

test('DS2 ma trận ảnh: đủ 144 file, khác route, đúng kích thước', () => {
  const fs = require('fs');
  const path = require('path');
  const crypto = require('crypto');
  const out = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-2.0');
  const prefixes = ['dashboard', 'pos', 'customers', 'debts', 'stock', 'report', 'delivery', 'driver-login', 'design-system'];
  const viewports = [375, 390, 430, 768, 1024, 1366, 1440, 1920];
  const themes = ['light', 'dark'];
  const files = fs.readdirSync(out).filter((name) => name.endsWith('.png'));
  if (files.length !== 144) throw new Error(`expected 144 PNG files, got ${files.length}`);
  const hashes = new Set();
  for (const prefix of prefixes) {
    for (const width of viewports) {
      for (const theme of themes) {
        const name = `${prefix}-${width}-${theme}.png`;
        if (!files.includes(name)) throw new Error(`missing ${name}`);
        const buf = fs.readFileSync(path.join(out, name));
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        const key = `${width}-${theme}-${hash}`;
        if (hashes.has(key)) throw new Error(`duplicate ${name}`);
        hashes.add(key);
        if (buf.subarray(1, 4).toString() !== 'PNG') throw new Error(`not PNG ${name}`);
        if (buf.readUInt32BE(16) !== width) throw new Error(`bad width ${name}`);
      }
    }
  }
  const contact = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-2.0-contact-sheet.png');
  if (!fs.existsSync(contact)) throw new Error('missing contact sheet');
});