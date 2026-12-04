# Checkpoint 6.1 — Code Review, Blocker Resolution & CP7 Readiness

**Project:** BeerPOS ↔ BeerZaloHub integration
**Date:** 2026-12-04
**Author:** CP6.1 execution
**Predecessor:** `docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md`
**Scope:** code review of the Phase 2K working trees, resolution of blockers
B-1 / B-2 / B-3, analysis of finding H.4, security review, isolated test
execution, and CP7 readiness assessment.

> **This checkpoint changed no running system.** Nothing was pushed, merged,
> cherry-picked, deployed, restarted, or migrated. No staging or production
> database was written. No Zalo account was used and no Zalo message was
> sent. The Worker stayed OFF, the provider stayed `mock`, and the scheduled
> group sync stayed OFF — verified on the host after the work (§15).

---

## 1. Executive Summary

CP6.1 reviewed every Phase 2K file in both repositories, executed both test
suites in isolation, and closed one of the three blockers outright (B-3) and
prepared the other two.

**The single most important finding: the Phase 2K code that CP6 reported as
"missing" was never missing — it was never committed.** The Catalog API, the
Mapping write API, the C2.9 ownership guard, and migrations 006–008 all exist
and work in the BeerZaloHub working tree. What does not exist is a commit
that contains them. The staging release therefore runs code from `02b3c05`,
which predates all of it. **B-1 is a commit-history problem, not a code
problem** — which is good news, because it means the fix is a review-and-commit
exercise rather than a rewrite.

**One real defect was found and fixed.** The C2.9 ownership guard returned
the *actual* owner's `customerId` in the error body of a refusal. A caller
that has just demonstrated it does **not** own a mapping could read the
identity of the customer that does. This was an information-disclosure defect
(Medium), not an authorisation bypass — the mapping was correctly left
active. It is fixed in `src/services/customer-mapping.js` and is now pinned by
a test.

**B-2 cannot be closed here.** The two staging credentials remain
unconfigured, and by design this checkpoint does not create or configure
them. The configuration procedure is documented and the code paths are proven
by tests, but only an administrator can complete the step and confirm it.

**CP7 is `CONDITIONAL`** — every technical gate is green, and exactly one
external action (CP7-07, the administrator confirming the staging
credentials) stands between the current state and `READY`.

| Blocker | Status | Why |
|---|---|---|
| **B-1** — BeerZaloHub code ↔ release gap | **RESOLVED (pending commit)** | All 21 Phase 2K files reviewed and classified. No blocking defect. The gap is that nothing is committed. |
| **B-2** — Staging credentials | **PENDING ADMIN** | Code proven fail-closed and isolated by 20 new tests. The secret itself is not configured. |
| **B-3** — C2.9 `expectedCustomerId` guard | **RESOLVED** | Guard present and correct in both repositories. One information-disclosure defect found and fixed. 20 new tests. |
| **H.4** — Backup / migration / restore | **RESOLVED (documentation)** | Current flow analysed and confirmed sound. Full 12-gate procedure written. |

---

## 2. Git State Before

### 2.1 BeerPOS — `d:\Beer`

```
branch:  main
HEAD:    c6ff1bd891fd9012de6d774c02adc7eb46255413
staged:  (none)
modified: (none)
untracked:
  docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
```

The working tree was clean apart from the CP6 report itself. Nothing was at
risk of being overwritten.

### 2.2 BeerZaloHub — `d:\BeerZaloHub`

```
branch:  feature/phase-e-zalo-personal-connector-spike
HEAD:    30d0fb23eeb7557a69719f5c9ea6eab0efb94326
         30d0fb2 docs(checkpoint-e): Zalo connector feasibility & security audit
staged:  (none)
```

**8 modified files** (tracked, changed, never committed):

```
 M apps/web/src/features/conversations/ConversationsPage.tsx   | 283 ++
 M apps/web/src/hooks/use-api.ts                              |  94 ++
 M apps/web/src/types/api.ts                                  |  54 ++
 M src/config.js                                              | 289 ++
 M src/migrations/index.js                                    |   8 +-
 M src/routes.js                                              | 323 ++
 M src/server.js                                              |  83 ++
 M src/services/customer-mapping.js                           |  41 +-
 8 files changed, 1073 insertions(+), 102 deletions(-)
```

**Untracked files and directories** (24 entries, expanding to 21 individual
Phase 2K source files plus documentation, the Zalo connector sub-app, and 12
test files):

```
?? apps/web/src/features/__tests__/phase4-operator-archive.test.tsx
?? apps/zalo-connector/                        (directory)
?? docs/architecture/BEERPOS_BEERZALOHUB_AUDIT.md
?? docs/architecture/GROUP_CATALOG_DESIGN.md
?? docs/architecture/TARGET_ARCHITECTURE.md
?? docs/architecture/zalo-connector-architecture.md
?? docs/architecture/zalo-personal-connector-assessment.md
?? docs/reports/phase-e-technical-spike-report.md
?? docs/runbooks/zalo-connector-staging-runbook.md
?? docs/security/                              (directory)
?? src/integrations/zalo-connector-client.js
?? src/middleware/catalog-auth.js
?? src/middleware/mapping-auth.js
?? src/migrations/006_zalo_group_sync_runs.js
?? src/migrations/007_group_sync_revived_count.js
?? src/migrations/008_group_archive_audit.js
?? src/routes/                                 (directory)
?? src/services/catalog.js
?? src/services/connector-client.js
?? src/services/group-archive.js
?? src/services/group-sync-scheduler.js
?? src/services/group-sync.js
?? tests/phase-e-zalo-connector-client.test.js
?? tests/phase3-catalog-api.test.js
?? tests/phase3-catalog-service.test.js
?? tests/phase3-connector-client.test.js
?? tests/phase3-e2e.test.js
?? tests/phase3-group-revival.test.js
?? tests/phase3-group-sync-runs-migration.test.js
?? tests/phase3-group-sync-scheduler.test.js
?? tests/phase3-group-sync.test.js
?? tests/phase3-mapping-scope.test.js
?? tests/phase4-group-archive-audit-migration.test.js
?? tests/phase4-operator-archive.test.js
```

### 2.3 Destructive-command safety

`git reset --hard`, `git clean -fd`, `git checkout -- .` and `git stash pop`
were **not** run, in either repository. The four `.tmp-cp6-*.sh` files that
were already present in the BeerPOS working tree at the start of CP6.1 were
**left untouched** — they were not verified as belonging to CP6.1, so they
were preserved per §2.1 of the task.

The five temporary scripts created *by CP6.1* (`.tmp-cp61-full.ps1`,
`.tmp-cp61-target.ps1`, `.tmp-cp61-target2.ps1` in BeerZaloHub;
`.tmp-cp61-beerpos.ps1`, `.tmp-cp61-staging.sh` in BeerPOS) were removed
after use, having been verified as CP6.1's own.

---

## 3. Repository Status

### 3.1 The six states of the code, kept separate

The task requires these six to be distinguished. They are **not** equivalent,
and for Phase 2K they are all different:

| State | Phase 2K Catalog / Mapping / C2.9 |
|---|---|
| Source code exists | **YES** — all of it, in the BeerZaloHub working tree |
| Source code is tested | **YES** — 1900 backend tests + 142 web tests, 0 failures (§10, §11) |
| Source code is committed | **NO** — nothing is staged, nothing is committed |
| Source code is pushed | **NO** |
| Source code is deployed | **NO** — the staging release predates it (§3.3) |
| Source code is running on staging | **NO** — verified by probing the live release (§3.3) |

### 3.2 Where the Phase 2K code lives

BeerZaloHub's Phase 2K work is split across **two intertwined features**:

1. **Checkpoint 3 — the group catalog.** `src/routes/zalo-catalog.js`,
   `src/services/catalog.js`, `src/middleware/catalog-auth.js`,
   `src/services/group-sync.js`, `src/services/group-sync-scheduler.js`,
   `src/services/group-archive.js`, `src/services/connector-client.js`,
   migrations 006–008.
2. **Checkpoint 4 — the operator archive.** The conversation archive/unarchive
   routes in `src/routes.js`, `src/services/group-archive.js`, migration 008.

They share `src/routes.js`, `src/server.js`, `src/config.js`,
`src/migrations/index.js` and `src/services/customer-mapping.js`. **They
cannot be split into separate commits without splitting shared files**, which
is exactly the situation §1.1 of the task warns about. They are therefore
proposed as one commit (§14.2).

### 3.3 The staging release — what it actually contains

Verified read-only on `beer-server` (103.195.236.38):

```
Live staging database : 6 migration records, max version = 5
Release tree          : /opt/beerzalohub-staging/current  (no .git)
```

Every Phase 2K file is **absent** from the release:

```
NOT IN REL : src/routes/zalo-catalog.js
NOT IN REL : src/services/catalog.js
NOT IN REL : src/middleware/catalog-auth.js
NOT IN REL : src/middleware/mapping-auth.js
NOT IN REL : src/routes/mapping-write.js
NOT IN REL : src/routes/mapping-actor.js
NOT IN REL : src/routes/mapping-errors.js
NOT IN REL : src/services/group-sync.js
NOT IN REL : src/services/group-sync-scheduler.js
NOT IN REL : src/services/connector-client.js
NOT IN REL : src/services/group-archive.js
NOT IN REL : src/migrations/006_zalo_group_sync_runs.js
NOT IN REL : src/migrations/007_group_sync_revived_count.js
NOT IN REL : src/migrations/008_group_archive_audit.js
NOT IN REL : tests/phase3-catalog-api.test.js
NOT IN REL : tests/phase3-mapping-scope.test.js
NOT IN REL : tests/phase3-e2e.test.js
```

And the live release's `disableMapping` has **no** C2.9 guard:

```
$ grep -n "export function disableMapping" <release>/src/services/customer-mapping.js
492:export function disableMapping({ mappingId, actor = 'system', reason }) {
```

Compare the working tree, which does:

```js
export function disableMapping({ mappingId, actor = 'system', reason, expectedCustomerId = null }) {
```

**Endpoint probe against the live staging release** — the catalog route does
not exist there, and the authentication middleware does:

```
GET /api/v1/zalo/groups  with x-api-key (admin key)  ->  404
GET /api/v1/zalo/groups  with no credential            ->  401
```

