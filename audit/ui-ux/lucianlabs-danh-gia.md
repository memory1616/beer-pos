# Đánh giá tận dụng element từ lucianlabs.dev cho Beer POS

Ngày khảo sát: 2026-12-26
Nguồn: https://lucianlabs.dev/ và gallery https://lucianlabs.dev/uxui-prompt/
Cách khảo sát: tải HTML/CSS/JS công khai của trang và đọc trực tiếp (trình duyệt nhúng trong IDE không nạp được trang ngoài). Chưa chụp màn hình lucianlabs.dev bằng trình duyệt, nên bản này là đánh giá theo mã nguồn, không phải chấm điểm hình ảnh.

## Kết luận nhanh

Thứ đáng mượn nhất từ lucianLabs không phải màu hay font, mà là **cấu trúc tương tác**: filter dạng viên thuốc có `aria-pressed`, search có số kết quả và nút xóa, empty state có nút hành động, nút "sao chép" báo thành công rồi tự trả lại nhãn cũ, tải thêm từng đợt mà vẫn giữ focus, và gallery 480 mẫu có ô xem trước theo từng theme sáng/tối.

Beer đã có sẵn nền tốt: `.ds-status`, `.ds-num`, `.text-money` (tabular-nums), `.empty-state`, toast trong `public/js/toast.js`, modal `.modal-sheet-v2`, và filter `.app-filter-btn` ở `views/report.html`. Phần nên làm là chuẩn hóa và áp dụng rộng các pattern trên bằng token Beer, không bê nguyên CSS.

## Nên tận dụng (theo thứ tự ưu tiên)

### P0 — Rủi ro thấp, không đổi logic

1. **Filter chip viên thuốc + `aria-pressed`** (trang chủ `.filters`, gallery `.g-seg`)
   - Đã có mẫu trong Beer: `.app-filter-btn[data-filter]` ở `views/report.html`.
   - Chuẩn hóa thành một class dùng chung bằng `var(--…)` (nền `--bg-hover`, viên đang chọn dùng `--brand-primary`, chữ `--on-brand-primary`), áp dụng cho `debts.html`, `customers.html`, `stock.html`, `kegs.html`.
   - Điều kiện: chiều cao tối thiểu 44px (`--touch-min`). Viên thuốc của lucianLabs ở điện thoại chỉ 7–8px padding theo chiều dọc — dưới chuẩn chạm của Beer nếu bê nguyên.

2. **Search có số kết quả + nút xóa + empty state xóa lọc** (gallery `.g-search`, `.g-empty`)
   - Beer đã có `type="search"` ở `customers.html`, `devices.html`, `delivery-recon.html` và fuzzy search ở POS (`public/js/fuzzy-search.js`).
   - Bổ sung: đếm kết quả bằng số tabular-nums (`12px` → `--text-xs`, đã có `--font-mono`/`.ds-num`), nút xóa hiện khi có chữ, empty state ghi rõ "Xóa bộ lọc" thay vì khung trắng (đúng luật trong `COMPONENTS.md`).
   - **Không** đặt thanh search cố định nổi ở đáy màn hình như gallery: sẽ đè lên bottom nav 60px và ô tổng tiền sticky của POS. Đặt sticky ngay dưới header trong trang, hoặc trong toolbar của danh sách.

3. **"Xem thêm" từng đợt + giữ focus** (`front.js`: `more`, tăng `limit` thêm 5 mỗi lần, focus phần tử vừa hiện)
   - Hợp với `audit-log.html` và các danh sách lịch sử dài.
   - Không áp dụng cho POS: bán hàng cần quét nhanh, tải thêm theo đợt sẽ làm chậm thao tác nhập.

### P1 — Cải thiện thao tác sao chép và hướng dẫn

