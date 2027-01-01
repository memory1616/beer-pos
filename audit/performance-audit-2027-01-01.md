# Audit tăng tốc ứng dụng — 2027-01-01

> Phạm vi: đo thực tế production (landing `.com`, admin, driver) ngày 01/01/2027 ~16:51 ICT
> + rà soát code/Nginx/Service Worker/DB. Báo cáo này **chỉ audit**, chưa sửa gì.

## 0. Kết luận nhanh (TL;DR)

| Lớp | Đánh giá | Điểm chính |
|---|---|---|
| Origin (Express + SQLite) | **Rất nhanh** | TTFB trực tiếp 9–23 ms, p95 API 15 ms, event-loop 0,62 ms |
| Mạng / Cloudflare | **Nút cổ chai số 1** | TTFB qua Cloudflare 250–560 ms dù origin 10–20 ms |
| Trọng lượng trang | **Nặng** | Dashboard 722 KB thô / 178 KB gzip + HTML; landing tải CSS admin 212 KB |
| Cache tĩnh | **Tốt nhưng có 1 vòng redirect 302** | Mọi asset không `?v=` bị 302 trước khi 200 |
| Render-blocking admin | **Nặng nhất ở client** | 5 script sync + Fuse CDN sync + Dexie sync ở sales |
| Server tài nguyên | **Nhàn** | CPU 2,2%, RAM 45%, load ~0,0 — thừa sức gấp nhiều lần |
| Ổn định tiến trình | **Cần soát** | PM2 `beer-pos` đã restart 103 lần, `max_memory_restart=500MB` |

**Ưu tiên tăng tốc (theo ảnh hưởng/thời gian):**
1. Bỏ vòng 302 cho asset tĩnh (gán `?v=hash` sẵn trong HTML hoặc để Nginx/cloudflare cache theo URL không-hash) — tiết kiệm 1 round-trip/asset lần đầu.
2. Bật HTTP/2 trên origin (Cloudflare đang nói HTTP/2 với client nhưng origin chỉ HTTP/1.1) + cân nhắc Brotli.
3. Tách CSS landing khỏi `unified.css` của admin (211 KB) — landing chỉ cần phần rất nhỏ.
4. Gỡ `prefetch` 10 file sales (~147 KB) khỏi dashboard; chuyển Fuse.js sang `defer` hoặc đóng gói local.
5. Chuyển các `<script sync>` không cần chặn renderAction (auth/dark-mode/icons/layout) — đo lại CLS/hash trước khi đổi.
6. Nén/giảm dung lượng: `debts.js` 184 KB, `chart.umd.min.js` 204 KB (chỉ tải ở trang cần), ảnh gốc JPG 2–5 MB trong `landing-assets` (44,5 MB — không ảnh hưởng nếu không ai link, nhưng nên dọn/giấu backup).
7. Điều tra nguyên nhân 103 restart PM2 (deploy nhiều lần hay chạm `max_memory`?) + bật `open_file_cache` Nginx, `proxy_cache` cho trang landing.

---

## 1. Số đo production

### 1.1 Qua Cloudflare (client ở VN, 3 lần/URL)

| URL | TTFB | Tổng | Kích thước | Gzip |
|---|---|---|---|---|
| `biatuoitayninh.com/` | 481–563 ms | 536–616 ms | 102.326 B | 25.123 B (TTFB 303 ms) |
| `admin…/login` | 439–453 ms | 446–459 ms | 29.474 B | 7.831 B |
| `admin…/` (dashboard) | 290–313 ms | 367–380 ms | 116.267 B | 25.278 B |
| `giaohang…/login` | 330–538 ms | 352–557 ms | 29.461 B | 7.823 B |
| `giaohang…/` | 271–529 ms (302) | — | 29 B | — |
| `video mp4?v=…` | 215–242 ms | 464–516 ms | 1.523.239 B | không nén (đúng) |
| `sw.v2.js` | 277–515 ms | 289–527 ms | 46.144 B | 13.931 B |

### 1.2 Origin trực tiếp (bỏ qua Cloudflare, `curl --resolve …:443:127.0.0.1`)

| URL | TTFB | Tổng | Kích thước |
|---|---|---|---|
| `biatuoitayninh.com/` | **23 ms** | 24 ms | 102.326 B |
| `admin…/login` | **14 ms** | 14 ms | 29.474 B |
| `admin…/js/layout.js` (không `?v=`) | **9 ms** → **302** | 10 ms | 48 B |

**Đọc số:** origin xử lý gần như tức thì. Phần chênh lệch 250–500 ms là TLS + đường truyền + Cloudflare edge (HKG). Tối ưu ở đây chủ yếu là *giảm số request* và *tăng cache-hit*, không phải tối ưu Node.

