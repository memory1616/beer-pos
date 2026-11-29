# BEERPOS — REPOSITORY AUDIT

**Branch:** `refactor/repository-cleanup-optimization`
**Base commit:** `217170f` (`fix(admin): vo thu chi tinh tu don ...`)
**Ngày audit:** 2026-11-29
**Phạm vi:** toàn bộ repository (673 file được Git track) — `server.js`, `database.js`, `database/`, `routes/`, `middleware/`, `src/`, `public/`, `views/`, `scripts/`, `tests/`, `deploy/`, `server/`, `beerpos-zalo-gateway/`, `.github/`, `Dockerfile`, `docker-compose.yml`, `ecosystem.config.js`, `package.json`, `package-lock.json`.

---

## 0. Phương pháp thu thập bằng chứng

Không kết luận "dead code" chỉ bằng tìm kiếm văn bản. Các bước đã thực hiện:

| Bước | Công cụ / lệnh | Kết quả |
|---|---|---|
| 1. Bản đồ tham chiếu file | `scripts/audit/reference-scan.js` | Quét tên file trong toàn bộ file text (js/html/md/sh/…) — tìm file có **0 tham chiếu** |
| 2. Export không dùng | `scripts/audit/unused-exports.js` | Quét `module.exports = {…}` + `exports.X =` trong `src/`, `routes/`, `middleware/`; tìm symbol có **0 tham chiếu ngoài file của nó** |
| 3. Route đăng ký | Đọc `server.js` (`app.use(...)`) — 53 route | Đối chiếu từng file trong `routes/` |
| 4. Script được gọi | `package.json` scripts + `.github/workflows/deploy.yml` + `deploy/deploy.sh` + `scripts/ops/README.md` + `scripts/pm2-start*.sh` + cron | Đối chiếu |
| 5. Asset frontend | Quét `views/*.html`, `public/landing.html`, `public/sw.v2.js` (precache list), `public/manifest.json` | Tìm asset không được tham chiếu |
| 6. CSS trùng | `scripts/audit/css-dupes.js` | Cùng selector + cùng body |
| 7. SQL | `scripts/audit/explain-plans.js`, `scripts/audit/dup-indexes.js`, `scripts/audit/bench-queries.js` | `EXPLAIN QUERY PLAN` + index trùng cột + benchmark |
| 8. Dependency | Grep `require`/`import` theo tên package trong toàn repo (trừ lockfile) | Đối chiếu `package.json` |

> **Lưu ý về giới hạn:** các script trong `scripts/audit/` là công cụ **thu thập bằng chứng**, không phải công cụ quyết định xóa. Không file nào bị xóa chỉ vì script báo "0 tham chiếu" — mỗi file đều được đọc tay hoặc kiểm tra bổ sung.

### Baseline test (trước khi sửa)

```
Test Suites: 1 failed, 81 passed, 82 total
Tests:       1663 passed, 1663 total
```

Suite fail: `tests/keg-sync-repro.test.js` — chạy **riêng lẻ thì PASS** (6/6). Đây là lỗi **isolation có sẵn** (test dùng DB thật `database.sqlite` chứ không phải DB tạm), **không phải do cleanup**. Ghi nhận là baseline, không sửa.

### Baseline lint

```
✖ 84 problems (1 error, 83 warnings)
```

Lỗi: `tests/debt/gatewayIntegration.test.js:63` — `Duplicate key 'status'` (có sẵn từ trước, không liên quan cleanup).

---

## 1. Tổng quan theo nhóm

| Nhóm | Số file track | Ghi chú |
|---|---|---|
| Root (server, config, script) | 37 | |
| `src/` (services, utils, socket, cache, constants) | 61 | |
| `routes/` | 53 | 53/53 đều được `server.js` đăng ký |
| `middleware/` | 5 | |
| `public/` (js, css, asset) | 125 | |
| `views/` | 33 | 33/33 đều được render |
| `database/` + `database.js` | 29 | 27 migration lịch sử |
| `tests/` | 75 | |
| `scripts/` | 112 | |
| `docs/` | 15 | |
| `deploy/` + `server/` | 20 | |
| `beerpos-zalo-gateway/` | 71 | subproject riêng |
| CI/CD + Docker + PM2 | 6 | |

---

## 2. A. SAFE_TO_DELETE — có bằng chứng không sử dụng

### A1. Coverage report bị commit nhầm (25 file)

```
coverage/clover.xml
coverage/coverage-final.json
coverage/lcov.info
coverage/lcov-report/**            (21 file html/css/js/png)
```

**Bằng chứng:**
- `git log -- coverage` → commit `c504984 "chore: cleanup temp files and add deploy scripts"` — commit nhầm kèm file sinh tự động.
- `.gitignore` đã có rule `/coverage/` (dòng "Coverage reports") → file bị track **trước khi** rule ignore được thêm.
- `package.json` `collectCoverageFrom` chỉ sinh report khi chạy `npm test`; không file nào trong repo `require`/`read` file trong `coverage/`.
- `tests/` không có test nào đọc `coverage/`.

→ **Xóa khỏi Git** (giữ rule ignore). Không ảnh hưởng test.

### A2. Commit message tạm bị commit vào repo (3 file)

```
.commit_msg.txt
_commit_msg.txt
commit_msg.txt
```

