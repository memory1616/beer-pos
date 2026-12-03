# Phase 2K — Catalog + Mapping của BeerZaloHub (Checkpoint 3)

> BeerPOS là **MIRROR**, BeerZaloHub là **NGUỒN SỰ THẬT** về liên kết khách hàng ↔ nhóm Zalo.

---

## 1. Vì sao cần `mapping_id`

`debt_customer_groups` (BeerPOS) chỉ có `group_id` — nhưng `group_id` **KHÔNG phải** định danh mapping:

- BeerZaloHub cho phép 1 nhóm phục vụ **N** khách hàng (C2.9);
- nhiều khách có thể từng được liên kết tới cùng 1 nhóm theo lịch sử;
- mapping bị disable vẫn nằm trong DB với `id` riêng.

→ Disable theo `group_id` sẽ **tắt nhầm** mapping của khách khác. Đó là lý do cột `mapping_id` là **BẮT BUỘC**, không phải tiện lợi.

Migration `075_add_mapping_id_to_customer_groups.js` — ADDITIVE, chỉ thêm cột nullable + index thường (KHÔNG UNIQUE, vì UNIQUE có thể fail trên dữ liệu cũ đang bẩn và làm hỏng cả migration).

---

## 2. Ba lớp mới

| Lớp | Vai trò |
|---|---|
| `src/services/notify/provider/BeerZaloHubCatalogClient.js` | **ĐỌC** danh mục nhóm Zalo. Bearer token, `/api/v1/zalo/*`. Secret: `BEERPOS_CATALOG_SECRET` (≥32 ký tự). |
| `src/services/notify/provider/BeerZaloHubMappingClient.js` | **GHI** tạo/huỷ mapping. Bearer token, `/api/v1/mappings*`. Secret: `BEERPOS_MAPPING_SECRET` (≥32 ký tự). |
| `src/services/notify/CustomerGroupCatalogService.js` | Điều phối link/unlink theo đúng thứ tự C2.8, ghi audit log mọi bước. |

### Tách credential

| Credential | Dùng cho | Ghi chú |
|---|---|---|
| `BEERZALOHUB_INTEGRATION_SECRET` | Integration API (ký sự kiện) | KHOÁ KÝ — không bao giờ đi trên dây |
| `BEERPOS_CATALOG_SECRET` | Catalog API (đọc) | Credential BẮT — trình bày mỗi lần đọc |
| `BEERPOS_MAPPING_SECRET` | Mapping API (ghi) | Credential BẮT — quyền ghi |

Lý do tách: "chỉ đọc" và "ghi" là hai quyền hạn khác nhau. Một secret đọc được chèn vào API ghi sẽ biến credential "an toàn" thành credential "có thể làm hỏng dữ liệu".

Tất cả client **fail-closed**: chưa có secret → KHÔNG gửi request nào, trả `*_NOT_CONFIGURED`. KHÔNG fallback sang secret khác.

---

## 3. Thứ tự LINK (C2.8) — bất bi bất dịch

```
1. BeerPOS tạo dòng mirror  → status='inactive', mapping_id=NULL
2. BeerZaloHub tạo mapping   → POST /api/v1/mappings
3. BeerPOS lưu mapping_id    → status='active'
```

Chỉ khi bước 3 xong, mapping mới **"sẵn sàng gửi"** (`maySend = true`).

**Vì sao đúng thứ tự này?** Nếu tạo mapping ở BeerZaloHub trước, rồi BeerPOS thất bại → BeerZaloHub có mapping không ai giữ; khách đó không bao giờ được thông báo, và không ai biết mapping đó tồn tại.

**Nếu bước 2 lỗi?** Dòng mirror vẫn còn, `status='inactive'`, `mapping_id=NULL` → BeerPOS **biết** nó chưa đồng bộ và **không gửi tin** cho khách đó.

### Idempotency

- Link lại CÙNG `(customer, conversation)` khi đã có mapping → trả `alreadyLinked: true`, **không** gọi lại BeerZaloHub (tránh tạo mapping trùng).
- Link lại với conversation KHÁC → từ chối (`CUSTOMER_ALREADY_HAS_GROUP`) — phía nhận cũng sẽ từ chối (`CUSTOMER_ALREADY_MAPPED`).

---

