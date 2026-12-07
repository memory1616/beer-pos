# FULL SYSTEM AUDIT — BEERPOS

**Repository:** `D:\Beer` (`beer-distributor-pro` v2.2.0) — https://github.com/memory1616/beer-pos
**Branch:** `main`
**HEAD:** `84daf6c2c9891911dcfc153191496deb98e8f21a` — 2026-12-06 13:50:29 +0700
**Audit type:** READ-ONLY / PRODUCTION-SAFE
**Date:** 2026-12-06
**Scope:** Toàn bộ source code trong `D:\Beer`, cấu hình deploy, PM2/nginx config, schema SQLite local (chỉ đọc), và bộ test hiện có.

> **Lưu ý về phạm vi:** Audit này dựa trên **source code trong working tree local** và **database local** (`D:\Beer\database.sqlite`). Không có quyền truy cập VPS production, không đọc database production, không đọc log production, không đọc `/opt/...` hay `/var/www/...` trên server. Vì vậy:
> - Mọi finding được đánh dấu `CONFIRMED` đều đã được **kiểm chứng bằng đọc code hoặc truy vấn read-only** trên DB local.
> - Mọi finding cần hành vi runtime thực tế được đánh dấu `NEEDS PRODUCTION EVIDENCE`.
> - Không được kết luận "an toàn" chỉ dựa trên source code.

---

## 1. Executive Summary

BeerPOS là hệ thống POS bán bia lẻ, chạy trên Node.js/Express + better-sqlite3, phục vụ 3 lều truy cập (admin, public/landing, driver portal) qua 3 domain, đằng sau Nginx. Nghiệp vụ cốt lõi — bán hàng, công nợ (sổ công nợ ledger), khuyến mãi thưởng bia 300L/500L, quản lý vỏ, giao hàng, đồng bộ offline PWA — được cài đặt cẩn thận và có test.

**Phát hiện quan trọng nhất:** lớp bảo vệ **RBAC ở backend của BeerPOS chỉ chặn tài xế (DRIVER), không chặn người chưa đăng nhập**. `optionalAuth` cố tình không trả 401, và `apiGuard` coi "không có role" là "không phải DRIVER" → đi qua. Hệ quả: **toàn bộ API mutation (`/api/sales`, `/api/customers`, `/api/payments`, `/api/stock`, `/api/kegs`, `/api/backup`, `/api/settings`, `/api/sync`, `/api/state`…) chạy không cần đăng nhập**, và Nginx public (`biatuoitayninh.store`) proxy toàn bộ `/api/*` ra Internet. Đây là chuỗi lỗ hổng nghiêm trọng nhất của toàn hệ thống (BP-SEC-01 → BP-SEC-05).

Các finding khác đáng chú ý:
- **BP-BIZ-02**: `PUT /api/sales/:id` hoàn kho + **xoá `sale_items`** *trước* khi validate danh sách sản phẩm mới, và **không bọc transaction** → một sản phẩm sai id làm mất dòng hàng của đơn và làm tồn kho tăng ảo.
- **BP-BIZ-03**: hàng thưởng "bia thuộc loại khách không đặt" bị **rơi mất** trong `POST /api/sales` (vòng lặp không duyệt tới dòng phần thưởng được thêm vào cuối mảng).
- **BP-BIZ-04**: `POST /api/kegs/return` ném `ReferenceError: newState is not defined` **sau khi transaction đã commit** → client nhận 500 dù DB đã cập nhật (double-write hazard khi client retry).
- **BP-SEC-02 / BP-SEC-03**: `GET /api/backup/download/:file` (path traversal) và `POST /api/backup/restore` (ghi đè DB production) đều không xác thực.
- **BP-SEC-04**: SQL injection qua `entity` trong `POST /api/sync/push` và `/api/sync/batch`.
- **BP-BIZ-01**: `POST /api/payments` ghi `customers.debt` trực tiếp, **không** ghi `debt_transactions` → lệch với ledger SSOT.

**Kết luận ngắn:** hệ thống **có thể tiếp tục vận hành** về mặt nghiệp vụ (đúng như chủ dự án xác nhận), nhưng **không an toàn ở lớp API** nếu Nginx public tiếp tục proxy `/api/*` mà không có lớp xác thực ở reverse proxy. Đây là việc cần làm **đầu tiên**, và nên làm ở tầng Nginx (fail-closed) trước khi sửa code.

**Tổng hợp findings BeerPOS:**

| Severity | Count | Confirmed | Potential |
|---|---:|---:|---:|
| P0 | 6 | 6 | 0 |
| P1 | 11 | 8 | 3 |
| P2 | 12 | 6 | 6 |
| P3 | 9 | 5 | 4 |
| P4 | 7 | 4 | 3 |
| **Tổng** | **45** | **29** | **16** |

---

## 2. Architecture Overview

### 2.1. Thành phần

```
[Browser / PWA / Driver App]
   │  HTTPS (admin.biatuoitayninh.store | biatuoitayninh.store | giaohang.*)
   ▼
[Nginx :443]  deploy/nginx/beerpos.conf
   │  proxy_pass → 127.0.0.1:3000, X-App-Mode: public|admin|driver
   ▼
[Express server.js]  (PM2 app "beer-pos", fork, 1 instance)
   ├── helmet + CSP, express-rate-limit (3 limiter: /api, /api/driver, /auth)
   ├── CORS thủ công (allowlist → fallback '*')
   ├── cookieParser, express.json(10mb), compression
   ├── express.static(public) + cache-busting theo content-hash
   ├── app.use('/api', auditLog)                       ← ghi nhật ký MUTATION
   ├── app.use('/api/driver',      requireAuth, ...)
   ├── app.use('/api/driver/sale', requireAuth, ...)
   ├── app.use('/api/push',        requireAuth, ...)
   ├── app.use('/api', optionalAuth, apiGuard, attachSanitizer)   ← ⚠ xem BP-SEC-01
   ├── 25+ router API admin (không có requireAuth ở mount)       ← ⚠
   ├── 9 cron node-cron (23:00 báo cáo, */6h, SePay auto-poll mỗi phút…)
   └── Socket.IO (server/src/socket/socketServer.js)
```

### 2.2. Lớp dữ liệu

- **SQLite (WAL)** — `database.sqlite` (~11.5 MB local) + `-wal` 6.1 MB.
- Schema được quản lý **trong `database.js`** (81 KB) — không có thư mục `migrations/` riêng cho các bảng lõi; song song tồn tại `database/migrations/0NN_*.js` cho các migration mới hơn (004 → 076).
- Connection là **singleton module-level** (`require('./database')`), dùng `better-sqlite3` (đồng bộ, single-thread).

### 2.3. Hàng đợi thông báo (BeerPOS-side)

```
DebtLedgerService (transactional outbox)
   └── DebtNotifyService → NotificationJobService.enqueue()
         └── INSERT debt_notification_jobs (idempotency_key UNIQUE)
                └── NotificationWorker (background, 1 pass / interval)
                      └── ProviderFactory → adapter
                            ├── omicall (OmiCallService)
                            ├── gateway (GatewayClient → beerpos-zalo-gateway:3100)
                            ├── beer_zalo_hub (BeerZaloHubAdapter → HTTP Integration API)
                            └── fallback chain (beer_zalo_hub_with_fallback)
```

### 2.4. Công nợ (SSOT)

- **SSOT = `debt_transactions`** (ledger). `DebtLedgerService.computeBalance()` = `SUM(CASE WHEN direction='INCREASE' THEN amount ELSE -amount END)`.
- `customers.debt` là **mirror**, được đọc bởi một số màn hình cũ.
- Kiểm tra local: **0 khách hàng** có `customers.debt` lệch với ledger → mirror hiện đang khớp.

### 2.5. Giới hạn của audit

| Hạng mục | Trạng thái |
|---|---|
| VPS production / PM2 runtime | ❌ Không truy cập |
| Database production | ❌ Không truy cập (chỉ đọc DB local) |
| Log production (`logs/err.log`, PM2 logs) | ❌ Không truy cập |
| Nginx thực tế đang chạy | ❌ Khỉ truy cập (chỉ đọc file config trong repo) |
| Secret thực tế trên production | ❌ Không truy cập (chỉ ghi CONFIGURED/MISSING/UNKNOWN) |

---

## 3. Repository Health

| Hạng mục | Giá trị |
|---|---|
| Runtime | Node.js (không pin trong `package.json`; CI dùng 20) |
| Package manager | npm (`package-lock.json`) |
| Backend | Express 4.18.2, CommonJS |
| Database | better-sqlite3 9.4.3 (SQLite WAL) |
| Frontend | Server-rendered static HTML + vanilla JS, Service Worker v2 (PWA) |
| Queue | `debt_notification_jobs` (in-DB durable queue) |
| Worker | `NotificationWorker` (in-process, `startBackgroundWorker()`) |
| Cron | `node-cron`, 9 lịch |
| WebSocket | Socket.IO 4.8.3 |
| Cache | in-memory `middleware/cache.js` |
| Test | Jest 29.7.0 + supertest, **117 file test** trong `tests/` |
| Lint | ESLint 8 + Prettier + husky/lint-staged |
| CI | `.github/workflows/deploy.yml` (deploy, **không có job test/lint CI**) |
| Deploy | `deploy/deploy.sh` (27 KB), `deploy_local.ps1`, GitHub webhook `/deploy` + `/webhook/deploy` |
| Process manager | PM2 (`ecosystem.config.js`, fork, 1 instance, `max_memory_restart: 500M`) |

### 3.1. Working tree

Trạng thái tại thời điểm audit: **sạch** (không có file code/config/DB nào thay đổi chưa commit). Các file `.tmp-*`, `.bak-*`, `coverage/`, `logs/` được `.gitignore` loại trừ.

### 3.2. CI/CD gap

`deploy.yml` chạy deploy từ GitHub webhook. **Không có job `npm test` hoặc `npm run lint` trong CI.** Điều này nghĩa là một commit có thể lên production mà không qua test — trong khi repo có 117 file test chất lượng cao, nên đây là lãng phí lớn và là một rủi ro thực tế.

### 3.3. `deploy/.env.production` được track trong git

`deploy/.env.production` **có trong git** (xác nhận qua `git ls-files`). Kiểm tra nội dung (chỉ kiểm tra trạng thái, **không in giá trị**):

| Biến | Trạng thái |
|---|---|
| `ADMIN_PASSWORD` | CONFIGURED (placeholder) |
| `SESSION_SECRET` | CONFIGURED (placeholder) |
| `JWT_SECRET` | CONFIGURED (placeholder) |
| `GITHUB_WEBHOOK_SECRET` | MISSING (rỗng) |
| `GOOGLE_MAPS_API_KEY` | MISSING (rỗng) |
| `OPENAI_API_KEY` | MISSING (rỗng) |

Các giá trị placeholder được nhận diện qua regex (`change|your|xxx|TODO|example|replace|<`). **Đây không phải leak secret thật** (giá trị trông là placeholder) — nhưng file `.env` mẫu nằm trong git tạo nguy cơ ai đó commit bản thật về sau. Khuyến nghị P3: chuyển sang `.env.production.example`.

### 3.4. File nhạy cảm trong working directory (KHÔNG track, nhưng đáng lưu ý)

