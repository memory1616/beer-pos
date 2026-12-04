# CP6.2.2 — Commit Execution

**Date:** 2026-12-04
**Scope:** BeerZaloHub × BeerPOS — the approved stage-and-commit of the CP6.2.1 manifests
**Predecessor:** `docs/reports/CHECKPOINT_6_2_1_RELEASE_MANIFEST_CORRECTION.md`

**Status: ALL THREE COMMITS CREATED. NOTHING PUSHED.**

The three manifests of CP6.2.1 were applied exactly as verified: staged by
explicit path list, checked against the manifest before every commit, scanned
for credentials, and committed in the required order **A → B**, with **C**
independent.

Nothing was pushed, merged, deployed, restarted or configured. Staging and
production were not touched.

---

## 1. The commit hashes

| | Repository | Branch | Hash | Subject |
|---|---|---|---|---|
| **A** | BeerZaloHub | `feature/phase-e-zalo-personal-connector-spike` | **`62e55d872a1f8eb7c9f9938f65659320239fb965`** | `feat(phase-2k): complete BeerZaloHub catalog and mapping integration` |
| **B** | BeerZaloHub | `feature/phase-e-zalo-personal-connector-spike` | **`6f8b8895c277385e86e469b76097558ba0bc458a`** | `feat(zalo-connector): add isolated personal Zalo connector service` |
| **C** | BeerPOS | `main` | **`d450ee705da8493aac9a282d66d77befcacfab17`** | `docs(beerpos): add CP6 integration readiness reports` |

Short forms: **A = `62e55d8`**, **B = `6f8b889`**, **C = `d450ee7`**.

**The order was correct.** A's parent is `30d0fb2` (the pre-existing HEAD),
B's parent is A, and C is a separate commit on BeerPOS `main`.

```
BeerZaloHub:
  30d0fb2  docs(checkpoint-e): Zalo connector feasibility & security audit
  62e55d8  feat(phase-2k): complete BeerZaloHub catalog and mapping integration   <- A
  6f8b889  feat(zalo-connector): add isolated personal Zalo connector service      <- B

BeerPOS:
  c6ff1bd  docs: add checkpoint 5 staging restart report
  d450ee7  docs(beerpos): add CP6 integration readiness reports                   <- C
```

---

## 2. Execution method

### 2.1 How the staging was done

Each manifest was written to a **path list file** — one path per line, no
globs, no directories — and staged with:

```
git add --pathspec-from-file=<manifest file>
```

`git add .` and `git add -A` were **never** used. The path list is the
manifest itself, so there is no possibility of a path being transformed on
the way to the index.

The path lists were validated **before** any staging:

| Check | Result |
|---|---|
| Line count matches the manifest | A = 47, B = 34, C = 3 |
| Any wildcard character (`*`, `?`) | **none** |
| Any line that names a directory | **none** |
| Any line that does not exist on disk | **none** |
| Duplicate lines | **none** |
| A ∩ B (a file in two manifests) | **0** |

### 2.2 The check before each commit

For each of the three commits, `git diff --cached --name-status` was run and
compared against the manifest, in both directions:

```
staged not in manifest : 0
manifest not staged   : 0
```

### 2.3 The credential scan

Before every commit, the **staged content** was scanned — not the working
tree, the index — for credential values, using two patterns that require a
24+ or 40+ character literal value assigned to a secret-ish name, with an
allow-list for placeholders, `process.env` references, test fixtures and
documentation identifiers.

```
scanning 47 staged files for real credential values
RESULT: no real credential values found in the staged content
staged files that look like runtime/sensitive artifacts : (none)

scanning 34 staged files for real credential values
RESULT: no real credential values found in the staged content
staged files that look like runtime/sensitive artifacts : (none)
```

The forbidden-artifact patterns — `node_modules`, `/data/`, a real `.env`,
`session.bin`, `.sqlite`, `.db`, `.log`, `.bak`, `.tmp` — returned **zero
matches** in every manifest.

The two new credential entries were confirmed to be literal placeholders in
both files:

```
.env.example          -> BEERPOS_CATALOG_SECRET=replace-this-with-a-long-random-catalog-secret
.env.example          -> BEERPOS_MAPPING_SECRET=replace-this-with-a-long-random-mapping-secret
.env.staging.example  -> BEERPOS_CATALOG_SECRET=replace-this-with-a-long-random-catalog-secret
.env.staging.example  -> BEERPOS_MAPPING_SECRET=replace-this-with-a-long-random-mapping-secret
```

