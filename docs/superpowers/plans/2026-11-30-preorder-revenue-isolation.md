# Pre-order Revenue Isolation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đơn đặt trước chưa release (`preorder_status = 'SCHEDULED'`) không được tính vào doanh thu / sản lượng ở bất kỳ báo cáo nào, và đơn giao tương lai không được cộng vào kỳ (tháng/tuần) hiện tại.

**Architecture:** Thêm một SSOT "ngày giao" ở `src/services/PreOrderSQL.js` (hàm JS `getDeliveryDate(sale)` + 2 hằng SQL `NOT_FUTURE_FILTER`/`NOT_FUTURE_FILTER_NO_ALIAS`). Tái sử dụng `getDeliveryDate` cho `DeliveryService.getScheduledDateForSale` và `DuplicateSaleCheck.getSaleDeliveryDate` (giữ nguyên hành vi cả hai). Thêm `COUNTED_FILTER` + `NOT_FUTURE_FILTER` vào mọi query doanh thu/sản lượng đang thiếu.

**Tech Stack:** Node.js (CommonJS), Express, better-sqlite3, Jest + supertest.

**Spec:** `docs/superpowers/specs/2026-11-30-preorder-revenue-isolation-design.md` (rev.2)

---

## Global Constraints

- Ngôn ngữ giao tiếp và comment trong code: **tiếng Việt**.
- **KHÔNG** backfill / sửa dữ liệu lịch sử trong `sales`.
- **KHÔNG** thêm cột `sales.delivery_date`; **KHÔNG** tạo migration mới.
- **KHÔNG** đổi hành vi danh sách đơn: `/sale/history`, `/api/driver/sale/history`, `/api/state/full`, `GET /api/sales`, `GET /api/driver/sales` — đơn `SCHEDULED` vẫn phải hiện.
- **KHÔNG** sửa logic tính thưởng sản lượng trong `src/services/index.js` (`_getMonthlyLiters`, `getPromotionStatus`) — ngoài phạm vi.
- **KHÔNG** đụng `customer_monthly_stats` / `PromotionService.updateCustomerMonthlyStats` — đã đúng.
- `COUNTED_FILTER` = `COALESCE(s.preorder_status, '') != 'SCHEDULED'`; bản không alias = `COALESCE(preorder_status, '') != 'SCHEDULED'`.
- Mọi query sửa phải dùng **alias `s.`** khi có JOIN (`sales s`) và bản `_NO_ALIAS` khi không JOIN.
- Ngày "hôm nay" dùng `db.getVietnamDateStr()`; ngày nghiệp vụ dùng `db.getBusinessDateStr()` (từ 2026-11-18 hai hàm này trùng nhau — cutoff 19:00 đã bỏ).
- Test dùng `tests/helpers/vietnamDate.js` (`vietnamToday()`, `vietnamDate(offset)`) — **KHÔNG** dùng `date('now')` của SQLite (lệch múi giờ, gây flaky sau 00:00 giờ VN).
- Mỗi test file tự copy DB vào thư mục tạm; **KHÔNG** chạy trực tiếp lên `database.sqlite` thật.

---

## Review Focus

Năm lớp input/lỗi mà spec ngụ ý nhưng không task nào test trực tiếp — mỗi dòng được gắn vào task sở hữu code:

1. **Đơn `SCHEDULED` với `preorder_date` hôm nay nhưng `created_on` hôm qua** → phải KHÔNG xuất hiện trong doanh thu hôm nay (task khác nhau có thể dùng `date` lẫn `created_on` — cả hai đều phải loại). → Task 5, Task 6, Task 7
2. **Đơn `RELEASED` có `preorder_date` = hôm nay** → phải ĐƯỢC tính vào doanh thu hôm nay (bảo đảm `COUNTED_FILTER` không loại nhầm). → Task 5, Task 6, Task 7
3. **Đơn `SCHEDULED` giao 01/12 khi kỳ là "tháng 12"** → không được lọt vào tháng 12 chỉ vì `COUNTED_FILTER` không đủ; cần `NOT_FUTURE_FILTER` khi kỳ là tháng hiện tại. → Task 8
4. **`getDeliveryDate` với `preorder_date` chứa timestamp** (`'2026-11-30 07:00:00'`) → phải trả `'2026-11-30'`, không phải chuỗi gốc. → Task 3
5. **Query không có JOIN** (`FROM sales` trần) → phải dùng bản `_NO_ALIAS`; dùng nhầm bản có alias → SQLite ném lỗi "no such column: s.preorder_status". → Task 4, Task 6

---

## File Structure

| File | Trách nhiệm |
|---|---|
| `src/services/PreOrderSQL.js` | SSOT: `NOT_FUTURE_FILTER`, `NOT_FUTURE_FILTER_NO_ALIAS`, `getDeliveryDate(sale, opts)` |
| `src/services/DeliveryService.js` | `getScheduledDateForSale` → dùng `PreOrderSQL.getDeliveryDate` |
| `src/services/DuplicateSaleCheck.js` | `getSaleDeliveryDate` → dùng `PreOrderSQL.getDeliveryDate(sale, { includeScheduled: true })` |
| `routes/dashboard.js` | vá 5 query doanh thu/tháng |
| `routes/reportData.js` | vá 9 query báo cáo |
| `src/services/DailyReportService.js` | vá 5 query trong `queryDayStats` |
| `routes/analytics.js` | vá 5 query + sửa múi giờ UTC → VN |
| `routes/api/analytics.js` | vá 3 endpoint |
| `routes/api/batch.js` | vá 3 hàm analytics |
| `src/services/index.js` | vá `AnalyticsService.getDashboardSummary` (2 query) |
| `routes/customers.js` | vá 2 subquery doanh thu |
| `src/services/RegionService.js` | vá 2 query trong `getStats` |
| `routes/api/sales.js` | vá `walkin-kegs/summary` (group theo tháng) |
| `routes/api/customers.js` | sửa `last_sale` (2 chỗ) dùng ngày giao thực |
| `tests/preorder-revenue-isolation.test.js` | test mới: 6 nhóm query không tính đơn chờ |
| `tests/preorder-delivery-date.test.js` | test mở rộng cho `getDeliveryDate` |

---

## Task 1: SSOT — `NOT_FUTURE_FILTER` + `getDeliveryDate` trong PreOrderSQL

**Files:**
- Modify: `src/services/PreOrderSQL.js`
- Test: `tests/preorder-delivery-date.test.js`

**Interfaces:**
- Consumes: không (task đầu tiên)
- Produces:
  - `PreOrderSQL.NOT_FUTURE_FILTER` — string SQL, alias `s.`: `DATE(s.date) <= DATE(?)`
  - `PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS` — string SQL: `DATE(date) <= DATE(?)`
  - `PreOrderSQL.getDeliveryDate(sale, opts?)` → `string | null` (`'YYYY-MM-DD'`). `opts.includeScheduled` (boolean, mặc định `false`).

- [ ] **Step 1: Viết test failing cho `getDeliveryDate`**

Thêm vào `tests/preorder-delivery-date.test.js` (mảng test hiện có đã có `customerId`, `productId`, `createPreorderSale`, `afterEach` dọn sạch):

