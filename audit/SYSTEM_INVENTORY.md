# SYSTEM INVENTORY

> Audit 2026-12-12 · HEAD `f39bad0`.

## 1. Cấu trúc thư mục

| Thư mục | Nội dung | Ghi chú |
|---|---|---|
| `server.js` | Entry point | ~370 dòng |
| `routes/` | 53 file route (public + `api/`) | 464 endpoint |
| `routes/api/index.js` | Mount toàn bộ API + truyền middleware | Điểm vào API |
| `src/services/` | ~60 service nghiệp vụ | `index.js` 2363 dòng |
| `src/services/debt/` | 15 module công nợ | Ledger, payment, sepay, notify |
| `src/services/notify/` | Outbox, worker, provider | |
| `src/socket/` | Socket.IO server | |
| `src/jobs/` | Scheduler node-cron | |
| `src/http/` | Middleware HTTP tách khỏi server.js | `appMiddleware.js` |
| `src/deploy/` | Deploy webhook | |
| `middleware/` | 9 middleware bảo mật/quyền | |
| `database/` | Migration (`migration.js` + `migrations/*.js`) | |
| `public/` | 39 file JS + CSS + icons + service worker | PWA |
| `views/` | HTML trang | |
| `tests/` | 134 suite | DB riêng mỗi file |
| `deploy/` | Nginx, script deploy | `.env.production` **được track trong git** (xem SECURITY_AUDIT) |
| `beerpos-zalo-gateway/` | Gateway Zalo (git repo lồng) | Không thuộc test suite chính |
| `docs/` | Tài liệu, audit cũ, remediation | |
| `audit/` | Tài liệu audit này | Mới |

## 2. Điểm vào (entry points)

| Loại | Điểm vào |
|---|---|
| HTTP server | `server.js` → `app.listen(PORT, HOST)` |
| API | `routes/api/index.js` |
| Websocket | `src/socket/socketServer.js` |
| Scheduler | `src/jobs/scheduler.js` |
| Deploy webhook | `src/deploy/deployWebhook.js` (`/webhook/*`) |
| Sepay webhook | `routes/sepayWebhook.js` |
| CLI/script | `scripts/*` (smoke test, backup, ops) |

## 3. Database

| Thuộc tính | Giá trị |
|---|---|
| Engine | SQLite (better-sqlite3 9.x) |
| File | `database.sqlite` (~11 MB local), WAL mode |
| Migration | `database/migration.js` + `database/migrations/*.js` (đánh số, có `up`/`down`) |
| Bảng chính | sales, sale_items, customers, products, purchases, purchase_items, order_debts, debt_transactions, sepay_transactions, delivery_records, keg_transactions_log, expenses, auth_sessions, app_users, debt_notification_jobs … |
| Index | Phong phú trên bảng nóng; **`purchase_items` không có index nào** |

## 4. Test & CI

| Hạng mục | Trạng thái |
|---|---|
| Jest | 134 suite / 2255 test, `maxWorkers: 1`, DB riêng mỗi file |
| Lint | ESLint 8 (`.eslintrc.cjs`), sạch tại baseline |
| Type check | Không có (JavaScript thuần) |
| Build | Không có bước build (`build: echo 'No build step required'`) |
| E2E | Không có Playwright/Cypress; có supertest integration test |
| CI | `.github/workflows/` (xem PRODUCTION_READINESS) |

## 5. Cấu hình môi trường

`.env.example` khai báo: `NODE_ENV, PORT, HOST, TZ, ADMIN_DOMAIN, PUBLIC_DOMAIN, ADMIN_USER,
ADMIN_PASSWORD, SESSION_DURATION_MS, ALLOWED_ORIGINS, GITHUB_WEBHOOK_SECRET, DEPLOY_WEBHOOK_SECRET,
DISTRIBUTOR_NAME, IS_CLOUD_SERVER, CLOUD_MODE, CLOUD_DOMAIN, LOG_LEVEL`.

`deploy/.env.production` tồn tại và **được track trong git** (`git ls-files` xác nhận) mặc dù
`.gitignore` có dòng `deploy/.env.production` → file đã được add trước khi ignore → xem SECURITY_AUDIT.

## 6. Tài sản vận hành trong working tree (không track)

`database.sqlite` (DB thật local), `backups/`, `logs/`, `.env` — đều đã có trong `.gitignore`.
