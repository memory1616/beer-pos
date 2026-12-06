# DECISION-01 — PROGRESS (PHASE 1)

> Ngày: 2026-12-06
> Phạm vi: D:\Beer (BeerPOS) + D:\BeerZaloHub (BeerZaloHub)

---

## Trạng thái tổng quan

| Hạng mục | Trạng thái |
|---|---|
| BP-SEC-01 Anonymous API mutation | DONE |
| BP-SEC-02 Backup path traversal | DONE |
| BP-SEC-03 Restore khong xac thuc | DONE |
| BP-SEC-04 SQL injection qua entity | DONE |
| BP-SEC-05 Settings lo secret | DONE |
| BP-SEC-06 Public Nginx proxy | PROPOSED (khong ap dung production) |
| HZ-SEC-01 Mapping doi khi job queued | DONE |
| HZ-SEC-03 zca-js logging bypass redaction | DONE |
| HZ-SEC-04 Startup restore + keep-alive bo qua kill-switch | DONE |

Phase 1 da HOAN TAT. KHONG tu chuyen sang Phase 2, KHONG deploy.

---

## BP-SEC-01 — Anonymous API mutation

**Root cause.** `middleware/permissions.js` chi chan DRIVER. `apiGuard` xem
`role === null` (anonymous) la "khong phai DRIVER" nen request di qua. 25+ router
admin duoc mount trong `server.js` ma KHONG co `requireAuth`. `optionalAuth`
khong bao gio tra 401.

**Changed files.**
- `middleware/api-gate.js` (MOI) — cong xac thuc tap trung, fail-closed.
- `server.js` — them `requireApiSession` vao chuoi `/api`, them require.
- `routes/api/backup.js` — `requireApiAdmin` tren download + restore.
- `routes/api/settings.js` — secret duoc che (BP-SEC-05).

**Fix.** Cong `requireApiSession` duoc mount SAU `optionalAuth`/`apiGuard`:

- Moi `/api/*` yeu cau phien dang nhap hop le.
- Allowlist PUBLIC tuong minh: `/api/ping`, `/api/discover`, `/api/auth/me`,
  `/api/sync/*` (prefix).
- Nhom ADMIN-ONLY `/api/backup/*` + `/api/settings/*` → 403 cho DRIVER,
  401 cho anonymous.
- `requireApiAdmin` de defense-in-depth tai router (backup download/restore).

**Regression test.** `tests/security/bp-sec-01-api-gate.test.js` (14 test).
RED: file khong ton tai → require that bai. GREEN: 14/14 pass.

**Test result.** PASS 14/14. Full suite BeerPOS: 121 suite / 2166 test PASS.

**Remaining risk.** `/api/sync/*` van public (xem PRODUCTION_READINESS).

**Deployment requirement.** Restart Node (PM2 reload). KHONG can migration,
KHONG can doi secret.

**Rollback.** `git revert` commit hoac restore `server.js` cu + xoa
`middleware/api-gate.js`.

---

## BP-SEC-02 — Backup path traversal

**Root cause.** `routes/api/backup.js`:
`path.join(BACKUP_DIR, req.params.file)` — khong kiem tra pham vi, nen
`../../etc/passwd` (va `../database.sqlite`) doc duoc bat ky file.

**Changed files.**
- `middleware/backup-guard.js` (MOI) — `isAllowedBackupName`, `resolveBackupFile`.
- `routes/api/backup.js` — download dung guard + `requireApiAdmin`.

**Fix.** Ba lop:
1. Ten file phai la "ten don": khong separator, khong null byte, khong `.`/`..`,
   chi ky tu `[A-Za-z0-9._-]`.
2. Whitelist duoi (`.db`, `.sqlite`) + tien to (`backup-`, `pre-restore-`,
   `database_`).
3. `path.resolve` + kiem tra nam trong `path.resolve(BACKUP_DIR)`; `fs.realpath`
   chan symlink tro ra ngoai.

Sai → 400 (khong phai 404, de phat hien cau hinh sai).

**Regression test.** `tests/security/bp-sec-02-03-backup.test.js`.
RED: module `middleware/backup-guard.js` khong ton tai. GREEN: 14/14 pass.

**Test result.** PASS 14/14.

**Remaining risk.** Backup file van nam tren dia may (khong ma hoa) — da ghi
nhan san.

**Deployment requirement.** Restart Node. KHONG can migration.

**Rollback.** Restore `routes/api/backup.js` cu + xoa `middleware/backup-guard.js`.

---

## BP-SEC-03 — Restore khong xac thuc

**Root cause.** `POST /api/backup/restore` khong co bat ky xac thuc nao.
Bat ky ai gui ten file backup deu chay `VACUUM INTO` ghi de database dang
chay → mat du lieu cong no.

