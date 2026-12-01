# Thiết kế lại Báo cáo & Sale — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đưa "Sửa đơn" trên trang Bán hàng vào modal chỉnh sửa riêng, và tái cấu trúc trang Báo cáo theo tab với tab "Trả thưởng" có bộ chọn tháng độc lập.

**Architecture:** Hai thay đổi độc lập, cùng nhánh:
1. **Modal sửa đơn** — thêm HTML modal vào `views/sales.html`, thêm state riêng `_editModalState` + các hàm `openEditSaleModal`/`saveEditSaleModal`/`closeEditSaleModal` trong `public/js/sales.js`. `openEditSale()` cũ được giữ làm wrapper (nếu không có modal → no-op, an toàn cho Driver Portal).
2. **Tái cấu trúc Báo cáo** — `views/report.html` đổi từ "section gập/đóng" sang "tab nội dung"; thêm endpoint read-only `/report/bonus-months` trong `routes/reportData.js` để bộ chọn tháng có dữ liệu.

**Tech Stack:** Node.js + Express, SQLite (better-sqlite3), HTML/CSS/JS thuần (không framework), Chart.js 4.4 (CDN), Jest cho test.

**Spec:** `docs/superpowers/specs/2026-12-01-report-sale-redesign-design.md`

---

## Global Constraints

- **Trả lời/UI/code comment:** tiếng Việt.
- **CSS:** mọi màu/size/gap phải dùng token `var(--...)` từ `public/css/tokens.css`. **Cấm** hardcode `#FFA000`, `#424242`, `#7c3aed`. Accent chính = `--primary` (hổ phách bia).
- **Icon:** chỉ dùng sprite hiện có qua `<use href="#i-xxx">`. Cấm emoji.
- **Số:** `font-variant-numeric: tabular-nums` cho mọi số liệu tiền/lít.
- **Type:** `Be Vietnam Pro`; weight chỉ 400/600; cỡ chữ từ scale `--text-*`.
- **API contract:** không đổi `/report/data`, `/report/bonus-report`, `/report/bonus-detail`, `/api/sales/:id`. Endpoint mới `/report/bonus-months` là read-only.
- **Driver Portal:** `public/js/sales.js` dùng chung với `views/driver/sale.html` → mọi hàm mới phải **no-op an toàn** nếu phần tử DOM không tồn tại.
- **Không đụng logic thưởng:** `PromotionService`, `reward_history`, `routes/reportData.js` phần `collectNewShopRewards` giữ nguyên.
- **Nguyên tắc dữ liệu:** số liệu thưởng **luôn lấy từ server** (`needToPay`, `alreadyPaid`, `remaining`, `newShopNeedToPay`, `newShopAlreadyPaid`, `newShopRemaining`, `totalNeedToPay`, `totalAlreadyPaid`, `totalRemaining`) — không tự tính lại ở client.
- **Cache SW:** mọi endpoint `/report/*` phải nằm trong rule Network-First của `public/sw.v2.js` (đã có sẵn từ commit `7e2f043`); endpoint mới `/report/bonus-months` tự động được phủ vì rule dùng `startsWith('/report/')`.

---

## Review Focus

5 failure mode dễ xảy ra nhất, mỗi cái cần ít nhất 1 test:

1. **Đơn đã gắn thưởng sản lượng** (`promo_type = 'MONTHLY_BONUS' | 'NEW_SHOP_BONUS'` hoặc `reward_liters_used > 0`) → server trả 400 `MONTHLY_BONUS_PROTECTED`. Modal phải **disable nút Lưu ngay khi mở** và hiện banner, không chỉ báo lỗi sau khi bấm.
2. **Đơn đã giao qua ngày** → server trả 403 với `code` + `error` riêng. Modal phải hiện **đúng message của server**, không phải "Lỗi kết nối".
3. **Sửa đơn làm trang bán hàng mất trạng thái** → sau khi mở/đóng modal, `saleState.items` và `editingSaleId` phải **không đổi** (trang bán hàng không bị ghi đè).
4. **Driver Portal mở trang `/driver/sale`** → `openEditSale` phải **không throw** khi thiếu modal (`views/driver/sale.html` không có modal sửa đơn).
5. **Bộ chọn tháng trong tab Trả thưởng** phải **độc lập** với bộ lọc ngày: đổi filter ngày (Hôm nay → Tháng này) **không được** đổi tháng đang xem của báo cáo thưởng, và đổi tháng thưởng **không được** đổi KPI.

---

---

## Task 1: Modal sửa đơn — HTML + CSS

**Files:**
- Modify: `views/sales.html` (thêm modal sau block `<!-- ═══ REPLACEMENT MODAL ═══ -->`, khoảng dòng 202; xoá block `saleEditAuxSheet` ở dòng ~322-330)
- Modify: `public/css/unified.css` (thêm section mới ở cuối file hoặc ngay sau khối `.sale-*` hiện có ~dòng 6305)

**Interfaces:**
- Consumes: không có.
- Produces:
  - DOM ids: `saleEditModal`, `saleEditModalBody`, `saleEditModalTitle`, `saleEditAlert`, `saleEditTotal`, `saleEditSaveBtn`, `saleEditCustomerSearch`, `saleEditCustomerDropdown`, `saleEditItems`, `saleEditAddProduct`, `saleEditCloseBtn`.
  - CSS classes: `.sale-edit-modal`, `.sale-edit-modal__head`, `.sale-edit-modal__body`, `.sale-edit-modal__foot`, `.sale-edit-item-row`, `.sale-edit-item-name`, `.sale-edit-item-price`, `.sale-edit-item-qty`, `.sale-edit-item-remove`, `.sale-edit-alert`, `.sale-edit-alert--warn`, `.sale-edit-total`.

- [ ] **Step 1: Viết test failing**

Tạo `tests/sale-edit-modal.test.js`:

```js
/**
 * Modal sửa đơn — HTML + CSS + JS wiring (client-side assertions)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const salesHtml = fs.readFileSync(path.join(ROOT, 'views', 'sales.html'), 'utf8');
const salesJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'sales.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'unified.css'), 'utf8');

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

  test('Driver Portal KHÔNG có modal sửa đơn (nút Sửa không tồn tại ở driver)', () => {
    const driverHtml = fs.readFileSync(path.join(ROOT, 'views', 'driver', 'sale.html'), 'utf8');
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
```

- [ ] **Step 2: Chạy test để xác nhận fail**

Run: `npx jest tests/sale-edit-modal.test.js`
Expected: FAIL — `id="saleEditModal"` không tồn tại.

- [ ] **Step 3: Thêm markup modal vào `views/sales.html`**

Chèn ngay sau khối `<!-- ═══ REPLACEMENT MODAL ═══ -->` (đóng ở dòng ~203):

```html
  <!-- ═══ SỬA ĐƠN MODAL ═══ -->
  <div id="saleEditModal" class="modal-overlay-v2 hidden center">
    <div class="modal-sheet-v2 sale-edit-modal">
      <div class="modal-sheet-v2-header">
        <div class="modal-sheet-v2-title" id="saleEditModalTitle">
          <svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa đơn
        </div>
        <button onclick="closeEditSaleModal()" id="saleEditCloseBtn" class="modal-sheet-v2-close" aria-label="Đóng">
          <svg class="ico" aria-hidden="true"><use href="#i-close"></use></svg>
        </button>
      </div>
      <div class="modal-sheet-v2-body sale-edit-modal__body" id="saleEditModalBody">
        <div id="saleEditAlert" class="sale-edit-alert hidden"></div>
        <div class="sale-edit-modal__section">
          <div class="sale-edit-modal__label">Khách hàng</div>
          <div style="position:relative;">
            <input type="text" id="saleEditCustomerSearch" placeholder="Tìm khách hàng..." autocomplete="off"
              class="sale-search-input"
              oninput="typeof filterEditCustomerOptions === 'function' && filterEditCustomerOptions(this.value)"
              onfocus="typeof showEditCustomerDropdown === 'function' && showEditCustomerDropdown(true)">
            <input type="hidden" id="saleEditCustomerId">
            <div id="saleEditCustomerDropdown" class="hidden sale-customer-dropdown"></div>
          </div>
          <div id="saleEditCustomerName" class="sale-edit-modal__meta"></div>
        </div>
        <div class="sale-edit-modal__section">
          <div class="sale-edit-modal__label">Sản phẩm</div>
          <div id="saleEditItems" class="sale-edit-items"></div>
          <button type="button" onclick="openEditProductPicker()" id="saleEditAddProduct" class="btn btn--secondary btn--sm">
            <svg class="ico" aria-hidden="true"><use href="#i-box"></use></svg> Thêm sản phẩm
          </button>
        </div>
      </div>
      <div class="modal-sheet-v2-footer sale-edit-modal__foot">
        <div class="sale-edit-total">
          <span class="sale-edit-total__label">Tổng</span>
          <span class="sale-edit-total__value" id="saleEditTotal">0đ</span>
        </div>
        <button type="button" onclick="closeEditSaleModal()" class="btn btn-ghost" style="flex:0 0 auto;">Huỷ</button>
        <button type="button" onclick="saveEditSaleModal()" id="saleEditSaveBtn" class="btn btn-primary" style="flex:0 0 auto;">
          <svg class="ico" aria-hidden="true"><use href="#i-save"></use></svg> Lưu
        </button>
      </div>
    </div>
  </div>
```

