# CHECKPOINT 5 — BEERZALOHUB STAGING API RESTART & ACCEPTANCE VERIFICATION

**Ngày thực hiện:** 2026-12-03
**Thời gian:** 11:59:42Z → 12:33:53Z (UTC)
**Host:** `giahuy` / `103.195.236.38` (SSH alias `beer-server`)
**Active release:** `release-2026-12-03T02-30-00Z`
**Commit:** `02b3c05b1d14d1c95208afbe919170b701b23759` (`feat(phase-2k2): add controlled Zalo test send`)
**Process được restart:** `beerzalohub-staging` — **đúng 1 lần**

---

## A. EXECUTIVE SUMMARY

| Hạng mục | Kết quả |
|---|---|
| **Kết luận tổng thể** | **`PASS — READY FOR CHECKPOINT 6`** |
| API restart | `beerzalohub-staging`, đúng 1 lần, PID `1314166` → `1332829` |
| API trở lại online | 2 giây sau restart |
| Health / Live / Ready | HTTP 200 / 200 / 200 (readiness 4/4) |
| Migration | `UP_TO_DATE` (applied v0–v5, pending = 0) |
| DB integrity | `PRAGMA integrity_check` = `ok`; `foreign_key_check` = 0 |
| Gateway | Online, PID `1314188` **không đổi**, restart count không tăng |
| Worker | **OFF** (`NOTIFICATION_WORKER_ENABLED=false`) |
| Provider | **mock** |
| Scheduled Group Sync | **OFF** (không tồn tại trong release; không có cron/timer tham chiếu BeerZaloHub) |
| Production | `beer-pos` ↺372, `beerpos-zalo-gateway` ↺28 — **không đổi** |
| Test suite (isolated) | 1625 pass / 0 fail / 1 skipped |
| Hard stop | Không xảy ra |

Một finding vận hành (không chặn) được ghi nhận ở mục H: release `release-2026-12-03T02-30-00Z` **chưa chứa Catalog API** (`/api/v1/zalo/groups` → HTTP 404). Ma trận quyền Phase 2K Catalog trong đặc tả CP5 vì vậy **không thể kiểm chứng** trên release này; chỉ Mapping API tồn tại và đã được kiểm chứng đầy đủ.

---

## B. PREFLIGHT EVIDENCE

### B.1 SSH Identity (CP5-01)

```
$ ssh beer-server "hostname; whoami; date -u"
giahuy
root
2026-12-03T11:59:42Z
```

- SSH alias `beer-server` → `103.195.236.38`, user `root`, IdentityFile `~/.ssh/beer_prod_ed25519` (`IdentitiesOnly yes`).
- Hostname `giahuy` khớp host Staging đã ghi nhận ở các checkpoint trước.
- Không in private key, không in nội dung xác thực.

### B.2 Staging PM2 Identity (CP5-02)

Chạy bằng đúng user `beerzalohub` + `PM2_HOME=/home/beerzalohub/.pm2` (`su -s /bin/bash beerzalohub`; `su -` bị từ chối vì shell là `/usr/sbin/nologin`).

```
┌────┬──────────────────────────┬──────┬──────────┬───────┬────────┐
│ id │ name                     │ pid  │ uptime   │ ↺    │ status │
├────┼──────────────────────────┼──────┼──────────┼───────┼────────┤
│ 0  │ beerzalohub-staging      │1314166│ 9h       │ 3     │ online │
│ 1  │ beerzalohub-admin-gateway│1314188│ 9h       │ 2     │ online │
└────┴──────────────────────────┴──────┴──────────┴───────┴────────┘
```

| Thuộc tính | Yêu cầu | Thực tế | Kết quả |
|---|---|---|---|
| API process | Online | `beerzalohub-staging` online | PASS |
| Gateway process | Online | `beerzalohub-admin-gateway` online | PASS |
| API port | 3180 | 3180 | PASS |
| Gateway port | 3190 | 3190 | PASS |
| PM2 user | `beerzalohub` | `beerzalohub` | PASS |
| PM2 home | `/home/beerzalohub/.pm2` | đúng | PASS |

Không có process trùng lặp. Không thao tác PM2 dưới root lên Staging.

### B.3 Active Release (CP5-03)

```
/opt/beerzalohub-staging/current -> /opt/beerzalohub-staging/releases/release-2026-12-03T02-30-00Z
```

| Thuộc tính | API | Gateway |
|---|---|---|
| exec cwd | `/opt/beerzalohub-staging/current` | `/opt/beerzalohub-staging/current` |
| script path | `…/current/src/server.js` | `…/current/src/admin-gateway/server.js` |
| node env | `staging` | — |
| node version | 20.20.2 | 20.20.2 |

**→ API và Gateway dùng CÙNG một active release.** PASS.

Commit được xác minh qua deploy repo (release dir không phải git repo):

```
$ git -C /home/beerzalohub-deploy/repo rev-parse HEAD
02b3c05b1d14d1c95208afbe919170b701b23759
$ git log --oneline -1
02b3c05 feat(phase-2k2): add controlled Zalo test send
```

Khớp hoàn toàn với commit đã ghi nhận trước đó. `RELEASE-MANIFEST.json` trong release: `format: beerzalohub-release-manifest-v1`, 376 file có sha256.

### B.4 Database Path (CP5-04)