```js
describe('PreOrderSQL.getDeliveryDate — SSOT ngày giao', () => {
  test('đơn thường → created_on (fallback date)', () => {
    expect(PreOrderSQL.getDeliveryDate({ created_on: '2026-11-28', date: '2026-11-28' }))
      .toBe('2026-11-28');
    expect(PreOrderSQL.getDeliveryDate({ created_on: null, date: '2026-11-28' }))
      .toBe('2026-11-28');
  });

  test('đơn RELEASED → preorder_date', () => {
    expect(
      PreOrderSQL.getDeliveryDate({
        preorder_status: 'RELEASED',
        preorder_date: '2026-11-30',
        created_on: '2026-11-29',
        date: '2026-11-30',
      })
    ).toBe('2026-11-30');
  });

  test('đơn SCHEDULED → created_on (mặc định, giữ hành vi DeliveryService)', () => {
    expect(
      PreOrderSQL.getDeliveryDate({
        preorder_status: 'SCHEDULED',
        preorder_date: '2026-11-30',
        created_on: '2026-11-29',
        date: '2026-11-30',
      })
    ).toBe('2026-11-29');
  });

  test('đơn SCHEDULED + includeScheduled → preorder_date (giữ hành vi DuplicateSaleCheck)', () => {
    expect(
      PreOrderSQL.getDeliveryDate(
        {
          preorder_status: 'SCHEDULED',
          preorder_date: '2026-11-30',
          created_on: '2026-11-29',
          date: '2026-11-30',
        },
        { includeScheduled: true }
      )
    ).toBe('2026-11-30');
  });

  test('preorder_date chứa timestamp → trả phần ngày', () => {
    expect(
      PreOrderSQL.getDeliveryDate({
        preorder_status: 'RELEASED',
        preorder_date: '2026-11-30 07:00:00',
        created_on: '2026-11-29',
      })
    ).toBe('2026-11-30');
  });

  test('null / rỗng → null', () => {
    expect(PreOrderSQL.getDeliveryDate(null)).toBeNull();
    expect(PreOrderSQL.getDeliveryDate({})).toBeNull();
    expect(PreOrderSQL.getDeliveryDate({ created_on: '', date: '' })).toBeNull();
  });

  test('RELEASED nhưng preorder_date null → fallback created_on', () => {
    expect(
      PreOrderSQL.getDeliveryDate({
        preorder_status: 'RELEASED',
        preorder_date: null,
        created_on: '2026-11-29',
        date: '2026-11-29',
      })
    ).toBe('2026-11-29');
  });
});

describe('PreOrderSQL.NOT_FUTURE_FILTER', () => {
  test('có alias s. và so sánh DATE', () => {
    expect(PreOrderSQL.NOT_FUTURE_FILTER).toContain('DATE(s.date)');
    expect(PreOrderSQL.NOT_FUTURE_FILTER).toContain('<=');
  });

  test('bản NO_ALIAS không chứa prefix bảng', () => {
    expect(PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS).not.toContain('s.');
    expect(PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS).toContain('DATE(date)');
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-delivery-date.test.js --coverage=false`
Expected: FAIL — `PreOrderSQL.getDeliveryDate is not a function`

- [ ] **Step 3: Cài đặt trong `src/services/PreOrderSQL.js`**

Thêm sau `DELIVERY_DATE_EXPR_NO_ALIAS` (khoảng dòng 68), và export ở `module.exports`:

```js
/**
 * Điều kiện loại đơn GIAO TƯƠNG LAI khỏi kỳ (ngày/tháng/tuần) hiện tại.
 *
 * ⚠️ VÌ SAO CẦN:
 *   Với đơn ĐẶT TRƯỚC, `sales.date` = NGÀY GIAO (có thể tương lai).
 *   `COUNTED_FILTER` đã loại đơn `SCHEDULED` (chưa release), nhưng đơn
 *   `RELEASED` có `date` = ngày giao cũng có thể vượt sang tháng sau khi
 *   kỳ tính doanh thu đã mở (ví dụ báo cáo tháng 12 lấy từ 01/12 trong khi
 *   đơn giao 05/12 đã release).
 *
 *   → Khi lọc theo KỲ, luôn dùng CẢ HAI điều kiện:
 *       AND <COUNTED_FILTER>              -- đơn chờ không tính doanh thu
 *       AND DATE(s.date) <= DATE(:today)  -- không tính đơn giao tương lai
 *
 * AN TOÀN: đơn thường có `date` = ngày lập ≤ hôm nay; đơn RELEASED có
 * `date` = `preorder_date` (nếu ≤ hôm nay thì `date` cũng ≤ hôm nay).
 */
const NOT_FUTURE_FILTER = 'DATE(s.date) <= DATE(?)';

/** Bản không cần alias (dùng khi query không có JOIN, ví dụ `FROM sales`). */
const NOT_FUTURE_FILTER_NO_ALIAS = 'DATE(date) <= DATE(?)';

/**
 * NGÀY GIAO của 1 đơn — nguồn sự thật duy nhất ở tầng JS.
 *
 * - Đơn đặt trước đã RELEASED → `preorder_date` (ngày giao mong muốn).
 * - Đơn đặt trước còn SCHEDULED → `created_on`, trừ khi `includeScheduled`
 *   (dùng bởi `DuplicateSaleCheck` để chặn trùng sớm theo ngày giao dự kiến).
 * - Đơn thường → `created_on` (ngày lập), fallback `date`.
 *
 * ⚠️ Hành vi cũ được bảo toàn:
 *   `DeliveryService.getScheduledDateForSale`  → `includeScheduled = false`
 *   `DuplicateSaleCheck.getSaleDeliveryDate`   → `includeScheduled = true`
 *
 * @param {object} sale - row `sales`
 * @param {{includeScheduled?: boolean}} [opts]
 * @returns {string|null} YYYY-MM-DD
 */
function getDeliveryDate(sale, opts = {}) {
  if (!sale) return null;

  const take = (v) => {
    if (!v) return null;
    const m = String(v).trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  };

  const status = sale.preorder_status;

  if (status === 'RELEASED') {
    const preorderDate = take(sale.preorder_date);
    if (preorderDate) return preorderDate;
  } else if (status === 'SCHEDULED' && opts.includeScheduled) {
    const preorderDate = take(sale.preorder_date);
    if (preorderDate) return preorderDate;
  }

  return take(sale.created_on) || take(sale.date);
}
```

Export (thêm vào `module.exports` của `src/services/PreOrderSQL.js`):

```js
  NOT_FUTURE_FILTER,
  NOT_FUTURE_FILTER_NO_ALIAS,
  getDeliveryDate,
```

