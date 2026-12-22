const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['stock.html', 'purchases.html', 'kegs.html', 'walkin-kegs.html', 'devices.html'];

function read(file) {
  return fs.readFileSync(path.join(ROOT, 'views', file), 'utf8');
}

describe('Wave 3 glass rollout', () => {
  test.each(PAGES)('%s nạp glass layer sau design-system', (file) => {
    const html = read(file);
    expect(html).toContain('/css/glass-system.css');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toMatch(/<body[^>]*glass-page/);
  });

  test('stock: summary G2 và form nhập G3', () => {
    const html = read('stock.html');
    expect(html).toMatch(/class="card stat-card--green[^"]*glass-surface--soft[^"]*"/);
    expect(html).toMatch(/class="card mb-4 glass-surface glass-surface--solid" id="importFormCard"/);
    expect(html).toMatch(/id="purchaseHistorySection"[^>]*class="[^"]*glass-surface--solid/);
  });

  test('purchases: thông tin tồn G2, giỏ nhập G3', () => {
    const html = read('purchases.html');
    expect(html).toMatch(/id="kegInventorySection"[^>]*class="[^"]*glass-surface--soft/);
    expect(html).toMatch(/class="card stat-card--profit[^"]*glass-surface--solid[^"]*"/);
  });

  test('kegs: KPI G2, lịch sử G3', () => {
    const html = read('kegs.html');
    expect(html).toMatch(/class="card stat-card--green[^"]*glass-surface--soft/);
    expect(html).toMatch(/class="log-card card[^"]*glass-surface--solid/);
  });

  test('walkin-kegs: summary G2, danh sách G3', () => {
    const html = read('walkin-kegs.html');
    expect(html).toMatch(/class="summary-card glass-surface glass-surface--soft"/);
    expect(html).toContain("'<div class=\"card glass-surface glass-surface--solid\" style=\"border-radius:12px;padding:0 4px;\">'");
  });

  test('devices: KPI G2, section G3', () => {
    const html = read('devices.html');
    expect(html).toMatch(/class="device-kpi-card[^"]*glass-surface--soft/);
    expect(html).toMatch(/class="device-section-card glass-surface glass-surface--solid"/);
  });
});