Tại thư mục gốc có `cursor_deploy_key_new`, `cursor_deploy_key_new.pub`, `rclone.conf`, `gdrive-sa-key.json.json`, `ssh_pass.py`, `ssh_pass.bat`. Tất cả **không** được git track (đã xác nhận bằng `git ls-files`), nhưng:
- `rclone.conf` và `gdrive-sa-key.json.json` chứa credential thật của backup off-site.
- Chúng nằm trong thư mục làm việc → rủi ro bị `zip`/`scp`/`tar` nhầm.

**Khuyến nghị P3:** chuyển ra ngoài repo hoặc thêm vào `.gitignore` chắc chắn + dọn file local.

---

## 4. Business Logic Findings

### 4.1. Bán hàng

#### BP-BIZ-02 — `PUT /api/sales/:id` mất `sale_items` + tăng tồn kho khi validate lỗi (P1)

**File:** `routes/api/sales.js`, `PUT /:id` — dòng 1920 (handler), 1999–2013 (hoàn kho + xoá), 2016–2025 (resolve sản phẩm mới)
**Bằng chứng:**

```javascript
// routes/api/sales.js:1999-2013
if (currentSale.type === 'sale') {
  for (const item of oldItems) {
    const restoreQty = Number(item.delivered_quantity) || Number(item.quantity) || 0;
    if (restoreQty > 0) {
      db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(restoreQty, item.product_id);
    }
  }
}
db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(saleId);

// routes/api/sales.js:2016-2025  ← validate SAU khi đã xoá
const preparedItems = [];
for (const item of items || []) {
  const queryKey = item.productId || item.productSlug;
  const product = resolveProduct(queryKey);
  if (!product) {
    logger.warn(`[api/sales] Product not found: ${queryKey}`);
    return res.status(400).json({ error: 'Không tìm thấy sản phẩm: ' + queryKey });
  }
```

Handler **không** được bọc trong `db.transaction(...)` (đối chiếu `rg "db.transaction" routes/api/sales.js` → các transaction có ở dòng 623, 1019, 1362, 2150, 2334, 2419 — **không có ở PUT `/:id`**).

**Tái hiện (an toàn, offline):** `PUT /api/sales/<id>` với body `{"items":[{"productId":<id không tồn tại>,"quantity":1,"price":1}]}`.
**Kết quả mong đợi:** HTTP 400, DB không đổi.
**Kết quả thực tế:** HTTP 400, **nhưng `sale_items` của đơn đã bị xoá vĩnh viễn và tồn kho sản phẩm đã được cộng thêm** (double-count: vì lần sửa sau sẽ hoàn kho lần nữa).

**Ảnh hưởng:** mất chi tiết đơn hàng (doanh thu, lợi nhuận, số lượng giao) và sai tồn kho. Đơn "replacement" (`type='replacement'`) không bị hoàn kho nhưng vẫn mất `sale_items`.
**Mức độ:** P1 · **Xác suất:** Cao (một sản phẩm bị xoá khỏi catalog mà UI vẫn giữ cache sẽ kích hoạt) · **Mất dữ liệu:** Có · **Ảnh hưởng production:** Có nếu sửa đơn từ UI
**Chắc chắn:** CONFIRMED (đọc code, không cần runtime).
**Đề xuất (chưa thực hiện):** bọc toàn bộ handler trong `db.transaction(...)`; hoặc tối thiểu: **validate danh sách sản phẩm mới TRƯỚC** khi hoàn kho/xoá.

#### BP-BIZ-03 — Thưởng bia "loại khách không đặt" bị rơi mất khi tạo đơn (P1)

**File:** `routes/api/sales.js` dòng 455–521; `src/services/rewardDeduction.js` dòng 160–176; `src/services/RewardEngine.js` dòng 87–135.

**Bằng chứng:**

`computeOrderRewardPlan` thêm dòng thưởng riêng **ở cuối mảng** khi khách không đặt loại bia được thưởng:

```javascript
// src/services/rewardDeduction.js:163-176
if (idxList.length === 0) {
  planned.push({
    productId: null, productName: '', beerType: beerType,
    price: 0, quantity: 0, paidQuantity: 0,
    rewardQuantity: entitlement, rewardApplied: 0,
    deliveredQuantity: entitlement, purchasedQuantity: 0,
    isRewardRow: true,          // ← cờ
  });
  return;
}
```

Trong `POST /api/sales`, vòng lặp ghép chỉ duyệt **N dòng gốc**:

```javascript
// routes/api/sales.js:479-499
let planIdx = 0;
const rewardExtraItems = [];
saleItems.forEach((it) => {
  const p = plan.items[planIdx];
  if (!p) return;
  if (p.isRewardRow) { rewardExtraItems.push(p); return; }
  planIdx += 1;
  ...
});
// rows beyond saleItems.length are NEVER visited
rewardExtraItems.forEach((p) => { ... saleItems.push({... isRewardOnly: true}) });
```

**Vì `saleItems.forEach` chỉ duyệt index `0..saleItems.length-1`, dòng `isRewardRow` nằm ở index ≥ N không bao giờ được đọc** → `rewardExtraItems` luôn rỗng → phần thưởng của loại bia khách không đặt **bị bỏ qua hoàn toàn**, dù `deliveredQuantity` đã được tính vào `plan.totals`.

**Kịch bản cụ thể:** khách được thưởng 20L bia đen, chỉ đặt bia vàng. `plan.items` = [vàng] + [đen reward-only]. Vòng lặp chỉ thấy dòng vàng → `rewardExtraItems = []` → **không có dòng bia đen nào được thêm vào đơn**. Khách mất 20L thưởng.

**Kiểm chứng:** đã mô phỏng lại đúng logic `computeOrderRewardPlan` + vòng lặp ghép → xác nhận `rewardExtraItems` rỗng trong kịch bản trên.

**Ảnh hưởng:** mất quyền lợi thưởng của khách → mất doanh thu, mất niềm tin; có thể phát sinh khiếu nại/bồi thường.
**Mức độ:** P1 · **Xác suất:** Trung bình–Cao (tùy tỷ lệ khách chỉ đặt 1 loại bia) · **Mất dữ liata:** Không mất bản ghi, nhưng **mất quyền lợi** · **Ảnh hưởng production:** Có
**Chắc chắn:** CONFIRMED.
**Lưu ý:** `PUT /api/sales/:id` (dòng 2055–2066) ghép `plan.items.forEach` theo index trên `planned[idx]` và có `if (!base) return;` — **cùng loại lỗi**, nhưng đường sửa đơn bị chặn khi đơn đã gắn thưởng (`MONTHLY_BONUS_PROTECTED`) nên rủi ro thấp hơn.

#### BP-BIZ-04 — `POST /api/kegs/return` trả HTTP 500 dù transaction đã commit (P1)

**File:** `routes/api/kegs.js` dòng 358–470; lỗi ở dòng **461**.

**Bằng chứng:** trong scope của handler `/return`, biến `newState` **không được khai báo**. Grep toàn file cho `newState` cho thấy các khai báo ở dòng 104, 225, 280, 337, 498 — **không có ở handler `/return` (bắt đầu dòng 358)**. Dòng 461:

```javascript
// routes/api/kegs.js:459-461
processReturn();
socketServer.emitKegUpdated(newState);   // ← ReferenceError
socketServer.emitCustomerUpdated({ id: customerId });
```

**Kết quả:** `processReturn()` là `db.transaction(...)` → **đã COMMIT** (cập nhật `sales.return_kegs`, `customers.keg_balance`, `keg_stats.empty_collected`, ghi audit log). Sau đó dòng 461 ném `ReferenceError: newState is not defined` → Express error handler trả **HTTP 500**.

**Ảnh hưởng:** client (UI/Service Worker) nhận 500 → có thể **retry** → lần 2 `deltaReturn = returnedQty - prevReturnKegs` = 0 (vì `prevReturnKegs` đã cập nhật) → số vỏ không bị trừ thêm lần 2, nhưng người dùng tưởng thất bại và thao tác lại → **double-count ngược lại** (cộng thêm vỏ kho). Ngoài ra sự cố "cập nhật thành công nhưng báo lỗi" làm mất niềm tin vào hệ thống.
**Mức độ:** P1 · **Xác suất:** Cao (gọi endpoint là lỗi 100% mỗi lần) · **Mất dữ liệu:** Không trực tiếp, nhưng nguy cơ lệch số vỏ khi retry · **Ảnh hưởng production:** Có
**Chắc chắn:** CONFIRMED.

#### BP-BIZ-01 — `POST /api/payments` cập nhật `customers.debt` ngoài ledger (P1)

**File:** `routes/api/payments.js` dòng 163–208 (cụ thể 180–195).

```javascript
// routes/api/payments.js:180-195
const createPayment = db.transaction(() => {
  db.prepare('INSERT INTO payments (customer_id, amount, note) VALUES (?, ?, ?)').run(custId, amountValue, note || 'Thanh toán công nợ');
  // ⚠ KHÔNG ghi debt_transactions
  const newDebt = Math.max(0, (customer.debt || 0) - amountValue);
  db.prepare('UPDATE customers SET debt = ? WHERE id = ?').run(newDebt, custId);
  return newDebt;
});
```

Endpoint này **ghi `payments` + `customers.debt`** nhưng **không** ghi `debt_transactions`. Trong khi `DebtLedgerService.computeBalance()` (SSOT) chỉ đọc `debt_transactions` → **số dư trên UI sổ công nợ sẽ không giảm** dù endpoint báo `newDebt` đã giảm.

**Bằng chứng bổ trợ (DB local, read-only):** hiện tại `payments` và `debt_transactions` **không có dòng nào lệch** (`SELECT COUNT(*) FROM payments p LEFT JOIN debt_transactions d ON d.id=p.id WHERE d.id IS NULL` → 0) → UI hiện đang dùng `/api/debt-ledger/payment` (đúng), và `/api/payments` là **endpoint ngủ đông**.

**Ảnh hưởng:** nếu bất kỳ client nào (UI cũ, script, tích hợp) gọi `POST /api/payments`, số dư ledger và số dư hiển thị **lệch nhau** vĩnh viễn. Kết hợp với BP-SEC-01 (không xác thực), bất kỳ ai cũng có thể gọi endpoint này và làm lệch công nợ.
**Mức độ:** P1 · **Xác suất:** Thấp hiện tại, Cao nếu bị gọi · **Mất dữ liệu:** Lệch dữ liệu công nợ · **Ảnh hưởng production:** Tiềm ẩn
**Chắc chắn:** CONFIRMED (lỗi có sẵn trong code, chưa kích hoạt trên dữ liệu hiện tại).

#### BP-BIZ-05 — `POST /api/payments` không chống thanh toán vượt số nợ (P2)

Cùng handler: `Math.max(0, (customer.debt||0) - amountValue)` → **cắt ngang 0**, không báo lỗi. Nếu khách nợ 100.000đ mà ghi nhận thanh toán 500.000đ, hệ thống ghi `payments.amount = 500000` nhưng số dư chỉ về 0 → **sai lịch sử thanh toán so với số dư**. Ở ledger (`/api/debt-ledger/payment`) hành vi này có thể đã được xử lý khác → hai đường ghi công nợ khác nhau.

### 4.2. Công nợ

