const { test } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'design-system-2.0');
const VIEWPORTS = [375, 390, 430, 768, 1024, 1366, 1440, 1920];
const THEMES = ['light', 'dark'];
const ROUTES = [
  ['dashboard', '/dashboard'],
  ['pos', '/sales'],
  ['customers', '/customers'],
  ['debts', '/debts'],
  ['stock', '/stock'],
  ['report', '/report'],
  ['delivery', '/delivery'],
  ['driver-login', '/driver/login'],
  ['design-system', '/design-system/index.html'],
];

fs.mkdirSync(OUT, { recursive: true });
const EMPTY_JSON = JSON.stringify({ success: true, data: [], items: [], orders: [], customers: [], rows: [] });

test('DS2 responsive 8 viewport x 2 theme cho route tiêu biểu', async ({ browser }) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, bypassCSP: true, serviceWorkers: 'block' });
  await context.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: EMPTY_JSON })
  );

  for (const [name, route] of ROUTES) {
    for (const width of VIEWPORTS) {
      for (const theme of THEMES) {
        const page = await context.newPage();
        try {
          await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
          await page.goto(`${BASE}${route}${route.includes('?') ? '&' : '?'}ds2-theme=${theme}`, { waitUntil: 'domcontentloaded' });
          await page.evaluate((mode) => {
            document.documentElement.setAttribute('data-theme', mode);
            document.documentElement.classList.remove('light', 'dark');
            document.documentElement.classList.add(mode);
          }, theme);
          await page.waitForFunction(() => {
            const body = document.body;
            return body && body.children.length > 0 && body.innerText.trim().length > 0;
          }, null, { timeout: 10000 });
          const metrics = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          if (metrics.scrollWidth > metrics.clientWidth + 1) {
            throw new Error(`overflow ngang: ${metrics.scrollWidth} > ${metrics.clientWidth}`);
          }
          await page.screenshot({ path: path.join(OUT, `${name}-${width}-${theme}.png`), fullPage: false, timeout: 30000, animations: 'disabled', caret: 'hide' });
        } finally {
          await page.close();
        }
      }
    }
  }

  await context.close();
});