# Code review: 011-launch-readiness (T055)

Date: 2027-01-01 · Executor: code-reviewer · Branch `011-launch-readiness` at `71436c3` · Diff `git diff origin/main...HEAD` (244 files, +19,697 / -454, 14 commits)
Requirements: FR-177, FR-178, FR-179, FR-180, FR-206, US-059, US-070, NFR-007, NFR-011, NFR-021, NFR-022, NFR-029

Inputs: `orchestrator-notes.md`, `security-review.md` (T039), `iam-reconciliation.md` (T033), `tasks.md` T055, the AWS DynamoDB developer guide (backup/restore pages, fetched 2027-01-01).
Read-only on code. This review does not repeat the findings of T039 (S-1 to S-9) or T033 (L-1, L-2, R-1).

## Iteration 1

### Verdict: CHANGES_REQUESTED

| Severity | Count | IDs |
|---|---|---|
| Blocker | 0 | |
| Major | 2 | CR-1 (the 12 s render budget never fires), CR-2 (the dose-chain alarm watches the wrong event) |
| Minor | 4 | CR-3 to CR-6 |
| Nit | 3 | CR-7 to CR-9 |

Both majors are small fixes, each with one test. After them, and with CR-3 done, this review would approve.

### Tests run

- `services/api`: `npx vitest run src/reports src/metrics src/platform/http.test.ts src/platform/middleware --testTimeout=30000`: **18 files, 332 tests passed** (64 s). Nothing was left running.
- The test output confirms the log format the alarm filters depend on: the Powertools JSON line carries the event name in `message` (for example `"message":"MetricsBatchAggregated"`, `"message":"SummaryGenerated"`).
- I did not re-run infra, web or e2e here. The wave 4 gate covers them, and CI re-runs them on the PR.

## 1. Findings

### CR-1 Major: the 12 s render budget (CL-08) cannot fire for a real render

- **Where**: `services/api/src/reports/handler.ts:82` (`withBudget(renderSummaryPdf(model), RENDER_BUDGET_MS)`) and `services/api/src/reports/pdf/document.ts:66-221`.
- **Issue**: `renderSummaryPdf` is `async`, but its body has no `await` before `return done`. All the layout work (text, tables, page breaks, footers, `flushPages`, `end`) runs synchronously when the function is called. JavaScript evaluates `renderSummaryPdf(model)` before `withBudget` is entered, so the `setTimeout` is armed only **after** the CPU-bound work is over. Even if the timer were armed first, it could not fire during a synchronous render. The budget covers only the last stream flush, which takes about 0 ms. A slow render therefore runs until the Lambda timeout (15 s, `infra/lib/constructs/reports.ts:83`). The client then gets an API Gateway 5xx with no `SummaryFailed` log line, instead of the specified 503.
- **Why the tests pass**: `handler.test.ts:229-237` mocks the renderer with a promise that never resolves (`new Promise(() => undefined)`). That proves the race logic, not the real renderer.
- **Fix**:
  - (a) Measure after the render: `const t0 = Date.now(); bytes = await renderSummaryPdf(model); if (Date.now() - t0 > RENDER_BUDGET_MS) throw new ServiceUnavailableError(...)`. This gives the specified 503 and the `SummaryFailed { code: 'RENDER_TIMEOUT' }` log when the render finishes before the Lambda timeout.
  - (b) And, better: pass a `deadline` into `renderSummaryPdf`. Check it between sections and table chunks, with `await new Promise(setImmediate)` so that the render yields, and throw `RenderTimeoutError` when the deadline has passed.
  - Keep `withBudget` only for the async tail, or drop it. Add one test that uses a renderer which blocks synchronously (busy-wait on a fake clock) and expects 503.
- **Owner**: backend-developer. **Impact today**: low. The model caps the rows, and a local render took 886 ms. But the 503 promised by CL-08 is not enforced.

### CR-2 Major: the alarm for "dose chain stuck" (CD-6 f, FU5-04) filters `StuckSending`, which is a different failure

