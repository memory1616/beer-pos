# Driver new-order notifications — design

Date: 2026-12-22

## Problem

Production diagnostics on `giaohang.biatuoitayninh.store`:
- `push_enabled = '1'`, VAPID keypair exists, Socket.IO emits `order:assigned` successfully (`[WS] order:assigned emitted {"driver":"giaohang01","saleId":1354}`).
- `push_subscriptions` has **0 rows**.
- `push_notifications` has 234 records (Nov 13 – Dec 22, 2026), **100% failed** with `Tài xế chưa bật thông báo`.
- Therefore driver currently only gets in-app Socket.IO alert while the tab is open; nothing reaches a locked phone / closed app.

Root causes:
1. `public/js/driver/push.js` registers `/js/driver/push-sw.js` with `scope: '/'`, which browsers reject (`SecurityError`) without `Service-Worker-Allowed: /`.
2. The page is controlled by `/sw.v2.js` (registered by `public/js/layout.js`), which has no `push` or `notificationclick` listener. Even a valid subscription would be controlled by the wrong SW.
3. `public/js/driver/core.js` derives push state from `Notification.permission` only, so UI can say "Đang bật" when no subscription exists on the server.
4. `public/js/driver/push-sw.js` checks `client.url.indexOf('/driver') === 0` against an absolute URL → always false → notificationclick opens a duplicate window.
5. `routes/api/sale-handlers/shared.js` emits notification even if `DeliveryService.ensureRecord()` returned `{ success: false }`, and `await PushService.notifyNewOrder(...)` blocks `POST /api/sales` on `web-push` network calls with no timeout.
6. `public/js/driver/notify.js` debounces all alerts by 3 seconds globally → second order within 3s is swallowed.
7. `public/js/realtime.js` on `reconnect` broadcasts to other tabs but does not call `triggerRefetch()` on the current tab.

## Goals

- Make Web Push actually reach the driver phone when the app is closed, backgrounded, or locked, on Android Chrome and iOS 16.4+ Home Screen PWA.
- Keep Socket.IO as the instant in-app layer, with honest UI state reflecting real server subscription.
- Ensure every order assigned to a driver produces exactly one alert, and no alert is emitted for an order that doesn't exist in the driver's delivery list.
- Allow the driver to see missed orders when reopening the app after being offline, even if push delivery failed.
- Do not change order, inventory, keg, debt, promotion, sync, IndexedDB or service-worker caching logic.

## Non-goals

- No native mobile app, FCM/APNs direct integration, or Zalo fallback in this change. Web Push (VAPID) + Socket.IO are sufficient once fixed; Zalo fallback can be a separate follow-up if needed.
- No new framework, Tailwind, React, or redesign of the driver portal UI.
- No changes to `sales`, `delivery_records`, `push_subscriptions` schema or VAPID keys (existing keys stay valid).
- No deployment in this task; deployment and device verification happen separately on `beer-server`.

## Constraints

- Follow `.cursor/rules/design-system.mdc`, `.cursor/rules/frontend-engineering.mdc`, `.cursor/rules/visual-quality.mdc`, `AGENTS.md`.
- UI text in Vietnamese; no new hex colors; keep Be Vietnam Pro and `tabular-nums` (`ds-num`).
- Minimal tap target 44px, `:focus-visible` visible.
- Do not run `npm run lint:ui` (prohibited by `.cursor/rules/visual-quality.mdc`).
- `public/sw.v2.js` caching/background-sync behaviour must remain untouched except adding push handlers.
- Payload to driver must never include financial fields (`total`, `profit`, `cost_price`, `margin`).
- Fail-open: notification errors must never break `POST /api/sales`.

## Approaches considered

1. **Unify Web Push into `sw.v2.js` (chosen).** Add `push`, `notificationclick`, and `pushsubscriptionchange` handlers to the single service worker that already controls `/`, delete the competing `push-sw.js` registration (and repurpose `push-sw.js` as a thin no-op or remove its references), fix `push.js` subscription lifecycle and UI status, fix delivery guard / non-blocking push / debounce / reconnect refetch, and add a "missed orders" check on driver app open. Smallest change, reuses existing VAPID + DB + admin UI, removes the SW scope conflict entirely.
2. **Keep separate `push-sw.js` with `Service-Worker-Allowed: /`.** Requires header changes and still leaves two service workers competing on scope `/` with undefined control precedence. Rejected.
3. **Zalo fallback via BeerZaloHub.** Extends the personal Zalo bridge with a new `DRIVER_NEW_ORDER` event and driver-group mapping; larger cross-repo change with manual mapping overhead. Deferred until Web Push is verified on real devices.

## Chosen design

### Single Service Worker

`public/sw.v2.js` gains three listeners at the bottom of the file (after the `fetch` handler), using the same notification options previously in `push-sw.js`:
- `push`: parse `event.data.json()` (fallback to text), call `registration.showNotification(title, options)` with `tag: order-<saleId>`, `renotify: true`, `requireInteraction: true`, `vibrate`, `data`, `actions` (`open`, `dismiss`), `icon: '/icon-192.png'`, `badge: '/icon-192.png'`.
- `notificationclick`: close notification; ignore `dismiss`; `matchAll({ type: 'window', includeUncontrolled: true })`, select client whose `new URL(client.url).pathname.startsWith('/driver')`, `client.postMessage({ type: 'push:click', data })`, `client.focus()`; else `clients.openWindow(data.url || '/driver/giao-hang')`.
- `pushsubscriptionchange`: log only (client re-subscribes on next load).

