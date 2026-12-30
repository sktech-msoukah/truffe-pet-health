# 009 dev verification (T048)

Date: 2026-12-30, 12:51 to 13:00 UTC. Target: AWS dev (eu-west-1), main 188d943 (appVersion in `config.json`). Prod untouched. RUN_BEDROCK never set, no SES. Env as in the 008 doc (`.tmp/env005.sh`: SMOKE_API_URL, SMOKE_WEB_URL, ACCEPTANCE_EMAIL_BASE=qa@example.com, admin-confirm code source; pool and client ids read from `<web>/config.json`).

**Verdict: PARTIAL.** 45 of 46 009 acceptance tests pass; the one failure is a test bug (fixed, not re-run: needs sign-ups beyond the cap of 2). us-018 and us-025 were NOT run (each needs a main user = a 3rd sign-up).

## Budget
- Cognito email cap flag `SYSTEM#EMAIL_CAP`: absent before.
- Sign-ups: 2 (main user and staff user, qa@example.com plus-addressed), deleted by the global teardown. Smoke and cross-account: 0.
- 2099-12-31 publications: 1 (`2026.2`). Baseline `2026.1` was created and published by this run (nothing was published before).

## Results
| Suite | Pass | Fail | Skip |
|---|---|---|---|
| `acceptance/rules` (us-051, us-055, us-068, us-069), one process | 45 | 1 | 0 |
| `tests/smoke` (7 files, incl. `rules.smoke.test.ts`) | 67 | 0 | 0 |
| `acceptance/cross-account` (no tokens, incl. the 009 registry entries) | 2 | 0 | 114 (need user A/B tokens) |
| 005 us-018, us-025 regressions | not run | | |

By file: us-051 18/19, the other three passed fully (46 tests in 4 files).

### Failure: TEST bug (fixed in the test, not re-run)
- `us-051` "Classification set by you [FR-063]: the explanation names the user as the source" expected `{ value: 'primary_single', source: 'user' }`, got `{ value: 'primary', source: 'user' }`.
- Evidence: the engine maps every owner primary class to the view value `primary` (`packages/rules-engine/src/rabies/chain.ts:113` for dose 1, same pattern for the others); the contract enum (`packages/shared/src/api/rules.ts:99`) allows both. The source `user` is correct, so FR-063 attribution holds.
- Fix: `tests/acceptance/rules/us-051.acceptance.test.ts` now expects `value: 'primary'` (type check of tests passes). Re-run needs 2 sign-ups (teardown deleted both users), over the cap: owner decision.
- Not run for the same reason: 005 us-018 and us-025 (each starts a main user). A 3rd run with 2 sign-ups would cover us-051 plus those two only if the main user is shared in one process, i.e. `acceptance/rules/us-051 acceptance/records/us-018* acceptance/records/us-025*` in one command (staff user only created by the rules helpers).

## SC-009-002 (rabies-status route, from the API access log `/truffe-pet-health/dev/api-access`, run window 12:51 to 12:55 UTC)
GET /v1/pets/{petId}/rabies-status 200: n=29, min 34, median 70, p95 303, max 1682 ms.
- Cold start / catalogue miss: 1 request, 1682 ms (12:52:18, first call). A second slower call (303 ms, 12:54:13) followed an 11 s gap.
- Warm (the other 27, excluding both): p95 107 ms, max 107.
- Budget: warm p95 <= 300 ms: met (107 ms). Including the miss p95 <= 1 s: met (303 ms; the single cold start of 1.68 s is above 1 s but is 1 request in 29, the p95 stays below). Other 4xx: 400 x1, 404 x2 (cross-account, 808 ms for one cold path).
Other routes (n, median, max ms): GET /v1/public/rules 11, 24, 80; GET /v1/admin/rules 18, 85, 720 (cold); versions/{v} 25, 122, 251; drafts POST 201 x3, 162, 467; runs POST 201 x3, 651, 743; publish 200 x2, 122, 164; verifications 200 x3, 170, 228; PUT draft 200 x7, 173, 238.

## SC-009-006 (no new standing cost, 0 Bedrock, 0 SES)
- Scheduler schedules in group `truffe-pet-health-dev-jobs`: 4 = the 3 from 007 plus exactly one new, `truffe-pet-health-dev-rules-staleness` (ENABLED; CD-1 default ON). Stack Api holds the 1 new `AWS::Scheduler::Schedule`.
- Resource counts equal the 008 baseline apart from that schedule: CloudWatch alarms 6 (Data) + 6 (Observability), 1 Budget, 1 Dashboard, EventBridge rules 6, state machines 2, no new alarm, metric filter, queue or table. 009 adds Lambda functions (`api-rules`, `rules-staleness-job`) and their log groups (pay per use).
- CloudWatch Logs Insights, 12:45 to 13:00 UTC on `api-rules`, `rules-staleness-job`, `api-records`: 0 lines matching bedrock, InvokeModel, SendEmail. Metrics `AWS/Bedrock Invocations` and `AWS/SES Send`: no datapoints (0).
- `ALLOW_CLOCK_OVERRIDE=true` on the dev staleness job (expected, dev only; prod must not set it, per the T024 note).

## Dev rules data state (`RULES#eu-internal` / `CATALOG`, catalogVersion 10)
- `2026.1` (sortKey 2026.0001): published 2026-12-30T12:52:05Z, effectiveFrom 2026-04-22, withFailures false, engineMajor 1.
- `2026.2` (sortKey 2026.0002): published 12:52:17Z, effectiveFrom **2099-12-31** (scheduled), withFailures true (justified, synthetic verification "DEV ACCEPTANCE (synthetic)"), engineMajor 1.
- No open draft. The versions are immutable and stay; they are dev data (the next run will not publish another 2099-12-31 version without the owner agreeing).
- `?date=2099-12-31` never read.

## Privacy and cleanup
Only qa@example.com-based addresses created (and deleted). The old pool user `qa+acceptf6c37fp22@example.com` and the owner account were not touched. Local logs in `.tmp/009-*.out`. Nothing left running.

## Product bugs
None found.
