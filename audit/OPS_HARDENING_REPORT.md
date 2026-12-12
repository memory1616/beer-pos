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

## 2. Backup off-site (A1) — SCRIPT XONG, CẦN BẠN CẤP QUYỀN OAUTH

### Đã làm — `scripts/server-backup.sh` → `/usr/local/bin/server-backup.sh`

```bash
OFFSITE_REMOTE=${OFFSITE_REMOTE:-gdrive}
OFFSITE_DIR=${OFFSITE_DIR:-beerpos-backups}
OFFSITE_KEEP_DAYS=${OFFSITE_KEEP_DAYS:-30}
rclone copy "$BACKUP_FILE" "${OFFSITE_REMOTE}:${OFFSITE_DIR}/" --no-traverse
rclone delete "${OFFSITE_REMOTE}:${OFFSITE_DIR}/" --min-age "${OFFSITE_KEEP_DAYS}d"
```

Nguyên tắc: **offsite lỗi không được làm fail backup local** (chỉ log WARN).

### Kết quả chạy thật (2026-12-12 07:26 UTC)

```
Backup SUCCESS: backups/database_20261212_072603.sqlite.gz (1.6M) in 2s
Removing old backup: database_20261205_160001.sqlite.gz
Uploading to gdrive:beerpos-backups/...
ERROR : Failed to copy: googleapi: Error 403: Service Accounts do not have
        storage quota. ... storageQuotaExceeded
WARN: offsite upload FAILED (local backup still intact)
Total backups retained: 7
```

### Vấn đề còn lại

`rclone config` đang là:

```
gdrive  type=drive  scope=drive.file  service_account_file=YES
```

**Service Account của Google không có storage quota** — không thể ghi vào Drive cá nhân.
Hai hướng hợp lệ:

1. **OAuth tài khoản thật (khuyến nghị)** — chạy `rclone config` trên máy có trình duyệt,
   tạo remote `gdrive` ở chế độ `drive` + OAuth, copy `~/.config/rclone/rclone.conf` lên VPS.
   Dung lượng tính vào quota 15GB của tài khoản.
2. **Shared Drive** — thêm `team_drive = <id>` + scope `drive`; SA ghi được vào Shared Drive.

Chưa làm được vì cần đăng nhập Google trong trình duyệt (thao tác của bạn).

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

- [ ] **A1**: Cấu hình OAuth/Shared Drive cho `gdrive:` rồi chạy lại backup để xác nhận upload.
- [ ] **A1**: Diễn tập restore từ bản backup offsite (sau khi upload chạy được).
- [ ] **A4**: Cron health-check nhẹ + cảnh báo Zalo OA khi fail liên tiếp.
- [ ] **B1**: Export + drop bảng chết `keg_transactions_log_old` (54k dòng, 7.1MB) + VACUUM.
- [ ] **C1**: Rotate secret nếu `.env.production` từng chứa giá trị thật.
- [ ] *(tuỳ chọn)* `pm2 reset beer-pos` để đưa bộ đếm restart 409 về 0.
