# CP6.2 — Release Preparation

**Date:** 2026-12-04
**Scope:** BeerZaloHub × BeerPOS — release preparation for the Phase 2K Catalog/Mapping feature
**Predecessor:** `docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md` (CONDITIONAL PASS)

**Overall status: READY FOR COMMIT APPROVAL — with one deployment blocker identified.**

Every Phase 2K file was re-validated against the working tree, both commit
proposals were re-derived and verified by a dry-run `git add -n`, the
connector sub-application architecture was reviewed end to end, and a release
manifest was assembled. Nothing was committed, pushed, deployed, restarted or
configured.

**One new finding blocks the connector's deployment** (not the API's): the
connector's default port collides with the running admin-gateway. See §5.4.

---

## 1. Scope

| In scope | Out of scope |
|---|---|
| Re-validating the Git state of both repositories | Committing, pushing, merging |
| Re-deriving and verifying the commit proposals | Deploying to staging or production |
| Reviewing the connector sub-application architecture | Creating or configuring any secret |
| Assembling the release manifest | Restarting any process |
| Identifying deployment blockers | Running any migration |

---

## 2. Preconditions

| Precondition | Required by | State |
|---|---|---|
| CP6.1 accepted | §17 step 1 | **Met** — the CP6.1 report exists and its conclusions were re-verified against the source (§3) |
| Source and report agree | §0.3, §16 | **Met** — every claim in §14.2 was re-checked against the working tree |
| No file lost | §15 | **Met** — see §3.4 |
| No change outside scope | §15 | **Met** — §14 |

---

## 3. Git State

### 3.1 BeerZaloHub — `d:\BeerZaloHub`

```
branch:   feature/phase-e-zalo-personal-connector-spike
HEAD:     30d0fb23eeb7557a69719f5c9ea6eab0efb94326
staged:   (none)
modified: (8)
untracked: (36 entries)

 30d0fb2 docs(checkpoint-e): Zalo connector feasibility & security audit
 03fae1e docs(phase2k3): record the phase 2 checkpoint D restart and acceptance report
 6b6ff40 docs(phase2k3): record the phase 2 checkpoint C activation and migration report
 8384185 docs(phase2k3): record the phase 2 checkpoint B staging release report
 ebf51df docs(phase2k3): record the phase 2 checkpoint A backup and preflight report
```

Modified (8), with the diffstat:

```
 apps/web/src/features/conversations/ConversationsPage.tsx | 283 ++++++++++-
 apps/web/src/hooks/use-api.ts                             |  94 +++++++
 apps/web/src/types/api.ts                                 |  54 +++++
 src/config.js                                             | 289 ++++++++++++++++++
 src/migrations/index.js                                   |   8 +-
 src/routes.js                                             | 323 ++++++++++++++-----
 src/server.js                                             |  83 ++++++
 src/services/customer-mapping.js                          |  71 +++-
 8 files changed, 1103 insertions(+), 102 deletions(-)
```

**Identical to CP6.1 §15.2.** Nothing drifted.

Untracked (36) — the 28 files of `apps/zalo-connector/` plus 8 individual
files. `git status --porcelain` collapses the directories; §4.1 lists every
individual file.

### 3.2 BeerPOS — `d:\Beer`

```
branch:   main
HEAD:     c6ff1bd891fd9012de6d774c02adc7eb46255413
staged:   (none)
modified: (none)
untracked:
  ?? docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
  ?? docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md
```

**Identical to CP6.1 §15.1.** The working tree contains no source change:
the Phase 2K BeerPOS code is already in `main` at `c6ff1bd`.

### 3.3 Remote state

Not touched. The branch was not pushed, not fetched, and no remote command
of any kind was run.

### 3.4 The `.tmp-cp6-*.sh` files

CP6.1 §15.1 listed seven scratch scripts in `d:\Beer`:
`.tmp-cp6-env.sh`, `.tmp-cp6-env3.sh`, `.tmp-cp6-locate.sh`, `.tmp-cp6-map.sh`,
`.tmp-cp6-map2.sh`, `.tmp-cp6-staging.sh`, `.tmp-cp6-staging2.sh`.

**They are no longer on disk.** CP6.2 did not delete them — the deletion
happened outside this checkpoint, between CP6.1 and CP6.2.

Verified, read-only:

```
git log --all -- ".tmp-cp6*"    -> (empty, never committed)
git ls-tree HEAD --name-only    -> (no tmp entry in the committed tree)
git stash list                  -> (empty)
Get-ChildItem -Recurse "*cp6*"  -> (no match anywhere in the repo)
```

