# Audit UI/UX ban đầu — Beer POS Pro

Ngày: 2026-12-16. Chỉ đọc code, chưa chấm điểm hình. Điểm số nằm ở `FINAL_REPORT.md` sau khi có screenshot.

## Kiến trúc frontend (thực tế)

Không phải React. Không có bước build (`npm run build` chỉ in thông báo).

| Lớp | Thực tế |
|---|---|
| Server | Express 4, `server.js`, HTML tĩnh `views/` |
| CSS | `public/css/tokens.css` (v9), `unified.css` (~7.500 dòng), `driver-system.css`, `login.css`, `customers.css` |
| JS | Thuần, không bundler. POS tách `sales-*.js` |
| Dữ liệu client | Dexie (`public/js/vendor/dexie.min.js`, `public/db.js`) |
| Dữ liệu server | SQLite `better-sqlite3` |
| Thời gian thực | Socket.IO |
| PWA | `public/manifest.json`, `public/sw.v2.js`, `public/js/sw-register.js` |
| Font | Be Vietnam Pro, tự host |
| Biểu đồ | Chart.js |

Ba domain dùng chung process, phân biệt bằng host (`src/utils/appMode.js`):

- `biatuoitayninh.store` — landing
- `admin.biatuoitayninh.store` và `localhost` — admin
- `giaohang.biatuoitayninh.store` — tài xế

## Màn hình

Admin: `/` (dashboard trên localhost), `/login`, `/customers`, `/customer/:id`, `/sale`, `/stock`, `/kegs`, `/walkin-kegs`, `/debts`, `/report`, `/analytics`, `/delivery`, `/delivery-recon`, `/purchases`, `/expenses`, `/preorders`, `/promo-settings`, `/regions`, `/devices`, `/sessions`, `/audit-log`, `/push-notify`, `/qr-settings`, `/report-notify`, `/sales-staff`, `/install`.

Tài xế: `/driver`, `/driver/ban-hang`, `/driver/giao-hang`, `/driver/khach-hang`, `/driver/phieu-thu-vo`, `/auth/driver`.

Public: landing `public/landing.html` khi host không phải admin/driver.

## Component

Không có thư viện component React. Khung dựng bằng `public/js/layout.js` (`getHeader`, `getBottomNav`, `getContent`). Nút, thẻ, modal nằm trong `unified.css` (`.btn`, `.card`, `.modal-sheet-v2`). Cổng tài xế có hệ riêng `.ds-btn`, `.ds-card` trong `driver-system.css`.

## Vấn đề thiết kế (trước khi sửa trong phiên này)

1. Hai ngôn ngữ màu cùng lúc: token v9 hổ phách, nhưng nhiều chỗ còn vàng Binance `#FCD535` / `#F0B90B` (splash, login, icon dashboard, driver).
2. `login.css` ghi “Binance Design System” và font Inter trên nút đăng nhập.
3. `views/delivery.html` dùng nền `#0f0f1a` và xanh `#3b82f6`, không dùng token. Font hệ thống, không phải Be Vietnam Pro.
4. Comment trong `unified.css` vẫn nói “Binance Finance”.
5. Nút `.btn-primary:hover` có glow `rgba(240, 185, 11)`.
6. Chưa có token `--brand-primary` navy theo nhận diện Tây Ninh Bia Tươi. Accent đang kiêm luôn màu nút.

## Vấn đề UX

1. Shell khoá `max-width: 500px` cả trên desktop, nên dashboard và báo cáo luôn là một cột điện thoại ở giữa màn hình.
2. Bottom nav 5 mục, nhãn “Home” / “KH” / “Bán” viết tắt. Các màn kho, vỏ, nợ, giao hàng không có trong nav — phải đi từ dashboard.
3. POS có layout hai cột (`.sales-layout`) nhưng bị shell 500px bóp lại.
4. Trang giao hàng admin là một file style inline, khác hẳn phần còn lại.

## Responsive

Breakpoint rải rác: 360, 480, 500, 640. Không có thang desktop. Bottom nav và footer nhập hàng cũng `max-width: 500px`.

## Accessibility

- Đã có `lang="vi"`, một số `aria-label` trên header, nút theme.
- Nút header `.theme-toggle-btn` không đặt min 44px (home thì có).
- `.btn` cao 48px — tốt cho POS.
- Vàng `#FCD535` trên trắng không đạt AA (đã được test `theme_contrast` chặn ở token, nhưng hex cũ còn ngoài token).
- `transition` trên `*` gây repaint rộng, khó cho người chọn reduced motion.
- Trạng thái nhiều chỗ chỉ đổi màu nền.

## Performance

- `* { transition: background, border, shadow, color }` trên mọi phần tử trong `unified.css`.
- `unified.css` rất lớn, mỗi trang admin tải gần như toàn bộ.
- Chart.js và Fuse.js (CDN) trên dashboard.
- Service worker cache CSS. Đổi file mà không đổi nội dung hash sẽ không tới client — server đã redirect theo content-hash (`src/http/appMiddleware.js`).

## Rủi ro khi refactor

- Đổi `--accent` làm vỡ `tests/theme_contrast.test.js` và mọi chỗ dùng accent làm chữ.
- Nới `max-width` làm footer cố định và modal lệch nếu không nới cùng nhóm.
- Gắn `unified.css` vào trang tài xế hoặc trang giao hàng có style riêng dễ đè class `.btn`, `.card`.
- `views/delivery.html` chứa `{{DELIVERY_DATA}}`. Xoá placeholder làm hỏng trang.
- Không đụng API, migration, Dexie schema, service worker logic.

## Ngoài phạm vi phiên này

BeerZaloHub (`D:\BeerZaloHub`) là app khác, không nằm trong design system của POS.
