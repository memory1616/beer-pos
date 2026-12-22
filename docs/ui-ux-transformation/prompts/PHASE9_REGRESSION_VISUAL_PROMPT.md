# PHASE9_REGRESSION_VISUAL_PROMPT — Regression & Visual Evidence

## Nhiệm vụ

Chạy full regression DS2, đối chiếu ảnh trước/sau, cập nhật báo cáo/changelog và commit cuối. Không deploy.

## Lệnh bắt buộc

```powershell
npm run lint:ui
npx jest --config jest.worktree.config.json --runTestsByPath tests/design_system.test.js tests/theme_contrast.test.js tests/glass_system.test.js tests/glass_rollout.test.js tests/glass_components.test.js tests/wave3_glass.test.js tests/wave4_glass.test.js tests/wave5_glass.test.js tests/wave6_glass.test.js tests/wave7_glass.test.js --coverage=false --forceExit --watchman=false
npx playwright test tests/visual --config=playwright.reuse.config.js
git diff --check
```

Full Jest repo dùng config phù hợp; nếu còn lỗi fixture DB/migration đã biết (`delivery_status`, `order_debts`), ghi rõ nguyên nhân/phạm vi, không sửa business logic để ép xanh.

## File thực tế

- `docs/ui-ux-transformation/FINAL_REPORT.md`: cập nhật trạng thái 2.0.0, prompt đã dùng, checkpoint, evidence test/screenshot, công việc còn lại.
- `docs/design-system/CHANGELOG.md`: mục 2.0.0.
- `audit/ui-ux/screenshots/design-system-2.0/`: ảnh mới, đối chiếu baseline `design-system-1.1/`.
- `public/css/glass-system.css`, `tests/*.test.js`, `tests/visual/*.js`: không có hardcode hex/PII.

## Tiêu chí chấp nhận

- Mọi suite UI/glass xanh; lỗi fixture DB được ghi tách biệt, không che giấu.
- Không diff chạm schema/API/auth/calculation/Dexie/SW/payment.
- Ảnh 390/1440 light/dark và 8 viewport phase 8 có mặt.
- Final commit trên `feat/ui-ux-glassmorphism`, worktree sạch, không push/deploy khi chưa phê duyệt.