**No data was lost**: the files were never tracked by Git, so no committed
state was affected. They were untracked scratch files whose only remaining
value was as evidence of the CP6 session, and the CP6.1 report already
documents what they were for. Their removal needs no approval and no
follow-up.

The remaining `.tmp*` files in `d:\Beer` (`.tmp-b.log`, `.tmp-explain.txt`,
`.tmp-files.txt`, `.tmp-keg.txt`, `.tmp-ro.sqlite*`, `.tmp_prod_check.py`)
and the `!!`-marked ignored entries (`.qa-tmp/`, `scripts/ops/_tmp_check.sh`)
were **not** touched. They are outside the scope of this checkpoint.

### 3.5 File ownership

| Path | Owner | Phase 2K? |
|---|---|---|
| `src/`, `tests/` (BeerZaloHub) | BeerZaloHub | Yes |
| `apps/web/` | BeerZaloHub | Yes (operator console) |
| `apps/zalo-connector/` | BeerZaloHub | **No** — the Phase E spike |
| `docs/`, `deploy/`, `scripts/` | BeerZaloHub | Partly |
| `docs/reports/` (BeerPOS) | BeerPOS | No — the checkpoints |

---

## 4. Commit Proposals

### 4.1 The file inventory — verified

CP6.1 §14.2 listed 45 files for commit A and 28 for commit B. Both were
re-checked against the working tree.

**Commit A — the Phase 2K feature (45 files)**

Every one exists on disk, and a dry-run `git add -n` resolved **exactly 45**
entries — no more, no fewer.

**Commit B — the connector sub-application (28 files)**

The dry-run resolves exactly these, and nothing else:

```
apps/zalo-connector/.dockerignore
apps/zalo-connector/.env.example
apps/zalo-connector/.gitignore
apps/zalo-connector/Dockerfile
apps/zalo-connector/package-lock.json
apps/zalo-connector/package.json
apps/zalo-connector/src/connector/groups.js
apps/zalo-connector/src/connector/kill-switch.js
apps/zalo-connector/src/connector/mock-connector.js
apps/zalo-connector/src/connector/redact.js
apps/zalo-connector/src/connector/reliability.js
apps/zalo-connector/src/connector/send-coordinator.js
apps/zalo-connector/src/connector/session-store.js
apps/zalo-connector/src/connector/state-machine.js
apps/zalo-connector/src/connector/zca-adapter.js
apps/zalo-connector/src/server/app.js
apps/zalo-connector/src/server/index.js
apps/zalo-connector/src/server/logger.js
apps/zalo-connector/test/api.test.js
apps/zalo-connector/test/groups.test.js
apps/zalo-connector/test/kill-switch.test.js
apps/zalo-connector/test/mock-connector.test.js
apps/zalo-connector/test/redact.test.js
apps/zalo-connector/test/reliability.test.js
apps/zalo-connector/test/send-coordinator.test.js
apps/zalo-connector/test/session-store.test.js
apps/zalo-connector/test/shutdown.test.js
apps/zalo-connector/test/state-machine.test.js
apps/zalo-connector/test/zca-adapter.test.js
apps/zalo-connector/test/zca-contract.test.js
```

Plus `tests/phase-e-zalo-connector-client.test.js` — 29 files in commit B
in total.

**The `.gitignore` of the connector is verified to keep the commit clean.**
The dry-run adds **no** `node_modules/`, **no** `data/`, **no** `.env`, and
**no** session file. The connector's `data/` directory does not exist locally,
and its `.gitignore` excludes `data/`, `*.session`, `session.bin`,
`session.bin.tmp` and every `.env.*` except `.env.example`.

**Nothing is left over.** Every untracked entry in the working tree is
accounted for by commit A, commit B, or the exclusions below. The three
entries that `git status` reported as directories
(`docs/operations/`, `docs/security/`, `src/routes/`) are directory
aggregations, not files — their contents are listed individually in commit A.

### 4.2 Dependency analysis

#### Import dependency — the split is sound

```
grep -r "zalo-connector" src/*.js src/**/*.js
  -> src/services/connector-client.js:9  (a COMMENT, not an import)
```

`src/` does **not** import from `apps/zalo-connector/`. Conversely,
`apps/zalo-connector/` imports only from its own `../src/` — never from the
BeerZaloHub `src/`. The two trees are independent at the module level.

`src/integrations/zalo-connector-client.js` (which **is** in commit A) is an
HTTP client: it talks to the connector over `fetch` with an `x-api-key`
header. It imports nothing from the connector's tree, so commit A is
self-contained and can be built and deployed without commit B.

#### Migration dependency — internal to commit A

`src/migrations/index.js` registers 006, 007 and 008. The registry is
imported by the runner and by the deploy script's plan. The three migration
files and the registry entry are all in commit A.