4. **Nút sao chép 1 chạm, có phản hồi và fallback thủ công** (`front.js` `[data-copy]`)
   - lucianLabs: bấm → nhãn đổi thành "đã sao chép" → 1,8 giây sau trả lại; nếu clipboard lỗi thì bôi chọn chữ trong khối mã để người dùng Ctrl+C.
   - Rất hợp với `install.html` (lệnh cài PWA), `qr-settings.html` (link QR), `report-notify.html` (chuỗi cấu hình Zalo): sao chép bằng `navigator.clipboard`, lỗi thì fallback chọn text, thành công thì `toast.js`.
   - Đây là pattern "mượn nguyên ý tưởng, viết lại bằng JS thuần + token Beer".

5. **Khối `<details>` gập/mở cho phần hướng dẫn** (trang chủ `details/summary`, dấu `+` xoay 45° khi mở)
   - Dùng cho phần hướng dẫn dài trong `install.html`, `push-notify.html` để màn hình gọn mà vẫn tìm được chữ.
   - Giữ nguyên mẫu Beer hiện có, chỉ học cách trình bày "ihmm".

### P2 — Nâng cấp trang mẫu nội bộ, không đụng vận hành

6. **Gallery ô xem trước có "sân khấu" sáng/tối riêng từng ô** (`.g-tile`, `.g-stage[data-theme]`, nút mặt trăng/mặt trời trên từng thẻ)
   - Đây là nơi tận dụng đẹp nhất: trang mẫu `/design-system/index.html` hiện chỉ xem component trong một theme. Học cách lucianLabs cho từng thẻ tự chuyển sáng/tối để người soát giao diện so sánh ngay trên cùng màn hình, kể cả cỡ 390px và 1440px theo luật `visual-quality.mdc`.
   - Kèm theo: thẻ chỉ hiện nút "mở lớn" khi hover/focus (`:focus-visible` phải thấy), tiêu đề 1 dòng cắt bằng ellipsis, dòng phụ dùng tabular-nums — áp dụng cho lưới sản phẩm mẫu, không áp trực tiếp vào POS vì POS cần hiện giá và số lượng rõ ràng hơn.

7. **Modal chi tiết kiểu gallery** (`.g-dlg`: nhãn nhỏ (kicker) + tiêu đề lớn + thanh segmented chọn "Prompt/Code" + khối mã + chân modal có nút hành động)
   - Chỉ mượn **cấu trúc**: nhãn nhỏ phía trên tiêu đề đã có sẵn mẫu `.dsh-section-title`; segmented thì lấy từ mục 1.
   - Modal của Beer đã có `.modal-sheet-v2`; không thay khung. Bài học kèm theo từ chính lucianLabs (bài "gallery-dialog-jank" và chú thích trong CSS): **không dùng `backdrop-filter` toàn màn hình** vì gây giật khi nội dung phía sau chuyển động — Beer nên giữ nền mờ đặc hiện tại (`--modal-overlay-bg`).

8. **Chi tiết nhỏ đã khớp với Beer, giữ nguyên hoặc soi lại cho đủ**
   - Liên kết "bỏ qua menu" hiện khi focus: Beer đã có `.ds-skip` trong `design-system.css`.
   - `scroll-padding-top` cho anchor dưới header dính: Beer đã có vùng cuộn cố định theo `--header-height` trong `design-system.css` — kiểm tra khi thêm anchor mới.
   - Chuyển động vào cảnh `arrive` (nhích lên 8px, mờ dần) và tôn trọng `prefers-reduced-motion`: Beer đã có `--transition-fast/normal/slow`, `--ease-out` và tắt chuyển động khi `reduce`. Không thêm keyframes mới khi chưa có nhu cầu rõ.
   - Số liệu canh cột bằng tabular-nums: Beer đã có `.ds-num`, `.text-money`. lucianLabs cũng dùng cho thời gian và số đếm — nhất quán, không cần đổi.

## Không nên bê sang (sẽ phá design system hoặc luật hiện hành)

