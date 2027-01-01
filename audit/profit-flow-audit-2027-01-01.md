# Audit luồng lợi nhuận — 2027-01-01

Phạm vi: cách tính `profit` lúc tạo/sửa đơn, đồng bộ offline, trả hàng/đổi bia,
nhập hàng (giá vốn), và mọi báo cáo tổng hợp (`dashboard`, `reportData`,
`analytics`, `batch`). Đối chiếu thêm dữ liệu thật trong `database.sqlite`
(chỉ đọc). Không sửa code nghiệp vụ trong lần audit này.

## 1. Công thức hiện tại (điểm tốt)

- Giá vốn lấy từ `products.cost_price` tại thời điểm bán và **snapshot** vào
  `sale_items.cost_price` — đổi giá vốn sau này không làm sai lợi nhuận lịch sử.
- Lợi nhuận từng dòng (online tạo/sửa đơn):
  `profit = (price - cost_price) * paid_quantity`, chỉ tính trên phần **tính tiền**
  (`routes/api/sale-handlers/create.js:368,401`, `update.js:176-178,295`).
  `sales.profit` = tổng các dòng; giá bán hiệu lực: giá riêng khách (`prices`)
  → `products.sell_price` → 0 (`shared.js:96-108`), có áp chiết khấu nhân viên.
- Đơn đặt trước `SCHEDULED` bị loại khỏi báo cáo doanh thu/lợi nhuận
  (`PreOrderSQL.COUNTED_FILTER`) — đúng.
- Tài xế không thấy `cost_price`/`profit` (đã có test `tests/driver-portal.test.js`).

## 2. Phát hiện

### P1 — Chi phí bia thưởng/tặng/đổi lỗi KHÔNG trừ vào lợi nhuận (làm lợi nhuận cao hơn thực tế)

- Dòng thưởng (`isRewardRow`) và dòng thưởng riêng đặt `profit = 0`
  (`create.js:384`, `shared.js:54-60`); đơn đổi bia lỗi (`type='replacement'`)
  cũng `profit = 0` (`returns.js:100-104`) và bị báo cáo loại khỏi mọi chỉ số.
- Hệ quả: hệ thống chỉ "mất" doanh thu của phần thưởng, **không ghi nhận giá vốn**
  của số lít đã giao tặng. Lợi nhuận báo cáo là lợi nhuận tiền mặt theo đơn,
  không phải lợi nhuận kinh tế.
- Bằng chứng dữ liệu: 660 dòng có `reward_quantity > 0`, giá vốn phần thưởng
  chưa trừ = **3.340.000đ**; 19 dòng đổi/tặng (`replacement`) giá vốn
  **368.000đ**; tổng dòng giá 0 (toàn bộ là thưởng) = 26 dòng / **3.708.000đ**.
  Riêng các khoản này hiện đang làm lợi nhuận toàn kỳ cao hơn thực tế khoảng
  3,7 triệu đồng, và mọi khuyến mãi/gift trong tương lai cũng vậy.

### P1 — Hai nguồn lợi nhuận không khớp nhau: `sales.profit` ≠ tổng `sale_items.profit`

- KPI dashboard/báo cáo chính cộng `SUM(sales.profit)`
  (`routes/dashboard.js:69,79`, `routes/reportData.js:270`), còn lợi nhuận theo
  sản phẩm/khách cộng `SUM(si.profit)` (`reportData.js:312,319`).
- Dữ liệu thật: **60 đơn** lệch (>1đ), tổng lệch **37.419.000đ**
  (`SUM(sales.profit)=330.126.014` so với `SUM(si.profit)=292.707.014`).
  59 đơn tháng 03–04/2026 không có dòng `sale_items` nào (dữ liệu legacy chỉ có
  header), cộng 1 đơn mới ngày 2026-11-29 (id `999346`, profit 10.000đ, 0 dòng)
  cần truy nguyên nhân (nhiều khả năng ghi từ đường đồng bộ chưa tạo items).
