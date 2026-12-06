# DECISION-01 — PROGRESS (PHASE 1 + PHASE 2)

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
| BP-BIZ-01 Payment ghi vong qua ledger | DONE (Phase 2) |
| BP-BIZ-02 Sua don khong atomic | DONE (Phase 2) |
| BP-BIZ-03 Dong bia thuong rieng bi bo sot | DONE (Phase 2) |
| BP-BIZ-04 Keg return `ReferenceError` | DONE (Phase 2) |
| BP-SYNC-01 `/api/sync/push` khong dedup | DONE (Phase 2) |
| BP-SYNC-02 SQL injection qua entity | CONFIRMED CLOSED (Phase 2) |

Phase 1 da HOAN TAT. Phase 2 (BeerPOS P1 business correctness) da HOAN TAT.
KHONG deploy, KHONG restart production.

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

---

# PHASE 2 — P1 BUSINESS CORRECTNESS (BeerPOS)

> Branch: `feature/decision-01-remediation`
> Plan: `docs/remediation/DECISION_01_PHASE2_PLAN.md`

Nguyen tac: "ledger la SSOT" — moi thay doi so du cong no phai di qua
`DebtLedgerService`/`DebtPaymentService`, KHONG ai ghi `customers.debt` truc tiep.

---

## BP-BIZ-01 — `POST /api/payments` ghi qua so cong no (ledger SSOT)

**Root cause.** `routes/api/payments.js` ghi thang vao bang `payments` + chay
`UPDATE customers SET debt = debt - ?` truc tiep. KHONG ghi `debt_transactions`.
→ So du tinh tu ledger ≠ `customers.debt`; moi thay toan cam tay khong sinh
job thong bao Zalo.

**Changed files.**
- `routes/api/payments.js` — delegate sang `DebtPaymentService.recordPayment()`.
- `tests/business/bp-biz-01-payment-ledger.test.js` (new).

**Fix.** `POST /api/payments` → `DebtPaymentService.recordPayment({ customerId,
amount, user, note, saleId, source })`. Service lo:
- ghi `debt_transactions` (append-only) + `syncMirror()` cap nhat `customers.debt`
  trong cung transaction;
- chan thanh toan VUOT so du (HTTP 400, code `OVERPAYMENT`);
- idempotency theo `idempotencyKey` (neu client gui trung);
- ghi audit log + tao outbox notification.

Response shape cu GIU NGUYEN (`success`, `newDebt`, `message`), bo sung
`transactionId`, `balanceBefore`, `balanceAfter`.

**Regression test.** `tests/business/bp-biz-01-payment-ledger.test.js` (6 test).
RED: 4 fail / 2 pass. GREEN: 6/6 pass.

**Test result.** PASS 6/6. Full suite BeerPOS (sau Task 1): 122 suite / 2172 test.

**Behavior change canh bao.** Thanh toan VUOT cong no truoc day tra 200 (so du
am), nay tra 400 `OVERPAYMENT` va so du KHONG doi.

**Deployment requirement.** Restart Node. KHONG can migration.

**Rollback.** `git revert` commit `3f97456`.

---

## BP-BIZ-02 — `PUT /api/sales/:id` validate TRUOC, atomic

**Root cause.** Handler `PUT /api/sales/:id` chay theo thu tu:
1. hoan kho cu (`UPDATE products SET stock = stock + ?`),
2. `DELETE FROM sale_items WHERE sale_id = ?`,
3. MOI resolve san pham → 400 "Khong tim thay san pham".

→ Request SAI (productId khong ton tai) lam MAT `sale_items` cu + lam SAI ton
kho, ROI 400. Ngoai ra KHONG co transaction bao quanh → loi giua chung (VD.
`INSERT sale_items` fail) lam ton kho va `sale_items` LE CH NHAU.

**Changed files.**
- `routes/api/sales.js` — restructure handler `PUT /:id`.
- `tests/business/bp-biz-02-sale-update-atomic.test.js` (new).

**Fix.**
- (a) Khoi "chu bi dong san pham moi" (resolve + validate gia) chuyen LEN TRUOC
  moi mutation. Resolve that bai → tra 400 ngay, chua dung gi.
- (b) Moi mutation gom vao `applyUpdate = db.transaction(() => {...})`:
  hoan kho, `DELETE sale_items`, tru kho + `INSERT sale_items`, cap nhat
  keg balance + `keg_stats`, cap nhat `sales`, cap nhat san luong thang.
