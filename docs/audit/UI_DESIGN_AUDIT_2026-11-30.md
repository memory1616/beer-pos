# BeerPOS — Audit thiết kế UI (Unslop pass)

Ngày: 2026-11-30 · Phạm vi: toàn bộ Admin app + Cổng Tài xế + Landing
Cách đo: chạy app thật (`node server.js`, cổng 3999), đăng nhập thật, đo `getComputedStyle` /
DOM trên `/`, `/sale`, `/customers`, `/stock`, `/report`, `/login` + đọc mã nguồn
`views/`, `public/css/`, `public/js/`.

**Kết luận ngắn:** Đây là **heavy slop**. Không phải "vài chi tiết cần polish" — mà là
một bộ template giao diện chung (Binance/Inter/emotion-emoji/pill) chồng lên một
nghiệp vụ rất cụ thể (bia tươi Tây Ninh, vỏ bình, tủ, giao dở, công nợ).

---

## 1. Thiết kế hiện tại

### 1.1. Kiến trúc hiển thị
- **Không có framework.** HTML tĩnh + `innerHTML` + `onclick` nội tuyến + jQuery-style.
  `public/js/layout.js` dựng shell (`getHeader`, `getContent`, `getBottomNav`).
- **Hai hệ thiết kế song song**, không hợp nhất:
  - `public/css/tokens.css` + `public/css/unified.css` (Admin, 187 KB) + `public/core/theme.css`
  - `public/css/driver-system.css` (90 KB) + `driver.css` (53 KB) — hệ riêng của Cổng Tài xế
- **26/32 view** load `unified.css`. 6 view load riêng (`delivery.html`, cả 5 view driver).
  `views/driver/sale.html` load **cả hai** → cascade chồng nhau.

### 1.2. Palette (đã khai báo là "Binance Finance System")
`tokens.css` tự mô tả là *"Binance Finance System"* — palette crypto, không phải phân phối bia.

| Token | Giá trị | Ghi chú |
|---|---|---|
| `--accent` | `#FCD535` | Vàng Binance, dùng làm màu thương hiệu |
| `--bg-primary` | `#0B0E11` | Đen xanh lạnh (crypto) |
| `--bg-card` | `#1E2329` | |
| `--text-secondary` | `#848E9C` | Xám lạnh |
| `--success` | `#0ECB81` | Xanh crypto |
| `--danger` | `#F6465D` | Đỏ crypto |
| `--info` | `#3B7AFE` | Xanh dương crypto |
| `--color-promotion` | `#B66CFF` | **Tím** — dùng cho khuyến mãi |

Light mode: `#F8FAFC` / `#FFFFFF` / `#E2E8F0` — đúng bộ **Stripe** màu lạnh.
=> Toàn bộ nền, viền, chữ **không mang bất kỳ sắc nào của ngành bia**. Màu chỉ xuất hiện ở nút chính.

### 1.3. Typography
- `--font-family: 'Inter', system-ui` — nhưng **không có file font Inter nào trong repo**.
  12 file `.woff2` chỉ là **Be Vietnam Pro**, và file `be-vietnam-pro.css` **chỉ được load
  bởi `public/landing.html`** — không view nào của app dùng.
  => Toàn app thực tế chạy trên **font hệ thống** (`system-ui` → Segoe UI / SF Pro).
  `document.fonts` rỗng; `getComputedStyle(body).fontFamily` trả `Inter, system-ui…` nhưng
  Inter không tồn tại nên bị fallback.
- **7 cỡ chữ**: 10, 11, 12, 13, 13.33, 14, 16, 17, 18, 20, 22 px (đếm trên dashboard: 11 giá trị).
- **5 bậc weight**: 400 (280 el), 500 (22), 600 (93), 700 (55), 800 (8). Không có 900 ở Admin.
- 22 phần tử `text-transform: uppercase` (`.kpi-card-label`, `.sale-section-label`, `.section-title`).
- **16 chỗ `letter-spacing` âm** (`-0.5px`, `-0.6px`, `-0.28px`) — trên số tiền và KPI.

### 1.4. Icon
- **Không có thư viện icon nào.** 0 `feather`, 0 `lucide`, 0 `bootstrap-icons`. Chỉ 5 `<svg>` thủ công trong toàn bộ 32 view.
- **524 emoji** nằm trong view (UTF-16 surrogate pairs): `debts.html` 86, `customer-detail.html` 90,
  `sales-staff.html` 40, `report.html` 37, `dashboard.html` 41.
