/**
 * REGRESSION: trang Giao hàng hiển thị "[object Object]" ở bottom nav
 * ─────────────────────────────────────────────────────────────────────────────
 * BỐI CẢNH (2026-12-06):
 *   `views/delivery.html` khai báo `function icon(color, size)` ở script
 *   inline (dùng cho Leaflet marker) → vì khai báo bằng `function` ở top-level
 *   nên nó ghi đè `window.icon` do `/js/icons.js` định nghĩa.
 *
 *   Sau đó `layout.js` gọi `svgIcon(item.icon)` → `window.icon('i-home')`
 *   → nhận vào `color = 'i-home'`, `size = undefined` → trả về object
 *   `L.divIcon(...)` → chuỗi "[object Object]" được nhét vào HTML nav.
 *
 *   → Bottom nav hiển thị 5 chữ "[object Object]" thay vì icon.
 *
 * ĐÃ SỬA: đổi tên hàm cục bộ thành `mapMarkerIcon` (không đụng `window.icon`).
 *
 * BAO PHỦ:
 *   - `views/delivery.html` (trang quản lý) không còn khai báo/gán `window.icon`.
 *   - `views/driver/delivery.html` (trang tài xế) cũng vậy.
 *   - `layout.js` vẫn phải dùng `window.icon` (nguồn icon duy nhất).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const ADMIN_DELIVERY = path.join(ROOT, 'views', 'delivery.html');
const DRIVER_DELIVERY = path.join(ROOT, 'views', 'driver', 'delivery.html');
const LAYOUT_JS = path.join(ROOT, 'public', 'js', 'layout.js');
const ICONS_JS = path.join(ROOT, 'public', 'js', 'icons.js');

/**
 * Trả về các khai báo `icon` ở top-level (không nằm trong function con).
 * Bỏ qua phần nằm sau `=>` / `function` lồng nhau.
 */
function topLevelIconDeclarations(html) {
  const hits = [];
  const re = /^[ \t]*(?:function\s+icon\s*\(|var\s+icon\s*=|let\s+icon\s*=|const\s+icon\s*=)/gm;
  let m;
  while ((m = re.exec(html)) !== null) {
    hits.push({ text: m[0].trim(), index: m.index });
  }
  return hits;
}

describe('A. Trang giao hàng không được ghi đè window.icon', () => {
  test('views/delivery.html không khai báo hàm/icon top-level tên "icon"', () => {
    const html = fs.readFileSync(ADMIN_DELIVERY, 'utf8');
    const hits = topLevelIconDeclarations(html);
    expect(hits).toEqual([]);
  });

  test('views/driver/delivery.html không khai báo hàm/icon top-level tên "icon"', () => {
    const html = fs.readFileSync(DRIVER_DELIVERY, 'utf8');
    const hits = topLevelIconDeclarations(html);
    expect(hits).toEqual([]);
  });

  test('không có chỗ nào gán trực tiếp window.icon trong 2 trang giao hàng', () => {
    for (const file of [ADMIN_DELIVERY, DRIVER_DELIVERY]) {
      const html = fs.readFileSync(file, 'utf8');
      expect(html).not.toMatch(/window\.icon\s*=/);
    }
  });
});

describe('B. Hàm icon của Leaflet marker đã được đổi tên', () => {
  test('views/delivery.html dùng mapMarkerIcon cho marker', () => {
    const html = fs.readFileSync(ADMIN_DELIVERY, 'utf8');
    expect(html).toMatch(/function\s+mapMarkerIcon\s*\(/);
    // Gọi chỗ cũ `icon(` (marker) phải được đổi sang tên mới.
    expect(html).not.toMatch(/\bicon\s*\(\s*'#/);
  });

  test('views/driver/delivery.html dùng mapMarkerIcon cho marker', () => {
    const html = fs.readFileSync(DRIVER_DELIVERY, 'utf8');
    expect(html).toMatch(/function\s+mapMarkerIcon\s*\(/);
    expect(html).not.toMatch(/\bicon\s*\(\s*'#/);
  });
});

describe('C. window.icon vẫn là nguồn icon duy nhất', () => {
  test('public/js/icons.js vẫn export global.icon', () => {
    const src = fs.readFileSync(ICONS_JS, 'utf8');
    expect(src).toMatch(/global\.icon\s*=\s*icon/);
  });

  test('public/js/layout.js vẫn gọi window.icon qua svgIcon', () => {
    const src = fs.readFileSync(LAYOUT_JS, 'utf8');
    expect(src).toMatch(/window\.icon\s*\(/);
    expect(src).toMatch(/svgIcon\(item\.icon\)/);
  });

  test('layout.js không khai báo hàm tên "icon" ở top-level', () => {
    const src = fs.readFileSync(LAYOUT_JS, 'utf8');
    const hits = topLevelIconDeclarations(src);
    expect(hits).toEqual([]);
  });
});
