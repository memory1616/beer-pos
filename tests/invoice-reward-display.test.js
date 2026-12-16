/**
 * HOÁ ĐƠN — hiển thị số lượng TẶNG thưởng (không gộp chung)
 *
 * Yêu cầu nghiệp vụ (2026-12-01):
 *   Bia thưởng nằm BÊN TRONG số lượng khách đặt, nhưng trên hoá đơn phải
 *   hiện TÁCH RIÊNG để khách thấy rõ "tặng bao nhiêu lít":
 *     "Bia Bom Vàng            x10 · 21.000đ              210.000đ"
 *     "Tặng Bia Bom Vàng      TẶNG x40 · Miễn phí"
 *
 *   Nhãn "TẶNG" nằm ở DÒNG DƯỚI (cùng dòng với số lượng + Miễn phí),
 *   không phải badge nhỏ cạnh tên sản phẩm.
 *
 * Nguyên tắc thiết kế (unslop): MỖI CON SỐ CHỈ XUẤT HIỆN MỘT LẦN.
 *   Số lượng → "xN"; đơn giá → "21.000đ"; thành tiền → cột phải.
 *   → KHÔNG có dòng phụ "giao XL · tính tiền YL" (lặp lại số lượng).
 *
 * Đây là test client-side (assert trên nội dung file) — theo pattern của
 * `tests/sale-edit-modal.test.js`.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { readSalesClient } = require('./helpers/readSources');
const salesJs = readSalesClient();
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'unified.css'), 'utf8');

describe('Hoá đơn — tách dòng thưởng', () => {
  test('dòng thưởng RIÊNG có class invoice-item-reward', () => {
    expect(salesJs).toContain('invoice-item-reward');
    expect(css).toContain('.invoice-item-reward');
  });

  test('nhãn TẶNG nằm ở dòng dưới, gộp với số lượng + Miễn phí', () => {
    // Dòng con: "TẶNG x40 · Miễn phí"
    expect(salesJs).toContain('<span class="invoice-tag">TẶNG</span> x');
    expect(salesJs).toContain('<span class="invoice-tag">Miễn phí</span>');
  });

  test('KHÔNG còn badge "TẶNG" nhỏ cạnh tên sản phẩm', () => {
    expect(salesJs).not.toContain('font-size:10px;">TẶNG</small>');
  });

  test('KHÔNG lặp số lượng ở dòng phụ (mỗi con số chỉ hiện 1 lần)', () => {
    // Không còn dòng "giao XL · tính tiền YL" → tránh lặp số lượng.
    expect(salesJs).not.toContain("parts.push('tính tiền ' + paidQty + 'L')");
    expect(salesJs).not.toContain('detailHtml');
  });

  test('dòng đặt có thưởng hiện phần TÍNH TIỀN (không phải số lượng đặt)', () => {
    // Số lượng dòng chính = paidQty khi có thưởng
    expect(salesJs).toContain("'x' + (hasReward ? paidQty : orderedQty)");
  });

  test('dòng thưởng tách hiện đúng LƯỢNG TẶNG', () => {
    expect(salesJs).toContain("'<small><span class=\"invoice-tag\">TẶNG</span> x' + rewardQty");
  });

  test('cột phải của dòng thưởng hiện GIÁ TRỊ QUÀ (gạch ngang), không phải Miễn phí', () => {
    // Không lặp "Miễn phí" ở cột phải dòng thưởng khi không phải ultra mode.
    expect(salesJs).toContain("(isUltra ? rewardQty + 'L × <span class=\"invoice-tag\">Miễn phí</span>' : giftValueHtml(rewardQty, unitPrice))");
  });

  test('giá trị quà tặng được GẠCH NGANG để khách thấy giá trị nhưng không hiểu nhầm là tính tiền', () => {
    // Cột phải dòng tặng = số tiền quy đổi, gạch ngang, KHÔNG cộng vào tổng.
    expect(salesJs).toContain('function giftValueHtml(');
    expect(salesJs).toContain('invoice-item-gift-value');
    expect(css).toMatch(/\.invoice-item-gift-value\s*\{[^}]*text-decoration:\s*line-through/);
  });

  test('dòng tặng có giá = 0 vẫn định giá được bằng giá của dòng cùng sản phẩm / bảng giá khách', () => {
    expect(salesJs).toContain('function resolveInvoiceUnitPrice(');
    expect(salesJs).toContain('getCustomerPrice(customerId, prod)');
  });

  test('màu cảnh báo dùng class .invoice-tag thay vì inline style rải rác', () => {
    expect(css).toContain('.invoice-tag');
    expect(salesJs).not.toContain('style="color:var(--color-warning-text);"');
  });

  test('mode compact/ultra tính theo SỐ DÒNG RENDER THẬT (có dòng thưởng tách thêm)', () => {
    // Không dùng `invoice.items.length` để quyết định compact
    expect(salesJs).not.toMatch(/var itemCount = \(invoice\.items \|\| \[\]\)\.length;/);
    // Có reduce đếm số dòng thực tế
    expect(salesJs).toContain("return n + (isFree ? 1 : (hasReward && rewardQty > 0 ? 2 : 1));");
  });
});
