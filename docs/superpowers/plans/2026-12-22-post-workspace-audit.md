# Kế hoạch triển khai Ổn định sau rà soát workspace

> **Dành cho worker:** Bắt buộc dùng `superpowers:subagent-driven-development` (khuyến nghị) hoặc `superpowers:executing-plans` để thực hiện từng task. Các bước dùng cú pháp checkbox (`- [ ]`).

**Goal:** Giảm rủi ro theo thứ tự thực tế: thu hẹp `/api/sync/*`, ghi rõ trạng thái production sau CP10/CP11, chốt hướng location share là map-only, và đóng wildcard CORS/Socket.IO mà không đổi logic nghiệp vụ không liên quan.

**Architecture:** Giữ nguyên Express + HTML/CSS/JS thuần. `/api/sync/*` vẫn là prefix public cho PWA/offline nhưng các thao tác ghi tồn kho/vỏ/công nợ bị chặn hoặc đi qua service có transaction. Không thêm route gửi Zalo mới; xoá phần backend location share không còn đường gọi và cập nhật spec/plan cho khớp UI “Xem vị trí”. Bổ sung một tài liệu trạng thái production có ngày/thứ tự nguồn rõ ràng. Cấu hình CORS và Socket.IO dùng allowlist thay vì `*`.

**Tech Stack:** Express 4, Socket.IO 4, Jest, commonjs, HTML/CSS/JS thuần.

**Spec:** `docs/superpowers/specs/2026-12-22-post-workspace-audit-design.md`

## Global Constraints

- Không đổi schema hay migration mới; không đổi API bán hàng, kho, vỏ, công nợ, khuyến mãi, preorder, delivery hay service worker ngoài phần bắt buộc để thu hẹp `/api/sync/*` ở Task 1.
- Không bật Zalo OA, không khôi phục OmniCall/fallback CP11, không deploy, không đọc `.env` hay secret.
- Không dùng dữ liệu khách thật trong ảnh audit; nếu đổi UI thì dùng dữ liệu giả.
- Nếu đổi UI, chạy `npm run lint:ui`; dùng token/class có sẵn, nút/tối thiểu 44px và `:focus-visible`.
- Mọi endpoint quản trị đi qua `middleware/api-gate.js`; localhost là chế độ admin.

## Review Focus

- `/api/sync/*` có thể gửi `product`, `payment` hoặc `keg_transaction` từ client không có phiên → phải bị từ chối, không đổi `products.stock`, `debt_transactions`, `customers.keg_balance`.
- `POST /api/customers/:id/share-location-zalo` → trả 404 sau khi mount location-share router bị gỡ, không tạo job. Test trong Task 3.
- `GET /api/customers/:id` → vẫn trả dữ liệu khách sau khi gỡ mount; không bị route param nuốt. Test trong Task 3.
- Nút “Xem vị trí” → vẫn là một hành động duy nhất, mở Google Maps, không gọi API gửi Zalo. Test trong Task 3.
- Origin không có trong allowlist → không phát `Access-Control-Allow-Origin`, không phải `*`. Test trong Task 4.
- Socket.IO handshakes từ origin không được phép → bị từ chối, không phải `origin: '*'`. Test trong Task 4.
- Tài liệu production → phải ghi ngày, nguồn CP10/CP11 và trỏ từ `CACH_VAN_HANH.md` mà không xoá nội dung cũ. Kiểm tra bằng `git diff --check` và đọc lại trong Task 2.

---

### Task 1: Thu hẹp `/api/sync/*`

**Files:**
- Modify: `middleware/api-gate.js:52-54`
- Modify: `routes/api/sync.js:660`, `routes/api/sync.js:902`, `routes/api/sync.js:965`, `routes/api/sync.js:991`
- Test: `tests/security/bp-sync-write-guard.test.js` (tạo mới)

**Interfaces:**
- Consumes: `PUBLIC_API_PREFIXES` chứa `/api/sync`; các hàm `applySaleChange`, `applyProductChange`, `applyPaymentChange`, `applyKegTransactionChange`.
- Produces: request không có phiên tới `/api/sync/push` với `product`, `payment`, `keg_transaction` bị từ chối mà không ghi DB. Request bán hàng giữ lại chỉ được chấp nhận khi service áp dụng đủ kho và công nợ trong transaction.

