# REGRESSION REPORT

> Audit 2026-12-12 · sau các thay đổi graceful shutdown + migration 078.

## 1. Kết quả chạy lại

| Kiểm tra | Kết quả | Ghi chú |
|---|---|---|
| Jest (toàn bộ) | **136 suite / 2262 test PASS**, 0 fail, 0 skip | `--runInBand`, DB cô lập mỗi file |
| ESLint | PASS (không lỗi) | `npx eslint .` |
| `node --check` | PASS cho `server.js`, `database.js`, migration, module mới | |
| Build | Không có bước build (dự án không build) | |
| Type check | Không áp dụng (JavaScript, không TypeScript) | |
| E2E | Không có bộ E2E trong repo | |

## 2. So với baseline đầu phiên

| Thời điểm | Suite | Test |
|---|---:|---:|
| Baseline (HEAD `f39bad0`) | 134 | 2255 |
| Sau thay đổi | 136 | 2262 |
| Chênh lệch | +2 suite | +7 test (4 shutdown + 3 migration) |

Không có test nào bị xoá, bỏ qua hay giảm độ phủ.

## 3. Kiểm tra hành vi

- **Graceful shutdown**: unit test xác nhận thứ tự đóng, tính idempotent, và vẫn thoát khi
  socket/DB đóng lỗi. Không test được SIGTERM thật trên Windows (`Stop-Process` là kill cứng) →
  hành vi gửi signal thật đánh dấu **NEEDS PRODUCTION EVIDENCE** (Linux/PM2).
- **Migration 078**: test xác nhận `up` idempotent, `down` an toàn, và truy vấn theo `purchase_id`
  vẫn trả đúng kết quả sau khi có index.

## 4. Hạn chế môi trường

- Không có môi trường production → không chạy smoke test trên bản thật.
- DB test được copy từ DB local (xem `tests/setup.js`) → không phải dữ liệu production.
