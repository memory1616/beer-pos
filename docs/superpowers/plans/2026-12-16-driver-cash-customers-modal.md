# Modal khách đã nộp tiền mặt — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bấm thẻ «Tiền mặt thu» trên dashboard mở modal, nhóm theo tài xế, liệt kê từng khách đã nộp tiền mặt trong ngày đang chọn.

**Architecture:** `DriverCollectionReportService.listCashCollectedFromCustomers(date)` đọc `driver_cash_collections` và trả mảng tài xế kèm các dòng khách. `getReport` gắn mảng đó vào `cashFromCustomers`. Dashboard lưu báo cáo vừa tải và vẽ modal từ đó, không gọi API mới.

**Tech Stack:** Node, Express, better-sqlite3, Jest, `views/dashboard.html`, `public/js/dashboard.js`. Modal dùng `modal-overlay-v2` và `modal-sheet-v2`.

**Spec:** `docs/superpowers/specs/2026-12-16-driver-cash-customers-modal-design.md`

## Global Constraints

- Chỉ đọc. Không ghi công nợ, không sửa phiếu, không đổi công thức tổng «Tiền mặt thu».
- Phiếu `status = 'reversed'` không nằm trong modal. Ngày khác `business_date` đang chọn không nằm trong modal.
- Hai lần thu cùng khách là hai dòng. Tên khách rỗng hoặc toàn khoảng trắng thành «Khách không tên».
- Không thêm màu hex. Số tiền dùng class có `tabular-nums` (`.ds-num` hoặc `.text-money`). Nút bấm là `<button>`, cao ít nhất 44px, focus thấy được.
- Máy làm việc là PowerShell. Không dùng `&&` của bash.
- Không commit và không đẩy remote trừ khi chủ quán yêu cầu trong lúc thực thi.

## Review Focus

- Phiếu đảo và phiếu ngày khác không làm tổng modal lệch khỏi thẻ. Test ở Task 1.
- Hai phiếu cùng khách vẫn là hai dòng và cộng đúng. Test ở Task 1.
- Tên khách trống không thành dòng trắng. Test ở Task 1.
- Đổi ngày trên ô `#driverReportDate` rồi bấm thẻ phải dùng `cashFromCustomers` của lần tải mới, không giữ danh sách ngày cũ. Test tĩnh ở Task 2 kiểm tra hàm vẽ nhận `report.cashFromCustomers`; người thực thi mở dashboard và đổi ngày để xác nhận.
- Bấm nền modal hoặc phím Escape đóng modal, không điều hướng sang trang khác. Người thực thi kiểm tra trên trình duyệt ở Task 2.

## File map

- Sửa `src/services/DriverCollectionReportService.js` — thêm `listCashCollectedFromCustomers`, gắn `cashFromCustomers` vào `getReport`, export hàm mới.
- Sửa `tests/dashboard-driver-collection-report.test.js` — phiếu mẫu có tên khách; assert danh sách và tổng.
- Sửa `views/dashboard.html` — thẻ tiền mặt thành button, thêm modal.
- Sửa `public/js/dashboard.js` — lưu báo cáo, mở và vẽ modal.

---

### Task 1: Danh sách khách theo tài xế

**Files:**
- Modify: `src/services/DriverCollectionReportService.js`
- Test: `tests/dashboard-driver-collection-report.test.js`

**Interfaces:**
- Consumes: `listDrivers()`, `normalizeDate`, bảng `driver_cash_collections` (`driver_username`, `customer_name`, `amount`, `business_date`, `status`, `id`).
- Produces: `listCashCollectedFromCustomers(date: string) -> Array<{ username: string, fullName: string, total: number, lines: Array<{ customerName: string, amount: number }> }>`. `getReport` thêm field `cashFromCustomers` cùng kiểu đó. Tài xế không có phiếu thì không có trong mảng. `total` làm tròn 2 chữ số như `cashCollected`.

- [ ] **Step 1: Write the failing test**

Trong `tests/dashboard-driver-collection-report.test.js`, cho `makeCashCollection` nhận `opts.customerName` (mặc định vẫn `'KHÁCH TEST'`) và `opts.status` (mặc định `'recorded'`). Thêm một test:

```js
it('liệt kê khách đã nộp tiền mặt theo tài xế, bỏ phiếu đảo và ngày khác', () => {
  makeCashCollection({
    driver: DRIVER_A, amount: 1200000, collectionNo: 'TT-MODAL-A-1',
    customerName: 'Quán Một',
  });
  makeCashCollection({
    driver: DRIVER_A, amount: 800000, collectionNo: 'TT-MODAL-A-2',
    customerName: 'Quán Một',
  });
  makeCashCollection({
    driver: DRIVER_A, amount: 50000, collectionNo: 'TT-MODAL-A-REV',
    customerName: 'Quán Ẩn', status: 'reversed',
  });
  makeCashCollection({
    driver: DRIVER_A, amount: 90000, collectionNo: 'TT-MODAL-A-OTHER',
    customerName: 'Quán Ngày Khác', date: '2026-11-28',
  });
  makeCashCollection({
    driver: DRIVER_B, amount: 300000, collectionNo: 'TT-MODAL-B-1',
    customerName: '   ',
  });

  const report = DriverCollectionReportService.getReport({ date: TEST_DATE });
  const groups = report.cashFromCustomers;

  expect(groups.map((g) => g.username)).toEqual([DRIVER_A, DRIVER_B]);
  expect(groups[0].lines).toEqual([
    { customerName: 'Quán Một', amount: 1200000 },
    { customerName: 'Quán Một', amount: 800000 },
  ]);
  expect(groups[0].total).toBe(2000000);
  expect(groups[0].total).toBe(report.drivers.find((d) => d.username === DRIVER_A).cashCollected);
  expect(groups[1].lines).toEqual([{ customerName: 'Khách không tên', amount: 300000 }]);
  expect(groups[1].fullName).toBe('Tài xế B');
  const modalSum = groups.reduce((sum, g) => sum + g.total, 0);
  expect(modalSum).toBe(report.totals.cashCollected);
});
```

