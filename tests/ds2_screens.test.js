const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GLASS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');

const MAP = [
  ['.ds-appbar.glass-nav', 'nav dùng chung'],
  ['.kpi-card.glass-kpi-card', 'dashboard KPI'],
  ['.app.glass-table', 'POS app shell/cart'],
  ['.modal-sheet-v2.glass-form', 'form trong modal stock/POS'],
  ['.dbt-section.glass-table', 'ledger công nợ'],
  ['.cust-row.glass-card', 'thẻ khách hàng'],
  ['.report-tabs.glass-tabs', 'tab báo cáo'],
  ['.date-range-modal-sheet.glass-modal', 'modal chọn ngày'],
  ['.delivery-page #list .card.glass-table', 'danh sách giao hàng'],
  ['.ds-auth__card.glass-modal', 'driver login'],
];

describe('DS2 screen component mapping', () => {
  test.each(MAP)('%s được map cho %s', (selector) => {
    expect(GLASS).toContain(selector);
  });

  test('delivery placeholder và driver primary vẫn nguyên', () => {
    const delivery = fs.readFileSync(path.join(ROOT, 'views', 'delivery.html'), 'utf8');
    expect(delivery).toContain('{{DELIVERY_DATA}}');
    const driverCss = fs.readFileSync(path.join(ROOT, 'public', 'css', 'driver-system.css'), 'utf8');
    expect(driverCss).toMatch(/\.ds-btn--primary[\s\S]{0,400}var\(--ds-grad-brand\)/);
  });

  test('JS nghiệp vụ bị hash-lock không thay đổi', () => {
    const crypto = require('crypto');
    const EXPECTED = {
      'public/js/customers.js': '7cc0a3ec8b92b3bf58f9dadf1dc2c2ca67ea4c1e5a143e999784fd7ac09c4c8d',
      'public/js/debts.js': '3b0af6674edaf7cbd82bac3c467b7b1fb6e7a2947f298f7b776deec3d446e9a9',
    };
    Object.entries(EXPECTED).forEach(([file, hash]) => {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');
      expect(actual).toBe(hash);
    });
  });
});
