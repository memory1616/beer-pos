# B6.1-F REPORT — Reward & paid quantity

> **READ-ONLY investigation** · 2026-12-12 · Không sửa code/DB.
> Mọi kết luận kèm `file:dòng`.

## 1. Kết luận ngắn

| # | Kết luận | Mức |
|---|---|---|
| R1 | Online: `paid_quantity`, `reward_quantity`, `reward_source`, `delivered_quantity` được ghi đầy đủ. | OK |
| R2 | Sync (`applySaleChange`) chỉ ghi 8 cột, **thiếu** `paid_quantity`, `reward_quantity`, `reward_source`, `delivered_quantity`, `reward_month/year` → mặc định 0/NULL. | **Cao** |
| R3 | Sync **không** cộng sản lượng tháng (`customer_monthly_stats`, `monthly_purchased_liters`) → mốc 300L/500L thiếu sản lượng từ đơn offline. | **Cao** |
| R4 | `PAID_QUANTITY_SQL` với dòng thưởng (reward_source/reward_quantity khác 0) dùng `paid_quantity = 0` → báo cáo coi dòng thưởng là 0L. | **Trung bình** |
| R5 | `reward_month/year` = NULL trên dòng sync → truy vấn theo tháng có thể bỏ sót. | **Trung bình** |
| R6 | Không có cơ chế idempotent cho việc ghi nhận thưởng tháng từ sync (vì sync không ghi nhận). | **Trung bình** |

## 2. Luồng dữ liệu

### Online (đầy đủ)
- `routes/api/sales.js:721-735`: `INSERT sale_items (... paid_quantity, reward_quantity, reward_source, reward_month, reward_year, delivered_quantity)`.
- `src/services/RewardEngine.js:11-18`: định nghĩa `quantity` (đặt), `paid_quantity` (tính tiền), `reward_quantity` (thưởng giao).
- `src/services/index.js:2159-2189` `updateCustomerMonthlyStats` cộng dồn sản lượng tháng.
- `routes/api/sales.js:684-704`: tính `paidLiters` rồi cập nhật `monthly_purchased_liters` + `customer_monthly_stats`.

### Offline
- `public/db.js:330-360`: queue payload `{ id, customerId, items, total, profit, date }` — `items` là mảng client tự tạo, có thể chứa paid/reward nhưng **không được đảm bảo**.

### Sync
- `routes/api/sync.js:710-718`: `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time)` → **8 cột**, thiếu các cột thưởng.
- Sync không gọi `updateCustomerMonthlyStats` (đã grep, 0 kết quả trong `routes/api/sync.js`).

### Báo cáo
- `routes/reportData.js:9, 312, 319, 325` dùng `PAID_QUANTITY_SQL`.
- `src/services/rewardDeduction.js:227-240`: dòng có thưởng → `COALESCE(paid_quantity, 0)`.

### Hóa đơn
- `public/js/sales.js:582-595, 909-910`: hiển thị paid/reward; nếu = 0 sẽ hiện sai.

### Công nợ
- Công nợ tính trên `sales.total`, không phụ thuộc paid_quantity → **ít ảnh hưởng trực tiếp**, nhưng tổng đơn có thể đã tính sai ở client.

## 3. Tác động nghiệp vụ

1. **Bia khuyến mãi**: đơn offline có thưởng → sync lưu `reward_quantity = 0`, `reward_source = NULL` → báo cáo và lịch sử khách mất dấu thưởng.
2. **Mốc 300L/500L**: `customer_monthly_stats` thiếu lít mua từ đơn offline → khách có thể **không đạt mốc** dù đã mua đủ, hoặc mốc bị trễ.
3. **Sản lượng tháng**: `purchased_liters` thấp hơn thực tế.
4. **Doanh thu/lợi nhuận**: `sales.total/profit` vẫn được sync → doanh thu đúng; nhưng báo cáo theo sản phẩm dùng `PAID_QUANTITY_SQL` → số lượng bán có thể sai (dòng thưởng bị tính 0).
5. **Paid vs promotional**: mất phân biệt; mọi dòng thành "bình thường".
6. **Trả thưởng trùng**: nếu sau này sync cũng ghi nhận thưởng mà không idempotent → nguy cơ trả hai lần. `RewardEngine.recordClaim` đã idempotent theo `reward_history` note (`RewardEngine.js:169-177`).