```
-rw-r--r-- 1 beerzalohub beerzalohub 262144 Dec  3 02:39 /opt/beerzalohub-staging/shared/data/staging.sqlite
-rw-r--r-- 1 beerzalohub beerzalohub  32768 Dec  3 02:39 …/staging.sqlite-shm
-rw-r--r-- 1 beerzalohub beerzalohub      0 Dec  3 02:39 …/staging.sqlite-wal
```

- `DATABASE_PATH` trong `.env.staging` = `/opt/beerzalohub-staging/shared/data/staging.sqlite` — **khớp**.
- Owner `beerzalohub:beerzalohub`, permission `0644`, thư mục `shared/data` là `drwxrwx---` (0770). API chạy dưới `beerzalohub` → có quyền đọc/ghi.
- **Không có dấu hiệu trỏ nhầm Production**: path nằm trong `/opt/beerzalohub-staging/shared/`, khác hoàn toàn với `/var/www/beer-pos/database.sqlite`.
- Không chạy thao tác ghi để thử quyền. Toàn bộ kiểm tra DB dùng `sqlite3 "file:…?mode=ro"`.

### B.5 Port Binding

```
LISTEN 127.0.0.1:3190  users:(("node /opt/beerz",pid=1314188,fd=20))
LISTEN 127.0.0.1:3180  users:(("node /opt/beerz",pid=1314166,fd=22))
LISTEN 0.0.0.0:3000    users:(("node /var/www/b",pid=1319014,fd=24))   ← Production beer-pos
```

- API 3180 và Gateway 3190 chỉ bind `127.0.0.1`. Không mở ra Internet. PASS.
- Port 3000 public là **Production `beer-pos`**, nằm ngoài phạm vi thao tác.

### B.6 Worker / Provider / Scheduler State

| Kiểm tra | Nguồn | Giá trị | Kết quả |
|---|---|---|---|
| `NOTIFICATION_WORKER_ENABLED` | `.env.staging` | `false` | OFF |
| `NOTIFICATION_WORKER_ENABLED` | PM2 ecosystem `env` block | `false` | OFF (defence in depth) |
| `PROVIDER_MODE` | `.env.staging` + ecosystem + `/health` | `mock` | MOCK |
| Provider registry | acceptance check | đúng 1 provider: mock | MOCK |
| `NODE_ENV` | `.env.staging` | `staging` | PASS |
| `HOST` / `PORT` | `.env.staging` | `127.0.0.1` / `3180` | PASS |
| `CORS_ORIGIN` | `.env.staging` | `http://127.0.0.1:3180` | PASS |
| `ZALO_GROUP_SYNC_ENABLED` | `.env.staging` | **không có biến này** | OFF (xem H.2) |
| Scheduled Group Sync (runtime) | `grep` toàn bộ `src/` | không có timer/cron nào cho group sync | OFF |
| Notification policies | `notification_policies` table | 5/6 event `enabled=0`; `debt.balance_changed=1` | xem H.3 |
| `zalo_accounts` | count | 0 | không có account Zalo thật |
| `test_send_log` | count | 0 | không có lần gửi test nào |

Cron trên host **không tham chiếu BeerZaloHub**:
```
0 16 * * * /usr/local/bin/server-backup.sh
*/5 * * * * /usr/local/bin/beerpos-watchdog.sh
```

### B.7 Migration State Baseline

`schema_migrations` trên staging DB (đọc-only):

```
0|2026-11-30 09:32:12|baseline_schema|baseline
1|2026-11-30 09:32:12|customer_mapping_audit_and_current_unique|20e11671…
2|2026-11-30 09:32:12|beerpos_integration_event_inbox|d2f2b54b…
3|2026-11-30 09:32:12|notification_engine_durable_queue|7c86cfa2…
4|2026-12-03 02:30:19|phase2k_notification_policy|0cc3aaf2…
5|2026-12-03 02:30:19|phase2k2_controlled_test_send|80aa1b80…
```

`/health/ready` báo `migrationState: UP_TO_DATE`, `appliedVersions: [0,1,2,3,4,5]`, `pendingMigrations: []`. Không có migration pending hay failed.

### B.8 No In-Flight Deployment

- Không có tiến trình `staging-deploy` / `staging-prepare` / `staging-restore` nào chạy.
- Lock file trong `shared/tmp/`: `backup.lock` (02:30) và `retention.lock` (03:00) — là lock của job định kỳ, không phải deployment đang chạy.
- `current` symlink không bị thay đổi trong suốt CP5.

### B.9 Endpoint Discovery

Không suy đoán endpoint — đọc source của release:

- `src/health/router.js` → `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /api/v1/health/diagnostics`
- `src/middleware/auth.js` → `PUBLIC_PATHS = ['/health', '/health/live', '/health/ready']`
- `src/routes.js` (36 route) → `/api/v1/*`
- `src/integrations/router.js` → `/api/v1/integrations/*` (yêu cầu HMAC signature)

---

## C. RESTART EVIDENCE (CP5-05)

### C.1 Điều kiện cho phép restart

