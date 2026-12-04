# CHECKPOINT 6 — PHASE 2K INTEGRATION READINESS & STAGING VALIDATION

**Ngày:** 2026-12-04
**Người lập:** Principal Software Architect / Senior Backend Engineer / DevOps / Security
**Phạm vi:** READ-ONLY audit + test cô lập. **Không** deploy, **không** commit, **không** push, **không** restart, **không** bật bất kỳ tính năng nào.

---

## 1. EXECUTIVE SUMMARY

**Kết luận tổng thể:** ⚠️ **CONDITIONAL PASS — READY FOR CHECKPOINT 7 (Staging E2E) SAU KHI ĐÓNG 3 BLOCKER.**

CP6 xác nhận rằng **hai phía của Phase 2K đã khớp hoàn toàn về contract**: BeerPOS gọi đúng `/api/v1/zalo/groups` và `POST /api/v1/mappings`, BeerZaloHub có đúng các endpoint đó trong source code, ba credential tách biệt và fail-closed, event contract không bị nới lỏng, và toàn bộ test suite hai phía đều xanh.

Tuy nhiên, **release BeerZaloHub đang chạy trên staging KHÔNG chứa Catalog API** — toàn bộ mã Catalog/Mapping của BeerZaloHub hiện **chưa được commit** trong repo `d:\BeerZaloHub` (đang nằm ở trạng thái untracked trên nhánh `feature/phase-e-zalo-personal-connector-spike`). Đây là **root cause thật** của Finding H.1, không phải một lỗi cấu hình.

Ba blocker cần đóng trước Staging E2E:

| # | Blocker | Bằng chứng |
|---|---|---|
| B-1 | Catalog/Mapping API phía BeerZaloHub **chưa commit** → staging không có `/api/v1/zalo/*` | `git status` `d:\BeerZaloHub`; HTTP 404 với admin key |
| B-2 | `BEERPOS_CATALOG_SECRET` / `BEERPOS_MAPPING_SECRET` **chưa tồn tại** trên staging | `.env.staging` không có 2 key này |
| B-3 | Guard C2.9 (`expectedCustomerId`) **chỉ có trong code local, không có trong release** | `disableMapping` signature ở release vs local |

**Ba finding của CP5 được đánh giá đầy đủ:** H.1 **CONFIRMED** (nguyên nhân xác định), H.3 **RESOLVED — có chủ ý, không cần hành động**, H.4 **CONFIRMED — nguyên nhân xác định, cần quy trình chuẩn**.

**An toàn:** Worker OFF, Provider MOCK, Scheduled Sync OFF, không có Zalo account, không gửi tin thật, production không bị chạm, không có thay đổi nào trên staging.

---

## 2. CP6 SCOPE VÀ NGUỒN TÀI LIỆU

### 2.1 Có đặc tả chính thức cho CP6 chưa?

**Có — nhưng với hai hệ số tài liệu khác nhau cần lưu ý.** Đây là phát hiện quan trọng của CP6 về khoảng trống đặc tả.

#### (a) Định nghĩa CP6 theo tài liệu kiến trúc BeerZaloHub

| Nguồn | Nội dung |
|---|---|
| `docs/architecture/BEERPOS_BEERZALOHUB_AUDIT.md` §13 (dòng 723) | `| **6** | Notification integration: giữ nguyên contract, chỉ bổ sung provider mới | CP3 | ⏳ |` |
| `docs/architecture/TARGET_ARCHITECTURE.md` §8 (dòng 572) | `## 8. NOTIFICATION INTEGRATION (Checkpoint 6) — KHÔNG ĐỔI CONTRACT` |
| `docs/architecture/TARGET_ARCHITECTURE.md` §0.1 (dòng 26) | *"Checkpoint 6 sẽ **không** sửa event contract."* |
| `docs/architecture/TARGET_ARCHITECTURE.md` §9.1/§9.2 | `src/providers/connector-provider.js`, đăng ký provider `connector` trong `src/providers/registry.js`, mở rộng `src/deployment/isolation.js` |

→ Theo tài liệu kiến trúc, **"Checkpoint 6" = Notification Integration**: thêm provider `zalo_connector` vào BeerZaloHub, **giữ nguyên** event contract.

#### (b) Định nghĩa CP6 theo prompt nhiệm vụ này

Prompt CP6 yêu cầu: *Phase 2K Integration Readiness & Staging Validation* — kiểm tra sẵn sàng tích hợp, đánh giá H.1/H.3/H.4, xác định điều kiện trước Staging E2E, **không** triển khai.

#### (c) Đánh giá khoảng trống

**Hai định nghĩa này KHÔNG trùng nhau và KHÔNG mâu thuẫn nhau** — chúng là hai lớp:

- Theo roadmap kiến trúc (CP1–CP9), CP6 là một **mục phát triển tính năng** (provider mới).
- CP6 trong prompt này là một **cửa ảo kiểm soát** (readiness gate) **trước** bước CP7 (Staging E2E).

→ **Tài liệu hiện có KHÔNG mô tả riêng CP6 theo nghĩa "readiness gate"**. Đây là **khoảng trống tài liệu (documentation gap)**. Báo cáo này **không tự tạo quyết định kiến trúc thay người dùng**; nó chỉ ghi nhận khoảng trống và đề xuất (mục 14).

**Nguồn tài liệu đã đọc đầy đủ:**

| Tài liệu | Vai trò |
|---|---|
| `d:\BeerZaloHub\docs\architecture\BEERPOS_BEERZALOHUB_AUDIT.md` | Roadmap CP1–CP9, Q1–Q10, baseline an toàn, §14.1 giải thích `debt.balance_changed` |
| `d:\BeerZaloHub\docs\architecture\TARGET_ARCHITECTURE.md` | Kiến trúc đích, thay đổi schema, §4.8 credential, §8 event contract, §11 quyết định còn lại |
| `d:\BeerZaloHub\docs\DECISIONS.md` | D-05 (chỉ Mock Provider), D-48 (Phase 2C chỉ Mock), D-06 (mapping append-only) |
| `d:\BeerZaloHub\docs\INTEGRATION_CONTRACT.md` | §4.4 `groupId` is NOT accepted; §5 responses |
| `d:\Beer\docs\PHASE2K-CATALOG-MAPPING.md` | Đặc tả Phase 2K phía BeerPOS: 3 lớp mới, tách credential, C2.8/C2.9, bảng lỗi→HTTP |
| `d:\Beer\docs\reports\CHECKPOINT_5_STAGING_API_RESTART.md` | Bằng chứng vận hành CP5, findings H.1/H.2/H.3/H.4 |

### 2.2 Dependency và acceptance criteria chính thức của CP6

Theo `TARGET_ARCHITECTURE.md` §13 và `BEERPOS_BEERZALOHUB_AUDIT.md` §13, CP6 (theo nghĩa roadmap) phụ thuộc **CP3** và CP7 phụ thuộc **CP3–CP6**. Các quyết định còn treo ảnh hưởng trực tiếp:

| Quyết định | Nội dung | Trạng thái |
|---|---|---|
| Q1-a | BeerZaloHub giữ nguồn mapping | ✅ Đã chốt |
| Q2-a | **KHÔNG** gửi group ID trong payload | ✅ Đã chốt |
| Q6 | **KHÔNG** tạo bảng `zalo_group_catalog` | ✅ Đã chốt (xác minh mục 5.5) |
| Q7 | 5 policy Phase 2K giữ OFF | ✅ Ràng buộc (xác minh mục 8) |
| C2.1 | `BEERPOS_CATALOG_SECRET` bearer riêng | ✅ Đã hiện thực hoá trong code local |
| C2.5 | Mở rộng `isolation.js` cho provider `connector` | ⏳ **Chưa — cần duyệt ở CP6/CP7** |
| C2.6 | Catalog API dùng bearer (không HMAC) | ✅ Đã hiện thực hoá trong code local |
| C2.8 | Unlink: BZH disable **TRƯỚC**, local unlink **SAU** | ✅ Đã hiện thực hoá (mục 6.4) |
| C2.9 | 1 nhóm ↔ N khách; guard `mapping_id` | ⚠️ **Một phần** — xem mục 8.3 (Blocker B-3) |

---

## 3. REPOSITORY VÀ COMMIT INVENTORY

### 3.1 BeerPOS — `d:\Beer`

```
git status --short        → (rỗng — working tree SẠCH)
git branch --show-current → main
git log --oneline -4
  c6ff1bd docs: add checkpoint 5 staging restart report
  0938ec7 feat(phase2k): nối Catalog + Mapping BeerZaloHub vào API và UI
  cf8b24c feat(debt): Phase 2K — đẩy sự kiện công nợ sang BeerZaloHub
  b5080ab feat(driver): format số tiền mặt có dấu phân cách hàng nghìn
git status -sb            → ## main...origin/main [ahead 2]
```

| Mục | Giá trị |
|---|---|
| Branch | `main` |
| HEAD | `c6ff1bd` |
| Working tree | **SẠCH** (không có file nào sửa) |
| Ahead origin | **2 commit** (`0938ec7`, `cf8b24c` — chưa push, đúng như yêu cầu) |
| Phase 2K commit | `cf8b24c` (debt push events), `0938ec7` (Catalog/Mapping UI+API) |

**Không có thay đổi nào trên BeerPOS trong CP6 này.**

### 3.2 BeerZaloHub — `d:\BeerZaloHub`

```
git branch --show-current → feature/phase-e-zalo-personal-connector-spike
git log --oneline -2
  30d0fb2 docs(checkpoint-e): Zalo connector feasibility & security audit
  03fae1e docs(phase2k3): record the phase 2 checkpoint D restart and acceptance report
git remote -v             → origin https://github.com/memory1616/BeerZaloHub.git
```

**⚠️ Working tree CÓ THAY ĐỔI — và đây là root cause của H.1.**

