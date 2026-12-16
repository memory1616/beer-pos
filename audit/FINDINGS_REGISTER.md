# FINDINGS REGISTER (consolidated)

> Đối soát 2026-12-12 · HEAD `2cb5152` · READ-ONLY.
> Nguồn: `docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md` (2026-12-06, 45 findings) + `docs/remediation/DECISION_01_*`
> + `audit/*` (2026-12-12). Mỗi trạng thái đều kèm bằng chứng (file:dòng, test, truy vấn DB read-only).
> Không tạo tài liệu trùng: file này là bản đối soát hợp nhất duy nhất.

## Trạng thái

`OPEN` · `FIXED` · `PARTIALLY_FIXED` · `REGRESSION` · `ACCEPTED_RISK` · `NOT_REPRODUCIBLE` · `NEEDS_INVESTIGATION`

## A. Security

| ID | Mức | Trạng thái | Bằng chứng đối soát |
|---|---|---|---|
| BP-SEC-01 Anonymous API mutation | P0 | **FIXED** | `middleware/api-gate.js` (fail-closed, allowlist hẹp), `routes/api/index.js:59` mount `requireApiSession`; test `tests/security/bp-sec-01-api-gate.test.js`; chạy thực tế: `/api/state/full`, `/api/sales`, `/api/customers` không có phiên → 401 (mutation/read đều qua gate) |
| BP-SEC-02 Backup path traversal | P0 | **FIXED** | `middleware/backup-guard.js` + `routes/api/backup.js:106-124` canonicalization + `requireApiAdmin`; test `bp-sec-02-03-backup.test.js` |
| BP-SEC-03 Restore không xác thực | P0 | **FIXED** | `routes/api/backup.js:137-156` `requireApiAdmin` + gate `ALLOW_HTTP_RESTORE` mặc định OFF → 403 |
| BP-SEC-04 SQL injection qua `entity` | P0 | **FIXED** | `middleware/sync-guard.js` whitelist; `routes/api/sync.js:405` `resolveSyncTable` → `invalid_entity`; test `bp-sec-04-sync-whitelist.test.js` |
| BP-SEC-05 Settings lộ secret | P0 | **FIXED** | `middleware/settings-redaction.js`; test `bp-sec-05-settings-redaction.test.js` |
| BP-SEC-06 Nginx public proxy `/api/*` | P0 (config) | **OPEN** | Chỉ có `deploy/nginx/proposed/*.proposed.conf`; production không đổi (theo yêu cầu chủ dự án). Cần approval. |
| BP-SEC-07 CORS fallback `'*'` | P2 | **FIXED (2026-12-12, B2)** | `middleware/cors.js` + `server.js`: origin lạ không nhận header CORS; `ALLOWED_ORIGINS=*` giữ hành vi cũ. Test `tests/security/bp-sec-07-cors.test.js` |
| BP-SEC-08 CSRF / `?token=` | P2/P3 | **PARTIALLY_FIXED** | Cookie `SameSite=Strict` (`middleware/auth.js:128`); `?token=` vẫn chấp nhận (`auth.js:153,168`) nhưng là phương án cuối trong thứ tự ưu tiên |
| BP-SEC-09 `?token=` trong query | P3 | **OPEN (giảm thiểu)** | `middleware/auth.js:153` |
| BP-SEC-10 `/api/state/full` trả `cost_price` | P2 | **ACCEPTED_RISK (2026-12-12)** | `routes/api/state.js:41,137`; nhưng `/api/state/*` chỉ ADMIN đọc được (`apiGuard` chặn DRIVER, `middleware/permissions.js:220-222`) và UI admin cần `cost_price` (`public/js/stock.js`, `views/purchases.html`). Không sửa để tránh vỡ UI. |
| SEC-01 `deploy/.env.production` tracked | HIGH | **FIXED** | Không còn trong `HEAD` (commit `5d1af28`). `.gitignore` dòng 12 bỏ qua file. Bản trên đĩa chỉ còn placeholder |
| SEC-03 CSP `unsafe-inline` | MEDIUM | **OPEN** | `server.js` helmet CSP |
| SEC-07 Dependency moderate | LOW | **OPEN** | `npm audit --omit=dev` → 3 moderate (`qs`, `uuid`), 0 high/critical |

