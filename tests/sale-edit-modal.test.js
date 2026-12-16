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
const { readSalesClient } = require('./helpers/readSources');
const salesHtml = fs.readFileSync(path.join(ROOT, 'views', 'sales.html'), 'utf8');
const salesJs = readSalesClient();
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

  test('Driver Portal CÓ modal sửa đơn để nút "Sửa" hoạt động', () => {
    // Trước 2026-12-09 Driver thiếu modal → nút "Sửa" ở đơn gần đây không
    // làm gì. Quyền sửa vẫn do server kiểm (PUT /api/driver/sale/:id).
    expect(driverHtml).toContain('id="saleEditModal"');
    expect(driverHtml).toContain('id="saleEditItems"');
    expect(driverHtml).toContain('saveEditSaleModal()');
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
  const idx = src.indexOf('function ' + name);
  expect(idx).toBeGreaterThan(-1);
  return src.slice(idx, idx + (maxLen || 2000));
}

describe('Modal sửa đơn — JS wiring', () => {
  test('sales.js có state riêng _editModalState và các hàm modal', () => {
    expect(salesJs).toContain('var _editModalState');
    expect(salesJs).toContain('function openEditSaleModal');
    expect(salesJs).toContain('function closeEditSaleModal');
    expect(salesJs).toContain('function saveEditSaleModal');
  });

  test('openEditSale chỉ mở modal, KHÔNG gán saleState.items', () => {
    const body = fnBody(salesJs, 'openEditSale(', 900);
    expect(body).toContain('openEditSaleModal');
    expect(body).not.toContain('saleState.items =');
    expect(body).not.toContain('saleState.customerId =');
  });

  test('openEditSaleModal no-op an toàn khi thiếu DOM (Driver Portal)', () => {
    const body = fnBody(salesJs, 'openEditSaleModal', 900);
    expect(body).toMatch(/getElementById\('saleEditModal'\)/);
    expect(body).toMatch(/if\s*\(\s*!modal\s*\)/);
  });

  test('openEditSaleModal dùng state riêng, không đụng saleState', () => {
    const body = fnBody(salesJs, 'openEditSaleModal', 2600);
    expect(body).not.toContain('saleState');
  });

  test('saveEditSaleModal gọi PUT /api/sales/:id với customerId + items', () => {
    const body = fnBody(salesJs, 'saveEditSaleModal', 3000);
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
    const body = fnBody(salesJs, 'isSaleRewardLocked', 700);
    expect(body).toContain('MONTHLY_BONUS');
    expect(body).toContain('NEW_SHOP_BONUS');
    expect(body).toContain('reward_liters_used');

    // Nút Lưu được điều khiển bởi updateEditModalSaveState() (tách riêng).
    const saveState = fnBody(salesJs, 'updateEditModalSaveState', 1200);
    expect(saveState).toContain('saleEditSaveBtn');
    expect(saveState).toContain('locked');

    const render = fnBody(salesJs, 'renderEditModal', 4000);
    expect(render).toContain('updateEditModalSaveState');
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
      'window.markEditItemRow',
      'window.updateEditModalSaveState',
      'window.applyEditCustomerPrices',
      'window.getCustomerPrice',
    ].forEach(function (name) {
      expect(salesJs).toContain(name + ' =');
    });
  });
});

