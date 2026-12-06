# DECISION-01 — PRODUCTION READINESS (PHASE 1)

> Ngay: 2026-12-06
> Trang thai: CHUA DEPLOY — cho chu du an phe duyet.
> Pham vi: D:\Beer (BeerPOS) + D:\BeerZaloHub (BeerZaloHub)

---

## 1. Tong quan readiness

| Hang muc | Trang thai | De deploy? |
|---|---|---|
| BeerPOS — code P0 | Code + tests xong | Sau khi phe duyet |
| BeerPOS — Nginx (BP-SEC-06) | Cau hinh DE XUAT | CAN kiem tra thu cong + phe duyet |
| BeerZaloHub — code P0 | Code + tests xong | Sau khi phe duyet |
| Migration | KHONG co migration moi | — |
| Secret rotation | KHONG can | — |
| Rollback plan | Co, ben duoi | — |

KHONG co thay doi nao duoc ap dung vao production trong phien lam viec nay.

---

## 2. Backup plan (truoc moi thay doi production)

### 2.1 BeerPOS

```bash
# tren may POS / server BeerPOS
cd /opt/beerpos            # adjust theo deployment that
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p backups/pre-decision01-$STAMP

# 1. Copy database (SQLite online backup - an toàn, khong can dung dich vu)
sqlite3 data/beerpos.sqlite ".backup 'backups/pre-decision01-$STAMP/beerpos.sqlite'"

# 2. Copy config + .env
cp .env backups/pre-decision01-$STAMP/.env
cp -r config backups/pre-decision01-$STAMP/config 2>/dev/null || true

# 3. Ghi lai commit dang chay
git rev-parse HEAD > backups/pre-decision01-$STAMP/HEAD.txt
git status --short >> backups/pre-decision01-$STAMP/HEAD.txt

# 4. Kiem tra file backup doc duoc
ls -lh backups/pre-decision01-$STAMP/
sqlite3 backups/pre-decision01-$STAMP/beerpos.sqlite "PRAGMA integrity_check;"
```

Yeu cau: `PRAGMA integrity_check` phai tra `ok`. Neu khong — dung, khong deploy.

### 2.2 BeerZaloHub

```bash
cd /opt/beerzalo-hub
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p backups/pre-decision01-$STAMP

# 1. Database (Postgres hoac SQLite tuy deploy)
# Postgres:
pg_dump -Fc -d "$DATABASE_URL" -f backups/pre-decision01-$STAMP/db.dump
# SQLite:
# sqlite3 data/hub.sqlite ".backup 'backups/pre-decision01-$STAMP/hub.sqlite'"

# 2. Config + secret
cp .env backups/pre-decision01-$STAMP/.env

# 3. Commit + branch
git rev-parse HEAD > backups/pre-decision01-$STAMP/HEAD.txt
git branch --show-current >> backups/pre-decision01-$STAMP/HEAD.txt
```

### 2.3 Luu y ve du lieu cong no

`debt_transactions` la append-only SSOT cua BeerPOS. KHONG sua, KHONG
migration, KHONG rebuild trong Phase 1. Backup phai bao gom toan bo database.
`BeerZaloHub` chi doc mirror + ghi notification jobs — khong duoc dung vao
debt ledger.

---

## 3. Rollback plan (theo tung finding)

### 3.1 Rollback tong quat (khong viet code)

```bash
# BeerPOS
cd /opt/beerpos
pm2 list                       # xac nhan process
git stash list                 # KHONG reset - giu nguyen uncommitted
# restore file tu backup tar:
tar -xzf backups/pre-decision01-$STAMP/src.tar.gz -C /opt/beerpos
pm2 reload beerpos --update-env
pm2 logs beerpos --lines 50
```

Quy tac: KHONG `git reset --hard`, KHONG `git checkout .`, KHONG `git clean`.
Uncommitted files cua chu du an phai duoc bao ton nguyen ven.