| Nhóm | File | Trạng thái git |
|---|---|---|
| Catalog API | `src/routes/zalo-catalog.js` (8867 B) | **?? untracked** |
| Catalog service | `src/services/catalog.js` | **?? untracked** |
| Catalog auth | `src/middleware/catalog-auth.js` (4113 B) | **?? untracked** |
| Mapping auth | `src/middleware/mapping-auth.js` (4433 B) | **?? untracked** |
| Mapping write router | `src/routes/mapping-write.js` (4259 B) | **?? untracked** |
| Mapping helpers | `src/routes/mapping-actor.js`, `src/routes/mapping-errors.js` | **?? untracked** |
| Group sync | `src/services/group-sync.js`, `src/services/group-sync-scheduler.js` | **?? untracked** |
| Connector client | `src/services/connector-client.js`, `src/integrations/zalo-connector-client.js` | **?? untracked** |
| Group archive | `src/services/group-archive.js` | **?? untracked** |
| Migrations | `src/migrations/006_zalo_group_sync_runs.js`, `007_group_sync_revived_count.js`, `008_group_archive_audit.js` | **?? untracked** |
| **Sửa file đã theo dõi** | `src/config.js`, `src/server.js`, `src/routes.js`, `src/migrations/index.js`, `src/services/customer-mapping.js` | **M modified** |
| Test | `tests/phase3-*.test.js` (10 file), `tests/phase4-*.test.js` (2 file), `tests/phase-e-zalo-connector-client.test.js` | **?? untracked** |
| Web | `apps/web/src/features/conversations/ConversationsPage.tsx`, `hooks/use-api.ts`, `types/api.ts` | **M modified** |
| Connector app | `apps/zalo-connector/` | **?? untracked** |
| Tài liệu | `docs/architecture/{BEERPOS_BEERZALOHUB_AUDIT,TARGET_ARCHITECTURE,GROUP_CATALOG_DESIGN,zalo-connector-architecture,zalo-personal-connector-assessment}.md`, `docs/reports/phase-e-technical-spike-report.md`, `docs/runbooks/zalo-connector-staging-runbook.md`, `docs/security/` | **?? untracked** |

**Không có commit nào của nhánh này tồn tại trên `origin`.** Toàn bộ Catalog/Mapping API của BeerZaloHub — thứ mà BeerPOS Phase 2K cần — **chưa từng được commit**.

### 3.3 Release đang chạy trên staging

```
readlink -f /opt/beerzalohub-staging/current
  → /opt/beerzalohub-staging/releases/release-2026-12-03T02-30-00Z
```

| Mục | Giá trị | Nguồn |
|---|---|---|
| Release | `release-2026-12-03T02-30-00Z` | `readlink -f` (read-only) |
| Commit | `02b3c05` (theo CP5 §B.3) | `docs/reports/CHECKPOINT_5_STAGING_API_RESTART.md` |
| Database | `/opt/beerzalohub-staging/shared/data/staging.sqlite` | `.env.staging` `DATABASE_PATH` |
| Env file | `/opt/beerzalohub-staging/shared/config/.env.staging` | `find` |
| API PID | `1332829` (restart ↺4) | `pm2 jlist` (user `beerzalohub`) |
| Production `beer-pos` | PID `1319014`, ↺372 — **không đổi** | `pm2 jlist` |

---

## 4. BEERPOS API INVENTORY

Mount: `server.js` (+3 dòng trong `0938ec7`) → `/api/debt-ledger/phase2k`

| Endpoint | RBAC | Handler | Bằng chứng |
|---|---|---|---|
| `GET /catalog/config` | STAFF + ADMIN | `routes/api/debtLedgerPhase2K.js:121` | `requireAuth` |
| `GET /catalog/groups` | ADMIN | `routes/api/debtLedgerPhase2K.js:141` | `requireAuth, requireAdmin` |
| `GET /catalog/connector-status` | ADMIN | `routes/api/debtLedgerPhase2K.js:172` | `requireAuth, requireAdmin` |
| `POST /catalog/sync` | ADMIN | `routes/api/debtLedgerPhase2K.js:193` | `requireAuth, requireAdmin` |
| `GET /mapping/:customerId` | STAFF + ADMIN | `routes/api/debtLedgerPhase2K.js:229` | `requireAuth` |
| `POST /mapping` | ADMIN | `routes/api/debtLedgerPhase2K.js:268` | `requireAuth, requireAdmin` |
| `DELETE /mapping/:customerId` | ADMIN | `routes/api/debtLedgerPhase2K.js:301` | `requireAuth, requireAdmin` |

**RBAC implementation:**
- `requireAuth` (`routes/api/debtLedgerPhase2K.js:46`) → `401 Unauthorized` nếu `!req.user`.
- `requireAdmin` (`routes/api/debtLedgerPhase2K.js:52`) → `403` với `code: 'ADMIN_ONLY'` nếu `!DebtPermissionService.normalizeUser(req.user).isAdmin`.

**Ánh xạ mã lỗi → HTTP** (`routes/api/debtLedgerPhase2K.js:67-90`):

| Mã | HTTP |
|---|---|
| `CATALOG_NOT_CONFIGURED` / `MAPPING_NOT_CONFIGURED` | 503 |
| `UNAUTHORIZED` / `FORBIDDEN` | 502 |
| `NOT_FOUND` / `MAPPING_NOT_FOUND` | 404 |
| `CONFLICT` / `MAPPING_ALREADY_EXISTS` / `CUSTOMER_ALREADY_MAPPED` / `CUSTOMER_ALREADY_HAS_GROUP` / `GROUP_ID_TAKEN` / `MAPPING_CUSTOMER_MISMATCH` / `MAPPING_ID_SHARED` | 409 |
| `INVALID_CUSTOMER_ID` / `CUSTOMER_NOT_FOUND` / `EMPTY_GROUP_ID` | 400 |
| còn lại | 502 |

**Lớp dưới (3 file, theo `docs/PHASE2K-CATALOG-MAPPING.md` §2):**

| File | Vai trò |
|---|---|
| `src/services/notify/provider/BeerZaloHubCatalogClient.js` (398 B) | **ĐỌC** — Bearer, `/api/v1/zalo/*` |
| `src/services/notify/provider/BeerZaloHubMappingClient.js` (341 B) | **GHI** — Bearer, `/api/v1/mappings*` |
| `src/services/notify/CustomerGroupCatalogService.js` (729 B) | Điều phối link/unlink theo C2.8, audit log |

**UI:** `views/debts.html` (+346 dòng trong `0938ec7`) — tab "BeerZaloHub": banner cấu hình 2 đèn, bảng liên kết hiện tại với badge `maySend`, danh mục nhóm Zalo với tìm kiếm debounce 350 ms, modal liên kết. Mọi chuỗi `onclick` đi qua `jsArg()`.

**Migration:** `database/migrations/075_add_mapping_id_to_customer_groups.js` — ADDITIVE, cột `mapping_id` nullable + index thường (không UNIQUE).

---

## 5. BEERZALOHUB API INVENTORY

### 5.1 Trong release đang chạy (`release-2026-12-03T02-30-00Z`)

| Route | Đăng ký tại | Nguồn |
|---|---|---|
| `/api/v1/integrations` | `src/server.js:59` | `app.use('/api/v1/integrations', integrationRouter)` |
| `/api/v1` (admin router, `x-api-key`) | `src/server.js:82` | `app.use('/api/v1', router)` |

**Mapping API (admin scope) — `src/routes.js`:**

| Route | Dòng |
|---|---|
| `GET /mappings` | 351 |
| `POST /mappings` | 368 |
| `GET /mappings/customer/:customerId` | 411 |
| `POST /mappings/:mappingId/reassign` | 461 |
| `POST /mappings/:mappingId/disable` | 497 |
| `POST /mappings/:mappingId/activate` | 522 |
| `POST /mappings/:mappingId/needs-review` | 547 |
| `GET /mappings/:mappingId/history` | 572 |
| `GET /mappings/audit` | 600 |

**Catalog API:** ❌ **KHÔNG TỒN TẠI** — `src/routes/zalo-catalog.js` không có trong release (xác minh bằng vòng lặp `for f in ...; [ -e "$R/$f" ]` → tất cả `ABSENT`).

### 5.2 Trong source code local `d:\BeerZaloHub` (chưa commit)

**Catalog router** — `src/routes/zalo-catalog.js`:

| Endpoint | Handler | Trạng thái HTTP |
|---|---|---|
| `GET /groups` | `listCatalogGroups` | 200 `{ data: result }` |
| `POST /groups/sync` | `runGroupSync` (awaited) | **202** `{ data: { syncId, status, accountId, trigger } }` |
| `GET /groups/sync/:syncId` | `getSyncRun` | 200 / 404 `SYNC_NOT_FOUND` |
| `GET /groups/sync-history` | `listSyncRuns` + `countSyncRuns` | 200 `{ data: { items, pagination } }` |
| `GET /connector/status` | `ConnectorClient.getStatus()` | **luôn 200** — connector down là `reachable: false`, không phải lỗi |

Mount: `src/server.js:91` → `app.use('/api/v1/zalo', requireCatalogScope, catalogRouter)`.

**Mapping write router** — `src/routes/mapping-write.js` (mounted tại `src/server.js:113` → `app.use('/api/v1', mappingWriteRouter)`, **trước** `requireApiKey`):

| Route | Handler | Ghi chú |
|---|---|---|
| `POST /mappings` | `createMapping` | 201 `{ data: { ...mapping, accountId, provider } }` |
| `POST /mappings/:mappingId/disable` | `disableMapping` | 200 `{ data: mapping }`; nhận optional `customerId` → `expectedCustomerId` |

### 5.3 Integration API (event inbox)

| Mục | Bằng chứng |
|---|---|
| Mount | `src/server.js:64` → `app.use('/api/v1/integrations', integrationRouter)` |
| Raw body | `src/integrations/router.js:34` — `express.raw()`, parse JSON **sau** khi verify chữ ký |
| Chữ ký | `src/middleware/integration-auth.js:21` — `HMAC-SHA256(secret, timestamp + "." + rawBody)` |
| So sánh | `src/middleware/integration-auth.js:38` — `crypto.timingSafeEqual` |
| Header | `src/middleware/integration-auth.js:60` — `x-integration-signature` |
| Idempotency | `integration_events` có `UNIQUE(source, event_id)` |
| Body size | `src/integrations/router.js:162` — `entity.too.large` → không phải 500 |

### 5.4 Event validation — contract KHÔNG bị nới lỏng

`src/integrations/event-validator.js` (release **và** local giống nhau):

