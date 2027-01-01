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
      'public/js/customers.js': '09410c1054ac601195d75889cab9402d95f1e519b7d0e8e150f587579e4f2eaa',
      'public/js/debts.js': '36657f604c52acc6312596e3f420cdb42492a8148ef781ca1af764f2916b1ac5',
    };
    Object.entries(expected).forEach(([file, hash]) => {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex');
      expect(actual).toBe(hash);
    });
  });
});