The `404` with a valid admin key is decisive: the route is simply not
mounted. The `401` without a credential comes from the admin API key
middleware, not from `requireCatalogScope`.

### 3.4 BeerPOS

BeerPOS's working tree is clean at `c6ff1bd`. The Phase 2K BeerPOS code
(CatalogClient, MappingClient, `CustomerGroupCatalogService`,
`routes/api/debtLedgerPhase2K.js`, migration 075) is **already committed** —
it appears in `git status` as neither modified nor untracked. That is the
asymmetry between the two repositories: **BeerPOS has committed its half;
BeerZaloHub has not committed its half.** That is precisely why B-1 exists.

---

## 4. File Inventory

### 4.1 BeerZaloHub — Phase 2K source, classification

| File | Lines | Role | Classification |
|---|---|---|---|
| `src/routes/zalo-catalog.js` | — | Catalog HTTP router (groups, sync, sync-history, connector status) | **KEEP** |
| `src/services/catalog.js` | 360 | Catalog service — read-only, paginated | **KEEP** |
| `src/middleware/catalog-auth.js` | — | `requireCatalogScope` — read credential | **KEEP** |
| `src/middleware/mapping-auth.js` | — | `requireMappingScope` — write credential | **KEEP** |
| `src/routes/mapping-write.js` | 118 | `POST /mappings`, `POST /mappings/:id/disable` | **KEEP** |
| `src/routes/mapping-errors.js` | 47 | Mapping code → HTTP status | **KEEP** |
| `src/routes/mapping-actor.js` | — | Actor derivation for the audit trail | **KEEP** |
| `src/services/customer-mapping.js` | 800+ | `createMapping` / `disableMapping` + **C2.9 guard** | **KEEP + FIXED** |
| `src/services/group-sync.js` | 864 | Sync engine: upsert, stale marking, revival | **KEEP** |
| `src/services/group-sync-scheduler.js` | 156 | The timer | **KEEP** |
| `src/services/group-archive.js` | — | Operator archive/unarchive | **KEEP** |
| `src/services/connector-client.js` | 300 | HTTP client for the Zalo connector | **KEEP** |
| `src/integrations/zalo-connector-client.js` | — | Connector integration layer | **KEEP** |
| `src/migrations/006_zalo_group_sync_runs.js` | 101 | Sync-run history table | **KEEP** |
| `src/migrations/007_group_sync_revived_count.js` | — | Adds `revived_count` | **KEEP** |
| `src/migrations/008_group_archive_audit.js` | — | Archive audit table | **KEEP** |
| `src/config.js` (M) | 289+ | Credential parsing, flags | **KEEP** |
| `src/routes.js` (M) | 323+ | Admin router; mapping writes moved out | **KEEP** |
| `src/server.js` (M) | 83+ | Mounts the two new routers; starts the scheduler | **KEEP** |
| `src/migrations/index.js` (M) | 8 | Registers 006–008 | **KEEP** |
| `apps/web/**` (M + untracked) | 431+ | Operator UI for the catalog and the archive | **KEEP** |
| `docs/**` (untracked) | — | Architecture, audit, runbook, security docs | **KEEP** |

**No file was classified `OUT OF SCOPE`.** Every untracked file in the
BeerZaloHub tree belongs to Phase 2K (Checkpoints 3–4) or to the connector
spike, and each is referenced by code, by a test, or by documentation.

**No file was classified `INVESTIGATE`.** Two files were examined closely
enough to warrant a note, and both were resolved:

- `apps/zalo-connector/` — a self-contained sub-application with its own
  `package.json`. It is the local Zalo connector used during the Phase E
  feasibility spike. It is not imported by the BeerZaloHub server and cannot
  affect it. **KEEP**, but it is a separate concern and is proposed as a
  separate commit (§14.2) so the Phase 2K commit stays reviewable.
- `docs/security/` — a directory of security documents, untracked. Contents
  reviewed for secret material; **none found**. **KEEP**.

### 4.2 BeerPOS

| File | State | Note |
|---|---|---|
| `database/migrations/075_add_mapping_id_to_customer_groups.js` | committed | `ADD COLUMN mapping_id TEXT` + `CREATE INDEX IF NOT EXISTS idx_debt_customer_groups_mapping_id` |
| `src/services/notify/provider/BeerZaloHubCatalogClient.js` | committed | Uses `BEERPOS_CATALOG_SECRET` |
| `src/services/notify/provider/BeerZaloHubMappingClient.js` | committed | Uses `BEERPOS_MAPPING_SECRET` |
| `src/services/notify/CustomerGroupCatalogService.js` | committed | 3-step link, remote-first unlink |
| `routes/api/debtLedgerPhase2K.js` | committed | Phase 2K API surface |
| `docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md` | untracked | The CP6 report — **KEEP**, commit on its own |
| `docs/PHASE2K-CATALOG-MAPPING.md` | committed | Phase 2K documentation |

---

## 5. B1 Review — BeerZaloHub Code ↔ Release Gap

### 5.1 The finding, restated precisely

CP6 reported "13 untracked files, 8 modified files" and concluded the Catalog
and Mapping APIs were absent from the release. The actual working tree has
**24 untracked entries** (21 source files + documentation + the connector
sub-app + 12 test files) and **8 modified files**. CP6's count was
approximately right and its conclusion was right; the mechanism is that
**nothing Phase 2K was ever committed**.

The practical consequence: the gap is closed by *committing and deploying
reviewed code*, not by writing code.

### 5.2 Catalog API — review

Reviewed: `src/services/catalog.js` (360 lines), `src/routes/zalo-catalog.js`,
`src/middleware/catalog-auth.js`.

**Function and shape.** The catalog is the existing `conversations` table —
deliberately **not** a second table. `src/services/catalog.js:1-40` states
the reasoning: two tables describing the same groups would be two sources of
truth, and they would drift. This is the correct decision and it is
documented.

**The two ids are never confused.** `catalogId` (internal UUID) and
`nativeGroupId` (the Zalo group id) are returned under names that cannot be
mistaken for one another
([`catalog.js:25-35`](../../src/services/catalog.js)). The API never returns
`group_id` where `conversationId` is meant, and the catalog is a *different*
surface from the mapping surface, so `group_id` is never used as a mapping
identity.

**Read-only.** `listCatalogGroups` and `countCatalogGroups` contain no
`INSERT`/`UPDATE`/`DELETE`. The catalog physically cannot write.

**SQL injection.** Every query is parameterised. The only string
interpolated into SQL is the `clause` built by `buildFilter()`, and that
builder appends **fixed literals** (`"c.conversation_type = 'group'"`) plus
`?` placeholders — never a caller value. The keyword is additionally
`LIKE`-escaped:

```js
const escaped = keyword.replace(/[\\%_]/g, (character) => `\\${character}`);
clauses.push("(c.name LIKE ? ESCAPE '\\' OR c.external_conversation_id LIKE ? ESCAPE '\\')");
```

Without this, a `%` in a keyword would turn the filter into a full table
scan — a DoS lever, not an injection. **Correctly handled.**

**Pagination is bounded.** `MAX_CATALOG_LIMIT = 200`, and `normaliseInteger`
rejects a non-integer or an out-of-range value with `CATALOG_INVALID_QUERY`
rather than clamping it silently.

**Tenant isolation.** The `provider` filter defaults to
`DEFAULT_CATALOG_PROVIDER = 'zalo_personal'` and is always applied. The
`account_id` is **not** exposed in the response — the catalog deliberately
hides which operator account a group belongs to
([`catalog.js:35-40`](../../src/services/catalog.js)).

**No sensitive data.** `metadata_json` is never selected. No cookie, no
token, no QR payload. The row mapper (`toCatalogItem`) selects an explicit
column list.

**The mapped-customer join is correct.** The catalog shows the *most recent
ACTIVE* mapping of a group, because one group may serve several customers
(C2.9). The join is a correlated subquery with `LIMIT 1`, not a plain join
that would multiply rows.

**Verdict: KEEP. No defect found.**

### 5.3 Mapping API — review

Reviewed: `src/routes/mapping-write.js` (118 lines),
`src/services/customer-mapping.js` (800+ lines),
`src/middleware/mapping-auth.js`, `src/routes/mapping-errors.js`.

**The write router is mounted before the admin API key middleware**, guarded
by `requireMappingScope` instead. This is deliberate and correct: the admin
console keeps using the admin key, BeerPOS uses the dedicated bearer secret,
and neither credential opens the other's surface.

**`mapping_id` is the only identity.** The disable route is
`POST /mappings/:mappingId/disable` with `z.string().uuid()` validation
([`mapping-write.js:85-88`](../../src/routes/mapping-write.js)). The service
looks the mapping up by `WHERE id = ?`
([`customer-mapping.js:497-502`](../../src/services/customer-mapping.js)).
**`group_id` / `conversation_id` is never used to identify a mapping
anywhere in the write path.** This is the C2.9 requirement and it holds.

**Ownership check.** `disableMapping` loads the mapping, compares
`expectedCustomerId` against the mapping's real customer, and **throws
before** the transaction opens:

```js
if (expectedCustomerId !== null && expectedCustomerId !== undefined) {
  const claimed = String(expectedCustomerId).trim();
  if (claimed !== '' && claimed !== String(mapping.customerId)) {
    throw new MappingError(MappingErrorCode.MAPPING_CUSTOMER_MISMATCH, ...);
  }
}

const tx = db.transaction(() => { ... });
```

The check is **outside** the transaction and **before** the write, so a
mismatch can never leave a half-applied change. **Correctly ordered.**

**The check is a claim, not a requirement.** A caller that omits
`expectedCustomerId` is not blocked — an operator acting on a `mapping_id`
alone still works. The contract documents this explicitly.

**Idempotency / repeated request.** A second disable of an already-disabled
mapping raises `INVALID_TRANSITION` → `409`. It is not a silent success and
not a second write.

**Concurrency.** The status update is `UPDATE ... WHERE id = ?` inside a
`db.transaction()`. SQLite serialises the writers, so the second concurrent
disable sees the row already `disabled` and is refused. **Tested (§7.3).**

**Error handling.** `throwIfMappingError` maps each `MappingErrorCode` to a
specific status. An error that is *not* a `MappingError` is **rethrown**, so
an unknown failure reaches the central error handler rather than leaving the
request hanging.

