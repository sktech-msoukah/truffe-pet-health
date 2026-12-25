# 004 dev verification (T043)

## Run 2 (after PR #43), 2026-12-25

Target: AWS dev (eu-west-1), deploy run 51690531405 (PR #43, commit 4910987; Lambdas modified 2026-12-25 00:11 UTC). Same API and web URLs as run 1, users plus-addressed `qa@example.com`, admin-confirm. SES stayed off (OQ-1). Nothing was installed, nothing under `*-prod-*` was touched.

**Verdict: PASSED, no product bug left.** The 3 run 1 product bugs are fixed on dev (listeners registered, `ses-events` handler, session 401 on a non-active profile). Run 2 produced 12 failing tests: 11 were TEST problems (F1 to F3, in 4 files, fixed in `tests/` and re-run green), 1 is ENV-BLOCKED by design (SES off). Remaining open item for the owner: the US-013 inactivity warning cannot be proven on dev until a sender exists (OQ-1).

### Per-suite results

| # | Suite | Command | Result |
|---|---|---|---|
| 1 | Smoke | `npm run test:smoke -w tests` | 54/54 passed |
| 2 | Reminders acceptance, full | `acceptance/reminders --no-file-parallelism` (333 s) | 74 tests: 72 passed, 2 failed (TEST, see F1 and F2). After the test fixes, us-034 + us-037 re-run: 25/25 passed. Effective: 74/74 |
| 3 | Cross-account, real foreign resources | stock suite (registry valid) + temporary harness with 2 users and the real resources of user A (pet, weight, photo slot, export, series, occurrence; harness deleted) | registry valid; 30/30 routes answered 404 to user B (2 export, 16 id-bearing 003, 12 foreign-id 004) |
| 4a | Regression pets | `acceptance/pets` | 42 passed, 1 skipped (HEIC fixture `it.skipIf(!hasHeic)`), 0 failed |
| 4b | Regression account | `acceptance/account` | 20 passed, 1 failed (E1, ENV-BLOCKED: SES off) |
| 4c | Regression identity | `identity.acceptance` | first run 14 passed, 6 failed (F3, TEST); after the fix 20/20 |
| 4d | Regression identity | `scope-down` + `consent-recovery` | first run 5 passed, 3 failed (F3, TEST); `scope-down` after the fix 6/6, `consent-recovery` 2/2 |
| 4e | Regression platform | `acceptance/platform` (api, av-scan-gate with `AV_SELFTEST_FUNCTION_NAME=truffe-pet-health-dev-av-selftest`) | api 10/10, av-scan-gate 1/1 |
| 4f | Regression admin | `acceptance/admin` | skipped by design (needs `ACCEPTANCE_STAFF_BOOTSTRAP=1`, no staff account on dev) |

### Failures

| # | Failure | Class | Cause | Fix | Owner |
|---|---|---|---|---|---|
| F1 | US-034 snooze wake-up (GSI2 never lists the entry) | **TEST** (fixed) | Not a product bug. The notification was created by the first sweep; the entry is then `sent` and leaves GSI2, so the second sweep (idempotence check) waited 10 s for an entry that no longer exists. The run 1 theory (shared user, slot already swept) was wrong: this failed on an isolated user too. A diagnostic dump showed the S001 entry present in `SLOT#2026-12-28T08:00#n` right after the snooze. | `sweepTest(..., { waitGsi: false })` for the second pass, and an explicit `expect(snooze.status).toBe(200)`. Re-run green. | test-writer |
| F2 | US-037 grouping and content ("no address or phone in it") | **TEST** (fixed, was latent flake) | The phone-like regex `\+?\d[\d .-]{8,}\d` matched the random ULID plus sequence of the calendar links (`...X448.000001`). Depends on the random ULID digits, so intermittent. | URLs are stripped before the regex check. Re-run green. | test-writer |
| F3 | identity.acceptance (6 password and MFA tests) and scope-down (3) | **TEST** (fixed) | The two files sign up through the API and call `/v1/me/password` and `/v1/me/mfa/*` without acknowledging the pending documents. The session guard answers 409 `TERMS_ACCEPTANCE_REQUIRED` (`acceptance_pending`), which is the intended behaviour. The other suites already call `acknowledgePending`. | `acknowledgePending(rt, token)` after the first sign-in in both files. Re-run green (20/20 and 6/6). | test-writer |
| E1 | account: "US-013 warn phase with asOf = now + 37 months writes the warning on the profile" | **ENV-BLOCKED** | `account-jobs` logged `SecurityEmailSkipped template=inactivityWarning reason=NO_SENDER` and the phase answered `retry: 2`. By design (`services/api/src/account/jobs.ts:265-266`) a skipped send is not a delivered notice, so `inactivityWarnedAt` is not written. SES is off (OQ-1). Not a regression of 004. | Prove it when a verified sender exists, or run it with a sender configured. No code change. | owner (OQ-1), then qa-acceptance-tester |

No product bug, no flaky test left. Side effect to know: the `identity-errors` alarm went to ALARM at about 12:01 UTC and back to OK later, caused by the deliberate negative test "direct Cognito SignUp is rejected" (pre-signup trigger throws `Sign-up not allowed`, `pre-signup.ts:27`). Not a defect.

### Product bugs

None open. Run 1 bugs, status on dev:

- Bug 1 (listeners tree-shaken): fixed. `api-account` bundle contains `reminders.preferences-listener`, `NE#DIGEST` and `TOO_LATE`, and the source map lists `reminders/listeners/preferences.ts`. `api-pets` bundle contains `reminders.pet-status-listener` and `NE#DIGEST`, and the map lists `reminders/listeners/pet-status.ts`. The US-038 digest tests, US-022 deceased and US-035 replan scenarios pass.
- Bug 2 (`ses-events` second argument): fixed. US-039 hard bounce, complaint and banner pass; no `SesEventRecipientFailed` after the deploy.
- Session 500 on a non-active profile: now 401; the deletion tests (account suite) pass.

### Read-only AWS checks (window 09:00 to 13:30 UTC)

- Bundles: see above (GetFunction code zip, CodeSha256 `j5qbuIrO...` for api-account and `8PGwcInaK...` for api-pets).
- Sweep: scheduled `rate(5 minutes)` runs, all `SweepRun` with `senderErrors: 0`, `halted: false`, no ERROR or WARN line; test-mode invocations from the suites ran with `capture` (no SES call).
- DLQs: `notifications-failed`, `pets-failed`, `export-failed`, `av-scan-dlq`, `av-scan`: all 0.
- Alarms: 12 `truffe-pet-health-dev-*` alarms, all OK at the end (see the `identity-errors` note above).
- "Rate limit check failed": 0 lines in api-reminders, api-pets, api-account, api-identity.
- Step Functions executions started since 09:00 UTC: `truffe-pet-health-dev-pet-purge` 73 (all SUCCEEDED), `truffe-pet-health-dev-account-purge` 2 (all SUCCEEDED), 0 running. Estimated about 1,800 state transitions (about USD 0.05), within the approved USD 0.10. Every suite ran once, except us-034 and us-037 (re-run after the test fix), scope-down and identity (re-run after the test fix).

### Cognito sign-up pacing

The per-IP limit is a fixed hour-aligned window (`rate-limit.ts:62`, `windowStart = floor(now / windowSec) * windowSec`), so it resets at the top of the UTC hour. Run 2 hit the limit once (429 at 09:18 UTC, the window was spent by the first reminders run and two diagnostics) and waited for 10:00, 11:00 and 13:00 UTC. No retry loop.

### Cleanup

- Pool check after the run: 1 user (the owner's account, untouched). All QA users were deleted by the suite teardowns and `cleanupSuite`. No pet-purge or account-purge left running.
- Temporary harness files (`zz-tmp-diag`, `zz-tmp-real`), the isolated-user state file and the run logs in `.tmp/` were removed. No background job left.
- Nothing committed.

### Test files changed (test-only, typecheck and eslint clean, not committed)

- `tests/acceptance/reminders/us-034.acceptance.test.ts` (F1)
- `tests/acceptance/reminders/us-037.acceptance.test.ts` (F2)
- `tests/acceptance/identity/identity.acceptance.test.ts` (F3)
- `tests/acceptance/identity/scope-down.acceptance.test.ts` (F3)

### Next steps

1. Owner: decide OQ-1 (a verified SES sender on dev) to close E1, or accept E1 as covered by the unit tests.
2. Commit the 4 test fixes (a small PR), then the 004 verify-and-mark of T043.
3. Optional: add the cross-account real-resources harness as a permanent file (it needs 2 sign-ups), so the check does not depend on a temporary script.

---

## Run 1 (history), 2026-12-24 and 2026-12-25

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
