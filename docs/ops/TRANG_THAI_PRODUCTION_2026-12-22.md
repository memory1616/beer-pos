# Trạng thái production — 22/12/2026

Tài liệu này là lớp cập nhật hiện tại, đứng trước `CACH_VAN_HANH.md` (hồ sơ ngày 16/12/2026). Nó ghi trạng thái đã có bằng chứng từ CP10/CP11, không thay thế hồ sơ cũ và không ghi secret, số điện thoại hay tên khách.

## Phạm vi và thứ tự nguồn

Khi hai nguồn mâu thuẫn, đọc theo thứ tự sau:

1. Code đang chạy và cấu hình production được kiểm chứng bằng lệnh — trong repo này là `src/services/notify/provider/index.js`; trong repo Hub là báo cáo cutover và kết quả lệnh.
2. `D:\BeerZaloHub\docs\operations\CP10_9_PRODUCTION_CUTOVER_REPORT.md` (2026-12-06) — bằng chứngProduction cutover.
3. `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md` — phiếu phê duyệt; mục 6.1 chưa có chữ ký hoàn chỉnh.
4. `docs/ops/CACH_VAN_HANH.md` — hồ sơ vận hành ngày 16/12/2026; giữ lại nhưng đọc sau các nguồn trên.

### Provider và dịch vụ đang chạy

- BeerPOS chạy trên cổng **3000**, process PM2 `beer-pos`. Nguồn: `docs/ops/CACH_VAN_HANH.md` (mục Máy chủ).
- BeerZaloHub API chạy cổng **3280**, process PM2 `beerzalohub`. Connector Zalo cá nhân chạy cổng **3292**, process PM2 `beer-zalo-connector`. Nguồn: `D:\BeerZaloHub\docs\operations\CP10_9_PRODUCTION_CUTOVER_REPORT.md` §1.
- Notification worker của Hub đang **ON** (`NOTIFICATION_WORKER_ENABLED=true`); đồng bộ nhóm đang **ON**. Nguồn: báo cáo cutover §1.
- Connector ở trạng thái `CONNECTED`, gửi tin được, ba kill switch đang bật. Đây là Zalo cá nhân (`zca-js`), không phải Zalo OA. Nguồn: báo cáo cutover §1 và `docs/ops/CACH_VAN_HANH.md` (mục Zalo).

### Provider thông báo công nợ

- Provider runtime duy nhất là **`beer_zalo_hub`**. `settings.debt_notify_provider` đã chuyển từ `omicall` sang `beer_zalo_hub` ngày 2026-12-06. Nguồn: báo cáo cutover §1 và phiếu phê duyệt §2.
- CP11 đã gỡ `omicall`, `fallback` và `beer_zalo_hub_with_fallback` khỏi runtime. Các tên cũ chỉ được nhận diện để báo lỗi cấu hình rõ ràng, không còn dùng để gửi tin. Nguồn: `src/services/notify/provider/index.js` (`DECOMMISSIONED_PROVIDERS`).
- Không khôi phục fallback OmniCall; đây là lựa chọn C3(b) “cut over with no net”. Nguồn: phiếu phê duyệt §3.1 và bảng CP10.10 §6.1.

### Thông báo và mapping

- BeerPOS đẩy sự kiện công nợ đã ký HMAC-SHA256 sang Hub; Hub inbox nhận `202`, worker map khách → nhóm và gửi qua connector. Nguồn: báo cáo cutover §3.1.
- Catalog có **27 hội thoại active**, **26 mapping active**; đối soát chặt chẽ `active rows=26 verified=26 problems=0` vào ngày cutover. Nguồn: báo cáo cutover §1–§2.
- Kết quả gửi được ghi là **`accepted`**, không phải `delivered`, vì Zalo không có biên nhận giao tin. Nguồn: báo cáo cutover §3.4.
- Zalo OA vẫn tắt (`report_notify_enabled=0`). Gateway `beerpos-zalo-gateway` cổng 3100 vẫn là dịch vụ riêng, không phải đường gửi công nợ chính. Nguồn: `docs/ops/CACH_VAN_HANH.md`.

### Backup/DR

- 23:00 mỗi ngày: `server-backup.sh` backup SQLite, nén, giữ 7 ngày, đẩy lên R2 `beerpos-backups`. Nguồn: `docs/ops/CACH_VAN_HANH.md` (mục Máy chủ).
- 03:00 ngày 2 hàng tháng: diễn tập khôi phục từ bản R2 mới nhất, không ghi đè DB đang chạy. Nguồn: `docs/ops/CACH_VAN_HANH.md`.
- Diễn tập ngày 16/12/2026 đạt: bản `database_20261215_160001.sqlite.gz` khớp file trên đĩa, `integrity_check` ok. Nguồn: `docs/ops/CACH_VAN_HANH.md`.
- `ALERT_WEBHOOK_URL` chưa đặt; watchdog và diễn tập khôi phục hiện chỉ ghi log, chưa gửi cảnh báo. Nguồn: `docs/ops/CACH_VAN_HANH.md`.

### Hạng mục còn mở

- **21 thông báo OmniCall thất bại** từ 03/12 đến 05/12/2026 cần đối soát tay. Chúng không có provider chấp nhận và không tự retry. Nguồn: báo cáo cutover §7 và phiếu phê duyệt R7.
- **CP10.10 chưa có chữ ký hoàn chỉnh**: mục 6.1 của phiếu phê duyệt còn trống tên, vai trò, thời gian và ô phê duyệt. Nguồn: `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md` §6.1.
- Chưa có nhóm nhận cảnh báo máy chủ. Không gửi cảnh báo vào nhóm khách. Nguồn: `docs/ops/CACH_VAN_HANH.md` (mục Việc đáng làm).
- Phiếu phê duyệt §6 còn để trống người ký, vai trò và thời gian cho cutover 06/12/2026; cutover đã thực thi nhưng giấy tờ chưa hoàn tất. Nguồn: `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md` §6.
- Connector là tích hợp Zalo cá nhân không chính thức; mất session thì ngừng thông báo cho tới khi quét lại QR. Nguồn: báo cáo cutover §7 và phiếu phê duyệt R1.

### Không làm

- Không bật Zalo OA, không khôi phục OmniCall/fallback, không deploy trong đợt sửa này.
- Không đọc `.env`, không ghi secret hay giá trị token vào tài liệu.
- Không xoá hoặc sửa nội dung cũ của `CACH_VAN_HANH.md`; chỉ thêm một dòng trỏ ở đầu.
- Không đánh dấu CP10.10 là đã ký khi chưa có chữ ký thật.
