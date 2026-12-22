# DS2_AUDIT — Current state & gaps

## Phạm vi và baseline

- Worktree: `D:\Beer\.worktrees\ui-ux-glassmorphism`; branch `feat/ui-ux-glassmorphism`; HEAD `4b2dcb5`.
- Git history `8c26a79..4b2dcb5` gồm: nghiên cứu/audit/plans (`3e5d832`, `38fdd61`, `d02bd91`), wave dashboard (`eeca727`), inventory (`fd1bbc3`), customers/debt (`fa0d916`), delivery/driver (`4e210f2`), report/staff (`504f1d6`), settings/notify (`96c9db0`), final report (`4b2dcb5`).
- Layer hiện tại: `public/css/tokens.css` (`--ds-version: "1.1.0"`) → `unified.css`/`driver-system.css` → `design-system.css` → `public/css/glass-system.css` (`--glass-version: "1.0.0"`).
- Ảnh baseline: `audit/ui-ux/screenshots/design-system-1.1/` có 32 file; nhánh glass có 84 ảnh `wave*.png` trong `audit/ui-ux/screenshots/`; visual specs ở `tests/visual/glass.visual.js` và `wave3–wave7-glass.visual.js`.
- Bằng chứng chạy audit: `npx jest --config jest.worktree.config.json --runTestsByPath tests/glass_system.test.js tests/glass_rollout.test.js --coverage=false --forceExit --watchman=false` → 2 suites / 7 tests PASS.

## Bảng route → view → CSS layer → component class → rủi ro nghiệp vụ

| Route | View | CSS layer | Class glass hiện có | Rủi ro nghiệp vụ / ghi chú |
|---|---|---|---|---|
| `/`, `/dashboard` | `views/dashboard.html` | `glass-page`, G1/G2/G3 | `glass-surface`, `glass-surface--soft`, `glass-surface--solid`, `kpi-card` | `/report/data` contract; không đổi số liệu. `layout.js` render header/nav bằng `innerHTML`. |
| `/sales` | `views/sales.html` | glass + POS CSS | G1 page, `glass-surface--solid` | Không đổi `onclick`/`fetch`/thứ tự script/POS calculation; cart/numpad G3. |
| `/stock`, `/purchases`, `/kegs`, `/walkin-kegs` | view cùng tên | glass + CSS màn | G2 summary, G3 table/card | Không đổi tồn kho/vỏ/migration; wave3/4 hash-lock. |
| `/debts` | `views/debts.html` | glass + debt CSS | `glass-page`; wrapper G2/G3 qua `glass-system.css` | `public/js/debts.js` hash-locked; không đổi công nợ, số tabular. |
| `/customers`, `/customer/:id` | `views/customers.html`, `customer-detail.html` | glass + customer CSS | `cust-toolbar`, `cust-row`, `cd-tabs-wrapper`, `cd-tab-content` | `public/js/customers.js` hash-locked; không dùng dữ liệu khách thật trong ảnh. |
| `/report`, `/analytics` | `views/report.html`, `analytics.html` | glass + report CSS | `glass-page`, G1/G2 | `/report/data`, chart; không đổi daily data/calculation. |
| `/expenses`, `/sales-staff`, `/promo-settings` | view cùng tên | glass | `glass-page`; `sales-staff` G2/G3 | Lương/hoa hồng/khuyến mãi hash-locked; form G3. |
| `/delivery`, `/delivery-recon` | `views/delivery.html`, `delivery-recon.html` | glass (delivery) / chưa có glass (recon) | `glass-page`; delivery G3 list | `{{DELIVERY_DATA}}` phải giữ; **không đổi Dexie/IndexedDB, service worker**, socket/sync. `delivery-recon.html` chưa nạp glass. |
| `/driver`, `/driver/ban-hang`, `/driver/giao-hang`, `/driver/khach-hang`, `/driver/receipt`, `/driver/login` | `views/driver/*` | `glass-page` chỉ ở `index.html`, `login.html` | G1 page | `public/js/driver/*` hash-locked; `.ds-btn--primary` vàng; auth DRIVER; 4 trang chưa nạp glass. |
| `/login` | `views/login.html` | không nạp glass | — | Auth ADMIN; không đoán tài khoản production; cân nhắc giữ nguyên nếu risk cao. |
| `/install`, `/regions`, `/preorders`, `/devices`, `/sessions`, `/audit-log`, `/push-notify`, `/qr-settings`, `/report-notify` | view cùng tên | hỗn hợp | phần lớn chỉ `glass-page` hoặc chưa có | Settings hub/notify đã style G1; zones/preorders/regions/install chưa nạp glass. |