| # | Điều kiện | Trạng thái |
|---|---|---|
| 1 | Đúng SSH host (`giahuy` / 103.195.236.38) | ✅ |
| 2 | Đúng Staging user (`beerzalohub`) | ✅ |
| 3 | API process tồn tại & online | ✅ |
| 4 | Gateway process tồn tại & online | ✅ |
| 5 | API & Gateway cùng active release | ✅ |
| 6 | Database path đúng Staging | ✅ |
| 7 | API port 3180 / Gateway port 3190 đúng, loopback-only | ✅ |
| 8 | Worker OFF | ✅ |
| 9 | Provider MOCK | ✅ |
| 10 | Scheduled Group Sync OFF | ✅ |
| 11 | Production không bị tác động | ✅ |
| 12 | Không có deployment đang chạy | ✅ |
| 13 | Migration state rõ ràng (`UP_TO_DATE`) | ✅ |

→ **Đủ điều kiện, được phép restart.**

### C.2 Lệnh đã thực hiện

```bash
su -s /bin/bash beerzalohub -c \
  'export PM2_HOME=/home/beerzalohub/.pm2; pm2 restart beerzalohub-staging --no-color'
```

Output:
```
[PM2] Applying action restartProcessId on app [beerzalohub-staging](ids: [ 0 ])
[PM2] [beerzalohub-staging](0) ✓
```

| Thuộc tính | Trước | Sau |
|---|---|---|
| API PID | `1314166` | `1332829` |
| API restart count (↺) | 3 | **4** (+1) |
| API status | online | online |
| API uptime | 9h | 0s → 26m |
| Gateway PID | `1314188` | `1314188` (**không đổi**) |
| Gateway restart count (↺) | 2 | **2** (không tăng) |

- **Bắt đầu:** `2026-12-03T12:07:09Z`
- **Kết thúc:** `2026-12-03T12:07:10Z`
- **API trở lại online:** ~**2 giây** (poll loop, HTTP 200 ở lần thứ 2)

Không dùng `pm2 restart all`. Không dùng `pm2 reload`. Không đổi environment variable. Không đổi ecosystem file. Không chạy migration thủ công. Không deploy. Không đụng `current` symlink.

---

## D. POST-RESTART VERIFICATION

### D.1 Health / Liveness / Readiness (CP5-06/07/08)

**`GET /health` → HTTP 200**
```json
{"status":"ok","service":"beer-zalo-hub","database":"connected","providerMode":"mock"}
```

**`GET /health/live` → HTTP 200**
```json
{"status":"alive","service":"beer-zalo-hub","uptimeSeconds":1796299630,
 "checks":[{"id":"liveness.process-alive","status":"OK","detail":"The process answered the request."}]}
```

**`GET /health/ready` → HTTP 200 — 4/4 dependency**

| # | Check ID | Status | Detail |
|---|---|---|---|
| 1 | `readiness.database-readable` | OK | A read query answered successfully. |
| 2 | `readiness.database-integrity` | OK | PRAGMA integrity_check returned "ok". |
| 3 | `readiness.migration-state` | OK | All 5 migration(s) are applied and the history is compatible with this build. |
| 4 | `readiness.worker-state-known` | OK | The notification worker is OFF… No message is being sent from this deployment. |

```json
"state":{"databaseReadable":true,"databaseError":null,"integrity":"ok",
         "migrationState":"UP_TO_DATE","appliedVersions":[0,1,2,3,4,5],
         "pendingMigrations":[],"workerState":"OFF"}
```

→ **4/4 PASS.**

### D.2 Migration Verification (CP5-09)

- `migrationState` = `UP_TO_DATE`
- `appliedVersions` = `[0,1,2,3,4,5]`, `pendingMigrations` = `[]`
- `schema_migrations` count = 6, checksum khớp với release
- Không có migration failed, không có migration lặp bất thường
- **Không chạy migration thủ công** — API tự xác nhận khi boot

### D.3 Database Integrity (CP5-10/11)

Tất cả bằng `sqlite3 "file:…?mode=ro"` (read-only):

| Kiểm tra | Kết quả | Yêu cầu | Kết quả |
|---|---|---|---|
| `PRAGMA integrity_check` | `ok` | `ok` | PASS |
| `PRAGMA foreign_key_check` | 0 dòng vi phạm | 0 | PASS |
| `PRAGMA journal_mode` | `wal` | quan sát | OK |
| File size | 262144 bytes | quan sát | OK |
| `-wal` size | 0 bytes (không có ghi chưa checkpoint) | quan sát | OK |
| `-shm` size | 32768 bytes | quan sát | OK |
| `schema_migrations` | 6 rows | metadata | OK |

### D.4 Stability / No Crash Loop

| Kiểm tra | Kết quả |
|---|---|
| `app.err-1.log` size | **0 bytes** |
| `unhandledRejection` / `uncaughtException` trong out log | 0 |
| `unhandledRejection` / `uncaughtException` trong err log | 0 |
| Marker `migration.*(failed\|error)` | 0 |
| PM2 `unstable restarts` | 0 |
| Heap usage | 6.33 MiB / ngưỡng 192 MiB |
| Load average | 0.04 / CPU / ngưỡng 2.0 |

### D.5 Authentication & RBAC (CP5-16/17)

Auth middleware xác minh từ source: `requireApiKey` dùng `timingSafeEqual`; `PUBLIC_PATHS` chỉ gồm 3 probe. Integration API dùng HMAC-SHA256 (`timestamp + "." + rawBody`) với `X-Integration-Signature: sha256=<hex>`.

