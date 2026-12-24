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
