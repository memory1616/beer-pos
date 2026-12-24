const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  p.on('console', m => console.log('CONSOLE', m.type(), m.text().slice(0, 220)));
  p.on('pageerror', e => console.log('PAGEERR', e.message.slice(0, 220)));
  p.on('requestfailed', r => console.log('REQFAIL', r.url().slice(0, 120), r.failure() && r.failure().errorText));
  await p.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (r.request().url().includes('unpkg.com')) return r.abort();
    if (u.pathname.startsWith('/map-tiles/')) return r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    if (u.pathname === '/api/devices/summary') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableHorizontal: 12, availableVertical: 5, customers: [{ id: 1, name: 'Quán mẫu A', phone: '0900000001', horizontal_fridge: 3, vertical_fridge: 1 }] }) });
    if (u.pathname.startsWith('/api/auth/me')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const resp = await r.fetch();
    let body = await resp.text();
    const h = resp.headers(); delete h['content-encoding']; delete h['content-length'];
    if (u.pathname === '/js/realtime.js') return r.abort();
    if (u.pathname === '/devices') {
      console.log('REQ devices raw hasAuth', body.includes('requireAuth();'));
      body = body.replace('requireAuth();', '').replace('await loadVersion();', 'if(typeof loadVersion!=="function")window.loadVersion=async()=>{};');
    }
    if (u.pathname === '/css/devices.css') body = fs.readFileSync('public/css/devices.css', 'utf8');
    return r.fulfill({ status: resp.status(), headers: h, body });
  });
  await p.goto('https://admin.biatuoitayninh.store/devices', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  console.log('URL_AFTER', p.url());
  console.log('url', p.url(), 'kpi', await p.locator('#kpiHorizontal').count(), 'app len', await p.locator('#app').count());
  await b.close();
})();
