# 005 dev verification (T038)

Date: 2026-12-26 (07:37 to 08:10 UTC). Target: AWS dev (eu-west-1), main c2ae1f0 deployed (version in the sweep logs c2ae1f0), tests at branch ebbd146 plus 3 test-only fixes (not committed). Nothing under `*-prod-*` touched, nothing left running.

**Scope (owner decision): 005 only.** The 004 and 003 regression suites were NOT run (cost not approved). Cross-account: only the 005 entries were proven (see below).

**Verdict: 005 acceptance 76/76 effective except 1 PRODUCT BUG (US-022 dashboard `hasArchivedPets`), 1 rerun artifact, 4 tests not re-proven (rate limit).**

## Commands

Env: `RUN_ACCEPTANCE=1`, `SMOKE_API_URL`/`SMOKE_WEB_URL` from the `TruffePetHealth-Dev-Api` / `-Web` outputs, `AWS_PROFILE` SSO admin, `AWS_REGION=eu-west-1`, `ACCEPTANCE_EMAIL_BASE` = plus-address on a reserved test domain, `ACCEPTANCE_CODE_SOURCE=admin-confirm`.

- `npm run test:smoke -w tests`
- Acceptance 005: `vitest run` with a temporary config (records folder only, `--no-file-parallelism`, no teardown so the main user survives for the cross-account run).
- Cross-account: temporary globalSetup (seeds user A resources with the main user, signs in user B) plus `acceptance/cross-account` + us-019 + us-030. Temporary files deleted.

## Results per suite

| Suite | Result |
|---|---|
| Smoke (`npm run test:smoke -w tests`) | 59/59 passed (3 files, includes `records.smoke.test.ts`) |
| 005 acceptance, run 1 (10 files, 76 tests, 310 s) | 67 passed, 6 failed, 3 skipped (US-019 x3 and US-030 unauthorised edit, needed the user B token) |
| Re-run of us-024, us-027, reruns (after test fixes) | us-024 passed; us-027 pass except 1 rerun artifact (F5); reruns: US-032 passed, US-022 still fails (product bug P1) |
| Cross-account, 005 entries | all 005 entries passed (30 registry entries: 10 `api-records` routes, health-status, dose/appointment occurrence and series routes with `?kind=`), user A seeded with pet, vaccination record, medication course, planned appointment (6 ids, nothing skipped). User B got 404 everywhere |
| Cross-account, non-005 entries | 16 failed with 400, NOT RUN scope: they need `exportId`, `photoId`, `weightId`, `seriesId`, `occurrenceId` of 002/003/004 that were not seeded (out of scope). Registry validity test passed |
| US-019 (user B token) | passed (empty dashboard, reserved sections absent, 401 without token) |
| US-030 | rerun in the cross run for the B-token scenario only: 4 tests failed with 429 `RATE_LIMITED` (record create limit after the repeated creates). The unauthorised edit by another account is covered by the cross-account entries PATCH and DELETE record as user B = 404. The 3 other tests passed in run 1 |

## Per US (run 1 plus reruns)

US-018 passed (dashboard attention/upcoming/quick actions). US-019 passed. US-024 passed after F1. US-025, US-026 passed. US-027 passed after F2 to F4; F5 is a rerun artifact (passed in run 1). US-028, US-029 passed. US-030 passed in run 1 (except the B-token case, see above). Re-runs 003/004 by 005: US-032 passed after F1, US-022 FAILS (P1).

## Failures and classification