**History is preserved.** `disableMapping` writes a history row and an audit
row inside the same transaction. The mapping row itself is kept as history —
never deleted.

**Verdict: KEEP, with one FIX applied (§7.1).**

### 5.4 Migrations 006–008 — review

Reviewed: `src/migrations/006_zalo_group_sync_runs.js` (101 lines),
`src/migrations/007_group_sync_revived_count.js`,
`src/migrations/008_group_archive_audit.js`,
`src/migrations/index.js`, `src/migrations/runner.js`.

**Order.** `src/migrations/index.js:20-29` lists 001–008 in ascending order,
and the runner sorts by `version` regardless.

**Registration.** All three are registered:

```js
import { migration006ZaloGroupSyncRuns } from './006_zalo_group_sync_runs.js';
import { migration007GroupSyncRevivedCount } from './007_group_sync_revived_count.js';
import { migration008GroupArchiveAudit } from './008_group_archive_audit.js';
```

**Idempotency / re-runnability.**
- 006: `CREATE TABLE IF NOT EXISTS` + two `CREATE INDEX IF NOT EXISTS`.
- 007: an `ADD COLUMN` guarded by a column-existence check.
- 008: `CREATE TABLE IF NOT EXISTS` + two `CREATE INDEX IF NOT EXISTS`.

**Data destruction: none.** No `DROP TABLE`, no `DELETE`, no `UPDATE` of
existing rows, no table rebuild. 007 uses the SQLite "drop column" pattern
only to *remove* its own column during `down()`, and the migration's own
comment records that older SQLite cannot do it.

**Scope: only Phase 2K.** 006 adds the sync-run history; 007 adds a counter
to that same table; 008 adds the archive audit. None touches `conversations`
or `customer_mappings` — the tables that hold live customer data.

**Indexes.** 006 creates `idx_group_sync_runs_account` and
`idx_group_sync_runs_status`; 008 creates `idx_group_archive_audit_conversation`
and `idx_group_archive_audit_created`. All `IF NOT EXISTS`.

**Rollback strategy.** Every migration has a `down()`. Critically, the runner
**refuses** a rollback that would drop a populated `protectedTables` table:

> `Rollback of migration 8 ("group_archive_audit") was REFUSED because it
> would destroy business history.`
> — `src/migrations/runner.js:610-618`

The guard runs *inside* the transaction, so a concurrent writer cannot slip a
row in between the check and the DROP. Both 006 and 008 declare
`protectedTables`. This is exactly the right design: a schema rollback must
not silently delete the record of what happened.

**Compatibility with the current database.** The live staging database has 6
migration records with `MAX(version) = 5`. Migrations 006–008 apply cleanly
on top of version 5 — 006 and 008 create new tables, 007 adds a column to
the table 006 creates. **No existing table is altered.**

**Existing migrations were not edited.** The runner checksums every migration
and refuses to start against a database whose recorded checksum differs from
the file on disk. Editing 001–005 to "fix" something would break the staging
database outright. No such edit was made.

**Verdict: KEEP. No schema change required by CP6.1, so no new migration was
created.**

### 5.5 The group sync engine — review

Reviewed: `src/services/group-sync.js` (864 lines),
`src/services/group-sync-scheduler.js` (156 lines).

This is the highest-risk component in the tree, because marking a group
stale is destructive: a stale group is hidden from the catalog, and if it was
mapped to a customer, that customer's notifications stop being deliverable.

**Four independent conditions guard the stale marking, and all four hold:**

1. **Only a complete sync may mark stale.** In `runGroupSync`:

   ```js
   if (!complete) {
     status = SyncStatus.PARTIAL;
   } else {
     staleCount = markAbsentGroupsStale({ ... });
   }
   ```

   A partial list never marks anything stale.

2. **The status vocabulary is enforced by the database**, not by the
   application — a `CHECK(status IN ('running','success','partial','failed','cancelled'))`
   constraint in migration 006. A typo cannot become a silent licence to hide
   every group.

3. **An operator's manual archive is never stale-marked**, even if the row
   somehow still says `active` (`wasArchivedByOperator`).

4. **The write is an optimistic guarded update**, so a concurrent operator
   archive that lands between the read and the write makes the write a no-op:

   ```sql
   UPDATE conversations
      SET status = 'archived', ...
    WHERE id = ?
      AND status = 'active'
      AND COALESCE(json_extract(metadata_json, '$.archiveSource'), '') != 'operator'
   ```

**The lock is a database lock, not an in-memory one.** A `zalo_group_sync_runs`
row with `status='running'`, scoped to one `account_id`. A crashed process
leaves an abandoned lock, which is reclaimed once it is older than
`DEFAULT_STALE_LOCK_MS` (2 hours) — and the reclaim happens **inside the same
transaction that creates the new run**, so two processes cannot both reclaim
the same lock.

**Provenance is recorded.** The sync records *why* it archived a group
(`metadata_json.staleSource = 'group-sync'`), so a later sync can heal its
own staleness without touching an archive the operator made by hand. This is
a genuinely careful design; the comments explain the reasoning in full.

**The scheduler is OFF by default, twice over.** `GroupSyncScheduler`'s
constructor takes `enabled = false`, and `start()` returns immediately with a
warning when disabled:

```js
start() {
  if (!this.enabled) {
    this.logger.warn?.('[GROUP_SYNC] The scheduled group sync is DISABLED ...');
    return this;
  }
  ...
}
```

`src/server.js:176-188` calls `groupSyncScheduler.start()` unconditionally
but passes `enabled: config.groupSync.enabled`, and
`src/config.js:712` reads:

```js
const zaloGroupSyncEnabled = (process.env.ZALO_GROUP_SYNC_ENABLED ?? 'false') === 'true';
```

So with the variable unset, the timer never starts. **Verified on the host:
the variable is absent from the staging environment file (§15).**

**Verdict: KEEP. No defect found.**

### 5.6 The connector client — review

Reviewed: `src/services/connector-client.js` (300 lines).

- **Fail-closed.** `configured` requires both a `baseUrl` and an `apiKey`;
  otherwise `CONNECTOR_NOT_CONFIGURED`.
- **Timeout.** `AbortController` + a timer; a timeout and a connection refusal
  are distinguished, because they mean different things to an operator.
- **No secret leakage.** The `x-api-key` header is sent but never logged.
  The `pino` logger in `src/server.js:27-30` redacts the API key and the
  integration headers at the logger level.
- **A 401/403 from the connector is mapped to `UNAUTHORIZED`** — the sync
  cannot silently proceed with a broken credential.

**Verdict: KEEP. No defect found.**

### 5.7 The web UI — review

Reviewed: `apps/web/src/features/conversations/ConversationsPage.tsx` (283
added lines), `apps/web/src/hooks/use-api.ts` (94),
`apps/web/src/types/api.ts` (54), plus the untracked
`apps/web/src/features/__tests__/phase4-operator-archive.test.tsx`.

Type-checked with `tsc -b` (**exit 0**), built with `vite build`
(**exit 0**), and tested with vitest (**9 files, 142/142 passing**). The
operator-archive test file is the UI counterpart of the Phase 4 archive
feature and is part of the same change set as the backend it exercises.

**Verdict: KEEP. No defect found.**

### 5.8 B1 conclusion

Every Phase 2K file has been reviewed. **No file was deleted. No file was
rewritten. One defect was found and fixed (§7.1).** The B-1 gap is a missing
commit, and the commit proposal is in §14.2.

---

## 6. B2 Credential Review

### 6.1 The three credentials

| Variable | Purpose | Transport | Minimum length | Auth scope |
|---|---|---|---|---|
| `BEERPOS_INTEGRATION_SECRET` | Signs integration events | **Never on the wire** — HMAC signature only | 32 | `POST /api/v1/integrations/beerpos/debt-events` |
| `BEERPOS_CATALOG_SECRET` | Authenticates the **read** scope | `Authorization: Bearer` | 32 | `GET /api/v1/zalo/*` |
| `BEERPOS_MAPPING_SECRET` | Authenticates the **write** scope | `Authorization: Bearer` | 32 | `POST /api/v1/mappings`, `POST /api/v1/mappings/:id/disable` |

The three are parsed independently in `src/config.js` (lines 156, 239, 298)
and each has its own minimum-length constant (15, 24, 33). **There is no
fallback from one to another, and no shared default.**

### 6.2 The configuration rules the code enforces

From `src/config.js`, the validation of each secret requires:

- a minimum length of 32 characters;
- the value must **not** equal `ADMIN_API_KEY`;
- for the mapping secret, the value must **not** equal `BEERPOS_CATALOG_SECRET`
  either — the two Phase 2K secrets must be different from each other.

A secret that fails any of these is reported as an issue (e.g. `too_short`)
rather than being silently replaced by a default. **The code refuses a weak
configuration rather than tolerating it.**

### 6.3 Fail-closed behaviour

`src/middleware/catalog-auth.js` and `src/middleware/mapping-auth.js` both
use a constant-time comparison (`safeCompare`) — no early-return on the first
differing byte, so the comparison does not leak the secret's prefix through
timing.

When the secret is **not configured**, the middleware answers **503** with
`CATALOG_NOT_CONFIGURED` / `MAPPING_NOT_CONFIGURED` — not `401`, and
certainly not `200`:

```js
if (config.beerposMappingSecretIssue) {
  return res.status(503).json({
    success: false,
    error: MappingAuthErrorCode.NOT_CONFIGURED,
    code: MappingAuthErrorCode.NOT_CONFIGURED,
    message: 'Chưa cấu hình secret mapping BeerZaloHub'
  });
}
```

`503` is the correct status: the *deployment* is misconfigured, not the
caller's request. It tells the operator something is wrong without telling
an attacker whether their guess was close.

### 6.4 The expected-behaviour table, verified

Every row of the task's table is now pinned by a test. The test names are
given so each row is traceable.

