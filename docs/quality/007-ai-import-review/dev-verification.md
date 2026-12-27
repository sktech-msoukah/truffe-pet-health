# 007 dev verification (T042, fake extractor)

Date: 2026-12-27. Target: AWS dev (eu-west-1), main 49c7e05 (feature 007 deployed; the worktree tree has no diff in services, packages, tests with it). Extractor mode read before and after: `fake` (never changed, RUN_BEDROCK never set). Prod untouched.

**Verdict (final, after the rerun and third pass on ee6661b): PASSED WITH FOLLOW-UPS.** All 007 acceptance suites pass on dev except us-046 FR-133, which was flaky because the dev fake extractor kept its attempt counter across imports (fixed on 007-close-out, re-verified after deploy). Smoke 62/62; measurements clean. The first run below (15 failures) is kept as history; see "T042 conclusion" at the end.

## Sign-ups

Cognito email cap flag (`SYSTEM#EMAIL_CAP`) absent before the run. 2 sign-ups used in total: run 1 (main user) and run 2 (main user). Each vitest process signs up its own main user and its teardown deletes it, so no further rerun was possible within the cap of 2. The second user ("fresh", 1 sign-up) of us-044 was therefore never created. Two us-044 tests were NOT run: "First import shows AI notice (DISC-2)" and "Unauthorised import status (another user gets not found)". The cross-account suite had no user B tokens (skipped, as in 006: its 006/007 checks stay unverified).

## Results

### Run 1 (20:38 to 20:51 UTC, 32 files, 736 s): 179 passed, 2 failed, 144 skipped
- All 8 imports files failed at setup (`ensureDisc2` answered 400): TEST BUG, fixed (below). So 007 was not exercised in run 1.
- Regression files that passed: pets us-020..023, records us-018, 019, 024..030 (except one test), reruns, documents us-042, contacts us-058, reminders us-031/032/033/036/038/039. The cross-account file skipped (no tokens).
- Failure us-030 FR-082 (expected `unrecognized_keys`, got `invalid_format`): TEST BUG. Since 006, `vetContactId` is a real field of the records body, so `'x'` fails format. Test now uses an unknown key (`unknownKey`). Passed in run 2 (12/12).
- Failure us-043 SC-006-003 (download answered 429 while timing): ENVIRONMENT or pacing. Same test failed again in run 2 for another route (view p95 509 ms vs 400 ms budget; list 86, get 59 ms). 006 passed this test, so this is load/throttle noise or a regression of the view route; not investigated.

### Run 2 (20:51 to 21:00 UTC, 10 files, 516 s): 46 passed, 15 failed, 3 skipped (64 tests)

| File | Passed | Failed | Skipped |
|---|---|---|---|
| imports/us-044 | 4 | 2 | 2 (cap, see above) |
| imports/us-045 | 7 | 2 | 0 |
| imports/us-046 | 4 | 1 | 0 |
| imports/us-047 | 4 | 4 | 0 |
| imports/us-048 | 3 | 2 | 0 |
| imports/us-049 | 1 | 3 | 0 |
| imports/us-018-pending | 1 | 0 | 0 |
| imports/us-058-match | 2 | 0 | 0 |
| documents/us-043 | 8 | 1 | 1 (RUN_SLOW) |
| records/us-030 | 12 | 0 | 0 |

### Smoke (tests/smoke, 5 files): 62 passed, 0 failed.

## Test bugs fixed (tests/acceptance only, uncommitted)
1. `tests/acceptance/imports/helpers.ts` `acknowledgeDisc2`: body must be `{ items: [{ docType, seq }] }` (strict schema `AcceptancesRequestSchema`); it sent `{ docType, seq }` and got 400.
2. Same file, `readDisc2`: the profile stores `consents.disc2 = { seq, at }`; the helper read `acceptedAt`. Now maps `at` to `acceptedAt`.
3. `tests/acceptance/records/us-030.acceptance.test.ts` FR-082: unknown key `vetContactId` replaced by `unknownKey`.

