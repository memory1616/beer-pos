# TECHNICAL DEBT

> Audit 2026-12-12. Chỉ liệt kê nợ kỹ thuật đã kiểm chứng (đọc code/đo), không suy đoán.

## 1. Nợ kỹ thuật đã xác nhận

| ID | Mức | Hạng mục | Chi tiết | Ước lượng công |
|---|---|---|---|---|
| TD-01 | P2 | File quá lớn | `public/js/sales.js` 3437 dòng, `routes/api/sales.js` 2492, `src/services/index.js` 2363, `DebtSepayService` 2011, `database.js` 1920 | Lớn |
| TD-02 | P2 | Không graceful shutdown | `server.js` không xử lý `SIGTERM`/`SIGINT` | Nhỏ |
| TD-03 | P2 | `database.js` trộn trách nhiệm | DB + migration inline + helper nghiệp vụ | Trung bình |
| TD-04 | P2 | Không bundler/type-check frontend | 39 file JS thuần, không build | Lớn |
| TD-05 | P3 | TODOs | 10 chỗ `TODO/FIXME/HACK` trong backend | Nhỏ |
| TD-06 | P3 | `catch {}` rỗng | 33 chỗ nuốt lỗi im lặng (promotions 6, DeliveryService 5, appMiddleware 4, backup 4, scheduler 4 …) | Trung bình |
| TD-07 | P3 | `purchase_items` thiếu index | xem DATABASE_AUDIT DB-01 | Nhỏ |
| TD-08 | P3 | Repo con không CI | `beerpos-zalo-gateway/` | Trung bình |
| TD-09 | P3 | Không có E2E test | Chỉ có supertest integration + unit | Lớn |
| TD-10 | P3 | `deploy/.env.production` tracked | Xem SECURITY_AUDIT SEC-01 | Nhỏ |

## 2. Nợ đã trả trong các phiên gần đây (giữ lại để theo dõi)

- N+1 prepare trong vòng lặp nóng (commit `e7a4b8a`).
- Thiếu transaction ở nhiều luồng ghi nhiều bước (`07a75f4`, `a37666e`, `7f64552`, `f39bad0`).
- Thiếu test rollback cho transaction (`2257615`, `7f64552`).

## 3. Nợ bị chặn bởi quyết định nghiệp vụ (cần chủ dự án)

- `sale_items` trùng (sale_id, product_id) có phải hợp lệ? (DB-02)
- `products.stock` âm có phải chủ ý? (DB-03)
- Có cần scale ngang (nhiều instance) không? Nếu có thì SQLite là giới hạn kiến trúc lớn.
