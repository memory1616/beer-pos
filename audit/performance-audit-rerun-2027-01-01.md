# Audit toàn hệ thống (chạy lại) — 2027-01-01 ~18:00 ICT

> Phạm vi: production 3 domain (landing, admin, driver), origin qua SSH, Nginx, PM2, SQLite, Service Worker, frontend admin/driver.
> Phương pháp: đo curl thực tế (qua Cloudflare + origin resolve 127.0.0.1), đọc code đối chiếu, `npm run lint:ui`.
> Nguyên tắc: audit này chỉ đọc/đo, không sửa code, không đọc `.env`, không in dữ liệu khách thật.

## 0. Kết luận nhanh

| Lớp | Trạng thái | Ghi chú chính |
|---|---|---|
| Origin Express + SQLite | Rất nhanh | TTFB origin 11–18 ms; `/health` 6 ms |
| Cloudflare → client | Chấp nhận được | TTFB 250–560 ms (phần lớn là mạng/edge) |
| Cache tĩnh immutable | Đã đúng sau vòng 2 | `?v=<hash>` → 200 + `max-age=31536000, immutable` |
| Asset không hash / hash cũ | Vẫn 302 | Mọi `?v=` không khớp hash thật đều bị 302 sang hash mới |
| Frontend admin/driver | Còn nặng | 5–10 script sync/trang, CSS 260–730 KB thô/trang, link `unified.css` trùng 2 lần ở nhiều view |
| Bảo mật endpoint dữ liệu trang | **P0/P1 cần xử lý** | Nhiều `/data` trả 200 khi chưa đăng nhập (xem mục 2) |
| PM2 / tiến trình | Ổn định | 94,9 MB RAM, CPU 0%, load 0,09–0,12; restart 107 lần chủ yếu do deploy |
| Backup / cron / cert | Tốt | Backup local mới nhất 2026-12-31 23:00; watchdog 5 phút; cert hết hạn 2027-04-01 |

Thứ tự ưu tiên đề xuất:

1. **P0/P1 — Chặn truy cập ẩn danh vào các endpoint `/data` nghiệp vụ** (mục 2).
2. **P1 — Mở rộng `ASSET_VERSIONS` cho 8 view còn dùng `window.APP_VERSION`** + sửa driver/sale tuần tự (mục 3).
3. **P1 — Gỡ link CSS trùng (`unified.css` ×2) và giảm script sync/head ở dashboard, debts, report, driver** (mục 4).
4. **P2 — Dọn Nginx `listen … http2` deprecated + header SW trùng ở admin** (mục 5).

---

## 1. Số đo production (đã kiểm chứng)

### 1.1 Qua Cloudflare (curl, không cookie)

| URL | Mã | TTFB | Tổng | Kích thước |
|---|---|---|---|---|
| `biatuoitayninh.com/` | 200 | 465–480 ms | 555–569 ms | 102.997 B |
| `admin…/login` | 200 | 285–299 ms | 291–306 ms | 30.277 B |
| `admin…/` (dashboard) | 200 | 295–443 ms | 360–524 ms | 116.757 B |
| `admin…/sale` | 200 | 300–306 ms | 349–363 ms | 58.246 B |
| `admin…/debts` | 200 | 277–294 ms | 328–333 ms | 62.522 B |
| `admin…/report` | 200 | 299–476 ms | 367–569 ms | 98.299 B |
| `admin…/customers` | 200 | 291–297 ms | 340–354 ms | 53.899 B |
| `giaohang…/login` | 200 | 426–515 ms | 431–559 ms | 30.264 B |
| `giaohang…/driver` | 200 | 258–473 ms | 264–479 ms | 27.694 B |
| `giaohang…/driver/ban-hang` | 200 | 373–535 ms | 386–547 ms | 59.073 B |
| `giaohang…/driver/giao-hang` | 200 | 462–465 ms | 524–525 ms | 92.192 B |

### 1.2 Origin trực tiếp (resolve 127.0.0.1 qua SSH)

| URL | Mã | TTFB | Tổng |
|---|---|---|---|
| `admin…/sale` | 200 | 18 ms | 19 ms |
| `admin…/` | 200 | 15 ms | 15 ms |
| `admin…/debts` | 200 | 13 ms | 13 ms |
| `admin…/report` | 200 | 15 ms | 15 ms |
| `giaohang…/driver/ban-hang` | 200 | 11 ms | 11 ms |
| `admin…/sale/data` (không cookie) | 200 | 16 ms | 16 ms — xem mục 2 |
| `/health` (localhost:3000) | 200 | — | 6 ms |

