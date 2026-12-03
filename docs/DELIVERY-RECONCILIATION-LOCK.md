# ĐỐI SOÁT PHIẾU GIAO HÀNG — KHOÁ KHI SANG NGÀY MỚI

> **Nghiệp vụ chốt ngày 2026-12-03 (THAY THẾ quy tắc 2026-11-23):**
> *"Quản lý phiếu giao hàng: đối soát khoá khi sang ngày mới, không phải khoá mỗi khi chốt đơn."*

---

## 1. Điều gì thay đổi?

| | Quy tắc cũ (2026-11-23) | Quy tắc mới (2026-12-03) |
|---|---|---|
| Bấm **"Xác nhận giao"** | Đóng dấu đối soát ngay → phiếu bị khoá vĩnh viễn | Chỉ ghi `confirmed_by` (audit) → **KHÔNG khoá** |
| Tài xế chỉnh số liệu trong ngày giao | ❌ Bị chặn (`ALREADY_RECONCILED` / `MANAGEMENT_REQUIRED`) | ✅ Được (ghi đè nhiều lần) |
| Sang ngày mới | Không có khái niệm | ✅ Phiếu **bị khoá** (`reconciled_at` + `reconciled_by='system'`) |
| Sau khi sang ngày mới | — | ❌ Tài xế bị chặn — chỉ quản lý sửa được (`force: true`) |

**Kết luận:** Đối soát giờ là **công việc chốt ngày**, không phải thao tác đi kèm lúc chốt đơn.

---

## 2. Nguồn sự thật (SSOT): `DeliveryService.getLockState(record)`

```
locked = (reconciled_at IS NOT NULL)  OR  (deliveryDate < today)
reason = 'RECONCILED'      → đã đóng dấu đối soát (sang ngày mới hoặc quản lý đóng tay)
reason = 'DAY_ROLLOVER'    → sang ngày mới (chưa đóng dấu)
reason = null              → trong ngày giao → CHƯA khoá
```

Ngày giao thực tế (`getDeliveryActualDate`): `completed_at` (nếu đã giao) → `scheduled_date` (đặt trước) → `created_at`.

`hasConfirmedFigures(record)` nay **dùng lại** `getLockState(...).locked` → tương thích ngược.

### 2.1. `canEditConfirmed(record, user, opts)`

1. `checkDeliveryDateLock` → nếu đã quá ngày giao:
   - quản lý + `force: true` → `{ allowed: true, overridden: true }`
   - ngược lại → `{ allowed: false, code: 'EDIT_LOCKED_PAST_DAY' }`
2. `getLockState(...).locked === false` → `{ allowed: true }` (mọi vai trò, kể cả tài xế)
3. đã khoá → quản lý được (`overridden` giữ cờ), tài xế bị chặn với code:
   - `ALREADY_RECONCILED` nếu `reason === 'RECONCILED'`
   - `MANAGEMENT_REQUIRED` nếu lý do khác

---

## 3. Cơ chế đóng dấu khi sang ngày mới

### 3.1. `DeliveryService.lockPreviousDayDeliveries({ actor })`

- Quét mọi phiếu có `deliveryDate < today` → ghi `reconciled_at = now`, `reconciled_by = 'system'`.
- Ghi event `RECONCILED` với `payload.reason = 'DAY_ROLLOVER'` (truy vết).
- **Idempotent**: chạy lại không ghi đè dấu lần đầu, trả `{ locked: 0 }`.

### 3.2. Hai nơi kích hoạt

| Nơi | Mục đích |
|---|---|
| `server.js` — cron `5 0 * * *` (Asia/Ho_Chi_Minh) | Chốt ngày lúc 00:05 hằng ngày |
| `routes/api/admin.js` — `GET /deliveries/reconciliation` | **Lazy lock**: đảm bảo trạng thái đúng ngay cả khi server tắt qua đêm |

---

## 4. Schema (migration 068 — không đổi)

`database/migrations/068_delivery_reconciliation_lock.js` — thêm 3 cột (idempotent, additive):

| Cột | Ý nghĩa |
|---|---|
| `reconciled_at` | Thời điểm phiếu bị **khoá đối soát**. |
| `reconciled_by` | Username người/actor đóng dấu (`system` khi sang ngày mới). |
| `confirmed_by` | Username đã nhập/xác nhận số liệu giao (audit) — **KHÔNG còn khoá**. |

