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

Tất cả script DB dùng `readonly: true` → không thể ghi nhầm vào dữ liệu vận hành.
