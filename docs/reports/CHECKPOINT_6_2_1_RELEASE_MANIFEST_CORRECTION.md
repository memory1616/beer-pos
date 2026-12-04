# CP6.2.1 — Release Manifest Correction & Documentation Completion

**Date:** 2026-12-04
**Scope:** BeerZaloHub × BeerPOS — manifest verification, documentation gap closure, re-verification
**Predecessor:** `docs/reports/CHECKPOINT_6_2_RELEASE_PREPARATION.md`

**Overall status: READY FOR COMMIT APPROVAL.**

The file-count discrepancy in the CP6.2 manifest is **verified, explained and
corrected**. Both documentation gaps are **closed**. All relevant test suites
**pass**. Nothing was committed, pushed, deployed, restarted or configured,
and staging was not touched.

---

## 1. Scope

| In scope | Out of scope |
|---|---|
| Verifying the exact file count of Commit A and Commit B | Committing, pushing, merging |
| Closing the two documentation gaps | Deploying to staging or production |
| Re-running the relevant test suites | Restarting any process |
| Rebuilding the three manifests | Running any migration |
| Verifying the port and deployment boundary | Touching staging or production at all |
| Publishing the corrected manifest | Changing the connector's architecture |

**The rules were observed in full**: no `git commit`, no `git push`, no
merge/cherry-pick, no deploy/restart, no migration, no change to staging or
production, no real secret created/read/printed, no Zalo login or message, no
worker/scheduled-sync/real-provider enabled, and no `git add .` or
`git add -A` — every dry-run used an **explicit path list**.

---

## 2. Git State

### 2.1 Before CP6.2.1

| | BeerPOS `d:\Beer` | BeerZaloHub `d:\BeerZaloHub` |
|---|---|---|
| Branch | `main` | `feature/phase-e-zalo-personal-connector-spike` |
| HEAD | `c6ff1bd891fd9012de6d774c02adc7eb46255413` | `30d0fb23eeb7557a69719f5c9ea6eab0efb94326` |
| Staged | 0 | 0 |
| Modified | 0 | 8 |
| Untracked entries | 2 | 36 |

### 2.2 After CP6.2.1

| | BeerPOS `d:\Beer` | BeerZaloHub `d:\BeerZaloHub` |
|---|---|---|
| Branch | `main` (unchanged) | `feature/phase-e-zalo-personal-connector-spike` (unchanged) |
| HEAD | `c6ff1bd…` (unchanged) | `30d0fb2…` (unchanged) |
| Staged | **0** | **0** |
| Modified | 0 | **13** (+5 from CP6.2.1) |
| Untracked entries | **3** (+1: the CP6.2.1 report) | 36 (unchanged) |

**The 5 files CP6.2.1 modified in BeerZaloHub**, all of them documentation
and tooling that belong to an existing commit:

```
 M .env.example                    <- Gap 1
 M .env.staging.example            <- Gap 1
 M .github/workflows/ci.yml        <- Gap 2
 M README.md                       <- Gap 2
 M package.json                    <- Gap 2
```

The 8 pre-existing modifications (`src/config.js`, `src/migrations/index.js`,
`src/routes.js`, `src/server.js`, `src/services/customer-mapping.js`,
`apps/web/src/features/conversations/ConversationsPage.tsx`,
`apps/web/src/hooks/use-api.ts`, `apps/web/src/types/api.ts`) were **not
touched** by CP6.2.1.

**No file was deleted, renamed or moved** in either repository. The HEAD of
both repositories is unchanged.

---

## 3. The manifest discrepancy — verified and explained

### 3.1 The claim in CP6.2

CP6.2 §4.1 stated:

> **Commit B — the connector sub-application (28 files)**
> …
> Plus `tests/phase-e-zalo-connector-client.test.js` — 29 files in commit B
> in total.

### 3.2 What the working tree actually contains

Enumerated exhaustively, excluding `node_modules`:

```
.dockerignore
.env.example
.gitignore
Dockerfile
package.json
package-lock.json
src\connector\groups.js
src\connector\kill-switch.js
src\connector\mock-connector.js
src\connector\redact.js
src\connector\reliability.js
src\connector\send-coordinator.js
src\connector\session-store.js
src\connector\state-machine.js
src\connector\zca-adapter.js
src\server\app.js
src\server\index.js
src\server\logger.js
test\api.test.js
test\groups.test.js
test\kill-switch.test.js
test\mock-connector.test.js
test\redact.test.js
test\reliability.test.js
test\send-coordinator.test.js
test\session-store.test.js
test\shutdown.test.js
test\state-machine.test.js
test\zca-adapter.test.js
test\zca-contract.test.js
```