- **Where**: `infra/lib/constructs/launch-alarms.ts:56-57` (`doseChainStuck: { pattern: '{ $.message = "StuckSending" }' }`), wired at `infra/lib/stacks/observability-stack.ts:667` to `reminders.sweep.logGroup`.
- **Issue**: I checked the pattern against the real log events. `StuckSending` (`notifications/sender.ts:1279`) is the SES-outcome-unknown marker of a group's email send (notifications runbook §5). It already has an EMF metric `StuckSending`, and it already fails the sweep run (`StuckSendingError`, which feeds the existing CD-2 Lambda error alarm). The dose-chain failure of FU5-04 is logged as `logger.error('dose chain step failed', { event: 'DoseChainAdvanced', outcome: 'error', ... })` (`notifications/sender.ts:427-434`). Its `message` is `dose chain step failed`, not the event name, and it never fails the sweep (runbook §9.4). So, as built, alarm (f) duplicates an existing signal and never fires on the failure it is named after. The orchestrator note "patterns now match real events: … StuckSending" is true for the name but wrong for the meaning.
- **Fix**: `doseChainStuck: { name: 'DoseChainStepFailed', pattern: '{ $.event = "DoseChainAdvanced" && $.outcome = "error" }' }`. Update the JSDoc to cite `sender.ts:427`, and update the alarm description. `launch-alarms.test.ts` should assert the pattern string, and a unit test should keep the `DoseChainAdvanced` / `outcome: 'error'` fields stable (the sender test already spies the logger). The flag is off in the committed config, so nothing deployed changes. This must be fixed before the owner flips `alarms.doseChain` (OA-8).
- **Owner**: aws-infrastructure-engineer (pattern and test); backend-developer only if the log fields change.

### CR-3 Minor: a scratch lint output is committed at the repository root

- **Where**: `.tmp-eslint-t011.txt` (175 lines, added in `06a8e74`). `.gitignore:5` ignores `.tmp/` only.
- **Issue**: the repository is public, and the file holds absolute local paths (`D:\Claude\software-dev-factory\...`) and stale lint errors. It is noise in the PR.
- **Fix**: `git rm .tmp-eslint-t011.txt` and add `.tmp-*` to `.gitignore`.
- **Owner**: MAIN (orchestrator), before T057.

### CR-4 Minor: `docs/runbooks/restore.md` §4.1 does not match the AWS docs on restored settings and capacity

I checked it against the AWS developer guide, "Backing up and restoring DynamoDB tables: How it works" and "Restoring a DynamoDB table from a backup".

| Runbook statement | AWS docs | Result |
|---|---|---|
| l.87: the restore gets the data and the key schema with its indexes | "The restore process also restores the local secondary indexes and the global secondary indexes" | Correct |
| l.87: not restored: TTL, stream settings, alarms, IAM, PITR | Must be set up manually: auto scaling, IAM policies, CloudWatch metrics and alarms, **tags**, stream settings, TTL, **deletion protection**, PITR | Incomplete: tags, deletion protection and auto scaling are missing |
| l.164: deletion protection is off on restore tables | Deletion protection must be set manually | Correct |
| l.100: PITR window at most 35 days; §2 prod RPO about 5 minutes | Matches `recoveryPeriodInDays` 1-35, and `LatestRestorableDateTime` is about 5 minutes back | Correct |
| l.112: `ItemCount` lags by up to about 6 hours | DescribeTable updates it about every 6 hours | Correct |
| l.17: never restore over a live table | "You can't overwrite an existing table during a restore operation" | Correct (it is also impossible) |
| not stated | "the destination table is set with the same provisioned read capacity units and write capacity units as the source table, as recorded at the time the backup was requested" | **Missing**, and it matters: dev is `PROVISIONED` (`infra/config/dev.ts:33`) and already uses the free 25 RCU/WCU. A drill restore doubles the provisioned units and is billed by the hour while it exists |
| not stated | Tables restored from backups always use the Standard table class; the key must stay enabled during the restore | Optional note |