| Mục | Dòng | Giá trị |
|---|---|---|
| `LEGACY_EVENT_TYPE` | 104 | `'debt.balance_changed'` — **được giữ** |
| `SUPPORTED_EVENT_TYPES` | 121 | `[LEGACY_EVENT_TYPE, ...PHASE2K_EVENT_TYPES]` |
| `.strict()` | 215, 227, 234, 236, 300, 326, 335, 338 | ✅ **8 lần** — key lạ bị reject |
| `groupId` trong schema | — | **KHÔNG có** → `400 VALIDATION_ERROR` theo `INTEGRATION_CONTRACT.md` §4.4 |

### 5.5 Catalog nguồn dữ liệu nhóm Zalo — Q6 được tôn trọng

`sqlite3 "file:…staging.sqlite?mode=ro" "SELECT name FROM sqlite_master WHERE name LIKE '%catalog%';"` → **rỗng**.

→ **KHÔNG** có bảng `zalo_group_catalog`. Catalog dùng lại bảng `conversations`:

```sql
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_conversation_id TEXT NOT NULL,
  conversation_type TEXT NOT NULL DEFAULT 'group'
    CHECK(conversation_type IN ('group','direct','unknown')),
  name TEXT NOT NULL,
  member_count INTEGER,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','archived','needs_review')),
  ...
  UNIQUE(account_id, provider, external_conversation_id)
);
```

→ Q6 ✅ và A2 ✅.

---

## 6. INTEGRATION CONTRACT COMPARISON

### 6.1 Catalog API — hai phía khớp

| Hạng mục | BeerPOS (`BeerZaloHubCatalogClient.js`) | BeerZaloHub (`src/routes/zalo-catalog.js` + `src/server.js:91`) | Khớp? |
|---|---|---|---|
| Base path | `CATALOG_PATH = '/api/v1/zalo'` (dòng 39) | `app.use('/api/v1/zalo', ...)` | ✅ |
| `GET groups` | `path: '/groups${query}'` (dòng 310) | `catalogRouter.get('/groups')` | ✅ |
| `POST sync` | `path: '/groups/sync'` (dòng 322), `POST` | `catalogRouter.post('/groups/sync')` | ✅ |
| `GET sync/:id` | `path: '/groups/sync/${id}'` (dòng 336) | `catalogRouter.get('/groups/sync/:syncId')` | ✅ |
| `GET sync-history` | `path: '/groups/sync-history${query}'` (dòng 352) | `catalogRouter.get('/groups/sync-history')` | ✅ |
| `GET connector/status` | `path: '/connector/status'` (dòng 361) | `catalogRouter.get('/connector/status')` | ✅ |
| Auth | `Authorization: Bearer <BEERPOS_CATALOG_SECRET>` | `requireCatalogScope` → `parseBearerToken` + `safeCompare` | ✅ |
| Query `groups` | `keyword, page, limit, status, provider, unmappedOnly` | cùng 6 tham số, đọc từ `req.query` | ✅ |

### 6.2 Mapping API — hai phía khớp

| Hạng mục | BeerPOS (`BeerZaloHubMappingClient.js`) | BeerZaloHub (`src/routes/mapping-write.js`) | Khớp? |
|---|---|---|---|
| Base path | `MAPPINGS_PATH = '/api/v1/mappings'` (dòng 48) | `app.use('/api/v1', mappingWriteRouter)` + `post('/mappings')` | ✅ |
| Create | `POST /mappings` body `{ customerId, customerName, conversationId }` | `z.object({ customerId, customerName?, conversationId: z.string().uuid() })` | ✅ |
| Disable | `POST /mappings/${id}/disable` body `{ customerId?, reason? }` | `post('/mappings/:mappingId/disable')`, `mappingId: z.string().uuid()` | ✅ |
| **Identity** | disable theo **`mappingId`** | `disableMapping({ mappingId, ... })` | ✅ |
| `groupId` trong body | ❌ **KHÔNG** gửi (comment dòng 288) | ❌ **KHÔNG** nhận | ✅ |
| Auth | `Bearer <BEERPOS_MAPPING_SECRET>` | `requireMappingScope` | ✅ |
| Error code | giữ nguyên mã phía nhận (`MAPPING_ALREADY_EXISTS`, `CUSTOMER_ALREADY_MAPPED`, `MAPPING_CUSTOMER_MISMATCH`…) | `throwIfMappingError` | ✅ |

**→ Không có sai lệch request/response nào giữa hai phía.**

### 6.3 Ba credential — tách biệt, fail-closed, không fallback

| Credential | Mục đích | Cơ chế | Nguồn |
|---|---|---|---|
| `BEERPOS_INTEGRATION_SECRET` | Ký sự kiện (Integration API) | HMAC-SHA256 — **không bao giờ đi trên dây** | `src/config.js:156`, `src/middleware/integration-auth.js:21` |
| `BEERPOS_CATALOG_SECRET` | Đọc catalog | Bearer | `src/config.js:239`, `src/middleware/catalog-auth.js` |
| `BEERPOS_MAPPING_SECRET` | Ghi mapping | Bearer | `src/config.js:298`, `src/middleware/mapping-auth.js` |

**Enforcement ở `src/config.js` (BeerZaloHub):**

| Kiểm tra | Hàm | Dòng |
|---|---|---|
| Integration secret ≠ `ADMIN_API_KEY` | `integrationSecretProblem` | 164–169 |
| Catalog secret ≥32 ký tự, ≠ `ADMIN_API_KEY` | `catalogSecretProblem` | 248–253 |
| Mapping secret ≥32 ký tự, ≠ admin key, **≠ catalog secret** | `mappingSecretProblem` | 308–314 |

**Fail-closed:**
- `catalog-auth.js:107-115` → secret chưa cấu hình → **503 `CATALOG_NOT_CONFIGURED`** (không phải 401, không phải 200).
- `mapping-auth.js:111-120` → secret chưa cấu hình → **503 `MAPPING_NOT_CONFIGURED`** — *nhưng chỉ khi caller không dùng admin key*; admin key là đường cấu hình riêng, vẫn chạy (để không làm hỏng admin console).
- Phía BeerPOS: `BeerZaloHubCatalogClient.js` / `BeerZaloHubMappingClient.js` → `configured = secret.length >= 32`; chưa đủ → **không gửi request nào**, trả `*_NOT_CONFIGURED`.

**Không fallback:** mỗi client chỉ đọc **đúng một** biến secret của mình (`BEERPOS_CATALOG_SECRET` / `BEERPOS_MAPPING_SECRET`). Không có đường fallback sang secret khác. Xác minh bằng test `catalogClient.test.js` + `mappingClient.test.js` (mục 11).

**So sánh constant-time:** `safeCompare` (`catalog-auth.js:64`, `mapping-auth.js:60`) dùng `crypto.timingSafeEqual`, có xử lý độ dài khác nhau mà không throw.

### 6.4 Thứ tự link / unlink (C2.8) — đúng

**LINK** (`CustomerGroupCatalogService.link`):
1. Tạo dòng mirror `status='inactive', mapping_id=NULL` → audit `GROUP_LINK` stage `mirror_created` (dòng 411–421).
2. `MappingClient.createMapping` → `POST /api/v1/mappings`.
3. Lưu `mapping_id`, `status='active'` → `maySend = true`.

**UNLINK:**
1. `MappingClient.disableMapping(mappingId)` → `POST /api/v1/mappings/:mappingId/disable`.
2. Soft-unlink cục bộ: `status='inactive'`, **không xóa dòng**.

**Guard C2.9:** `MAPPING_ID_SHARED` khi `mapping_id` bị dùng cho nhiều dòng (`findMirrorsByMappingId`, dòng 183–195) — từ chối vì không biết mapping nào cần disable.

**Mapping lịch sử không bị xóa:** phía BeerZaloHub `customer_mappings` có `status IN ('active','disabled','needs_review')` — disable chỉ đổi status, dòng vẫn còn. Có thêm `customer_mappings_history` + `mapping_audit_log`.

### 6.5 Event contract — KHÔNG sửa, KHÔNG nới lỏng

- `TARGET_ARCHITECTURE.md` §8.1: event payload **không** thêm `destination`; `.strict()` sẽ reject.
- Xác minh ở release: `src/integrations/event-validator.js` vẫn có `LEGACY_EVENT_TYPE` (dòng 104) và 8 lần `.strict()`.
- `INTEGRATION_CONTRACT.md` §4.4: `groupId` → `400 VALIDATION_ERROR`.
- BeerPOS `BeerZaloHubEventBuilder.js` chỉ dựng 5 type Phase 2K — **không** phát `debt.balance_changed`.

---

## 7. FINDING H.1 — Catalog API không tồn tại trong release

**Trạng thái: ✅ CONFIRMED — nguyên nhân xác định chính xác.**

### 7.1 Bằng chứng

**(a) HTTP probe trên staging (read-only):**

```
GET /api/v1/zalo/groups  (với admin key hợp lệ) → 404
   body: {"error":"NOT_FOUND","message":"Endpoint không tồn tại"}
GET /api/v1/zalo/groups  (không key)              → 401
   body: {"error":"UNAUTHORIZED","message":"Missing or invalid API key"}
GET /api/v1/mappings      (với admin key)          → 200
   body: {"data":[]}
```

→ 404 với admin key **xác nhận route không tồn tại** (401 không key chỉ là catch-all auth của `requireApiKey` tại `src/server.js:82`).

**(b) Source trong release:**

```
for f in src/routes/zalo-catalog.js src/services/catalog.js src/middleware/catalog-auth.js \
         src/middleware/mapping-auth.js src/routes/mapping-write.js src/services/group-sync.js \
         src/services/connector-client.js src/services/group-sync-scheduler.js \
         src/services/group-archive.js src/migrations/006_zalo_group_sync_runs.js \
         src/migrations/007_group_sync_revived_count.js src/migrations/008_group_archive_audit.js
do [ -e "$R/$f" ] && echo PRESENT || echo ABSENT; done
→ TẤT CẢ: ABSENT

grep -rl "catalog" "$R/src/"   → (không có kết quả)
grep -n "app.use('/api/v1" "$R/src/server.js"
  59: app.use('/api/v1/integrations', integrationRouter);
  82: app.use('/api/v1', router);
```