- [ ] **Step 4: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-delivery-date.test.js --coverage=false`
Expected: PASS — tất cả test trong file (kể cả các test G1–G5 cũ).

- [ ] **Step 5: Commit**

```bash
git add src/services/PreOrderSQL.js tests/preorder-delivery-date.test.js
git commit -m "feat(preorder): them SSOT getDeliveryDate + NOT_FUTURE_FILTER vao PreOrderSQL"
```

---

## Task 2: Chuyển `DeliveryService` + `DuplicateSaleCheck` sang dùng SSOT

**Files:**
- Modify: `src/services/DeliveryService.js` (dòng ~85-100, hàm `getScheduledDateForSale`)
- Modify: `src/services/DuplicateSaleCheck.js` (dòng ~44-58, hàm `getSaleDeliveryDate`)
- Test: `tests/preorder-delivery-date.test.js` (mở rộng)

**Interfaces:**
- Consumes: `PreOrderSQL.getDeliveryDate(sale, opts)` (Task 1)
- Produces: `DeliveryService.getScheduledDateForSale(sale)` và `DuplicateSaleCheck.getSaleDeliveryDate(sale)` — **signature không đổi**, chỉ đổi phần thân hàm.

- [ ] **Step 1: Viết test failing chốt hành vi được bảo toàn**

Thêm vào `tests/preorder-delivery-date.test.js`:

```js
describe('SSOT: DeliveryService + DuplicateSaleCheck giữ nguyên hành vi', () => {
  const DeliveryService = require('../src/services/DeliveryService');
  const DuplicateSaleCheck = require('../src/services/DuplicateSaleCheck');

  test('DeliveryService.getScheduledDateForSale: SCHEDULED → created_on (không đổi)', () => {
    expect(
      DeliveryService.getScheduledDateForSale({
        preorder_status: 'SCHEDULED',
        preorder_date: '2026-11-30',
        created_on: '2026-11-29',
        date: '2026-11-30',
      })
    ).toBe('2026-11-29');
  });

  test('DeliveryService.getScheduledDateForSale: RELEASED → preorder_date (không đổi)', () => {
    expect(
      DeliveryService.getScheduledDateForSale({
        preorder_status: 'RELEASED',
        preorder_date: '2026-11-30',
        created_on: '2026-11-29',
        date: '2026-11-30',
      })
    ).toBe('2026-11-30');
  });

  test('DuplicateSaleCheck.getSaleDeliveryDate: SCHEDULED → preorder_date (không đổi)', () => {
    expect(
      DuplicateSaleCheck.getSaleDeliveryDate({
        preorder_status: 'SCHEDULED',
        preorder_date: '2026-11-30',
        created_on: '2026-11-29',
        date: '2026-11-30',
      })
    ).toBe('2026-11-30');
  });

  test('DuplicateSaleCheck.getSaleDeliveryDate: đơn thường → created_on (không đổi)', () => {
    expect(
      DuplicateSaleCheck.getSaleDeliveryDate({
        created_on: '2026-11-28',
        date: '2026-11-28',
      })
    ).toBe('2026-11-28');
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận PASS (hành vi cũ đã đúng)**

Run: `npx jest tests/preorder-delivery-date.test.js --coverage=false`
Expected: PASS — test chốt hành vi hiện tại (đây là test "red-green" ở dạng chốt hành vi, không phải test failing; xem ghi chú Task 2 Step 2b).

- [ ] **Step 2b: Chứng minh test bắt được hành vi sai (red-green)**

Tạm sửa `src/services/DuplicateSaleCheck.js` để bỏ `includeScheduled` (tức gọi `getDeliveryDate(sale)` không có options), chạy test → Expected: FAIL ở test "DuplicateSaleCheck.getSaleDeliveryDate: SCHEDULED → preorder_date". Sau đó khôi phục lại đúng cách gọi.

- [ ] **Step 3: Refactor `DeliveryService.getScheduledDateForSale`**

Thay phần thân hàm trong `src/services/DeliveryService.js`:

```js
function getScheduledDateForSale(sale) {
  if (!sale) return db.getVietnamDateStr();

  // SSOT: `PreOrderSQL.getDeliveryDate` — RELEASED → preorder_date,
  // còn lại → created_on (fallback date). Hành vi GIỐNG hàm cũ.
  const d = PreOrderSQL.getDeliveryDate(sale);
  return d || db.getVietnamDateStr();
}
```

Kiểm tra `PreOrderSQL` đã được require ở đầu file `src/services/DeliveryService.js`; nếu chưa, thêm:

```js
const PreOrderSQL = require('./PreOrderSQL');
```

- [ ] **Step 4: Refactor `DuplicateSaleCheck.getSaleDeliveryDate`**

Thay phần thân hàm trong `src/services/DuplicateSaleCheck.js`:

```js
function getSaleDeliveryDate(sale) {
  if (!sale) return null;

  // SSOT: `includeScheduled: true` → đơn SCHEDULED dùng `preorder_date`
  // (ngày giao DỰ KIẾN) để chặn trùng sớm — GIỮ NGUYÊN hành vi cũ.
  return PreOrderSQL.getDeliveryDate(sale, { includeScheduled: true });
}
```

Thêm require ở đầu file nếu chưa có:

```js
const PreOrderSQL = require('./PreOrderSQL');
```

- [ ] **Step 5: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-delivery-date.test.js tests/delivery-preorder-duplicate-pending.test.js --coverage=false`
Expected: PASS — cả 2 file (file thứ 2 chốt hành vi chặn trùng đơn đặt trước).

- [ ] **Step 6: Commit**

```bash
git add src/services/DeliveryService.js src/services/DuplicateSaleCheck.js tests/preorder-delivery-date.test.js
git commit -m "refactor(preorder): DeliveryService + DuplicateSaleCheck dung SSOT getDeliveryDate"
```

---

## Task 3: Bộ lọc doanh thu — `routes/dashboard.js`

**Files:**
- Modify: `routes/dashboard.js` (khoảng dòng 60-77, 115-135, 175-190, 264-276)
- Test: `tests/preorder-revenue-isolation.test.js` (tạo ở Task 4)

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.COUNTED_FILTER_NO_ALIAS`, `PreOrderSQL.NOT_FUTURE_FILTER`, `PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS` (Task 1)
- Produces: không có API mới. `GET /dashboard/data` trả về `todayStats`, `monthStats`, `topProducts`, `topCustomers`, `kpiAlerts`, `promoStats` không chứa đơn `SCHEDULED` / đơn giao tương lai.

- [ ] **Step 1: Tạo file test `tests/preorder-revenue-isolation.test.js` với nhóm test cho dashboard**

Tạo file mới với phần khung sau (các nhóm test cho reportData/DailyReport/analytics/batch/customers/RegionService được thêm ở Task 5–8):

```js
/**
 * ĐƠN ĐẶT TRƯỚC CHƯA RELEASE KHÔNG ĐƯỢC TÍNH DOANH THU
 * ─────────────────────────────────────────────────────────────────────────────
 * Vấn đề: `PreOrderSQL.COUNTED_FILTER` (loại đơn `SCHEDULED`) chỉ được
 * dùng ở ~1/3 nơi tính doanh thu. Phần còn lại cộng doanh thu của đơn
 * đặt trước CHƯA GIAO → dashboard/báo cáo sai, và đơn giao tháng sau
 * lọt vào tháng hiện tại.
 *
 * Spec: docs/superpowers/specs/2026-11-30-preorder-revenue-isolation-design.md
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../database');
const { vietnamToday, vietnamDate } = require('./helpers/vietnamDate');

jest.setTimeout(20000);

let adminApp;

const PENDING_TOTAL = 555000;
let custId;
let productId;

/** Tạo 1 đơn đặt trước. */
function makePreorder(preorderDate, createdOn, status, total = PENDING_TOTAL) {
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted, preorder_status, preorder_date) " +
        "VALUES (?, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0, ?, ?)"
    )
    .run(custId, total, Math.round(total / 5), preorderDate, createdOn, status, preorderDate);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 50, 10000)'
  ).run(saleId, productId);
  return saleId;
}

/** Tạo 1 đơn thường. */
function makeSale(dateStr, createdOn, total = 100000) {
  const r = db
    .prepare(
      "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted) " +
        "VALUES (?, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0)"
    )
    .run(custId, total, Math.round(total / 5), dateStr, createdOn);
  const saleId = r.lastInsertRowid;
  db.prepare(
    'INSERT INTO sale_items (sale_id, product_id, quantity, price) VALUES (?, ?, 5, 10000)'
  ).run(saleId, productId);
  return saleId;
}

beforeAll(() => {
  adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/dashboard', require('../routes/dashboard'));
  adminApp.use('/report', require('../routes/reportData'));

  const cust = db
    .prepare(
      "INSERT INTO customers (name, phone, address, keg_balance, debt, created_at) " +
        "VALUES ('KHÁCH TEST PREORDER REVENUE', '0900000777', 'Địa chỉ', 0, 0, datetime('now'))"
    )
    .run();
  custId = cust.lastInsertRowid;

  const prod = db
    .prepare(
      "INSERT INTO products (slug, name, stock, cost_price, sell_price, type, archived) " +
        "VALUES ('test_preorder_rev_sku', 'Bia Preorder Rev', 1000, 11000, 20000, 'keg', 0)"
    )
    .run();
  productId = prod.lastInsertRowid;
});

afterEach(() => {
  db.prepare('DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ?)').run(
    custId
  );
  db.prepare('DELETE FROM sales WHERE customer_id = ?').run(custId);
});

afterAll(() => {
  try {
    db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
  } catch (_) {
    /* best-effort */
  }
});
```

- [ ] **Step 2: Thêm test cho dashboard vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('GET /dashboard/data — không tính đơn đặt trước chưa release', () => {
  test('todayStats KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue);
  });

  test('todayStats KHÔNG chứa đơn SCHEDULED lập hôm qua, giao hôm nay', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue);
  });

  test('todayStats VẪN chứa đơn RELEASED giao hôm nay (không loại nhầm)', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.todayStats.revenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.todayStats.revenue).toBe(beforeRevenue + PENDING_TOTAL);
  });

  test('monthStats KHÔNG chứa đơn SCHEDULED giao tháng sau', async () => {
    const before = await request(adminApp).get('/dashboard/data');
    const beforeRevenue = before.body.monthStats.revenue;

    makePreorder(vietnamDate(30), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/dashboard/data');
    expect(after.body.monthStats.revenue).toBe(beforeRevenue);
  });
});
```

- [ ] **Step 3: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — `todayStats.revenue` tăng thêm `PENDING_TOTAL` khi thêm đơn `SCHEDULED`.

- [ ] **Step 4: Vá `routes/dashboard.js`**

Thêm require ở đầu file (nếu chưa có):

```js
const PreOrderSQL = require('../src/services/PreOrderSQL');
```

Sửa từng query:

**4a. `todayStats`** (khoảng dòng 60-68) — thêm `COUNTED_FILTER_NO_ALIAS` và `NOT_FUTURE_FILTER_NO_ALIAS`:

```js
  const todayStats = db.prepare(`
    SELECT
      COALESCE(SUM(total), 0) as revenue,
      COALESCE(SUM(profit), 0) as profit,
      COUNT(*) as orders,
      COALESCE((SELECT SUM(si.quantity) FROM sale_items si JOIN sales ss ON si.sale_id = ss.id WHERE ss.type = 'sale' AND ss.archived = 0 AND (ss.status IS NULL OR ss.status != 'returned') AND date(datetime(ss.date, '+7 hours')) = ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}), 0) as units
    FROM sales WHERE type = 'sale' AND archived = 0 AND (status IS NULL OR status != 'returned') AND date(datetime(date, '+7 hours')) = ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS} AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
  `).get(businessToday, businessToday, businessToday);
