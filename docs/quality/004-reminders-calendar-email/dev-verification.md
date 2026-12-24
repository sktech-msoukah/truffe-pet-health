# 004 dev verification (T043), 2026-12-24 and 2026-12-25

Target: AWS dev (eu-west-1), deploy run 51678019895, version da8bbd3. API https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com, web https://d2u0zjodu9vryo.cloudfront.net. Users: plus-addressed `qa@example.com`, admin-confirm.
Verdict: **BLOCKED by 3 product bugs** (two preference/pet-status listeners never registered in the deployed bundles, and `ses-events` throws on every matching bounce or complaint). SES stayed off (OQ-1). The regression suites could not run (environment, see section 3).

## 1. Results per suite

| Suite | Command | Result |
|---|---|---|
| Smoke | `npm run test:smoke -w tests` | 54/54 passed (2 files, includes the 3 notification smoke steps) |
| Reminders acceptance, run 1 | `acceptance/reminders --no-file-parallelism` (353 s) | 74 tests: 58 passed, 16 failed, 0 skipped |
| Reminders, run 2 (after test-only fixes) | us-033, us-034, us-035, us-037, reruns (236 s) | 45 tests: 40 passed, 5 failed (us-038 and us-039 not re-run: the product bugs below still apply) |
| Reminders, isolated re-run | us-034 + us-035 on a fresh user | 18 tests: 16 passed, 2 failed |
| Cross-account | full registry, real foreign resources of user A (pet, weight, photo slot, export, series, occurrence) | 31/31 passed: registry valid, 2 export routes (002), 16 id-bearing 003 routes, 12 foreign-id 004 routes, all 404 for user B. The 6 self-only 004 routes are in `selfOnlyRoutes`, not requests. |
| Regression pets | `acceptance/pets` | ENV-BLOCKED: 16 passed, 27 skipped, setup sign-up answered 503 |
| Regression account | `acceptance/account` | ENV-BLOCKED: 21 skipped, sign-up 503 |
| Regression identity | `acceptance/identity` | ENV-BLOCKED: 4 passed, 16 failed, 8 skipped, sign-up 503/429 |

Run 1 note: no scenario was skipped. The suite drives `ses-events` by a synthetic invoke and the sweep by test mode with `capture`, so no real SES call was made (SES stays off, OQ-1).

## 2. Failures

| # | Failure | Class | Cause | Fix | Owner |
|---|---|---|---|---|---|
| 1 | US-038 x3 (digest planned, digest sent, same Monday), reruns US-022 deceased (series not cancelled) | **PRODUCT BUG** | `services/api/package.json:7` has `"sideEffects": false`. The two listeners are registered only by bare side-effect imports (`services/api/src/account/handler.ts:7` imports `../reminders/listeners/preferences.ts`, `services/api/src/pets/handler.ts:13` imports `../reminders/listeners/pet-status.ts`). esbuild drops them. Evidence: the source maps of the deployed `api-account` (541 sources) and `api-pets` contain neither file; setting `weeklyDigest=true` on dev wrote no `NE#DIGEST#` entry; `TOO_LATE` is absent from the `api-account` bundle. Effect: no digest entry, no replan on timeZone or sendTime change, reminders are not cancelled when a pet becomes deceased or rehomed (FR-054, FR-098, FR-099, FR-104). Unit tests pass because they import the files. | Remove `sideEffects: false`, or list both files in `sideEffects`, or replace the bare imports by an exported `register...()` call made from the handler. Add a bundle test that asserts the listeners are registered (synth bundle contains `materialise.ts`). | backend-developer / aws-infrastructure-engineer |
| 2 | US-039 hard bounce, complaint (and the banner test as a consequence) | **PRODUCT BUG** | `services/api/src/notifications/ses-events.ts:130` `handler(event, now: Date = new Date())`: Lambda passes its context object as the second argument, so `now.toISOString()` (line 156) throws `TypeError` whenever an address matches a profile. The invoke fails with `SES_EVENT_PROCESSING_FAILED` (ses-events.ts:168). With SES on, every real bounce or complaint would fail the same way and the suppression would never be set (FR-105). Unit tests pass a Date. | `export const handler = (event: unknown) => process(event, new Date())`, keep the 2-argument function for tests. Add a test calling the handler with a context-like object. | backend-developer |
| 3 | US-039 "banner cleared after email change" | consequence of 2 | The suppression was never set. | none | n/a |
| 4 | US-033 month-end (Calendar answered 400) | TEST (fixed) | The window 2027-01-01 to 2027-04-30 is 120 days, the calendar caps at 92 (CL-14). | Read the four months one by one. | test-writer |
| 5 | US-033 leap day yearly (2029 to 2032 return `[]`) | TEST (fixed) | Occurrences are projected only within 24 months of today (OQ-12, `HORIZON_MONTHS`), so 2029+ cannot be read on dev. The spec text of CL-03 is not contradicted: the later dates are covered by the `expandSeries` unit tests. | The test now asserts only years inside the horizon. | test-writer |
| 6 | US-037 month end after done: L000 missing | TEST (fixed) | The test created the reminder with `leadDays: [1]`, so only L001 exists; the scenario speaks of a due-day email as well. | `leadDays: [1, 0]`. | test-writer |
| 7 | reruns US-008 Dublin 07:30: `localTime` undefined | TEST (fixed) | `localTime` is stored only for a timed lead 0 (data-model 2.4); the slot assertion already proves 07:30. | Assert `localDate` and keep the `slot` assertion. | test-writer |
| 8 | US-038 "digest disabled": preferences update 429 | FLAKY / consequence | The preferences rate limit hit after the repeated `setNotify` calls of the failing digest tests. | Re-check after fix 1. | n/a |
| 9 | US-034 snooze wake-up (GSI2 never lists the S001 entry in the slot), US-035 follow-ups disabled (no rendered mail), US-035 overdue follow-ups (run 1 only, passed on a fresh user), US-037 "no sender configured" (entry stays `pending`) | UNRESOLVED, suspected TEST isolation | The same actions pass on a fresh user in a diagnostic run (snooze 3d plans `S001` at today+3 09:00, `sweepTest` renders F001 and L000, entries become `sent` with `email: skipped:TEST_CAPTURE`). They fail on the shared main user, where earlier tests of the same file already swept the same user and slot: the sender writes one `SENT#<slot>#email` marker per user and slot (FR-102), so a later entry in an already swept slot gets no new rendered mail. Not proven. | Give every sweeping test its own due day (distinct slot), then re-run. If it still fails, treat as a product bug in the planning of S001 / sender deferral (the sweep log showed groups with `entries: 0, deferred: N`). | test-writer, then backend-developer |
| 10 | Regression suites (pets, account, identity) | ENV-BLOCKED | Sign-up answers 503 (then 429): the Cognito default-email cap flag (`SYSTEM#EMAIL_CAP`, until 09:00 UTC) and the per-IP sign-up limit were exhausted by this run (roughly a dozen sign-ups in two hours). Not a regression finding. | Re-run after 09:00 UTC on 2026-12-25. The 003 run 3 result (pets 42/42) is the last known state. | qa-acceptance-tester |

