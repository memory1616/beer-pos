# PHASE8_THEME_RESPONSIVE_PROMPT — Theme & Responsive

## Nhiệm vụ

Chạy ma trận responsive/theme cho các route tiêu biểu và tự sửa lỗi UI bằng class/token hiện hữu. Nếu phát hiện lỗi, tạo prompt phụ trong `prompts/` rồi lặp IMPLEMENT → TEST → REVIEW.

## Viewport bắt buộc

375, 390, 430, 768, 1024, 1366, 1440, 1920 — mỗi viewport chạy light và dark.

## Route tiêu biểu

dashboard, POS (`/sales`), customers, debts, stock, report, delivery, driver login/portal, design-system demo. Mỗi route dùng dữ liệu giả hoặc intercept; tuyệt đối không dùng tên khách/SĐT/công nợ thật.

## Kiểm tra trực quan

- `scrollWidth <= clientWidth + 1`.
- Bottom nav không đè nội dung; nút/input ≥44px; focus `:focus-visible`.
- Chữ không cắt, bảng không méo, số tiền/lít/vỏ dùng `tabular-nums`.
- G1/G2/G3 đúng ngữ cảnh; glass không làm mờ chữ; dark mode AA.

## File thực tế

`public/css/glass-system.css`, `public/css/tokens.css`, `public/css/design-system.css`, `tests/visual/*.visual.js`, `audit/ui-ux/screenshots/design-system-2.0/`.

## Verify

```powershell
npx playwright test tests/visual --config=playwright.reuse.config.js
npm run lint:ui
```

## Done

Có screenshot đủ 8 viewport × 2 theme cho route tiêu biểu, baseline `design-system-1.1/` giữ nguyên, mọi lỗi được sửa hoặc ghi rõ trong audit/report.