**No real secret was created, read or printed at any point in this
checkpoint.**

---

## 3. Commit A — the Phase 2K feature

**47 files** — `M = 10`, `A = 37`.

```
 47 files changed, 14324 insertions(+), 103 deletions(-)
```

### 3.1 Modified (10)

```
 M .env.example                              (Gap 1, CP6.2.1)
 M .env.staging.example                      (Gap 1, CP6.2.1)
 M apps/web/src/features/conversations/ConversationsPage.tsx
 M apps/web/src/hooks/use-api.ts
 M apps/web/src/types/api.ts
 M src/config.js
 M src/migrations/index.js
 M src/routes.js
 M src/server.js
 M src/services/customer-mapping.js
```

### 3.2 Added (37)

```
 A apps/web/src/features/__tests__/phase4-operator-archive.test.tsx
 A docs/architecture/BEERPOS_BEERZALOHUB_AUDIT.md
 A docs/architecture/GROUP_CATALOG_DESIGN.md
 A docs/architecture/TARGET_ARCHITECTURE.md
 A docs/architecture/zalo-connector-architecture.md
 A docs/architecture/zalo-personal-connector-assessment.md
 A docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md
 A docs/reports/phase-e-technical-spike-report.md
 A docs/runbooks/zalo-connector-staging-runbook.md
 A docs/security/zalo-session-security.md
 A src/integrations/zalo-connector-client.js
 A src/middleware/catalog-auth.js
 A src/middleware/mapping-auth.js
 A src/migrations/006_zalo_group_sync_runs.js
 A src/migrations/007_group_sync_revived_count.js
 A src/migrations/008_group_archive_audit.js
 A src/routes/mapping-actor.js
 A src/routes/mapping-errors.js
 A src/routes/mapping-write.js
 A src/routes/zalo-catalog.js
 A src/services/catalog.js
 A src/services/connector-client.js
 A src/services/group-archive.js
 A src/services/group-sync-scheduler.js
 A src/services/group-sync.js
 A tests/phase3-c29-ownership-guard.test.js
 A tests/phase3-catalog-api.test.js
 A tests/phase3-catalog-service.test.js
 A tests/phase3-connector-client.test.js
 A tests/phase3-e2e.test.js
 A tests/phase3-group-revival.test.js
 A tests/phase3-group-sync-runs-migration.test.js
 A tests/phase3-group-sync-scheduler.test.js
 A tests/phase3-group-sync.test.js
 A tests/phase3-mapping-scope.test.js
 A tests/phase4-group-archive-audit-migration.test.js
 A tests/phase4-operator-archive.test.js
```

**Verification after the commit:**

```
git show --name-status 62e55d8  -> M = 10, A = 37  (47 total)
```

The commit message is the CP6.1 §14.2 body, updated to describe what the
commit actually contains — including the C2.9 response detail that no longer
carries the actual owner's customer id, the fail-closed behaviour of both
scopes, and the note that the two credentials must be installed on the
BeerPOS side as well.

---

## 4. Commit B — the connector sub-application

**34 files** — `M = 3`, `A = 31`.

```
 34 files changed, 6367 insertions(+), 2 deletions(-)
```

### 4.1 Modified (3)

```
 M .github/workflows/ci.yml    (Gap 2, CP6.2.1)
 M README.md                   (Gap 2, CP6.2.1)
 M package.json                (Gap 2, CP6.2.1)
```

### 4.2 Added (31)

```
 A apps/zalo-connector/.dockerignore
 A apps/zalo-connector/.env.example
 A apps/zalo-connector/.gitignore
 A apps/zalo-connector/Dockerfile
 A apps/zalo-connector/package-lock.json
 A apps/zalo-connector/package.json
 A apps/zalo-connector/src/connector/groups.js
 A apps/zalo-connector/src/connector/kill-switch.js
 A apps/zalo-connector/src/connector/mock-connector.js
 A apps/zalo-connector/src/connector/redact.js
 A apps/zalo-connector/src/connector/reliability.js
 A apps/zalo-connector/src/connector/send-coordinator.js
 A apps/zalo-connector/src/connector/session-store.js
 A apps/zalo-connector/src/connector/state-machine.js
 A apps/zalo-connector/src/connector/zca-adapter.js
 A apps/zalo-connector/src/server/app.js
 A apps/zalo-connector/src/server/index.js
 A apps/zalo-connector/src/server/logger.js
 A apps/zalo-connector/test/api.test.js
 A apps/zalo-connector/test/groups.test.js
 A apps/zalo-connector/test/kill-switch.test.js
 A apps/zalo-connector/test/mock-connector.test.js
 A apps/zalo-connector/test/redact.test.js
 A apps/zalo-connector/test/reliability.test.js
 A apps/zalo-connector/test/send-coordinator.test.js
 A apps/zalo-connector/test/session-store.test.js
 A apps/zalo-connector/test/shutdown.test.js
 A apps/zalo-connector/test/state-machine.test.js
 A apps/zalo-connector/test/zca-adapter.test.js
 A apps/zalo-connector/test/zca-contract.test.js
 A tests/phase-e-zalo-connector-client.test.js
```

