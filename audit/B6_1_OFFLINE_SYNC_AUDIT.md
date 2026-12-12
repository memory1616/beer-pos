# B6.1 AUDIT REPORT — Offline sync data integrity

> **READ-ONLY investigation** · 2026-12-12 · BeerPOS local workspace.
> Không sửa code/dữ liệu. Mọi phát hiện kèm `file:dòng`.
> Tài liệu liên quan: `audit/B6_INVESTIGATION_REPORT.md` (60 đơn thiếu dòng hàng),
> `audit/B6_1_SYNC_TEST_MATRIX.md`, `audit/OPTIMIZATION_ROADMAP.md`.

---

## 1. Kết luận tổng quan

| # | Kết luận | Mức |
|---|---|---|
| C1 | `applySaleChange` ghi `sales` rồi mới ghi `sale_items` **ngoài một transaction** → có thể lưu đơn thiếu dòng hàng (partial write). | **P0 — CONFIRMED (theo code)** |
| C2 | Server **không yêu cầu** `sale_items`: `data.items` là tuỳ chọn. Đơn hợp lệ về mặt API khi không có items. | P1 |
| C3 | `product_id` trong sale_items **không được kiểm tra** tồn tại (không có FK enforcement trong đường sync). | P1 |
| C4 | Sync `sale` **không cộng/trừ tồn kho**, không ghi công nợ/keg → đơn đồng bộ không nhất quán nghiệp vụ với luồng tạo đơn chuẩn. | P1 |
| C5 | Dedup ghi `sync_dedup` **sau khi** áp dụng (ngoài transaction) → crash giữa chừng có thể áp dụng lần 2. | P2 |
| C6 | Dedup chỉ có khi client gửi `sync_id`; client cũ vẫn ghi trùng khi retry. | P2 |
| C7 | `sw.v2.js` xoá item khỏi queue theo `appliedIdx` → đúng; nhưng fallback xoá tất cả khi server không trả `applied` và `resp.ok`. | P2 |
| C8 | `queueForSync` dedup bằng hash body → hai thao tác giống hệt nhau (vd. 2 đơn cùng sản phẩm cùng giá cùng path) có thể bị nuốt mất một. | P2 |
| C9 | Không có test nào phủ sale sync + sale_items + atomicity. | P1 |

**Không kết luận** được các sale id 999xxx có nguồn gốc từ sync hay không (không có log nguồn) → xem §5.

---

## 2. Task 1 — Trace luồng sync

### 2.1 Offline tạo đơn (client)
- `public/db.js:330-360` `createSale`: **có** transaction Dexie gồm `sales`, `sale_items`, `products`, `sync_queue`. Đơn offline + dòng hàng + queue được ghi atomic trên client.
- Payload queue: `JSON.stringify({ id: saleId, customerId, items, total, profit, date })` (`db.js:353-357`).
- Lưu ý: tên trường là `customerId` (camelCase), trong khi handler server đọc `customer_id`.

### 2.2 Service Worker queue
- `public/sw.v2.js:233-280` `queueForSync(method, url, body, headers)`:
  - `entity` suy ra từ path (`getEntityFromPath`, `sw.v2.js:189-197`).
  - `dedup_key = method:pathname:hash(body)` (`sw.v2.js:200-209`).
  - Nếu đã có item cùng dedup → **bỏ qua** (`return true`, `sw.v2.js:263`).
  - `data` = body JSON đã parse.

### 2.3 Gửi lên server
- `public/sync.js:680-695`: map queue → `{ sync_id: 'sw-'+id, entity, entity_id: data.id, action, data, client_updated_at }`, POST `/api/sync/push`.

### 2.4 Xác nhận (ack)
- `public/sync.js:700-748` và `sw.v2.js:505-525`: xoá item khỏi queue khi index nằm trong `applied` hoặc `duplicates`; giữ lại khi `failed`/`conflict`.

### 2.5 Retry
- `sw.v2.js:287-309` `incrementRetryCount`: tăng `retry_count`; đạt `MAX_RETRIES = 6` (`sw.v2.js:23`) → **xoá item im lặng**. Đây là đường mất dữ liệu offline.

