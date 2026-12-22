const { test, expect } = require('D:/Beer/node_modules/@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const SHOT_DIR = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots');
const WORKTREE = path.join(__dirname, '..', '..');
const PAGES = ['customers', 'customer-detail', 'debts'];

test('wave 4 glass screens — 390/1440, light/dark', async ({ browser }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      for (const name of PAGES) {
        const context = await browser.newContext({ viewport, colorScheme: theme === 'dark' ? 'dark' : 'light' });
        const page = await context.newPage();
        const html = fs.readFileSync(path.join(WORKTREE, 'views', `${name}.html`), 'utf8');
        await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
        await page.fill('input[name="username"]', 'admin');
        await page.fill('input[name="password"]', 'Visual-local-2026!');
        await Promise.all([
          page.waitForURL((url) => url.pathname === '/' || url.pathname === '/dashboard', { timeout: 15000 }),
          page.click('button[type="submit"]'),
        ]);
        await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
        await page.route('**/*', async (route) => {
          const url = route.request().url().split('?')[0];
          if (url === `${BASE}/${name}`) {
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
          }
          for (const prefix of ['/css/', '/js/']) {
            if (url.startsWith(BASE + prefix)) {
              const file = path.join(WORKTREE, 'public', url.slice(BASE.length).replace(/^\//, ''));
              const type = prefix === '/css/' ? 'text/css' : 'application/javascript';
              if (fs.existsSync(file)) return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file, 'utf8') });
            }
          }
          return route.continue();
        });
        await page.goto(`${BASE}/${name}`, { waitUntil: 'domcontentloaded' });
        await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
        await page.waitForTimeout(1200);
        const info = await page.evaluate(() => ({
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          hasGlassCss: Boolean(document.querySelector('link[href*="glass-system.css"]')),
          theme: document.documentElement.dataset.theme || '',
        }));
        expect(info.overflowX).toBe(false);
        expect(info.hasGlassCss).toBe(true);
        expect(info.theme).toBe(theme);
        await page.screenshot({ path: path.join(SHOT_DIR, `wave4-${name}-${viewport.width}-${theme}.png`), fullPage: false });
        await context.close();
      }
    }
  }
});
