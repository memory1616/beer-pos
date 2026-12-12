# IMPLEMENTATION LOG

> Audit 2026-12-12. Chỉ ghi thay đổi đã thực sự commit/push và đã kiểm chứng.

## Đợt audit này (2026-12-12)

| Bước | Thay đổi | File | Kiểm chứng |
|---|---|---|---|
| 1 | Graceful shutdown (`SIGTERM`/`SIGINT`): đóng HTTP → socket.io → DB, timeout 10s | `src/utils/gracefulShutdown.js` (mới), `server.js`, `tests/graceful-shutdown.test.js` (mới) | 4 test pass |
| 2 | Migration 078: index `purchase_items(purchase_id)`, `purchase_items(product_id)` (idempotent, có `down`) | `database/migrations/078_purchase_items_indexes.js` (mới), `database.js`, `tests/migration-078-purchase-items-indexes.test.js` (mới) | 3 test pass |
| 3 | 11 tài liệu audit | `audit/*.md` | — |
| 4 | Index tài liệu (tránh trùng lặp) | `docs/AUDIT_INDEX.md` | — |

Full suite sau thay đổi: **136 suite / 2262 test pass**, ESLint sạch.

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
