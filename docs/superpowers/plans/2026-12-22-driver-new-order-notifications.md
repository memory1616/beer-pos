# Driver new-order notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make new-order alerts reliably reach the driver on `giaohang.biatuoitayninh.store` both in-app (Socket.IO) and on a locked/closed phone (Web Push), and show missed orders when the driver reopens the app.

**Architecture:** Unify Web Push into the single `/sw.v2.js` service worker that already controls `/`, fix the driver push subscription handshake and honest UI status, guard server dispatch on a successful delivery record creation with non-blocking push, and add a client-side missed-order check on app open. No schema, framework, or deployment changes in this plan.

**Tech Stack:** Express, SQLite (Better-SQLite3), Socket.IO 4, Web Push (VAPID, `web-push`), vanilla JS, Service Worker, Dexie (untouched).

**Spec:** `docs/superpowers/specs/2026-12-22-driver-new-order-notifications-design.md`

## Global Constraints

- `.cursor/rules/design-system.mdc`: use existing tokens/classes only; no new hex colors, no out-of-scale font sizes or spacing; Be Vietnam Pro; `tabular-nums` (`ds-num`) for numbers; status with text/class; `npm run lint:ui` **is prohibited** by `.cursor/rules/visual-quality.mdc` — do not run it.
- `.cursor/rules/frontend-engineering.mdc`: Express + HTML in `views/`, CSS in `public/css/`, vanilla JS in `public/js/`; `localhost` is admin only; do not remove `{{DELIVERY_DATA}}`; do not disable service worker; 44px minimum tap targets; `:focus-visible` visible; shell widths from `design-system.css`.
- `AGENTS.md`: no changes to schema, migration, order/inventory/keg/debt/promotion/login/offline-sync logic; no deploy; do not read `.env` outside.
- Driver payload never includes `total`, `profit`, `cost_price`, `margin`.
- Fail-open: notification errors must never break `POST /api/sales`.
- `public/sw.v2.js` caching, offline queue, background sync, and version handling must remain unchanged except the new push listeners.
- UI text in Vietnamese; code comments may remain in Vietnamese as in the repo.

## Review Focus

- **Service worker scope conflict** — registering `/js/driver/push-sw.js` at `scope: '/'` fails with `SecurityError`; tests in Task 1 pin `sw.v2.js` handle `push`/`notificationclick` and `push.js` does not register `push-sw.js` or pass `scope: '/'`.
- **Notification click opens duplicate window** — `client.url.indexOf('/driver') === 0` is false on absolute URLs; Task 1 test pins `new URL(client.url).pathname` matching and `openWindow('/driver/giao-hang')`.
- **UI claims "Đang bật" with zero server subscriptions** — Task 2 makes `status()` report `enabled` only with server `devices > 0`, with a test pinning the contract.
- **VAPID rotation leaves dead subscriptions** — Task 2 key comparison/re-subscribe and Task 5 401/403 dead-subscription cleanup, with tests.
- **Order created but driver never sees delivery record / POST /api/sales stalls** — Task 4 pins `notifyAssignedDriver` return on `ensureRecord` failure and bounded push call, with test.
- **Rapid consecutive orders swallowed / missed while offline** — Task 3 saleId-keyed debounce and Task 6 missed-order `sale_id` set, with tests.

---

### Task 1: Unify Web Push listeners into `sw.v2.js` and remove `push-sw.js`

**Files:**
- Modify: `public/sw.v2.js` (append listeners after `fetch` handler, near end of file)
- Delete: `public/js/driver/push-sw.js`
- Modify: `docs/PUSH_NOTIFY_DRIVER.md:68`
- Test: `tests/driver-push.test.js` (append `describe('SW — Web Push统一')`)