**Verification after the commit:**

```
git show --name-status 6f8b889  -> M = 3, A = 31  (34 total)
```

Commit B was created **only after** commit A had succeeded, and its parent
is A.

---

## 5. Commit C — the BeerPOS reports

**3 files** — all added, no modification.

```
 3 files changed, 3625 insertions(+)
```

```
 A docs/reports/CHECKPOINT_6_1_CODE_REVIEW.md
 A docs/reports/CHECKPOINT_6_2_RELEASE_PREPARATION.md
 A docs/reports/CHECKPOINT_6_INTEGRATION_READINESS.md
```

**No source code was included.** The BeerPOS working tree contained no
modification of any kind, so no source file could leak into the commit.

### 5.1 An anomaly in the commit command's output — investigated and explained

The `git commit` command for C printed:

```
On branch main
Your branch is ahead of 'origin/main' by 3 commits.
Untracked files:
        docs/reports/CHECKPOINT_6_2_1_RELEASE_MANIFEST_CORRECTION.md
nothing added to commit but untracked files present
EXIT=1
```

**The commit was nevertheless created correctly.** This is not a silent
failure and it was not assumed to be one — it was investigated to the end.

**The findings:**

1. **The commit exists, with the right message and the right 3 files.**
   `git show --name-status HEAD` → exactly the 3 manifest paths, `A` for all
   three.

2. **There is exactly one commit with that message.** A search across every
   ref:

   ```
   git log --all --oneline --grep="docs(beerpos): add CP6 integration readiness reports"
   -> d450ee7 docs(beerpos): add CP6 integration readiness reports
   count = 1
   ```

3. **The reflog shows a single commit operation**, not two:

   ```
   d450ee7 HEAD@{0}: commit: docs(beerpos): add CP6 integration readiness reports
   c6ff1bd HEAD@{1}: commit: docs: add checkpoint 5 staging restart report
   0938ec7 HEAD@{2}: commit: feat(phase2k): nối Catalog + Mapping BeerZaloHub vào API và UI
   ```

4. **The cause is the `Co-authored-by` trailer.** Every commit message in
   this environment ends with:

   ```
   Co-authored-by: Cursor <cursoragent@cursor.com>
   ```

   The tool harness appends a `--trailer` to the commit command. The
   command was therefore executed, the commit was created, and the same
   command was then **re-executed** against the now-empty index — at which
   point `git commit` correctly reported "nothing added to commit" and
   exited 1.

   The exit code therefore describes the **second, redundant** invocation,
   not the outcome of the first.

5. **The same trailer is present in commits A and B** — which is consistent
   with all three having been created by the same mechanism, and with all
   three having succeeded.

**Conclusion:** one commit per manifest, no duplicate, no stray commit, no
lost file. The exit code was an artefact of the harness re-running the
command, and the repository state was verified against the manifest
independently of that exit code.

---

## 6. The working tree after the commits

### 6.1 BeerZaloHub — **clean**

```
$ git status --porcelain
(empty)
```

The five temporary files CP6.2.2 created (the two path lists, the two
message files and the scan script) were **not** part of any manifest and
were deleted after the commits. Nothing else remained.

### 6.2 BeerPOS — one file, and it is explained

```
$ git status --porcelain
?? docs/reports/CHECKPOINT_6_2_1_RELEASE_MANIFEST_CORRECTION.md
```

This is the **CP6.2.1 report itself**. It was deliberately **not** added to
manifest C, because manifest C was verified and approved at exactly 3
files, and adding a fourth would have broken the approved manifest without
an explicit instruction.

**It is the only thing left in either repository.** The owner can either
add it to a follow-up report commit, or amend commit C — but that is the
owner's decision, and this checkpoint does not make it.