- [ ] **Step 1: Viết test chặn ghi lõi**

Tạo `tests/security/bp-sync-write-guard.test.js`, mount router sync theo cách `tests/security/bp-sec-04-sync-whitelist.test.js` đang dùng. Với mỗi entity `product`, `payment`, `keg_transaction`: gửi payload tối thiểu hợp lệ tới `/api/sync/push` không có session và assert `status` không phải 2xx; đọc DB và assert bảng tương ứng không đổi.

```js
expect([401, 403, 422]).toContain(res.status);
expect(productStockBefore).toBe(productStockAfter);
expect(debtLedgerCountBefore).toBe(debtLedgerCountAfter);
expect(kegBalanceBefore).toBe(kegBalanceAfter);
```

- [ ] **Step 2: Chạy test để xác nhận lỗi hiện tại**

Run: `npx jest tests/security/bp-sync-write-guard.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL vì các nhánh `apply*` hiện ghi DB.

- [ ] **Step 3: Chặn các nhánh ghi lõi**

Trong `routes/api/sync.js`, thêm guard đầu mỗi hàm `applyProductChange`, `applyPaymentChange`, `applyKegTransactionChange`: từ chối khi không có session/admin hoặc khi entity không nằm trong whitelist an toàn còn lại. Với `applySaleChange`, chỉ giữ đường có đủ `sale_items` và đi qua service transaction hiện có; nếu thiếu dữ liệu thì trả lỗi rõ ràng thay vì ghi nửa vời. Không thêm schema/migration mới.

- [ ] **Step 4: Chạy lại test và regression sync**

Run: `npx jest tests/security/bp-sync-write-guard.test.js tests/security/bp-sec-04-sync-whitelist.test.js tests/business/b6-1-sync-sale-integrity.test.js tests/business/bp-sync-02-closed.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add middleware/api-gate.js routes/api/sync.js tests/security/bp-sync-write-guard.test.js
git commit -m "fix: block public sync writes to core inventory and debt"
```

---

### Task 2: Tài liệu trạng thái production

**Files:**
- Create: `docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md`
- Modify: `docs/ops/CACH_VAN_HANH.md` (thêm một dòng trỏ tới tài liệu mới ở đầu)
- No test file: đây là thay đổi tài liệu, kiểm chứng bằng diff và đối chiếu nguồn.

**Interfaces:**
- Consumes: `docs/ops/CACH_VAN_HANH.md`, `D:\BeerZaloHub\docs\operations\CP10_9_PRODUCTION_CUTOVER_REPORT.md`, `D:\BeerZaloHub\docs\operations\CP10_CUTOVER_APPROVAL.md`, `src/services/notify/provider/index.js`.
- Produces: một tài liệu duy nhất nêu provider `beer_zalo_hub`, CP11 đã gỡ OmniCall/fallback, cổng 3000/3280/3292, worker on, catalog/mapping parity, 21 job OmniCall cần đối soát tay, CP10.10 chưa có chữ ký hoàn chỉnh. Không ghi secret, số điện thoại hay tên khách thật.

- [ ] **Step 1: Tạo tài liệu trạng thái**

Tạo `docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md` với các mục: `Phạm vi và thứ tự nguồn`, `Provider và dịch vụ đang chạy`, `Thông báo và mapping`, `Backup/DR`, `Hạng mục còn mở`, `Không làm`. Mỗi dòng sự kiện phải có đường dẫn nguồn tương đối hoặc tuyệt đối của repo tương ứng.

- [ ] **Step 2: Thêm dòng trỏ ở đầu `CACH_VAN_HANH.md`**

Dòng đầu sau tiêu đề: `> Cập nhật trạng thái hiện tại: [TRANG_THAI_PRODUCTION_2026-12-22.md](TRANG_THAI_PRODUCTION_2026-12-22.md). Bài viết này giữ nguyên làm hồ sơ ngày 16/12/2026.` Không sửa các mục khác.

- [ ] **Step 3: Kiểm chứng**

Run: `git diff --check`
Expected: exit 0, không có whitespace error. Đọc lại hai file và đảm bảo không có secret/số điện thoại/tên khách thật.

- [ ] **Step 4: Commit**

```bash
git add docs/ops/TRANG_THAI_PRODUCTION_2026-12-22.md docs/ops/CACH_VAN_HANH.md
git commit -m "docs: record current production state after CP10 CP11"
```

---

### Task 3: Chốt location share theo hướng map-only

**Files:**
- Modify: `views/customer-detail.html` (đã đúng một nút “Xem vị trí”; giữ nguyên nếu không cần chỉnh)
- Modify: `routes/api/customers.js` (gỡ mount `customerLocationShare`)
- Modify: `src/services/notify/NotificationJobService.js` (gỡ `LOCATION_SHARE`)
- Delete: `routes/api/customerLocationShare.js`, `src/services/notify/CustomerLocationShareService.js`, `tests/notify/customer-location-share.test.js`, `tests/notify/customer-location-share-auth.test.js`, `tests/notify/customer-location-share-api.test.js`, `tests/customer-location-share-view.test.js`
- Modify: `docs/superpowers/specs/2026-12-20-customer-location-zalo-design.md`, `docs/superpowers/plans/2026-12-20-customer-location-zalo.md` (đánh dấu superseded bởi thiết kế 2026-12-22)
- Test: `tests/customer-location-share-view.test.js` trước khi xoá, sau đó thay bằng test giữ hành vi map-only trong cùng task hoặc test view có sẵn nếu phù hợp.

**Interfaces:**
- Consumes: `views/customer-detail.html:2962` nút `#btnShareLocation`, hàm `shareLocationZalo()`, mount trong `routes/api/customers.js`.
- Produces: một nút “Xem vị trí” mở Google Maps; `POST /api/customers/:id/share-location-zalo` không còn tồn tại; `GET /api/customers/:id` vẫn hoạt động; không còn `location_share` trong `JOB_EVENT_TYPES`.