| # | Test | Class | Cause and action |
|---|---|---|---|
| P1 | reruns US-022: `hasArchivedPets` expected true after Mina set deceased | **PRODUCT BUG** | `services/api/src/reminders/dashboard.ts:35` (`ARCHIVED_PET_PREFIX = 'PET#archived#'`) and `:337` test GSI1SK against that prefix, but pets are stored as `PET#deceased#` / `PET#rehomed#` (see `services/api/src/pets/pets.ts:143-144`). `hasArchivedPets` is therefore always false, so the "See archived pets" link of US-019/CL-17 never shows when the owner has only archived pets. Not fixed (rule). Fix: test both prefixes (or both statuses). Likely a unit test uses the wrong prefix. Owner: backend-developer |
| F1 | us-024 booster and reruns US-032: item has no `recordId` | TEST (fixed) | `calendar.ts:180-181` emits `recordId` only for dose/appointment items; a user-managed reminder (booster) exposes `sourceRecordId` (004 field). Tests now read `sourceRecordId` |
| F2 | us-027 skip a dose: no `not_recorded` dose yesterday | TEST (fixed) | Earlier tests of the file record every past dose of course B. The test now creates its own course |
| F2b | us-027 skip: 400 `If-Match` required | TEST (fixed) | the skip call needs `If-Match` (version from GET occurrence). Passes |
| F3 | us-027 8-hourly dose count | TEST (fixed, T032 list) | "for 2 days" from 22:00 gives 4 doses (22:00, 06:00, 14:00, 22:00), not 6 |
| F4 | us-027 dose emails: channels `'{}'` | TEST (fixed) | the entry `channels` is a DynamoDB Set; `JSON.stringify` of a Set is `{}`. Test spreads the Set |
| F5 | us-027 "without a sender ... recorded as skipped once": entry stays `pending` on rerun | RERUN ARTIFACT | Passed in run 1. The rerun reused the same user and the same slot (`start+42` 06:20Z): the sender keeps one marker per user and slot (FR-102), so the entry of the new course is deferred (sweep log: `inapp 1, deferred 1`). Not a defect. Not re-run again (once-only rule) |
| F6 | us-030 x4 in the cross run | RATE LIMIT | 429 on record creates, caused by my re-run. Not re-proven |

No stop-status refusal, no dose notification titleKey/params, no booster lead or `nextDose.occurrenceId` failure.

## ENV-BLOCKED

- OQ-1 (SES off): dose email send (FR-072) is proven in capture mode (rendered mail, dosage verbatim) and in no-sender mode (run 1: skipped outcome, in-app kept). No real send. US-013-style inactivity warning not in 005.

## Route timings (SC-005-003, `.tmp/acceptance-005-timings.jsonl`, 537 samples including the reruns)

Budget p95 <= 400 ms (NFR-001). Measured from the client, includes network.

| Route | n | p50 | p95 | max |
|---|---|---|---|---|
| GET /v1/dashboard | 47 | about 100 ms | **168 ms** | 268 ms |
| GET /v1/pets/{petId}/records (timeline) | 30 | 62 ms | **115 ms** | 123 ms |
| GET health-status | 9 | 105 ms | 259 ms | 259 ms |
| GET record / GET doses | 170 / 24 | 74 / 90 ms | 148 / 181 ms | 283 / 391 ms |
| POST records | 184 | 99 ms | 218 ms | 1909 ms (cold start) |

SC-005-003: met for dashboard and timeline.

## Step Functions (dev)

- `pet-purge`: 0 executions started in this run (latest 2026-12-25 11:16), 0 running.
- `account-purge`: 0 executions started (latest 2026-12-25 12:02). The suites delete users with `cleanupUser` (Cognito AdminDeleteUser plus item deletion), not the account deletion flow, and no pet was deleted.

## Sign-ups used: 2 (limit 2)

Main user and cross-account user B (the first B setup attempt failed on a bad valence for the cat; B was reused by an admin password reset, no third sign-up). No 429/503 on sign-up. Cleanup: both users deleted by the teardown, pool back to 1 user (the owner's account). Fixed pets Rex, Max, Mina, Furet were deleted with the users' items. Temporary configs, setup file and state files removed.

## Test files changed (test-only, not committed)

- `tests/acceptance/records/us-024.acceptance.test.ts` (F1)
- `tests/acceptance/records/reruns.acceptance.test.ts` (F1)
- `tests/acceptance/records/us-027.acceptance.test.ts` (F2, F2b, F3, F4)

## Next steps

1. backend-developer: fix P1 (`dashboard.ts:35,337`) and its unit test, redeploy, re-run reruns US-022.
2. Re-run us-030 on a fresh rate-limit window (B-token scenario) and the non-005 cross-account entries with seeded 002/003/004 ids if the owner approves.

## Re-check after PR #46 (archived pets fix)

Date: 2026-12-26 · main `477b10a` deployed to dev (Deploy run 51919071738, success).

- `acceptance/records/reruns.acceptance.test.ts`: **4/4 passed**, including the US-022 re-run (Mina marked deceased → dashboard `hasArchivedPets` true, "See archived pets" offered; Mina reactivated afterwards).
- Sign-ups: 1 (main user, deleted by the teardown; pool back to 1 user).
- Step Functions: 0 executions started (latest pet-purge 2026-12-25 11:16, account-purge 2026-12-25 12:02).
- P1 is closed. US-018 "Archived pets hidden", US-019 "Only archived pets" (the `hasArchivedPets` part) and the US-022 re-run are PASS on dev.