**Interfaces:**
- Produces: `sw.v2.js` handles `push`, `notificationclick`, `pushsubscriptionchange`; notification `data` shape `{ type: 'order:assigned', saleId, customerName, customerAddress, customerPhone, kegs, liters, url }` (unchanged from `PushService.notifyNewOrder`).
- Consumes: `push.js` switches `SW_URL` in Task 2; `notify.js` already listens for `message` `{ type: 'push:click', data }`.

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('SW — Web Push trong sw.v2.js (không còn push-sw.js)', () => {
  const fs = require('fs');
  const path = require('path');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.v2.js'), 'utf8');

  test('sw.v2.js có push, notificationclick và pushsubscriptionchange', () => {
    expect(sw).toContain("self.addEventListener('push'");
    expect(sw).toContain("self.addEventListener('notificationclick'");
    expect(sw).toContain("self.addEventListener('pushsubscriptionchange'");
  });

  test('notificationclick so khớp pathname tuyệt đối và mở /driver/giao-hang', () => {
    expect(sw).toContain('new URL(client.url).pathname');
    expect(sw).not.toContain("client.url.indexOf('/driver') === 0");
    expect(sw).toContain("'/driver/giao-hang'");
  });

  test('push.js đăng ký /sw.v2.js, không đăng ký push-sw.js hay scope /', () => {
    const pushJs = fs.readFileSync(
      path.join(__dirname, '..', 'public', 'js', 'driver', 'push.js'), 'utf8'
    );
    expect(pushJs).not.toContain('push-sw.js');
    expect(pushJs).not.toContain("scope: '/'");
    expect(pushJs).toContain('/sw.v2.js');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "SW — Web Push" --coverage=false --forceExit --watchman=false`
Expected: FAIL (missing listeners in `sw.v2.js`, `push.js` still references `push-sw.js`).

- [ ] **Step 3: Implement `public/sw.v2.js` push listeners**

Append at end of `public/sw.v2.js` the `push`, `notificationclick`, and `pushsubscriptionchange` listeners ported from `public/js/driver/push-sw.js`, with `notificationclick` matching `new URL(client.url).pathname.startsWith('/driver')`, posting `{ type: 'push:click', data }`, calling `client.focus()`, and falling back to `self.clients.openWindow(data.url || '/driver/giao-hang')`. Keep `tag: order-<saleId>` from `payload.tag` and `renotify: true`, `requireInteraction: true`, `vibrate`, `actions`, `icon`, `badge` as in `push-sw.js`. Delete `public/js/driver/push-sw.js`. Update `docs/PUSH_NOTIFY_DRIVER.md:68` to `public/sw.v2.js`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "SW — Web Push" --coverage=false --forceExit --watchman=false`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add public/sw.v2.js public/js/driver/push-sw.js docs/PUSH_NOTIFY_DRIVER.md tests/driver-push.test.js
git commit -m "fix(driver-push): unify Web Push into sw.v2.js"
```

---

### Task 2: Fix push subscription lifecycle and honest UI status

**Files:**
- Modify: `public/js/driver/push.js`
- Modify: `public/js/driver/core.js:735-792`
- Test: `tests/driver-push.test.js` (append `describe('Client push — trạng thái thật & VAPID')`)

**Interfaces:**
- Consumes: `/sw.v2.js` from Task 1; `GET /api/push/vapid-key` → `{ publicKey, enabled }`; `GET /api/push/status` → `{ enabled, devices, lastUsedAt }`; `POST /api/push/subscribe` / `unsubscribe`.
- Produces: `window.DrvPush.status()` returns `Promise<{supported, permission, enabled, reason?}>`; `autoEnableIfGranted()` returns `Promise<void>`.

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('Client push — trạng thái thật & VAPID', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    require('path').join(__dirname, '..', 'public', 'js', 'driver', 'push.js'), 'utf8'
  );

  test('lưu và so sánh VAPID public key để phát hiện xoay khoá', () => {
    expect(src).toContain('drv_push_vapid_key');
    expect(src).toContain('getSubscription()');
    expect(src).toContain('unsubscribe()');
  });

  test('status() kiểm tra /api/push/status chứ không chỉ Notification.permission', () => {
    expect(src).toContain("'/api/push/status'");
    expect(src).toContain('devices');
    const idx = src.indexOf('function status(');
    const body = src.slice(idx, idx + 700);
    expect(body).toContain('Promise.resolve');
    expect(body).toContain('devices');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "Client push" --coverage=false --forceExit --watchman=false`
Expected: FAIL (no VAPID key storage or `/api/push/status` check).

- [ ] **Step 3: Implement `public/js/driver/push.js` and `core.js` toggle**

In `push.js`:
- `SW_URL = '/sw.v2.js?v=' + encodeURIComponent(window.APP_VERSION || '38')`;
- `VAPID_STORAGE_KEY = 'drv_push_vapid_key'`; `ensureServiceWorker()` uses `navigator.serviceWorker.getRegistration()` or `register(SW_URL)` without illegal `scope`, then `navigator.serviceWorker.ready`;
- `syncSubscription(publicKey)` fetches existing `pushManager.getSubscription()`; if none, or `localStorage.getItem(VAPID_STORAGE_KEY) !== publicKey`, unsubscribe existing (sending `/unsubscribe` for its endpoint) and resubscribe with `applicationServerKey`, then `sendToServer`, store `publicKey` in localStorage, return `{ ok: true }`;
- `enable()` calls `Notification.requestPermission()` then `fetchVapidKey()` then `syncSubscription(publicKey)`;
- `status()` returns a Promise: `{ supported, permission, enabled: permission === 'granted' && serverStatus.devices > 0, reason }`, fetching `/api/push/status` with Bearer token; if fetch fails, `enabled: false` with reason;
- `autoEnableIfGranted()` calls `syncSubscription(fetchVapidKey())` when `permission === 'granted'`, without re-prompting.

In `core.js:setupPushToggle`: make `render()` async (`await window.DrvPush.status()`); if `state.enabled`, button text `Đang bật` + hint `Đang bật — bạn sẽ nhận thông báo khi có đơn giao mới`; if `permission === 'granted'` but `!state.enabled`, button text `Kích hoạt lại` + hint `Cần đồng bộ lại thiết bị để nhận thông báo đẩy`, and click calls `DrvPush.enable()`; if `permission === 'default'`, button `Bật` + current hint; if `denied`, disabled `Đã chặn`. Ensure `btn.disabled = false` in `finally`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "Client push" --coverage=false --forceExit --watchman=false`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/driver/push.js public/js/driver/core.js tests/driver-push.test.js
git commit -m "fix(driver-push): sync real subscription state and VAPID rotation"
```

---

### Task 3: Fix in-app alert debounce and reconnect refetch

**Files:**
- Modify: `public/js/driver/notify.js:19,123-131`
- Modify: `public/js/realtime.js:291-295`
- Test: `tests/driver-push.test.js` (append `describe('Client notify — đơn liên tiếp & reconnect')`)

**Interfaces:**
- Consumes: `window.dispatchEvent(new CustomEvent('driver:order-assigned', { detail: data }))` from `realtime.js`.
- Produces: `DrvNotify.handleOrderAssigned(data)` dedupes by `data.saleId`, not by global 3s timer.

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('Client notify — đơn liên tiếp & reconnect', () => {
  const fs = require('fs');
  const path = require('path');
  const notify = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'driver', 'notify.js'), 'utf8'
  );
  const realtime = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'realtime.js'), 'utf8'
  );

  test('notify.js chặn trùng theo saleId, không chặn toàn cục 3 giây', () => {
    expect(notify).toContain('saleId');
    expect(notify).not.toMatch(/now - lastAlertAt < 3000/);
  });

  test('realtime.js reconnect gọi triggerRefetch', () => {
    const idx = realtime.indexOf("_socket.on('reconnect'");
    const body = realtime.slice(idx, idx + 300);
    expect(body).toContain('triggerRefetch(');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "Client notify" --coverage=false --forceExit --watchman=false`
Expected: FAIL (global 3s debounce and no refetch on reconnect).

- [ ] **Step 3: Implement notify.js and realtime.js changes**

In `notify.js`: replace `var lastAlertAt = 0;` with `var alertedSaleIds = new Set();` and a bounded ring (delete oldest when size > 100); in `handleOrderAssigned(data)`, compute `key = data && data.saleId != null ? 'sale:' + data.saleId : null`; if key exists, skip dedupe only when `key` is null (no saleId), otherwise if `alertedSaleIds.has(key)` return; add `key` and bound set before showing banner/audio/vibrate/toast.

In `realtime.js:_socket.on('reconnect')`: keep `bcastSend('force-refetch', { entities: ['all'] })` and add `triggerRefetch(['orders', 'deliveries', 'sales'])`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "Client notify" --coverage=false --forceExit --watchman=false`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/driver/notify.js public/js/realtime.js tests/driver-push.test.js
git commit -m "fix(driver-notify): dedupe by saleId and refetch on reconnect"
```

---

### Task 4: Guard notification dispatch on delivery record creation and make push non-blocking

**Files:**
- Modify: `routes/api/sale-handlers/shared.js:160-201`
- Test: `tests/driver-push.test.js` (append `describe('Backend — điều kiện báo đơn')`)

**Interfaces:**
- Consumes: `DeliveryService.ensureRecord(saleId, driverUsername)` returns `{ success: true, delivery, created }` or `{ success: false, error, code? }`.
- Produces: `notifyAssignedDriver(saleId, driverUsername)` returns early when `ensureRecord` fails; push call bounded by `PUSH_TIMEOUT_MS = 3000` via `Promise.race`.

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('Backend — điều kiện báo đơn', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    require('path').join(__dirname, '..', 'routes', 'api', 'sale-handlers', 'shared.js'), 'utf8'
  );

  test('không emit socket/push khi ensureRecord thất bại', () => {
    const idx = src.indexOf('async function notifyAssignedDriver');
    const body = src.slice(idx, idx + 2600);
    expect(body).toContain('ensured.success');
    const emitIdx = body.indexOf('emitOrderAssigned');
    const guardIdx = body.indexOf('ensured.success');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(emitIdx);
  });

  test('push có giới hạn thời gian, không chặn POST /api/sales', () => {
    expect(src).toContain('PUSH_TIMEOUT_MS');
    expect(src).toContain('Promise.race');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "Backend — điều kiện" --coverage=false --forceExit --watchman=false`
Expected: FAIL (no `ensured.success` guard, no timeout).

- [ ] **Step 3: Implement guard and timeout in `shared.js`**

Add `const PUSH_TIMEOUT_MS = 3000;` near `notifyAssignedDriver`. Capture `const ensured = DeliveryService.ensureRecord(saleId, driverUsername);`. On `!ensured || !ensured.success`, log error with `saleId`, `driverUsername`, `error: ensured?.error` and `return;` before socket emission. Wrap `PushService.notifyNewOrder({ driverUsername, ...payload })` in `Promise.race([call, new Promise((_, reject) => setTimeout(() => reject(new Error('Push timeout')), PUSH_TIMEOUT_MS))])` with `clearTimeout` in `finally` and existing catch logging. Do not change payload or socket emission.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "Backend — điều kiện" --coverage=false --forceExit --watchman=false`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add routes/api/sale-handlers/shared.js tests/driver-push.test.js
git commit -m "fix(driver-push): guard delivery record and bound push latency"
```

---

### Task 5: Improve `PushService` delivery options and dead-subscription cleanup

**Files:**
- Modify: `src/services/PushService.js:240-270`
- Test: `tests/driver-push.test.js` (append `describe('PushService — ưu tiên & dọn subscription chết')`)

**Interfaces:**
- Consumes: `webpush.sendNotification(subscription, payload, options)`.
- Produces: `sendToSubscription` uses `{ TTL: 86400, Urgency: 'high' }`; HTTP 401/403/404/410 marks dead via `markDead(row.endpoint, ...)`.

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('PushService — ưu tiên & dọn subscription chết', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    require('path').join(__dirname, '..', 'src', 'services', 'PushService.js'), 'utf8'
  );

  test('sendNotification dùng TTL 1 ngày và Urgency high', () => {
    const idx = src.indexOf('function sendToSubscription');
    const body = src.slice(idx, idx + 600);
    expect(body).toContain('TTL: 86400');
    expect(body).toContain("Urgency: 'high'");
  });

  test('HTTP 401/403 cũng đánh dấu subscription chết', () => {
    expect(src).toMatch(/status === 401 \|\| status === 403 \|\| status === 404 \|\| status === 410/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "PushService — ưu tiên" --coverage=false --forceExit --watchman=false`
Expected: FAIL (TTL 3600, no Urgency, only 404/410 dead).

- [ ] **Step 3: Implement `PushService.js` changes**

Change options to `{ TTL: 86400, Urgency: 'high' }`. Extend dead-status condition to include `401` and `403`, passing `HTTP ${status}` to `markDead`. Leave 429 and other errors as transient `failure_count++`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "PushService — ưu tiên" --coverage=false --forceExit --watchman=false`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/PushService.js tests/driver-push.test.js
git commit -m "fix(driver-push): high urgency push and clean invalid VAPID subscriptions"
```

---

### Task 6: Missed-order detection on Driver Portal open

**Files:**
- Modify: `public/js/driver/core.js` (add `checkMissedOrders()` near `loadNotifyModules`, call after driver session loaded and on `visibilitychange` / `online`)
- Test: `tests/driver-push.test.js` (append `describe('Client — đơn bỏ lỡ khi mở lại app')`)

**Interfaces:**
- Consumes: `GET /api/driver/deliveries?date=<today>` returns `{ deliveries: [{ sale_id, status, created_at, ... }] }`; `DrvNotify.handleOrderAssigned(data)` from Task 3.
- Produces: `window.DrvCheckMissedOrders()` function; `localStorage` key `drv_seen_delivery_ids` (JSON array of up to 300 `sale_id`s).

- [ ] **Step 1: Write the failing test**

Append to `tests/driver-push.test.js`:

```javascript
describe('Client — đơn bỏ lỡ khi mở lại app', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    require('path').join(__dirname, '..', 'public', 'js', 'driver', 'core.js'), 'utf8'
  );

  test('có cơ chế kiểm tra đơn mới bỏ lỡ dựa trên tập sale_id đã thấy', () => {
    expect(src).toContain('drv_seen_delivery_ids');
    expect(src).toContain('checkMissedOrders');
    expect(src).toContain('driver:order-assigned');
    expect(src).toContain('visibilitychange');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/driver-push.test.js -t "đơn bỏ lỡ" --coverage=false --forceExit --watchman=false`
Expected: FAIL (no missed-order check).

- [ ] **Step 3: Implement `checkMissedOrders()` in `core.js`**

Add an async `checkMissedOrders()` that runs only when a driver session exists and not on login page: read `localStorage.getItem('drv_seen_delivery_ids')` as a JSON array of `sale_id`s; if absent, seed it with the current `PENDING` `sale_id` list from `GET /api/driver/deliveries?date=<today>` and return without alerting (avoid replaying old orders); fetch the same endpoint on subsequent calls, take `PENDING` deliveries whose `sale_id` is not in the seen set, and for each dispatch `window.dispatchEvent(new CustomEvent('driver:order-assigned', { detail: { saleId: row.sale_id, customerName: row.customer_name || null, customerAddress: row.customer_address || null, customerPhone: row.customer_phone || null, kegs: row.expected_kegs || 0, liters: row.expected_liters || 0 } }))`; persist `seen ∪ new` capped at 300 IDs (only when fetch succeeded). Call `checkMissedOrders()` after login/init and on `visibilitychange` (when visible) and `online`. Export as `window.DrvCheckMissedOrders`. Do not add new APIs, tables, or touch order/delivery business logic.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/driver-push.test.js -t "đơn bỏ lỡ" --coverage=false --forceExit --watchman=false`
Expected: PASS (1 test).

- [ ] **Step 5: Commit**

```bash
git add public/js/driver/core.js tests/driver-push.test.js
git commit -m "fix(driver-push): alert missed orders when driver reopens app"
```

---

### Task 7: Full verification

**Files:** none

- [ ] **Step 1: Run focused Jest suites**

Run: `npx jest tests/driver-push.test.js tests/realtime-keg-sync.test.js tests/auto-dispatch.test.js tests/driver-portal.test.js --coverage=false --forceExit --watchman=false`
Expected: ALL PASS.

- [ ] **Step 2: Run design system token/contrast tests**

Run: `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
Expected: ALL PASS.

- [ ] **Step 3: Verify JS syntax of modified client/server files**

Run: `node --check public/sw.v2.js && node --check public/js/driver/push.js && node --check public/js/driver/notify.js && node --check public/js/driver/core.js && node --check public/js/realtime.js && node --check routes/api/sale-handlers/shared.js && node --check src/services/PushService.js`
Expected: exit 0, no syntax errors.

- [ ] **Step 4: Review diff**

Run: `git status --short && git diff --stat`
Expected: only files listed in Tasks 1–6 plus `docs/superpowers/specs/2026-12-22-driver-new-order-notifications-design.md` and this plan.

- [ ] **Step 5: Commit plan & spec (if not yet committed)**

```bash
git add docs/superpowers/specs/2026-12-22-driver-new-order-notifications-design.md docs/superpowers/plans/2026-12-22-driver-new-order-notifications.md
git commit -m "docs: driver notification fix design and plan"
```