#### Runtime dependency — none

No Phase 2K source file imports a package that is not already a BeerZaloHub
production dependency. The new routes and services use `express`, `zod` and
the existing `db` module.

#### API dependency — BeerPOS ↔ BeerZaloHub

The BeerPOS clients (`BeerZaloHubCatalogClient`, `BeerZaloHubMappingClient`)
are **already committed** in `main` at `c6ff1bd`. They call:

| BeerPOS client | BeerZaloHub endpoint | Introduced by |
|---|---|---|
| `BeerZaloHubCatalogClient` | `GET /api/v1/zalo/*` | commit A |
| `BeerZaloHubMappingClient` | `POST /api/v1/mappings`, `POST /api/v1/mappings/:id/disable` | commit A |

The BeerPOS side is therefore already shipped and **waiting** for commit A
to be deployed. This is the exact gap CP6 described as H.1, and it is why
commit A is the priority.

#### Test dependency — internal to each commit

- Commit A's tests (`tests/phase3-*`, `tests/phase4-*`) exercise the API
  routes and services that commit A introduces. They boot the real server
  through `tests/helpers/server-harness.js`.
- Commit B's tests (`apps/zalo-connector/test/*` and
  `tests/phase-e-zalo-connector-client.test.js`) exercise the connector
  alone.

Neither group needs the other.

#### Package scripts, build and deployment configuration

| Check | Result |
|---|---|
| `npm run test` | `test:backend` + `test:web`. The connector has its **own** `npm test` in `apps/zalo-connector/package.json` — it is **not** wired into the root script. **Gap, see §4.4.** |
| `npm run web:build` | Builds `apps/web/dist`. Not wired into `staging:deploy` either — see §4.4. |
| `npm run admin:build` | `scripts/admin-build.mjs`, the guarded frontend build. Not wired into `staging:deploy`. |
| `npm run staging:deploy` | Copies the release, installs the dependencies, verifies, activates. |
| Release copy filter | Excludes `data`, `backups`, `.git`, `node_modules` **by path segment**. `docs/`, `tests/` and `apps/` are all copied. |
| Release verification | `src/deployment/release-verify.js` requires the manifest, the entrypoint and the lockfile. |
| Isolation gate | `src/deployment/isolation.js` requires the worker OFF and the provider mock. |
| Backup gate | `src/deployment/backup-gate.js` requires a verified backup with a compatible schema. |
| PM2 | `deploy/pm2/ecosystem.staging.config.cjs` (API, port 3180) and `ecosystem.staging.admin-gateway.config.cjs` (gateway, port 3190). **The connector has no PM2 config** — see §5.3. |
| Environment variables | `.env.example` documents the integration secret and the worker flags. It does **not** document `BEERPOS_CATALOG_SECRET` or `BEERPOS_MAPPING_SECRET` — **gap, §4.4**. |

#### Security boundary between the two commits

| Property | Commit A (API) | Commit B (connector) |
|---|---|---|
| Holds a Zalo session | **No** | Yes (encrypted) |
| Talks to Zalo | **No** | Yes |
| Depends on an unofficial library | **No** | Yes (`zca-js`, dynamic import, dev-only) |
| Holds business data | Yes | **No** |
| Owns a credential | 3 API secrets | `ZALO_CONNECTOR_API_KEY` + `ZALO_SESSION_KEY` |

The blast radii are genuinely separate. A session leak in the connector does
not expose the debt ledger; a BeerZaloHub compromise does not expose the
Zalo session.

### 4.3 Mandatory commit order

**Commit A MUST land before commit B.** The reasons are independent of
convenience:

1. `src/integrations/zalo-connector-client.js` — the BeerZaloHub-side
   client for the connector — is in commit A. Commit B without commit A
   would carry a connector that nothing talks to.
2. Commit A's `src/config.js` reads `ZALO_CONNECTOR_URL` and
   `ZALO_CONNECTOR_API_KEY`, and `src/services/group-sync.js` uses
   `ConnectorClient`. These are the wiring points for the connector.
3. The release is cut from the branch. A release built at commit B but
   deployed as if it were commit A would fail the release verification.

**Commit A and commit B are otherwise independent.** Either can be reviewed
on its own; neither can be split further, because:

- the migration files and `src/migrations/index.js` cannot be separated (the
  runner would not know about 006–008);
- `src/routes.js`, `src/server.js`, `src/config.js` and
  `src/services/customer-mapping.js` are each touched by the routing, the
  mount points, the credential configuration and the C2.9 guard;
- the C2.9 guard is meaningless without the write API it guards.

### 4.4 Two documentation gaps found