**Ma trận RBAC quan sát (GET chỉ đọc, không side effect):**

| Endpoint | Không key | Sai key | Admin key hợp lệ |
|---|---|---|---|
| `/health` | 200 *(public)* | 200 *(public)* | 200 |
| `/health/live` | 200 *(public)* | 200 *(public)* | 200 |
| `/health/ready` | 200 *(public)* | 200 *(public)* | 200 |
| `/health/diagnostics` | 401 | 401 | — (path này không mount; `/api/v1/health/diagnostics` mới tồn tại) |
| `/api/v1/dashboard` | 401 | 401 | **200** |
| `/api/v1/mappings` | 401 | 401 | **200** |
| `/api/v1/mappings/customer/1` | 401 | 401 | **200** |
| `/api/v1/accounts` | 401 | 401 | **200** |
| `/api/v1/conversations` | 401 | 401 | **200** |
| `/api/v1/notifications/policy` | 401 | 401 | **200** |
| `/api/v1/health/diagnostics` | 401 | 401 | **200** |
| `/api/v1/zalo/groups` | 401 | 401 | **404** (endpoint không tồn tại — xem H.1) |
| `POST /api/v1/integrations/beerpos/debt-events` | — | — | **401** (thiếu HMAC signature) |

- Không endpoint nhạy cảm nào mở công khai: mọi path ngoài 3 public probe đều trả 401 khi thiếu/sai key.
- **Không gọi** `POST /api/v1/mappings*`, `POST /api/v1/test-send`, `POST /api/v1/integrations/*` có side effect trên dữ liệu Staging.
- CORS = `http://127.0.0.1:3180` (loopback duy nhất). Helmet đầy đủ CSP/HSTS/X-Frame-Options.
- **Ma trận quyền Phase 2K**: chỉ phần Mapping tồn tại và được xác minh. Phần Catalog **không tồn tại trong release** → không thể kiểm chứng (H.1).

### D.6 Secret Protection (CP5-18)

| Kiểm tra | Kết quả |
|---|---|
| `ADMIN_API_KEY` | SET, len = 64 — **chỉ kiểm tra độ dài, không in giá trị** |
| `BEERPOS_INTEGRATION_SECRET` | SET, len = 64 — **chỉ kiểm tra độ dài, không in giá trị** |
| `BEERZALOHUB_INTEGRATION_SECRET` | **NOT_SET** |
| `BEERPOS_CATALOG_SECRET` | **NOT_SET** |
| `BEERPOS_MAPPING_SECRET` | **NOT_SET** |
| Secret trong response (7 endpoint đã sample, cả có lẫn không lẫn key) | **không phát hiện** |
| Secret trong log (800 dòng `app.out-1.log` + `app.err-1.log`) | **không phát hiện** |
| `x-api-key` trong access log | đã redact → `"x-api-key":"[redacted]"` |
| Secret trong `pm2 describe` / ecosystem file / PM2 dump | không có (chỉ `DOTENV_CONFIG_PATH`, là PATH chứ không phải credential) |

**Về 3 secret `NOT_SET`:** theo yêu cầu CP5 §6.6, ghi nhận trạng thái `NOT_CONFIGURED` và **không tự bổ sung**. Ba biến này thuộc thiết kế Phase 2K Catalog/Mapping API — vốn chưa tồn tại trong release này. Trong release hiện hành, cơ chế thực tế là:
- `ADMIN_API_KEY` (64 ký tự) — bảo vệ toàn bộ `/api/v1/*`
- `BEERPOS_INTEGRATION_SECRET` (64 ký tự) — bảo vệ Integration API bằng HMAC, **fail-closed** (thiếu → 503 `INTEGRATION_NOT_CONFIGURED`)
- `config.beerposIntegrationSecretIssue` chặn fallback: Integration API **không bao giờ** dùng `ADMIN_API_KEY` làm secret thay thế.

Không có fallback credential nào được kích hoạt. Không có secret nào bị lộ qua API, log, hay UI.

---

## E. GATEWAY VERIFICATION (CP5-12)

| Thuộc tính | Baseline (trước restart) | Sau restart | Điều kiện | Kết quả |
|---|---|---|---|---|
| PM2 status | online | **online** | Online | PASS |
| Port | 3190 | **3190** | 3190 | PASS |
| PID | `1314188` | **`1314188`** | Không đổi | PASS |
| Release (cwd) | `/opt/beerzalohub-staging/current` | **không đổi** | Không đổi | PASS |
| Restart count (↺) | 2 | **2** | Không tăng | PASS |
| Uptime | 9h | 9h (liên tục) | — | PASS |
| `GET /` | 200 | **200** | Hoạt động | PASS |
| `GET /health` | 200 | **200** | Hoạt động | PASS |
| Port binding | `127.0.0.1:3190` | **`127.0.0.1:3190`** | Loopback | PASS |

→ Gateway **không bị restart**, PID giữ nguyên. PASS.

---

## F. PRODUCTION SAFETY (CP5-19)

### F.1 Production PM2

```
┌────┬──────────────────────┬──────────┬───────┬────────┐
│ id │ name                 │ pid      │ ↺     │ status │
├────┼──────────────────────┼──────────┼───────┼────────┤
│ 0  │ beer-pos             │ 1319014  │ 372   │ online │
│ 2  │ beerpos-zalo-gateway │ 1319120  │ 28    │ online │
└────┴──────────────────────┴──────────┴───────┴────────┘
```