**(c) Root cause:** như mục 3.2 — **toàn bộ mã Catalog/Mapping của BeerZaloHub chưa được commit**. Release `release-2026-12-03T02-30-00Z` được build từ commit `02b3c05`, vốn không chứa các file này.

→ **Đây KHÔNG phải lỗi cấu hình, KHÔNG phải secret thiếu, KHÔNG phải route sai đường dẫn.** Đây là **khoảng trống giữa code và release**.

### 7.2 Đối chiếu contract — ĐÃ ĐỦ

| Hạng mục | BeerPOS cần | BeerZaloHub local có | Release có |
|---|---|---|---|
| `GET /api/v1/zalo/groups` | ✅ | ✅ | ❌ |
| `POST /api/v1/zalo/groups/sync` | ✅ | ✅ | ❌ |
| `GET /api/v1/zalo/groups/sync/:syncId` | ✅ | ✅ | ❌ |
| `GET /api/v1/zalo/groups/sync-history` | ✅ | ✅ | ❌ |
| `GET /api/v1/zalo/connector/status` | ✅ | ✅ | ❌ |
| `POST /api/v1/mappings` (mapping secret) | ✅ | ✅ | ⚠️ admin-key only |
| `POST /api/v1/mappings/:mappingId/disable` | ✅ | ✅ | ⚠️ admin-key only |

**Authentication/RBAC phía BeerZaloHub (local):**
- `requireCatalogScope`: 503 khi chưa cấu hình, 401 khi sai token, 200 khi đúng. Mount **ngoài** admin router.
- `requireMappingScope`: chấp nhận admin key **HOẶC** `BEERPOS_MAPPING_SECRET`; admin key là đường cấu hình riêng.
- `mappingWriteRouter` mount tại `/api/v1` **trước** `requireApiKey` → mỗi route có **đúng một** handler.

### 7.3 Danh sách implementation cần thiết (CHƯA DEPLOY)

**Tất cả đã tồn tại trong source local — việc còn lại là commit + deploy + cấu hình secret.**

| # | Hạng mục | File | Dependency |
|---|---|---|---|
| I-1 | Commit toàn bộ thay đổi BeerZaloHub (Catalog + Mapping + Sync + migration 006–008) | `d:\BeerZaloHub` — 13 file `??` + 8 file `M` | Cần review + phê duyệt; phải chọn nhánh đích |
| I-2 | Tạo & deploy release mới có Catalog API | `scripts/staging-deploy.mjs` | I-1 + backup đã verify (H.4) |
| I-3 | Sinh & cấu hình `BEERPOS_CATALOG_SECRET` (≥32 ký tự, ≠ admin key) | `.env.staging` | I-2 |
| I-4 | Sinh & cấu hình `BEERPOS_MAPPING_SECRET` (≥32 ký tự, ≠ admin key, ≠ catalog secret) | `.env.staging` | I-2 |
| I-5 | Cấu hình cùng 2 secret đó ở BeerPOS | `beerzalohub_url`, `beerpos_catalog_secret`, `beerpos_mapping_secret` (settings) hoặc env | I-3, I-4 |
| I-6 | Migration 006/007/008 sẽ apply lúc boot của release mới | `src/migrations/index.js` | I-2 — **cần backup đúng version** (H.4) |
| I-7 | Port mapping write ở release mới chấp nhận `BEERPOS_MAPPING_SECRET` | `src/routes/mapping-write.js` | I-2 |
| I-8 | Guard C2.9 `expectedCustomerId` | `src/services/customer-mapping.js` — **chỉ có ở local, KHÔNG có ở release** | I-1 |

**Không cần** tạo endpoint mới, **không cần** sửa contract, **không cần** đổi `groupId` thành mapping identity, **không cần** thêm `groupId` vào event payload.

### 7.4 Rủi ro khi **không** xử lý

| Rủi ro | Mức | Tác động |
|---|---|---|
| BeerPOS Phase 2K UI gọi `/api/v1/zalo/groups` → **404** | Cao | Tab "BeerZaloHub" hiển thị lỗi; không liên kết được nhóm |
| `POST /api/v1/mappings` trên release chỉ nhận **admin key** | Cao | BeerPOS dùng mapping secret → 401 → **link không bao giờ thành công** |
| BeerPOS có thể gửi admin key? | — | **KHÔNG** — `BeerZaloHubMappingClient.js` chỉ gửi `Bearer <BEERPOS_MAPPING_SECRET>`. Nên **fail an toàn (401)**, không leakey |
| `mapping_id` không bao giờ được ghi → `maySend` luôn FALSE | Cao | Không gửi được thông báo công nợ — nhưng **đây là hành vi đúng (fail-safe)** |

---

## 8. FINDING H.3 — `debt.balance_changed` có `enabled=1`

**Trạng thái: ✅ RESOLVED — cấu hình CÓ CHỦ Ý. Không cần hành động. NEEDS APPROVAL chỉ cho câu hỏi "có muốn tắt không".**

### 8.1 Bằng chứng — đọc trực tiếp staging DB (read-only)

```
sqlite3 "file:/opt/beerzalohub-staging/shared/data/staging.sqlite?mode=ro" \
  "SELECT event_type, enabled, updated_by FROM notification_policies ORDER BY event_type;"

DEBT_ADJUSTED|0|migration:004
DEBT_CREATED|0|migration:004
PAYMENT_RECEIVED_SEPAY|0|migration:004
PAYMENT_RECORDED_MANUALLY|0|migration:004
PAYMENT_REVERSED|0|migration:004
debt.balance_changed|1|migration:004      ← H.3

notification_policy_overrides → 0
```

### 8.2 Nguyên nhân — có tài liệu trong code

`src/migrations/004_phase2k_notification_policy.js` (dòng 29–33):

> *"The legacy type `debt.balance_changed` is seeded with `enabled = 1`, because it is ALREADY being sent today. Seeding it OFF would silently stop production notifications the day this migration is applied."*

Và dòng 178: `insert.run('debt.balance_changed', 1);`

→ Đây là **quyết định có chủ ý, được ghi trong file migration**, không phải sự cố. 5 type Phase 2K mới đều `enabled=0` với lý do được viết rõ ở dòng 21–27: *"Turning it on silently would start sending messages that no operator has asked for."*

### 8.3 Side effect khi Worker được bật trong tương lai

| Câu hỏi | Trả lời | Bằng chứng |
|---|---|---|
| Worker có thực sự OFF không? | ✅ **CÓ** | `.env.staging`: `NOTIFICATION_WORKER_ENABLED=false`; PM2 `env` block cũng `false` (defence in depth) |
| Provider có thực sự MOCK không? | ✅ **CÓ** | `.env.staging`: `PROVIDER_MODE=mock`; release `src/providers/registry.js:16` chỉ `registerProvider('mock', MockProvider)` — **không có fallback** (dòng 30–33) |
| Có timer/scheduler tự kích hoạt không? | ✅ **KHÔNG** | Release: `grep -rn "ZALO_GROUP_SYNC\|groupSyncEnabled" src/` → **0 kết quả** |
| Có Zalo account thật không? | ✅ **KHÔNG** | `zalo_accounts` count = 0 (CP5 §B.6) |
| BeerPOS có phát `debt.balance_changed` không? | ✅ **KHÔNG** | `BeerZaloHubEventBuilder.js` chỉ dựng 5 type Phase 2K. Event legacy chỉ còn ở phía nhận + policy (di sản Phase 2B) |
| Khi Worker bật, `debt.balance_changed` sẽ gửi tin thật? | ✅ **KHÔNG** | Provider chỉ có `mock` → mọi kết quả là `accepted/permanent/retryable/outcome_unknown` mô phỏng. Muốn gửi thật phải đăng ký provider thật → cần phê duyệt riêng (D-05, D-48) |

**Ngoài ra, theo `BEERPOS_BEERZALOHUB_AUDIT.md` §14.1 (dòng 769):**

> *"**Khuyến nghị:** khi sửa event contract ở Checkpoint 6, **giữ nguyên** `LEGACY_EVENT_TYPE` và schema legacy trong validator. Không xóa."*

→ CP6 **đã giữ nguyên** `LEGACY_EVENT_TYPE` (mục 6.5).

### 8.4 Kết luận

> **H.3 là CẤU HÌNH CÓ CHỦ Ý, KHÔNG PHẢI SỰ CỐ.** Cần giữ `enabled=1`. Tắt nó sẽ **âm thầm dừng thông báo legacy đang chạy** — trái với nguyên tắc "không làm hỏng event legacy đang được sử dụng".
>
> **Rủi ro còn lại khi Worker bật:** policy legacy sẽ cho phép job `debt.balance_changed` được tạo. Tuy nhiên **BeerPOS không phát event loại này**, provider chỉ có `mock`, và không có Zalo account → **không thể gửi tin thật**. Rủi ro thực tế: **gần như bằng 0**.
>
> **NEEDS APPROVAL (nếu người vận hành muốn thay đổi):** tắt policy legacy là một thay đổi hành vi thông báo production và **không được tự ý thực hiện**. Khuyến nghị: **giữ nguyên**.

---

## 9. FINDING H.4 — Backup lệch 2 schema version

**Trạng thái: ✅ CONFIRMED — nguyên nhân xác định chính xác. Cần quy trình chuẩn (mục 9.3).**

### 9.1 Bằng chứng

**(a) Backup trên staging (read-only):**

```
/opt/beerzalohub-staging/shared/backups/
  staging-20261202-120317+0000.sqlite   (212992 B, Dec 2 12:03)  + .sha256 (102 B)
  staging-20261203-023002+0000.sqlite   (212992 B, Dec 3 02:30)  + .sha256 (102 B)

sqlite3 "file:…20261203-023002+0000.sqlite?mode=ro" \
  "SELECT COUNT(*), MAX(version) FROM schema_migrations;"
→ 4 migrations, max=3
→ versions: 0 1 2 3
```

**(b) DB sống (read-only):**

```
sqlite3 "file:/opt/beerzalohub-staging/shared/data/staging.sqlite?mode=ro" \
  "SELECT version, name FROM schema_migrations ORDER BY version;"
0|baseline_schema
1|customer_mapping_audit_and_current_unique
2|beerpos_integration_event_inbox
3|notification_engine_durable_queue
4|phase2k_notification_policy
5|phase2k2_controlled_test_send
→ 6 migrations, max=5
```