**30 files.**

### 3.3 The dry-run truth

```
git add -n -- apps/zalo-connector
  -> 30 lines, 30 distinct 'add' entries

git add -n -- apps/zalo-connector tests/phase-e-zalo-connector-client.test.js
  -> 31 lines
```

### 3.4 The explanation

**The discrepancy was in the prose, not in the path list.**

CP6.2 §4.1 printed a code block containing exactly **30 paths** (the block
spans lines 159–188 of the report — 30 lines, one path each). The list was
**correct and complete**. The **number** written next to it — "28" — was
wrong, and "29 files in commit B in total" was wrong in the same way.

Set difference, both directions, against the actual dry-run:

```
IN ACTUAL but NOT in the reported list : (none)
IN reported but NOT in actual           : (none)
```

So the 30 paths were right; only the two counts were miscounted. The
corrected figure is:

| | CP6.2 said | Actual |
|---|---|---|
| `apps/zalo-connector/` | 28 | **30** |
| `tests/phase-e-zalo-connector-client.test.js` | (+1) | (+1) |
| **Commit B total** | **29** | **31** |

**Root cause.** The count was taken by eye from the code block instead of
from the dry-run output, and two paths (`package.json` and
`package-lock.json`) were missed while doing so. The dry-run was always the
authority — it was simply not used to produce the number.

**No file was dropped or added to force a number to match.** The manifest in
§5 is built from the working tree, and the dry-run confirms it resolves
exactly.

### 3.5 The independent check — a second proof

The whole working tree was accounted for independently of the dry-run:

```
git status --porcelain
  untracked entries : 36
    -> 4 are DIRECTORIES: apps/zalo-connector/, docs/operations/,
       docs/security/, src/routes/
    -> 32 are individual files
  real untracked files = 32 + 30 (connector) + 1 + 1 + 4 = 68
  modified           = 13
  TOTAL              = 68 + 13 = 81
```

The manifest in §5 contains **81** paths. **68 + 13 = 81** — every tracked
modification and every untracked file in the tree is in a manifest, and
nothing is in a manifest that is not in the tree.

### 3.6 The sensitive-file scan

Every path in manifests A and B was matched against the forbidden patterns:

```
node_modules  |  /data/  |  .env (not .example)  |  session.bin
.sqlite  |  .db  |  .log  |  .bak  |  .cp621
```

**Result: zero matches.**

Specific confirmations:

- `apps/zalo-connector/.gitignore` excludes `node_modules/`, `data/`,
  `*.session`, `session.bin`, `session.bin.tmp` and every `.env.*` except
  `.env.example`. The connector's `data/` directory **does not exist** on
  this machine, and there is **no** `.env` in it.
- The only `.env`-family files in the manifests are `.env.example` and
  `.env.staging.example` — both **templates**.
- The connector's `node_modules/` exists on disk (it is needed to run the
  tests) and is **excluded by the connector's own `.gitignore`**. The
  dry-run does not resolve it.
- The two new `.env` placeholders are literal placeholders:

```
BEERPOS_CATALOG_SECRET=replace-this-with-a-long-random-catalog-secret
BEERPOS_MAPPING_SECRET=replace-this-with-a-long-random-mapping-secret
```

No real secret value was created, read or printed at any point.

---

## 4. The two documentation gaps — closed

### 4.1 Gap 1 — the two credentials are now documented

**Files changed:** `.env.example`, `.env.staging.example`

`.env.example` now carries a Phase 2K block that states:

- the two **variable names** and the exact endpoint list each one opens;
- the rules: **at least 32 characters**, the two **must differ from each
  other**, neither may equal `ADMIN_API_KEY`, neither may equal
  `BEERPOS_INTEGRATION_SECRET`, and **no fallback** between them or to
  `ADMIN_API_KEY`;
- the fail-closed behaviour: not configured → 503, too short → 503, wrong
  value → 401, and neither credential opens the other's surface.

`.env.staging.example` carries the same information, plus the note that the
deployment refuses to run while a placeholder is in place. Its
"GENERATING THE CREDENTIALS" section now says to run the generator **FOUR**
times instead of twice, because there are now four credentials.