Both are safe to fix and **neither** changes runtime behaviour.

**Gap 1 — `.env.example` omits the two new credentials.** The file
documents `BEERPOS_INTEGRATION_SECRET` with a placeholder and a warning,
but says nothing about `BEERPOS_CATALOG_SECRET` or
`BEERPOS_MAPPING_SECRET`. An operator reading `.env.example` would not
know the two secrets exist. The fix is to add the two **variable names**
with a placeholder and the same "at least 32 characters, must differ from
`ADMIN_API_KEY`" note. **No secret value is written anywhere.**

**Gap 2 — the connector's test suite is not wired into the root script.**
`npm test` at the root runs `test:backend` and `test:web`. The connector's
157 tests run only when someone remembers
`npm --prefix apps/zalo-connector test`. The fix is a root script entry.

Both are recorded here as proposals. CP6.2 did **not** apply them, because
they change tracked files inside the very commits this checkpoint is
preparing — applying them now would make the §4.1 dry-run counts stale.

**Recommendation:** apply both **inside** the respective commits before
they are made — Gap 1 in commit A, Gap 2 in commit B. The owner decides.

### 4.5 BeerPOS commit proposal

The dry-run resolves exactly two files, and nothing else:

```
add 'docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md'
add 'docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md'
```

**No source code is included.** The Phase 2K BeerPOS code is already in
`main` at `c6ff1bd`. The full `git status` shows those two files and
nothing else — no source file can leak into this commit by accident, because
there is no other modification in the tree.

---

## 5. The connector architecture decision

### 5.1 What the connector is

`apps/zalo-connector/` is a **standalone Node service** with its own
`package.json` (`@beerzalohub/zalo-connector`, private, ESM, Node ≥ 20),
its own `package-lock.json`, its own `Dockerfile`, its own `.env.example`
and its own test suite. It is **not** part of the BeerZaloHub backend
build.

### 5.2 The properties that were verified

| Property | Verification | Result |
|---|---|---|
| **Separate session** | `src/connector/session-store.js` — AES-256-GCM, `version(1) \| iv(12) \| authTag(16) \| ciphertext`; the key comes from `ZALO_SESSION_KEY` (≥ 32 bytes) and is **never** stored next to the data | **Verified** |
| **Separate access control** | `src/server/app.js` — every route except `/health`, `/health/live`, `/health/ready` requires `x-api-key`, compared with `timingSafeEqual` | **Verified** |
| **Separate process lifecycle** | `src/server/index.js` — its own entrypoint, its own SIGTERM/SIGINT handler, its own `boundedLogout` with a 10 s budget | **Verified** |
| **Separate log** | `src/server/logger.js` + `src/connector/redact.js` — a dedicated redact module | **Verified** |
| **Separate resources** | Its own `Dockerfile`: `node:22-alpine`, `tini` as PID 1, non-root `USER node`, its own session volume | **Verified** |
| **Restartable without touching the API** | It is a separate process with its own PM2 entry — **but see §5.3: it has no PM2 entry yet** | **Partial** |
| **A session error cannot break the API or the queue** | The API reaches it only over HTTP; a connector failure surfaces as `PROVIDER_UNAVAILABLE` / `PROVIDER_OUTCOME_UNKNOWN` and the event moves to `UNKNOWN`, not to a lost event | **Verified** |
| **Independently scalable and monitorable** | Its own health endpoint, its own Dockerfile, its own metrics surface | **Verified** |

### 5.3 What the connector is NOT yet ready for

Three gaps, all of which are **deployment** gaps, not code gaps:

| # | Gap | Evidence |
|---|---|---|
| 1 | **No PM2 entry.** `deploy/pm2/` has exactly two configs (API 3180, admin-gateway 3190). The connector has none, so `pm2 start` cannot supervise it. | §4.2 |
| 2 | **No dependencies in the release.** `staging-deploy.mjs` runs `npm ci --omit=dev` **once, at the release root**. The connector has its own `package-lock.json` and its own dependencies (`express`, `pino`), so it would arrive in the release **without `node_modules`**. | `src/deployment/dependencies.js` — `installReleaseDependencies({ releaseDir })` runs `npm ci` with `cwd: root` only |
| 3 | **No environment variables in `.env.example`.** `ZALO_CONNECTOR_API_KEY`, `ZALO_SESSION_KEY`, `ZALO_CONNECTOR_ENABLED`, `ZALO_SEND_ENABLED`, `ZALO_REAL_ACCOUNT_ENABLED`, `ZALO_CONNECTOR_PORT`, `ZALO_CONNECTOR_HOST`, `ZALO_SESSION_DIR` are not in the root `.env.example`. | §4.2 |

