# Báo cáo cuối — Design System 1.0

Ngày: 2026-12-16. Ảnh chụp từ database tạm (khách mẫu trong seed), không phải dữ liệu vận hành.

## 1. Skill đã tìm thấy

- `frontend-design` — repo [anthropics/skills](https://github.com/anthropics/skills), trang [skills.sh](https://www.skills.sh/anthropics/skills/frontend-design). Hướng dẫn thẩm mỹ khi làm giao diện mới.
- `web-design-guidelines` — repo [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills). Rà accessibility theo guideline đã pin commit.
- `react-best-practices` — cùng repo Vercel. Dành cho React.

## 2. Skill đã cài

Không cài skill mới vào repo. Rule dự án nằm ở `.cursor/rules/design-system.mdc`, `frontend-engineering.mdc`, `visual-quality.mdc` và `AGENTS.md`.

## 3. Skill không cài, và lý do

| Skill | Lý do |
|---|---|
| frontend-design | Dễ đẩy agent ra khỏi token và font đang dùng. |
| web-design-guidelines | Hữu ích, nhưng chưa đọc hết file skill trước khi cài. Guideline đã được tóm vào rule trợ năng. |
| react-best-practices | App không phải React. |
| ui-ux-pro-max, impeccable | Không xác minh được repo chính chủ và SKILL.md trong phiên này. Không chạy script cài từ nguồn chưa đọc. |

Chi tiết: `docs/design-system/SKILL_REGISTRY.md`.

## 4. Browser automation

- Trình duyệt trong IDE không áp CSS của app (stylesheet bị redirect và nâng lên HTTPS).
- Chrome headless trên máy đã chụp được `/login`.
- `scripts/capture-ui-screens.js` dùng Chrome + `puppeteer-core` (không ghi vào `package.json`). Script đổi request `https://localhost` về `http://` vì CSP `upgrade-insecure-requests` làm `@import` của `tokens.css` lỗi SSL trên HTTP local.
- Playwright chưa thêm vào dependencies.
- Đăng nhập local bằng biến môi trường trên database `D:\Beer\.tmp-inspect\ds-visual.sqlite` (đã tắt server sau khi chụp). Không dùng tài khoản production.

## 5. Route đã mở

`/design-system/index.html` (sáng và tối), `/login`, `/dashboard`, `/sale`, `/kegs`, `/stock`.

`/design-system/index.html` là trang mẫu, số giả. Các route admin dùng seed (Quán Joe và vài quán mẫu), không phải khách thật.

## 6. Screenshot

18 file PNG trong `audit/ui-ux/screenshots/` (desktop, tablet, mobile, after-redesign). Không có bộ baseline trước khi sửa: phiên này sửa CSS rồi mới chụp được ảnh có token. Thư mục `baseline/` và `visual-regression/` chỉ có ghi chú.

Không tràn ngang trên các trang đã đo (`scrollWidth` không lớn hơn viewport).

## 7. Màn hình đã đụng tới

- Token và nút chính của mọi trang admin (file `design-system.css` được gắn vào 31 view).
- Login: nút navy, bỏ vàng Binance và font Inter trên nút.
- Dashboard: splash đổi chữ thương hiệu và bỏ vàng `#FCD535` trên vài icon nội bộ. Không viết lại layout dashboard.
- Trang giao hàng admin (`views/delivery.html`): bỏ nền `#0f0f1a`, dùng token, nút cao 44px. Không đổi script `{{DELIVERY_DATA}}`.
- Cổng tài xế: vàng nút chính đổi từ `#FCD535` sang vàng token. Nút tài xế vẫn nền vàng, chữ tối.

Chưa viết lại POS, kho, công nợ, báo cáo từng khối HTML.

## 8. Design System

Tên: Tây Ninh Bia Tươi — Beer POS Design System **1.0.0**.

- Token: `public/css/tokens.css` (`--ds-version`, `--brand-primary`, `--brand-accent`, …).
- Lớp component: `public/css/design-system.css`.
- Tài liệu: `docs/design-system/`.
- Trang mẫu: `/design-system/index.html`.

`--accent` giữ nguyên (`#B45309` sáng, `#F2A93B` tối) vì `tests/theme_contrast.test.js` khoá tương phản. Nút `.btn` dùng `--brand-primary` (navy), không dùng accent.

## 9. Component đã chuẩn hoá

`.btn` / `.btn-primary` (navy), `.btn-accent` (vàng), `.ds-num`, `.ds-kpi`, `.ds-status`, skip-link trong `layout.js`, focus `:focus-visible`, shell nội dung 720px từ 768px và 1120px từ 1024px. Bottom nav giữ tối đa 500px (không kéo giãn sau khi xem ảnh desktop).

## 10. Lỗi trước và sau

| Trước | Sau |
|---|---|
| Vàng `#FCD535` trên login, splash, driver, bottom nav | `npm run lint:ui` không còn mã này trong css/js/views |
| `transition` trên mọi phần tử | Đã gỡ khỏi `unified.css` |
| Trang giao hàng dùng palette riêng tím/đen | Dùng token navy/vàng |
| Chưa có luật để agent sau tuân thủ | `AGENTS.md` + 3 rule Cursor |

Còn: dashboard mobile vẫn có dòng menu chạm vào bottom nav trong ảnh 390px. POS desktop trong ảnh headless bị icon phình vì font/icon bị CSP đẩy sang HTTPS — chưa kết luận là lỗi layout thật trên HTTPS production.

## 11. Điểm nhìn (có ảnh)

Chỉ chấm những gì đã thấy. Thang 100, trọng số theo yêu cầu.

**Trang mẫu Design System** (ảnh tối 1440 và sáng 768):

| Tiêu chí | Điểm | Ghi chú |
|---|---:|---|
| Visual | 84 | Navy, vàng, đỏ tách vai trò rõ trên cả hai theme |
| UX | 78 | Trang mẫu, chưa phải màn làm việc |
| Consistency | 88 | Một bộ token |
| Responsive | 82 | 768px thành 2 cột KPI, 1440px thành 4 cột, không tràn ngang |
| Typography | 76 | Be Vietnam Pro, số có tabular-nums |
| Accessibility | 80 | Tương phản nút navy đo bằng test; chưa duyệt hết bằng bàn phím |
| Performance | 72 | Trang nhẹ; `unified.css` phía sau vẫn lớn |

Điểm tổng trang mẫu: khoảng **81**.

**Dashboard thật** (ảnh 1440 và 390, dữ liệu trống): khoảng **64**. Khung cũ vẫn đúng việc, nhưng danh sách menu trên điện thoại đè bottom nav, và desktop chưa được bố cục lại thành lưới KPI.

**Login** (ảnh 390 và 1440): khoảng **80**. Nút navy, form đủ chỗ, nền sáng đọc được.

## 12. Responsive

Đã chụp 390, 768, 1024 (kho), 1440. Chưa chụp đủ bộ 1920, 1366, 430, 375. Không thấy tràn ngang trên các lần đo.

## 13. Accessibility

`tests/design_system.test.js` và `tests/theme_contrast.test.js`: 17 test, đều qua. Chữ trắng trên navy `#123252` và `#3D6AAB` đạt AA. Trạng thái trên trang mẫu có chấm và chữ. Chưa chạy axe hay duyệt bàn phím toàn app.

## 14. Performance

Đã bỏ transition trên selector `*`. Chưa đo Lighthouse. `unified.css` vẫn là một file lớn cho mọi trang admin.

## 15. Test

- `npm run lint:ui`: qua.
- `npx jest tests/design_system.test.js tests/theme_contrast.test.js`: 17/17 qua.
- `npm run build`: qua (script chỉ in là không có bước build).
- Chưa chạy lại full Jest trong phiên này. Không sửa API, schema, tính tiền, kho, vỏ, nợ.

## 16. Chưa xong

- Chưa cài skill ngoài vào project.
- Chưa thêm Playwright vào `package.json`, chưa có so sánh pixel tự động.
- Chưa viết lại dashboard, POS, kho, công nợ, báo cáo theo từng khối.
- Chưa chụp cổng tài xế (cần host `giaohang` hoặc header riêng).
- Ảnh baseline trước khi sửa không có.
- CSP `upgrade-insecure-requests` làm hỏng `@import` token khi mở app bằng HTTP thuần trên localhost. Production HTTPS không nằm trong lỗi này. Chưa sửa helmet.

## 17. Agent sau này phải làm gì

1. Đọc `docs/design-system/README.md` và `public/css/tokens.css` trước khi sửa UI.
2. Dùng class và token có sẵn. Không thêm màu hex. `npm run lint:ui` phải qua.
3. Không đổi `--accent` nếu chưa cập nhật `tests/theme_contrast.test.js`.
4. Nút admin là navy. Nút `.ds-btn--primary` của tài xế giữ nền vàng.
5. Không đổi logic đơn, kho, vỏ, nợ, sync, service worker khi chỉ sửa giao diện.
6. Sau khi sửa UI, mở trang trên Chrome (HTTPS hoặc script chụp local) rồi mới kết luận đẹp hay xấu.

## 18. Design System 1.1 — kết quả 2026-12-16

Ảnh hợp lệ (CSS 200, Be Vietnam Pro, icon không phình, không tràn ngang, điểm chạm nav không bị nội dung đè) nằm ở `audit/ui-ux/screenshots/design-system-1.1/`. Điểm chỉ tính sau khi xem ảnh.

| Màn | 390 | 1440 | Ghi chú đã thấy trên ảnh |
| --- | --- | --- | --- |
| Dashboard | 84 | 86 | Empty state, thứ bậc KPI. Có mục doanh thu theo ngày từ `/report/data` (tháng trống thì câu trống). |
| Bán hàng | 85 | 86 | Tổng tiền trên nav. Desktop có cột thanh toán. |
| Kho | 86 | 87 | Số tồn và cảnh báo sắp hết đọc được. Nút Nhập kho không bị nút + đè. Desktop đo được lưới 3 cột, rộng 1120px. |
| Vỏ | 86 | 87 | Bốn số kho / rỗng / khách / mất. Desktop một hàng. |
| Công nợ | 85 | 85 | KPI, tab navy, empty state, nhập nhanh. |
| Báo cáo | 85 | 84 | Bộ lọc và tab đủ chữ. Có biểu đồ. DB tạm không có đơn nên số là 0. |
| Khách hàng | 84 | 85 | Tên khách nằm một dòng trên desktop, trừ tên dài xuống dòng đúng chỗ. |
| Nhập hàng | 86 | — | Empty state, không đè nav. |
| Vỏ khách lẻ | 86 | — | Empty state. |
| Chi phí | 85 | 86 | Empty state, chip danh mục xuống dòng đủ chữ. Không còn lỗi 500. |
| Khuyến mãi | 84 | 84 | Form và danh sách chương trình đọc được. Nút lưu chính dùng navy. |
| Chi tiết khách | 84 | 86 | Hero, nút thao tác, KPI. Ô cuối trên điện thoại nằm ở mép vùng cuộn, kéo xuống là thấy. |
| Hóa đơn | — | — | Modal trống trên DB tạm (chưa có đơn). Không chấm điểm như màn có dữ liệu. |
| Đăng nhập | 86 | 86 | Nút navy, nhãn và chân trang đủ tương phản. |
| Cổng tài xế | 86 | — | Màn đăng nhập nền tối, nút vàng. Trang bán/giao/khách chuyển về đăng nhập khi chưa có phiên tài xế. |

### Đã sửa

- Vùng cuộn chung cho trang admin có bottom nav.
- Kho, vỏ, công nợ, báo cáo, khách, nhập hàng, vỏ khách lẻ, chi phí được chụp và chỉnh các lỗi đè nav / cắt chữ / nút nổi.
- Nhãn cho nút cài đặt, đăng xuất, ô ngày dashboard, select tháng trên POS, select khách trên sổ nợ.
- Cột desktop admin đo 1120px. Rule 500px không còn đè rule rộng vì độ ưu tiên.
- `npx playwright test`: 2/2 qua. axe không còn vi phạm trên dashboard, bán hàng, kho, công nợ, báo cáo.
- Dashboard lấy doanh thu theo ngày từ API báo cáo sẵn có. Tháng không có đơn thì hiện câu trống.
- Nút navy không đè cổng tài xế. Nút vàng của tài xế giữ nguyên.
- Đăng nhập: chữ phụ dùng token chữ, bỏ opacity làm chân trang quá nhạt.
- Lighthouse trang đăng nhập: hiệu năng 96, trợ năng 100. File `audit/ui-ux/lighthouse-login.json`.
- `npm run lint:ui` qua. Full Jest thoát mã 0. Không deploy.

### Chưa xong

- Trang tài xế sau đăng nhập chưa chụp được: server tạm không có phiên tài xế.
- Lighthouse chưa chạy trên các màn đã đăng nhập (axe đã sạch trên năm màn chính).