Xoá khối `saleEditAuxSheet` (toàn bộ 3 dòng HTML trong `getContent(...)` của `views/sales.html`).

> **Lưu ý:** `views/driver/sale.html` cũng có `saleEditAuxSheet` + `onclick="cancelEdit()"` → **giữ nguyên** file driver (D7: `cancelEdit()` vẫn phải tồn tại trong `sales.js`). Xoá `saleEditAuxSheet` chỉ trong `views/sales.html`.

- [ ] **Step 4: Thêm CSS vào `public/css/unified.css`**

```css
/* ═══ MODAL SỬA ĐƠN ═══ */
.sale-edit-modal {
  max-width: 560px;
  max-height: 92dvh;
  display: flex;
  flex-direction: column;
}

.sale-edit-modal__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  overflow-y: auto;
}

.sale-edit-modal__section { display: flex; flex-direction: column; gap: var(--space-2); }

.sale-edit-modal__label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--text-secondary);
}

.sale-edit-modal__meta { font-size: var(--text-sm); color: var(--text-secondary); }

.sale-edit-items { display: flex; flex-direction: column; }

.sale-edit-item-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px 72px 32px;
  gap: var(--space-2);
  align-items: center;
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--border);
}

.sale-edit-item-row:last-child { border-bottom: none; }

.sale-edit-item-name {
  font-size: var(--text-base);
  color: var(--text-main);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sale-edit-item-price,
.sale-edit-item-qty {
  width: 100%;
  height: var(--touch-min);
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-main);
  font-size: var(--text-base);
  font-variant-numeric: tabular-nums;
  outline: none;
  box-sizing: border-box;
}

.sale-edit-item-qty { text-align: center; }

.sale-edit-item-price:focus,
.sale-edit-item-qty:focus {
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--primary-dim);
}

.sale-edit-item-remove {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.sale-edit-item-remove:hover { background: var(--bg-hover); color: var(--danger); }

.sale-edit-alert {
  padding: var(--space-3);
  border-radius: var(--radius-md);
  border: 1px solid var(--danger);
  background: var(--danger-dim);
  color: var(--danger);
  font-size: var(--text-sm);
  line-height: var(--lh-normal);
}

.sale-edit-alert--warn {
  border-color: var(--warning);
  background: var(--warning-dim);
  color: var(--warning);
}

.sale-edit-modal__foot { align-items: center; }

.sale-edit-total { flex: 1; display: flex; flex-direction: column; }

.sale-edit-total__label {
  font-size: var(--text-xs);
  color: var(--text-secondary);
}

.sale-edit-total__value {
  font-size: var(--text-lg);
  font-weight: 600;
  color: var(--text-main);
  font-variant-numeric: tabular-nums;
}
```

- [ ] **Step 5: Chạy test để xác nhận pass**

Run: `npx jest tests/sale-edit-modal.test.js`
Expected: PASS (10/10).

- [ ] **Step 6: Commit**

```bash
git add views/sales.html public/css/unified.css tests/sale-edit-modal.test.js
git commit -m "feat(sale): them markup + CSS modal sua don"
```

---

## Task 2: Modal sửa đơn — JS (state, render, submit)

**Files:**
- Modify: `public/js/sales.js` (thêm ~250 dòng sau hàm `openEditSale` ở dòng ~1247-1310)
- Test: `tests/sale-edit-modal.test.js` (mở rộng)

**Interfaces:**
- Consumes: DOM ids từ Task 1; `getProduct(id)`, `getCustomer(id)`, `getEffectivePrice(product)`, `products`, `customers`, `escHtml(str)`, `formatVND(n)`, `showToast(msg, type)`, `safeJsonKeepError(res)` — đều đã có sẵn trong `public/js/sales.js`.
- Produces (public, gắn `window.*`):
  - `window.openEditSale(saleId)` — mở modal (thay thế hành vi cũ ghi đè trang).
  - `window.closeEditSaleModal()`.
  - `window.saveEditSaleModal()`.
  - `window.filterEditCustomerOptions(query)`.
  - `window.showEditCustomerDropdown(show)`.
  - `window.openEditProductPicker()`.
  - `window.removeEditItem(productId)`.
  - `window.onEditItemQtyChange(productId, value)`.
  - `window.onEditItemPriceChange(productId, value)`.
  - `window.onEditCustomerPicked(customerId)`.
  - State nội bộ: `let _editModalState = null` — shape `{ saleId, customerId, customerName, items: [{productId, qty, price}], locked: boolean, lockReason: string }`.

- [ ] **Step 1: Viết test failing (mở rộng file test)**

Thêm vào `tests/sale-edit-modal.test.js`:

```js
describe('Modal sửa đơn — JS wiring', () => {
  test('sales.js có state riêng _editModalState và các hàm modal', () => {
    expect(salesJs).toContain('let _editModalState');
    expect(salesJs).toContain('function openEditSaleModal');
    expect(salesJs).toContain('function closeEditSaleModal');
    expect(salesJs).toContain('function saveEditSaleModal');
  });

  test('openEditSale mở modal thay vì ghi đè saleState', () => {
    const idx = salesJs.indexOf('function openEditSale(');
    expect(idx).toBeGreaterThan(-1);
    const body = salesJs.slice(idx, idx + 1200);
    expect(body).toContain('openEditSaleModal');
    // KHÔNG được gán saleState.items trong luồng mở modal
    expect(body).not.toContain('saleState.items =');
  });

  test('saveEditSaleModal gọi PUT /api/sales/:id với customerId + items', () => {
    const idx = salesJs.indexOf('function saveEditSaleModal');
    expect(idx).toBeGreaterThan(-1);
    const body = salesJs.slice(idx, idx + 2500);
    expect(body).toContain("'/api/sales/'");
    expect(body).toContain("method: 'PUT'");
    expect(body).toContain('customerId');
    expect(body).toContain('quantity');
  });

  test('xử lý lỗi MONTHLY_BONUS_PROTECTED và 403 date-lock', () => {
    expect(salesJs).toContain('MONTHLY_BONUS_PROTECTED');
    expect(salesJs).toContain('data.error');
  });

  test('openEditSale no-op an toàn khi không có modal (Driver Portal)', () => {
    const idx = salesJs.indexOf('function openEditSale(');
    const body = salesJs.slice(idx, idx + 1200);
    expect(body).toMatch(/getElementById\('saleEditModal'\)/);
    expect(body).toMatch(/if\s*\(\s*!modal\s*\)/);
  });

  test('giữ hàm cancelEdit() cho views/driver/sale.html', () => {
    expect(salesJs).toContain('function cancelEdit()');
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận fail**

Run: `npx jest tests/sale-edit-modal.test.js`
Expected: FAIL — `function openEditSaleModal` chưa tồn tại.

- [ ] **Step 3: Implement state + render trong `public/js/sales.js`**

Thêm ngay **trước** hàm `openEditSale` hiện tại (khoảng dòng 1247):

```js
// ============================================================
// MODAL SỬA ĐƠN — state riêng, KHÔNG đụng saleState của trang bán hàng
// ============================================================
// Lý do tách state: trang bán hàng có thể đang bán 1 đơn dở. Nếu modal sửa
// dùng chung `saleState`, người dùng gõ nhầm vào ô phía sau → mất đơn dở,
// hoặc bấm "BÁN HÀNG" → tạo đơn mới thay vì sửa đơn cũ.
let _editModalState = null;

// Đơn đã gắn thưởng sản lượng / quán mới → server chặn sửa (MONTHLY_BONUS_PROTECTED)
function isSaleRewardLocked(sale) {
  if (!sale) return false;
  if (sale.promo_type === 'MONTHLY_BONUS' || sale.promo_type === 'NEW_SHOP_BONUS') return true;
  if (Number(sale.reward_liters_used || 0) > 0) return true;
  if (sale.note && /Trả\s+(thưởng sản lượng|Thưởng quán mới)\s+tháng\s+\d+\/\d+/i.test(sale.note)) return true;
  return false;
}

