# TESTING STRATEGY

## Nguyên tắc

- Evidence trước assertion: chạy lệnh, đọc output, mới được nói "pass".
- TDD: test mới phải RED trước khi sửa production code.
- Không xoá test; không đổi expectation để che lỗi.
- Dữ liệu local seed/cục bộ; không dùng khách thật trong ảnh.

## Lớp 1 — Token & design contract

Lệnh (do repo ignore `/.worktrees/`, dùng config riêng trong worktree):

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/design_system.test.js tests/theme_contrast.test.js tests/glass_system.test.js tests/glass_rollout.test.js --coverage=false --forceExit --watchman=false
```

Kiểm tra: version DS, navy/brand, accent, AA, glass tokens, G1/G2/G3, fallback, rollout thứ tự CSS, POS G3, demo fake data.

## Lớp 2 — Regression nghiệp vụ theo wave

Chạy test của màn bị đổi + nhóm liên quan:

- Dashboard: `tests/dashboard-driver-collection-report.test.js`
- POS: test `sales*`, `keg*`, `promotion*`, `preorder*`
- Inventory: test stock/kegs/purchases
- Customer/debt: test customer/debt/notify
- Delivery: test driver/cash/delivery + socket auth
- Report: test report/payslip

Không chạy full 2468-test suite khi chỉ một wave nhỏ; ghi rõ phạm vi đã chạy. Trước final commit, cân nhắc full suite.

## Lớp 3 — Visual/browser

- Server local: `scripts/visual/serve.js` (DB tạm, job nền tắt).
- Playwright glass: `npx playwright test tests/visual/glass.visual.js --config=playwright.reuse.config.js`.
- Khi đổi nhiều màn: `npm run visual` theo cấu hình gốc (không reuse).
- Browser MCP: 390px + 1440px, sáng/tối; inspect computed style khi cần.

## Lớp 4 — Accessibility

- axe core/Playwright khi có state ổn định.
- Tab qua control; focus thấy rõ.
- Đo contrast thực tế của chữ trên glass; không chỉ tin token.
- Target 44px theo rule dự án.

## Bằng chứng lưu trữ

- Ảnh: `audit/ui-ux/screenshots/glassmorphism/`.
- Config tạm: `jest.worktree.config.json`, `playwright.reuse.config.js` (không commit nếu muốn giữ worktree sạch; hiện được giữ để tái chạy).
- Log/test output ghi vào `FINAL_REPORT.md`.

## Điều kiện pass

- Exit code 0 cho mọi lệnh đã chạy.
- Không có console error/404 asset trong visual check.
- `overflowX=false`, font Be Vietnam Pro, radius ≠ 0, nền không trong suốt.
- `git diff --check` sạch.
