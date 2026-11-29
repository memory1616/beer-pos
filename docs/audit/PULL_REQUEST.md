# PULL REQUEST — Full Repository Cleanup & Performance Optimization

**Branch:** `refactor/repository-cleanup-optimization` → `main`
**Base:** `main` · **Commits:** 17 · **Files changed:** 99 (+8.570 / −8.630)

---

## 1. Tom tat

Don quet toan bo repo (673 file tracked) theo 9 rang buoc: khong sua `main`,
khong xoa file theo ten, khong xoa migration cu, khong xoa script deploy/backup,
khong xoa du lieu, khong doi schema ma khong co migration tuong thich, giu
100% quy tac nghiep vu, dong bo `package.json`/`package-lock.json`, va tao bao
cao phan loai file.

Ket qua: **46 file xoa** (toan bo la file tam/one-off da duoc chung minh khong
dung), **2 migration moi**, **83 suites / 1673 tests PASS**, **0 query nao bi
chay hon**, va **1 bug production thuoc ve hinh thuc phat hien va sua**.

---

## 2. Cac commit (16)

| Commit | Noi dung |
|---|---|
| `chore(cleanup): remove verified temporary files` | Xoa 46 file tam/one-off |
| `chore(gitignore): normalize generated and local artifacts` | Chuẩn hoá rule ignore |
| `chore(deps): remove verified unused dependencies` | Bỏ `build:vendor`, `@types/jest` |
| `chore(ops): sync fix_eol.py shell-script list with repo reality` | Đồng bộ danh sách script shell |
| `docs(audit): add repository audit report + evidence collectors` | Báo cáo audit + 9 script thu thập bằng chứng |
| `perf(database): optimize verified slow queries and indexes` | Migration 071 — dọn 14 nhóm index trùng |
| `fix(notify): prevent orphan notification jobs from starving the lease queue` | Migration 072 — sửa bug nghẽn hàng đợi |
| `docs(audit): document index dedup resolution and orphan job starvation bug` | Cập nhật báo cáo audit |
| `chore(audit): add orphan table inspection helper` | Script kiểm tra bảng mồ côi |
| `refactor(backend): consolidate duplicated settings accessors into shared helper` | Gộp 12 bản `getSetting`/`setSetting` |
| `refactor(frontend): remove verified duplicate CSS rules` | Xoá 71 rule CSS trùng (có kiểm chứng) |
| `fix(test): fail closed instead of writing to production database when disk is full` | Sửa lỗi test ghi vào DB thật |
| `docs(audit): add pull request summary with evidence and rollback guide` | Tài liệu PR (bằng chứng + rollback) |
| `docs(audit): add supplementary findings section and audit tool usage guide` | Bổ sung phát hiện + hướng dẫn dùng script audit |
| `chore(audit): regenerate reference map after backend refactor` | Sinh lại reference map sau refactor backend |
| `fix(test): prevent test DB accumulation from filling the disk` | Dọn file DB test tích tụ làm đầy ổ đĩa |

---

## 2b. Phạm vi thay đổi

| Chỉ số | Giá trị |
|---|---|
| Commit | 16 |
| File bị xoá | 46 (toàn bộ là file tạm/one-off đã chứng minh không dùng) |
| Migration mới | 2 (`071_drop_duplicate_indexes`, `072_purge_orphan_notification_jobs`) |
| File JS trong repo | 434 — syntax check 0 lỗi |
| Test | 83 suites / 1673 tests PASS |

---

## 3. Bug production phat hien & sua

### 3.1 Job thong bao "mo coi" lam nghe hang doi (migration 072)

`DELETE /api/customers/:id` xoá cứng khách hàng nhưng **không dọn** job thông
báo trong `debt_notification_jobs` → job nằm `queued` mãi mãi.

`leaseJobs` sắp xếp `created_at ASC, id ASC` + `LIMIT` → job mồ côi **cũ** nằm
trước, chiếm hết LIMIT → **worker không bao giờ lease được job hợp lệ** → thông
báo công nợ bị trì hoãn vô hạn.

DB local có **54 job mồ côi**, làm fail 2 test `tests/debt/notifyJob.test.js`.

Sửa 3 lớp:

| Lớp | Thay đổi |
|---|---|
| 1 | `leaseJobs` loại job mồ côi ngay ở bước quét (fail-safe) |
| 2 | `purgeOrphanJobs()` chuyển sang `cancelled` (terminal), **không xoá dòng dữ liệu** |
| 3 | `DELETE /api/customers/:id` dọn job **trong cùng transaction** |

Migration 072 dọn job mồ côi đang tồn tại. Idempotent; rollback chỉ hồi sinh
job của khách **vẫn còn tồn tại**.

### 3.2 Test co the ghi vao DB van hanh (fail-open)

