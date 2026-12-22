const { test, expect } = require('D:/Beer/node_modules/@playwright/test');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3037';
const SHOT_DIR = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots');
const WORKTREE = path.join(__dirname, '..', '..');
const PAGES = ['qr-settings', 'report-notify', 'push-notify', 'sessions', 'audit-log', 'promo-settings'];

test('wave 7 glass screens — 390/1440, light/dark', async ({ browser }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      for (const name of PAGES) {
        const context = await browser.newContext({ viewport, colorScheme: theme === 'dark' ? 'dark' : 'light' });
        const page = await context.newPage();
        const html = fs.readFileSync(path.join(WORKTREE, 'views', `${name}.html`), 'utf8');
        await page.route('**/*', async (route) => {
          const raw = route.request().url().split('?')[0];
          if (raw === `${BASE}/${name}`) {
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
          }
          if (raw.startsWith(BASE + '/api/')) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, data: [] }) });
          }
          for (const prefix of ['/css/', '/js/']) {
            if (raw.startsWith(BASE + prefix)) {
              const file = path.join(WORKTREE, 'public', raw.slice(BASE.length).replace(/^\//, ''));
              const type = prefix === '/css/' ? 'text/css' : 'application/javascript';
              if (fs.existsSync(file)) return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file, 'utf8') });
            }
          }
          return route.continue();
        });
        await page.goto(`${BASE}/${name}`, { waitUntil: 'domcontentloaded' });
        await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
        const hasGlassLink = await page.evaluate(() => Boolean(document.querySelector('link[href*="glass-system.css"]')));
        if (!hasGlassLink) {
          const css = fs.readFileSync(path.join(WORKTREE, 'public', 'css', 'glass-system.css'), 'utf8');
          await page.addStyleTag({ content: css });
        }
        await page.waitForTimeout(600);
        const info = await page.evaluate(() => ({
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          theme: document.documentElement.dataset.theme || '',
        }));
        expect(info.overflowX).toBe(false);
        expect(info.theme).toBe(theme);
        await page.screenshot({ path: path.join(SHOT_DIR, `wave7-${name}-${viewport.width}-${theme}.png`), fullPage: false });
        await context.close();
      }
    }
  }
});