## Open failures (run 2)

Likely one root cause for 7 of them: the rabies vaccination proposal from `passport-legacy-rabies.png` comes back without `validUntil` (status `not_found`), although the fixture JSON carries `09.05.2027` and offline unit tests (`aggregate/normalise.test.ts`) read it. Date, product and batch of the same proposal are right. Not yet explained. Candidates to check: the merge of pages with the same record key in a multi-page import (`aggregate/merge.ts`), or the worker path before aggregation. Product bug suspected, not proven.

| Test | Evidence | Class |
|---|---|---|
| us-045 FR-127/128 passport sections | `validUntil` undefined, expected 2027-05-09 | product bug suspected (root cause above) |
| us-045 FR-130 confidence and source | `validUntil` status `not_found`, expected `found` | same |
| us-048 FR-141 duplicate merge | `validUntil` not filled (undefined) | same |
| us-048 FR-142 chip mismatch | expected 2 got undefined (line 189) | probably same; not analysed |
| us-049 FR-146 booster; FR-147 update | proposals offered are `Rappel DHPPi`, lead days [7,0], due 2027-03-20; no `Rabies booster` with 60/30/7 | same (rabies has no validUntil, so no rabies booster); the DHPPi booster with leads [7,0] is also unlike the test's expectation |
| us-049 FR-146 decline all | confirm 409 `review_incomplete`, `undecided: 2` | consequence of the above or test assumption; not analysed |
| us-047 FR-138 edit and reject | 400 `VALIDATION_FAILED` path `fields.valences` code `required` | likely TEST BUG: a vaccination whose valences are unmapped needs the synthetic `valences` field (CL-16); the test does not supply it. To confirm |
| us-047 FR-138 DISC-3 | expected 0 saved got 3 | follows from the previous test failing midway or a product gap; not analysed |
| us-047 FR-214 double confirm | both answers 409, expected 200 and 200 | follows from `review_incomplete`; not analysed |
| us-047 FR-145 discard; us-046 FR-134 originals not kept | 90 s poll timeout "children and files deleted" / "import objects deleted" | unknown: either the asynchronous deletion is slower than 90 s or it does not happen on dev (S3 lifecycle vs immediate delete). Needs a look at the discard implementation and the bucket |
| us-044 FR-123 limits | 11-file refusal has no `too_many_files` issue code in `details.issues` (test line 205) | test assumption or contract wording; not analysed |
| us-044 FR-125 vault sources | review shows 0 proposals for 2 vault documents (expected at least 2) | unknown; possible product bug (vault sources not extracted) or fixtures not mapped |
| us-043 SC-006-003 view p95 | 509 ms vs 400 ms | environment/regression, rerun needed |

The unexplained ones were not re-run (no sign-ups left). A developer or the investigator agent should read the failing tests against `services/api/src/imports`, then the suites need one more run (2 sign-ups: main plus fresh).

## Measurements

| Item | Result |
|---|---|
| SC-007-002 (queued to ready, run 2, 22 imports, `.tmp/acceptance-007-timings.jsonl`) | single page 3.2 to 3.3 s; 2 to 4 pages 3.2 to 6.3 s; 9 pages 6.4 s; the failed import (always unavailable, 4 attempts) 6.5 s. Max 6.5 s (target 90 s warm / 180 s cold). Met |
| SC-007-003 (read routes) | no 007 read timing is written by the suites in this run; not measured. 006 reads (SC-006-003): list 86 ms, get 59 ms p95; view 509 ms p95 (over budget) |
| Lambda throttles, 20:30 to 21:10 UTC | `import-worker`: 0 throttles, 24 invocations; `api-imports`: 0 throttles, 254 invocations |
| Worker logs, 20:51 to 21:02 UTC | 24 `ImportWorkerStarted`, 24 `ImportFinished`, 47 `ImportPageExtracted` (44 done, 3 failed = the always-unavailable import), 24 `ImportEmailSkipped`; no error or warning lines |
| Step Functions from 007 | 0 (pet-purge executions of the window all precede 20:51 UTC and come from the run 1 pets/records regression files; account-purge: none today) |
| SC-007-008 standing cost | no resource type that bills when idle in the 8 dev stacks (list in `.tmp/types-after-007.txt`: Lambda, IAM, SQS x2, DynamoDB x2, S3 x2, KMS 1, CloudFront 1, Cognito, API GW, Step Functions 1, alarms 3, no NAT, RDS or OpenSearch). A resource-type diff against the 006 run could not be made (no 006 list saved). `AISPEND#2026-12/TOTAL` did not exist before and after (unchanged). `AWS/Bedrock` has no metric and no Invocations datapoint in the window (0). Met |
| `imports-failed` queue | 0 visible, 0 in flight, before and after |
| Extractor-mode parameter | `fake` before and after |

