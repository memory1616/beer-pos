# PHASE6_CUSTOMER_REPORT_PAYMENT_PURCHASE_PROMPT — Customer, Report, Payment

## Nhiệm vụ

Áp component DS2 cho `views/customers.html`, `views/customer-detail.html`, `views/report.html`, `views/analytics.html`, `views/expenses.html`, `views/sales-staff.html`, `views/promo-settings.html`, và các luồng payment/purchase liên quan.

## File thực tế

- `public/css/glass-system.css`: G1/G2 cho chrome, hero, KPI và chart shell; G3 cho bảng khách, báo cáo, form lương/chi phí.
- `views/customers.html`, `views/customer-detail.html`, `views/report.html`, `views/analytics.html`, `views/expenses.html`, `views/sales-staff.html`, `views/promo-settings.html`, `views/purchases.html`: class-only/selector-safe.
- `tests/wave4_glass.test.js`, `tests/wave6_glass.test.js`, `tests/theme_contrast.test.js`, `tests/visual/wave6-glass.visual.js`: giữ hash contract và contrast.
- Không đụa `public/js/customers.js`, `public/js/debts.js`, script tính lương/hoa hồng/promo/payment.

## Rào chắn

- Không lộ tên khách, SĐT, công nợ thật trong ảnh; route intercept trả mock rỗng nếu cần.
- Không đổi `/report/data` contract, logic lương/hoa hồng, promo calculation, payment gateway.
- Form lương và bảng báo cáo dùng G3 để dễ đọc; status kèm chữ/class `.ds-status`, không chỉ màu.

## Verify

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/wave4_glass.test.js tests/wave6_glass.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false
npm run lint:ui
npx playwright test tests/visual/wave6-glass.visual.js --config=playwright.reuse.config.js
```

## Done

Màn khách/báo cáo/lương có class DS2; ảnh audit mock data; test xanh; commit riêng.
