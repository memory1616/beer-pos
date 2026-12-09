# Phiếu lương chi tiết (in / xem trước khi trả) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thêm phiếu lương chi tiết in được (giấy hoặc PDF) cho cả Sales và tài xế, để nhân viên xem trước khi nhận tiền.

**Architecture:** Phần dựng nội dung phiếu nằm trong một module thuần JS dùng chung (`public/js/payslip.js`) để test được bằng Jest. View `views/sales-staff.html` chỉ lo mở/đóng sheet, tải dữ liệu lương đã có sẵn và in. Không đổi công thức lương, API hay trạng thái thanh toán.

**Tech Stack:** Vanilla JS (browser + CommonJS cho test), Jest, HTML/CSS in A4 với `@media print`.

**Spec:** Thiết kế ngắn đã được duyệt trong hội thoại (phiếu 1 trang A4, tên công ty `Bia Tươi Gia Huy`, áp dụng cho cả Sales và tài xế).

## Global Constraints

- Toàn bộ nội dung hiển thị bằng **tiếng Việt**.
- Tên công ty trên phiếu đúng nguyên văn: `Bia Tươi Gia Huy`.
- Không đổi công thức tính lương, API, dữ liệu hay trạng thái `paid`/`pending`.
- Phiếu chỉ để xem/đối chiếu; trạng thái thanh toán chỉ đổi khi bấm nút “Đã trả” hiện có.
- Không thêm thư viện ngoài; dùng `Intl.NumberFormat('vi-VN')`.
- Bố cục in: A4 dọc, nền trắng, chữ đen (kể cả khi app đang dark mode).
- Tiền tệ hiển thị dạng `1.234.567 đ`; giá trị thiếu/không hợp lệ hiển thị `0 đ` (không bao giờ `NaN`).

## Review Focus

- Tên nhân viên chứa ký tự `<`, `&`, `"` — phải được escape, không chèn HTML.
- Trường dữ liệu `null`/`undefined` (thưởng, phạt, ứng, hoa hồng) — phải hiển thị `0 đ`.
- In khi đang dark mode / mobile — phiếu vẫn trắng đen, không bị cắt trang.
- Tháng 1..9 và tháng 10..12 — tiêu đề luôn đúng `Tháng M/YYYY`.
- Sales/tài xế chưa có bản ghi lương tháng đó — phiếu hiển thị 0 đ, không ném lỗi.

---

### Task 1: Module dựng phiếu lương `Payslip`

**Files:**
- Create: `public/js/payslip.js`
- Test: `tests/payslip.test.js`

**Interfaces:**
- Consumes: không có.
- Produces:
  - `Payslip.COMPANY: string` = `'Bia Tươi Gia Huy'`
  - `Payslip.money(amount: number|string|null|undefined) -> string`
  - `Payslip.esc(value: any) -> string`
  - `Payslip.sales({ staffName: string, year: number|string, month: number|string, salary: object }) -> string`
  - `Payslip.driver({ driverName: string, year: number|string, month: number|string, salary: object, advances?: object[] }) -> string`
  - `salary` (Sales) dùng các trường: `totalLiters, totalSalary, commissionAmount, totalAmount, newCustomersCount, minimumKegLiters, byProductType, isPaid`.
  - `salary` (Tài xế) dùng các trường: `baseSalary, standardWorkDays, dailyRate, workDays, proratedBase, bonus, deduction, grossTotal, advanceTotal, total, isPaid`.
  - `advances` phần tử: `{ amount, method, note, status, created_at }`.
  - Mỗi hàm trả về một chuỗi HTML của khối `<div class="payslip">…</div>`.

- [ ] **Step 1: Write the failing test**

