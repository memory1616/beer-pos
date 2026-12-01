# Thiết kế lại trang Báo cáo & trang Bán hàng — Design

**Ngày:** 2026-12-01
**Phạm vi:** `views/report.html`, `views/sales.html`, `public/js/sales.js`, `public/css/unified.css`, `routes/reportData.js`

---

## 1. Ý định & lý do

Hai màn hình đang phục vụ người bán hàng (POS) và người quản lý (Admin) trên cùng một thiết bị, nhưng cả hai đều có vấn đề riêng:

- **Trang Báo cáo (`/report`)** đang dồn tất cả vào một dải cuộn dài: filter ngày → 4 KPI → biểu đồ → 5 section gập/đóng. Section *"Báo cáo trả thưởng"* là thứ quan trọng nhất về mặt nghiệp vụ (tiền phải trả cho khách) nhưng lại nằm chen giữa các section khác, dùng chung bộ lọc ngày dù nó **không** phụ thuộc bộ lọc ngày. Nội dung thưởng được trình bày bằng ~15 dòng `label → value` xếp chồng, không nhóm được, màu `#FFA000`/`#424242`/`#7c3aed` hardcode.
- **Trang Bán hàng (`/sale`)** khi bấm **"Sửa"** thì *ghi đè chính trang bán hàng* — nạp đơn cũ vào `saleState`, đổi nút thành "Cập nhật đơn", hiện một thanh "Đang chỉnh sửa đơn #N" chắn giữa luồng bán. Người dùng mất ngữ cảnh (đơn gốc biến mất khỏi tầm mắt), và dễ lỡ tay bấm "BÁN HÀNG" để tạo đơn mới thay vì cập nhật đơn cũ.

**Mục tiêu:** làm cho hai màn hình này *đọc được trong 3 giây* và thao tác *không thể nhầm*.

**Người dùng:** Admin bán bia tại Tây Ninh, dùng điện thoại/máy tính bảng, tay bận, cần đọc nhanh số tiền phải trả và sửa đơn sai.

---

## 2. Mục tiêu / không mục tiêu

### Mục tiêu
- **G1** — "Sửa đơn" mở **modal** chỉnh sửa, trang bán hàng giữ nguyên trạng thái, không bao giờ ghi đè.
- **G2** — Báo cáo trả thưởng tách thành **tab riêng** với **bộ chọn tháng** độc lập, không bị filter ngày chi phối.
- **G3** — Tái cấu trúc trang Báo cáo: KPI → biểu đồ → các tab nội dung.
- **G4** — Chuẩn hoá màu/typography của phần thưởng về design token, bỏ màu hardcode.
- **G5** — Giữ nguyên 100% nghiệp vụ hiện có (kho, vỏ bình, công nợ, khuyến mãi, thưởng).

### Không mục tiêu (anti-goals)
- Không đổi API contract hiện có (`/report/data`, `/report/bonus-report`, `/report/bonus-detail`, `/api/sales/:id`).
- Không đụng vào logic thưởng (`PromotionService`, `reward_history`) — chỉ hiển thị.
- Không thêm tab/filter mới cho trang Bán hàng (giữ bố cục 1 cột theo yêu cầu).
- Không thiết kế lại Driver Portal (`views/driver/*`) — nhưng code dùng chung phải không vỡ.

---

## 3. Ràng buộc kỹ thuật (đã kiểm chứng trong codebase)

| Ràng buộc | Nguồn | Ảnh hưởng |
|---|---|---|
| `public/js/sales.js` được **dùng chung** bởi Admin `/sale` và Driver Portal `/driver/sale` | `views/driver/sale.html:378` nạp `/js/sales.js`; `public/js/driver/api-shim.js` rewrite URL | Thay đổi trong `sales.js` phải chạy được ở cả 2 nơi |
| Driver Portal **không có** nút "Sửa" trong lịch sử đơn | grep `views/driver/sale.html` không có `openEditSale` | Modal sửa đơn chỉ mở được từ Admin |
| `PUT /api/sales/:id` **từ chối** đơn đã gắn thưởng | `routes/api/sales.js:1839` → `MONTHLY_BONUS_PROTECTED` (400) | Modal phải hiển thị lỗi này rõ ràng, không nuốt |
| `PUT /api/sales/:id` **khoá theo ngày giao** | `routes/api/sales.js:1853` → `DeliveryService.canEditConfirmed` (403) | Modal phải hiện thông báo khoá, không phải lỗi chung |
| Sửa đơn **không** đổi tài xế / ngày giao đặt trước | `public/js/sales.js:2260` (`if (!isEditing && ...)`) | Modal sửa **không** có ô tài xế / ngày giao |
| `saleState` là state dùng chung cho cả tạo mới và sửa | `public/js/sales.js:100` | Cần **state riêng** cho modal sửa, không ghi đè `saleState` của trang |
| CSS token là nguồn sự thật duy nhất | `public/css/tokens.css` header | Không hardcode màu mới; dùng `var(--...)` |
| Icon sprite qua `<use href="#i-xxx">` | `public/js/icon-map.js` | Icon mới phải có trong sprite, không dùng emoji |
| Số liệu phải khớp nhau | `public/js/sales.js:2279` dùng `safeJsonKeepError` (giữ body lỗi 4xx) | Giữ nguyên khi refactor submit |