## 4. Ai nên tính/own?

Đề xuất: **server là SSOT**.
- Client offline chỉ ghi đơn + dòng hàng thô (quantity, price) và **không** quyết định thưởng.
- Server (RewardEngine + PromotionService) tính lại `paid_quantity`, `reward_quantity`, cập nhật monthly stats khi nhận sync.
- Lý do: công thức tập trung ở `rewardDeduction.js`; tránh client cũ/sai phiên bản.

## 5. Kiến trúc đề xuất (CHƯA triển khai)

1. Sync lưu thêm cột thưởng nếu client gửi; nếu không → server tính lại bằng `RewardEngine`/`rewardDeduction`.
2. Sync gọi `updateCustomerMonthlyStats` trong cùng transaction (idempotent theo `sync_id`).
3. Bổ sung job đối soát: so `SUM(paid_quantity)` theo tháng với `customer_monthly_stats`.
4. `PAID_QUANTITY_SQL`: xem lại quy ước dòng thưởng (0L hay tính theo quantity?) — cần quyết định nghiệp vụ.
5. Không tính lại dữ liệu lịch sử (theo yêu cầu).

## 6. Migration

- Có thể cần backfill `customer_monthly_stats` từ sale_items (chỉ sau duyệt, có backup).
- Không bắt buộc đổi schema nếu dùng cột sẵn có.

## 7. Tương thích ngược

Client cũ gửi items không có paid/reward → server tính lại; nếu không tính được (thiếu product type) → giữ fallback `quantity`.

## 8. Test matrix

1. Đơn offline có dòng thưởng → sync giữ reward_quantity/source.
2. Monthly stats cộng đúng sau sync.
3. Mốc 300L/500L đạt đúng khi có đơn offline.
4. Retry cùng `sync_id` → không cộng đôi sản lượng.
5. Báo cáo theo sản phẩm: dòng thưởng hiển thị đúng.
6. Hóa đơn hiển thị paid/reward đúng.
7. Client cũ không gửi trường thưởng → fallback đúng.

## 10. Kết quả triển khai (2026-12-12)

Đã triển khai trong phạm vi được duyệt.

| Commit | Nội dung |
|---|---|
| `feat(sync): server-authoritative reward/paid quantity cho don offline (B6.1-F)` | `src/sync/saleRewardNormalizer.js` (mới) + `routes/api/sync.js` |
| `test(sync): 13 kich ban reward/paid quantity B6.1-F` | `tests/business/b6-1-f-reward-sync.test.js` |

### Đã làm
- Sync ghi đủ `paid_quantity`, `reward_quantity`, `reward_source`, `reward_month`,
  `reward_year`, `delivered_quantity`.
- Sản lượng tháng (`customer_monthly_stats` + `monthly_purchased_liters`) cộng
  **đúng một lần** trong cùng transaction, theo ngày nghiệp vụ.
- `saleId = entity_id || data.id` → không còn `sale_items.sale_id` null.
- total/profit server-authoritative khi đơn có thưởng.
- Không viết lại công thức: dùng `RewardEngine` (SSOT).
- Không migration mới (cột có từ migration 073).

### Không làm (ngoài phạm vi)
- Không đổi `PAID_QUANTITY_SQL` (R4 — quyết định nghiệp vụ).
- Không đụng keg balance, tồn kho, công nợ, dữ liệu lịch sử.

### Kết quả test
13/13 test B6.1-F pass; full suite **141 suite / 2305 test pass**.

### Rủi ro còn lại
- Client offline hiện chưa gửi `entity_id` (chỉ gửi `data.id`) → đã xử lý ở server,
  nhưng nên sửa client trong batch sau.
- `PAID_QUANTITY_SQL` vẫn coi dòng thưởng có `paid_quantity = 0`.
- Chưa đối soát dữ liệu lịch sử (theo yêu cầu không tính lại).

## 11. GO / NO-GO

**GO** cho B6.1-F (đã implement, test xanh, online không đổi).
**NO-GO deploy**: chưa deploy, cần approval production riêng.