```js
// tests/payslip.test.js
const Payslip = require('../public/js/payslip.js');

const salesSalary = {
  totalLiters: 1234.5,
  totalSalary: 1234567,
  commissionAmount: 500000,
  totalAmount: 1734567,
  newCustomersCount: 1,
  minimumKegLiters: 200,
  byProductType: { keg: { liters: 1200, salary: 1200000 }, box: { liters: 34.5, salary: 34567 } },
  isPaid: false,
};

const driverSalary = {
  baseSalary: 7800000,
  standardWorkDays: 26,
  dailyRate: 300000,
  workDays: 22,
  proratedBase: 6600000,
  bonus: 200000,
  deduction: 50000,
  grossTotal: 6750000,
  advanceTotal: 1000000,
  total: 5750000,
  isPaid: false,
};

describe('Payslip.money', () => {
  test('định dạng tiền Việt Nam', () => {
    expect(Payslip.money(1234567)).toBe('1.234.567 đ');
  });
  test('giá trị thiếu hoặc không hợp lệ trả 0 đ', () => {
    expect(Payslip.money(null)).toBe('0 đ');
    expect(Payslip.money(undefined)).toBe('0 đ');
    expect(Payslip.money('abc')).toBe('0 đ');
  });
});

describe('Payslip.esc', () => {
  test('escape ký tự HTML', () => {
    expect(Payslip.esc('<b>"A" & B</b>')).toBe('&lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt;');
  });
});

describe('Payslip.sales', () => {
  test('có tên công ty, tiêu đề tháng và tổng cần trả', () => {
    const html = Payslip.sales({ staffName: 'Nguyễn Văn A', year: 2026, month: 12, salary: salesSalary });
    expect(html).toContain('Bia Tươi Gia Huy');
    expect(html).toContain('Tháng 12/2026');
    expect(html).toContain('1.734.567 đ');
    expect(html).toContain('Nguyễn Văn A');
  });
  test('tháng 1 chữ số vẫn hiển thị đúng', () => {
    const html = Payslip.sales({ staffName: 'A', year: 2026, month: 1, salary: salesSalary });
    expect(html).toContain('Tháng 1/2026');
  });
  test('escape tên nhân viên', () => {
    const html = Payslip.sales({ staffName: '<script>x</script>', year: 2026, month: 12, salary: salesSalary });
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;');
  });
  test('không có dữ liệu sản phẩm vẫn không ném lỗi', () => {
    const html = Payslip.sales({ staffName: 'A', year: 2026, month: 12, salary: {} });
    expect(html).toContain('0 đ');
    expect(html).not.toContain('NaN');
  });
});

describe('Payslip.driver', () => {
  test('có đủ thưởng, phạt, ứng và thực nhận', () => {
    const html = Payslip.driver({ driverName: 'Trần B', year: 2026, month: 12, salary: driverSalary, advances: [] });
    expect(html).toContain('Bia Tươi Gia Huy');
    expect(html).toContain('Tháng 12/2026');
    expect(html).toContain('200.000 đ'); // thưởng
    expect(html).toContain('50.000 đ'); // phạt
    expect(html).toContain('1.000.000 đ'); // ứng
    expect(html).toContain('5.750.000 đ'); // thực nhận
  });
  test('bỏ qua khoản ứng đã huỷ', () => {
    const html = Payslip.driver({
      driverName: 'B',
      year: 2026,
      month: 12,
      salary: driverSalary,
      advances: [
        { amount: 500000, method: 'cash', status: 'active', created_at: '2026-12-02' },
        { amount: 900000, method: 'cash', status: 'cancelled', created_at: '2026-12-03' },
      ],
    });
    expect(html).toContain('500.000 đ');
    expect(html).not.toContain('900.000 đ');
  });
  test('không có dữ liệu lương vẫn không ném lỗi', () => {
    const html = Payslip.driver({ driverName: 'B', year: 2026, month: 12, salary: {} });
    expect(html).toContain('0 đ');
    expect(html).not.toContain('NaN');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/payslip.test.js --coverage=false`
Expected: FAIL — `Cannot find module '../public/js/payslip.js'`.

- [ ] **Step 3: Implement `public/js/payslip.js`**

Khung module (giữ đúng tên và chữ ký ở Interfaces):