- [ ] **Step 1: Viết test cho hành vi map-only trước khi dọn**

Trong `tests/customer-location-share-view.test.js`, giữ các assertion hiện tại và bổ sung:

```js
expect(html).not.toMatch(/fetch\([\s\S]{0,300}share-location-zalo/);
expect(html).not.toMatch(/enqueueJob\([\s\S]{0,300}location_share/);
```

- [ ] **Step 2: Chạy test để xác nhận trạng thái hiện tại phù hợp**

Run: `npx jest tests/customer-location-share-view.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS. Nếu FAIL, chỉ sửa view đúng hành vi “Xem vị trí”, không bổ sung gửi Zalo.

- [ ] **Step 3: Gỡ mount route và service**

Trong `routes/api/customers.js`, xoá dòng `router.use('/:id/share-location-zalo', ...)`. Xoá hai file service/route và ba file test API/service/auth theo danh sách Files. Trong `NotificationJobService.js`, xoá key `LOCATION_SHARE` và các nhánh đặc biệt chỉ phục vụ location share, nhưng giữ nguyên xử lý `KEG_LOST` và payment.

- [ ] **Step 4: Thêm test route không còn tồn tại**

Tạo `tests/customer-location-route-removed.test.js` với supertest mount `routes/api/customers.js` trong app test có session ADMIN:

```js
expect(await request(app).post('/api/customers/1/share-location-zalo').set(ADMIN)).toHaveProperty('status', 404);
expect(await request(app).get('/api/customers/1').set(ADMIN)).not.toHaveProperty('status', 404);
```

Chạy: `npx jest tests/customer-location-route-removed.test.js tests/customer-location-share-view.test.js tests/security/bp-sec-01-api-gate.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Cập nhật tài liệu thiết kế cũ**

Thêm dòng đầu vào hai file `2026-12-20-*.md`: `> SUPERSEDED ngày 2026-12-22 bởi docs/superpowers/specs/2026-12-22-post-workspace-audit-design.md. UI chốt ở chế độ “Xem vị trí”, không tự gửi Zalo.` Không xoá nội dung cũ.

- [ ] **Step 6: Commit**

```bash
git add -A routes/api/customers.js src/services/notify/NotificationJobService.js views/customer-detail.html tests/customer-location-route-removed.test.js tests/customer-location-share-view.test.js docs/superpowers
git rm routes/api/customerLocationShare.js src/services/notify/CustomerLocationShareService.js tests/notify/customer-location-share.test.js tests/notify/customer-location-share-auth.test.js tests/notify/customer-location-share-api.test.js
git commit -m "refactor: keep customer location as map-only action"
```