**The "both sides" point is stated explicitly**, in both files, in a
highlighted form, because configuring only one side is the failure mode
that would otherwise be discovered at runtime:

> These are ONE secret with TWO consumers, and the SAME value must be used
> on both:
> - **HERE (BeerZaloHub)** — in this file, on the staging/production host.
> - **BeerPOS** — either the environment variable of the SAME name, or the
>   `settings` rows `beerpos_catalog_secret` and `beerpos_mapping_secret`.
> Configuring only this side leaves BeerPOS unable to call the API at all;
> it fails closed with CATALOG_NOT_CONFIGURED / MAPPING_NOT_CONFIGURED.

**No secret value was written.** Only placeholder strings.

### 4.2 Gap 2 — the connector's test suite is now in the root test run

**Files changed:** `package.json`, `README.md`, `.github/workflows/ci.yml`

**`package.json`** — the root script now runs all three suites:

```json
"test": "npm run test:backend && npm run test:web && npm run test:connector",
"test:backend": "node --test tests/",
"test:web": "npm --prefix apps/web run test",
"test:connector": "npm --prefix apps/zalo-connector run test",
```

Requirements check:

| Requirement | How it is met |
|---|---|
| The root test must execute the connector suite | `test:connector` is the third term of the `&&` chain |
| A connector failure must fail the root test | `&&` is short-circuiting, and `npm run test:connector` exits non-zero on failure. **Proven empirically — §6.2** |
| The backend/web tests must not be lost | Both terms are unchanged; `test:backend` and `test:web` keep their exact commands |
| No duplicated call, no npm script loop | `test:connector` calls `npm --prefix apps/zalo-connector run test`, which is the connector's **own** `test` script (`node --test test/`). The connector's script does not call back into the root. **No cycle.** The root calls the connector's script; the connector's script calls `node` directly |
| The connector's `package-lock.json` only if genuinely needed | **Unchanged.** `npm ci --dry-run` in the connector reports "up to date", so the lockfile is already in sync. The root `package-lock.json` is **also unchanged** — no dependency was added, removed or bumped |

**`.github/workflows/ci.yml`** — CI does **not** use the root `npm test`; it
runs `npm run test:backend` for the backend and `npm run test` inside
`apps/web` for the frontend. A root-level change alone would therefore
**never have been exercised by CI**. A dedicated `connector` job was added,
with its own `npm ci` in `apps/zalo-connector` (which installs the
`devDependencies` the `zca-js` contract test needs) and its own test run.

**`README.md`** — the "run all the tests" section now lists all three
suites, states the order, and explains the `zca-js` requirement.

### 4.3 A dependency the change exposes — `zca-js` is a devDependency

The connector's contract test asserts the **shape** of the unofficial
`zca-js` library, and it **fails** when the library is absent. Verified
empirically by moving the package aside and running the suite:

```
zca-js absent  ->  # tests 157  # pass 148  # fail 9  EXIT=1
zca-js present ->  # tests 157  # pass 157  # fail 0  EXIT=0
```

This is **correct behaviour**, not a defect: the connector must be tested
against the exact shape of the library it uses, and the file's own header
says so. But it means the connector suite cannot run without the
connector's **own** dependencies installed — which is why the CI job
installs them separately, and why the README says so.

The state was restored immediately and the suite re-verified at 157/157.

---

## 5. The three manifests — final

### 5.1 Manifest A — the Phase 2K feature — **47 files**

*Order: A before B. Commit A must land first.*

**Modified (8) — the Phase 2K change itself**

```
 M src/config.js
 M src/migrations/index.js
 M src/routes.js
 M src/server.js
 M src/services/customer-mapping.js
 M apps/web/src/features/conversations/ConversationsPage.tsx
 M apps/web/src/hooks/use-api.ts
 M apps/web/src/types/api.ts
```

**Modified (2) — Gap 1, added by CP6.2.1**

```
 M .env.example
 M .env.staging.example
```

**New (37)**

