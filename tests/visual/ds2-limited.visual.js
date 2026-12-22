const { test } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-2.0-limited');

const ROUTES = [
  ['delivery-recon', '/delivery-recon'],
  ['install', '/install'],
  ['regions', '/regions'],
  ['preorders', '/preorders'],
  ['driver-sale', '/driver/ban-hang'],
  ['driver-delivery', '/driver/giao-hang'],
  ['driver-customers', '/driver/khach-hang'],
  ['driver-receipt', '/driver/phieu-thu-vo'],
];

const VIEWPORTS = [390, 1440];
const THEMES = ['light', 'dark'];

test('DS2 limited routes: 390/1440 x light/dark, glass layer, zero overflow', async ({ browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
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

  const hashes = new Set();
  for (const [name, route] of ROUTES) {
    for (const width of VIEWPORTS) {
      for (const theme of THEMES) {
        if (route.startsWith('/driver/') && theme === 'light') {
          // Driver Portal cố tình ép dark qua shell.js; chỉ chụp dark cho nhóm driver.
          continue;
        }
        await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
        await page.goto(`${BASE}${route}?ds2-theme=${theme}`, { waitUntil: 'domcontentloaded' });
        await page.evaluate((mode) => {
          localStorage.setItem('theme', mode);
          document.documentElement.setAttribute('data-theme', mode);
          document.documentElement.classList.remove('light', 'dark');
          document.documentElement.classList.add(mode);
        }, theme);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.evaluate((mode) => {
          document.documentElement.setAttribute('data-theme', mode);
          document.documentElement.classList.remove('light', 'dark');
          document.documentElement.classList.add(mode);
        }, theme);
        await page.waitForFunction(() => document.body && document.body.children.length > 0, null, { timeout: 10000 });
        const metrics = await page.evaluate(() => ({
          theme: document.documentElement.getAttribute('data-theme'),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          glassLink: Boolean(document.querySelector('link[href^="/css/glass-system.css"]')),
          glassVersion: getComputedStyle(document.documentElement).getPropertyValue('--glass-version').trim(),
        }));
        if (metrics.theme !== theme) throw new Error(`theme ${theme} on ${name}/${width}`);
        if (!metrics.glassLink || metrics.glassVersion !== '"2.0.0"') throw new Error(`missing DS2 layer on ${name}`);
        if (metrics.scrollWidth > metrics.clientWidth + 1) throw new Error(`overflow ${name}/${width}/${theme}: ${metrics.scrollWidth} > ${metrics.clientWidth}`);
        const buffer = await page.screenshot({ fullPage: false, timeout: 60000, animations: 'disabled', caret: 'hide' });
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        const key = `${width}-${theme}-${hash}`;
        if (hashes.has(key)) throw new Error(`duplicate screenshot ${name}/${width}/${theme}`);
        hashes.add(key);
        fs.writeFileSync(path.join(OUT, `${name}-${width}-${theme}.png`), buffer);
      }
    }
  }
  await page.close();
  await context.close();
});
