# Share customer location via Zalo — design

> SUPERSEDED ngày 2026-12-22 bởi docs/superpowers/specs/2026-12-22-post-workspace-audit-design.md. UI chốt ở chế độ “Xem vị trí”, không tự gửi Zalo.

Date: 2026-12-20

## Intent

Allow an admin, from the customer detail page in BeerPOS, to send the customer's saved GPS coordinates to the customer's own mapped Zalo group so the customer can reopen the location later. This is admin-triggered only. It must not send debt amounts, customer debt status, or any other customer's data.

## Goals

- Add a single “Gửi vị trí Zalo” action on the admin customer detail page.
- Use the customer's saved `lat/lng` and an address label to build a Google Maps link.
- Send the message only to the group mapped to that customer in BeerZaloHub.
- Show the operator whether the provider accepted the message, without claiming it was delivered.
- Keep the implementation inside the existing stack: Express views, vanilla JS, BeerPOS notification queue, BeerZaloHub connector text messages.

## Non-goals

- No native Zalo location/pin message type. Current connector only exposes plain text sending.
- No automatic sends on order, debt, or delivery events.
- No changes to customer coordinates or the mapping data model.
- No changes to the driver portal or delivery page.
- No new framework, frontend redesign, or service-worker behaviour change.

## Constraints

- Existing Zalo integration is BeerZaloHub with personal Zalo connector. Do not enable Zalo OA.
- Existing connector sends text only (`zca-js` `api.sendMessage({ msg: text }, ...)`).
- The existing controlled test-send endpoint only sends operator-composed fixed test text and is not a generic message API. Do not reuse it for arbitrary customer location text.
- Customer coordinates already live in BeerPOS `customers.lat` and `customers.lng`.
- Mapping between a customer and their Zalo group lives in BeerZaloHub, mirrored in BeerPOS `debt_customer_groups`.
- Must follow design-system rules: tokens/classes only, 44px tap targets, `:focus-visible`, no new hex colors, no framework.
- Must run `npm run lint:ui` after UI changes.
- No phone numbers, real customer names, debt amounts, or balances in screenshots or audit artefacts.

## Approaches considered

1. **Admin-triggered link message (chosen).** Add a BeerPOS API endpoint and a button on the customer detail page. BeerPOS renders the location text server-side from the customer row, validates the mapping, queues the message through the existing notification provider, and BeerZaloHub sends it as a text message to the mapped group. Smallest change and reuses existing retry/audit behaviour. Link is a Google Maps link, not a native Zalo pin.

2. **Native Zalo location message.** Extend the connector, provider contract, BeerZaloHub API, and BeerPOS provider adapter with a structured location payload. More faithful to Zalo, but significantly larger and affects the shared message contract. Not justified for one admin-only action.

3. **Copy-only link in admin.** Add a button that copies the Google Maps link for manual paste. Lowest risk, but the operator still has to switch apps and choose the group manually; it does not satisfy “share via Zalo” cleanly and risks sending to the wrong group.

## Chosen design

- Add `POST /api/customers/:id/share-location-zalo` to BeerPOS, admin-only.
- On each request:
  - validate `id`;
  - load the customer's `name`, `address`, `lat`, `lng`;
  - require finite coordinates within Vietnam bounds used elsewhere in this repo (`lat 8–24`, `lng 102–110`);
  - resolve the customer's active mapped Zalo group from the existing customer/group catalog;
  - build the exact text server-side:
    ```
    [VỊ TRÍ KHÁCH HÀNG - BEERPOS]
    Tên khách: <name>
    Địa chỉ: <address or "Chưa có địa chỉ">
    Xem vị trí trên bản đồ:
    <Google Maps link>
    ```
  - create a notification job using the existing queue/provider path;
  - return an honest `accepted`/queued state, never `delivered`.
- Add a button in the customer detail quick action bar. Hide or disable it for customers without valid GPS or without an active Zalo group mapping.
- Use an icon from `public/js/icon-map.js` and existing `cd-quick-btn` classes. Add no new colours or token values.
- Render a short toast on success/failure. Never display the full mapped group id.
- Add tests for payload generation, validation, and admin-only access.
- After implementation, run `npm run lint:ui` and targeted Jest tests.

## Builder freedoms

- Choose the exact existing component classes and icon name from the current design system.
- Choose internal service/helper names consistent with existing BeerPOS style.
- Choose whether the endpoint enqueues directly or reuses the notification job service; prefer the smallest existing path that preserves retry and audit history.
- Do not add new dependencies or framework code.
