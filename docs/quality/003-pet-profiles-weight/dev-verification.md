# 003 dev verification (T043), 2026-12-24

Target: AWS dev (eu-west-1, deploy run 51506122722, version 1392455). API https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com, web https://d2u0zjodu9vryo.cloudfront.net.
Documents bucket: truffe-pet-health-dev-documents-704031302855 (ACCEPTANCE_DOCUMENTS_BUCKET). Verdict: **BLOCKED by a product bug (pet create returns 500)**. The acceptance run stopped after one pass because every later scenario depends on creating a pet.

## 1. Smoke (npm run test:smoke -w tests)
35/35 passed.

## 2. Pets acceptance (RUN_ACCEPTANCE=1, ACCEPTANCE_EMAIL_BASE=qa@example.com, admin-confirm)
Command: `npx vitest run --config vitest.acceptance.config.ts acceptance/pets --no-file-parallelism`
Result: 43 tests, 1 passed, 15 failed, 27 skipped (the skips are the suites after the first failing beforeAll/bootstrap, not intentional skips; the HEIC case is SKIPPED as expected: gps.heic cannot be generated on Windows, covered in CI).
Only 15 of 17 US-020 tests ran; US-021, US-022 and US-023 failed in their setup (pet creation 500 / upload slot 404 on the missing pet).
Not verified on dev: US-021 (photo pipeline, GPS stripping, EICAR, 413), US-022 (status, passport, deletion and purge), US-023 (weights), NFR-001 latency, NFR-034 idempotency, limit of 20 pets.
A re-run after the fix is required. Pet purge not exercised (no pet was ever created).

## 3. Cross-account (ACCEPTANCE_USER_A/B tokens)
19/19 passed (registry valid, 2 export routes from 002, 16 id-bearing 003 routes, all answer 404 for user B).
CAVEAT: because pet creation fails, user A had no pet, weight or photo; the 003 routes were hit with well-formed but non-existent ids (exportId was real). This proves no 500/403 leak on those paths for user B, but NOT the ownership check against a real foreign pet. Re-run after the fix.

## 4. AWS resources (read-only)
- Step Functions truffe-pet-health-dev-pet-purge: no executions yet.
- SQS pets-failed depth 0; alarm pets-failed OK.
- Alarm truffe-pet-health-dev-api-5xx-rate: ALARM (caused by the 500s above).
- Lambdas api-pets and doc-processor: Active / Successful.

## 5. Cleanup
All QA test users (plus-addressed qa@example.com) deleted from the dev pool (4 deleted, including 2 left by an aborted setup attempt); the pool holds 1 user, the owner's account, untouched. Temporary files removed. Orphan DynamoDB profile items of the 2 aborted-setup users may remain (harmless, no purge run).

## 6. Failures

| Failure | Class | Cause / fix | Owner |
|---|---|---|---|
| POST /v1/pets and all pet-owner routes answer 500 (13 US-020 tests, all US-021..023 setups) | PRODUCT BUG | services/api/src/platform/owner-context.ts:34 `ProjectionExpression: 'timeZone, homeCountry'`: DynamoDB rejects reserved word `timeZone` (ValidationException). Fix: `ProjectionExpression: '#tz, homeCountry'` with `ExpressionAttributeNames: { '#tz': 'timeZone' }`; add a unit test asserting no reserved word (mocks hid it). | backend-developer |
| Rate limit silently disabled on api-pets ("Rate limit check failed, request allowed", GetParameterError, scope pet-create-sub) | PRODUCT BUG (infra/IAM, NFR-011) | api-pets role only has ssm:GetParameter on api/cursor-hmac-key; the rate-limit subject hash also needs api/email-hmac-key. Fix: add it to the statement at infra/lib/stacks/api-stack.ts:814-819 (and iam/ boundary if needed). Fails open, so not visible in results. | aws-infrastructure-engineer |
| US-020 "missing name and species" expected paths ['name','species'] got [['body','name'],['body','species']] | TEST (+ contract drift) | The platform sends issue paths as arrays with the request part first; contract example shows plain strings. Test fixed (below). Spec/contract example should be aligned. | test-writer / se-architect |
| US-021 413 test: 404 instead of 413 and similar upload-slot 404s | consequence of the 500 | no pet existed | n/a |
| api-5xx-rate alarm in ALARM | consequence of the 500 | clears after the fix | n/a |
| HEIC upload case | SKIPPED (expected) | gps.heic not generable on Windows; covered in CI | n/a |

## 7. Test files changed (test-only)
- tests/acceptance/pets/helpers.ts: ErrBody issue path accepts string or string[]; new `issuePath()` helper.
- tests/acceptance/pets/us-020.acceptance.test.ts and us-023.acceptance.test.ts: use `issuePath`.
(tests typecheck clean; not committed.)

## Run 2 (main 21e9f2e, deploy 51535950291), 2026-12-24
Verdict: the two earlier bugs are fixed (pet create works, rate limit works), but the photo pipeline is down (doc-processor crashes at init) and one validation code differs from the contract. Not accepted yet.