- **Fix (technical-writer)**:
  - Add `--billing-mode-override PAY_PER_REQUEST` to the §4.1 and §4.2 commands for drills and checks. For a faster, cheaper check restore, optionally add `--global-secondary-index-override '[]' --local-secondary-index-override '[]'`; §4.3 reads the base table only.
  - Add tags, deletion protection and auto scaling to the "not restored" list at l.87. Say that untagged restore tables escape the `Environment`-tag cost filter of the env budget.
  - Cite the AWS page.
- **Owner**: technical-writer.

### CR-5 Minor: distinct-user counters are at most once, while the spec says exactly once

- **Where**: `services/api/src/metrics/aggregator.ts:156-188` with `metrics/markers.ts` (marker set first, counter added later in the batch); `specs/011-launch-readiness/plan.md:150` (D6 "exactly-once for distinct users"), `plan.md:309`, `plan.md:320`, `spec.md:324`.
- **Judgement of the deviation** (orchestrator note T015): the design is sound for an MVP. A retry never counts a user twice. But a counter is **lost** when its `UpdateItem ADD` fails after the marker was set: the retried record finds the marker and returns `[]`. The same happens when a later marker of the same record throws (`aggregator.ts:159-165`): earlier markers stay set and their increments are dropped. The SDK retries make this rare. What is wrong is the wording, and the G1, G2, G5 and G6 ratios can be slightly low.
- **Fix**: se-architect changes D6 and spec.md:324 to "at most once for distinct users (no double count; a counter write failure after the marker loses that user)". For v1.1, optional (backend-developer): write each marker and its counters in one `TransactWriteItems` (marker `Update` with its condition, plus `ADD` on each `METRICS#` key; the IAM already has `UpdateItem` on both partitions). That gives exactly once at the cost of one transaction per newly marked user, which is rare.
- **Owner**: se-architect (wording); backend-developer (v1.1, optional).

### CR-6 Minor: spec CL-15 still says "13 months back"

- **Where**: `specs/011-launch-readiness/spec.md:349` ("allowed from 13 months back to now"), while `contracts/openapi.yaml:101` and `services/api/src/admin/metrics.ts:44,310-314` use 12.
- **Judgement**: the code is right. The contract wins, and the current month plus the 12 before it gives 13 selectable months, which is probably where the "13" came from. The orchestrator note assigns the wording fix to T042. If T042 stays CD-gated or is skipped, the spec and the contract diverge at merge.
- **Fix**: change CL-15 to "from 12 months before the current month to the current month (13 selectable months)" in this PR, whatever happens to T042.
- **Owner**: se-architect.

### CR-7 Nit: the `importMonth` marker can count an older month again

- **Where**: `services/api/src/metrics/markers.ts:170-179` (`attribute_not_exists(#m) OR #m <> :v`).
- **Issue**: if a retried record of month M-1 is processed after a record of month M set `mImportMonth = M`, the condition passes. The marker goes back to M-1, and `g2Users` of M-1 gets one more. A later record for M then counts M again. Rare (a retry across a month boundary), and tolerated by D6.
- **Fix**: use `#m < :v` (ISO `yyyy-mm` strings sort by date) so the marker only moves forward, plus one test.
- **Owner**: backend-developer.

### CR-8 Nit: the passport read with `Limit: 1` goes through the pager and costs a second read

- **Where**: `services/api/src/reports/data.ts:137-142` through `query()` (`data.ts:37-52`).
- **Issue**: DynamoDB returns a `LastEvaluatedKey` whenever `Limit` is reached, so the pager sends a second, empty query. This is harmless (the pet has one passport item), but it costs one extra strongly consistent read per summary.
- **Fix**: send one `QueryCommand` with `Limit: 1` directly (as `pets/passport.ts:36-50` does), or reuse that helper.
- **Owner**: backend-developer.

### CR-9 Nit: if a `StuckSending` alarm is still wanted, use the EMF metric it already emits

- Follows CR-2. `StuckSending` is already published as an EMF metric (`sender.ts:1280`), so a metric filter on the same line would bill a second custom metric for the same signal. If the owner wants a dedicated alarm, build it on the existing metric (namespace of the platform logger) rather than a new filter.
- **Owner**: aws-infrastructure-engineer.