Kết luận: server/DB không phải nút cổ chai. Phần chậm người dùng cảm nhận nằm ở mạng Cloudflare (~250–550 ms TTFB) và ở client (số round-trip asset + script sync), không phải query.

### 1.3 Header cache đã xác minh

- `/css/unified.css?v=907c3e4fae` → `200`, `Cache-Control: public, max-age=31536000, immutable` ✅
- `/js/sales.js?v=577375724e` → `200`, immutable ✅
- `/sw.v2.js` (admin) → **hai** dòng `Cache-Control`: `no-cache` rồi `no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0` ⚠️ (trùng header, xem mục 5)
- `/sw.v2.js` (driver) → một dòng, đúng.

### 1.4 Máy chủ / tiến trình

- PM2: `beer-pos` online, uptime ~101 s tại thời điểm đo (vừa deploy), 94,9 MB, CPU 0%; `beerpos-zalo-gateway` 61,1 MB. Cột restart = 107 — khớp số lần deploy trong ngày (mỗi deploy 1 lần restart), chưa có bằng chứng rò rỉ bộ nhớ.
- Uptime máy 53 ngày 22 giờ; load average 0,09/0,12/0,10; RAM dùng 864/1961 MB; đĩa `/` 19/30 GB (66%).
- DB: `database.sqlite` 5,4 MB, WAL 13 KB. Số bản ghi: `sales` 1.273, `customers` (archived=0) 26, `products` 4, `prices` 136. Với quy mô này mọi query hiện tại đều nhẹ.
- `logs/` ~992 KB, `backup/` 59 MB, `public/` 9 MB.
- Backup mới nhất: `backup-2026-12-31-2300.db` (23:00 ngày 31/12) + bản 06:02 cùng ngày.
- Cron OS: backup 16:00 UTC hằng ngày (≈23:00 VN), watchdog 5 phút, restore-drill 20:00 ngày 1 hằng tháng.
- Chứng chỉ: `notAfter=Apr 1 01:23:28 2027 GMT`.
- PM2 error log 300 dòng cuối: không có dòng `error/500/503/exception`.
- Deploy state: `success`, trigger github. Lưu ý `finished_at` 10:58:32Z nhưng `started_at` 02:39:55Z — hai mốc lệch nhau 8 giờ, nên đối chiếu cách ghi `started_at` trong deploy runner (P3, không ảnh hưởng chạy thật).

---

## 2. Bảo mật — endpoint dữ liệu trang trả 200 khi chưa đăng nhập (P0/P1, ĐÃ XÁC NHẬN)

Đo từ internet không cookie:

| Endpoint | Mã | Kích thước | Nội dung suy ra từ code |
|---|---|---|---|
| `GET /sale/data` | 200 | 30.081 B | `SELECT c.*` khách hàng (`routes/sales.js:23`) + `cost_price` sản phẩm (dòng 33) |
| `GET /sale/history` | 200 | 2.471 B | Lịch sử bán hàng gần đây |
| `GET /customers/data` | 200 | 30.152 B | `SELECT c.*` + giá theo khách, doanh thu tháng/tổng (`routes/customers.js:60-73`) |
| `GET /dashboard/data` | 200 | 4.004 B | Doanh thu + **lợi nhuận** hôm nay/tháng (`routes/dashboard.js:66-90`) |
| `GET /stock/data` | 200 | 1.856 B | Tồn kho |
| `GET /report/data` | 200 | 3.253 B | Số liệu báo cáo |
| `GET /purchases/data` | 200 | 12.786 B | Dữ liệu nhập hàng |
| `GET /api/customers` | 401 | 45 B | Đã chặn đúng ✅ |
| `GET /api/driver/sale/data` | 401 | 45 B | Đã chặn đúng ✅ |

Nguyên nhân (đã đọc code):

- `routes/sales.js:19`, `routes/customers.js:16`, `routes/dashboard.js:48`, `routes/reportData.js:180` … khai báo `router.get('/data', …)` **không có `requireAuth`**.
- `server.js:254-259` mount các router này trực tiếp (`app.use('/sale', …)`), không qua guard.
- Guard toàn cục ở `routes/pages.js:59-65` chỉ chặn **trang HTML** có đuôi không phải static và chỉ đổi hành vi với session DRIVER (`middleware/permissions.js:313-314`): request **chưa đăng nhập** vẫn đi qua (`if (role !== ROLE_DRIVER) return next()`), và `/sale/data` bị bỏ qua vì có đuôi file (`.data` không khớp regex 2–5 ký tự? — thực tế request vẫn tới router).

