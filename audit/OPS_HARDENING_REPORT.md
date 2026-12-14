# OPS Hardening — Deploy Webhook, Off-site Backup, Backup Rotation

> Ngày: 2026-12-12 · Commit: `5d1af28` · Môi trường: production VPS `103.195.236.38`

## 1. Deploy webhook bị SIGINT (A2) — ĐÃ SỬA

### Triệu chứng (từ log thật)

```
logs/deploy-state.json:
  "status": "failed",
  "error": "Command failed: bash /var/www/beer-pos/deploy/deploy.sh
            [DEPLOY 20261212_121436] [ERROR] Script interrupted by SIGINT - cleaning up"
```

Push `88cdf7e → 6687708` (2026-12-12 12:14 ICT) có được nhận (webhook trả 200 sau 1ms),
deploy chạy được `git pull` + `npm install`, rồi chết đúng ở bước restart.

### Nguyên nhân

`deploy.sh` là **process con trực tiếp** của Node (dùng `execFile`), và kết thúc bằng
`pm2 restart beer-pos`. PM2 restart gửi SIGTERM/SIGINT cho **cả process group** →
`deploy.sh` tự nhận SIGINT và thoát giữa chừng. Vì vậy:

- App vẫn được restart (bước restart nằm trong chính lệnh bị giết) → production **không sập**.
- Nhưng `deployState.status` = `failed`, các bước sau restart (health check, gateway restart,
  ghi state) không chạy → trạng thái deploy sai, không audit được.

Đo được: `duration=1.04ms`, `code=200` — handler trả response ngay rồi chạy nền, nên
"200 OK" không có nghĩa deploy thành công.

### Cách sửa — `src/deploy/deployWebhook.js`

Đổi `execFile` → `spawn` với `detached: true` + `setsid` (tạo session/process group mới):

```js
const cmd = hasSetsid ? 'setsid' : 'nohup';
const child = spawn(cmd, hasSetsid ? ['bash', deployScript] : [deployScript], {
  cwd: ROOT,
  detached: true,
  stdio: ['ignore', fd, fd],          // ghi ra logs/deploy-runner.log
  env: { ...process.env, DEPLOY_TRIGGER: trigger, DEPLOY_ID: deployId },
});
child.unref();
deployState.rate_limit_until = Date.now() + DEPLOY_RATE_LIMIT_MS;
saveDeployState();
```

Kèm theo:

- `rate_limit_until` đặt **ngay khi dispatch** (trước đây đặt sau khi deploy xong — không còn
  callback để biết lúc xong vì đã detach).
- Lock file `/tmp/beerpos-deploy.lock` vẫn do `deploy.sh` tự ghi ⇒ chống deploy song song
  không đổi hành vi.
- Trạng thái cuối do chính `deploy.sh` ghi qua `write_deploy_state`.

### Test chống hồi quy — `tests/business/deploy-webhook-detached.test.js`

| Kịch bản | Kỳ vọng |
|---|---|
| push `refs/heads/main` + HMAC hợp lệ | spawn `deploy.sh` với `detached: true`, không dùng `execFile` |
| HMAC sai | 401, **không** spawn |
| push branch khác | 200 + `ignored_ref`, **không** spawn |

---

## 2. Backup off-site (A1) — HOÀN TẤT: Cloudflare R2 + restore drill PASS

### Lịch sử: vì sao không dùng Google Drive

Lần chạy thật 2026-12-12 07:26 UTC:

```
ERROR : Failed to copy: googleapi: Error 403: Service Accounts do not have
        storage quota. ... storageQuotaExceeded
```

`rclone config` dùng `service_account_file` — **Service Account của Google không có
storage quota**, không thể ghi vào Drive cá nhân.

Chuyển sang OAuth tài khoản thật cũng bị chặn:

> Ứng dụng này hiện đã đạt đến giới hạn tốc độ đăng nhập. Google giới hạn tốc độ mà một
> ứng dụng có thể cho phép người dùng mới đăng nhập.

Đây là **OAuth client dùng chung của rclone** (`oauth@rclone.com`) bị Google rate-limit
toàn cầu — không phải lỗi cấu hình. Hai lối còn lại đều cần thao tác trình duyệt của bạn
(tạo OAuth client riêng, hoặc đổi nhà cung cấp). Đã chọn **Cloudflare R2**.