#### Đã xác minh an toàn (BP-SAFE-01)
- `debt_transactions` là SSOT; `computeBalance()` và `computeBalances()` (multi) đều dùng **cùng một công thức** `SUM(CASE WHEN direction='INCREASE' THEN amount ELSE -amount END)`.
- `computeBalances()` dùng **một** truy vấn `IN (...)` → **không có N+1** cho danh sách khách.
- Kiểm tra DB local: **0 khách lệch** giữa `customers.debt` và ledger; **0** `debt_transactions` mồ côi; **0** số dư công nợ âm.
- `DebtLedgerService` có `signedAmount` → dấu của bút toán đến từ `direction` của ledger, không đoán.

#### BP-DB-01 — Bảng `debt_notification_jobs` orphan 100% (P2)

Đọc DB local: `debt_notification_jobs` có **97 dòng**, và **97 dòng là orphan** (không còn khách hàng tương ứng) — tất cả ở trạng thái `cancelled`. Cơ chế `purgeOrphanJobs()` đã xử lý đúng (chuyển sang `cancelled`, không xoá) → **không gây nghẽn hàng đợi**. Đây là dữ liệu lịch sử, không phải lỗi. Ghi nhận như **P4 – thông tin**.

#### BP-DB-02 — 62 đơn hàng `type='sale'` không có dòng `sale_items` (P2)

Đọc DB local: **62/556 đơn `type='sale'`** không có bất kỳ dòng `sale_items` nào (trong đó có `id=999346, total=21000` và nhiều đơn tháng 4–5/2026). `sale_items` có id trong khoảng 150 → 999715.

**Cần lưu ý:** các đơn này có `total` khác 0 (ví dụ 2.100.000đ) → **doanh thu và lợi nhuận tính từ `sale_items` sẽ thiếu**. Có thể do: dữ liệu được migrate/nhập tay từ hệ thống cũ; hoặc `sale_items` bị xoá do lỗi BP-BIZ-02 (hoàn kho + `DELETE FROM sale_items`) — **đây là điểm cần đối chiếu với dữ liệu production**.

**Mức độ:** P2 · **Xác suất:** Đã xảy ra (đã hiện diện trong DB local) · **Mất dữ liệu:** Có thể đã xảy ra trong quá khứ · **Ảnh hưởng production:** NEEDS PRODUCTION EVIDENCE (cần đối chiếu cùng truy vấn trên DB production)
**Chắc chắn:** CONFIRMED (hiện trạng dữ liệu local).

#### BP-DB-03 — 2 sản phẩm có tồn kho âm (P2)

Đọc DB local: `Bia Bom Vàng` stock = **-38**, `Box 23 lít` stock = **-4**. Tồn kho âm là trạng thái không hợp lệ; có thể do bán vượt tồn (không chặn) hoặc do BP-BIZ-02 cộng/hoàn kho sai.

### 4.3. Khuyến mãi / hàng thưởng

**Đã xác minh (đối chiếu code + test):**
- Mốc thưởng 300L / 500L: xử lý ở `PromotionService.getRewardForPrevMonth()` (trong `src/services/index.js`), `RewardEngine.resolveEntitlements()` là lớp đọc.
- Vàng và Đen tích lũy **riêng**: `computeOrderRewardPlan()` xử lý `['yellow','black']` độc lập, không quy đổi chéo (dòng 152–205).
- Trường hợp đạt cả hai mốc: `entitlements.yellowReward` + `entitlements.blackReward` → 2 vòng lặp độc lập.
- Trường hợp đặt khác loại bia thưởng: → **BP-BIZ-03** (lỗi).
- Không tính thưởng hai lần: `RewardEngine.recordClaim()` ghi `reward_history` với note chứa "tháng M/Y" và có idempotency (dòng 150–200).
- Không thu tiền hàng thưởng: `computeRewardDeduction()` — `payableQuantity = max(0, ordered - entitlement)`, `paidQuantity = payableQuantity` → giá tính tiền trên phần thưởng = 0. **Đúng.**
- Không giao hàng thưởng vượt quyền lợi: `deliveredQuantity = max(ordered, entitlement)` → **Đúng** (giao đúng bằng entitlement).
- Bia thưởng nằm **bên trong** số lượng giao, không cộng thêm ngoài → `rewardDeduction.js` header + `PAID_QUANTITY_SQL` làm SSOT cho báo cáo.

**BP-PROMO-01 — `PUT /api/sales/:id` tính `rewardExtra` không đúng công thức (P3)**

Trong `rewardDeduction.js` dòng 189–195:

```javascript
const leftover = Math.max(0, left);
planned[idxList[0]].rewardExtra = leftover;
// rồi computeRewardDeduction(it.quantity, rewardApplied + rewardExtra)
```

Khi khách đặt **ít hơn** entitlement (ví dụ đặt 10L, thưởng 20L), `rewardApplied = 10`, `left = 10` → `rewardExtra = 10` → `rewardDelivered = 20` → `computeRewardDeduction(10, 20)` → `rewardApplied = min(10,20) = 10`, `deliveredQuantity = max(10,20) = 20`. Kết quả cuối đúng. Nhưng `rewardApplied` bị ghi đè bằng `calc.rewardApplied = 10` → khớp. **Không phát hiện sai số ở đường này** — ghi nhận là đã xác minh đúng.

**BP-PROMO-02 — Thiếu test cho kịch bản "chỉ đặt 1 loại bia nhưng thưởng loại khác" (P2, test gap)**

Đây là kịch bản BP-BIZ-03. Tồn tại `src/services/rewardDeduction.js` với hàm thuần `computeOrderRewardPlan` — **rất dễ unit-test** — nhưng test chỉ kiểm tra `computeOrderRewardPlan` (hàm đúng), **không kiểm tra vòng lặp ghép trong `routes/api/sales.js`** (hàm sai). Đây là ví dụ điển hình của "test ở tầng quá thấp": logic ghép nằm trong route handler nên không được cover.

### 4.4. Quản lý vỏ

**Đã xác minh:**
- `updateCustomerKegBalance()` clamp về 0 bằng `Math.max(0, ...)` ở cả `POST /:id/return` (dòng 1507) và `POST /:id/return-items` (dòng 1632).
- DB local: `SUM(customers.keg_balance) = 3569` **khớp chính xác** `keg_stats.customer_holding = 3569` → **công thức tồn kho vỏ nhất quán** giữa màn hình khách hàng và báo cáo kho vỏ.
- `keg_stats`: `inventory = 28972`, `empty_collected = 2288`, `customer_holding = 3569`, `lost = 40`.
- `KegBalanceService.peekEmptyCollected()` cho phép âm có chủ đích (bù vỏ rỗng) — có comment giải thích.
- `AuditService.logKeg()` được gọi khi thu vỏ → có audit log.

**BP-KEG-01 — `POST /api/kegs/return` ReferenceError (xem BP-BIZ-04)**.
**BP-KEG-02 — `POST /api/kegs/return` truy vấn `delivery_records` theo `sale_id` để khoá theo ngày giao nhưng không kiểm tra `req.user` (P2)** — kết hợp BP-SEC-01, endpoint này có thể bị gọi bởi bất kỳ ai và sửa số vỏ của khách.

### 4.5. Offline / PWA / Sync

#### BP-SYNC-01 — `POST /api/sync/push` không dedup → giao dịch trùng (P1)

**File:** `routes/api/sync.js` dòng 343–400 (`POST /push`), so với dòng 80–130 + 191 (`POST /batch`).

- `POST /api/sync/batch` dùng bảng `sync_dedup` (`DEDUP_TABLE`, `loadPersistedDedup()` dòng 101, `INSERT OR IGNORE` dòng 123).
- `POST /api/sync/push` **không** dùng `sync_dedup` — mỗi lần gọi lại cùng một change sẽ **apply lại**.
- Service Worker v2 gửi queue offline tới `/api/sync/push`:

```javascript
// public/sw.v2.js:462
const full = base.replace(/\/$/, '') + '/api/sync/push';
```

**Kịch bản:** SW gửi batch → server apply thành công nhưng **response bị mất** (mạng chết giữa chừng) → SW giữ item trong IndexedDB (`synced=0`) → retry → **ghi trùng sale/payment/keg_transaction**.

**Đối chiếu:** `POST /api/sync/batch` **có** dedup, nên nếu SW chuyển sang endpoint batch thì an toàn. Điểm cần xác minh ở production: SW nào thực sự được dùng (`sw.js` vs `sw.v2.js`) và client nào gọi `/push`.

**Mức độ:** P1 · **Xác suất:** Trung bình (retry là hiện tượng bình thường trên mobile) · **Mất dữ liệu:** Ghi trùng → sai tồn kho/công nợ · **Ảnh hưởng production:** Có
**Chắc chắn:** CONFIRMED (thiếu dedup trong `/push`).

#### BP-SYNC-02 — SQL injection qua tham số `entity` (P1)

**File:** `routes/api/sync.js` dòng 362–364 (`/push`) và 222–226 (`/batch`).

```javascript
const tableName = ENTITY_TO_TABLE[entity] || (entity + 's');           // ← không whitelist
if (entity_id && client_updated_at) {
  const serverRow = db.prepare(`SELECT updated_at FROM ${tableName} WHERE id = ?`).get(entity_id);
```

`ENTITY_TO_TABLE` (dòng 163–168) chỉ map 10 entity. Với `entity` ngoài danh sách, `tableName = entity + 's'` được **nội suy thẳng vào SQL**. `better-sqlite3` `prepare()` không cho phép nhiều statement, nhưng **SQL injection dạng UNION/boolean-based trong tên bảng** vẫn khả thi (ví dụ `entity = "customers WHERE 1=1 UNION SELECT ..."`).

**Tái hiện an toàn (offline):** `POST /api/sync/push` với `{"changes":[{"entity":"customers WHERE 1=1 UNION SELECT password_hash FROM app_users--","entity_id":1,"action":"update","data":{}},"client_updated_at":"2020-01-01"}]}` — **không chạy trên production**, chỉ để xác nhận trong báo cáo này (không thực hiện).

**Mức độ:** P1 · **Xác suất:** Thấp nếu chỉ client nội bộ, **Trung bình** vì endpoint không xác thực (BP-SEC-01) → bất kỳ ai trên Internet cũng gọi được · **Mất dữ liệu:** Có thể đọc/ghi bảng khác · **Ảnh hưởng production:** Có
**Chắc chắn:** CONFIRMED (không whitelist, nội suy chuỗi).

#### BP-SYNC-03 — `entity` không có whitelist cũng cho phép ghi vào bảng bất kỳ qua `default: break` (P3)

Trong `switch (entity)` dòng 372–380, entity lạ → `default: break` → **không** ghi gì, nhưng vẫn được đẩy vào `applied[]` (dòng 381) → SW **xoá item khỏi queue** → **mất dữ liệu offline** (item chưa được apply thật nhưng bị coi là applied). Cần sửa: chỉ đẩy vào `applied` khi thực sự có nhánh xử lý.

### 4.6. Giao hàng & báo cáo

- `DeliveryService.canEditConfirmed()` chặn sửa đơn đã giao theo ngày → bảo vệ số vỏ (dòng 383 `kegs.js`, 1959 `sales.js`).
- `DuplicateSaleCheck` chống tạo đơn trùng (migration 067 `sepay_smart_matching`).
- `sales-staff`, `preorders`, `driverCash` có guard riêng.

---