// ═══ FIX 2026-12-07 — 3 bug UX modal sửa đơn ═══════════════════════════
describe('Modal sửa đơn — Bug 1: nút xác nhận bị đẩy khỏi màn hình', () => {
  test('footer modal KHÔNG được kéo giãn 100% (nút Lưu luôn thấy được)', () => {
    // `.btn` mặc định `width: 100%` → trong footer flex, 2 nút 100% đẩy nhau
    // ra khỏi viewport ⇒ mất nút "Lưu". Phải override trong scope modal.
    expect(css).toContain('.sale-edit-modal__foot .btn');
    const idx = css.indexOf('.sale-edit-modal__foot .btn');
    const rule = css.slice(idx, idx + 200);
    expect(rule).toMatch(/width:\s*auto/);
    expect(rule).toMatch(/flex:\s*0 0 auto/);
  });

  test('footer modal có flex-shrink:0 + body co lại được (nút không bị cuộn mất)', () => {
    expect(css).toMatch(/\.sale-edit-modal__foot\s*\{[^}]*flex-shrink:\s*0/);
    expect(css).toMatch(/\.sale-edit-modal__body\s*\{[^}]*min-height:\s*0/);
  });

  test('markup footer không dùng inline style cứng cho nút', () => {
    const footStart = salesHtml.indexOf('sale-edit-modal__foot');
    const footEnd = salesHtml.indexOf('</div>', salesHtml.indexOf('saleEditSaveBtn'));
    const foot = salesHtml.slice(footStart, footEnd);
    expect(foot).toContain('id="saleEditSaveBtn"');
    expect(foot).not.toContain('style="flex:0 0 auto;"');
  });

  test('nút Lưu có min-width để không bị bóp méo', () => {
    expect(css).toMatch(/\.sale-edit-modal__foot \.btn--primary[^{]*\{[^}]*min-width:\s*120px/);
  });
});

describe('Modal sửa đơn — Bug 2: SL = 0 làm mất sản phẩm', () => {
  test('onEditItemQtyChange KHÔNG xoá dòng khi SL = 0', () => {
    const body = fnBody(salesJs, 'onEditItemQtyChange', 1200);
    expect(body).not.toContain('removeEditItem');
    expect(body).toContain('markEditItemRow');
  });

  test('dòng SL = 0 được đánh dấu "sắp xoá" bằng class', () => {
    expect(salesJs).toContain('sale-edit-item-row--zero');
    expect(salesJs).toContain('sale-edit-item-row__zero-hint');
    expect(css).toContain('.sale-edit-item-row--zero');
  });

  test('mở modal KHÔNG lọc bỏ dòng có SL = 0 (giữ nguyên để sửa lại được)', () => {
    const body = fnBody(salesJs, 'openEditSaleModal', 3000);
    expect(body).not.toContain('it.qty > 0');
  });

  test('nút Lưu chỉ bật khi còn ít nhất 1 dòng SL > 0', () => {
    const body = fnBody(salesJs, 'updateEditModalSaveState', 1200);
    expect(body).toContain('it.qty > 0');
    expect(body).toContain('saveBtn.disabled');
  });

  test('payload gửi server chỉ gồm dòng SL > 0', () => {
    const body = fnBody(salesJs, 'saveEditSaleModal', 3000);
    expect(body).toContain('it.qty > 0');
  });
});

describe('Modal sửa đơn — Bug 3: thêm sản phẩm không lấy giá của khách', () => {
  test('có hàm getCustomerPrice(customerId, product) tra priceMap', () => {
    const body = fnBody(salesJs, 'getCustomerPrice', 1500);
    expect(body).toContain('priceMap');
    expect(body).toContain('sell_price');
  });

  test('addEditProduct dùng getCustomerPrice(st.customerId, ...) — KHÔNG dùng sell_price', () => {
    const body = fnBody(salesJs, 'addEditProduct', 1500);
    expect(body).toContain('getCustomerPrice(st.customerId');
    expect(body).not.toMatch(/price:\s*Number\(p && p\.sell_price/);
  });

  test('danh sách chọn sản phẩm hiển thị giá theo khách hiện tại', () => {
    const body = fnBody(salesJs, 'filterEditProductOptions', 2000);
    expect(body).toContain('getCustomerPrice(st.customerId');
  });

  test('đổi khách → cập nhật giá các dòng đã có (applyEditCustomerPrices)', () => {
    const pick = fnBody(salesJs, 'onEditCustomerPicked', 1200);
    expect(pick).toContain('applyEditCustomerPrices');

    const apply = fnBody(salesJs, 'applyEditCustomerPrices', 1500);
    expect(apply).toContain('getCustomerPrice');
  });
});
