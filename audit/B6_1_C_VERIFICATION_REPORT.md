# B6.1-C VERIFICATION REPORT

> Independent, **READ-ONLY** code review of commits `054f7a7`, `775beae`, `59be005`.
> 2026-12-12 · Không sửa code/dữ liệu. Mọi nhận định kèm `file:dòng`.
> Tests đã chạy lại (không đổi): sync-related **29/29 pass**; full suite trước đó **2281 pass**.
> Existing DB pragma: `foreign_keys = ON` (`database.js:480`).

## Tóm tắt

| # | Hạng mục | Đánh giá |
|---|---|---|
| 1 | Atomicity dưới request đồng thời | **ĐẠT về atomicity** (SQLite single-writer + transaction). Rủi ro phụ: write lock giữ lâu hơn. |
| 2 | Dedup correctness & uniqueness | **ĐẠT** nhưng có điểm yếu: khoá dedup là `sync_id|entity|entity_id|action`, primary key chỉ trên `sync_id`. |
| 3 | Retry sau crash/timeout | **ĐẠT** với client gửi `sync_id`. |
| 4 | Dead-letter qua restart SW/browser | **ĐẠT về lưu trữ**; nhưng **không tự retry** và **không có UI**. |
| 5 | retryDeadLetter() chống trùng | **ĐẠT** (đưa về `synced=0`, `sync_id` ổn định nên server dedup). |
| 6 | `synced=2` với readers/cleanup/UI | **ĐẠT (không phá vỡ)**, nhưng **thiếu hiển thị** → item "vô hình" với người dùng. |
| 7 | Dispatch lỗi sau commit | **ĐẠT** (fail-open, không ảnh hưởng sale). |
| 8 | Keg balance đồng thời | **RỦI RO**: ghi đè giá trị tuyệt đối `keg_balance_after`, không phải delta. |
| 9 | Tương thích client cũ | **ĐẠT** (thiếu items chỉ cảnh báo). |
| 10 | `SYNC_STRICT_SALE_ITEMS` | **ĐẠT** hành vi; **thiếu test** cho cờ. |
| 11 | `reward_quantity` thiếu | **ĐÃ BIẾT**, tác động nghiệp vụ đã ghi nhận một phần; **cần bổ sung tài liệu**. |

---

## 1. Atomicity dưới request đồng thời

- `applySaleChange` bọc `db.transaction` cho sale + sale_items + keg (`routes/api/sync.js:645-700`), dedup ghi bằng `persistDedupTx` **trong** cùng transaction (`:446-478`).
- SQLite (better-sqlite3) là single-writer: hai request đồng thời được tuần tự hoá. Transaction lồng nhau = SAVEPOINT → rollback toàn bộ nếu handler con lỗi.
- **Kết luận:** không thể có partial write (đã kiểm chứng bởi test 7: rollback).
- **Rủi ro phụ:** transaction giữ write lock lâu hơn trước (thêm validate + items + dedup). Với batch lớn trên LAN nhiều thiết bị có thể tăng `SQLITE_BUSY`. `busy_timeout` do `database.js` cấu hình (không đổi trong batch này).

## 2. Dedup correctness & uniqueness

- Khoá: `[sync_id, entity, entity_id, action].join('|')` (`sync.js:394-397`).
- Bảng: `sync_dedup (sync_id TEXT PRIMARY KEY)` (`sync.js:92-97`) → **unique chỉ trên `sync_id`**, trong khi khoá logic gồm 4 thành phần.
- Hệ quả: nếu client tái sử dụng cùng `sync_id` cho entity khác, `INSERT OR IGNORE` sẽ **im lặng bỏ qua** dòng dedup thứ hai → lần retry sau, change thứ hai **không bị coi là duplicate** (vì đọc theo key 4 phần tử). Test hiện có (`bp-sync-01` "sync_id đã dùng cho entity KHÁC") vẫn pass vì dedup RAM chưa bị xoá trong cùng tiến trình.
- Đây là **edge case chưa được test** (xem §Missing tests M2), không phải regression của B6.1-A.

