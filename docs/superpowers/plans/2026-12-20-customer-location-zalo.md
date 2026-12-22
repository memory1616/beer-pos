# Customer Location Zalo Share Implementation Plan

> SUPERSEDED ngày 2026-12-22 bởi docs/superpowers/specs/2026-12-22-post-workspace-audit-design.md. UI chốt ở chế độ “Xem vị trí”, không tự gửi Zalo.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an admin-only action on the customer detail page that sends the customer's saved location as a Google Maps link to the customer's mapped Zalo group.

**Architecture:** BeerPOS remains the source of truth for coordinates and message text. A new admin API validates the customer, GPS bounds and active Zalo mapping, then enqueues a notification job with a dedicated location event type. The existing worker sends the job through the configured notification provider; BeerZaloHub maps the customer to the correct Zalo group and the connector sends the text. No connector or schema changes are needed.

**Tech Stack:** Express, vanilla JS in `public/js`/`views`, SQLite via `database.js`, Jest, existing BeerZaloHub notification provider.

**Spec:** `docs/superpowers/specs/2026-12-20-customer-location-zalo-design.md`

## Global Constraints

- Admin-only. No driver access and no anonymous access.
- Send only to the customer's active mapped Zalo group. Do not fall back to another group.
- Text is composed server-side. Never accept arbitrary message text from the browser.
- Coordinates must be finite and inside `lat 8–24`, `lng 102–110`.
- Never include debt, balance, transaction amount, phone number, or another customer's data in the message or UI state.
- Report `queued/accepted` honestly. Never claim `delivered`.
- Use existing design-system classes/tokens and a 44px tap target.
- Do not change schema, service worker, sync logic, delivery logic, or debt notification logic.
- Run `npm run lint:ui` after UI changes.

## Review Focus

- Customer with no GPS or out-of-range GPS → request rejected before enqueue; test in Task 2.
- Customer missing an active/ambiguous Zalo mapping → request rejected before enqueue; test in Task 2.
- Non-admin or unauthenticated caller → 401/403 before any customer lookup; test in Task 3.
- Duplicate clicks must not create duplicate sends → deterministic idempotency key and duplicate handling; test in Task 2.
- Provider timeout/failure must not be shown as delivered → API returns queued/accepted only; worker handles provider outcome; test in Task 2 and browser verification in Task 4.

---

### Task 1: Location message builder

**Files:**
- Create: `src/services/notify/CustomerLocationShareService.js`
- Test: `tests/notify/customer-location-share.test.js`

**Interfaces:**
- Consumes: no other new interfaces.
- Produces: `buildLocationMessage({ name, address, lat, lng }) -> string`, `validateLocation({ lat, lng }) -> {valid:boolean, reason:string|null, lat:number|null, lng:number|null}`, `buildLocationShareId(customerId, requestedAt) -> string`.

- [ ] **Step 1: Write failing tests for validation and message text**

```js
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const service = require('../../src/services/notify/CustomerLocationShareService');

describe('CustomerLocationShareService', () => {
  it('accepts finite coordinates inside Vietnam bounds', () => {
    assert.deepEqual(service.validateLocation({ lat: 10.8231, lng: 106.6297 }), {
      valid: true,
      reason: null,
      lat: 10.8231,
      lng: 106.6297
    });
  });

  it('rejects missing or out-of-range coordinates', () => {
    assert.equal(service.validateLocation({ lat: null, lng: 106.6297 }).valid, false);
    assert.equal(service.validateLocation({ lat: 25, lng: 106.6297 }).valid, false);
  });

  it('builds a server-owned message with a Google Maps query link', () => {
    const text = service.buildLocationMessage({
      name: 'Quán A',
      address: 'Tây Ninh',
      lat: 10.8231,
      lng: 106.6297
    });
    assert.match(text, /^\[VỊ TRÍ KHÁCH HÀNG - BEERPOS\]/);
    assert.match(text, /Tên khách: Quán A/);
    assert.match(text, /Địa chỉ: Tây Ninh/);
    assert.match(text, /https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=10\.8231%2C106\.6297/);
    assert.doesNotMatch(text, /công nợ|số dư|điện thoại/i);
  });

  it('derives a deterministic idempotency key per share request', () => {
    assert.equal(
      service.buildLocationShareId(42, '2026-12-20T01:02:03.000Z'),
      'location_share:ts:2026-12-20T01:02:03.000Z:cust:42'
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/notify/customer-location-share.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL because the service does not exist.

- [ ] **Step 3: Implement the service**

Create `src/services/notify/CustomerLocationShareService.js` with CommonJS exports. Use `Number()` checks plus `Number.isFinite()`, bounds `8 <= lat <= 24` and `102 <= lng <= 110`, `encodeURIComponent(`${lat},${lng}`)` for the Maps query, `address || 'Chưa có địa chỉ'`, and timestamp/id strings exactly as asserted above. Keep the function signatures from Interfaces.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/notify/customer-location-share.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/notify/CustomerLocationShareService.js tests/notify/customer-location-share.test.js
git commit -m "feat: build customer location Zalo message"
```