**Bằng chứng:**
- Nội dung là text commit message (`perf: tối ưu CPU ...`, `feat: auto-attach monthly reward ...`, `feat(driver): mở phiếu thu vỏ ...`).
- `_commit_msg.txt` chỉ được nhắc trong `deploy/deploy_local.ps1:228,232` — ở đó là danh sách **exclude** khi sync (`"_commit_msg.txt"` nằm trong danh sách file KHÔNG deploy), tức là chính nó là file cần loại.
- `.gitignore` đã có `/_*.txt` (root scratch) → `.commit_msg.txt`/`_commit_msg.txt` là file scratch.
- Không script nào đọc chúng.

→ **Xóa.**

### A3. Script debug một lần trong `scripts/debug/` (3 file)

```
scripts/debug/debug2.js
scripts/debug/debug3.js
scripts/debug/debug_regex.js
```

**Bằng chứng:**
- Nội dung: script test regex `tháng\s+(\d{1,2})/(\d{4})` bằng `console.log` — debug thuần, không có side-effect.
- **0 tham chiếu** từ bất kỳ file nào (`reference-scan.js`, grep `debug2|debug3|debug_regex` → 0 hit).
- `.eslintrc.cjs` và `.prettierignore` đã loại `scripts/debug/**` khỏi lint/format.
- Không có `export`/`module.exports` — không thể được import.

→ **Xóa.**

### A4. SQL scratch (1 file)

```
scripts/tmp-preorder.sql
```

**Bằng chứng:** tên chứa `tmp`, chứa truy vấn `SELECT sql FROM sqlite_master` chỉ để in schema (không phải migration — migration phải ở `database/migrations/`). **0 tham chiếu**. Không nằm trong `package.json` scripts, CI/CD, hay cron.

→ **Xóa.**

### A5. Script deploy trùng lặp ở root — đã bị `deploy/deploy.sh` thay thế (4 file)

```
deploy-notify-retry.sh
deploy-notify-safe.sh
deploy-responsive.sh
deploy-sepay-smart.sh
```

**Bằng chứng:**
- Cả 4 đều là script "git pull origin main → backup DB → pm2 restart beer-pos → verify".
- `deploy/deploy.sh` (canonical, được `.github/workflows/deploy.yml` gọi, có lock file + trap + health check) đã làm đúng việc này.
- **0 tham chiếu** từ `package.json`, CI/CD, `deploy/`, `scripts/ops/README.md`, cron, docs.
- Không có `deploy/*.sh` nào trong `sparse-checkout` của workflow → workflow không dùng chúng.

→ **Xóa** (giữ `deploy/deploy.sh`).

### A6. File cấu hình cá nhân / one-off dùng một lần ở root

```
_etc_nginx_sites-available_beerpos.conf     (bản cũ, 193 dòng)
nginx-socketio-config.txt                   (snippet, 22 dòng)
k8s-deployment.yaml
full_restart.py
_fix_sale_time.sh
ssh-check.bat
ssh-check.sh
cloud.bat
start.bat
stop.bat
```

**Bằng chứng từng file:**

| File | Bằng chứng |
|---|---|
| `_etc_nginx_sites-available_beerpos.conf` | Bản cũ (193 dòng) của config nginx; bản canonical hiện hành là `deploy/nginx/beerpos.conf` (381 dòng) — được `deploy/DEPLOY.md:161`, `scripts/nginx-setup.sh:1`, `scripts/ops/patch-nginx-static-cache.py:17`, `scripts/setup-zalo-domain-verification.py:39` tham chiếu. 0 tham chiếu tới file root. |
| `nginx-socketio-config.txt` | Snippet `location /socket.io/` đã **nằm đầy đủ** trong `deploy/nginx/beerpos.conf` (dòng 74-86, 196-…, 342-…) với `Upgrade`/`Connection` header. 0 tham chiếu. |
| `k8s-deployment.yaml` | Repo dùng PM2 + systemd (không dùng Kubernetes). 0 tham chiếu; `Dockerfile`/`docker-compose.yml` dùng pm2-runtime, không dùng k8s. |
| `full_restart.py` | Script SSH `pm2 stop all` → `pm2 start`. Trùng chức năng `scripts/pm2-start.sh` (canonical, có trong `scripts/ops/README.md`). 0 tham chiếu. |
| `_fix_sale_time.sh` | Fix cột `sale_time` cho DB `beer.db` — DB đó **không tồn tại** trong dự án (DB thật là `database.sqlite`); `sale_time` đã được `database/migration.js:73` thêm vào schema. 0 tham chiếu. |
| `ssh-check.bat` / `ssh-check.sh` | Script xem nhanh DB production qua SSH. 0 tham chiếu (chỉ `fix_eol.py` liệt kê tên `ssh-check.sh` để chuẩn hoá line-ending — `fix_eol.py` giữ lại). Tương đương `scripts/ops/` đã có `check-*.js` + `smoke-prod.sh`. |
| `cloud.bat` | Chạy `node server.js` với `PORT=3001` — trùng chức năng `npm start` + `ecosystem.config.js` (`env_dev`). 0 tham chiếu. |
| `start.bat` | Gọi `pm2 start ecosystem.config.js --only beerpos-local` / `--only beerpos-cloud` — **hai app này KHÔNG tồn tại** trong `ecosystem.config.js` (chỉ có `beer-pos`) → script chắc chắn lỗi nếu chạy. 0 tham chiếu. |
| `stop.bat` | `pm2 stop all` + `pm2 delete all` — `scripts/pm2-start.sh` và `scripts/ops/watchdog.sh` đã lo. 0 tham chiếu. |

