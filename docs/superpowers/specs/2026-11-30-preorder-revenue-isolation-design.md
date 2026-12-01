# Đơn đặt trước chưa release bị tính doanh thu — Design (rev. 2)

> **Trạng thái:** Chờ duyệt. Chưa sửa code.
> **Ngày:** 2026-11-30
> **Bản sửa:** rev.2 — bổ sung `routes/api/state.js`, `routes/api/sales.js` (walkin-kegs),
> `routes/customers.js`, `src/services/RegionService.js` vào scope vá; sửa nhận định sai
> về `routes/analytics.js` (giờ UTC); bổ sung cơ chế `getDeliveryDate(sale)` cho tầng JS.
> **Cơ sở:** bản rev.1 (`docs/superpowers/specs/2026-11-30-preorder-revenue-isolation-design.md`),
> đã đối chiếu lại bằng script độc lập trên bản sao `database.sqlite` ngày 30/11/2026.
> **Quyết định đã chốt với người đọc:** hướng **B** (vá + gộp SSOT), phạm vi **toàn bộ
> query doanh thu**, đơn `SCHEDULED` **vẫn hiện** trong danh sách (D2).

---

## 1. Vấn đề

### 1.1. Nguyên nhân gốc

Hệ thống có **3 định nghĩa "ngày giao"** tách rời:

| Nơi | Định nghĩa | Dùng cho |
|---|---|---|
| `PreOrderSQL.DELIVERY_DATE_EXPR` (SQL) | RELEASED → `preorder_date`; còn lại → `COALESCE(DATE(created_on), DATE(date))` | lọc danh sách giao hàng |
| `DeliveryService.getScheduledDateForSale` (JS) | RELEASED → `preorder_date`; còn lại → `created_on` | `delivery_records.scheduled_date` |
| `DuplicateSaleCheck.getSaleDeliveryDate` (JS) | có `preorder_status` → `preorder_date`; còn lại → `created_on` | chặn đơn trùng |

Riêng `DuplicateSaleCheck` **cố ý** dùng `preorder_date` cho cả `SCHEDULED`
(chặn trùng sớm), còn 2 nơi kia chỉ dùng `preorder_date` khi đã `RELEASED`.

Vấn đề không nằm ở 3 định nghĩa — nó nằm ở chỗ **các query doanh thu / sản
lượng lọc theo `s.date` mà không kèm `PreOrderSQL.COUNTED_FILTER`**.

Với đơn đặt trước, `sales.date` = **ngày giao** (có thể tương lai). Đơn chờ
(`SCHEDULED`) chưa giao, chưa gán tài xế, chưa có phiếu giao — nhưng vẫn bị
cộng vào doanh thu.

### 1.2. Hiện trường (đã kiểm chứng ngày 30/11/2026)

Đo trực tiếp trên bản sao `database.sqlite` với 1 đơn `SCHEDULED` giả lập
(`total = 555.000`, `date = preorder_date = 01/12/2026`, `created_on = 30/11/2026`):

| Nơi tính doanh thu | Kết quả đo | Đúng? |
|---|---|---|
| `routes/dashboard.js` → `todayStats` | `555.000` | ❌ chưa giao đã có doanh thu |
| `routes/dashboard.js` → `monthStats` | `1.681.000` (chứa cả đơn tháng sau) | ❌ |
| `routes/dashboard.js` → `topProducts` / `topCustomers` | chứa đơn đó | ❌ |
| `routes/reportData.js` → `revR` / `profR` / `ordR` | `1.026.000` | ❌ |
| `routes/reportData.js` → `todayDeliver` / `todayProducts` | `555.000` | ❌ |
| `src/services/DailyReportService.js` → `queryDayStats` | `555.000` | ❌ (gửi Zalo 21:30) |
| `routes/api/analytics.js` → `profit-by-product` / `profit-by-customer` | không có filter | ❌ |
| `routes/api/analytics.js` → `daily-cashflow` | không có filter | ❌ |
| `routes/analytics.js` → `/summary` (today/month/monthlyRaw) | không có filter | ❌ |
| `routes/api/batch.js` → `getRevenueAnalytics` / `getProductAnalytics` / `getCustomerAnalytics` | không có filter | ❌ |
| `src/services/index.js` → `AnalyticsService.getDashboardSummary` | không có filter | ❌ |
| `routes/customers.js` → `/data` (`monthly_revenue`, `total_revenue`) | không có filter | ❌ |
| `src/services/RegionService.js` → `getStats` (revenue, liters) | không có filter | ❌ |
| `routes/api/sales.js` → `/walkin-kegs/summary` (group `strftime('%Y-%m', date)`) | đơn tháng sau lọt vào tháng này | ❌ |
| `routes/api/state.js` → `state.sales` ("Today's Sales") | chứa đơn | ⚠️ xem D2 |
| `routes/api/customers.js` → monthly revenue/kegs | `0` | ✅ đã có `COUNTED_FILTER` |
| `src/services/DriverCollectionReportService.js` | `0` | ✅ đã có `COUNTED_FILTER` |
| `routes/api/driver.js` → kegs/liters/pending | đã có `COUNTED_FILTER` | ✅ |
| `routes/api/sales.js` → stats / restore | đã có `COUNTED_FILTER` | ✅ |

