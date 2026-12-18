/**
 * Sales Staff — vùng cuộn của trang phải hoạt động với app shell.
 *
 * Lỗi đã tái hiện trên production (2026-12-18):
 * CSS riêng của sales-staff ép `.app-main` thành `overflow: visible`
 * trong khi design-system cố `body` và biến `.app-main` thành vùng cuộn
 * duy nhất. Khi mở tab Chấm công, nội dung cao hơn khung nhưng
 * `scrollTop` không tăng → người dùng không cuộn tới lịch chấm công.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SALES_STAFF_HTML = path.join(ROOT, 'views', 'sales-staff.html');

describe('Sales Staff — cuộn trang Chấm công', () => {
  const source = fs.readFileSync(SALES_STAFF_HTML, 'utf8');

  test('không ép overflow:visible lên .app-main (vùng cuộn duy nhất)', () => {
    const mainRule = source.match(/\.ss-main\s*\{([\s\S]*?)\}/);
    expect(mainRule).not.toBeNull();
    expect(mainRule[1]).not.toMatch(/overflow\s*:\s*visible\s*!important/i);
  });

  test('giữ .app-main là vùng cuộn dọc khi shell cố định body', () => {
    const mainRule = source.match(/\.ss-main\s*\{([\s\S]*?)\}/);
    expect(mainRule).not.toBeNull();
    expect(mainRule[1]).toMatch(/overflow-y\s*:\s*auto/i);
  });

  test('nav dính dùng scrollport của .app-main thay vì offset cứng', () => {
    const navRule = source.match(/\.ss-nav\s*\{([\s\S]*?)\}/);
    expect(navRule).not.toBeNull();
    expect(navRule[1]).toMatch(/top\s*:\s*0/i);
  });
});
