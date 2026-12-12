# B6 INVESTIGATION REPORT — 60 sales orders missing `sale_items`

> **Chế độ:** READ-ONLY · Ngày 2026-12-12 · DB local `D:\Beer\database.sqlite` (chỉ mở đọc; snapshot cũ mở `readonly`).
> **Không** sửa dữ liệu, không chèn/xoá `sale_items`, không đổi `sales`, không migration, không truy cập production.
> Mọi kết luận đều kèm bằng chứng truy vấn read-only.

## 0. Tóm tắt

| Hạng mục | Kết quả |
|---|---|
| Số đơn bị ảnh hưởng | **60** (khớp chính xác với báo cáo cũ) |
| Đơn thực sự có 0 dòng hàng | 60/60 |
| Đơn đã huỷ / xoá mềm | 0 (tất cả `status='completed'`, `deleted=0`, `archived=0`) |
| Thiếu từ trước hay mất sau? | **Thiếu từ trước** — snapshot 2026-08-16 đã thiếu đúng 59/60 đơn |
| Nhóm chính (59 đơn) | **LEGACY_DATA** (dữ liệu cũ nhập từ hệ trước; `created_at` NULL, id 28–142) |
| Nhóm phụ (1 đơn: 999346) | **UNKNOWN** (id dải cao, không có trong snapshot cũ) |
| Tác động tài chính | Tổng `total` 88.146.000đ, `profit` 37.419.000đ, 3.102 keg giao / 2.834 keg thu — **cần chủ dự án xác nhận có phải doanh thu hợp lệ** |
| Ghi đè / mất dữ liệu đang hoạt động | Không có bằng chứng |

## 1. Danh sách 60 đơn bị ảnh hưởng (ID chính xác)

```
28,29,30,31,32,33,34,36,37,38,39,40,41,42,43,44,45,46,51,52,53,54,55,56,57,58,59,60,61,62,
75,76,77,78,83,84,85,86,88,92,93,94,95,96,97,98,99,102,104,105,107,115,116,131,132,135,140,
141,142,999346
```

Chi tiết từng đơn nằm trong bảng mục 3 (phân nhóm) và được tái tạo bằng truy vấn ở mục 7.

## 2. Bằng chứng chính

| Kiểm tra | Kết quả | Diễn giải |
|---|---|---|
| `NOT EXISTS sale_items` cho 60 id | 60 | Đúng là 0 dòng hàng (không phải join sai) |
| `created_at IS NULL` | 60/60 | Đơn được ghi bởi luồng/phiên bản cũ không set timestamp |
| `MIN(sale_id)` trong `sale_items` | **150** | Không có dòng hàng nào cho sale id < 150 |
| Sales `id < 150` | 59 đơn, **59 thiếu dòng hàng** (100%) | Toàn bộ dải id đầu đều thiếu → hệ thống quản lý dòng hàng bắt đầu từ id 150 |
| Snapshot `backups/database_20260816_160001.db` | 454 sales, 659 sale_items; trong 60 id: 59 id đã thiếu từ 2026-08-16, `MIN(sale_id)=150` | **Đây không phải mất dữ liệu gần đây** |
| Sale 999346 trong snapshot cũ | `undefined` (snapshot max id = 590) | Đơn này được tạo sau 2026-08-16, id thuộc dải 999xxx |
| Các sale id 999xxx khác | 999194, 999346, 999507, 999516 — `uuid=NULL`, `is_credit` 0/1, `customer_id` có loại 1000350 | Nghi dữ liệu nhập/sync từ nguồn ngoài, không phải luồng tạo đơn chuẩn |
| `debt_transactions` theo `reference_id` | 0 | Không có bút toán công nợ gắn với các đơn này |
| `order_debts` theo sale_id | 0 | Không có bảng chiếu công nợ |
| `payments` | Bảng không có cột `sale_id` | Không liên kết trực tiếp |
| `audit_log` | **0 dòng** (bảng trống) | Không có nhật ký lịch sử để truy |
| `audit_logs`, `debt_audit_logs` | Không có bản ghi theo các sale id | Như trên |
| Bảng import/migration dữ liệu | Không có bảng nhập liệu lưu vết | Không chứng minh được nguồn nhập |

## 3. Phân nhóm và bảng chi tiết

### Nhóm A — LEGACY_DATA (59 đơn: 28–142)

| Thuộc tính | Giá trị |
|---|---|
| ID | 28,29,30,31,32,33,34,36,37,38,39,40,41,42,43,44,45,46,51…62,75…78,83…86,88,92…99,102,104,105,107,115,116,131,132,135,140,141,142 |
| Customer ID | 7–24 (một số đơn `customer_id = NULL`: 38, 76, 102, 132, 142) |
| Sale date | 2026-03-08 → 2026-04-08 |
| Status / deleted / archived | `completed` / 0 / 0 (tất cả) |
| Số sale_items | 0 |
| Financial records | Không có `debt_transactions`, `order_debts`; `payments` không liên kết được |
| Root cause evidence | Thiếu 100% ở dải id < 150, `created_at` NULL, snapshot 2026-08-16 đã thiếu đúng các đơn này, `sale_items` bắt đầu từ id 150 |
| Classification | **LEGACY_DATA** |
| Remediation | Không khôi phục được dòng hàng (không có nguồn). Chỉ có thể đánh dấu/ghi chú hoặc giữ nguyên. **Không** tính lại doanh thu/công nợ khi chưa có approval. |

### Nhóm B — UNKNOWN (1 đơn: 999346)