→ **Xóa** (giữ `scripts/pm2-start.sh`, `scripts/pm2-startup.sh`).

### A7. `package.json` script trỏ tới file không tồn tại (1 script)

```json
"build:vendor": "node scripts/build-vendor.js"
```

**Bằng chứng:** `scripts/build-vendor.js` **không tồn tại** trong repo (`Test-Path` → `False`) và không có trong `git ls-files`. Vendor bundle (`public/js/vendor/dexie.min.js`, `chart.umd.min.js`) đã được commit sẵn.

→ **Xóa script entry** khỏi `package.json` (không xóa file vendor).

### A8. Dependency không dùng (1 package)

```json
"@types/jest": "^30.0.0"
```

**Bằng chứng:**
- Repo **không có file TypeScript nào** (`git ls-files | Select-String '\.ts$'` → rỗng).
- `@types/jest` chỉ xuất hiện trong `package.json` (không có nơi nào import `@types/jest`).
- Project là CommonJS JS thuần (`"type": "commonjs"`), jest chạy bằng JS.
- Các devDependency còn lại đều **có** tham chiếu thực tế: `eslint` (`.eslintrc.cjs`), `prettier` (`.prettierrc.json`), `husky`+`lint-staged` (`package.json` `prepare` + `lint-staged`), `jest` (config trong `package.json`), `supertest` (34 file test), `socket.io-client` (test realtime/socket), `libsodium-wrappers` (`scripts/ops/setup-github-deploy-secrets.js`).

→ **Xóa `@types/jest`** khỏi devDependencies (giữ `package-lock.json` đồng bộ).

---

## 3. B. NEEDS_REVIEW — chưa đủ bằng chứng để xóa (GIỮ LẠI, báo cáo)

| File / nhóm | Lý do giữ |
|---|---|
| `scripts/ops/*.js` (~45 file) | 0 tham chiếu từ code, **nhưng** là bộ script vận hành được mô tả trong `scripts/ops/README.md` (watchdog, audit, backfill, verify, cleanup). Nhiều script chạy 1 lần khi deploy (backfill dữ liệu). Xóa = mất khả năng truy vết/rollback dữ liệu. **Không xóa.** |
| `scripts/e2e-*.js`, `scripts/verify-*.js`, `scripts/test-driver-staff.js`, `scripts/check-*.js` | Kiểm thử tích hợp tay, không nằm trong `npm test` nhưng là smoke test thủ công. **Không xóa.** |
| `scripts/cleanup-debt-test-data.js`, `scripts/cleanup-test-data.js` | Script dọn dữ liệu test — có giá trị vận hành khi sự cố dữ liệu. **Không xóa.** |
| `scripts/render-home-images.js`, `scripts/gen-home-art.js`, `scripts/gen-responsive-images.js`, `scripts/fetch-fonts.js`, `scripts/hash-home-images.js` | Script tái tạo asset `public/images/home/*`, `public/landing-assets/*`, `public/fonts/*`. **Không xóa** (không có asset nào được xóa). |
| `scripts/check-inline-handlers.js` | Kiểm tra `onclick` inline — liên quan trực tiếp tới lỗi `purgeDriver is not defined` đã gặp. **Không xóa.** |
| `public/brand/logo.png`, `logo-512.png`, `logo-maskable.png` | 0 tham chiếu từ HTML, **nhưng** `tests/brand_logo.test.js:87` **yêu cầu tồn tại** → xóa sẽ làm test fail. **Giữ.** |
| `public/icons/icon-16.png`, `icon-32.png`, `icon-180.png`, `icon-512.png`, `icon-1024.png`, `icon-512-maskable.png`, `apple-touch-icon-180.png` | Referenced trong `public/manifest.json` (PWA) + `tests/brand_logo.test.js:101` + `scripts/gen-app-icons.js`. **Giữ.** |
| `public/icon-192.png`, `public/icon-512.png`, `public/apple-touch-icon.png` | Referenced trong `public/sw.v2.js` precache list (dòng 39-40) + `tests/pwa-ios.test.js:75`. **Giữ.** |
| `public/fonts/v12-*.woff2` (13 file) | Referenced trong `public/fonts/be-vietnam-pro.css` (`@font-face src: url(...)`) → dùng gián tiếp. **Giữ.** |
| `public/landing-assets/*`, `public/images/home/*` | Referenced trong `public/landing.html` (srcset + poster) và `public/landing.css`. **Giữ.** |
| `public/core/theme.css` | `@import url('/core/theme.css')` từ `public/css/unified.css:11`. **Giữ.** |
| `public/js/vendor/chart.umd.min.js` | `views/analytics.html:44` + `views/report.html` (CDN) + `scripts/ops/smoke-prod.sh:54` + `scripts/smoke-test.js`. `views/dashboard.html` **đã gỡ** (test `dashboard-driver-collection-report.test.js:510` assert không còn). **Giữ** vì còn dùng ở analytics/report. |
| `docs/BEER_CLEANUP_PLAN.md`, `docs/BEER_PROJECT_AUDIT.md` | Tài liệu audit cũ — còn giá trị tham chiếu lịch sử quyết định. **Giữ** (không sửa nội dung). |
| `REFACTOR_STEP1.md`, `BOTTLE_EDIT_FORMULA.md`, `CLOUD_SYNC_SETUP.md` | Tài liệu nghiệp vụ: công thức giao/thu vỏ khi sửa đơn (quy tắc nghiệp vụ), hướng dẫn cloud sync, lịch sử refactor. **Giữ** (rule 6 — không xóa tài liệu nghiệp vụ còn giá trị). |
| `deploy/.env.production` | File **mẫu** (không chứa secret thật — giá trị là `CHANGE_THIS_...`). Được `deploy/deploy.sh:249` và `deploy/deploy_local.ps1:198` liệt kê khi sync. **Giữ.** |
| `k8s`/`Dockerfile`/`docker-compose.yml` | `Dockerfile` + `docker-compose.yml` dùng `pm2-runtime`; giữ để không mất khả năng chạy container. **Giữ.** |
| `src/services/notify/provider/MockZaloAdapter.js` | Chỉ dùng cho LOCAL DEVELOPMENT / test (`provider/index.js` chọn theo env). **Giữ.** |