---

### Task 2: Admin location-share API

**Files:**
- Modify: `src/services/notify/NotificationJobService.js:52-64` (add `LOCATION_SHARE` event type)
- Modify: `src/services/notify/NotificationJobService.js:235-390` (allow explicit provider and mapping snapshot for location shares)
- Modify: `routes/api/customers.js:1-15` (imports)
- Modify: `routes/api/customers.js:111-130` (place route before `GET /:id`)
- Create: `routes/api/customerLocationShare.js`
- Test: `tests/notify/customer-location-share-api.test.js`

**Interfaces:**
- Consumes: `CustomerLocationShareService.validateLocation`, `buildLocationMessage`, `buildLocationShareId`; `NotificationJobService.enqueueJob`.
- Produces: `POST /api/customers/:id/share-location-zalo` returning `{success:true, queued:true, jobId, status, delivered:false}` or `{success:false, error, code}`.
- Produces: `findCustomerGroupForLocation(customerId)` if placed in the route module for test injection; do not expose it publicly.

- [ ] **Step 1: Write failing API tests**

```js
const request = require('supertest');
const express = require('express');
const assert = require('node:assert/strict');
const { describe, it, beforeEach } = require('node:test');

describe('customer location share API', () => {
  // Use the repository's existing test DB helper and auth helper for setup.
  // Requirements for every setup: one admin session, one customer with GPS,
  // one active zalo_personal mapping row.

  it('rejects coordinates outside Vietnam bounds', async () => {
    const res = await request(app).post('/api/customers/1/share-location-zalo');
    assert.equal(res.status, 422);
    assert.equal(res.body.code, 'INVALID_LOCATION');
  });

  it('rejects a customer without an active Zalo mapping', async () => {
    const res = await request(app).post('/api/customers/2/share-location-zalo');
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'NO_ZALO_MAPPING');
  });

  it('enqueues one deterministic job and reports queued, not delivered', async () => {
    const first = await request(app).post('/api/customers/3/share-location-zalo');
    assert.equal(first.status, 200);
    assert.equal(first.body.queued, true);
    assert.equal(first.body.delivered, false);
    assert.ok(first.body.jobId);

    const second = await request(app).post('/api/customers/3/share-location-zalo');
    assert.equal(second.body.jobId, first.body.jobId);
    assert.equal(countJobsForCustomer(3), 1);
  });

  it('does not include debt or phone in the queued content snapshot', async () => {
    await request(app).post('/api/customers/4/share-location-zalo');
    const job = readQueuedJob(4);
    assert.doesNotMatch(job.content_snapshot, /công nợ|số dư|09\d{8}/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/notify/customer-location-share-api.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL because the route does not exist.

- [ ] **Step 3: Add the location event type and enqueue support**

In `NotificationJobService.js`, add `LOCATION_SHARE: 'location_share'` to `JOB_EVENT_TYPES`. Extend `enqueueJob(opts)` so `opts.provider` is already honoured (verify current line ~242), and add `opts.transactionId` support for the share request id. Do not alter existing payment mapping or worker routing.

- [ ] **Step 4: Implement the route module**

Create `routes/api/customerLocationShare.js` exporting an Express router with `POST /:id/share-location-zalo`. The handler must:
1. validate the numeric id;
2. load `name`, `address`, `lat`, `lng` from `customers`;
3. call `validateLocation` and return 422 `INVALID_LOCATION` on failure;
4. query exactly one active `debt_customer_groups` row for the customer and `zalo_personal`; return 409 `NO_ZALO_MAPPING` on zero or multiple rows;
5. build message and idempotency key;
6. call `enqueueJob` with that id as `transactionId`, `eventType: JOB_EVENT_TYPES.LOCATION_SHARE`, `provider: 'beer_zalo_hub'`, and `content: message`;
7. return 200 with `queued: true`, `jobId`, `status`, `delivered: false`.

- [ ] **Step 5: Mount the route before `GET /:id`**

In `routes/api/customers.js`, add `router.use('/:id/share-location-zalo', require('./customerLocationShare'));` before the existing `router.get('/:id', ...)` so the POST route is not shadowed.

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx jest tests/notify/customer-location-share-api.test.js tests/notify/customer-location-share.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add routes/api/customerLocationShare.js routes/api/customers.js src/services/notify/NotificationJobService.js tests/notify/customer-location-share-api.test.js
git commit -m "feat: enqueue customer location share via Zalo"
```

---

### Task 3: Authorization regression test

**Files:**
- Modify: `tests/notify/customer-location-share-api.test.js`
- Verify: `middleware/api-gate.js` and `routes/api/index.js`

**Interfaces:**
- Consumes: the endpoint from Task 2.
- Produces: no new interface.