**Changed files.**
- `middleware/backup-guard.js` (MOI) — co `ALLOW_HTTP_RESTORE` (mac dinh OFF).
- `routes/api/backup.js` — `requireApiAdmin` + gate + canonicalization.

**Fix.** Fail-closed theo 3 tang:
1. `requireApiAdmin` — chi ADMIN.
2. Gate `ALLOW_HTTP_RESTORE` — mac dinh OFF → 403 + `code: HTTP_RESTORE_DISABLED`
   + tro ve runbook offline. Chi bat bang env var, khong co duong HTTP nao bat.
3. Canonicalization nhu download.

**Regression test.** `tests/security/bp-sec-02-03-backup.test.js` (phan restore).
GREEN: 14/14 pass.

**Test result.** PASS 14/14.

**Remaining risk.** Neu admin bat `ALLOW_HTTP_RESTORE=true`, endpoint tro lai
nguy hiem nhu cu — phai co backup truoc + rollback (xem PRODUCTION_READINESS).

**Deployment requirement.** Restart Node. KHONG dung `ALLOW_HTTP_RESTORE` o
production neu khong can.

**Rollback.** Restore `routes/api/backup.js` cu.

---

## BP-SEC-04 — SQL injection qua entity

**Root cause.** `routes/api/sync.js`:
`const tableName = ENTITY_TO_TABLE[entity] || (entity + 's');` roi noi truc tiep
vao `SELECT updated_at FROM ${tableName} WHERE id = ?`. `/api/sync/push` hoan
toan KHONG validate entity.

**Changed files.**
- `middleware/sync-guard.js` (MOI) — `ALLOWED_SYNC_ENTITIES`,
  `SYNC_ENTITY_TO_TABLE`, `isAllowedSyncEntity`, `resolveSyncTable`.
- `routes/api/sync.js` — bo fallback, dung guard o ca `/push` va `/batch`.

**Fix.** Whitelist CUNG DIA (compile-time): `customer`, `product`, `sale`,
`expense`, `payment`, `keg_transaction`. `resolveSyncTable(entity)` tra
`null` neu entity la → reject, KHONG co fallback. Ten bang khong bao gio duoc
noi suy tu user input.

`ENTITY_TO_TABLE` (map rong) van con lai trong file nhung CHI dung cho duyet
danh sach bang khi `/pull` — khong phai noi suy ten bang tu input.

**Regression test.** `tests/security/bp-sec-04-sync-whitelist.test.js`.
RED: module khong ton tai. GREEN: 8/8 pass. Test kiem tra side effect:
so `app_users` khong doi, va entity hop le van duoc xu ly binh thuong.

**Test result.** PASS 8/8.

**Remaining risk.** Khong co — danh sach entity giu nguyen nghiep vu cu.

**Deployment requirement.** Restart Node.

**Rollback.** Restore `routes/api/sync.js` cu + xoa `middleware/sync-guard.js`.

---

## BP-SEC-05 — Settings lo secret

**Root cause.** `GET /api/settings` chay `SELECT * FROM settings` va tra toan
bo bang, gom `zalo_oa_access_token`, `zalo_oa_refresh_token`,
`zalo_oa_secret_key`, `telegram_bot_token`, secret Sepay/BeerZaloHub.
`GET /api/settings/:key` cung tra plaintext.

**Changed files.**
- `middleware/settings-redaction.js` (MOI) — `SECRET_KEY_PATTERNS`,
  `isSecretSettingKey`, `redactSettings`, `REDACTED_PLACEHOLDER`.
- `routes/api/settings.js` — redact o ca hai route doc.

**Fix.** Loc theo allowlist pattern (substring, case-insensitive): `secret`,
`api_key`, `apikey`, `token`, `password`, `passwd`, `private_key`,
`privatekey`, `credential`, `access_key`, `secret_key`. Gia tri secret duoc
CHE bang `[REDACTED]`; setting thuong giu nguyen. Route ghi van giu nguyen
(nghiep vu can viet secret).

**Regression test.** `tests/security/bp-sec-05-settings-redaction.test.js`.
GREEN: 10/10 pass. Test kiem tra side effect: secret probe khong xuat hien
trong body, setting thuong van dung gia tri.

**Test result.** PASS 10/10.

**Remaining risk.** Mot setting co ten chua kiem tra (vi du secret luu o key
khong chua pattern) van lo. Danh sach pattern nen bo sung khi phat hien
setting moi.

**Deployment requirement.** Restart Node. CAN nhac UI doc `/api/settings` co
the hien `[REDACTED]` thay gia tri that.

**Rollback.** Restore `routes/api/settings.js` cu.

---