## Điểm mạnh hiện có

- Ba cấp G1/G2/G3 đã định nghĩa trong `public/css/glass-system.css` với `@supports` fallback; version `1.0.0`.
- Dashboard, POS, inventory, kegs, report, delivery, driver login/portal đã có ảnh 390/1440 light/dark trong wave2–7.
- Hash-lock tests (`tests/wave3–7_glass.test.js`) đang bảo vệ JS nghiệp vụ; `tests/design_system.test.js`, `tests/theme_contrast.test.js` khoá token 1.1 và AA.
- `glass-system.css` luôn nạp sau `design-system.css` ở các view đã rollout; `glass_rollout.test.js` kiểm tra điều này.

## Gaps DS2 theo ưu tiên

### P0 —可读性/rủi ro nghiệp vụ

1. **Chưa có component library tên gọi DS2**: `.glass-card`, `.glass-kpi-card`, `.glass-sidebar`, `.glass-nav`, `.glass-modal`, `.glass-dropdown`, `.glass-table`, `.glass-form`, `.glass-tabs`, `.glass-chart`, `.glass-status`, `.glass-toast`, `.glass-drawer` chưa tồn tại trong `public/css/glass-system.css`; demo `public/design-system/index.html` mới chỉ có "Glass surfaces". Hệ quả: selector wave-specific trùng lặp, dễ drift. Xử lý Phase 3.
2. **Một số route chưa nạp glass layer**: `views/delivery-recon.html`, `views/login.html`, `views/install.html`, `views/preorders.html`, `views/regions.html`, và `views/driver/{sale,delivery,customers,receipt}.html`. Cần quyết định route nào thuộc scope DS2; không tự động đổi auth/login nếu rủi ro. Xử lý Phase 4–7.
3. **Responsive mới chỉ 390/1440**: plan DS2 yêu cầu 375, 390, 430, 768, 1024, 1366, 1440, 1920 × light/dark; hiện chưa có spec/screenshot cho 6 viewport còn lại. Xử lý Phase 8.

### P1 — consistency component

4. **Version và token chưa 2.0**: `tokens.css` vẫn `"1.1.0"`; `glass-system.css` vẫn `"1.0.0"`; thiếu alias `--glass-border-strong`, `--glass-highlight-soft`, `--glass-shadow-lifted`, `--glass-bg-page`, `--glass-tint-g3`. Xử lý Phase 2.
5. **Modal/dropdown/drawer/toast/chart shell chưa có rule glass riêng**: chỉ dùng class chung, dễ áp G1/Sai ngữ cảnh cho dữ liệu. Cần G1 modal/drawer chrome, G3 drawer form, G2 chart summary. Xử lý Phase 2–3.
6. **Layout shell qua `layout.js` chưa tách class component**: header/sidebar/bottom nav được tạo bằng `innerHTML`, hiện chủ yếu style qua CSS selector cũ; cần map sang `.glass-nav`/`.glass-sidebar` nhưng không đổi logic. Xử lý Phase 4.
7. **Dashboard/POS chưa có state-focused audit**: hover/focus/disabled chưa được kiểm tra có hệ thống trong visual spec; plan yêu cầu rõ.

### P2 — polish

8. **Blur quá mức tiềm ẩn**: G1 `blur(16px)` dùng cho toolbar khách; nếu backdrop có dữ liệu động phía sau có thể giảm readability. Cần rà khi thêm tokens 2.0, đảm bảo G3 cho dữ liệu.
9. **Screenshot naming**: ảnh wave nằm rải trong `audit/ui-ux/screenshots/` thay vì folder `design-system-2.0/`; cần tạo folder mới, giữ baseline 1.1 nguyên vẹn.
10. **Full Jest repo có lỗi fixture DB đã biết**: từ báo cáo wave trước (`delivery_status`, `order_debts` thiếu trong fixture); không sửa schema/migration, chỉ ghi rõ Phase 9.

## Ruling cho các phase sau

- Ruling: giữ `views/login.html`, `views/install.html`, `views/driver/*` non-core ở mức tối thiểu (chỉ nạp layer nếu cần) — auth/install là rủi ro cao hơn lợi ích glass; cost nếu sai: một vài màn ít dùng vẫn flat so với phần còn lại.
- Ruling: ưu tiên đổi CSS selector trong `glass-system.css` trước, mới sửa markup; cost nếu sai: selector đôi khi không đủ specificity, phải thêm class wrapper an toàn.
- Ruling: không chạm `public/js/driver/*`, `public/js/customers.js`, `public/js/debts.js`; hash test đỏ là tín hiệu dừng, không phải tín hiệu update hash.
