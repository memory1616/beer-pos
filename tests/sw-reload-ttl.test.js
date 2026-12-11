/**
 * Test: SW update phải áp dụng trong vòng 1 phút, không phải chờ 30 phút.
 *
 * Bối cảnh (2026-12-09): trang và file JS trên server đã set `no-store` /
 * `no-cache`, nhưng cờ chống vòng lặp reload cũ có TTL 30 phút → sau mỗi
 * lần deploy, máy vẫn hiện bản cũ tới nửa tiếng → người dùng phải Ctrl+F5.
 * Hạ TTL xuống 1 phút: vẫn đủ chặn vòng lặp reload, nhưng bản mới áp dụng
 * gần như ngay.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8') +
  fs.readFileSync(path.join(ROOT, 'src/http/appMiddleware.js'), 'utf8');
const layoutSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'layout.js'), 'utf8');
const swRegisterSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'sw-register.js'), 'utf8');

function ttlOf(src, _name) {
  const m = src.match(/RELOAD_TTL\s*=\s*([^;]+);/);
  return m ? m[1].trim() : null;
}

describe('Cờ reload SW có TTL ngắn (1 phút)', () => {
  test('server.js inject TTL 1 phút', () => {
    expect(ttlOf(serverSrc)).toBe('60 * 1000');
  });

  test('layout.js dùng TTL 1 phút', () => {
    expect(ttlOf(layoutSrc)).toBe('60 * 1000');
  });

  test('sw-register.js có RELOAD_TTL 1 phút', () => {
    expect(ttlOf(swRegisterSrc)).toBe('60 * 1000');
  });

  test('vẫn có cờ chống vòng lặp reload', () => {
    [serverSrc, layoutSrc, swRegisterSrc].forEach((src) => {
      expect(src).toContain('swReloadedForUpdate');
    });
  });
});