- [ ] **Step 1: Add failing authorization tests**

```js
it('rejects anonymous callers before touching customer data', async () => {
  const res = await request(app).post('/api/customers/1/share-location-zalo');
  assert.equal(res.status, 401);
});

it('rejects driver callers', async () => {
  const res = await request(driverApp).post('/api/customers/1/share-location-zalo');
  assert.equal(res.status, 401);
});
```

- [ ] **Step 2: Run test to verify it fails or confirm existing gate behaviour**

Run: `npx jest tests/notify/customer-location-share-api.test.js --coverage=false --forceExit --watchman=false`
Expected: if this is already enforced by `requireApiSession` and `apiGuard`, PASS and no production change is needed.

- [ ] **Step 3: Fix only if necessary**

If either assertion fails, add the route prefix to `ADMIN_ONLY_API_PREFIXES` in `middleware/api-gate.js`; do not add a second auth system.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/notify/customer-location-share-api.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit if files changed**

```bash
git add middleware/api-gate.js tests/notify/customer-location-share-api.test.js
git commit -m "test: guard customer location share endpoint"
```

---

### Task 4: Admin customer-detail button

**Files:**
- Modify: `views/customer-detail.html:2948-2986` (quick action bar)
- Modify: `views/customer-detail.html:3190-3215` (actions)
- Test: `tests/customer-location-share-view.test.js`

**Interfaces:**
- Consumes: `POST /api/customers/:id/share-location-zalo` from Task 2.
- Produces: `shareLocationZalo()` global function and a button with `id="btnShareLocation"`.

- [ ] **Step 1: Write failing view tests**

```js
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

describe('customer detail location share', () => {
  const html = fs.readFileSync('views/customer-detail.html', 'utf8');

  it('renders an admin-only Zalo location quick action', () => {
    assert.match(html, /id="btnShareLocation"/);
    assert.match(html, /Gửi vị trí Zalo/);
  });

  it('posts only the customer id and never sends arbitrary message text', () => {
    assert.match(html, /function shareLocationZalo/);
    assert.match(html, /\/api\/customers\/' \+ customerId \+ '\/share-location-zalo/);
    assert.doesNotMatch(html, /shareLocationZalo[\s\S]{0,500}message:/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/customer-location-share-view.test.js --coverage=false --forceExit --watchman=false`
Expected: FAIL because the button and function do not exist.

- [ ] **Step 3: Add the button**

Add one `button` in the quick action bar using existing `cd-quick-btn` classes, with `id="btnShareLocation"`, an existing map/pin icon from `public/js/icon-map.js`, text `Gửi vị trí Zalo`, `type="button"`, and 44px minimum effective touch target via existing styles. Do not add inline colours or new CSS tokens.

- [ ] **Step 4: Add the handler**

Implement `shareLocationZalo()` beside `callCustomer()` and `openZalo()`. It must check `customerData.lat/lng` client-side only to improve the message; call the endpoint with `POST`, JSON body `{}`, and `credentials: 'same-origin'`; show a toast for success/failure; never put the group id into the DOM. On success, text must say the system received/queued the request, not that Zalo delivered it.

- [ ] **Step 5: Run tests and UI lint**

Run: `npx jest tests/customer-location-share-view.test.js --coverage=false --forceExit --watchman=false && npm run lint:ui`
Expected: both PASS.

- [ ] **Step 6: Commit**

```bash
git add views/customer-detail.html tests/customer-location-share-view.test.js
git commit -m "feat: add share location button to customer detail"
```

---

### Task 5: Visual verification and final checks

**Files:**
- Create/modify screenshots only under `audit/ui-ux/screenshots/`.

**Interfaces:**
- Consumes: all previous tasks.
- Produces: verification evidence only.

- [ ] **Step 1: Start the local app with test data**

Run: `npm start`
Expected: app starts on localhost with admin mode.

- [ ] **Step 2: Check the customer detail page at 1440px and 390px, light and dark**

Use the browser at `/customer-detail?id=<test-customer-with-fake-data>`; verify no overlap, no clipped text, 44px buttons, and visible focus. Do not use real customer names, phone numbers or debt.

- [ ] **Step 3: Save screenshots**

Save `audit/ui-ux/screenshots/customer-location-share-1440-light.png`, `customer-location-share-1440-dark.png`, `customer-location-share-390-light.png`, and `customer-location-share-390-dark.png`.

- [ ] **Step 4: Run final checks**

Run: `npm run lint:ui && npx jest tests/notify/customer-location-share.test.js tests/notify/customer-location-share-api.test.js tests/customer-location-share-view.test.js --coverage=false --forceExit --watchman=false`
Expected: PASS.

- [ ] **Step 5: Commit screenshots and any final fixes**

```bash
git add audit/ui-ux/screenshots/customer-location-share-*.png
git commit -m "test: verify location share UI"
```
