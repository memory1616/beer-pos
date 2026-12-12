# OPTIMIZATION ROADMAP

> Audit 2026-12-12 · HEAD `f39bad0`. Ưu tiên theo quy tắc: P0 → P1 → P2 → P3 → P4.
> Không mục nào được tự ý thực hiện nếu là thay đổi rủi ro cao (xem cột "Cần approval").

## Đã hoàn thành trong đợt này (có kiểm chứng)

| Commit | Hạng mục | Kiểm chứng |
|---|---|---|
| `e7a4b8a` | PERF-01: hoist prepare khỏi vòng lặp | 2249 test pass |
| `07a75f4` | Transaction import purchase/stock | 2249 test pass |
| `a37666e` | Transaction segments/sessions/devices/expenses | 2252 test pass |
| `7f64552` | Transaction salesStaff/DebtOrderIntegration/DebtSepay | 2255 test pass |
| `f39bad0` | Transaction DebtPayment/DebtOnCreate | 2255 test pass |

## P0 — Bảo mật / mất dữ liệu / outage

| ID | Việc | Trạng thái | Cần approval |
|---|---|---|---|
| SEC-06 (Nginx public API) | Áp `deploy/nginx/proposed/beerpos-public-api-block.proposed.conf` trên production | CHƯA LÀM (cần production) | **Có** (thay đổi production) |

## P1 — Tính đúng đắn / toàn vẹn

| ID | Việc | Trạng thái | Cần approval |
|---|---|---|---|
| DB-02 | Xác định `sale_items` trùng (sale_id, product_id) là hợp lệ hay lỗi | Điều tra | Có (nếu thêm constraint) |
| DB-03 | Xác định quy ước tồn kho âm | Điều tra | Có (nghiệp vụ) |
| DB-04 | Kiểm tra schema drift `sales.total_amount` | Điều tra | Không (read-only) |
| **B6.1-C1** | Sync `applySaleChange` ghi `sales` và `sale_items` ngoài transaction → partial write | **FIXED (B6.1-A)** | Đã duyệt |
| **B6.1-C2** | Sync không yêu cầu `sale_items`; không validate `product_id`; không trừ kho/công nợ | **Một phần (B6.1-A)**: validate product_id + empty items; kho/công nợ/thưởng thuộc batch sau | Còn lại cần duyệt |
| **B6.1-C5** | Dedup persist sau khi áp dụng (crash → áp dụng lần 2) | **FIXED (B6.1-A)**: dedup trong cùng transaction | Đã duyệt |
| **B6.1-C9** | Thiếu toàn bộ test cho sale sync (11 kịch bản) | **FIXED (B6.1-A)**: `tests/business/b6-1-sync-sale-integrity.test.js` | Đã duyệt |
| **B6.1-D1** | Dead-letter `synced=2` vô hình với người dùng, không có cách thử lại | **FIXED (B6.1-D)**: UI modal Cloud + `retryDeadLetter` qua SW message | Đã duyệt |
| **B6.1-D2** | PK dedup chỉ trên `sync_id`; tái sử dụng sync_id bị nuốt im lặng | **FIXED (B6.1-D)**: lưu key đầy đủ, trả `conflicts` | Đã duyệt |
| **B6.1-E** | Sync ghi `keg_balance_after` tuyệt đối (last-writer-wins), không cập nhật `keg_stats` | **Điều tra xong (B6.1-E)**: `audit/B6_1_E_KEG_CONCURRENCY_REPORT.md` | **Cần duyệt** (đổi contract sync) |
| **B6.1-F** | Sync không lưu `paid_quantity/reward_quantity/reward_source`, không cộng sản lượng tháng → mốc 300L/500L sai | **Điều tra xong (B6.1-F)**: `audit/B6_1_F_REWARD_QUANTITY_REPORT.md` | **Cần duyệt** (chạm thưởng) |

Chi tiết: `audit/B6_1_OFFLINE_SYNC_AUDIT.md`.

## P2 — Hiệu năng / kiến trúc

| ID | Việc | Trạng thái | Cần approval |
|---|---|---|---|
| ARCH-02 / SEC-08 | Graceful shutdown (`SIGTERM`/`SIGINT`) | CHƯA LÀM | Không (rủi ro thấp) |
| DB-01 / PERF-02 | Migration index `purchase_items(purchase_id)` | CHƯA LÀM | Không (rủi ro thấp) |
| SEC-02 | Đóng CORS fallback `'*'` | CHƯA LÀM | Không (cần test) |
| ARCH-01 | Tách file lớn | CHƯA LÀM | **Có** |
| ARCH-04 | Build/type-check frontend | CHƯA LÀM | **Có** |

## P3/P4

TD-05 (TODO), TD-06 (catch rỗng), TD-08 (gateway CI), TD-09 (E2E), TD-10 (env tracked).

## Thứ tự đề xuất tiếp theo

1. **Graceful shutdown** (nhỏ, rõ, có test).
2. **Migration index `purchase_items`** (nhỏ, có test migration).
3. **Đóng CORS fallback** (nhỏ, cần test CORS).
4. Điều tra DB-02/DB-03/DB-04 cùng chủ dự án trước khi sửa dữ liệu.