### Đã làm — `scripts/server-backup.sh` + `scripts/ops/setup-r2-remote.sh`

- Remote mặc định `r2:` (thay `gdrive:`), cấu hình đọc từ `/etc/default/beerpos-backup`
  → đổi remote/retention không cần sửa script.
- `--s3-no-check-bucket` để tránh gọi `HeadBucket` (R2 trả 403 nếu token chỉ có quyền object).
- **Verify sau upload**: so `rclone size` với `stat -c%s` file local; lệch thì log WARN.
- **Vẫn NON-FATAL**: lỗi offsite không được làm fail backup local.

Script setup sẽ tự: tạo remote → kiểm tra/tạo bucket → upload probe + đọc lại → ghi config
→ chạy backup thật.

### ĐÃ HOẠT ĐỘNG — upload + verify + restore drill PASS

Token R2 đầu tiên là *Object Read only* nên mọi lần ghi đều 403 (chẩn đoán chi tiết ở
mục dưới). Token thứ hai có quyền **Object Read & Write** trên bucket `beerpos-backups`
→ chạy `setup-r2-remote.sh` thành công:

```
=== 3. Upload thu + verify ===
OK: upload + doc lai thanh cong

=== 5. Chay backup that ===
Backup SUCCESS: backups/database_20261212_085649.sqlite.gz (1.6M) in 2s
Uploading to r2:beerpos-backups/database_20261212_085649.sqlite.gz ...
Offsite upload OK
Offsite verify OK (1638763 bytes)
Offsite retention: 30 days
```

Xác minh độc lập trên R2 (`rclone lsl`): đúng `1638763 bytes`, khớp tuyệt đối với bản local.

Cấu hình lưu tại `/etc/default/beerpos-backup` (quyền 600):

```
OFFSITE_REMOTE=r2
OFFSITE_DIR=beerpos-backups
OFFSITE_KEEP_DAYS=30
```

### Diễn tập restore — PASS (`scripts/ops/restore-drill.sh`)

Tải bản mới nhất từ R2 → giải nén → `integrity_check` → đối chiếu số dòng với DB đang chạy.
**Không** đụng vào DB production (làm việc trong `/tmp`):

| Bảng | LIVE | RESTORE | KQ |
|---|---|---|---|
| sales | 1146 | 1146 | OK |
| sale_items | 1808 | 1808 | OK |
| customers | 44 | 44 | OK |
| products | 5 | 5 | OK |
| keg_ledger | 48 | 48 | OK |
| keg_stats | 1 | 1 | OK |
| debt_transactions | 448 | 448 | OK |
| customer_monthly_stats | 454 | 454 | OK |

```
integrity_check: OK
doanh thu tong: 1910780014
ban ghi moi nhat: 2026-12-12
KET LUAN: RESTORE DRILL PASS - backup off-site dung duoc
```

Đây là bằng chứng bản backup **thật sự khôi phục được**, không chỉ là file tồn tại.

### Tự động hoá drill hàng tháng + cảnh báo

Chạy tay thì sẽ không ai chạy. Đã cài:

```
0 20 1 * * /usr/local/bin/monthly-restore-drill.sh   # 03:00 ICT ngày 2 hàng tháng
```

`monthly-restore-drill.sh` bọc drill và xử lý kết quả:

- PASS → xoá marker lỗi cũ, ghi `logs/restore-drill.last-ok`
- FAIL → tạo `logs/restore-drill.FAILED` (chứa toàn bộ output), ghi `ALERT:` vào log,
  và POST webhook nếu đặt `ALERT_WEBHOOK_URL` trong `/etc/default/beerpos-backup`

### Sửa lại tiêu chí PASS (phát hiện khi chạy thật)

Lần chạy tự động đầu tiên báo **LECH** ở `debt_transactions` (LIVE=450, RESTORE=448).
Truy ra: **tiêu chí sai**, không phải backup hỏng — 2 giao dịch phát sinh *sau* giờ backup
(08:56). So số dòng với DB đang chạy là phép so có race, không bao giờ ổn định.

Tiêu chí mới (dựa trên tính chất của bản backup, không so với DB sống):