### 2.6 Server xử lý
- `POST /api/sync/push` (`routes/api/sync.js:373`):
  - Validate entity/action (`:404-414`).
  - Dedup (`:420-423`).
  - Conflict check theo `updated_at` (`:426-433`).
  - `switch` gọi `applySaleChange` (`:438`).
  - `applied.push(...)` (`:448`) + `persistDedup` (`:459`).

### 2.7 Ghi sale + sale_items (server)
`routes/api/sync.js:582-651`:

```582:651:routes/api/sync.js
function applySaleChange(action, entity_id, data) {
  if (action === 'create' || action === 'update') {
    // ... UPDATE hoặc INSERT INTO sales (KHÔNG transaction) ...
    if (data?.items && Array.isArray(data.items)) {
      db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(entity_id);
      // ... chèn từng sale_items ...
    }
  }
}
```
- Nhánh `create`: `INSERT INTO sales (...) VALUES (...)` (`:620-623`) → **không có transaction**.
- Sau đó: `applyAutoDispatch(entity_id, customer_id)` (`:627`).
- Rồi `if (data?.items && Array.isArray(data.items))` (`:630`): `DELETE FROM sale_items WHERE sale_id=?` (`:631`) và chèn từng dòng (`:632-639`).
- Cập nhật keg balance khách (`:641-643`).

### 2.8 Tạo đơn chuẩn để so sánh (không qua sync)
- `routes/api/sales.js:158` + `:654` (`INSERT sales`) và `:720-730` (`INSERT sale_items` + trừ tồn kho), nằm trong transaction.
- `src/services/SaleService.js:63-92`: `db.transaction` gồm `INSERT sales` → `INSERT sale_items` → trừ kho → keg.

---

## 3. Task 2 — Data contract

### Sale (entity `sale`)
| Trường | Bắt buộc? | Ghi chú |
|---|---|---|
| `entity_id` / `data.id` | Không bắt buộc (nếu thiếu → `INSERT` có id NULL? tạo id tự tăng) | Không validate kiểu số nguyên |
| `customer_id` | Không | Có thể NULL |
| `date`, `total`, `profit`, `deliver_kegs`, `return_kegs`, `keg_balance_after`, `type`, `note`, `status` | Không | Mặc định `type='sale'`, `status='completed'` |
| `items[]` | **Không** | Nếu thiếu → đơn không có dòng hàng |

### sale_items
| Trường | Bắt buộc? | Ghi chú |
|---|---|---|
| `product_id` | Không validate | Không kiểm tra tồn tại |
| `quantity`, `price`, `cost_price`, `profit` | Không validate | Ghi trực tiếp |
| `product_slug` | Tuỳ chọn | |
| `price_at_time` | `item.price \|\| item.price_at_time` | |

### Câu hỏi nghiệp vụ
- **Empty sale_items có hợp lệ?** Server coi là hợp lệ. Nhưng luồng tạo đơn chuẩn (`sales.js:320-321`) **từ chối** danh sách rỗng. → Hai đường có contract khác nhau.
- **Discount/promotion**: luồng chuẩn dùng `paid_quantity`, `reward_quantity`, `reward_source`; handler sync chỉ ghi `quantity/price/cost_price/profit` → **mất thông tin thưởng**.
- **Reward/return**: sync không xử lý reward rows; được biểu diễn như dòng thường nếu client gửi.
- **Tồn kho**: sync không cập nhật → khác hoàn toàn luồng chuẩn.

---

## 4. Task 3 — Atomicity & idempotency