---

## 5. API

### 5.1. Driver Portal (`/api/driver/*` — role DRIVER)

| Endpoint | Hành vi |
|---|---|
| `POST /deliveries/:id/confirm` | 200 trong ngày giao (kể cả lần 2+) · 403 `EDIT_LOCKED_PAST_DAY` sau khi sang ngày mới · 403 `MANAGEMENT_REQUIRED` / 409 `ALREADY_RECONCILED` nếu đã đóng dấu |
| `POST /deliveries/:id/discrepancy` | như trên |
| `POST /deliveries/:id/kegs` | như trên |
| `PATCH /deliveries/:id/status` | như trên (trừ khi giữ nguyên trạng thái) |

### 5.2. Admin (`/api/admin/*` — role ADMIN)

| Endpoint | Mô tả |
|---|---|
| `GET /api/admin/deliveries/reconciliation` | Danh sách phiếu giao đã đóng dấu (`?limit=&offset=&reconciled=0` để xem tất cả). **Chạy lazy lock trước khi truy vấn.** |
| `PUT /api/admin/deliveries/:id/confirm` | Quản lý sửa lại số liệu đã khoá (`force`) |
| `POST /api/admin/deliveries/:id/reconcile` | Đánh dấu phiếu đã đối soát (đóng dấu tay) |

### 5.3. Trường mới trong `GET /api/driver/deliveries/:id`

| Trường | Ý nghĩa |
|---|---|
| `is_locked` | Phiếu đã bị khoá hay chưa |
| `lock_reason` | `DAY_ROLLOVER` \| `RECONCILED` \| `null` |
| `lock_delivery_date` | Ngày giao thực tế |
| `lock_days_passed` | Số ngày đã trôi qua kể từ ngày giao |

---

## 6. UI

`views/driver/delivery.html`:
- Dùng `detail.is_locked` (fallback `reconciled_at || confirmed_by` nếu API cũ).
- Banner 🔒 *"Phiếu đã khoá"* khi `is_locked` — kèm ngày giao nếu `lock_reason === 'DAY_ROLLOVER'`.
- Banner 📋 *"Đã xác nhận giao … vẫn chỉnh được trong ngày giao"* khi đã xác nhận nhưng chưa khoá.
- Nút **"Xác nhận giao"** và **"Có sai lệch"** chỉ disable khi `is_locked`.
- Toast thân thiện theo mã lỗi (`EDIT_LOCKED_PAST_DAY` / `ALREADY_RECONCILED` / `MANAGEMENT_REQUIRED`).

`views/delivery-recon.html` + `public/js/delivery-recon.js`:
- Badge **"Đã khoá"** / **"Chưa khoá"** (thay "Đã đối soát" / "Chưa đối soát").
- Hero mô tả: *"Số liệu phiếu giao được khoá khi sang ngày mới — trong ngày giao tài xế vẫn chỉnh được."*

---

## 7. Audit trail

Mọi thao tác đều ghi vào `delivery_events`:

| `event_type` | Khi nào |
|---|---|
| `CONFIRMED` | Xác nhận số liệu giao (kèm `confirmed_by`) |
| `RECONCILED` | Đóng dấu đối soát (kèm `payload.reason`: `DAY_ROLLOVER` hoặc thủ công) |
| `DISCREPANCY` | Ghi nhận sai lệch |
| `KEGS_UPDATED` | Cập nhật số vỏ thu |
| `STATUS_CHANGED` | Đổi trạng thái phiếu |

---

## 8. Test

| File | Nội dung |
|---|---|
| `tests/delivery-day-rollover-lock.test.js` | **Mới** — 13 test: `getLockState`, confirm nhiều lần trong ngày, chặn sau khi sang ngày mới, `lockPreviousDayDeliveries` (idempotent + audit), `canEditConfirmed` (tài xế / quản lý force). |
| `tests/delivery-reconciliation-lock.test.js` | Cập nhật theo quy tắc mới (xác nhận lần 2 trong ngày → 200, không còn đóng dấu khi chốt đơn). |
| `tests/delivery-edit-date-lock.test.js` | Cập nhật: phiếu hôm qua chưa nhập số liệu vẫn bị khoá (`DAY_ROLLOVER`). |

Chạy: `npx jest tests/delivery-day-rollover-lock.test.js tests/delivery-reconciliation-lock.test.js tests/delivery-edit-date-lock.test.js`
