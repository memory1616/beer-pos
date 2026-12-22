const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GLASS = path.join(ROOT, 'public', 'css', 'glass-system.css');
const DEMO = path.join(ROOT, 'public', 'design-system', 'index.html');

const COMPONENTS = [
  'glass-card',
  'glass-kpi-card',
  'glass-sidebar',
  'glass-nav',
  'glass-modal',
  'glass-dropdown',
  'glass-table',
  'glass-form',
  'glass-tabs',
  'glass-chart',
  'glass-status',
  'glass-toast',
  'glass-drawer',
];

describe('DS2 component library', () => {
  test('glass-system.css định nghĩa đủ 13 component', () => {
    const css = fs.readFileSync(GLASS, 'utf8');
    COMPONENTS.forEach((name) => expect(css).toContain('.' + name));
  });

  test('demo nạp glass sau design-system và có mẫu cho mỗi component', () => {
    const html = fs.readFileSync(DEMO, 'utf8');
    expect(html.indexOf('/css/glass-system.css')).toBeGreaterThan(html.indexOf('/css/design-system.css'));
    expect(html).toContain('Design System 2.0.0');
    expect(html).toContain('Số liệu dưới đây là giả');
    COMPONENTS.forEach((name) => expect(html).toContain(name));
  });
});