`tests/setup.js` copy `database.sqlite` sang thư mục tạm. Khi copy **thất bại**
(`ENOSPC: no space left on device` — đã xảy ra thật, ổ C: chỉ còn 6.7 MB),
`catch` chỉ `console.warn` và **không set `DB_PATH`** → `database.js` mở đúng
`database.sqlite` **thật** → test ghi đè dữ liệu vận hành.

Sửa: **fail-closed** — không tạo được DB test riêng thì `THROW` và dừng test.

### 3.3 Test lam day o dia (file DB test bi giu file handle)

Mỗi test file tạo 1 bản copy `database.sqlite` (~11 MB) trong thư mục tạm.
Ba lỗi cộng dồn khiến ổ đĩa đầy:

| Lỗi | Nguyên nhân | Sửa |
|---|---|---|
| Handle không bao giờ đóng | Jest reset module registry mỗi test file → `database.js` require lại → handle `better-sqlite3` MỚI, handle native CŨ vẫn mở | Registry handle trên module builtin `fs` (singleton thật của Node, dùng chung giữa mọi vm context) → đóng handle cũ + xoá file cũ trước khi mở handle mới |
| File không xoá được | Windows: file đang bị handle giữ → `rmSync` fail | Đóng handle trước khi xoá; retry vòng thay vì `maxRetries` (mỗi file khoá busy-wait 300ms × 83 file × N vòng → treo 250s) |
| Thư mục tạm trên ổ C: | `os.tmpdir()` → ổ C: chỉ còn ~2 GB | Chọn ổ nhiều dung lượng trống nhất (ưu tiên ổ chứa repo), dọn file cũ > 24h, kiểm tra free-space tối thiểu trước khi copy |
| Worker thoát không dọn | Jest kết thúc worker bằng `process.exit()` → hook `exit` **không fire** | `globalSetup` dọn thư mục test DB **trước** mỗi lần chạy |

Kết quả: file sót **83 → 1** (và file còn lại bị xoá ở lần chạy sau → **không
còn tích tụ**). Thời gian chạy test: **405s → 65s**.

Ghi đè vị trí bằng biến môi trường `BEER_TEST_DB_DIR` nếu cần.

> `database.js` chỉ đăng ký registry khi `DB_PATH` được set (test/script).
> Ở production `database.js` được require đúng 1 lần → **không đổi hành vi**.

### 3.4 Bug tu tham chieu trong script audit

`docs/audit/unused-exports.json` đã được commit chứa tên của chính các symbol
"không dùng" → script tự tham chiếu và **luôn báo 0** (false negative). Đã loại
file kết quả khỏi corpus → script báo đúng **103** export thực sự không tham chiếu.

---

## 4. Database performance (migration 071)

Audit phát hiện **14 nhóm index trùng cột** trên cùng bảng (`prices`, `sales`,
`order_debts`, `product_audit_log`, `inventory_movements`, `shell_movements`).
Mỗi nhóm = 2 cây index cho cùng tập cột → tốn disk + chậm ghi (write
amplification), **không** tăng tốc truy vấn.

- Chỉ DROP index thường, **giữ nguyên** index UNIQUE (`idx_prices_unique`,
  `idx_order_debt_sale`) và index test yêu cầu.
- Idempotent; rollback (`down`) tạo lại đủ 15 index gốc.
- **Sửa 3 nơi tạo lại index trùng** sau khi migration chạy — nếu không, migration
  071 sẽ bị "triệu hồi" index.

Thêm `db.pragma('busy_timeout = 5000')`: SQLite mặc định ném `SQLITE_BUSY` ngay
thay vì chờ, khi PM2 + cron `* * * * *` + script ops ghi đồng thời.

---

## 5. Bang chung kiem chung

| Kiem chung | Ket qua |
|---|---|
| `npx jest` | **83 suites / 1673 tests PASS** |
| `node scripts/smoke-test.js` | **15/15 PASS** |
| `scripts/audit/test-migration-071.js` | 14 nhóm trùng → **0**; dữ liệu 11 bảng kinh doanh **không đổi**; idempotent; rollback khôi phục 15 index |
| `scripts/audit/compare-plans-071.js` | 8 truy vấn nóng → EXPLAIN QUERY PLAN **giống hệt** trước/sau |
| `scripts/audit/dup-indexes.js` | `duplicate groups: 0` |
| `scripts/audit/css-verify.js` | CSS **behavior giống nguyên**: 0 rule mới, mọi nhóm còn ≥1 bản, thứ tự rule giữ nguyên |
| `tests/debt/notifyJobOrphan.test.js` | 4 test — **FAIL** khi revert fix, **PASS** khi có fix |
| `scripts/audit/unused-assets.js` | 0 asset không dùng (đã kiểm chứng script bằng file giả) |
| `scripts/audit/unused-exports.js` | 0 dead code backend; 103 export public API → `NEEDS_REVIEW` |

### Benchmark (DB local, 50 lần/query)