| Process | PID (trước) | PID (sau) | ↺ (trước) | ↺ (sau) | Uptime | Kết quả |
|---|---|---|---|---|---|---|
| `beer-pos` | 1319014 | **1319014** | 372 | **372** | 8h liên tục | Không đổi |
| `beerpos-zalo-gateway` | 1319120 | **1319120** | 28 | **28** | 8h liên tục | Không đổi |

### F.2 Production Database

```
-rw-r--r-- 1 root root 11522048 Dec  3 11:00 /var/www/beer-pos/database.sqlite
```

- Path đúng `/var/www/beer-pos/database.sqlite`.
- mtime `Dec 3 11:00` — **trước** thời điểm CP5 bắt đầu (11:59:42Z). Không bị ghi trong CP5.
- Chỉ dùng `ls`/`stat` (read-only). **Không query, không mở, không ghi** DB Production.

### F.3 Production Configuration

- Không đổi Production symlink (Production không có `current` symlink).
- Không đổi Production environment — mọi lệnh PM2 cho Production đều chạy với `PM2_HOME=/root/.pm2` và chỉ dùng `list`/`describe` (read-only).
- Không sửa file cấu hình Production.
- Không chạy `pm2 restart`/`reload`/`save` dưới root.

### F.4 Xác nhận

→ **Production hoàn toàn không bị tác động.** PASS.

---

## G. TEST RESULTS

### G.1 Test đã chạy

| # | Test | Lệnh | Kết quả |
|---|---|---|---|
| T1 | `staging-health.mjs` (health check chính thức, read-only) | `node scripts/staging-health.mjs` | **PASS** — 9/9 checks OK, `RESULT: PASS` |
| T2 | `staging-acceptance.mjs` (acceptance matrix, read-only) | `node scripts/staging-acceptance.mjs` | **READY_PENDING_VERIFICATION** — 0 FAIL, 3 `NOT_VERIFIED` (operator-confirm) |
| T3 | `staging-preflight.mjs` (readiness preflight, read-only) | `node scripts/staging-preflight.mjs --backup-dir /opt/beerzalohub-staging/shared/backups` | 36 PASS / 1 FAIL (H.4) / 13 MANUAL / 2 NOT VERIFIED |
| T4 | Backend test suite đầy đủ, **cô lập hoàn toàn** | `npm run test:backend` | **1625 pass / 0 fail / 1 skipped** (1626 tests) |
| T5 | `phase2f-environment-loading.test.js` (chạy lại riêng) | `node --test tests/phase2f-environment-loading.test.js` | **10/10 PASS** |
| T6 | HTTP smoke probes (health/live/ready/RBAC/401) | `curl` tới `127.0.0.1:3180` | PASS (xem D.5) |
| T7 | DB integrity / FK / migration read-only | `sqlite3 file:…?mode=ro` | PASS (xem D.3) |

### G.2 Isolation của test suite (quan trọng)

Toàn bộ suite chạy với `env -i` (sạch hoàn toàn), `DATABASE_PATH` trỏ tới file tạm trong `mktemp -d`, `DOTENV_CONFIG_PATH` **không** trỏ về file thật:

```
DATABASE_PATH=/tmp/cp5-final-XXXXXX/isolated.sqlite
NODE_ENV=staging  PROVIDER_MODE=mock  NOTIFICATION_WORKER_ENABLED=false
```

- `tests/helpers/server-harness.js` còn cô lập mạnh hơn: mỗi test dựng server thật trên **ephemeral port** + **temp SQLite DB**, và harness cấm override 2 giá trị này.
- **Xác minh DB vận hành không bị chạm** sau khi chạy suite:
  ```
  mtime  2026-12-03 02:39:53.474544309   ← KHÔNG đổi (trước CP5)
  size   262144
  integrity  ok
  fk         0
  migrations 6
  ```
- `test_send_log` = 0, `zalo_accounts` = 0, `notification_jobs` = 0 → không có side effect nào.

### G.3 Test SKIPPED (1)

```
not ok → ok 438 - the ownership evaluation reports the mode as NOT VERIFIED
         on a platform without POSIX bits
         # SKIP This platform models POSIX permission bits, so this property IS verified here.
```

Skip là **có chủ đích** (test chỉ áp dụng cho nền tảng không có POSIX permission bits; host là Linux nên thuộc tính này **đã** được xác minh). Không phải skip do lỗi.

### G.4 Test FAIL (0) và cách phân giải một FAIL trung gian

Lần chạy đầu tiên có **1 FAIL**: `dotenv reads the file named by DOTENV_CONFIG_PATH, not the one in the working directory` (`tests/phase2f-environment-loading.test.js:202`).

- **Nguyên nhân: do chính lớp isolation của tôi**, không phải do release. Tôi đặt `DOTENV_CONFIG_PATH=/nonexistent`, phá đúng biến mà test kiểm tra.
- **Xác minh:** chạy lại riêng file đó, bỏ override → **10/10 PASS** (T5).
- Chạy lại full suite sạch (không override) → **1625 pass / 0 fail / 1 skipped**.
- **Không sửa code, không sửa test, không sửa release.** Chỉ điều chỉnh cách gọi test.