---

## 4. Các hướng đã cân nhắc

### 4.1 Với modal "Sửa đơn"

**Hướng A — Modal sửa riêng, state riêng (CHỌN)**
Modal có bản sao state cục bộ (`_editState`). Submit gọi `PUT /api/sales/:id` với payload đơn giản `{customerId, items}`. Trang bán hàng không bị đụng tới.
- *Đổi*: phải viết lại vòng render form của modal (nhưng chỉ ~150 dòng, tái dùng `getProduct`/`getCustomer`/`getEffectivePrice` sẵn có).
- *Được*: an toàn tuyệt đối — không thể "bán nhầm thành đơn mới"; đóng modal = hủy sạch.

**Hướng B — Modal mở nhưng vẫn dùng `saleState` chung**
Modal chỉ là *view* của `saleState`, khi đóng thì snapshot rồi khôi phục.
- *Được*: ít code hơn.
- *Mất*: trạng thái trang bán hàng bị bẩn trong lúc mở modal; người dùng có thể gõ vào ô tìm khách hàng phía sau và phá vỡ modal. Dễ sinh bug "sửa nhầm đơn".

**Hướng C — Modal theo kỹ thuật "full page"**
Điều hướng tới `/sale?edit=123`.
- *Mất*: mất ngữ cảnh, điều hướng lại, không khớp "hiện modal" mà anh yêu cầu. Loại.

→ **Chọn Hướng A.**

### 4.2 Với trang Báo cáo

**Hướng A — Tab nội dung (CHỌN)**
Header giữ filter ngày + KPI + biểu đồ. Bên dưới là **tab**: `Tổng quan` · `Trả thưởng` · `Sản phẩm` · `Khách hàng` · `Nhập hàng` · `Giao hàng`.
Tab "Trả thưởng" có **bộ chọn tháng riêng** (dropdown tháng/năm) và 2 sub-tab: `Tổng thưởng` · `Chi tiết khách`.
- *Được*: phần thưởng — thứ tiền mặt — được tách riêng, có tháng riêng, không bị filter ngày chi phối; trang ngắn lại.
- *Được*: giữ nguyên toàn bộ endpoint & dữ liệu, chỉ đổi cách trình bày.

**Hướng B — Tái cấu trúc bố cục nhưng vẫn 1 dải cuộn**
Chỉ thay bố cục KPI/chart/section, không thêm tab.
- *Mất*: báo cáo trả thưởng vẫn chen trong dải cuộn dài, vẫn chia sẻ filter ngày → không giải quyết G2.

**Hướng C — Trang báo cáo tách hẳn thành 2 route** (`/report` + `/report/bonus`)
- *Được*: sạch nhất về mặt code.
- *Mất*: phải thêm route + nav + SW cache rule; anh chọn "tái cấu trúc toàn trang" trong 1 trang, không tách route.

→ **Chọn Hướng A.**

---

## 5. Thiết kế chi tiết

### 5.1 Modal "Sửa đơn" (Hướng A)

**Vị trí:** `views/sales.html` — thêm `<div id="saleEditModal" class="modal-overlay-v2 hidden center">` cạnh các modal khác. `views/driver/sale.html` **không** thêm (Driver không có nút Sửa) — nhưng `sales.js` phải tự tạo modal nếu thiếu? **Không** — modal nằm trong HTML, Driver không có → `openEditSale` phải no-op an toàn nếu modal không tồn tại.

**Cấu trúc modal** (bottom-sheet, `max-width: 560px`, `max-height: 92dvh`, scroll):