## 2. Verification requested by the orchestrator

### 2.1 LaunchAlarms filter patterns against the real log events

| Alarm | Pattern | Emitting line | Level / field check | Result |
|---|---|---|---|---|
| (a) `AiImportFinished` | `{ $.message = "ImportFinished" }` | `imports/worker/handler.ts:125` `logger.info('ImportFinished', { status, ... })` | INFO, emitted with `POWERTOOLS_LOG_LEVEL: 'INFO'` (`app-function.ts:197`); one line per finalised run (`finish()` only) | **Matches** |
| (a) `AiImportFailed` | `... && $.status = "failed"` | same line, `status: summary.outcome` in `ready_for_review` / `partially_completed` / `failed` | `failed` is the exact value | **Matches**. Uploads missing at submit (`repository.ts:649`) end `failed` without the worker. That is right: it is not an AI failure |
| (b) `AiSpendThresholdReached` | `{ $.message = "AiSpendThresholdCrossed" }`, value `$.threshold` | `imports/ai/spend.ts:146` `logger.warn('AiSpendThresholdCrossed', { threshold: 80 \| 100 })`, emitted once per threshold per month (conditional marker), only from the import worker | numeric value; `Maximum >= 80` | **Matches** |
| (f) `DoseChainStuck` | `{ $.message = "StuckSending" }` | see CR-2 | | **Wrong event** (CR-2) |
| (c), (d), (e), (g), (h) | AWS metrics (SES reputation, Lambda Errors / Throttles / IteratorAge, SQS visible) | n/a | dimensions come from the construct's function / queue | OK |

Wiring: `importWorkerLogGroup` is the worker's own log group, and the spend line is emitted only there. Committed config: 0 alarms, 0 metric filters (flags all false).

### 2.2 Restore-table limits: see CR-4

## 3. Judgement of the orchestrator's deliberate deviations

| Decision (orchestrator-notes.md) | Judgement |
|---|---|
| Bundle budgets in MiB; CL-25 exceptions (imports 1.3 MiB, account 1.25 MiB); non-API workers outside CL-25 | **Accepted.** MiB is the unit `check-bundles.mjs` measures in bytes, so it is unambiguous. The exceptions are documented with a v1.1 follow-up (lazy loading / `zod/mini`). api-reports is at 1.461 / 1.5 MiB, with little headroom; a pdfkit bump will trip the gate, which is intended |
| Aggregator counters at most once (marker then counter) | **Accepted for the MVP**, with the wording fix of CR-5 |
| `collectedFrom` written only on a clean batch | **Accepted.** `attribute_not_exists` plus re-read on conflict is correct; the in-container cache is safe because the value never changes once set |
| PDF `/MarkInfo` inline override (`document.ts:85`) | **Accepted.** It patches a private PDFKit object, but `pdfkit` is pinned exactly (`0.21.0`) and `document.test.ts:202` asserts `/MarkInfo << /Marked true` in the output, so a breaking upgrade fails the test. Keep the pin exact (no caret) |
| NBSP normalised in the Title metadata only (`document.ts:70`) | **Accepted.** The visible heading keeps French typography; the metadata title reads cleanly in readers and screen readers |
| `subset: 'PDF/UA' as never` cast (`document.ts:77`) | **Accepted.** `@types/pdfkit` 0.17.7 lags PDFKit 0.21, which supports the `PDF/UA` subset; the cast is local and commented. PDF/UA conformance itself is OA-14 |
| `http.ts` content-type change (`withStandardHeaders`) | **Accepted.** It is narrow: only a 200, with `isBase64Encoded: true` and a handler-set `application/pdf`; everything else is forced back to JSON. `nosniff` now covers every response (S-2 closed) |
| Month range 12 (contract) vs CL-15 13 | **Code accepted**; spec fix in CR-6 |
| Fail-open exceptions (export 500 via the DB condition, Cognito `resend-user` cap open) | **Accepted**, as in T039 S-3/S-4. The `rateLimit` per-scope `failOpen` (`rate-limit.ts:160-175`) is correct: the option overrides the middleware default, logs `RateLimitStoreUnavailable`, and `onError` adds `Retry-After: 5` to the 503 |
| Route throttle 0.25/s, burst 2 on the summary route | **Accepted for the MVP.** 0.25 × 15 s + 2 ≤ 10 concurrency, so the summary route cannot starve the account quota (S-1). Trade-off to note for v1.1: the stage throttle counts requests before the per-user limiter, so one authenticated client sending more than 0.25 requests a second makes the feature answer 429 for everyone. Revisit after OA-5 (raise the throttle together with the quota) |
| Contract 404 rather than 403 for staff without a role or MFA | **Accepted.** It matches 002/008/009 and FR-190, and does not reveal that the route exists |
| 415 for a body without `application/json` (T020) | **Accepted.** `assertJsonContentType` skips bodiless requests, accepts parameters (`; charset=utf-8`) and matches the header name in any case. No web caller sends a non-JSON body (uploads go to S3 presigned URLs; no `sendBeacon`). The web client's new `blob` option reads the PDF without a schema |

