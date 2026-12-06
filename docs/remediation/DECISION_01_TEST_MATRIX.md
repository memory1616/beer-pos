# DECISION-01 — TEST MATRIX (PHASE 1)

> Ngay: 2026-12-06
> Pham vi: D:\Beer (BeerPOS) + D:\BeerZaloHub (BeerZaloHub)

---

## 1. Ma nhanh test

BeerPOS (jest): `tests/security/bp-sec-*.test.js`
BeerZaloHub (node:test): `tests/hz-sec-*.test.js`, `apps/zalo-connector/test/hz-sec-*.test.js`

---

## 2. Ma nhanh cac kiem tra an toan (co side effect)

| Ky tu | Y nghia |
|---|---|
| RED | Test FAIL truoc khi fix (chung minh ton tai loi) |
| GREEN | Test PASS sau khi fix |
| SIDE-EFFECT | Test kiem tra tac dong phu (khong chi status code) |
| MOCK-ONLY | Chi dung mock — KHONG du lam bang chung |

---

## 3. BeerPOS — TEST MATRIX

| Finding | Test file | Kiem tra | Loai | RED | GREEN | Side-effect? |
|---|---|---|---|---|---|---|
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/ping` | public allowlist | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/discover` | public allowlist | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/auth/me` | public allowlist | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/sync/status` | public allowlist | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/customers` | denied | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `POST /api/products` | denied | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `POST /api/sales` | denied | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `DELETE /api/customers/:id` | denied | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | DRIVER `GET /api/customers` | allowed | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | DRIVER `GET /api/backup/download/x.db` | 403 admin-only | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | DRIVER `GET /api/settings` | 403 admin-only | FAIL->PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | ADMIN `GET /api/settings` | allowed | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | ADMIN `GET /api/backup/download/x.db` | allowed (guard path) | PASS | PASS | Co |
| BP-SEC-01 | bp-sec-01-api-gate.test.js | Anonymous `GET /api/backup/download/x.db` | 401 | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/backup-ok.db` | allowed | PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/../database.sqlite` | 400 | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/..%2f..%2fdatabase.sqlite` | 400 | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/....//database.sqlite` | 400 | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download//etc/passwd` | 400 | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/backup-x.exe` | 400 (duoi sai) | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/random-name.db` | 400 (tien to sai) | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/sub/dir.db` | 400 (separator) | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/backup-<null>.db` | 400 (null byte) | FAIL->PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/pre-restore-x.sqlite` | allowed | PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | `download/database_x.db` | allowed | PASS | PASS | Co |
| BP-SEC-02 | bp-sec-02-03-backup.test.js | download khong doc file ngoai BACKUP_DIR | side-effect | FAIL->PASS | PASS | Co |
| BP-SEC-03 | bp-sec-02-03-backup.test.js | `POST /restore` anonymous | 401 | FAIL->PASS | PASS | Co |
| BP-SEC-03 | bp-sec-02-03-backup.test.js | `POST /restore` DRIVER | 403 | FAIL->PASS | PASS | Co |
| BP-SEC-03 | bp-sec-02-03-backup.test.js | `POST /restore` ADMIN, gate OFF | 403 HTTP_RESTORE_DISABLED | FAIL->PASS | PASS | Co |
| BP-SEC-03 | bp-sec-02-03-backup.test.js | `POST /restore` filename traversal | 400 (validate truoc gate) | FAIL->PASS | PASS | Co |
| BP-SEC-03 | bp-sec-02-03-backup.test.js | `POST /restore` khong ghi de database | side-effect | FAIL->PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `customer` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `product` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `sale` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `expense` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `payment` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `keg_transaction` | allowed | PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `app_users` (inject) | rejected | FAIL->PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity `users` | rejected | FAIL->PASS | PASS | Co |
| BP-SEC-04 | bp-sec-04-sync-whitelist.test.js | entity injection khong doi so `app_users` | side-effect | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings` che token | `[REDACTED]` | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings` che secret_key | `[REDACTED]` | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings` che password | `[REDACTED]` | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings` che api_key | `[REDACTED]` | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings` giu setting thuong | gia tri goc | PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings/:key` secret | `[REDACTED]` | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `GET /api/settings/:key` thuong | gia tri goc | PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | khong con chuoi secret trong body | side-effect | FAIL->PASS | PASS | Co |
| BP-SEC-05 | bp-sec-05-settings-redaction.test.js | `PUT /api/settings/:key` van ghi duoc | luu duoc | PASS | PASS | Co |
| BP-SEC-06 | (khong co) | reverse proxy config | checklist curl | N/A | PROPOSED | N/A |

---

## 3.1 BeerPOS — TEST MATRIX (PHASE 2 — P1 BUSINESS CORRECTNESS)

