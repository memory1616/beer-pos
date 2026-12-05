# OmniCall Decommissioning & Cutover Readiness Guide (BeerPOS side)

**Scope:** the BeerPOS half of the OmniCall → BeerZaloHub cutover.

> The authoritative copy of this guide lives in the BeerZaloHub
> repository, at `docs/operations/OMNICALL_DECOMMISSIONING_AND_CUTOVER_GUIDE.md`.
> This file is the BeerPOS-side quick reference: the settings, the screens
> and the secrets that **BeerPOS** is responsible for.

---

## 1. The BeerPOS-side summary

| Capability | Where it lives | State |
|---|---|---|
| Provider switch (incl. `beer_zalo_hub_with_fallback`) | Sổ công nợ → Thông báo → *Kênh gửi tin* | ✅ |
| Fallback chain editor | same screen → *Chuỗi dự phòng* | ✅ |
| Provider reachability panel | same screen → *Trạng thái chuỗi dự phòng* | ✅ |
| Catalog + Mapping mirror | Sổ công nợ → tab **BeerZaloHub** | ✅ |
| Test-send through the hub | Sổ công nợ → Thông báo → *Gửi tin thử* | ✅ |
| Hub health (catalog / mapping / test-send) | same tab, three status rows | ✅ |

All of it is behind the `ProviderNotifyService` facade
(`src/services/notify/ProviderNotifyService.js`), which picks the right
implementation per provider and preserves the response shape the legacy
UI expects.

---

## 2. The secrets BeerPOS holds

| Secret | Used for | Where it is set |
|---|---|---|
| `BEERPOS_INTEGRATION_SECRET` | signing debt events to the hub | BeerPOS env / `POST /notify/beerzalohub/settings` |
| `BEERPOS_CATALOG_SECRET` | reading the group catalog | BeerPOS env |
| `BEERPOS_MAPPING_SECRET` | creating / disabling a customer ↔ group link | BeerPOS env |
| `BEERPOS_TEST_SEND_SECRET` | triggering a test message | BeerPOS env |

All ≥ 32 characters, all different from each other, and none of them
equal to the hub's `ADMIN_API_KEY`.

---

## 3. The four stages, from the operator's side

| Stage | Operator action | Verification |
|---|---|---|
| **1. Shadow** | Tab *BeerZaloHub* → *Đồng bộ danh mục* | the catalog table fills; both status rows turn green |
| **2. Test-send** | Thông báo → *Gửi tin thử* → pick a group → send | the message arrives in Zalo; the job history says `accepted` |
| **3. The chain** | Thông báo → *Kênh gửi tin* → **BeerZaloHub + dự phòng OmniCall** → *Áp dụng kênh* | *Trạng thái chuỗi dự phòng* shows **2/2 reachable** |
| **4. BeerZaloHub alone** | same switch → **BeerZaloHub**; then `POST /notify/fallback/chain` with `{"chain":["beer_zalo_hub"]}` | every job history row shows `provider = beer_zalo_hub` |

---

## 4. The rollback

One setting change, no restart, no data movement:

```http
POST /api/debt-ledger/notify/gateway/provider
{ "provider": "beer_zalo_hub_with_fallback" }
```

and restore the chain:

```http
POST /api/debt-ledger/notify/fallback/chain
{ "chain": ["beer_zalo_hub", "omicall"] }
```

---

## 5. The settings keys

| Key | Meaning |
|---|---|
| `debt_notify_provider` | the active channel: `omicall`, `beer_zalo_hub`, `beer_zalo_hub_with_fallback`, `gateway`, `mock`, `disabled` |
| `debt_notify_fallback_chain` | the ordered chain, comma separated. Default `beer_zalo_hub,omicall` |
| `beerzalohub_events_enabled` | push debt events to the hub at all |

---

## 6. The known limits — read before the cutover

- **No delivery receipt.** BeerZaloHub reports `accepted`, never
  `delivered`. The UI says so.
- **No `unknown` retry.** When nobody knows whether Zalo took the
  message, the job is parked for a human. It is never blind-retried,
  because a double-sent debt notice is worse than a missing one.
- **The OmniCall key is kept** until the decommissioning sign-off
  (Section 8.1 of the hub guide) is complete.