| Phần của lucianLabs | Vì sao không dùng nguyên |
|---|---|
| Font Fraunces + Pretendard | Beer giữ Be Vietnam Pro (`--font-family`). Đổi font là đổi token, phải cập nhật `CHANGELOG.md` + test — không đáng cho giá trị mang lại. |
| Màu xanh dương chủ đạo `#234ff4`, lime `#d7fa68`, nền pastel `#dbeaff/#ffead1/#ece5ff` | Trái token có sẵn (navy `--brand-primary`, vàng `--brand-accent`, hổ phách `--accent`). Thêm hex mới trong view/CSS màn hình bị cấm, `npm run lint:ui` sẽ báo. |
| Hero chữ lớn `clamp(44px, 5.15vw, 74px)` kiểu tạp chí | Màn hình Beer là công cụ vận hành trong shell 500px/720px/1120px, ưu tiên đọc số tiền/công nợ nhanh. Chữ tiêu đề chuẩn là `--text-xl` (20px). |
| Nút viên thuốc cao 42–48px, `border-radius: 999px` tràn lan | Dưới chuẩn chạm 44px ở cỡ điện thoại; bo tròn lớn cũng lệch `--radius-md`. |
| Hover: ảnh phóng 1,06 lần, biểu tượng "mở ngoài" trượt 2px, ảnh mèo `drop-shadow` phát sáng ban đêm | Design system cấm glow/pulse trên nút chính; phóng ảnh gây giật, chính lucianLabs có bài viết về việc gallery bị khựng. |
| Lưới 3 cột "art" tỉ lệ 1.9 cho trang bán hàng | Lưới sản phẩm POS (`.sales-products`) cần giá, số lượng, tồn kho — thẻ ảnh trống không đáp ứng. |
| Chuyển đổi KR/EN, blog, phim PromptFilm | Ngoài phạm vi POS nội bộ tiếng Việt. |
| Nút "sao chép prompt cho Claude/Codex", tải file mã | Chỉ hợp trang mẫu nội bộ (mục 6). Không đưa vào màn hình vận hành. |

## Bài học hiệu năng đáng học ngang qua

- Gallery dùng `contain: layout paint`, `pointer-events: none` trên sân khấu xem trước, và `IntersectionObserver` để chỉ chạy mẫu khi thẻ vào màn hình, dừng khi ra ngoài.
- Áp dụng cho Beer: dashboard và POS không chạy animation nền vô hạn; khi thêm mẫu động vào trang `/design-system/` thì chỉ chạy khi thẻ hiển thị. Đây cũng là lý do `ANIMATION_GUIDELINES.md` cấm gắn `transition` lên selector `*`.

## Đề xuất thứ tự triển khai

1. P0: chuẩn hóa filter chip (từ `.app-filter-btn` sẵn có) → áp cho debts/customers/stock/kegs.
2. P0: bổ sung đếm kết quả + nút xóa + empty state "Xóa bộ lọc" cho các ô search danh sách.
3. P1: nút sao chép 1 chạm + fallback + toast cho `install.html`, `qr-settings.html`, `report-notify.html`.
4. P2: làm mới `/design-system/index.html` theo kiểu gallery (sân khấu sáng/tối từng thẻ) để soát giao diện.
5. Sau mỗi thay đổi nhìn thấy được: mở local ở 390px và 1440px, cả sáng và tối, chạy `npm run lint:ui` và `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`. Ảnh soát để ở `audit/ui-ux/screenshots/`, không chụp dữ liệu khách thật.

## Nguồn đã đọc

- Trang chủ: https://lucianlabs.dev/ (HTML + `front.css` + `front.js`)
- Gallery UX/UI 480 mẫu: https://lucianlabs.dev/uxui-prompt/ (CSS/JS của gallery)
- Đối chiếu nội bộ: `public/css/tokens.css`, `public/css/design-system.css`, `docs/design-system/COMPONENTS.md`, `docs/design-system/ANIMATION_GUIDELINES.md`