## B. Business logic

| ID | Mức | Trạng thái | Bằng chứng |
|---|---|---|---|
| BP-BIZ-01 Payment ngoài ledger | P1 | **FIXED** | `routes/api/payments.js:7,196` gọi `DebtPaymentService.recordPayment` |
| BP-BIZ-02 Sửa đơn không atomic | P1 | **FIXED** | `routes/api/sales.js:2160` `const applyUpdate = db.transaction(...)` |
| BP-BIZ-03 Dòng bia thưởng bị bỏ sót | P1 | **FIXED** | `routes/api/sales.js:490-510` `rewardExtraItems` |
| BP-BIZ-04 Keg return `ReferenceError` | P1 | **FIXED** | `routes/api/kegs.js:469` `const newState = getKegState()` trước emit |
| BP-BIZ-05 Thanh toán vượt nợ | P2 | **FIXED** | `DebtPaymentService.js:63-70` chặn `OVERPAYMENT_BLOCKED` |
| BP-KEG-02 `/kegs/return` không kiểm tra `req.user` | P2 | **PARTIALLY_FIXED** | `routes/api/kegs.js:383` dùng `req.user` cho `DeliveryService.canEditConfirmed`; chưa có kiểm tra quyền riêng đầu handler |
| BP-PROMO-01 `rewardExtra` sai công thức khi sửa đơn | P3 | **NEEDS_INVESTIGATION** | Cần test cụ thể kịch bản sửa đơn có thưởng khác loại |
| BP-PROMO-02 Thiếu test thưởng khác loại | P2 (test gap) | **PARTIALLY_FIXED** | Có test tạo đơn (`bp-biz-03`); chưa có test cho luồng sửa |

## C. Data / DB

| ID | Mức | Trạng thái | Bằng chứng |
|---|---|---|---|
| BP-DB-01 `debt_notification_jobs` orphan | P2 | **OPEN (hiện trạng dữ liệu)** | DB local: 97 job (87 cancelled, 10 failed), 15 job có `transaction_id` NULL; `debt_transactions` chỉ còn 25 dòng → 97 job trỏ tới transaction không còn. Đã có migration purge (`072`), nhưng dữ liệu local vẫn còn. Không phải lỗi code mới. |
| BP-DB-02 60 đơn `type='sale'` không có `sale_items` | P2 | **OPEN (dữ liệu lịch sử)** | DB local: 60 đơn (mẫu cũ nhất từ 2026-04-06, 2026-04-08, 2026-11-29). Nguyên nhân vẫn UNKNOWN; không sửa dữ liệu khi chưa có quyết định của chủ dự án. |
| BP-DB-03 Tồn kho âm | P2 | **CLOSED (2026-12-16)** | `Box 23 lít` (id 17) đã `archived = 1`, không còn trong danh sách bán. Tồn -4 giữ nguyên, không sửa số. Cảnh báo tồn thấp chỉ tính sản phẩm `archived = 0`. |
| BP-DB-04 `mapping_id` không unique | P2 | **NEEDS_INVESTIGATION** | Bảng `customer_groups` không tồn tại ở DB local (mapping thuộc BeerZaloHub). Không kiểm chứng được từ repo này. |
| BP-DB-05 Hai hệ quản lý schema | P3 | **OPEN** | `database.js` inline CREATE TABLE + `database/migrations/` |
| DB-02 `sale_items` trùng (sale_id, product_id) | P1 | **NOT_A_DEFECT (B4, 2026-12-12)** | Điều tra: mỗi "cặp trùng" là 1 dòng bán thường (`reward_quantity=0`, có giá) + 1 dòng thưởng (`reward_quantity=10`, `price=0`). Đây là thiết kế (dòng thưởng riêng, xem BP-BIZ-03) → KHÔNG thêm UNIQUE, KHÔNG sửa dữ liệu. |