Ma nhanh test: `tests/business/bp-biz-*.test.js`, `tests/business/bp-sync-*.test.js`

| Finding | Test file | Kiem tra | Loai | RED | GREEN | Side-effect? |
|---|---|---|---|---|---|---|
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | thanh toan ghi `debt_transactions` | ledger SSOT | FAIL->PASS | PASS | Co |
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | `customers.debt` dong bo mirror | side-effect | FAIL->PASS | PASS | Co |
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | thanh toan VUOT cong no → 400, so du khong doi | chan overpay | FAIL->PASS | PASS | Co |
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | response shape giu nguyen (`success`, `newDebt`) | backward compat | PASS | PASS | — |
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | ghi 2 lan cung idempotency key → 1 but toan | idempotency | FAIL->PASS | PASS | Co |
| BP-BIZ-01 | bp-biz-01-payment-ledger.test.js | audit log + outbox notification | side-effect | FAIL->PASS | PASS | Co |
| BP-BIZ-02 | bp-biz-02-sale-update-atomic.test.js | productId sai → 400, `sale_items` CU con nguyen | validate truoc | FAIL->PASS | PASS | Co |
| BP-BIZ-02 | bp-biz-02-sale-update-atomic.test.js | productId sai → ton kho CU khong bi hoan | side-effect | FAIL->PASS | PASS | Co |
| BP-BIZ-02 | bp-biz-02-sale-update-atomic.test.js | sua don hop le → items thay the, ton kho dung | happy path | PASS | PASS | Co |
| BP-BIZ-02 | bp-biz-02-sale-update-atomic.test.js | loi giua chung → rollback ton kho + `sale_items` | atomic | FAIL->PASS | PASS | Co |
| BP-BIZ-03 | bp-biz-03-reward-row.test.js | dong thuong rieng `price=0`, `paid=0`, `reward=10` | reward row | FAIL->PASS | PASS | Co |
| BP-BIZ-03 | bp-biz-03-reward-row.test.js | `deliver_kegs` gom ca phan thuong (15) | side-effect | FAIL->PASS | PASS | Co |
| BP-BIZ-03 | bp-biz-03-reward-row.test.js | ton kho bia den tru 10 | side-effect | FAIL->PASS | PASS | Co |
| BP-BIZ-04 | bp-biz-04-keg-return.test.js | tra vo → HTTP 200 + balance giam dung | happy path | FAIL->PASS | PASS | Co |
| BP-BIZ-04 | bp-biz-04-keg-return.test.js | tra vo → KHONG 500 (khong `ReferenceError`) | regression | FAIL->PASS | PASS | — |
| BP-SYNC-01 | bp-sync-01-push-idempotency.test.js | gui trung `sync_id` → lan 2 `duplicates` | idempotency | FAIL->PASS | PASS | Co |
| BP-SYNC-01 | bp-sync-01-push-idempotency.test.js | duplicate khong doi du lieu | side-effect | FAIL->PASS | PASS | Co |
| BP-SYNC-01 | bp-sync-01-push-idempotency.test.js | client CU khong gui `sync_id` → van xu ly duoc | backward compat | PASS | PASS | — |
| BP-SYNC-01 | bp-sync-01-push-idempotency.test.js | cung `sync_id`, entity khac → khong duplicate | phan bi key | PASS | PASS | — |
| BP-SYNC-02 | bp-sync-02-closed.test.js | whitelist entity con nguyen | regression | PASS | PASS | — |
| BP-SYNC-02 | bp-sync-02-closed.test.js | entity injection → `invalid_entity` | regression | PASS | PASS | Co |
| BP-SYNC-02 | bp-sync-02-closed.test.js | `resolveSyncTable` null cho bang ngoai danh sach | unit | PASS | PASS | — |

---

## 4. BeerZaloHub — TEST MATRIX

