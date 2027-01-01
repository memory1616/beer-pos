# Audit triển khai domain biatuoitayninh.com — 2027-01-01

Phạm vi: DNS (Cloudflare), chứng chỉ Let’s Encrypt, Nginx production, cấu hình app
(`appMode`, CORS, CSP, Socket.IO, `ecosystem.config.js`/`.env`), landing/SEO,
Zalo OAuth callback, Web Push VAPID, PWA. Kiểm chứng trên mã nguồn, máy chủ
`103.195.236.38` và truy vấn HTTP công cộng.

## Kết luận tổng thể

Triển khai **đạt về mặt kỹ thuật lõi**: `.com` phục vụ HTTPS đúng 3 role
(public/admin/driver), `.store` vẫn song song, không hồi quy test (145/145) và
`lint:ui` sạch. Còn tồn tại 1 finding **CAO** có từ trước đợt chuyển domain
(`NODE_ENV=development` trên production) và vài việc vệ sinh khi cắt hẳn sang
`.com`. Chưa nên bật redirect cuối `.store → .com` cho tới khi xử lý mục CAO
và cập nhật Zalo Callback URL.

## Điểm đạt

| Hạng mục | Bằng chứng |
|---|---|
| DNS công cộng (1.1.1.1) | NS `.com` = `ullis/watson.ns.cloudflare.com`; cả `@`, `www`, `admin`, `giaohang` → `103.195.236.38`; `.store` cũng ở Cloudflare, cùng IP |
| HTTPS máy chủ | Cả 8 hostname (`…com` + `…store`) → 200 khi curl từ server; qua IP+Host từ máy local cũng 200 |
| Chứng chỉ | Cert đang dùng cho public/admin/driver là `biatuoitayninh.com` (8 SAN: đủ `.com`+`.store`+2 `www`), hết hạn 2027-04-01, `certbot.timer` đang chạy |
| Nginx | `nginx -t` OK; repo khớp server (`git diff` rỗng); HTTP→HTTPS 301 giữ path cho mọi host; máy chủ chỉ bật `beerpos.conf` |
| App mode | Probe host header: `APP_MODE` = public/admin/driver đúng cho cả `.com` và `.store`; `giaohang.…com/driver` ra đúng “Trang chủ Tài xế” |
| CORS/Socket.IO | Origin `.com` được `Access-Control-Allow-Origin`; origin lạ (`evil.example`) không nhận ACAO; Socket.IO polling trên `.com` → 200 + sid |
| Bảo mật header | CSP (gồm cả origin `.com` + `.store`), HSTS, X-Frame-Options… đều có; `/.env` không bị lộ (404) |
| Landing/SEO | Canonical/OG `sitemap.xml`/`robots.txt` đã sang `.com`; `www.…com` có canonical về apex |
| .env production | `ADMIN_DOMAIN/PUBLIC_DOMAIN/CLOUD_DOMAIN/DRIVER_DOMAIN`=`.com`; `ALLOWED_ORIGINS` gồm 6 origin `.com`+`.store` |
| Test | `driver-portal`, `deploy-origin-config`, socket allowlist/handshake, `bp-sec-07-cors`, `theme_contrast`, `design_system`: 145 passed; `lint:ui` OK |

## Finding theo mức độ

### CAO — `NODE_ENV=development` trên production (có từ trước đợt đổi domain)

- Bằng chứng: `.env` có `NODE_ENV=development`; env tiến trình PM2 (`beer-pos`)
  cũng là `development`, dù `ecosystem.config.js` mặc định `production`.
  `deploy.sh` giữ nguyên `.env` + `ecosystem.config.js` qua mỗi lần deploy nên
  lỗi này tự duy trì.
- Ảnh hưởng trực tiếp:
  - `middleware/auth.js`: `cookieSecure = NODE_ENV==='production'` → cookie
    đăng nhập Admin/Driver **không có cờ Secure** (chỉ `HttpOnly` + `SameSite=strict`).
  - Kiểm tra mật khẩu yếu ở `auth.js` bị bỏ qua; `errorHandler` có thể lộ chi
    tiết lỗi; logger ghi console nhiều hơn.
- Khuyến nghị: đặt `NODE_ENV=production` trong `.env` máy chủ, `pm2 restart
  ecosystem.config.js --update-env`, kiểm tra lại cookie có `Secure`.
  (Việc này làm Admin/tài xế đăng nhập lại một lần — chấp nhận được.)