## 4. Other areas reviewed, no finding

- **Data loader** (`reports/data.ts`): ownership first (`loadOwnedPet`, 404), every read `ConsistentRead: true` (LSI2 allows it), no GSI, no `IMPORT#`, no `Scan`. The pager is capped at 10 pages and then gives 503. The antiparasitic and visit ranges use LSI2 `BETWEEN` with the model filtering again. This matches F-1 and T033.
- **Binary response**: base64 of the 4 MB cap is about 5.3 MB, under the 6 MB Lambda response limit (and the 10 MB HTTP API limit). Constant filename, `no-store`.
- **Renderer sanitising**: two passes (model, then `clean()`) strip control, bidi and zero-width characters. The owner block is rendered and never logged.
- **Aggregator**: `reportBatchItemFailures` with bisect, 5 retries and a 24 h max age. An unreadable record is skipped and logged, and a read failure of `collectedFrom` fails the whole batch (retry). Writes are reduced to one `ADD` per key with concurrency 10. Double counting on a retry is tolerated (D6).
- **Markers**: `verified` uses the `PROFILE` ConditionCheck transaction (no `COUNTERS` recreation in a purged partition), and every later marker requires `mVerifiedAt` (invariant 6).
- **Admin metrics**: the month window check and the ratio clamp are correct, and the read-only IAM split is in place.

## 5. Routing

| ID | Severity | Owner | Action | Blocks |
|---|---|---|---|---|
| CR-1 | Major | backend-developer | Effective render budget (post-render check plus deadline with yields) + blocking-renderer test | PR |
| CR-2 | Major | aws-infrastructure-engineer | Dose-chain filter on `DoseChainAdvanced` / `outcome = error` + pattern test | PR (and OA-8) |
| CR-3 | Minor | MAIN | Remove `.tmp-eslint-t011.txt`, ignore `.tmp-*` | PR |
| CR-4 | Minor | technical-writer | restore.md: capacity override, full "not restored" list, AWS citation | nothing (before the T043 drill) |
| CR-5 | Minor | se-architect; backend-developer (v1.1) | D6 / spec.md:324 wording; optional transactional marker + counter | nothing |
| CR-6 | Minor | se-architect | CL-15 "12 months before" | nothing (same PR recommended) |
| CR-7 | Nit | backend-developer | Forward-only `importMonth` marker | nothing |
| CR-8 | Nit | backend-developer | Single passport query | nothing |
| CR-9 | Nit | aws-infrastructure-engineer | Reuse the `StuckSending` EMF metric if a dedicated alarm is wanted | nothing |

## 6. Not covered by this review

- Rendered PDF/UA conformance (OA-14) and a render with the bundled fonts on dev (T058).
- Web bundle follow-up (entry chunk 695 KB vs the 450 KB target): documented in T021 as a follow-up; not re-reviewed.
- Full infra, web and e2e suites: wave gate and CI.

## Iteration 2