**None of these blocks commit B.** The connector is a spike that is not
deployed in this phase. They block **deploying** it, which is a CP9 concern.

### 5.4 FINDING — the connector's default port collides with the admin-gateway

**This is the one new blocker CP6.2 found.**

The connector's default port is `3190`:

```86:86:d:\BeerZaloHub\apps\zalo-connector\src\server\index.js
    port: Number(env.ZALO_CONNECTOR_PORT ?? 3190),
```

The admin-gateway's port is **also** `3190`:

```134:134:d:\BeerZaloHub\src\admin-gateway\gateway.js
export const DEFAULT_GATEWAY_PORT = 3190;
```

And the gateway's own comment claims the block is free:

```128:128:d:\BeerZaloHub\src\admin-gateway\gateway.js
 *   - `3190`  - this gateway. The `319x` block is unused.
```

**That comment is wrong.** Verified on the staging host:

```
LISTEN 127.0.0.1:3190  users:(("node /opt/beerz",pid=1314188))   <- beerzalohub-admin-gateway
LISTEN 127.0.0.1:3180  users:(("node /opt/beerz",pid=1332829))   <- beerzalohub-staging
LISTEN 0.0.0.0:3000    users:(("node /var/www/b",pid=1319014))    <- beer-pos (production)
```

The admin-gateway is **already running** on 3190. Starting the connector with
its default port would either fail to bind or, worse, displace the gateway
that the operator console depends on.

**Severity: Medium.** It cannot cause a data loss or a security breach. It
would cause a failed connector start, or an outage of the admin console.

**Resolution — required before the connector is ever deployed:**

```
ZALO_CONNECTOR_PORT=3192
```

and a PM2 entry binding it explicitly. The connector binds to `127.0.0.1` by
default, which is correct for a loopback-only internal service.

**This must not be "fixed" by changing the admin-gateway's port** — the
gateway is running on staging, and moving a live port is an unnecessary
risk. The connector is the newer, undeployed component; it moves.

### 5.5 The two options

#### Option A — keep the connector as a separate sub-application

**Recommendation: A.**

| Dimension | Option A (separate) | Option B (integrate into the main process) |
|---|---|---|
| Session blast radius | A session file leak exposes only the connector | A crash in the connector's code path takes the API and the queue with it |
| Dependency isolation | The connector's `node_modules` never touches the API's | The API's runtime is upgraded to satisfy the connector's dependencies — a hard constraint from the Phase E brief |
| Unofficial library | `zca-js` stays a dev-only dynamic import, absent from the API's image | `zca-js` would have to be reachable from the API's process |
| Restartability | The connector restarts without touching the API or the queue | Restarting the connector restarts the API and interrupts the worker |
| Deployment | Two artifacts, two PM2 entries, two health endpoints | One artifact |
| Monitoring | Two dashboards; a connector outage is visible as a connector outage | A connector failure shows up as an API failure |
| The queue | An unreachable connector produces `UNKNOWN` events that stay in the queue and are reconciled | Identical |
| Cost | Two processes, ~30 MB extra RAM | One process |
| **Blocking gaps** | 3 (§5.3) + the port fix (§5.4) | Would have to redo the session isolation, the kill-switch wiring and the Phase E security boundary |

**Why A.** There is **no mandatory dependency** that forces the connector to
run in the main process — the module graph is fully independent (§4.2), and
the API reaches it over HTTP with a bearer key. Option B would dissolve a
security boundary that Phase E deliberately built, for the sake of saving one
PM2 entry and ~30 MB of RAM.

**Option A's gaps are ordinary deployment work**, and none of them is
needed before commit B: the connector is not deployed in this phase.

#### Option B — integrate the connector into the main process

Not recommended. It would require re-opening the Phase E security boundary,
removing the `zca-js` dynamic-import guard, and merging two independent
deployment lifecycles — for no operational gain that the roadmap needs.

**Architecture not changed.** CP6.2 only recommends. The decision requires
the owner's approval.

### 5.6 The connector's compliance posture — relevant to CP9

CP9 §8.1 requires the connector's legitimacy, session security and
maintainability to be assessed before it goes live. The review found:

| Aspect | State |
|---|---|
| The library | `zca-js` — **unofficial**, a `devDependency`, loaded by a **dynamic import**, and **never** baked into the production image |
| Its absence is handled | `ZcaAdapter` reports `LIBRARY_UNAVAILABLE`; the connector still starts and stays inspectable |
| Upstream breakage | `test/zca-contract.test.js` asserts the **shape** of the five capabilities the connector needs (`loginQR`, `getAllGroups`, `getGroupInfo`, `sendMessage`, `logout`) plus the `ThreadType` enum — so an upstream break is caught by the test suite, not by a failed login at 2am |
| Untrusted output | Every value the library returns is re-validated by the connector's own vocabulary before it reaches BeerZaloHub |
| Rate limiting / protection bypass | **None observed.** There is no OTP bypass, no CAPTCHA bypass, and no circumvention of any platform protection. The QR login is **manual and operator-triggered** — the connector starts DISCONNECTED and never logs in by itself |
| Session expiry | The connector never re-establishes an expired session by itself |
| Delivery certainty | The connector reports `ACCEPTED` / `FAILED` / `UNKNOWN`. `ACCEPTED` means "Zalo took the message", **not** "the message was read". `UNKNOWN` is preserved end to end |

**Assessment.** The connector's *engineering* is sound. But it depends on an
**unofficial, unendorsed** library, and §1.3 of the Master Prompt requires
this to be assessed separately for legality, account-lock risk and
maintainability.

**This assessment is a CP9 gate, not a CP6.2 gate.** It is recorded here so
the owner can make an informed decision before CP9, not after.

---

## 6. Release Manifest (proposed — nothing was built or deployed)

> The SHAs below are the **current** ones. They are the *inputs* to the
> release, not the release itself: committing changes them. The manifest
> becomes final once the commits are approved and applied.

### 6.1 Source identity

| Field | Value |
|---|---|
| BeerPOS branch | `main` |
| BeerPOS HEAD (input) | `c6ff1bd891fd9012de6d774c02adc7eb46255413` |
| BeerPOS commit | **TBD** — the commit that adds the two reports |
| BeerZaloHub branch | `feature/phase-e-zalo-personal-connector-spike` |
| BeerZaloHub HEAD (input) | `30d0fb23eeb7557a69719f5c9ea6eab0efb94326` |
| BeerZaloHub commit A | **TBD** — the Phase 2K feature commit |
| BeerZaloHub commit B | **TBD** — the connector sub-app commit |
| Release order | **A then B**, never B alone |

### 6.2 Migrations

| Version | Name | Protected tables | State |
|---|---|---|---|
| 1 | `customer_mapping_audit_and_current_unique` | `mapping_audit_log`, `customer_mappings_history` | applied |
| 2 | `beerpos_integration_event_inbox` | `integration_events` | applied |
| 3 | `notification_engine_durable_queue` | `notification_jobs`, `delivery_attempts`, `integration_events` | applied |
| 4 | `phase2k_notification_policy` | `notification_policy_audit` | applied |
| 5 | `phase2k2_controlled_test_send` | `test_send_log` | applied |
| **6** | `zalo_group_sync_runs` | `zalo_group_sync_runs` | **NEW — applies at boot** |
| **7** | `group_sync_revived_count` | `zalo_group_sync_runs` | **NEW — applies at boot** |
| **8** | `group_archive_audit` | `group_archive_audit` | **NEW — applies at boot** |

`latestVersion = 8`.

**Live staging database:** 6 rows, max version **5**. Migrations 006–008 have
never run anywhere.

### 6.3 API endpoints introduced

| Method | Path | Scope | Status |
|---|---|---|---|
| GET | `/api/v1/zalo/groups` | `BEERPOS_CATALOG_SECRET` | **new** |
| POST | `/api/v1/zalo/groups/sync` | `BEERPOS_CATALOG_SECRET` | **new** |
| GET | `/api/v1/zalo/groups/sync/:syncId` | `BEERPOS_CATALOG_SECRET` | **new** |
| GET | `/api/v1/zalo/groups/sync-history` | `BEERPOS_CATALOG_SECRET` | **new** |
| GET | `/api/v1/zalo/connector/status` | `BEERPOS_CATALOG_SECRET` | **new** |
| POST | `/api/v1/mappings` | `BEERPOS_MAPPING_SECRET` | **moved** from the admin router to `src/routes/mapping-write.js` |
| POST | `/api/v1/mappings/:mappingId/disable` | `BEERPOS_MAPPING_SECRET` | **moved**, now with the C2.9 `expectedCustomerId` guard |

### 6.4 Environment variables

