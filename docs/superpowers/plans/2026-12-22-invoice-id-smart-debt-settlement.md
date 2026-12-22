# Gạch nợ theo ID hóa đơn Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Khi nội dung chuyển khoản Sepay có `HD<id>`, gạch nợ thẳng vào đúng hóa đơn đó và dùng `KHxxxx` để kiểm tra chéo khách hàng.

**Architecture:** Thêm helper trích/gạch hóa đơn gần `DebtSepayService`, giữ nguyên bút toán qua `DebtLedgerService`. `processTransaction` ưu tiên đối chiếu hóa đơn trước khi rơi về khớp khách và phân bổ FIFO hiện tại. Migration 083 lưu `invoice_id` đã trích và lý do nếu có xung đột.

**Tech Stack:** Node.js CommonJS, Express, SQLite, Jest, helper JS thuần trong `public/js`.

**Spec:** `docs/superpowers/specs/2026-12-22-invoice-id-smart-debt-settlement-design.md`

## Global Constraints

- ID hóa đơn là `sales.id`; khách hàng là `sales.customer_id`; nợ theo đơn nằm ở `order_debts` với `sale_id`, `remaining_amount`, `paid_amount`, `status`.
- Mã khách là `customers.debt_code` dạng `KHxxxx`; giữ nguyên khớp `KHxxxx` hiện tại.
- Không tự gạch khi mã `HD` không tồn tại, đã thanh toán, thuộc khách khác hoặc mâu thuẫn `KH`.
- Không đổi schema/migration cũ, API bán hàng, logic bút toán tay hay service worker.
- Không đọc `.env`/secret; không deploy.
- Mọi thao tác ghi vẫn đi qua `DebtLedgerService.recordTransaction()` và giữ idempotent theo `sepay_id`.

## Review Focus

- `HD<id>` trùng khách/trùng nợ hóa đơn → gạch đúng hóa đơn; test Task 3.
- `HD<id>` và `KHxxxx` thuộc hai khách khác nhau → `manual`, không ghi bút toán; test Task 3.
- `HD<id>` không tồn tại → `manual`, không ghi bút toán; test Task 3.
- `HD<id>` đã trả xong → vẫn ghi CREDIT cho khách, nhưng không đổi `order_debts`/`sales.payment_status` của hóa đơn đó; test Task 3.
- Thanh toán thiếu một phần hóa đơn chỉ định → gạch đúng phần đó, không đụng đơn khác; test Task 3.
- Tiền vượt nợ hóa đơn chỉ định → phần vượt phân bổ FIFO cho cùng khách; test Task 3.
- QR hóa đơn và QR công nợ cùng tạo nội dung `HD<id> KHxxxx`; test Task 4.
- Webhook trùng → không gạch两次; test Task 5.

---

### Task 1: Migration lưu mã hóa đơn đã trích

**Files:**
- Create: `database/migrations/083_sepay_invoice_reference.js`
- Modify: `database/migration.js` (danh sách migration nếu repo đăng ký thủ công; kiểm tra và thêm đúng quy ước)
- Test: `tests/debt/sepaySmartMatch.test.js`

**Interfaces:**
- Consumes: quy ước migration hiện tại trong `database/migrations/082_promo_programs.js`.
- Produces: `sepay_transactions.invoice_sale_id INTEGER` và `invoice_match_status TEXT` nullable; migration id `83`.

- [ ] **Step 1: Write the failing test**

Thêm vào `describe('Migration 067 — schema gạch nợ thông minh')` trong `tests/debt/sepaySmartMatch.test.js`:

