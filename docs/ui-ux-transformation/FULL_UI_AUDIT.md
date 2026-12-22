# FULL UI AUDIT — Beer POS Pro

Ngày: 2026-12-22  
Phạm vi: `D:\Beer`, commit gốc `6bc7ba4`. Không dùng dữ liệu khách thật trong screenshot.

## 1. Kiến trúc xác minh

| Khía cạnh | Kếtluận có bằng chứng |
|---|---|
| Framework | Express 4; **không có template engine**, không React. `server.js`, `routes/pages.js`, `routes/*.js` dùng `res.sendFile()`. |
| Views | 31 file HTML trong `views/` + landing tại `public/landing.html` + demo `public/design-system/index.html`. |
| CSS | `tokens.css` → `unified.css` → `design-system.css`; `customers.css`, `driver*.css`, `bottomnav.css`, `login.css` cho từng màn. `unified.css` ~6.589 dòng. |
| JS | IIFE và biến global (`window.store`, `saleState`, `window.db`, Dexie). Bán hàng tách 8 module `sales-*.js` nhưng phụ thuộc thứ tự nạp. |
| Routing | HTML route trong `routes/pages.js` và mount trực tiếp ở `server.js:225-260`; API tập trung ở `routes/api/index.js` có allowlist + apiGuard. |
| App mode | Theo Host: admin / public / driver (`src/utils/appMode.js`). |
| State | Global + localStorage + Dexie; không có store framework. |
| API | `fetch` trực tiếp; Driver có wrapper `public/js/driver/core.js`. |
| Realtime | Socket.IO events đơn hàng, tồn kho, vỏ, khách, chi phí, báo cáo, phiên. |
| Offline/PWA | `public/sw.v2.js`, `sync_queue` IndexedDB, Background Sync; `{{DELIVERY_DATA}}` vẫn là placeholder server-inject. |
| Lint/test | `npm run lint:ui`, Jest ~170 file, Playwright `tests/visual/app.visual.js`. Không có build. |

## 2. Bản đồ màn hình

### Quản trị
- Dashboard: `views/dashboard.html`
- POS: `views/sales.html`
- Sản phẩm/kho: `views/stock.html`, `views/purchases.html`, `views/devices.html`
- Vỏ: `views/kegs.html`, `views/walkin-kegs.html`
- Khách/công nợ: `views/customers.html`, `views/customer-detail.html`, `views/debts.html`
- Giao hàng: `views/delivery.html`, `views/delivery-recon.html`, `views/regions.html`
- Báo cáo: `views/report.html`, `views/analytics.html`
- Nhân sự: `views/sales-staff.html`, `views/sessions.html`
- Khuyến mãi/đơn trước/QR: `views/promo-settings.html`, `views/preorders.html`, `views/qr-settings.html`
- Thông báo/hệ thống: `views/report-notify.html`, `views/push-notify.html`, `views/audit-log.html`, `views/expenses.html`

### Cổng tài xế
- `views/driver/index.html`, `sale.html`, `delivery.html`, `customers.html`, `receipt.html`, `login.html`

### Công khai
- `public/landing.html`, `views/install.html`, `views/login.html`

## 3. Mức độ rủi ro khi đổi UI

| Mức | Khu vực | Lý do |
|---|---|---|
| Rất cao | `views/customer-detail.html`, `views/debts.html` + `debts.js`, `views/sales.html` + `sales-*.js`, `views/driver/*`, `views/delivery.html` | Chốt nợ, bút toán, vỏ, khuyến mãi, offline/sync, auth driver, placeholder dữ liệu |
| Cao | `views/dashboard.html`, `views/report.html`, `views/analytics.html`, `views/sales-staff.html` | Truy vấn doanh nghiệp, lương, filter ngày 19:00; nhiều inline handler |
| Trung bình | `views/stock.html`, `views/purchases.html`, `views/kegs.html`, `views/promo-settings.html` | Có API ghi nhưng ít luồng liên module hơn |
| Thấp | Demo design system, landing, install | Không chạm logic lõi; phù hợp làm nơi thử nghiệm glass đầu tiên |

## 4. Vấn đề cụ thể đã xác minh

### Ưu tiên cao
1. `unified.css:702` và các nút success/warning/info/danger dùng chữ trắng trên nền sáng ở dark theme: `2.33–3.43:1`,低于 AA.
2. `bottomnav.css:59` active `#b8860b` = `3.25:1` trên trắng, khác `unified.css:279` dùng `var(--primary)`.
3. `tokens.css` light theme khai báo `--purple`, `--teal` hai lần (`439-442`, `477-480`); bản sau đè bản trước, bản dùng để lại có tương phản kém hơn.
4. `views/driver/delivery.html:413` sinh `ds-status--pending/in_progress/delivered`, nhưng `design-system.css` chỉ có `--ok/--warn/--danger/--info`.
5. `ds-status` chỉ xuất hiện ở 1 view trong 32 view nạp `design-system.css`.

### Trung bình
6. `--card-hover = --bg-hover` làm card hover đổi nền rõ rệt.
7. Hex cũ trong views: `delivery.html:181` `#22c55e`, `#888`; `driver/delivery.html:409` `#0ECB81` (trắng trên `#0ECB81` = 2.13:1).
8. `formatVND` định nghĩa ở ≥5 nơi; hậu tố `'đ'` không thống nhất, có chỗ cộng đôi.
9. `.modal-sheet-v2-close` có 2 định nghĩa (28×28 và 36×36).
10. `--header-height` 52px nhưng comment/skeleton dùng 56px; `--bottomnav-height` 60px nhưng `bottomnav.css` dùng 64px.