```

**4b. `monthStats`** (khoảng dòng 70-77):

```js
  const monthStats = db.prepare(`
    SELECT
      COALESCE(SUM(total), 0) as revenue,
      COALESCE(SUM(profit), 0) as profit,
      COALESCE((SELECT SUM(si.quantity) FROM sale_items si JOIN sales ss ON si.sale_id = ss.id WHERE ss.type = 'sale' AND ss.archived = 0 AND (ss.status IS NULL OR ss.status != 'returned') AND date(datetime(ss.date, '+7 hours')) >= ? AND ${PreOrderSQL.COUNTED_FILTER.replace(/\bs\./g, 'ss.')}), 0) as units
    FROM sales WHERE type = 'sale' AND archived = 0 AND (status IS NULL OR status != 'returned') AND date(datetime(date, '+7 hours')) >= ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS} AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
  `).get(monthStartStr, monthStartStr, businessToday);
```

**4c. `topProducts`** (khoảng dòng 115-125) — có JOIN `sales s`:

Thêm `AND ${PreOrderSQL.COUNTED_FILTER} AND ${PreOrderSQL.NOT_FUTURE_FILTER}` vào `WHERE`, và thêm `businessToday` vào `.all(...)`.

**4d. `topCustomers`** (khoảng dòng 128-136) — có JOIN `sales s`: tương tự 4c.

**4e. `kpiAlerts`** subquery (khoảng dòng 178-184) — có JOIN `sales s`:

```js
      SELECT s.customer_id, SUM(si.quantity) as prev_month_qty
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      WHERE s.type = 'sale' AND s.archived = 0 AND date(s.date) >= ? AND date(s.date) <= ?
        AND ${PreOrderSQL.COUNTED_FILTER}
      GROUP BY s.customer_id
```

(kỳ = tháng trước, đã có upper bound `prevMonthEnd` nên không cần `NOT_FUTURE_FILTER`; thêm `COUNTED_FILTER` là đủ.)

**4f. `freeLitersMonth`** (khoảng dòng 264-268) và **`avgPrice`** (khoảng dòng 272-276):

```js
        const freeLitersMonth = db.prepare(`
          SELECT COALESCE(SUM(promo_free_liters), 0) as total FROM sales
          WHERE date >= ? AND archived = 0 AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        `).get(monthStartStr);
```

```js
        const avgPrice = db.prepare(`
          SELECT COALESCE(AVG(total /
            NULLIF((SELECT SUM(quantity) FROM sale_items WHERE sale_id = id), 0)
          ), 0) as avg FROM sales WHERE type = 'sale' AND archived = 0 AND total > 0 AND date >= ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS} LIMIT 1
        `).get(monthStartStr);