- Dashboard: **40 emoji** chạy trong `innerText` — 28 loại khác nhau: 📞 ⚙ ⚠ 📦 💸 📈 🚚 🚪 💰 ⚡ 📒 👔 💳 🎁 🗺 📅 📨 📜 🔐 🔔 🥤 💵 🧊 🏠 👤 🍺 📊.
- Emoji làm **chức năng điều hướng**: `getBottomNav()` sinh nav từ `icon: '🏠' | '👤' | '🍺' | '📦' | '📊'`.
- Mỗi emoji render ở **font khác nhau, kích thước khác nhau** (22px nav vs 11px label vs 44px icon tile).

### 1.5. Layout & density
- **App shell cố định 500px**: `.page-content { max-width: min(500px, 100%) }`.
  Đo ở viewport 940px → nội dung chỉ **468px**, còn 472px trống bên phải.
  Trên desktop, toàn bộ app là **một cột hẹp lơ lửng**, không phải app desktop.
- `.kpi-grid` = `repeat(2, 1fr)`, gap 8px → ô KPI **214×** ~90px, chữ 10px uppercase.
- Card khách hàng (`.order-item`): **cao 273px / card**, padding 10px, radius 12px,
  shadow `rgba(0,0,0,.3) 0 2px 8px`. 5 nút hành động mỗi card (📍 ✏️ 💰 📦 ✏️Sửa vỏ).
  => 34 khách = 9.282px cuộn; người dùng phải vuốt rất xa để quét danh sách.
- **725 attribute `style=""` inline** trong `views/` (dashboard 112, debts 131, sales 86, customer-detail 58)
  + **92 trong `public/js/`** (sales.js 31, product-grid.js 13).
  => Không thể thay đổi hệ thống bằng 1 lần sửa token.

### 1.6. Motion
- `transition: all` × 61 (10 trong `unified.css`, 5 `customers.html`, 6 `debts.html`, 6 `qr-settings.html`…).
- `transition: all 0.15s ease` ngay trên `.product-card` (`product-grid.js:172`).
- `animate-pulse` vô hạn ở skeleton; `logoPulse` 3s **vô hạn** làm logo đăng nhập "thở" (`login.css:101`).
- `dotBounce` 3 chấm nhảy vô hạn ở splash (`dashboard.html:64`).
- `filter: brightness(1.1)` + glow shadow `rgba(252,213,53,.4)` khi hover `.bn-fab`.

---

## 2. Các vấn đề thiết kế (theo nhóm dấu hiệu AI)

### 2.1. Màu & bề mặt
| # | Vấn đề | Chỗ |
|---|---|---|
| C1 | **Gradient vân nâu/vàng-tím rải rác**: `linear-gradient(135deg, gold, gold-deep)` ở 12 chỗ trong `landing.css` | `landing.css` 157, 187, 300, 464, 539, 603, 720, 754, 978 |
| C2 | **Gradient text** (chuẩn dấu hiệu AI) | `landing.css:250` (hero h1 `.accent`), `landing.css:416` (`.vol-num`), `driver-system.css:1190` (`.ds-auth__brand-title`) |
| C3 | **Radial color wash** làm nền | `landing.css:218-219`, `410`, `651` |
| C4 | **Glow shadow màu** | `unified.css:1047` `0 0 12px rgba(252,213,53,.15)`, `2036` `rgba(252,213,53,.4)`, `login.css:99,105,260` |
| C5 | **Gradient "surface" giả** (trong 1 neutral — vẫn là slop) | `driver-system.css:119` `--ds-grad-surface` |
| C6 | **11 màu accent khác nhau trên 11 card cùng lưới** (tím, xanh lá, xanh dương, xanh sky, xám, đỏ, cam) → không có điểm nhấn nào nổi | `dashboard.html:654-701` |
| C7 | **Tím làm màu "khuyến mãi"** — màu của hệ crypto, không liên quan gì ngành bia | `tokens.css:222` `--color-promotion: #B66CFF` |
| C8 | **Vàng accent trên nền sáng không đủ tương phản**: `#FCD535` trên `#FFFFFF` = **1.43:1**, trên `#F8FAFC` = **1.36:1** (cần 4.5:1). Vàng chỉ đạt 13.55:1 ở theme tối | đo bằng `getComputedStyle` |
| C9 | **`--text-disabled` trên nền sáng = 2.56:1** (dưới 4.5:1) | `tokens.css:262` |

