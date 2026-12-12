# B6.1 SYNC TEST MATRIX

> Kế hoạch regression test cho offline sync sale + sale_items.
> Trạng thái hiện tại: **0/11 test tồn tại** (chỉ có `bp-sync-01-push-idempotency.test.js`
> phủ dedup customer, không phủ sale).
> Sẽ triển khai sau khi được duyệt.

## Quy ước

- File đề xuất: `tests/business/b6-1-sync-sale-integrity.test.js`.
- Dựng app bằng `express()` + `routes/api/sync` (giống `bp-sync-01`).
- Mỗi test tự tạo customer/product riêng, không phụ thuộc dữ liệu có sẵn.

| # | Kịch bản | Dữ liệu vào | Kỳ vọng | Mức | Trạng thái |
|---|---|---|---|---|---|
| 1 | Đơn hợp lệ nhiều dòng hàng | sale create + 3 items hợp lệ | `sales` có 1 dòng, `sale_items` = 3, tồn kho giảm đúng, `synced=1` | P0 | ❌ Chưa có |
| 2 | Đơn có dòng thưởng | items có `reward_quantity`, `reward_source` | Lưu đúng trường thưởng, không bị gộp thành dòng thường | P1 | ❌ |
| 3 | Đơn có sản phẩm trả lại | items + return info | `returned_amount/quantity` đúng, tồn kho cộng lại | P1 | ❌ |
| 4 | Product ID không tồn tại | items[0].product_id = 999999 | Trả `failed`, **không** tạo sale mồ côi | P0 | ❌ |
| 5 | Thiếu `items` khi create sale | sale create không có `items` | Bị từ chối (`400`/`failed`) HOẶC được ghi nhận là chủ ý (cần quyết định contract) | P1 | ❌ |
| 6 | `items` rỗng | `items: []` | Bị từ chối; không có sale | P1 | ❌ |
| 7 | Lỗi DB khi chèn item | ép lỗi `INSERT sale_items` | **Rollback toàn bộ**: không có sale, không có item, không ghi dedup | P0 | ❌ |
| 8 | Gửi trùng sync request | cùng `sync_id` 2 lần | Lần 2 = `duplicates`, không ghi thêm; tồn kho/đơn không đổi | P0 | ❌ (có bản customer tương tự ở `bp-sync-01`) |
| 9 | Retry sau timeout | gửi lần 1 thành công nhưng client không nhận ack → gửi lại | Không tạo đơn thứ 2 (khi có `sync_id`) | P0 | ❌ |
| 10 | Đồng bộ song song | 2 request cùng lúc cùng `sync_id` | Chỉ 1 lần ghi; lần kia = duplicate | P1 | ❌ |
| 11 | Đối soát offline ↔ online | tạo đơn offline (Dexie) → push → pull | Client và server khớp `total`, `profit`, số item, tồn kho | P1 | ❌ |

## Điều kiện pass chung

- Không tạo được sale mà không có item (trừ khi contract cho phép rõ ràng).
- Không bao giờ để sale commit khi item lỗi.
- Không ghi trùng khi retry có `sync_id`.
- Tồn kho sau sync khớp với tổng item.

## Liên quan

- `audit/B6_1_OFFLINE_SYNC_AUDIT.md` §4 (atomicity), §7 (đề xuất).
- `tests/business/bp-sync-01-push-idempotency.test.js` (mẫu dựng app).
