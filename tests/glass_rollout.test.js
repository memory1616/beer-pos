const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dashboard = fs.readFileSync(path.join(ROOT, 'views', 'dashboard.html'), 'utf8');
const sale = fs.readFileSync(path.join(ROOT, 'views', 'sales.html'), 'utf8');
const demo = fs.readFileSync(path.join(ROOT, 'public', 'design-system', 'index.html'), 'utf8');

describe('Glassmorphism rollout', () => {
  test('dashboard nạp glass layer sau design-system', () => {
    expect(dashboard).toContain('/css/glass-system.css');
    expect(dashboard.indexOf('/css/glass-system.css')).toBeGreaterThan(dashboard.indexOf('/css/design-system.css'));
    expect(dashboard).toContain('glass-page');
  });

  test('POS giữ màu nền dữ liệu đặc (G3), không blur bảng/form', () => {
    expect(sale).toContain('/css/glass-system.css');
    expect(sale).toContain('glass-surface--solid');
    expect(sale).not.toMatch(/glass-data-table[^\n]*backdrop-filter/);
  });

  test('design-system demo có mẫu glass và không dùng dữ liệu khách thật', () => {
    expect(demo).toContain('/css/glass-system.css');
    expect(demo).toContain('Lớp kính G1 / G2 / G3');
    expect(demo).toContain('Số liệu dưới đây là giả');
  });
});