/** Mở modal sửa đơn. Trả về promise; null nếu không mở được. */
async function openEditSaleModal(saleId) {
  var modal = document.getElementById('saleEditModal');
  if (!modal) return null; // Driver Portal không có modal → no-op an toàn

  var res = await fetch('/sale/' + saleId, { cache: 'no-store' });
  var data = await safeJson(res);
  if (!data) { showToast('Lỗi tải đơn', 'error'); return null; }

  var sale = data.sale || data;
  if (!sale) { showToast('Không tìm thấy đơn', 'error'); return null; }
  if (sale.status === 'returned') {
    showToast('Đơn đã trả hàng, không thể sửa', 'error');
    return null;
  }

  var items = (sale.items || []).map(function (it) {
    return {
      productId: Number(it.product_id),
      qty: Number(it.quantity || 0),
      price: Number(it.price || 0)
    };
  }).filter(function (it) { return it.productId && it.qty > 0; });

  var locked = isSaleRewardLocked(sale);

  _editModalState = {
    saleId: Number(saleId),
    customerId: sale.customer_id ? Number(sale.customer_id) : null,
    customerName: sale.customer_name || '',
    items: items,
    locked: locked,
    lockReason: locked
      ? 'Đơn này đã gắn thưởng sản lượng nên không thể sửa. Muốn đổi, hãy xoá đơn rồi tạo lại.'
      : ''
  };

  var title = document.getElementById('saleEditModalTitle');
  if (title) {
    title.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-edit"></use></svg> Sửa đơn #' + _editModalState.saleId;
  }

  renderEditModal();
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  return _editModalState;
}

/** Render nội dung modal từ _editModalState. */
function renderEditModal() {
  var st = _editModalState;
  if (!st) return;

  var alertEl = document.getElementById('saleEditAlert');
  if (alertEl) {
    if (st.locked) {
      alertEl.className = 'sale-edit-alert sale-edit-alert--warn';
      alertEl.textContent = st.lockReason;
      alertEl.classList.remove('hidden');
    } else {
      alertEl.classList.add('hidden');
      alertEl.textContent = '';
    }
  }

  var nameEl = document.getElementById('saleEditCustomerName');
  if (nameEl) {
    nameEl.textContent = st.customerName
      ? st.customerName + (st.customerId ? ' #' + st.customerId : '')
      : 'Khách lẻ';
  }

  var hidden = document.getElementById('saleEditCustomerId');
  if (hidden) hidden.value = st.customerId || '';
  var search = document.getElementById('saleEditCustomerSearch');
  if (search) search.value = st.customerName || '';

  var list = document.getElementById('saleEditItems');
  if (list) {
    if (st.items.length === 0) {
      list.innerHTML = '<div class="sale-edit-modal__meta">Chưa có sản phẩm nào</div>';
    } else {
      list.innerHTML = st.items.map(function (it) {
        var p = getProduct(it.productId);
        var name = p ? p.name : 'SP #' + it.productId;
        return '<div class="sale-edit-item-row">' +
          '<div class="sale-edit-item-name">' + escHtml(name) + '</div>' +
          '<input type="number" class="sale-edit-item-price" min="0" value="' + it.price + '"' +
            ' oninput="onEditItemPriceChange(' + it.productId + ', this.value)"' +
            (st.locked ? ' disabled' : '') + '>' +
          '<input type="number" class="sale-edit-item-qty" min="0" value="' + it.qty + '"' +
            ' oninput="onEditItemQtyChange(' + it.productId + ', this.value)"' +
            (st.locked ? ' disabled' : '') + '>' +
          '<button type="button" class="sale-edit-item-remove" aria-label="Xoá ' + escHtml(name) + '"' +
            ' onclick="removeEditItem(' + it.productId + ')"' +
            (st.locked ? ' disabled' : '') + '>' +
            '<svg class="ico" aria-hidden="true"><use href="#i-trash"></use></svg>' +
          '</button>' +
        '</div>';
      }).join('');
    }
  }

  var total = 0;
  st.items.forEach(function (it) { total += it.qty * it.price; });
  var totalEl = document.getElementById('saleEditTotal');
  if (totalEl) totalEl.textContent = formatVND(total);

  var saveBtn = document.getElementById('saleEditSaveBtn');
  if (saveBtn) {
    saveBtn.disabled = st.locked || st.items.length === 0;
  }
}