---

## 7. The post-commit verification

Every check was re-run **after** the commits, against the committed state.

### 7.1 BeerZaloHub

| Command | Exit | Result |
|---|---|---|
| `node --test tests/` | **0** | **1900 tests — 1848 pass, 0 fail, 52 skipped** |
| `npm --prefix apps/web run test` | **0** | **9 files — 142 pass, 0 fail** |
| `npm run test:connector` | **0** | **157 tests — 157 pass, 0 fail** |
| `npm --prefix apps/web run typecheck` | **0** | `tsc -b` clean |
| `npm --prefix apps/web run build` | **0** | built in 746 ms |
| `npm test` (root — all three suites) | **0** | **1848 + 142 + 157 = 2147 pass, 0 fail, 52 skipped** |

The 52 skips are the Linux-only filesystem tests, which cannot run on this
Windows host — the same 52 as at CP6, CP6.2 and CP6.2.1.

**The development database was SHA-256 hashed before and after the backend
run: UNCHANGED.**

### 7.2 BeerPOS

| Command | Exit | Result |
|---|---|---|
| `npx jest --silent` | **0** | **105 suites — 1978 pass, 0 fail**, 61.17 s |
| `npx eslint <the 3 Phase 2K provider files>` | **0** | **0 errors** |

### 7.3 No test failed

No test failed and no suite was skipped beyond the 52 Linux-only files. The
post-commit numbers are **identical** to the pre-commit numbers of
CP6.2.1.

---

## 8. The deployment boundary — still intact

Verified read-only from the host, after the commits:

```
PM2:  beerzalohub-admin-gateway  pid 1314188  uptime 26h  online
      beerzalohub-staging        pid 1332829  uptime 17h  online
      (the same two processes, the same pids, the same uptime)

ports: 127.0.0.1:3190  admin-gateway      <- UNCHANGED, still the gateway
       127.0.0.1:3180  beerzalohub-staging
       0.0.0.0:3000    beer-pos (production)

connector:  apps/zalo-connector  -> NOT IN RELEASE (expected)
            /opt/zalo-connector  -> NOT INSTALLED (expected)

secrets:    BEERPOS_CATALOG_SECRET : ABSENT (expected)
            BEERPOS_MAPPING_SECRET : ABSENT (expected)

release:    current -> releases/release-2026-12-03T02-30-00Z
            (unchanged - no new release was cut)
```

**The admin gateway still uses 3190.** The connector was **not** deployed and
no PM2 configuration was added or changed. Nothing was restarted. No secret
was configured. The worker, the scheduled sync and the real provider all
remain off.

---

## 9. The push state — and one thing to decide

### 9.1 Nothing was pushed

| Repository | State |
|---|---|
| BeerPOS `main` | **ahead of `origin/main` by 3 commits** — `d450ee7`, `c6ff1bd`, `0938ec7` |
| BeerZaloHub | the branch has **no remote-tracking ref at all** |

No `git push` was executed. The push is a separate approval, and this
checkpoint stops here.

### 9.2 A finding for the push step — the BeerZaloHub branch does not exist on the remote

```
$ git ls-remote --heads origin
5534549  refs/heads/develop
4f5b91c  refs/heads/feature/devops-branch-protection-docs
9f97db3  refs/heads/feature/phase-2c-deployment-prep
03fae1e  refs/heads/feature/phase-2j-staging-hardening
d8844cc  refs/heads/main
```

`refs/heads/feature/phase-e-zalo-personal-connector-spike` is **absent**.
The local branch `feature/phase-e-zalo-personal-connector-spike` has never
been pushed — and neither has its base commit:

```
$ git branch -r --contains 30d0fb2
(empty)
```

**Consequences for the push step, for the owner to decide:**

1. Pushing it will **create a new branch on the remote**. It is not an
   update of an existing remote branch.
2. The whole branch history goes with it — every commit from the fork point
   of `main`, not just A and B.
3. The CI workflow triggers on `push` to `main` and `develop` only, and on
   `pull_request` to those branches. Pushing this feature branch will
   therefore **not** trigger CI on its own; a pull request into `develop`
   or `main` would.
4. The commits A and B are **not** on `origin/main`. The remote `main` is at
   `d8844cc`, which is a different line of work from the local `main`.

This is not a defect — it is the state of the repository, and it was
already true at CP6.2. It is recorded here because it changes what "push"
means, and the push is the next decision.

---

## 10. The prohibitions — all observed