### 3.2 Rollback theo finding

| Finding | Rollback | Ghi chu |
|---|---|---|
| BP-SEC-01 | restore `server.js`, xoa `middleware/api-gate.js` | `pm2 reload` |
| BP-SEC-02 | restore `routes/api/backup.js`, xoa `middleware/backup-guard.js` | `pm2 reload` |
| BP-SEC-03 | restore `routes/api/backup.js` | `pm2 reload` |
| BP-SEC-04 | restore `routes/api/sync.js`, xoa `middleware/sync-guard.js` | `pm2 reload` |
| BP-SEC-05 | restore `routes/api/settings.js` | `pm2 reload` |
| BP-SEC-06 | comment `location ^~ /api/`, `nginx -t && systemctl reload nginx` | KHONG restart Node |
| HZ-SEC-01 | revert `src/notifications/job-processor.js` + `states.js` | `pm2 reload hub` |
| HZ-SEC-03 | revert `zca-adapter.js` | restart connector |
| HZ-SEC-04 | revert `apps/zalo-connector/src/server/index.js` | restart connector |

### 3.3 Rollback khi daemon khong len

```bash
pm2 logs <app> --lines 100 --nostream
pm2 restart <app>
# neu van loi:
cp backups/pre-decision01-$STAMP/<file> <path>
pm2 reload <app>
```

---

## 4. Check-list trien khai BeerPOS

| # | Buoc | Lenh | Ky vong |
|---|---|---|---|
| 1 | Backup | §2.1 | `integrity_check` = ok |
| 2 | Ghi lai trang thai | `git rev-parse HEAD` | ghi nhan |
| 3 | Pull/commit code P0 | theo quyet dinh cua chu du an | code len production branch |
| 4 | KHONG migration | — | khong co lenh `npm run migrate` |
| 5 | Restart Node | `pm2 reload beerpos --update-env` | status `online` |
| 6 | Health check | `curl -sS https://<domain>/api/ping` | 200 |
| 7 | Public allowlist | `curl -sS https://<domain>/api/discover` | 200 |
| 8 | Anonymous blocked | `curl -sS https://<domain>/api/customers` | 401 |
| 9 | Admin-only blocked cho driver | `curl -sS -H "Cookie: <driver-session>" .../api/settings` | 403 |
| 10 | Admin OK | `curl -sS -H "Cookie: <admin-session>" .../api/settings` | 200, secret = `[REDACTED]` |
| 11 | Backup download | admin session, ten file backup that | 200 + file hop le |
| 12 | Backup traversal | `.../api/backup/download/../../etc/passwd` | 400 |
| 13 | Restore blocked | admin session `POST .../api/backup/restore` | 403 `HTTP_RESTORE_DISABLED` |
| 14 | PWA van hoat dong | mo app tren may POS, tao ban ghi | ghi thanh cong |
| 15 | Offline sync van hoat dong | tat mang, ghi 1 ban | dong bo lai khi online |
| 16 | Driver app van hoat dong | dang nhap driver, xem ban ghi | OK |
| 17 | Logs | `pm2 logs beerpos --lines 50` | khong co loi |

### 4.1 Test plan cho Nginx (BP-SEC-06)

File: `deploy/nginx/proposed/beerpos-public-api-block.proposed.conf`

| # | Buoc | Ky vong |
|---|---|---|
| 1 | `nginx -t` | syntax OK |
| 2 | `cp` file vao `/etc/nginx/conf.d/` (co backup file cu) | — |
| 3 | `nginx -t` lai | syntax OK |
| 4 | `systemctl reload nginx` | khong downtime |
| 5 | `curl https://<domain>/api/ping` | 200 |
| 6 | `curl https://<domain>/api/discover` | 200 |
| 7 | `curl https://<domain>/api/customers` | 403 (nginx) hoac 401 (app) |
| 8 | `curl https://<domain>/api/backup/...` | 403 |
| 9 | `curl https://<domain>/api/settings` | 403 |
| 10 | `curl https://<domain>/api/sync/status` | 200 (PWA offline) |