## BP-SEC-06 — Public Nginx proxy

**Root cause.** Server block `biatuoitayninh.store` trong
`deploy/nginx/beerpos.conf` proxy TOAN BO `/` sang Node. Truoc BP-SEC-01, moi
API doc/ghi deu truy cap duoc tu Internet qua domain public.

**Changed files.**
- `deploy/nginx/proposed/beerpos-public-api-block.proposed.conf` (MOI).
- `deploy/nginx/proposed/beerpos-public-api-block.proposed.allowlist.conf` (MOI).

**Fix.** CHI tao cau hinh DE XUAT. KHONG sua Nginx production.
- Block `location ^~ /api/` tren domain public, chi cho phep
  `/api/ping`, `/api/discover`, `/api/auth/me`, `/api/sync/`.
- File allowlist: bien phong thay the — gioi han `/api/sync/` theo IP that
  (LAN POS + IP cloud server) + rate limit rieng.
- Test plan 10 buoc va rollback nam ngay trong file.

**Regression test.** Khong co (la cau hinh reverse proxy, khong phai code).
Verification = checklist curl trong test plan.

**Test result.** N/A (chua ap dung). Nguyen tac: KHONG ap dung vao production
truoc khi chu du an phe duyet.

**Remaining risk.** Domain public van expose API doc cho nguoi da dang nhap va
van expose `/api/sync/*` cho moi IP — xem PRODUCTION_READINESS §BP-SEC-06.

**Deployment requirement.** `nginx -t` → `systemctl reload nginx`. KHONG restart
Node.

**Rollback.** Comment block `location ^~ /api/` → `nginx -t && reload`.

---

## HZ-SEC-01 — Mapping doi nhung job dung conversation cu

**Root cause.** `src/notifications/job-processor.js` goi
`resolveNotificationTarget()` de kiem tra `sendable`, nhung lai gui tin nhung
bang `job.conversationId` (gia tri LUU LUC TAO JOB). Neu mapping bi doi
trong luc job con queued, tin nhan van duoc gui vao nhom CU.

**Changed files.**
- `src/notifications/job-processor.js` — kiem tra moi truoc provider call.
- `src/notifications/states.js` — them `NotificationErrorCode.MAPPING_CHANGED`
  + `SkipReason`.

**Fix.** Fail-closed tai thoi diem gui:
- So khớp `target.conversationId !== job.conversationId` → `markSkipped` voi
  `MAPPING_CHANGED`, ghi audit log (`warn`), tra `'skipped'`.
- KHONG gui vao nhom cu.
- KHONG tu chuyen job sang nhom moi.
- Khong ghi `in_flight` attempt (khong co gi duoc gui) → `countAttempts === 0`.

**Regression test.** `tests/hz-sec-01-mapping-changed.test.js`.
RED: outcome `accepted` thay vi `skipped`, provider da gui 1 tin.
GREEN: 3/3 pass. Test bao dam nhom CU va nhom MOI deu khong nhan tin.

**Test result.** PASS 3/3. Full suite BeerZaloHub backend: 1938/1938 PASS.

**Remaining risk.** Job bi skip can can operator xu ly thu cong (Phase 3 se
bo sung reconciliation CLI cho `outcome_unknown`, chua cho `skipped`).
Nguyen tac da duyet: KHONG tu chuyen sang nhom moi.

**Deployment requirement.** Restart BeerZaloHub (PM2 reload). KHONG can
migration (chi them hang so error code).

**Rollback.** `git revert` file `src/notifications/job-processor.js` +
`src/notifications/states.js`.

---

## HZ-SEC-03 — zca-js logging bypass Pino redaction

**Root cause.** `apps/zalo-connector/src/connector/zca-adapter.js` khoi tao
`new Zalo()` khong co option. `zca-js` tu in ra stdout bang logger rieng →
output do BYPASS redaction cua Pino → UID, cookie, session, noi dung tin
nhắn co the xuat hien trong stdout (journald, log shipper, ticket ho tro).

**Changed files.**
- `apps/zalo-connector/src/connector/zca-adapter.js` — `new Zalo({ logging: false })`
  o ca `loginWithQr()` va `restoreSession()`.

**Fix.** Truyen `{ logging: false }` cho MOI lan khoi tao `Zalo` (ca 2 noi).
Connector logger la thu duy duoc phep ghi, va no redact.

**Regression test.** `apps/zalo-connector/test/hz-sec-03-zca-logging.test.js`.
RED: `options.logging` undefined. GREEN: 4/4 pass. Test kiem tra truc tiep
CONSTRUCTOR OPTIONS cua thu vien — contract ma thu vien that su ton trong.

**Test result.** PASS 4/4. Connector suite: 229/229 PASS.