## 3. Retry sau crash/timeout

- Client SW dùng `sync_id = 'sw-' + item.id`, ổn định khi item còn trong queue (`sw.v2.js:465`).
- Crash trước commit → không có sale, không dedup → retry ghi đúng 1 lần.
- Crash sau commit → sale + dedup đã cùng transaction → retry nhận `duplicates`.
- **ĐẠT.** Nếu client **không** gửi `sync_id` (client rất cũ) vẫn có thể trùng — hành vi này đã được ghi nhận, không đổi.

## 4. Dead-letter qua restart SW/browser

- `incrementRetryCount` khi `retry_count >= MAX_RETRIES (6)` đặt `synced=2`, `dead_letter_at`, giữ payload (`sw.v2.js:287-310`).
- Dữ liệu nằm trong IndexedDB → **bền qua restart SW/browser**.
- **Nhưng:** `processSyncQueue` chỉ đọc `index('synced').getAll(IDBKeyRange.only(0))` (`sw.v2.js:473`) → item dead-letter **không bao giờ tự retry**; phải gọi thủ công `retryDeadLetter()`.
- **Không có nút UI nào gọi `retryDeadLetter()`** (chỉ gán `self.retryDeadLetter`, `sw.v2.js:461`). Người dùng không có cách nào tự thấy hoặc đẩy lại.
- **Đánh giá:** dữ liệu KHÔNG mất (tốt hơn trước), nhưng có nguy cơ "mất chức năng" (functional loss) vì không hiển thị.

## 5. retryDeadLetter() chống trùng

- Cursor đưa `synced=2` → `0`, reset `retry_count`, xoá `dead_letter_at` (`sw.v2.js:444-460`), rồi `processSyncQueue()`.
- Nếu item đã được server áp dụng trước đó (ack mất) → `sync_id` không đổi → server trả `duplicates` → xoá khỏi queue. **ĐẠT.**
- Edge: nếu `cursor.update` lỗi giữa chừng, một phần item đã reset → được xử lý ở lần sau (idempotent).

## 6. `synced=2` với queue readers / cleanup / UI

| Reader | Lọc | Ảnh hưởng `synced=2` |
|---|---|---|
| `processSyncQueue` (`sw.v2.js:473`) | chỉ `0` | Bỏ qua dead-letter ✔ |
| `countPendingQueue` (`public/sync.js:567`) | chỉ `0` | Không đếm dead-letter → UI hiện "0 chờ" dù còn item ❌ |
| `syncQueueToCloud` (`public/sync.js:671`) | chỉ `0` | Bỏ qua ✔ |
| `getPendingSyncItems` (`public/db.js:462`) | chỉ `0` | Bỏ qua ✔ |
| `clearSyncedItems` (`public/db.js:473`) | xoá `1` | Không xoá dead-letter ✔ |
| `markAsSynced` (`public/db.js:468-470`) | set `1` theo id | Có thể ghi đè dead-letter nếu gọi nhầm id |

- **Không có cleanup nào xoá `synced=2`** → không mất dữ liệu.
- **Khuyến nghị (chưa làm):** hiển thị số dead-letter + nút "Thử lại" trên UI; cân nhắc cảnh báo khi có item dead-letter.

## 7. Dispatch lỗi sau commit

- `applyAutoDispatch` chạy **sau** `applyTx()` (`sync.js:702-705`); hàm tự bọc `try/catch` (fail-open).
- Lỗi dispatch không rollback sale; đơn vào `UNASSIGNED` (`sync.js:31-45`). **ĐẠT.**
- Lưu ý: `applyAutoDispatch` đọc lại `customer_id` từ DB, đúng với giá trị đã lưu (kể cả khi `data.customer_id` không khớp).

## 8. Keg balance đồng thời