→ **Backup ghi 4 version (0–3), DB sống ghi 6 version (0–5). Lệch đúng 2 version** — khớp với CP5: backup lúc `02:30:02`, migration 004/005 apply lúc `02:30:19`.

**(c) Sidecar `.sha256` — KHÔNG mang schema version:**

```
bd5470c44d08cc2f9711a26c776e0f8a487677f1a79490ab910c869f96ec1e15  staging-20261203-023002+0000.sqlite
```

→ Format `sha256sum` chuẩn: **digest + tên file**. Xác nhận bằng `src/deployment/recovery.js:127-142` (`readChecksumSidecar` chỉ parse `^([0-9a-fA-F]{64})[ \t]+[* ]?(.+)$`).

### 9.2 Nguyên nhân — từ source

**Không phải lỗi trong backup script. Đây là hệ quả thiết kế của cơ chế "migration lúc boot".**

`scripts/staging-deploy.mjs` — mục *"The database"* (dòng 63–71):

> *"The deployment NEVER touches the database. […] A migration is applied by the application at its next boot, inside a transaction, with the Phase 2C preflight checks — **not by the deployment script**."*

Và mục *"What it NEVER does"* (dòng 51–61):

> *"it never creates or deletes a backup; … it never restarts anything by itself"*

→ **Trình tự thực tế:**

```
02:30:02  staging:backup  → tạo backup (schema 0..3, vì migration 004/005 chưa apply)
02:30:0x  staging:deploy  → copy code, verify release, move symlink (KHÔNG đụng DB)
02:30:19  app boot        → app apply migration 004, 005 (schema 0..5)
```

→ **Backup hợp lệ tại thời điểm nó được tạo.** Vấn đề chỉ xuất hiện khi so sánh *sau* khi migration đã chạy.

**Cơ chế phát hiện hiện có (đã hoạt động):**

`src/deployment/backup-gate.js` — check `backup.schema-compatible` (dòng 523–528):

```
"The backup does not record migration(s) ${missing.join(', ')} that the application expects.
 The backup was taken from a different build of the application."
```

Và check `backup.same-source-database` (dòng 530–537) so sánh migration history của backup với DB sống.

→ CP5 đã chạy `staging-preflight.mjs` và bắt được đúng lỗi này:
> *"The most recent backup verifies against the live database: The backup records 4 migration(s) but the source records 6. The backup is incomplete."*

**→ Hệ thống phát hiện đúng. Vấn đề là quy trình vận hành, không phải code.**

### 9.3 Quy trình chuẩn đề xuất

> **Áp dụng cho mọi lần deploy staging từ nay.** CP6 **không** tạo backup mới, **không** chạy migration, **không** restore DB.

| Bước | Hành động | Lệnh / cơ chế | Tiêu chí đạt |
|---|---|---|---|
| 1 | Xác định release & schema hiện tại | `readlink -f /opt/beerzalohub-staging/current`; `sqlite3 "file:$DB?mode=ro" "SELECT MAX(version) FROM schema_migrations;"` | Ghi được `release` + `schema_version` |
| 2 | Tạo backup theo quy trình được phê duyệt | `npm run staging:backup` | File trong `shared/backups/`, mode 0600, tạo ở path tạm rồi publish |
| 3 | **Xác minh backup đọc được** | `npm run db:backup:verify` + `sqlite3 "file:$BACKUP?mode=ro" "PRAGMA integrity_check;"` | `integrity_check = ok`, không FK violation |
| 4 | **Ghi nhận schema version trong backup** | `sqlite3 "file:$BACKUP?mode=ro" "SELECT MAX(version) FROM schema_migrations;"` | **BẰNG** schema version của DB sống ở bước 1 |
| 5 | Thực hiện migration | **App boot** trong release mới — KHÔNG chạy tay, KHÔNG `staging-deploy` | Migration tự apply trong transaction |
| 6 | Kiểm tra migration status | `sqlite3 "file:$DB?mode=ro" "SELECT version,name FROM schema_migrations ORDER BY version;"` | Đủ version của release mới |
| 7 | Kiểm tra DB integrity | `PRAGMA integrity_check` + `PRAGMA foreign_key_check` | `ok`, 0 violation |
| 8 | Ghi nhận release, commit, schema version, backup tương ứng | Báo cáo checkpoint | Bảng tương tác: `release` ↔ `commit` ↔ `schema_version` ↔ `backup file` + `sha256` |

**Đề xuất bổ sung (cần phê duyệt — KHÔNG tự làm trong CP6):**

| # | Đề xuất | Lý do | Mức |
|---|---|---|---|
| H4-1 | Ghi `schema_version` vào **sidecar** `.sha256` (mở rộng format) | Hiện sidecar chỉ có digest + tên file → không kiểm chứng được version ngoài host | Trung bình |
| H4-2 | Ghi một file manifest `.meta.json` cạnh backup (`release`, `commit`, `schema_version`, `created_at`) | Cho phép đối chiếu offline, kể cả khi copy off-host | Trung bình |
| H4-3 | Cho `staging-backup.mjs` **từ chối** khi schema version của DB sống ≠ schema version của build sẽ được deploy | Chặn tái diễn lớp H.4 ngay tại nguồn | Cao |
| H4-4 | Bổ sung `staging-backup` vào checklist deploy (hiện deploy **không** tạo backup) | Backup và deploy là 2 job tách rời → dễ lệch | Cao |

---

## 10. SECURITY AND RBAC

### 10.1 Ma trận RBAC — BeerPOS `/api/debt-ledger/phase2k`

| Endpoint | Không đăng nhập | STAFF | ADMIN | Nguồn |
|---|---|---|---|---|
| `GET /catalog/config` | 401 | ✅ 200 | ✅ 200 | `:121` |
| `GET /catalog/groups` | 401 | 403 | ✅ 200 | `:141` |
| `GET /catalog/connector-status` | 401 | 403 | ✅ 200 | `:172` |
| `POST /catalog/sync` | 401 | 403 | ✅ 200 | `:193` |
| `GET /mapping/:customerId` | 401 | ✅ 200 | ✅ 200 | `:229` |
| `POST /mapping` | 401 | 403 | ✅ 200 | `:268` |
| `DELETE /mapping/:customerId` | 401 | 403 | ✅ 200 | `:301` |

→ Khớp 100% với `docs/PHASE2K-CATALOG-MAPPING.md` §5.

### 10.2 Ma trận xác thực — BeerZaloHub

| Endpoint | Credential | Fail-closed khi thiếu | Ghi chú |
|---|---|---|---|
| `GET /api/v1/zalo/*` | `Bearer BEERPOS_CATALOG_SECRET` | **503** `CATALOG_NOT_CONFIGURED` | Không dùng admin key |
| `POST /api/v1/mappings` | `Bearer BEERPOS_MAPPING_SECRET` **hoặc** `x-api-key` | **503** `MAPPING_NOT_CONFIGURED` (chỉ khi không có admin key) | Admin key là đường riêng cho admin console |
| `POST /api/v1/mappings/:id/disable` | như trên | như trên | `mappingId` phải là **UUID** (`z.string().uuid()`) |
| `POST /api/v1/integrations/*` | HMAC-SHA256 `x-integration-signature` | **503** `INTEGRATION_NOT_CONFIGURED` | Không bao giờ fallback sang admin key |
| `GET /api/v1/*` (admin) | `x-api-key` | 401 | |

### 10.3 Secret separation — ✅ ĐẠT

| Ràng buộc | Trạng thái | Bằng chứng |
|---|---|---|
| Catalog secret ≠ admin key | ✅ **Enforced ở config** | `catalogSecretProblem` (`config.js:248`); `too_short`/`reuses_admin_key` → **refuse to start ở MỌI env** |
| Mapping secret ≠ admin key | ✅ Enforced | `mappingSecretProblem` (`config.js:311`) |
| Mapping secret ≠ catalog secret | ✅ Enforced | `mappingSecretProblem` (`config.js:312`) |
| Integration secret ≠ admin key | ✅ Enforced | `integrationSecretProblem` (`config.js:167`) |
| Thiếu secret → fail-closed | ✅ | 503 ở cả 3 scope |
| Không fallback credential | ✅ | Mỗi client đọc đúng 1 biến; test `catalogClient.test.js`, `mappingClient.test.js` |
| Không log secret | ✅ | `BeerZaloHubMappingClient.js` log chỉ `url`, `method`, `status`, `code` — **không** log secret. `getPublicConfig()` trả `secretMasked` (`slice(0,4)••••••slice(-4)`) |

**Trên staging hiện tại:** `BEERPOS_CATALOG_SECRET` **ABSENT**, `BEERPOS_MAPPING_SECRET` **ABSENT** → hai scope này sẽ trả 503 (nếu route tồn tại). `BEERPOS_INTEGRATION_SECRET` PRESENT (len 65), `ADMIN_API_KEY` PRESENT (len 65).

> ⚠️ **Ghi chú bảo mật:** `ADMIN_API_KEY` và `BEERPOS_INTEGRATION_SECRET` có cùng **độ dài 65** — dấu hiệu chúng được sinh bằng cùng một generator, **không phải** bằng chứng chúng bằng nhau. `config.js` đã chặn trường hợp bằng nhau (`reuses_admin_key`). Giá trị **không** được in ra terminal/báo cáo này.

### 10.4 Input validation

| Lớp | Cơ chế |
|---|---|
| BeerPOS → Catalog | `keyword, page, limit, status, provider, unmappedOnly` — `page`/`limit` phải là integer, `limit` trong 1..100 (`zalo-catalog.js:220-225`) |
| BeerPOS → Mapping create | `z.object({ customerId: z.string().trim().min(1).max(100), customerName: z.string().trim().max(160).optional().nullable(), conversationId: z.string().uuid() })` |
| BeerPOS → Mapping disable | `mappingId: z.string().uuid()`; `reason: z.string().trim().max(300)`; `customerId` optional |
| Integration event | Zod `.strict()` — 8 lần; key lạ → 400 `VALIDATION_ERROR` |
| Body size | `express.json({ limit: '256kb' })` + `express.raw()` → `entity.too.large` |