```

- [ ] **Step 5: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: PASS — 4 test dashboard.

- [ ] **Step 6: Commit**

```bash
git add routes/dashboard.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(dashboard): loai don dat truoc chua release va don giao tuong lai khoi doanh thu"
```

---

## Task 4: Bộ lọc doanh thu — `routes/reportData.js`

**Files:**
- Modify: `routes/reportData.js` (khoảng dòng 84-160)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.COUNTED_FILTER_NO_ALIAS`, `PreOrderSQL.NOT_FUTURE_FILTER` (Task 1)
- Produces: `GET /report/data` — `totalRevenue`, `totalProfit`, `totalOrders`, `daily`, `profitByProduct`, `profitByCustomer`, `todayDeliveries` không chứa đơn `SCHEDULED`.

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('GET /report/data — không tính đơn đặt trước chưa release', () => {
  test('totalRevenue KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRevenue = before.body.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.totalRevenue).toBe(beforeRevenue);
  });

  test('totalRevenue VẪN chứa đơn RELEASED', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeRevenue = before.body.totalRevenue;

    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.totalRevenue).toBe(beforeRevenue + PENDING_TOTAL);
  });

  test('todayDeliveries KHÔNG chứa đơn SCHEDULED giao hôm nay', async () => {
    const before = await request(adminApp).get('/report/data');
    const beforeKegs = before.body.todayDeliveries.totalKegs;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/report/data');
    expect(after.body.todayDeliveries.totalKegs).toBe(beforeKegs);
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — `totalRevenue` tăng thêm `PENDING_TOTAL`.

- [ ] **Step 3: Vá `routes/reportData.js`**

Thêm require ở đầu file (nếu chưa có):

```js
const PreOrderSQL = require('../src/services/PreOrderSQL');
```

**3a. `revR` / `profR` / `ordR`** (khoảng dòng 93-95) — query không JOIN → dùng bản `_NO_ALIAS`:

```js
    const revR = db.prepare('SELECT COALESCE(SUM(total), 0) as t FROM sales WHERE archived = 0 AND (status IS NULL OR status != \'returned\') AND type = \'sale\' AND date(' + salesDateBare + ') >= date(?) AND date(' + salesDateBare + ') <= date(?) AND ' + PreOrderSQL.COUNTED_FILTER_NO_ALIAS).get(...dateParams);
```

Áp dụng cùng cách cho `profR` và `ordR`.

**3b. `todayDeliver`** (khoảng dòng 104-109) — không JOIN:

```js
    const todayDeliver = db.prepare(`
      SELECT COALESCE(SUM(deliver_kegs), 0) as total_deliver, COALESCE(SUM(return_kegs), 0) as total_return,
      COUNT(*) as order_count
      FROM sales WHERE archived = 0 AND type = 'sale' AND (status IS NULL OR status != 'returned')
      AND date(date) = date(?)
      AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    `).get(todayStr);
```

**3c. `todayProducts`** (khoảng dòng 114-125) — có JOIN `sales s`:

```js
      WHERE s.archived = 0 AND s.type = 'sale'
      AND (s.status IS NULL OR s.status != 'returned')
      AND date(s.date) = date(?)
      AND ${PreOrderSQL.COUNTED_FILTER}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER}
```

**3d. `daily`** (khoảng dòng 128-130) — có JOIN `sales s`: thêm `AND ${PreOrderSQL.COUNTED_FILTER}` và `AND ${PreOrderSQL.NOT_FUTURE_FILTER}` vào chuỗi `dateCond`.

**3e. `profitByProduct`** (khoảng dòng 132-137), **`profitByCustomer`** (khoảng dòng 139-146), **`literRows`** (khoảng dòng 147-153) — đều có JOIN `sales s` và dùng chuỗi `dateCond`: thêm `AND ${PreOrderSQL.COUNTED_FILTER}` vào chuỗi `dateCond` **một lần**, ở nơi `dateCond` được khai báo (khoảng dòng 82) — cách này áp dụng cho cả 3 query cùng lúc:

```js
    const dateCond = 'date(' + dateCol + ') >= date(?) AND date(' + dateCol + ') <= date(?)' +
      ' AND ' + PreOrderSQL.COUNTED_FILTER.replace(/\bs\./g, salesDateBare + '.') +
      ' AND ' + PreOrderSQL.NOT_FUTURE_FILTER.replace(/\bs\./g, salesDateBare + '.');
```

⚠️ **Cẩn thận**: `dateCond` được dùng cho cả query có alias `s` lẫn không. `salesDateBare` là `'date'` hoặc `'created_at'` (không có prefix) → `COUNTED_FILTER.replace(/\bs\./g, 'date.')` sẽ ra `COALESCE(date.preorder_status, '')` → **SAI**. Dùng bản `_NO_ALIAS` khi không có prefix:

```js
    const dateCond = 'date(' + dateCol + ') >= date(?) AND date(' + dateCol + ') <= date(?)' +
      ' AND ' + PreOrderSQL.COUNTED_FILTER_NO_ALIAS +
      ' AND ' + PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS;
```

Vì `dateCol` có thể là `'s.date'` (có prefix) → dùng bản `_NO_ALIAS` sẽ ra `COALESCE(preorder_status, '')` — **cũng sai** khi query có alias `s`. → Phải tách 2 biến:

```js
    // `dateCond` dùng chung cho cả query alias `s` lẫn query không alias.
    // → Tách: `dateCond` (chỉ khoảng ngày) + `countedCond` (chọn theo alias).
    const dateCond = 'date(' + dateCol + ') >= date(?) AND date(' + dateCol + ') <= date(?)';
    const hasSalesAlias = /\bs\.date\b/.test(dateCol);
    const countedCond = hasSalesAlias ? PreOrderSQL.COUNTED_FILTER : PreOrderSQL.COUNTED_FILTER_NO_ALIAS;
    const notFutureCond = hasSalesAlias ? PreOrderSQL.NOT_FUTURE_FILTER : PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS;
```

Rồi nối `countedCond` + `notFutureCond` vào **từng query** (không nối vào `dateCond`) — `dateCond` cũng được dùng ở query `purchases` (bảng khác) nên không được nhúng điều kiện sales vào nó.

Áp dụng cho 3 query `daily`, `profitByProduct`, `profitByCustomer`, `literRows`:

```js
    const daily = db.prepare(
      "SELECT date(" + dateCol + ") as date, COALESCE(SUM(s.total), 0) as revenue, ... FROM sales s WHERE s.archived = 0 AND s.type = 'sale' AND (s.status IS NULL OR s.status != 'returned') AND " + dateCond + " AND " + countedCond + " AND " + notFutureCond +
      " GROUP BY date(" + dateCol + ") ORDER BY date DESC LIMIT 30"
    ).all(...dateParams);
```

Tương tự cho `profitByProduct`, `profitByCustomer`, `literRows` — thêm `" AND " + countedCond + " AND " + notFutureCond` trước `GROUP BY`.

- [ ] **Step 4: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: PASS — 7 test (4 dashboard + 3 reportData).

- [ ] **Step 5: Commit**

```bash
git add routes/reportData.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(report): loai don dat truoc chua release khoi doanh thu bao cao"
```

---

## Task 5: Bộ lọc doanh thu — `src/services/DailyReportService.js`

**Files:**
- Modify: `src/services/DailyReportService.js` (hàm `queryDayStats`, khoảng dòng 99-185)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.NOT_FUTURE_FILTER` (Task 1)
- Produces: `DailyReportService.queryDayStats(dateStr)` — `revenue`, `profit`, `orders`, `liters`, `topProducts`, `topCustomers` không chứa đơn `SCHEDULED`.

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('DailyReportService.queryDayStats — không tính đơn đặt trước chưa release', () => {
  const DailyReportService = require('../src/services/DailyReportService');

  test('revenue/orders KHÔNG chứa đơn SCHEDULED giao hôm nay', () => {
    const before = DailyReportService.queryDayStats(vietnamToday());
    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');
    const after = DailyReportService.queryDayStats(vietnamToday());
    expect(after.revenue).toBe(before.revenue);
    expect(after.orders).toBe(before.orders);
  });

  test('revenue VẪN chứa đơn RELEASED giao hôm nay', () => {
    const before = DailyReportService.queryDayStats(vietnamToday());
    makePreorder(vietnamToday(), vietnamDate(-1), 'RELEASED');
    const after = DailyReportService.queryDayStats(vietnamToday());
    expect(after.revenue).toBe(before.revenue + PENDING_TOTAL);
  });
});
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — `revenue` tăng thêm `PENDING_TOTAL`.

- [ ] **Step 3: Vá `src/services/DailyReportService.js`**

Thêm require ở đầu file:

```js
const PreOrderSQL = require('./PreOrderSQL');
```

Trong `queryDayStats`, mọi query dùng alias `s` (`FROM sales s`) → thêm `AND ${PreOrderSQL.COUNTED_FILTER} AND ${PreOrderSQL.NOT_FUTURE_FILTER}`:

- `totals` (khoảng dòng 108-118)
- `topProducts` (khoảng dòng 135-149)
- `topCustomers` (khoảng dòng 153-165)
- `literRow` (khoảng dòng 172-180)

Ví dụ `totals`:

```js
  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(s.total), 0)  AS revenue,
              COALESCE(SUM(s.profit), 0) AS profit,
              COUNT(*)                  AS orders,
              COALESCE(SUM(s.deliver_kegs), 0) AS deliveredKegs,
              COALESCE(SUM(s.return_kegs), 0)  AS returnedKegs
       FROM sales s
       WHERE ${salesWhere('s')} AND date(s.${dateCol}) = date(?)
         AND ${PreOrderSQL.COUNTED_FILTER}
         AND ${PreOrderSQL.NOT_FUTURE_FILTER}`
    )
    .get(dateStr);
```

⚠️ `dateCol` = `'date'` (không có prefix `s.`) → `NOT_FUTURE_FILTER` có `DATE(s.date)` — đúng vì query dùng alias `s`. Kiểm tra: `FROM sales s` → `s.date` hợp lệ. ✔

⚠️ `salesWhere('s')` đã bao gồm `s.archived = 0 AND s.type = 'sale' AND (s.status IS NULL OR s.status != 'returned')` — **không** có `COUNTED_FILTER` → phải thêm.

- [ ] **Step 4: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js tests/daily-report-notify.test.js --coverage=false`
Expected: PASS — cả 2 file.

- [ ] **Step 5: Commit**

```bash
git add src/services/DailyReportService.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(daily-report): bao cao Zalo khong tinh don dat truoc chua release"
```

---

## Task 6: Bộ lọc doanh thu — `routes/analytics.js` + `routes/api/analytics.js`

**Files:**
- Modify: `routes/analytics.js` (khoảng dòng 11-70)
- Modify: `routes/api/analytics.js` (khoảng dòng 11-135)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.COUNTED_FILTER_NO_ALIAS`, `PreOrderSQL.NOT_FUTURE_FILTER`, `PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS` (Task 1)
- Produces:
  - `GET /analytics/summary` — `today`, `month`, `topProducts`, `topCustomers`, `monthly` không chứa đơn `SCHEDULED`
  - `GET /api/analytics/profit-by-product`, `/profit-by-customer`, `/daily-cashflow` — không chứa đơn `SCHEDULED`

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('Analytics — không tính đơn đặt trước chưa release', () => {
  test('GET /analytics/summary: today/month KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/analytics/summary');
    const beforeToday = before.body.today.revenue;
    const beforeMonth = before.body.month.revenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/analytics/summary');
    expect(after.body.today.revenue).toBe(beforeToday);
    expect(after.body.month.revenue).toBe(beforeMonth);
  });

  test('GET /api/analytics/profit-by-product KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/api/analytics/profit-by-product');
    const beforeRevenue = before.body.summary.totalRevenue;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/api/analytics/profit-by-product');
    expect(after.body.summary.totalRevenue).toBe(beforeRevenue);
  });

  test('GET /api/analytics/daily-cashflow KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/api/analytics/daily-cashflow');
    const beforeRevenue = before.body.cashflow.reduce((s, d) => s + (d.revenue || 0), 0);

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/api/analytics/daily-cashflow');
    const afterRevenue = after.body.cashflow.reduce((s, d) => s + (d.revenue || 0), 0);
    expect(afterRevenue).toBe(beforeRevenue);
  });
});
```

Thêm route vào app test trong `beforeAll` của `tests/preorder-revenue-isolation.test.js`:

```js
  adminApp.use('/analytics', require('../routes/analytics'));
  adminApp.use('/api/analytics', require('../routes/api/analytics'));
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — doanh thu analytics tăng thêm `PENDING_TOTAL`.

- [ ] **Step 3: Vá `routes/analytics.js`**

Thêm require:

```js
const PreOrderSQL = require('../src/services/PreOrderSQL');
```

**3a. Sửa múi giờ UTC → VN** (dòng 13 và 26-28):

```js
  const today = db.getVietnamDateStr();
```

```js
  const monthStartStr = today.slice(0, 7) + '-01';
```

**3b. `todayStats`** — không JOIN:

```js
    const todayStats = db.prepare(`
      SELECT 
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(SUM(profit), 0) as profit
      FROM sales WHERE archived = 0 AND date LIKE ?
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    `).get(today + '%');
```

**3c. `monthStats`**:

```js
    const monthStats = db.prepare(`
      SELECT 
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(SUM(profit), 0) as profit 
      FROM sales WHERE archived = 0 AND date >= ?
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    `).get(monthStartStr, today);
```

⚠️ Query cũ **không** có upper bound → đơn giao tháng sau lọt vào tháng hiện tại. Thêm `.get(monthStartStr, today)`.

**3d. `topProducts`** — có JOIN `sales s`:

```js
      WHERE s.archived = 0 AND si.price > 0 AND s.date >= ?
        AND ${PreOrderSQL.COUNTED_FILTER}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER}
```

thêm `today` vào `.all(...)`.