```js
/**
 * Phiếu lương chi tiết (Sales + tài xế) — dựng HTML, không phụ thuộc DOM.
 * Dùng được ở browser (window.Payslip) và Jest (module.exports).
 */
var Payslip = (function () {
  'use strict';
  var COMPANY = 'Bia Tươi Gia Huy';

  function esc(v) { /* thay & < > " ' */ }
  function money(v) { /* Number -> Intl vi-VN + ' đ'; NaN/null -> '0 đ' */ }
  function monthTitle(year, month) { return 'Tháng ' + Number(month) + '/' + Number(year); }
  function header(title) { /* tên công ty + tiêu đề + dòng kẻ */ }
  function row(label, value, opts) { /* 1 dòng nhãn/giá trị; opts.total để in đậm */ }
  function signatures() { /* Người lập phiếu | Người nhận + dòng ngày tháng để trống */ }

  function sales(input) {
    // Tên, chức vụ "Nhân viên Sales", kỳ lương
    // Tổng lít, từng loại sản phẩm (keg/pet/bottle/box/other với nhãn tiếng Việt),
    // lương sản lượng, hoa hồng (kèm số khách đạt), TỔNG CẦN TRẢ
    return '<div class="payslip">' + header(...) + ... + '</div>';
  }

  function driver(input) {
    // Tên, chức vụ "Tài xế", kỳ lương
    // Lương tháng, lương/ngày (÷ standardWorkDays || 26), số ngày công,
    // lương theo ngày công, thưởng, phạt/trừ, tổng trước ứng,
    // các khoản ứng (bỏ 'cancelled'), THỰC NHẬN
    return '<div class="payslip">' + header(...) + ... + '</div>';
  }

  return { COMPANY: COMPANY, esc: esc, money: money, sales: sales, driver: driver };
})();

if (typeof module !== 'undefined' && module.exports) { module.exports = Payslip; }
```

Quy ước nội dung bắt buộc:
- Khối đầu: `<div class="payslip__company">Bia Tươi Gia Huy</div>` + `<div class="payslip__title">PHIẾU LƯƠNG</div>` + `monthTitle(...)`.
- Dòng tổng cuối cùng dùng class `payslip__row payslip__row--total`.
- Mỗi dòng: `<div class="payslip__row"><span class="payslip__label">…</span><span class="payslip__value">…</span></div>`.
- Nhãn loại sản phẩm: `keg` → `Keg (bồn)`, `pet` → `Pet (chai nhựa)`, `bottle` → `Chai`, `box` → `Thùng`, khác → `Khác`.
- Tài xế: `grossTotal` hiển thị `money(salary.grossTotal)`, nếu thiếu thì `money((proratedBase||0) + (bonus||0) - (deduction||0))`.
- Khoản ứng hiển thị: `money(a.amount)` + phương thức + ghi chú + ngày (`created_at` cắt 10 ký tự).
- Cuối phiếu: ghi chú nhỏ `Phiếu xem trước khi thanh toán. Trạng thái thanh toán chỉ thay đổi khi quản lý đánh dấu “Đã trả”.`
- Nếu `salary.isPaid` thì thêm dòng `Đã thanh toán`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/payslip.test.js --coverage=false`
Expected: PASS (toàn bộ test trong file).

- [ ] **Step 5: Commit**

```bash
git add public/js/payslip.js tests/payslip.test.js
git commit -m "feat(payslip): add payslip HTML builder for sales and drivers"
```

---

### Task 2: Sheet phiếu lương, CSS in A4 và nút mở trong `views/sales-staff.html`

**Files:**
- Modify: `views/sales-staff.html` (style in-page, markup sheet, script include, 2 hàm mở phiếu, 2 nút)
- Test: `tests/payslip.test.js` (thêm nhóm test guard cho view)

**Interfaces:**
- Consumes: `Payslip.sales(...)`, `Payslip.driver(...)`, `Payslip.money(...)` từ Task 1.
- Produces (hàm global trong view):
  - `openSalesPayslip() -> Promise<void>`
  - `openDriverPayslip() -> Promise<void>`
  - `closePayslip() -> void`
  - `printPayslip() -> void`
  - DOM ids: `payslipModal`, `payslipPaper`, `payslipTitle`.

- [ ] **Step 1: Write the failing test (guard cho view)**

Thêm vào cuối `tests/payslip.test.js`:

```js
const fs = require('fs');
const path = require('path');

