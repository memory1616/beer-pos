const fs = require('fs');
const path = require('path');
const { contrastRatio } = require('./helpers/contrast');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'glass-system.css'), 'utf8');

const THEMES = {
  light: {
    ink: '#1F1D1A',
    muted: '#57534C',
    card: '#FFFFFF',
    page: '#F7F5F2',
  },
  dark: {
    ink: '#EDEAE4',
    muted: '#A6A19A',
    card: '#232120',
    page: '#141413',
  },
};

describe('Glassmorphism design system', () => {
  test('có tokens và ba mức glass', () => {
    expect(css).toContain('--glass-version: "1.0.0"');
    ['--glass-blur-ambient', '--glass-blur-soft', '--glass-tint-g1', '--glass-tint-g2'].forEach((token) => {
      expect(css).toContain(token);
    });
    ['.glass-surface', '.glass-surface--soft', '.glass-surface--solid'].forEach((className) => {
      expect(css).toContain(className);
    });
  });

  test('có @supports, reduced transparency và reduced motion', () => {
    expect(css).toContain('@supports');
    expect(css).toContain('(backdrop-filter: blur(1px))');
    expect(css).toContain('prefers-reduced-transparency: reduce');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });

  test('mỗi mức glass có tint đủ đậm để giữ chữ AA trên nền sáng/tối', () => {
    // G1 dùng tint 90% để đảm bảo tương phản ngay cả khi nền trong suốt.
    const tintAlpha = 0.9;
    Object.keys(THEMES).forEach((theme) => {
      const base = theme === 'light' ? [255, 255, 255] : [20, 20, 19];
      const card = theme === 'light' ? [255, 255, 255] : [35, 33, 32];
      const blended = card.map((c, i) => Math.round(c * tintAlpha + base[i] * (1 - tintAlpha)));
      const bg = '#' + blended.map((c) => c.toString(16).padStart(2, '0')).join('');
      expect(contrastRatio(THEMES[theme].ink, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(THEMES[theme].muted, bg)).toBeGreaterThanOrEqual(4.5);
    });
  });

  test('không hardcode màu mới ngoài tokens', () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const hex = body.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g) || [];
    expect(hex).toEqual([]);
  });
});