- (c) Side-effect NGOAI DB (`socketServer.emit*`, `io.emit`,
  `DeliveryService.syncRecordWithSaleItems`, `DebtOrderIntegration`, 
  `RewardEngine.recordClaim`) chuyen SAU `applyUpdate()` — khong rollback duoc.

**Regression test.** `tests/business/bp-biz-02-sale-update-atomic.test.js`
(4 test). RED: 4/4 fail (ton kho bi hoan sai, `sale_items` bi xoa).
GREEN: 4/4 pass.

**Test result.** PASS 4/4. Full suite BeerPOS (sau Task 2): 123 suite / 2176 test.

**Deployment requirement.** Restart Node. KHONG can migration.

**Rollback.** `git revert` commit `734b836`.

---

## BP-BIZ-03 — Dong bia thuong rieng bi bo sot

**Root cause.** `computeOrderRewardPlan` them MOT DONG RIENG (`isRewardRow: true`)
khi khach co quyen loi thuong loai bia ma khach KHONG dat loai do. Vong loop ghep
trong `POST /api/sales` duyet `saleItems.forEach` (chi N dong goc) nen dong
thuong rieng khong bao gio duoc ghep → thuong khong duoc giao, ton kho khong bi
tru, `deliver_kegs` thieu.

**Changed files.**
- `routes/api/sales.js` — ghep theo `plan.items` voi bien dem rieng `baseIdx`.
- `tests/business/bp-biz-03-reward-row.test.js` (new).

**Fix.** `plan.items.forEach(...)`: dong `isRewardRow` → day vao `rewardExtraItems`;
dong thuong → ghep 1-1 voi `saleItems[baseIdx]` (chi dem dong goc).

**Regression test.** `tests/business/bp-biz-03-reward-row.test.js` (1 test).
RED: `rows.length` = 1 (thay vi 2). GREEN: 1/1 pass. Test kiem tra side effect:
dong thuong co `price=0`, `paid_quantity=0`, `reward_quantity=10`,
`delivered_quantity=10`, `reward_source='MONTHLY_BONUS'`; `deliver_kegs` = 15;
ton kho bia den tru 10.

**Test result.** PASS 1/1. Full suite BeerPOS (sau Task 3): 124 suite / 2177 test.

**Behavior change canh bao.** Don co duoc thuong loai bia khach KHONG dat se
THEM MOT DONG THUONG vao `sale_items` (truoc day bi bo sot) → `deliver_kegs` va
ton kho thay doi dung theo cong thuc.

**Deployment requirement.** Restart Node. KHONG can migration.

**Rollback.** `git revert` commit `46f3576`.

---

## BP-BIZ-04 — `POST /api/kegs/return` nem `ReferenceError`

**Root cause.** Handler goi `processReturn()` (da COMMIT) roi
`socketServer.emitKegUpdated(newState)` nhung `newState` CHUA BAO GIO duoc khai
bao trong handler nay → `ReferenceError` → HTTP 500 DU DB DA CAP NHAT →
UI tuong ton "that bai" nhung kho da doi.

**Changed files.**
- `routes/api/kegs.js` — khai bao `const newState = getKegState();` truoc khi emit.
- `tests/business/bp-biz-04-keg-return.test.js` (new).

**Fix.** `const newState = getKegState();` ngay sau `processReturn()` — giong
cac handler sibling (`/deliver`, `/collect`, `/import`, `/sell-empty`).

**Regression test.** `tests/business/bp-biz-04-keg-return.test.js` (2 test).
RED: HTTP 500. GREEN: 2/2 pass.

**Test result.** PASS 2/2. Full suite BeerPOS (sau Task 4): 125 suite / 2179 test.

**Deployment requirement.** Restart Node. KHONG can migration.

**Rollback.** `git revert` commit `824239b`.

---

## BP-SYNC-01 — `/api/sync/push` khong dedup theo `sync_id`

**Root cause.** `/api/sync/batch` co dedup 2 tang (RAM + bang `sync_dedup`), nhung
`/api/sync/push` — endpoint MA Service Worker (`public/sw.v2.js`) va
`public/sync.js` thuc te goi — KHONG co dedup. → Retry offline (mang chap,
server restart) ghi TRUNG sale/payment → sai ton kho, sai cong no.

