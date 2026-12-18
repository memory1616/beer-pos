# Design: Đồng bộ favicon toàn ứng dụng

## Intent

Tất cả trang web Beer POS — admin, giao hàng, Driver Portal, landing, và các HTML do server sinh — phải khai báo cùng một favicon nguồn: `/icons/icon-192.png`. Việc này giúp tab trình duyệt, manifest PWA và service worker cùng nhận diện một bộ icon, tránh ba đường dẫn đang tồn tại hiện nay.

## Goals

- Mọi thẻ `rel="icon"` trong HTML/view/template dùng chung `/icons/icon-192.png`.
- Thêm regression test phát hiện bất kỳ đường dẫn favicon cũ hoặc mới nào lệch chuẩn.
- Giữ nguyên `apple-touch-icon`, manifest, service worker và logic ứng dụng.
- Không deploy, không đổi nội dung ảnh, không đụng dữ liệu khách thật.

## Non-goals

- Không thiết kế lại logo hay tạo file favicon mới.
- Không đổi icon từng kích thước trong manifest PWA.
- Không đổi code API, schema, auth hay đồng bộoffline.

## Constraints

- Stack thuần Express + HTML trong `views/`, CSS/JS trong `public/`; không thêm framework.
- `/favicon.ico` do Express phục vụ vẫn dùng chung một nguồn favicon.
- Một số HTML nằm trong template string ở `routes/` và `middleware/`, không chỉ trong `views/`.
- Các file PNG hiện tại khác SHA-256; design này chuẩn hóa đường dẫn, không cam kết các file resize cùng thiết kế.

## Approaches

1. **Chuẩn về `/icons/icon-192.png` (được chọn)** — manifest và service worker đã dùng thư mục `/icons`; ít thay đổi nhất về mặt kiến trúc asset. Cần cập nhật mọi thẻ `rel="icon"` và route `/favicon.ico`.
2. Chuẩn về `/icon-192.png` — nhiều view đang dùng, nhưng tách khỏi bộ icon PWA trong manifest. Không chọn.
3. Chuẩn về `/icons/favicon-32.png` — đúng kích thước favicon truyền thống, nhưng là asset 32px và đang dùng ở nhóm giao hàng/driver; không phù hợp làm nguồn duy nhất khi các trang khác dùng 192px. Không chọn.

## Design

- Thay mọi `rel="icon"` thành `href="/icons/icon-192.png"`.
- Giữ `type="image/png"`.
- Route `GET /favicon.ico` đổi `sendFile` từ `public/icon-192.png` sang `public/icons/icon-192.png`.
- Không xóa file icon cũ: service worker và các tham chiếu PWA khác vẫn cần chúng.
- Thêm test quét `views/**/*.html`, HTML trong `routes/*.js`, `middleware/*.js`, `public/landing.html`, và route `/favicon.ico`, đảm bảo chỉ có một href favicon.
- Kiểm tra bằng Jest regression, `npm run lint:ui`, và `git diff --check`.

## Approval

Chờ phê duyệt design ngắn này trước khi lập kế hoạch và sửa code.