### 10.5 Error mapping

| Hướng | Xử lý |
|---|---|
| BeerZaloHub → BeerPOS | Mã lỗi **được giữ nguyên** nếu là mã có kiểm soát (`BeerZaloHubMappingClient.js:250-260`) — UI phân biệt được "đã tồn tại" vs "sai khách hàng" vs "lỗi server" |
| BeerZaloHub internal | `throwIfServiceError` (`zalo-catalog.js:80-99`), `throwIfMappingError` (`mapping-errors.js`) |
| Body không phải JSON (2xx) | `INVALID_RESPONSE` — **không** coi là thành công (`BeerZaloHubMappingClient.js:225-235`) |
| Timeout | `TIMEOUT` — phân biệt với lỗi mạng (retry an toàn vs không retry mù) |

### 10.6 Audit logging

| Phía | Bảng / cơ chế | Nguồn |
|---|---|---|
| BeerZaloHub — mapping | `mapping_audit_log` (`action`, `actor`, `reason`, `previous_status`, `new_status`, `metadata_json`) | `customer-mapping.js:248` |
| BeerZaloHub — lịch sử mapping | `customer_mappings_history` | schema DB |
| BeerZaloHub — event inbox | `integration_events` (`payload_hash`, `status`, `skip_reason`, `job_id`, `received_at`) | schema DB |
| BeerPOS — link/unlink | `DebtAuditService.record` với `GROUP_LINK` / `GROUP_UNLINK` / `GROUP_UNLINK_FAILED` | `CustomerGroupCatalogService.js:200-213` |
| BeerPOS — event job | `debt_notification_jobs` (snapshot + idempotency) | `NotificationJobService` |

→ Audit ghi **fail-open**: lỗi ghi log không làm hỏng thao tác chính (`CustomerGroupCatalogService.js:200-213`).

### 10.7 Rate limiting

⚠️ **Hạn chế được ghi nhận:** không có middleware rate limit chung. Chỉ `src/services/test-send.js:445` có rate limit cho endpoint test-send (`testSend.rateLimitWindowSeconds`).

**Đánh giá mức độ:** Catalog/Mapping là endpoint **nội bộ giữa 2 server**, được bảo vệ bằng credential ≥32 ký tự. Rate limiting là **nice-to-have**, không phải ràng buộc của contract. Nhưng nên cân nhắc thêm trước Staging E2E nếu endpoint được mở ra ngoài loopback.

### 10.8 Secret redaction

| Nơi | Cơ chế |
|---|---|
| Report này | **Không** có giá trị secret nào. Chỉ có tên biến + độ dài. |
| Log trên host | `grep -oE '^[A-Za-z_][A-Za-z0-9_]*='` chỉ liệt kê **TÊN**, không giá trị |
| Script staging | `sed -E 's/(SECRET=).*/\1<redacted>/'` |
| BeerPOS client | `getPublicConfig()` → `secretMasked` |
| Connector client | có `redact` (Phase E audit) |

### 10.9 Phát hiện bảo mật bổ sung — Blocker B-3

**Trong release đang chạy:**

```
src/services/customer-mapping.js:492
  export function disableMapping({ mappingId, actor = 'system', reason }) {
  → KHÔNG có expectedCustomerId
```

**Trong code local (chưa commit):**

```
src/services/customer-mapping.js:496
  export function disableMapping({ mappingId, actor = 'system', reason, expectedCustomerId = null })
  → CÓ expectedCustomerId, guard MAPPING_CUSTOMER_MISMATCH (dòng 539–552)
```

→ **Guard C2.9 chỉ tồn tại trong code local.** Nếu release mới được deploy mà **không** kèm thay đổi này, BeerPOS có thể disable nhầm mapping của khách khác — vì BeerPOS **có** gửi `customerId` trong body (`BeerZaloHubMappingClient.js:320`).

→ Đây là lý do **I-1 phải commit TOÀN BỘ** thay đổi, không được cherry-pick từng file.

---

## 11. TEST RESULTS

### 11.1 BeerPOS — `d:\Beer`

```
npx jest tests/debt/catalogClient.test.js tests/debt/mappingClient.test.js \
       tests/debt/customerGroupCatalogService.test.js tests/debt/phase2kCatalogMappingApi.test.js \
       tests/debt/phase2kApi.test.js tests/debt/phase2kBeerZaloHub.test.js \
       tests/migration-075-mapping-id.test.js tests/debts-view-phase2k.test.js
```

```
Test Suites: 8 passed, 8 total
Tests:       135 passed, 135 total
Snapshots:   0 total
Time:        6.778 s
```

**✅ PASS — 8/8 suite, 135/135 test.** Không có test fail, không có test bị skip.

| Test file | Nội dung theo `docs/PHASE2K-CATALOG-MAPPING.md` §8 |
|---|---|
| `tests/debt/catalogClient.test.js` | Cấu hình, fail-closed, `listGroups`, `triggerSync`, `getSyncStatus`, `getSyncHistory`, `getConnectorStatus`, timeout vs lỗi mạng, **không log secret** |
| `tests/debt/mappingClient.test.js` | `createMapping`/`disableMapping`, fail-closed, bearer auth, **giữ mã lỗi phía nhận** |
| `tests/debt/customerGroupCatalogService.test.js` | Thứ tự link 3 bước, idempotency, unlink abort khi lỗi, `mapping_id` dùng chung, audit log |
| `tests/debt/phase2kCatalogMappingApi.test.js` | RBAC (STAFF chỉ đọc), fail-closed 503, trạng thái mapping, link/unlink qua API |
| `tests/debt/phase2kApi.test.js` | RBAC + settings/health/events Phase 2K |
| `tests/debt/phase2kBeerZaloHub.test.js` | Adapter + EventBuilder + wiring |
| `tests/migration-075-mapping-id.test.js` | Migration 075 idempotent, có cột + index |
| `tests/debts-view-phase2k.test.js` | UI: tab, dispatch, export window, endpoint, escape chuỗi, badge trạng thái |

### 11.2 BeerZaloHub — `d:\BeerZaloHub`

**Cách chạy (cô lập hoàn toàn):** `DATABASE_PATH` → file tạm trong `%TEMP%`; `NODE_ENV=staging`; `PROVIDER_MODE=mock`; `NOTIFICATION_WORKER_ENABLED=false`; `ZALO_CONNECTOR_ENABLED=false`; `ZALO_GROUP_SYNC_ENABLED=false`; `BEERPOS_CATALOG_SECRET` = giá trị giả ≥32 ký tự; `BEERPOS_MAPPING_SECRET` **cố ý không set** (xem 11.3).

```
node --test tests/
```

```
# tests 1880
# pass 1828
# fail 0
# cancelled 0
# skipped 52
# todo 0
# duration_ms 86074
```

**✅ PASS — 0 fail / 1828 pass / 52 skipped.**

**Xác minh cô lập:** SHA-256 của `data/beer-zalo-hub.sqlite` **trước** và **sau** run:
`326504A754DD7D84E50485424B4506BCB30B3BBF8DD1C9072FB912A4EC7573B4` → **UNCHANGED**. DB dev local không bị đụng.

**52 test skipped** — toàn bộ là test thuộc tính filesystem LINUX:
> `"This property is a property of a LINUX filesystem and is NOT VERIFIED on win32. The CI workflow runs this file on ubuntu-latest."`

(dùng cho `chmod 0600/0640/0750`, quyền đối với parent, symlink protection, atomic symlink swap). **Không liên quan Phase 2K**; CI trên `ubuntu-latest` sẽ chạy chúng.

### 11.3 Một lần chạy có 2 fail — đã phân tích và loại trừ

Lần chạy đầu (với `BEERPOS_MAPPING_SECRET` **được set**) cho:
```
not ok 711 - mapping scope: an unconfigured mapping secret fails closed
  location: D:\BeerZaloHub\tests\phase3-mapping-scope.test.js:144:1
```

**Root cause — artifact của isolation harness, KHÔNG phải bug:**
`tests/phase3-mapping-scope.test.js:144` khẳng định *"an **unconfigured** mapping secret fails closed"* → test **yêu cầu** `BEERPOS_MAPPING_SECRET` **không** được set. Harness của tôi đã set nó → test thất bại theo đúng thiết kế.

**Bằng chứng loại trừ (chạy lại 2 kịch bản trên cùng 2 file test):**

```
A: BEERPOS_MAPPING_SECRET UNSET (đúng như test mong đợi)
   → # tests 31  # pass 31  # fail 0   ✅

B: BEERPOS_MAPPING_SECRET SET (như lần chạy đầu)
   → # tests 31  # pass 29  # fail 2   ❌
```

→ **Test PASS khi điều kiện môi trường đúng.** Đây là **hành vi fail-closed được chứng minh hoạt động đúng** — 503 `MAPPING_NOT_CONFIGURED` khi secret vắng mặt.

**Đã chạy lại full suite với `BEERPOS_MAPPING_SECRET` unset → 0 fail.** Không sửa code nào.

### 11.4 Test suite BeerZaloHub liên quan Phase 2K (đã review)

| Test file | Phủ cái gì |
|---|---|
| `tests/phase3-catalog-api.test.js` | Catalog API: auth, 503 khi chưa cấu hình, shape response, filter/pagination |
| `tests/phase3-catalog-service.test.js` | `listCatalogGroups`: keyword, pagination, filter, mask |
| `tests/phase3-mapping-scope.test.js` | Scope separation: admin key ≠ catalog key ≠ mapping key; mapping secret **không** trigger test-send; admin key vẫn chạy; **fail-closed 503** |
| `tests/phase3-group-sync.test.js` | Manual/scheduled sync, lock, stale rules, partial sync, dedup, pagination dở |
| `tests/phase3-group-sync-scheduler.test.js` | Scheduler OFF mặc định, interval, khóa chống chạy chồng |
| `tests/phase3-e2e.test.js` | E2E round4: timeout = `outcome_unknown` không phải rejection |
| `tests/phase3-group-revival.test.js` | H3: nhóm archived không bị hồi sinh bởi re-sync |
| `tests/phase3-group-sync-runs-migration.test.js` | Migration 006 |
| `tests/phase4-group-archive-audit-migration.test.js` | Migration 008 |
| `tests/phase4-operator-archive.test.js` | Operator archive UI |