### 1.3 www + redirect

Nginx `listen 443 ssl;` **không có `http2`** (đã grep xác nhận) → origin chỉ HTTP/1.1. Client↔Cloudflare vẫn HTTP/2 (header `alt-svc: h3`), nhưng Cloudflare↔origin là 1.1 → nhiều asset tĩnh đồng thời bị xếp hàng trên vài connection.

---

## 2. Trọng lượng từng trang (gzip mức 6, tính sẵn)

| Trang | HTML | Asset thô | Asset gzip | Ghi chú nặng |
|---|---|---|---|---|
| `landing.html` | 70 KB (18 KB gz) | 349 KB | 128 KB | **`unified.css` 211,6 KB của admin** + `landing.css` 53,8 KB + hero webp 47 KB + 2 font preload 32 KB |
| `dashboard.html` | 87 KB (18 KB gz) | **722 KB** | 178 KB | unified 211 KB, Dexie 92 KB, **prefetch sales/customers/stock ~147 KB**, dashboard.js 30 KB |
| `sales.html` | 30 KB | 391 KB | 90 KB | unified + Dexie (sync!) |
| `debts.html` | 33 KB | 494 KB | 106 KB | **`debts.js` 184 KB** một mình |
| `driver/delivery.html` | 59 KB | 226 KB | 51 KB | driver-system 98 KB (gọn hơn admin) |
| `driver/login.html` | 7 KB | 84 KB | 22 KB | đã nhẹ |
| `driver/sale.html` | 32 KB | 486 KB | 106 KB | unified + driver-system + Dexie cùng lúc |

Ảnh hưởng thực tế: lần tải đầu trên 4G yếu, landing ~150 KB gz CSS/font/ảnh là chấp nhận được; dashboard/debts là nơi người dùng nội bộ quay lại hằng ngày — **HTTP cache (immutable 1 năm với `?v=hash`) gánh phần lớn**, nên trọng lượng thô chỉ đau ở lần đầu và sau mỗi deploy đổi hash.

---

## 3. Findings chi tiết

### P0 — Vòng 302 cho mọi asset chưa có `?v=`
- Cơ chế (`src/http/appMiddleware.js:130-176`): request JS/CSS/logo **không có `?v=`** (hoặc `?v=` sai) → `302` sang URL có hash; server gắn `Cache-Control: no-store` cho chính response 302. Đo thực tế: `layout.js`, `unified.css`, `driver/core.js`, `landing.css` đều 302 trước 200.
- Hệ quả: lần đầu tải mỗi asset = **2 round-trip** (302 + 200) và 302 không được cache. Trang dashboard có ~10 asset → thêm ~10 RTT qua Cloudflare.
- Đây là đánh đổi có chủ đích (chống cache cũ vĩnh viễn) nhưng có thể giữ an toàn bằng cách: **server inject `?v=<hash>` vào mọi thẻ `<script>/<link>` trong HTML trả ra** (đã làm một phần — dashboard production đã có `layout.js?v=34a1c8b3aa`) + **xoá redirect với các URL mà HTML đã gắn hash đúng**. Cần rà soát những view còn hardcode `?v=2026…` cũ → vẫn bị 302 vì hash sai. (`public/js/layout.js`, `unified.css`… xem mục 2: các view đang dùng đủ loại `?v=` khác nhau: `20260410-binance`, `20261121b`, `20261216a`…)
- Ưu tiên: thống nhất một nguồn hash (server tự gắn), bỏ mọi `?v=` hardcode trong `views/*.html`.

### P0 — Landing dùng CSS của admin
- `public/landing.html` nạp `/css/unified.css` (211,6 KB thô) dù chỉ cần tokens + vài component. Cộng `@import` bên trong unified (`tokens.css`, `/core/theme.css`, `icons.css`) → thêm request nối tiếp bị che giấu (browser phải tải unified xong mới biết có @import).
- Hướng sửa: tách `landing.css` độc lập (chỉ chứa phần landing cần, `@import tokens`), bỏ unified. Mục tiêu: landing CSS < 60 KB thô.
- Cần kiểm chứng visual (đúng quy tắc `visual-quality.mdc`) vì landing dùng nhiều class dùng chung.

### P1 — Dashboard `prefetch` 10 file không dùng ngay
`views/dashboard.html:41-51` prefetch: sales-state/core/invoice/edit/pos/checkout/kegs/sales + customers + stock ≈ **147 KB thô**. Trên mạng yếu, prefetch tranh băng thông với asset đang chặn render + tốn pin. Chỉ nên prefetch khi `navigator.connection` tốt (4g + không save-data) hoặc bỏ hẳn — chuyển trang đã có HTTP cache immutable nên không chậm mấy.