```
new  src/migrations/006_zalo_group_sync_runs.js
new  src/migrations/007_group_sync_revived_count.js
new  src/migrations/008_group_archive_audit.js
new  src/routes/mapping-actor.js
new  src/routes/mapping-errors.js
new  src/routes/mapping-write.js
new  src/routes/zalo-catalog.js
new  src/middleware/catalog-auth.js
new  src/middleware/mapping-auth.js
new  src/services/catalog.js
new  src/services/connector-client.js
new  src/services/group-archive.js
new  src/services/group-sync.js
new  src/services/group-sync-scheduler.js
new  src/integrations/zalo-connector-client.js
new  apps/web/src/features/__tests__/phase4-operator-archive.test.tsx
new  tests/phase3-catalog-api.test.js
new  tests/phase3-catalog-service.test.js
new  tests/phase3-connector-client.test.js
new  tests/phase3-c29-ownership-guard.test.js
new  tests/phase3-e2e.test.js
new  tests/phase3-group-revival.test.js
new  tests/phase3-group-sync-runs-migration.test.js
new  tests/phase3-group-sync-scheduler.test.js
new  tests/phase3-group-sync.test.js
new  tests/phase3-mapping-scope.test.js
new  tests/phase4-group-archive-audit-migration.test.js
new  tests/phase4-operator-archive.test.js
new  docs/architecture/GROUP_CATALOG_DESIGN.md
new  docs/architecture/BEERPOS_BEERZALOHUB_AUDIT.md
new  docs/architecture/TARGET_ARCHITECTURE.md
new  docs/architecture/zalo-connector-architecture.md
new  docs/architecture/zalo-personal-connector-assessment.md
new  docs/reports/phase-e-technical-spike-report.md
new  docs/runbooks/zalo-connector-staging-runbook.md
new  docs/security/zalo-session-security.md
new  docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md
```

**Total: 8 modified + 2 modified + 37 new = 47.**

**Dry-run evidence**

```
git add -n -- <the 47 paths>
  -> 47 'add' entries
  -> 0 entries resolved that are not in the manifest
  -> 0 entries in the manifest that did not resolve
```

### 5.2 Manifest B — the connector sub-application — **34 files**

*Depends on manifest A. Must land after it.*

**Modified (3) — Gap 2, added by CP6.2.1**

```
 M package.json
 M README.md
 M .github/workflows/ci.yml
```

**New (31) — the connector sub-app and its test**

```
new  apps/zalo-connector/.dockerignore
new  apps/zalo-connector/.env.example
new  apps/zalo-connector/.gitignore
new  apps/zalo-connector/Dockerfile
new  apps/zalo-connector/package-lock.json
new  apps/zalo-connector/package.json
new  apps/zalo-connector/src/connector/groups.js
new  apps/zalo-connector/src/connector/kill-switch.js
new  apps/zalo-connector/src/connector/mock-connector.js
new  apps/zalo-connector/src/connector/redact.js
new  apps/zalo-connector/src/connector/reliability.js
new  apps/zalo-connector/src/connector/send-coordinator.js
new  apps/zalo-connector/src/connector/session-store.js
new  apps/zalo-connector/src/connector/state-machine.js
new  apps/zalo-connector/src/connector/zca-adapter.js
new  apps/zalo-connector/src/server/app.js
new  apps/zalo-connector/src/server/index.js
new  apps/zalo-connector/src/server/logger.js
new  apps/zalo-connector/test/api.test.js
new  apps/zalo-connector/test/groups.test.js
new  apps/zalo-connector/test/kill-switch.test.js
new  apps/zalo-connector/test/mock-connector.test.js
new  apps/zalo-connector/test/redact.test.js
new  apps/zalo-connector/test/reliability.test.js
new  apps/zalo-connector/test/send-coordinator.test.js
new  apps/zalo-connector/test/session-store.test.js
new  apps/zalo-connector/test/shutdown.test.js
new  apps/zalo-connector/test/state-machine.test.js
new  apps/zalo-connector/test/zca-adapter.test.js
new  apps/zalo-connector/test/zca-contract.test.js
new  tests/phase-e-zalo-connector-client.test.js
```

**Total: 3 modified + 31 new = 34.**

**Dry-run evidence**

```
git add -n -- <the 34 paths>
  -> 34 'add' entries
  -> 0 entries resolved that are not in the manifest
  -> 0 entries in the manifest that did not resolve
```

**Note on the split.** The three Gap 2 files are placed in manifest B,
because they exist to wire the connector's test suite into the build. They
touch the root `package.json` and the root CI workflow, but they are about
the connector, and manifest B is the connector's commit.

### 5.3 Manifest C — the BeerPOS reports — **3 files**

*Independent of A and B. No source file is included.*

```
new  docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
new  docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md
new  docs/reports/CHECKPOINT_6_2_RELEASE_PREPARATION.md
```