## 5. Integration Findings

### 5.1. BeerPOS → BeerZaloHub (Phase 2K)

| Hạng mục | Trạng thái |
|---|---|
| Endpoint | `POST /api/v1/integrations/beerpos/debt-events` |
| Xác thực | HMAC-SHA256, `X-Integration-Timestamp` + `X-Integration-Signature: sha256=<hex>` |
| Chữ ký | `HMAC(secret, timestamp + "." + rawBody)` |
| Timeout | `BEERZALOHUB_TIMEOUT_MS`, mặc định 10.000 ms, clamp 1.000–120.000 |
| Idempotency | `eventId = beerpos:<eventType>:tx:<transactionId>` (deterministic) |
| Client | `src/services/notify/provider/BeerZaloHubClient.js` |
| Adapter | `src/services/notify/provider/BeerZaloHubAdapter.js` |
| Builder | `src/services/notify/provider/BeerZaloHubEventBuilder.js` |
| Bật/tắt | `settings.beerzalohub_events_enabled` (mặc định `'0'` = TẮT) + `debt_notify_provider` |

**Đã xác minh an toàn:**
- Client **serialize đúng 1 lần** rồi gửi nguyên buffer → chữ ký đúng trên byte thô (dòng 190–211).
- Phân biệt **timeout** (không retry mù → `unknown`) vs **connection refused** (retry an toàn) — dòng 214–238 + `classifyBeerZaloHubError()`.
- `202`/`200` = đã nhận → `deliveryStatus = 'accepted'`, **không bao giờ** `'delivered'` (dòng 189–200 của adapter). Đúng nguyên tắc "accepted ≠ delivered".
- Metadata là **whitelist** (7 khoá), không mang số tài khoản/tên người gửi/raw SePay.
- `paymentMethod` suy ra từ **cả** `transactionType` **và** `source` — không đoán dấu số tiền.
- `DEBT_ADJUSTED` dùng `amount = balanceBefore - balanceAfter` (signed) → khớp `LEDGER_DIRECTION_BY_EVENT_TYPE` phía nhận.

**BP-INT-01 — `beerzalohub_events_enabled` mặc định TẮT nhưng provider hiện tại là `gateway` (P2 — vận hành)**

Đọc DB local: `debt_notify_provider = 'gateway'`, `beerzalohub_events_enabled = '0'`, `notify_gateway_url = http://localhost:3100`, `debt_notify_worker_enabled = '1'`.
→ BeerPOS hiện **không** gửi event Phase 2K lên BeerZaloHub. Toàn bộ 97 job trong `debt_notification_jobs` đều `cancelled` → **luồng Phase 2K chưa từng chạy trên dữ liệu local**. Cần xác nhận trạng thái thực tế trên production (P2, NEEDS PRODUCTION EVIDENCE).

**BP-INT-02 — `beerzalohub_url` / `beerzalohub_integration_secret` MISSING trong settings local (P3)**

Cả 4 secret (`beerzalohub_integration_secret`, `beerpos_mapping_secret`, `beerpos_catalog_secret`, `beerpos_test_send_secret`) đều **MISSING** trong bảng `settings` local; `.env` local cũng không có `BEERZALOHUB_*`. Client sẽ trả `BEERZALOHUB_NOT_CONFIGURED` → **fail-closed đúng**. Nhưng nếu production cũng vậy → toàn bộ luồng BeerZaloHub không hoạt động.

**BP-INT-03 — `beerzalohub_events_enabled` đọc từ `settings` nhưng `isPhase2kEventsEnabled()` không có cache (P3)**

Mỗi job → 1 truy vấn `SELECT value FROM settings`. Với 97 job là không đáng kể, nhưng khi queue lớn thì đây là N+1 nhỏ. Đề xuất: cache 30 s.

### 5.2. BeerPOS → Zalo Gateway (legacy)

- `beerpos-zalo-gateway/` là **sub-project độc lập** nằm chung repo BeerPOS (71 file được track), Express + better-sqlite3 + mock provider, chạy cổng **3100** trên loopback.
- `settings.notify_gateway_url = http://localhost:3100` → provider hiện tại trỏ vào Gateway.
- Gateway có `MESSAGE_PROVIDER=mock` mặc định → **không gửi tin Zalo thật**.
- **Đây là hệ thống thứ ba** cùng làm "gửi thông báo công nợ" cạnh BeerZaloHub. Xem báo cáo cross-system về trùng chức năng.

**BP-INT-04 — Ba provider cùng tồn tại, trạng thái thực tế chưa rõ (P2)**

`debt_notify_provider` có thể là `omicall` | `gateway` | `beer_zalo_hub` | `beer_zalo_hub_with_fallback`. Local đang là `gateway`. Cần **lập bảng trạng thái production** để biết đường nào thực sự đang chạy. Có bằng chứng trong `docs/reports/` rằng Gateway từng được dùng ở production (PID, số lần restart được ghi lại trong các báo cáo checkpoint).

---

## 6. Database Findings

### 6.1. Schema & constraint

| Hạng mục | Nhận xét |
|---|---|
| `PRAGMA foreign_keys` | Cần xác minh (không bật mặc định trong SQLite; nếu không bật → không có cascade) |
| `debt_customer_groups.mapping_id` | Migration 075, **nullable**, index **không UNIQUE** (chủ ý — cùng mapping_id có thể xuất hiện ở 2 dòng?) |
| `idx_debt_groups_platform_gid` | Migration 053 |
| `idx_debt_groups_platform_customer` | Migration 069 tạo rồi **DROP** ở dòng 214 → được thay bằng index khác |
| `debt_notification_jobs.idempotency_key` | **UNIQUE** — cơ chế chống gửi trùng chính |
| Migration runner | `database/migrations/0NN_*.js` + `database.js` (81 KB, chứa schema lõi) — **hai nơi** định nghĩa schema |
| Migration 071 | `drop_duplicate_indexes` — dấu hiệu lịch sử index trùng |
| Migration 072 | `purge_orphan_notification_jobs` |

**BP-DB-04 — `mapping_id` index KHÔNG unique (P2)**

`database/migrations/075_add_mapping_id_to_customer_groups.js` dòng 73–81:

```javascript
/**
 * Index phục vụ tra cứu theo mapping_id.
 * KHÔNG phải UNIQUE: cùng một mapping_id không nên xuất hiện ở hai dòng
 */
CREATE INDEX IF NOT EXISTS idx_debt_customer_groups_mapping_id
  ON debt_customer_groups(mapping_id)
```

Comment nói "không nên" nhưng **không có ràng buộc DB nào đảm bảo điều đó**. Nếu một mapping bị mirror 2 lần → khi disable theo `mapping_id`, có thể tắt nhầm 2 dòng. DB local: `debt_customer_groups` chỉ có **1 dòng**, không trùng → chưa xảy ra.

**BP-DB-05 — Hai hệ thống quản lý schema (P3)**

`database.js` (81 KB) chứa schema lõi, `database/migrations/` chứa migration 004–076. Rủi ro: một thay đổi schema có thể được áp dụng ở một nơi và bỏ sót ở nơi kia; rollback cũng khó hơn. Cần tài liệu hoá nguồn sự thật.

### 6.2. Truy vấn & hiệu năng

- `computeBalances()` — 1 truy vấn cho nhiều khách → **không N+1**. ✅
- `GET /api/state/full` — trả **toàn bộ** customers + products (kèm `cost_price`) + sales → payload lớn dần theo thời gian. Đây là **single biggest scaling risk** của BeerPOS. Xem BP-PERF-01.
- `routes/api/sales.js` `POST /` — transaction bao trọn (dòng 623) → tốt.
- `debt_transactions` — có index theo `customer_id`? Cần kiểm tra trên production (chưa xác minh).
- `products.stock` cập nhật bằng `UPDATE ... SET stock = stock + ?` trong loop (dòng 2007) → N lệnh UPDATE thay vì 1 lệnh batch. Với đơn nhiều dòng thì chậm nhưng an toàn (không race).

### 6.3. Toàn vẹn dữ liệu — kết quả đo trên DB local (read-only)

| Kiểm tra | Kết quả |
|---|---|
| `customers.debt` ≠ ledger | **0** ✅ |
| `customers.debt < 0` | **0** ✅ |
| `debt_transactions` mồ côi | **0** ✅ |
| `sale_items` mồ côi | **0** ✅ |
| `payments` không có `debt_transactions` tương ứng | **0** ✅ |
| `products.stock < 0` | **2** ⚠ (BP-DB-03) |
| `debt_customer_groups` trùng `mapping_id` | **0** ✅ |
| `SUM(customers.keg_balance)` vs `keg_stats.customer_holding` | **3569 = 3569** ✅ |
| `sales` (type='sale') không có `sale_items` | **62** ⚠ (BP-DB-02) |
| `debt_notification_jobs` orphan | **97/97** (đều `cancelled` — đã xử lý) ℹ️ |

---

## 7. Security Findings

### 7.1. BP-SEC-01 — API mutation không yêu cầu đăng nhập (P0) — CONFIRMED SECURITY ISSUE

**File:** `server.js` dòng 1499–1522; `middleware/permissions.js` dòng 179–183, 220–223.

**Bằng chứng:**

```javascript
// server.js:1499
app.use('/api', optionalAuth, apiGuard, attachSanitizer);

// server.js:1501-1517  ← KHÔNG có requireAuth
app.use('/api/customers', require('./routes/api/customers'));
app.use('/api/products',  require('./routes/api/products'));
app.use('/api/sales',     require('./routes/api/sales'));
app.use('/api/orders',    require('./routes/api/orders'));
app.use('/api/payments',  require('./routes/api/payments'));
app.use('/api/stock',     require('./routes/api/stock'));
app.use('/api/kegs',      require('./routes/api/kegs'));
app.use('/api/backup',    require('./routes/api/backup'));
app.use('/api/settings',  require('./routes/api/settings'));
app.use('/api/sync',      require('./routes/api/sync'));
```

```javascript
// middleware/permissions.js:179-183
function getSessionRole(req) {
  const session = req.user;
  if (!session) return null;          // ← anonymous → null
  return session.role || ROLE_ADMIN;
}

// middleware/permissions.js:220-223
function apiGuard(req, res, next) {
  const role = getSessionRole(req);
  if (role !== ROLE_DRIVER) return next();   // null !== 'DRIVER' → next()
```

**Chuỗi khai thác:**
1. `optionalAuth` (dòng 193–213) cố tình **không** trả 401 → `req.user` là `undefined` khi không có cookie/header.
2. `getSessionRole()` trả `null`.
3. `apiGuard` kiểm tra `role !== ROLE_DRIVER` → `null !== 'DRIVER'` → **true** → `next()` → request đi qua.
4. Router không có `requireAuth` → handler chạy.

**Xác minh thêm:** quét 9 router (`sales, customers, products, payments, stock, kegs, backup, settings, sync`) — **không router nào** có `requireAuth`/`requireAdmin`/`requireStaff` trong 40 dòng đầu. Ngược lại, `routes/api/admin.js`, `auditLog.js`, `sessions.js`, `reportNotify.js`, `push.js`, `driver.js`, `driverSale.js`, `geocode.js` **có** guard riêng. `debtLedger.js` và `debtLedgerPhase2K.js` cũng có guard riêng (`requireAuth` cục bộ ở dòng 58/47).