### P1 — Script sync chặn render
Dashboard: `auth.js`, `dark-mode.js`, `icon-map.js`, `icons.js`, `layout.js`, `socket.io.js`, **Fuse.js từ jsDelivr (sync, không SRI/hash, phụ thuộc CDN bên thứ ba)** rồi mới `dashboard.js`. Sales: Dexie 92,5 KB cũng sync.
- Đổi Fuse sang `defer` hoặc tải sau là thay đổi nhỏ, lợi lớn (mỗi ms chặn = ms trắng màn hình).
- Các script đầu trang (auth/dark-mode) cố ý sync để tránh flash sai theme/chưa đăng nhập — **không đụng** nếu chưa đo flash. Đề xuất chỉ tách phần không cần trước first-paint và test bằng mắt ở 390px + 1440px (sáng/tối).

### P1 — HTTP/2 ở origin + Brotli
- Nginx chưa `http2`; Cloudflare↔origin chạy HTTP/1.1. Bật `http2` trên các `listen 443 ssl` là sửa 1 dòng/config + reload, giảm xếp hàng asset đồng thời. Cần kiểm chứng với certbot/current config (đã có sẵn cert đa SAN).
- Chưa thấy `brotli` ở nginx lẫn Express `compression()` (mặc định gzip). Brotli thường nhỏ hơn gzip ~15–20% cho CSS/JS nhưng tốn CPU nén lần đầu (cache tĩnh thì nén 1 lần). Ưu tiên thấp hơn HTTP/2; có thể bật ở Cloudflare (Brotli edge) thay vì origin nếu gói cho phép — cần kiểm tra gói Cloudflare hiện tại.

### P1 — PM2 restart 103 lần
`pm2 describe`: restarts=103, `max_memory_restart=524288000` (500 MB), uptime hiện tại 7h, `unstable restarts=0`, heap usage 91% nhưng heap size chỉ 35,7 MiB, event-loop p95 1,62 ms, HTTP p95 15,5 ms — **app lúc chạy rất khoẻ**; 103 restart nhiều khả năng là do deploy/restart tay tích lũy (ta vừa restart vài lần trong phiên đổi domain) chứ không phải crash. Cần xác nhận bằng logrotate cũ (`~/.pm2/logs/*__2026-12-*.log.gz`) + `pm2 logs --lines` tìm OOM; nếu đúng là chạm ngưỡng 500 MB thì nâng lên 1 GB (máy còn ~1 GB available, swap đã dùng 276 MB — cân nhắc nâng RAM máy chủ trước).

### P2 — Kho ảnh gốc trong `landing-assets` (44,5 MB)
Các JPG gốc 1,8–5,0 MB (`IMG_4175.JPG` 5,0 MB…) nằm ngay trong thư mục public. Landing đã dùng bản `.webp` đã nén + `srcset` + `loading=lazy` rất tốt → **không ảnh hưởng tốc độ trang hiện tại**, nhưng: (a) tốn dung lượng backup/deploy, (b) rủi ro ai đó link nhầm file gốc. Đề xuất chuyển vào `assets-source/` ngoài `public/` (hoặc xoá nếu đã có webp tương ứng). Không đụng visual.

### P2 — Nút cổ chai còn lại (nhỏ)
- `sw.v2.js` 46 KB tải mỗi lần kiểm tra update — chấp nhận được, `no-store` là chủ đích.
- Service Worker: JS/CSS dùng Network-First (đọc từ mục 880) → mỗi lần tải lại trang vẫn 1 RTT/server. Đã có HTTP cache immutable đỡ; không khuyến nghị Cache-First (đã có bài học kẹt bản cũ).
- `proxy_cache` chưa bật cho landing (chỉ `proxy_cache_bypass $http_upgrade`) — trang landing phục vụ từ Express render placeholder rất nhanh (23 ms origin) nên không cần.
- Font: đã self-host woff2 11–22 KB/subset, preload 2 file chính — tốt. Kiểm tra `be-vietnam-pro.css` dùng `font-display: swap` chưa (lỗi ẩn chữ khi font chậm).
- DB: ~5 MB, index dày ở hầu hết migration — không thấy dấu hiệu thiếu index; cần `EXPLAIN QUERY PLAN` cho các query dashboard/report mới biết chắc (ngoài phạm vi lần đo này).

