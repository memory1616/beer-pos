# DEPENDENCY MAP

> Audit 2026-12-12. Chỉ liệt kê dependency đã kiểm chứng bằng đọc `package.json` / require trong code.

## 1. Dependency trực tiếp (production)

| Package | Phiên bản | Dùng ở đâu | Ghi chú |
|---|---|---|---|
| better-sqlite3 | ^9.4.3 | `database.js` | SQLite nhúng, đồng bộ (blocking) |
| express | ^4.18.2 | `server.js` | |
| socket.io | ^4.8.3 | `src/socket/socketServer.js` | |
| cookie-parser | ^1.4.7 | `server.js` | bucket phiên |
| compression | ^1.8.1 | `src/http/appMiddleware.js` | |
| helmet | ^8.1.0 | `server.js` | CSP đã cấu hình |
| express-rate-limit | ^8.3.2 | `server.js` | 3 limiter (chung, driver, auth) |
| node-cron | ^3.0.3 | `src/jobs/scheduler.js` | |
| web-push | ^3.6.7 | `src/services/PushService.js` | |
| winston | ^3.19.0 | `src/utils/logger.js` | |
| dotenv | ^16.6.1 | `server.js` | |

## 2. Dependency lõi nội bộ (module trung tâm, nhiều nơi phụ thuộc)

| Module | Vai trò | Ai phụ thuộc |
|---|---|---|
| `database.js` | Mở DB, migration, helper ngày giờ nghiệp vụ, `logKegTransaction`, `toSlug` | Hầu hết route/service |
| `middleware/auth.js` | Phiên đăng nhập, `requireAuth` | `server.js`, route driver, test |
| `middleware/permissions.js` | RBAC (`apiGuard`), sanitizer | Toàn bộ `/api` |
| `middleware/api-gate.js` | Cổng xác thực API fail-closed | `routes/api/index.js`, backup |
| `src/socket/socketServer.js` | Emit realtime | Nhiều handler |
| `src/services/debt/DebtLedgerService.js` | Sổ công nợ SSOT | Payment/Sepay/OrderIntegration/OnCreate |
| `src/services/notify/NotificationJobService.js` | Outbox thông báo | DebtNotify, worker |
| `src/utils/logger.js` | Log | Toàn hệ thống |

## 3. Dependency theo miền

```
sales → promotionCalc, RewardEngine, rewardDeduction, DebtOrderIntegration,
        DebtOnCreateService, PreOrderService, DeliveryService, KegBalanceService
debt  → DebtLedgerService (SSOT) → debt_transactions
        DebtPaymentService / DebtSepayService / DebtCommandService
        → DebtOrderIntegration → DebtOnCreateService
        → DebtNotifyService → NotificationJobService → NotificationWorker
                              → provider/BeerZaloHub*
delivery → DeliveryService, RegionService, DriverCashService, routingService
keg      → KegBalanceService, KegReceiptService, InventoryService
driver   → DriverStaffService, DriverAttendanceService, DriverSalaryCalculator
notify   → NotificationSettings, ProviderNotifyService, GatewayClient, PushService
```

## 4. Dependency bên ngoài (hệ thống khác)

| Hệ thống | Chiều | Điểm tiếp xúc | Xác thực |
|---|---|---|---|
| Sepay (ngân hàng) | vào | `routes/sepayWebhook.js`, `routes/api/sepay.js` | webhook secret / API token |
| Zalo OA / Gateway | ra | `beerpos-zalo-gateway/`, `src/services/notify/provider/*` | token OA |
| BeerZaloHub | ra | `BeerZaloHubAdapter`, `BeerZaloHubCatalogClient` | connector id/secret |
| Geocode | ra | `GeocodeService.js` | không rõ key (xem SECURITY_AUDIT) |
| Web Push | ra | `PushService.js` | VAPID key |
| Nginx | vào | `deploy/nginx/beerpos.conf` | TLS |

## 5. Rủi ro dependency

| ID | Rủi ro | Bằng chứng |
|---|---|---|
| DEP-01 | 3 lỗ hổng moderate: `qs` (DoS qua input), `uuid`, `node-cron→uuid` | `npm audit --omit=dev`: 3 moderate, 0 high/critical |
| DEP-02 | `beerpos-zalo-gateway/` là git repo lồng → dependency ẩn, không được audit trong pipeline chính | `git -C beerpos-zalo-gateway rev-parse` → true |
| DEP-03 | Không có lockfile audit CI cho gateway con | NEEDS PRODUCTION EVIDENCE |
