const { test, expect } = require('D:/Beer/node_modules/@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const SHOT_DIR = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots');
const WORKTREE = path.join(__dirname, '..', '..');
const DASHBOARD_HTML = fs.readFileSync(path.join(WORKTREE, 'views', 'dashboard.html'), 'utf8');

test('dashboard glass Wave 2 — 390/1440, light/dark', async ({ browser }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport, colorScheme: theme === 'dark' ? 'dark' : 'light' });
      const page = await context.newPage();
      await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
      await page.fill('input[name="username"]', 'admin');
      await page.fill('input[name="password"]', 'Visual-local-2026!');
      await Promise.all([
        page.waitForURL((url) => url.pathname === '/' || url.pathname === '/dashboard', { timeout: 15000 }),
        page.click('button[type="submit"]'),
      ]);
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);

      await page.route('**/*', async (route) => {
        const request = route.request();
        const url = request.url();
        if (url.startsWith(BASE + '/css/')) {
          const clean = url.slice(BASE.length).split('?')[0];
          const file = path.join(WORKTREE, 'public', clean.replace(/^\//, ''));
          if (fs.existsSync(file)) {
            return route.fulfill({ status: 200, contentType: 'text/css', body: fs.readFileSync(file, 'utf8') });
          }
        }
        if (url.startsWith(BASE + '/js/')) {
          const clean = url.slice(BASE.length).split('?')[0];
          const file = path.join(WORKTREE, 'public', clean.replace(/^\//, ''));
          if (fs.existsSync(file)) {
            return route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(file, 'utf8') });
          }
        }
        if (url.split('?')[0] === BASE + '/dashboard' || url.split('?')[0] === BASE + '/') {
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: DASHBOARD_HTML });
        }
        return route.continue();
      });
      await page.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
      }, theme);
      await page.waitForTimeout(1500);

      const info = await page.evaluate(() => {
        const kpi = document.querySelector('.kpi-card.glass-surface--soft');
        const hub = document.querySelector('#dshSettingsHub.glass-surface');
        const table = document.querySelector('#driverReportTable.glass-data-table');
        const card = document.querySelector('.card.glass-surface--solid');
        return {
          hasKpi: Boolean(kpi),
          hasHub: Boolean(hub),
          hasTable: Boolean(table),
          hasSolidCard: Boolean(card),
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          theme: document.documentElement.dataset.theme || '',
        };
      });
      expect(info.hasKpi).toBe(true);
      expect(info.hasHub).toBe(true);
      expect(info.hasTable).toBe(true);
      expect(info.hasSolidCard).toBe(true);
      expect(info.overflowX).toBe(false);
      expect(info.theme).toBe(theme);

      await page.screenshot({
        path: path.join(SHOT_DIR, `dashboard-glass-wave2-${viewport.width}-${theme}.png`),
        fullPage: false,
      });
      await context.close();
    }
  }
});