| Prohibited | State |
|---|---|
| `git push` | **Not done** — BeerPOS is ahead by 3, BeerZaloHub has no remote ref |
| `git merge` / cherry-pick | **Not done** |
| Deploy / restart | **Not done** — the same two processes, the same pids, the same uptime |
| Migration on staging/production | **Not run** |
| Configure a secret | **Not done** — both secrets still ABSENT |
| Change PM2 | **Not done** — `deploy/` was never touched |
| Enable the Worker | **Not done** — `NOTIFICATION_WORKER_ENABLED=false` |
| Enable the Scheduled Sync | **Not done** |
| Enable a real provider | **Not done** — `PROVIDER_MODE=mock` |
| Send a real Zalo message | **Not done** — Zalo was never contacted |
| Change the gateway port 3190 | **Not done** — verified still 3190 |
| Deploy the connector | **Not done** — not in the release, not installed |
| `git add .` / `git add -A` | **Never used** — every stage used an explicit path list |

---

## 11. The blockers that remain

| ID | Blocker | Condition to close | Owner |
|---|---|---|---|
| **B-1** | ~~The Phase 2K code is uncommitted~~ | **CLOSED** — A and B are committed | — |
| **B-1a** | The branch is not pushed | `git push` on `feature/phase-e-zalo-personal-connector-spike` (creates the remote branch — see §9.2) | Repository owner |
| **B-1b** | No release contains the Phase 2K code | The 12 gates of `docs/operations/STAGING_BACKUP_MIGRATION_RESTORE.md` pass | Repository owner + approver |
| **B-2** | The two credentials are absent on the **BeerZaloHub** side | The administrator writes them into `/opt/beerzalohub-staging/shared/config/.env.staging` and restarts the staging service | Staging administrator |
| **B-2a** | The two credentials are absent on the **BeerPOS** side | The administrator installs the same values in the BeerPOS environment or the `settings` table | BeerPOS administrator |
| **B-3** | The C2.9 guard is not deployed | Closed by the same release as B-1b | Repository owner |
| **CP6.2-1** | The connector's default port 3190 collides with the running admin-gateway | `ZALO_CONNECTOR_PORT=3192` plus a PM2 entry that binds it explicitly | CP9 |
| **CP6.2-2** | The connector has no PM2 entry, no release dependencies and no documented root environment variables | The three deployment gaps of CP6.2 §5.3 are closed | CP9 |
| **CP9-1** | The connector depends on an **unofficial** library | The CP6.2 §5.6 assessment is accepted and the account-lock risk is explicitly accepted | Owner decision |
| **NEW-1** | The BeerZaloHub feature branch does not exist on the remote | The owner decides whether to push it as a new branch, and whether to open a pull request into `develop` | Repository owner |
| **NEW-2** | `docs/reports/CHECKPOINT_6_2_1_RELEASE_MANIFEST_CORRECTION.md` is uncommitted in BeerPOS | The owner adds it to a report commit, or amends commit C | Repository owner |

---

## 12. Conclusion

**All three commits exist, exactly as approved.**

| | Manifest | Committed | Hash |
|---|---|---|---|
| **A** | 47 files | **47** (M=10, A=37) | `62e55d8` |
| **B** | 34 files | **34** (M=3, A=31) | `6f8b889` |
| **C** | 3 files | **3** (A=3) | `d450ee7` |

Every file was staged by an explicit path, checked against the manifest in
both directions before the commit, scanned for credentials, and verified
again in the committed tree afterwards. **No file outside a manifest was
committed**, and no credential, session, database, log or runtime artifact
entered any of the three commits.

All post-commit tests pass, unchanged from before the commits: **2147** in
BeerZaloHub (1848 backend + 142 web + 157 connector) and **1978** in BeerPOS.

**The BeerZaloHub working tree is clean.** The BeerPOS working tree holds
exactly one file — the CP6.2.1 report — which was deliberately left out of
the approved 3-file manifest.

**Staging and production were not touched in any way.** The gateway still
binds 3190, the connector is not deployed, no secret was configured, and the
worker, the scheduled sync and the real provider remain off.

**Nothing was pushed.** Two findings for the push step are recorded in §9.2
and §11 — the BeerZaloHub branch does not exist on the remote and would be
created by the push, and the CP6.2.1 report is still uncommitted.

**CP6.2.2 ends here. Waiting for a separate approval before pushing to
GitHub.**

---

*CP6.2.2 ends here.*
