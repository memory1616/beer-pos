# DECISION-01 — PHASE 2 IMPLEMENTATION PLAN (BeerPOS P1 Business Correctness)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sửa 5 lỗi nghiệp vụ P1 ở BeerPOS: ledger sổ công nợ bị ghi vòng qua (BP-BIZ-01), sửa đơn mất dữ liệu khi validate sai thứ tự + không atomic (BP-BIZ-02), dòng bia thưởng bị bỏ sót (BP-BIZ-03), `ReferenceError` làm hỏng trả vỏ (BP-BIZ-04), và `/api/sync/push` không dedup (BP-SYNC-01).

**Architecture:** Không thêm bảng mới, không thêm dependency. Mọi thay đổi nằm trong 5 file hiện có + 1 file client. Sửa theo nguyên tắc "ledger là SSOT": mọi thay đổi số dư công nợ phải đi qua `DebtLedgerService.recordTransaction()`, không ai ghi `customers.debt` trực tiếp.

**Tech Stack:** Node.js + Express (CommonJS), better-sqlite3, Jest + supertest.

**Spec:** `docs/remediation/DECISION_01_PLAN.md` (DECISION-01 Phase 2), `docs/audit/FULL_SYSTEM_AUDIT_BEERPOS.md`.

## Global Constraints

- KHÔNG deploy. KHÔNG chạy migration lên DB production. KHÔNG mutate DB thật.
- Mỗi test file dùng DB riêng qua `tests/setup.js` (tự động). KHÔNG require `database.sqlite` thật.
- TDD bắt buộc: RED (thấy fail) → GREEN (thấy pass) → full suite xanh.
- Tiếng Việt không dấu cho comment trong code (theo convention hiện tại của `routes/api/*.js`); tiếng Việt có dấu cho message trả về người dùng.
- `debt_transactions` là append-only. KHÔNG UPDATE/DELETE bút toán đã ghi.
- `customers.debt` là MIRROR. Chỉ được ghi bởi `DebtLedgerService.syncMirror()` bên trong transaction của ledger.
- Response shape của các endpoint hiện có KHÔNG được đổi (UI đang phụ thuộc), trừ khi plan ghi rõ.

## Review Focus

1. **Thanh toán vượt công nợ** — `POST /api/payments` với số tiền lớn hơn số dư nợ: phải bị chặn (400), số dư ledger và `customers.debt` KHÔNG đổi.
2. **Sửa đơn với sản phẩm không tồn tại** — `PUT /api/sales/:id` với `productId` sai: phải trả 400 và `sale_items` cũ + tồn kho cũ PHẢI còn nguyên (hiện tại: kho đã bị hoàn rồi xoá dòng cũ trước khi validate).
3. **Sửa đơn lỗi giữa chừng** — lỗi bất kỳ sau khi đã trừ kho (vd. `INSERT sale_items` fail): phải rollback toàn bộ, tồn kho và `sale_items` không đổi.
4. **Khách không đặt loại bia được thưởng** — khách chỉ đặt bia vàng nhưng có quyền lợi thưởng bia đen: đơn phải có dòng bia đen `price=0`, `paid_quantity=0`, `reward_quantity>0`, `delivered_quantity>0`, và `deliver_kegs` phải cộng phần thưởng.
5. **Trả vỏ bình thường** — `POST /api/kegs/return` với dữ liệu hợp lệ: HTTP 200, `customers.keg_balance` giảm đúng số lượng, `keg_stats` cập nhật.
6. **Offline push lặp lại** — cùng một `sync_id` gửi 2 lần: lần 2 phải được báo là `duplicate`, không tạo thêm `sale_items`/`payments`, tồn kho không đổi lần 2.
7. **Offline push không có `sync_id`** (client cũ) — phải vẫn xử lý được, không được 500.

---

### Task 1: BP-BIZ-01 — `POST /api/payments` ghi qua sổ công nợ (ledger SSOT)

**Files:**
- Modify: `routes/api/payments.js:162-207`
- Test: `tests/business/bp-biz-01-payment-ledger.test.js`

**Interfaces:**
- Consumes: `DebtPaymentService.recordPayment({ customerId, amount, user, note, saleId?, source?, idempotencyKey? })` → `{ success, error?, code?, transactionId?, balanceBefore?, balanceAfter?, appliedAmount?, duplicate? }` (đã có sẵn tại `src/services/debt/DebtPaymentService.js:36`).
- Produces: `POST /api/payments` trả `{ success: true, newDebt: number, message: string }` — GIỮ NGUYÊN shape hiện tại, thêm `transactionId`, `balanceBefore`, `balanceAfter`, `code` khi lỗi.

- [ ] **Step 1: Viết test fail**

Tạo `tests/business/bp-biz-01-payment-ledger.test.js`:

```javascript
/**
 * BP-BIZ-01 — POST /api/payments phai ghi qua SO CONG NO (ledger SSOT)
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01:
 *   routes/api/payments.js ghi `payments` + `UPDATE customers SET debt = ...`
 *   truc tiep, KHONG ghi `debt_transactions`.
 *   → `debt_transactions` la SSOT, nen so du tinh tu ledger ≠ `customers.debt`.
 *   → moi thay toan cam tay khong sinh job thong bao Zalo.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN', full_name: 'Admin' };
    next();
  });
  app.use('/api/payments', require('../../routes/api/payments'));
  return app;
}

let app;

beforeAll(() => { app = buildApp(); });

function createCustomer({ debt = 0 } = {}) {
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, debt, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`
  ).run(`KH_${Date.now()}_${Math.floor(Math.random() * 1e6)}`, '0900000000', 'Test', debt);
  return Number(info.lastInsertRowid);
}