`public/js/driver/push.js` switches `SW_URL` to `/sw.v2.js?v=<APP_VERSION>` (or uses `navigator.serviceWorker.getRegistration()` / `ready` and never registers a second SW), removes the illegal `scope: '/'` call, and stores the VAPID public key in `localStorage` (`drv_push_vapid_key`) to detect key rotation: if existing subscription's key differs from server key, unsubscribe + resubscribe. `status()` becomes async/promise-based and returns `enabled` only when `Notification.permission === 'granted'` **and** server `GET /api/push/status` reports `devices > 0`; `core.js` setupPushToggle uses that. `autoEnableIfGranted()` runs when permission is granted but no valid subscription exists, calling `enable()` (without re-prompting permission).

`public/js/driver/push-sw.js` is deleted and its documentation reference in `docs/PUSH_NOTIFY_DRIVER.md` updated to `public/sw.v2.js`. Express already serves `/sw.v2.js` with `no-store` and `Service-Worker-Allowed` is not needed because `/sw.v2.js` is at root.

### Server delivery guard and non-blocking push

`routes/api/sale-handlers/shared.js:notifyAssignedDriver`:
- `const ensured = DeliveryService.ensureRecord(saleId, driverUsername);` — if `!ensured || !ensured.success`, log error and **return** before emitting socket or push.
- Wrap `PushService.notifyNewOrder` in `Promise.race([..., timeout])` (e.g. 3s) or fire-and-forget with `.catch(...)` so `await notifyAssignedDriver` cannot stall `POST /api/sales`.

`src/services/PushService.js:sendToSubscription`:
- Add `Urgency: 'high'` and `TTL: 86400` (1 day) to `webpush.sendNotification` options for Android Doze / Chrome background freeze.
- Treat HTTP 401/403 as dead subscription (same as 404/410) so invalid VAPID keys don't leave permanently dead rows.

### Alerts and missed orders

- `public/js/driver/notify.js`: replace global 3-second debounce with a `Set` of `saleId`s (bounded to last 100 IDs) so two different orders in quick succession both alert, while duplicate delivery of the same `saleId` is suppressed.
- `public/js/realtime.js`: on `reconnect`, call `triggerRefetch(['orders', 'deliveries', 'sales'])` in addition to `bcastSend`.
- Missed-orders check: after driver portal loads (`core.js` init / `visibilitychange` / `online`), fetch `GET /api/driver/deliveries?date=today` (or reuse existing `DrvSync` refresh result) and compare the `sale_id`s of `PENDING` deliveries against a bounded local set of previously seen IDs (`localStorage` key `drv_seen_delivery_ids`, up to 300 IDs). First run seeds the set with current `PENDING` IDs without alerting (avoid replaying old orders); any later new `PENDING` `sale_id` not in the set dispatches `driver:order-assigned` for each with sanitized fields from the delivery row (`sale_id`, `customer_name`, `customer_address`, `customer_phone`, `expected_kegs`, `expected_liters`), then persists the union. This requires no new DB table or endpoint, and avoids browser/server clock skew since `/api/driver/deliveries` does not expose `created_at`/`updated_at`.

## Test plan

- `tests/driver-push.test.js` additions:
  - `sw.v2.js` source contains `self.addEventListener('push'` and `notificationclick`, and uses `new URL(client.url).pathname` (not `client.url.indexOf('/driver') === 0`).
  - `push.js` source registers `/sw.v2.js` (not `/js/driver/push-sw.js`) and does not pass `scope: '/'`.
  - `push.js` stores/compares VAPID key and re-subscribes on rotation (unit-ish source assertions plus exported helper if needed).
  - `notify.js` source does not use global `lastAlertAt` 3s debounce keyed only on time.
  - `realtime.js` `reconnect` handler calls `triggerRefetch`.
  - `shared.js` skips socket/push when `ensureRecord` fails (mock `DeliveryService.ensureRecord` returning `{ success: false }`).
  - `PushService.sendToSubscription` uses `Urgency: 'high'` and `TTL: 86400`, and marks 401/403 dead.
- Run focused Jest suites:
  - `npx jest tests/driver-push.test.js tests/realtime-keg-sync.test.js tests/auto-dispatch.test.js tests/driver-portal.test.js --coverage=false --forceExit --watchman=false`
  - `npx jest tests/design_system.test.js tests/theme_contrast.test.js --coverage=false --forceExit --watchman=false`
- Production verification (after separate deploy approval):
  - Driver opens `https://giaohang.biatuoitayninh.store/` → Account → "Bật" → `push_subscriptions` gets ≥ 1 row.
  - Admin "Gửi thông báo thử" → driver receives system notification on locked phone; clicking focuses existing `/driver` tab.
  - Create order assigned to driver → notification arrives while app closed; reopening shows the order.