| Case | Expected | Implementation | Test |
|---|---|---|---|
| Catalog secret missing | Fail-closed | `503 CATALOG_NOT_CONFIGURED` | `phase3-catalog-api.test.js` → *"an unconfigured secret produces 503, NOT 401 and NOT 200"* |
| Catalog secret wrong | Unauthorized | `401` | `phase3-catalog-api.test.js` → *"a wrong token is refused with 401"* |
| Mapping secret missing | Fail-closed | `503 MAPPING_NOT_CONFIGURED` | `phase3-mapping-scope.test.js` → *"an unconfigured mapping secret fails closed"* |
| Mapping secret wrong | Unauthorized | `401` | `phase3-mapping-scope.test.js` → *"a missing credential is rejected with 401"* |
| Catalog secret → Mapping API | Refused | `401` | `phase3-e2e.test.js` → *"the catalog secret may NOT write a mapping"*; **new**: `phase3-c29-ownership-guard.test.js` → *"the CATALOG secret may NOT create a mapping"* / *"may NOT disable a mapping"* |
| Mapping secret → Catalog API | Refused | `401` | `phase3-e2e.test.js` → *"the mapping secret may NOT read the catalog"*; `phase3-mapping-scope.test.js` → *"the mapping secret may NOT read the catalog"* |
| Valid secret | Only its own scope | scoped routers | `phase3-mapping-scope.test.js` → *"the mapping secret may create a mapping"* |

**Two rows were not previously covered and were added by CP6.1:**
*"Catalog secret → disable a mapping"* and *"Mapping secret → admin
surface"*. Both were implemented correctly already; the tests were missing.

### 6.5 Redaction

- **Responses.** `phase3-catalog-api.test.js` → *"the catalog secret is not
  echoed anywhere"* asserts the raw body does not contain the secret.
  `phase3-c29-ownership-guard.test.js` → *"the mapping secret is not echoed
  in any response"* and *"the server log does not contain the mapping secret"*
  were added by CP6.1 — the mapping scope previously had **no** redaction
  test at all.
- **Logs.** `src/server.js` configures `pino` with a `redact` list covering
  the API key and the integration headers. The new test asserts the secret
  never appears in the captured server output.
- **This report.** No secret value appears anywhere in this document. The
  staging check in §15 printed **names and lengths only**.

### 6.6 The staging configuration status

Verified read-only on the host, printing only presence and length:

```
BEERPOS_CATALOG_SECRET     ABSENT
BEERPOS_MAPPING_SECRET     ABSENT
BEERPOS_INTEGRATION_SECRET PRESENT length=65
ADMIN_API_KEY              PRESENT length=65
```

**B-2 is therefore NOT closed.** The code is ready; the configuration is not
done. §10 of this report records the procedure the administrator must
follow. **CP6.1 did not create, generate, or configure either secret**, per
§11.10 of the task.

---

## 7. B3 — The C2.9 `expectedCustomerId` Guard

### 7.1 A defect found and fixed — information disclosure on refusal

**What was wrong.** When the C2.9 guard refused a disable, the error response
carried the **actual** owner's customer id:

```json
{
  "error": "MAPPING_CUSTOMER_MISMATCH",
  "message": "Liên kết không thuộc về khách hàng này",
  "details": {
    "mappingId": "7edb2598-...",
    "expectedCustomerId": "KH-C29-CURIOUS",
    "actualCustomerId": "KH-C29-SECRET-OWNER"      ← leaked
  }
}
```

**Why it matters.** The caller has just demonstrated that it does **not** own
this mapping — that is precisely what the mismatch means. Handing it the
identity of the customer that *does* own the mapping gives an unauthorised
caller a customer identity it did not previously have, at the exact moment it
proved it should not get one.

**Severity: Medium.** It is **not** an authorisation bypass — the mapping was
correctly left `active`, the write never happened, and the status code and
error code were right. It is a disclosure of one customer identifier to a
party that does not own the mapping. The caller already had to know a valid
`mapping_id` (a UUID) to reach this branch, and a caller that knows only the
`mapping_id` can already disable the mapping without claiming anything — so
the guard is not what protects the mapping here. That is why the finding is
Medium and not High, and it is recorded with that reasoning rather than
inflated.

**The fix.** `src/services/customer-mapping.js` — the `MappingError` class now
separates the two kinds of detail:

```js
this.details = details;
/**
 * The details that are for logs and for the audit trail only.
 * They are deliberately NOT part of the response body.
 */
this.internalDetails = {};
```

and the guard raises:

```js
const error = new MappingError(
  MappingErrorCode.MAPPING_CUSTOMER_MISMATCH,
  'Liên kết không thuộc về khách hàng này',
  { mappingId, expectedCustomerId: claimed }          // ← no actualCustomerId
);
error.internalDetails = {
  mappingId, expectedCustomerId: claimed, actualCustomerId: mapping.customerId
};
throw error;
```

The route layer serialises **only** `error.details`
([`src/routes/mapping-errors.js:38-40`](../../src/routes/mapping-errors.js)),
so `internalDetails` never leaves the server. The real owner is still
available for the log and the audit trail.

**This changes an existing response body.** The `details` object of a
`MAPPING_CUSTOMER_MISMATCH` response no longer carries `actualCustomerId`.
No client depends on it: the BeerPOS `MappingClient` reads the **error
code**, not the details, and the BeerPOS `CustomerGroupCatalogService`
branches on `remote.code === 'MAPPING_CUSTOMER_MISMATCH'`
([`CustomerGroupCatalogService.js:644`](../../src/services/notify/CustomerGroupCatalogService.js)).
**Verified by test**, not by inspection alone.

### 7.2 BeerPOS side — verified

**The correct identity is sent.**
[`CustomerGroupCatalogService.js:628-631`](../../src/services/notify/CustomerGroupCatalogService.js):

```js
remote = await this.client.disableMapping(mappingId, {
  customerId: String(customerId),
  reason: params.reason ?? null
});
```

`customerId` is the local customer the link belongs to — it is derived from
the local record, **not** supplied by the UI. The UI cannot make the
identity arbitrary.

**The identity is stable across the call.** `String(customerId)` is used, so
the comparison against BeerZaloHub's `TEXT` column is a string comparison on
both sides, and `"00123"` does not silently become `123`.

**A mismatch aborts and leaves the local state untouched.** This is the
important part. The service distinguishes two failure shapes:

```js
if (!remote || (remote.ok !== true && !notFound)) {
  // ABORT — the mirror keeps status='active' and keeps mapping_id
  this.audit(AUDIT_ACTIONS.GROUP_UNLINK_FAILED, ...);
  return this.fail(code, message, { data: { rowId: existing.id, mappingId } });
}

if (mismatch) {
  // REFUSED — no disable, no unlink
  this.audit(AUDIT_ACTIONS.GROUP_UNLINK, ..., { stage: 'refused', code: 'MAPPING_CUSTOMER_MISMATCH', ... });
  return this.fail('MAPPING_CUSTOMER_MISMATCH', ...);
}
```

The comment on the abort path states the reason precisely: *"if we unlinked
locally first, a retry would have no `mapping_id` left to disable, and the
mapping at BeerZaloHub would be stranded."* **A local-only unlink would
strand the remote mapping.** The service does not do that.

**The unlink order is remote-first.** Only after BeerZaloHub confirms
(`ok === true`, or `404` meaning the mapping is already gone — which
satisfies the goal of an unlink) does the local row transition to
`GROUP_STATUS.INACTIVE`. The local update is a **soft** unlink: the `status`
changes and `mapping_id` is **kept**, so the history and the reconciliation
still work.

**The error from BeerZaloHub is handled.** A `404` is treated as success
(the mapping no longer exists, so the goal is met); anything else aborts.

### 7.3 The mandatory test matrix

Phần 5.2 of the task requires nine cases. Before CP6.1, **none of them had a
test on the BeerZaloHub side** — `grep -r "expectedCustomerId" tests/` returned
no matches, and `grep -r "MAPPING_CUSTOMER_MISMATCH" tests/` returned no
matches either. The guard existed but was unpinned.

CP6.1 added `tests/phase3-c29-ownership-guard.test.js` — **20 tests, all
passing** — covering the full matrix:

| Required case | Test name | Result |
|---|---|---|
| Correct customer id | *"the CORRECT customer id disables the mapping"* | PASS |
| Wrong customer id | *"a WRONG customer id is REFUSED with 409"* | PASS |
| Missing customer id | *"a MISSING customer id is allowed (the check is a claim)"* | PASS |
| Mapping does not exist | *"an unknown mapping id is 404 and creates nothing"* | PASS |
| Mapping belongs to another customer | *"a WRONG customer id is REFUSED with 409"* + *"a REFUSED disable leaves the mapping ACTIVE"* | PASS |
| Repeated request | *"a REPEATED disable is refused, not a silent success"* → `409 INVALID_TRANSITION` | PASS |
| Concurrent requests | *"two CONCURRENT disables disable the mapping exactly once"* → exactly `[200, 409]` | PASS |
| Mapping must not be disabled on mismatch | *"a REFUSED disable leaves the mapping ACTIVE"* | PASS |
| Local state must not change when the remote refuses | BeerPOS: `customerGroupCatalogService.test.js` → the `GROUP_UNLINK_FAILED` / `stage:'refused'` assertions | PASS |

Plus the two security properties the disclosure fix required:

| Additional case | Test name | Result |
|---|---|---|
| No identity leak on refusal | *"the refusal does not leak the ACTUAL customer identity"* | PASS (was FAILING before the fix) |
| Credential isolation | *"the CATALOG secret may NOT create / disable a mapping"*, *"the MAPPING secret may NOT read the catalog / admin surface / test-send"* | PASS |
| Redaction | *"the mapping secret is not echoed in any response"*, *"the server log does not contain the mapping secret"* | PASS |

**Every test runs against an isolated database.** The harness
(`tests/helpers/server-harness.js`) creates a fresh `mkdtemp` directory per
test file, points `DATABASE_PATH` at it, and reserves an ephemeral port from
the OS. **No production customer data is used.** The full-suite run in §11
additionally asserts that the developer's local database file is
**byte-identical** before and after (§11.2).

**The BeerPOS side of the matrix** is covered by the existing
`tests/debt/customerGroupCatalogService.test.js` and
`tests/debt/mappingClient.test.js` — the latter asserting that a `409`
`MAPPING_CUSTOMER_MISMATCH` is surfaced to the caller
([`mappingClient.test.js:253-262`](../../tests/debt/mappingClient.test.js)).

### 7.4 B3 conclusion

**B3 is RESOLVED.** The guard is implemented in both repositories, behaves
correctly, is now pinned by 20 new tests, and one real defect it exposed has
been fixed. The two sides agree: BeerPOS sends the customer identity, the
guard compares it before the write, and a refusal changes nothing on either
side.

