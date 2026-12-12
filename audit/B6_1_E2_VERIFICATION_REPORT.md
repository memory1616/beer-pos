# B6.1-E2 REPORT — Independent verification (read-only)

> **READ-ONLY** · 2026-12-12 · Không sửa code/DB · Không deploy.
> Kiểm chứng độc lập B6.1-E (`8eec8f5`). Chạy trên bản sao DB test
> (`tests/setup.js`) → KHÔNG chạm DB vận hành. Probe tạm đã xoá (không commit).

## 1. Kết quả tổng hợp

**8/8 kiểm tra đạt.**

| # | Hạng mục | Kết quả | Bằng chứng |
|---|---|---|---|
| 1 | Cộng dồn giao vỏ | ĐẠT | 2 + 3 = 5 |
| 2 | Thu vỏ | ĐẠT | 5 − 2 = 3 |
| 3 | Hai thiết bị xen kẽ (snapshot tuyệt đối lệch) | ĐẠT | 10 + 2 − 5 = 7 (last-writer-wins sẽ ra 5) |
| 4 | Retry cùng `sync_id` ×3 | ĐẠT | vẫn = 4 |
| 5 | `keg_stats.customer_holding` == SUM | ĐẠT | 3585 == 3585 |
| 6 | Xoá đơn qua sync | ĐẠT | 5 → 0 (saleDelete hoàn vỏ) |
| 7 | Không âm | ĐẠT | thu 9 khi giữ 1 → 0 |
| 8 | Chứng minh khác last-writer-wins | ĐẠT | = 7, không phải 5 |

## 2. Ghi chú kỹ thuật

- Kịch bản 3 là bằng chứng cốt lõi: nếu server còn ghi tuyệt đối
  `keg_balance_after` (mô hình cũ), kết quả sẽ là **5** (thiết bị ghi sau thắng,
  mất +2 của thiết bị kia). Với delta, kết quả đúng là **7**.
- Kịch bản 6 xác nhận nhánh `delete` cũng dùng delta
  (`src/services/saleDelete.js:273-277`: `current − deliver + return`).
- Idempotency dựa trên dedup `sync_id` ở `/api/sync/push` (cùng transaction).

## 3. Khoảng trống đã biết

- Handler `customer` trong sync vẫn ghi tuyệt đối `keg_balance` (khách đã có).
  Đây là "đồng bộ trạng thái khách", không phải giao dịch vỏ; chỉnh tay qua
  `POST /api/payments/keg/update-balance` vẫn là kênh chuẩn (có audit log).
  Nếu client offline đồng bộ customer trong lúc thiết bị khác ghi vỏ cho cùng
  khách → có thể ghi đè. **Đề xuất bước sau**: loại `keg_balance` khỏi payload
  customer sync (hoặc chuyển sang delta).
- Chưa có job reconcile tự động `SUM(keg_balance)` vs `keg_stats.customer_holding`.

## 4. GO / NO-GO

**GO** cho B6.1-E (delta đúng, không mất cập nhật, idempotent, holding đồng bộ).

**NO-GO để deploy**: không deploy trong bước này; cần approval production riêng.
