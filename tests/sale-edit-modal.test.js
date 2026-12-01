/**
 * MODAL SỬA ĐƠN — markup + CSS + JS wiring
 * ─────────────────────────────────────────────────────────────────────────────
 * Bug (2026-12-01): nút "Sửa" trên trang Bán hàng KHÔNG mở modal — nó
 * nạp đơn cũ vào `saleState` và GHI ĐÈ chính trang bán hàng (nút đổi thành
 * "Cập nhật đơn", hiện thanh "Đang chỉnh sửa đơn #N"). Rủi ro: lỡ tay bấm
 * "BÁN HÀNG" → tạo đơn MỚI thay vì sửa đơn cũ.
 *
 * Yêu cầu:
 *   - "Sửa" phải mở modal chỉnh sửa.
 *   - Modal có state riêng, KHÔNG đụng `saleState` của trang bán hàng.
 *   - Driver Portal dùng chung `public/js/sales.js` nhưng KHÔNG có modal
 *     → hàm phải no-op an toàn khi thiếu DOM.
 *
 * Đây là test client-side (assert trên nội dung file) — theo pattern của
 * `tests/sw_update_enforcement.test.js`.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const salesHtml = fs.readFileSync(path.join(ROOT, 'views', 'sales.html'), 'utf8');
const salesJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'sales.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'unified.css'), 'utf8');
const driverHtml = fs.readFileSync(path.join(ROOT, 'views', 'driver', 'sale.html'), 'utf8');

describe('Modal sửa đơn — markup', () => {
  test('views/sales.html có modal saleEditModal với các id cần thiết', () => {
    expect(salesHtml).toContain('id="saleEditModal"');
    expect(salesHtml).toContain('id="saleEditModalTitle"');
    expect(salesHtml).toContain('id="saleEditModalBody"');
    expect(salesHtml).toContain('id="saleEditItems"');
    expect(salesHtml).toContain('id="saleEditTotal"');
    expect(salesHtml).toContain('id="saleEditSaveBtn"');
    expect(salesHtml).toContain('id="saleEditAlert"');
  });

  test('nút đóng và nút lưu gọi hàm public', () => {
    expect(salesHtml).toContain('closeEditSaleModal()');
    expect(salesHtml).toContain('saveEditSaleModal()');
  });

  test('không còn thanh saleEditAuxSheet trong views/sales.html', () => {
    expect(salesHtml).not.toContain('id="saleEditAuxSheet"');
  });

  test('Driver Portal KHÔNG có modal sửa đơn', () => {
    expect(driverHtml).not.toContain('id="saleEditModal"');
  });
});

describe('Modal sửa đơn — CSS', () => {
  test('có style cho modal và các dòng sản phẩm', () => {
    expect(css).toContain('.sale-edit-modal');
    expect(css).toContain('.sale-edit-item-row');
    expect(css).toContain('.sale-edit-alert');
  });

  test('không hardcode màu cũ của phần thưởng', () => {
    expect(css).not.toContain('#FFA000');
    expect(css).not.toContain('#7c3aed');
  });
});