- Smoke: 35/35 passed.
- Pets acceptance (full run, 813 s): 43 tests, 30 passed, 12 failed, 1 skipped (HEIC, gps.heic not generable on Windows, covered in CI).
- After the test-only fixes below, the path-format failures were re-run by name: cat category, passport in the future, Belgium category and wrong confirmation pass again; the weight case still fails on the product issue below. A full re-run is still needed after the product fixes.
- Cross-account: NOT re-run with real ids. Setup got 429 on sign-up (ENVIRONMENT: Cognito sign-up rate limit of 10 per hour per IP, exhausted by the runs above; retried once, same). Run 1 result (19/19 with non-existent ids) stands as weak evidence only.

### Failures

| Failure | Class | Cause / fix |
|---|---|---|
| US-020 JPEG with GPS, PDF renamed .jpg, EICAR as image/jpeg, photo of archived pet: all time out (upload never leaves pending) | PRODUCT BUG | doc-processor Lambda fails at init: `ReferenceError: __dirname is not defined in ES module scope` from libheif-js/libheif-wasm/libheif-bundle.js, imported by heic-decode via services/api/src/doc-processor/image.ts:2. The ESM bundle banner in infra/lib/constructs/app-function.ts:73 defines `require` only. Fix: add `__dirname`/`__filename` (fileURLToPath(import.meta.url)) to the banner for this function, or lazy-import heic-decode, or bundle libheif without the Node loader. 16 init errors seen in the log; every upload fails. Also puts messages on pets-failed (see below). Owner: backend-developer / aws-infrastructure-engineer. |
| US-022 delete permanently: photo never ready (180 s) | PRODUCT BUG (same cause) | same doc-processor crash; the purge itself is fine (pet-purge executions SUCCEEDED, from the cleanup deletions). The "no item, no photo within 15 min" check could not run as written. |
| US-022 reactivate Mina: 409 instead of 200 | consequence | the slot was never freed because the delete test aborted. |
| US-023 weight validation: kg 23.45 returns issue code `custom`, contract and test expect `one_decimal_max` | PRODUCT BUG (minor, contract) | packages/shared/src/api/pets.ts:398 `.refine(hasAtMostOneDecimal, { error: ONE_DECIMAL_MAX_ISSUE })` makes zod emit code `custom` with that string as the message; the code on the wire is `custom`. Map to the constant as the code (superRefine with `code: 'custom'` and a mapped wire code, or map in validate middleware). `date_in_future` is correct. Owner: backend-developer. |
| US-020 cat category, US-021 passport in future / cat category / Belgium, US-022 wrong confirmation, US-023 0 kg: expected `{path:'x'}`, got `{path:['body','x']}` | TEST | the wire format of issue paths is an array with the request part first. Fixed in the tests with `normIssues`. |
| Cross-account re-run | ENVIRONMENT | sign-up 429 (10 per hour per IP). Re-run after the window resets. |

### AWS (read-only)
- pet-purge state machine: latest 5 executions SUCCEEDED (the cleanup deletions of this run).
- api-pets: 0 "Rate limit check failed" entries since the deploy. The IAM fix works.
- pets-failed queue: depth 5, alarm truffe-pet-health-dev-pets-failed in ALARM (threshold crossed 07:28 UTC). Those are the failed doc-processor/ScanCompleted messages of the photo pipeline; expect them to be redriven or purged after the fix (not purged by me).
- api-5xx-rate: back to OK (last datapoints 0.0; the 14 5xx of 07:54 UTC were from run 1).
- api-pets and doc-processor Lambdas: Active; doc-processor invocations fail at init (above).

### Test files changed (test-only, typecheck clean, not committed)
tests/acceptance/pets/helpers.ts (new `normIssues`), us-020, us-021, us-022, us-023 acceptance tests (use `normIssues` for issue assertions).

### Cleanup
All QA users deleted; the pool holds 1 user, the owner's account, untouched. Temporary setup test and files removed. No background processes left.

## Run 3 (main d169459, deploy 51543316622), 2026-12-24
- Smoke: 35/35 passed.
- Cross-account (run first, 2 users, real pet, weight, photo upload slot and export of user A): 19/19 passed (registry, 2 export routes, 16 id-bearing 003 routes all 404 for user B). User A's pet was then deleted through the API.
- Pets acceptance (all 4 suites, 170 s, 4 users): 42 passed, 0 failed, 1 skipped (HEIC: gps.heic not generable on Windows, covered in CI). Includes: JPEG with GPS stripped and staging object gone, PDF renamed .jpg rejected, EICAR rejected and deleted, archived-pet photo discarded, delete permanently then purge with photo (no item, no object within the bound), weights validation with `one_decimal_max`, pet limit, idempotent create, latency budgets.
- Sign-up budget: 6 users in this run (limit 10 per hour per IP), no 429.

### Failures
None.

### AWS (read-only)
- doc-processor: no init or runtime errors since the deploy (last `__dirname` error was at 07:51 UTC, before it).
- api-pets: 0 "Rate limit check failed".
- pets-failed: depth 0, alarm OK.
- api-5xx-rate: OK.
- pet-purge: latest 8 executions SUCCEEDED.

### Test files changed in run 3
None.

### Cleanup
QA users deleted; the pool holds 1 user, the owner's account, untouched. Temporary setup test and files removed. No background processes left.

### T043 verdict
PASS on dev (smoke 35/35, pets 42/42 with the HEIC case skipped as covered by CI, cross-account 19/19 with real ids). Open: HEIC fixture only in CI. (The contract examples already use array issue paths since PR #38.)