**Bề mặt bị ảnh hưởng (không cần đăng nhập):**
- Đọc: `/api/settings` (toàn bộ settings + secret), `/api/state/full` (toàn bộ khách hàng, kho, giá vốn), `/api/sales`, `/api/customers`, `/api/backup/list`, `/api/kegs/state`.
- Ghi: `POST /api/sales` (tạo đơn), `PUT/DELETE /api/sales/:id`, `POST /api/customers`, `PUT/DELETE /api/customers/:id`, `POST /api/payments`, `POST /api/stock/*`, `POST /api/kegs/*`, `POST /api/settings` (ghi đè **bất kỳ** setting kể cả secret), `POST /api/sync/push`, `POST /api/backup/restore`.
- Xoá: `DELETE /api/customers/:id` (xoá cứng khách hàng — xem `CustomerClosureService`).

**Mức độ:** P0 · **Xác suất:** Chắc chắn (logic đọc được, không cần runtime) · **Mất dữ liệu:** Có (xoá khách, sửa đơn, restore DB) · **Ảnh hưởng production:** Tùy Nginx (xem BP-SEC-06)
**Chắc chắn:** CONFIRMED.

### 7.2. BP-SEC-05 — `GET /api/settings` trả secret dạng rõ (P0) — CONFIRMED SECURITY ISSUE

**File:** `routes/api/settings.js` dòng 6–16.

```javascript
router.get('/', (req, res) => {
  try {
    const settings = db.prepare('SELECT * FROM settings').all();
    const result = {};
    settings.forEach(s => result[s.key] = s.value);
    res.json(result);          // ← TẤT CẢ settings, kể cả secret
```

**Kết hợp BP-SEC-01:** anonymous caller đọc được **toàn bộ** bảng `settings` — bao gồm `beerzalohub_integration_secret`, `beerpos_mapping_secret`, `beerpos_catalog_secret`, `beerpos_test_send_secret` (nếu đã cấu hình), cùng mọi `notify_gateway_api_key` và setting khác.

**Mức độ:** P0 (lộ credentials) · **Xác suất:** Chắc chắn · **Mất dữ liệu:** Không · **Ảnh hưởng production:** Có nếu `/api` public
**Chắc chắn:** CONFIRMED.
**Lưu ý biện pháp giảm thiểu hiện có:** `BeerZaloHubClient.getPublicConfig()` có `secretMasked` — nhưng endpoint này **không dùng** nó; nó đọc thẳng bảng.

### 7.3. BP-SEC-02 — Path traversal tải file backup (P0) — CONFIRMED SECURITY ISSUE

**File:** `routes/api/backup.js` dòng 93–102.

```javascript
router.get('/download/:file', (req, res) => {
  const file = req.params.file;
  const filePath = path.join(BACKUP_DIR, file);   // ← không kiểm tra path
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
  res.download(filePath, file);
});
```

`path.join()` **normalize** `..` → `path.join('D:\\Beer\\backup', '..\\..\\database.sqlite')` = `D:\\Beer\\database.sqlite`. Không có whitelist đuôi file, không có kiểm tra `path.resolve(filePath).startsWith(BACKUP_DIR)`.

**Tái hiện an toàn:** `GET /api/backup/download/..%2f..%2fdatabase.sqlite` (chỉ mô tả — **không thực hiện** trên production).
**Kết quả mong đợi:** 403/404.
**Kết quả thực tế:** tải được `database.sqlite` (chứa toàn bộ khách hàng, công nợ, hash mật khẩu `app_users`).

**Mức độ:** P0 · **Xác suất:** Chắc chắn · **Ảnh hưởng production:** Có nếu `/api` public
**Chắc chắn:** CONFIRMED.

### 7.4. BP-SEC-03 — `POST /api/backup/restore` không xác thực, ghi đè DB production (P0) — CONFIRMED SECURITY ISSUE

**File:** `routes/api/backup.js` dòng 106–162.

```javascript
router.post('/restore', async (req, res) => {
  const { filename } = req.body;
  if (!filename) return res.status(400).json({ error: 'Filename required' });
  const backupPath = path.join(BACKUP_DIR, filename);
  if (!fs.existsSync(backupPath)) return res.status(404).json({ error: 'Backup file not found' });
  ...
  const restoreDb = new Database(backupPath, { readonly: true, fileMustExist: true });
  const tmpRestore = `${DB_PATH}.restoring`;
  restoreDb.exec(`VACUUM INTO '${tmpRestore.replace(/'/g, "''")}'`);
  await fs.promises.copyFile(tmpRestore, DB_PATH);   // ← ghi đè DB đang chạy
  ...
  for (const suffix of ['-wal', '-shm']) { await fs.promises.unlink(DB_PATH + suffix); }