### 1.3. Hệ quả nghiệp vụ

1. **Trước 07:00 ngày giao**, dashboard + `/report/data` + báo cáo Zalo 21:30
   đã hiện doanh thu của đơn **chưa release**. Trong khi đó
   `customer_monthly_stats` (sản lượng khách) **cố ý hoãn** tới lúc release
   (`PreOrderService.addMonthlyVolume`) → **số doanh thu lệch số sản lượng**.
2. **�ơn giao tháng sau bị cộng vào tháng hiện tại** → `monthStats`, `topProducts`,
   `topCustomers` trên dashboard sai; báo cáo tháng lệch; `routes/customers.js`
   hiện `monthly_revenue` của khách gồm đơn giao tháng sau.
3. Đơn đặt trước giao **hôm nay** (lập hôm qua) hiện doanh thu **trước khi
   giao** — sai nghiệp vụ "chỉ ghi nhận doanh thu khi đẩy vào giao hàng".

### 1.4. Cái gì ĐÃ đúng (không được phá)

- `routes/api/customers.js` — dùng `COUNTED_FILTER` / `COUNTED_FILTER_NO_ALIAS`.
- `routes/api/sales.js` (khối stats, restore) — dùng `COUNTED_FILTER`.
- `routes/api/driver.js` — dùng `COUNTED_FILTER`.
- `src/services/DriverCollectionReportService.js` — dùng `COUNTED_FILTER`.
- `routes/sales.js`, `routes/api/driverSale.js` — dùng `DELIVERY_DATE_EXPR`
  (bộ lọc "hôm nay" của danh sách đơn) — **giữ nguyên hành vi**.
- `src/services/saleDelete.js` — đã biết đơn `SCHEDULED` chưa cộng sản lượng
  nên **không** hoàn trả khi xoá.

---

## 2. Quyết định nghiệp vụ (đã chốt)

| # | Quyết định | Lý do |
|---|---|---|
| D1 | Đơn `SCHEDULED` **KHÔNG** tính vào doanh thu / sản lượng / lít bán | chưa giao, chưa ghi nhận doanh thu — khớp `COUNTED_FILTER` hiện có |
| D2 | Đơn `SCHEDULED` **VẪN xuất hiện** trong danh sách "hôm nay" (`/sale/history`, `/api/driver/sale/history`, `/api/state`) | người dùng vừa lập đơn hôm nay vẫn muốn thấy nó trong "ĐƠN GẦN ĐÂY" |
| D3 | Đơn `SCHEDULED` giao **tương lai** không được cộng vào tháng hiện tại | `sales.date` là ngày giao tương lai, không phải ngày lập |
| D4 | Không sửa dữ liệu lịch sử | đã đối soát; `scripts/ops/backfill-preorder-delivery-date.js` đã loại phần backfill |
| D5 | Không thêm cột `sales.delivery_date` | không cần cho lỗi này; rủi ro backfill quá lớn |
| D6 | Đơn `SCHEDULED` **không** được cộng sản lượng vào `customer_monthly_stats` | đã đúng sẵn (`PreOrderService.addMonthlyVolume` chỉ chạy lúc release; `saleDelete.js` đã biết) — **không đụng** |

---

## 3. Hướng tiếp cận

### 3.1. Các hướng đã cân nhắc