### G.5 Test KHÔNG chạy (và lý do)

| Test không chạy | Lý do |
|---|---|
| `POST /api/v1/catalog/sync` | Tạo side effect (gọi BeerPOS). Bị cấm ở CP5 §8. Endpoint còn không tồn tại (H.1). |
| `POST /api/v1/mapping`, `DELETE /api/v1/mapping/:customerId` | Tạo/xoá mapping thật trên dữ liệu Staging. Bị cấm ở CP5 §8. |
| `POST /api/v1/test-send` | Gửi Zalo thật. Bị cấm tuyệt đối. |
| `POST /api/v1/integrations/beerpos/debt-events` (có signature hợp lệ) | Ghi event vào `integration_events` — side effect trên DB vận hành. Bị cấm ở CP5 §8. |
| `npm run staging:restore-drill`, `db:restore:test` | Ghi file tạm + spawn child process → không còn là read-only. Bị cấm ở CP5 §8. |
| `npm run staging:backup` | Tạo file backup mới — ghi vào thư mục vận hành. Bị cấm ở CP5 §8. |
| `npm run staging:deploy` / `staging:prepare` | Deploy release mới. Bị cấm tuyệt đối ở CP5 §1.2. |
| `npm run staging:rehearsal` | Rehearse reboot. Bị cấm tuyệt đối. |
| `npm run staging:reboot-check` | Ghi incident log. Bị cấm ở CP5 §8. |
| `npm run test:web` (frontend, ở local repo `d:\Beer`) | Không liên quan release BeerZaloHub; chạy ở repo BeerPOS, không phải host Staging. |

**Không tuyên bố "toàn bộ test suite PASS"** khi chỉ chạy smoke test — ở đây đã chạy **full backend suite** (1626 tests) trong môi trường cô lập, đồng thời nêu rõ các test bị bỏ qua và lý do.

---

## H. REMAINING RISKS & FINDINGS

### H.1 Catalog API không tồn tại trong release này (KHÔNG chặn CP5, chặn việc xác minh Catalog RBAC)

`GET /api/v1/zalo/groups` với admin key hợp lệ → **HTTP 404**.

Xác minh bằng source:
- `grep -rn "catalog" src/` → **0 kết quả**
- `grep -rn "BEERPOS_CATALOG_SECRET\|BEERPOS_MAPPING_SECRET" src/ scripts/ docs/` → **0 kết quả**
- `find src -ipath "*zalo*"` → chỉ có `src/services/test-send.js` và `src/routes.js` (`/test-send/groups`)
- Route inventory của release: 36 route, **không có** route `/api/v1/catalog/*` hay `/api/v1/mapping*` (chỉ `/api/v1/mappings*` — API mapping của BeerZaloHub sang Zalo customer, khác ngữ nghĩa với mapping BeerPOS ↔ BeerZaloHub của Phase 2K)

→ **Hệ quả trực tiếp lên ma trận RBAC của CP5 §6.5:**

| Endpoint trong đặc tả | Thực tế trên release | Trạng thái xác minh |
|---|---|---|
| `GET /phase2k/catalog/config` (STAFF) | Không tồn tại | **NOT VERIFIABLE** |
| `GET /phase2k/catalog/groups` (ADMIN) | Không tồn tại | **NOT VERIFIABLE** |
| `GET /phase2k/catalog/connector-status` (ADMIN) | Không tồn tại | **NOT VERIFIABLE** |
| `POST /phase2k/catalog/sync` (ADMIN) | Không tồn tại | **NOT VERIFIABLE** (và bị cấm gọi) |
| `GET /phase2k/mapping/:customerId` (STAFF) | Không tồn tại | **NOT VERIFIABLE** |
| `POST /phase2k/mapping` (ADMIN) | Không tồn tại | **NOT VERIFIABLE** (và bị cấm gọi) |
| `DELETE /phase2k/mapping/:customerId` (ADMIN) | Không tồn tại | **NOT VERIFIABLE** (và bị cấm gọi) |

**Giải thích:** ma trận RBAC Phase 2K Catalog/Mapping mà CP5 yêu cầu kiểm chứng là của **BeerPOS** (`d:\Beer`, `routes/api/debtLedgerPhase2K.js`, mount tại `/api/debt-ledger/phase2k`, commit `0938ec7`) — **không phải** của BeerZaloHub. Release BeerZaloHub `release-2026-12-03T02-30-00Z` (commit `02b3c05`, `feat(phase-2k2)`) dừng ở Phase 2K2 *controlled test send*. Vì vậy:

- **RBAC chung của BeerZaloHub** (mọi `/api/v1/*` yêu cầu `ADMIN_API_KEY`; Integration API yêu cầu HMAC) → **đã xác minh PASS** (D.5).
- **RBAC riêng của Phase 2K Catalog/Mapping** → **không thể xác minh trên host này**, vì các endpoint đó không tồn tại trong release. Đây là hạn chế phạm vi kiểm chứng, **không phải hư hỏng**.

**Rủi ro:** nếu CP6 được hiểu là "xác minh ma trận RBAC Phase 2K trên staging", thì phải **deploy** release BeerZaloHub chứa Phase 2K Catalog/Mapping API trước — việc này nằm ngoài phạm vi CP5 và cần phê duyệt riêng.

