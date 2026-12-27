# 007 dev verification (T042, fake extractor)

Date: 2026-12-27. Target: AWS dev (eu-west-1), main 49c7e05 (feature 007 deployed; the worktree tree has no diff in services, packages, tests with it). Extractor mode read before and after: `fake` (never changed, RUN_BEDROCK never set). Prod untouched.

**Verdict: NOT PASSED. 15 acceptance failures remain open in the 007 suites (see "Open failures"). Smoke 62/62. Measurements all clean (SC-007-008 met, 0 throttles, queue empty).** T042 stays unticked.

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