**A. Vá tập trung lớp báo cáo.** Thêm `COUNTED_FILTER` vào các query doanh thu.
- Trade-off: rẻ, sửa đúng lỗi. Nhưng để nguyên 3 định nghĩa "ngày giao" rời
  rạc → refactor sau lại phá. Đồng thời D3 cần thêm điều kiện `s.date <= hôm nay`
  ở từng query → dễ sót.

**B. Vá + gộp về một SSOT "ngày giao".** Thêm vào `PreOrderSQL` một hàm JS
`getDeliveryDate(sale)` là nguồn sự thật duy nhất cho ngày giao ở tầng JS, và
dùng lại cho `DeliveryService.getScheduledDateForSale` +
`DuplicateSaleCheck.getSaleDeliveryDate`. Thêm `PreOrderSQL.DELIVERY_DATE_EXPR`
đã có sẵn dùng cho SQL.
- Trade-off: thêm 1 tầng abstraction, phải cẩn thận vì `DuplicateSaleCheck`
  cố ý khác 2 nơi kia (dùng `preorder_date` cả khi `SCHEDULED`).

**C. Viết lại tầng ngày.** Thêm cột `sales.delivery_date` thật + backfill.
- Trade-off: sạch nhất về lâu dài nhưng cần migration + backfill dữ liệu đã đối
  soát → rủi ro cao, tốn công, **không cần** cho lỗi hiện tại.

**→ Chọn B** (đã chốt). Lỗi doanh thu là triệu chứng; nguyên nhân là "ngày giao" có nhiều
bản sao + phần lớn code quên dùng bộ lọc chờ. B vừa sửa đúng chỗ, vừa khoá
lại bằng test để lần refactor sau không phá.

### 3.2. Cơ chế chốt tái phát

#### 3.2.1. Tầng SQL

Ba điều kiện SQL trong `PreOrderSQL`, dùng chung:

| Hằng số | Ý nghĩa | Dùng ở |
|---|---|---|
| `COUNTED_FILTER` | loại đơn `SCHEDULED` | query doanh thu/sản lượng (**đã có**) |
| `COUNTED_FILTER_NO_ALIAS` | như trên, không alias | query không JOIN (**đã có**) |
| `DELIVERY_DATE_EXPR` | biểu thức ngày giao (alias `s.`) | lọc theo ngày giao (**đã có**) |

**Bổ sung (mới):**

| Hằng số | Ý nghĩa | Dùng ở |
|---|---|---|
| `NOT_FUTURE_FILTER` | `DATE(s.date) <= DATE(?)` — loại đơn giao tương lai khỏi kỳ hiện tại | query lọc theo kỳ (tháng/tuần) |
| `NOT_FUTURE_FILTER_NO_ALIAS` | bản không alias | query không JOIN |

Điểm mấu chốt cho **D3**: khi lọc "tháng hiện tại" theo `s.date`, đơn `SCHEDULED`
có `s.date` là ngày giao tương lai. Nếu chỉ thêm `COUNTED_FILTER` thì đơn
`SCHEDULED` giao 05/12 vẫn lọt vào kỳ "tháng 12" khi kỳ đó bắt đầu từ 01/12.

→ Với các query **lọc theo kỳ (ngày/tháng/tuần)**, dùng điều kiện kép:

```
AND <COUNTED_FILTER>              -- đơn chờ không tính doanh thu
AND DATE(s.date) <= DATE(:today)  -- không tính đơn giao tương lai
```

**An toàn tuyệt đối**: đơn thường có `date` = ngày lập = ≤ hôm nay (cutoff 19:00
đã bỏ từ 2026-11-18, `getBusinessDateStr()` = ngày lịch thực). Đơn `RELEASED`
có `s.date` = `preorder_date`; nếu `preorder_date` ≤ hôm nay thì `s.date` cũng
≤ hôm nay. → điều kiện này **không loại nhầm** đơn nào đã được ghi nhận.

#### 3.2.2. Tầng JS — `getDeliveryDate(sale)`

Nguồn sự thật duy nhất cho ngày giao ở tầng JS, đặt trong `PreOrderSQL.js`
(nơi đã có `DELIVERY_DATE_EXPR`):

```js
getDeliveryDate(sale, opts = {}) // → 'YYYY-MM-DD' | null
```