```js
  test('sepay_transactions có cột invoice_sale_id & invoice_match_status', () => {
    const cols = db
      .prepare('PRAGMA table_info(sepay_transactions)')
      .all()
      .map((c) => c.name);
    expect(cols).toContain('invoice_sale_id');
    expect(cols).toContain('invoice_match_status');
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL vì hai cột chưa tồn tại.

- [ ] **Step 3: Implement migration 083**

Tạo migration với `id: 83`, `name: 'sepay_invoice_reference'`. `up(db)` thêm hai cột bằng `ALTER TABLE ... ADD COLUMN` nếu `PRAGMA table_info(sepay_transactions)` chưa có. `down(db)` drop hai cột bằng `ALTER TABLE ... DROP COLUMN` trong `try/catch` best-effort. Không đụng dữ liệu kinh doanh. Nếu `database/migration.js` đăng ký migration theo danh sách cố định thì thêm id `83` vào đó; nếu tự discover theo thư mục thì không sửa.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS test schema mới và các test cũ vẫn pass.

- [ ] **Step 5: Commit**

```bash
git add database/migrations/083_sepay_invoice_reference.js database/migration.js tests/debt/sepaySmartMatch.test.js
git commit -m "feat: store invoice reference on Sepay transactions"
```

---

### Task 2: Trích mã hóa đơn từ nội dung Sepay

**Files:**
- Modify: `src/services/debt/DebtSepayService.js:200-260` (đặt helper cạnh `matchDebtCodeIn`/`extractDebtCode`)
- Modify: `src/services/debt/DebtSepayService.js:940-965` (`storeTransaction`)
- Test: `tests/debt/sepaySmartMatch.test.js`

**Interfaces:**
- Consumes: `sepay_transactions.invoice_sale_id` từ Task 1.
- Produces:
  - `extractInvoiceSaleId(payload) -> number|null`
  - `storeTransaction(payload)` lưu `invoice_sale_id` vào bản ghi mới.

- [ ] **Step 1: Write the failing tests**

Thêm describe mới vào `tests/debt/sepaySmartMatch.test.js`:

```js
describe('Trích mã hóa đơn HD<id> từ nội dung Sepay', () => {
  test('nhận HD123 ngay cả khi viết thường và có mã KH ở cuối', () => {
    expect(DebtSepayService.extractInvoiceSaleId({ content: 'SEVQR Thanh toan HD123 KH0007' })).toBe(123);
  });

  test('không nhận HD nằm dính trong từ khác', () => {
    expect(DebtSepayService.extractInvoiceSaleId({ content: 'ABCD123 KH0007' })).toBeNull();
  });

  test('lưu invoice_sale_id khi storeTransaction', () => {
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: 'SEVQR Thanh toan HD456 KH0007' })
    );
    const row = db.prepare('SELECT invoice_sale_id FROM sepay_transactions WHERE id = ?').get(stored.transactionId);
    expect(row.invoice_sale_id).toBe(456);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL vì `extractInvoiceSaleId` chưa tồn tại.

- [ ] **Step 3: Implement helper và lưu vào DB**

Trong `DebtSepayService.js` export `extractInvoiceSaleId(payload)`: chuẩn hóa các trường `content`, `description`, `transaction_content`, `code` bằng `normalizeWithSeparators`, dùng regex `(?:^|[^A-Z0-9])HD([1-9]\d*)(?![0-9])`, trả `Number(match[1])` hoặc `null`. Trong `storeTransaction`, gọi helper và đưa kết quả vào cột `invoice_sale_id`; không tự tin vào `payload.invoice_sale_id` do client gửi.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/debt/DebtSepayService.js tests/debt/sepaySmartMatch.test.js
git commit -m "feat: extract invoice id from Sepay transfer content"
```

---

### Task 3: Gạch đúng hóa đơn được chỉ định

**Files:**
- Modify: `src/services/debt/DebtSepayService.js:640-756` (`smartMatchCustomer`)
- Modify: `src/services/debt/DebtSepayService.js:1020-1088` (khớp khách trong `processTransaction`)
- Modify: `src/services/debt/DebtSepayService.js:1120-1210` (quyết định `applied` và phân bổ)
- Test: `tests/debt/sepaySmartMatch.test.js`

**Interfaces:**
- Consumes: `extractInvoiceSaleId(payload)` từ Task 2, `DebtLedgerService.recordTransaction`, `allocateToOrders`.
- Produces:
  - `findInvoiceForSettlement(saleId) -> {sale, debt, customerId, dueAmount}|null`
  - `processTransaction` trả thêm `invoiceId`, `matchMethod: 'invoice_id'`, `invoiceMatchStatus` khi dùng hóa đơn.
  - Cột `invoice_match_status`: `matched`, `conflict`, `not_found`, `already_paid`, `wrong_customer`.

- [ ] **Step 1: Write the failing tests**

Thêm describe mới vào `tests/debt/sepaySmartMatch.test.js`. Helper tạo đơn nợ:

```js
function makeInvoiceDebt(customerId, amount) {
  const info = db
    .prepare(`INSERT INTO sales (customer_id, created_at, updated_at) VALUES (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
    .run(customerId);
  createdSales.push(info.lastInsertRowid);
  DebtLedgerService.recordTransaction({
    customerId,
    transactionType: TRANSACTION_TYPES.ORDER_DEBT,
    amount,
    direction: 'INCREASE',
    description: 'nợ đơn test invoice',
    source: 'POS',
  });
  db.prepare(
    `INSERT INTO order_debts
      (sale_id, customer_id, original_amount, paid_amount, remaining_amount, status, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, 'unpaid', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).run(info.lastInsertRowid, customerId, amount, amount);
  return { saleId: info.lastInsertRowid, amount };
}
```

Các test:

```js
describe('Gạch nợ đúng hóa đơn HD<id>', () => {
  test('HD đúng khách, đúng nợ → match_method invoice_id, gạch đúng đơn', () => {
    const cust = makeCustomer('INVOICE_OK');
    const inv = makeInvoiceDebt(cust.id, 300000);
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: `SEVQR Thanh toan HD${inv.saleId} KH${String(cust.id).padStart(4, '0')}`, transferAmount: 300000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.success).toBe(true);
    expect(processed.matchMethod).toBe('invoice_id');
    expect(processed.customerId).toBe(cust.id);
    expect(processed.invoiceId).toBe(inv.saleId);
    const od = db.prepare('SELECT paid_amount, remaining_amount, status FROM order_debts WHERE sale_id = ?').get(inv.saleId);
    expect(od.paid_amount).toBe(300000);
    expect(od.remaining_amount).toBe(0);
    expect(od.status).toBe('paid');
  });

  test('HD và KH thuộc hai khách khác nhau → manual, không ghi bút toán', () => {
    const a = makeCustomer('INV_A');
    const b = makeCustomer('INV_B');
    const inv = makeInvoiceDebt(a.id, 200000);
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: `SEVQR Thanh toan HD${inv.saleId} KH${String(b.id).padStart(4, '0')}`, transferAmount: 200000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.success).toBe(false);
    expect(processed.code).toBe('INVOICE_CONFLICT');
    const tx = db.prepare('SELECT status, invoice_match_status FROM sepay_transactions WHERE id = ?').get(stored.transactionId);
    expect(tx.status).toBe('manual');
    expect(tx.invoice_match_status).toBe('wrong_customer');
    expect(DebtLedgerService.computeBalance(a.id)).toBe(200000);
  });

  test('HD không tồn tại → manual', () => {
    const cust = makeCustomer('INV_MISSING');
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: 'SEVQR Thanh toan HD999999999', transferAmount: 100000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.code).toBe('INVOICE_NOT_FOUND');
    const tx = db.prepare('SELECT status, invoice_match_status FROM sepay_transactions WHERE id = ?').get(stored.transactionId);
    expect(tx.status).toBe('manual');
    expect(tx.invoice_match_status).toBe('not_found');
  });

  test('HD đã thanh toán → vẫn ghi CREDIT nhưng không gạch lại hóa đơn', () => {
    const cust = makeCustomer('INV_PAID');
    const inv = makeInvoiceDebt(cust.id, 100000);
    db.prepare(`UPDATE order_debts SET paid_amount = 100000, remaining_amount = 0, status = 'paid' WHERE sale_id = ?`).run(inv.saleId);
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: `SEVQR Thanh toan HD${inv.saleId}`, transferAmount: 100000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.success).toBe(true);
    expect(processed.applied).toBe(0);
    expect(processed.credit).toBe(100000);
    expect(processed.invoiceMatchStatus).toBe('already_paid');
    const od = db.prepare('SELECT paid_amount, status FROM order_debts WHERE sale_id = ?').get(inv.saleId);
    expect(od.paid_amount).toBe(100000);
    expect(od.status).toBe('paid');
    expect(DebtLedgerService.computeBalance(cust.id)).toBe(-100000);
  });

  test('trả thiếu chỉ gạch hóa đơn chỉ định, không đụng đơn khác', () => {
    const cust = makeCustomer('INV_PARTIAL');
    const first = makeInvoiceDebt(cust.id, 300000);
    const second = makeInvoiceDebt(cust.id, 200000);
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: `SEVQR Thanh toan HD${second.saleId}`, transferAmount: 150000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.success).toBe(true);
    expect(processed.applied).toBe(150000);
    const firstOd = db.prepare('SELECT paid_amount FROM order_debts WHERE sale_id = ?').get(first.saleId);
    const secondOd = db.prepare('SELECT paid_amount, status FROM order_debts WHERE sale_id = ?').get(second.saleId);
    expect(firstOd.paid_amount).toBe(0);
    expect(secondOd.paid_amount).toBe(150000);
    expect(secondOd.status).toBe('partial');
  });

  test('trả dư hóa đơn chỉ định → phần thừa phân bổ FIFO (tổng gạch ≤ số tiền chuyển)', () => {
    const cust = makeCustomer('INV_OVER');
    const first = makeInvoiceDebt(cust.id, 100000);
    const second = makeInvoiceDebt(cust.id, 200000);
    const stored = DebtSepayService.storeTransaction(
      makePayload({ content: `SEVQR Thanh toan HD${second.saleId}`, transferAmount: 250000 })
    );
    const processed = DebtSepayService.processTransaction(stored.transactionId, { force: true });
    expect(processed.success).toBe(true);
    expect(processed.applied).toBe(250000);
    expect(processed.credit).toBe(0);
    const firstOd = db.prepare('SELECT paid_amount, status FROM order_debts WHERE sale_id = ?').get(first.saleId);
    const secondOd = db.prepare('SELECT paid_amount, status FROM order_debts WHERE sale_id = ?').get(second.saleId);
    expect(secondOd.paid_amount).toBe(200000);
    expect(secondOd.status).toBe('paid');
    expect(firstOd.paid_amount).toBe(50000);
    expect(firstOd.status).toBe('partial');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL vì helper/behavior chưa có.

- [ ] **Step 3: Implement helper tìm hóa đơn**

Export `findInvoiceForSettlement(saleId)`: đọc `sales s LEFT JOIN order_debts od ON od.sale_id = s.id` theo `saleId`, trả `{sale, debt, customerId, dueAmount}` kèm cờ `exists` / `alreadyPaid` để `processTransaction` phân biệt đơn không tồn tại và đơn đã trả xong. `dueAmount` là `max(0, od.remaining_amount)`. Dùng `Number(saleId)` nguyên dương. Không tạo bút toán ở helper này.

- [ ] **Step 4: Implement chọn khách và trạng thái xung đột trong `processTransaction`**

Ngay sau bước lấy `tx`, nếu `tx.invoice_sale_id` có giá trị: gọi `findInvoiceForSettlement`. Nếu `null` vì đơn không tồn tại, cập nhật `status = MANUAL`, `invoice_match_status = 'not_found'` rồi trả code `INVOICE_NOT_FOUND`. Nếu đơn tồn tại nhưng `remaining_amount <= 0`, lưu `invoice_match_status = 'already_paid'`, xác định khách qua `sales.customer_id` (và kiểm tra `KH` nếu có), rồi để luồng gạch hiện tại xử lý: `applied = 0`, toàn bộ tiền thành `CREDIT`; **không** cập nhật `order_debts` hay `sales.payment_status` cho đơn này. Nếu có `tx.debt_code` và khác `invoice.customerId`, cập nhật `'wrong_customer'` và trả `INVOICE_CONFLICT`. Nếu hóa đơn còn nợ hợp lệ, set `customer =` khách của hóa đơn, `matchMethod = 'invoice_id'`, `invoiceMatchStatus = 'matched'`, bỏ qua `smartMatchCustomer` cho giao dịch này.

- [ ] **Step 5: Implement gạch đơn chỉ định**

Thay đoạn tính `applied = min(amount, owed)` bằng: nếu có hóa đơn hợp lệ còn nợ thì `invoiceApplied = min(amount, invoice.dueAmount)` và dùng `invoiceApplied` cho bút toán PAYMENT; nếu hóa đơn đã trả xong thì `invoiceApplied = 0` và không gọi cập nhật hóa đơn. Sau `paymentResult` thành công, chỉ cập nhật riêng `order_debts` và `sales.payment_status` cho `invoice.saleId` khi `invoiceApplied > 0`, rồi gọi `allocateToOrders(customer.id, roundMoney(applied - invoiceApplied))` nếu phần thừa > 0. Nếu không có hóa đơn, giữ nguyên `applied = min(amount, owed)` và `allocateToOrders(customer.id, applied)`. Phần `credit` vẫn tính từ tổng `amount - applied` như hiện tại.

- [ ] **Step 6: Run test to verify it passes**

Run: `npx jest tests/debt/sepaySmartMatch.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS, bao gồm các test cũ.

- [ ] **Step 7: Commit**

```bash
git add src/services/debt/DebtSepayService.js tests/debt/sepaySmartMatch.test.js
git commit -m "feat: settle Sepay payment against specified invoice"
```

---

### Task 4: Đồng nhất nội dung QR hóa đơn

**Files:**
- Modify: `public/js/sales-invoice.js:130-145`
- Modify: `public/js/debts.js:1980-2000`
- Test: `tests/debt/sepaySmartMatch.test.js` (test source-level) hoặc tạo `tests/invoice-qr-content.test.js` nếu repo có pattern test view/source; chọn pattern đang dùng cho JS tĩnh.

**Interfaces:**
- Consumes: `sales.id` từ đối tượng invoice ở màn bán hàng và `claimState.customerId`, `claimState.invoiceId` (nếu có) ở màn công nợ.
- Produces: cả hai QR đều tạo nội dung chứa `HD<sales.id>` và `KHxxxx` khi có thông tin.

- [ ] **Step 1: Write the failing tests**

```js
describe('Nội dung QR thanh toán', () => {
  const invoiceJs = fs.readFileSync('public/js/sales-invoice.js', 'utf8');
  const debtsJs = fs.readFileSync('public/js/debts.js', 'utf8');

  test('màn bán hàng giữ HD{invoice_id} và nối mã KH', () => {
    expect(invoiceJs).toMatch(/\{invoice_id\}/);
    expect(invoiceJs).toMatch(/debtCode/);
  });

  test('màn công nợ dùng invoiceId khi có, fallback customerId', () => {
    expect(debtsJs).toMatch(/claimState\.invoiceId/);
    expect(debtsJs).toMatch(/String\(claimState\.customerId\s*\|\|\s*''\)/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run lệnh jest cho file test vừa tạo.
Expected: FAIL vì `debts.js` chưa có `claimState.invoiceId`.

- [ ] **Step 3: Implement nội dung QR**

Trong `public/js/sales-invoice.js`, giữ nguyên thay `{invoice_id}` bằng `invoice.id`; không đổi phần nối `KHxxxx`. Trong `public/js/debts.js`, thay dòng `content.replace(/\{invoice_id\}/gi, String(claimState.customerId || ''))` bằng biến `invoiceRef = claimState.invoiceId ? String(claimState.invoiceId) : String(claimState.customerId || '')` rồi dùng `invoiceRef`. Nếu state công nợ hiện chưa có `invoiceId`, chỉ đọc từ state sẵn có do màn hóa đơn/công nợ thiết lập; không thêm API mới.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/invoice-qr-content.test.js --coverage=false --forceExit --watchman=false && npm run lint:ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add public/js/sales-invoice.js public/js/debts.js tests/invoice-qr-content.test.js
git commit -m "feat: include invoice id in debt QR content"
```

---

### Task 5: Regression và hoàn tất

**Files:**
- Modify: `tests/debt/sepaySmartMatch.test.js` (nếu có edge case phát sinh)
- Test/verify only.

**Interfaces:**
- Consumes: tất cả task trước.
- Produces: không có interface mới.

- [ ] **Step 1: Add duplicate webhook regression test**

Thêm vào describe Task 3:

```js
test('webhook trùng HD<id> không gạch hai lần', () => {
  const cust = makeCustomer('INV_DUP');
  const inv = makeInvoiceDebt(cust.id, 150000);
  const payload = makePayload({ content: `SEVQR Thanh toan HD${inv.saleId}`, transferAmount: 150000 });
  const first = DebtSepayService.handleWebhook(payload, { user: null });
  const second = DebtSepayService.handleWebhook(payload, { user: null });
  expect(second.transactionId).toBe(first.transactionId);
  expect(second.duplicate).toBe(true);
  const rows = db.prepare('SELECT id FROM debt_transactions WHERE customer_id = ? AND transaction_type = ?').all(cust.id, TRANSACTION_TYPES.PAYMENT);
  expect(rows.length).toBe(1);
});
```

- [ ] **Step 2: Run targeted debt tests**

Run: `npx jest tests/debt/sepaySmartMatch.test.js tests/debt/sepay.test.js tests/debt/api.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 3: Run UI lint and diff check**

Run: `npm run lint:ui; git diff --check`
Expected: cả hai không báo lỗi.

- [ ] **Step 4: Commit final regression**

```bash
git add tests/debt/sepaySmartMatch.test.js
git commit -m "test: verify invoice settlement idempotency"
```