## 4. Thứ tự UNLINK (C2.8)

```
1. BeerZaloHub disable ĐÚNG mapping_id  → POST /api/v1/mappings/:mappingId/disable
2. BeerPOS soft-unlink cục bộ           → status='inactive', KHÔNG xoá dòng
```

**Nếu bước 1 lỗi/timeout → ABORT.** Dòng mirror giữ nguyên `status='active'` và `mapping_id`.

**Vì sao?** Nếu unlink cục bộ trước, một retry sau sẽ không còn `mapping_id` để disable → mapping ở BeerZaloHub bị **"treo"**, không bao giờ được tắt. Giữ nguyên `mapping_id` để retry được an toàn.

### Trường hợp đặc biệt

| Tình huống | Hành vi |
|---|---|
| `mapping_id` NULL (dòng cold) | Chỉ soft-unlink cục bộ + audit cảnh báo. KHÔNG gọi BeerZaloHub (không biết mapping nào cần disable). Trả `localOnly: true`. |
| 404 từ phía nhận | Mục tiêu "mapping không còn hiệu lực" **đã đạt** → unlink cục bộ. |
| `MAPPING_CUSTOMER_MISMATCH` | Không disable, không unlink (C2.9 — không đụng mapping của khách khác). |
| `mapping_id` bị dùng cho nhiều dòng | Từ chối (`MAPPING_ID_SHARED`) — dữ liệu hỏng, không biết disable mapping nào mới đúng. |

---

## 5. API mới (ADDITIVE)

Mount tại `/api/debt-ledger/phase2k` (`routes/api/debtLedgerPhase2K.js`).

⚠️ **Endpoint cũ `/notify/customer-groups*` KHÔNG bị đụng** — nó dùng `CustomerGroupService` (chỉ ghi local, không gọi BeerZaloHub) và giữ nguyên hành vi để production không ảnh hưởng.

### Catalog (đọc)

| Endpoint | RBAC | Mô tả |
|---|---|---|
| `GET /phase2k/catalog/config` | STAFF | Trạng thái cấu hình catalog + mapping (KHÔNG lộ secret dạng rõ) |
| `GET /phase2k/catalog/groups` | ADMIN | Danh mục nhóm Zalo (`?keyword=&page=&limit=&status=&provider=&unmappedOnly=`) |
| `GET /phase2k/catalog/connector-status` | ADMIN | Trạng thái connector Zalo phía nhận |
| `POST /phase2k/catalog/sync` | ADMIN | Kích hoạt một lần sync danh mục (`{ accountId }`) |

### Mapping (ghi)

| Endpoint | RBAC | Mô tả |
|---|---|---|
| `GET /phase2k/mapping/:customerId` | STAFF | Trạng thái liên kết: `{ exists, synced, maySend, mappingId, groupId, status }` |
| `POST /phase2k/mapping` | ADMIN | Liên kết. Body: `{ customerId, groupId, groupName?, conversationId, customerName? }` |
| `DELETE /phase2k/mapping/:customerId` | ADMIN | Gỡ liên kết (`?reason=`) |

`conversationId` là `catalogId` của nhóm trong catalog phía nhận — **KHÔNG phải** `group_id` native. BeerPOS không quyết định khách thuộc nhóm nào; phía nhận giữ mapping và tự tra cứu.

### Mapping mã lỗi → HTTP

| Mã | HTTP |
|---|---|
| `CATALOG_NOT_CONFIGURED` / `MAPPING_NOT_CONFIGURED` | 503 |
| `UNAUTHORIZED` / `FORBIDDEN` | 502 |
| `NOT_FOUND` / `MAPPING_NOT_FOUND` | 404 |
| `CONFLICT` / `MAPPING_ALREADY_EXISTS` / `CUSTOMER_ALREADY_MAPPED` / `CUSTOMER_ALREADY_HAS_GROUP` / `GROUP_ID_TAKEN` / `MAPPING_CUSTOMER_MISMATCH` / `MAPPING_ID_SHARED` | 409 |
| `INVALID_CUSTOMER_ID` / `CUSTOMER_NOT_FOUND` / `EMPTY_GROUP_ID` | 400 |
| còn lại | 502 |

Mã lỗi **do phía nhận gửi lên được giữ nguyên** khi là mã có kiểm soát — UI cần phân biệt "đã tồn tại" với "sai khách hàng" với "lỗi server".