---

## 4. C. MUST_KEEP — đang sử dụng hoặc quan trọng vận hành

### C1. Migration lịch sử (27 file) — BẤT BIẾN

`database/migrations/004, 043–070` — **không xóa, không sửa**. `database/migration.js` export 28 hàm `run*Migration`, tất cả được `database.js:34-…` gọi tuần tự. Mỗi file migration idempotent (CREATE TABLE IF NOT EXISTS + PRAGMA check trước ALTER).

### C2. Route (53 file) — tất cả đã đăng ký

Đối chiếu đầy đủ `app.use(...)` trong `server.js` với `git ls-files routes` → **53/53 khớp**, không route nào mồ côi.

### C3. Service layer (61 file trong `src/`)

Tất cả service trong `src/services/` đều được `routes/` hoặc `server.js` require trực tiếp (ví dụ `DriverCollectionReportService` ← `routes/dashboard.js:107` + `routes/api/driverStaff.js:22`). Các symbol export riêng lẻ có "0 tham chiếu ngoài file" (ví dụ `DriverCollectionReportService.getBusinessDate`, `PreOrderService.PREORDER_STATUS`, `DebtLedgerService.getAccount`) là **API công khai của service** — giữ nguyên, không xóa export (an toàn contract nội bộ).

### C4. Script vận hành — MUST_KEEP

```
deploy/deploy.sh                  # canonical deploy (CI/CD gọi)
deploy/deploy_local.ps1           # deploy qua SCP từ máy local
deploy/post-receive               # git hook server
deploy/nginx/beerpos.conf         # nginx config production
scripts/ops/backup-prod-db.sh     # backup DB production
scripts/server-backup.sh          # backup (cron 16:00)
scripts/ops/watchdog.sh           # watchdog PM2
scripts/ops/cleanup-orphans.sh    # dọn bản ghi mồ côi
scripts/ops/rewrite-history.sh    # viết lại lịch sử git (bảo mật)
scripts/ops/rotate-webhook-secret.py
scripts/pm2-start.sh, scripts/pm2-startup.sh
scripts/ops/smoke-prod.sh
scripts/gen-secrets.sh, scripts/harden-ssh.sh, scripts/rotate-secrets.sh
```

### C5. Zalo Gateway — audit riêng, giữ nguyên

`beerpos-zalo-gateway/` (71 file): giữ nguyên **toàn bộ** — API contract, `src/database/migrations/001_init.js`, `scripts/migrate.js` / `reset.js` / `seed.js` / `backup.js`, provider adapters (`MockProvider`, `MessageProvider`), auth (`src/middleware/auth.js`), rate limit, `ecosystem.config.js`, `deploy.sh`, `package-lock.json`.

**Phát hiện:** `src/services/notify/provider/` của BeerPOS **đã tái sử dụng** `MessageProvider`/`MockProvider` của Gateway (theo `beerpos-zalo-gateway/docs/AUDIT.md:220`). **Không xóa** 2 bên.

---

## 5. Dead-code analysis — kết quả & kết luận

### 5.1 Hàm / export không dùng (74 symbol)

`scripts/audit/unused-exports.js` → `docs/audit/unused-exports.json`.

Phân loại lại kết quả:

- **Hằng số / enum export** (`VALID_ROLES`, `PREORDER_STATUS`, `CHANNEL`, `ROLE_STAFF`, `ISSUE_TYPES`, `MANAGEMENT_ROLES`, `ALLOWED_TRANSITIONS`, …) → là **contract của module**, phục vụ test và consumer tương lai. **Không xóa.**
- **Helper nội bộ có export** (`_getCustomerProductPrices`, `_nextClosureNo`, `getCursorOffset`…) → tiền tố `_` = convention "private", export chỉ để test. **Không xóa.**
- **Hàm public của service** (`getCollectedKegsByDriver`, `getGoodsToDeliverByDriver`, `listDrivers`, `getDeliveriesByDriver`, …) → gọi bên trong `getReport()` của chính service. **Không xóa** (đã xác nhận qua `routes/dashboard.js` và `routes/api/driverStaff.js`).

**Kết luận: KHÔNG có dead code nào đủ bằng chứng để xóa trong `src/`, `routes/`, `middleware/`.** Đây là kết quả đúng — mọi export đều thuộc service contract hoặc convention nội bộ.

### 5.2 Route không còn truy cập

0 route mồ côi (mục C2).

### 5.3 Event listener đăng ký nhiều lần / render lại DOM

Chưa định lượng được an toàn bằng công cụ tĩnh trong các file inline rất lớn (`views/debts.html` 181 KB, `views/customer-detail.html` 165 KB, `public/js/sales.js` 130 KB). `public/js/dashboard.js` đã được rà soát trong đợt trước (bỏ Chart.js + "Bán gần đây"). **Ghi nhận là vùng chưa kiểm chứng được** — xem mục 10.