### Thấp / phòng ngừa
11. 13 chỗ `outline:none` không kèm `:focus-visible` rõ.
12. Nhiều icon button 20–32px, dưới chuẩn 44px của rule dự án.
13. `font-weight:700/800/900` xuất hiện hàng trăm lần dù design system chỉ cho phép 400/500/600.
14. Utility `.text-xl/2xl/3xl` lệch scale token.
15. Biến `--bp-*` không được dùng; breakpoint hardcode rải rác.
16. `views/delivery.html` nạp `bottomnav.css` nhưng không có `.bottomnav`.

## 5. Điểm đã đạt

- `npm run lint:ui` sạch; `design_system.test.js` + `theme_contrast.test.js` 17/17 pass tại baseline.
- `audit/ui-ux/jest-full-run.log`: 167 suite / 2468 test pass (log cũ, chưa chạy lại full trong đợt này).
- 24/24 screenshot cũ có `overflowX=false`, `navOk=true`, `mainWidth=1120` ở 1440.
- axe WCAG A/AA không có violation ở dashboard, sale, stock, debts, report theo `axe-results.json`.
- Thứ tự nạp `design-system.css` sau `unified.css` đúng ở mọi view.

## 6. Dead code / trùng lặp

- `views/sales.html` và `views/driver/sale.html` trùng 396 dòng; cùng dùng 8 module `sales-*.js`.
- `views/stock.html` và `views/purchases.html` hai luồng nhập hàng.
- `/dashboard`, `/analytics`, `/report` cùng đọc bảng `sales` theo ba cách.
- `routes/products.js` là view legacy: nạp `/css/tailwind.css` không tồn tại.
- `sync-orders.js` được nạp hai lần trong `sales.html` ở hai nhánh.
- `formatVND`, `escapeHtml`, `esc`, `showToast`, `closeModal` khai báo nhiều nơi do global scope.
- Báo cáo bổ sung xác nhận `/report/data` khai báo hai lần (`routes/reportData.js:179`, `routes/report.js:16`); phải xác định handler đúng trước khi dọn.
- `/products` và `/analytics` là view gần như mồ côi; `/products` nạp `tailwind.css` không tồn tại.
- Hai hệ công nợ chồng lấn: `routes/api/debts.js`+`DebtService` (mirror `customers.debt`) và `routes/api/debtLedger.js`+`src/services/debt/*` (ledger append-only). Không gộp trong đợt UI.
- Ước tính 191 selector `drv-` trong `driver.css` và 289 selector `ds-` trong `driver-system.css` không còn dùng; khoảng 26 MB asset landing không tham chiếu. Chỉ dọn ở wave riêng có test.

## 7. Kết luận audit

Nền tảng design system đã tốt hơn vẻ bề ngoài: token tập trung, contrast lõi được test, responsive shell đúng. Vấn đề lớn nhất không phải "thiếu component" mà là **cường độ màu/trạng thái không thống nhất, quá nhiều inline style/handler, và rủi ro chạm logic khi sửa trực tiếp các view lớn**. Vì vậy đợt chuyển đổi đầu tiên nên thêm một lớp CSS glass dùng chung, áp dụng lên nơi ít rủi ro trước, rồi mới mở rộng.

## 8. Phát hiện bổ sung từ Audit UI quality evidence

Báo cáo UI quality thứ hai (hoàn tất sau phần trên) bổ sung các mức ưu tiên sau, cần đưa vào wave sửa lỗi nền tảng trước khi mở rộng glass:

- **P0**: alias token (`--accent-green`, `--accent-info`, `--accent-yellow`, `--purple`, `--teal`, `--card-hover`, `--bg-base`) chỉ có ở light theme; một số định nghĩa trùng trong light. Dark theme rơi về giá trị cũ hoặc mất token.
- **P0**: `:focus-visible` dùng `--brand-accent` trong khi token focus là `--focus-ring-color`; nhiều ô nhập bị `outline:none` không có dấu focus thay thế.
- **P0**: chữ trắng trên nền success/warning/danger/info ở dark thấp hơn 4.5:1; cần đổi cặp chữ/nền hoặc đậm nền.
- **P1**: rule trùng trong `unified.css` (`.section-title`, `.toast`, `.app-header`, `.fab`, `.card`, `.modal-sheet-v2`); `.app-header` bản sau dùng hex cứng và z-index thay `var(--z-header)`.
- **P1**: 49 cỡ chữ thực tế, 10–11px xuất hiện 19/34 lần; `font-weight 700–900` hàng trăm lần dù quy chuẩn chỉ 400/500/600.
- **P1**: vùng chạm 32–42px ở nhiều nút; bottom nav 60px vs 64px; border input chỉ ~1.3:1 so với nền, dưới WCAG 1.4.11.
- **P2**: `formatVND` 8 định nghĩa; comment tiếng Trung trong CSS; `login.css` dùng Inter; `--ds-version` 1.1.0 nhưng tài liệu ghi lẫn 1.0/1.1.
- **Bằng chứng cần làm lại**: `axe-results.json` rỗng đáng ngờ; một số ảnh audit trùng hash (driver-delivery/customers 390, desktop/mobile dashboard); cần chạy axe thực tế và chụp lại từng màn theo theme.

Các phát hiện này không làm thay đổi commit wave 1; chúng là danh mục đầu vào cho Wave 2+.