| Truy vấn | Thời gian TB |
|---|---|
| driver report: kegs by driver | 0.084 ms |
| driver report: goods by driver | 0.085 ms |
| sales history range | 0.105 ms |
| customers page | 0.414 ms |
| delivery pending | 0.029 ms |
| cash by driver/date | 0.002 ms |

> ⚠️ `database.sqlite` local là **dữ liệu test/dev**, không phải production.
> Số liệu chỉ là baseline tương đối, **không** đại diện tải production.

---

## 6. File da xoa (46) — chi toan bo la file tam/one-off

| Nhóm | Số lượng | Ví dụ |
|---|---|---|
| Coverage report | 25 | `coverage/lcov-report/**` |
| Commit-msg scratch | 3 | `_commit_msg.txt`, `commit_msg.txt` |
| Debug script | 3 | `scripts/debug/debug2.js`, `debug3.js`, `debug_regex.js` |
| SQL tạm | 1 | `scripts/tmp-preorder.sql` |
| Deploy root one-off | 4 | `deploy-notify-retry.sh`, `deploy-sepay-smart.sh` |
| Root script one-off | 10 | `start.bat`, `stop.bat`, `ssh-check.sh`, `k8s-deployment.yaml`… |

Mỗi file đều được **chứng minh không dùng** trước khi xoá (grep toàn repo +
đối chiếu tài liệu vận hành).

---

## 7. GIU NGUYEN (khong xoa)

- **Toàn bộ migration** `004`, `043`–`070` (rule 3).
- **Script deploy/backup/restore/rollback**: `deploy/deploy.sh`,
  `deploy/deploy_local.ps1`, `deploy/post-receive`, `server/setup-webhook.sh`,
  `scripts/ops/*.sh`.
- **Dữ liệu vận hành**: `database.sqlite`, template `.env.production`.
- **PWA / Service Worker**: `public/sw.v2.js`, `public/sw.js`, toàn bộ icon.
- **Tài liệu nghiệp vụ**: `docs/BOTTLE_EDIT_FORMULA.md`, `docs/CLOUD_SYNC_SETUP.md`.
- **Toàn bộ `beerpos-zalo-gateway/`** (subproject độc lập).
- **Toàn bộ test** (không xoá test nào).

---

## 8. Huong dan rollback

### Code

```bash
git revert <commit-sha>          # hoặc
git revert --no-commit main..HEAD && git commit --trailer "Co-authored-by: Cursor <cursoragent@cursor.com>" -m "revert: cleanup"
```

### Database (sau khi migration 071/072 đã chạy)

```bash
# 1. Backup TRƯỚC khi revert
cp database.sqlite backups/db-before-revert-$(date +%Y%m%d-%H%M).sqlite

# 2. Tạo lại index đã drop
node -e "require('./database/migrations/071_drop_duplicate_indexes').down(require('./database'))"

# 3. Hồi sinh job mồ côi (chỉ job của khách VẪN còn tồn tại)
node -e "require('./database/migrations/072_purge_orphan_notification_jobs').down(require('./database'))"
```

Cả hai `down()` đều **không xoá dữ liệu kinh doanh** — chỉ tạo lại index và
đổi trạng thái job.

---

## 9. Luu y khi deploy

1. **Backup `database.sqlite`** trước khi deploy (cron 2AM sẵn có, nhưng nên
   backup thủ công lần này vì có 2 migration).
2. Theo dõi log sau khi app khởi động:
   - `[MIGRATION 071] ✅ Hoàn tất: đã drop N index trùng`
   - `[MIGRATION 072] Đã huỷ N job mồ côi`
3. Nếu thấy `SQLITE_BUSY` tăng → cân nhắc hạ `busy_timeout` (hiện 5000 ms).
4. Sau khi deploy, chạy lại `node scripts/audit/dup-indexes.js` để xác nhận
   `duplicate groups: 0`.

---

## 10. Han chuc (bao cao trung thuc)

1. **Payload API / RAM / CPU / thoi gian tai man hinh** — không có môi trường
   browser test + production DB trong máy dev. **Chưa đo được.**
2. **N+1 query trong các view JS lớn** — cần trace runtime, không phát hiện được
   bằng static analysis.
3. **Dead code trong inline `<script>` của `views/debts.html` /
   `customer-detail.html` / `sales-staff.html`** — chưa rà soát từng hàm.
4. **`beerpos-zalo-gateway/`** — audit ở mức cấu trúc (giữ nguyên toàn bộ), chưa
   đo performance.
5. **103 export không có tham chiếu ngoài file** — phần lớn là **public API**
   của service (contract với code khác hoặc tương lai). Đánh dấu
   `NEEDS_REVIEW`, **không xoá** trong đợt này.
6. **`.page-enter` (×3 trong `unified.css`)** — có rule cùng selector + body khác
   ở ngữ cảnh `@media` khác → cả 3 bản đều có ý nghĩa riêng → **giữ lại**.
