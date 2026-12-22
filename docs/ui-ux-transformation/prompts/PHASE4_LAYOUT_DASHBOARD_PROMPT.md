# PHASE4_LAYOUT_DASHBOARD_PROMPT — Layout & Dashboard

## Nhiệm vụ

Áp component DS2 cho shell dùng chung và `views/dashboard.html` bằng selector/wrapper an toàn. Không viết lại màn hình, không đổi JS.

## File thực tế

- `public/js/layout.js`: chỉ style header/sidebar/bottom nav bằng class hiện hữu nếu có thể; không đổi logic render DOM. Nếu thay đổi markup, giữ nguyên id/data attribute mà JS khác đọc.
- `views/dashboard.html`, `public/css/glass-system.css`, `public/css/design-system.css`: G1 cho header/sidebar/nav, G2 cho KPI/chart summary, G3 cho bảng dữ liệu.
- `tests/dashboard_glass.test.js`, `tests/glass_rollout.test.js`, `tests/visual/glass.visual.js`: mở rộng assertion class/load order nếu cần.

## Rào chắn

- Không đổi API `/report/data`, không đổi logic tính doanh revenue/sản lượng/đơn/công nợ.
- Giữ shell 500/720/1120; vùng cuộn không bị bottom nav đè.
- Không hardcode số tiền thật trong demo/screenshot; dùng mock empty/minimal.

## Verify

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/dashboard_glass.test.js tests/glass_rollout.test.js --coverage=false --forceExit --watchman=false
npm run lint:ui
npx playwright test tests/visual/glass.visual.js --config=playwright.reuse.config.js
```

## Done

Dashboard 390/1440 light/dark có ảnh mới, không overflow ngang, KPI tabular-nums, focus rõ, test xanh, commit checkpoint riêng.
