const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const ORIGIN = 'https://admin.biatuoitayninh.store';

const MOCK_CUSTOMERS = [
  { id: 101, name: 'Quán mẫu Tân Biên', phone: '0900000001', lat: 11.4907, lng: 105.9246, sale_id: 2001, date: '2026-12-24', total: 1250000, hasGPS: true },
  { id: 102, name: 'Quán mẫu Tam Hạp', phone: '0900000002', lat: 11.3123, lng: 106.0338, sale_id: 2002, date: '2026-12-24', total: 860000, hasGPS: true },
  { id: 103, name: 'Quán mẫu Châu Thành', phone: '0900000003', lat: 11.3521, lng: 106.0812, sale_id: 2003, date: '2026-12-24', total: 540000, hasGPS: true },
  { id: 104, name: 'Quán mẫu không GPS', phone: '', lat: null, lng: null, sale_id: 2004, date: '2026-12-24', total: 320000, hasGPS: false },
];
const MOCK_DATA = {
  customers: MOCK_CUSTOMERS,
  settings: { delivery_cost_per_km: 5000, delivery_base_cost: 0, distributor_lat: 11.3296571, distributor_lng: 106.1495642 },
  todayCount: MOCK_CUSTOMERS.length, today: '2026-12-24', distributorName: 'BeerPOS',
};
const MOCK_DEVICES = {
  availableHorizontal: 12, availableVertical: 5,
  customers: [
    { id: 101, name: 'Quán mẫu Tân Biên', phone: '0900000001', horizontal_fridge: 3, vertical_fridge: 1 },
    { id: 102, name: 'Quán mẫu Tam Hạp', phone: '0900000002', horizontal_fridge: 2, vertical_fridge: 0 },
    { id: 103, name: 'Quán mẫu Châu Thành', phone: '0900000003', horizontal_fridge: 1, vertical_fridge: 2 },
    { id: 104, name: 'Quán mẫu Dương Minh Châu', phone: '', horizontal_fridge: 0, vertical_fridge: 1 },
  ],
};
const LOCAL = {
  '/css/delivery.css': 'public/css/delivery.css',
  '/css/devices.css': 'public/css/devices.css',
  '/css/tokens.css': 'public/css/tokens.css',
  '/css/glass-system.css': 'public/css/glass-system.css',
  '/css/design-system.css': 'public/css/design-system.css',
  '/css/unified.css': 'public/css/unified.css',
};

async function route(r) {
  const req = r.request();
  const u = new URL(req.url());
  if (req.url().includes('unpkg.com') || u.pathname === '/js/realtime.js') return r.abort();
  if (u.pathname.startsWith('/map-tiles/')) return r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  if (u.pathname === '/api/devices/summary') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_DEVICES) });
  if (u.pathname.startsWith('/api/auth/me')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  if (u.pathname.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  const resp = await r.fetch();
  let body = await resp.text();
  const h = resp.headers(); delete h['content-encoding']; delete h['content-length'];
  if (u.pathname === '/delivery') {
    body = fs.readFileSync(path.join(ROOT, 'views/delivery.html'), 'utf8').replace('{{DELIVERY_DATA}}', JSON.stringify(MOCK_DATA));
    const prod = await (await fetch(ORIGIN + '/delivery')).text();
    const m = prod.match(/<div id="beerpos-icon-sprite"[\s\S]*?<\/div>\s*<div class="header">/i);
    if (m) body = body.replace('<div class="header">', m[0].replace(/<div class="header">$/i, '<div class="header">'));
  }
  if (u.pathname === '/devices') {
    body = body.replace('requireAuth();', '').replace('await loadVersion();', 'if(typeof loadVersion!=="function")window.loadVersion=async()=>{};');
  }
  if (LOCAL[u.pathname] && u.pathname !== '/delivery') body = fs.readFileSync(path.join(ROOT, LOCAL[u.pathname]), 'utf8');
  return r.fulfill({ status: resp.status(), headers: h, body });
}

(async () => {
  const b = await chromium.launch();
  for (const [pageKey, pathname] of [['delivery', '/delivery'], ['devices', '/devices']]) {
    for (const w of [390, 1440]) {
      for (const theme of ['light', 'dark']) {
        const ctx = await b.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
        await ctx.addInitScript((t) => { localStorage.setItem('theme', t); localStorage.setItem('auth_uid', '1'); localStorage.setItem('beer_session_token', 'demo'); }, theme);
        const p = await ctx.newPage();
        await p.route('**/*', route);
        await p.goto(ORIGIN + pathname, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#count', { timeout: 10000 }).catch(() => {});
        await p.waitForTimeout(300);
        const rep = await p.evaluate(() => {
          const overflow = [];
          document.querySelectorAll('*').forEach(el => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            if (r.width > window.innerWidth + 2 && r.height > 0 && cs.position !== 'fixed' && !cs.display.includes('none')) {
              overflow.push((typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : el.tagName) + ':' + Math.round(r.width));
            }
          });
          const smallTargets = [];
          document.querySelectorAll('button,a,input').forEach(el => {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && (r.height < 44 || r.width < 44) && getComputedStyle(el).visibility !== 'hidden') {
              smallTargets.push((el.tagName + (typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '')) + ':' + Math.round(r.width) + 'x' + Math.round(r.height));
            }
          });
          const hexInStyles = [];
          document.querySelectorAll('*').forEach(el => {
            const cs = getComputedStyle(el);
            ['backgroundImage','color','backgroundColor','borderTopColor'].forEach(prop => {
              const v = cs[prop];
              if (/#(?!0e2a47|c4922e)/i.test(v)) hexInStyles.push(prop + '=' + v.slice(0, 60));
            });
          });
          return {
            href: location.href,
            scrollWidth: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
            overflow: overflow.slice(0, 10),
            smallTargets: smallTargets.slice(0, 12),
            hexCount: hexInStyles.length,
            hexSample: hexInStyles.slice(0, 5),
            cards: document.querySelectorAll('.card,.customer-device-item').length,
          };
        });
        console.log(pageKey, w, theme, JSON.stringify(rep));
        await ctx.close();
      }
    }
  }
  await b.close();
})();