```
┌─────────────────────────────────────────────┐
│ ✎  Sửa đơn #1234                    [×]     │  ← header, sticky
├─────────────────────────────────────────────┤
│ KHÁCH HÀNG                                 │
│ [ Tìm khách hàng...          ] [Đổi]       │  ← select đổi khách
│                                             │
│ SẢN PHẨM                                   │
│ ┌─────────────────────────────────────────┐ │
│ │ Bia Bom Vàng      [ 21.000 ]  [ 5 ]  ✕ │ │  ← dòng: tên | giá | SL | xoá
│ │ Bia Pet Chai      [ 15.000 ]  [ 2 ]  ✕ │ │
│ │ + Thêm sản phẩm                        │ │
│ └─────────────────────────────────────────┘ │
│                                             │
│ ⚠ Đơn đã gắn thưởng sản lượng — không sửa │  ← cảnh báo (nếu server chặn)
│                                             │
├─────────────────────────────────────────────┤
│ Tổng: 135.000đ              [Huỷ] [Lưu]   │  ← footer, sticky
└─────────────────────────────────────────────┘
```

**Quy tắc nghiệp vụ hiển thị:**
- Nếu `sale.promo_type` ∈ {`MONTHLY_BONUS`, `NEW_SHOP_BONUS`} hoặc `sale.reward_liters_used > 0` → hiện banner cảnh báo ngay khi mở modal, nút **Lưu** bị disable, chỉ đóng được. (Khớp `MONTHLY_BONUS_PROTECTED` ở server.)
- Nếu đơn đã qua ngày giao → hiện banner "Đơn đã giao ngày X — cần quyền ghi đè". Server trả 403 với `code` → hiển thị đúng message của server.
- Giá mặc định: `getEffectivePrice(product)` (giá riêng của khách nếu có, không sửa đơn thì **giữ ngáy giá gốc trong đơn** — ưu tiên `item.price` của `sale.items`).
- **Không** có ô tài xế, **không** có ô ngày giao (sửa đơn không đổi được).

**State riêng:**
```js
let _editModalState = null;
// { saleId, customerId, items: [{productId, qty, price}], originalTotal, locked }
```
`openEditSale(saleId)`:
1. `GET /sale/:id` → nạp `sale`.
2. Kiểm tra `status === 'returned'` → toast lỗi, không mở modal (giữ hành vi cũ).
3. Dựng `_editModalState`, render modal, hiện modal.
4. **Không** đụng `saleState`, **không** đụng `editingSaleId`.

`saveEditModal()`:
- Validate: có ít nhất 1 item qty > 0.
- `PUT /api/sales/:id` body `{ customerId, items: [{productId, quantity, price}] }`.
- Xử lý lỗi:
  - `MONTHLY_BONUS_PROTECTED` (400) → toast/banner "Đơn đã gắn thưởng sản lượng, không thể sửa. Xóa đơn rồi tạo lại."
  - 403 date-lock → hiện `data.error` của server.
  - 409 duplicate → hiện `data.error`.
- Thành công → đóng modal, `data:mutated` {entity:'sale'} + {entity:'inventory'}, refresh cache vỏ của khách, load lại lịch sử đơn.

**Tương thích ngược:** giữ `cancelEdit()` và `updateSale()` (không ai gọi sau khi chuyển, nhưng `views/driver/sale.html` có `onclick="cancelEdit()"` → giữ hàm để không vỡ HTML driver).

**Xoá `saleEditAuxSheet`:** thanh "Đang chỉnh sửa đơn" không còn tác dụng → gỡ khỏi `views/sales.html`. Giữ lại trong `views/driver/sale.html` (driver không dùng nhưng HTML có; gỡ luôn cho nhất quán, vì `cancelEdit` vẫn tồn tại).

### 5.2 Trang Báo cáo — tái cấu trúc (Hướng A)

**Cấu trúc mới của `views/report.html`:**

```
Header (getHeader 'Báo cáo')
─────────────────────────────
[ Hôm Nay | Hôm Qua | 7 Ngày | Tháng Này | Tùy Chỉnh ]   ← filter ngày (sticky)
─────────────────────────────
┌──────────┐┌──────────┐┌──────────┐┌──────────┐
│ Doanh thu││ Chi phí  ││Lợi nhuận ││ Lãi ròng │
│  3.9M    ││    0     ││  780.0K  ││  780.0K  │
└──────────┘└──────────┘└──────────┘└──────────┘
┌──────────────────────────────────────────┐
│  Doanh thu & Lợi nhuận  (chart)           │
└──────────────────────────────────────────┘
─────────────────────────────
[ Tổng quan ][ Trả thưởng ][ Sản phẩm ][ Khách hàng ][ Nhập hàng ][ Giao hàng ]
═════════════════════════════════════════  ← tab strip, sticky dưới filter
─────────────────────────────
<nội dung tab đang chọn>
```

