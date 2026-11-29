# scripts/audit — công cụ thu thập bằng chứng audit

Các script trong thư mục này **CHỈ thu thập bằng chứng**, KHÔNG tự động xóa/ sửa
file. Mọi quyết định xóa đều phải đọc tay kèm bằng chứng, theo quy tắc
"ưu tiên tính đúng đắn dữ liệu và nghiệp vụ".

Chạy từ thư mục gốc repo:

```bash
node scripts/audit/reference-scan.js     # file JS có 0 tham chiếu ở file khác
node scripts/audit/unused-exports.js     # export có 0 tham chiếu ngoài file của nó
node scripts/audit/dup-indexes.js        # nhóm index trùng cột trên cùng bảng
node scripts/audit/show-indexes.js       # liệt kê định nghĩa index theo bảng
node scripts/audit/explain-plans.js      # EXPLAIN QUERY PLAN cho truy vấn nóng
node scripts/audit/bench-queries.js      # benchmark truy vấn nóng (read-only)
node scripts/audit/css-dupes.js          # rule CSS trùng (cùng selector + cùng body)
node scripts/audit/test-migration-071.js # dry-run migration 071 trên BẢN SAO DB
node scripts/audit/compare-plans-071.js  # so sánh query plan trước/sau migration 071
node scripts/audit/orphan-tables.js      # bảng không còn được app dùng
```

## Quy tắc an toàn

| Script | Chế độ DB | Ghi DB |
|---|---|---|
| `reference-scan.js` | không mở DB | không |
| `unused-exports.js` | không mở DB | không |
| `dup-indexes.js` | `readonly: true` | không |
| `show-indexes.js` | `readonly: true` | không |
| `explain-plans.js` | `readonly: true` | không |
| `bench-queries.js` | `readonly: true` | không |
| `css-dupes.js` | không mở DB | không |
| `test-migration-071.js` | BẢN SAO trong `%TEMP%` | chỉ bản sao |
| `compare-plans-071.js` | BẢN SAO trong `%TEMP%` | chỉ bản sao |
| `orphan-tables.js` | `readonly: true` | không |

Tất cả script DB dùng `readonly: true` → không thể ghi nhầm vào dữ liệu vận hành.

Hai script `*-071.js` là ngoại lệ có kiểm soát: chúng **copy** `database.sqlite`
ra `%TEMP%` trước khi chạy migration rồi xoá bản sao → DB vận hành
KHÔNG BAO GIỜ bị thay đổi.