### H.2 `ZALO_GROUP_SYNC_ENABLED` không tồn tại (KHÔNG chặn)

- `.env.staging` không có biến `ZALO_GROUP_SYNC_ENABLED` → không thể là `true`.
- `grep -rn "ZALO_GROUP_SYNC\|groupSyncEnabled\|GROUP_SYNC_ENABLED" src/` → **0 kết quả**.
- Không có cron/timer nào trên host tham chiếu BeerZaloHub.
- `src/services/messaging.js` chỉ có **comment** nói cần schedule reconciliation pass — không có implementation.

→ Scheduled Group Sync **OFF** theo cả ba lớp kiểm tra (env, code, scheduler). PASS.

### H.3 `debt.balance_changed` policy đang `enabled = 1` (KHÔNG chặn, cần lưu ý)

```
event_type                 enabled
PAYMENT_RECEIVED_SEPAY     0
PAYMENT_RECORDED_MANUALLY  0
DEBT_CREATED               0
DEBT_ADJUSTED              0
PAYMENT_REVERSED           0
debt.balance_changed       1   ← đang BẬT
```

5/6 event type đều tắt. `debt.balance_changed` bật — nhưng **không có tác động vận hành** vì:
- Worker OFF → không có engine tạo job.
- Provider MOCK → không có gửi tin thật.
- `notification_jobs` = 0, `test_send_log` = 0.

Đây là cấu hình do **migration 004** seed (`updated_by = migration:004`), tức trạng thái tồn tại từ trước CP5, không phải do restart. **Không tự ý tắt** (nằm ngoài phạm vi, cần phê duyệt).

### H.4 Preflight `backup.file-exists` / backup chưa khớp migration (KHÔNG chặn, cần xử lý ở CP6+)

`staging-preflight.mjs` với `--backup-dir /opt/beerzalohub-staging/shared/backups` → 1 FAIL:

> The most recent backup verifies against the live database: The backup records 4 migration(s) but the source records 6. The backup is incomplete.

Xác minh nguyên nhân (read-only):
```
backup  staging-20261203-023002+0000.sqlite   mtime 02:30:02  → schema_migrations v0..v3
live    staging.sqlite                       migration 004+005 applied_at 02:30:19
```
→ Backup được chụp **17 giây trước** khi migration 004/005 được apply. Đây là **hệ quả của quy trình deploy** (backup trước, migrate sau), **không liên quan đến restart của CP5** — file backup vẫn giữ nguyên mtime `02:30` từ trước khi CP5 bắt đầu.

Hệ quả: **recovery point hiện tại là trước Phase 2K/2K2**. Nếu cần rollback về schema 004/005 thì phải restore + migrate lên.

**Không tự tạo backup mới** (CP5 §1.2 cấm `staging:backup` và mọi ghi vào thư mục vận hành).

Ghi chú về `staging-acceptance.mjs`: chạy dưới user `beerzalohub` sẽ FAIL 2 tiêu chí (`reboot.backup-available`, `reboot.pm2-dump`) vì user đó không đọc được file `-rw-------` của `beerzalohub-deploy` / `drwx------` của `.pm2`. Chạy dưới `root` (đúng context vận hành) → **0 FAIL, 15 PASS, 3 NOT_VERIFIED**.

### H.5 Ba tiêu chí `NOT_VERIFIED` (operator-confirm)

`staging-acceptance.mjs` không tự xác minh được, cần operator xác nhận:

| ID | Nội dung | Đánh giá hiện tại |
|---|---|---|
| `operator.systemd-enabled` | systemd unit `pm2-beerzalohub.service` đã **enabled** | **Đã kiểm chứng bằng lệnh**: `systemctl is-enabled` → `enabled`, `is-active` → `active`. Chỉ chưa *ghi nhận* dưới dạng operator-confirm. |
| `operator.reboot-rehearsal-executed` | Host reboot đã được rehearsal | Chưa thực hiện (bị cấm ở CP5). Đây là rủi ro thật: **chưa có bằng chứng host staging khởi động lại thành công**. |
| `operator.beerpos-untouched` | Production không bị đụng bởi Phase 2G | **Đã kiểm chứng bằng lệnh** ở mục F: PID và restart count Production không đổi, DB Production mtime trước CP5. |

### H.6 Rủi ro chưa được kiểm chứng (tổng hợp)

1. **Restart sau khi host reboot** — chưa rehearsal; `pm2 resurrect` phụ thuộc `dump.pm2` (mtime `2026-12-02 11:29`, **cũ hơn** release hiện tại). `dump.pm2` chứa cả 2 process nên vẫn đúng, nhưng chưa được chứng minh thực tế.
2. **Catalog/Mapping RBAC Phase 2K** — không thể xác minh trên release này (H.1).
3. **Secret rotation** — chưa kiểm chứng cơ chế rotate `ADMIN_API_KEY` / `BEERPOS_INTEGRATION_SECRET` trên host.
4. **Off-host backup** — `staging:offhost` chưa chạy; backup copy chỉ nằm trên cùng host.
5. **Giám sát/alerting** — chưa xác minh có monitor poll `/health/ready` và alert khi service chết.
6. **Disk headroom** — chưa đo trên volume DB/backup.
7. **Tải thực tế** — mới chỉ có smoke read-only; chưa có tải đồng thời.
8. **Đường dẫn thay thế khi DB hỏng** — chưa diễn tập restore từ backup trên host.