`TEST_DATE` trong file này là `2026-11-29`. Dọn phiếu `TT-MODAL-%` trong `cleanup` bằng `collection_no LIKE 'TT-MODAL-%'`, cùng các phiếu test cũ.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/dashboard-driver-collection-report.test.js -t "liệt kê khách đã nộp tiền mặt" --coverage=false --forceExit --watchman=false`

Expected: FAIL vì `cashFromCustomers` chưa có.

- [ ] **Step 3: Implement `listCashCollectedFromCustomers(date)`**

Trong `DriverCollectionReportService.js`, đọc các phiếu `business_date = date` và `status != 'reversed'`. Bỏ qua `amount` bằng 0. Gom theo `driver_username`. `customerName` là `customer_name` đã trim; rỗng thì `'Khách không tên'`. `fullName` lấy từ `listDrivers()`, không có hồ sơ thì dùng username. Sắp tài xế theo `total` giảm dần rồi `localeCompare(..., 'vi')`. Dòng trong tài xế theo `id` tăng dần. Gắn kết quả vào `getReport` với key `cashFromCustomers`. Export hàm. Khi `getReport` lỗi, `cashFromCustomers` là `[]`.

- [ ] **Step 4: Run test to verify it passes**

Run lại lệnh Step 2. Expected: PASS. Rồi chạy cả file:

`npx jest tests/dashboard-driver-collection-report.test.js --coverage=false --forceExit --watchman=false`

Expected: mọi test trong file PASS.

- [ ] **Step 5: Không commit**

### Task 2: Modal trên dashboard

**Files:**
- Modify: `views/dashboard.html` (thẻ `#driverReportTotalCash` khoảng dòng 1274, thêm modal trước `</body>`)
- Modify: `public/js/dashboard.js` (`renderDriverCollectionReport`, gần dòng 329)
- Test: `tests/dashboard-driver-collection-report.test.js`

**Interfaces:**
- Consumes: `report.cashFromCustomers` từ Task 1. `Format.number` và `escapeHtml` đã có trong `dashboard.js`.
- Produces: nút `#driverReportCashCard` mở `#driverCashModal`. Hàm `renderDriverCashModal(report)` vẽ body từ `report.cashFromCustomers`. Đóng bằng `#driverCashModalClose`, bấm nền, và phím Escape.

- [ ] **Step 1: Write the failing test**

Thêm test đọc file, không cần DB:

```js
it('dashboard có nút Tiền mặt thu và modal khách đã nộp', () => {
  const html = fs.readFileSync(path.join(ROOT, 'views/dashboard.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/js/dashboard.js'), 'utf8');
  expect(html).toContain('id="driverReportCashCard"');
  expect(html).toContain('<button');
  expect(html).toContain('id="driverCashModal"');
  expect(html).toContain('modal-overlay-v2');
  expect(js).toContain('function renderDriverCashModal');
  expect(js).toContain('cashFromCustomers');
  expect(js).toContain('Escape');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/dashboard-driver-collection-report.test.js -t "dashboard có nút Tiền mặt thu" --coverage=false --forceExit --watchman=false`

Expected: FAIL vì chưa có id và hàm.

- [ ] **Step 3: Thêm modal và gắn nút**

Trong `views/dashboard.html`, đổi `div.kpi-card` bọc `#driverReportTotalCash` thành:

```html
<button type="button" class="kpi-card" id="driverReportCashCard" aria-label="Xem khách đã nộp tiền mặt">
```

Giữ label «Tiền mặt thu» và `#driverReportTotalCash`. Thêm modal `hidden center`, title «Tiền mặt đã thu», dòng ngày `#driverCashModalDate`, body `#driverCashModalBody`, nút đóng `#driverCashModalClose`.

Trong `public/js/dashboard.js`:
- `renderDriverCollectionReport` nhớ báo cáo vừa nhận vào biến module `_driverCollectionReport`.
- `renderDriverCashModal(report)` ghi ngày, rồi mỗi phần tử `cashFromCustomers`: tên tài xế, từng dòng khách + `Format.number(amount)` + `đ`, rồi dòng cộng của tài xế. Mảng rỗng hoặc thiếu thì một câu «Chưa thu tiền mặt trong ngày này». Mọi tên đi qua `escapeHtml`. Số tiền có class `ds-num`.
- Bấm `#driverReportCashCard` gọi `renderDriverCashModal(_driverCollectionReport)` và bỏ class `hidden` trên modal. Không `location.href`.
- Đóng modal: nút đóng, bấm đúng nền overlay, `keydown` Escape. Gắn listener một lần.

- [ ] **Step 4: Run tests**

Run cả file test như Task 1 Step 4. Expected: PASS.

Chạy `npm run lint:ui`. Expected: PASS.

- [ ] **Step 5: Không commit**

Mở dashboard local, đăng nhập admin, chọn ngày có tiền mặt, bấm thẻ. Modal hiện đúng khách của từng tài xế. Đổi ngày, bấm lại, danh sách đổi theo. Ngày trống hiện câu chưa thu. Escape đóng modal. Xem 390px và 1440px, sáng và tối. Không chụp tên khách thật.
