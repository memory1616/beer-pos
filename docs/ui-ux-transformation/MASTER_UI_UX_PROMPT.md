# MASTER UI/UX PROMPT — Beer POS Pro

## Mục tiêu

Dẫn dắt mọi thay đổi giao diện trong hệ sinh thái Beer POS Pro theo hướng Glassmorphism Premium SaaS, đồng nhất, responsive, không phá vỡ nghiệp vụ. Đây là prompt điều phối; các prompt chuyên biệt kế thừa nó.

## Phạm vi file

- Lõi: `public/css/tokens.css`, `public/css/glass-system.css`, `public/css/design-system.css`, `public/css/unified.css`.
- Shell: `public/js/layout.js`, `views/dashboard.html`, `views/sales.html`.
- Màn hình khác: theo prompt riêng. Không sửa `server.js`, routes, migrations, DB, `public/sw.v2.js` khi chỉ làm UI.

## Tiêu chí thiết kế

1. Glassmorphism là ngôn ngữ thị giác chính: frosted surface, translucent border, layered depth, soft shadow, rounded panel, gradient xanh-trắng nhẹ.
2. Cường độ thích ứng: G1 chrome, G2 KPI/card, G3 dữ liệu/POS/form. Không đánh đổi readability lấy hiệu ứng.
3. Giữ Be Vietnam Pro, token gốc, màu navy làm nút chính, vàng làm điểm nhấn.
4. Số tiền/lít/vỏ/công nợ dùng `tabular-nums`; trạng thái có chữ/class.
5. Mobile ≤500, tablet 720, desktop 1120; nút và input ≥44px; focus `:focus-visible`.

## Yêu cầu kỹ thuật

- HTML/CSS/JS thuần; không React, không Tailwind CDN, không framework mới.
- CSS mới chỉ dùng token `var(--…)`; không hex mới trong view/JS/CSS màn hình.
- `glass-system.css` nạp sau `design-system.css`. Server tự gắn content-hash; không tắt service worker.
- Giữ nguyên id, `onclick`, `fetch`, `data-*` mà JS cũ đọc. Không đổi thứ tự nạp script của POS.
- Không đụng schema, migration, API contract, auth, tính tiền, công nợ, tồn kho, vỏ, khuyến mãi, preorder, sync, payment.

## Điều kiện không được vi phạm

- Không dùng dữ liệu khách thật trong ảnh audit.
- Không xoá `{{DELIVERY_DATA}}`.
- Không deploy production khi chưa phê duyệt riêng.
- Không xoá test để suite xanh.
- Không thay glass bằng flat generic/Bootstrap.

## Kiểm thử

1. `npm run lint:ui`.
2. `npx jest --config jest.worktree.config.json --runTestsByPath tests/glass_system.test.js tests/glass_rollout.test.js tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`.
3. `npx playwright test tests/visual/glass.visual.js --config=playwright.reuse.config.js`.
4. Browser 390px + 1440px, sáng + tối; soát cắt chữ, tràn ngang, chồng nút, số tiền.
5. Chụp ảnh vào `audit/ui-ux/screenshots/glassmorphism/`.

## Nghiệm thu

- Có ít nhất một ảnh 390 và một ảnh 1440 cho màn đổi; có cả sáng/tối nếu màn có theme.
- Không có hex cấm; `git diff --check` sạch.
- Tests token/contrast/glass pass; Playwright pass.
- Không có thay đổi business logic trong diff.

## Điều kiện hoàn thành

Diff chỉ chạm CSS/class/markup hiển thị; commit checkpoint có message rõ; báo cáo ghi lệnh đã chạy và kết quả; phần còn lại được ghi vào roadmap thay vì âm thầm bỏ qua.

## Tham chiếu chéo

- Token & component: `DESIGN_SYSTEM_PROMPT.md`, `DESIGN_SYSTEM.md`.
- Dashboard: `DASHBOARD_PROMPT.md`.
- POS: `POS_INTERFACE_PROMPT.md`.
- Kiểm thử: `REGRESSION_TESTING_PROMPT.md`, `TESTING_STRATEGY.md`.