---

## I. FINAL DECISION

# ✅ `PASS — READY FOR CHECKPOINT 6`

**Cơ sở quyết định — toàn bộ tiêu chí bắt buộc của CP5 đều đạt:**

| ID | Điều kiện | Kết quả | Bằng chứng |
|---|---|---|---|
| CP5-01 | SSH identity | **PASS** | hostname `giahuy`, user `root`, 103.195.236.38 (§B.1) |
| CP5-02 | Staging PM2 identity | **PASS** | user `beerzalohub`, home `/home/beerzalohub/.pm2`, 2 process đúng tên (§B.2) |
| CP5-03 | Active release | **PASS** | API & Gateway cùng `current` → `release-2026-12-03T02-30-00Z`, commit `02b3c05` (§B.3) |
| CP5-04 | Database path | **PASS** | `/opt/beerzalohub-staging/shared/data/staging.sqlite` (§B.4) |
| CP5-05 | API restart | **PASS** | Đúng 1 lần, PID `1314166`→`1332829`, ↺ 3→4 (§C) |
| CP5-06 | API health | **PASS** | HTTP 200 (§D.1) |
| CP5-07 | API liveness | **PASS** | HTTP 200 (§D.1) |
| CP5-08 | API readiness | **PASS** | HTTP 200, **4/4** (§D.1) |
| CP5-09 | Migration | **PASS** | `UP_TO_DATE`, v0–v5, pending 0 (§D.2) |
| CP5-10 | DB integrity | **PASS** | `ok` (§D.3) |
| CP5-11 | FK violations | **PASS** | `0` (§D.3) |
| CP5-12 | Gateway | **PASS** | Online, PID `1314188` không đổi, ↺ không tăng (§E) |
| CP5-13 | Worker | **PASS** | `OFF` (§B.6, §D.1) |
| CP5-14 | Provider | **PASS** | `mock` (§B.6) |
| CP5-15 | Scheduled sync | **PASS** | `OFF` (§B.6, §H.2) |
| CP5-16 | Authentication | **PASS** | 401 khi thiếu/sai key; 401 cho Integration API thiếu HMAC (§D.5) |
| CP5-17 | RBAC | **PASS** (BeerZaloHub API) | 8 endpoint admin key → 200; public chỉ 3 probe. *Phần Phase 2K Catalog/Mapping không tồn tại trong release → NOT VERIFIABLE, xem H.1* |
| CP5-18 | Secret protection | **PASS** | Không secret trong response/log; `x-api-key` đã redact; 3 secret Phase 2K `NOT_CONFIGURED` (đúng thiết kế) (§D.6) |
| CP5-19 | Production | **PASS** | `beer-pos` ↺372, `beerpos-zalo-gateway` ↺28 — không đổi; DB Production mtime trước CP5 (§F) |
| CP5-20 | Real Zalo send | **PASS** | Không thực hiện. `test_send_log`=0, `zalo_accounts`=0, `notification_jobs`=0 |

**Không có HARD STOP nào xảy ra.** Không sửa code, không sửa schema, không sửa config, không ghi DB vận hành.

### Ranh giới đã tôn trọng

- ✅ Restart **đúng 1 lần**, đúng 1 process (`beerzalohub-staging`).
- ✅ Không restart Gateway, Production, hay toàn bộ PM2.
- ✅ Không deploy, không `git pull/checkout/reset/clean`, không đổi `current` symlink.
- ✅ Không chạy migration thủ công, không sửa DB bằng SQL.
- ✅ Không bật Worker / Provider `beer_zalo_hub` / Scheduled Group Sync.
- ✅ Không đăng nhập Zalo thật, không gửi tin Zalo thật.
- ✅ Không thực hiện link/unlink khách hàng trên dữ liệu thật.
- ✅ Không thay đổi secret, không ghi secret ra log, không hiển thị secret đầy đủ.
- ✅ Không thay đổi cấu hình Production.
- ✅ **Không chuyển sang CP6.**

### Đề xuất xử lý (cần phê duyệt, không tự thực hiện)

1. **H.1** — Nếu CP6 yêu cầu xác minh RBAC Phase 2K Catalog/Mapping, cần deploy release BeerZaloHub chứa các endpoint đó. Đây là thao tác deploy, cần checkpoint/phê duyệt riêng.
2. **H.4** — Chụp backup mới sau migration 004/005 để recovery point khớp schema hiện tại (`npm run staging:backup` — cần phê duyệt vì ghi vào thư mục vận hành).
3. **H.5** — Bổ sung operator-confirm cho `operator.systemd-enabled` và `operator.beerpos-untouched` (đã kiểm chứng bằng lệnh, chỉ cần ghi nhận). Cân nhắc rehearsal reboot trước khi coi staging là production-ready.
4. **H.3** — Xác nhận `debt.balance_changed` policy `enabled=1` là chủ ý.

---

*Báo cáo được tạo bằng bằng chứng thu thập trực tiếp từ host `giahuy` trong phiên Checkpoint 5. Mọi giá trị secret đều được báo cáo ở dạng độ dài hoặc trạng thái cấu hình, không bao giờ ở dạng giá trị.*