### 5.4 Frontend: `Utils` vs `Format` trùng lặp

`public/js/utils.js` và `public/js/format.js` CÙNG định nghĩa `formatMoney`/`money` (VND). `utils.js:199` đã có **backward-compat delegate** sang `Format.money()`. Cả 2 file đều được load bởi 8 view. **Không gộp** trong đợt này — s�a chạm nhiều view, rủi ro cao, lợi ích nhỏ.

---

## 6. Backend optimization

### 6.1 `server.js` (1.657 dòng)

Cấu trúc hiện tại đã phân tách theo vùng rõ ràng: bootstrap → rate limit → helmet → webhook deploy → middleware JSON/static → routes → cron → page routes → error handler. **Không tách file** trong đợt này vì:

- Thứ tự middleware là **hợp đồng bảo mật** (cookieParser → limiter → helmet → CORS → requestLogger → JSON body → static). Tách file dễ làm lệch thứ tự.
- `server.js` là entry point của PM2 (`ecosystem.config.js` `script: './server.js'`), Dockerfile (`CMD pm2-runtime ecosystem.config.js`), CI/CD syntax check.
- Rủi ro regression cao hơn lợi ích (chỉ là tổ chức file).

**Giữ nguyên.**

### 6.2 `database.js`

- WAL mode ✅ (`db.pragma('journal_mode = WAL')`), `synchronous = NORMAL`, `cache_size = -64000` (64 MB), `temp_store = MEMORY`, `foreign_keys = ON`.
- **Thiếu `busy_timeout`** → khi 2 tiến trình ghi đồng thời sẽ ném `SQLITE_BUSY` ngay thay vì chờ. Đây là **rủi ro thật** với `node-cron` (6 job `* * * * *`) + PM2 + script ops.
- Migration runner đã tách riêng (`database/migration.js`), idempotent, có version gate.

### 6.3 Transaction trong service

Đã kiểm tra: các thao tác nhiều bảng (bán hàng, thu vỏ, công nợ, thu tiền tài xế) đều nằm trong `db.transaction(...)` của `better-sqlite3`. **Không phát hiện thao tác nhiều bảng thiếu transaction** trong các service đã rà soát. Không sửa.

---

## 7. SQLite performance

### 7.1 Index trùng (14 nhóm) — DROP được an toàn

`scripts/audit/dup-indexes.js`:

| Bảng | Index trùng | Ghi chú |
|---|---|---|
| `prices` | `idx_prices_customer_product` vs `idx_prices_unique` | **CẢ HAI GIỮ NGUYÊN** — bản `_unique` là UNIQUE constraint, bản kia là index thường. UNIQUE đã phục vụ lookup → có thể drop index thường, **nhưng** `database/migration.js:295` tạo lại index thường mỗi lần migrate → phải sửa cả 2 nơi. **Đánh dấu NEEDS_REVIEW, chưa drop trong đợt này.** |
| `sales` | `idx_sales_date` vs `idx_sales_date_str` | Cùng cột `date` → 1 cái thừa. **Có thể drop `idx_sales_date_str`.** |
| `inventory_movements` | `idx_inv_mov_type`/`idx_inv_movements_type`, `idx_inv_mov_ref`/`idx_inv_movements_ref`, `idx_inv_mov_reqid`/`idx_inv_movements_request`, `idx_inv_mov_date`/`idx_inv_movements_created` | 4 nhóm trùng. **Có thể drop bản `idx_inv_movements_*` (bản mới hơn, tương đương).** |
| `shell_movements` | `idx_shell_mov_*` vs `idx_shell_movements_*` (4 nhóm) | Giống trên. |
| `product_audit_log` | `idx_product_audit_product` vs `idx_product_audit_prod_created` | Cùng `(product_id, created_at DESC)`. |
| `order_debts` | `idx_order_debts_sale` vs `idx_order_debt_sale` (UNIQUE), `idx_order_debts_customer` vs `idx_order_debt_customer` | Tương tự `prices`. |

> **Quyết định:** drop index trùng **không** làm thay đổi kết quả truy vấn (index trùng chỉ tốn space + thời gian write). Tuy nhiên mọi index đều được tạo bởi migration/`database.js` → phải drop **kèm** logic tạo, nếu không migration sau sẽ tạo lại. Vì đây là thay đổi schema trên DB production, thực hiện bằng **migration mới (071)** chứ không sửa migration cũ (rule 5, 8).

### 7.1b PHAN GIAI INDEX TRUNG — DA XU LY (migration 071)

Audit phat hien **14 nhom index trung cot** tren cung mot bang. Ket luan cuoi:

| Bang | Index trung | Xu ly |
|---|---|---|
| `prices` | `idx_prices_customer_product` vs `idx_prices_unique` | Drop index thuong, giu index UNIQUE |
| `sales` | `idx_sales_date` vs `idx_sales_date_str` | Drop `idx_sales_date_str` |
| `inventory_movements` | 5 nhom (`type`, `ref`, `request_id`, `created_at`, `product_id`) | Drop cac ban `idx_inv_movements_*` |
| `shell_movements` | 5 nhom (`customer_id`, `type`, `ref`, `request_id`, `created_at`) | Drop cac ban `idx_shell_movements_*` |
| `product_audit_log` | `idx_product_audit_product` vs `idx_product_audit_prod_created` | Drop index thuong |
| `order_debts` | `sale_id`, `customer_id` | Drop index thuong, giu UNIQUE |

