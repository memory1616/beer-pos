const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['report.html', 'analytics.html', 'sales-staff.html', 'expenses.html'];
const glass = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');
const read = (file) => fs.readFileSync(path.join(ROOT, 'views', file), 'utf8');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');

describe('Wave 6 report/analytics/staff glass rollout', () => {
  test.each(PAGES)('%s nạp glass layer sau design-system và có glass-page', (file) => {
    const html = read(file);
    expect(html).toContain('/css/glass-system.css');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toMatch(/<body[^>]*glass-page/);
  });

  test('report giữ logic tính lãi và bảng nhập hàng', () => {
    const html = read('report.html');
    expect(html).toContain("animateNumber('kpiNetProfit', netProfit, fmtVNDShort)");
    expect(html).toContain('id="purchaseTableWrap"');
    expect(glass).toContain('.kpi-card.glass-surface--soft');
    expect(glass).toContain('.purchase-mini-table.glass-data-table');
  });

  test('analytics/staff/expenses dùng KPI G2 và panel G3', () => {
    expect(glass).toContain('.analytics-page .card');
    expect(glass).toContain('.ss-card');
    expect(glass).toContain('.expenses-page .card');
    expect(read('sales-staff.html')).toContain('id="driverSalaryDetailContent"');
  });

  test('không đổi logic expenses.js', () => {
    expect(hash('public/js/expenses.js')).toBe('46464db2d3f5a85609b0eef5a2a45682556d1e2b0a042b1073add5fcf66adfae');
  });
});
