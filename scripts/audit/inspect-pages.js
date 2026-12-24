const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'delivery-devices', 'baseline.json'), 'utf8'));

async function main() {
  const browser = await chromium.launch();
  for (const pageInfo of [
    { name: 'delivery', path: '/delivery' },
    { name: 'devices', path: '/devices' },
  ]) {
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
      await ctx.addInitScript((t) => {
        localStorage.setItem('theme', t);
        localStorage.setItem('auth_uid', '1');
        localStorage.setItem('beer_session_token', 'demo-token');
      }, theme);
      const page = await ctx.newPage();
      await page.route('**/*', async (r) => {
        const u = new URL(r.request().url());
        if (u.pathname.startsWith('/map-tiles/')) return r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
        if (r.request().url().includes('unpkg.com')) return r.abort();
        if (u.pathname === '/api/devices/summary') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableHorizontal: 12, availableVertical: 5, customers: [{ id: 1, name: 'Quán mẫu A', phone: '0900000001', horizontal_fridge: 3, vertical_fridge: 1 }] }) });
        if (u.pathname.startsWith('/api/auth/me')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 1 }) });
        const resp = await r.fetch();
        let body = await resp.text();
        const headers = resp.headers();
        delete headers['content-encoding']; delete headers['content-length'];
        if (u.pathname === '/delivery') {
          body = body.replace(/var data = \{[\s\S]*?\};\s*var customers/, 'var data = ' + JSON.stringify(baseline) + '; var customers');
        }
        if (u.pathname === '/devices') body = body.replace('requireAuth();', '');
        const local = FILE_MAP[u.pathname];
        if (local && fs.existsSync(local)) body = fs.readFileSync(local, 'utf8');
        return r.fulfill({ status: resp.status(), headers, body });
      });
      await page.goto('https://admin.biatuoitayninh.store' + pageInfo.path, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(1200);
      const report = await page.evaluate(() => {
        const q = (s) => document.querySelector(s);
        const cs = (s) => { const el = q(s); return el ? getComputedStyle(el) : null; };
        const box = (s) => { const el = q(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
        const overflow = [];
        document.querySelectorAll('*').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > window.innerWidth + 2 && r.height > 0 && getComputedStyle(el).position !== 'fixed') {
            overflow.push((el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : el.tagName) + ':' + Math.round(r.width));
          }
        });
        return {
          href: location.href,
          theme: document.documentElement.dataset.theme,
          bodyClasses: document.body.className,
          scrollWidth: document.documentElement.scrollWidth,
          viewport: window.innerWidth,
          overflow: overflow.slice(0, 12),
          headerBg: cs('.header')?.backgroundColor,
          contentMax: cs('.content')?.maxWidth,
          map: box('#map'),
          card: box('.card'),
          kpi: box('.device-kpi-card'),
          app: box('#app'),
          bottomNav: box('#bottomNavContainer'),
          scripts: [...document.scripts].map((s) => s.src).filter(Boolean).map((s) => new URL(s).pathname),
          links: [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => new URL(l.href).pathname),
        };
      });
      console.log(pageInfo.name, theme, JSON.stringify(report, null, 2));
      await ctx.close();
    }
  }
  await browser.close();
}

const FILE_MAP = {
  '/css/delivery.css': path.join(__dirname, '..', '..', 'public', 'css', 'delivery.css'),
  '/css/devices.css': path.join(__dirname, '..', '..', 'public', 'css', 'devices.css'),
  '/css/tokens.css': path.join(__dirname, '..', '..', 'public', 'css', 'tokens.css'),
  '/css/glass-system.css': path.join(__dirname, '..', '..', 'public', 'css', 'glass-system.css'),
  '/css/design-system.css': path.join(__dirname, '..', '..', 'public', 'css', 'design-system.css'),
  '/css/unified.css': path.join(__dirname, '..', '..', 'public', 'css', 'unified.css'),
};
main().catch((e) => { console.error(e); process.exit(1); });