- Hệ quả: tổng lợi nhuận trên dashboard không bao giờ khớp tổng của bảng
  "lợi nhuận theo sản phẩm/khách" cho kỳ chứa các đơn này.

### P1 — Đường đồng bộ offline tin `cost_price`/`profit` từ client khi đơn không có thưởng

- `src/sync/saleRewardNormalizer.js:48-49` lấy `cost_price` và `profit` từ
  payload client (dù đã SELECT `cost_price` của sản phẩm ở dòng 37 nhưng không dùng).
  Chỉ khi `rewardApplied` server mới tính lại `total`/`profit`
  (`saleRewardNormalizer.js:155-161`); ngược lại `sync.js:805-806` dùng thẳng
  `data.profit` của client.
- Tương tự `routes/api/state.js:291` (`sale:update`) ghi thẳng `total`/`profit`
  client gửi, không tính lại.
- Đây là lỗ hổng toàn vẹn số liệu quan trọng nhất còn lại của luồng lợi nhuận:
  một client bị sửa/chiết khấu sai có thể làm sai lợi nhuận toàn hệ thống mà
  không cảnh báo. (Lường trước: quyền ghi chủ yếu qua LAN/admin nên rủi ro
  khai thác thấp hơn rủi ro lỗi dữ liệu vô tình.)

### P2 — Nhập hàng cập nhật giá vốn không nhất quán

- Tạo phiếu nhập (`POST /api/purchases`, `purchases.js:56-65`) **không** cập nhật
  `products.cost_price`; chỉ sửa phiếu nhập (`PUT`, dòng 177-192) mới ghi đè
  `cost_price = unit_price` của lần sửa cuối. Không có giá vốn bình quân/FIFO.
- Hệ quả: giá vốn dùng tính lợi nhuận phụ thuộc thao tác sửa phiếu, dễ stale;
  nhập mới với giá khác không ảnh hưởng lợi nhuận tới khi có người sửa phiếu
  hoặc sửa tay ở màn kho (`public/js/stock.js:615,631`).

### P2 — `routes/api/analytics.js` và `batch.js` tính lợi nhuận theo `quantity`, không theo `paid_quantity`

- `/profit-by-product` dùng `SUM(si.quantity * si.price/cost_price)`
  (`analytics.js:22-24`), thiếu lọc `archived=0` và `type='sale'`; `batch.js:401`
  cũng dùng `quantity`. Trái với `reportData.js` dùng `PAID_QUANTITY_SQL`.
- Hệ quả: kỳ có thưởng, hai trang báo cáo cho hai con số khác nhau cho cùng
  một chỉ tiêu "lợi nhuận theo sản phẩm".

### P2 — Trả hàng một phần có thể làm lệch số liệu và vượt số lượng trả

- `POST /:id/return-items` (`returns.js:398-406`) trừ lợi nhuận theo tỷ lệ
  `qty/quantity` trên `sale_items.profit`, nhưng không sửa `sale_items`:
  báo cáo theo dòng vẫn giữ lợi nhuận cũ → lệch với `sales.profit` sau khi trả.
- Kiểm tra vượt số lượng (`returns.js:313-315`) chỉ so với `quantity` gốc,
  không trừ số đã trả trước đó (`returned_quantity` theo dòng không được lưu)
  → trả lặp nhiều lần có thể vượt, làm `total`/`profit` âm.
- Trả toàn bộ (`returns.js:184,257`) hoàn kho theo `quantity` chứ không phải
  `delivered_quantity` (giao thừa phần thưởng sẽ hoàn thiếu kho).
- Hiện tại dữ liệu thật chưa có đơn trả một phần nào (0 đơn) nên đây là rủi ro
  tiềm ẩn, không phải số liệu đang sai.

### P2 — Bán dưới giá vốn không có rào chắn hay cảnh báo

- Giá bán từ client (`create.js:283-286`, `update.js:126`) và chiết khấu nhân
  viên đều có thể đẩy giá xuống dưới `cost_price`; server không cảnh báo.
