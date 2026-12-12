# IMPLEMENTATION LOG

> Audit 2026-12-12. Chỉ ghi thay đổi đã thực sự commit/push và đã kiểm chứng.

## Đợt audit này (2026-12-12)

| Bước | Thay đổi | File | Kiểm chứng |
|---|---|---|---|
| 1 | Graceful shutdown (`SIGTERM`/`SIGINT`): đóng HTTP → socket.io → DB, timeout 10s | `src/utils/gracefulShutdown.js` (mới), `server.js`, `tests/graceful-shutdown.test.js` (mới) | 4 test pass |
| 2 | Migration 078: index `purchase_items(purchase_id)`, `purchase_items(product_id)` (idempotent, có `down`) | `database/migrations/078_purchase_items_indexes.js` (mới), `database.js`, `tests/migration-078-purchase-items-indexes.test.js` (mới) | 3 test pass |
| 3 | 11 tài liệu audit | `audit/*.md` | — |
| 4 | Index tài liệu (tránh trùng lặp) | `docs/AUDIT_INDEX.md` | — |
| 5 | **B1 / NEW-01**: `sync.js` `default` báo `failed` (`unsupported_entity_handler`) thay vì "applied"; không ghi dedup | `routes/api/sync.js`, `tests/business/new-01-sync-unsupported-entity.test.js` (mới) | 10 test sync pass |
| 6 | Đối soát findings hợp nhất | `audit/FINDINGS_REGISTER.md` | read-only |
| 7 | **B2 / BP-SEC-07**: CORS không trả `*` cho origin lạ (tách `middleware/cors.js`); `ALLOWED_ORIGINS=*` giữ hành vi cũ | `middleware/cors.js` (mới), `server.js`, `tests/security/bp-sec-07-cors.test.js` (mới) | 5 test pass |
| 8 | **B4 (điều tra, không sửa)**: `sale_items` "trùng" = dòng bán + dòng thưởng → không phải lỗi; 60 đơn thiếu dòng hàng và `Box 23 lít` tồn -4 vẫn cần quyết định | `audit/FINDINGS_REGISTER.md` | truy vấn read-only |
| 9 | **B5**: dọn orphan notification jobs (approved: archive-only, không xoá). Migration 072 khớp 0 dòng nên không chạy; đánh dấu terminal cho 10 job `failed` mồ côi | `debt_notification_jobs` (DB local), backup `backups/b5-pre-archive-...db` | 97→97 dòng, integrity ok, FK 0 |
| 10 | **B6**: điều tra 60 đơn thiếu `sale_items` (read-only) | `audit/B6_INVESTIGATION_REPORT.md` | 59 LEGACY_DATA + 1 UNKNOWN |
| 11 | **B6.1 (điều tra)**: audit offline sync | `audit/B6_1_OFFLINE_SYNC_AUDIT.md`, `audit/B6_1_SYNC_TEST_MATRIX.md` | C1 P0 xác nhận |
| 12 | **B6.1-A**: `applySaleChange` atomic + validate payload + dedup trong transaction + SW dead-letter; 11 test | `routes/api/sync.js`, `src/sync/salePayloadValidator.js` (mới), `public/sw.v2.js`, `tests/business/b6-1-sync-sale-integrity.test.js` (mới) | 139 suite / 2281 test pass |
| 13 | **B6.1-C**: xác minh độc lập read-only 3 commit | `audit/B6_1_C_VERIFICATION_REPORT.md` | 29/29 sync test |
| 14 | **B6.1-D**: dedup theo key đầy đủ + conflict khi `sync_id` bị dùng lại (`d33aac4`); SW message API dead-letter (`d33aac4`→`c…`); UI dead-letter + thử lại (`8f5d4e5`); test M1/M2/M6 | `routes/api/sync.js`, `public/sw.v2.js`, `public/sync.js`, `tests/business/b6-1-d-dead-letter.test.js` (mới) | xem báo cáo B6.1-D |
| 15 | **B6.1-D**: cập nhật HỢP ĐỒNG idempotency của test `bp-sync-01` (sync_id tái dùng cho entity khác → `conflicts`, đúng yêu cầu B6.1-D Task 2) | `tests/business/bp-sync-01-push-idempotency.test.js` | 1 assertion đổi |
| 16 | **B6.1-E/F (điều tra read-only)**: báo cáo keg concurrency + reward/paid quantity | `audit/B6_1_E_KEG_CONCURRENCY_REPORT.md`, `audit/B6_1_F_REWARD_QUANTITY_REPORT.md` | read-only |
| 17 | **B6.1-F**: sync server-authoritative `paid_quantity/reward_quantity/reward_source/reward_month/year/delivered_quantity` + cộng sản lượng tháng đúng một lần | `src/sync/saleRewardNormalizer.js` (mới), `routes/api/sync.js`, `tests/business/b6-1-f-reward-sync.test.js` (mới) | 13 test B6.1-F; full suite 141 suite / 2305 test pass |
| 18 | **B6.1-E**: sync áp DELTA số vỏ khách (không ghi đè tuyệt đối) + đồng bộ `keg_stats.customer_holding` | `src/sync/kegBalance.js` (mới), `routes/api/sync.js`, `tests/business/b6-1-e-keg-concurrency.test.js` (mới) | 8 test B6.1-E; full suite 142 suite / 2313 test pass |
| 19 | **B6.1-E2**: đơn offline thiếu id → server cấp id + ack `entity_id` thật; sync customer không ghi đè `keg_balance`; script đối soát vỏ read-only | `routes/api/sync.js`, `scripts/audit/check-keg-balance.js` (mới), `tests/business/b6-1-e-keg-concurrency.test.js` | 10 test B6.1-E; full suite 142 suite / 2315 test pass |

Full suite sau thay đổi: **139 suite / 2281 test pass**, ESLint sạch.

## B3 (BP-SEC-10) — không thực hiện, đã đánh giá lại

`/api/state/*` chỉ có 2 role (ADMIN/DRIVER); `apiGuard` chặn DRIVER khỏi namespace này
(`middleware/permissions.js:220-222`), nên `cost_price` chỉ tới tay admin. Rủi ro thấp hơn
mức P2 ban đầu → ghi nhận là **ACCEPTED_RISK**, không sửa để tránh vỡ UI stock/purchases
(`public/js/stock.js`, `views/purchases.html` đọc `cost_price`).

## Các đợt trước (giữ để theo dõi)

| Commit | Việc |
|---|---|
| `e7a4b8a` | Hoist `db.prepare` khỏi vòng lặp (N+1) |
| `07a75f4` | Transaction import purchase/stock |
| `a37666e` | Transaction segments/sessions/devices/expenses |
| `7f64552` | Transaction salesStaff/DebtOrderIntegration/DebtSepay + test rollback |
| `f39bad0` | Transaction DebtPayment/DebtOnCreate |

## Không làm (cần approval)

- Áp Nginx public API block trên production.
- Thay đổi dữ liệu nghiệp vụ (sale_items trùng, tồn kho âm).
- Tách file lớn, thêm build step frontend.
