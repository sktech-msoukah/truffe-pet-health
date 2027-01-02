# 010 dev verification (T044)

Date: 2027-01-01, 15:27 to 15:50 UTC. Target: AWS dev (eu-west-1, account 704031302855), main = PR #65 (appVersion `de52d6c5cd1a7b4c79d8534a06cdd486310500d4` in `config.json`; Lambdas modified 03:06 to 03:09 UTC). Prod untouched. RUN_BEDROCK never set, no SES, nothing deployed, no IAM change, no new alarm or metric. Env as in the 009 doc (`.tmp/env005.sh`: SMOKE_API_URL, SMOKE_WEB_URL, ACCEPTANCE_EMAIL_BASE=qa@example.com, admin-confirm). Read-only AWS calls only, apart from what the suites do.

**Verdict: PARTIAL.** 40 of 49 acceptance tests pass in the run; 6 fail (1 dashboard latency outlier, 1 test expectation, 4 in US-056 of which 1 is a product gap and 3 are unexplained or test-side, see "Failures"); 3 are skipped by design. Smoke: the 3 travel smoke tests pass; 2 011 smoke tests fail only because dev runs 010. SC-010-002 and SC-010-006 are met. SC-010-003 is NOT proven (see below).

## Budget
- Sign-ups: 2 (acceptance run 1 main user; measurement run main user), both deleted by the global teardown. Smoke and cross-account: 0. The pool holds the same 2 users as before (owner and the old `qa+accept...@example.com` user).
- Travel calls: check 20 (run 1) + 21 (measurement), write 16 + 7 writes. No rules publication.
- Temporary measurement test `tests/acceptance/travel/zz-measure010.acceptance.test.ts` was created for SC-010-002/003 and deleted afterwards (git status clean). The vitest reporter swallowed its console output, so timings below come from the API access log (server side, `/truffe-pet-health/dev/api-access`), not from the client.

## Results
| Suite | Pass | Fail | Skip |
|---|---|---|---|
| `acceptance/travel` (us-018-trips, us-052, us-053, us-054, us-056) + `acceptance/records/us-018` (005 re-run), one process, 6 files | 40 | 6 | 3 |
| `tests/smoke` (9 files) | 70 | 2 (011 routes, expected) | 0 |
| `smoke/travel.smoke.test.ts` alone | 3 | 0 | 0 |
| `acceptance/cross-account` (no tokens) | 2 | 0 | 122 (ENV-BLOCKED: needs user A and B tokens, no second dev user) |

Per file failures: records/us-018 1/10, travel/us-052 1/14, travel/us-056 4/7; us-018-trips, us-053, us-054 had no failure.