Đây không phải lỗi mới phát sinh ở vòng tối ưu hiệu năng; nó tồn tại từ trước và vòng trước tập trung vào `/api/*` (đã fail-closed đúng). Rủi ro: bất kỳ ai biết domain đều tải được danh sách khách (tên/SĐT/địa chỉ/công nợ kèm trong `c.*`, giá vốn, doanh thu, lợi nhuận) mà không cần mật khẩu.

Đề xuất sửa (đợt riêng, cần test lại luồng PWA offline):

1. Thêm `requireAuth` (hoặc guard tương đương) vào các route `/data` của `sales.js`, `customers.js`, `dashboard.js`, `reportData.js`, `stock.js`, `purchases.js` và rà soát toàn bộ `routes/*.js` còn lại theo cùng mẫu.
2. Thu hẹp payload: `@routes/sales.js` bỏ `c.*` → liệt kê cột cần thiết; cân nhắc bỏ `cost_price` khỏi payload bán hàng nếu client không dùng.
3. Trước khi chặn cứng, kiểm tra `public/js/*` và SW offline queue có gọi các endpoint này khi không có cookie không (driver dùng `/api/driver/sale/data` đã có auth riêng, không ảnh hưởng).
4. Thêm test: request không cookie tới từng `/data` → 401.

Chưa làm trong đợt này: thử ghi dữ liệu ẩn danh (chỉ đo đọc, không thử POST).

---

## 3. Frontend — vòng 302 còn sót và nạp tuần tự (P1, ĐÃ XÁC NHẬN)

Cơ chế: server chỉ phát immutable khi `?v=` trùng content-hash thật; mọi trường hợp còn lại bị 302 sang hash đúng (đã đo):

- `/js/utils.js?v=ee74aca` (git hash) → 302 → `/js/utils.js?v=0c5eaad534`
- `/js/driver/core.js?v=20261116s` (hash tay cũ trong HTML) → 302 → `?v=82eb4ff84f`

302 không làm hỏng trang (trình duyệt vẫn tải file đích), nhưng tốn thêm 1 round-trip mỗi asset lần đầu và file đích không được SW/HTTP cache dùng ngay ở bước đầu.

### 3.1 View còn dùng `window.APP_VERSION` (git hash) cho script nạp động

| File | Điểm |
|---|---|
| `views/dashboard.html:1410` | `/db.js` |
| `views/customers.html:528` | `/db.js` |
| `views/customer-detail.html:4247` | `/db.js` |
| `views/kegs.html:453` | `/db.js` |
| `views/promo-settings.html:856` | `/db.js` |
| `views/purchases.html:350` | `/db.js` |
| `views/stock.html:234` | `/db.js` |
| `views/driver/sale.html:427-441` | 9 file `/js/sales-*.js` + `utils.js` |

Chỉ `views/sales.html` đã chuyển sang `window.ASSET_VERSIONS` ở vòng trước. Đề xuất: áp dụng cùng mẫu `assetUrl(p)` cho 8 file trên, hoặc đơn giản hơn — nạp `db.js` bằng thẻ `<script src="/db.js">` có `?v=` do server chèn sẵn như các asset tĩnh khác.

### 3.2 Driver sale vẫn nạp tuần tự bằng `await` + version tay cũ

`views/driver/sale.html:347-353` nạp `core.js → api-shim.js → shell.js` tuần tự, rồi 427-441 nạp tiếp 9 file sales bằng `await` từng cái, tất cả với `?v=` tay (`20261116s`…). Mỗi `?v=` cũ = 1 lần 302. Đây là trang tài xế ngoài trời cần nhanh nhất nhưng hiện còn chậm nhất trong nhóm đã đo (TTFB Cloudflare 373–535 ms chưa kể client).

Đề xuất: chuyển sang tải song song có thứ tự thực thi (`async=false`) như `sales.html`, dùng `ASSET_VERSIONS`, và bỏ bớt CSS thừa (mục 4).

### 3.3 Preload không khớp

