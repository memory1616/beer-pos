/**
 * HOÁ ĐƠN — hiển thị số lượng TẶNG thưởng (không gộp chung)
 *
 * Yêu cầu nghiệp vụ (2026-12-01):
 *   Bia thưởng nằm BÊN TRONG số lượng khách đặt, nhưng trên hoá đơn phải
 *   hiện TÁCH RIÊNG để khách thấy rõ "tặng bao nhiêu lít":
 *     "Bia Bom Vàng            x20 · 15.000đ"
 *     "Tặng Bia Bom Vàng      TẶNG x10 · Miễn phí"
 *
 *   Nhãn "TẶNG" nằm ở DÒNG DƯỚI (cùng dòng với số lượng + Miễn phí),
 *   không phải badge nhỏ cạnh tên sản phẩm.
 *
 * Đây là test client-side (assert trên nội dung file) — theo pattern của
 * `tests/sale-edit-modal.test.js`.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const salesJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'sales.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'unified.css'), 'utf8');

describe('Hoá đơn — tách dòng thưởng', () => {
  test('dòng thưởng RIÊNG có class invoice-item-reward', () => {
    expect(salesJs).toContain('invoice-item-reward');
    expect(css).toContain('.invoice-item-reward');
  });

  test('nhãn TẶNG nằm ở dòng dưới, gộp với số lượng + Miễn phí', () => {
    // Dòng con: "TẶNG x40 · Miễn phí"
    expect(salesJs).toContain('">TẶNG</span> x');
    expect(salesJs).toContain('Miễn phí</span>');
  });

  test('KHÔNG còn badge "TẶNG" nhỏ cạnh tên sản phẩm', () => {
    expect(salesJs).not.toContain('font-size:10px;">TẶNG</small>');
  });

  test('dòng đặt có thưởng hiện phần TÍNH TIỀN (không phải số lượng đặt)', () => {
    // "tính tiền N L" trong chi tiết dòng
    expect(salesJs).toContain("parts.push('tính tiền ' + paidQty + 'L')");
    // Số lượng dòng chính = paidQty khi có thưởng
    expect(salesJs).toContain("'x' + (hasReward ? paidQty : orderedQty)");
  });

  test('dòng thưởng tách hiện đúng LƯỢNG TẶNG', () => {
    expect(salesJs).toContain("'<small><span style=\"color:var(--color-warning-text);\">TẶNG</span> x' + rewardQty");
  });

  test('mode compact/ultra tính theo SỐ DÒNG RENDER THẬT (có dòng thưởng tách thêm)', () => {
    // Không dùng `invoice.items.length` để quyết định compact
    expect(salesJs).not.toMatch(/var itemCount = \(invoice\.items \|\| \[\]\)\.length;/);
    // Có reduce đếm số dòng thực tế
    expect(salesJs).toContain("return n + (isFree ? 1 : (hasReward && rewardQty > 0 ? 2 : 1));");
  });
});