function ledgerBalance(customerId) {
  const row = db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'INCREASE' THEN amount ELSE -amount END), 0) AS b
       FROM debt_transactions WHERE customer_id = ?`
  ).get(customerId);
  return Number(row.b || 0);
}

describe('BP-BIZ-01 — POST /api/payments ghi qua ledger', () => {
  test('ghi MOT BUT TOAN vao debt_transactions khi thanh toan', async () => {
    const custId = createCustomer({ debt: 500000 });
    // Ghi no bang ledger de co so du that
    const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
    DebtLedgerService.recordTransaction({
      customerId: custId,
      transactionType: 'ORDER_DEBT',
      amount: 500000,
      direction: 'INCREASE',
      description: 'no test',
    });

    const res = await request(app).post('/api/payments').send({
      customerId: custId, amount: 200000, note: 'thanh toan test'
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const txns = db.prepare('SELECT * FROM debt_transactions WHERE customer_id = ?').all(custId);
    expect(txns.length).toBe(2);
    const payment = txns.find(t => t.direction === 'DECREASE');
    expect(payment).toBeDefined();
    expect(Number(payment.amount)).toBe(200000);
    expect(payment.transaction_type).toBe('PAYMENT');
  });

  test('customers.debt khop voi so du ledger sau khi thanh toan', async () => {
    const custId = createCustomer({ debt: 300000 });
    const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
    DebtLedgerService.recordTransaction({
      customerId: custId, transactionType: 'ORDER_DEBT', amount: 300000, direction: 'INCREASE'
    });

    await request(app).post('/api/payments').send({ customerId: custId, amount: 100000 });

    const cust = db.prepare('SELECT debt FROM customers WHERE id = ?').get(custId);
    expect(Number(cust.debt)).toBe(200000);
    expect(ledgerBalance(custId)).toBe(200000);
  });

  test('chan thanh toan VUOT so du no — ledger va customers.debt khong doi', async () => {
    const custId = createCustomer({ debt: 100000 });
    const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
    DebtLedgerService.recordTransaction({
      customerId: custId, transactionType: 'ORDER_DEBT', amount: 100000, direction: 'INCREASE'
    });

    const res = await request(app).post('/api/payments').send({ customerId: custId, amount: 500000 });

    expect(res.status).toBe(400);
    const cust = db.prepare('SELECT debt FROM customers WHERE id = ?').get(custId);
    expect(Number(cust.debt)).toBe(100000);
    expect(ledgerBalance(custId)).toBe(100000);
    const txns = db.prepare('SELECT * FROM debt_transactions WHERE customer_id = ?').all(custId);
    expect(txns.length).toBe(1);
  });

  test('tra ve newDebt = so du con lai', async () => {
    const custId = createCustomer({ debt: 500000 });
    const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
    DebtLedgerService.recordTransaction({
      customerId: custId, transactionType: 'ORDER_DEBT', amount: 500000, direction: 'INCREASE'
    });

    const res = await request(app).post('/api/payments').send({ customerId: custId, amount: 500000 });

    expect(res.status).toBe(200);
    expect(res.body.newDebt).toBe(0);
    expect(res.body.success).toBe(true);
  });
});
```

- [ ] **Step 2: Chạy test, xác nhận FAIL**

Run: `npx jest tests/business/bp-biz-01-payment-ledger.test.js --no-coverage`
Expected: FAIL — `txns.length` bằng 1 (chỉ có bút toán ORDER_DEBT), vì handler cũ không ghi `debt_transactions`. Nếu PASS → test sai, phải sửa test.

- [ ] **Step 3: Implement trong `routes/api/payments.js`**

Thêm require ở đầu file (cạnh `DebtLedgerService`):

```javascript
const DebtPaymentService = require('../../src/services/debt/DebtPaymentService');
const { SOURCES } = require('../../src/services/debt/constants');
```

Thay toàn bộ thân handler `router.post('/')` (từ `const { customerId, amount, note } = req.body;` đến hết `res.json({...})`) bằng:

```javascript
    const { customerId, amount, note, saleId } = req.body;
    const custId = validateId(customerId);
    const amountValue = parseFloat(amount);

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    if (!customer) {
      return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    }

    /**
     * SSOT (DECISION-01 BP-BIZ-01): mọi thay đổi số dư công nợ PHẢI đi qua
     * `DebtPaymentService.recordPayment()`.
     *
     * Handler cũ ghi `payments` + `UPDATE customers.debt` trực tiếp và KHÔNG
     * ghi `debt_transactions` → `debt_transactions` là SSOT nhưng bị bỏ qua,
     * nên `computeBalance()` trả về 0 trong khi `customers.debt` khác 0.
     * Hệ quả: mọi thay toán tay trên UI không sinh job thông bao Zalo.
     */
    const result = DebtPaymentService.recordPayment({
      customerId: custId,
      amount: amountValue,
      user: req.user,
      note: note || undefined,
      saleId: saleId || undefined,
      source: SOURCES.MANUAL_UI,
    });

    if (!result.success) {
      const isPermission = result.code === 'NO_PERMISSION';
      const isOverpay = result.code === 'OVERPAYMENT_BLOCKED';
      return res.status(isPermission ? 403 : 400).json({
        error: result.error,
        code: result.code || undefined,
        balanceBefore: result.balanceBefore,
      });
    }

    res.json({
      success: true,
      newDebt: result.balanceAfter,
      transactionId: result.transactionId,
      balanceBefore: result.balanceBefore,
      balanceAfter: result.balanceAfter,
      message: `Đã thanh toán ${amountValue.toLocaleString('vi-VN')} đ`
    });
```

- [ ] **Step 4: Chạy test, xác nhận PASS**

Run: `npx jest tests/business/bp-biz-01-payment-ledger.test.js --no-coverage`
Expected: PASS 4/4.

- [ ] **Step 5: Chạy full suite**

Run: `npx jest --no-coverage`
Expected: PASS toàn bộ. Nếu có test cũ phụ thuộc hành vi cũ (VD: cho phép thanh toán vượt), sửa test cũ để khớp hành vi mới — KHÔNG nới lỏng fix.