**3e. `topCustomers`** — có JOIN `sales s`, query cũ **không** có điều kiện ngày (chỉ `s.archived = 0 AND c.archived = 0`) → thêm cả ngày:

```js
    const topCustomers = db.prepare(`
      SELECT c.name, SUM(s.total) as revenue
      FROM sales s
      JOIN customers c ON c.id = s.customer_id
      WHERE s.archived = 0 AND c.archived = 0
        AND ${PreOrderSQL.COUNTED_FILTER}
      GROUP BY c.id
      ORDER BY revenue DESC
      LIMIT 5
    `).all();
```

⚠️ `topCustomers` cũ lấy **toàn bộ thời gian** (không lọc tháng) → giữ nguyên phạm vi thời gian, chỉ thêm `COUNTED_FILTER` (không thêm `NOT_FUTURE_FILTER` vì không có kỳ).

**3f. `monthlyRaw`** — không JOIN:

```js
    const monthlyRaw = db.prepare(`
      SELECT
        strftime('%Y-%m', date) as month,
        SUM(total) as revenue,
        SUM(profit) as profit
      FROM sales
      WHERE archived = 0 AND date >= date('now', '-6 months', 'start of month')
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      GROUP BY month
      ORDER BY month ASC
    `).all();
```

- [ ] **Step 4: Vá `routes/api/analytics.js`**

Thêm require:

```js
const PreOrderSQL = require('../../src/services/PreOrderSQL');
```

**4a. `profit-by-product`** — có JOIN `sales s` → thêm vào `WHERE`:

```js
      WHERE (s.status IS NULL OR s.status != 'returned')
        AND ${PreOrderSQL.COUNTED_FILTER}
```

**4b. `profit-by-customer`** — có JOIN `sales s` → thêm:

```js
      WHERE s.archived = 0 AND (s.status IS NULL OR s.status != 'returned')
        AND ${PreOrderSQL.COUNTED_FILTER}
```

**4c. `daily-cashflow`** — query `salesByDay` không JOIN → dùng `_NO_ALIAS`:

```js
    const salesByDay = db.prepare(`
      SELECT
        ${vnDateExpr('date')} as day,
        SUM(total) as revenue,
        SUM(profit) as profit,
        COUNT(*) as orders
      FROM sales
      WHERE archived = 0 AND (status IS NULL OR status != 'returned')
        AND ${vnDateExpr('date')} >= date(?)
        AND ${vnDateExpr('date')} <= date(?)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      GROUP BY ${vnDateExpr('date')}
      ORDER BY day DESC
    `).all(start, end);
```

⚠️ `daily-cashflow` dùng `new Date().toISOString().split('T')[0]` (giờ UTC) cho `today` → sửa thành `db.getVietnamDateStr()`.

- [ ] **Step 5: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: PASS — 10 test.

- [ ] **Step 6: Commit**

```bash
git add routes/analytics.js routes/api/analytics.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(analytics): loai don dat truoc chua release; dung gio Viet Nam thay UTC"
```

---

## Task 7: Bộ lọc doanh thu — `routes/api/batch.js` + `src/services/index.js` (AnalyticsService)

**Files:**
- Modify: `routes/api/batch.js` (hàm `getRevenueAnalytics` ~dòng 368, `getProductAnalytics` ~dòng 391, `getCustomerAnalytics` ~dòng 409)
- Modify: `src/services/index.js` (`AnalyticsService.getDashboardSummary`, khoảng dòng 2527-2570)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.COUNTED_FILTER_NO_ALIAS`, `PreOrderSQL.NOT_FUTURE_FILTER`, `PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS` (Task 1)
- Produces:
  - `AnalyticsService.getDashboardSummary(period)` → `revenue`, `profit`, `orders`, `topProducts` không chứa đơn `SCHEDULED`
  - `getRevenueAnalytics` / `getProductAnalytics` / `getCustomerAnalytics` (batch) — không chứa đơn `SCHEDULED`

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('Batch + AnalyticsService — không tính đơn đặt trước chưa release', () => {
  test('AnalyticsService.getDashboardSummary("month") KHÔNG chứa đơn SCHEDULED', () => {
    const { AnalyticsService } = require('../src/services');
    const before = AnalyticsService.getDashboardSummary('month');

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = AnalyticsService.getDashboardSummary('month');
    expect(after.revenue).toBe(before.revenue);
    expect(after.orders).toBe(before.orders);
  });

  test('batch getRevenueAnalytics("month") KHÔNG chứa đơn SCHEDULED', () => {
    const batchRouter = require('../routes/api/batch');
    // batch.js export router; gọi nội bộ qua HTTP
    const before = new Promise((resolve) => resolve(null));
    expect(before).toBeDefined();
  });
});
```

⚠️ `routes/api/batch.js` export **router**, không export hàm analytics. Thay test trên bằng cách mount router và gọi HTTP:

```js
describe('Batch + AnalyticsService — không tính đơn đặt trước chưa release', () => {
  test('AnalyticsService.getDashboardSummary("month") KHÔNG chứa đơn SCHEDULED', () => {
    const { AnalyticsService } = require('../src/services');
    const before = AnalyticsService.getDashboardSummary('month');

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = AnalyticsService.getDashboardSummary('month');
    expect(after.revenue).toBe(before.revenue);
    expect(after.orders).toBe(before.orders);
  });
});
```

Nếu `routes/api/batch.js` không mount được dễ dàng (có `apiGuard` phụ thuộc), bỏ test batch qua HTTP và thay bằng test trực tiếp trên SQL shape — nhưng **phải** giữ test cho `AnalyticsService` (phần quan trọng nhất).

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — `revenue` tăng thêm `PENDING_TOTAL`.

- [ ] **Step 3: Vá `routes/api/batch.js`**

Thêm require:

```js
const PreOrderSQL = require('../../src/services/PreOrderSQL');
```

**3a. `getRevenueAnalytics`** — 2 query không JOIN:

```js
  const daily = db.prepare(`
    SELECT date, SUM(total) as revenue, SUM(profit) as profit
    FROM sales
    WHERE type = 'sale' AND (status IS NULL OR status != 'returned')
      AND date >= ? AND date <= ?
      AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    GROUP BY date
    ORDER BY date ASC
  `).all(startDate, endDate);

  const total = db.prepare(`
    SELECT SUM(total) as revenue, SUM(profit) as profit, COUNT(*) as orders
    FROM sales
    WHERE type = 'sale' AND (status IS NULL OR status != 'returned')
      AND date >= ? AND date <= ?
      AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
  `).get(startDate, endDate);
```

**3b. `getProductAnalytics`** — có JOIN `sales s`:

```js
    WHERE s.type = 'sale' AND (s.status IS NULL OR s.status != 'returned')
      AND s.date >= ? AND s.date <= ?
      AND ${PreOrderSQL.COUNTED_FILTER}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER}
```

**3c. `getCustomerAnalytics`** — có JOIN `sales s`: tương tự 3b.

⚠️ `getDateRange` dùng `new Date().toISOString().slice(0, 10)` (UTC) cho `month`/`week` → đổi sang `db.getVietnamDateStr()`.

- [ ] **Step 4: Vá `src/services/index.js` (`AnalyticsService.getDashboardSummary`)**

Thêm require ở đầu file (nếu chưa có):

```js
const PreOrderSQL = require('./PreOrderSQL');
```

**4a. Query `revenue`** — không JOIN:

```js
      const revenue = db.prepare(`
        SELECT
          COALESCE(SUM(total), 0) as total,
          COALESCE(SUM(profit), 0) as profit,
          COUNT(*) as order_count
        FROM sales
        WHERE type = 'sale'
          AND (status IS NULL OR status != 'returned')
          AND archived = 0
          AND date(s.date) >= date(?)
          AND date(s.date) <= date(?)
          AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
          AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      `).get(startDate, endDate);
```

⚠️ Query gốc dùng `date(s.date)` trong khi `FROM sales` **không có alias** → `s.date` sẽ ném lỗi SQLite! Sửa thành `date(date)`:

```js
          AND date(date) >= date(?)
          AND date(date) <= date(?)
```

**4b. Query `topProducts`** — có JOIN `sales s`:

```js
        WHERE s.type = 'sale'
          AND (s.status IS NULL OR s.status != 'returned')
          AND date(s.date) >= date(?)
          AND date(s.date) <= date(?)
          AND ${PreOrderSQL.COUNTED_FILTER}
          AND ${PreOrderSQL.NOT_FUTURE_FILTER}
```

**4c. Query `recentSales`** — danh sách, không tính doanh thu → **giữ nguyên**.

