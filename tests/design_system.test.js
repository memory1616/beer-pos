/**
 * Khoá Design System 1.0: navy cho nút, vàng cho điểm nhấn,
 * và tương phản chữ trắng trên nút navy.
 * Không đổi các token --accent / chữ / promo mà theme_contrast.test.js đang khoá.
 */
const fs = require('fs');
const path = require('path');
const { contrastRatio } = require('./helpers/contrast');

const TOKENS = path.join(__dirname, '..', 'public', 'css', 'tokens.css');
const css = fs.readFileSync(TOKENS, 'utf8');

function tokenValue(name, theme) {
  const bare = name.replace(/^--/, '');
  const darkStart = css.indexOf(':root[data-theme="dark"]');
  const lightStart = css.indexOf(':root[data-theme="light"]');
  const region =
    theme === 'dark'
      ? css.slice(darkStart, lightStart > darkStart ? lightStart : undefined)
      : css.slice(lightStart);
  const re = new RegExp('--' + bare.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+);');
  const match = region.match(re);
  return match ? match[1].trim() : null;
}

describe('Beer POS Design System 1.0', () => {
  test('có phiên bản và tên hệ thống', () => {
    expect(css).toContain('--ds-version: "1.1.0"');
    expect(css).toContain('--brand-navy: #0E2A47');
  });

  test('navy nút chính có ở cả hai theme', () => {
    expect(tokenValue('--brand-primary', 'light')).toBe('#123252');
    expect(tokenValue('--brand-primary', 'dark')).toBe('#3D6AAB');
    expect(tokenValue('--on-brand-primary', 'light')).toBe('#FFFFFF');
    expect(tokenValue('--on-brand-primary', 'dark')).toBe('#FFFFFF');
  });

  test('chữ trắng trên nút navy đạt AA', () => {
    expect(contrastRatio('#FFFFFF', '#123252')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#FFFFFF', '#3D6AAB')).toBeGreaterThanOrEqual(4.5);
  });

  test('vàng điểm nhấn đọc được', () => {
    expect(contrastRatio('#1A1208', '#C4922E')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#1A1208', '#E2A33A')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#8A5A10', '#F7F5F2')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#F2A93B', '#141413')).toBeGreaterThanOrEqual(4.5);
  });

  test('accent chữ cũ không bị đổi (khoá tương phản)', () => {
    expect(tokenValue('--accent', 'light')).toBe('#B45309');
    expect(tokenValue('--accent', 'dark')).toBe('#F2A93B');
  });
});