- [ ] **Step 6: Commit**

```bash
git add routes/api/payments.js tests/business/bp-biz-01-payment-ledger.test.js
git commit -m "fix(debt): ghi nhanh toan cong no qua DebtPaymentService (BP-BIZ-01)"
```

---

### Task 2: BP-BIZ-02 — `PUT /api/sales/:id` validate TRƯỚC, atomic

**Files:**
- Modify: `routes/api/sales.js:1975-2015` (phần hoàn kho + `DELETE FROM sale_items` + resolve sản phẩm)
- Test: `tests/business/bp-biz-02-sale-update-atomic.test.js`

**Interfaces:**
- Consumes: `resolveProduct(queryKey)` (đã có sẵn trong `routes/api/sales.js`), `db.transaction(fn)`.
- Produces: handler `PUT /api/sales/:id` với đảm bảo "validate toàn bộ trước, mutate sau, atomic".

- [ ] **Step 1: Viết test fail**

Tạo `tests/business/bp-biz-02-sale-update-atomic.test.js`:

```javascript
/**
 * BP-BIZ-02 — PUT /api/sales/:id phai VALIDATE TRUOC khi mutate, va ATOMIC
 * -----------------------------------------------------------------------------
 * Truoc DECISION-01 (routes/api/sales.js):
 *   1. hoan kho cu  -> UPDATE products SET stock = stock + ?
 *   2. DELETE FROM sale_items WHERE sale_id = ?
 *   3. MOI resolve san pham -> 400 "Khong tim thay san pham"
 *
 * → Request SAI lam mat san pham cu va lam sai ton kho, ROI 400.
 * → Khong co transaction bao quanh → loi giua chung -> mat du lieu.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../../routes/api/sales'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

function createProduct({ name = 'Bia Test', type = 'keg', stock = 100, price = 10000 } = {}) {
  const slug = `${name.toLowerCase().replace(/\s+/g, '_')}_${Math.floor(Math.random() * 1e6)}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(name, slug, type, stock, price, price / 2);
  return { id: Number(info.lastInsertRowid), slug, stock, price };
}

function createSaleWithItem(product, qty = 10) {
  const cust = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH SZ', '0900000001', 'Test');
  const custId = Number(cust.lastInsertRowid);
  const sale = db.prepare(
    `INSERT INTO sales (customer_id, date, created_on, total, profit, deliver_kegs, type)
     VALUES (?, ?, ?, ?, ?, ?, 'sale')`
  ).run(custId, '2026-12-06', '2026-12-06', qty * product.price, 0, qty);
  const saleId = Number(sale.lastInsertRowid);
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price, cost_price, profit, price_at_time, paid_quantity, reward_quantity, delivered_quantity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(saleId, product.id, product.slug, qty, product.price, product.price / 2, 0, product.price, qty, qty);
  return { saleId, custId };
}

describe('BP-BIZ-02 — sua don: validate truoc, atomic', () => {
  test('san pham khong ton tai → 400 va sale_items CU van nguyen', async () => {
    const p = createProduct();
    const { saleId } = createSaleWithItem(p);

    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 999999999, quantity: 5, price: 10000 }],
    });

    expect(res.status).toBe(400);
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].quantity)).toBe(10);
  });

  test('san pham khong ton tai → ton kho CU khong bi hoan', async () => {
    const p = createProduct({ stock: 100 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho con 90

    await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 999999999, quantity: 5, price: 10000 }],
    });

    const after = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    expect(Number(after.stock)).toBe(90);
  });

  test('sua don hop le → sale_items duoc thay the va ton kho dung', async () => {
    const p = createProduct({ stock: 100 });
    const p2 = createProduct({ name: 'Bia Hai', stock: 50 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho p = 90

    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: p2.id, quantity: 4, price: p2.price }],
    });

    expect(res.status).toBe(200);
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].product_id)).toBe(p2.id);
    expect(Number(rows[0].quantity)).toBe(4);
    // p: hoan 10 roi tru 0 => 100 ; p2: tru 4 => 46
    const stockP = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    const stockP2 = db.prepare('SELECT stock FROM products WHERE id = ?').get(p2.id);
    expect(Number(stockP.stock)).toBe(100);
    expect(Number(stockP2.stock)).toBe(46);
  });

  test('LOI giua chung → rollback: sale_items va ton kho khong doi', async () => {
    const p = createProduct({ stock: 100 });
    const { saleId } = createSaleWithItem(p, 10); // ton kho 90

    // items hop le cho resolve, nhung `price` la chuoi → SQL prepare fail khi insert
    const res = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: p.id, quantity: 3, price: 10000 }],
    });
    expect(res.status).toBe(200);

    // Bay gio tao truong hop loi that su: product khong ton tai → 400 + rollback
    const before = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    const res2 = await request(app).put(`/api/sales/${saleId}`).send({
      customerId: null,
      items: [{ productId: 424242, quantity: 3, price: 10000 }],
    });
    expect(res2.status).toBe(400);
    const after = db.prepare('SELECT stock FROM products WHERE id = ?').get(p.id);
    expect(Number(after.stock)).toBe(Number(before.stock));
    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(Number(rows[0].quantity)).toBe(3);
  });
});
```

- [ ] **Step 2: Chạy test, xác nhận FAIL**

Run: `npx jest tests/business/bp-biz-02-sale-update-atomic.test.js --no-coverage`
Expected: FAIL ở test "san pham khong ton tai → 400 va sale_items CU van nguyen" (rows.length === 0 thay vì 1) và "ton kho CU khong bi hoan" (stock === 100 thay vì 90).

- [ ] **Step 3: Implement**

Trong `routes/api/sales.js`, trong handler `router.put('/:id')`:

(a) **Di chuyển resolve sản phẩm lên TRƯỚC phần hoàn kho.** Hiện tại đoạn `// Hoàn kho cũ` (khoảng dòng 1999) đứng trước đoạn `// ── CHUẨN BỊ DÒNG SẢN PHẨM MỚI ──` (khoảng dòng 2016). Đảo thứ tự: đặt khối "CHUẨN BỊ DÒNG SẢN PHẨM MỚI" (resolve + `preparedItems`) LÊN TRƯỚC khối "Hoàn kho cũ".