---

### Task 4: Đóng wildcard CORS và Socket.IO

**Files:**
- Modify: `server.js:138-144`
- Modify: `src/socket/socketServer.js:161-162`
- Test: `tests/security/bp-sec-07-cors.test.js` (cập nhật nếu cần), `tests/socket-auth.test.js`, `tests/socket-auth-integration.test.js`

**Interfaces:**
- Consumes: `process.env.ALLOWED_ORIGINS` (danh sách phân tách dấu phẩy) và `createCorsMiddleware(allowedOrigins)`.
- Produces: request có `Origin` nằm trong allowlist → có header CORS; request có Origin lạ hoặc không có cấu hình → không có `Access-Control-Allow-Origin: *`. Socket.IO handshake dùng cùng allowlist thay vì `*`.

- [ ] **Step 1: Viết/strengthen test CORS**

Trong `tests/security/bp-sec-07-cors.test.js`, thêm hai assertion:

```js
const allowed = await request(app).get('/api/health').set('Origin', 'https://admin.biatuoitayninh.store');
expect(allowed.headers['access-control-allow-origin']).toBe('https://admin.biatuoitayninh.store');

const denied = await request(app).get('/api/health').set('Origin', 'https://evil.example');
expect(denied.headers['access-control-allow-origin']).toBeUndefined();
```

Nếu route `/api/health` không tồn tại trong app test, dùng route public đã có trong file test này; không thêm route production mới.

- [ ] **Step 2: Chạy test để xác nhận lỗi hiện tại**

Run: `npx jest tests/security/bp-sec-07-cors.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL ở assertion origin lạ vì code hiện phát `*`.

- [ ] **Step 3: Sửa CORS middleware**

Trong `server.js`, giữ `allowedOrigins` là mảng đã trim. Truyền vào middleware sao cho khi danh sách rỗng hoặc origin không khớp, middleware **không** ghi header `Access-Control-Allow-Origin`. Không đổi các header bảo mật khác.

- [ ] **Step 4: Chạy lại test CORS**

Run: `npx jest tests/security/bp-sec-07-cors.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Đóng Socket.IO origin**

Trong `src/socket/socketServer.js`, thay `origin: '*'` bằng danh sách origin được phép từ cùng nguồn cấu hình; khi không có cấu hình, socket chỉ chấp nhận same-origin/loopback theo cách test hiện có cho phép. Không nới quyền cho driver/admin trái phép.

- [ ] **Step 6: Chạy test socket**

Run: `npx jest tests/socket-auth.test.js tests/socket-auth-integration.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS. Nếu test cũ giả định `*`, cập nhật test theo hành vi mới nhưng không nới production về `*`.

- [ ] **Step 7: Commit**

```bash
git add server.js src/socket/socketServer.js tests/security/bp-sec-07-cors.test.js tests/socket-auth.test.js tests/socket-auth-integration.test.js
git commit -m "fix: replace wildcard cors and socket origins with allowlist"
```

---

### Task 5: Kiểm chứng cuối

**Files:** không đổi production code; chỉ kiểm chứng.

**Interfaces:**
- Consumes: output của Task 1-4.
- Produces: bằng chứng lệnh chạy và kết quả để báo cáo.

- [ ] **Step 1: Chạy lint UI và test design system**

Run: `npm run lint:ui`
Expected: exit 0.

Run: `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 2: Chạy test nhóm bị ảnh hưởng**

Run: `npx jest tests/security tests/socket-auth.test.js tests/socket-auth-integration.test.js tests/business/b6-1-sync-sale-integrity.test.js tests/business/bp-sync-02-closed.test.js tests/customer-location-route-removed.test.js tests/customer-location-share-view.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 3: Kiểm tra diff**

Run: `git diff --check && git status --short`
Expected: `git diff --check` exit 0; danh sách file trùng đúng Tasks 1-4, không có file secret hay database thật.

- [ ] **Step 4: Báo cáo**

Gửi bảng gồm: lệnh đã chạy, số test PASS/FAIL, file đã đổi/xoá/thêm, và nhắc rằng chưa chạy full 2468-test suite hoặc deploy nếu chưa thực hiện.