**⚠️ Lưu ý:** toàn bộ test Phase 3/4 này **chỉ tồn tại trong code local chưa commit** → **không** có bản chạy nào trong CI cho chúng cho tới khi I-1 hoàn tất.

### 11.5 Test đã kiểm tra trên staging (read-only, không đụng DB)

| Kiểm tra | Kết quả |
|---|---|
| `GET /health` | **200** |
| `GET /health/live` | **200** |
| `GET /health/ready` | **200** — `{"status":"ready","service":"beer-zalo-hub",...}`, `readiness.database-integrity` = OK, `readiness.migration-state` = OK ("All 5 migratio…") |

---

## 12. RISKS AND BLOCKERS

### 12.1 Blocker (phải đóng trước Staging E2E)

| ID | Blocker | Bằng chứng | Cần gì |
|---|---|---|---|
| **B-1** | Catalog/Mapping API phía BeerZaloHub **chưa commit** → staging không có `/api/v1/zalo/*` | `git status` `d:\BeerZaloHub` (13 file `??`, 8 file `M`); HTTP **404** với admin key | I-1, I-2 |
| **B-2** | `BEERPOS_CATALOG_SECRET` / `BEERPOS_MAPPING_SECRET` **chưa có** trên staging | `.env.staging` không có 2 key; `catalogSecretProblem`/`mappingSecretProblem` sẽ trả `missing` | I-3, I-4, I-5 |
| **B-3** | Guard C2.9 `expectedCustomerId` **chỉ có ở local**, không có ở release | `customer-mapping.js:492` (release) vs `:496` (local) | I-1 — commit **toàn bộ**, không cherry-pick |

### 12.2 Rủi ro mức CAO (không chặn CP6 nhưng phải theo dõi)

| ID | Rủi ro | Bằng chứng | Giảm thiểu |
|---|---|---|---|
| R-1 | Migration 006/007/008 khi deploy release mới sẽ làm **lệch schema version** thêm (backup 0–3 vs DB lên 0–8) | `schema_migrations` release = 6 version; code local có 006–008 | H4-3 + H4-4 — backup **sau** khi đồng bộ code |
| R-2 | `disableMapping` ở release không có guard → nếu deploy thiếu thay đổi này, có thể disable nhầm mapping khách khác | `customer-mapping.js:492` | B-3 |
| R-3 | Nhánh `feature/phase-e-zalo-personal-connector-spike` **không có upstream**; commit lên đây có thể trộn Phase E (connector thật) với Phase 2K/3 | `git status -sb` không hiện tracking; nhánh chưa từng push | Chọn nhánh đích rõ ràng; tách commit Phase E khỏi Phase 3 |
| R-4 | `apps/zalo-connector/` (Phase E) là **connector Zalo thật** — nằm chung working tree | `git status` → `?? apps/zalo-connector/` | **Không** đưa vào release Phase 2K; `ZALO_CONNECTOR_ENABLED=false` |

### 12.3 Rủi ro mức TRUNG BÌNH

| ID | Rủi ro | Bằng chứng |
|---|---|---|
| R-5 | Không có middleware rate limit chung cho Catalog/Mapping | `grep rateLimit src/` → chỉ `test-send.js` |
| R-6 | Sidecar `.sha256` không mang schema version → không kiểm chứng version ngoài host | `recovery.js:127-142` |
| R-7 | `staging-deploy` **không** tạo backup → phụ thuộc vận hành thủ công, dễ quên | `staging-deploy.mjs:51-61` |
| R-8 | Có file `.tmp-cp5-*.sh` untracked trong repo BeerPOS (46 file) | `git status` ban đầu |

### 12.4 Trạng thái an toàn — ĐÃ XÁC MINH

| Hạng mục | Kết quả | Nguồn |
|---|---|---|
| `NOTIFICATION_WORKER_ENABLED` | **OFF** | `.env.staging` + PM2 env block |
| `PROVIDER_MODE` | **MOCK** | `.env.staging`; registry chỉ có `mock` |
| Scheduled Group Sync | **OFF** | `ZALO_GROUP_SYNC_ENABLED` không có trong env; `grep` release = 0 kết quả |
| Zalo connector | **OFF** | `ZALO_CONNECTOR_ENABLED=false` |
| Zalo account thật | **0** | `zalo_accounts` count = 0 |
| Worker có timer/scheduler tự chạy? | **KHÔNG** | `grep -rn "ZALO_GROUP_SYNC\|groupSyncEnabled" src/` = 0 |
| Real Zalo send | **KHÔNG** | Provider chỉ `mock`; không có account |
| 5 policy Phase 2K | **OFF** (`enabled=0`) | `notification_policies` read-only |
| `notification_policy_overrides` | **0** | read-only |
| `notification_jobs` (BeerZaloHub) | **0** | CP5 §14 |
| Production `beer-pos` | **KHÔNG ĐỔI** — PID `1319014`, ↺372 | `pm2 jlist` |
| Production `beerpos-zalo-gateway` | **KHÔNG ĐỔI** — PID `1319120`, ↺28 | `pm2 jlist` |
| Staging API PID | `1332829`, ↺4 — **không restart trong CP6** | `pm2 jlist` |
| Staging DB | **chỉ đọc** (`sqlite3 "file:…?mode=ro"`) | mọi lệnh trong báo cáo |
| Staging backup | **không tạo mới** | mục 9.3 |
| Staging migration | **không chạy** | mục 9.3 |
| Local dev DB BeerZaloHub | **không đổi** (SHA-256 giống nhau) | mục 11.2 |
| Git | **không commit, không push** | `git status` BeerPOS sạch; BeerZaloHub giữ nguyên working tree |

---

## 13. DEPENDENCIES

### 13.1 Chuỗi phụ thuộc cho Staging E2E

```
[D-1] Review + commit toàn bộ thay đổi BeerZaloHub        (B-1)
        │  phải bao gồm: catalog API, mapping-auth, mapping-write,
        │  group-sync, migration 006/007/008, expectedCustomerId guard
        │
[D-2] Chọn nhánh đích + tách commit Phase E khỏi Phase 3    (R-3, R-4)
        │
[D-3] Backup staging ĐÚNG version (quy trình mục 9.3)        (R-1, R-7)
        │
[D-4] Deploy release mới (chưa restart)                     (I-2)
        │
[D-5] Sinh + cấu hình BEERPOS_CATALOG_SECRET               (B-2)
[D-6] Sinh + cấu hình BEERPOS_MAPPING_SECRET                (B-2)
        │  ≠ admin key, ≠ catalog secret, ≥32 ký tự
        │
[D-7] Cấu hình cùng 2 secret ở BeerPOS (settings hoặc env)  (I-5)
        │
[D-8] Restart API staging 1 lần → migration 006/007/008 apply
        │
[D-9] Xác minh: GET /api/v1/zalo/groups → 200 (không phải 404)
        │
[D-10] Xác minh: POST /api/v1/mappings với mapping secret → 201
        │
[D-11] Staging E2E — mock provider, worker OFF, không Zalo thật
```

### 13.2 Dependency giữa hai repo

| BeerPOS cần | BeerZaloHub phải có |
|---|---|
| `BEERPOS_CATALOG_SECRET` | `BEERPOS_CATALOG_SECRET` **giống hệt** (≥32 ký tự) |
| `BEERPOS_MAPPING_SECRET` | `BEERPOS_MAPPING_SECRET` **giống hệt** (≥32 ký tự) |
| `BEERPOS_INTEGRATION_SECRET` | `BEERPOS_INTEGRATION_SECRET` **giống hệt** |
| `beerzalohub_url` | URL trỏ tới `http://127.0.0.1:3180` |
| Endpoint `/api/v1/zalo/*` | Route + `requireCatalogScope` |
| Endpoint `/api/v1/mappings*` | Route + `requireMappingScope` nhận mapping secret |

→ **3 secret phải khớp giữa 2 repo.** Hiện tại trên staging: integration secret ✅ (len 65), catalog secret ❌, mapping secret ❌.

### 13.3 Dependency tài liệu

| Cần | Nguồn | Trạng thái |
|---|---|---|
| Đặc tả CP6 chính thức (readiness gate) | — | ❌ **CHƯA CÓ** — khoảng trống tài liệu (mục 2.1) |
| Đặc tả Catalog API response shape | `TARGET_ARCHITECTURE.md` §9.2 | ⚠️ Chỉ liệt kê endpoint, **không** có JSON schema chi tiết |
| Quyết định C2.5 (mở rộng `isolation.js`) | `TARGET_ARCHITECTURE.md` §11 | ⏳ **Chưa chốt** — cần duyệt |
| Định nghĩa CP6 (readiness) trong roadmap | `BEERPOS_BEERZALOHUB_AUDIT.md` §13 | ⚠️ Mục CP6 ở đó = Notification Integration, **khác** nghĩa |

---

## 14. RECOMMENDED NEXT CHECKPOINT

### 14.1 Khuyến nghị: **CHECKPOINT 7 — STAGING E2E** (sau khi đóng B-1, B-2, B-3)

**CP6 đã sẵn sàng cho CP7** — hai phía khớp contract, test xanh, an toàn đã xác minh. Điều kiện là đóng 3 blocker.

### 14.2 Phạm vi đề xuất cho CP7

| Hạng mục | Nội dung |
|---|---|
| 1 | Deploy release BeerZaloHub có Catalog/Mapping API (chỉ staging) |
| 2 | Cấu hình 3 secret trên staging + BeerPOS |
| 3 | Restart API staging **đúng 1 lần** |
| 4 | Xác minh migration 006/007/008 apply sạch |
| 5 | Xác minh `GET /api/v1/zalo/groups` → 200 với catalog secret |
| 6 | Xác minh `POST /api/v1/mappings` → 201 với mapping secret; **và** 401 khi dùng catalog secret |
| 7 | Xác minh `POST /api/v1/mappings/:id/disable` với `customerId` → `MAPPING_CUSTOMER_MISMATCH` khi sai khách |
| 8 | Xác minh RBAC BeerPOS: STAFF chỉ đọc, ADMIN ghi |
| 9 | E2E: link → tạo mapping → nhận `mapping_id` → `maySend=true` → unlink |
| 10 | Xác minh **không** có tin nhắn Zalo thật; provider vẫn `mock`; worker vẫn OFF |
| 11 | Xác minh production **không đổi** |
| 12 | Báo cáo `docs/reports/CHECKPOINT_7_STAGING_E2E.md` |

