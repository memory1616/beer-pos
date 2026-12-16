# Bottom Navigation — iPhone

Ngày kiểm tra: 16/12/2026. Máy đo: Chrome for Testing (Playwright), không phải máy iPhone thật. Safe area được giả lập bằng biến `--safe-area-top: 47px` và `--safe-area-bottom: 34px`.

## Nguyên nhân gốc

Bottom nav admin là `nav.bottomnav`, do `getBottomNav()` trong `public/js/layout.js` tạo ra. CSS nằm ở `public/css/unified.css` và vùng cuộn nằm ở `public/css/design-system.css`. `public/css/bottomnav.css` chỉ gắn với trang giao hàng, không phải Home hay Kho.

Trên Home và Kho có thêm một thanh dính đáy: `.quick-bar` và `.import-footer`. Cả hai đều `position: fixed`. Nav cũng `position: fixed; bottom: 0` và đã cộng safe area một lần:

- chiều cao nav = `--bottomnav-height` (60px) + `--safe-area-bottom`
- `padding-bottom` của nav = `--safe-area-bottom`

Hai thanh kia cộng safe area lần nữa, và vùng cuộn lại chừa một khoảng cố định không khớp chiều cao thật của thanh:

| Thanh | Offset cũ | Padding cũ | Vùng cuộn chừa thêm |
| --- | --- | --- | --- |
| Quick bar (Home) | `bottom: nav + env(safe-area-inset-bottom)` | `max(8px, env(...))` | 76px (`--quickbar-height`) |
| Nhập kho | `bottom: nav + env(...)` | `12px + env(...)` | 128px |
| Ô tổng tiền (Bán) | `bottom: nav + safe + 8px`, `translateX(-50%)` | — | 128px |

Trên Chrome (safe area = 0) số đo trước khi sửa hết khe:

- Home 390×844: vùng cuộn kết thúc ở y=708, quick bar từ 715 đến 784, nav từ 784. Khe giữa nội dung và thanh là 7px. Thanh chạm nav.
- Kho 390×844: vùng cuộn kết thúc ở y=656, footer từ 676 đến 784. Khe be giữa nội dung và footer là 20px.

Trên iPhone, `env(safe-area-inset-bottom)` khoảng 34px bị cộng cả vào `bottom` của thanh (nav đã chiếm đúng khoảng đó) và vào `padding-bottom` bên trong thanh. Kết quả là một dải trống giữa nút và icon menu. `translateZ(0)` trên nav và `transform` trong animation `.page-enter` còn biến vùng cuộn thành containing block, nên `position: fixed` trên WebKit có thể không bám viewport.

`#importFormCard` còn `padding-bottom: 140px + env(...)`, một khoảng đệm thứ hai cho cùng một footer.

## Cách sửa

Safe area chỉ còn trên `.bottomnav`. Quick bar và footer nhập kho vẫn cố định, nhưng `bottom` bằng đúng chiều cao nav (đã gồm safe area), không cộng `env()` lần nữa và không có padding safe area bên trong.

`layout.js` đo `offsetHeight` của thanh đang `position: fixed` và ghi vào `--docked-bar-height`. Vùng cuộn kết thúc đúng mép trên thanh đó. Trang không có thanh này giữ chiều cao 0, nên mép dưới vùng cuộn trùng mép trên nav.

Animation vào trang chỉ còn opacity. Nav bỏ `will-change` và `translateZ(0)`.

Khi chiều cao viewport dưới 600px (bàn phím), footer nhập kho trở lại trong nội dung (`position: static`) và `--docked-bar-height` về 0, để không đè ô nhập.

## File đã sửa

- `public/css/unified.css`
- `public/css/design-system.css`
- `public/js/layout.js`
- `views/dashboard.html` — bỏ `padding-bottom: 16px` inline trên `#contentSection`

Không đổi đơn hàng, kho, công nợ, API, database hay sync.

## CSS trước và sau

Quick bar, trước:

```css
bottom: calc(var(--bottomnav-height) + env(safe-area-inset-bottom, 0px));
padding: 8px 16px;
padding-bottom: max(8px, env(safe-area-inset-bottom, 8px));
```

Sau:

```css
bottom: calc(var(--bottomnav-height) + var(--safe-area-bottom));
padding: 8px 16px;
```

Footer nhập kho, trước: `padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px))` và `bottom` cộng `env()`. Sau: `padding: 12px 16px`, `bottom` chỉ bằng chiều cao nav.

Vùng cuộn Home, trước: `bottom: calc(nav + 76px + safe)`. Sau: `bottom: calc(nav + safe + var(--docked-bar-height, 0px))`, `padding-bottom: 0`.

Vùng cuộn Kho, trước: `bottom: calc(nav + 128px + safe)`. Sau: cùng công thức với Home, vì `--docked-bar-height` là chiều cao thật (108px trên fixture này).

## Screenshot

Thư mục: `audit/ui-ux/screenshots/bottom-nav/`.

- `before/` — Chrome 390×844, safe area chưa áp được (token bị `tokens.css` ghi đè). Home khe 7px, Kho khe 20px.
- `after/` — sau khi sửa, safe area 0.
- `safe/` — sau khi sửa, safe area 34px.

Số đo sau khi sửa, Home và Kho, mọi cỡ đã chạy: mép dưới thanh = mép trên nav, mép dưới vùng cuộn = mép trên thanh. Chênh lệch 0px. Không tràn ngang.

Với safe area 34px, nav cao 94px và `padding-bottom` 34px. Quick bar vẫn padding 8px, footer nhập kho vẫn 12px. Không có safe area thứ hai.

## Viewport đã kiểm tra

| Viewport | Home | Kho |
| --- | --- | --- |
| 390×844 | khe 0 | khe 0 |
| 393×852 | khe 0 | khe 0 |
| 430×932 | khe 0 | khe 0 |
| 375×812 | khe 0 | khe 0 |
| 1440×900 | khe 0, thanh và nav cùng rộng 1120px | khe 0 |

Cùng bộ trên, thêm lần giả lập safe area 34px. Khe vẫn 0.

Trạng thái:

- Mở trang và cuộn cuối: khe vẫn 0. Cuối lịch sử nhập kho nằm trên footer (đáy lịch sử y=660, footer bắt đầu y=676). Phần 16px còn lại là margin của card, không phải khe giữa footer và nav.
- Bàn phím: viewport 390×420. Footer nhập kho về `position: static`. Vùng cuộn chạm nav. Nút nhập kho nằm trong nội dung, không đè vùng nhìn thấy.
- Chuyển tab: mở Home, Kho, Khách hàng, Bán hàng, Báo cáo. Bấm tab KH từ Kho tới `/customers`.
- Modal thêm sản phẩm trên Kho mở phủ lên footer và nav.
- Khách hàng và Báo cáo không có thanh phụ: mép vùng cuộn trùng mép nav (y=784, và y=750 khi có safe area 34px).

## Regression

- `npm run lint:ui` — đạt.
- `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/dashboard-hub-order.test.js` — 25/25 đạt.
- Bán hàng điện thoại: ô tổng tiền nằm trong vùng cuộn, đáy chạm nav. Desktop 1440: ô tổng tiền ở cột phải, không phải thanh đáy. Đây là layout lưới sẵn có từ 1024px.
- Trang giao hàng vẫn dùng `bottomnav.css` riêng, không nằm trong shell admin này.

## Còn lại

- Chưa chụp trên iPhone thật. Safe area là biến CSS, không phải `env()` do iOS cấp.
- Bàn phím được giả lập bằng viewport thấp, không phải bàn phím iOS.
- `layout.js` theo dõi DOM để đo lại chiều cao thanh. Trang có danh sách dài sẽ đo lại vài lần khi render. Không đổi số liệu nghiệp vụ.
