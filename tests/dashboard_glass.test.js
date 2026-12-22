const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'views', 'dashboard.html'), 'utf8');

describe('Dashboard glassmorphism Wave 2', () => {
  test('KPI cards dùng G2 soft', () => {
    const kpiCards = html.match(/class="kpi-card(?:\s+[^"]*)?"/g) || [];
    expect(kpiCards.length).toBeGreaterThan(8);
    kpiCards.forEach((cls) => expect(cls).toContain('glass-surface--soft'));
  });

  test('hub cài đặt dùng G1 ambient', () => {
    expect(html).toMatch(/class="dsh-settings-hub[^"]*glass-surface"/);
  });

  test('báo cáo tài xế dùng G3 solid', () => {
    expect(html).toMatch(/class="table glass-data-table" id="driverReportTable"/);
    expect(html).toMatch(/class="card[^"]*glass-surface--solid[^"]*"/);
  });
});