**Tab "Trả thưởng"** — có bộ chọn tháng riêng:
```
┌──────────────────────────────────────────┐
│ Thưởng tháng  11/2026  ▾   [Tổng][Chi tiết]│
└──────────────────────────────────────────┘
```
- `▾` là `<select>` tháng/năm, **không** dùng chung `_state.filter`.
- Sub-tab `Tổng`: 4 thẻ số lớn + bảng chi tiết vàng/đen.
- Sub-tab `Chi tiết`: danh sách khách + filter Tất cả / Đã trả / Chưa trả (giữ nguyên logic hiện có).

**Trình bày lại phần thưởng (G4)** — thay 15 dòng `label→value` bằng:

```
┌─ Thưởng sản lượng ──────────────────────────┐
│  Cần trả        Đã trả        Còn phải trả  │
│    560L           80L             480L       │  ← 3 số lớn, tabular-nums
│  ▪ vàng 500L   ▪ vàng 80L   ▪ vàng 420L     │  ← dòng phụ, dot vàng
│  ▪ đen   60L   ▪ đen   0L   ▪ đen   60L     │  ← dòng phụ, dot đen
└─────────────────────────────────────────────┘
┌─ Thưởng quán mới (10 tặng 1) ───────────────┐
│  Số quán mới: 4                             │
│  Cần trả 95L   Đã trả 0L   Còn trả 95L      │
└─────────────────────────────────────────────┘
┌─ Tổng thưởng phải trả ─────────────────────┐
│  Cần trả 655L   Đã trả 80L   Còn trả 575L   │
└─────────────────────────────────────────────┘
```

Màu: dot vàng = `var(--primary)` (hổ phách — chính là màu bia), dot đen = `var(--text-muted)`; bỏ `#FFA000`/`#424242`/`#7c3aed` hardcode.

**Các section còn lại (Tổng quan / Sản phẩm / Khách hàng / Nhập hàng / Giao hàng):** giữ nguyên nội dung & endpoint, chỉ chuyển vào tab. Bỏ cơ chế gập/đóng (`toggleSection`) vì tab đã thay vai trò điều hướng → giảm 1 lớp tương tác.

**Giữ nguyên:** `loadData()`, `renderKPI`, `renderChart`, `renderTopProducts`, `renderTopCustomers`, `renderPurchases`, `renderDeliveries`, `renderBonusReport`, `renderBonusDetail`, `renderBonusCustomerList` — chỉ đổi nơi render ra (container) và bổ sung bộ chọn tháng.

**API:** thêm `/report/bonus-months` (GET) → danh sách tháng có dữ liệu thưởng, để bộ chọn tháng không rỗng. Fallback: nếu API lỗi → dựng từ 12 tháng gần nhất.

### 5.3 Trang Bán hàng (giữ bố cục 1 cột)

Theo yêu cầu "giữ bố cục 1 cột": **không đổi bố cục**. Chỉ làm 1 việc: chuyển "Sửa đơn" sang modal. Thêm polish nhẹ:
- Nút "Sửa" trong lịch sử đơn giữ nguyên vị trí, chỉ đổi hành vi → mở modal.
- Bỏ thanh `.sale-edit-aux` (không còn dùng).

---

## 6. Hướng thị giác (design direction)

**Sản phẩm:** POS cho kho bia ở Tây Ninh — người bán bán nhanh, người quản lý đọc số tiền phải trả.

**Tính cách:** gọn, chính xác, hơi ấm (kho bia giữa trưa, giấy giao nhận, nhôm xướt).

**Thế giới:** kho bia & thùng nhôm giữa trưa ở Tây Ninh → nền trung tính ấm, accent hổ phách bia (đã có sẵn trong `tokens.css`).

**Khoảnh khắc giàu màu:** duy nhất — **biểu đồ doanh thu** (đường mảnh trên lưới mờ, 1 series accent + 1 series xanh trầm) và **thẻ "Còn phải trả"** trong tab thưởng (số lớn màu hổ phách/đỏ theo ngữ nghĩa).

**Chi tiết chữ ký:** số liệu thưởng luôn dùng `tabular-nums` + đơn vị "L" viết sau số — như cách ghi tay trên phiếu giao nhận.