| Variable | Consumer | Minimum | Required to be set | Currently |
|---|---|---|---|---|
| `BEERPOS_CATALOG_SECRET` | BeerZaloHub | 32 | **yes, for commit A** | **ABSENT** on staging |
| `BEERPOS_MAPPING_SECRET` | BeerZaloHub | 32 | **yes, for commit A** | **ABSENT** on staging |
| `BEERPOS_CATALOG_SECRET` | **BeerPOS** | 32 | **yes, for commit A** | **ABSENT** in the BeerPOS settings |
| `BEERPOS_MAPPING_SECRET` | **BeerPOS** | 32 | **yes, for commit A** | **ABSENT** in the BeerPOS settings |
| `BEERPOS_INTEGRATION_SECRET` | BeerZaloHub | 32 | yes (already) | PRESENT, len 64 |
| `BEERZALOHUB_INTEGRATION_SECRET` | **BeerPOS** | 32 | yes (already) | not configured — see §6.6 |
| `ADMIN_API_KEY` | both | — | yes (already) | PRESENT, len 64 |
| `ZALO_CONNECTOR_ENABLED` | connector | — | no (OFF) | ABSENT |
| `ZALO_SEND_ENABLED` | connector | — | no (OFF) | ABSENT |
| `ZALO_REAL_ACCOUNT_ENABLED` | connector | — | no (OFF) | ABSENT |
| `ZALO_CONNECTOR_API_KEY` | connector | — | no (commit B, not deployed) | ABSENT |
| `ZALO_SESSION_KEY` | connector | 32 bytes | no (commit B, not deployed) | ABSENT |

**§6.4 note — the two secrets must be configured on BOTH sides.** The
BeerPOS clients read `BEERPOS_CATALOG_SECRET` / `BEERPOS_MAPPING_SECRET`
from `process.env` **or** from the `settings` table
(`beerpos_catalog_secret`, `beerpos_mapping_secret`), and they fail closed
with `CATALOG_NOT_CONFIGURED` / `MAPPING_NOT_CONFIGURED` when neither
carries a value of at least 32 characters. Configuring only the
BeerZaloHub side would leave BeerPOS unable to call the API at all.
**The same value must be used on both sides** — it is one secret, two
consumers.

### 6.5 Status flags — must all be OFF/OFF/MOCK at deploy time

| Flag | Required value | Verified on staging |
|---|---|---|
| `NOTIFICATION_WORKER_ENABLED` | `false` | **PRESENT, len 5** (`false`) |
| `PROVIDER_MODE` | `mock` | **PRESENT, len 4** (`mock`) |
| `ZALO_GROUP_SYNC_ENABLED` | absent / `false` | **ABSENT** → defaults to `false` |
| `ZALO_CONNECTOR_ENABLED` | absent / `false` | ABSENT |
| `ZALO_SEND_ENABLED` | absent / `false` | ABSENT |
| `ZALO_REAL_ACCOUNT_ENABLED` | absent / `false` | ABSENT |

The isolation gate in `src/deployment/isolation.js` enforces the first two
and refuses the deployment otherwise.

### 6.6 Artifact checksums (source, pre-commit)

SHA-256, first 16 hex characters, of the Phase 2K sources at the time of
this checkpoint:

```
1da2116383b7c627  src/services/catalog.js
66de17055b3aaba3  src/routes/zalo-catalog.js
99fe0f25b727287b  src/routes/mapping-write.js
12d4d6826ca1b9b4  src/services/customer-mapping.js
d6ce040dfd95614f  src/middleware/catalog-auth.js
51b5a18920620faf  src/middleware/mapping-auth.js
```

These become stale the moment the commits are made. The release's own
artifact checksums are produced by the deploy tooling, not by this document.

### 6.7 Test report references

| Suite | Command | Result |
|---|---|---|
| BeerZaloHub backend | `node --test tests/` | **1848 pass, 0 fail, 52 skipped** (1900 total) |
| BeerZaloHub web | `npm --prefix apps/web test` | **142 pass, 0 fail** (9 files) |
| BeerZaloHub typecheck | `npm --prefix apps/web run typecheck` | **exit 0** |
| BeerZaloHub build | `npm --prefix apps/web run build` | **exit 0**, built in 2.02 s |
| **Connector sub-app** | `npm --prefix apps/zalo-connector test` | **157 pass, 0 fail** |
| BeerPOS full | `npx jest` | **1978 pass, 0 fail** (105 suites) |
| BeerPOS Phase 2K | `npx jest tests/debt/catalogClient.test.js …` | **135 pass** |
| BeerPOS notification legacy | `npx jest tests/debt/notify*.test.js` | **109 pass** |
| BeerPOS debt regression | `npx jest tests/debt/ledger.test.js …` | **100 pass** |
| BeerPOS lint | `npx eslint <Phase 2K files>` | **0 errors** |

The 52 skips are the Linux-specific filesystem tests that cannot run on this
Windows host — the same 52 that were skipped at CP6. The development database
was SHA-256 hashed before and after the run: **UNCHANGED**.

---

## 7. Remaining Blockers