- Dữ liệu thật: 7 dòng lợi nhuận âm, tổng **-1.340.986đ**. Trong đó đơn 700/701/703
  có `profit` âm dù `price > cost_price` (không khớp công thức — dữ liệu bị ghi
  lệch từ đường nào đó), đơn 316 giá bán 1đ (dữ liệu mẫu/test lọt hệ thống thật),
  đơn 999194 bán 10.000đ trong khi giá vốn 11.000đ (lỗ thật, không ai được báo).

### P3 — Lợi nhuận ròng ở dashboard trừ chi phí không nhất quán

- Dashboard: lợi nhuận ròng = `profit - expenses` (`public/js/dashboard.js:92,118`)
  nhưng truy vấn chi phí tháng/hôm nay ở `dashboard.js:230,250` **không lọc
  `archived=0`**, trong khi `reportData.js` có lọc. Hiện có 5 chi phí đã lưu trữ
  trị giá 66.280.000đ — dashboard vẫn trừ họ.
- Chi phí thưởng (P1) cũng không nằm trong chi phí này nên "lợi nhuận ròng"
  vẫn là lợi nhuận gộp trừ chi phí vận hành, tên gọi dễ gây hiểu nhầm.

### P3 — Chi tiết khác

- `profit-by-product` ở `reportData.js:312` tính `revenue/cost` theo
  `PAID_QUANTITY_SQL` nhưng cộng `SUM(si.profit)` — chỉ khớp khi mọi dòng đều
  ghi đúng công thức; 2 dòng hiện lệch công thức (đơn 700/701/703 nêu trên).
- Chưa có validation `cost_price > 0` khi tạo sản phẩm: hiện không có sản phẩm
  giá vốn 0 (tốt), nhưng thêm mới mà quên nhập giá vốn sẽ làm lợi nhuận bằng
  toàn bộ doanh thu.
- Đổi `products.cost_price` không ảnh hưởng đơn cũ (snapshot) — đúng thiết kế,
  nhưng báo cáo "giá vốn hiện tại" ở màn kho sẽ khác lợi nhuận đã ghi.

## 3. Khuyến nghị (theo thứ tự)

1. **Định nghĩa lại lợi nhuận kinh tế**: thêm cột/`reward_cost` cho phần giao
   thưởng/tặng/đổi lỗi (`Σ reward_quantity × cost_price` +
   `Σ delivered-paid`), và báo cáo hai dòng: "Lợi nhuận bán hàng" và
   "Lợi nhuận sau chi phí thưởng/tặng". Đây là thay đổi nghiệp vụ cần anh/chị
   chốt trước khi sửa.
2. **Một nguồn sự thật**: chuẩn hóa mọi báo cáo về `SUM(sale_items.profit)`
   (hoặc sửa `sales.profit` bằng job đối soát + chặn ghi khác đường tạo đơn);
   xử lý 60 đơn mồ côi (truy 999346, backfill/ghi chú 59 đơn legacy), thêm
   kiểm tra định kỳ `sales.profit = Σ si.profit`.
3. **Server là SSOT cho giá vốn ở sync**: `saleRewardNormalizer` dùng
   `products.cost_price` từ DB, bỏ `data.profit` fallback; `state.js sale:update`
   tính lại từ items như đường online.
4. **Giá vốn khi nhập**: `POST /purchases` cập nhật giá vốn bình quân gia quyền
   (giữ luôn `purchase_items.unit_price` để đối chiếu), bỏ ghi đè ở `PUT` hoặc
   tính lại bình quân khi sửa.
5. **Thống nhất báo cáo**: `analytics.js`/`batch.js` chuyển sang
   `PAID_QUANTITY_SQL` + lọc `archived/type='sale'`; dashboard lọc
   `expenses.archived=0`.
6. **Chặn bán dưới giá vốn**: cảnh báo (hoặc chặn với quyền thường) khi
   `price < cost_price`; sửa/vệ sinh 7 dòng lợi nhuận âm bất thường, đặc biệt
   đơn 316 giá 1đ.