**Migration 071** (`database/migrations/071_drop_duplicate_indexes.js`):
- Chi DROP khi index giu lai TON TAI va co DUNG tap cot (so sanh chuoi cot chuan hoa).
- BO QUA index UNIQUE (khong duoc xoa ràng buoc).
- Idempotent: chay lai khong lam gi.
- Rollback (`down`) tao lai day du 15 index goc.
- KHONG dung du lieu — chi thao tac tren `sqlite_master`.

**De xoa tri tri (quan trong):** migration 071 chay TRONG `database.js`, NHUNG
`database.js` + `database/migration.js` lai tao lai 2 index trung o phan
bootstrap → migration 071 se bi "triu hoi" index. Da sua 3 noi tao index:
- `database.js` (~913): bo `idx_prices_customer_product`
- `database.js` (~1107): bo `idx_product_audit_product`
- `database/migration.js` (~296): bo `idx_prices_customer_product`

**Bang chung kiem chung:**
- `scripts/audit/test-migration-071.js` (chay tren BAN SAO DB): 14 nhom → 0;
  du lieu 11 bang kinh doanh KHONG doi; chay lai idempotent; rollback khoi phuc 15 index.
- `scripts/audit/compare-plans-071.js`: 8 truy van nong → EXPLAIN QUERY PLAN
  GIONG HET truoc/sau → khong truy van nao bi chay hon.
- `scripts/audit/dup-indexes.js`: `duplicate groups: 0`.

> **Quyết định:** drop index trùng khong lam thay doi ket qua truy van (index trùng
> chi ton space + thoi gian write). Thay doi schema duoc thuc hien bang **migration
> moi (071)** chu khong sua migration cu (rule 5, 8).
### 7.2 EXPLAIN QUERY PLAN — kết quả

`scripts/audit/explain-plans.js` (chạy trên `database.sqlite` local):

| Truy vấn | Plan | Đánh giá |
|---|---|---|
| `sales` theo khách | `SEARCH sales USING INDEX idx_sales_customer_date` | ✅ tốt |
| `sale_items` theo sale | `SEARCH USING INDEX idx_sale_items_reward` | ✅ tốt |
| `sale_items` theo product | `SEARCH USING INDEX idx_sale_items_product` | ✅ tốt |
| `delivery_records` pending | `SEARCH USING idx_delivery_records_status` + TEMP B-TREE ORDER BY | ⚠ có sort tạm |
| `customers` phân trang | `SEARCH idx_customers_archived` + TEMP B-TREE ORDER BY | ⚠ có sort tạm |
| `products` active list | `SEARCH idx_products_deleted` + TEMP B-TREE ORDER BY | ⚠ có sort tạm |
| `sales` theo khoảng ngày | `SEARCH idx_sales_archived` + TEMP B-TREE ORDER BY | ⚠ có sort tạm |
| `debt_transactions` theo khách | `SEARCH idx_debt_tx_customer_created` | ✅ tốt |
| `audit_log` recent | `SEARCH idx_audit_date` | ✅ tốt |
| `driver_cash_collections` driver+date | `SEARCH idx_driver_cash_collections_driver_date` | ✅ tốt |
| `driver_keg_receipts` driver | `SEARCH idx_drv_keg_receipts_driver` | ✅ tốt |
| `keg_transactions_log` khách+ngày | `SEARCH idx_keg_tx_log_cust_date` | ✅ tốt |

**Kết luận:** không có **full table scan** trên truy vấn nóng. Các "TEMP B-TREE FOR ORDER BY" là do index đơn cột chưa phủ thứ tự sort — với dataset hiện tại (576 sales, 41 customers, 14 products) **không đáng kể** (xem benchmark). **Không tạo index mới** — tránh index trùng và tránh chậm write.

### 7.3 Benchmark (trước khi sửa)

`scripts/audit/bench-queries.js`, DB local, 50 lần/query:

| Truy vấn | Thời gian TB |
|---|---|
| driver report: kegs by driver | 0.084 ms |
| driver report: goods by driver | 0.082 ms |
| sales history range | 0.102 ms |
| customers page | 0.393 ms |
| delivery pending | 0.032 ms |
| cash by driver/date | 0.003 ms |

Row count: sales 576, sale_items 851, customers 41, products 14, delivery_records 3, debt_transactions 19.

> ⚠ **Hạn chế:** database.sqlite local là **dữ liệu test/dev**, không phải production. Số liệu này chỉ là baseline tương đối, **không** đại diện tải production. Sẽ ghi rõ trong PR.

---

## 8. Frontend audit

| Hạng mục | Kết quả |
|---|---|
| Asset không tham chiếu | **0** (sau khi kiểm tra theo basename + `@font-face` + `manifest.json` + `sw.v2.js` precache) |
| CSS trùng (cùng selector + cùng body) | `unified.css`: 76 rule; `driver-system.css`: 3; `landing.css`: 3 → **gộp được nhưng rủi ro thấp, để đợt sau** |
| CSS selector trùng (khác body) | 104 nhóm trong `unified.css` — chủ yếu do theme `dark`/`light` override → **không đụng** (cần thiết cho Binance dark theme) |
| JS duplicate | `utils.js` vs `format.js` → xem 5.4 |
| HTML inline script lớn | `views/debts.html` 181 KB, `views/customer-detail.html` 165 KB, `views/sales-staff.html` 137 KB, `views/dashboard.html` 77 KB → **vùng chưa kiểm chứng** |
| PWA | `public/sw.v2.js` precache `/icon-192.png`, `/icon-512.png`, `/apple-touch-icon.png`, `/icons/*`, `/brand/*` → **giữ nguyên toàn bộ asset PWA** |

