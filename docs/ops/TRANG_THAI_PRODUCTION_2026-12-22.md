# Trạng thái production — cập nhật 2026-12-22

Tài liệu này là **nguồn hiện tại** về trạng thái production sau CP10/CP11. `CACH_VAN_HANH.md` vẫn giữ nguyên làm hồ sơ ngày 16/12/2026; khi hai tài liệu mâu thuẫn thì lấy tài liệu này làm nguồn ưu tiên cho các mục được ghi dưới đây.

## Phạm vi và thứ tự nguồn

| Thứ tự | Nguồn | Phạm vi |
| --- | --- | --- |
| 1 | `src/services/notify/provider/index.js` | Code CP11 chạy hiện tại: provider `beer_zalo_hub`, OmniCall và fallback đã bị gỡ runtime. |
| 2 | `D:\BeerZaloHub\docs\operations\CP10_9_PRODUCTION_CUTOVER_REPORT.md` | Bằng chứng thực thi cutover ngày 2026-12-06: cổng, worker, mapping, canary, hạng mục mở. |
| 3 | `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md` | Biểu mẫu phê duyệt; phần CP10.10 chưa có chữ ký hoàn chỉnh. |
| 4 | `docs/ops/CACH_VAN_HANH.md` | Hồ sơ vận hành ngày 2026-12-16, giữ nguyên để đối chiếu. |

Không ghi secret, số điện thoại hay tên khách thật vào tài liệu này.

## Provider và dịch vụ đang chạy

- BeerPOS chạy PM2 `beer-pos`, cổng **3000** — nguồn: `D:\BeerZaloHub\docs\operations\CP10_OPERATIONAL_CUTOVER_STATUS.md` §3.
- BeerZaloHub API chạy PM2 `beerzalohub`, cổng **3280** — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §1.
- Connector chạy PM2 `beer-zalo-connector`, cổng **3292**, trạng thái `CONNECTED`, `canSend: true` — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §1.
- Notification worker bật (`NOTIFICATION_WORKER_ENABLED=true`), group sync bật — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §1.
- Runtime CP11 chỉ còn provider `beer_zalo_hub`; `omicall`, `fallback`, `beer_zalo_hub_with_fallback` bị từ chối rõ ràng thay vì âm thầm rơi về mock — nguồn: `src/services/notify/provider/index.js`.

## Thông báo và mapping

- production `settings.debt_notify_provider = beer_zalo_hub`, `beerzalohub_events_enabled = 1` — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §1.
- Catalog 27 cuộc hội thoại hoạt động và 26 mapping hoạt động; kiểm tra strict parity `active rows=26 verified=26 problems=0` — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §2.
- Đường gửi: job BeerPOS → adapter → inbox Hub cổng 3280 → worker → connector → `delivery_attempts`; trạng thái `accepted` không được ghi thành `delivered` — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §3.
- CP11 đã gỡ OmniCall/fallback khỏi runtime; không khôi phục cổng dự phòng — nguồn: `src/services/notify/provider/index.js`.

## Backup/DR

- Bản backup staging đã kiểm chứng với sidecar SHA-256 và `sha256sum -c` OK — nguồn: `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md` §3 tiêu chí 13.
- Quy trình backup dùng `scripts/backup-database.mjs`, sidecar SHA-256, phải sao chép ra khỏi máy chủ; restore drill nằm ở `D:\BeerZaloHub\docs\operations\STAGING_BACKUP_MIGRATION_RESTORE.md` — nguồn: `D:\BeerZaloHub\docs\operations\BEERZALOHUB_PRODUCTION_RUNBOOK.md` §6.2.

## Hạng mục còn mở

- CP10.10 — OmniCall decommissioning **chưa có chữ ký hoàn chỉnh**; phần approval để trống tên, vai trò và thời gian — nguồn: `CP10_CUTOVER_APPROVAL.md` §6.1.
- 21 job OmniCall thất bại ngày 2026-12-03 → 2026-12-05 cần đối soát tay; không có provider nào chấp nhận các tin đó — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §7.
- Connector là tích hợp Zalo cá nhân không chính thức; kill switch là công tắc dừng khẩn cấp — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §7.
- Bản vá đồng bộ trạng thái tài khoản hiện nằm ở release đang chạy dạng targeted patch; chu kỳ release sau mới mang cùng code — nguồn: `CP10_9_PRODUCTION_CUTOVER_REPORT.md` §7.

## Cấu hình ALLOWED_ORIGINS sau 2026-12-22

Từ đợt ổn định 2026-12-22, CORS `/api` và Socket.IO đều dùng danh sách `ALLOWED_ORIGINS` (phân tách bằng dấu phẩy). Khi danh sách rỗng: CORS không phát header, Socket.IO chỉ chấp nhận handshake cùng host/loopback. Không nên để `*`.

- production (`ecosystem.config.js`): `https://admin.biatuoitayninh.store,https://biatuoitayninh.store` (bổ sung domain tài xế nếu khác). Nguồn: `ecosystem.config.js`, `server.js`, `src/socket/socketServer.js`.
- dev/local: `http://localhost:3000`. Nguồn: `ecosystem.config.js` (`env_dev`), `.env.example`.

## Không làm

- Không deploy, không đọc `.env`, không ghi secret hay thông tin khách thật.
- Không bật lại OmniCall, không khôi phục chuỗi fallback CP11.
- Không dùng tài liệu CP10 cũ hơn (chẳng hạn `BEERZALOHUB_PRODUCTION_READINESS.md`) để suy luận trạng thái hiện tại; chúng là hồ sơ trước cutover.