### 2.2. Chữ
| # | Vấn đề | Chỗ |
|---|---|---|
| T1 | **Font không tồn tại**: khai `--font-family: Inter` nhưng repo không có Inter; app chạy font hệ thống | `tokens.css:88` |
| T2 | **Font đẹp có sẵn bị bỏ không**: Be Vietnam Pro (12 file woff2, đủ 6 weight) chỉ dùng ở landing | `public/fonts/be-vietnam-pro.css` |
| T3 | **11 cỡ chữ** trên 1 màn hình | đếm `getComputedStyle` trên dashboard |
| T4 | **22 label uppercase + tracking 0.6–0.8px** (`.kpi-card-label`, `.sale-section-label` "KHÁCH HÀNG", "SẢN PHẨM") | `unified.css:4355`, `5815` |
| T5 | **16 `letter-spacing` âm** trên chữ nhỏ và số tiền | `unified.css:289-291, 1178, 1797, 2000` |
| T6 | **Weight 800 lặp lại** cho mọi con số → không còn chỗ nhấn mạnh | `kpi-card-value`, `.text-money`, `.money .value` |
| T7 | **`italic` dùng làm nhấn** | `dashboard.html` (`text-muted italic` cho "Chưa có dữ liệu hôm nay") |
| T8 | **Số tiền thiếu `tabular-nums` ở nhiều nơi**; format tiền thiếu nhất quán giữa `Format.money` (`1.000.000 đ`), `fmtVNDShort` (`24.0K`), `numfmt` (dấu phẩy `1,000,000`) | `format.js:20`, `report.html:587`, `numfmt.js:59` |

### 2.3. Icon
| # | Vấn đề | Chỗ |
|---|---|---|
| I1 | **524 emoji** dùng như icon hệ thống | 26 view |
| I2 | **Emoji trong label** ("💰 Doanh thu", "📦 Bán ra", "⚡ Tùy chỉnh ô hiển thị") | `dashboard.html:1034-1194` |
| I3 | **Emoji trong pill/count**: "⚠️ Cảnh báo doanh số **10** ▼" | `dashboard.html` |
| I4 | **Emoji trong placeholder** (`🔍 Tìm khách hàng...`) và trong option (`🗺️ Tất cả khu vực`) | `sales.html:300`, `customers.html` |
| I5 | **Emoji trong empty state** (`<div style="font-size:32px">📦</div>`) | `report.html:819` |
| I6 | **Icon tile 44px với emoji 22px** → 11 màu nền khác nhau, không thuộc bộ icon nào | `dashboard.html:644-665` |
| I7 | **Không có bộ icon line nào** để thay thế → cần thêm dependency hoặc sprite SVG nội bộ | — |

### 2.4. Khoảng cách & bố cục
| # | Vấn đề | Chỗ |
|---|---|---|
| S1 | **Card quá cao**: khách hàng 273px/card; danh sách 34 khách dài 9.282px | `.order-item` |
| S2 | **Padding lệch nhịp**: 25 tổ hợp padding khác nhau trên 1 màn hình, gồm `7/12/7/12`, `11/14/11/14`, `1/6/1/6`, `10/10/10/10`, `12/16/12/16` | đo `getComputedStyle` |
| S3 | **Gap lẫn 3 hệ**: `2px` (23 nơi), `6px` (1 nơi), `8px` (46 nơi), `10px` (13 nơi), `12px` (7 nơi) | đo |
| S4 | **Scale spacing token không ai dùng**: có `--space-1..8` nhưng view viết `mb-2` `mb-3` `mt-2` `px-1` rải rác → không thống nhất với hệ token | `unified.css:112-124` |
| S5 | **725 inline style** phá vỡ hệ thống → mọi "design system" hiện tại chỉ áp dụng được ~50% | 26 view + 12 file JS |
| S6 | **App desktop bị bóp còn 500px**, 472px trống bên phải ở màn 940px | `.page-content` |
| S7 | **5 nút hành động/icon trên 1 dòng khách** → 5 vùng chạm 44px cạnh nhau, dễ bấm nhầm | `.customer-card-head` |