Một số view còn `<link rel="preload" href="/css/unified.css?v=20261121b">` (hash tay cũ) trong khi file thật có hash khác — trình duyệt preload một URL, SW/nginx trả URL khác → cảnh báo "preload not used" như đã gặp với `layout.js` ở vòng trước. Đề xuất: bỏ preload tay hoặc để server chèn hash.

---

## 4. Frontend — trọng lượng trang và script chặn render (P1/P2, ĐÃ XÁC NHẬN bằng tĩnh)

Kích thước thô (chưa gzip) các file lớn nhất:

| File | Kích thước |
|---|---|
| `views/customer-detail.html` (gồm inline JS lớn) | 184.508 B |
| `views/sales-staff.html` | 150.869 B |
| `views/dashboard.html` | 90.931 B |
| `public/css/unified.css` | 208.861 B |
| `public/js/vendor/chart.umd.min.js` | 205.222 B |
| `public/js/debts.js` | 188.619 B |
| `public/css/driver-system.css` | 97.579 B |
| `public/js/vendor/dexie.min.js` | 94.740 B |
| `public/js/customers.js` | 77.592 B |

Quan sát từ quét toàn bộ view:

- **Link `unified.css` trùng 2 lần** trong cùng một trang ở nhiều view (dashboard, analytics, expenses, debts…): tải thừa 1 lần ở lần đầu (sau đó vào HTTP cache nên chỉ tốn lần tải đầu).
- Số `<script>` đồng bộ (không `defer/async`) trong `<head>`: dashboard 10, customers 9, debts 9, sales-staff 9, hầu hết trang admin còn lại 6–8; driver/index 9, driver/delivery 8. Chuỗi cố định `auth → dark-mode → icon-map → icons → layout → install-prompt` xuất hiện ở hầu hết trang admin — đây là phần chặn render lớn nhất còn lại phía client.
- Trang driver/sale nạp đồng thời `unified.css` (208 KB) + `driver-system.css` (97 KB) + `design-system.css` + `glass-system.css` — chồng 4 lớp CSS trong khi driver chỉ cần driver-system + design-system.
- Chart.js 205 KB chỉ thực sự cần ở `report.html` và `analytics.html`; hai trang này đang nạp đồng bộ ở head (chấp nhận được nếu chỉ ở 2 trang đó, nhưng nên chuyển xuống cuối body/`defer`).
- Tổng CSS+JS thô mỗi trang: analytics ~732 KB, debts ~727 KB, dashboard ~665 KB, expenses ~558 KB, report ~529 KB (chưa gzip; gzip thực tế nhỏ hơn nhiều nhưng vẫn là ngân sách lớn cho máy tài xế yếu).
- Không còn `@import` nào trong CSS (chỉ còn chữ trong comment) ✅ — vòng trước đã xử lý triệt để.
- External còn lại trong view/JS: `img.vietqr.io` (ảnh QR runtime ở trang cài đặt QR — chấp nhận), tile OpenStreetMap qua proxy nội bộ. Không còn CDN thư viện nào ✅.

Đề xuất theo thứ tự giá trị/công sức:

1. Gỡ link CSS trùng; chuyển `install-prompt.js` và các script tiện ích không cần trong lần render đầu sang `defer`/nạp ở cuối trang (đo CLS trước khi đổi với `layout.js`).
2. Driver/sale: bỏ `unified.css` + `glass-system.css`, chỉ giữ driver-system + design-system.
3. Tách `debts.js` (188 KB) nếu trang công nợ tải chậm trên máy yếu.
4. Thêm `loading="lazy"` cho ảnh dưới màn hình ở landing/driver (hiện chưa có thuộc tính này ở view nào).

Lưu ý: mọi thay đổi script/CSS ở mục này phải kiểm tra trên trình duyệt thật theo `visual-quality.mdc` (390px + 1440px, sáng + tối) trước khi kết luận đẹp/nhanh — đợt audit này chưa chụp trang.

---

## 5. Hạ tầng (P2/P3, ĐÃ XÁC NHẬN)