### Đã tốt (không cần đụng)
- CSP/nền: gzip qua cả Express (`compression()`) lẫn Nginx; `Cache-Control: immutable` 1 năm cho asset có hash; font immutable; SW script `no-store` đúng chủ đích.
- Landing: `srcset` 480/800/1024w, hero preload `fetchpriority=high` + `imagesrcset`, ảnh dưới fold `loading=lazy decoding=async`, video `preload="none"` — đúng chuẩn.
- Origin: TTFB 9–23 ms, p95 API 15 ms → **không cần tối ưu Node/Express lúc này**.

---

## 4. Lộ trình đề xuất (chưa thực hiện — chờ duyệt)

| # | Việc | Ảnh hưởng | Rủi ro | Ước tính |
|---|---|---|---|---|
| 1 | Bỏ vòng 302: server tự gắn `?v=hash` vào mọi asset trong HTML; xoá `?v=` hardcode trong views | Cao (mọi trang, lần đầu) | Trung bình — phải test cache cũ (ảnh hưởng SW/login) | 0,5–1 ngày + test |
| 2 | Bật HTTP/2 origin | Trung bình | Thấp — cần reload nginx, test 3 domain | 30 phút |
| 3 | Tách CSS landing khỏi unified.css | Cao cho landing (khách mới) | Trung bình — visual regression | 0,5 ngày + chụp 390/1440px |
| 4 | Gỡ/giảm prefetch dashboard; Fuse.js defer hoặc local | Trung bình | Thấp | 1–2 giờ |
| 5 | Soát 103 restart PM2; cân nhắc nâng `max_memory_restart`/RAM | Ổn định | Thấp | 1 giờ điều tra |
| 6 | Dọn ảnh gốc khỏi `public/`; bật Brotli ở Cloudflare nếu có gói | Thấp–TB | Thấp | 1 giờ |

Thứ tự khuyến nghị: **2 → 4 → 1 → 3** (làm dần, đo lại sau mỗi bước, không gom một lần).

## 5. Cách đo lại sau khi sửa
- Cùng bộ lệnh lần này: TTFB qua Cloudflare (3 lần/URL), origin `--resolve`, đếm số 302 trong Network tab, tổng gzip mỗi trang (đo lại bằng đúng script ở mục 2).
- Kiểm chứng visual bắt buộc cho bước 1 và 3: mở trang local 390px + 1440px, sáng/tối, soát chữ cắt/tràn (theo `visual-quality.mdc`), chạy `npm run lint:ui`.

**Ghi chú:** lần audit này không đo được RUM/Core Web Vitals thật (chưa có dữ liệu người dùng thật), không chạy `EXPLAIN QUERY PLAN` và chưa mở app trên trình duyệt để chấm điểm thị giác — các bước đó nên làm trước khi động vào script sync/CSS dùng chung.

---

## 4. V�ng 2 (2027-01-01 ~17:51) � �� TRI?N KHAI

�o header cache th?c t? t?i origin (`curl --resolve ...:443:127.0.0.1`) ph�t hi?n:

| URL | Header origin TRU?C v�ng 2 | Nguy�n nh�n |
|---|---|---|
| `/js/layout.js?v=<hash>` | `cache-control: no-cache` | Nginx location `\.(js\|css)$` g?n `no-cache, must-revalidate` ghi d� `immutable` c?a Express |
| `/css/unified.css?v=<hash>` | `cache-control: no-cache` | nhu tr�n ? tr�nh duy?t h?i l?i t?ng file m?i l?n m? trang |

### �� s?a

1. **Nginx (`deploy/nginx/beerpos.conf`)**: b? `expires -1` + `add_header Cache-Control "no-cache"` ? c? 2 vhost (public + admin) cho location JS/CSS tinh ? Express quy?t d?nh: c� `?v=<content-hash>` ? `immutable` 1 nam; kh�ng `?v=` ? `max-age=3600, must-revalidate`. Location `= /sw.js` v� `= /sw.v2.js` gi? nguy�n `no-store` tuy?t d?i.
2. **B? chu?i `@import` CSS**: `unified.css` (tokens ? theme ? icons), `tokens.css` (? font), `driver-system.css`, `driver.css`, `bottomnav.css` kh�ng c�n `@import url(`. Font/tokens/theme/icons du?c n?p b?ng `<link>` song song trong `<head>` c?a 34 view + 2 HTML sinh t? route (`routes/products.js`, `routes/expenses.js`), gi? nguy�n th? t? cascade. Server nay version-bust c? `/core/` v� `/fonts/` (tru?c d�y ch? `/js/`, `/css/`).
3. **Dexie 95 KB**: `views/sales.html` b? `<script dexie sync>` ? `<head>`, n?p tu?n t? ngay tru?c `/db.js` trong chu?i `loadScript` (db.js d�ng `new Dexie` ngay khi ch?y). `views/driver/sale.html` b? h?n Dexie � to�n b? module t�i x?/sales kh�ng d�ng `window.db`/Dexie n�o.
4. **Socket.IO client**: b? `<script src="/socket.io/socket.io.js">` sync ? `dashboard.html` (dashboard.js kh�ng d�ng `io()` tr?c ti?p; `realtime.js` do layout.js t? n?p s? t? t?i client khi c?n) v� b? `await loadScript('/socket.io/socket.io.js')` tu?n t? ? `sales.html` (dang ch?n 6 module sales ph�a sau).