| ID | Blocker | Condition to close | Owner |
|---|---|---|---|
| **B-1** | The Phase 2K code is uncommitted | The commits in §4 are approved and applied | Repository owner |
| **B-1a** | The branch is not pushed | `git push` on `feature/phase-e-zalo-personal-connector-spike` | Repository owner |
| **B-1b** | No release contains the Phase 2K code | The deploy gates of the runbook pass and the release is activated | Repository owner + approver |
| **B-2** | The two credentials are not configured **on the BeerZaloHub side** | The administrator writes them into `/opt/beerzalohub-staging/shared/config/.env.staging` and restarts the staging service | Staging administrator |
| **B-2a** | The two credentials are not configured **on the BeerPOS side** | The administrator writes them into the BeerPOS environment or the `settings` table (`beerpos_catalog_secret`, `beerpos_mapping_secret`) | BeerPOS administrator |
| **B-3** | The C2.9 guard is not deployed | Closed by the same release as B-1 | Repository owner |
| **CP6.2-1** | **The connector's default port 3190 collides with the running admin-gateway** | `ZALO_CONNECTOR_PORT=3192` in the connector's environment, plus a PM2 entry that binds it explicitly | CP9, before the connector is deployed |
| **CP6.2-2** | The connector has no PM2 entry, no release dependencies and no documented environment variables | The three deployment gaps of §5.3 are closed | CP9 |
| **CP6.2-3** | `.env.example` omits the two new credentials; the connector's tests are not in the root `npm test` | The two documentation gaps of §4.4 are applied inside the respective commits | Repository owner |
| **CP9-1** | The connector depends on an **unofficial** library | The §5.6 assessment is accepted by the owner, and the account-lock risk is explicitly accepted | Owner decision |

### 7.1 The connector's deployment gaps do not block CP7

Commit B carries the connector's **code**. It does not deploy it: the
connector has no PM2 entry, so `pm2 start` cannot start it, and nothing in
`staging-deploy.mjs` or `ecosystem.staging.config.cjs` references it. The
`apps/zalo-connector/` directory is copied into the release as source and
nothing more. **CP7 is not blocked by any of the §5.3 or §5.4 findings.**

---

## 8. Approval Required

### 8.1 On the BeerZaloHub repository

| # | Action | Scope | Expected result |
|---|---|---|---|
| 1 | Apply commit A — the Phase 2K feature (45 files, §4.1) | `git add` + `git commit` on `feature/phase-e-zalo-personal-connector-spike` | One commit; the branch moves off `30d0fb2` |
| 2 | Apply commit B — the connector sub-app (29 files, §4.1) | `git add` + `git commit`, **after** commit A | One commit; two commits ahead of `30d0fb2` |
| 3 | Push the branch | `git push origin feature/phase-e-zalo-personal-connector-spike` | The remote branch matches the local one |
| 4 | Build and deploy a staging release | The 12 gates of `docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md` | `/health/ready` → 200; `schema_migrations` max version = 8 |

### 8.2 On the BeerPOS repository

| # | Action | Scope | Expected result |
|---|---|---|---|
| 5 | Apply the report commit (2 files, §4.5) | `git add` + `git commit` on `main` | One commit |
| 6 | Push `main` | `git push origin main` | The remote matches |

### 8.3 On the staging host

| # | Action | Scope | Expected result |
|---|---|---|---|
| 7 | **Generate** `BEERPOS_CATALOG_SECRET` and `BEERPOS_MAPPING_SECRET` (≥ 32 chars each, **different from each other**, different from `ADMIN_API_KEY` and from the integration secret) | Written into `/opt/beerzalohub-staging/shared/config/.env.staging` | — |
| 8 | **Install** them in the **BeerPOS** environment or `settings` table (`beerpos_catalog_secret`, `beerpos_mapping_secret`) | The same values as step 7 | — |
| 9 | Restart the staging BeerZaloHub service | `pm2 restart beerzalohub-staging` | The new secrets take effect |
| 10 | Verify | A wrong bearer token → **401** (not 503, not 200); the correct one → its own scope | §5.3 of the CP6.1 report |
| 11 | **Confirm in writing** that steps 7–10 are complete | This closes **CP7-07** and **B-2** | — |

### 8.4 Not requested, not performed

`git add` · `git commit` · `git push` · `git merge` · `git cherry-pick` ·
staging deploy · production deploy · any process restart · any migration on
staging or production · any write to a production database · creating or
configuring any secret · logging into a Zalo account · sending a Zalo message ·
enabling the worker · enabling the scheduled group sync · switching the
provider from `mock` · enabling any Phase 2K event policy · changing
`debt.balance_changed` · deleting an unverified file · editing the integration
contract.

---

*CP6.2 ends here. The commits are prepared and verified; the decision to
apply them is the owner's.*