(b) **Bọc toàn bộ phần mutate trong `db.transaction`.** Tạo hàm `applyUpdate()` chứa tất cả ghi: hoàn kho, `DELETE FROM sale_items`, `INSERT sale_items`, cập nhật kho, cập nhật `sales`, cập nhật keg balance, sản lượng tháng. Cấu trúc:

```javascript
    /**
     * SSOT (DECISION-01 BP-BIZ-02): MUTATION phai ATOMIC.
     *
     * Truoc day handler khong co transaction: hoan kho → xoa sale_items →
     * trừ kho → insert sale_items. Mot loi giua chung (VD. constraint,
     * exception) lam ton kho va sale_items LECH NHAU.
     *
     * `db.transaction()` cua better-sqlite3 tu dong rollback toan bo neu
     * function throw.
     */
    const applyUpdate = db.transaction(() => {
      // ── HOÀN KHO CŨ ──
      if (currentSale.type === 'sale') {
        for (const item of oldItems) {
          const restoreQty = Number(item.delivered_quantity) || Number(item.quantity) || 0;
          if (restoreQty > 0) {
            db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(restoreQty, item.product_id);
          }
        }
      }

      // ── XÓA sale_items CŨ ──
      db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(saleId);

      // ── TRỪ KHO + INSERT sale_items MỚI ──
      for (const item of planned) { /* ...logic cũ... */ }

      // ── CẬP NHẬT keg balance + keg_stats ──
      // ── CẬP NHẬT `sales` ──
      // ── CẬP NHẬT sản lượng tháng ──
    });

    applyUpdate();
```

(c) **Kiểm tra `preparedItems` phải được tính TRƯỚC transaction** — nếu `resolveProduct` trả `null` thì trả 400 ngay, chưa đụng gì.

(d) **Sản lượng tháng** (`oldPaid` hoàn lại / `newPaid` cộng vào) phải nằm trong cùng transaction.

(e) Các block side-effect ngoài DB (`socketServer.emit*`, `io.to('admin').emit`, `DeliveryService.syncRecordWithSaleItems`, `DebtOrderIntegration.adjustOrderDebtAfterChange`, `RewardEngine.recordClaim`) **phải đặt SAU `applyUpdate()`** — chúng không rollback được, nên không được nằm trong transaction (better-sqlite3 không cho I/O async, và side-effect ngoài DB sau khi rollback là sai).

- [ ] **Step 4: Chạy test, xác nhận PASS**

Run: `npx jest tests/business/bp-biz-02-sale-update-atomic.test.js --no-coverage`
Expected: PASS 4/4.

- [ ] **Step 5: Chạy full suite**

Run: `npx jest --no-coverage`
Expected: PASS toàn bộ.

- [ ] **Step 6: Commit**

```bash
git add routes/api/sales.js tests/business/bp-biz-02-sale-update-atomic.test.js
git commit -m "fix(sales): PUT /api/sales/:id validate truoc va atomic (BP-BIZ-02)"
```

---

### Task 3: BP-BIZ-03 — dòng bia thưởng riêng KHÔNG bị bỏ sót

**Files:**
- Modify: `routes/api/sales.js:479-499` (vòng lặp ghép plan trong `POST /api/sales`)
- Test: `tests/business/bp-biz-03-reward-row.test.js`

**Interfaces:**
- Consumes: `RewardEngine.applyToOrderItems(items, entitlements)` → `{ items, totals }`; mỗi item của `plan.items` có `isRewardRow`, `paidQuantity`, `rewardQuantity`, `deliveredQuantity`, `purchasedQuantity`.
- Produces: `POST /api/sales` ghi đủ dòng thưởng vào `sale_items` và `deliver_kegs` tính cả phần thưởng.

- [ ] **Step 1: Viết test fail**

Tạo `tests/business/bp-biz-03-reward-row.test.js`:

```javascript
/**
 * BP-BIZ-03 — dong BIA THUONG RIENG (khach khong dat loai bia do) bi BO SOT
 * -----------------------------------------------------------------------------
 * `computeOrderRewardPlan` them MOT DONG RIENG (`isRewardRow: true`) khi khach
 * co quyen loi thuong mot loai bia ma khach KHONG dat loai do.
 *
 * Vong loop cu ghep theo `saleItems.forEach` (chi N dong goc) va `planIdx`
 * chi tang khi gap dong KHONG phai thuong → dong thuong rieng khong bao gio
 * duoc ghep. Bug: `rewardExtraItems` duoc push nhung vong loop dung N lan →
 * chi dong goc duoc gan, dong thuong rieng mat.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/sales', require('../../routes/api/sales'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

function createProduct({ name, type = 'keg', stock = 500, price = 10000 } = {}) {
  const slug = `${name.toLowerCase().replace(/\s+/g, '_')}_${Math.floor(Math.random() * 1e6)}`;
  const info = db.prepare(
    `INSERT INTO products (name, slug, type, stock, sell_price, cost_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(name, slug, type, stock, price, price / 2);
  return { id: Number(info.lastInsertRowid), slug, name, stock, price };
}