**Remaining risk.** Neu `zca-js` doi ten option `logging` o phien ban sau,
option bi bo qua. Nen kiem tra lai khi nang cap thu vien.

**Deployment requirement.** Restart connector (PM2 reload apps/zalo-connector).

**Rollback.** Restore `zca-adapter.js` cu.

---

## HZ-SEC-04 — Startup restore + keep-alive bo qua kill-switch

**Root cause.** `apps/zalo-connector/src/server/index.js`:
`restoreStoredSession()` va `startKeepAlive()` chay tu dong, khong co nguoi
trong vong lap, va KHONG kiem tra kill-switch. Switch OFF van co the
dang nhap lai session Zalo that va giu no song.

**Changed files.**
- `apps/zalo-connector/src/server/index.js` — `killSwitch` vao `restoreStoredSession`
  va `startKeepAlive`; truyen vao ca 2 noi goi trong `start()`.

**Fix.** Fail-closed:
- `restoreStoredSession()`: kiem tra `killSwitch.mayInitialiseRealSender()` TRUOC
  `facade.restoreSession()`. OFF → KHONG goi tai khoan Zalo that, tra
  `{ state: 'DISCONNECTED', reason: 'REAL_ACCOUNT_DISABLED', restored: false }`.
- `startKeepAlive()`: OFF → KHONG tao timer (tra `null`).
- Kill-switch THIEU → xem la OFF (mac dinh an toan).
- Job/queue khong sua, khong ton tai du lieu.

**Regression test.** `apps/zalo-connector/test/hz-sec-04-kill-switch-startup.test.js`.
RED: restore van chay (1 call) va timer van chay. GREEN: 8/8 pass.
Test con kiem tra 3 case: switch OFF, switch ON, va THIEU kill-switch.

**Cap nhat test hien huu.** `apps/zalo-connector/test/session-lifecycle.test.js`
khang dinh hanh vi CU (restore/keep-alive chay khi khong co kill-switch).
Da cap nhat de truyen kill-switch ro rang + them 2 test cho hanh vi OFF.

**Test result.** PASS 8/8. Connector suite 229/229. Backend 1938/1938.
Web (vitest): 11 file / 157 test PASS.

**Remaining risk.** Khi switch OFF, connector bat len nhung session khong
duoc restore → may POS phai QR lai khi bat lai switch. Day la hanh vi mong
muon.

**Deployment requirement.** Restart connector. KHONG can migration.

**Rollback.** Restore `apps/zalo-connector/src/server/index.js` cu.

---

## Kiem soat pham vi (scope)

### BeerPOS — file thay doi

- `server.js` (modified)
- `routes/api/backup.js` (modified)
- `routes/api/settings.js` (modified)
- `routes/api/sync.js` (modified)
- `middleware/api-gate.js` (new)
- `middleware/backup-guard.js` (new)
- `middleware/settings-redaction.js` (new)
- `middleware/sync-guard.js` (new)
- `tests/security/bp-sec-01-api-gate.test.js` (new)
- `tests/security/bp-sec-02-03-backup.test.js` (new)
- `tests/security/bp-sec-04-sync-whitelist.test.js` (new)
- `tests/security/bp-sec-05-settings-redaction.test.js` (new)
- `deploy/nginx/proposed/*.conf` (new)

### BeerZaloHub — file thay doi

- `src/notifications/job-processor.js` (modified)
- `src/notifications/states.js` (modified)
- `apps/zalo-connector/src/connector/zca-adapter.js` (modified)
- `apps/zalo-connector/src/server/index.js` (modified)
- `apps/zalo-connector/test/session-lifecycle.test.js` (modified)
- `apps/zalo-connector/test/hz-sec-03-zca-logging.test.js` (new)
- `apps/zalo-connector/test/hz-sec-04-kill-switch-startup.test.js` (new)
- `tests/hz-sec-01-mapping-changed.test.js` (new)
- `tests/phase2c-ordering.test.js` (modified — fixture conversationId)

### File untracked goc duoc BAO TON (khong dung)

BeerZaloHub: `.cp-a-*.sh` (11 file), `deploy/pm2/ecosystem.production*.cjs` (2 file).
Khong reset, khong checkout pha thay doi, khong merge.

---

## Chua lam (theo quyet dinh cua chu du an)

- KHONG deploy.
- KHONG restart production.
- KHONG migration production.
- KHONG doi production secret.
- KHONG doi production Nginx.
- KHONG doi mapping production.
- KHONG gui Zalo that.
- KHONG bat/tat worker production.
- KHONG replay job cu.
- KHONG sua du lieu cong no lich su.
- KHONG chuyen sang Phase 2 (P1) hay Phase 3 (OPS).