| # | Tiêu chí | Cách kiểm |
|---|---|---|
| 1 | Tải được từ R2, giải nén được | `rclone copy` + `gunzip` |
| 2 | Đường truyền không làm hỏng dữ liệu | `sha256sum` khớp bản local cùng tên |
| 3 | File DB lành | `PRAGMA integrity_check` = ok |
| 4 | Không mất dữ liệu nghiệp vụ | 8 bảng tồn tại và **không rỗng** |
| 5 | Dữ liệu còn tươi | `MAX(date)` ≤ 3 ngày |
| 6 | Đọc được số liệu | `SUM(total)` > 0 |

Số dòng so với LIVE vẫn in ra nhưng **chỉ để tham khảo**.

### Kiểm chứng đường cảnh báo — không chỉ tin vào code

`test-alert-path.sh` cố tình gây lỗi (trỏ remote không tồn tại) rồi kiểm tra từng mắt xích:

```
=== 2. Gia lap loi: remote khong ton tai ===
exit_code=1 (mong doi: khac 0)
OK: drill bao loi dung

=== 3. Marker loi co duoc tao? ===
OK: da tao marker /var/www/beer-pos/logs/restore-drill.FAILED

=== 4. ALERT co trong log? ===
OK: da ghi ALERT

=== 5. Chay lai binh thuong - marker phai duoc xoa ===
exit_code=0 (mong doi: 0)
OK: marker da duoc xoa khi thanh cong
```

> Lần chạy test đầu tiên báo "drill KHONG phat hien duoc su co" — vì
> `monthly-restore-drill.sh` source `/etc/default/beerpos-backup`, biến
> `OFFSITE_REMOTE=r2` ghi đè biến test. Sửa bằng `BACKUP_ENV_FILE=/dev/null`.
> Đây đúng là lý do phải test đường lỗi, không chỉ đọc code.

### Credential R2 đầu tiên không dùng được — chẩn đoán