Side observation (not a test failure): `GET /v1/me/session` answered 500 twice for a user whose profile status was no longer `active` (`services/api/src/identity/session.ts:39` sets `status: undefined`, so the response schema check fails with `status:invalid_value`). Seen during the account-deletion rerun window. A non-active profile should answer 401 or 403, not 500. Owner: backend-developer.

## 3. Read-only AWS checks

- Schedule `truffe-pet-health-dev-notification-sweep` (group `-jobs`): `ENABLED`, `rate(5 minutes)`, input `{"mode":"run"}`, `MaximumRetryAttempts` 0.
- Sweep logs: scheduled runs every 5 minutes, all `status: success`, `SweepRun` with `senderErrors: 0`, `halted: false`; no ERROR/WARN lines. The probe (`{"mode":"probe"}`) answered `lastSlot` current, `lagSeconds` 300. The only log events before 22:39 UTC do not exist (first run after the deploy).
- DLQ `notifications-failed`: depth 0 (visible and not visible). `pets-failed` depth 0.
- Alarms (12 `truffe-pet-health-dev-*`): all OK, including `notification-sweep`, `api-5xx-rate`, `pets-failed`.
- Rate limit not failing open: 0 "Rate limit check failed" lines for api-reminders, api-pets, api-account and api-identity (last 2 h).
- `ses-events` logs show `SesEventRecipientFailed` (`TypeError`) for the two US-039 invokes: bug 2.
- `materialisedSeqs` on real DynamoDB, RSER item `PET#<petId> / RSER#<seriesId>` (GetItem, strongly consistent), weekly series created, then reschedule, skip and done:
  - after create: attribute absent;
  - reschedule of a projected occurrence (ADD): `{"NS": ["2"]}`;
  - skip of another projected one (ADD): `{"NS": ["2","3"]}`, size 2;
  - done on the current occurrence (`currentSeq` moves to 2, DELETE of 2): `{"NS": ["3"]}`, version 2;
  - done again (`currentSeq` 4, DELETE of 3): attribute removed entirely (an empty set cannot be stored).
  The set semantics match the unit-test assumptions: type `NS`, ADD is idempotent per element, DELETE removes the passed seqs, an empty set removes the attribute, `size(#ms)` follows the element count.

## 4. Cleanup

- All QA users deleted by the suite teardown and `cleanupSuite` (pool check: 1 user, the owner's account, untouched). The two temporary diagnostic test files (`tests/acceptance/cross-account/zz-tmp-*.test.ts`) and the run state file were removed. No background job left.
- Remaining on dev: no known leftover item; the account purge removes the QA partitions. Pets, reminders and notification items of the diagnostic users were deleted with their pets (pet purge) or accounts.

## 5. Test files changed (test-only, typecheck clean, not committed)

- `tests/acceptance/reminders/us-033.acceptance.test.ts` (month windows of 92 days, 24-month horizon for the leap-day case, import of `addDays`).
- `tests/acceptance/reminders/us-037.acceptance.test.ts` (`leadDays: [1, 0]` in the month-end case).
- `tests/acceptance/reminders/reruns.acceptance.test.ts` (Dublin case asserts `localDate` instead of `localTime`).

## 6. Next steps

1. backend-developer: fix bugs 1 and 2 (and the session 500), add the bundle and handler tests, redeploy.
2. test-writer: separate the due days of the sweeping tests (item 9).
3. qa-acceptance-tester: re-run reminders (US-034/035/037/038/039, reruns), the regression suites after 09:00 UTC, and the cross-account run (already 31/31).