- `UPDATE customers SET keg_balance = ? WHERE id = ?` ghi **giá trị tuyệt đối** `keg_balance_after` (`sync.js:694`), không phải delta.
- Nếu hai thiết bị sync hai đơn của cùng khách gần như đồng thời, giá trị sau ghi đè giá trị trước → **có thể mất một phép cộng/trừ**.
- Trong transaction nên tuần tự, nhưng giá trị client gửi lên là snapshot lúc offline → **last-writer-wins** về mặt nghiệp vụ.
- Đây là hành vi **có từ trước**, không phải regression; B6.1-A chỉ đưa nó vào transaction.

## 9. Tương thích client cũ

- Sale thiếu `items`: chỉ `logger.warn` (`salePayloadValidator.js:66-74`). Test 5 xác nhận vẫn applied.
- `items: []` bị từ chối (`:60-62`) → client cũ gửi mảng rỗng sẽ nhận `failed` và **retry đến dead-letter** thay vì mất. Hợp lý, nhưng cần theo dõi telemetry.
- Loại đơn không phải `sale` (vd. `replacement`) → không bị ràng buộc items.

## 10. `SYNC_STRICT_SALE_ITEMS`

- Bật (`=1`) → thiếu items trả `missing_sale_items` (`salePayloadValidator.js:68-70`).
- Tắt (mặc định) → cho qua + cảnh báo.
- **Chưa có test nào** cho cả hai nhánh (xem M1).

## 11. `reward_quantity` thiếu

- Handler sync chỉ ghi 8 cột (`sync.js:683-690`), không gồm `paid_quantity`, `reward_quantity`, `reward_source`, `delivered_quantity`.
- Test 2 (đã sửa) xác nhận `reward_quantity` lưu = 0 và ghi chú "known gap".
- **Tác động nghiệp vụ:** đơn thưởng sync về server mất dấu là thưởng; cột `paid_quantity` mặc định 0 có thể làm báo cáo sản lượng tháng tính theo `paid_quantity` (`sales.js:2014-2027`) thấy 0. **Cần đo trên dữ liệu thật và tài liệu hoá** trước khi bật strict.

---

## Untested edge cases (Missing tests)

| ID | Kịch bản | Lý do |
|---|---|---|
| M1 | `SYNC_STRICT_SALE_ITEMS=1` → thiếu items bị từ chối | Cờ chưa được test |
| M2 | Cùng `sync_id` cho 2 entity khác nhau sau khi dedup RAM bị xoá | Lộ điểm yếu PRIMARY KEY |
| M3 | `items` chứa `reward_quantity`/`paid_quantity` → xác nhận gap có chủ ý | Tài liệu hoá hành vi |
| M4 | `type='replacement'` không có items → phải pass | Bảo vệ contract loại đơn |
| M5 | Hai request đồng thời khác `sync_id`, cùng khách, cùng `keg_balance_after` | Kiểm chứng §8 |
| M6 | `entity_id` null + `action='create'` | Hành vi id tự tăng? |
| M7 | Dead-letter + `retryDeadLetter` (mô phỏng IndexedDB) | Chưa có test SW |
| M8 | Dispatch ném lỗi sau commit → sale vẫn tồn tại | Fail-open |

## Production risks

| Mức | Rủi ro |
|---|---|
| **Cao** | Dead-letter không có UI → đơn offline "kẹt" mà người bán không biết. Cần UI hoặc cảnh báo. |
| **Trung bình** | `keg_balance_after` last-writer-wins khi nhiều thiết bị sync đồng thời. |
| **Trung bình** | Sale sync không cập nhật tồn kho → lệch kho giữa client/server (ngoài phạm vi batch này, nhưng cần theo dõi). |
| **Trung bình** | `reward_quantity`/`paid_quantity` = 0 có thể làm sai báo cáo sản lượng tháng. |
| **Thấp** | Write lock giữ lâu hơn → `SQLITE_BUSY` trong batch lớn. |
| **Thấp** | PRIMARY KEY dedup chỉ trên `sync_id`. |