## D. Sync / Integration

| ID | Mức | Trạng thái | Bằng chứng |
|---|---|---|---|
| BP-SYNC-01 `/push` không dedup | P1 | **FIXED** | `routes/api/sync.js:383-447` dedup `sync_id` 2 tầng; test `bp-sync-01-push-idempotency.test.js` |
| BP-SYNC-02 SQL injection `entity` | P1 | **FIXED** | xem BP-SEC-04 |
| BP-SYNC-03 `default: break` ghi bảng bất kỳ | P3 | **FIXED (2026-12-12, B1)** | Whitelist chặn trước (`sync.js:405`); `default` giờ trả `failed` (`unsupported_entity_handler` / `Unsupported entity handler`) thay vì "applied" — không đánh dấu dedup. Test `tests/business/new-01-sync-unsupported-entity.test.js` |
| BP-INT-01 Phase 2K chưa bật local | P2 | **NEEDS PRODUCTION EVIDENCE** | Phụ thuộc settings production |
| BP-INT-02 Secret integration MISSING local | P3 | **ACCEPTED (fail-closed)** | Thiếu secret → tính năng tắt an toàn |
| BP-INT-03 `isPhase2kEventsEnabled()` không cache | P3 | **OPEN** | Query settings mỗi job |
| BP-INT-04 Ba provider cùng tồn tại | P2 | **NEEDS PRODUCTION EVIDENCE** | Không có bảng trạng thái provider production |
| BP-KEG-01 `/kegs/return` không kiểm tra `req.user` | P2 | xem BP-KEG-02 | |

## E. Performance

| ID | Mức | Trạng thái | Bằng chứng |
|---|---|---|---|
| BP-PERF-01 `/api/state/full` trả toàn bộ bảng | P2 | **OPEN** | `routes/api/state.js:19+` không LIMIT/phân trang. Với DB local nhỏ; tăng theo lịch sử. |
| BP-PERF-02 Transaction tạo đơn giữ write lock lâu | P2 | **ACCEPTED_RISK** | Bản chất SQLite single-writer; đã tối ưu prepare (commit `e7a4b8a`) |
| BP-PERF-03 Hoàn kho loop UPDATE | P2 | **NEEDS_INVESTIGATION** | Cần kiểm tra lại `routes/api/sales.js` phần hoàn kho |
| BP-PERF-04 N+1 settings mỗi job | P3 | **OPEN** | `Phase2KEventWiring.js` |
| BP-PERF-05 Log rotation | P3 | **PARTIALLY_FIXED** | winston `maxsize 5MB, maxFiles 3` có xoay vòng; logrotate OS chưa xác minh |
| BP-PERF-07 `last_active` mỗi request | P3 | **OPEN** | `middleware/auth.js` `dbGetSession` |
| BP-PERF-08 `/api/settings` đọc toàn bảng | P3 | **OPEN** | chưa cache |
| BP-PERF-09 3 cron mỗi phút | P3 | **NEEDS_INVESTIGATION** | Cần đo có "no-op nhanh" |
| PERF-02 thiếu index `purchase_items` | P2 | **FIXED** | Migration `078_purchase_items_indexes.js` + test |

## F. Deploy / CI / Architecture