Rollback: comment block `location ^~ /api/` → `nginx -t && systemctl reload nginx`.

---

## 5. Check-list trien khai BeerZaloHub

| # | Buoc | Ky vong |
|---|---|---|
| 1 | Backup | §2.2 | file ton tai |
| 2 | Xac nhan branch | `git branch --show-current` | `feature/cp10-operational-cutover` hoac da merge theo chi danh |
| 3 | KHONG tu merge main | — | chu du an quyet dinh |
| 4 | Pull code P0 | — | — |
| 5 | KHONG migration | — | khong co lenh migration |
| 6 | Restart backend | `pm2 reload <hub-backend>` | online |
| 7 | Kill-switch OFF truoc | kiem tra config kill-switch | OFF |
| 8 | Restart connector | `pm2 reload <zalo-connector>` | online |
| 9 | KHONG gui Zalo that | — | xac nhan khong co job that |
| 10 | Verify kill-switch | logs khong co `restoreSession` khi OFF | — |
| 11 | Verify stdout | `pm2 logs <zalo-connector> --lines 200 | grep -Ei "cookie|uid|session"` | KHONG co output raw |
| 12 | Verify mapping fail-closed | job test voi mapping doi | outcome `skipped` + `MAPPING_CHANGED` |
| 13 | KHONG replay job cu | — | — |
| 14 | KHONG doi mapping production | — | — |

---

## 6. Rui ro con lai (residual risk) sau Phase 1

| # | Rui ro | Muc do | Bien phong |
|---|---|---|---|
| R1 | `/api/sync/*` van public (khong can session) | CAO | Whitelist entity (BP-SEC-04) + Nginx IP restriction (BP-SEC-06 file allowlist). PWA offline buoc phai goi duoc. |
| R2 | `/api/auth/me` public | Trung binh | Chi tra thong tin user cua session neu co; endpoint doc, khong mutate. |
| R3 | Secret trong `settings` co the key khong khop pattern | Trung binh | Bo sung pattern khi phat hien setting moi; audit danh sach key moi. |
| R4 | Backup file luu plain tren dia, khong ma hoa | Trung binh | Da ghi nhan; Phase sau can Ky so + rotation. |
| R5 | `ALLOW_HTTP_RESTORE=true` se mo lai rui ro restore | Cao | KHONG bat o production. Runbook offline SSH la con duy nhat. |
| R6 | Nginx public van expose API doc cho user da dang nhap | Trung binh | Can xem lai sau khi deploy BP-SEC-06. |
| R7 | Job `MAPPING_CHANGED` bi skip — can operator xu ly | Trung binh | Phase 3 se bo sung CLI; hien tai doc audit log. |
| R8 | `zca-js` doi ten option `logging` o phien ban sau | Thap | Kiem tra lai khi nang cap thu vien. |
| R9 | `zca-js` la API khong chinh thuc cua Zalo | CAO (da bi chap nhan) | Manual Group Relay la fallback. Quyet dinh kien truc B.4 da chap nhan. |
| R10 | Kill-switch OFF lam mat session da luu | Thap (mong muon) | Can QR lai khi bat lai switch. |

---

## 7. Buoc tiep theo can chu du an quyet dinh

1. Phe duyet deploy Phase 1 P0 (BeerPOS + BeerZaloHub).
2. Quyet dinh ve BP-SEC-06: ap dung config Nginx de xuat hay chua.
3. Quyet dinh ve `/api/sync/*`: giu public hay them IP whitelist.
4. Quyet dinh ve `ALLOW_HTTP_RESTORE`: xac nhan KHONG bat o production.
5. Neu duyet — phat hien phase 2 (P1 business correctness) va phase 3 (OPS reliability).

Khong tu chuyen sang Phase 2/3. Khong deploy. Khong restart production.