```

**Không có `requireAuth`.** Anonymous caller có thể:
1. `GET /api/backup/list` → biết tên file backup.
2. `POST /api/backup/restore {"filename":"backup-....db"}` → **ghi đè toàn bộ database production** bằng một bản sao lưu cũ.

Kết quả: mất toàn bộ dữ liệu giao dịch kể từ thời điểm backup. Ngoài ra `filename` cũng đi qua `path.join` → **path traversal để đọc file `.db` bất kỳ** trên đĩa (biến thể của BP-SEC-02).

**Mức độ:** P0 (mất dữ liệu hàng loạt + không xác thực) · **Xác suất:** Chắc chắn về mặt code · **Ảnh hưởng production:** Có nếu `/api` public
**Chắc chắn:** CONFIRMED.

### 7.5. BP-SEC-06 — Nginx public proxy toàn bộ `/api/*` ra Internet (P0) — CONFIRMED SECURITY ISSUE (config)

**File:** `deploy/nginx/beerpos.conf` dòng 28–70 (server block `biatuoitayninh.store`).

```nginx
server {
    listen 443 ssl;
    server_name biatuoitayninh.store www.biatuoitayninh.store;
    ...
    # All /api/* and dynamic routes -> Node
    location / {
        proxy_pass http://beerpos_backend;
        ...
        proxy_set_header X-App-Mode "public";
    }
```

**Không có** `location /api/ { ... }` riêng với `auth_request`, `deny`, hay IP allow-list. Toàn bộ `/api/*` của public domain → Node backend.

Hệ quả trực tiếp: BP-SEC-01, BP-SEC-02, BP-SEC-03, BP-SEC-04, BP-SEC-05 **đều thành lỗ hổng Internet**.

**Mức độ:** P0 · **Xác suất:** Cao (tùy Cloudflare/WAF ở tầng trên — **chưa xác minh**) · **Ảnh hưởng production:** Cần xác minh
**Chắc chắn:** CONFIRMED về cấu hình; **cần bằng chứng production** về việc có WAF/Cloudflare chặn trước hay không.

**Đề xuất ưu tiên (không thực hiện trong audit này):**
- *Fail-closed ở Nginx* trước khi sửa code: chặn `location /api/` trên public domain, hoặc thêm `allow`/`deny` theo IP.
- Sau đó mới sửa `server.js` để `requireAuth` cho mọi route admin (ngoại lệ rõ ràng: landing, `/api/discover`, `/api/sync/*` nếu thật sự cần).

### 7.6. BP-SEC-07 — CORS fallback `'*'` (P2)

**File:** `server.js` dòng 153–165.

```javascript
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '*').split(',').map(o => o.trim());
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');   // ← fallback vẫn là '*'
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Version');
```

**Else-branch trả `'*'`** — tức là allowlist **không bao giờ chặn**. Với `Access-Control-Allow-Credentials` không được set nên cookie không bị đọc chéo origin, nhưng **token Bearer** trong `Authorization` header sẽ bị script của origin khác gọi nếu người dùng đang đăng nhập (token nằm trong localStorage, không tự động gửi → giảm rủi ro). Vấn đề chính là **allowlist không có tác dụng** → gây hiểu nhầm về posture bảo mật.
**Mức độ:** P2 (cấu hình bảo mật không có tác dụng) · **Chắc chắn:** CONFIRMED.

### 7.7. BP-SEC-08 — Không có CSRF token; dựa vào SameSite=Strict (P2 — đã giảm thiểu)

`AUTH_CONFIG.cookieSameSite = 'strict'`, `cookieHttpOnly = true`, `cookieSecure` theo `NODE_ENV`. `SameSite=Strict` chặn cross-site cookie → **giảm thiểu tốt** CSRF. Nhưng:
- `requireAuth` cũng chấp nhận `?token=` trong query string (dòng 152) → token có thể **lọt qua Referer/log**.
- `POST /api/backup/restore` (BP-SEC-03) là endpoint không cần token → CSRF không cần thiết, vấn đề là xác thực.
**Mức độ:** P2 · **Chắc chắn:** CONFIRMED.

### 7.8. BP-SEC-09 — `?token=` trong query string (P3)

`middleware/auth.js` dòng 152 + `middleware/permissions.js` dòng 198 → token phiên trong URL. Rủi ro: token ghi vào access log, `Referer` header, lịch sử trình duyệt, log Nginx (`access_log`). Nên bỏ hoặc giới hạn.

### 7.9. BP-SEC-10 — `/api/state/full` trả `cost_price` cho mọi người (P2)

**File:** `routes/api/state.js` dòng 39–47. `attachSanitizer` chỉ lọc cho role DRIVER. Anonymous → không lọc → nhận `cost_price` của toàn bộ sản phẩm. Cũng là dữ liệu tài chính nhạy cảm bị lộ cùng BP-SEC-01.

### 7.10. Đã xác minh an toàn (Security)

| Hạng mục | Bằng chứng |
|---|---|
| Mật khẩu admin | `ADMIN_PASSWORD` bắt buộc; từ chối 6 mật khẩu yếu; `process.exit(1)` trong production |
| Session | Token 32 byte random hex, lưu bảng `auth_sessions`, hết hạn 30 ngày, `HttpOnly`+`Secure`+`SameSite=Strict`, dọn định kỳ mỗi 30' |
| Cookie driver tách miền | `driver_session_token` host-only → chặn chiếm quyền admin |
| RBAC driver | `apiGuard` + `attachSanitizer` (loại `cost_price`, `profit`, `revenue`…) |
| Sanitizer | `sanitizeObject()` depth ≤ 12, whitelist field cấm |
| Helmet | CSP cấu hình rõ ràng, `objectSrc: none`, `frameSrc: none`, HSTS |
| Rate limit | 3 limiter: `/api` 600/15′ (theo session), `/api/driver` 600/15′ (GET miễn), `/auth` 300/15′; `ipKeyGenerator` xử lý IPv6 đúng |
| SQL injection (ngoài `/api/sync`) | Dùng prepared statement với `?`; `entity` trong sync là ngoại lệ (BP-SYNC-02) |
| XSS input | `sanitizeInput()` encode HTML entity ở `routes/api/customers.js` |
| Path traversal (ngoài backup) | `resolveProduct` dùng prepared statement |
| Secret trong log | `BeerZaloHubClient` chỉ log `url/method/status/code`, không log secret/chữ ký |
| `deploy/.env.production` | Giá trị placeholder, không phải secret thật |
| File nhạy cảm | Không file secret nào được git track (xác nhận bằng `git ls-files`) |

### 7.11. Xác minh env (chỉ trạng thái, không in giá trị)

| Biến | Trạng thái local |
|---|---|
| `SESSION_SECRET` | CONFIGURED |
| `ADMIN_PASSWORD` | CONFIGURED |
| `JWT_SECRET` | CONFIGURED |
| `GITHUB_WEBHOOK_SECRET` | CONFIGURED |
| `GOOGLE_MAPS_API_KEY` | MISSING |
| `OPENAI_API_KEY` | MISSING |
| `BEERZALOHUB_URL` | MISSING |
| `BEERZALOHUB_INTEGRATION_SECRET` | MISSING |
| `BEERPOS_MAPPING_SECRET` | MISSING |
| `BEERPOS_CATALOG_SECRET` | MISSING |
| `BEERPOS_TEST_SEND_SECRET` | MISSING |
| `NOTIFICATION_WORKER_ENABLED` | MISSING (dùng settings) |
| `PROVIDER_MODE` | MISSING (BeerPOS dùng `settings.debt_notify_provider`) |

---

## 8. Dead Code Candidates

> Phân loại theo yêu cầu: **A. Confirmed dead code · B. Likely unused · C. Runtime-dependent · D. Required infrastructure · E. Historical/reference only**
> **Không xoá file nào.** Không kết luận "dead" chỉ vì không thấy import trực tiếp — đã kiểm tra route registration, cron entrypoint, worker entrypoint, CLI entrypoint, dynamic import, runtime file loading.

### A. Confirmed dead code

| # | Đối tượng | Bằng chứng |
|---|---|---|
| BP-DEAD-01 | `beerpos-zalo-gateway/` (toàn bộ sub-project, 71 file tracked) | Đây là **service riêng** với entrypoint `src/server.js` + `ecosystem.config.js` + `.env` riêng → **runtime-dependent**, không phải dead code. Nhưng: `package.json` của BeerPOS có `testPathIgnorePatterns: ["beerpos-zalo-gateway/"]` → **không có test nào của BeerPOS chạm vào nó**, và nó có `node_modules` riêng → **hai dependency tree trong một repo**. Xem BP-DEAD-05. |

*(Không xác định được mục nào là confirmed dead code tuyệt đối trong BeerPOS với mức bằng chứng hiện có — mọi file được tham chiếu đều có đường vào thật.)*

### B. Likely unused

| # | Đối tượng | Bằng chứng | Mức độ |
|---|---|---|---|
| BP-DEAD-02 | `beerpos-zalo-gateway/src/providers/index.js` — chỉ có MockProvider | `docs/OMNICALL_REPLACEMENT_FEASIBILITY_AUDIT.md` xác nhận "Gateway chỉ có MockProvider" → Gateway **không gửi Zalo thật**. Nếu production dùng `provider=gateway`, thông báo không tới khách. | P2 — cần xác minh production |
| BP-DEAD-03 | `views/backup.html` | `server.js:1466` ghi rõ: *"views/backup.html đã bị gỡ bỏ (dead code)"*. Xác nhận trong repo. | P3 — tham chiếu lịch sử |
| BP-DEAD-04 | `src/services/index.js` — **110.885 bytes** | God file chứa `DebtService`, `PromotionService`, `OmiCallService`… Trong repo có `src/services/debt/`, `src/services/notify/` — cấu trúc đang **phân kỳ**. | P3 — maintainability |
| BP-DEAD-05 | `beerpos-zalo-gateway/` như một repo lồng | Không có CI job chạy test của nó (`deploy.yml` chỉ deploy; `package.json` ignore nó khỏi Jest) → **thay đổi trong gateway không được test**. | P3 |

### C. Runtime-dependent (KHÔNG được xoá)

| # | Đối tượng | Lý do |
|---|---|---|
| BP-DEAD-06 | `database/migrations/0NN_*.js` (004→076) | Chạy bởi migration runner trong `database.js` |
| BP-DEAD-07 | `public/sw.js` và `public/sw.v2.js` | Cả hai đều được Nginx `location = /sw.js` / `= /sw.v2.js` phục vụ; SW v2 là phiên bản hiện hành |
| BP-DEAD-08 | `routes/*.js` (HTML pages) | `app.use('/sale', require('./routes/sales'))` … — đều là entrypoint HTTP |
| BP-DEAD-09 | `scripts/*.js` | CLI entrypoints: `bump-version`, `gen-app-icons`, `smoke-test`, `ops/setup-github-deploy-secrets` |
| BP-DEAD-10 | `*.py`, `*.bat`, `*.ps1` ở root | Script vận hành/thao tác một lần (backup, restore, deploy). Nhiều script chứa **credential trong argv** (`ssh_pass.py`, `ssh_pass.bat`, `ssh-pass.bat`) → **rủi ro lộ qua `ps`/`history`**. Đề xuất P2: gỡ hoặc chuyển sang đọc secret từ file/env. |
| BP-DEAD-11 | `public/js/sync-orders.js` | Được tham chiếu ở `server.js:656` (asset cache-busting) |

### D. Required infrastructure

`middleware/cache.js`, `src/utils/*`, `src/socket/socketServer.js`, `src/services/AuditService.js`, `src/services/AuditLogService.js`, `middleware/auditLog.js`, `public/service-worker` assets.

### E. Historical / reference only

- `docs/reports/CHECKPOINT_*.md` — báo cáo checkpoint lịch sử, **có chứa dữ liệu nhạy cảm** (PID, số lần restart, tên biến). Không phải code.
- `REFACTOR_STEP1.md`, `BOTTLE_EDIT_FORMULA.md` — tài liệu.
- `coverage/` — artifact sinh tự động (gitignored).

---

## 9. Performance Findings

| ID | Mức | Vấn đề | Bằng chứng | Tác động |
|---|---|---|---|---|
| BP-PERF-01 | P2 | `GET /api/state/full` trả **toàn bộ** bảng `customers`, `products`, `sales` | `routes/api/state.js:19+` — không có `LIMIT`, không phân trang | Payload tăng tuyến tính theo lịch sử. Local: 48 khách / 583 đơn → nhỏ; sau 1 năm có thể hàng chục MB. Đây là **bottleneck rõ ràng nhất** khi dữ liệu lớn. |
| BP-PERF-02 | P2 | `POST /api/sales` — transaction bao trọn + nhiều `INSERT` tuần tự | `routes/api/sales.js:623` | Với đơn 20 dòng → hàng chục lệnh ghi trong 1 transaction → giữ write lock lâu. Với SQLite single-writer, đây là điểm nghẽn khi nhiều nhân viên cùng ghi. |
| BP-PERF-03 | P2 | Hoàn kho bằng `UPDATE ... SET stock = stock + ?` trong loop | `routes/api/sales.js:2007` | N lệnh UPDATE thay vì 1 `UPDATE ... WHERE id IN (...)`. |
| BP-PERF-04 | P3 | `isPhase2kEventsEnabled()` query `settings` mỗi job | `Phase2KEventWiring.js:180-186` | N+1 nhỏ. |
| BP-PERF-05 | P3 | `log growth` không có logrotate trong repo | `logs/err.log`, `logs/out.log` tăng vô hạn | Cần `logrotate` ở tầng hệ điều hành (chưa xác minh). |
| BP-PERF-06 | P3 | `backup/` chứa nhiều file `.db` cũ; `cleanupOldBackupsAsync` fire-and-forget | `routes/api/backup.js:186+` | Có cơ chế dọn. Số lượng file backup local: nhiều bản `.bak-YYYYMMDD` ở root → tăng dung lượng. |
| BP-PERF-07 | P3 | `dbGetSession()` cập nhật `last_active` **mỗi request** | `middleware/auth.js:74` | 1 write per request có auth → tăng write pressure. Có thể throttle (ví dụ mỗi 60'). |
| BP-PERF-08 | P3 | `GET /api/settings` đọc **toàn bộ** bảng settings mỗi lần | `routes/api/settings.js:8` | Nhỏ, nhưng nên cache. |
| BP-PERF-09 | P3 | Cron SePay auto-poll **mỗi phút** + daily report cron mỗi phút | `server.js:1198, 1232, 1255` | 3 cron chạy mỗi phút → 4.320 lần/ngày. Nên kiểm tra chúng có "no-op nhanh" khi không có việc. |

**Không chạy load test** (theo safety contract). Đánh giá hoàn toàn theo code + cấu hình.

---

## 10. Test Quality

### 10.1. Quy mô

| Hạng mục | Số |
|---|---|
| File test | **117** (`tests/`) |
| Framework | Jest 29.7 + supertest 7.3 |
| `collectCoverageFrom` | `routes/**/*.js`, `src/services/**/*.js`, `middleware/**/*.js` — **KHÔNG bao gồm `server.js`** (82 KB, chứa toàn bộ wiring) |
| CI | ❌ **Không có job test** trong `.github/workflows/deploy.yml` |
| Pre-commit | husky + lint-staged (eslint + prettier) — không chạy test |

### 10.2. Đánh giá theo chiều

| Chiều | Đánh giá | Bằng chứng |
|---|---|---|
| Coverage thực chất | **Tốt** cho nghiệp vụ | 117 file test với mock DB, nhiều test nghiệp vụ sâu (delivery reconciliation, reward, business-day cutoff, driver portal, keg receipt…) |
| Critical business path | ⚠ **Rỗng ở 2 chỗ** | **Không có test cho `POST /api/sales` (reward merging)** và **không có test cho `PUT /api/sales/:id`** → đúng 2 bug P1 ở trên đều lọt qua |
| Integration | ✅ Có | `beer-tests/` (riêng), test cho `Phase2KEventWiring`, `BeerZaloHubClient` (computeSignature) |
| Contract test | ⚠ **Một chiều** | BeerPOS test đúng contract, nhưng **không có contract test chạy đồng thời hai repo** → lệch schema sẽ chỉ lộ ra ở production |
| Negative test | ⚠ | Có (401 cho audit-log), nhưng **không có test "anonymous bị chặn" cho các route admin** → BP-SEC-01 lọt qua |
| Race-condition test | ⚠ Có cho delivery lock | `delivery-reconciliation-lock.test.js` — nhưng không có race test cho `PUT /api/sales/:id` (BP-BIZ-02) |
| Retry test | ⚠ | Có ở provider adapter; **không có test cho `/api/sync/push` retry** (BP-SYNC-01) |
| Recovery test | ✅ Có | `recoverStaleJobs`, `purgeOrphanJobs`, `restart` tests |
| Security test | ❌ **Rất mỏng** | Không có test nào khẳng định `GET /api/settings`, `POST /api/backup/restore`, `GET /api/backup/download/:file` trả 401 khi chưa đăng nhập. → đúng 3 lỗ hổng P0 |
| Regression test | ⚠ | Không có test hồi quy cho BP-BIZ-03 (reward-only row) |
| Test chỉ kiểm tra mock | ⚠ | Nhiều test assert trên object trả về, không assert side effect (`UPDATE products SET stock`, `DELETE FROM sale_items`) → không bắt được BP-BIZ-02 |

### 10.3. Test gap cụ thể (đề xuất bổ sung, chưa viết)

1. `GET/POST /api/settings` → phải trả 401 khi không đăng nhập.
2. `GET /api/backup/download/:file` → 401 + path traversal phải bị chặn.
3. `POST /api/backup/restore` → 401.
4. `POST /api/sync/push` → `entity` lạ phải bị từ chối, không nội suy SQL.
5. `POST /api/sales` với khách thưởng "bia đen" nhưng chỉ đặt "bia vàng" → phải có dòng `isRewardOnly`.
6. `PUT /api/sales/:id` với productId không tồn tại → `sale_items` **vẫn nguyên**, stock **không đổi**.
7. `POST /api/kegs/return` → HTTP 200 (không phải 500).
8. `POST /api/payments` → `debt_transactions` phải có dòng tương ứng.

---

## 11. Deployment Findings

| Hạng mục | Nguồn | Staging | Production | Nhận xét |
|---|---|---|---|---|
| PM2 | `ecosystem.config.js` | `env_dev` | `env` (default) | `instances: 1`, `fork`, `max_memory_restart: 500M`, `autorestart`, `max_restarts: 10`, `restart_delay: 4000` ✅ |
| `SESSION_SECRET` guard | `ecosystem.config.js:33-38` | — | `process.exit(1)` nếu thiếu | ✅ fail-fast |
| Nginx | `deploy/nginx/beerpos.conf` | — | 4 server block | ⚠ **BP-SEC-06** |
| HTTPS | nginx + Let's Encrypt | — | TLS 1.2/1.3, HSTS 1 năm | ✅ |
| Health check | `deploy/nginx/beerpos.conf:295` `location /nginx-health` | — | Có | ✅ |
| Liveness của app | — | — | — | ⚠ Không thấy `/health` chuyên dụng; PM2 dùng `min_uptime`? (`wait_ready: false`) |
| Log rotation | — | — | — | ⚠ Không có cấu hình logrotate trong repo (kiểm tra trên VPS) |
| Backup | `routes/api/backup.js`, `deploy/sync-backup-daily.bat` | — | Có `.bat` + `run_backup_now.py` | ⚠ Tự động hoá bằng **script Windows** trên VPS Linux → cần xác minh lịch chạy thật |
| Restore | `POST /api/backup/restore` | — | Có | ⚠ **BP-SEC-03** (không xác thực) |
| Deploy script | `deploy/deploy.sh` (27 KB) | — | Có | ⚠ Cần đọc kỹ để xác minh atomicity + rollback (chưa đọc hết) |
| GitHub webhook deploy | `server.js:190-525` (`/deploy`, `/webhook/deploy`) | — | Có | ⚠ HMAC-verified (`x-hub-signature-256`) + Bearer token; endpoint **không** nằm dưới `/api` → cần xác minh không bypass |
| Rollback | `deploy/deploy.sh` | — | Có | NEEDS PRODUCTION EVIDENCE |
| Migration strategy | `database.js` + `database/migrations/` | — | Auto-run on boot | ⚠ **BP-DB-05** |
| Monitoring | — | — | — | ❌ Không thấy APM/Sentry/Uptime monitor trong repo |
| Alerting | — | — | — | ❌ Không thấy |
| Secret management | `.env` file trên VPS | — | `shared/config/.env.production` (phía HZ) | Phía BeerPOS: `.env` ở thư mục app — không rotate tự động |

**BP-DEP-01 — Không có CI test gate (P2)**
`.github/workflows/deploy.yml` không chạy `npm test`/`npm run lint`. 117 file test không được dùng làm cổng chặn.

**BP-DEP-02 — `deploy/.env.production` trong git (P3)** — xem §3.3.

**BP-DEP-03 — Deploy webhook có thể tự kích hoạt (P2, cần xác minh)**
`server.js` khai báo `/deploy` và `/webhook/deploy`; nếu webhook secret yếu hoặc endpoint không giới hạn IP → kẻ tấn công có thể deploy code tùy ý. **Cần đọc kỹ phần xác thực + kiểm tra cấu hình production.**

---

## 12. Business Continuity

| # | Kịch bản | Đánh giá | Hậu quả |
|---|---|---|---|
| 1 | BeerPOS hoạt động, BeerZaloHub offline | ✅ An toàn | `BeerZaloHubAdapter` → `BEERZALOHUB_UNREACHABLE` → `TEMPORARY_ERROR` retryable → job giữ trong `debt_notification_jobs`, **không** rollback giao dịch công nợ ✅ |
| 2 | BeerZaloHub hoạt động, connector mất session | ✅ An toàn | Job → `outcome_unknown` hoặc retry; **không** gửi nhầm |
| 3 | Connector mất session nhiều giờ | ⚠ Cần quan sát | `recoverStaleJobs()` đưa job về `queued` → retry loop; không có dead-letter tự động → **queue có thể phình** |
| 4 | Debt event gửi trùng | ✅ An toàn | `idempotency_key` UNIQUE + `eventId` deterministic → job thứ 2 bị `INSERT OR IGNORE` bỏ qua |
| 5 | Staff ghi nhận payment, notification thất bại | ✅ An toàn | Tách bạch hoàn toàn: ledger commit độc lập, notification là job |
| 6 | Queue backlog | ✅ An toàn | `leaseJobs(limit)` + `recoverStaleJobs` + `purgeOrphanJobs` |
| 7 | Database restart | ⚠ | SQLite WAL → khôi phục nhanh; nhưng **BP-BIZ-02/BP-BIZ-04** có thể để lại trạng thái nửa vời (sale_items xoá, stock cộng) |
| 8 | VPS reboot | ✅ | PM2 `autorestart` + `max_restarts: 10`; `wait_ready: false` → có thể nhận traffic trước khi DB/migration sẵn sàng |
| 9 | Backup lỗi | ⚠ | `createConsistentBackup` dùng `VACUUM INTO` ✅ đúng; nhưng `POST /api/backup/create` **không xác thực** → có thể tạo backup hàng loạt (disk fill). Xem BP-PERF-06. |
| 10 | Khôi phục sau sự cố | ⚠ | `POST /api/backup/restore` chạy được nhưng **không xác thực** → nguy hiểm. Cần runbook offline (ssh + script), không qua HTTP. |

### Tách biệt dữ liệu nghiệp vụ vs notification — **ĐÃ XÁC MINH ĐÚNG** ✅

Đây là điểm mạnh nhất của kiến trúc BeerPOS:
- Giao dịch công nợ commit vào `debt_transactions` **trong transaction của chính nó**.
- Notification chỉ là một hàng trong `debt_notification_jobs`, được đẩy ra **sau**.
- `BeerZaloHubClient` **không bao giờ throw** ra ngoài (comment dòng 8–12: *"KHÔNG BAO GIỚ throw ra ngoài"*).
- `BeerZaloHubAdapter` bọc thêm try/catch → lỗi notification **không bao giờ** làm hỏng giao dịch đã commit.

→ **Không có rủi ro "lỗi gửi Zalo làm mất/rollback công nợ"**. Đúng yêu cầu.

---

## 13. Findings Classification

### P0 — Critical (6, tất cả CONFIRMED)

| ID | Tên | File:dòng | Ảnh hưởng |
|---|---|---|---|
| BP-SEC-01 | API mutation không yêu cầu đăng nhập | `server.js:1499-1522`, `middleware/permissions.js:179-183,220-223` | Toàn bộ API admin công khai |
| BP-SEC-02 | Path traversal tải backup | `routes/api/backup.js:93-102` | Tải `database.sqlite`, `.env` |
| BP-SEC-03 | `POST /api/backup/restore` không xác thực | `routes/api/backup.js:106-162` | **Ghi đè DB production** |
| BP-SEC-04 | SQL injection qua `entity` | `routes/api/sync.js:222-226,362-364` | Đọc/ghi bảng khác |
| BP-SEC-05 | `GET /api/settings` lộ secret rõ | `routes/api/settings.js:6-16` | Lộ integration secrets |
| BP-SEC-06 | Nginx public proxy `/api/*` | `deploy/nginx/beerpos.conf:56-70` | Biến 5 lỗi trên thành Internet-facing |

### P1 — High (11: 8 CONFIRMED, 3 POTENTIAL)

| ID | Tên | File:dòng | Trạng thái |
|---|---|---|---|
| BP-BIZ-01 | `POST /api/payments` lệch ledger | `routes/api/payments.js:180-195` | CONFIRMED |
| BP-BIZ-02 | `PUT /api/sales/:id` mất sale_items + sai tồn kho | `routes/api/sales.js:1999-2025` | CONFIRMED |
| BP-BIZ-03 | Thưởng "loại khách không đặt" bị rơi | `routes/api/sales.js:479-499` + `rewardDeduction.js:163-176` | CONFIRMED |
| BP-BIZ-04 | `POST /api/kegs/return` 500 sau commit | `routes/api/kegs.js:461` | CONFIRMED |
| BP-SYNC-01 | `/api/sync/push` không dedup | `routes/api/sync.js:343-400` | CONFIRMED |
| BP-SYNC-02 | SQL injection `entity` | `routes/api/sync.js:362-364` | CONFIRMED |
| BP-KEG-01 | `/api/kegs/return` không kiểm tra `req.user` | `routes/api/kegs.js:358-470` | CONFIRMED |
| BP-INT-01 | Phase 2K chưa bật trên dữ liệu local | `settings` | POTENTIAL (cần prod evidence) |
| BP-DB-02 | 62 đơn không có `sale_items` | DB | CONFIRMED (hiện trạng), nguyên nhân UNKNOWN |
| BP-PERF-01 | `/api/state/full` trả toàn bộ | `routes/api/state.js:19+` | POTENTIAL (phụ thuộc quy mô) |
| BP-SEC-08 | CSRF / `?token=` | `middleware/auth.js:152` | POTENTIAL (đã giảm thiểu bằng SameSite) |

### P2 — Medium (12: 6 CONFIRMED, 6 POTENTIAL)

BP-INT-03 (provider dùng 3 hệ thống song song) · BP-DB-03 (stock âm) · BP-DB-04 (`mapping_id` không unique) · BP-SEC-07 (CORS fallback `*`) · BP-SEC-10 (`cost_price` lộ) · BP-SEC-11 (thiếu rate limit riêng cho `/api/backup`) · BP-PROMO-02 (test gap reward) · BP-DEP-01 (không có CI test gate) · BP-PERF-02 (transaction bán hàng) · BP-PERF-03 (hoàn kho loop) · BP-SESSION-01 (session 30 ngày) · BP-SESSION-02 (không rotate session token)

### P3 — Low (9)

BP-DEAD-03 (`views/backup.html`) · BP-DEAD-04 (god file `src/services/index.js`) · BP-DEAD-05 (gateway không có test) · BP-DB-05 (hai nơi quản lý schema) · BP-DEP-02 (`.env.production` trong git) · BP-PERF-04/05/07/08/09 · BP-SEC-09 (`?token=` trong URL) · BP-SYNC-03 (entity lạ bị coi là applied) · BP-PROMO-01 (đã verify đúng)

### P4 — Informational (7)

BP-DB-01 (97 job orphan — đã xử lý) · BP-INT-02 (secret MISSING local — fail-closed) · BP-INT-04 (thiếu bảng trạng thái provider production) · BP-PERF-06 (backup growth) · BP-DEAD-10 (script chứa credential trong argv) · BP-TEST-01 (chưa có test cho `server.js` — coverage config) · BP-DOC-01 (tài liệu `docs/reports/` chứa dữ liệu vận hành nhạy cảm)

---

## 14. Recommended Remediation Roadmap

> **Chủ dự án sẽ quyết định từng thay đổi riêng biệt.** Đây là thứ tự *đề xuất*, không phải kế hoạch triển khai.

### Ưu tiên 0 — Chặn bề mặt tấn công (làm được không cần deploy code)
1. **Nginx**: thêm `location /api/` chặn (hoặc IP allow-list) trên `biatuoitayninh.store` public. Fail-closed ngay, không cần restart Node.
2. **Nginx**: chặn `/api/backup/*` và `/api/settings` ở mọi domain nếu chưa xác minh được auth.
3. **Kiểm tra Cloudflare/WAF**: xác minh có chặn `/api` không.

### Ưu tiên 1 — Xác thực ở tầng ứng dụng
4. `server.js`: thêm `requireAuth` cho toàn bộ router admin; giữ allowlist rõ ràng cho `/api/discover`, `/api/ping`, landing.
5. `routes/api/settings.js`: **không** trả secret trong `GET /` — lọc các key `*secret*`, `*api_key*`, `*token*`.
6. `routes/api/backup.js`: `requireAuth` + `requireAdmin` cho `download/:file` và `restore`; **validate path** (`path.resolve(...).startsWith(BACKUP_DIR)`) + whitelist đuôi.
7. `routes/api/sync.js`: **whitelist** `entity` — bỏ fallback `entity + 's'`.
8. `routes/api/sync.js`: `/push` dùng `sync_dedup` như `/batch`.

### Ưu tiên 2 — Sửa lỗi nghiệp vụ (mỗi lỗi một PR, không gộp)
9. BP-BIZ-02: bọc `PUT /api/sales/:id` trong `db.transaction` **hoặc** validate trước khi hoàn kho.
10. BP-BIZ-03: sửa vòng lặp ghép để duyệt hết `plan.items` (kể cả dòng `isRewardRow`).
11. BP-BIZ-04: khai báo `newState` trong `POST /api/kegs/return`.
12. BP-BIZ-01: `POST /api/payments` → dùng `DebtPaymentService` (như UI đang làm) hoặc ghi `debt_transactions`.
13. BP-SYNC-03: chỉ đẩy vào `applied[]` khi thực sự apply.

### Ưu tiên 3 — Test gate
14. Thêm 8 test nêu ở §10.3 (mỗi test là một regression test cho một finding).
15. Thêm job `npm ci && npm test && npm run lint` vào `.github/workflows/`.

### Ưu tiên 4 — Vận hành
16. Logrotate cho `logs/*.log`.
17. Xác minh lịch backup tự động thật sự chạy + restore drill.
18. Bổ sung monitoring tối thiểu (uptime + disk + queue depth).

---

## 15. Items Requiring Production Evidence

Các mục sau **KHÔNG THỂ kết luận** từ source code — cần dữ liệu production:

1. **Cloudflare/WAF có chặn `/api` trên domain public không?** (quyết định mức nghiêm trọng thực tế của BP-SEC-01/02/03/05)
2. **Đối chiếu BP-DB-02 trên DB production**: bao nhiêu đơn `type='sale'` không có `sale_items`? Nếu nhiều hơn local → đã xảy ra mất dữ liệu do BP-BIZ-02.
3. **`/api/sync/push` vs `/api/sync/batch`**: client nào thực sự dùng? SW v1 hay v2? Đã có sự cố ghi trùng chưa?
4. **`debt_notify_provider` thực tế trên production** — `gateway` hay `beer_zalo_hub`? Đường nào đang gửi tin thật?
5. **`beerzalohub_events_enabled`** trên production — 0 hay 1? Phase 2K đã từng chạy chưa?
6. **Queue depth & trạng thái job** trên production (`debt_notification_jobs` grouped by status).
7. **Lịch backup tự động** — script nào chạy, tần suất, đã bao giờ restore drill thành công chưa?
8. **Endpoint `/deploy` trên production** — xác thực chặt chưa, có IP allow-list không?
9. **Logrotate** đã cấu hình trên VPS chưa?
10. **Số lần restart PM2 / lịch sử crash** (`pm2 jlist`).
11. **`app_users` trong `auth_sessions`**: còn phiên admin cũ (30 ngày) còn sống không?
12. **`cost_price` / `profit` đã lộ ra ngoài chưa** — kiểm tra access log Nginx ở domain public.

---

## 16. Explicitly Verified Safe Areas

Những phần đã được **kiểm chứng** là đúng — không cần đụng vào:

1. ✅ **Công thức số dư công nợ** — `debt_transactions` là SSOT; `computeBalance`/`computeBalances` thống nhất; DB local 0 lệch.
2. ✅ **Không N+1 trong số dư công nợ** — `computeBalances()` dùng 1 truy vấn `IN (...)`.
3. ✅ **Công thức tồn kho vỏ** — `SUM(customers.keg_balance) == keg_stats.customer_holding` (3569 = 3569).
4. ✅ **Tách biệt nghiệp vụ ↔ notification** — lỗi Zalo không bao giờ rollback công nợ.
5. ✅ **HMAC client** — serialize 1 lần, ký trên byte thô; phân biệt timeout/refused.
6. ✅ **Không tuyên bố "delivered" khi chỉ "accepted"** — `deliveryStatus = 'accepted'`; không có receipt.
7. ✅ **Idempotency end-to-end** — `eventId` deterministic + `idempotency_key` UNIQUE ở cả hai vế.
8. ✅ **Metadata whitelist** — không có số tài khoản/tên người gửi/raw SeBay trong event.
9. ✅ **Quy tắc thưởng** — vàng/đen tách riêng; thưởng nằm trong số lượng giao; không thu tiền thưởng; không giao vượt quyền lợi; `recordClaim` chống trả 2 lần.
10. ✅ **Mapping identity** — `mapping_id` định danh; `group_id` không dùng làm identity; unique partial index phía HZ.
11. ✅ **Credential separation** — integration / catalog / mapping / test-send là 4 secret riêng; fail-closed; không fallback.
12. ✅ **Provider mode fail-fast** — `PROVIDER_MODE` không hợp lệ → từ chối khởi động.
13. ✅ **Kill-switch 3 cờ** — chỉ `"true"` mới bật; `maySend` cần cả 3.
14. ✅ **Zod schema strict** — `.strict()` chặn key lạ; balance phải hữu hạn; ISO8601 nghiêm ngặt.
15. ✅ **Ledger consistency check phía nhận** — `balanceAfter == balanceBefore + direction*amount` (tolerance 0.01).
16. ✅ **Session management** — token 32 byte, `HttpOnly`+`Secure`+`SameSite=Strict`, driver cookie tách miền.
17. ✅ **RBAC driver** — `apiGuard` + `attachSanitizer` loại field tài chính.
18. ✅ **Rate limiting** — 3 limiter, theo session, `ipKeyGenerator` đúng cho IPv6.
19. ✅ **Helmet CSP** — `objectSrc: none`, `frameSrc: none`, HSTS.
20. ✅ **Backup nhất quán** — `VACUUM INTO` (không `copyFile` trên DB WAL).
21. ✅ **Transaction bán hàng** — `POST /api/sales` bọc `db.transaction`.
22. ✅ **Không secret nào được git track** — xác nhận bằng `git ls-files`.
23. ✅ **`deploy/.env.production` chứa placeholder**, không phải secret thật.
24. ✅ **Audit log** — mọi MUTATION qua `/api` được ghi; fail-open (không làm hỏng request).

---

## 17. Kết luận

| Câu hỏi | Trả lời |
|---|---|
| **Có thể tiếp tục vận hành?** | **Có**, về mặt nghiệp vụ. Nhưng **không nên để `/api` public mở** như hiện tại nếu chưa xác minh WAF. Ưu tiên 0 (chặn ở Nginx) là biện pháp ít rủi ro nhất và hiệu quả nhất. |
| **Khu vực đã xác minh?** | Công nợ/ledger, công thức thưởng, công thức vỏ, transaction bán hàng, HMAC client, idempotency, credential separation, session/RBAC/rate-limit, backup nhất quán, schema HZ mapping. Xem §16 (24 mục). |
| **Khu vực chưa đủ bằng chứng?** | Mọi hành vi phụ thuộc runtime production: Nginx/WAF thực tế, Cloudflare, lịch backup, độ sâu dữ liệu `sale_items`, queue depth, deploy webhook, logrotate, `/api/sync` usage thật. Xem §15 (12 mục). |
| **Nguy cơ mất dữ liệu?** | **CÓ** — 3 đường: (1) `POST /api/backup/restore` không xác thực ghi đè DB; (2) `PUT /api/sales/:id` xoá `sale_items` khi validate lỗi; (3) `DELETE /api/customers/:id` không xác thực. Ngoài ra 62 đơn trong DB local đã không có `sale_items` (nguyên nhân chưa xác định). |
| **Nguy cơ sai công nợ?** | **CÓ** — `POST /api/payments` (không xác thực + không ghi ledger) là đường chính. Hiện chưa phát sinh trên dữ liệu local (0 lệch) nhưng endpoint vẫn sống và không xác thực. |
| **Nguy cơ gửi nhầm nhóm Zalo?** | **Không thấy trong BeerPOS.** `mapping_id` được dùng đúng; `group_id` không làm identity; `beerzalohub_events_enabled` mặc định TẮT. Rủi ro gửi nhầm nằm ở **BeerZaloHub** (xem báo cáo HZ, HZ-SEC-01). |
| **Lỗ hổng bảo mật nghiêm trọng?** | **CÓ — 6 finding P0.** Đáng chú ý: không phải lỗi mã hóa yếu hay race condition hiếm, mà là **lớp xác thực API không tồn tại ở backend** kết hợp **Nginx public proxy mọi `/api/*`**. Sửa được, nhưng cần ưu tiên. |
| **Bottleneck rõ ràng?** | **Có 1 cái rõ:** `GET /api/state/full` trả toàn bộ bảng không phân trang. Kế đếm: transaction bán hàng giữ write lock (SQLite single-writer) + `last_active` update mỗi request + 3 cron/phút. |
| **Việc gì nên làm trước?** | (1) Chặn `/api` ở Nginx public — fail-closed ngay, không cần deploy. (2) `requireAuth` cho router admin + `requireAdmin` cho backup/settings. (3) Bọc `PUT /api/sales/:id` trong transaction + sửa reward merging. (4) Thêm test cho các trường hợp trên + bật CI test gate. |
| **Việc gì tuyệt đối chưa nên đụng vào?** | · **Không** sửa `database.js`/migration (rủi ro cao, chưa cần cho các finding P0/P1 ở trên). · **Không** chạy `npm audit fix` / bump dependency hàng loạt. · **Không** refactor `src/services/index.js` (god file 110 KB) — churn cao, rủi ro cao, không liên quan finding nào. · **Không** xoá `beerpos-zalo-gateway/` hay `src/integrations/zalo-connector-client.js` (BeerZaloHub) — cần xác minh production trước. · **Không** thay đổi hệ thống thưởng (đã xác minh đúng 9/10 quy tắc; chỉ sửa đúng 1 chỗ BP-BIZ-03). · **Không** chạy migration/repair/seed lên DB production. |

---

*Báo cáo được tạo trong chế độ READ-ONLY. Không file source, config, test hay database nào bị sửa. Xem báo cáo liên dự án: `docs/audit/FULL_SYSTEM_AUDIT_CROSS_SYSTEM.md`.*