### TRUNG BÌNH — Resolver cục bộ của người dùng vẫn cache bản ghi cũ

- Từ máy kiểm tra: DNS hệ thống (LAN `fe80::1`) vẫn trả `biatuoitayninh.com →
  162.255.119.53` (TTL ~1279s, IP giữ chỗ Namecheap cũ), còn `admin/giaohang.…com`
  báo NXDOMAIN; HTTP apex từng bị Namecheap URL-Forward bắt sang `www`.
  Trong khi `1.1.1.1` và curl từ máy chủ đã đúng hoàn toàn.
- Ý nghĩa: đây là cache DNS cũ ở ISP/máy trạm, không phải lỗi máy chủ. Một số
  khách/tài xế có thể gặp chậm lan truyền.
- Khuyến nghị: chờ hết TTL, `ipconfig /flushdns`. Không cần sửa gì thêm trên server.

### TRUNG BÌNH — Zalo OAuth Callback URL chưa chuyển sang `.com`

- Code tự dựng `redirect_uri` theo Host hiện tại
  (`routes/api/reportNotify.js`), nên `.com` gọi đúng endpoint; nhưng Zalo OA
  Console chỉ chấp nhận **đúng** URL đã đăng ký. Nếu chưa cập nhật trong Zalo
  App, luồng OAuth từ domain `.com` sẽ bị Zalo từ chối.
- Việc cần làm: đăng ký
  `https://admin.biatuoitayninh.com/api/report-notify/zalo/callback`
  trong Zalo OA (thay/bổ sung bản `.store`).

### THẤP — Vệ sinh khi cắt hẳn (chưa chặn vận hành song song)

- `push_vapid_subject` trong DB vẫn là `mailto:admin@biatuoitayninh.store`
  (code mặc định đã đổi `.com`, nhưng DB ghi đè). Chỉ là định danh người gửi,
  không làm hỏng Push; nên đổi trong settings khi tiện.
- `www.…com` đang phục vụ landing trùng với apex (200, canonical về apex).
  Chưa redirect — chấp nhận ở giai đoạn song song; khi cắt hẳn nên 301
  `www → apex` cho cả `.com` và `.store`.
- Còn tham chiếu `.store` trong script hỗ trợ không ảnh hưởng runtime:
  `scripts/create-driver.js`, `scripts/verify-driver-staff-production.js`,
  `scripts/ops/*`, comment trong `public/js/driver/push.js`, và migration cũ
  (không sửa migration đã chạy).
- Hai chứng chỉ cũ (`admin…store` hết hạn 2027-03-07, `giaohang…store` hết hạn
  2027-02-04) không còn được block chính dùng (chỉ còn default_server dùng
  cert admin…store). Dọn khi cấp lại cert lúc cắt hẳn.
- Header bảo mật xuất hiện trùng lặp (Nginx + Helmet cùng gắn
  X-Frame-Options/HSTS…). Vô hại, có thể dọn sau.

### Thông tin vận hành (đúng thiết kế, cần truyền thông)

- Cookie host-only: sang `.com` phải đăng nhập lại Admin/tài xế.
- PWA `manifest.json` dùng chung `scope=/, start_url=/`: bản cài ở
  `giaohang.…store` là origin riêng — tài xế cần cài lại PWA trên
  `giaohang.…com` và bật lại Web Push (subscription cũ thuộc origin cũ).
- CSP/`ALLOWED_ORIGINS` còn giữ `.store` — đúng cho giai đoạn song song;
  thu hẹp sau khi redirect cuối.

## Việc còn lại theo thứ tự ưu tiên

1. Đặt `NODE_ENV=production` trên máy chủ + restart PM2 + kiểm tra cờ `Secure`.
2. Đăng ký Zalo Callback URL `.com` trong Zalo OA.
3. Đợi `.com` ổn định vài ngày (Admin/Driver dùng thật), xử lý cache DNS phía người dùng nếu có phản ánh.
4. Cắt hẳn: gỡ `server_name .store` khỏi `beerpos.conf`, bật
   `deploy/nginx/beerpos-domain-store-redirect.conf` (301 sang `.com`),
   301 `www→apex`, thu hẹp `ALLOWED_ORIGINS` + CSP, cấp lại cert chỉ `.com`.