## Tiêu chí hoàn thành B6.1-A (xác minh độc lập)

| Tiêu chí | Kết quả |
|---|---|
| Không partial write | ✅ (test 7 + code transaction) |
| Không đơn trùng khi retry | ✅ khi có `sync_id` (test 8-10) |
| Không mất queue im lặng | ✅ dữ liệu giữ lại; ⚠️ chưa có UI |
| 11 test pass | ✅ 11/11 |
| Suite cũ pass | ✅ 29/29 sync; 2281 full |
| Không đổi tài chính/tồn kho | ✅ trong phạm vi đã duyệt |

## B6.1-D update (2026-12-12) — sau khi implement

Đã triển khai B6.1-D (commit `0ef1fed`, `d33aac4`, `8f5d4e5`, `62e0ed4`) và xử lý các điểm dưới đây:

| Hạng mục | Trước B6.1-D | Sau B6.1-D |
|---|---|---|
| 4/6. Dead-letter UI | Không có UI; `synced=2` vô hình | Modal Cloud hiển thị số pending riêng và dead-letter riêng, danh sách đơn bị ảnh hưởng + lỗi gần nhất + thời điểm, nút "Thử lại" (disabled khi đang chạy, báo kết quả) |
| 2. Dedup uniqueness | PK chỉ trên `sync_id`; cùng sync_id cho entity khác bị nuốt | Lưu **key đầy đủ** trong cột `sync_id` (không đổi schema); tái sử dụng sync_id cho thao tác khác → `conflicts` |
| 5. retryDeadLetter | Chạy được nhưng không chống song song | `_retrying` chống chạy song song; trả kết quả `{moved, ok, remaining, error}` |
| M1, M2, M6 | Chưa có test | `tests/business/b6-1-d-dead-letter.test.js` (11 test) + test khôi phục sau restart SW |

### Hợp đồng idempotency (chốt)

- `sync_id` được coi là **duy nhất toàn cục** cho một thao tác.
- Cùng `sync_id` + cùng `entity/entity_id/action` → `duplicates` (ack an toàn).
- Cùng `sync_id` + thao tác khác → `conflicts` với `reason: sync_id_reused_for_other_operation` (không ack nhầm).
- Thiếu `sync_id` → xử lý bình thường, không dedup (tương thích client cũ).
- Dòng dedup cũ (chỉ lưu `sync_id` trần) vẫn được coi là đã xử lý.

### Còn tồn tại (đã ghi nhận, ngoài phạm vi)

- `keg_balance_after` vẫn last-writer-wins khi nhiều thiết bị sync đồng thời (B6.1-D không sửa theo yêu cầu loại trừ).
- `reward_quantity`/`paid_quantity` vẫn = 0 khi sync (loại trừ).
- Không có nút retry tự động; người dùng phải mở modal Cloud để bấm thử lại.
- `main` chưa push lên remote (không deploy).

## GO / NO-GO

**GO** cho B6.1-D: đủ điều kiện hoàn thành B6.1-D (dead-letter hiển thị, thử lại thủ công, dedup xác định, M1/M2/M6 pass, 140 suite / 2292 test pass).

**NO-GO để deploy** vẫn giữ nguyên cho đến khi có batch xử lý `reward_quantity`/keg concurrency và được duyệt riêng.
Không deploy trong bước này. Chờ approval trước khi implement tiếp.

## B6.1-F update (2026-12-12)

Đã triển khai B6.1-F (sync ghi đủ cột thưởng + cộng sản lượng tháng đúng một lần,
dùng lại `RewardEngine`). Full suite: **141 suite / 2305 test pass**.
Chi tiết: `audit/B6_1_F_REWARD_QUANTITY_REPORT.md`. B6.1-E vẫn chờ duyệt riêng.