1. **Nginx deprecated**: `nginx -t` cảnh báo `listen … http2 is deprecated` ở 3 server block (dòng 40, 186/201, 330/355) + `protocol options redefined for 0.0.0.0:443` ×2. Không lỗi chạy, nhưng nên chuyển sang chỉ thị `http2 on;` khi tiện bảo trì.
2. **Header SW admin trùng**: `/sw.v2.js` ở admin trả 2 dòng `Cache-Control` (`no-cache` từ một lớp + `no-store…max-age=0` từ lớp kia). Trình duyệt thường lấy dòng cuối nên chạy đúng, nhưng nên thống nhất một nguồn để tránh hiểu nhầm khi sửa sau này. Driver domain chỉ có 1 dòng ✅.
3. **Deploy state lệch mốc giờ**: `started_at` 02:39:55Z vs `finished_at` 10:58:32Z cùng một lượt deploy — kiểm tra lại cách ghi thời điểm bắt đầu (có thể ghi state của lượt trước). Không ảnh hưởng vận hành hiện tại.
4. Đã kiểm chứng tốt: HTTP/2 trên origin ✅ (header `HTTP/2 200` khi resolve 127.0.0.1), backup + watchdog + restore-drill có lịch và có file mới, PM2 logrotate module online, `logs/` chỉ ~1 MB.

Các mục hạ tầng sâu hơn (nội dung `deploy.sh`, cấu trúc gateway Zalo, `ecosystem.config.js` chi tiết) nằm trong báo cáo vận hành riêng `audit/ui-ux/report-ops.md` và `docs/ops/CACH_VAN_HANH.md` — đợt này chỉ đối chiếu trạng thái sống, không đào sâu lại để tránh trùng lặp.

---

## 6. Đối chiếu với các vòng tối ưu trước (tránh sửa lại việc đã xong)

Đã sửa và đợt này xác minh vẫn đúng trên production:

- Nginx không còn ghi đè `Cache-Control` cho JS/CSS: asset `?v=<hash>` trả `immutable, max-age=31536000` trực tiếp ✅
- Không còn `@import` CSS gây waterfall ✅
- `/sale` (admin): dữ liệu nạp sớm + script song song có thứ tự + `ASSET_VERSIONS`, không còn 302 cho các file sales ✅ (cần kiểm tra lại bằng DevTools khi có phiên đăng nhập để chắc chắn 100%)
- SW tôn trọng HTTP cache cho asset versioned (`respectCache`) ✅
- Landing/login không còn tải `unified.css` của admin ✅
- Không còn CDN Leaflet/Chart/Fuse trong view ✅
- `npm run lint:ui` pass ✅

Biết trước, cố ý giữ nguyên (theo chỉ đạo các đợt trước): dữ liệu cũ trước 2027-01-01 lệch lợi nhuận (96 đơn) — không đụng trong đợt tối ưu hiệu năng.

---

## 7. Thứ tự sửa đề xuất (đợt tiếp theo)

| Ưu tiên | Việc | Rủi ro khi sửa |
|---|---|---|
| 1 | Thêm auth cho các `/data` nghiệp vụ + test 401 (mục 2) | Phải kiểm tra luồng offline PWA trước khi chặn |
| 2 | `ASSET_VERSIONS` cho 8 view còn `APP_VERSION` + driver/sale song song (mục 3) | Thấp, theo mẫu `sales.html` đã chạy |
| 3 | Gỡ CSS trùng, giảm script sync head, driver/sale bỏ unified+glass (mục 4) | Trung bình — cần kiểm tra giao diện 390/1440px sáng/tối |
| 4 | Gọn Nginx http2 + header SW trùng (mục 5) | Thấp — chỉ reload Nginx, test `nginx -t` trước |

## Giới hạn của đợt này

- Chưa đăng nhập thật để đo waterfall trong DevTools (mọi số trang là HTML chưa cookie; `/data` đo được vì chưa có auth — xem mục 2).
- Chưa chụp/kiểm tra giao diện trên trình duyệt theo `visual-quality.mdc`.
- Không thử ghi dữ liệu ẩn danh, không đọc `.env`/secret, không in dữ liệu khách.
- Chưa đo lại bằng máy yếu/mạng 4G thật — con số client vẫn là ước lượng tĩnh từ dung lượng file.

---

## 8. Bổ sung từ 3 luồng rà soát code song song (đối chiếu sau khi đo trực tiếp)

Ba luồng rà soát độc lập (backend/DB, frontend, hạ tầng) đã đối chiếu xong với số đo production ở trên. Các điểm mới được xác minh bằng cách đọc lại code/Nginx tại chỗ:

### 8.1 Backend/DB