Date: 2027-01-01 · Fix commit `2837298` (`git show 2837298`, 11 files) · Tests: `services/api` `npx vitest run src/reports --testTimeout=30000`, **4 files, 89 tests passed**; `infra` `npx vitest run test/launch-alarms.test.ts`, **1 file, 20 tests passed**.

### Verdict: APPROVED

No blocker or major finding is left open. The remaining items are nits and do not block T057.

### Fix verification

| ID | Fix in `2837298` | Result |
|---|---|---|
| CR-1 | `renderSummaryPdf(model, { deadlineMs })` (`pdf/document.ts`): `checkDeadline()` before each section, `await setImmediate` between sections, a check after the sections and one before `flushPages`, and `RenderBudgetError`. The handler arms the budget from `renderStart` and re-checks `Date.now() - renderStart > budget` after the render. Both errors map to `ServiceUnavailableError` (503) and `SummaryFailed { code: 'RENDER_TIMEOUT' }`. Tests: a busy-loop renderer (the timer cannot fire, the post-render check gives 503) and the real renderer with a deadline already past (503) | **Fixed.** When the handler's timer wins the race, the renderer keeps running until its next `checkDeadline`, then rejects. `Promise.race` has subscribed to that promise, so the rejection is handled and does not surface as an unhandled rejection. No timer is left behind (`clearTimeout` in `finally`) |
| CR-2 | `doseChainStuck.pattern = '{ $.event = "DoseChainAdvanced" && $.outcome = "error" }'`, JSDoc cites `sender.ts:427`; `launch-alarms.test.ts` asserts the synthesised `FilterPattern` | **Fixed.** It matches the emitting line (`event`, `outcome` are top-level keys of the Powertools JSON) |
| CR-3 | `.tmp-eslint-t011.txt` deleted (`git ls-files` is empty); `.tmp-*` added to `.gitignore` | **Fixed** |
| CR-4 | `restore.md` §4.1 and §4.2: `--billing-mode-override PAY_PER_REQUEST` on both restore commands, with the reason (the provisioned RCU/WCU of the source are copied); a table of settings that are not restored (TTL, stream, deletion protection, tags, auto scaling, alarms, IAM, PITR) with re-apply commands; §7 deletes the table right after the §4.3 check | **Fixed**, matches the AWS docs. One inaccuracy remains, see CR-10 |
| CR-5 | spec.md:324, plan.md D6 and the rows at lines 309 and 320 now say "at most once, never double counted" | **Fixed** |
| CR-6 | CL-15: "from 12 months before the current month to the current month (13 months in all, as in the contract)" | **Fixed**, consistent with `contracts/openapi.yaml:101` and `admin/metrics.ts:44` |

### Residual case (accepted)

A single section that takes more than about 15 s on its own would still end on the Lambda timeout, because the deadline is checked only between sections and `doc.table()` runs synchronously. The model caps the rows per section, and a local render of a full summary took under 1 s. This review **accepts** it for the MVP, as the orchestrator does. T058 measures SC-011-002 (p95 over 20 or more renders) on dev. If a render over 5 s ever shows up there, add a check between table chunks (backend-developer, v1.1).

### Nits still open (not blocking)

| ID | Status | Note |
|---|---|---|
| CR-7 | Open | `markers.ts:173` still `#m <> :v`; forward-only `#m < :v` recommended (v1.1, backend-developer) |
| CR-8 | Open | `reports/data.ts:137-142` passport `Limit: 1` still goes through the pager (one extra empty read) (v1.1, backend-developer) |
| CR-9 | Moot | The `StuckSending` filter is gone. A dedicated alarm, if ever wanted, should use the existing EMF metric |
| CR-10 (new, nit) | Open | `restore.md` §4.1 table, "Auto scaling policies" row: it says a dev swap "must recreate its `application-autoscaling` targets and policies (`infra/lib/constructs/tables.ts`, the provisioned branch)". `tables.ts` creates **no** auto scaling: dev uses fixed capacities (data-model §13). Fix: "None exist (dev uses fixed provisioned capacity, prod is on-demand); a swap re-applies the capacities through CDK." Owner: technical-writer |
