# Thiết kế ngắn: Tab Tổng quan vận hành trong Đối soát & Sức khoẻ

Ngày: 2026-12-24

## Intent
Quản lý cần một chỗ nhìn nhanh tình trạng hệ thống bán/giao hôm nay mà không phải mở lần lượt 6 tab trong `/system-health`. Gom các chỉ số đã có sẵn thành một tab đầu tiên, hoàn toàn chỉ đọc.

Về mục 1 (gạch nợ theo `HD<id>`): đã triển khai và merge tại `0fee4ec` (PR #8), 37/37 test `tests/debt/sepaySmartMatch.test.js` đạt. Không làm lại.

## Goals
- Thêm tab `0 · Tổng quan` làm tab mặc định của `/system-health.html`.
- Một endpoint `GET /api/health-reports/operations-overview` (`requireAdmin`), chỉ SELECT / đọc file / gọi health nội bộ.
- Lưới KPI + bảng「Việc cần chú ý」có nhãn chữ `ds-status`, mỗi dòng có nút chuyển tới tab chi tiết tương ứng.
- Giữ nguyên nguyên tắc chỉ đọc: không INSERT/UPDATE/DELETE/migration, không gửi Zalo, không đổi logic đơn hàng/kho/vỏ/công nợ/sync.

## Non-goals
- Không tách trang mới, không thêm tab cảnh báo chủ động, không đọc `.env`/secret, không deploy.
- Không thay đổi dữ liệu lịch sử (đơn thiếu `sale_items`, job mồ côi vẫn chỉ liệt kê).
- Không thêm infrastructure mới (uptime-kuma, healthchecks).

## Constraints
- Stack thật: Express, HTML EJS trong `views/`, JS thuần trong `public/js/`, SQLite.
- Dùng token/class có sẵn (`ds-status`, `btn`, `sh-*`), nút ≥44px, `:focus-visible`, không hex mới.
- Nếu nguồn nào lỗi thì hiển thị「Không đọc được」kèm lý do, không làm hỏng toàn tab.

## Approaches considered
1. **Một endpoint tổng hợp + một tab đầu (chosen).** Tận dụng hàm/query đã có trong `healthReports.js`, dữ liệu nhất quán với 6 tab hiện có, ít code nhất, dễ test.
2. **Gọi 6 endpoint từ client rồi gộp ở JS.** Không cần API mới nhưng sinh 6 request, dễ lệch trạng thái và khó test tổng thể.
3. **Trang riêng `/operations`.** Phải làm shell/header/menu mới trùng lặp với `/system-health`; người dùng đã chọn gom vào trang hiện có.

## Chosen design
- `routes/api/healthReports.js`: thêm `router.get('/operations-overview', requireAdmin, ...)`:
  - `serviceHealth`: đọc trạng thái app (`GET http://127.0.0.1:3000/health` hoặc `req` local / SELECT `sqlite_master`), và gọi các hàm health sẵn có của Hub/connector nếu có (bọc timeout ngắn, không lộ URL/secret). Nếu không gọi được thì trả `unknown` kèm thông báo ngắn.
  - `salesToday`: số đơn `type='sale'` trong ngày hiện tại (theo `substr(date,1,10)`), số phiếu giao chưa đối soát (`delivery_recon` / `deliveries` tùy schema thực tế), số job `debt_notification_jobs` `failed`/`pending` trong 24h.
  - `payments`: số giao dịch Sepay `manual` chưa xử lý gần nhất, tổng tiền mặt thu hôm nay (dùng cùng nguồn với báo cáo payroll).
  - `sync`: `pending` từ `sync_queue` (tương đương `/api/sync/status`), `dead` từ client (tab dead-letter đã có).
  - `backup`: tái dùng `verifyBackupFile` cho bản gần nhất, trả `statusText` + ngày sửa đổi.
  - `attention`: mảng các mục `{ level, title, detail, tab, label }` được suy从 các chỉ số trên (vd: backup không ok → tab `backup`; phiếu chưa đối soát > 0 → tab `stock` hoặc link `/delivery-recon`; job failed > 0 → tab `orphans`; sync pending > 0 → tab `deadletter`). Không tự "sửa" gì.
- `public/js/system-health.js`: thêm `tab: 'overview'` mặc định, `state.overview`, `loadOverview()`, `renderOverview()`, đưa `overview` vào `tabs`, `loadTab`, `render`. Nút chuyển tab dùng `data-sh-tab` có sẵn.
- `public/css/system-health.css`: chỉ bổ sung style nếu class `sh-*` hiện có chưa đủ.

## Verification
- `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
- `npm run lint:ui`
- `node --check` cho file JS/route đã sửa.
- Thêm test cho endpoint mới (chỉ đọc, requireAdmin, không ghi DB).
- Kiểm tra giao diện trên trình duyệt local 390px & 1440px, sáng/tối với dữ liệu giả; ảnh audit vào `audit/ui-ux/screenshots/` nếu có đổi UI.

## Approval
Đã được người dùng duyệt ngày 2026-12-24.
