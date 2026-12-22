# PHASE7_DELIVERY_DRIVER_PROMPT — Delivery & Driver Portal

## Nhiệm vụ

Chuẩn hóa glass cho `views/delivery.html`, `views/driver/*`, `views/login.html` mà không đụng core driver/sync/shell JS.

## File thực tế

- `views/delivery.html`: giữ nguyên dòng `var data = {{DELIVERY_DATA}};`; chỉ thêm class hiển thị cho wrapper/list/card. G3 cho danh sách giao hàng, G2 cho summary.
- `public/css/glass-system.css`, `public/css/tokens.css`, CSS driver hiện hữu: giữ `.ds-btn--primary` nền vàng cho tài xế làm việc ngoài trời; không đổi thành navy.
- `views/driver/index.html`, `views/driver/login.html`: chỉ thêm class/class wrapper hiển thị; không đổi script điều hướng/auth.
- `public/js/driver/*`: hash-locked bởi `tests/wave5_glass.test.js`; không sửa.
- `tests/wave5_glass.test.js`, `tests/visual/wave5-glass.visual.js`: route intercept driver shell nếu cần tránh redirect; không dùng dữ liệu khách thật.

## Rào chắn

- Không xoá/sửa placeholder `{{DELIVERY_DATA}}`.
- Không đổi auth admin/driver, socket event, sync queue, Dexie/IndexedDB, service worker.
- Không đổi logic đếm ca, thu tiền, đối soát giao hàng.

## Verify

```powershell
npx jest --config jest.worktree.config.json --runTestsByPath tests/wave5_glass.test.js --coverage=false --forceExit --watchman=false
npm run lint:ui
npx playwright test tests/visual/wave5-glass.visual.js --config=playwright.reuse.config.js
```

## Done

Delivery/driver login/portal có glass DS2 phù hợp, nút vàng driver không đổi, placeholder còn nguyên, test xanh, commit riêng.