| Finding | Test file | Kiem tra | Loai | RED | GREEN | Side-effect? |
|---|---|---|---|---|---|---|
| HZ-SEC-01 | hz-sec-01-mapping-changed.test.js | mapping doi -> outcome `skipped` | FAIL->PASS | PASS | Co |
| HZ-SEC-01 | hz-sec-01-mapping-changed.test.js | nhom CU khong nhan tin | side-effect | FAIL->PASS | PASS | Co |
| HZ-SEC-01 | hz-sec-01-mapping-changed.test.js | nhom MOI khong nhan tin | side-effect | FAIL->PASS | PASS | Co |
| HZ-SEC-01 | hz-sec-01-mapping-changed.test.js | errorCode = MAPPING_CHANGED | FAIL->PASS | PASS | Co |
| HZ-SEC-03 | hz-sec-03-zca-logging.test.js | `loginWithQr` truyen `logging: false` | contract thu vien | FAIL->PASS | PASS | Co (constructor options) |
| HZ-SEC-03 | hz-sec-03-zca-logging.test.js | `restoreSession` truyen `logging: false` | contract thu vien | FAIL->PASS | PASS | Co |
| HZ-SEC-03 | hz-sec-03-zca-logging.test.js | khong co Zalo instance nao thieu `logging` | FAIL->PASS | PASS | Co |
| HZ-SEC-03 | hz-sec-03-zca-logging.test.js | stdout khong chua UID/cookie/session | side-effect | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | switch OFF -> khong `restoreSession` | side-effect | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | switch OFF -> khong tao keep-alive timer | side-effect | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | switch ON -> restore chay | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | switch ON -> timer chay | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | thieu kill-switch -> fail-closed | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | restart -> van fail-closed | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | runtime -> van fail-closed | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | hz-sec-04-kill-switch-startup.test.js | state = REAL_ACCOUNT_DISABLED | FAIL->PASS | PASS | Co |
| HZ-SEC-04 | session-lifecycle.test.js | restore/keep-alive co kill-switch ro rang | cap nhat | N/A | PASS | Co |

---

## 5. Regression toan bo

| Repo | Suite | Command | Result |
|---|---|---|---|
| BeerPOS | security (4 file) | `npx jest tests/security` | 4 suite / 46 test PASS |
| BeerPOS | business (Phase 2, 7 file) | `npx jest tests/business` | 7 suite / 37 test PASS |
| BeerPOS | toan bo | `npx jest` | 127 suite / 2186 test PASS |
| BeerZaloHub | connector | `node --test apps/zalo-connector/test` | 229 test PASS |
| BeerZaloHub | backend | `node --test tests` | 1938 test PASS |
| BeerZaloHub | web | `npx vitest run` (apps/web) | 11 file / 157 test PASS |

Khong co test bi bo, skip, hay `.only` de "cho xanh".

---

## 6. Phan tich side effect (khong chi status code)

Yeu cau cua chu du an: khong duoc tuyen PASS khi test chi dung mock ma chua
kiem tra side effect quan trong. Cac side effect da duoc kiem tra:

| Side effect | Test | Cach kiem tra |
|---|---|---|
| File ngoai `BACKUP_DIR` khong doc duoc | bp-sec-02-03 | Doc file that nam ngoai thu muc va assert 400 |
| Database khong bi ghi de boi restore | bp-sec-02-03 | So row `app_users` truoc/sau bang nhau |
| Injection khong doi so row `app_users` | bp-sec-04 | COUNT truoc/sau bang nhau |
| Secret khong con trong response body | bp-sec-05 | `expect(body).not.toContain(secretValue)` |
| Setting thuong giu nguyen gia tri | bp-sec-05 | `expect(body.value).toBe('abc')` |
| Tin nhan khong gui vao nhom CU | hz-sec-01 | `sentMessages` empty cho `conv-1` |
| Tin nhan khong tu chuyen sang nhom moi | hz-sec-01 | `sentMessages` empty cho `conv-2` |
| Job skip khong ghi attempt | hz-sec-01 | `countAttempts === 0` |
| Khong co account Zalo that khi switch OFF | hz-sec-04 | `restoreSession` mock `calls.length === 0` |
| Khong co timer keep-alive khi switch OFF | hz-sec-04 | `clearInterval` called / timer null |
| zca-js khong log | hz-sec-03 | Assert `options.logging === false` tren moi `new Zalo()` |

---

## 7. Test chua the (Phase 2/3) — chua phai loi Phase 1

| Yeu cau | Finding | Trang thai |
|---|---|---|
| Duplicate sync push (idempotency) | BP-SYNC-01 | DONE (Phase 2) |
| PUT sale rollback | BP-BIZ-02 | DONE (Phase 2) |
| Reward-only row | BP-BIZ-03 | DONE (Phase 2) |
| Payment ledger consistency | BP-BIZ-01 | DONE (Phase 2) |
| Keg return successful response | BP-BIZ-04 | DONE (Phase 2) |
| Connector unavailable classification | HZ-OPS-01 | Phase 3 |
| ZcaApiError classification | HZ-OPS-02 | Phase 3 |
| Session expired classification | HZ-OPS-02 | Phase 3 |
| Outcome unknown reconciliation | HZ-OPS-03/04/05/06 | Phase 3 |

---

## 8. Hanh dong tiep theo

Khong tu chuyen sang Phase 2. Cho chu du an xem `DECISION_01_PROGRESS.md` va
`DECISION_01_PRODUCTION_READINESS.md` truoc khi quyet dinh.