**Changed files.**
- `routes/api/sync.js` — dedup 2 tang cho `/push`.
- `public/sw.v2.js` — gui `sync_id` on dinh (`sw-<item.id>`) + xoa item duplicate.
- `public/sync.js` — gui `sync_id` on dinh (`sw-<item.id>`) + xoa item duplicate.
- `tests/business/bp-sync-01-push-idempotency.test.js` (new).

**Fix.**
- Key dedup = `sync_id|entity|entity_id|action` (noi bang `|`) → cung `sync_id`
  cho hai entity khac nhau van duoc xu ly.
- Client CU (khong gui `sync_id`) → key = null → KHONG dedup, van xu ly binh thuong.
- Server tra them `duplicates: [{ index, entity, entity_id, sync_id }]`.
- Client xoa item khoi queue khi server bao `duplicates` (tranh retry vo han).

**Regression test.** `tests/business/bp-sync-01-push-idempotency.test.js` (4 test).
RED: 2/4 fail. GREEN: 4/4 pass.

**Test result.** PASS 4/4. Full suite BeerPOS (sau Task 5): 126 suite / 2183 test.

**Deployment requirement.** Restart Node + Service Worker cache phai duoc refresh
 tren may POS (client `sw.v2.js`/`sync.js` thay doi → version cache SW).

**Rollback.** `git revert` commit `3569ff0`.

---

## BP-SYNC-02 — CONFIRMED CLOSED (khong phai code moi)

BP-SYNC-02 (SQL injection qua `entity`) da duoc xu ly o Phase 1 (BP-SEC-04).
Task nay KHOANG lai hanh vi de chong regression.

**Regression test.** `tests/business/bp-sync-02-closed.test.js` (3 test).
GREEN: 3/3 pass — whitelist entity con nguyen, entity injection van bi tu choi
voi reason `invalid_entity`, `resolveSyncTable` tra `null` cho bang ngoai danh sach.

**Test result.** PASS 3/3. Full suite BeerPOS (sau Task 6): 127 suite / 2186 test.

---

## Tổng kết Phase 2 (BeerPOS)

| Finding | Commit | Test | Kết quả |
|---|---|---|---|
| BP-BIZ-01 | `3f97456` | bp-biz-01-payment-ledger.test.js (6) | PASS |
| BP-BIZ-02 | `734b836` | bp-biz-02-sale-update-atomic.test.js (4) | PASS |
| BP-BIZ-03 | `46f3576` | bp-biz-03-reward-row.test.js (1) | PASS |
| BP-BIZ-04 | `824239b` | bp-biz-04-keg-return.test.js (2) | PASS |
| BP-SYNC-01 | `3569ff0` | bp-sync-01-push-idempotency.test.js (4) | PASS |
| BP-SYNC-02 | (không đổi code) | bp-sync-02-closed.test.js (3) | PASS |

Tổng: 20 test Phase 2 mới, full suite 127 suite / 2186 test PASS.
KHÔNG migration. KHÔNG deploy.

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

### BeerPOS — file thay doi (Phase 2)

- `routes/api/payments.js` (modified — BP-BIZ-01)
- `routes/api/sales.js` (modified — BP-BIZ-02, BP-BIZ-03)
- `routes/api/kegs.js` (modified — BP-BIZ-04)
- `routes/api/sync.js` (modified — BP-SYNC-01)
- `public/sw.v2.js` (modified — BP-SYNC-01)
- `public/sync.js` (modified — BP-SYNC-01)
- `tests/business/bp-biz-01-payment-ledger.test.js` (new)
- `tests/business/bp-biz-02-sale-update-atomic.test.js` (new)
- `tests/business/bp-biz-03-reward-row.test.js` (new)
- `tests/business/bp-biz-04-keg-return.test.js` (new)
- `tests/business/bp-sync-01-push-idempotency.test.js` (new)
- `tests/business/bp-sync-02-closed.test.js` (new)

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
- KHONG chuyen sang Phase 3 (OPS) — Phase 3 la BeerZaloHub, pham vi khac repo.

> Ghi chu: Phase 2 (BeerPOS P1) da duoc trien khai tren branch
> `feature/decision-01-remediation` theo quyet dinh cua chu du an.
> Moi thay doi VAN CHUA duoc merge vao production branch va CHUA deploy.