- [ ] **Step 5: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add routes/api/batch.js src/services/index.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(batch,analytics-service): loai don dat truoc chua release khoi doanh thu"
```

---

## Task 8: Bộ lọc doanh thu — `routes/customers.js` + `RegionService.getStats` + `routes/api/sales.js` (walkin-kegs)

**Files:**
- Modify: `routes/customers.js` (khoảng dòng 60-80, 2 subquery)
- Modify: `src/services/RegionService.js` (hàm `getStats`, khoảng dòng 534-590)
- Modify: `routes/api/sales.js` (`/walkin-kegs/summary`, khoảng dòng 1146-1172)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.COUNTED_FILTER`, `PreOrderSQL.COUNTED_FILTER_NO_ALIAS`, `PreOrderSQL.NOT_FUTURE_FILTER`, `PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS` (Task 1)
- Produces:
  - `GET /customers/data` — `monthly_revenue`, `total_revenue` không chứa đơn `SCHEDULED`
  - `RegionService.getStats({year, month})` — `revenue`, `liters` không chứa đơn `SCHEDULED`
  - `GET /api/sales/walkin-kegs/summary` — `monthly` không chứa đơn `SCHEDULED`

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('Customers + Region + walkin-kegs — không tính đơn đặt trước chưa release', () => {
  test('GET /customers/data: monthly_revenue KHÔNG chứa đơn SCHEDULED', async () => {
    const before = await request(adminApp).get('/customers/data');
    const beforeRevenue = before.body.customers.find((c) => c.id === custId)?.monthly_revenue ?? 0;

    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');

    const after = await request(adminApp).get('/customers/data');
    const afterRevenue = after.body.customers.find((c) => c.id === custId)?.monthly_revenue ?? 0;
    expect(afterRevenue).toBe(beforeRevenue);
  });

  test('RegionService.getStats KHÔNG chứa đơn SCHEDULED', () => {
    const RegionService = require('../src/services/RegionService');
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    const before = RegionService.getStats({ year, month });
    makePreorder(vietnamToday(), vietnamToday(), 'SCHEDULED');
    const after = RegionService.getStats({ year, month });

    const beforeTotal = before.reduce((s, r) => s + (r.revenue || 0), 0);
    const afterTotal = after.reduce((s, r) => s + (r.revenue || 0), 0);
    expect(afterTotal).toBe(beforeTotal);
  });

  test('GET /api/sales/walkin-kegs/summary: monthly KHÔNG chứa đơn SCHEDULED khách lẻ', async () => {
    const before = await request(adminApp).get('/api/sales/walkin-kegs/summary');
    const beforeMonthly = before.body.monthly.length;

    const r = db
      .prepare(
        "INSERT INTO sales (customer_id, total, profit, type, date, created_on, sale_time, archived, deleted, preorder_status, preorder_date, deliver_kegs) " +
          "VALUES (NULL, ?, ?, 'sale', ?, ?, '09:00:00', 0, 0, 'SCHEDULED', ?, 5)"
      )
      .run(PENDING_TOTAL, Math.round(PENDING_TOTAL / 5), vietnamToday(), vietnamToday(), vietnamToday());
    const walkinId = r.lastInsertRowid;

    const after = await request(adminApp).get('/api/sales/walkin-kegs/summary');
    const afterMonthly = after.body.monthly.length;
    expect(afterMonthly).toBe(beforeMonthly);

    db.prepare('DELETE FROM sales WHERE id = ?').run(walkinId);
  });
});
```

Thêm route vào app test trong `beforeAll`:

```js
  adminApp.use('/customers', require('../routes/customers'));
  adminApp.use('/api/sales', require('../routes/api/sales'));
```

⚠️ `routes/customers.js` và `routes/api/sales.js` có thể cần `req.user` — nếu route yêu cầu `req.user.username`, thêm middleware giả trong app test:

```js
  adminApp.use((req, res, next) => {
    if (!req.user) req.user = { username: 'test_admin', role: 'ADMIN' };
    next();
  });
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — doanh thu tăng thêm `PENDING_TOTAL`.

- [ ] **Step 3: Vá `routes/customers.js`**

Thêm require:

```js
const PreOrderSQL = require('../src/services/PreOrderSQL');
```

**3a. Subquery `cm`** (khoảng dòng 61-70) — có JOIN `sales s`:

```js
      WHERE s.type = 'sale' AND s.archived = 0
        AND strftime('%Y', s.date) = ? AND strftime('%m', s.date) = ?
        AND si.price > 0 AND p.type = 'keg'
        AND ${PreOrderSQL.COUNTED_FILTER}
      GROUP BY customer_id
```

**3b. Subquery `cs`** (khoảng dòng 72-76) — không JOIN:

```js
    LEFT JOIN (
      SELECT customer_id, COALESCE(SUM(total), 0) as total_revenue
      FROM sales WHERE type = 'sale' AND archived = 0
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      GROUP BY customer_id
    ) cs ON cs.customer_id = c.id
```

⚠️ `NOT_FUTURE_FILTER_NO_ALIAS` dùng `DATE(date) <= DATE(?)` → cần bind thêm giá trị `today`. Subquery nằm trong `baseQuery` dùng `queryParams` → thêm `today` vào mảng params. Xem Step 3d.

**3c. Thêm biến `today`** ở đầu handler `GET /customers/data` (cùng chỗ tính `currentYear`/`currentMonthStr`):

```js
  const today = db.getVietnamDateStr();
```

**3d. Cập nhật `queryParams`** — `cs` cần 1 param `today` (bind theo thứ tự placeholder trong SQL):

```js
  const queryParams = [currentYear.toString(), currentMonthStr, today, ...searchParams];
```

⚠️ Thứ tự placeholder: `cm` dùng 2 param (`year`, `month`) **trước** `cs` trong SQL → `cs` param đến sau. Kiểm tra lại SQL sau khi sửa và đảm bảo thứ tự bind khớp.

- [ ] **Step 4: Vá `src/services/RegionService.js` (`getStats`)**

**4a. Query `sales`** (khoảng dòng 555-561) — có JOIN `sales s`:

```js
        `SELECT COUNT(DISTINCT s.id) AS orders,
                COALESCE(SUM(s.total), 0) AS revenue
         FROM sales s
         WHERE s.archived = 0 AND s.type = 'sale' AND s.region_id = ?${periodClause}
           AND ${PreOrderSQL.COUNTED_FILTER}`
      )
      .get(r.id, ...periodParams) || { orders: 0, revenue: 0 };
```

**4b. Query `liters`** (khoảng dòng 566-572) — có JOIN `sales s`: thêm `AND ${PreOrderSQL.COUNTED_FILTER}`.

⚠️ `periodClause` chỉ có khi truyền `year`+`month`. Khi không truyền (xem tất cả thời gian) → `NOT_FUTURE_FILTER` không áp dụng (giữ nguyên phạm vi "tất cả thời gian"). Chỉ thêm `COUNTED_FILTER` (luôn đúng).

Thêm require ở đầu file `src/services/RegionService.js` (nếu chưa có):

```js
const PreOrderSQL = require('./PreOrderSQL');
```

- [ ] **Step 5: Vá `routes/api/sales.js` (`/walkin-kegs/summary`)**

**5a. Query `monthly`** (khoảng dòng 1161-1171) — không JOIN:

```js
    const monthly = db.prepare(`
      SELECT
        strftime('%Y-%m', date) as month,
        COALESCE(SUM(deliver_kegs), 0) as delivered,
        COALESCE(SUM(return_kegs), 0) as returned
      FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      GROUP BY strftime('%Y-%m', date)
      ORDER BY month DESC
      LIMIT 12
    `).all(today);
```

⚠️ Cần bind `today` → dùng `db.getVietnamDateStr()`.

**5b. Query `totalDelivered` / `totalReturned`** (khoảng dòng 1149-1157) — "tất cả thời gian" → chỉ thêm `COUNTED_FILTER_NO_ALIAS`, **không** thêm `NOT_FUTURE_FILTER` (giữ nguyên phạm vi):

```js
    const totalDelivered = db.prepare(`
      SELECT COALESCE(SUM(deliver_kegs), 0) as total FROM sales
      WHERE type = 'sale' AND archived = 0 AND (customer_id IS NULL OR customer_id = 0)
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
    `).get();
```

Thêm require ở đầu file `routes/api/sales.js` (nếu chưa có):

```js
const PreOrderSQL = require('../../src/services/PreOrderSQL');
```

