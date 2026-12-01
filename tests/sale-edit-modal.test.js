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

// ── Lấy riêng phần thân hàm để assert theo hành vi, không theo vị trí ──
function fnBody(src, name, maxLen) {
  var idx = src.indexOf('function ' + name);
  expect(idx).toBeGreaterThan(-1);
  return src.slice(idx, idx + (maxLen || 2000));
}

describe('Modal sửa đơn — JS wiring', () => {
  test('sales.js có state riêng _editModalState và các hàm modal', () => {
    expect(salesJs).toContain('let _editModalState');
    expect(salesJs).toContain('function openEditSaleModal');
    expect(salesJs).toContain('function closeEditSaleModal');
    expect(salesJs).toContain('function saveEditSaleModal');
  });

  test('openEditSale chỉ mở modal, KHÔNG gán saleState.items', () => {
    var body = fnBody(salesJs, 'openEditSale(', 900);
    expect(body).toContain('openEditSaleModal');
    expect(body).not.toContain('saleState.items =');
    expect(body).not.toContain('saleState.customerId =');
  });

  test('openEditSaleModal no-op an toàn khi thiếu DOM (Driver Portal)', () => {
    var body = fnBody(salesJs, 'openEditSaleModal', 900);
    expect(body).toMatch(/getElementById\('saleEditModal'\)/);
    expect(body).toMatch(/if\s*\(\s*!modal\s*\)/);
  });

  test('openEditSaleModal dùng state riêng, không đụng saleState', () => {
    var body = fnBody(salesJs, 'openEditSaleModal', 2600);
    expect(body).not.toContain('saleState');
  });

  test('saveEditSaleModal gọi PUT /api/sales/:id với customerId + items', () => {
    var body = fnBody(salesJs, 'saveEditSaleModal', 3000);
    expect(body).toContain("'/api/sales/'");
    expect(body).toContain("method: 'PUT'");
    expect(body).toContain('customerId');
    expect(body).toContain('quantity');
  });

  test('xử lý lỗi MONTHLY_BONUS_PROTECTED và 403 date-lock (hiện message server)', () => {
    expect(salesJs).toContain('MONTHLY_BONUS_PROTECTED');
    expect(salesJs).toContain('data.error');
  });

  test('đơn đã gắn thưởng → khoá modal ngay khi mở (disable nút Lưu)', () => {
    var body = fnBody(salesJs, 'isSaleRewardLocked', 700);
    expect(body).toContain('MONTHLY_BONUS');
    expect(body).toContain('NEW_SHOP_BONUS');
    expect(body).toContain('reward_liters_used');

    var render = fnBody(salesJs, 'renderEditModal', 3000);
    expect(render).toContain('saleEditSaveBtn');
    expect(render).toContain('locked');
  });

  test('đơn khoá → khoá luôn nút Thêm sản phẩm + ô tìm khách hàng', () => {
    const render = fnBody(salesJs, 'renderEditModal', 4000);
    expect(render).toContain('saleEditAddProduct');
    expect(render).toContain('saleEditCustomerSearch');
    expect(render).toContain('addBtn.disabled = !!st.locked');
    expect(render).toContain('custSearch.disabled = !!st.locked');
  });

  test('giữ hàm cancelEdit() cho views/driver/sale.html', () => {
    expect(salesJs).toContain('function cancelEdit()');
  });

  test('modal có bộ chọn sản phẩm riêng (không phụ thuộc trang bán hàng)', () => {
    expect(salesHtml).toContain('id="saleEditProductPicker"');
    expect(salesHtml).toContain('id="saleEditProductSearch"');
    expect(salesJs).toContain('function openEditProductPicker');
    expect(salesJs).toContain('function addEditProduct');
  });

  test('các hàm modal được export ra window', () => {
    [
      'window.openEditSaleModal',
      'window.closeEditSaleModal',
      'window.saveEditSaleModal',
      'window.removeEditItem',
      'window.onEditItemQtyChange',
      'window.onEditItemPriceChange',
      'window.onEditCustomerPicked',
      'window.filterEditCustomerOptions',
      'window.showEditCustomerDropdown',
    ].forEach(function (name) {
      expect(salesJs).toContain(name + ' =');
    });
  });
});