1. **`SELECT * FROM products` thừa cột** (P1 nhẹ ở quy mô hiện tại): `routes/products.js:14` và `routes/stock.js:18` lấy toàn bộ cột (gồm `cost_price`) cho mọi request; `routes/api/sale-handlers/create.js:245` còn `SELECT * FROM products` không `WHERE`. Với 4 sản phẩm hiện tại ảnh hưởng không đáng kể, nhưng nên thu hẹp cột theo endpoint — đồng thời giảm bề mặt lộ `cost_price` ở mục 2.
2. **Không tìm thấy N+1 trong DB**: vòng lặp `forEach` ở `routes/api/customers.js:1044` chỉ cộng dồn trong bộ nhớ, không query. Phân trang danh sách khách đã có `COUNT + LIMIT/OFFSET`. Chưa kiểm chứng được bằng `EXPLAIN QUERY PLAN` trong đợt này (cần đo riêng trên bản sao DB).
3. **`routes/delivery.js:49` tải toàn bộ bảng `settings`** mỗi request — nên cache ngắn hạn trong bộ nhớ. Mức ảnh hưởng thấp.
4. Đính chính: luồng backend kết luận "không thấy route thiếu guard" là **chưa đúng** khi đối chiếu đo trực tiếp ở mục 2 — các `/data` trang (không qua `/api`) thực tế trả 200 khi chưa đăng nhập. Kết luận mục 2 giữ nguyên.

### 8.2 Frontend (bổ sung cho mục 3–4)

1. Đính chính mức độ: `db.js` ở 7 view còn lại **không fail** — trình duyệt vẫn tải được sau một/https lần 302 (đã đo `Server: cloudflare`, `cf-cache-status: BYPASS`). Ảnh hưởng là thêm 1 round-trip lúc tải lần đầu, không phải trang hỏng. Mức độ hợp lý là P1 về tốc độ, không phải P0 về chức năng.
2. Preload `unified.css?v=20261121b` bằng hash tay cũ còn ở `dashboard.html:44`, `expenses.html:40`, `debts.html:42`, `analytics.html:38` — cùng nhóm lỗi với mục 3.3, nên gỡ hoặc để server chèn hash.
3. `customer-detail.html` (184 KB) gồm inline JS lớn ở 2 block (khoảng dòng 1948 và 4239) và nạp thêm `customers.js` 77 KB — ứng viên tách file nếu trang này chậm trên máy yếu.
4. Chưa có `loading="lazy"`/`fetchpriority` ở view nào — bổ sung cho ảnh dưới màn hình ở landing/driver.

### 8.3 Hạ tầng (bổ sung cho mục 5)

1. **Vhost driver (`giaohang…`) chưa có block static riêng**: toàn bộ JS/CSS đi qua `location /` vào Node (`deploy/nginx/beerpos.conf:389-401`), và không thấy `gzip on` cho vhost này giống admin (admin có ở dòng 216-220). Với asset immutable, nên thêm location JS/CSS (để Express quyết định header như admin) + gzip cho driver.
2. **`max_memory_restart` của `beer-pos` là `800M`** (`ecosystem.config.js:100`, 1 instance, `autorestart: true`). Số lần restart 107 khớp nhịp deploy trong ngày và RAM hiện tại chỉ 94,9 MB nên chưa có bằng chứng rò rỉ; ngưỡng 800M chỉ nên hạ sau khi có profile bộ nhớ thật, không hạ vội.
3. **OpsAlert đã có sẵn trong code** (`src/services/OpsAlertService.js`, gồm cooldown và chọn kênh) nhưng kênh nhận cảnh báo (nhóm Zalo cá nhân) chưa được cấu hình trên production theo `docs/ops/CACH_VAN_HANH.md` — đây là việc cấu hình, không phải viết code. Watchdog hiện chỉ ghi log.
4. Cron trong app vẫn đầy đủ: backup 23:00, WAL checkpoint 6 giờ/lần, đối soát giao hàng + khuyến mãi tháng lúc 00:05, dọn audit log 03:30, làm mới token Zalo OA 03:15, SePay tự động đối soát, pre-order release mỗi phút.
5. Các cache trong bộ nhớ (`SaleService._saleCache` có `clear()`, `CacheLayer` giới hạn 100 mục) chưa thấy dấu hiệu phình vô hạn; một vài Map khác (`GeocodeService`, routing, socket buffer) chưa kiểm chứng eviction — cần đo riêng nếu RAM tăng bất thường.
6. Zalo gateway: tiến trình riêng, SQLite riêng, bind loopback; điểm yếu chính là worker dùng `setInterval` chưa thấy dọn khi thoát và deploy phụ thuộc môi trường sạch. Không có bằng chứng ảnh hưởng tới ứng dụng chính hiện tại.