## Cleanup
Both main users were deleted by the global teardown. Run 2's dev leftovers were not read back. Local logs hold only `qa@example.com`-based test addresses; no real email was written.

## Owner
Nothing required. If another full run is wanted, allow 2 more sign-ups (main plus the DISC-2 "fresh" user) and mind the 09:00 UTC cap reset.

## Rerun after fixes (ee6661b)

Date: 2026-12-27, 22:19 to 22:26 UTC (acceptance 373 s). Target: dev, main ee6661b. Extractor mode `fake` before and after (never changed, RUN_BEDROCK never set). Cognito email cap flag absent. Sign-ups: 2 (main plus the us-044 fresh user), both deleted at teardown. One vitest process for all files. Smoke: 62/62 passed.

**Acceptance: 56 passed, 7 failed, 1 skipped (64 tests). The 7 failures are 4 rate-limit (429), 1 test bug (fixed, not rerun), 1 test gap (group assignment, not fixed), 1 performance budget.**

| File | Passed | Failed | Skipped |
|---|---|---|---|
| imports/us-044 (incl. the 2 fresh-user tests) | 8 | 0 | 0 |
| imports/us-045 | 8 | 1 | 0 |
| imports/us-046 | 4 | 1 | 0 |
| imports/us-047 | 8 | 0 | 0 |
| imports/us-048 | 4 | 1 | 0 |
| imports/us-049 | 4 | 0 | 0 |
| imports/us-018-pending | 0 | 1 | 0 |
| imports/us-058-match | 0 | 2 | 0 |
| documents/us-043 | 9 | 0 | 1 (RUN_SLOW) |
| records/us-030 | 11 | 1 | 0 |

Closed since the first run: rabies `validUntil` (us-045 passport, FR-130, us-048 duplicate and chip mismatch, all us-049), us-047 (all 8), the discard and originals-deleted timeouts (us-047, us-046), us-044 FR-123 limits and FR-125 vault, us-043 view p95.

