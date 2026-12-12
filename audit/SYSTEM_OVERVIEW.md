# SYSTEM OVERVIEW

> Audit ngày 2026-12-12 · HEAD `f39bad0` · read-only trên working tree local + DB local.
> Tài liệu này **không thay thế** audit cũ; xem [`docs/AUDIT_INDEX.md`](../AUDIT_INDEX.md) để biết tài liệu nào
> là bản mới nhất. Audit cũ: [`docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md`](../audit/FULL_SYSTEM_AUDIT_BEERPOS.md)
> (2026-12-06) và [`docs/remediation/`](../remediation/).

## 1. Hệ thống là gì

`beer-distributor-pro` v2.2.0 — hệ thống quản lý bán bia lẻ + giao hàng + sổ công nợ cho một
nhà phân phối. Chạy **một tiến trình Node.js** (Express 4 + Socket.IO) với **SQLite nhúng**
(better-sqlite3), phục vụ cả giao diện admin (EJS/HTML + JS thuần) lẫn driver portal và PWA offline.

| Thuộc tính | Giá trị |
|---|---|
| Ngôn ngữ | JavaScript (Node), không có TypeScript (0 file `.ts`) |
| Entry point | `server.js` |
| Framework | Express 4.18, Socket.IO 4.8 |
| Database | SQLite (better-sqlite3 9.x), file `database.sqlite` (~11 MB local), WAL |
| Scheduler | node-cron (backup 2AM, worker thông báo, đối soát…) |
| Logging | winston (`src/utils/logger.js`) |
| Push | web-push (thông báo tài xế) |
| Reverse proxy | Nginx (`deploy/nginx/beerpos.conf`) |
| Process manager | PM2 (`deploy/`, ecosystem config trong gateway) |

## 2. Quy mô

| Chỉ số | Giá trị | Nguồn |
|---|---:|---|
| File `.js` (trừ node_modules) | 568 | đếm thư mục |
| Endpoint (router.get/post/put/delete) | 464 | đếm `routes/**` |
| Test suite / test case | 134 / 2255 | jest baseline |
| Route module | 53 file dưới `routes/` | đếm thư mục |
| Service module | ~60 file dưới `src/services/` | đếm thư mục |
| File frontend JS | 39 file dưới `public/js/` | đếm thư mục |
| TODO/FIXME/HACK | 10 | grep |
| Dependency sản phẩm bị lỗ hổng | 3 moderate (0 high/critical) | `npm audit --omit=dev` |

## 3. Các lều truy cập (tenant/audience)

1. **Admin** (`admin.biatuoitayninh.store`) — toàn bộ nghiệp vụ, yêu cầu đăng nhập.
2. **Public/landing** (`biatuoitayninh.store`) — trang công khai; `/api/*` đi qua cổng xác thực.
3. **Driver portal** (`/driver`) — tài xế giao hàng, PWA offline, có rate limit riêng.
4. **Tích hợp ngoài** — Sepay webhook (ngân hàng), Zalo OA / BeerZaloHub gateway (`beerpos-zalo-gateway/`).

## 4. Miền nghiệp vụ chính

- **Bán hàng**: tạo/sửa/xoá đơn, trả hàng, khuyến mãi thưởng bia (300L/500L), thưởng quán mới.
- **Công nợ**: sổ công nợ ledger (SSOT) + bảng chiếu `order_debts` cho UI, thanh toán qua Sepay / tay / Zalo.
- **Quản lý vỏ bình (keg)**: tồn vỏ kho, vỏ khách giữ, vỏ rỗng (cho phép âm = tạm ứng nhà máy).
- **Giao hàng**: phiếu giao, đối soát, tiền mặt tài xế.
- **Nhập hàng / tồn kho**: phiếu nhập, giá vốn.
- **Đồng bộ offline**: PWA push/pull qua `/api/sync`, whitelist entity.
- **Thông báo**: outbox `debt_notification_jobs` → worker → BeerZaloHub / Zalo gateway.

## 5. Tài liệu liên quan

| Tài liệu | Trạng thái |
|---|---|
| `docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md` | Audit đầy đủ 2026-12-06 (45 findings) — nhiều mục đã được sửa |
| `docs/remediation/DECISION_01_*.md` | Kế hoạch & tiến độ khắc phục Phase 1/2 |
| `docs/openapi.yaml` | Mô tả API |
| `docs/SỔ-CÔNG-NỢ-GIA-HUY.md` | Nghiệp vụ sổ công nợ |
| `audit/SYSTEM_OVERVIEW.md` (tài liệu này) | Bản đồ hệ thống 2026-12-12 |