describe('views/sales-staff.html — phiếu lương', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'sales-staff.html'), 'utf8');

  test('nạp module payslip.js', () => {
    expect(view).toContain('/js/payslip.js');
  });
  test('có sheet và khung phiếu', () => {
    expect(view).toContain('id="payslipModal"');
    expect(view).toContain('id="payslipPaper"');
  });
  test('có nút mở phiếu cho Sales và tài xế', () => {
    expect(view).toContain('onclick="openSalesPayslip()"');
    expect(view).toContain('onclick="openDriverPayslip()"');
  });
  test('có CSS in ẩn phần còn lại của trang', () => {
    expect(view).toMatch(/@media print/);
    expect(view).toContain('#payslipPaper');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/payslip.test.js --coverage=false`
Expected: FAIL ở nhóm test mới (view chưa có `payslipModal`).

- [ ] **Step 3: Thêm CSS vào khối `<style>` của view**

Chèn sau nhóm `.ss-sheet-footer`:

```css
/* ── Phiếu lương ─────────────────────────────────────────────── */
.payslip {
  background: #fff;
  color: #111;
  padding: 20px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
}
.payslip__company { font-size: 16px; font-weight: 800; text-transform: uppercase; }
.payslip__title { font-size: 15px; font-weight: 800; margin-top: 10px; text-align: center; letter-spacing: .5px; }
.payslip__period { text-align: center; margin-bottom: 12px; }
.payslip__meta { margin: 10px 0; padding-bottom: 8px; border-bottom: 1px solid #ccc; }
.payslip__row { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; }
.payslip__row--total { border-top: 2px solid #111; margin-top: 6px; padding-top: 8px; font-weight: 800; font-size: 15px; }
.payslip__label { text-align: left; }
.payslip__value { white-space: nowrap; font-variant-numeric: tabular-nums; }
.payslip__sign { display: flex; justify-content: space-between; margin-top: 28px; text-align: center; }
.payslip__note { margin-top: 14px; font-size: 11px; color: #555; font-style: italic; }

@media print {
  @page { size: A4 portrait; margin: 12mm; }
  html, body { background: #fff !important; }
  body > :not(#payslipModal) { display: none !important; }
  #payslipModal { position: static !important; inset: auto !important; display: block !important; }
  #payslipModal .ss-sheet-backdrop,
  #payslipModal .ss-sheet-handle,
  #payslipModal .ss-sheet-header,
  #payslipModal .ss-sheet-footer { display: none !important; }
  #payslipModal .ss-sheet {
    max-height: none; width: auto; max-width: none; margin: 0;
    border-radius: 0; box-shadow: none; animation: none; background: #fff !important;
  }
  #payslipModal .ss-sheet-body { overflow: visible; padding: 0; }
  .payslip { padding: 0; border-radius: 0; }
}
```

- [ ] **Step 4: Thêm script include, markup sheet và nút**

Script (sau dòng `utils.js`):
```html
<script src="/js/payslip.js"></script>
```

Nút Sales (trong `#salaryDetail` header, cạnh `markPaidBtn`, dòng ~650):
```html
<button type="button" class="ss-btn ss-btn--sm" onclick="openSalesPayslip()">In phiếu lương</button>
```

Nút tài xế (trong `#driverSalaryDetail` header, dòng ~755):
```html
<button type="button" class="ss-btn ss-btn--sm" onclick="openDriverPayslip()">In phiếu lương</button>
```

Markup sheet (thêm cạnh các sheet khác, là con trực tiếp của `<body>`):
```html
<!-- ══════════ SHEET: PHIẾU LƯƠNG ══════════ -->
<div id="payslipModal" class="ss-sheet-wrap" style="display: none;">
  <div class="ss-sheet-backdrop" onclick="closePayslip()"></div>
  <div class="ss-sheet">
    <div class="ss-sheet-handle"></div>
    <div class="ss-sheet-header">
      <div class="ss-sheet-title" id="payslipTitle">Phiếu lương</div>
      <button type="button" class="ss-sheet-close" onclick="closePayslip()" aria-label="Đóng">×</button>
    </div>
    <div class="ss-sheet-body">
      <div id="payslipPaper"></div>
    </div>
    <div class="ss-sheet-footer">
      <button type="button" class="ss-btn ss-btn--primary" onclick="printPayslip()">In phiếu</button>
      <button type="button" class="ss-btn" onclick="closePayslip()">Đóng</button>
    </div>
  </div>
</div>
```

- [ ] **Step 5: Thêm các hàm mở/đóng/in phiếu**

Đặt ngay sau `markSalaryPaid()`:

```js
function openPayslipSheet(title, html) {
  document.getElementById('payslipTitle').textContent = title;
  document.getElementById('payslipPaper').innerHTML = html;
  openSheet('payslipModal');
}

function closePayslip() { closeSheet('payslipModal'); }

function printPayslip() { window.print(); }

function openSalesPayslip() {
  if (!selectedStaffId) { toast('Chọn nhân viên trước', 'error'); return; }
  var monthVal = document.getElementById('salaryMonth').value;
  if (!monthVal) { toast('Chọn tháng trước', 'error'); return; }
  var parts = monthVal.split('-');
  var staff = staffList.find(function (s) { return s.id === selectedStaffId; });
  var row = salesSalaryCurrentDetail;
  if (!row) { toast('Chưa có dữ liệu lương', 'error'); return; }
  openPayslipSheet(
    'Phiếu lương — ' + (staff ? staff.name : 'Sales'),
    Payslip.sales({ staffName: staff ? staff.name : 'Sales', year: parts[0], month: parts[1], salary: row })
  );
}

function openDriverPayslip() {
  if (!selectedDriverId) { toast('Chọn tài xế trước', 'error'); return; }
  var monthVal = document.getElementById('driverSalaryMonth').value;
  if (!monthVal) { toast('Chọn tháng trước', 'error'); return; }
  var parts = monthVal.split('-');
  var row = driverSalarySummary.find(function (d) { return d.driverId === selectedDriverId; });
  if (!row) { toast('Chưa có dữ liệu lương', 'error'); return; }
  openPayslipSheet(
    'Phiếu lương — ' + row.fullName,
    Payslip.driver({
      driverName: row.fullName,
      year: parts[0],
      month: parts[1],
      salary: row,
      advances: driverSalaryCurrentAdvances
    })
  );
}
```

Để có dữ liệu cho phiếu:
- Khai báo cạnh các biến state khác: `var salesSalaryCurrentDetail = null;` và `var driverSalaryCurrentAdvances = [];`.
- Trong `loadSalaryDetail(...)`, ngay sau `var s = salaryData.data;` gán `salesSalaryCurrentDetail = s;`.
- Trong `showDriverSalaryDetail(...)`, sau khi có `advanceList`, gán `driverSalaryCurrentAdvances = advanceList;`.

- [ ] **Step 6: Chạy test và kiểm tra scope**

Run: `npx jest tests/payslip.test.js tests/view-no-undef.test.js --coverage=false`
Expected: PASS cả hai file (không có biến mồ côi trong view).

- [ ] **Step 7: Commit**

```bash
git add views/sales-staff.html tests/payslip.test.js
git commit -m "feat(payslip): add printable payslip sheet for sales and drivers"
```

---

### Task 3: Kiểm tra giao diện modal (điện thoại)

**Files:** không sửa mã.

> **Quyết định 2026-12-09:** theo yêu cầu của chủ dự án, bỏ bước in thử PDF — chỉ cần modal phiếu lương giao diện điện thoại. Nút “In phiếu” vẫn giữ (gọi `window.print()`), nhưng không bắt buộc kiểm tra bản in.

- [ ] **Step 1: Khởi động app**

Run: `npm run dev`
Mở trang quản lý nhân viên, đăng nhập admin, chọn nhóm “Nhân viên”.

- [ ] **Step 2: Sales**

Chọn tháng → chọn một Sales → “In phiếu lương” → modal trượt lên từ đáy màn hình; kiểm tra: tên công ty, tháng, tổng lít, từng loại sản phẩm, lương, hoa hồng, tổng cần trả khớp với chi tiết lương đang hiển thị.

- [ ] **Step 3: Tài xế**

Chọn tháng → mở chi tiết một tài xế → “In phiếu lương” → kiểm tra ngày công, lương/ngày, thưởng, phạt, ứng, thực nhận khớp chi tiết.

- [ ] **Step 4: Dark mode + màn hình hẹp**

Bật dark mode, thu hẹp cửa sổ cỡ điện thoại: phiếu vẫn trắng nền/đen chữ, cuộn được trong sheet, nút “Đóng” luôn bấm được.

- [ ] **Step 5: Ghi kết quả**

Nếu khớp hết, không cần commit thêm. Nếu phát hiện lệch số, sửa ở Task 2 và chạy lại test của Task 1–2.