**Total: 3 new files.**

**Dry-run evidence**

```
git add -n -- <the 3 paths>
  -> 3 'add' entries
  -> 0 entries resolved that are not in the manifest
```

The BeerPOS working tree contains **nothing else** — `git status --porcelain`
shows exactly these three files and no modification of any kind, so no
source file can leak into this commit by accident.

> The CP6.2.1 report itself (`docs/reports/CHECKPOINT_6_2_1_RELEASE_MANIFEST_CORRECTION.md`)
> is **not** in manifest C. It is published at the same time as this
> document and can be added to a later report commit, or to manifest C
> before the commit is made, at the owner's discretion.

### 5.4 The manifest summary

| Manifest | Repository | Files | Modified | New | Depends on |
|---|---|---|---|---|---|
| **A** — Phase 2K feature | BeerZaloHub | **47** | 10 | 37 | — |
| **B** — connector sub-app | BeerZaloHub | **34** | 3 | 31 | **A** |
| **C** — BeerPOS reports | BeerPOS | **3** | 0 | 3 | — |
| | | **84** | 13 | 71 | |

**Cross-checks**

```
A ∩ B = 0                        (no file in two manifests)
A + B = 81 = 68 untracked + 13 modified   (full coverage of the working tree)
C = 3 = the entire BeerPOS working tree    (full coverage)
```

---

## 6. Test evidence

Every command was run from the repository root unless stated. The exit code
is the command's own.

### 6.1 BeerZaloHub

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `node --test tests/` | **0** | **1900 tests — 1848 pass, 0 fail, 52 skipped** |
| 2 | `npm --prefix apps/web run test` | **0** | **9 files — 142 pass, 0 fail** |
| 3 | `npm --prefix apps/zalo-connector run test` | **0** | **157 tests — 157 pass, 0 fail, 0 skipped** |
| 4 | `npm --prefix apps/web run typecheck` | **0** | `tsc -b` clean |
| 5 | `npm --prefix apps/web run build` | **0** | built in 654 ms |
| 6 | `npm test` (root — all three suites) | **0** | **1848 + 142 + 157 = 2147 pass, 0 fail, 52 skipped** |

The 52 skips are the Linux-only filesystem tests, which cannot run on this
Windows host — the same 52 as at CP6 and CP6.2.

**The development database was SHA-256 hashed before and after the backend
run: UNCHANGED.**

**Test isolation.** The backend run used an isolated `DATABASE_PATH` in a
temporary directory, `PROVIDER_MODE=mock`,
`NOTIFICATION_WORKER_ENABLED=false`, the connector kill-switch flags all
off, and `BEERPOS_MAPPING_SECRET` deliberately **unset** — the harness
condition CP6.1 documented, so the fail-closed test can still pass.

### 6.2 Proof that a connector failure fails the root test

A deliberately failing assertion was added to
`apps/zalo-connector/test/groups.test.js`, the suite was run through the
**root** script, and the file was restored immediately afterwards:

```
npm run test:connector   (with the deliberate failure)
  -> not ok 2 - apps/zalo-connector/test/groups.test.js
  -> # tests 145  # pass 144  # fail 1
  -> EXIT=1

npm run test:connector   (after the restore)
  -> # tests 157  # pass 157  # fail 0
  -> EXIT=0
```

Because the root `test` script is a `&&` chain, a non-zero exit from
`test:connector` terminates the root run with a non-zero exit. **The
requirement is met and empirically demonstrated**, not merely asserted.

### 6.3 BeerPOS

| # | Command | Exit | Result |
|---|---|---|---|
| 7 | `npx jest --silent` | **0** | **105 suites — 1978 pass, 0 fail**, 61.07 s |
| 8 | `npx eslint src/services/notify/provider/BeerZaloHubCatalogClient.js src/services/notify/provider/BeerZaloHubMappingClient.js src/services/notify/provider/BeerZaloHubClient.js` | **0** | **0 errors** |

### 6.4 No test failed

No test failed, no suite was skipped, and nothing was excluded to make a
count look better. The one deliberate failure in §6.2 was introduced by
CP6.2.1 itself, for the sole purpose of proving the failure propagation,
and it was removed and re-verified in the same command.

---

## 7. The port and the deployment boundary

### 7.1 The port decision is unchanged from CP6.2

| Component | Port | State |
|---|---|---|
| BeerZaloHub API | 3180 | unchanged, running |
| **Admin gateway** | **3190** | **unchanged, running** |
| **Connector** | **3192 (planned)** | **not deployed** |