## Failures (exact)
1. `records/us-018` SC-005-003 `GET /v1/dashboard p95`: `expected 1080.9 to be less than or equal to 400` (15 calls: p50 about 223 ms, one outlier 1081 ms = the p95 of 15). Access log for the whole window: 31 dashboard calls, p50 94, p95 1054, max 1057 ms (two slow calls, likely cold). Not a 010 regression proven: flaky n=15 p95 equals the max. Dashboard now also reads trips. Re-run advised.
2. `travel/us-052` `[FR-160] Missing data: Max ...`: `expected [ 'add_identification' ] to deeply equal ArrayContaining['add_vaccination','import_passport']` (us-052.acceptance.test.ts:250). TEST bug: a plain dog "Max" has no identification, so the rabies evaluator answers `add_identification` only (`packages/rules-engine/src/rabies/evaluate.ts:104`); `add_vaccination`/`import_passport` come only after identification is known (line 126). The local-engine comparison would agree with the service.
3. `travel/us-056` `[FR-172] trip reminders ... default trip reminder`: `expected undefined to be 'TBNC35P0NBJ4WPBC7SB8BTWC7H'` at us-056.acceptance.test.ts:73 (`series.sourceTripId`). PRODUCT gap: the contract (`packages/shared/src/api/reminders.ts:359`, `ReminderSeriesView.sourceTripId`) declares it, but `toSeriesView` in `services/api/src/reminders/view.ts:95-140` never sets it (it copies `sourceRecordId` only). The calendar/occurrence view has the same omission (`services/api/src/reminders/calendar.ts:210-231`).
4. `travel/us-056` `[FR-171] [CL-21] Nothing without confirmation`: `expected 0 to be greater than or equal to 2` (`proposalIds.length`, line 101): the plan view returned no `deadlineProposals` for the Ireland trip 40 days ahead, although Rex's echinococcus item is `action_needed` with window deadlines. Not root-caused (candidates: the create answer built before the result is stored, or `deriveProposals` not receiving the item deadlines; compare `services/api/src/travel/reminders.ts:415-425`). Needs a backend look.
5. `travel/us-056` `One by one, then all`: `400 VALIDATION_FAILED issues body.proposalIds[0] invalid_format`. Consequence of 4 (empty proposal id sent).
6. `travel/us-056` `[FR-172] [CL-22] Trip in the calendar`: `expected '[{"id":"9A5Z4...` to contain 'TBNC35P0NBJ4WPBC7SB8BTWC7H'` (line 152). The test searches `calendar.items`, but trips are returned in the separate `trips[]` layer (`calendar.ts:288-306`, `shared/api/reminders.ts:645`); calendar items carry no trip id. Probable TEST bug (should read `body.trips`).

Skipped (3): by design in the suites (depth-only cases).

## Weakness of US-054 (SC-010-003 not proven)
The suite creates Rex with no identification and no rabies record, so the overall result stays `cannot_determine` before and after the vet echinococcus treatment. The test only asserts a notification when the local engine says the overall changes, so on this fixture it passes without ever waiting for one. I confirmed this in the measurement run (3 rounds: trip for Rex to IE, vet treatment 1 h ago, 100 s poll): no `trip_result_changed` notification appeared, as expected when nothing changes.
What was measured instead (trip-reevaluator logs, server side): the stream trigger fires and the re-evaluation is stored 2.5 to 3.9 s after the record POST (record POST 15:41:50, `TripReevaluated` 15:41:53.8; 15:43:57 then 15:43:58.7), `trigger: pet_change`, `outcome: stored`. First run: `outcome: conflict` once (15:30:26, the suite's own trip edit race). So the pipeline is well below 60 s; the in-app notification itself needs a fixture whose overall changes (identification plus a rabies vaccination for Rex, several writes and a third sign-up, over the cap). Not done; owner decision. Suggest fixing the fixture (Rex with an identification and a rabies record) so US-054 asserts the notification.

## SC-010-002 (API access log, server-side `responseLatency`)
`POST /v1/travel-checks` (measurement window 15:40:53 to 15:41:21, 21 requests, Rex to ES, nothing stored):
- First request (cold start plus catalogue miss): 2021 ms (integration 1976). In run 1 the first check was 2275 ms for the same reason.
- Warm (20): min 54, p50 109, p95 163, max 204 ms. Budget 400 ms p95: met.
- Including the miss (21): p95 204 ms (the 20th of 21), max 2021 ms. Budget 1 s p95: met (1 request in 21 above 1 s; a strict p95 needs the cold one to stay out of the top 5 percent). Caveat: the single miss is 2.0 s.
Trip view `GET /v1/travel-plans/{tripId}` (20 consecutive views): p50 137, p95 about 219, max 225 ms (warm). Met. Later cleanup reads: 455, 416, 212 ms (single idle-then-read calls, at most 455 ms).
Other travel routes, run 1 window (n, median, p95, max ms): POST /v1/travel-plans 201 x4 (156, 250, 657); PUT plan 200 x3 (191, 207, 365); DELETE plan 204 x4 (122, 131, 171); GET plans list x4 (25, 50, 84); GET results x3 (39, 50, 84); GET /v1/travel/coverage 73; calendar 129. 4xx: checks 400 x3 (max 881, cold), 404 x1.
Client-side timings were lost (reporter), network round trip not included.

## SC-010-006 (deployed resources, read-only)
- Event source mappings on the main table stream: exactly 1 (`7a9dc173-...`, function `truffe-pet-health-dev-trip-reevaluator`, Enabled, BatchSize 50, `ParallelizationFactor 1`, MaximumRetryAttempts 5, BisectBatchOnFunctionError true, ReportBatchItemFailures, OnFailure destination = the failure queue). 4 filters (Pet/PetIdentification/Passport; HealthRecord vaccination+antiparasitic; REMOVE without userIdentity; RulesCatalog MODIFY). No reserved concurrency set on the function.
- Queue `truffe-pet-health-dev-trip-reevaluation-failed`: 0 messages visible, 0 in flight, no event source mapping on it (only `av-scanner` on `av-scan` and the reevaluator exist in dev).
- CloudWatch alarms in dev: 12 (`account-errors`, `api-5xx-rate`, `av-*` x6, `identity-errors`, `notification-sweep`, `pets-failed`, `reset-signout-failed`); none is a trip alarm. Scheduler group `truffe-pet-health-dev-jobs`: 4 schedules (notification-sweep, account-jobs-daily, av-definitions-update, rules-staleness); none for trips.
- Bedrock / SES: Logs Insights over 15:25 to 15:50 UTC on `api-travel`, `trip-reevaluator`, `api-records`, `api-reminders`, `api-pets`: 0 lines matching bedrock, InvokeModel, SendEmail, ses. `AWS/SES Send`: no datapoints. Note: the account-level metric `AWS/Bedrock Invocations` (model `eu.amazon.nova-lite-v1:0`) shows 73 invocations between 15:31 and 15:42 UTC (2 to 9 per minute), but `import-worker`, `api-imports` and `doc-processor` of this stack logged nothing in that window, and no 010 suite calls Bedrock: these are the orchestrator's approved 011 CD-3 benchmark run (local harness, Nova Lite, 15:2x to 15:42 UTC, USD 0.0164, docs/quality/011-launch-readiness/benchmark-nova-lite.md), not this stack or this run.

## Stream shard count
Main table stream `.../truffe-pet-health-dev-main/stream/2026-12-16T10:56:13.754`: ENABLED, 7 shards described, 6 closed (ending sequence numbers present) and 1 open (`shardId-00000001798807296746-0de015f2`). One active shard, consistent with `ParallelizationFactor 1`.

## Bundle sizes
Lambda code (CodeSize, bytes): `api-travel` 626,123 (512 MB, 10 s); `trip-reevaluator` 538,477 (512 MB, 300 s, arm64, nodejs22.x); for comparison `api-records` 617,892, `api-reminders` 621,883, `api-rules` 579,034, `pet-purge-worker` 432,617.
Web (deployed, `index.html`): `assets/index-Bc69auS6.js` 898,382 B raw (275,634 B gzip), `index-Bhi-I8Wz.css` 49,791 (8,697 gzip). Lazy 010 chunks (raw / gzip): TripWizard 11,481 / 4,229; TripDetailPage 7,249 / 2,653; TripChecklist 6,451 / 2,382; TripsListPage 2,434 / 1,082; `travel` namespace 11,802 / 3,980 (`travel-0vLJyyG3`); `rules-travel` 2,880 / 980.

## Re-run list
1. us-052 Max test: fix expectation (or give Max an identification), then re-run that file (1 sign-up).
2. us-056: product fix for `sourceTripId` in `toSeriesView` (and calendar view), investigate empty `deadlineProposals`, fix the calendar assertion to read `trips[]`; re-run us-056 (1 sign-up).
3. us-054: give Rex identification plus a rabies vaccination so the overall changes and the notification (SC-010-003) is really asserted and timed (needs more writes; 1 sign-up).
4. records/us-018 dashboard p95: re-run to confirm the 1081 ms outlier (can share the process of the runs above).
5. Cross-account with 010 registry entries: needs a second dev user (ENV-BLOCKED).
A single process with us-052, us-054, us-056 and records/us-018 shares one main user (1 sign-up).

## Privacy and cleanup
Only `qa@example.com` plus-addressed users were created and deleted (both by teardown). No trip or record left (each suite's afterAll). Nothing running. Local logs: `.tmp/010-accept.out`, `.tmp/010-smoke.out`, `.tmp/010-measure.out`.

## Dev re-run 2027-01-02

Date: 2027-01-02, 11:03 to 11:08 UTC. Target: AWS dev (eu-west-1), main `86545cf` (011 deployed, Lambdas modified 10:02 UTC; the test fixes of df49060 are in the run). Prod untouched, no Bedrock (extractor parameter `/truffe-pet-health/dev/imports/extractor-mode` read before and after: `fake`, not written), no SES, no configuration change. Env as in the 011 run (RUN_ACCEPTANCE=1, ACCEPTANCE_EMAIL_BASE=qa@example.com, SMOKE_API_URL, SMOKE_WEB_URL). Logs: `.tmp/011-t058-b.out`, `.tmp/011-t058-b2.out`.

**Verdict: the 8 PENDING-DEV-RERUN scenarios pass; SC-010-003 is now proven on dev; one dashboard latency test (SC-005-003) still fails on a single outlier.**

Sign-ups: 0 (the main user of the 011 run was reused; the same vitest config without the teardown was used so the user survived between processes; its teardown deletes the user at the end of the whole T058 run).

| Suite | Pass | Fail | Skip |
|---|---|---|---|
| `acceptance/travel/us-052` | 14 | 0 | 0 |
| `acceptance/travel/us-054` | 9 | 0 | 0 |
| `acceptance/travel/us-056` | 7 | 0 | 0 |
| `acceptance/records/us-018` | 9 | 1 (SC-005-003 dashboard p95) | 0 |
| total, one process | 39 | 1 | 0 |

What changed since the 2027-01-01 run:
- us-052 "Missing data" passes (expectation fixed: a plain dog without identification answers `add_identification` only).
- us-054 passes 9 of 9 with the fixed fixture (Rex with identification and a rabies vaccination): the overall result changes, exactly one `trip_result_changed` notification is asserted, and the poll ends inside the 100 s budget (test bound 120 s). Server side: the last record POST at 11:05:00 to 11:05:01 UTC, `TripReevaluated` logged at 11:05:03.7 UTC, so the re-evaluation and notification happen about 3 s after the write (SC-010-003 asks for 60 s). The client-side latency line of the test (console.warn) is swallowed by the reporter.
- us-056 passes 7 of 7: `sourceTripId` present, deadline proposals present for the 40-day trip, confirm one by one and all at once, trip in `trips[]` of the calendar.

Failure (1): `records/us-018` SC-005-003 `GET /v1/dashboard p95`: `expected 1047.3 to be less than or equal to 400` (run 1, 11:04 UTC, 15 calls). Re-run of that test alone at 11:07 UTC: `expected 479 to be less than or equal to 400`. Evidence: run 1 had one call of 1047 ms; the `api-reminders` REPORT line for it shows Init Duration 710.7 ms and Duration 1029.5 ms (a cold instance started in the middle of the sequential calls, although the function had been called a second earlier). The other 14 samples are 125 to 324 ms. Re-run: one call of 479 ms (warm, no Init Duration), the other 14 are 91 to 166 ms (median about 125 ms). The p95 of 15 samples is the maximum, so any single outlier fails the test. API access log for 11:03 to 11:09 UTC, 45 dashboard calls: p50 154 ms, two calls above 1 s (1023 ms and 1833 ms, cold starts). Classification: cold start plus too small a sample (environment and test design), not a functional defect. Not fixed (the budget and the method belong to the 005 spec). Suggested: n >= 40 or a warm-only p95, as in the SC-011-002 measure.

Cross-account and smoke for this re-run are in `docs/quality/011-launch-readiness/dev-verification.md` (smoke 72 of 72 pass, including the 011 routes now; cross-account 2 pass, 122 skipped without user tokens, as before).

Updated: `docs/quality/010-travel-readiness/qa-report.md` (8 rows PENDING-DEV-RERUN to PASS, verdict PASSED, counts 34 PASS, 18 PASS-LOCAL).
