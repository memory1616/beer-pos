const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['customers.html', 'customer-detail.html', 'debts.html'];
const glass = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');

function read(file) {
  return fs.readFileSync(path.join(ROOT, 'views', file), 'utf8');
}

describe('Wave 4 customer/debt glass rollout', () => {
  test.each(PAGES)('%s nạp glass layer sau design-system và có glass-page', (file) => {
    const html = read(file);
    expect(html).toContain('/css/glass-system.css');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toMatch(/<body[^>]*glass-page/);
  });

  test('danh sách khách: toolbar G1 và thẻ khách G2 bằng selector có sẵn', () => {
    expect(glass).toContain('.cust-toolbar.glass-surface');
    expect(glass).toContain('.cust-row.glass-surface--soft');
  });

  test('chi tiết khách: tab G2 và nội dung tab G3', () => {
    const html = read('customer-detail.html');
    expect(glass).toContain('.cd-tabs-wrapper.glass-surface');
    expect(glass).toContain('.cd-tab-content.glass-surface--solid');
    expect(html).toContain("const mapUrl = 'https://www.google.com/maps/search/?api=1&query='");
    expect(html).not.toContain('/share-location-zalo');
  });

  test('công nợ: bút toán, bảng và Sepay dùng G3; badge có chữ', () => {
    expect(glass).toContain('.dbt-section.glass-surface--solid');
    expect(glass).toContain('.dbt-table.glass-data-table');
    expect(glass).toContain('.dbt-kpi.glass-surface--soft');
    const debtsJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'debts.js'), 'utf8');
    ['Công nợ đầu kỳ', 'Nợ đơn hàng', 'Thanh toán', 'Tiền khách nợ lại'].forEach((label) => {
      expect(debtsJs).toContain(label);
    });
  });

  test('không đổi logic customers.js/debts.js', () => {
    const expected = {
      'public/js/customers.js': '7cc0a3ec8b92b3bf58f9dadf1dc2c2ca67ea4c1e5a143e999784fd7ac09c4c8d',
      'public/js/debts.js': '3b0af6674edaf7cbd82bac3c467b7b1fb6e7a2947f298f7b776deec3d446e9a9',
    };
    Object.entries(expected).forEach(([file, hash]) => {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');
      expect(actual).toBe(hash);
    });
  });
});