### 7.2 What CP6.2.1 verified — and did not change

| Check | Evidence | Result |
|---|---|---|
| The admin gateway still uses 3190 | `git diff --stat src/admin-gateway/` → **empty**; `DEFAULT_GATEWAY_PORT = 3190` at `src/admin-gateway/gateway.js:134`, untouched | **Confirmed** |
| The gateway's port was not changed | The file is not in the working tree at all — no diff, no modification | **Confirmed** |
| The gateway is still running on 3190 | `ss -ltnp` on the host: `127.0.0.1:3190  users:(("node /opt/beerz",pid=1314188))` — the same pid as at CP6.2 | **Confirmed** |
| The connector is planned for 3192 | Not in the code yet — the connector's default remains `3190` in `apps/zalo-connector/src/server/index.js:86`. The 3192 assignment belongs to the CP9 deployment wiring | **Confirmed as deferred** |
| The connector is still a separate sub-app | Its own `package.json`, `package-lock.json`, `Dockerfile`, `.env.example`, `.gitignore` and test suite; no import from the BeerZaloHub `src/` | **Confirmed** |
| No PM2 config was added | `deploy/` shows **no diff**; `deploy/pm2/` still holds exactly two configs (`ecosystem.staging.config.cjs`, `ecosystem.staging.admin-gateway.config.cjs`); `ecosystem.staging.connector.config.cjs` **does not exist** | **Confirmed** |
| No deployment wiring was added | No change to `staging-deploy.mjs`, `scripts/`, or the isolation/backup/release gates | **Confirmed** |
| The connector was not installed on staging | `apps/zalo-connector` → **NOT IN RELEASE**; `/opt/zalo-connector` → **NOT INSTALLED** | **Confirmed** |

### 7.3 Staging is byte-for-byte untouched

Verified read-only from the host:

```
PM2:  beerzalohub-admin-gateway  pid 1314188  uptime 26h  online
      beerzalohub-staging        pid 1332829  uptime 17h  online
      (the same two processes, the same pids, the same uptime)

ports: 127.0.0.1:3190  admin-gateway
       127.0.0.1:3180  beerzalohub-staging
       0.0.0.0:3000    beer-pos (production)

.env.staging:  BEERPOS_CATALOG_SECRET  ABSENT (unchanged)
                BEERPOS_MAPPING_SECRET  ABSENT (unchanged)

release:        /opt/beerzalohub-staging/current
                -> releases/release-2026-12-03T02-30-00Z
                (the same release as at CP6.2 - no new release)
```

No secret was written, no service was restarted, no release was cut.

### 7.4 The port conflict is still open

The CP6.2 finding stands: the connector's **default** port (3190) collides
with the **running** admin-gateway. CP6.2.1 did **not** resolve it, because
resolving it means writing deployment wiring for a component that is not
deployed — and that wiring belongs to CP9, where the connector is actually
installed. The finding is carried forward as **CP6.2-1** in §9.

**The one thing CP6.2.1 did do** is make sure the resolution is *recorded in
a place the operator will read*: the CP6.2 report's §5.4 and §9, and now
§7 of this report. The connector's `.env.example` already carries the
`ZALO_CONNECTOR_PORT` variable, so the fix is a single environment value
when the connector is deployed.

---

## 8. What did not change

| Area | Evidence |
|---|---|
| The connector's architecture | Still a standalone sub-app; the two options of CP6.2 §5.5 are unchanged, and Option A still stands |
| The connector's source code | No file under `apps/zalo-connector/src/` was modified |
| The connector's `package.json` / `package-lock.json` | Not modified — `npm ci --dry-run` reports "up to date" |
| The root `package-lock.json` | Not modified — no dependency added, removed or bumped |
| The admin gateway | No diff at all |
| The PM2 configurations | No diff at all |
| The deployment scripts and gates | No diff at all |
| The migrations 006–008 | Not modified; **not run** anywhere |
| The BeerPOS source code | Not modified — the working tree holds three documents and nothing else |
| The staging host | No change of any kind (§7.3) |
| The production host | Not contacted |
| Zalo | Not logged in, not contacted, no message sent |
| The worker / the scheduled sync / the provider | All remain OFF / OFF / mock |
| The Phase 2K policies | `debt.balance_changed` untouched |
| Any secret | None created, none read, none printed |