### 2.5. Thành phần
| # | Vấn đề | Chỗ |
|---|---|---|
| P1 | **Badge "PRO"** trong splash screen | `dashboard.html:59` |
| P2 | **Mọi thứ đều là pill**: 11 chỗ `border-radius: 9999px` | `unified.css` 761, 1017, 1939, 2019, 2053, 2060, 2125, 2697, 3501, 3620, 4914 |
| P3 | **Badge số lượng bo tròn, có shadow đen, nổi ra ngoài card** (`top:-4px; right:-4px`) | `product-grid.js:184-198` |
| P4 | **Chart 2 series fill+đường, tension 0.4, điểm bo tròn, không có trục rõ** → 2 vùng màu chồng nhau | `report.html:748-809` |
| P5 | **Huy hiệu xếp hạng gold/silver/bronze** — màu kim loại cho bảng xếp hạng bán chạy | `unified.css:4470-4472` |
| P6 | **Stat card không có chiều sâu dữ liệu**: KPI chỉ là số + label, không so sánh kỳ trước | `.kpi-card` |
| P7 | **Logo là icon gradient 3D** (ly bia gradient + glow radial + bọt tròn) — đúng dấu hiệu "logo AI" | `public/icons/src/app-icon.svg` |

### 2.6. Chữ nội dung
| # | Vấn đề | Chỗ |
|---|---|---|
| X1 | **Placeholder quá dài + emoji**: "🔍 Tìm khách hàng..." | `sales.html:300` |
| X2 | **CTA lặp 11 lần "Mở ›"** trên 11 card → không phân biệt được | `dashboard.html:1080-1172` |
| X3 | **"Không có chi phí hôm nay"** vs "Chưa có dữ liệu hôm nay" vs "Không có chi phí" — 3 kiểu empty state khác nhau cho cùng 1 ý | `dashboard.html` |
| X4 | **Nhãn viết tắt không chuẩn**: "KH", "Kho", "Bán", "Báo Cáo" (Title Case lẫn với viết tắt) | `layout.js:79-83` |

---

## 3. Hướng thiết kế đề xuất

> Dựa trên: BeerPOS là **phần mềm phân phối bia tươi & bán hàng cho quán** ở Tây Ninh —
> bán theo **vỏ bình (keg)** và **tủ lạnh**, giao dở qua **Zalo**, **công nợ thuê bao**,
> chạy trên điện thoại của chủ quán, nhân viên bán hàng và tài xế giao hàng.

### Product
Phần mềm quản lý bán bia tươi theo vỏ: chủ quán bán cho quán bar, nhân viên giao hàng
và tài xế chạy xe đưa vỏ và thu vỏ mỗi ngày, tất cả trên điện thoại.

### Character
**Nồng, chắc, khô** — không phải "clean modern". Màu của bia, của kim loại thùng,
của giấy giao nhận tay, của sơn xe tải. Tối giản kiểu công nghiệp, không kiểu startup.

### World
**Kho bia & thùng nhôm giữa trưa.** Bề mặt: nhôm xướt, nhựa thùng, giấy giao nhận,
bọt bia, nắp thùng. Tông lạnh-trung tính hơi xám xanh (tủ lạnh), accent lấy từ
**hổ phách bia** — không phải vàng crypto `#FCD535` mà là hổ phách ấm đã bão hoà
(`#B25E12` family) để đạt tương phản AA trên nền sáng.

### Moments (chỗ nhận màu)
1. **Thẻ vỏ bình** (keg): một "vỏ" được vẽ bằng code — hình trụ nhôm với dải màu
   riêng cho trạng thái (đang giữ / đã thu / hết), thay cho icon 📦.
2. **Bảng động tròn doanh thu 7 ngày** trên Báo cáo: một biểu đồ nét, một màu nhấn,
   nền lưới mờ, nhãn mono — thay cho chart 2 series fill chồng nhau.
3. **Dải trạng thái vỏ** (keg ledger) trên Sổ công nợ: mảng màu duy nhất.

### Signature
**"Số vỏ" làm trục của mọi màn hình.** Mỗi dòng khách, mỗi dòng đơn, mỗi ô KPI đều
có một cột số vỏ cố định, căn phải, `tabular-nums`, font mono. Người dùng nhìn bằng
**"còn bao nhiêu vỏ"** chứ không phải "còn bao nhiêu tiền" — tiền là thứ sau.
Đây là chi tiết mà chỉ hệ phân phối bia mới có.

### Hệ quả thiết kế (ưu tiên theo yêu cầu)

**Usability & tốc độ**
- Thay 5 icon-button mỗi dòng khách bằng **1 menu "…"** duy nhất → giảm 5 vùng chạm
  sai; các hành động chính (Sửa) lộ ra, phần còn lại vào menu.
- Bỏ "Mở ›" khỏi 11 card cài đặt → card trở thành hàng 44px, quét được 12 mục
  trong 1 màn thay vì 3 mục.
- Bỏ `transition: all` toàn cục → `transition-colors` / `transition-[transform,opacity]`.

