# PHASE8_FIX_BLANK_DELIVERY_1920_PROMPT — Sửa ảnh delivery 1920 dark trống

## Vấn đề

Trong 144 ảnh DS2, `audit/ui-ux/screenshots/design-system-2.0/delivery-1920-dark.png` là khung hình đơn sắc (`std = 0`), không phản ánh giao diện. Các ảnh delivery khác ổn. Nguyên nhân nghi ngờ: lúc chụp, `setViewportSize` + `goto` + đổi theme + `waitForTimeout(120)` chưa đợi layout/JS render ổn định ở bề rộng lớn.

## Phạm vi

- Chỉ sửa `tests/visual/ds2-responsive.visual.js`: chờ condition thực tế thay vì `waitForTimeout(120)`; nếu page vẫn blank, reload một lần trước screenshot.
- Không đổi view/CSS/JS production; không dùng dữ liệu khách thật.

## TDD

1. Thêm assertion trong visual test: ảnh chụp phải có nội dung (dùng nội dung DOM, ví dụ `document.body.innerText.trim().length > 0` và `document.body.children.length > 0`) trước screenshot.
2. Chạy test để xác nhận có thể phát hiện/blanks hoặc ít nhất pass sau khi chờ đúng điều kiện.
3. Chạy lại full visual suite, kiểm tra 144 ảnh không còn file flat.

## Done

Không còn ảnh đơn sắc trong `design-system-2.0/`; vẫn 144 ảnh, `scrollWidth <= clientWidth + 1`; ghi rõ trong report.
