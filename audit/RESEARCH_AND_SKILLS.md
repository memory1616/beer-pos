# Skills và tài liệu đã dùng — 2026-12-16

Phiên này không cài thêm skill bên ngoài. Các skill cài sẵn thiên về tạo agent, hook, hay UI canvas, không khớp stack Node.js + Express + SQLite + trang HTML thuần của BeerPOS. Dùng tài liệu và công cụ đã có trong repo.

## Đã dùng

| Nguồn | Vì sao hợp | Cách áp dụng |
|---|---|---|
| `audit/FINDINGS_REGISTER.md`, `audit/IMPLEMENTATION_LOG.md` (2026-12-12) | Đối soát việc nào đã sửa, việc nào còn mở | Không làm lại B1–B6. Không đụng dữ liệu nghiệp vụ đang chờ quyết định |
| `audit/OPTIMIZATION_NEXT_STEPS.md` | Backup local phình, không xoay vòng theo ngày | Giữ 7 ngày, có test |
| SQLite `VACUUM INTO` trong `routes/api/backup.js` | Bản sao khi WAL đang bật phải đi qua API SQLite, không `copyFile` | Không đổi cách tạo backup, chỉ đổi cách xóa bản cũ |
| Jest + ESLint sẵn trong repo | Kiểm tra hồi quy đúng công cụ CI (`.github/workflows/deploy.yml` chạy `npx eslint .` và `jest`) | Chạy các suite đụng file vừa tách. Chưa chạy full suite |
| `scripts/cp11/check-view-scope.js`, `scripts/cp11/render-check.js` | Bắt biến mồ côi và render sổ công nợ | Checker chỉ nhận file đánh dấu tách từ view, không kéo `customers.js` vào |

## Không dùng

- Skill tạo agent, hook, canvas, UI redesign: không sửa được luồng bán hàng hay backup.
- Không thêm thư viện mới. Không đổi API công khai.

## Chưa xác minh trong phiên này

- Full suite Jest.
- Click thật trang Bán hàng và Sổ công nợ trên trình duyệt.
- Đĩa VPS sau khi siết retention (script mới chưa được deploy).
- Nginx, secret `deploy/.env.production`, tồn kho âm: vẫn mở theo findings ngày 12/12, không sửa vì đụng production hoặc dữ liệu thật.
