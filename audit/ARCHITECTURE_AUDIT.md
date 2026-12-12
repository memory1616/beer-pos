# ARCHITECTURE AUDIT

> Audit 2026-12-12 · HEAD `f39bad0`. Chi tiết sơ đồ: `SYSTEM_ARCHITECTURE.md`.

## 1. Đánh giá theo tiêu chí

| Tiêu chí | Đánh giá | Bằng chứng |
|---|---|---|
| Separation of concerns | Trung bình | Middleware tách tốt, nhưng `routes/api/sales.js` (2492 dòng) trộn HTTP + tính khuyến mãi + ghi kho + công nợ |
| Modular architecture | Khá | `src/services/` chia miền rõ (debt, notify, ...); nhưng `src/services/index.js` 2363 dòng gom nhiều thứ |
| Service boundaries | Khá | Ledger công nợ là SSOT tách biệt với bảng chiếu |
| Dependency direction | Có ngoại lệ | `database.js` (tầng thấp) chứa cả business helper (`logKegTransaction`, ngày giờ nghiệp vụ) |
| Single responsibility | Có vi phạm | `database.js` vừa mở DB, vừa migration, vừa helper nghiệp vụ |
| Domain logic isolation | Trung bình | Một phần nghiệp vụ nằm trong route handler |
| Coupling | Trung bình-cao | Nhiều module phụ thuộc trực tiếp `database.js` và `socketServer` |
| Circular dependencies | Chưa phát hiện vòng rõ ràng | Không chạy công cụ phát hiện vòng chuyên dụng (madge) — CHƯA XÁC MINH đầy đủ |
| Scalability | Thấp (thiết kế hiện tại) | SQLite đơn tiến trình, state trong RAM (`_processedIds`, cache), không scale ngang |
| Fault isolation | Yếu | Một tiến trình duy nhất; lỗi DB/route có thể ảnh hưởng toàn bộ |
| Extensibility | Khá | Plugin theo miền service |

## 2. Findings kiến trúc

| ID | Mức | Mô tả | Đề xuất | Rủi ro khi sửa |
|---|---|---|---|---|
| ARCH-01 | P2 | File quá lớn: `routes/api/sales.js` 2492, `src/services/index.js` 2363, `public/js/sales.js` 3437 dòng | Tách dần theo miền, có test bảo vệ từng bước | Trung bình-cao (nhiều phụ thuộc) |
| ARCH-02 | P2 | Không graceful shutdown | Thêm handler `SIGTERM`/`SIGINT`: đóng HTTP server, socket, DB | Thấp |
| ARCH-03 | P2 | `database.js` trộn DB + migration inline + helper nghiệp vụ | Tách helper sang `src/` | Trung bình |
| ARCH-04 | P2 | Không có bundler/type-check frontend | Cân nhắc build step | Cao (thay đổi cách phát triển) |
| ARCH-05 | P3 | Repo gateway lồng (`beerpos-zalo-gateway/`) | Tách submodule/CI riêng hoặc gộp rõ ràng | Trung bình |
| ARCH-06 | P3 | `purchase_items` thiếu index | Migration index | Thấp |

## 3. Chống mẫu (anti-patterns) đã xác định

- **God file / god object**: `database.js`, `routes/api/sales.js`, `src/services/index.js`.
- **Anemic boundary**: một số route chứa nghiệp vụ thay vì gọi service.
- **Implicit global state**: `socketServer` singleton, cache trong RAM.
- **Không graceful shutdown** → deploy/restart có thể cắt giữa giao dịch.

## 4. Điều đã làm tốt (không nên phá)

- Công nợ SSOT ledger + bảng chiếu + outbox.
- Middleware bảo mật tách lớp.
- Test rộng với DB cô lập mỗi file.
- Migration có `up`/`down`.
