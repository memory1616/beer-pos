# Thiết kế ngắn: Ổn định sau rà soát workspace 2026-12-22

## Intent
Sau khi đọc `D:\Beer` và `D:\BeerZaloHub`, có bốn nhóm vấn đề: `/api/sync/*` public ghi dữ liệu lõi mà không có phiên đăng nhập, tài liệu vận hành cũ hơn code CP10/CP11, location share có UI “Xem vị trí” nhưng API/contract vẫn hướng gửi Zalo, và CORS/Socket.IO vẫn dùng wildcard. Mục tiêu là giảm rủi ro trước, sau đó đưa code, test và tài liệu về một trạng thái nhất quán trước khi thêm feature mới.

## Goals
- Thu hẹp `/api/sync/*`: không cho phép client offline ghi thẳng tồn kho, vỏ và công nợ qua các hàm `apply*` không có xác thực; chỉ giữ đường sync an toàn cần thiết cho PWA.
- Có một trang trạng thái production duy nhất, đối chiếu CP10/CP11 và ghi rõ nguồn thay thế `CACH_VAN_HANH.md`.
- Chốt location share theo hướng UI hiện tại: “Xem vị trí” mở Google Maps, **không** tự gửi Zalo; xoá API/service/test đã không còn đường gọi.
- Đóng fallback CORS `*` và `Socket.IO origin: '*'` bằng allowlist cấu hình được.

## Non-goals
- Không đổi schema hay migration mới; không đổi API bán hàng, kho, vỏ, công nợ, khuyến mãi, preorder, delivery hay service worker ngoài phần bắt buộc để thu hẹp `/api/sync/*`.
- Không bật Zalo OA, không khôi phục OmniCall/fallback CP11, không deploy, không đọc `.env`/secret.
- Không thêm framework, không đổi design token, không dùng dữ liệu khách thật trong ảnh audit.

## Anti-goals
- Để API `location_share` tồn tại trong khi UI không gọi và BeerZaloHub không chấp nhận event type đó.
- Viết tài liệu mới mâu thuẫn với `docs/ops/CACH_VAN_HANH.md` mà không ghi ngày/thứ tự ưu tiên nguồn.

## Constraints
- Stack thật: Express, HTML trong `views/`, CSS/JS thuần trong `public/`, SQLite, Socket.IO.
- `localhost` là chế độ admin; endpoint quản trị đi qua `middleware/api-gate.js`.
- Nếu có thay đổi UI, chạy `npm run lint:ui`; nút/ô nhập tối thiểu 44px, `:focus-visible`, dùng token/class có sẵn.

## Approaches considered
1. **Siết sync + map-only + dọn tài liệu/CORS (chọn).** Trước tiên chặn các nhánh sync public ghi tồn kho/vỏ/công nợ, rồi giữ nút “Xem vị trí” đang có, xoá route/service/test `location_share`, cập nhật spec/plan và đóng wildcard CORS/Socket.IO. Ưu tiên theo mức rủi ro thực tế; nhược điểm là chạm vào đồng bộ offline nên cần test kỹ.
2. **Khôi phục gửi Zalo.** Giữ API và bổ sung `LOCATION_SHARE` vào `BeerZaloHubEventBuilder`, `event-validator`, template và render phía Hub, kèm test hai repo. Đúng với spec 20/12 nhưng lớn hơn và chạm contract chung.
3. **Chỉ sửa tài liệu, giữ nguyên code.** Tốn ít nhất nhưng để lại endpoint chết, test mô tả sai hành vi và kênh sync public tiếp tục ghi dữ liệu lõi.

## Chosen design
- Siết `middleware/api-gate.js` và `routes/api/sync.js`: `/api/sync/*` vẫn là prefix public cho PWA/offline, nhưng các thao tác ghi `product`, `payment` và `keg_transaction` bị từ chối mặc định; luồng bán hàng đi qua `applySaleChange` phải dùng cùng transaction/service với bán hàng online hoặc bị từ chối nếu không đủ dữ liệu kho/công nợ. Thêm test 401/403 cho每条 nhánh bị chặn và test không làm đổi `products.stock`, `customers.keg_balance`, `debt_transactions`.
- Tạo `docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md`: provider hiện tại, cổng PM2, worker, trạng thái connector, backup/restore drill, job `unknown/failed`, và các hạng mục CP10.10 còn mở. Thêm một dòng trỏ tới trang này ở đầu `CACH_VAN_HANH.md`, không xoá nội dung cũ.
- Giữ `views/customer-detail.html` đúng một nút “Xem vị trí”. Xoá `routes/api/customerLocationShare.js`, `src/services/notify/CustomerLocationShareService.js`, `tests/notify/customer-location-share*.test.js`, `tests/customer-location-share-view.test.js` và mount tương ứng trong `routes/api/customers.js`. Cập nhật `JOB_EVENT_TYPES`, spec/plan 2026-12-20 cho đúng hướng map-only.
- Đổi fallback CORS trong `server.js` và origin Socket.IO trong `src/socket/socketServer.js` để chỉ dùng danh sách origin từ cấu hình; khi không có origin hợp lệ thì không phát header thay vì phát `*`.

## Builder freedoms
- Chọn cơ chế từ chối cụ thể (403/422) cho nhánh sync bị chặn, miễn là không ghi DB và có test chặn rõ ràng.
- Chọn tên file tài liệu trạng thái và cách ghi link từ `CACH_VAN_HANH.md` cho phù hợp quy ước repo.
- Chọn cách gỡ mount route an toàn nhất mà không ảnh hưởng `GET /api/customers/:id`.
- Giữ nguyên icon `#i-pin` và class `cd-quick-btn cd-quick-btn-zalo` nếu đã đạt 44px và focus rõ.

## Verification
- `npm run lint:ui`
- `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
- Chạy test nhóm `tests/api-security`, `tests/business`, `tests/debt`, `tests/notify`, `tests/socket-auth*.test.js` và test sync được thêm mới.
- `git diff --check`
- Không chụp ảnh mới nếu không đổi UI; nếu đổi UI, chụp 390/1440, sáng/tối với dữ liệu giả vào `audit/ui-ux/screenshots/`.

## Approval
Thiết kế này là sự lựa chọn của tôi dựa trên bốn báo cáo rà soát và code tại `main @ 6bc7ba4`. Nếu bạn muốn giữ hướng “Gửi vị trí Zalo”, phải đổi sang approach 2 trước khi lập kế hoạch. Chưa triển khai cho tới khi thiết kế được duyệt.
