# Kiểm tra hình

## Ảnh

`audit/ui-ux/screenshots/` với `baseline/`, `after-redesign/`, `desktop/`, `tablet/`, `mobile/`, `visual-regression/`.

Tên file: `{route}-{viewport}-{theme}.png`. Không chụp dữ liệu khách thật. Dùng database tạm hoặc trang `/design-system/index.html` và `/login`.

## Cách xem

1. Chạy server với `DB_PATH` trỏ tới file sqlite tạm, `DISABLE_BACKGROUND_JOBS=1`, cổng riêng, không đụng database vận hành.
2. Mở `/login`, `/design-system/index.html`, rồi các route admin sau khi đăng nhập bằng tài khoản local.
3. So sánh trước/sau bằng mắt. Lệch font và chống răng cưa không tính là lỗi.

Script chụp local: `scripts/capture-ui-screens.js` (cần Chrome cài trên máy và `puppeteer-core`, không nằm trong dependencies). Trên HTTP local, CSP `upgrade-insecure-requests` đẩy `@import` của `tokens.css` sang HTTPS và làm mất token. Script viết lại các request `https://localhost` về `http://`. Production chạy HTTPS nên không bị lỗi này.

Playwright chưa được thêm vào `package.json`.
