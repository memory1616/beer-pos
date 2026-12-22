# PHASE5_POS_INVENTORY_KEG_DEBT_PROMPT — POS, Inventory, Keg, Debt

## Nhiệm vụ

Chuẩn hóa glass cho các màn nghiệp vụ nặng dữ liệu: `views/sales.html`, `views/stock.html`, `views/purchases.html`, `views/kegs.html`, `views/walkin-kegs.html`, `views/debts.html`.

## File thực tế

- `public/css/glass-system.css`: thêm selector an toàn cho wrapper tồn tại. G3 cho POS cart, numpad, bảng tồn kho, bảng vỏ, ledger công nợ; G2 cho summary cards.
- `views/sales.html`, `views/stock.html`, `views/purchases.html`, `views/kegs.html`, `views/walkin-kegs.html`, `views/debts.html`: chỉ thêm/sửa class hiển thị, giữ id/onclick/fetch/data-* và thứ tự script.
- `tests/wave3_glass.test.js`, `tests/wave4_glass.test.js`, `tests/wave6_glass.test.js`, `tests/wave7_glass.test.js`: hash-lock JS nghiệp vụ; không đụng `public/js/customers.js`, `public/js/debts.js`, calc inventory/keg/promotion.

## Rào chắn dừng ngay

- Diff chạm API tính tiền, công nợ, tồn kho, vỏ, khuyến mãi, preorder.
- Diff chạm file JS bị hash-lock.
- Screenshot dùng số công nợ hoặc tên khách thật.

## Verify

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/wave3_glass.test.js tests/wave4_glass.test.js --coverage=false --forceExit --watchman=false
npm run lint:ui
npx playwright test tests/visual/wave3-glass.visual.js tests/visual/wave4-glass.visual.js --config=playwright.reuse.config.js
```

## Done

Màn POS/stock/keg/debt có class DS2 rõ ràng; số tiền dùng `ds-num`/`text-money`; bảng không méo ở 390 và 1440; test xanh.
