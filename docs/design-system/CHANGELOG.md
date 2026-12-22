# Changelog

## 2.0.0 — 2026-12-22

- Design System 2.0 Premium Glassmorphism: bổ sung alias `--ds-version: "2.0.0"`, `--glass-border-strong`, `--glass-highlight-soft`, `--glass-shadow-lifted`, `--glass-bg-page`, `--glass-tint-g3` trong `public/css/tokens.css`. Không đổi màu/font/spacing/token nghiệp vụ 1.1.
- `public/css/glass-system.css` nâng `--glass-version` lên `2.0.0`; giữ G1/G2/G3, fallback `@supports`, reduced transparency/motion; thêm component surface DS2 cho modal/dropdown/drawer/toast/chart shell.
- Cập nhật `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/glass_system.test.js` cho version mới; `npm run lint:ui` và Jest token/contrast/glass làm checkpoint.

## 1.1.0 — 2026-12-16

- Dashboard: vùng cuộn kết thúc phía trên bottom nav và thanh tác vụ. Hiện doanh thu, sản lượng, đơn, công nợ, khách nợ, hàng sắp hết từ API sẵn có. Trống thì có empty state.
- POS: ô tổng tiền nằm trên bottom nav. Desktop tách cột sản phẩm và cột thanh toán.
- Mọi trang admin có bottom nav dùng cùng vùng cuộn. Kho: nút thêm sản phẩm lên header, không đè nút Nhập kho. Vỏ: bốn số một hàng trên desktop. Công nợ: số tabular, tab navy. Báo cáo: bộ lọc và tab xuống dòng.
- Playwright và axe-core trong `tests/visual/`. Database tạm, không dùng dữ liệu khách production, không sửa CSP.
- `--ds-version` là `1.1.0`. Token màu 1.0 giữ nguyên.
- Desktop: rule vùng cuộn 1120px đủ độ ưu tiên, không còn bị rule 500px đè. Kho là lưới 3 cột. Chi phí: chip danh mục xuống dòng. Khuyến mãi: nút lưu navy. Kho, báo cáo và phiếu thu vỏ cho phép phóng to.
- Dashboard: mục doanh thu theo ngày đọc `daily` từ `/report/data`, không thêm API.
- Nút navy chỉ áp cho admin. `body.ds-app` giữ nút vàng.
- Đăng nhập sáng: chữ phụ dùng `--text-secondary`, chân trang không còn opacity 0.6.

## 1.0.0 — 2026-12-16

- Thêm token thương hiệu navy / vàng lên trên palette v9. Không đổi `--accent`, màu chữ, màu promo (đang bị test khoá).
- `public/css/design-system.css`: nút chính navy, số tabular, trạng thái có chấm, shell 720/1120, focus, reduced motion.
- Gỡ `transition` trên selector `*` trong `unified.css`.
- Đổi vệt vàng `#FCD535` sang vàng token `#F2A93B` / `rgba(242, 169, 59, …)`.
- Trang giao hàng admin bỏ nền `#0f0f1a`, dùng token.
- `npm run lint:ui` và `tests/design_system.test.js`.
- Rule Cursor: `design-system.mdc`, `frontend-engineering.mdc`, `visual-quality.mdc`.

Không có breaking change về API hay schema.
### DS2 hoàn tất (2026-12-22)
- Bổ sung 11 prompt DS2 trong `docs/ui-ux-transformation/prompts/`, audit gap trong `DS2_AUDIT.md`, component library trong `glass-system.css` và demo 13 component trong `public/design-system/index.html`.
- Áp component DS2 cho dashboard/POS/inventory/debt/customer/report/delivery/driver bằng class trên wrapper HTML và selector an toàn; không đổi file JS nghiệp vụ. `{{DELIVERY_DATA}}` và nút vàng driver được giữ.
- 144 ảnh responsive/theme trong `audit/ui-ux/screenshots/design-system-2.0/` (9 route × 8 viewport × 2 theme), chụp lại sau review với login visual-local, route đúng và hash ảnh khác nhau; 15 Jest suites/88 tests, lint:ui và 3 Playwright DS2 tests pass; baseline 1.1 giữ nguyên. Không deploy.
- Sửa lỗi review: `--glass-tint-g3` không còn tự tham chiếu; G3 table/form/drawer có nền đặc; assertion computed style và DOM thật thay cho kiểm tra chuỗi CSS đơn thuần.