---

## 9. The blockers that remain

| ID | Blocker | Condition to close | Owner |
|---|---|---|---|
| **B-1** | The Phase 2K code is uncommitted | Manifests A and B are approved and applied | Repository owner |
| **B-1a** | The branch is not pushed | `git push origin feature/phase-e-zalo-personal-connector-spike` | Repository owner |
| **B-1b** | No release contains the Phase 2K code | The 12 gates of `docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md` pass | Repository owner + approver |
| **B-2** | The two credentials are absent on the **BeerZaloHub** side | The administrator writes them into `/opt/beerzalohub-staging/shared/config/.env.staging` and restarts the staging service | Staging administrator |
| **B-2a** | The two credentials are absent on the **BeerPOS** side | The administrator installs the same values in the BeerPOS environment or the `settings` table | BeerPOS administrator |
| **B-3** | The C2.9 guard is not deployed | Closed by the same release as B-1 | Repository owner |
| **CP6.2-1** | The connector's default port 3190 collides with the running admin-gateway | `ZALO_CONNECTOR_PORT=3192` plus a PM2 entry that binds it explicitly | CP9 |
| **CP6.2-2** | The connector has no PM2 entry, no release dependencies and no documented root environment variables | The three deployment gaps of CP6.2 §5.3 are closed | CP9 |
| **CP6.2-3** | *(closed by CP6.2.1)* `.env.example` omitted the two credentials; the connector's tests were not in the root `npm test` | **CLOSED** — §4.1 and §4.2 | — |
| **CP9-1** | The connector depends on an **unofficial** library | The CP6.2 §5.6 assessment is accepted and the account-lock risk is explicitly accepted | Owner decision |

### 9.1 The connector's deployment gaps still do not block CP7

Manifest B carries the connector's **code**. It does not deploy it: the
connector has no PM2 entry, so `pm2 start` cannot start it, and nothing in
`staging-deploy.mjs` or the ecosystem configs references it. The
`apps/zalo-connector/` directory is copied into a release as source and
nothing more. **CP7 is not blocked by CP6.2-1 or CP6.2-2.**

---

## 10. The PASS conditions

| Condition | Status | Evidence |
|---|---|---|
| The manifest matches the path list exactly | **Met** | A: 47/47, B: 34/34, C: 3/3. Every dry-run resolves exactly the manifest and nothing more (§5) |
| No sensitive file leaks into a commit | **Met** | The forbidden-pattern scan returns zero matches; the `.gitignore` of the connector keeps `node_modules`, `data`, `.env` and the session file out; the only `.env` files are templates with literal placeholders (§3.6) |
| The two documentation gaps are handled | **Met** | Gap 1 in `.env.example` + `.env.staging.example`; Gap 2 in `package.json` + `README.md` + `.github/workflows/ci.yml` (§4) |
| All relevant tests pass | **Met** | 2147 pass / 0 fail in BeerZaloHub, 1978 pass / 0 fail in BeerPOS, typecheck and build clean, connector failure propagation proven (§6) |
| No change outside scope | **Met** | §8 — 5 files changed, all documentation/tooling belonging to an existing commit; no runtime file touched |
| No commit, push or deploy | **Met** | Staged = 0 in both repositories; HEAD unchanged in both; staging byte-for-byte unchanged (§2, §7.3) |

---

## 11. Conclusion

**READY FOR COMMIT APPROVAL.**

The CP6.2 manifest carried a miscount — 28 where the truth was 30, and 29
where the truth was 31 — while the path list itself was correct and
complete. The counts are now taken from the dry-run and verified three
independent ways: the path-by-path diff (§3.4), the whole-tree accounting
(68 untracked + 13 modified = 81 = A + B, §3.5), and the dry-run resolutions
(§5).

Both documentation gaps are closed, and closing the second one surfaced a
real dependency — the connector's contract test requires the connector's own
`devDependencies` — which is why CI gained a dedicated connector job rather
than relying on the root script that CI never runs.

The port decision is unchanged and the deployment boundary is intact: the
admin gateway keeps 3190, the connector is planned for 3192, the connector
remains a separate sub-application, no PM2 config was added, and the
connector was not installed on staging.

**Nothing was committed, pushed, deployed, restarted or configured.** The
three manifests in §5 are ready for the repository owner to apply, in the
order **A → B**, with **C** independent.

---

*CP6.2.1 ends here. Waiting for the repository owner's approval.*