**Mật độ thông tin**
- Card khách hàng: 273px → **72px** (tên · khu vực · số vỏ · nợ · nút chính).
  34 khách → 2.448px, nhìn 1 màn được ~10 khách thay vì 2.
- KPI: 4 ô `2×2` → **1 hàng 4 ô** trên mobile? Không — giữ 2×2 nhưng ô gọn 64px,
  chữ label 12px sentence case thay vì 10px uppercase.
- Sửa 725 inline style: đưa sang class trong `unified.css` theo nhóm
  (`.field`, `.field-label`, `.badge`, `.btn`, `.card`, `.row`). Làm từng đợt theo view.

**Mobile**
- Touch target tối thiểu **44px** cho mọi hành động chính (đang có 28px ở
  `qty-btn` trong `product-grid.js`, 32px ở `.topbar .actions`).
- Bottom nav: icon 22px + label 11px, nền blur 16px, shadow đen 40% → giữ 5 mục
  nhưng nền đặc, hairline trên, không blur (blur tốn pin trên Android giá rẻ).
- Header 56px: logo 30px + `header-version-text` (v2.2.0) chiếm chỗ → bỏ version khỏi header.

**Bảo toàn nghiệp vụ (không đổi)**
- Schema DB, routes, socket, sync queue, service worker, tất cả `id`/`data-permission`/
  `onclick` → giữ nguyên. Đổi **chỉ** phần hiển thị + class + token.
- `tests/dashboard-hub-order.test.js` khóa thứ tự 11 card hub → giữ nguyên thứ tự,
  chỉ đổi markup bên trong card.
- `tests/theme_contrast.test.js` khóa ngưỡng WCAG AA của card thưởng → mọi token mới
  phải qua bộ test này (hoặc cập nhật map khi đổi giá trị).
- `tests/brand_logo.test.js`, `asset_version.test.js`, `sw_*.test.js` → không đụng
  logic SW/versioning.

---

## 4. Đề xuất thứ tự thực hiện (chờ duyệt)

| Bước | Nội dung | Rủi ro |
|---|---|---|
| **P0 — Nền tảng token** | `tokens.css`: bảng màu mới (hổ phách AA trên light + gold trên dark), thêm font Be Vietnam Pro thật, thu scale còn 5 cỡ / 2 weight, chuẩn hoá radius lồng nhau | Thấp — `theme_contrast.test.js` phải pass |
| **P1 — Icon set** | Tạo sprite SVG nội bộ (`public/icons/sprite.svg`, ~24 icon line 1.5px), thay 524 emoji | Trung bình — chạm 26 view |
| **P2 — Shell & điều hướng** | Header gọn, bottom nav icon set, bỏ blur, chuẩn hoá touch target 44px | Trung bình |
| **P3 — Mật độ** | Card khách 273→72px, card hub → hàng 44px, bỏ "Mở ›", KPI gọn | Trung bình |
| **P4 — Chi tiết & chữ** | Bỏ uppercase/track/italic, `tabular-nums` toàn số tiền, 1 format tiền duy nhất, bỏ glow/gradient text, bỏ logo gradient | Trung bình |
| **P5 — Motion** | `transition: all` → transition cụ thể, bỏ animation vô hạn | Thấp |
| **P6 — Layout desktop** | Nới `.page-content` 500px → 1200px với sidebar ở ≥1024px, giữ 500px ở mobile | Cao — cần kiểm tra lại từng view |

**Đề xuất bắt đầu:** P0 + P1 + P2 + P3 (đây là phần mang lại 80% giá trị, độ rủi ro thấp–trung bình).
P4–P6 làm sau khi xác nhận hướng.

---

## 5. Câu hỏi cần chốt trước khi code

1. **Giữ hay đổi màu thương hiệu?** Hiện `--accent: #FCD535` (vàng Binance) chưa từng
   dùng ở logo thật (`brand/logo.png` là ly bia). Có thể giữ vàng (chỉ sửa để đạt AA ở light
   mode) hoặc chuyển sang hổ phám bia.
2. **Bao nhiêu màn hình là mục tiêu đợt này?** Toàn bộ 26 view, hay 5 màn hình
   dùng hằng ngày (Dashboard / Bán hàng / Khách hàng / Kho / Báo cáo)?
3. **Có được thêm dependency icon không?** (lucide ~50KB) hay dựng sprite SVG nội bộ (~3KB)?
4. **Desktop có cần bố cục 2 cột (sidebar) không?** Hiện toàn app là cột 500px.
