## Bối cảnh

Báo cáo "Vỏ thu - Tiền mặt thu - Hàng cần giao" trên Dashboard Admin (và API `/api/admin/driver-staff/collection-report`) lọc đơn bằng:

```sql
COALESCE(DATE(s.created_on), DATE(s.date)) = ?
```

Đây là **ngày lập đơn**. Nhưng đơn ĐẶT TRƯỚC có:
- `created_on` = hôm qua (29/11) — ngày lập đơn
- `preorder_date` = hôm nay (30/11) — **ngày giao**

→ Đơn đặt trước đã release bị loại khỏi báo cáo của ngày giao.

## Hiện trường (production 2026-11-30)

Đơn #1186 (Nhi Nhỏ) và #1187 (Ốc Béo - Bến Cầu) đặt hôm 29/11 cho giao 30/11:
- `preorder_status = 'RELEASED'`, `preorder_released_at = 2026-11-30 06:00:00`
- Đã gán tài xế `giaohang01`, đã tạo phiếu giao `PENDING` ngày 30/11

Nhưng dashboard hiển thị sai:
- **Hàng cần giao**: 85 lít (chỉ đơn thường #1188) → thiếu 220 lít
- Đúng ra phải là **305 lít** (Bia Bom Vàng 120 + Bia Pet 100 + Bia Bom Đen 85)

## Nguyên nhân

`DriverCollectionReportService` hardcode biểu thức ngày lập đơn, trong khi phần còn lại của hệ thống (`DeliveryService`, `RegionService`, `routes/api/driver.js`, `routes/delivery.js`) đã dùng chung `PreOrderSQL.DELIVERY_DATE_EXPR` xử lý đúng việc này.

## Thay đổi

Dùng chung `PreOrderSQL.DELIVERY_DATE_EXPR` cho cả 2 query trong `DriverCollectionReportService`:

- Đơn đã `RELEASED` → ngày giao = `DATE(s.preorder_date)`
- Đơn thường → giữ nguyên `COALESCE(DATE(s.created_on), DATE(s.date))`

Đơn `SCHEDULED` (chưa release) vẫn bị loại — đúng nghiệp vụ (chưa giao thì chưa tính).

## Kiểm chứng

Query trên dữ liệu production sau khi sửa:

| | Trước | Sau |
|---|---|---|
| Bia Bom Vàng | — | 120 |
| Bia Pet (Chai Nhựa) | — | 100 |
| Bia Bom Đen | 85 | 85 |
| **Tổng** | **85** | **305** |

## Test

4 test mới trong `tests/dashboard-driver-collection-report.test.js`:
- Đơn đặt trước đã RELEASED được tính theo ngày giao
- Hàng cần giao gồm đơn đặt trước đã release (dùng để xuất kho)
- Vỏ thu của đơn đặt trước đã release tính theo ngày giao
- Đơn đặt trước CHƯA release (SCHEDULED) không tính vào ngày giao

Toàn bộ: **83 suites / 1677 tests PASS**.
