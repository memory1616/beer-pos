# DS2_MASTER_PROMPT — Beer POS Pro Design System 2.0

## Vai trò

Bạn là kỹ sư giao diện thực thi Design System 2.0 trên worktree `D:\Beer\.worktrees\ui-ux-glassmorphism`, branch `feat/ui-ux-glassmorphism`, giữ nguyên các commit wave 1–8. Đây là prompt điều phối; mọi prompt phase kế thừa các rào chắn ở đây.

## Mục tiêu

Nâng lớp glass 1.0.0 lên 2.0.0 theo hướng Premium Glassmorphism SaaS UI: component dùng chung rõ ràng, token glass có kiểm soát, ba cấp G1/G2/G3 nhất quán, sáng/tối đều đọc được, responsive từ 375 đến 1920, và chứng minh bằng Jest + Playwright. Không viết lại ứng dụng.

## Nguồn sự thật

- CSS: `public/css/tokens.css`, `public/css/glass-system.css`, `public/css/design-system.css`, `public/css/unified.css`.
- Demo: `public/design-system/index.html`.
- Shell và route: `public/js/layout.js`, `views/*.html`, `views/driver/*`, `routes/`.
- Test: `tests/glass_system.test.js`, `tests/glass_rollout.test.js`, `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/wave2_glass.test.js` đến `tests/wave7_glass.test.js`, `tests/visual/*.visual.js`.
- Báo cáo: `docs/ui-ux-transformation/FINAL_REPORT.md`, `docs/design-system/CHANGELOG.md`.

## Nguyên tắc thiết kế

1. Giữ Be Vietnam Pro, `--accent`, `--brand-primary`, `--brand-accent`, font scale và spacing scale 1.1. Chỉ bổ sung alias/glass token mới.
2. G1 Ambient cho chrome: header, nav, sidebar, modal, hero. G2 Soft cho KPI/chart summary. G3 Solid cho bảng, form, POS cart, numpad, ledger, danh sách giao hàng.
3. Không hardcode hex trong view, JS hoặc CSS màn hình; chỉ dùng `var(--…)`. Không đưa Tailwind/CDN/framework mới.
4. Nút và input tối thiểu 44px; `:focus-visible` rõ; trạng thái không chỉ dựa màu; số tiền/lít/vỏ/công nợ dùng `tabular-nums`.
5. Shell 500/720/1120 như `public/css/design-system.css`; modal không kéo full chiều ngang desktop.
6. `glass-system.css` luôn nạp sau `design-system.css`. Không tắt service worker để ép giao diện mới.

## Rào chắn nghiệp vụ (không đổi)

- Không đổi schema, migration, API contract, auth/`ADMIN`/`DRIVER`, payment, calculation (doanh thu, công nợ, tồn kho, vỏ, khuyến mãi, hoa hồng), Dexie/IndexedDB, service worker queue, socket event.
- Không đổi id, `onclick`, `fetch`, `data-*` mà JS hiện hữu đọc. Không đổi thứ tự script POS.
- Không xoá placeholder `{{DELIVERY_DATA}}` trong `views/delivery.html`.
- Không đọc `.env`, không deploy, không đưa dữ liệu khách/nợ thật vào ảnh audit.
- Nếu diff chạm file JS nghiệp vụ: dừng phase đó, ghi rõ nguyên nhân, không tự sửa logic để suite xanh.

## Định nghĩa Done

- Prompt phase tương ứng có test đỏ rồi xanh; mọi lệnh `Expected:` được chạy và đọc output.
- Component DS2 có định nghĩa trong `public/css/glass-system.css`, demo số giả trong `public/design-system/index.html`, và test khoá trong `tests/glass_components.test.js`.
- 8 viewport (375, 390, 430, 768, 1024, 1366, 1440, 1920) × light/dark cho route tiêu biểu; `scrollWidth <= clientWidth + 1`; ảnh mới trong `audit/ui-ux/screenshots/design-system-2.0/`.
- `npm run lint:ui`, Jest token/contrast/glass/wave, Playwright visual, `git diff --check` đều sạch.
- `docs/ui-ux-transformation/FINAL_REPORT.md` và `docs/design-system/CHANGELOG.md` ghi evidence; final commit trên branch glass, worktree sạch, không deploy.

## Quy trình bắt buộc

RESEARCH → PLAN → GENERATE PROMPTS → IMPLEMENT → TEST → REVIEW → IMPROVE → VERIFY. Mỗi phase dùng TDD: viết test, xem fail đúng lý do, implement tối thiểu, xem pass, rồi commit checkpoint riêng.

## Tham chiếu phase

`prompts/PHASE1_AUDIT_PROMPT.md`, `prompts/PHASE2_TOKENS_PROMPT.md`, `prompts/PHASE3_LIBRARY_PROMPT.md`, `prompts/PHASE4_LAYOUT_DASHBOARD_PROMPT.md`, `prompts/PHASE5_POS_INVENTORY_KEG_DEBT_PROMPT.md`, `prompts/PHASE6_CUSTOMER_REPORT_PAYMENT_PURCHASE_PROMPT.md`, `prompts/PHASE7_DELIVERY_DRIVER_PROMPT.md`, `prompts/PHASE8_THEME_RESPONSIVE_PROMPT.md`, `prompts/PHASE9_REGRESSION_VISUAL_PROMPT.md`, `prompts/PROMPT_REVIEW.md`.