---

## 6. UI — tab "BeerZaloHub" (`views/debts.html`)

Tab mới cạnh tab "Nhóm Zalo", gồm 3 phần:

1. **Banner cấu hình** — 2 đèn trạng thái (Catalog / Mapping), kèm cảnh báo nếu thiếu secret.
2. **Liên kết hiện tại** — bảng khách / nhóm / Group ID / **Đồng bộ** / **Có thể gửi**, kèm nút "Gỡ" (ADMIN).
3. **Danh mục nhóm Zalo** — ô tìm kiếm (debounce 350ms), nút "Đồng bộ danh mục", bảng nhóm / Native Group ID / trạng thái / đã gán, nút "Liên kết" mở modal chọn khách.

**Badge "Có thể gửi"** = `maySend` — chỉ TRUE khi dòng mirror ACTIVE **và** đã đồng bộ (`mapping_id` khác null). Đây là điều kiện thật để được gửi tin thông báo công nợ.

**Unlink an toàn**: nếu phía nhận lỗi, UI **không** cập nhật trạng thái cục bộ → người dùng thấy liên kết vẫn còn, đúng thực tế.

Mọi chuỗi chèn vào inline `onclick` đều qua `jsArg()` (escape) — kể cả `catalogId`, `nativeGroupId`, `groupName` từ DB phía nhận.

---

## 7. Audit log

| `action` | Khi nào |
|---|---|
| `GROUP_LINK` | Mỗi bước của link: `mirror_created` → `remote_failed` → `linked` |
| `GROUP_UNLINK` | `linked` → `unlinked`, hoặc `refused` (từ chối) |
| `GROUP_UNLINK_FAILED` | Unlink thất bại ở phía nhận → ghi riêng để nhìn lại lịch sử phân biệt "đã gỡ" với "có định thủ không gỡ được" |

Ghi log **fail-open**: lỗi ghi log không làm hỏng thao tác chính.

---

## 8. Test

| File | Nội dung |
|---|---|
| `tests/debt/catalogClient.test.js` | Cấu hình, fail-closed, `listGroups`, `triggerSync`, `getSyncStatus`, `getSyncHistory`, `getConnectorStatus`, timeout vs lỗi mạng, không log secret |
| `tests/debt/mappingClient.test.js` | `createMapping` / `disableMapping`, fail-closed, bearer auth, giữ mã lỗi phía nhận |
| `tests/debt/customerGroupCatalogService.test.js` | Thứ tự link 3 bước, idempotency, unlink abort khi lỗi, `mapping_id` dùng chung, audit log |
| `tests/debt/phase2kCatalogMappingApi.test.js` | RBAC (STAFF chỉ đọc), fail-closed 503, trạng thái mapping, link/unlink qua API |
| `tests/debt/phase2kApi.test.js` | RBAC + hành vi phần settings/health/events của Phase 2K |
| `tests/debt/phase2kBeerZaloHub.test.js` | Adapter + EventBuilder + wiring |
| `tests/migration-075-mapping-id.test.js` | Migration 075 idempotent, có cột + index |
| `tests/debts-view-phase2k.test.js` | UI: tab, dispatch, export window, endpoint, escape chuỗi, badge trạng thái |

Chạy:
```
npx jest tests/debt/phase2kCatalogMappingApi.test.js tests/debts-view-phase2k.test.js
```

---

## 9. Cấu hình môi trường

```bash
BEERZALOHUB_URL=http://localhost:3180

# Đọc danh mục nhóm (≥32 ký tự)
BEERPOS_CATALOG_SECRET=<secret ≥32 ký tự>

# Ghi mapping (≥32 ký tự)
BEERPOS_MAPPING_SECRET=<secret ≥32 ký tự>
```

Hoặc qua `settings`: `beerzalohub_url`, `beerpos_catalog_secret`, `beerpos_mapping_secret`.

⚠️ **Provider `beer_zalo_hub` vẫn OFF** — các cờ Phase 2K đều mặc định OFF. Việc nối Catalog/Mapping ở đây **không bật** gửi tin tự động; quyết định bật provider vẫn cần D-05/D-48 (xem `docs/DECISIONS.md` của BeerZaloHub).