Remote `r2:` đã cấu hình đúng (provider `Cloudflare`, endpoint
`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, key đã nạp).
Nhưng upload vẫn 403. Tách riêng từng quyền để xác định nguyên nhân:

| Phép thử | Kết quả | Suy ra |
|---|---|---|
| `rclone lsd r2:` (ListBuckets) | 403 AccessDenied | bình thường — "Object Read only" không gồm list bucket |
| Đọc object trong `beerpos-backups` | `directory not found` (NoSuchBucket) | credential hợp lệ, **quyền đọc OK**; bucket chưa tồn tại |
| `PutObject` | 403 AccessDenied | token là **Object Read only** → không được ghi |
| `CreateBucket` (`rclone mkdir`) | báo exit 0 nhưng bucket vẫn không có | read-only không tạo được bucket; `no_check_bucket` làm rclone báo sai |

Token đang dùng: *"R2 Account Token" — All buckets — **Object Read only***.

Hai việc phải làm, không phải một:

1. **Tạo bucket** `beerpos-backups` trên Dashboard (location APAC). Token read-only
   không tạo được bucket.
2. **Tạo token mới** với quyền **Object Read & Write** (hiện là *Object Read only*),
   scope *All buckets* hoặc riêng `beerpos-backups`.

Sau khi có Access Key ID + Secret mới → chạy lại `setup-r2-remote.sh`.

> Bài học ghi vào script: **không** dùng `rclone lsd r2:` để kiểm tra (403 + retry
> rất lâu, từng làm script treo >3 phút) và **không** dựa vào exit code của
> `rclone mkdir` — phải probe bằng `PutObject` rồi đọc lại để so kích thước.

**Đã xử lý xong**: tạo bucket `beerpos-backups` + token mới có quyền
**Object Read & Write** → upload và restore drill đều PASS (xem đầu mục 2).

---

## 3. Dọn snapshot thô (A3) — ĐÃ LÀM

`/var/www/beer-pos/backups/` chứa 31 file `db_*.sqlite` (bản copy thô, không nén,
không được script nào quản lý) chiếm phần lớn dung lượng.

```
backups/ trước = 435M   →   sau = 128M     (giữ 3 bản db_*.sqlite mới nhất, xoá 28)
```

Đồng thời thêm vào `server-backup.sh` để lần sau tự xoay vòng:

```bash
ls -t db_*.sqlite 2>/dev/null | tail -n +$((KEEP_COUNT + 1)) | while read -r OLD_DB; do
    rm -f "$OLD_DB"
done
```

---

## 4. Bỏ track `deploy/.env.production` (C1) — ĐÃ LÀM

```
git rm --cached deploy/.env.production      # file còn trên máy, chỉ rời git
```

`.gitignore` đã có sẵn `deploy/.env.production` (dòng 12) nên không cần thêm.

> **Việc bạn nên làm tiếp:** nếu file này từng chứa secret thật và đã push, cần
> **rotate** các secret đó (JWT, DB, Zalo token). File hiện tại là placeholder.

---

## 5. Kiểm chứng sau deploy

| Hạng mục | Kết quả |
|---|---|
| `HEAD` trên server | `5d1af28` |
| `/health` | 200 |
| PM2 `beer-pos` | online (restart 07:25:22 UTC) |
| PM2 `beerpos-zalo-gateway` | online |
| Code mới trên đĩa | `grep -c 'detached: true'` = 2 ✔ |
| Backup local | 1.6M, giữ 7 bản, xoay vòng OK |
| Cron backup | `0 16 * * *` (23:00 ICT) — giữ nguyên |
| Test suite | **143 suites / 2318 tests pass** |
| ESLint | 0 error |

---

## 6. Gateway Zalo crash-loop (phát hiện trong lúc kiểm chứng) — ĐÃ SỬA

### Triệu chứng

```
pm2: beerpos-zalo-gateway  waiting restart  restarts=62
logs/err.log: Error: listen EADDRINUSE: address already in use 0.0.0.0:3000
```

Gateway chết lặp vô hạn, đốt CPU, và làm bước health-check của deploy fail (`health=000`).

### Nguyên nhân — chuỗi 3 mắt xích

1. `deploy.sh` chạy dưới Node **beer-pos** nên kế thừa env của nó: `PORT=3000`, `HOST=0.0.0.0`,
   `DATABASE_PATH=...`.
2. `deploy.sh` gọi `bash beerpos-zalo-gateway/deploy.sh` **không lọc env** → các biến này
   truyền xuống tiếp.
3. `gateway/deploy.sh` gọi `pm2 restart ecosystem.config.js --update-env` → PM2 bơm thẳng
   env của shell vào process gateway. `ecosystem.config.js` dùng `envOr('PORT','3100')` đọc
   từ `.env` nhưng `src/config/index.js` **không override** env đã có sẵn
   (`if (!(key in process.env))`) → `PORT=3000` thắng `PORT=3100` ⇒ trùng cổng với beer-pos.

Trước đây gateway chạy độc lập (start tay, env sạch) nên `PORT=3100` đúng. Lỗi chỉ lộ ra khi
gateway được restart qua pipeline — tức là đã hỏng sẵn từ trước, chỉ chưa ai thấy.

### Cách sửa — phòng thủ 2 lớp

Lớp 1 — `deploy/deploy.sh` (biên gọi):

```bash
if env -u PORT -u HOST -u DATABASE_PATH -u NODE_ENV -u TZ \
    bash "$GATEWAY_DIR/deploy.sh" >>"$DEPLOY_LOG" 2>&1; then
```

Lớp 2 — `beerpos-zalo-gateway/deploy.sh` (tự bảo vệ):

```bash
env -u PORT -u HOST -u DATABASE_PATH -u NODE_ENV -u TZ \
  pm2 restart ecosystem.config.js --update-env
```

> Đã cân nhắc sửa `src/config/index.js` để `.env` luôn thắng, nhưng **revert**:
> 5 test suite của gateway (56 test) cố tình set `process.env` trước khi load config, nên
> override sẽ phá test. Sửa ở biên deploy là đúng tầng và không đổi ngữ nghĩa config.

---

## 7. Kiểm chứng end-to-end (sau khi sửa cả 2 lỗi)

Push `0a1a1d2` kích hoạt webhook thật:

```
HEAD=0a1a1d2
status=success  err=none
[DEPLOY 20261212_143341] Health check http://127.0.0.1:3100/health ...
[DEPLOY 20261212_143341]   attempt 1: health=000, thu lai sau 2s...
[DEPLOY 20261212_143341] OK: Health OK (200)
[DEPLOY 20261212_143341] Deploy SUCCESS - gateway chay tai http://127.0.0.1:3100
[DEPLOY 20261212_143341] Gateway deployed OK
[DEPLOY 20261212_143341] Deploy SUCCESS - c10ed0a -> 0a1a1d2

app=200      gateway=200
beer-pos              online  restarts=409
beerpos-zalo-gateway  online  restarts=0 (sau khi delete + start lại)
```

`status=success` — trước đó **mọi** deploy đều `failed` vì SIGINT. Gateway health pass.

### Còn một điều cần biết

`beer-pos` có `restarts=409` tích luỹ — nhưng đó là **lịch sử cũ**, không phải restart loop
hiện tại (process đang chạy ổn định, `0%` CPU). `pm2 reset beer-pos` sẽ đưa bộ đếm về 0 nếu
bạn muốn theo dõi restart mới cho sạch.

---

## 8. Còn lại

- [x] **A1**: Backup off-site Cloudflare R2 + retention 30 ngày — **hoạt động**.
- [x] **A1**: Diễn tập restore từ bản off-site — **PASS** (6 tiêu chí, integrity OK).
- [x] **A1**: Cron restore drill hàng tháng + cảnh báo khi FAIL — **đã kiểm chứng đường lỗi**.
- [x] **A3**: Dọn 84 MB backup thủ công → archive 12 MB trên R2 (`backups/` 128 MB → 44 MB).
- [ ] **A1**: Đặt `ALERT_WEBHOOK_URL` (Zalo OA / Telegram) để nhận cảnh báo ra ngoài VPS.
- [x] **A4**: Watchdog theo dõi cả app + gateway, health check thật, cảnh báo chống spam — **đã kiểm chứng**.
- [ ] **B1**: Export + drop bảng chết `keg_transactions_log_old` (54k dòng, 7.1MB) + VACUUM.

---

## 10. Giám sát & cảnh báo (A4)

Watchdog cũ (`beerpos-watchdog.sh`) chỉ kiểm `beer-pos` qua `pm2 status`, tự restart mà
**không báo gì**, và **không biết gateway tồn tại**. App chết lúc 2h sáng thì tự sống lại
nhưng không ai biết nó từng chết.

Đã thay bằng bản mở rộng:

| Trước | Sau |
|---|---|
| Chỉ `beer-pos` | Cả `beer-pos` (3000) **và** `beerpos-zalo-gateway` (3100) |
| Chỉ đọc `pm2 status` | Thêm **HTTP health check** — `online` vẫn có thể treo, không trả lời |
| Im lặng | `ALERT` qua `ALERT_WEBHOOK_URL` + log |
| Cảnh báo lặp mỗi 5 phút | **Cooldown 3600s** cho cùng sự cố |
| Marker không bao giờ xoá | Marker tự xoá khi sự cố hết → lỗi lại báo ngay |

### Kiểm chứng bằng shim, không chỉ đọc code (`test-watchdog.sh`)

Giả lập `pm2`/`curl` trong `PATH` tạm (không đụng PM2 thật):

```
=== 1. gateway "treo" (health 000) ===
[2026-12-14 05:09:46] beerpos-zalo-gateway online nhung health=000 -> restart

=== 2. Log ghi nhan su co? ===
OK: phat hien gateway treo

=== 3. Marker canh bao ===
OK: marker health-beerpos-zalo-gateway ton tai

=== 4. Chong spam (chay lai) ===
so canh bao truoc=1 sau=1
OK: da chong spam (cooldown)

=== 5. Su co het -> marker xoa ===
OK: marker da xoa khi health tro lai binh thuong
```

> Lưu ý khi thao tác: ghi file qua SSH từ Windows dễ làm hỏng line endings
> (`\r` chen vào cuối dòng, gây `$'\r': command not found`). Cách an toàn là
> **base64** — encode nội dung LF rồi `base64 -d` trên server.
> Một lần tôi lỡ chạy `tr -d "\r"` (shell hiểu là xoá chữ `r`) làm hỏng script;
> đã khôi phục từ bản `.bak` ngay lập tức.

---

## 9. Chiến lược backup: vì sao vẫn giữ bản local

Đã cân nhắc bỏ bản local để tiết kiệm đĩa, nhưng **giữ** vì lý do độc lập khi sự cố —
không phải vì tốc độ (chênh lệch thật chỉ 2–4 giây: tải 1.6 MB + giải nén, không đáng kể
với DB 11 MB).

Mô hình hiện tại là **3-2-1**: DB live + bản local + R2, trên 2 loại phương tiện,
1 bản off-site.

| Thành phần | Dung lượng | Được quản lý bởi |
|---|---|---|
| `database_*.sqlite.gz` (7 bản) | 11 MB | `server-backup.sh` (xoay vòng 7) |
| `db_*.sqlite` (3 bản thô) | 33 MB | `server-backup.sh` (xoay vòng) |
| `r2:beerpos-backups/` | 30 ngày | `server-backup.sh` |
| `r2:beerpos-backups/archive/` | **vĩnh viễn** | `archive-backup-junk.sh` |

### Điểm mong manh đã xác định

`deploy.sh` chạy `git reset --hard` mỗi lần deploy, và `backups/` **không** nằm trong
`PRESERVE_DIRS`. Nó an toàn *chỉ vì* `backups/` có trong `.gitignore` (git reset không
xoá file untracked). Nếu ai đó sửa `.gitignore` hoặc thêm `git clean -fdx` vào deploy
thì mất sạch. Có bản local + R2 thì rủi ro này được chia đôi.

### Archive 84 MB backup thủ công (`scripts/ops/archive-backup-junk.sh`)

`backups/` chứa 32 file đặt tay từ tháng 9–11 (`database.sqlite.pre-debtreset...bak`,
`db-before-merge-...sqlite`, 22 file `-wal`/`-shm` mồ côi). Không script nào quản lý và
**không bản nào nằm trên R2** — vừa chiếm đĩa vừa không được bảo vệ.

Quy trình an toàn: kiểm `integrity_check` từng file → nén `tar.gz` → upload `archive/`
(giữ vĩnh viễn, không theo retention 30 ngày) → **tải lại và băm sha256** để xác minh →
chỉ xoá local khi khớp tuyệt đối.

```
32 file / 84 MB  ->  1 file 12 MB trên R2
backups/         :  128 MB -> 44 MB
sha256 verify    :  OK
```

Xác minh độc lập (`verify-archive.sh`): tải lại từ R2, giải nén 32 mục, mở thử
`pre_cleanup_20261113_101553.sqlite` → `integrity: ok`, 68 bảng, 917 sales,
dữ liệu mới nhất 2026-11-13.

> Hai bug phát hiện khi chạy thật (đáng ghi lại):
> `PRAGMA integrity_check LIMIT 3` không hợp lệ với SQLite → mọi file bị báo hỏng sai;
> R2 **không hỗ trợ** `rclone hashsum` server-side ("hash type not supported") → phải
> tải file về và tự băm.
- [x] **A4**: Cron health-check nhẹ + cảnh báo khi fail liên tiếp.
  `beerpos-watchdog.sh` (`*/5 * * * *`) giám sát `beer-pos:3000` + `beerpos-zalo-gateway:3100`
  (HTTP `/health`, RAM, PM2), cooldown cảnh báo 1h. Cảnh báo ra ngoài VPS cần webhook:
  đặt `ALERT_WEBHOOK_URL` trong `/etc/default/beerpos-backup`.
- [x] **B1**: Export + drop bảng chết `keg_transactions_log_old` (54k dòng, 7.1MB) + VACUUM.
  DB `11 MB -> 4.0 MB`; integrity `ok`, không vi phạm FK, dữ liệu nghiệp vụ nguyên vẹn.
  Bản lưu vĩnh viễn trên `r2:beerpos-backups/archive/` (SQL của bảng + full DB để rollback).
  Script: `scripts/ops/drop-dead-table.sh` (có `--dry-run`).
- [ ] **C1**: Rotate secret nếu `.env.production` từng chứa giá trị thật.
- [x] *(tuỳ chọn)* `pm2 reset beer-pos` -- bộ đếm restart đã về 0.