| Case | `getDeliveryDate` | `DeliveryService` (cũ) | `DuplicateSaleCheck` (cũ) |
|---|---|---|---|
| thường | `created_on` ?? `date` | `created_on` ?? `date` | `created_on` ?? `date` |
| `RELEASED` | `preorder_date` | `preorder_date` | `preorder_date` |
| `SCHEDULED` | `preorder_date` khi `opts.includeScheduled`; ngược lại `created_on` | `created_on` | `preorder_date` |

- `DeliveryService.getScheduledDateForSale` → gọi `getDeliveryDate(sale)` (mặc định `includeScheduled = false`) → **giữ nguyên hành vi**.
- `DuplicateSaleCheck.getSaleDeliveryDate` → gọi `getDeliveryDate(sale, { includeScheduled: true })` → **giữ nguyên hành vi**.

Khác biệt duy nhất là `SCHEDULED`, và cả 2 hành vi cũ đều được bảo toàn.
Hàm phải **parse chuỗi ngày** (`'YYYY-MM-DD'`, có thể kèm giờ) → trả về phần ngày,
giống hàm `take()` hiện có trong cả 2 file.

---

## 4. Phạm vi thay đổi

### 4.1. `src/services/PreOrderSQL.js` — SSOT

Thêm (không sửa hành vi cũ):

- `NOT_FUTURE_FILTER` — điều kiện lọc đơn giao tương lai (alias `s.`).
- `NOT_FUTURE_FILTER_NO_ALIAS` — bản không alias.
- `getDeliveryDate(sale, opts)` — hàm JS: ngày giao của 1 row `sales`.

### 4.2. Các file cần vá

Mỗi dòng trong bảng = 1 vị trí cần thêm `COUNTED_FILTER` và (nếu lọc theo kỳ
mở rộng) `NOT_FUTURE_FILTER`.

| File | Vị trí | Loại số liệu |
|---|---|---|
| `routes/dashboard.js` | `todayStats`, `monthStats`, `topProducts`, `topCustomers`, `kpiAlerts` (subquery), `freeLitersMonth`, `avgPrice` | doanh thu/lít/tháng |
| `routes/reportData.js` | `revR`/`profR`/`ordR`, `daily`, `profitByProduct`, `profitByCustomer`, `literRows`, `todayDeliver`, `todayProducts` | báo cáo trang Báo cáo |
| `src/services/DailyReportService.js` | `queryDayStats` (5 query) | báo cáo Zalo 21:30 |
| `routes/analytics.js` | `todayStats`, `monthStats`, `topProducts`, `topCustomers`, `monthlyRaw` | trang Analytics |
| `routes/api/analytics.js` | `profit-by-product`, `profit-by-customer`, `daily-cashflow` | API Analytics |
| `routes/api/batch.js` | `getRevenueAnalytics`, `getProductAnalytics`, `getCustomerAnalytics` | batch API |
| `src/services/index.js` (`AnalyticsService`) | `getDashboardSummary` (revenue, topProducts) | batch API |
| `routes/customers.js` | `/data`: `cm.monthly_revenue`, `cs.total_revenue` | trang Khách hàng |
| `src/services/RegionService.js` | `getStats` (revenue, liters) | thống kê khu vực |
| `routes/api/sales.js` | `/walkin-kegs/summary` (group `strftime('%Y-%m', date)`) | tổng hợp vỏ khách lẻ |

⚠️ `routes/api/state.js` (`state.sales`) — theo **D2** đơn `SCHEDULED` **vẫn hiện**
→ **KHÔNG** thêm `COUNTED_FILTER` vào đây. Endpoint này đã dùng `DELIVERY_DATE_EXPR`
nên đơn `SCHEDULED` (chưa release) không xuất hiện ở đây vốn vậy — giữ nguyên.

⚠️ `routes/api/sales.js` (`GET /api/sales`) và `routes/api/driver.js`
   (`GET /api/driver/sales`) là **danh sách đơn**, không phải số liệu → theo D2
   giữ nguyên (đơn `SCHEDULED` vẫn hiện).

⚠️ `src/services/index.js` — các query `strftime('%Y-%m', s.date)` dùng cho
**tính thưởng sản lượng** (`_getMonthlyLiters`, `getPromotionStatus`) cố ý
dựa trên `s.date` và **không** có `COUNTED_FILTER` → **không đụng** trong đợt này
(phạm vi riêng, cần audit riêng vì có thể tính thưởng sớm). Ghi rõ ra khỏi scope.