7. **Trả hàng một phần**: lưu số đã trả theo từng dòng, chặn trả vượt lũy kế,
   và điều chỉnh `sale_items` (hoặc trừ phần đã trả trong mọi truy vấn theo dòng)
   để hai nguồn lợi nhuận khớp nhau sau khi trả.

## 3b. Đã sửa (2027-01-01) — áp dụng từ nay, không đụng dữ liệu cũ

Nguyên tắc: **không backfill/sửa 60 đơn lệch cũ**; công thức mới chỉ áp cho
đơn/phiếu phát sinh hoặc được tạo/sửa/trả từ nay.

- **Công thức lợi nhuận kinh tế mới** (`src/services/profitCalc.js` SSOT):
  `profit = price × paid_quantity − cost_price × delivered_quantity`.
  Chi phí bia thưởng/tặng/đổi bù (đã giao, không tính tiền) được trừ vào
  lợi nhuận thay vì ghi 0. Dòng legacy (`delivered_quantity = 0`) fallback
  về `quantity` để không phá dữ liệu cũ khi đọc báo cáo.
- **Tạo/sửa đơn online** (`create.js`/`update.js`/`shared.js`): dùng
  `profitCalc` cho mọi dòng incl. dòng thưởng riêng và quà
  immediate/deferred (tính lại sau `mergeImmediateGifts`); đảm bảo
  `sales.profit = SUM(sale_items.profit)` cho dữ liệu mới. Có
  `belowCostWarning` trong response + log khi `price < cost_price` (không chặn bán).
- **Đồng bộ offline** (`saleRewardNormalizer.js` + `sync.js`): server lấy
  `cost_price` từ `products`, bỏ qua `cost_price`/`profit` client, luôn tính
  lại `total`/`profit` phía server cho đơn có items (đơn không items giữ
  fallback tương thích cũ). `state.js sale:update` tính lại từ `sale_items` DB.
- **Trả hàng**: trả toàn bộ hoàn kho theo `delivered_quantity`; trả một phần
  gom theo `productId`, chặn lũy kế vượt số đã giao, trừ `sale_items.profit`
  theo tỷ lệ `returned/delivered` để hai nguồn khớp nhau.
- **Đổi lỗi/tặng** (`POST /replacement`): ghi `profit` âm bằng chi phí giá vốn
  phần bù, kèm `paid_quantity=0`, `delivered_quantity=quantity`.
- **Nhập hàng** (`POST/PUT purchases`, `POST stock/multiple`): cập nhật
  `products.cost_price` bình quân gia quyền trong cùng transaction
  (tồn ≤ 0 hoặc giá vốn cũ = 0 → lấy giá nhập mới).
- **Báo cáo thống nhất**: `analytics.js` (api + page), `batch.js` dùng
  `PAID_QUANTITY_SQL` cho doanh thu/số lượng tính tiền và
  `DELIVERED_QUANTITY_SQL × cost_price` cho giá vốn; thêm lọc
  `archived=0`, `type='sale'`, `status != 'returned'` còn thiếu.
  `dashboard.js` lọc `expenses.archived=0`. `reportData.js`: giá vốn theo
  số đã giao; lợi nhuận theo khách không còn loại dòng thưởng
  (`si.price > 0`) để khớp tổng lợi nhuận kinh tế.

Kiểm tra: `tests/profit-calc.test.js` (7 test) + 13 suite liên quan
(139 test) đạt; `npm run lint:ui` đạt.

## 4. Kết luận ngắn

Luồng cốt lõi (tạo/sửa đơn online) tính đúng và có snapshot giá vốn. Ba điểm
cần xử lý trước khi tin tuyệt đối vào con số lợi nhuận: (1) chi phí thưởng/tặng
chưa trừ, (2) 60 đơn lệch header/dòng làm hai báo cáo không khớp nhau
37,4 triệu, (3) đường đồng bộ offline vẫn tin số từ client. Ngoài ra là các
lệch nhất quán giữa các trang báo cáo và thiếu rào chắn bán dưới giá vốn.