**Quy tắc áp dụng:**
- Bỏ màu hardcode `#FFA000`, `#424242`, `#7c3aed` → dùng token.
- Không gradient, không glow, không emoji.
- Icon: sprite hiện có (`#i-gift`, `#i-clipboard`, `#i-box`, `#i-user`, `#i-target`, `#i-sparkle`, `#i-dot-yellow`, `#i-dot-black`, `#i-edit`, `#i-close`, `#i-chevron`).
- Số: `font-variant-numeric: tabular-nums` xuyên suốt.
- Chữ: `Be Vietnam Pro` (đã có), cỡ từ scale trong `tokens.css`, weight 400/600.

---

## 7. Quyết định của tôi (đã tự chốt — cần anh xác nhận khi đọc)

| # | Quyết định | Lý do |
|---|---|---|
| D1 | Modal sửa đơn nằm trong `views/sales.html`, không nhân bản cho Driver | Driver không có nút Sửa; `sales.js` dùng chung → `openEditSale` phải no-op nếu thiếu modal |
| D2 | Modal có sẵn state riêng `_editModalState`, không đụng `saleState` | Tránh "bán nhầm thành đơn mới" — rủi ro lớn nhất của flow cũ |
| D3 | Bỏ cơ chế gập/đóng section, thay bằng tab | Tab đã điều hướng; gập/đóng thành lớp tương tác thừa |
| D4 | Tab "Trả thưởng" dùng bộ chọn tháng **riêng**, mặc định = tháng trước | Đúng nghiệp vụ (thưởng tháng M trả trong tháng M+1) và tách khỏi filter ngày |
| D5 | Vẽ chart bằng Chart.js sẵn có, không đổi thư viện | Tránh rủi ro thêm dependency; chỉ chỉnh style (bỏ fill gradient, grid mờ hơn) |
| D6 | Không đụng `routes/reportData.js` logic thưởng | Đã verify production; chỉ thêm endpoint `/report/bonus-months` (read-only) |
| D7 | Giữ `cancelEdit()`/`updateSale()` trong `sales.js` | `views/driver/sale.html` vẫn tham chiếu `cancelEdit()` trong HTML |
| D8 | Modal khoá (disable Lưu) khi đơn đã gắn thưởng | Server chặn 400 `MONTHLY_BONUS_PROTECTED`; chặn sớm ở UI + hiện banner |

---

## 8. Còn lại cho người triển khai

- Tên class CSS mới: `.report-tabs`, `.report-tab`, `.bonus-figure-grid`, `.bonus-figure`, `.bonus-figure-value`, `.sale-edit-modal`, `.sale-edit-item-row`, `.sale-edit-alert`.
- Xác định chính xác 3 số "Cần trả / Đã trả / Còn phải trả" lấy từ `data.needToPay/alreadyPaid/remaining` và `data.newShopNeedToPay/...` — **không** tự tính lại (server đã tính sẵn, có xử lý loại trừ chéo).
- API `/report/bonus-months`: trả `[{month, year, needToPay, customerCount}]` cho 12 tháng gần nhất, sắp xếp mới nhất trước.
- Test cần viết: `tests/sale-edit-modal.test.js` (unit test cho `sales.js`? file này là client-side → test bằng cách assert chuỗi HTML/JS có mặt trong `views/sales.html` + `public/js/sales.js`, theo pattern `tests/sw_update_enforcement.test.js`), và `tests/report-tabs.test.js` (assert cấu trúc tab + endpoint `/report/bonus-months` tồn tại).

---

## 9. Rủi ro

| Rủi ro | Giảm thiểu |
|---|---|
| `sales.js` dùng chung với Driver Portal → modal sửa vỡ driver | Guard `if (!modal) return;` trong `openEditSale`; chạy test driver hiện có (`tests/driver-portal.test.js`) |
| Đổi cấu trúc report làm hỏng SW cache | Thêm `/report/` vào Network-First (đã làm ở commit `7e2f043`) + thêm `/report/bonus-months` vào cùng rule |
| Chart.js bị đụng khi render trong tab ẩn (canvas 0 width) | Render chart khi tab "Tổng quan" active; `chart.resize()` khi chuyển tab |
| Mất dữ liệu khi sửa đơn (đổi nhầm khách hàng) | Modal hiện tên khách + tổng cũ ở header để so sánh; nút Lưu disabled nếu tổng = 0 |
| `MONTHLY_BONUS_PROTECTED` xảy ra sau khi mở modal | Server trả lỗi → hiện trong modal (không chỉ toast) để người dùng hiểu |