### Ki?m ch?ng

- `npm run lint:ui` s?ch.
- Test m?i `tests/perf-round2.test.js` (7 test) kho� l?i 4 m?c tr�n; c�c suite li�n quan (design_system, theme_contrast, driver-login-performance, asset_version, sw_asset_cache, driver-portal, pwa-ios, ds2_screens) d?u d?t.
- Ch? do l?i header origin sau deploy: k? v?ng `layout.js?v=<hash>` v� `unified.css?v=<hash>` tr? `Cache-Control: public, max-age=31536000, immutable`.

### �o l?i sau deploy (commit 42cccb2, origin tr?c ti?p)

| URL | Tru?c v�ng 2 | Sau v�ng 2 |
|---|---|---|
| `/js/layout.js?v=<hash>` | `no-cache` | `public, max-age=31536000, immutable` |
| `/css/unified.css?v=<hash m?i>` | `no-cache` | `public, max-age=31536000, immutable` |
| `/css/tokens.css` (kh�ng `?v=`) | `no-cache` (+ SW/Network-First c� th? �p revalidate) | `public, max-age=3600, must-revalidate` |
| `/sw.v2.js` | `no-store...` | gi? nguy�n `no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0` (k�m `no-cache` d? ph�ng c?a Express) |

HTML dashboard/driver-sale/driver-home/login tr? t? origin d� d�ng th? t?: font ? tokens ? theme ? icons ? unified/driver CSS, m?i URL d?u c� `?v=<content-hash>`; kh�ng c�n `@import`, kh�ng c�n Dexie ? driver-sale, kh�ng c�n socket.io sync ? dashboard. Trang b�n h�ng admin: Dexie n?m tru?c `/db.js` trong chu?i loadScript ? body, kh�ng c�n ? `<head>`.

---

## 5. Trang /sale ch?m m?i l?n v�o (2027-01-01 ~17:58) � �� S?A (commit 7d3d8e8)

HTML /sale ch? ~0,35-0,5s qua Cloudflare; ch?m l� ? kh�u JS sau d�:

1. **302 m?i script**: m?i `loadScript` d�ng `?v=<git hash APP_VERSION>` trong khi server ch? ch?p nh?n `?v=<content-hash>` ? m?i file b? 302 m?t v�ng r?i m?i 200. Server nay inject `window.ASSET_VERSIONS` (content-hash per-file cho utils/format/dexie/db/sync/fuse/fuzzy/product-grid/toast + 8 module sales) v� view d�ng d�ng hash ? 200 th?ng, HTTP cache immutable d�ng du?c.
2. **T?i tu?n t?**: 14 file `await` n?i ti?p. Nay t?i song song v?i `async=false` (t?i d?ng th?i, th?c thi d�ng th? t? ch�n: state ? core ? invoice ? edit ? pos ? checkout ? kegs ? sales; db.js v?n ch?y sau Dexie) v� `/sale/data` du?c fetch ngay t? d?u thay v� ch? cu?i.
3. **SW b? HTTP cache**: `networkFetchWithRetry` �p `cache:'no-store'` cho M?I request, k? c? JS/CSS immutable ? l?n v�o n�o cung t?i l?i ~350KB JS qua m?ng. Nay `networkFirstAsset` truy?n `respectCache:true` ? URL versioned d�ng hash du?c HTTP cache ph?c v? ngay; navigation/API v?n no-store nhu cu.

�o l?i origin/CF sau deploy: HTML v?n ~0,43-0,5s TTFB (ph?n Cloudflare), nhung `/js/sales.js`, `/db.js`, `/js/utils.js` v?i `?v=<hash trong ASSET_VERSIONS>` tr? th?ng 200 `immutable` (tru?c: 302). Luu � tr�nh duy?t c?n t?i SW m?i m?t l?n (script SW v?n no-store n�n t? c?p nh?t, thu?ng ngay l?n m? trang sau deploy).