| ID | Mức | Trạng thái | Bằng chứng |
|---|---|---|---|
| BP-DEP-01 Không có CI test gate | P2 | **FIXED** | `.github/workflows/deploy.yml` có job "Test + Lint" (`npm ci`, `eslint`, `jest`) |
| BP-DEP-02 `deploy/.env.production` trong git | P3 | **FIXED** | xem SEC-01 |
| BP-DEP-03 Deploy webhook tự kích hoạt | P2 | **FIXED** | `src/deploy/deployWebhook.js:145-150,247-260`: GitHub HMAC + `timingSafeEqual`, token deploy secret |
| BP-DEAD-01/05 Gateway repo lồng | P3 | **OPEN** | `beerpos-zalo-gateway/` không thuộc CI chính |
| BP-DEAD-04 God file `src/services/index.js` | P3 | **PARTIALLY_FIXED (2026-12-16)** | Đã tách PromotionService, AnalyticsService, route bán hàng, script bán hàng và sổ nợ. Chưa commit. `database.js` vẫn một file lớn |
| BP-TEST-01 Thiếu E2E | P3 | **OPEN** | Không có Playwright/Cypress |
| BP-DOC-01 Tài liệu lệch | P3 | **PARTIALLY_FIXED** | `docs/AUDIT_INDEX.md` thêm 2026-12-12 |
| ARCH-02 Không graceful shutdown | P2 | **FIXED** | `src/utils/gracefulShutdown.js` + 4 test (commit `2cb5152`) |

## Tổng hợp

| Trạng thái | Số lượng (xấp xỉ) |
|---|---:|
| FIXED | 18 |
| OPEN | 15 |
| PARTIALLY_FIXED | 7 |
| NEEDS_INVESTIGATION | 5 |
| NEEDS PRODUCTION EVIDENCE | 3 |
| ACCEPTED_RISK / giảm thiểu | 3 |
| REGRESSION (mới phát hiện) | 0 |

## Phát hiện mới trong đợt đối soát

| ID | Mức | Mô tả | Bằng chứng |
|---|---|---|---|
| NEW-01 | P2 | `sync.js` `default: break` báo "applied" cho entity hợp lệ nhưng không có handler (BP-SYNC-03 làm rõ) | `routes/api/sync.js:265,436` — **FIXED 2026-12-12 (B1)** |
| B6.1-C1 | P0 | `applySaleChange` ghi `sales` rồi `sale_items` ngoài transaction → partial write | `routes/api/sync.js:620-639` — điều tra xong, chờ approval |
| B6.1-C2 | P1 | Sync không bắt buộc items, không validate `product_id`, không cập nhật kho/công nợ | `routes/api/sync.js:630-643` — chờ approval |
| B6.1-C5 | P2 | `persistDedup` sau khi áp dụng → crash có thể áp dụng lại | `routes/api/sync.js:448-459` — chờ approval |
| B6.1-C9 | P1 | Thiếu test sale sync (11 kịch bản) | `audit/B6_1_SYNC_TEST_MATRIX.md` — **FIXED B6.1-A** |
| B6.1-D1 | P1 | Dead-letter `synced=2` vô hình, không có cách thử lại | `public/sw.v2.js`, `public/sync.js` — **FIXED B6.1-D** |
| B6.1-D2 | P2 | PK dedup chỉ trên `sync_id`; tái sử dụng sync_id bị nuốt | `routes/api/sync.js:105-165, 442-450` — **FIXED B6.1-D** |
| B6.1-E | P1 | Sync ghi `keg_balance_after` tuyệt đối → last-writer-wins; không cập nhật `keg_stats` | `routes/api/sync.js:716-718` → **FIXED B6.1-E** (`src/sync/kegBalance.js`, delta + sync holding) |
| B6.1-F | P1 | Sync không lưu `paid_quantity/reward_quantity/reward_source`, không cộng sản lượng tháng | `routes/api/sync.js:710-718` — **FIXED B6.1-F** (`src/sync/saleRewardNormalizer.js`) |
| NEW-02 | P3 | Không có test cho luồng SỬA đơn có thưởng khác loại (BP-PROMO-01/02) | thiếu test |
| NEW-03 | P2 | `sale_items` trùng tăng từ 10 → 35 cặp (dữ liệu local) | truy vấn read-only — **NOT_A_DEFECT 2026-12-12 (B4)**: là dòng bán + dòng thưởng cùng sản phẩm |

## Hạn chế

- Không truy cập production/BeerZaloHub repo trong phiên này → các mục `NEEDS PRODUCTION EVIDENCE` chưa kết luận.
- DB local chỉ 11 MB, có thể không đại diện dữ liệu production.