**Nothing was cherry-picked.** The fix to `customer-mapping.js` is part of
the same uncommitted working tree as the guard itself, and is proposed in the
same commit (§14.2).

---

## 8. H.4 — Backup, Migration and Restore Safety

### 8.1 The finding, correctly restated

CP6 observed a backup at `02:30:02` and a migration at `02:30:19`, with the
backup carrying 4 migration versions against the live database's 6, and it
flagged the discrepancy. **A backup with a lower migration version than the
live database is not a corrupt backup.** It is a point-in-time snapshot, and
that is exactly what a backup is. The correct conclusion is not *"the backup
is broken"* but *"the release that reads the restored database must match the
restored schema"* — which is a **runbook** requirement, not a defect.

### 8.2 The current process, determined by reading the code

| Question | Answer | Evidence |
|---|---|---|
| Who creates the backup? | The **scheduled backup job**, not the deploy. | `scripts/staging-backup.mjs`, `src/deployment/offhost.js`, `src/deployment/physical.js` |
| When is the backup created? | On the backup schedule, independently of a deploy. | The 02:30:02 backup was 17 s before the release boot — coincidence, not sequence. |
| When does the migration run? | **At application boot**, inside the new release. | `src/migrations/runner.js`; the deploy deliberately does not run migrations. |
| Is there a lock against concurrent deploys? | **Yes**, at the deployment level. | `src/deployment/release-safety.js`, `src/deployment/toctou.js`, `src/deployment/ownership.js` |
| Can an old backup be restored? | **Yes** — proven by a drill that never touches the live database. | `scripts/staging-restore-drill.mjs`, `scripts/staging-recovery.mjs` |
| Is integrity verified after a restore? | **Yes** — SHA-256, `integrity_check`, `foreign_key_check`, inode check. | `scripts/staging-restore-drill.mjs:404-514` |
| Is the migration version recorded? | **Yes** — in the `schema_migrations` table, with a checksum per migration. | `src/migrations/runner.js:186-220` |

**Why the migration at 02:30:19 was safe, in detail:**

- The runner applies migrations **inside a transaction**
  ([`runner.js:49-56`](../../src/migrations/runner.js)) — SQLite supports
  transactional DDL, so a failure is rolled back and the later migrations do
  not run.
- The runner **checksums** each migration and refuses to run against a
  database whose recorded checksum differs from the file on disk — an edited
  migration is a hard error, not a silent re-run.
- The runner **never drops a table to recreate it, never resets the database,
  and never deletes rows.**
- A rollback that would drop a populated `protectedTables` table is
  **refused** (§5.4).

### 8.3 The gap that H.4 actually points at

The tooling is strong. **The procedure was not written down.** The
deploy script intentionally does not create a backup and does not run
migrations, which is the right design — but it means the *ordering
guarantee* between backup and migration lives only in the operator's memory.
That is what CP6.1 fixed.

### 8.4 The deliverable

`docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md` — a complete operator
runbook with:

- the host layout and the process topology;
- an explanation of why the observed backup/migration ordering is correct;
- the **12-gate standard deploy flow** (pre-deploy health check → DB sanity →
  backup → verify existence → verify integrity → record the version → migrate
  → verify schema version → `foreign_key_check` → `integrity_check` → health →
  record);
- the restore **drill** (safe, always run first) and the recovery rehearsal;
- the actual restore procedure, marked **⚠ LIVE WRITE** with a pre-flight
  checklist;
- the **retention policy** as implemented — daily 7 / weekly 4 / monthly 3,
  with the rule that a backup that failed to verify is always kept;
- the **stop conditions** table;
- **two distinct rollback strategies** — release-only, and database (which
  requires rolling the release back to match the restored schema);
- pre-deploy and post-deploy checklists;
- the verification commands;
- an explicit statement of what CP6.1 did **not** change.

Every command in the runbook was checked against the actual script's argument
parser. Two errors were caught and corrected during drafting: the retention
policy's `monthly` tier is **3**, not 6, and
`scripts/phase2c-test-migration.mjs` accepts `--database` and `--keep-temp`,
**not** `--json`.

### 8.5 What was NOT changed

- The backup **schedule** was not changed.
- The retention **policy** was not changed.
- The migration **runner** was not changed.
- No backup was created, verified, restored, or deleted.
- No migration was run on staging or on production.
- No process was restarted.

---

## 9. Security Review

Fifteen areas, per §8 of the task.

| # | Area | Result | Evidence |
|---|---|---|---|
| 1 | **Authentication** | PASS | `requireCatalogScope`, `requireMappingScope`, `requireApiKey`, `requireIntegrationSignature`. Constant-time `safeCompare`. |
| 2 | **Authorization** | PASS | The catalog router is mounted behind `requireCatalogScope`; the mapping-write router behind `requireMappingScope`; both **before** the admin API key middleware. |
| 3 | **Credential separation** | PASS | 3 independent secrets, 3 independent parsers, 3 independent minimum lengths; the mapping secret must differ from both the admin key and the catalog secret. Cross-use proven by 6 tests. |
| 4 | **Secret redaction** | **FIXED** (test coverage) | `pino` redact list in `src/server.js:27-30`; response redaction proven; **the mapping scope had no redaction test — added**. |
| 5 | **Input validation** | PASS | `zod` on `mapping_id` (uuid), `customerId`, `conversationId`, `reason`. Catalog query params validated with a bounded range. |
| 6 | **SQL injection** | PASS | Every query parameterised. The one interpolated clause is built from fixed literals plus placeholders; `LIKE` is escaped. |
| 7 | **IDOR** | PASS | The mapping is looked up by `mapping_id`; the ownership claim is verified before the write. The C2.9 guard is the IDOR defence. |
| 8 | **Customer isolation** | PASS | The catalog filters on `provider`; `account_id` is not exposed; the connector client scopes to one account. |
| 9 | **Mapping ownership** | PASS | `expectedCustomerId` checked before the transaction (§7.1). |
| 10 | **Replay / idempotency** | PASS | Integration events: `UNIQUE(source, event_id)` enforced by the database, SHA-256 of raw bytes, `202`/`200`/`409`. Mapping writes: repeated disable → `409`. |
| 11 | **Rate limiting** | Not applicable | Neither repository's Phase 2K surface has a rate limiter; the catalog is bounded by `MAX_CATALOG_LIMIT = 200` and the connector by Zalo's own limits. **Recorded, not a defect.** |
| 12 | **Error information disclosure** | **FIXED** | `actualCustomerId` removed from the refusal body (§7.1). No stack trace leaves the server (`INTERNAL_ERROR` carries only the code). |
| 13 | **Audit log** | PASS | `writeHistory` + `writeAudit` inside the disable transaction; the BeerPOS side audits both the failure (`GROUP_UNLINK_FAILED`) and the refusal (`stage:'refused'`). |
| 14 | **Concurrent requests** | PASS | The disable update is transactional; the sync lock is a database lock; the stale-marking update is an optimistic guarded update. Tested (§7.3). |
| 15 | **Database transaction consistency** | PASS | The disable write + history + audit are one transaction. The migration runner is transactional. The stale marking is transactional. |

### 9.1 The explicit prohibitions of §8

| Prohibition | Result |
|---|---|
| `group_id` is not a mapping identity | **HOLDS** — the write path only ever uses `mapping_id`. |
| Only disable by `mapping_id` | **HOLDS** — `z.string().uuid()` on the path parameter. |
| No `groupId` in the event payload | **HOLDS** — `phase3-e2e.test.js` → *"the event contract still refuses a groupId"*. |
| No loosening of the strict event schema | **HOLDS** — unknown keys are still a `400 VALIDATION_ERROR`. |
| No `destination.groupId` | **HOLDS** — the strict schema rejects it. |
| No fallback between the catalog and mapping secrets | **HOLDS** — each middleware compares against its own constant only. |
| No logging of a token or the `Authorization` header | **HOLDS** — `pino` redaction; asserted by test. |

### 9.2 Severity counts

| Severity | Count | Detail |
|---|---|---|
| **Critical** | **0** | — |
| **High** | **0** | — |
| **Medium** | **1** | **Fixed** — customer identity disclosed in the C2.9 refusal body (§7.1). |
| **Low** | **0** | — |

