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
node scripts/audit/css-dupes-safe.js     # phân loại rule CSS trùng theo ngữ cảnh @media
node scripts/audit/css-dedupe.js         # XOÁ rule CSS trùng an toàn (có tự kiểm chứng)
node scripts/audit/css-verify.js         # kiểm chứng CSS sau khi sửa (so với git HEAD)
node scripts/audit/dup-code.js           # nhóm function backend có body trùng nhau
node scripts/audit/unused-assets.js      # asset trong public/ không được tham chiếu
node scripts/audit/test-migration-071.js # dry-run migration 071 trên BẢN SAO DB
node scripts/audit/compare-plans-071.js  # so sánh query plan trước/sau migration 071
node scripts/audit/orphan-tables.js      # bảng không còn được app dùng
```

## Quy tắc an toàn

| Script | Chế độ DB | Ghi DB | Ghi file repo |
|---|---|---|---|
| `reference-scan.js` | không mở DB | không | `docs/audit/js-reference-map.json` |
| `unused-exports.js` | không mở DB | không | `docs/audit/unused-exports.json` |
| `dup-indexes.js` | `readonly: true` | không | không |
| `show-indexes.js` | `readonly: true` | không | không |
| `explain-plans.js` | `readonly: true` | không | không |
| `bench-queries.js` | `readonly: true` | không | không |
| `css-dupes.js` | không mở DB | không | không |
| `css-dupes-safe.js` | không mở DB | không | không |
| `css-verify.js` | không mở DB | không | không |
| `dup-code.js` | không mở DB | không | không |
| `unused-assets.js` | không mở DB | không | không |
| `test-migration-071.js` | BẢN SAO trong `%TEMP%` | chỉ bản sao | không |
| `compare-plans-071.js` | BẢN SAO trong `%TEMP%` | chỉ bản sao | không |
| `orphan-tables.js` | `readonly: true` | không | không |
| `css-dedupe.js` | không mở DB | không | **CÓ — sửa `public/css/*.css`** |

Tất cả script DB dùng `readonly: true` → không thể ghi nhầm vào dữ liệu vận hành.

Hai script `*-071.js` là ngoại lệ có kiểm soát: chúng **copy** `database.sqlite`
ra `%TEMP%` trước khi chạy migration rồi xoá bản sao → DB vận hành
KHÔNG BAO GIỜ bị thay đổi.

`css-dedupe.js` là script DUY NHẤT sửa file trong repo. Nó **tự kiểm chứng**
trước khi ghi: parse lại file sau khi sửa và so sánh với danh sách rule trước —
nếu có sai lệch nào (rule mới xuất hiện, nhóm bị xoá sạch, thứ tự rule đổi) thì
**KHÔNG ghi file** và báo lỗi. Chạy `css-verify.js` sau đó để kiểm chứng độc lập
so với `git HEAD`.

## Về `unused-exports.js` — cảnh báo tự tham chiếu

Script đọc corpus từ `git ls-files`. File kết quả
`docs/audit/unused-exports.json` **đã được commit** → nếu không loại nó khỏi
corpus, script sẽ tự tham chiếu và **luôn báo 0** (false negative). Script đã
loại chính file kết quả + `js-reference-map.json` khỏi corpus.
