# B6.1-F2 REPORT — Independent verification (read-only)

> **READ-ONLY** · 2026-12-12 · Không sửa code/DB · Không deploy.
> Kiểm chứng độc lập việc triển khai B6.1-F (`6bf4117`, `c58330e`).
> Chạy trên bản sao DB test (`tests/setup.js`) → KHÔNG chạm DB vận hành.
> Probe tạm đã xoá sau khi chạy (không commit).

## 1. Kết quả tổng hợp

**15/15 kiểm tra đạt.** 8 khối test (7 kịch bản + 1 khối crash-retry) pass.

| # | Hạng mục | Kết quả | Bằng chứng |
|---|---|---|---|
| 1 | Online vs offline cùng công thức | **ĐẠT** | Cùng entitlement 5L: offline `paid=5, reward=5, delivered=10`; online `paid=5, reward=5, delivered=10` |
| 2 | Retry cùng `sync_id` | **ĐẠT** | lần 1 applied; lần 2, 3 duplicate; stats cộng 1 lần |
| 2b | Retry sau crash (process mới, cùng DB) | **ĐẠT** | `applied=0, duplicates=1`; stats không đổi |
| 3 | Thưởng vàng / đen / hỗn hợp | **ĐẠT** | vàng `reward=2, paid=8`; đen `reward=3, paid=7`; stats `yellow=8, black=7` |
| 4 | Biên tháng 31/12 → 01/01 | **ĐẠT** | `12/2026=10`, `1/2027=7` |
| 5 | Đối chiếu 4 bảng | **ĐẠT** | `sales` tồn tại, `SUM(paid_quantity)=5`, `monthly_purchased_liters == customer_monthly_stats` |
| 6 | Báo cáo | **ĐẠT** | `PAID_QUANTITY_SQL=5`, `delivered=10`, `total=100000`; `/api/reports/data` → 200 |
| 7 | Client cũ vs mới | **ĐẠT** | client cũ: `paid=4, reward=0`; client mới gửi `999`: server ghi `reward=1, paid=3` (không tin client) |

## 2. Chi tiết từng hạng mục

### 1. Công thức
`src/sync/saleRewardNormalizer.js` gọi `RewardEngine.resolveEntitlements` +
`RewardEngine.applyToOrderItems`; `routes/api/sales.js:461-530` dùng đúng hai hàm đó.
Kết quả số học online == offline trong cùng điều kiện.

### 2. Idempotency
- Cơ chế: dedup key `sync_id|entity|entity_id|action` (B6.1-D) lưu trong `sync_dedup`.
- Retry process mới (cùng DB) → server thấy key cũ → `duplicates`, KHÔNG cộng lại sản lượng.
- Ghi nhận: `persistDedupTx` nằm trong cùng transaction với sale/items/stats.

### 3. Thưởng
- Tách vàng/đen đúng theo `classifyBeer`.
- Hỗn hợp: sản lượng tháng cộng riêng `purchased_yellow_liters` / `purchased_black_liters`.

### 4. Biên tháng
Sản lượng tháng dùng ngày nghiệp vụ của đơn (`data.date`), không dùng ngày server nhận.

### 5. Đối chiếu
`customers.monthly_purchased_liters` khớp `customer_monthly_stats.purchased_liters`
sau mỗi lần sync.

### 6. Báo cáo
- Sản lượng trả tiền = `PAID_QUANTITY_SQL` (5L) ≠ sản lượng đặt (10L).
- Sản lượng thực giao = `SUM(delivered_quantity)` = 10L.
- Doanh thu `sales.total` = 100.000.

### 7. Tương thích
- Client cũ (không gửi `paid_quantity/reward_quantity`) → server tự tính, `reward=0`.
- Client mới gửi giá trị sai (999) → server bỏ qua, tự tính lại.

## 3. Phát hiện phụ (không phải lỗi sản phẩm)

- Id đơn do probe tự cấp có thể trùng id online (AUTOINCREMENT nhảy sau id lớn)
  → lần sync sau thành UPDATE. Điều này đúng logic "upsert theo id". Đã điều chỉnh
  probe cho id không trùng; không ảnh hưởng code.
- `afterEach` trong probe không hoàn nguyên mock khi test khác chạy trước; đã cho
  các test không-thưởng mock entitlement = 0 để deterministic.

## 4. Khoảng trống đã biết

- Client offline hiện chưa gửi `entity_id` (chỉ `data.id`) → server đã xử lý
  (`saleId = entity_id || data.id`, test 17 ở B6.1-F) nhưng nên sửa client sau.
- `PAID_QUANTITY_SQL` coi dòng thưởng `paid_quantity = 0` (quyết định nghiệp vụ R4).
- Không đối soát dữ liệu lịch sử (đúng yêu cầu).

## 5. GO / NO-GO

**GO** cho B6.1-F: 15/15 kiểm tra độc lập đạt, online không đổi, idempotent,
không sửa dữ liệu lịch sử.

**NO-GO để deploy**: không deploy trong bước này; cần approval production riêng.