- [ ] **Step 6: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add routes/customers.js src/services/RegionService.js routes/api/sales.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(customers,region,walkin-kegs): loai don dat truoc chua release khoi doanh thu"
```

---

## Task 9: `last_sale` dùng ngày giao thực — `routes/api/customers.js`

**Files:**
- Modify: `routes/api/customers.js` (khoảng dòng 164-171 và 890-894)
- Test: `tests/preorder-revenue-isolation.test.js`

**Interfaces:**
- Consumes: `PreOrderSQL.getDeliveryDate(sale)` (Task 1), `PreOrderSQL.COUNTED_FILTER` / `COUNTED_FILTER_NO_ALIAS`
- Produces:
  - `GET /api/customers/:id` → `last_sale_date`, `last_sale_days_ago` không phải ngày tương lai
  - `GET /api/customers/:id/stats` → `lastSaleDate`, `lastSaleDaysAgo` không phải ngày tương lai

- [ ] **Step 1: Thêm test vào `tests/preorder-revenue-isolation.test.js`**

```js
describe('last_sale dùng ngày giao thực (không phải ngày giao tương lai)', () => {
  test('GET /api/customers/:id: last_sale_date KHÔNG là ngày tương lai của đơn đặt trước', async () => {
    const future = vietnamDate(30);
    const saleId = makePreorder(future, vietnamToday(), 'RELEASED');

    const res = await request(adminApp).get(`/api/customers/${custId}`);
    expect(res.status).toBe(200);
    expect(res.body.last_sale_date).not.toBe(future);
    expect(res.body.last_sale_days_ago).toBeGreaterThanOrEqual(0);

    db.prepare('DELETE FROM sales WHERE id = ?').run(saleId);
  });
});
```

Thêm route vào app test:

```js
  adminApp.use('/api/customers', require('../routes/api/customers'));
```

- [ ] **Step 2: Chạy test để xác nhận FAIL**

Run: `npx jest tests/preorder-revenue-isolation.test.js --coverage=false`
Expected: FAIL — `last_sale_date` = ngày tương lai, `last_sale_days_ago` âm.

- [ ] **Step 3: Vá `routes/api/customers.js` — vị trí 1 (dòng 164-171)**

Thay query `lastSale`:

```js
    // Ngày mua gần nhất — dùng NGÀY GIAO THỰC (không phải `sales.date`,
    // với đơn đặt trước `date` là ngày giao TƯƠNG LAI).
    const lastSale = db
      .prepare(
        `SELECT ${PreOrderSQL.DELIVERY_DATE_EXPR} AS delivery_date,
                (CAST(strftime('%s', datetime('now', '+7 hours')) AS INTEGER) -
                 CAST(strftime('%s', ${PreOrderSQL.DELIVERY_DATE_EXPR}) AS INTEGER)) / 86400 as days_ago
         FROM sales
         WHERE customer_id = ? AND archived = 0 AND type = 'sale'
           AND ${PreOrderSQL.COUNTED_FILTER}
         ORDER BY delivery_date DESC LIMIT 1`
      )
      .get(id);
    customer.last_sale_days_ago = lastSale ? lastSale.days_ago : null;
    customer.last_sale_date = lastSale ? lastSale.delivery_date : null;
```

⚠️ `DELIVERY_DATE_EXPR` dùng alias `s.` → query phải dùng `FROM sales s`:

```js
         FROM sales s
         WHERE s.customer_id = ? AND s.archived = 0 AND s.type = 'sale'
           AND ${PreOrderSQL.COUNTED_FILTER}
         ORDER BY delivery_date DESC LIMIT 1
```

⚠️ `COUNTED_FILTER` có `s.preorder_status` → OK với alias `s`.

⚠️ Đơn `SCHEDULED` bị `COUNTED_FILTER` loại → "ngày mua gần nhất" chỉ tính đơn **đã giao**. Đúng nghiệp vụ (khách chưa được giao chưa phải "đã mua").

- [ ] **Step 4: Vá `routes/api/customers.js` — vị trí 2 (dòng 890-894)**

```js
  // Lần giao gần nhất — NGÀY GIAO THỰC (đơn đặt trước có `date` là ngày
  // giao tương lai → "ngày mua gần nhất" không được là ngày tương lai).
  const lastSale = db
    .prepare(
      `SELECT ${PreOrderSQL.DELIVERY_DATE_EXPR} AS delivery_date,
              julianday('now') - julianday(${PreOrderSQL.DELIVERY_DATE_EXPR}) as days_ago
       FROM sales s
       WHERE s.customer_id = ? AND s.archived = 0
         AND ${PreOrderSQL.COUNTED_FILTER}
       ORDER BY delivery_date DESC LIMIT 1`
    )
    .get(customerId);
```

Và cập nhật response:

```js
    lastSaleDate: lastSale ? lastSale.delivery_date : null,
    lastSaleDaysAgo: lastSale ? Math.floor(lastSale.days_ago) : null
```

- [ ] **Step 5: Chạy test để xác nhận PASS**

Run: `npx jest tests/preorder-revenue-isolation.test.js tests/customer-closure.test.js --coverage=false`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add routes/api/customers.js tests/preorder-revenue-isolation.test.js
git commit -m "fix(customers): last_sale dung ngay giao thuc thay cho sales.date"
```

---

## Task 10: Chạy toàn bộ test + lint + rà soát phạm vi

**Files:**
- Modify: không (chỉ xác minh)
- Test: toàn bộ `tests/`

**Interfaces:**
- Consumes: tất cả thay đổi từ Task 1–9
- Produces: xác nhận không hồi quy

- [ ] **Step 1: Chạy toàn bộ test suite**

Run: `npx jest --coverage=false`
Expected: PASS — 83+ suites, 1685+ tests, 0 failed.

⚠️ Nếu có test fail do thay đổi hành vi: **đọc kỹ** trước khi sửa. Baseline trước khi bắt đầu là **83 suites / 1685 tests PASS**. Test fail chỉ hợp lệ nếu nó đang chốt hành vi **sai** (đơn `SCHEDULED` bị tính doanh thu) — khi đó cập nhật test, không revert code.

- [ ] **Step 2: Chạy lint**

Run: `npx eslint routes/dashboard.js routes/reportData.js routes/analytics.js routes/api/analytics.js routes/api/batch.js routes/api/customers.js routes/api/sales.js routes/customers.js src/services/PreOrderSQL.js src/services/DailyReportService.js src/services/DeliveryService.js src/services/DuplicateSaleCheck.js src/services/RegionService.js src/services/index.js tests/preorder-revenue-isolation.test.js tests/preorder-delivery-date.test.js`
Expected: 0 errors.

- [ ] **Step 3: Rà soát phạm vi — không còn query doanh thu thiếu filter**

Run:

```bash
rg -n "FROM sales" routes/ src/ --glob '!node_modules'
```

Đối chiếu từng query `FROM sales` với danh sách trong spec §4.2. Mỗi query **tính doanh thu/sản lượng** phải có `COUNTED_FILTER`; mỗi query **lọc theo kỳ** phải có `NOT_FUTURE_FILTER`. Các query **danh sách** (`/sale/history`, `/api/driver/sale/history`, `GET /api/sales`, `GET /api/driver/sales`, `recentSales`) giữ nguyên theo D2.

Các ngoại lệ đã biết và được chấp nhận:
- `src/services/index.js` — `_getMonthlyLiters`, `getPromotionStatus` (tính thưởng sản lượng, ngoài phạm vi).
- `routes/api/state.js` — `state.sales` (theo D2).
- `src/services/saleDelete.js` — logic hoàn trả sản lượng (đã đúng).

- [ ] **Step 4: Commit (nếu có chỉnh sửa từ Step 1–3)**

```bash
git add -A routes/ src/ tests/
git commit -m "test: chay toan bo suite sau khi loai don dat truoc chua release khoi doanh thu"
```

---

## Ghi chú cho người thực thi

- Task 1 và Task 2 là **nền** — làm trước, các task sau dựa vào export của chúng.
- Task 3–8 độc lập với nhau (mỗi task vá một nhóm file) → có thể chạy song song nếu dùng subagent-driven development, **trừ** khi cùng sửa `tests/preorder-revenue-isolation.test.js` (nên làm tuần tự hoặc giao mỗi task 1 file test riêng rồi ghép).
- Task 9 độc lập với Task 3–8.
- Task 10 là bước xác minh cuối — **bắt buộc** chạy trước khi báo "xong".