⚠️ `routes/api/customers.js` dòng 167 & 891 (`last_sale`, `ORDER BY date DESC`) —
với đơn đặt trước, `date` là ngày giao **tương lai** → "ngày mua gần nhất" của
khách có thể là ngày tương lai → `days_ago` âm. Không tính doanh thu nhưng
cùng nhóm "ngày giao vs ngày lập" → **đưa vào scope** (Task riêng).

### 4.3. Test

| File | Nội dung |
|---|---|
| `tests/preorder-revenue-isolation.test.js` (mới) | dashboard / reportData / DailyReportService / analytics / batch / customers / RegionService **không** tính đơn `SCHEDULED`; đơn giao tháng sau không lọt vào tháng hiện tại; đơn `RELEASED` vẫn tính đúng; đơn thường không đổi |
| `tests/preorder-delivery-date.test.js` (sửa) | `getDeliveryDate` khớp `DELIVERY_DATE_EXPR` cho cả 3 trạng thái; `includeScheduled` giữ hành vi `DuplicateSaleCheck` |

---

## 5. Rủi ro & giảm thiểu

| Rủi ro | Giảm thiểu |
|---|---|
| Số liệu cũ (đã đối soát) thay đổi khi sửa query | `COUNTED_FILTER` chỉ loại `SCHEDULED`; hiện tại DB vận hành có **0** đơn `SCHEDULED`/`RELEASED` → số liệu hiện tại **không đổi**. Tương lai mới đúng hơn |
| Đơn `RELEASED` mất khỏi báo cáo | test khẳng định đơn `RELEASED` vẫn tính vào đúng ngày giao |
| Điều kiện `DATE(s.date) <= :today` loại nhầm đơn thường tạo sau 19:00 | `sales.date` cho đơn thường = ngày nghiệp vụ = ngày lập (cutoff đã bỏ 2026-11-18) → không có đơn thường nào có `date` > hôm nay |
| `DuplicateSaleCheck` đổi hành vi → chặn trùng sai | giữ nguyên qua tham số `includeScheduled`; test chốt |
| `getDeliveryDate` parse sai định dạng ngày | dùng lại logic `take()` (`/^(\d{4}-\d{2}-\d{2})/`) đã có ở cả 2 file; test 3 trạng thái |
| `routes/analytics.js` dùng `new Date().toISOString()` (giờ UTC) | sửa dùng `db.getVietnamDateStr()` / `db.getBusinessDateStr()` để khớp phần còn lại; test chốt múi giờ |

---

## 6. Ngoài phạm vi (anti-goals)

- ❌ Không backfill / sửa dữ liệu lịch sử.
- ❌ Không thêm cột `sales.delivery_date`.
- ❌ Không đổi hành vi **danh sách đơn** (`/sale/history`, `/api/driver/sale/history`,
  `/api/state`, `GET /api/sales`, `GET /api/driver/sales`) — đơn `SCHEDULED` vẫn hiện.
- ❌ Không sửa logic **tính thưởng sản lượng** (`_getMonthlyLiters`,
  `getPromotionStatus`) — cần audit riêng.
- ❌ Không đổi lịch release 07:00.
- ❌ Không đụng `customer_monthly_stats` (đã đúng — D6).

---

## 7. Ghi chú cho người đọc tài liệu

- `routes/analytics.js` (trang Analytics cũ) dùng `new Date().toISOString()` → lấy
  ngày theo **giờ UTC**, lệch 1 ngày so với phần còn lại hệ thống (giờ VN).
  Trong scope này sửa luôn cho khớp. Đây là điểm **sai** so với bản rev.1
  (rev.1 chỉ nêu "vá thêm filter", không nêu lệch múi giờ).
- `routes/api/sales.js` `/walkin-kegs/summary` group theo
  `strftime('%Y-%m', date)` → đơn đặt trước khách lẻ giao tháng sau lọt vào
  tháng này. Cùng nhóm lỗi D3 → **đưa vào scope** (bản rev.1 chỉ nêu ở mục
  "câu hỏi còn mở", chưa đưa vào scope chính).
- `routes/api/state.js` `state.sales` — theo D2 **không** vá (đơn `SCHEDULED`
  vẫn hiện). Bản rev.1 liệt kê nó như nơi "sai"; rev.2 sửa lại theo D2.
