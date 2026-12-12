# PERFORMANCE AUDIT

> Audit 2026-12-12. Chỉ ghi những gì **đo được**; phần chưa đo đánh dấu `NOT MEASURED`.
> Không có môi trường production trong phiên này → không có số liệu tải thật.

## 1. Baseline đo được

| Chỉ số | Giá trị | Cách đo |
|---|---|---|
| Test suite (134 suite / 2255 test) | ~93 s (jest --runInBand) | chạy thực tế 2026-12-12 |
| Kích thước DB local | ~11 MB | `Get-Item database.sqlite` |
| Kích thước bundle frontend | NOT MEASURED (không bundler) | — |
| API latency production | NOT MEASURED | không có production |
| CPU/memory production | NOT MEASURED | không có production |

## 2. Rủi ro hiệu năng đã xác định từ code

| ID | Mức | Vị trí | Vấn đề | Bằng chứng | Trạng thái |
|---|---|---|---|---|---|
| PERF-01 | P2 | Nhiều route/service | `db.prepare(...)` nằm trong vòng lặp theo item (N+1 kiểu prepare) | quét tĩnh toàn repo: 98 ứng viên | Đã sửa các vòng lặp nóng (commit `e7a4b8a`); phần còn lại là vòng lặp ngoài transaction hoặc prepare nằm ngoài vòng lặp thật |
| PERF-02 | P2 | `purchase_items` | Thiếu index cho JOIN theo `purchase_id` | DB audit DB-01 | CHƯA SỬA (cần migration) |
| PERF-03 | P2 | `routes/api/sales.js` (2492 dòng), `src/services/index.js` (2363 dòng) | File quá lớn, khó đo/khó tối ưu cục bộ | đếm dòng | Ghi nhận; refactor lớn cần approval |
| PERF-04 | P3 | `src/services/debt/DebtSepayService.js` (2011 dòng) | Vòng lặp phân bổ đơn (đã bọc transaction) | — | Đã bọc transaction (`7f64552`) |
| PERF-05 | P3 | Frontend | 39 file JS không bundler/minify → nhiều request, không tree-shaking | thư mục `public/js` | NOT MEASURED về bundle size; cải thiện cần build step (thay đổi lớn) |

## 3. Những gì đã cải thiện trong phiên audit này (có kiểm chứng)

| Commit | Thay đổi | Kiểm chứng |
|---|---|---|
| `e7a4b8a` | Hoist `db.prepare` ra khỏi vòng lặp item ở sales/purchases/stock/sync/services | 2249 test pass |
| `07a75f4` | Bọc transaction import purchase/stock | 2249 test pass |
| `a37666e` | Transaction segments/sessions/devices/expenses | 2252 test pass |
| `7f64552` | Transaction salesStaff/DebtOrderIntegration/DebtSepay + test rollback | 2255 test pass |
| `f39bad0` | Transaction DebtPayment/DebtOnCreate | 2255 test pass |

> Không có benchmark trước/sau cho PERF-01 vì chưa có công cụ đo trên môi trường thật; lợi ích
> được suy từ ngữ nghĩa better-sqlite3 (mỗi `prepare` là một lần parse SQL) và được bảo vệ bởi test.

## 4. Khuyến nghị đo tiếp (cần môi trường)

1. Đo API latency p50/p95 trên production (hoặc bản sao có dữ liệu thật) bằng log `requestLogger`.
2. Đo thời gian các truy vấn nặng (báo cáo tháng, dashboard, sổ công nợ) bằng `better-sqlite3` timing hoặc `EXPLAIN QUERY PLAN`.
3. Kiểm tra event loop blocking do better-sqlite3 đồng bộ khi DB lớn.