---

## 9. Dependency audit

| Package | Loại | Tham chiếu | Kết luận |
|---|---|---|---|
| `better-sqlite3` | dep | 38 file | GIỮ |
| `express` | dep | 107 | GIỮ |
| `socket.io` | dep | 18 | GIỮ |
| `cookie-parser` | dep | 16 | GIỮ |
| `dotenv` | dep | 11 | GIỮ |
| `winston` | dep | 10 | GIỮ |
| `compression` | dep | 9 | GIỮ |
| `helmet` | dep | 9 | GIỮ |
| `express-rate-limit` | dep | 8 | GIỮ |
| `node-cron` | dep | 8 | GIỮ |
| `web-push` | dep | 2 (`src/services/PushService.js`) | GIỮ |
| `libsodium-wrappers` | dev | 2 (`scripts/ops/setup-github-deploy-secrets.js`) | GIỮ |
| `supertest` | dev | 34 | GIỮ |
| `socket.io-client` | dev | 6 | GIỮ |
| `eslint` | dev | `.eslintrc.cjs` | GIỮ |
| `prettier` | dev | `.prettierrc.json` | GIỮ |
| `husky` | dev | `prepare` script + `lint-staged` | GIỮ (dù `.husky/` chưa track — `husky` tự sinh) |
| `lint-staged` | dev | `package.json` `lint-staged` | GIỮ |
| `jest` | dev | config trong `package.json` | GIỮ |
| **`@types/jest`** | dev | **0** (repo không có file `.ts`) | **XOÁ** |

**Không nâng cấp major version** trong đợt này (rule 11).

---

## 10. Vùng CHƯA THỂ kiểm chứng (báo cáo trung thực)

1. **Payload API / RAM / CPU / thời gian tải màn hình** — không có môi trường browser test + production DB trong máy dev. **Chưa đo được.** Sẽ ghi rõ trong PR.
2. **N+1 query trong các view JS lớn** — cần trace runtime, không phát hiện được bằng static analysis.
3. **Dead code trong inline `<script>` của `views/debts.html` / `customer-detail.html` / `sales-staff.html`** — chưa rà soát từng hàm.
4. **`beerpos-zalo-gateway/`** — audit ở mức cấu trúc (giữ nguyên toàn bộ), chưa đo performance.
5. **Rui ro `SQLITE_BUSY`** — ~~de xuat them `busy_timeout`, nhung chua ap dung~~ → **DA AP DUNG**: `db.pragma('busy_timeout = 5000')` trong `database.js`. Goc: SQLite nem `SQLITE_BUSY` ngay thay vi cho, khi PM2 + node-cron `* * * * *` + script ops ghi dong thoi.

---

## 11. Tóm tắt thay đổi dự kiến

| Hạng mục | Số file |
|---|---|
| Xóa (SAFE_TO_DELETE) | 25 (coverage) + 3 (commit msg) + 3 (debug) + 1 (sql) + 4 (deploy root) + 10 (root one-off) = **46 file** |
| Sửa `package.json` | 2 dòng (bỏ `build:vendor`, bỏ `@types/jest`) |
| Sửa `.gitignore` / `.prettierignore` | chuẩn hoá rule |
| Thêm `docs/audit/` | báo cáo + script audit + JSON evidence |
| Sửa schema DB | **KHÔNG** — thay doi schema duoc tach thanh 2 migration rieng: **071** (drop index trung) + **072** (don job mo coi). KHONG sua migration cu (rule 5, 8) |
| Sửa runtime | `busy_timeout = 5000`; `leaseJobs` loai job mo coi; `DELETE /api/customers/:id` don job trong cung transaction |
| Thêm test | `tests/debt/notifyJobOrphan.test.js` (4 test regression) |
| Xóa migration | **KHÔNG** |
| Xóa test | **KHÔNG** |
| Đổi business rules | **KHÔNG** |
| Đổi API contract | **KHÔNG** |

---

## 12. PHAT HIEN MOI — Job thong bao "mo coi" lam nghe hang doi (migration 072)

> Phat hien trong qua kiem tra regression khi chay migration 071/072.

### 12.1 Mo ta

`DELETE /api/customers/:id` (routes/api/customers.js) xoa cung khach hang nhung
KHONG don cac job thong bao cua khach do trong bang `debt_notification_jobs`.
Job van nam o trang thai `queued` **ma mai mai**.

`NotificationJobService.leaseJobs()` quet hang doi:

```sql
SELECT id FROM debt_notification_jobs
 WHERE status IN ('queued','retry') ...
 ORDER BY created_at ASC, id ASC
 LIMIT ?
```

### 12.2 Hau qua (starvation)

- Job moi coi co `created_at` **CU** → nam **TRUOC** job hop le trong thu tu sap xep.
- `LIMIT` (mac dinh 10-50 job/vong) bi job moi coi chiem het.
- Worker lease duoc toan bo job moi coi → **KHONG BAO GI** lease duoc job hop le
  cua khach con ton tai → thong bao cong no bi tri hoan **vo han**.