| Thuộc tính | Giá trị |
|---|---|
| ID | 999346 |
| Customer ID | NULL |
| Sale date | 2026-11-29 |
| Status | `completed`, `deleted=0` |
| Số sale_items | 0 |
| Financial records | `is_credit=1`, `total=21000`, `profit=10000`, `deliver_kegs=1`, `keg_balance_after=56`; không có `debt_transactions`/`order_debts` |
| Root cause evidence | Id nằm dải 999xxx (cùng nhóm 999194/999507/999516 có `uuid=NULL` và `customer_id=1000350`), không có trong snapshot cũ → tạo sau 2026-08-16 qua luồng nhập/sync chưa xác định |
| Classification | **UNKNOWN** |
| Remediation | Điều tra nguồn nhập (offline sync / thiết bị / script) trước khi xử lý. Nếu là dữ liệu test/rác thì loại bỏ có kiểm soát; nếu hợp lệ thì bổ sung dòng hàng từ nguồn gốc. |

### Phân loại tổng

| Classification | Số đơn |
|---|---:|
| LEGACY_DATA | 59 |
| UNKNOWN | 1 |
| CANCELLED_OR_VOIDED | 0 |
| PARTIAL_WRITE | 0 (không có bằng chứng) |
| DATA_LOSS | 0 (không có bằng chứng mất sau này) |
| VALID_NO_ITEMS | 0 |

## 4. Đánh giá tác động tài chính

Cộng 60 đơn: **total 88.146.000đ · profit 37.419.000đ · deliver_kegs 3.102 · return_kegs 2.834.**

- Các đơn này đã đóng góp vào `sales.total/profit` (báo cáo doanh thu) nhưng **không** có dòng hàng để đối chiếu.
- Không có bút toán công nợ gắn với chúng → chưa thấy dấu hiệu sai lệch sổ công nợ từ nhóm này.
- **Không thể xác nhận** doanh thu này đúng hay sai nếu không có nguồn dữ liệu gốc. Không tính lại.

### Phát hiện phụ (ngoài 60 đơn, không sửa)
Trong 492 đơn có dòng hàng, **10 đơn** có `sales.total` khác tổng dòng hàng (ví dụ id 687: total 2.360.000 vs dòng hàng 3.200.000; 694/695: 1.260.000 vs 2.100.000; không có `returned_amount`). Đây là nhóm riêng cần điều tra ở batch sau, **không** thuộc B6.

## 5. Đánh giá đường code (không sửa)

Các nơi ghi `sales`:
- `routes/api/sales.js:654` (tạo đơn chuẩn) — trong transaction cùng `INSERT sale_items` (`sales.js:720`).
- `src/services/SaleService.js:65` — transaction gồm cả `INSERT sale_items` (`:77-82`).
- `src/services/index.js:1326` — phiếu thưởng tháng, có chèn dòng thưởng.
- `routes/api/sync.js:620` — sync offline: **chèn `sales` nhưng không chèn `sale_items`** cho entity `sale`.
- `routes/api/orders.js:26` — luồng đơn/preorder.

Kết luận có bằng chứng: `routes/api/sync.js` có thể tạo đơn không có dòng hàng (giải thích hợp lý cho nhóm id 999xxx). Không chứng minh được nhóm 59 đơn cũ (chúng có trước khi `sale_items` tồn tại trong hệ thống).

## 6. Kết luận & khuyến nghị

1. **59 đơn cũ là dữ liệu lịch sử không thể khôi phục** — không có nguồn dòng hàng. Giữ nguyên hoặc ghi chú; không sửa tài chính khi chưa có approval.
2. **1 đơn 999346 cần điều tra nguồn nhập** trước khi xử lý.
3. **`routes/api/sync.js` nên được kiểm tra** ở batch riêng: nếu sync tạo `sales` mà không có `sale_items`, cần chặn hoặc tạo dòng hàng tương ứng.
4. **10 đơn lệch total vs dòng hàng** là finding mới, cần batch điều tra riêng.

## 7. Truy vấn tái tạo (read-only)

```sql
-- 60 đơn thiếu dòng hàng
SELECT s.id FROM sales s
WHERE s.type='sale' AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id=s.id)
ORDER BY s.id;

-- Dải lịch sử: id < 150
SELECT COUNT(*) FROM sales WHERE type='sale' AND id < 150;                 -- 59
SELECT MIN(sale_id) FROM sale_items;                                        -- 150

-- Không có bút toán công nợ gắn với các đơn này
SELECT COUNT(*) FROM debt_transactions WHERE reference_id IN (...ids...);   -- 0
```

## 8. Độ tin cậy

| Kết luận | Độ tin cậy | Cơ sở |
|---|---|---|
| 60 đơn thực sự 0 dòng hàng | **Cao** | Đếm trực tiếp, đúng 60 |
| 59 đơn là dữ liệu lịch sử (không mất gần đây) | **Cao** | Snapshot 2026-08-16 đã thiếu đúng 59 id; `MIN(sale_id)=150` |
| 999346 có nguồn gốc khác (sync/import) | **Trung bình** | Dải id 999xxx + `uuid=NULL`, nhưng không có log nguồn |
| Nguyên nhân chính xác của 59 đơn | **Trung bình-thấp** | Không có audit log; suy từ dải id và snapshot |
| Tác động tài chính | **Chưa kết luận** | Không có dữ liệu gốc để đối chiếu |

## 9. Điều KHÔNG làm (đúng yêu cầu)

Không insert/delete `sale_items`, không sửa `sales`, không tính lại doanh thu/công nợ, không chạy migration, không truy cập production. **Đang chờ approval trước khi có bất kỳ remediation nào.**
