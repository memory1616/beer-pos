/**
 * Chụp audit UI cho /delivery và /devices bằng dữ liệu mẫu (KHÔNG dùng dữ liệu khách thật).
 * Chặn resource ngoài (unpkg, map-tiles) để chụp ổn định, inject mock cho /api/*.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ORIGIN = 'https://admin.biatuoitayninh.store';
const OUT = path.join(__dirname, '..', '..', 'audit', 'ui-ux', 'screenshots', 'delivery-devices');

const MOCK_CUSTOMERS = [
  { id: 101, name: 'Quán mẫu Tân Biên', phone: '0900000001', lat: 11.4907, lng: 105.9246, sale_id: 2001, date: '2026-12-24', total: 1250000, hasGPS: true },
  { id: 102, name: 'Quán mẫu Tam Hạp', phone: '0900000002', lat: 11.3123, lng: 106.0338, sale_id: 2002, date: '2026-12-24', total: 860000, hasGPS: true },
  { id: 103, name: 'Quán mẫu Châu Thành', phone: '0900000003', lat: 11.3521, lng: 106.0812, sale_id: 2003, date: '2026-12-24', total: 540000, hasGPS: true },
  { id: 104, name: 'Quán mẫu không GPS', phone: '', lat: null, lng: null, sale_id: 2004, date: '2026-12-24', total: 320000, hasGPS: false },
];

const MOCK_DATA = {
  customers: MOCK_CUSTOMERS,
  settings: { delivery_cost_per_km: 5000, delivery_base_cost: 0, distributor_lat: 11.3296571, distributor_lng: 106.1495642 },
  todayCount: MOCK_CUSTOMERS.length,
  today: '2026-12-24',
  distributorName: 'BeerPOS',
};

const MOCK_DEVICES_SUMMARY = {
  availableHorizontal: 12,
  availableVertical: 5,
  customers: [
    { id: 101, name: 'Quán mẫu Tân Biên', phone: '0900000001', horizontal_fridge: 3, vertical_fridge: 1 },
    { id: 102, name: 'Quán mẫu Tam Hạp', phone: '0900000002', horizontal_fridge: 2, vertical_fridge: 0 },
    { id: 103, name: 'Quán mẫu Châu Thành', phone: '0900000003', horizontal_fridge: 1, vertical_fridge: 2 },
    { id: 104, name: 'Quán mẫu Dương Minh Châu', phone: '', horizontal_fridge: 0, vertical_fridge: 1 },
  ],
};

const MOCK_CUSTOMER_DETAIL = {
  id: 101, name: 'Quán mẫu Tân Biên', phone: '0900000001',
  horizontal_fridge: 3, vertical_fridge: 1, deposit: 2500000,
  address: 'Đường mẫu, xã mẫu, Tây Ninh', note: 'Giao buổi sáng',
};

// Chuyển CSS/JS local vào response của production để chụp bản đang sửa
const FILE_MAP = {
  '/css/delivery.css': path.join(__dirname, '..', '..', 'public', 'css', 'delivery.css'),
  '/css/devices.css': path.join(__dirname, '..', '..', 'public', 'css', 'devices.css'),
  '/css/tokens.css': path.join(__dirname, '..', '..', 'public', 'css', 'tokens.css'),
  '/css/glass-system.css': path.join(__dirname, '..', '..', 'public', 'css', 'glass-system.css'),
  '/css/design-system.css': path.join(__dirname, '..', '..', 'public', 'css', 'design-system.css'),
  '/css/unified.css': path.join(__dirname, '..', '..', 'public', 'css', 'unified.css'),
};

async function routeMock(r) {
  const req = r.request();
  const url = req.url();
  const u = new URL(url);
  if (url.includes('unpkg.com') || u.pathname.startsWith('/map-tiles/')) {
    // Tile giả 1x1 để bản đồ không hiện lỗi
    if (u.pathname.startsWith('/map-tiles/')) {
      return r.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
      });
    }
    return r.abort();
  }
  if (u.pathname === '/api/devices/summary') {
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_DEVICES_SUMMARY) });
  }
  if (u.pathname.startsWith('/api/customers/')) {
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_CUSTOMER_DETAIL) });
  }
  if (u.pathname.startsWith('/api/auth/me')) {
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 1, username: 'demo' }) });
  }

  const resp = await r.fetch();
  let body = await resp.text();
  const headers = resp.headers();
  delete headers['content-encoding'];
  delete headers['content-length'];

  if (u.pathname === '/delivery') {
    body = body.replace(/var data = \{[\s\S]*?\};\s*var customers/,
      'var data = ' + JSON.stringify(MOCK_DATA) + '; var customers');
  }
  if (u.pathname === '/devices') {
    body = body.replace('requireAuth();', '');
    body = body.replace('await loadVersion();', 'window.loadVersion = window.loadVersion || (async()=>{});');
  }
  // Thay CSS local nếu file tồn tại
  if (FILE_MAP[u.pathname] && fs.existsSync(FILE_MAP[u.pathname])) {
    body = fs.readFileSync(FILE_MAP[u.pathname], 'utf8');
  }
  return r.fulfill({ status: resp.status(), headers, body });
}

async function shoot(page, name) {
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, name), fullPage: true });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();

  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    await context.addInitScript((t) => {
      localStorage.setItem('theme', t);
      localStorage.setItem('auth_uid', '1');
      localStorage.setItem('beer_session_token', 'demo-token');
    }, theme);
    const page = await context.newPage();
    await page.route('**/*', routeMock);

    await page.goto(ORIGIN + '/delivery', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await shoot(page, `delivery-1440-${theme}.png`);
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, `delivery-390-${theme}.png`);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(ORIGIN + '/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('#kpiHorizontal', { timeout: 10000 }).catch(() => {});
    await shoot(page, `devices-1440-${theme}.png`);
    // Mở modal thêm tủ để kiểm tra
    await page.locator('.device-fab').first().click().catch(() => {});
    await shoot(page, `devices-add-modal-${theme}.png`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(ORIGIN + '/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('#kpiHorizontal', { timeout: 10000 }).catch(() => {});
    await shoot(page, `devices-390-${theme}.png`);

    await context.close();
  }
  await browser.close();
  console.log('Đã chụp xã:', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