**No Critical or High finding exists, so the CP6.1 stop condition of §8 ("if
a Critical or High vulnerability is found, stop CP6.1") was not triggered.**
The single Medium finding was fixed and re-tested before this report was
written.

---

## 10. BeerPOS Test Results

**Environment:** Windows 10.0.19045, Node.js, Jest. Isolated temporary
SQLite databases per suite (`tests/setup.js`); the developer's local
database was not used as a fixture. **Commit SHA:** `c6ff1bd891fd9012de6d774c02adc7eb46255413`.

### 10.1 Targeted — Phase 2K

```
npx jest tests/debt/catalogClient.test.js tests/debt/mappingClient.test.js \
        tests/debt/customerGroupCatalogService.test.js tests/debt/phase2kCatalogMappingApi.test.js \
        tests/debt/phase2kApi.test.js tests/debt/phase2kBeerZaloHub.test.js \
        tests/migration-075-mapping-id.test.js tests/debts-view-phase2k.test.js
```

```
PASS tests/debt/phase2kApi.test.js
PASS tests/debt/catalogClient.test.js
PASS tests/debt/mappingClient.test.js
PASS tests/debt/phase2kCatalogMappingApi.test.js
PASS tests/debt/phase2kBeerZaloHub.test.js
PASS tests/debt/customerGroupCatalogService.test.js
PASS tests/migration-075-mapping-id.test.js
PASS tests/debts-view-phase2k.test.js
Test Suites: 8 passed, 8 total
Tests:       135 passed, 135 total
Time:        9.498 s
```

### 10.2 Legacy notification regression

```
npx jest tests/debt/notify.test.js tests/debt/notifyApi.test.js tests/debt/notifyJob.test.js \
        tests/debt/notifyRetry.test.js tests/debt/notifyJobOrphan.test.js
```

```
PASS tests/debt/notifyJob.test.js
PASS tests/debt/notifyRetry.test.js
PASS tests/debt/notifyApi.test.js
PASS tests/debt/notifyJobOrphan.test.js
PASS tests/debt/notify.test.js
Test Suites: 5 passed, 5 total
Tests:       109 passed, 109 total
```

**`POST /notify/customer-groups` is not broken** — the legacy
`CustomerGroupService` path is untouched by the Phase 2K work (the new
service is a separate file, `CustomerGroupCatalogService`), and the legacy
suite passes unchanged.

### 10.3 Debt workflow regression

```
npx jest tests/debt/ledger.test.js tests/debt/api.test.js tests/debt/order-integration.test.js \
        tests/debt/on-create.test.js tests/debt/reconciliation.test.js
```

```
PASS tests/debt/order-integration.test.js
PASS tests/debt/api.test.js
PASS tests/debt/on-create.test.js
PASS tests/debt/ledger.test.js
PASS tests/debt/reconciliation.test.js
Test Suites: 5 passed, 5 total
Tests:       100 passed, 100 total
```

The invoice and debt workflow outside Phase 2K is unaffected.

### 10.4 Full backend suite

```
npx jest
```

```
Test Suites: 105 passed, 105 total
Tests:       1978 passed, 1978 total
Snapshots:   0 total
Time:        78.312 s
```

### 10.5 Lint and build

```
npx eslint src/services/notify/provider/BeerZaloHubCatalogClient.js \
           src/services/notify/provider/BeerZaloHubMappingClient.js \
           src/services/notify/CustomerGroupCatalogService.js \
           routes/api/debtLedgerPhase2K.js \
           database/migrations/075_add_mapping_id_to_customer_groups.js
EXIT=0

npm run build   ->  "No build step required"   (BeerPOS is plain Node.js)
```

BeerPOS has no TypeScript sources, so "TypeScript checks" is not applicable;
the equivalent is the ESLint pass, which is clean.

---

## 11. BeerZaloHub Test Results

**Environment:** Windows 10.0.19045, Node.js built-in test runner
(`node --test`), `NODE_ENV=staging`, `PROVIDER_MODE=mock`,
`NOTIFICATION_WORKER_ENABLED=false`, `ZALO_CONNECTOR_ENABLED=false`,
`ZALO_GROUP_SYNC_ENABLED=false`, `DATABASE_PATH` pointed at a fresh
`mkdtemp` directory. **Commit SHA:** `30d0fb23eeb7557a69719f5c9ea6eab0efb94326`
(the working tree, including the uncommitted Phase 2K code, is what was
tested).

### 11.1 Targeted — Phase 3 and Phase 4

```
node --test tests/phase3-catalog-api.test.js tests/phase3-catalog-service.test.js \
         tests/phase3-mapping-scope.test.js tests/phase3-group-sync.test.js \
         tests/phase3-group-sync-scheduler.test.js tests/phase3-group-revival.test.js \
         tests/phase3-group-sync-runs-migration.test.js tests/phase3-e2e.test.js \
         tests/phase3-connector-client.test.js tests/phase4-group-archive-audit-migration.test.js \
         tests/phase4-operator-archive.test.js
```

```
# tests 242
# pass 242
# fail 0
# cancelled 0
# skipped 0
# duration_ms 2475.8133
```

**Note on the first run.** An earlier run of the same command reported
`# fail 2`. The cause was the **test environment**, not the code: the
harness inherits `process.env`, and setting `BEERPOS_MAPPING_SECRET` makes
the deliberately-unconfigured-secret test (*"an unconfigured mapping secret
fails closed"*) fail by design. The suite is run **without**
`BEERPOS_MAPPING_SECRET` for that reason, and with it for the suite that
needs it. Both variants were executed:

| Run | `BEERPOS_MAPPING_SECRET` | Result |
|---|---|---|
| A | set | 240 pass / **2 fail** — the "fails closed" test, by design |
| B | **unset** | **242 pass / 0 fail** |

Run B is the recorded result. **No test was modified, skipped, or deleted to
make a suite pass.**

### 11.2 Full backend suite

```
node --test tests/
```

```
# tests 1900
# suites 0
# pass 1848
# fail 0
# cancelled 0
# skipped 52
# todo 0
# duration_ms 93575.5667
```

**Skipped: 52.** These are the pre-existing Linux-specific filesystem checks
that were already skipped in CP6 (the same 52). They are not new skips
introduced by CP6.1, and none is a Phase 2K test.

**The developer's local database was verified unchanged.** The run was
bracketed by a SHA-256 of `data/beer-zalo-hub.sqlite`:

```
=== local dev DB ===
UNCHANGED
```

### 11.3 The new C2.9 test

```
node --test tests/phase3-c29-ownership-guard.test.js
```

```
# tests 20
# pass 20
# fail 0
# duration_ms 677.6974
```

### 11.4 Web tests, type-check and build

```
cd apps/web
npm run typecheck   ->  tsc -b, EXIT=0
npm test            ->  Test Files 9 passed (9); Tests 142 passed (142)
npm run build       ->  built in 1.38s, EXIT=0
```

The build emits a chunk-size advisory for the 559 kB vendor bundle. That is
a pre-existing performance note, not a defect, and is unrelated to Phase 2K.

### 11.5 Lint

BeerZaloHub has **no ESLint configuration** and no `lint` script
(`package.json` has no `lint` entry; no `.eslintrc*` and no
`eslint.config.*`). There is therefore no lint gate to run. The
equivalent static check available in this project — `tsc -b` for the web
app — passes (§11.4).

### 11.6 What the test run did NOT do

- No worker was started (`NOTIFICATION_WORKER_ENABLED=false`).
- No provider other than `mock` was used (`PROVIDER_MODE=mock`).
- No Zalo account was logged into and no Zalo message was sent.
- The connector was disabled (`ZALO_CONNECTOR_ENABLED=false`) and the
  scheduled sync was disabled (`ZALO_GROUP_SYNC_ENABLED=false`).
- The staging and production databases were not touched.

---

## 12. Known Issues

### 12.1 Resolved by CP6.1

| ID | Issue | Severity | Resolution |
|---|---|---|---|
| **CP6.1-S1** | The C2.9 refusal body disclosed the actual owner's `customerId` to a caller that had just proved it did not own the mapping. | Medium | `src/services/customer-mapping.js` — `actualCustomerId` moved to `internalDetails`, which the route layer never serialises. Pinned by *"the refusal does not leak the ACTUAL customer identity"*. |

### 12.2 Open — not defects, but things that must be known

| ID | Issue | Impact | Where it is handled |
|---|---|---|---|
| **CP6.1-O1** | The Phase 2K code is uncommitted, so the staging release cannot contain it. | **Blocks CP7.** | §14.2 — commit proposal, awaiting approval. |
| **CP6.1-O2** | `BEERPOS_CATALOG_SECRET` and `BEERPOS_MAPPING_SECRET` are not configured on staging. | **Blocks CP7.** | §13 — administrator procedure, awaiting confirmation. |
| **CP6.1-O3** | The C2.9 guard is **optional** — a caller that omits `expectedCustomerId` is not blocked. | A caller with only a `mapping_id` can disable a mapping. This is **by design** (an operator acting on the mapping id alone must work) and is documented in both codebases. | Deliberate. Changing it would break the admin console. |
| **CP6.1-O4** | The BeerZaloHub `docs/security/` directory is untracked and its contents were reviewed for secret material (none found) but are not part of the Phase 2K code review. | Documentation completeness only. | §14.2 — proposed for commit. |
| **CP6.1-O5** | The `apps/zalo-connector/` sub-application is a separate concern from Phase 2K and is not imported by the server. | None at runtime. | §14.2 — proposed as a **separate** commit. |
| **CP6.1-O6** | 52 backend tests are skipped (Linux-specific filesystem checks). | Pre-existing; identical to CP6. | Not actionable on Windows. |

---

## 13. Remaining Blockers

### 13.1 B-1 — BeerZaloHub code ↔ release gap

**Status: RESOLVED pending commit approval.**

All 21 Phase 2K source files, 8 modified files, and 12 test files have been
reviewed and classified (§5). One Medium defect was found and fixed. The
full suite passes. The commit proposal is in §14.2.

**To close:** the administrator approves the commit proposal, the commit is
made on `feature/phase-e-zalo-personal-connector-spike`, and — in a separate,
separately-approved step — the release is built and deployed.

### 13.2 B-2 — Staging credentials

**Status: PENDING ADMINISTRATOR ACTION.**

The code is proven ready: minimum length 32, independent from the admin key
and from each other, fail-closed at 503 when unset, 401 when wrong, and
cross-use refused in both directions (§6.4). What is missing is the
**configuration on the staging host**, and the confirmation that it happened.

**The administrator's procedure** — no secret value passes through this
report, through Cursor, or through Git:

1. **Generate** two independent values of **≥ 32 characters** each, using
   the organisation's approved credential generator. The two values must be
   **different from each other** and **different from `ADMIN_API_KEY`**.
2. **Store** them in the staging environment file
   `/opt/beerzalohub-staging/shared/config/.env.staging` as
   `BEERPOS_CATALOG_SECRET=<value>` and `BEERPOS_MAPPING_SECRET=<value>`.
   The file is owned by the `beerzalohub` account and must stay
   mode `0600`.
3. **Restart** the staging service so the new environment is read. *(This
   step needs approval — it is a process restart, and §11.7 forbids
   CP6.1 from performing it.)*
4. **Verify** the configuration **without printing any value**:

   ```bash
   for v in BEERPOS_CATALOG_SECRET BEERPOS_MAPPING_SECRET; do
     if grep -q "^$v=" /opt/beerzalohub-staging/shared/config/.env.staging; then
       echo "$v PRESENT length=$(grep -m1 "^$v=" \
         /opt/beerzalohub-staging/shared/config/.env.staging | cut -d= -f2- | tr -d '"' | wc -c)"
     else
       echo "$v ABSENT"
     fi
   done
   ```

5. **Verify fail-closed → authorised** — the endpoint must go from
   `503` to `401` (wrong token) and to `200` (correct token):

   ```bash
   # without any credential -> 401 (the route exists and demands a credential)
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3180/api/v1/zalo/groups
   # with a wrong bearer token -> 401 (never 200)
   curl -s -o /dev/null -w '%{http_code}\n' \
     -H "Authorization: Bearer some-wrong-value-that-is-long-enough-32" \
     http://127.0.0.1:3180/api/v1/zalo/groups
   ```

   The **absence** of `503 CATALOG_NOT_CONFIGURED` is the proof that the
   secret is configured. The `200` case is only reachable with the real
   value, which is why this document does not show that command.
6. **Rotate**: generate a new value, replace the line, restart, and re-run
   steps 4–5. The old value stops working immediately, because the
   comparison is against the single configured value with no fallback.
7. **Revoke**: remove the line entirely and restart. The endpoint returns to
   `503 CATALOG_NOT_CONFIGURED` — **fail-closed**, not fail-open.

**To close:** the administrator confirms in writing that steps 1–5 were
completed and the staging endpoint returned the expected status codes.

### 13.3 B-3 — C2.9 `expectedCustomerId` guard

**Status: RESOLVED.**

See §7. The guard is implemented in both repositories, one information-
disclosure defect was found and fixed, 20 new tests cover the full required
matrix, and the BeerPOS side aborts without changing local state when the
remote refuses.

### 13.4 H.4 — Backup / migration / restore

**Status: RESOLVED (documentation + verified tooling).**

See §8. The procedure is written in
`docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md`. The tooling was
verified to be transactional, checksummed, fail-safe and drill-capable.

---

## 14. Files Changed

### 14.1 Changed by CP6.1

**BeerZaloHub** (2 files):

| File | Change | Why |
|---|---|---|
| `src/services/customer-mapping.js` | `MappingError` gained `internalDetails`; the C2.9 guard no longer puts `actualCustomerId` in `details`. | Fixes CP6.1-S1 (§7.1). |
| `tests/phase3-c29-ownership-guard.test.js` | **New**, 20 tests. | Covers the §5.2 matrix and the credential-isolation and redaction gaps (§7.3). |

**BeerPOS**: **no source file was changed.** The working tree is exactly as
CP6 left it, plus the CP6 report.

**New documentation** (1 file):

| File | Why |
|---|---|
| `docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md` | The §6.4 deliverable (§8.4). |

### 14.2 Commit proposals

**No `git add`, `git commit`, `git push`, `git merge` or `git cherry-pick`
was executed.** These are proposals only.

#### BeerZaloHub — `feature/phase-e-zalo-personal-connector-spike`

> **The two commits below are proposals for the administrator to apply.**
> They are deliberately separate so the Phase 2K change stays reviewable.
> **They are ordered and dependent:** commit 1 must land first.

**Commit 1 — the Phase 2K Catalog / Mapping / archive feature**

*Files to include (KEEP):*

```
src/config.js
src/migrations/index.js
src/migrations/006_zalo_group_sync_runs.js
src/migrations/007_group_sync_revived_count.js
src/migrations/008_group_archive_audit.js
src/routes.js
src/server.js
src/services/customer-mapping.js
src/routes/mapping-actor.js
src/routes/mapping-errors.js
src/routes/mapping-write.js
src/routes/zalo-catalog.js
src/middleware/catalog-auth.js
src/middleware/mapping-auth.js
src/services/catalog.js
src/services/connector-client.js
src/services/group-archive.js
src/services/group-sync.js
src/services/group-sync-scheduler.js
src/integrations/zalo-connector-client.js
apps/web/src/features/conversations/ConversationsPage.tsx
apps/web/src/hooks/use-api.ts
apps/web/src/types/api.ts
apps/web/src/features/__tests__/phase4-operator-archive.test.tsx
tests/phase3-catalog-api.test.js
tests/phase3-catalog-service.test.js
tests/phase3-connector-client.test.js
tests/phase3-c29-ownership-guard.test.js
tests/phase3-e2e.test.js
tests/phase3-group-revival.test.js
tests/phase3-group-sync-runs-migration.test.js
tests/phase3-group-sync-scheduler.test.js
tests/phase3-group-sync.test.js
tests/phase3-mapping-scope.test.js
tests/phase4-group-archive-audit-migration.test.js
tests/phase4-operator-archive.test.js
docs/architecture/GROUP_CATALOG_DESIGN.md
docs/architecture/BEERPOS_BEERZALOHUB_AUDIT.md
docs/architecture/TARGET_ARCHITECTURE.md
docs/architecture/zalo-connector-architecture.md
docs/architecture/zalo-personal-connector-assessment.md
docs/reports/phase-e-technical-spike-report.md
docs/runbooks/zalo-connector-staging-runbook.md
docs/security/
docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md
```

*Files to exclude, and why:*

| File | Reason |
|---|---|
| `apps/zalo-connector/` | A separate self-contained sub-application. It is not imported by the server and is not part of the Phase 2K change. It goes in commit 2, so the Phase 2K diff stays reviewable. |
| `tests/phase-e-zalo-connector-client.test.js` | Tests `apps/zalo-connector/`. Belongs with commit 2. |

*Proposed message:*

```
feat(phase2k): add the group catalog and the mapping write API

BeerZaloHub now serves the Phase 2K surfaces BeerPOS needs: a read-only
group catalog and a mapping write API, each behind its own credential.

Catalog (read scope, BEERPOS_CATALOG_SECRET):
  GET  /api/v1/zalo/groups          - paginated, filtered, read-only
  POST /api/v1/zalo/groups/sync     - trigger a group sync
  GET  /api/v1/zalo/groups/sync/:id - sync run status
  GET  /api/v1/zalo/groups/sync-history
  GET  /api/v1/zalo/connector/status

The catalog is the existing `conversations` table, not a second one: two
tables describing the same groups would be two sources of truth and they
would drift.

Mapping (write scope, BEERPOS_MAPPING_SECRET):
  POST /api/v1/mappings
  POST /api/v1/mappings/:mappingId/disable

A mapping is identified ONLY by its mapping_id. One group may serve several
customers (C2.9), so a group_id is never a mapping identity. The disable
endpoint accepts an optional expectedCustomerId; when it is given and does
not match the mapping's customer, the request is refused with 409
MAPPING_CUSTOMER_MISMATCH before any write happens.

Both scopes fail closed: an unconfigured secret answers 503, a wrong one
answers 401, and neither credential opens the other's surface.

Migrations 006-008 add the sync-run history, a revived counter, and the
archive audit. All are additive and idempotent. A rollback that would drop
a populated history table is refused by the migration runner.

Also in this commit:
  - the group sync engine, with a database lock and a stale marking that
    only a complete sync may trigger, and that never touches an archive
    the operator made by hand;
  - the scheduled group sync, disabled by default;
  - the operator archive routes;
  - the C2.9 refusal no longer returns the actual owner's customer id.
```

*Dependencies:* commit 2 follows commit 1. The Phase 2K change and the
C2.9 guard are **not** separable — `src/routes.js`, `src/server.js`,
`src/config.js`, `src/migrations/index.js` and
`src/services/customer-mapping.js` are each touched by both concerns, and
the guard is meaningless without the write API it guards.

**Commit 2 — the connector sub-application**

*Files to include:*

```
apps/zalo-connector/
tests/phase-e-zalo-connector-client.test.js
```

*Proposed message:*

```
feat(spike): add the local Zalo connector sub-application

The connector used during the Phase E feasibility spike. It is a
self-contained app and is not imported by the BeerZaloHub server.
```

#### BeerPOS — `main`

**Commit 1 — the CP6 and CP6.1 reports**

*Files to include:*

```
docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md
```

*Files to exclude, and why:*

| File | Reason |
|---|---|
| `.tmp-cp6-env.sh` | A CP6 scratch script. Not a deliverable. **Deliberately not deleted** by CP6.1 (§2.3) and **not** proposed for commit — the administrator should remove it once its purpose is confirmed. |
| `.tmp-cp6-env3.sh` | Same. |
| `.tmp-cp6-locate.sh` | Same. |
| `.tmp-cp6-map.sh` | Same. |
| `.tmp-cp6-map2.sh` | Same. |
| `.tmp-cp6-staging.sh` | Same. |
| `.tmp-cp6-staging2.sh` | Same. |

*Proposed message:*

```
docs(checkpoint): record the Phase 2K integration readiness report and the
CP6.1 code review

CP6 (docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md): the readiness
assessment for the BeerPOS <-> BeerZaloHub integration - the contract
comparison, the repository inventories, findings H.1/H.3/H.4, the security
and RBAC matrix, the isolated test runs, and blockers B-1, B-2 and B-3 with
their approval gates.

CP6.1 (docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md): the code review of every
Phase 2K file in both repositories, the resolution of the C2.9 information
disclosure, the C2.9 ownership-guard test suite, the credential-isolation
and redaction coverage, the staging backup/migration/restore runbook, and
the CP7 readiness assessment.
```

**No BeerPOS source file needs committing** — the Phase 2K BeerPOS code is
already in `main` at `c6ff1bd`.

---

## 15. Git State After

### 15.1 BeerPOS — `d:\Beer`

```
branch:   main
HEAD:     c6ff1bd891fd9012de6d774c02adc7eb46255413   (unchanged)
staged:   (none)
modified: (none)
untracked:
  .tmp-cp6-env.sh
  .tmp-cp6-env3.sh
  .tmp-cp6-locate.sh
  .tmp-cp6-map.sh
  .tmp-cp6-map2.sh
  .tmp-cp6-staging.sh
  .tmp-cp6-staging2.sh
  docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
  docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md
```

Identical to the pre-CP6.1 state, except for the two additions: the **CP6.1
report** (this document) and the removal of the two CP6.1 scratch scripts.
**The seven CP6 scratch files are untouched** — CP6.1 did not verify their
origin, so it did not delete them.

### 15.2 BeerZaloHub — `d:\BeerZaloHub`

```
branch:   feature/phase-e-zalo-personal-connector-spike   (unchanged)
HEAD:     30d0fb23eeb7557a69719f5c9ea6eab0efb94326       (unchanged)
staged:   (none)
modified: (8)
  apps/web/src/features/conversations/ConversationsPage.tsx
  apps/web/src/hooks/use-api.ts
  apps/web/src/types/api.ts
  src/config.js
  src/migrations/index.js
  src/routes.js
  src/server.js
  src/services/customer-mapping.js
untracked: (24 entries — 21 Phase 2K sources, the connector sub-app,
            documentation, and 13 test files — plus the new
            docs/operations/ and tests/phase3-c29-ownership-guard.test.js)
```

Diffstat of the modified files:

```
 8 files changed, 1103 insertions(+), 102 deletions(-)
```

**`src/services/customer-mapping.js` grew from 41 to 71 changed lines** — the
CP6.1 security fix (§7.1).

### 15.3 Production and staging — verified unchanged

Read-only verification on `beer-server` after all CP6.1 work:

```
NOTIFICATION_WORKER_ENABLED=false
PROVIDER_MODE=mock
(ZALO_GROUP_SYNC_ENABLED and ZALO_CONNECTOR_ENABLED: absent from the
 environment file -> OFF by default)

BEERPOS_CATALOG_SECRET      ABSENT
BEERPOS_MAPPING_SECRET      ABSENT
BEERPOS_INTEGRATION_SECRET  PRESENT length=65
ADMIN_API_KEY               PRESENT length=65

notification_policies:
  DEBT_ADJUSTED                  | 0
  DEBT_CREATED                   | 0
  PAYMENT_RECEIVED_SEPAY         | 0
  PAYMENT_RECORDED_MANUALLY      | 0
  PAYMENT_REVERSED               | 0
  debt.balance_changed           | 1     <- unchanged, per §1.3
  overrides                      = 0

schema_migrations: 6 records, max version = 5    <- unchanged

PM2:
  beer-pos                  pid=1319014 restarts=372 status=online
  beerpos-zalo-gateway      pid=1319120 restarts=28  status=online
  beerzalohub-staging       pid=1332829 restarts=4   status=online
  beerzalohub-admin-gateway pid=1314188 restarts=2   status=online

Health: /health -> 200   /health/live -> 200   /health/ready -> 200
```

**Every safety flag required by §1.4 is in its required state.** The worker
is OFF, the provider is `mock`, the scheduled sync is OFF, no Zalo account
was used, no message was sent, the `debt.balance_changed` policy is
unchanged, and the production processes were not restarted (their restart
counters are the pre-existing values, and CP6.1 issued no restart command).

---

## 16. CP7 Readiness Assessment

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| **CP7-01** | BeerPOS source reviewed | **PASS** | §4.2, §5.3, §7.2, §10 |
| **CP7-02** | BeerZaloHub source reviewed | **PASS** | §4.1, §5.2–§5.7 — all 21 Phase 2K files classified |
| **CP7-03** | Catalog API — tests pass | **PASS** | `phase3-catalog-api.test.js`, `phase3-catalog-service.test.js` — 242/242 in the targeted run, 1848/1848 in the full run |
| **CP7-04** | Mapping API — tests pass | **PASS** | `phase3-mapping-scope.test.js`, `phase3-e2e.test.js` — same runs |
| **CP7-05** | C2.9 guard — tests pass | **PASS** | `phase3-c29-ownership-guard.test.js` — 20/20 (§7.3) |
| **CP7-06** | Credential isolation — tests pass | **PASS** | 6 cross-use tests across 3 files (§6.4) |
| **CP7-07** | Staging credentials confirmed by an administrator | **NOT MET** | Both secrets are `ABSENT` on the host (§15.3). **Blocked on §13.2.** |
| **CP7-08** | Migrations 006–008 reviewed | **PASS** | §5.4 — additive, idempotent, protected, no data destruction |
| **CP7-09** | Backup procedure verified | **PASS** | §8.2, §8.4 — 12 gates; the runbook's commands were checked against the scripts |
| **CP7-10** | Restore strategy prepared | **PASS** | §8.4 — the drill, the rehearsal, and the live restore procedure |
| **CP7-11** | BeerPOS regression — PASS | **PASS** | 1978/1978 tests, 105/105 suites (§10.4) |
| **CP7-12** | BeerZaloHub regression — PASS | **PASS** | 1848 passed, 0 failed, 52 pre-existing skips; web 142/142 (§11) |
| **CP7-13** | Security review — no Critical/High | **PASS** | §9 — 0 Critical, 0 High, 1 Medium (**fixed**) |
| **CP7-14** | Worker OFF | **PASS** | `NOTIFICATION_WORKER_ENABLED=false`, verified on the host (§15.3) |
| **CP7-15** | Provider MOCK | **PASS** | `PROVIDER_MODE=mock`, verified on the host |
| **CP7-16** | Scheduled sync OFF | **PASS** | The variable is absent → `false` by default; `start()` is a no-op when disabled |
| **CP7-17** | Production isolation | **PASS** | No production write, no restart, no migration, no message (§15.3) |
| **CP7-18** | Rollback plan prepared | **PASS** | §8.4 — two distinct strategies, with the schema-match rule stated |

**17 of 18 conditions are met. CP7-07 is the single open item, and it is
blocked on an administrator action, not on engineering work.**

### 16.1 Assessment

**CP7 is `CONDITIONAL`.**

It is **not** `READY`, because CP7-07 is a mandatory condition and it is not
met. It is **not** `NOT READY`, because nothing technical stands in the way:
every reviewed code path is tested and green, the deployment gap has an
approved-in-principle resolution (commit → build → deploy), and the only
remaining step is a credential an administrator must generate and install.

**The path from `CONDITIONAL` to `READY`:**

1. The administrator confirms the staging credentials (§13.2, steps 1–5).
2. The administrator approves and applies the commit proposals (§14.2).
3. The release is built and deployed **to staging**, with the backup and
   migration gates of §8.4 observed.
4. The catalog and mapping endpoints are re-verified on the staging release
   — the `404` seen today (§3.3) becomes a `401`/`200`, and the C2.9 guard
   becomes present in the running release.

**Each of these four steps is outside CP6.1's authority.** None was taken.

---

## 17. Approval Required

CP6.1 stops here. The following actions are **proposed, not performed**, and
each needs explicit approval.

### 17.1 On the BeerZaloHub repository

| # | Action | Why it needs approval |
|---|---|---|
| 1 | Apply commit proposal 1 — the Phase 2K Catalog / Mapping / archive feature (§14.2) | `git add` + `git commit` |
| 2 | Apply commit proposal 2 — the connector sub-application (§14.2) | `git add` + `git commit` |
| 3 | Push the branch | `git push` is forbidden by §11.1 |
| 4 | Build and deploy a staging release | Deploying is forbidden by §11.4; the backup/migration gates of §8.4 must be observed |
| 5 | Restart the staging service after the deployment | §11.7 forbids it in CP6.1 |

### 17.2 On the staging host

| # | Action | Why it needs approval |
|---|---|---|
| 6 | **Generate** `BEERPOS_CATALOG_SECRET` and `BEERPOS_MAPPING_SECRET` (≥ 32 chars, different from each other and from `ADMIN_API_KEY`) | §11.10 — CP6.1 does not create or configure staging secrets |
| 7 | **Install** them in `/opt/beerzalohub-staging/shared/config/.env.staging` | Same |
| 8 | **Restart** the staging service to load the new environment | §11.7 |
| 9 | **Verify** the configuration and the fail-closed behaviour (§13.2, steps 4–5) | — |
| 10 | **Confirm in writing** that steps 6–9 are complete — this closes CP7-07 | §4.3 — B-2 cannot be marked PASS on local test results alone |

### 17.3 On the BeerPOS repository

| # | Action | Why it needs approval |
|---|---|---|
| 11 | Apply commit proposal 1 — the CP6 report (§14.2) | `git add` + `git commit` |
| 12 | Decide what to do with the seven `.tmp-cp6-*.sh` scratch files | CP6.1 did not verify their origin, so it did not delete them (§2.3) |
| 13 | Push `main` | Forbidden by §11.1 |

### 17.4 Explicitly NOT done by CP6.1

For the avoidance of doubt, the following were **not** performed:

`git add` · `git commit` · `git push` · `git merge` · `git cherry-pick` ·
staging deploy · production deploy · any process restart · any migration on
staging or production · any write to the production database · creating or
configuring a staging secret · logging into a Zalo account · sending a Zalo
message · enabling the worker · enabling the scheduled group sync · changing
the provider from `mock` · enabling any Phase 2K event policy · changing
`debt.balance_changed` · deleting an unverified file · editing the
integration contract.

---

## Appendix A — Commands run, verbatim

```powershell
# BeerPOS
npx jest tests/debt/catalogClient.test.js tests/debt/mappingClient.test.js `
        tests/debt/customerGroupCatalogService.test.js tests/debt/phase2kCatalogMappingApi.test.js `
        tests/debt/phase2kApi.test.js tests/debt/phase2kBeerZaloHub.test.js `
        tests/migration-075-mapping-id.test.js tests/debts-view-phase2k.test.js
npx jest tests/debt/notify.test.js tests/debt/notifyApi.test.js tests/debt/notifyJob.test.js `
        tests/debt/notifyRetry.test.js tests/debt/notifyJobOrphan.test.js
npx jest tests/debt/ledger.test.js tests/debt/api.test.js tests/debt/order-integration.test.js `
        tests/debt/on-create.test.js tests/debt/reconciliation.test.js
npx jest
npx eslint src/services/notify/provider/BeerZaloHubCatalogClient.js `
           src/services/notify/provider/BeerZaloHubMappingClient.js `
           src/services/notify/CustomerGroupCatalogService.js `
           routes/api/debtLedgerPhase2K.js `
           database/migrations/075_add_mapping_id_to_customer_groups.js

# BeerZaloHub
node --test tests/phase3-catalog-api.test.js tests/phase3-catalog-service.test.js `
         tests/phase3-mapping-scope.test.js tests/phase3-group-sync.test.js `
         tests/phase3-group-sync-scheduler.test.js tests/phase3-group-revival.test.js `
         tests/phase3-group-sync-runs-migration.test.js tests/phase3-e2e.test.js `
         tests/phase3-connector-client.test.js tests/phase4-group-archive-audit-migration.test.js `
         tests/phase4-operator-archive.test.js
node --test tests/phase3-c29-ownership-guard.test.js
node --test tests/
cd apps/web && npm run typecheck && npm test && npm run build
```

The test environment for every BeerZaloHub run:

```powershell
$env:NODE_ENV='staging'; $env:PROVIDER_MODE='mock'; $env:NOTIFICATION_WORKER_ENABLED='false'
$env:ADMIN_API_KEY='<test value>'
$env:BEERPOS_INTEGRATION_SECRET='<test value>'
$env:BEERPOS_CATALOG_SECRET='<test value>'
# BEERPOS_MAPPING_SECRET is deliberately UNSET for the full suite
$env:ZALO_CONNECTOR_ENABLED='false'; $env:ZALO_GROUP_SYNC_ENABLED='false'
$env:DATABASE_PATH=<a fresh mkdtemp directory>
```

**No production or staging credential was used, printed, or written at any
point.**