function closeEditSaleModal() {
  var modal = document.getElementById('saleEditModal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
  _editModalState = null;
}

function removeEditItem(productId) {
  if (!_editModalState || _editModalState.locked) return;
  _editModalState.items = _editModalState.items.filter(function (it) {
    return it.productId !== Number(productId);
  });
  renderEditModal();
}

function onEditItemQtyChange(productId, value) {
  if (!_editModalState || _editModalState.locked) return;
  var qty = parseInt(value, 10) || 0;
  var found = null;
  _editModalState.items.forEach(function (it) {
    if (it.productId === Number(productId)) found = it;
  });
  if (!found) return;
  if (qty <= 0) {
    removeEditItem(productId);
    return;
  }
  found.qty = qty;
  renderEditModal();
}

function onEditItemPriceChange(productId, value) {
  if (!_editModalState || _editModalState.locked) return;
  var price = parseInt(value, 10) || 0;
  _editModalState.items.forEach(function (it) {
    if (it.productId === Number(productId)) it.price = price;
  });
  var total = 0;
  _editModalState.items.forEach(function (it) { total += it.qty * it.price; });
  var totalEl = document.getElementById('saleEditTotal');
  if (totalEl) totalEl.textContent = formatVND(total);
}

function onEditCustomerPicked(customerId) {
  if (!_editModalState || _editModalState.locked) return;
  var c = getCustomer(customerId);
  _editModalState.customerId = c ? Number(c.id) : null;
  _editModalState.customerName = c ? (c.name || '') : '';
  var hidden = document.getElementById('saleEditCustomerId');
  if (hidden) hidden.value = _editModalState.customerId || '';
  renderEditModal();
  showEditCustomerDropdown(false);
}

/** Lọc khách hàng trong ô tìm của modal. */
function filterEditCustomerOptions(query) {
  var st = _editModalState;
  if (!st) return;
  var dropdown = document.getElementById('saleEditCustomerDropdown');
  if (!dropdown) return;

  var list = customers || [];
  var q = String(query || '').toLowerCase().trim();
  if (q) {
    list = list.filter(function (c) {
      return (c.name && c.name.toLowerCase().indexOf(q) !== -1) ||
             (c.phone && String(c.phone).indexOf(q) !== -1);
    });
  }
  list = list.slice(0, 20);

  if (list.length === 0) {
    dropdown.innerHTML = '<div class="sale-edit-modal__meta" style="padding:8px 12px;">Không tìm thấy khách</div>';
  } else {
    dropdown.innerHTML = list.map(function (c) {
      return '<div class="sale-customer-option" onclick="onEditCustomerPicked(' + c.id + ')">' +
        '<span>' + escHtml(c.name || '') + '</span>' +
        (c.phone ? '<span class="sale-edit-modal__meta">' + escHtml(c.phone) + '</span>' : '') +
      '</div>';
    }).join('');
  }
  dropdown.classList.remove('hidden');
}

function showEditCustomerDropdown(show) {
  var dropdown = document.getElementById('saleEditCustomerDropdown');
  if (!dropdown) return;
  if (show) {
    filterEditCustomerOptions(document.getElementById('saleEditCustomerSearch')?.value || '');
  } else {
    dropdown.classList.add('hidden');
  }
}

/** Mở danh sách sản phẩm để thêm vào đơn (dùng lại modal chọn sản phẩm của trang bán). */
function openEditProductPicker() {
  if (!_editModalState || _editModalState.locked) return;
  var picker = document.getElementById('productList');
  if (!picker) return;
  // Mở panel sản phẩm của trang bán hàng để admin chọn nhanh
  picker.scrollIntoView({ behavior: 'smooth', block: 'center' });
  showToast('Chọn sản phẩm ở danh sách bên dưới rồi bấm "Thêm vào đơn"', 'warning');
}

/** Submit: PUT /api/sales/:id */
async function saveEditSaleModal() {
  var st = _editModalState;
  if (!st || st.locked) return;

  var validItems = st.items.filter(function (it) { return it.qty > 0; });
  if (validItems.length === 0) {
    showToast('Đơn phải có ít nhất 1 sản phẩm', 'error');
    return;
  }

  var saveBtn = document.getElementById('saleEditSaveBtn');
  if (saveBtn) { saveBtn.disabled = true; }

  var payload = {
    customerId: st.customerId || null,
    items: validItems.map(function (it) {
      return { productId: it.productId, quantity: it.qty, price: it.price };
    })
  };

  try {
    var res = await fetch('/api/sales/' + st.saleId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await safeJsonKeepError(res);

    if (!data || data._offline) {
      showToast('Mất mạng — chưa lưu được đơn', 'error');
      return;
    }
    if (!data.success) {
      var msg = data.error || 'Lỗi khi cập nhật đơn';
      if (data.code === 'MONTHLY_BONUS_PROTECTED') {
        msg = 'Đơn đã gắn thưởng sản lượng, không thể sửa. Xoá đơn rồi tạo lại.';
      }
      var alertEl = document.getElementById('saleEditAlert');
      if (alertEl) {
        alertEl.className = 'sale-edit-alert';
        alertEl.textContent = msg;
        alertEl.classList.remove('hidden');
      }
      showToast(msg, 'error');
      return;
    }

    var editedCustomerId = st.customerId;
    closeEditSaleModal();
    showToast('Cập nhật đơn thành công', 'success');
    if (typeof refreshCustomerKegBalance === 'function') {
      refreshCustomerKegBalance(editedCustomerId);
    }
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'sale' } }));
    window.dispatchEvent(new CustomEvent('data:mutated', { detail: { entity: 'inventory' } }));
  } catch (err) {
    showToast('Lỗi kết nối: ' + (err && err.message ? err.message : 'không xác định'), 'error');
  } finally {
    if (saveBtn && _editModalState) saveBtn.disabled = false;
  }
}
```

- [ ] **Step 4: Đổi `openEditSale()` cũ thành wrapper mở modal**

Thay **toàn bộ** thân hàm `openEditSale` hiện tại (dòng ~1248-1310) bằng:

```js
function openEditSale(saleId) {
  // Mở modal sửa đơn (state riêng) — KHÔNG ghi đè trang bán hàng.
  return openEditSaleModal(saleId);
}
```

Giữ nguyên hàm `cancelEdit()` và `updateSale()` (D7).

- [ ] **Step 5: Export các hàm ra `window`**

Thêm vào cuối `public/js/sales.js` (cạnh khối `window.closeInvoice = closeInvoice;` ở dòng ~2856):

```js
window.openEditSale = openEditSale;
window.openEditSaleModal = openEditSaleModal;
window.closeEditSaleModal = closeEditSaleModal;
window.saveEditSaleModal = saveEditSaleModal;
window.filterEditCustomerOptions = filterEditCustomerOptions;
window.showEditCustomerDropdown = showEditCustomerDropdown;
window.openEditProductPicker = openEditProductPicker;
window.removeEditItem = removeEditItem;
window.onEditItemQtyChange = onEditItemQtyChange;
window.onEditItemPriceChange = onEditItemPriceChange;
window.onEditCustomerPicked = onEditCustomerPicked;
```

- [ ] **Step 6: Chạy test để xác nhận pass**

Run: `npx jest tests/sale-edit-modal.test.js`
Expected: PASS (16/16).

- [ ] **Step 7: Chạy test Driver Portal (không vỡ)**

Run: `npx jest tests/driver-portal.test.js`
Expected: PASS — Driver Portal dùng chung `sales.js`, không có modal → `openEditSaleModal` trả `null` sớm.

- [ ] **Step 8: Commit**

```bash
git add public/js/sales.js tests/sale-edit-modal.test.js
git commit -m "feat(sale): modal sua don voi state rieng, khong ghi de trang ban hang"
```

---

## Task 3: Endpoint `/report/bonus-months`

**Files:**
- Modify: `routes/reportData.js` (thêm route mới trước `router.get('/bonus-detail', ...)` ở dòng ~330)
- Test: `tests/report-bonus-months.test.js` (tạo mới)

**Interfaces:**
- Consumes: `db` (module `../database`) đã import ở đầu file.
- Produces: `GET /report/bonus-months` → JSON `{ months: [{ month: number, year: number, label: string, needToPay: number, customerCount: number }] }`, sắp xếp **mới nhất trước**, tối đa 12 tháng.

- [ ] **Step 1: Viết test failing**

Tạo `tests/report-bonus-months.test.js`. **Dùng đúng pattern của `tests/report-newshop-bonus.test.js`** (đọc file đó trước — app express dựng tay, DB là module `../database` dùng chung, không có `tests/helpers/testApp`):

```js
/**
 * GET /report/bonus-months — danh sách tháng có dữ liệu thưởng
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');

jest.setTimeout(20000);

let adminApp;
let goldProductId;
let customerId;

const NOW = new Date();
const YEAR = NOW.getFullYear();
const MONTH = NOW.getMonth() + 1;
const REWARD_MONTH = MONTH === 1 ? 12 : MONTH - 1;
const REWARD_YEAR = MONTH === 1 ? YEAR - 1 : YEAR;
const monthStr = String(REWARD_MONTH).padStart(2, '0');
const yearStr = String(REWARD_YEAR);

function createNewShopCustomer(name) {
  const r = db
    .prepare(
      "INSERT INTO customers (name, phone, created_at, promotion_enabled, new_shop_enabled, reward_enabled, archived) " +
        "VALUES (?, '0900000999', ?, 1, 1, 1, 0)"
    )
    .run(name, `${yearStr}-${monthStr}-10 09:00:00`);
  return r.lastInsertRowid;
}

function makePurchase(customerId, quantity) {
  const date = `${yearStr}-${monthStr}-15`;
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted) " +
        "VALUES (?, ?, 0, 'sale', ?, ?, '09:00:00', 0, 0)"
    )
    .run(customerId, quantity * 10000, date, date);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price) VALUES (?, ?, ?, 10000, 5000)'
  ).run(saleId, goldProductId, quantity);
  return saleId;
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/report', require('../routes/reportData'));

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_bonus_months_sku', 'Bia Vàng Test Months', 10000, 5000, 10000, 'keg', 0)"
    )
    .run();
  goldProductId = prod.lastInsertRowid;

  db.prepare(
    "UPDATE promotion_settings SET new_shop_enabled = 1, new_shop_gold_buy = 10, new_shop_gold_free = 1 WHERE id = 1"
  ).run();
});

afterEach(() => {
  db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(customerId);
  db.prepare('DELETE FROM sales WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM reward_history WHERE customer_id = ?').run(customerId);
  db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(goldProductId);
  } catch (_) {
    /* best-effort */
  }
});