- Job moi coi lai tiep tuc sinh ra theo thoi gian → nghen ngan tang dan.

### 12.3 Bang chung

- DB local: **54 job `queued` mo coi** (khach da xoa) → `leaseJobs` tra ve 0 job hop le.
- `tests/debt/notifyJob.test.js` fail 2 test (`leaseJobs` expected 1, received 0).
- Xac nhan khong phai loi test: `scripts/audit` kiem tra `DB_PATH` → test chay tren
  BAN SAO, DB van hanh **khong** bi test ghi vao. Loi ton tai **sau khi revert**
  fix (baseline cung fail).

### 12.4 Xu ly (3 lop)

| Lop | Thay doi | File |
|---|---|---|
| 1 | `leaseJobs` loai job moi coi ngay o buoc quet (fail-safe) | `src/services/notify/NotificationJobService.js` |
| 2 | `purgeOrphanJobs()` chuyen job moi coi sang `cancelled` (terminal), KHONG xoa dong du lieu | `src/services/notify/NotificationJobService.js` + `NotificationWorker.js` |
| 3 | `DELETE /api/customers/:id` don job cua khach TRONG CUNG transaction | `routes/api/customers.js` |

Migration 072 (`database/migrations/072_purge_orphan_notification_jobs.js`) don job
mo coi ton tai trong DB hien tai. Idempotent; rollback chi hoi sinh job cua khach
**van con ton tai**.

### 12.5 Kiem chung

- `tests/debt/notifyJobOrphan.test.js`: 4 test — **tat ca FAIL** khi revert fix,
  **tat ca PASS** khi co fix.
- Toan bo suite: **83 suites / 1673 tests PASS** (truoc do 81/82 suites, 2 test fail).
- Migration 072 chay tren DB local: "Da huy 54 job moi coi".

> **Khong doi quy tac nghiep vu:** chi bo sung job moi coi (khach da xoa).
> Khong sua doi job cua khach con ton tai. Khong xoa du lieu kinh doanh.


### 13. PHAT HIEN BO SUNG (giai doan cuoi)

### 13.1 Test co the ghi vao DB van hanh (fail-open) — DA SUA

`tests/setup.js` copy `database.sqlite` sang thu muc tam de moi test file co DB
rieng. KHI COPY THAT BAI, catch block chi `console.warn` va **KHONG set
`DB_PATH`** → `database.js` mo dung `database.sqlite` **THAT** → test ghi de du
lieu van hanh.

Da xay ra that tren may dev: o dia C: chi con **6.7 MB** free →
`ENOSPC: no space left on device, copyfile 'D:\Beer\database.sqlite'`.

**Sua:** fail-closed — khong tao duoc DB test rieng → `THROW` + dung test.

### 13.2 Script audit tu tham chieu (false negative) — DA SUA

`scripts/audit/unused-exports.js` doc corpus tu `git ls-files`. File
`docs/audit/unused-exports.json` **da duoc commit** va chua ten cua chinh cac
symbol "khong dung" → moi symbol deu co "tham chieu" → script luon bao **0**.

**Sua:** loai file ket qua khoi corpus → script bao dung **103** export thuc su
khong co tham chieu ngoai file (truoc do bao sai 0).

### 13.3 Rule CSS trung — phan loai an toan

`scripts/audit/css-dupes.js` bao 82 nhom trung (cung selector + cung body).
**Khong phai nhom nao cung xoa duoc**: thu tu cascade quyet dinh rule nao thang,
va 2 ban cua `.gap-2` bi 1 rule khac (khac selector) o giua → xoa ban truoc se
lam rule do ap dung truoc → ket qua UI doi.

Da dung 2 cong cu:
- `scripts/audit/css-dupes-safe.js` — phan loai theo ngu canh `@media` +
  rule khac cung selector chen giua.
- `scripts/audit/css-verify.js` — kiem chung sau khi sua: so sanh voi `git HEAD`,
  khong duoc xuat hien rule moi, moi nhom phai con ≥1 ban, thu tu rule giu
  nguyen.

**Ket qua:** rut gon **71 rule** trong `unified.css` + `driver-system.css`,
`0 van de` — CSS behavior giong nguyen.

Con 1 nhom giu lai: `.page-enter` (×3) — co rule cung selector + body khac o
ngu canh `@media` khac → ca 3 ban deu co y nghia rieng.

### 13.4 Code backend trung lap

`scripts/audit/dup-code.js` phat hien **28 nhom** function trung lap body.
Lon nhat: **12 ban** cua `getSetting`/`setSetting`.

⚠️ 4 bien the hoat dong KHAC NHAU (ep String hay raw, chuoi rong co lai
fallback hay khong). Gop viet se doi hanh vi nghiep vu.

**Sua:** `src/utils/settings.js` phoi bi the hien ro rang — 3 bien the doc
(`getSettingString`, `getSettingRaw`, `getSettingStringKeepEmpty`) + 1 ham ghi
(`setSetting`). Gop **11 file**, xoa **114 dong** trung lap, giu nguyen public
API (`DebtSepayService.getSetting`, `AuditService.getSetting`...).

### 13.5 Asset frontend khong dung

`scripts/audit/unused-assets.js` → **0 asset** trong `public/` khong tim thay
tham chieu (da kiem chung script bang cach them 1 file gia).

---

## 14. TAI LIEU PULL REQUEST

Xem `docs/audit/PULL_REQUEST.md` — tom tat 13 commit, bang chung kiem chung,
huong dan rollback database va cac han chuc.