| Kiểm tra | Kết quả | Bằng chứng |
|---|---|---|
| sales + sale_items cùng transaction? | **KHÔNG** | `sync.js:620` và `:630` không nằm trong `db.transaction` |
| Partial write | **CÓ thể xảy ra** | Lỗi khi chèn item (vd. product_id sai kiểu, disk full) → sale đã commit |
| Failed insert | Không rollback sale | `try/catch` ở `:429` chỉ đẩy vào `failed`, sale đã ghi |
| Retry sau timeout | Có thể tạo thêm sale nếu không có `sync_id` | Dedup phụ thuộc client gửi `sync_id` |
| Duplicate sync | Chặn được khi có `sync_id` | `sync_dedup` (`:88-129`) |
| Concurrent sync | SQLite single-writer tuần tự hoá; nhưng không có transaction quanh 2 lệnh | — |
| Conflict resolution | So `updated_at` | `:426-433` |
| Idempotency key | `sync_id|entity|entity_id|action` | `:389-397` |
| Ack consistency | Server báo `applied` sau khi ghi 2 lệnh riêng | `:448` |

**Kịch bản lỗi cụ thể mô phỏng:** server nhận sale create có `items` gồm 1 item với `product_id` không tồn tại; nếu bảng có FK → `INSERT sale_items` lỗi → sale đã tồn tại, item không có, client nhận `failed` → retry tạo đơn thứ hai (nếu dedup chưa persist vì lỗi trước `persistDedup`).

---

## 5. Task 4 — Các sale lịch sử 999346, 999194, 999507, 999516

Dữ liệu read-only (xem `B6_INVESTIGATION_REPORT.md` §3):

| ID | Customer | Date | Total | Items | Trong snapshot 2026-08-16? |
|---|---|---:|---:|---:|---|
| 999194 | 14 | 2026-11-23 | 250.000 | ? | Không (snapshot max id 590) |
| 999346 | NULL | 2026-11-29 | 21.000 | 0 | Không |
| 999507 | 1000350 | 2026-11-29 | 50.000 | ? | Không |
| 999516 | 1000350 | 2026-12-01 | 100.000 | ? | Không |

Bằng chứng:
- Dải id 999xxx tập trung sau 2026-11, `uuid` NULL.
- `customer_id = 1000350` vượt xa dải customer bình thường (DB hiện có 47 khách) → **dấu hiệu id do thiết bị/nguồn ngoài sinh ra**, không phải dãy tự tăng của server.
- Không có trong snapshot cũ → tạo sau 2026-08.

Kết luận: **nguồn gốc chưa xác định** (UNKNOWN). Bằng chứng **nghiêng về offline sync / import từ nguồn ngoài**, nhưng KHÔNG đủ để khẳng định. Không thể xác định chỉ dựa vào dải id.

---

## 6. Task 5/6 — Test plan & tài liệu

- Ma trận test chi tiết: `audit/B6_1_SYNC_TEST_MATRIX.md` (11 kịch bản, hiện **chưa có test nào** cho sale sync).
- Roadmap cập nhật: `audit/OPTIMIZATION_ROADMAP.md` mục B6.1.

---

## 7. Đề xuất (CHƯA triển khai)

1. **Bọc `applySaleChange` trong `db.transaction`** gồm cả sale + sale_items + keg + dispatch (dispatch có thể để sau).
2. **Validate trước khi ghi**: `items` phải là mảng không rỗng cho `action='create'` của `type='sale'`; mỗi `product_id` phải tồn tại (hoặc cho phép rõ ràng).
3. **Đồng bộ contract** với luồng chuẩn: cập nhật tồn kho, xử lý reward/paid_quantity, keg.
4. **Persist dedup trong cùng transaction** hoặc trước khi ack.
5. **Không xoá item im lặng** khi hết retry trong SW (chuyển sang trạng thái `failed` để hiển thị).
6. **Bổ sung test** theo ma trận.

## 8. Rủi ro tương thích ngược

- Chặn đơn không có items có thể làm hỏng client cũ đang gửi sale không kèm items (nếu có) → cần feature flag hoặc log cảnh báo trước.
- Cập nhật tồn kho trong sync có thể trừ kho hai lần nếu client đã trừ cục bộ và đơn cũng được tạo chuẩn → cần quy ước rõ.
- Bọc transaction có thể làm tăng thời gian giữ write lock (SQLite) → cần đo.
- Không cần migration schema cho (1)-(4); có thể cần bảng trạng thái queue nếu làm (5).

**Chờ approval trước khi sửa code.**
