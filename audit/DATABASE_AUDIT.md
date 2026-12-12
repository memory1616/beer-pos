# DATABASE AUDIT

> Audit 2026-12-12 · read-only trên `database.sqlite` local (~11 MB) + schema trong `database.js`/`database/migrations/`.
> Không chạy SQL phá hoại; chỉ SELECT/PRAGMA.

## 1. Nền tảng

| Thuộc tính | Giá trị |
|---|---|
| Engine | SQLite (better-sqlite3 9.x) |
| Chế độ | WAL, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`, `cache_size=-64000` |
| Migration | `database/migration.js` + `database/migrations/NNN_*.js` có `up`/`down` |
| Dữ liệu local | sales 579 · sale_items 853 · customers 47 · products 16 · purchases 49 · purchase_items 101 · expenses 252 · keg_transactions_log 192 · debt_transactions 25 · auth_sessions 12 |

## 2. Toàn vẹn dữ liệu (đo thực tế trên DB local)

| Kiểm tra | Kết quả |
|---|---|
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA foreign_key_check` | 0 vi phạm |
| `sale_items` mồ côi | 0 |
| `purchase_items` mồ côi | 0 |
| `order_debts.status='paid'` nhưng `sales.payment_status` ≠ paid/cancelled | 0 |
| `sale_items` trùng (sale_id, product_id) | **10 đơn bị trùng** (vd. sale 336, 337, 338, 340, 341, 344, 345, 381, 382, 383 cùng product 14) |
| Sản phẩm tồn kho âm | 1: `Box 23 lít` (id 17), stock = -4 |
| Phiên hết hạn | 0 |

> Lưu ý: `sales` **không có cột `total_amount`** trong DB local → không thể đối chiếu tổng đơn với tổng dòng hàng bằng truy vấn đơn giản. Đây là điều đáng kiểm tra tiếp (schema drift giữa code và DB?).

## 3. Index

| Bảng | Index | Đánh giá |
|---|---:|---|
| sales | 18 | Rất đầy đủ (customer, date, status, driver, region, preorder…) |
| sale_items | 4 | Có index theo sale, product, reward |
| customers | 9 | Tốt |
| products | 5 | Tốt |
| order_debts | 3 | Tốt |
| debt_transactions | 6 | Tốt |
| sepay_transactions | 5 | Tốt |
| delivery_records | 5 | Tốt |
| keg_transactions_log | 2 | Đủ cho truy vấn theo khách/ngày |
| purchases | 4 | Tốt |
| **purchase_items** | **0** | **Thiếu** — được JOIN theo `purchase_id` ở `routes/api/purchases.js`, `routes/api/stock.js`, `routes/reportData.js`, `routes/stock.js` |
| expenses | 7 | Tốt |
| auth_sessions | 3 | Tốt |

## 4. Findings

| ID | Mức | Mô tả | Bằng chứng | Đề xuất |
|---|---|---|---|---|
| DB-01 | P2 | `purchase_items` không có index trên `purchase_id` / `product_id` | index audit: `purchase_items rows=101 indexes=0`; nhiều JOIN theo `purchase_id` | Thêm migration tạo `idx_purchase_items_purchase` (và có thể `idx_purchase_items_product`). Với 101 dòng chưa ảnh hưởng, nhưng tăng dần theo thời gian. |
| DB-02 | P1 | `sale_items` có thể chứa 2 dòng cùng (sale_id, product_id) — 10 đơn trên DB local | truy vấn duplicate | Xác định có phải hành vi hợp lệ (cùng sản phẩm, khác nguồn thưởng?) hay lỗi; nếu lỗi thì thêm UNIQUE/chuẩn hoá. **Không** thêm constraint mù vì có thể phá dữ liệu cũ. |
| DB-03 | P1 | `products.stock` âm (`Box 23 lít` = -4) | truy vấn | Điều tra nguyên nhân (có phải chủ ý?) và quy ước dấu. |
| DB-04 | P2 | Schema drift: code/DB không có `sales.total_amount` trong DB local | truy vấn lỗi `no such column` | Kiểm tra migration có thiếu trên DB local hay code đọc cột từ bảng khác. NEEDS PRODUCTION EVIDENCE. |
| DB-05 | P3 | Nhiều bảng nghiệp vụ được tạo bằng `CREATE TABLE IF NOT EXISTS` trong `database.js` (không chỉ migrations) | `database.js` ~1230 dòng | Chuẩn hoá dần sang `database/migrations/`. |

## 5. Transaction boundaries

Trước đợt audit này, nhiều luồng ghi nhiều bước chưa atomic. Đã bọc trong các commit gần đây:
`e7a4b8a` (N+1), `07a75f4` (purchase/stock import), `a37666e` (segments/sessions/devices/expenses),
`7f64552` (salesStaff/DebtOrderIntegration/DebtSepay), `f39bad0` (DebtPayment/DebtOnCreate).
Còn `DebtLedgerService` dùng outbox riêng (đã có transaction nội bộ).

## 6. Backup / retention

- Backup 2AM qua cron (`database.js` schedule) + `routes/api/backup.js` dùng `VACUUM INTO` (nhất quán với WAL).
- `AuditRetentionService` dọn dữ liệu audit cũ.
- Restore qua HTTP mặc định **bị chặn** (`ALLOW_HTTP_RESTORE` OFF).
- NEEDS PRODUCTION EVIDENCE: backup có được đồng bộ ra ngoài máy chủ không, có test restore định kỳ không.