### 14.3 Hành động được đề xuất cho CP6 (trước CP7)

| # | Hành động | Phạm vi |
|---|---|---|
| A-1 | Commit toàn bộ thay đổi BeerZaloHub lên nhánh đích đã được chọn | Repo BeerZaloHub — **cần phê duyệt** |
| A-2 | Tách commit Phase E (`apps/zalo-connector/`) khỏi commit Phase 3 | Repo BeerZaloHub — **cần phê duyệt** |
| A-3 | Bổ sung `schema_version` vào sidecar hoặc manifest backup (H4-1/H4-2) | Repo BeerZaloHub |
| A-4 | Cho `staging-backup` từ chối khi schema version lệch (H4-3) | Repo BeerZaloHub |
| A-5 | Thêm `staging:backup` vào checklist deploy (H4-4) | Repo BeerZaloHub / runbook |
| A-6 | Bổ sung JSON schema cho Catalog API response vào `TARGET_ARCHITECTURE.md` §9.2 | Repo BeerZaloHub — tài liệu |
| A-7 | Bổ sung mục "CP6 — Integration Readiness Gate" vào `BEERPOS_BEERZALOHUB_AUDIT.md` §13 | Repo BeerZaloHub — tài liệu, đóng khoảng trống |
| A-8 | Dọn 46 file `.tmp-cp5-*.sh` untracked trong repo BeerPOS | Repo BeerPOS — **không** commit, chỉ xóa file local |
| A-9 | Xóa 6 file `.tmp-cp6-*.sh`/`.ps1` do CP6 tạo | Repo BeerPOS / BeerZaloHub — **không** commit |

---

## 15. APPROVAL REQUIRED

> **Dừng tại đây.** Không commit, không push, không SSH thay đổi hệ thống, không deploy, không restart, không bật tính năng, không gửi Zalo, không tự chuyển sang CP7.

### 15.1 Cần phê duyệt để đóng B-1

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-1 | Nhánh đích cho Catalog/Mapping API | (a) commit lên `feature/phase-e-zalo-personal-connector-spike` · (b) tạo nhánh mới `feature/phase3-catalog-mapping` từ `30d0fb2` · (c) khác |
| AP-2 | Có tách `apps/zalo-connector/` (Phase E) ra khỏi commit Phase 3 không? | (a) Có — khuyến nghị · (b) Không |
| AP-3 | Ai review 13 file `??` + 8 file `M`? | (a) người dùng · (b) giao subagent review · (c) khác |

### 15.2 Cần phê duyệt để đóng B-2

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-4 | Ai sinh & cấu hình 3 secret? | (a) người dùng trên host · (b) tôi đề xuất lệnh, người dùng chạy · (c) khác |
| AP-5 | Secret lưu ở đâu ở phía BeerPOS? | (a) `settings` trong DB · (b) env của PM2 · (c) cả hai |

### 15.3 Cần phê duyệt để đóng B-3

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-6 | Có bắt buộc `expectedCustomerId` guard trong release mới không? | (a) Có — bắt buộc (khuyến nghị, C2.9) · (b) Không — để sau |

### 15.4 Cần phê duyệt về H.3

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-7 | `debt.balance_changed` enabled=1 | (a) **Giữ nguyên** — khuyến nghị, có chủ ý · (b) Tắt → cần thay đổi hành vi thông báo legacy |

### 15.5 Cần phê duyệt về H.4

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-8 | Áp dụng quy trình chuẩn mục 9.3 | (a) Áp dụng ngay cho staging · (b) Chỉ ghi vào runbook · (c) Khác |
| AP-9 | H4-1/H4-2 (ghi schema version vào backup) | (a) Có — cả 2 · (b) Chỉ H4-2 (manifest) · (c) Không |
| AP-10 | H4-3 (backup từ chối khi schema lệch) | (a) Có — khuyến nghị · (b) Không |

### 15.6 Cần phê duyệt về CP7

| # | Hạng mục | Quyết định cần chọn |
|---|---|---|
| AP-11 | Có cho phép deploy release mới lên staging trong CP7? | (a) Có — sau khi đóng B-1/B-2/B-3 · (b) Chưa — tách thành CP7.1 |
| AP-12 | Quyết định C2.5 (`isolation.js` cho provider `connector`) | (a) Chưa — giữ registry chỉ `mock` (khuyến nghị cho CP7) · (b) Mở rộng trong CP7 |

---

## 16. ACCEPTANCE CRITERIA — CP6

| # | Tiêu chí | Kết quả | Bằng chứng |
|---|---|---|---|
| **CP6-01** | Xác định được phạm vi CP6 từ tài liệu hiện có | ✅ **PASS (kèm ghi nhận khoảng trống)** | Mục 2.1 — `TARGET_ARCHITECTURE.md` §8 + `BEERPOS_BEERZALOHUB_AUDIT.md` §13; CP6 theo nghĩa roadmap ≠ CP6 readiness; ghi nhận documentation gap |
| **CP6-02** | Phân biệt chính xác BeerPOS và BeerZaloHub | ✅ **PASS** | Mục 3 (inventory 2 repo), mục 4 (BeerPOS API), mục 5 (BeerZaloHub API) |
| **CP6-03** | Xác minh API Catalog phía BeerPOS | ✅ **PASS** | Mục 4 — `BeerZaloHubCatalogClient.js` (`CATALOG_PATH='/api/v1/zalo'`), 5 endpoint; test `catalogClient.test.js` PASS |
| **CP6-04** | Xác minh API Catalog phía BeerZaloHub | ✅ **PASS (code có, release không)** | Mục 5.2 — `src/routes/zalo-catalog.js`, mount `server.js:91`; mục 7.1 — release **404** |
| **CP6-05** | Xác minh Mapping API hai phía | ✅ **PASS** | Mục 6.2 — BeerPOS `MAPPINGS_PATH='/api/v1/mappings'` ↔ `mapping-write.js`; release `routes.js:368,497`; guard C2.9 mục 10.9 |
| **CP6-06** | Đối chiếu contract request/response | ✅ **PASS** | Mục 6.1–6.5 — **không** có sai lệch |
| **CP6-07** | Đánh giá H.1 | ✅ **PASS** | Mục 7 — CONFIRMED, root cause = code chưa commit; mục 7.3 danh sách I-1…I-8 |
| **CP6-08** | Đánh giá H.3 | ✅ **PASS** | Mục 8 — RESOLVED, có chủ ý; `notification_policies` read-only; worker/provider/sync đều OFF |
| **CP6-09** | Đánh giá H.4 | ✅ **PASS** | Mục 9 — CONFIRMED; nguyên nhân: migration lúc boot, backup là job riêng; mục 9.3 quy trình 8 bước |
| **CP6-10** | Kiểm tra RBAC và authentication | ✅ **PASS** | Mục 10.1 (ma trận 7 endpoint), 10.2 (4 scope) |
| **CP6-11** | Kiểm tra secret separation | ✅ **PASS** | Mục 10.3 — 3 secret tách biệt, enforce ở `config.js`, fail-closed, không fallback, không log |
| **CP6-12** | Test chỉ chạy trên môi trường cô lập | ✅ **PASS** | Mục 11.1–11.3 — `DATABASE_PATH` → `%TEMP%`; SHA-256 dev DB **không đổi** |
| **CP6-13** | Không có real Zalo send | ✅ **PASS** | Mục 12.4 — provider chỉ `mock`, `zalo_accounts` = 0 |
| **CP6-14** | Worker vẫn OFF | ✅ **PASS** | `.env.staging` `NOTIFICATION_WORKER_ENABLED=false` + PM2 env block |
| **CP6-15** | Provider vẫn MOCK | ✅ **PASS** | `.env.staging` `PROVIDER_MODE=mock`; registry chỉ `registerProvider('mock', ...)` |
| **CP6-16** | Scheduled Sync vẫn OFF | ✅ **PASS** | `ZALO_GROUP_SYNC_ENABLED` không có trong env; `grep` release = 0 |
| **CP6-17** | Không có thay đổi Production | ✅ **PASS** | `beer-pos` PID `1319014` ↺372, `beerpos-zalo-gateway` PID `1319120` ↺28 — **không đổi** |
| **CP6-18** | Không push hoặc deploy | ✅ **PASS** | BeerPOS working tree sạch; không `git push`; không deploy; không restart |
| **CP6-19** | Báo cáo có đầy đủ bằng chứng | ✅ **PASS** | Mỗi kết luận có file path + dòng / endpoint / test name / commit hash / output |
| **CP6-20** | Có đề xuất checkpoint tiếp theo và danh sách phê duyệt | ✅ **PASS** | Mục 14 (CP7 + A-1…A-9), mục 15 (AP-1…AP-12) |

---

## 17. STOP CONDITION

**Đã dừng tại đây. Không thực hiện hành động nào nào sau đây:**

- ❌ Không commit (BeerPOS sạch; BeerZaloHub giữ nguyên working tree)
- ❌ Không push
- ❌ Không SSH thay đổi hệ thống (chỉ đọc)
- ❌ Không deploy
- ❌ Không restart PM2
- ❌ Không chạy migration trên server
- ❌ Không thay đổi DB staging/production
- ❌ Không tạo backup mới
- ❌ Không restore database
- ❌ Không bật Worker
- ❌ Không bật Provider thật
- ❌ Không bật Scheduled Sync
- ❌ Không gửi Zalo thật
- ❌ Không thay đổi secret trên server
- ❌ Không xóa/reset dữ liệu
- ❌ Không tự chuyển sang CP7

---

**Trạng thái:** ⚠️ **CONDITIONAL PASS — READY FOR CHECKPOINT 7 SAU KHI ĐÓNG B-1, B-2, B-3**
**Người lập:** Principal Software Architect / Senior Backend Engineer / DevOps / Security
**Ngày:** 2026-12-04
