# Cloud Sync — hướng dẫn hiện hành

> Tài liệu này **thay thế** hướng dẫn cũ (IP `103.75.183.57`, `ALLOWED_ORIGIN: '*'`,
> GitHub Actions deploy). Nguồn trạng thái hiện tại: [`docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md`](docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md)
> và [`docs/ops/CACH_VAN_HANH.md`](docs/ops/CACH_VAN_HANH.md).

## Cloud là gì

Cloud sync của BeerPOS là **một máy chủ BeerPOS khác** (Hiện tại: VPS production), không phải Cloudflare R2.
R2 chỉ làm kho backup off-site (`r2:beerpos-backups`), không chạy Node/Express/API sync.

- Production cloud: `https://admin.biatuoitayninh.store` (`ecosystem.config.js`: `IS_CLOUD_SERVER=true`, `CLOUD_MODE=true`, `CLOUD_DOMAIN`).
- Deploy: push `main` → GitHub webhook `POST /deploy` (HMAC) → `deploy/deploy.sh`. Không thiết lập GitHub Actions song song.
- CORS/Socket.IO: dùng `ALLOWED_ORIGINS` allowlist; không dùng `*`. Riêng `/api/discover` là endpoint công khai để thiết bị tìm cloud trong LAN nên vẫn phát `Access-Control-Allow-Origin: *`.

## Cấu hình trên máy khách

1. Mở app → **Dashboard → ⚙️ → Cloud**.
2. Chọn「Tìm Cloud trong mạng LAN」hoặc nhập đúng URL production: `https://admin.biatuoitayninh.store` →「Lưu URL Cloud」.
   - Không dùng `http://localhost:3000` hay IP cũ `103.75.183.57` nếu máy không phải chính cloud server.
   - Nếu máy này **là** cloud server, bấm「Dùng máy này làm Cloud」(lưu `cloudUrl = window.location.origin`, `isCloudServer = true`).
3. `cloudUrl` được lưu riêng theo origin trong `localStorage`; Service Worker (`public/sw.v2.js`) nhận URL này để đẩy hàng đợi offline.

Trạng thái xanh「Đã kết nối Cloud」ở tab Cloud mới được coi là tin cậy khi gọi `/api/ping` thành công; nếu không, kiểm tra lại URL và mạng.

## Phạm vi đồng bộ offline (quan trọng)

`/api/sync/*` mở để PWA pull, nhưng từ đợt ổn định 2026-12-22 (`routes/api/sync.js`, `middleware/sync-guard.js`):

| Thao tác | Ẩn danh / PWA offline | Có phiên ADMIN |
|---|---|---|
| `sale` (có `sale_items` hợp lệ), `customer` (không đổi `debt`/`deposit`/`keg_balance`, không xóa), `expense` | Được | Được |
| `product`, `payment`, `keg_transaction`, `customer` đổi nợ/cọc/vỏ hoặc xóa | **Từ chối 403** (`SYNC_WRITE_FORBIDDEN`) | Được |

Service Worker **không xếp hàng** `product`, `payment`, `keg`, `purchase`, `device` nữa; khi mất mạng các thao tác này trả `503` kèm `queued: false` thay vì hứa sẽ đồng bộ rồi rơi vào dead-letter.

Xem chi tiết dead-letter / hàng đợi trên máy đang dùng: **Cài đặt → Cloud** hoặc `/system-health` → tab `4 · Dead-letter`.

## Kiểm tra nhanh

```bash
curl https://admin.biatuoitayninh.store/health
curl https://admin.biatuoitayninh.store/api/ping
curl https://admin.biatuoitayninh.store/api/sync/status   # mục chờ xử lý trên server
```

Trên trình duyệt: Dashboard → ⚙️ → Cloud →「Sync Now」và quan sát tab `4 · Dead-letter` nếu có thay đổi không đồng bộ được.

## R2 dùng vào việc gì

`scripts/server-backup.sh` mỗi 23:00 nén SQLite (`sqlite3 .backup` → `gzip -9`), kiểm `PRAGMA integrity_check`, rồi `rclone copy` lên `r2:beerpos-backups`, giữ 7 ngày local / 30 ngày off-site. `scripts/ops/restore-drill.sh` diễn tập khôi phục định kỳ. Xem `docs/ops/CACH_VAN_HANH.md`.
