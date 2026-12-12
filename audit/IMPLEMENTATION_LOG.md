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

Full suite sau thay đổi: **138 suite / 2270 test pass**, ESLint sạch.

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