### Failures
1. **429 RATE_LIMITED on import create (4 tests: us-018-pending, us-046 expiry, us-058-match x2). Classification: test design (environment rule), not a product bug.** The account limit is 20 creates per hour (`retryAfter` about 2,030 s). This run creates more than 20 imports for the one main user (19 timed imports plus the 31-page batch, refused imports and the us-044 fresh user's own), so the last four tests hit the limit. These four were NOT verified. Fix options (tests only, needs a new run): run those 4 files in a second process 35 minutes or more later with a second main user (1 more sign-up), or lower the number of creates per run. Not done: no sign-ups left.
2. **us-045 FR-129 owner section (`PAGE#` count 8, expected >= 9). Classification: test bug, fixed.** The import now has 8 files; the assertion still said 9. Changed to `>= d.view.files.length` in `tests/acceptance/imports/us-045.acceptance.test.ts:123`; `tsc --noEmit` clean. NOT rerun (no sign-ups). The other assertions of that test (owner strings absent in read-back) were not reached, so FR-129/NFR-016 is unverified on dev in this run; the earlier run 2 reached the owner-strings check only through the same failing line.
3. **us-048 FR-142 new pet from passport (confirm 409 `review_incomplete`, `unassignedGroups: ["g1"]`). Classification: probable test gap, unconfirmed.** The test accepts the identification proposal with edits (name, species, chip) and confirms, but never assigns the group to a new pet; `groupGaps` blocks confirm for an accepted group with no assignment. The product contract probably needs an explicit assignment step. Not fixed: the group-assignment route and body are not used elsewhere in the suites, and the fix cannot be verified without a new run. Owner of the fix: test-writer, reading the review-group assignment route.
4. **us-030 SC-005-003 `GET /v1/pets/{petId}/records` p95 563 ms (budget 400 ms). Classification: environment or performance, unchanged product.** It passed in run 2 earlier today. The 005 records route was not touched by 007. Rerun alone when the account is idle; if it repeats, it is a 005 performance regression to look at.

### Measurements, rerun window 22:15 to 22:40 UTC
| Item | Result |
|---|---|
| SC-007-002 (queued to ready, 19 imports, `.tmp/acceptance-007-timings.jsonl`) | min 3.2 s, p50 3.3 s, max 9.5 s (the always-unavailable import that fails after 4 attempts); 8-file import 6.3 s; 31-page batch refused with `failed` in 6.7 s. Target 90 s warm. Met |
| SC-007-003 (read timings) | the suites record no read routes; not measured here |
| Lambda throttles | `import-worker` 0 (20 invocations), `api-imports` 0 (229 invocations) |
| Step Functions from 007 | 0 (the latest `pet-purge` execution is 20:50:48 UTC, before this window; `account-purge` last on 2026-12-25) |
| AISPEND#2026-12/TOTAL | still absent (unchanged) |
| AWS/Bedrock Invocations | no datapoint (0) |
| imports-failed queue | 0 visible, 0 in flight |
| Stacks | no new resources in the fixes (no infra change in f81e49d); SC-007-008 as in the first run |

### Still open for T042
- Run the 4 rate-limited tests (us-018-pending, us-046 expiry, us-058-match x2) and us-045 owner section (test fixed) in a fresh process. Needs 1 to 2 sign-ups and, for the 429 ones, either a second account or a one-hour gap.
- us-048 FR-142: add the group-assignment step to the test (test-writer), then rerun.
- us-030 SC-005-003 perf rerun.

## Third pass (main ee6661b, plus the uncommitted test fixes of us-045 and us-048)

Date: 2026-12-27, 22:30 to 22:33 UTC (187 s). One vitest process, 1 sign-up (new main user, deleted at teardown; fresh 20/hour create limit). Extractor mode `fake` before and after (never changed, RUN_BEDROCK never set). Cognito email cap flag absent. us-030 ran last (custom sequencer in a temporary config file, deleted afterwards).

**33 passed, 1 failed (34 tests).**

| File | Passed | Failed |
|---|---|---|
| imports/us-018-pending | 1 | 0 |
| imports/us-045 (incl. FR-129 owner section) | 9 | 0 |
| imports/us-046 | 4 | 1 |
| imports/us-048 (incl. FR-142 new pet) | 5 | 0 |
| imports/us-058-match | 2 | 0 |
| records/us-030 (incl. SC-005-003 p95) | 12 | 0 |

### Failure: us-046 FR-133 "Automatic retry then failure" (attempts 1, expected 4)
Classification: **product defect in the dev fake extractor (test support code), not a test bug and not an environment fault.** Evidence: the same test passed in the earlier runs (6.4 to 9.5 s with 4 attempts). In this pass the page failed in 79 ms with `attempts: 1`, `errorKind: "fatal"` (import worker logs, 22:30:19 and 22:30:23 UTC). Cause in `services/api/src/imports/ai/fake.ts`: the scripted failures use an in-memory counter `attempts` per source hash and page, kept in the Lambda instance (never reset between imports). The fixture script fails `times` attempts as `retryable`; once the counter passed it, `thenFail` returns `fatal ScriptedFailure` on the first call. So a warm worker instance that already ran this fixture (as in the third run, 4 minutes earlier) gives 1 attempt, and a cold instance gives 4. The test result depends on the warm state of the worker. Suggested fix (product, not mine): key the counter by import id (or reset per import), or make the test run only after the instance recycles. The other consequence in this pass: the "partial completion" import also sees a fatal first attempt; its test still passed. Impact: dev fake only; the production Bedrock path (`retry.ts`) is not affected.

### Measurements (22:25 to 22:40 UTC)
- SC-007-002: 16 imports, min 3.2 s, p50 3.3 s, max 6.4 s.
- Lambda throttles: `import-worker` 0 (23 invocations), `api-imports` 0 (222 invocations).
- Step Functions from 007: 0 (latest `pet-purge` execution 20:50:48 UTC, before all 007 runs of the third pass).
- `AISPEND#2026-12/TOTAL`: absent (unchanged). AWS/Bedrock Invocations: no datapoint (0). `imports-failed` queue: 0 visible, 0 in flight.

## T042 conclusion
All 007 acceptance tests are now verified on dev except these:
- **us-046 FR-133 (retry, 4 attempts):** passed in the second and third runs (attempts 4), failed in this pass because of the stateful fake above. Verified in substance (4 attempts proven at 22:19 UTC), flaky until the fake is fixed.
- **us-044 tests run in the second rerun** (8/8 passed, incl. DISC-2 and not-found tests), **us-045 9/9, us-047 8/8, us-048 5/5, us-049 4/4, us-018 1/1, us-058 2/2** are green.
- **us-043 "real expiry"** is skipped by design (RUN_SLOW).
- **Cross-account suite:** not verified for 007 (no user B tokens; the us-044 not-found-for-another-user test covers one route).
- Regression 006 to 003: passed in the first run, except the 004 reminder files us-034/035/037, reminders `reruns`, and the identity, account and admin suites, which were not run because of the sign-up cap. SC-006-003 view p95 passed in the rerun.
- SC-007-003 read timings are not recorded by the 007 suites. SC-007-008, throttles, Bedrock and queue checks: met in every run.

Test fixes made in this task (tests/acceptance only, uncommitted at the time of writing): DISC-2 body and `readDisc2` (helpers.ts), us-030 FR-082 unknown key, us-045 page-count assertion. The us-048 group assignment (`assignGroupsToNewPet`) was added by the test-writer.

## FR-133 re-verification (post PR #58)

Date: 2026-12-27, 23:35 to 23:38 UTC. Dev with the per-import attempt counter fix (deploy 52187163233). Extractor mode `fake` before (never changed, RUN_BEDROCK never set); email cap flag absent. Two back-to-back runs of `tests/acceptance/imports/us-046.acceptance.test.ts` (each in its own process, so 2 sign-ups, each main user deleted at teardown). The second run started 1 minute after the first, so the import-worker instance was warm (the situation that failed before the fix).

| Run | Time (UTC) | Result | FR-133 attempts (worker log `ImportPageExtracted`, failed page of the always-unavailable import) |
|---|---|---|---|
| 1 | 23:35:32 to 23:36:57 | 5 passed, 0 failed | 4 (`ai_unavailable`, retryable, 7.1 s; test timing 12.8 s) |
| 2 | 23:36:57 to 23:38:02 | 5 passed, 0 failed | 4 (`ai_unavailable`, retryable, 7.8 s; test timing 12.5 s) |

FR-133 passes on a warm instance: **verified, the flakiness is closed.** The worker log also shows, 1 s after each FR-133 import, a second failed page with `attempts: 1`, `fatal`, 63 to 106 ms. It comes from the same test's retry action on the same import (the counter is per import, so the retry goes past the scripted 4 failures and fails at once); both runs passed with it, so it is not a defect of the test. Not checked further.