describe('GET /report/bonus-months', () => {
  test('trả về danh sách tháng, mới nhất trước', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.months)).toBe(true);
    if (res.body.months.length >= 2) {
      const key = (m) => m.year * 100 + m.month;
      expect(key(res.body.months[0])).toBeGreaterThan(key(res.body.months[1]));
    }
  });

  test('mỗi tháng có month, year, label, needToPay, customerCount', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    for (const m of res.body.months) {
      expect(typeof m.month).toBe('number');
      expect(typeof m.year).toBe('number');
      expect(typeof m.label).toBe('string');
      expect(typeof m.needToPay).toBe('number');
      expect(typeof m.customerCount).toBe('number');
    }
  });

  test('tối đa 12 tháng', async () => {
    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.body.months.length).toBeLessThanOrEqual(12);
  });

  test('khách quán mới trong kỳ → tháng tương ứng có needToPay > 0', async () => {
    customerId = createNewShopCustomer('KH BONUS MONTHS');
    makePurchase(customerId, 35); // → 3L thưởng quán mới

    const res = await request(adminApp).get('/report/bonus-months');
    expect(res.status).toBe(200);
    const hit = res.body.months.find(
      (m) => m.month === MONTH && m.year === YEAR
    );
    expect(hit).toBeTruthy();
    expect(hit.needToPay).toBeGreaterThan(0);
    expect(hit.customerCount).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận fail**

Run: `npx jest tests/report-bonus-months.test.js`
Expected: FAIL — route `/report/bonus-months` chưa tồn tại (404).

- [ ] **Step 3: Implement endpoint trong `routes/reportData.js`**

Chèn trước `router.get('/bonus-detail', ...)`:

```js
// ============================================================
// GET /report/bonus-months — danh sách tháng có dữ liệu thưởng
// ============================================================
// Mục đích: bộ chọn tháng ở tab "Trả thưởng" của trang Báo cáo cần biết
// những tháng nào thực sự có thưởng (tháng M trả trong tháng M+1).
// Trả về tối đa 12 tháng gần nhất, mới nhất trước.
router.get('/bonus-months', (req, res) => {
  try {
    const now = new Date();
    const vn = new Date(now.getTime() + 7 * 3600000);
    const currentYear = vn.getUTCFullYear();
    const currentMonth = vn.getUTCMonth() + 1;

    const months = [];
    for (let back = 0; back < 12; back++) {
      const d = new Date(Date.UTC(currentYear, currentMonth - 1 - back, 1));
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth() + 1;

      // Kỳ thưởng = tháng trước (tháng M trả trong tháng M+1)
      const rewardMonth = month === 1 ? 12 : month - 1;
      const rewardYear = month === 1 ? year - 1 : year;

      const ns = collectNewShopRewards(rewardYear, rewardMonth);
      const needToPay = ns.needTotal;

      // Số khách đủ điều kiện thưởng sản lượng (bậc 300L/500L) trong kỳ
      let volumeCustomerCount = 0;
      try {
        const tierRows = db.prepare(`
          SELECT COUNT(*) as cnt FROM customer_monthly_stats
          WHERE year = ? AND month = ? AND purchased_liters >= 300
        `).get(rewardYear, rewardMonth);
        volumeCustomerCount = tierRows && tierRows.cnt ? tierRows.cnt : 0;
      } catch (e) {
        volumeCustomerCount = 0;
      }

      const customerCount = volumeCustomerCount + (ns.customers ? ns.customers.length : 0);
      if (needToPay <= 0 && customerCount <= 0) continue;

      months.push({
        month: month,
        year: year,
        label: 'Tháng ' + String(month).padStart(2, '0') + '/' + year,
        needToPay: needToPay,
        customerCount: customerCount
      });
    }

    res.json({ months: months });
  } catch (e) {
    res.status(500).json({ error: e.message, months: [] });
  }
});
```

- [ ] **Step 4: Chạy test để xác nhận pass**

Run: `npx jest tests/report-bonus-months.test.js`
Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add routes/reportData.js tests/report-bonus-months.test.js
git commit -m "feat(report): them endpoint /report/bonus-months cho bo chon thang"
```

---

## Task 4: Trang Báo cáo — cấu trúc tab + bộ chọn tháng

**Files:**
- Modify: `views/report.html` (thay khối HTML `report-section-wrap` ở dòng ~440-534; thay khối `<style>` ở dòng 37-317; sửa các hàm JS `renderBonusReport`, `renderBonusDetail`, `toggleSection`)
- Test: `tests/report-tabs.test.js` (tạo mới)

**Interfaces:**
- Consumes: endpoint `/report/bonus-months` (Task 3); các hàm render hiện có `renderKPI`, `renderChart`, `renderTopProducts`, `renderTopCustomers`, `renderPurchases`, `renderDeliveries`, `renderBonusReport`, `renderBonusDetail`, `renderBonusCustomerList`.
- Produces (public qua `window.RPT`):
  - `RPT.setTab(name)` — `name` ∈ `overview` | `bonus` | `products` | `customers` | `purchases` | `deliveries`.
  - `RPT.setBonusMonth(year, month)` — nạp lại dữ liệu thưởng cho kỳ đã chọn.
  - `RPT.setBonusSubTab(name)` — `name` ∈ `summary` | `detail`.
  - State nội bộ: `_state.bonusMonth`, `_state.bonusYear` (mặc định = tháng trước), `_state.tab` (mặc định `'overview'`), `_state.bonusSubTab` (mặc định `'summary'`), `_bonusMonths` (cache danh sách tháng).

- [ ] **Step 1: Viết test failing**

Tạo `tests/report-tabs.test.js`:

```js
/**
 * Trang Báo cáo — cấu trúc tab + bộ chọn tháng độc lập
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const reportHtml = fs.readFileSync(path.join(ROOT, 'views', 'report.html'), 'utf8');

describe('Trang Báo cáo — tab', () => {
  test('có tab strip với 6 tab', () => {
    expect(reportHtml).toContain('id="reportTabs"');
    ['overview', 'bonus', 'products', 'customers', 'purchases', 'deliveries'].forEach(function (t) {
      expect(reportHtml).toContain('data-tab="' + t + '"');
    });
  });

  test('có 6 panel nội dung, mặc định chỉ overview hiện', () => {
    ['overview', 'bonus', 'products', 'customers', 'purchases', 'deliveries'].forEach(function (t) {
      expect(reportHtml).toContain('id="tabPanel' + t.charAt(0).toUpperCase() + t.slice(1) + '"');
    });
    expect(reportHtml).toMatch(/id="tabPanelOverview"[^>]*class="[^"]*active/);
  });

  test('tab Trả thưởng có bộ chọn tháng riêng', () => {
    expect(reportHtml).toContain('id="bonusMonthSelect"');
    expect(reportHtml).toContain('id="bonusMonthLabel"');
  });

  test('hàm setTab / setBonusMonth / setBonusSubTab được export', () => {
    expect(reportHtml).toContain('setTab: setTab');
    expect(reportHtml).toContain('setBonusMonth: setBonusMonth');
    expect(reportHtml).toContain('setBonusSubTab: setBonusSubTab');
  });

  test('bộ chọn tháng thưởng độc lập với bộ lọc ngày (_state.bonusMonth)', () => {
    expect(reportHtml).toContain('bonusMonth:');
    expect(reportHtml).toContain('bonusYear:');
  });

  test('không còn màu hardcode của phần thưởng', () => {
    expect(reportHtml).not.toContain('#FFA000');
    expect(reportHtml).not.toContain('#7c3aed');
    expect(reportHtml).not.toContain('#424242');
  });

  test('bỏ cơ chế gập/đóng section (toggleSection) khỏi HTML', () => {
    expect(reportHtml).not.toContain('toggleSection(');
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận fail**

Run: `npx jest tests/report-tabs.test.js`
Expected: FAIL — `id="reportTabs"` không tồn tại.

- [ ] **Step 3: Thay CSS trong `views/report.html`**

Trong khối `<style>` (dòng 37-317), **xoá toàn bộ** các rule `.bonus-section`, `.bonus-section-title`, `.bonus-row`, `.bonus-label`, `.bonus-value`, `.bonus-customer-summary-box`, `.bonus-customer-summary-label`, `.bonus-customer-summary-value`, `.bonus-customer-item`, `.bonus-customer-avatar`, `.bonus-customer-info`, `.bonus-customer-name`, `.bonus-customer-badge`, `.bonus-customer-meta`, `.bonus-customer-reward`, `.bonus-customer-reward-value`, `.bonus-customer-reward-label`, `.bonus-empty`, `.icon-purple` và thay bằng:

```css
    /* ── TAB STRIP ── */
    .report-tabs {
      display: flex;
      gap: var(--space-1);
      padding: 0 var(--space-4);
      overflow-x: auto;
      scrollbar-width: none;
      -ms-overflow-style: none;
      border-bottom: 1px solid var(--border);
    }
    .report-tabs::-webkit-scrollbar { display: none; }

    .report-tab {
      flex: 0 0 auto;
      padding: var(--space-3) var(--space-3);
      border: none;
      background: transparent;
      color: var(--text-secondary);
      font-size: var(--text-base);
      font-weight: 600;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      margin-bottom: -1px;
      transition: color var(--transition-fast), border-color var(--transition-fast);
    }
    .report-tab:hover { color: var(--text-main); }
    .report-tab.active {
      color: var(--primary);
      border-bottom-color: var(--primary);
    }

    .report-tab-panel { display: none; }
    .report-tab-panel.active { display: block; }

    /* ── THƯỞNG: 3 SỐ LỚN ── */
    .bonus-figure-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: var(--space-2);
    }

    .bonus-figure {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: var(--space-3);
      text-align: center;
    }

    .bonus-figure-label {
      font-size: var(--text-xs);
      color: var(--text-secondary);
      margin-bottom: var(--space-1);
    }

    .bonus-figure-value {
      font-size: var(--text-xl);
      font-weight: 600;
      color: var(--text-main);
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
    }

    .bonus-figure-value.paid { color: var(--success); }
    .bonus-figure-value.remaining { color: var(--danger); }
    .bonus-figure-value.accent { color: var(--primary); }

    .bonus-figure-breakdown {
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin-top: var(--space-2);
      font-size: var(--text-xs);
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }

    .bonus-figure-breakdown .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      margin-right: 6px;
    }
    .bonus-figure-breakdown .dot--gold { background: var(--primary); }
    .bonus-figure-breakdown .dot--black { background: var(--text-muted); }

    .bonus-block {
      margin-bottom: var(--space-4);
    }
    .bonus-block:last-child { margin-bottom: 0; }

    .bonus-block-title {
      font-size: var(--text-sm);
      font-weight: 600;
      color: var(--text-main);
      margin-bottom: var(--space-2);
    }

    .bonus-meta {
      font-size: var(--text-sm);
      color: var(--text-secondary);
      margin-bottom: var(--space-2);
      font-variant-numeric: tabular-nums;
    }

    /* ── THƯỞNG: DANH SÁCH KHÁCH ── */
    .bonus-customer-summary {
      display: flex;
      gap: var(--space-2);
      margin-bottom: var(--space-3);
      flex-wrap: wrap;
    }

    .bonus-customer-summary-box {
      flex: 1;
      min-width: 72px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: var(--space-2);
      text-align: center;
    }

    .bonus-customer-summary-label {
      font-size: var(--text-xs);
      color: var(--text-secondary);
      margin-bottom: 2px;
    }

    .bonus-customer-summary-value {
      font-size: var(--text-lg);
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .bonus-customer-summary-value.green { color: var(--success); }
    .bonus-customer-summary-value.red { color: var(--danger); }
    .bonus-customer-summary-value.accent { color: var(--primary); }

    .bonus-customer-item {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-2) 0;
      border-bottom: 1px solid var(--border);
    }
    .bonus-customer-item:last-child { border-bottom: none; }

    .bonus-customer-avatar {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: var(--primary);
      color: var(--accent-ink);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 600;
      font-size: var(--text-sm);
      flex-shrink: 0;
    }
    .bonus-customer-avatar.claimed { background: var(--success); color: #fff; }
    .bonus-customer-avatar.unclaimed { background: var(--danger); color: #fff; }

    .bonus-customer-info { flex: 1; min-width: 0; }

    .bonus-customer-name {
      font-size: var(--text-base);
      font-weight: 600;
      color: var(--text-main);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .bonus-customer-badge {
      display: inline-block;
      font-size: 10px;
      font-weight: 600;
      line-height: 1.4;
      padding: 1px 6px;
      border-radius: var(--radius-full);
      background: var(--warning-dim);
      color: var(--warning);
      border: 1px solid var(--warning);
      vertical-align: middle;
      margin-left: 4px;
    }

    .bonus-customer-meta {
      font-size: var(--text-xs);
      color: var(--text-secondary);
      margin-top: 2px;
    }

    .bonus-customer-reward {
      text-align: right;
      flex-shrink: 0;
      margin-left: var(--space-2);
    }

    .bonus-customer-reward-value {
      font-size: var(--text-base);
      font-weight: 600;
      color: var(--primary);
      font-variant-numeric: tabular-nums;
    }

    .bonus-customer-reward-label {
      font-size: 10px;
      color: var(--text-secondary);
    }

    .bonus-empty {
      text-align: center;
      padding: var(--space-6);
      color: var(--text-secondary);
      font-size: var(--text-sm);
    }
```

- [ ] **Step 4: Thay HTML khối section trong `views/report.html`**

Thay khối từ `<!-- SECTION: HÀNG CẦN XUẤT HÔM NAY -->` (dòng ~440) đến hết `</div>` của `.page-report` (dòng ~534) bằng:

```html
          <!-- TAB STRIP -->
          <div class="report-tabs" id="reportTabs">
            <button class="report-tab active" data-tab="overview" onclick="RPT.setTab('overview')">Tổng quan</button>
            <button class="report-tab" data-tab="bonus" onclick="RPT.setTab('bonus')">Trả thưởng</button>
            <button class="report-tab" data-tab="products" onclick="RPT.setTab('products')">Sản phẩm</button>
            <button class="report-tab" data-tab="customers" onclick="RPT.setTab('customers')">Khách hàng</button>
            <button class="report-tab" data-tab="purchases" onclick="RPT.setTab('purchases')">Nhập hàng</button>
            <button class="report-tab" data-tab="deliveries" onclick="RPT.setTab('deliveries')">Giao hàng</button>
          </div>

          <!-- PANEL: TỔNG QUAN -->
          <div id="tabPanelOverview" class="report-tab-panel active">
            <div class="report-section-wrap" id="sectionDeliveries">
              <div class="section-card-header" id="secDeliveries">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-orange"><svg class="ico" aria-hidden="true"><use href="#i-truck"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Hàng cần giao hôm nay</div>
                    <div class="section-card-sub" id="todayDeliveriesSummary">—</div>
                  </div>
                </div>
              </div>
              <div class="section-card-body">
                <div id="todayDeliveriesContent"></div>
              </div>
            </div>
          </div>

          <!-- PANEL: TRẢ THƯỞNG -->
          <div class="report-tab-panel" id="tabPanelBonus">
            <div class="report-section-wrap">
              <div class="section-card-header">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-gold"><svg class="ico" aria-hidden="true"><use href="#i-gift"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Báo cáo trả thưởng</div>
                    <div class="section-card-sub" id="bonusReportPeriod">—</div>
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  <select id="bonusMonthSelect" onchange="RPT.setBonusMonth(this.value)"
                    style="height:36px;padding:0 8px;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--card);color:var(--text-primary);font-size:var(--text-sm);">
                  </select>
                  <button class="report-tab active" id="bonusSubSummary" onclick="RPT.setBonusSubTab('summary')">Tổng</button>
                  <button class="report-tab" id="bonusSubDetail" onclick="RPT.setBonusSubTab('detail')">Chi tiết</button>
                </div>
              </div>
              <div class="section-card-body">
                <div id="bonusSummaryPanel">
                  <div id="bonusReportContent"><div class="bonus-loading">Đang tải...</div></div>
                </div>
                <div id="bonusDetailPanel" style="display:none;">
                  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--space-3);">
                    <div style="font-size:var(--text-sm);font-weight:600;">Chi tiết khách nhận thưởng</div>
                    <select id="bonusFilterSelect" onchange="RPT.filterBonusCustomers()" style="padding:6px 10px;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--card);color:var(--text-primary);font-size:var(--text-xs);">
                      <option value="all">Tất cả</option>
                      <option value="claimed">Đã trả</option>
                      <option value="unclaimed">Chưa trả</option>
                    </select>
                  </div>
                  <div id="bonusCustomerSummary" class="bonus-customer-summary"></div>
                  <div id="bonusCustomerList"></div>
                </div>
              </div>
            </div>
          </div>

          <!-- PANEL: SẢN PHẨM -->
          <div class="report-tab-panel" id="tabPanelProducts">
            <div class="report-section-wrap">
              <div class="section-card-header">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-green"><svg class="ico" aria-hidden="true"><use href="#i-beer"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Top sản phẩm<span class="section-card-badge" id="badgeProducts">0</span></div>
                    <div class="section-card-sub" id="totalProductQty">Tổng SL: 0</div>
                  </div>
                </div>
              </div>
              <div class="section-card-body"><div class="top-list" id="topProductsList"></div></div>
            </div>
          </div>

          <!-- PANEL: KHÁCH HÀNG -->
          <div class="report-tab-panel" id="tabPanelCustomers">
            <div class="report-section-wrap">
              <div class="section-card-header">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-blue"><svg class="ico" aria-hidden="true"><use href="#i-user"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Top khách hàng<span class="section-card-badge" id="badgeCustomers">0</span></div>
                  </div>
                </div>
              </div>
              <div class="section-card-body"><div class="top-list" id="topCustomersList"></div></div>
            </div>
          </div>

          <!-- PANEL: NHẬP HÀNG -->
          <div class="report-tab-panel" id="tabPanelPurchases">
            <div class="report-section-wrap">
              <div class="section-card-header">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-red"><svg class="ico" aria-hidden="true"><use href="#i-box"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Chi phí nhập hàng</div>
                  </div>
                </div>
              </div>
              <div class="section-card-body">
                <div class="purchase-summary-row" id="purchaseSummaryRow"></div>
                <div class="purchase-table-wrap" id="purchaseTableWrap"></div>
              </div>
            </div>
          </div>

          <!-- PANEL: GIAO HÀNG -->
          <div class="report-tab-panel" id="tabPanelDeliveries">
            <div class="report-section-wrap">
              <div class="section-card-header">
                <div class="section-card-header-left">
                  <div class="section-card-icon icon-orange"><svg class="ico" aria-hidden="true"><use href="#i-truck"></use></svg></div>
                  <div class="section-card-title-wrap">
                    <div class="section-card-title">Hàng cần giao hôm nay</div>
                    <div class="section-card-sub" id="todayDeliveriesSummaryPanel">—</div>
                  </div>
                </div>
              </div>
              <div class="section-card-body"><div id="todayDeliveriesContentPanel"></div></div>
            </div>
          </div>
```

> **Lưu ý:** `icon-gold` đã có sẵn trong `unified.css` (`section-card-icon.icon-gold`). `icon-purple` bị xoá khỏi `<style>` của `report.html` vì không còn dùng (nó còn trong `unified.css` — không xoá ở đó để tránh ảnh hưởng trang khác).

- [ ] **Step 5: Viết lại `renderBonusReport` (thay thế dòng ~1056-1125)**

Thay **toàn bộ** hàm `renderBonusReport(data)` bằng:

```js
      function renderBonusReport(data) {
        var periodEl = document.getElementById('bonusReportPeriod');
        var contentEl = document.getElementById('bonusReportContent');
        if (!data || !contentEl) return;

        var reportMonth = data.reportMonth || _state.bonusMonth;
        var reportYear = data.reportYear || _state.bonusYear;
        var rewardMonth = data.rewardMonth || (reportMonth === 1 ? 12 : reportMonth - 1);
        var rewardYear = data.rewardYear || (reportMonth === 1 ? reportYear - 1 : reportYear);

        if (periodEl) {
          periodEl.textContent = 'Thưởng ' + String(rewardMonth).padStart(2, '0') + '/' + rewardYear +
            ' • trả trong tháng ' + String(reportMonth).padStart(2, '0') + '/' + reportYear;
        }

        function figures(need, paid, rem, needY, paidY, remY, needB, paidB, remB) {
          return '<div class="bonus-figure-grid">' +
            '<div class="bonus-figure">' +
              '<div class="bonus-figure-label">Cần trả</div>' +
              '<div class="bonus-figure-value">' + need + 'L</div>' +
              '<div class="bonus-figure-breakdown">' +
                '<span><span class="dot dot--gold"></span>Vàng ' + needY + 'L</span>' +
                '<span><span class="dot dot--black"></span>Đen ' + needB + 'L</span>' +
              '</div>' +
            '</div>' +
            '<div class="bonus-figure">' +
              '<div class="bonus-figure-label">Đã trả</div>' +
              '<div class="bonus-figure-value paid">' + paid + 'L</div>' +
              '<div class="bonus-figure-breakdown">' +
                '<span><span class="dot dot--gold"></span>Vàng ' + paidY + 'L</span>' +
                '<span><span class="dot dot--black"></span>Đen ' + paidB + 'L</span>' +
              '</div>' +
            '</div>' +
            '<div class="bonus-figure">' +
              '<div class="bonus-figure-label">Còn phải trả</div>' +
              '<div class="bonus-figure-value remaining">' + rem + 'L</div>' +
              '<div class="bonus-figure-breakdown">' +
                '<span><span class="dot dot--gold"></span>Vàng ' + remY + 'L</span>' +
                '<span><span class="dot dot--black"></span>Đen ' + remB + 'L</span>' +
              '</div>' +
            '</div>' +
          '</div>';
        }

        var html = '';

        // Thưởng sản lượng
        html += '<div class="bonus-block">';
        html += '<div class="bonus-block-title">Thưởng sản lượng tháng ' +
          String(rewardMonth).padStart(2, '0') + '/' + rewardYear + '</div>';
        html += figures(
          data.needToPay || 0, data.alreadyPaid || 0, data.remaining || 0,
          data.needToPayYellow || 0, data.alreadyPaidYellow || 0, data.remainingYellow || 0,
          data.needToPayBlack || 0, data.alreadyPaidBlack || 0, data.remainingBlack || 0
        );
        html += '</div>';

        // Khuyến mãi 10 tặng 1
        html += '<div class="bonus-block">';
        html += '<div class="bonus-block-title">Khuyến mãi 10 tặng 1</div>';
        html += '<div class="bonus-meta">Đã tặng ' + (data.buy10Given || 0) + 'L</div>';
        html += '</div>';

        // Thưởng quán mới
        var nsNeed = data.newShopNeedToPay || 0;
        var nsPaid = data.newShopAlreadyPaid || 0;
        var nsRemaining = data.newShopRemaining || 0;
        if (nsNeed > 0 || nsPaid > 0 || nsRemaining > 0) {
          html += '<div class="bonus-block">';
          html += '<div class="bonus-block-title">Thưởng quán mới (10 tặng 1) tháng ' +
            String(rewardMonth).padStart(2, '0') + '/' + rewardYear + '</div>';
          html += '<div class="bonus-meta">Số quán mới: ' + (data.newShopCustomers || 0) + '</div>';
          html += figures(
            nsNeed, nsPaid, nsRemaining,
            data.newShopNeedToPayYellow || 0, data.newShopAlreadyPaidYellow || 0, data.newShopRemainingYellow || 0,
            data.newShopNeedToPayBlack || 0, data.newShopAlreadyPaidBlack || 0, data.newShopRemainingBlack || 0
          );
          html += '</div>';
        }

        // Tổng hợp
        if (nsNeed > 0 || nsPaid > 0 || nsRemaining > 0) {
          html += '<div class="bonus-block">';
          html += '<div class="bonus-block-title">Tổng thưởng phải trả</div>';
          html += '<div class="bonus-figure-grid">';
          html += '<div class="bonus-figure"><div class="bonus-figure-label">Cần trả</div>' +
            '<div class="bonus-figure-value accent">' + (data.totalNeedToPay || 0) + 'L</div></div>';
          html += '<div class="bonus-figure"><div class="bonus-figure-label">Đã trả</div>' +
            '<div class="bonus-figure-value paid">' + (data.totalAlreadyPaid || 0) + 'L</div></div>';
          html += '<div class="bonus-figure"><div class="bonus-figure-label">Còn phải trả</div>' +
            '<div class="bonus-figure-value remaining">' + (data.totalRemaining || 0) + 'L</div></div>';
          html += '</div>';
          html += '</div>';
        }

        contentEl.innerHTML = html;
      }
```

- [ ] **Step 6: Cập nhật `renderBonusDetail` + `renderBonusCustomerList` (màu token)**

Trong `renderBonusDetail`, thay phần render `summaryEl.innerHTML` bằng:

```js
        if (summaryEl) {
          summaryEl.innerHTML =
            '<div class="bonus-customer-summary-box">' +
              '<div class="bonus-customer-summary-label">Đủ điều kiện</div>' +
              '<div class="bonus-customer-summary-value accent">' + (summary.total_eligible || 0) + '</div>' +
            '</div>' +
            '<div class="bonus-customer-summary-box">' +
              '<div class="bonus-customer-summary-label">Đã trả</div>' +
              '<div class="bonus-customer-summary-value green">' + (summary.total_claimed || 0) + '</div>' +
            '</div>' +
            '<div class="bonus-customer-summary-box">' +
              '<div class="bonus-customer-summary-label">Chưa trả</div>' +
              '<div class="bonus-customer-summary-value red">' + (summary.total_unclaimed || 0) + '</div>' +
            '</div>' +
            '<div class="bonus-customer-summary-box">' +
              '<div class="bonus-customer-summary-label">Trong đó quán mới</div>' +
              '<div class="bonus-customer-summary-value accent">' + (summary.new_shop_eligible || 0) + '</div>' +
            '</div>';
        }
```

Trong `renderBonusCustomerList`, thay chỗ `style="color:#FFA000;"` (nếu còn) và `bonus-customer-summary-value purple` / `orange` bằng class `accent`. Cụ thể:
- `rewardDisplay` dùng `<svg class="ico" aria-hidden="true"><use href="#i-dot-yellow"></use></svg>` / `#i-dot-black` — **giữ nguyên** (đã là icon, không phải màu hardcode).
- Xoá mọi `style="color:#..."` còn lại trong hàm này.

- [ ] **Step 7: Thêm state + hàm tab/tháng trong script `views/report.html`**

Trong khối `var _state = {...}` (dòng ~547), thay bằng:

```js
      var _state = {
        filter: 'today',
        startDate: null,
        endDate: null,
        tab: 'overview',
        bonusSubTab: 'summary',
        bonusMonth: (function () {
          var now = new Date();
          return now.getMonth() === 0 ? 12 : now.getMonth();
        })(),
        bonusYear: (function () {
          var now = new Date();
          return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
        })()
      };

      var _bonusMonths = [];
```

Thay hàm `getReportMonthYear()` (dòng ~1000) bằng:

```js
      // Kỳ thưởng được chọn ở tab "Trả thưởng" — ĐỘC LẬP với bộ lọc ngày.
      function getReportMonthYear() {
        return { month: _state.bonusMonth, year: _state.bonusYear };
      }
```

Thay hàm `loadBonusReport()` (dòng ~1030) bằng:

```js
      function loadBonusReport() {
        var rmy = getReportMonthYear();

        fetch('/report/bonus-report?month=' + rmy.month + '&year=' + rmy.year)
          .then(function (res) { return res.json(); })
          .then(function (data) { renderBonusReport(data); })
          .catch(function () {
            var contentEl = document.getElementById('bonusReportContent');
            if (contentEl) contentEl.innerHTML = '<div class="bonus-empty">Không tải được dữ liệu thưởng</div>';
          });

        fetch('/report/bonus-detail?month=' + rmy.month + '&year=' + rmy.year)
          .then(function (res) { return res.json(); })
          .then(function (data) {
            _bonusDetailData = data;
            renderBonusDetail(data);
          })
          .catch(function () { /* im lặng */ });
      }

      /** Nạp danh sách tháng có dữ liệu thưởng → đổ vào <select>. */
      function loadBonusMonths() {
        return fetch('/report/bonus-months')
          .then(function (res) { return res.json(); })
          .then(function (data) {
            _bonusMonths = (data && data.months) || [];
            var sel = document.getElementById('bonusMonthSelect');
            if (!sel) return;
            if (_bonusMonths.length === 0) {
              sel.innerHTML = '<option value="' + _state.bonusYear + '-' + _state.bonusMonth + '">' +
                'Tháng ' + String(_state.bonusMonth).padStart(2, '0') + '/' + _state.bonusYear + '</option>';
              return;
            }
            sel.innerHTML = _bonusMonths.map(function (m) {
              var v = m.year + '-' + m.month;
              var label = m.label + (m.needToPay ? ' • ' + m.needToPay + 'L' : '');
              var sel2 = (m.year === _state.bonusYear && m.month === _state.bonusMonth) ? ' selected' : '';
              return '<option value="' + v + '"' + sel2 + '>' + label + '</option>';
            }).join('');
          })
          .catch(function () {
            var sel = document.getElementById('bonusMonthSelect');
            if (sel) {
              sel.innerHTML = '<option value="' + _state.bonusYear + '-' + _state.bonusMonth + '">' +
                'Tháng ' + String(_state.bonusMonth).padStart(2, '0') + '/' + _state.bonusYear + '</option>';
            }
          });
      }
```

Thêm các hàm mới (đặt ngay trước `function toggleMore`):

```js
      function setTab(name) {
        _state.tab = name;
        document.querySelectorAll('.report-tab[data-tab]').forEach(function (btn) {
          btn.classList.toggle('active', btn.dataset.tab === name);
        });
        ['overview', 'bonus', 'products', 'customers', 'purchases', 'deliveries'].forEach(function (t) {
          var panel = document.getElementById('tabPanel' + t.charAt(0).toUpperCase() + t.slice(1));
          if (panel) panel.classList.toggle('active', t === name);
        });
        // Chart cần kích thước thật → resize khi vào tab có chart
        if (_chart) setTimeout(function () { _chart.resize(); }, 50);
      }

      function setBonusMonth(value) {
        var parts = String(value || '').split('-');
        if (parts.length !== 2) return;
        _state.bonusMonth = parseInt(parts[1], 10);
        _state.bonusYear = parseInt(parts[0], 10);
        loadBonusReport();
      }

      function setBonusSubTab(name) {
        _state.bonusSubTab = name;
        var summaryPanel = document.getElementById('bonusSummaryPanel');
        var detailPanel = document.getElementById('bonusDetailPanel');
        if (summaryPanel) summaryPanel.style.display = name === 'summary' ? '' : 'none';
        if (detailPanel) detailPanel.style.display = name === 'detail' ? '' : 'none';
        var b1 = document.getElementById('bonusSubSummary');
        var b2 = document.getElementById('bonusSubDetail');
        if (b1) b1.classList.toggle('active', name === 'summary');
        if (b2) b2.classList.toggle('active', name === 'detail');
      }
```

Cập nhật export `window.RPT` (dòng ~1465):

```js
      window.RPT = {
        setFilter: setFilter,
        closeDatePicker: closeDatePicker,
        applyPreset: applyPreset,
        confirmDatePicker: confirmDatePicker,
        setTab: setTab,
        setBonusMonth: setBonusMonth,
        setBonusSubTab: setBonusSubTab,
        filterBonusCustomers: filterBonusCustomers,
        reload: debounceLoad
      };
```

Cập nhật `init()` (dòng ~1473):

```js
      function init() {
        loadData();
        loadBonusMonths().then(loadBonusReport);
        setBonusSubTab('summary');

        window.addEventListener('data:mutated', function (evt) {
          var entity = (evt && evt.detail && evt.detail.entity) || '';
          if (['sale', 'expense', 'purchase', 'customer', 'product', 'sync', ''].indexOf(entity) !== -1) {
            debounceLoad();
            loadBonusReport();
          }
        });

        if (navigator.serviceWorker) {
          navigator.serviceWorker.addEventListener('message', function (event) {
            var data = event && event.data ? event.data : {};
            if (data.type === 'DATA_INVALIDATED') {
              var path = data.path || '';
              if (path.indexOf('/report') === 0 || path.indexOf('/sale') === 0 || !path) {
                debounceLoad();
              }
            }
          });
        }
      }
```

- [ ] **Step 8: Xoá `toggleSection` và các tham chiếu tới nó**

Xoá hàm `toggleSection(name)` và `capitalize(s)` (dòng ~1316-1325) — không còn HTML nào gọi (`onclick="RPT.toggleSection(...)"` đã bị xoá ở Step 4).

- [ ] **Step 9: Chạy test để xác nhận pass**

Run: `npx jest tests/report-tabs.test.js`
Expected: PASS (6/6).

- [ ] **Step 10: Commit**

```bash
git add views/report.html tests/report-tabs.test.js
git commit -m "feat(report): tai to truc trang bao cao theo tab, them bo chon thang thuong"
```

---

## Task 5: Chart style + polish tab

**Files:**
- Modify: `views/report.html` (hàm `renderChart`, dòng ~740-828)

**Interfaces:**
- Consumes: `_chart` (Chart.js instance) đã có.
- Produces: chart với style mới — 1 series accent (doanh thu) + 1 series xanh trầm (lợi nhuận), không fill gradient, grid mờ hơn, tick mono 10px.

- [ ] **Step 1: Sửa `renderChart` — bỏ fill gradient, grid mờ hơn**

Trong hàm `renderChart`, thay phần `datasets` và `scales`:

```js
            datasets: [
              {
                label: 'Doanh thu',
                data: revenues,
                borderColor: primaryColor,
                backgroundColor: 'transparent',
                borderWidth: 2,
                fill: false,
                tension: 0.32,
                pointRadius: 0,
                pointHoverRadius: 4,
                pointHoverBackgroundColor: primaryColor
              },
              {
                label: 'Lợi nhuận',
                data: netProfits,
                borderColor: greenColor,
                backgroundColor: 'transparent',
                borderWidth: 2,
                fill: false,
                tension: 0.32,
                pointRadius: 0,
                pointHoverRadius: 4,
                pointHoverBackgroundColor: greenColor
              }
            ]
```

và `scales`:

```js
            scales: {
              x: {
                ticks: { color: textColor, font: { size: 10 }, maxTicksLimit: 7 },
                grid: { color: gridColor, lineWidth: 0.5, drawTicks: false }
              },
              y: {
                ticks: { color: textColor, font: { size: 10 }, callback: function (v) { return fmtVNDShort(v); } },
                grid: { color: gridColor, lineWidth: 0.5, drawTicks: false }
              }
            }
```

- [ ] **Step 2: Thêm `layout.padding` cho chart**

Trong `options`, thêm:

```js
            layout: { padding: { top: 4, right: 4, bottom: 0, left: 0 } },
```

- [ ] **Step 3: Verify bằng browser**

Mở `https://admin.biatuoitayninh.store/report` (sau khi deploy) hoặc chạy local:
```bash
node server.js
```
Rồi kiểm tra bằng browser: click từng tab, đổi tháng ở tab Trả thưởng, xác nhận KPI không đổi khi đổi tháng thưởng.

- [ ] **Step 4: Chạy toàn bộ test liên quan**

Run: `npx jest tests/report-tabs.test.js tests/report-newshop-bonus.test.js tests/report-bonus-months.test.js tests/sale-edit-modal.test.js`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add views/report.html
git commit -m "style(report): chart khong fill gradient, grid mo hon"
```

---

## Task 6: Kiểm thử tổng thể & deploy

**Files:**
- Modify: không file mới (kiểm tra)

**Interfaces:**
- Consumes: tất cả output từ Task 1-5.

- [ ] **Step 1: Chạy full test suite**

Run: `npx jest --silent 2>&1 | tail -30`
Expected: toàn bộ pass — baseline trước đó là 85 suites / 1742 tests; sau thay đổi phải **không có suite nào fail**.

- [ ] **Step 2: Chạy lint**

Run: `npx eslint public/js/sales.js routes/reportData.js`
Expected: 0 error. (Nếu repo có lint script riêng thì dùng script đó: kiểm tra `package.json` → `scripts`.)

- [ ] **Step 3: Verify thủ công trên local (nếu có dữ liệu)**

```bash
node server.js
```
- Mở `/sale` → bấm "Sửa" ở 1 đơn → modal mở, trang bán hàng không bị đổi → đổi SL → "Lưu" → thông báo thành công.
- Mở `/report` → chuyển tab "Trả thưởng" → đổi tháng → số liệu đổi, KPI ở trên **không đổi**.
- Mở `/report` → filter "Hôm nay" → quay lại tab "Trả thưởng" → tháng thưởng **không bị reset**.

- [ ] **Step 4: Commit nếu còn thay đổi**

```bash
git add -A
git commit -m "chore: cleanup sau khi tai to truc report + sale"
```

- [ ] **Step 5: Push để deploy**

```bash
git push origin main
```

- [ ] **Step 6: Verify production**

```bash
# API thưởng vẫn đúng sau khi deploy
curl -s "https://admin.biatuoitayninh.store/report/bonus-report?month=12&year=2026"
curl -s "https://admin.biatuoitayninh.store/report/bonus-months"
```
Expected: `bonus-report` trả `newShopNeedToPay: 95`, `totalNeedToPay: 655` (không đổi so với trước); `bonus-months` trả `months` không rỗng.

Mở browser `https://admin.biatuoitayninh.store/report` → xác nhận tab hoạt động, không lỗi console.
Mở browser `https://admin.biatuoitayninh.store/sale` → bấm "Sửa" → modal mở.

---

## Ghi chú cho người triển khai

- **Sau khi sửa `views/report.html` và `views/sales.html`**: bump cache-busting query string của CSS/JS nếu file đó được load kèm `?v=...` (kiểm tra `views/*.html`). Ví dụ `/css/unified.css?v=20261121b` → tăng lên `?v=20261201a`.
- **`public/sw.v2.js`**: endpoint mới `/report/bonus-months` đã nằm trong rule `startsWith('/report/')` → không cần sửa SW. Nhưng nên xoá cache `/report/*` cũ khi activate (đã có sẵn).
- **Không sửa `routes/api/sales.js`** — logic `MONTHLY_BONUS_PROTECTED` và date-lock đã đúng, chỉ cần UI gọi đúng.