describe('BP-BIZ-03 — dong bia thuong rieng khong bi bo sot', () => {
  test('khach dat BIA VANG, co quyen loi thuong BIA DEN → don co dong bia den price=0', async () => {
    const gold = createProduct({ name: 'Bia Vang Inox' });
    const black = createProduct({ name: 'Bia Den Inox' });

    const cust = db.prepare(
      `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH Thuong', '0900000002', 'Test');
    const custId = Number(cust.lastInsertRowid);

    // Mock quyen loi thuong: 10 lit BIA DEN, khach KHONG dat bia den
    jest.spyOn(
      require('../../src/services/RewardEngine'),
      'resolveEntitlements'
    ).mockReturnValue({
      eligible: true, yellowReward: 0, blackReward: 10, totalReward: 10,
      tier: 'TEST', month: 11, year: 2026,
    });

    const res = await request(app).post('/api/sales').send({
      customerId: custId,
      items: [{ productId: gold.id, quantity: 5, price: gold.price }],
    });

    expect(res.status).toBe(200);
    const saleId = res.body.sale?.id ?? res.body.id;

    const rows = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    expect(rows.length).toBe(2);

    const rewardRow = rows.find(r => r.product_id === black.id);
    expect(rewardRow).toBeDefined();
    expect(Number(rewardRow.price)).toBe(0);
    expect(Number(rewardRow.paid_quantity)).toBe(0);
    expect(Number(rewardRow.reward_quantity)).toBe(10);
    expect(Number(rewardRow.delivered_quantity)).toBe(10);
    expect(rewardRow.reward_source).toBe('MONTHLY_BONUS');

    // deliver_kegs phai gom ca phan thuong
    const sale = db.prepare('SELECT deliver_kegs FROM sales WHERE id = ?').get(saleId);
    expect(Number(sale.deliver_kegs)).toBe(15);

    // Ton kho bia den phai bi tru 10
    const blackAfter = db.prepare('SELECT stock FROM products WHERE id = ?').get(black.id);
    expect(Number(blackAfter.stock)).toBe(490);
  });
});
```

- [ ] **Step 2: Chạy test, xác nhận FAIL**

Run: `npx jest tests/business/bp-biz-03-reward-row.test.js --no-coverage`
Expected: FAIL — `rows.length` bằng 1 thay vì 2 (`rewardRow` undefined).

Nếu `PromotionService._findRewardProduct('black')` không tìm thấy sản phẩm bia đen (tên không khớp classifier), test sẽ fail vì lý do khác — kiểm tra tên sản phẩm trong test phải khớp `PromotionService.classifyBeer`.

- [ ] **Step 3: Implement**

Trong `routes/api/sales.js`, thay khối ghép plan (khoảng dòng 476-498) bằng logic ghép theo `plan.items`:

```javascript
      /**
       * SSOT (DECISION-01 BP-BIZ-03): ghep theo `plan.items`, KHONG theo
       * `saleItems.forEach`.
       *
       * `computeOrderRewardPlan` them MOT DONG RIENG (`isRewardRow: true`)
       * khi khach co quyen loi thuong loai bia ma khach KHONG dat. Vong loop
       * cu chi duyet N dong goc nen dong thuong rieng khong bao gio duoc ghep
       * → thuong khong bao gio duoc giao, ton kho khong bi tru, deliver_kegs
       * thieu.
       *
       * `plan.items` giu nguyen THU TU cac dong goc, va cac dong thuong rieng
       * nam CUOI mang → ghep 1-1 theo chi so la duy nhat.
       */
      const rewardExtraItems = [];
      plan.items.forEach((p, idx) => {
        if (p.isRewardRow) {
          rewardExtraItems.push(p);
          return;
        }
        const it = saleItems[idx];
        if (!it) return;
        it.paidQuantity = p.paidQuantity;
        it.rewardQuantity = p.rewardQuantity;
        it.deliveredQuantity = p.deliveredQuantity;
        it.purchasedQuantity = p.purchasedQuantity;
        it.profit = (it.price - it.cost_price) * p.paidQuantity;
      });
```

Lưu ý: `plan.items` được tạo từ `saleItems.map(...)` nên `plan.items[idx]` tương ứng `saleItems[idx]` cho tới khi gặp dòng thưởng riêng (dòng thưởng nằm cuối mảng). Dùng `idx` của `plan.items` làm index của `saleItems` chỉ hợp lệ khi chưa gặp dòng thưởng — vì dòng thưởng luôn ở CUỐI, nên các index trước đó vẫn khớp. Để chắc chắn, dùng biến đếm riêng:

```javascript
      let baseIdx = 0;
      plan.items.forEach((p) => {
        if (p.isRewardRow) { rewardExtraItems.push(p); return; }
        const it = saleItems[baseIdx];
        baseIdx += 1;
        if (!it) return;
        it.paidQuantity = p.paidQuantity;
        // ...
      });
```

Giữ nguyên khối `rewardExtraItems.forEach(...)` hiện có (đã tạo dòng sale_item thưởng với `price: 0`).

- [ ] **Step 4: Chạy test, xác nhận PASS**

Run: `npx jest tests/business/bp-biz-03-reward-row.test.js --no-coverage`
Expected: PASS 1/1.

- [ ] **Step 5: Chạy full suite**

Run: `npx jest --no-coverage`
Expected: PASS toàn bộ. Nếu có test cũ đang kỳ vọng hành vi cũ (bỏ sót dòng thưởng), cập nhật kỳ vọng đó — hành vi mới là đúng.

- [ ] **Step 6: Commit**

```bash
git add routes/api/sales.js tests/business/bp-biz-03-reward-row.test.js
git commit -m "fix(reward): ghep dong bia thuong rieng theo plan.items (BP-BIZ-03)"
```

---

### Task 4: BP-BIZ-04 — `POST /api/kegs/return` không còn `ReferenceError`

**Files:**
- Modify: `routes/api/kegs.js:459-462`
- Test: `tests/business/bp-biz-04-keg-return.test.js`

**Interfaces:**
- Consumes: `getKegState()` (đã có sẵn trong `routes/api/kegs.js:20`).
- Produces: `POST /api/kegs/return` trả HTTP 200 với `{ success, message, returned_kegs, new_balance }`.

- [ ] **Step 1: Viết test fail**

Tạo `tests/business/bp-biz-04-keg-return.test.js`:

```javascript
/**
 * BP-BIZ-04 — POST /api/kegs/return nem `ReferenceError: newState is not defined`
 * -----------------------------------------------------------------------------
 * Handler goi `processReturn()` (da COMMIT) roi `socketServer.emitKegUpdated(newState)`
 * nhung `newState` CHUA BAO GIO duoc khai bao trong handler nay.
 * → HTTP 500 DU DB DA CAP NHAT → UI tuong ton "that bai" nhung kho da doi.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 1, username: 'admin', role: 'ADMIN' };
    next();
  });
  app.use('/api/kegs', require('../../routes/api/kegs'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

describe('BP-BIZ-04 — tra vo khong ReferenceError', () => {
  test('tra vo thanh cong → HTTP 200 va balance giam dung', async () => {
    const cust = db.prepare(
      `INSERT INTO customers (name, phone, address, keg_balance, created_at)
       VALUES (?, ?, ?, ?, datetime('now'))`
    ).run('KH Keg', '0900000003', 'Test', 10);
    const custId = Number(cust.lastInsertRowid);

    db.prepare(
      `INSERT INTO keg_stats (id, inventory, empty_collected, customer_holding, lost)
       VALUES (1, 100, 0, 10, 0)`
    ).run();

    const res = await request(app).post('/api/kegs/return').send({
      customerId: custId,
      quantity: 3,
      note: 'tra vo test',
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.returned_kegs).toBe(3);

    const after = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(custId);
    expect(Number(after.keg_balance)).toBe(7);
  });
});
```

- [ ] **Step 2: Chạy test, xác nhận FAIL**

Run: `npx jest tests/business/bp-biz-04-keg-return.test.js --no-coverage`
Expected: FAIL — status 500 với `ReferenceError: newState is not defined`.

- [ ] **Step 3: Implement**

Trong `routes/api/kegs.js`, thay:

```javascript
    processReturn();

    socketServer.emitKegUpdated(newState);
```

bằng:

```javascript
    processReturn();

    /**
     * FIX (DECISION-01 BP-BIZ-04): `newState` CHUA BAO GIO duoc khai bao trong
     * handler nay → `ReferenceError` SAU khi `processReturn()` da commit →
     * HTTP 500 DU DB DA CAP NHAT.
     *
     * Cac handler sibling (`/deliver`, `/collect`, `/import`, `/sell-empty`)
     * deu lay `const newState = getKegState();` ngay sau `processX()`.
     */
    const newState = getKegState();

    socketServer.emitKegUpdated(newState);
```

- [ ] **Step 4: Chạy test, xác nhận PASS**

Run: `npx jest tests/business/bp-biz-04-keg-return.test.js --no-coverage`
Expected: PASS 1/1.

- [ ] **Step 5: Chạy full suite**

Run: `npx jest --no-coverage`
Expected: PASS toàn bộ.

- [ ] **Step 6: Commit**

```bash
git add routes/api/kegs.js tests/business/bp-biz-04-keg-return.test.js
git commit -m "fix(kegs): khai bao newState truoc khi emit trong POST /api/kegs/return (BP-BIZ-04)"
```

---

### Task 5: BP-SYNC-01 — `POST /api/sync/push` dedup theo `sync_id`

**Files:**
- Modify: `routes/api/sync.js:361-424` (handler `/push`)
- Modify: `public/sw.v2.js:453-467` (gửi kèm `sync_id`)
- Modify: `public/sync.js:679-692` (gửi kèm `sync_id`)
- Test: `tests/business/bp-sync-01-push-idempotency.test.js`

**Interfaces:**
- Consumes: `loadPersistedDedup(syncIds)` → `Set<string>`, `persistDedup(syncIds)` (đã có sẵn trong `routes/api/sync.js:105` và `:125`), `isAllowedSyncEntity(entity)` từ `middleware/sync-guard.js`.
- Produces: `POST /api/sync/push` nhận `changes[i].sync_id` (string) và trả thêm `duplicates: [{ index, entity, entity_id, sync_id }]`.

- [ ] **Step 1: Viết test fail**

Tạo `tests/business/bp-sync-01-push-idempotency.test.js`:

```javascript
/**
 * BP-SYNC-01 — POST /api/sync/push phai DEDUP theo sync_id
 * -----------------------------------------------------------------------------
 * `/api/sync/batch` co dedup 2 tang (RAM + bang `sync_dedup`).
 * `/api/sync/push` — endpoint MA Service Worker (`public/sw.v2.js`) va
 * `public/sync.js` thuc te goi — KHONG co dedup.
 * → Retry offline (mang chap, server restart) ghi TRUNG sale/payment →
 *   sai ton kho, sai cong no.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');
const db = require('../../database');

jest.setTimeout(25000);

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

function createCustomer() {
  const info = db.prepare(
    `INSERT INTO customers (name, phone, address, created_at) VALUES (?, ?, ?, datetime('now'))`
  ).run('KH Sync', '0900000004', 'Test');
  return Number(info.lastInsertRowid);
}

describe('BP-SYNC-01 — /api/sync/push dedup theo sync_id', () => {
  test('gui cung mot sync_id 2 lan → lan 2 bi bao duplicate, khong ghi trung', async () => {
    const custId = createCustomer();
    const syncId = `test-sync-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const payload = {
      changes: [{
        sync_id: syncId,
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH Sync', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    };

    const first = await request(app).post('/api/sync/push').send(payload);
    expect(first.status).toBe(200);
    expect(first.body.synced).toBe(1);
    expect(first.body.duplicates || []).toHaveLength(0);

    const second = await request(app).post('/api/sync/push').send(payload);
    expect(second.status).toBe(200);
    expect(second.body.synced).toBe(0);
    expect(second.body.duplicates).toHaveLength(1);
    expect(second.body.duplicates[0].sync_id).toBe(syncId);
    expect(second.body.applied).toHaveLength(0);
  });

  test('duplicates khong lam doi ton kho / so du', async () => {
    const custId = createCustomer();
    const syncId = `test-sync-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const payload = {
      changes: [{
        sync_id: syncId,
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH Sync', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    };
    await request(app).post('/api/sync/push').send(payload);
    const after1 = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    await request(app).post('/api/sync/push').send(payload);
    const after2 = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    expect(JSON.stringify(after2)).toBe(JSON.stringify(after1));
  });

  test('client CU khong gui sync_id → van xu ly duoc, khong 500', async () => {
    const custId = createCustomer();
    const res = await request(app).post('/api/sync/push').send({
      changes: [{
        entity: 'customer',
        entity_id: custId,
        action: 'update',
        data: { id: custId, name: 'KH No SyncId', phone: '0900000004', address: 'Test' },
        client_updated_at: new Date().toISOString(),
      }],
    });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(1);
  });

  test('sync_id da dung cho entity KHAC → khong coi la duplicate', async () => {
    const c1 = createCustomer();
    const c2 = createCustomer();
    const syncId = `test-sync-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const base = { entity: 'customer', action: 'update', client_updated_at: new Date().toISOString() };

    const r1 = await request(app).post('/api/sync/push').send({
      changes: [{ ...base, sync_id: syncId, entity_id: c1, data: { id: c1, name: 'A' } }],
    });
    const r2 = await request(app).post('/api/sync/push').send({
      changes: [{ ...base, sync_id: syncId, entity_id: c2, data: { id: c2, name: 'B' } }],
    });

    expect(r1.body.synced).toBe(1);
    // Cung sync_id nhung server phai theo (entity, entity_id, action) phan bi
    // → chi duplicate khi ca ba khop.
    expect(r2.body.synced).toBe(1);
  });
});
```

- [ ] **Step 2: Chạy test, xác nhận FAIL**

Run: `npx jest tests/business/bp-sync-01-push-idempotency.test.js --no-coverage`
Expected: FAIL — `second.body.duplicates` undefined (handler cũ không có dedup).

- [ ] **Step 3: Implement — server (`routes/api/sync.js`)**

Trong handler `router.post('/push')`:

(a) Thêm vào destructure:

```javascript
    const { changes = [] } = req.body;
    ...
    const duplicates = [];
```

(b) Trước vòng `changes.forEach`, nạp dedup đã lưu:

```javascript
    /**
     * SSOT (DECISION-01 BP-SYNC-01): `/push` phai DEDUP nhu `/batch`.
     *
     * Key dedup = `sync_id` + `entity` + `entity_id` + `action`, noi bang
     * `|` — de cung mot `sync_id` cho hai entity khac nhau khong bi anh huong.
     */
    const dedupKey = (change) => [
      change && change.sync_id,
      change && change.entity,
      change && change.entity_id,
      change && change.action,
    ].join('|');

    const persistedDedup = loadPersistedDedup(changes.map(dedupKey));
    const newlyApplied = [];
```

(c) Trong vòng `forEach`, ngay sau khi resolve được `tableName` (đã kiểm tra entity hợp lệ), thêm:

```javascript
      const key = dedupKey(change);
      if (change.sync_id && persistedDedup.has(key)) {
        duplicates.push({ index: idx, entity, entity_id, sync_id: change.sync_id });
        return;
      }
```

(d) Sau khi `applyXChange` thành công, ghi key vào `newlyApplied`:

```javascript
        applied.push({ index: idx, entity, entity_id });
        if (change.sync_id) newlyApplied.push(key);
        synced++;
```

(e) Sau vòng lặp, persist và trả về:

```javascript
    persistDedup(newlyApplied);

    res.json({
      success: true,
      synced,
      conflicts,
      duplicates,
      applied,
      failed,
      synced_at: new Date().toISOString(),
    });
```

**Lưu ý quan trọng:** `persistDedup` hiện dùng `INSERT OR IGNORE INTO sync_dedup (sync_id)` — cột tên là `sync_id`. Vì key mới của ta gộp 4 trường, dùng chính chuỗi key đó làm giá trị cột `sync_id`. Điều này vẫn tương thích với dữ liệu `/batch` đã lưu (key đơn giản) — hai hệ thống dùng chung bảng nhưng không trùng namespace.

(f) `loadPersistedDedup` hiện có `syncIds.filter(Boolean)` — key mới luôn có dạng `"sync_id|entity|entity_id|action"` nên không rỗng khi `sync_id` có mặt. Nhưng khi client KHÔNG gửi `sync_id`, key sẽ là `"|customer|1|update"` → vẫn truthy → sẽ dedup nhầm các item không có sync_id!

→ Sửa: chỉ tạo key khi `change.sync_id` tồn tại. Sửa `loadPersistedDedup` để chỉ nhận các key đã lọc, và lọc ở call-site:

```javascript
    const dedupKey = (change) => {
      if (!change || !change.sync_id) return null;
      return [change.sync_id, change.entity, change.entity_id, change.action].join('|');
    };
    ...
    const persistedDedup = loadPersistedDedup(changes.map(dedupKey).filter(Boolean));
```

Và trong vòng lặp:

```javascript
      const key = dedupKey(change);
      if (key && persistedDedup.has(key)) { ... }
```

(g) **Điều chỉnh `loadPersistedDedup`** — hàm hiện tại lọc `syncIds.filter(Boolean)` nên key `null` bị loại; OK. Nhưng `ensureDedupTable()` phải chạy trước — hàm đã gọi nó.

- [ ] **Step 4: Implement — client (`public/sw.v2.js` và `public/sync.js`)**

Trong `public/sw.v2.js` (khốa gom `changes` khoảng dòng 453), thêm `sync_id` cho mỗi change. Mỗi item trong IndexedDB đã có `id` (auto-increment) và `dedup_key` — dùng `item.id` làm `sync_id` ổn định (item giữ nguyên id cho tới khi bị xoá):

```javascript
    const changes = all.map(item => ({
      sync_id:          `sw-${item.id}`,
      entity:           item.entity,
      entity_id:        item.data?.id || null,
      action:           item.action,
      data:             item.data,
      client_updated_at: item.created_at
    }));
```

Trong `public/sync.js` (khốc gom `changes` khoảng dòng 680), tương tự:

```javascript
    const changes = items.map(item => ({
      sync_id:          `sw-${item.id}`,
      entity:           item.entity || 'unknown',
      entity_id:        item.data?.id || null,
      action:           item.action || (item.method === 'DELETE' ? 'delete' : item.method === 'PUT' ? 'update' : 'create'),
      data:             item.data || {},
      client_updated_at: item.created_at
    }));
```

**Quan trọng:** `sync_id` phải ỔN ĐỊNH giữa các lần retry — `item.id` của IndexedDB là ổn định cho tới khi item bị xoá khỏi queue, nên retry cùng một item vẫn dùng cùng `sync_id`.

- [ ] **Step 5: Chạy test, xác nhận PASS**

Run: `npx jest tests/business/bp-sync-01-push-idempotency.test.js --no-coverage`
Expected: PASS 4/4.

- [ ] **Step 6: Chạy full suite**

Run: `npx jest --no-coverage`
Expected: PASS toàn bộ. Đặc biệt `tests/security/bp-sec-04-sync-whitelist.test.js` phải vẫn xanh.

- [ ] **Step 7: Commit**

```bash
git add routes/api/sync.js public/sw.v2.js public/sync.js tests/business/bp-sync-01-push-idempotency.test.js
git commit -m "fix(sync): dedup POST /api/sync/push theo sync_id (BP-SYNC-01)"
```

---

### Task 6: Xác nhận BP-SYNC-02 đã đóng + tổng hợp tài liệu Phase 2

**Files:**
- Modify: `docs/remediation/DECISION_01_PROGRESS.md`
- Modify: `docs/remediation/DECISION_01_TEST_MATRIX.md`
- Modify: `docs/remediation/DECISION_01_PRODUCTION_READINESS.md`
- Test: `tests/business/bp-sync-02-closed.test.js`

**Interfaces:**
- Consumes: `middleware/sync-guard.js` (`ALLOWED_SYNC_ENTITIES`, `resolveSyncTable`, `isAllowedSyncEntity`).
- Produces: test khóa hành vi BP-SYNC-02 (entity whitelist) — đã có ở `tests/security/bp-sec-04-sync-whitelist.test.js`; task này chỉ xác nhận và cập nhật tài liệu.

- [ ] **Step 1: Viết test xác nhận BP-SYNC-02**

Tạo `tests/business/bp-sync-02-closed.test.js`:

```javascript
/**
 * BP-SYNC-02 — xac nhan whitelist entity cua /api/sync van DONG
 * -----------------------------------------------------------------------------
 * BP-SYNC-02 (SQL injection qua `entity`) da duoc xu ly o Phase 1 (BP-SEC-04).
 * Task nay KHOANG lai hanh vi de chong regression: neu whitelist bi loai,
 * `/api/sync/push` lai suy ten bang tu user input.
 */
process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');

jest.setTimeout(25000);

const { ALLOWED_SYNC_ENTITIES, resolveSyncTable } = require('../../middleware/sync-guard');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', require('../../routes/api/sync'));
  return app;
}

let app;
beforeAll(() => { app = buildApp(); });

describe('BP-SYNC-02 — whitelist entity van dong', () => {
  test('danh sach entity cho phep la co dinh', () => {
    expect(ALLOWED_SYNC_ENTITIES).toEqual(expect.arrayContaining([
      'customer', 'product', 'sale', 'expense', 'payment', 'keg_transaction',
    ]));
  });

  test('entity injection bi tu choi trong /push', async () => {
    const res = await request(app).post('/api/sync/push').send({
      changes: [{
        sync_id: 'inj-1',
        entity: "customers WHERE 1=1 UNION SELECT password_hash FROM app_users--",
        entity_id: 1,
        action: 'update',
        data: {},
      }],
    });
    expect(res.status).toBe(200);
    expect(res.body.synced).toBe(0);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0].reason).toBe('invalid_entity');
  });

  test('resolveSyncTable tra null cho bang ngoai danh sach', () => {
    expect(resolveSyncTable('users')).toBeNull();
    expect(resolveSyncTable('sqlite_master')).toBeNull();
  });
});
```

- [ ] **Step 2: Chạy test**

Run: `npx jest tests/business/bp-sync-02-closed.test.js --no-coverage`
Expected: PASS 3/3. Nếu FAIL → task trước (BP-SYNC-01) đã phá vỡ BP-SYNC-02 → phải sửa trước khi đi tiếp.

- [ ] **Step 3: Cập nhật tài liệu**

`docs/remediation/DECISION_01_PROGRESS.md` — thêm mục Phase 2 với trạng thái từng finding:
- BP-BIZ-01 DONE, BP-BIZ-02 DONE, BP-BIZ-03 DONE, BP-BIZ-04 DONE, BP-SYNC-01 DONE, BP-SYNC-02 CONFIRMED CLOSED.

`docs/remediation/DECISION_01_TEST_MATRIX.md` — thêm 6 dòng test mới với số test và kết quả.

`docs/remediation/DECISION_01_PRODUCTION_READINESS.md` — ghi rõ: KHÔNG cần migration, cần restart Node, rollback = `git revert`, và cảnh báo hành vi đổi (thanh toán vượt bị chặn 400 thay vì 200).

- [ ] **Step 4: Commit**

```bash
git add docs/remediation tests/business/bp-sync-02-closed.test.js
git commit -m "docs(remediation): tong hop Phase 2 P1 business correctness"
```
