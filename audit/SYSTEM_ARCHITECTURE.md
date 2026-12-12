# SYSTEM ARCHITECTURE

> Audit 2026-12-12 · HEAD `f39bad0`. Sơ đồ dựa trên đọc code thực tế, không phải tài liệu cũ.

## 1. Sơ đồ tầng

```
┌────────────────────────── Trình duyệt ──────────────────────────┐
│ Admin UI (views/*.html + public/js/*.js)                          │
│ Driver portal (PWA, service worker public/sw*.js)                 │
│ Landing page                                                     │
│ Socket.IO client (realtime)                                       │
└───────────────────────────────┬──────────────────────────────────┘
                                │ HTTP / WS  (Nginx → Node)
┌───────────────────────────────▼──────────────────────────────────┐
│ server.js                                                        │
│  helmet (CSP) → CORS → rate-limit → requestLogger                 │
│  deploy webhook /webhook/*                                       │
│  static + PWA (src/http/appMiddleware.js)                         │
│  /api  → routes/api/index.js({ apiGuard, requireApiSession, … })  │
│  page routes (pages.js, login.js, dashboard.js …)                 │
│  Socket.IO (src/socket/socketServer.js)                           │
│  graceful shutdown? (KHÔNG: chỉ process.exit khi uncaught)        │
└───────────────────────────────┬──────────────────────────────────┘
        middleware: auth.js · permissions.js · api-gate.js
                    backup-guard.js · sync-guard.js
                    settings-redaction.js · auditLog.js · validation.js
┌───────────────────────────────▼──────────────────────────────────┐
│ routes/api/*.js (53 module, 464 endpoint)                          │
│  sales · customers · products · purchases · stock · debtLedger     │
│  debts · payments · kegs · preorders · promotions · sync · state   │
│  settings · backup · sessions · drivers …                          │
└───────────────────────────────┬──────────────────────────────────┘
┌───────────────────────────────▼──────────────────────────────────┐
│ src/services/** (miền nghiệp vụ)                                   │
│  Sales/Delivery/Inventory/Region · debt/* (ledger, payment,         │
│  sepay, notify, reconciliation) · notify/* (outbox, worker,         │
│  provider) · promotions · driver salary · sales staff               │
└───────────────────────────────┬──────────────────────────────────┘
┌───────────────────────────────▼──────────────────────────────────┐
│ database.js (better-sqlite3, WAL, migrations)                      │
│  database/migration.js + database/migrations/*.js                  │
└───────────────────────────────┬──────────────────────────────────┘
                       database.sqlite
┌───────────────────────────────┴──────────────────────────────────┐
│ Ngoài hệ thống: Sepay webhook · Zalo OA / BeerZaloHub gateway       │
│ (beerpos-zalo-gateway/), địa lý (GeocodeService), push (web-push)  │
└──────────────────────────────────────────────────────────────────┘
```

## 2. Luồng thực thi quan trọng

### 2.1. Tạo đơn bán (`POST /api/sales`)
`routes/api/sales.js` → tính khuyến mãi (`src/services/promotionCalc.js`, `RewardEngine.js`) →
ghi `sales`/`sale_items` + trừ kho (trong transaction của handler) →
`DebtOrderIntegration` ghi nợ nếu đơn ghi nợ → `DebtLedgerService` (ledger SSOT, outbox) →
`DebtOnCreateService` đồng bộ bảng chiếu → socket emit.

### 2.2. Thanh toán công nợ
`DebtPaymentService` / `DebtSepayService` → `DebtLedgerService` (bút toán) →
bảng `payments` legacy + cập nhật `order_debts`/`sales.payment_status` (transaction) →
`DebtNotifyService` enqueue `debt_notification_jobs` → `NotificationWorker` → provider.

### 2.3. Đồng bộ offline (PWA)
`/api/sync/push` → `middleware/sync-guard.js` (whitelist entity) → `routes/api/sync.js`
(dedup `sync_dedup` + RAM cache, kiểm tra conflict theo `updated_at`) → áp thay đổi.

### 2.4. Job nền
`src/jobs/scheduler.js` (node-cron) → backup 2AM (`AuditRetentionService`, `backup.js`),
worker thông báo, đối soát công nợ, báo cáo ngày.

## 3. Ranh giới module

| Tầng | Trách nhiệm | Ghi chú |
|---|---|---|
| `routes/` | HTTP, validate input, gọi service | Một số handler còn chứa nghiệp vụ nặng (sales 2492 dòng) |
| `src/services/` | Nghiệp vụ, giao dịch DB | Có file rất lớn (`index.js` 2363 dòng, `DebtSepayService` 2011 dòng) |
| `middleware/` | Auth, quyền, chặn, che dữ liệu | 9 file, tách bạch tốt |
| `database/` | Schema + migration | Migration đánh số tuần tự |
| `public/`, `views/` | Giao diện | JS thuần, không framework/bundler |

## 4. Điểm mạnh kiến trúc (đã kiểm chứng)

- Middleware bảo mật tách lớp rõ: `api-gate.js` (fail-closed), `sync-guard.js` (whitelist bảng),
  `settings-redaction.js` (che secret), `backup-guard.js`.
- Công nợ có mô hình SSOT ledger + bảng chiếu + outbox thông báo.
- Test nghiệp vụ phủ rộng (134 suite, 2255 test, DB riêng mỗi file test).
- Các luồng ghi nhiều bước gần đây đã được bọc transaction (audit này tiếp nối).

## 5. Điểm yếu kiến trúc (đã kiểm chứng)

| ID | Vấn đề | Bằng chứng |
|---|---|---|
| ARCH-01 | File quá lớn, trộn HTTP + nghiệp vụ | `routes/api/sales.js` 2492 dòng, `src/services/index.js` 2363 dòng |
| ARCH-02 | Không có graceful shutdown (`SIGTERM`/`SIGINT`) | `server.js` chỉ có `process.exit` khi uncaught exception |
| ARCH-03 | Không có ràng buộc chống trùng dòng hàng | `sale_items` cho phép 2 dòng cùng (sale_id, product_id) — thấy 10 đơn như vậy trên DB local |
| ARCH-04 | `database.js` vừa là DB vừa chứa migration inline + business helper (1920 dòng) | `database.js` |
| ARCH-05 | Frontend không bundler/type-check | 39 file JS thuần, 0 file TS, không có bước build |
| ARCH-06 | `purchase_items` không có index | DB audit: `purchase_items rows=101 indexes=0` nhưng được JOIN theo `purchase_id` ở nhiều chỗ |
| ARCH-07 | `beerpos-zalo-gateway/` là repo lồng (git repo con) | `git -C beerpos-zalo-gateway rev-parse` → true |

## 6. Ghi chú về tính chính xác

- Không truy cập được VPS production, DB production, log production trong phiên này →
  các kết luận về runtime production được đánh dấu `NEEDS PRODUCTION EVIDENCE`.
- DB local chỉ ~11 MB, 579 đơn → các vấn đề hiệu năng phải suy từ code/query, không phải số đo production.
