# B6.1-E REPORT — Keg balance concurrency

> **READ-ONLY investigation** · 2026-12-12 · Không sửa code/DB.
> Mọi kết luận kèm `file:dòng`.

## 1. Kết luận ngắn

| # | Kết luận | Mức |
|---|---|---|
| K1 | Sync ghi `keg_balance_after` bằng **giá trị tuyệt đối** → last-writer-wins giữa các thiết bị. | **Cao** |
| K2 | Các đường online dùng **delta** trong transaction (`updateCustomerKegBalance`) → đúng. | OK |
| K3 | Sync **không** cập nhật `keg_stats.customer_holding`; các đường online thì có. | **Trung bình** |
| K4 | `keg_transaction` sync chỉ ghi `keg_transactions_log` (audit), **không** đụng balance khách. | Cần biết |
| K5 | Hai nguồn sự thật song song: `customers.keg_balance` (số dư) và `keg_transactions_log` (lịch sử). | **Trung bình** |
| K6 | Chưa có cơ chế reconcile tự động cho balance khách. | **Trung bình** |

## 2. Đường code

### Online (delta + transaction)
- `routes/api/payments.js:31-52` `updateCustomerKegBalance`: trong `db.transaction`,
  đọc `oldBalance`, `newBalance = max(0, old + deliver - return)`, ghi tuyệt đối
  `newBalance`, rồi sync `keg_stats.customer_holding = SUM(customers.keg_balance)`.
- `routes/api/kegs.js:214-215`, `:270-271`: giao/thu vỏ dùng delta (`± quantity`).
- `routes/api/kegs.js:419-431`: thu vỏ theo đơn trong `db.transaction`.

### Sync (ghi tuyệt đối)
- `routes/api/sync.js:716-718`:
  `UPDATE customers SET keg_balance = data.keg_balance_after WHERE id = data.customer_id`
  → **ghi đè**, không phải cộng dồn, không cập nhật `keg_stats`.
- `routes/api/sync.js:890-914` `applyKegTransactionChange`: chỉ ghi `keg_transactions_log`.
- `routes/api/sync.js:218` whitelist có `keg_transaction → keg_transactions_log`.

### Audit log
- `routes/api/kegs.js:161-177` `logKegTransaction` → `AuditService.logKeg`
  (lưu `inventoryAfter`, `emptyAfter`, `holdingAfter`).
- `routes/api/kegs.js:563-610` đọc lịch sử `keg_transactions_log`.

## 3. Kịch bản lỗi

Thiết bị A và B đều offline, cùng khách C có `keg_balance = 10`:
1. A giao 2 vỏ → snapshot 12.
2. B thu 3 vỏ → snapshot 7.
3. Cả hai sync: giá trị ghi cuối cùng thắng → 12 hoặc 7, **mất** một phép +/-.
4. Thêm nữa: `keg_stats.customer_holding` không đổi → tổng hệ thống lệch với tổng khách.

## 4. Đánh giá các thiết kế

| # | Thiết kế | Ưu | Nhược |
|---|---|---|---|
| 1 | Ledger bất biến (`keg_transactions_log` là nguồn) | Có audit đầy đủ; reconcile được; chống mất delta | Cần tổng hợp; bảng hiện thiếu `before/after` chuẩn hoá, và cột balance snapshot có thể lệch |
| 2 | Delta-based updates | Đúng khi có lock/transaction; đơn giản | Vẫn lỗ nếu client tính delta sai hoặc gửi trùng |
| 3 | Optimistic concurrency (`version` cột) | Phát hiện xung đột | Cần migration + UI xử lý conflict |
| 4 | Idempotent transaction (dùng `sync_id` sẵn có) | Chặn ghi trùng | Không giải quyết mất delta của hai thao tác khác nhau |
| 5 | Reconcile định kỳ | Phát hiện/khôi phục | Không ngăn lỗi gốc |

## 5. Nguồn sự thật (đề xuất)

`keg_transactions_log` là **authoritative** cho biến động; `customers.keg_balance` là
**materialized balance** tái tạo được bằng tổng hợp ledger.

## 6. Kiến trúc đề xuất (CHƯA triển khai)

1. Sync gửi **delta có dấu** + `sync_id` (không gửi snapshot tuyệt đối) hoặc
   gửi sự kiện vỏ giao/thu, không gửi balance.
2. Server áp delta trong transaction, cập nhật cả `customers.keg_balance` và
   `keg_stats.customer_holding`.
3. Idempotent theo `sync_id` (đã có hạ tầng dedup B6.1-D).
4. Job reconcile: so sánh ledger tổng với balance; báo cáo lệch, không tự ghi.
5. Giữ `keg_balance_after` chỉ để hiển thị lịch sử, không dùng để ghi.

## 7. Migration

- Không bắt buộc schema nếu dùng ledger hiện có; có thể cần thêm cột
  `before_balance/after_balance/delta` vào `keg_transactions_log` (migration riêng).
- Backfill: tính lại balance từ ledger cho khách bị lệch (chỉ sau khi duyệt).

## 8. Test matrix

1. Hai thiết bị sync cùng khách, khác thao tác → tổng delta đúng.
2. Retry cùng `sync_id` → không cộng đôi.
3. Sync trong khi có giao dịch online đồng thời.
4. `keg_stats.customer_holding` khớp `SUM(keg_balance)` sau mọi đường.
5. Reconcile phát hiện lệch giả lập.
6. `keg_balance` không âm.

## 9. Thứ tự triển khai / rollback

1. Thêm reconcile read-only + báo cáo lệch.
2. Đổi sync sang delta (gate bằng feature flag).
3. Bật idempotent theo `sync_id`.
4. Rollback: tắt flag, quay lại snapshot cũ; ledger không đổi nên an toàn.

## 10. Kết quả triển khai (2026-12-12)

Đã triển khai hướng A (delta + idempotent + reconcile sau).

| Commit | Nội dung |
|---|---|
| `feat(sync): ap delta so vo khach thay vi ghi de tuyet doi (B6.1-E)` | `src/sync/kegBalance.js` (mới) + `routes/api/sync.js` + `tests/business/b6-1-e-keg-concurrency.test.js` |

### Đã làm
- Sync KHÔNG còn `UPDATE customers SET keg_balance = keg_balance_after`.
- Áp delta `deliver_kegs - return_kegs` (hoặc suy ra từ `delivered_quantity`) trong transaction.
- Đồng bộ `keg_stats.customer_holding = SUM(customers.keg_balance)` sau mỗi thay đổi.
- Chỉ áp cho đơn TẠO MỚI; kẹp không âm.
- Idempotent nhờ dedup `sync_id` có sẵn (cùng transaction).
- `keg_balance_after` giữ lại làm snapshot hiển thị trên `sales`.

### Không làm
- Không đổi handler `customer` (chỉnh tay qua `POST /api/payments/keg/update-balance` vẫn là tuyệt đối, có audit log).
- Chưa thêm job reconcile tự động (đề xuất bước sau).

### Kết quả test
8/8 test B6.1-E pass; full suite **142 suite / 2313 test pass**.

## 11. GO / NO-GO

**GO** cho B6.1-E (delta đúng, không mất cập nhật, test xanh).
**NO-GO deploy**: chưa deploy, cần approval production riêng.
