## Bối cảnh

Mục "ĐƠN GẦN ĐÂY" ở trang `/sale` (Admin) và `/api/driver/sale` (Tài xế) có bộ lọc "Hôm nay" (mặc định khi mở trang). Bộ lọc này dùng:

```sql
AND s.created_on = ?
```

Đây là **ngày lập đơn**. Đơn ĐẶT TRƯỚC đã release có:
- `created_on` = hôm qua (29/11) — ngày lập đơn
- `preorder_date` = hôm nay (30/11) — **ngày giao**

→ Đơn đặt trước bị loại khỏi danh sách "ĐƠN GẦN ĐÂY" của ngày giao. Admin và tài xế không thấy đơn.

## Hiện trường (production 2026-11-30)

Đơn #1186 (Nhi Nhỏ) và #1187 (Ốc Béo - Bến Cầu): lập 29/11, giao 30/11, đã release 06:00, gán tài xế `giaohang01`.
→ Không xuất hiện trong "ĐƠN GẦN ĐÂY" bộ lọc "Hôm nay".

## Nguyên nhân

`routes/sales.js` và `routes/api/driverSale.js` hardcode `s.created_on`, trong khi phần còn lại của hệ thống (`DeliveryService`, `RegionService`, `routes/api/driver.js`, `routes/delivery.js`) đã dùng chung `PreOrderSQL.DELIVERY_DATE_EXPR` xử lý đúng việc này.

## Thay đổi

Dùng chung `PreOrderSQL.DELIVERY_DATE_EXPR` cho cả:
- Điều kiện lọc `today=1`
- `ORDER BY` ưu tiên đơn trong ngày

| Loại đơn | Ngày dùng để lọc |
|---|---|
| Đặt trước đã `RELEASED` | `DATE(s.preorder_date)` — ngày giao |
| Đơn thường | `COALESCE(DATE(s.created_on), DATE(s.date))` — ngày lập đơn |

Đơn `SCHEDULED` (chưa release) giữ nguyên hành vi cũ — vẫn lọc theo `created_on`.

## Test

3 test mới trong `tests/sale-history-today-filter.test.js`:
- Admin: đơn đặt trước lập hôm qua, giao hôm nay (đã release) → vẫn thấy
- Admin: đơn đặt trước giao ngày khác → không thấy trong bộ lọc hôm nay
- Tài xế: đơn đặt trước lập hôm qua, giao hôm nay (đã release) → vẫn thấy

Toàn bộ: **83 suites / 1680 tests PASS**.
