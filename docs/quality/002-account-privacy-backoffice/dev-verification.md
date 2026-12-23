# 002 dev verification (T061, T053), 2026-12-23

Target: AWS dev (eu-west-1, deploy run 51286552702, version e55b21f). API https://q45q0d0j7l.execute-api.eu-west-1.amazonaws.com, web https://d2u0zjodu9vryo.cloudfront.net.

## 1. Smoke (npm run test:smoke -w tests)
35/35 passed.

## 2. Account acceptance (RUN_ACCEPTANCE=1, ACCEPTANCE_EMAIL_BASE=qa@example.com, admin-confirm)
Command: `npx vitest run --config vitest.acceptance.config.ts acceptance/account --hookTimeout=180000 --testTimeout=180000 --no-file-parallelism`
(The default 10 s hookTimeout of the config is too short for the sign-up + SRP bootstrap: first attempt failed with HookTimeoutError in beforeAll. Test-config issue: add hookTimeout to tests/vitest.acceptance.config.ts.)

Result: deletion.acceptance 8/8 passed; account.acceptance 10/13 passed, 3 failed. Cleanup OK: 0 users left in the pool.
The admin suite (T054) was NOT run (needs ACCEPTANCE_STAFF_BOOTSTRAP=1 and a first admin).

| Failure | Cause | Owner |
|---|---|---|
| [FR-022] second export within 24 h returns 500, expected 429 | PRODUCT BUG. services/api/src/account/exports.ts:174: `error.Item` of ConditionalCheckFailedException is in DynamoDB wire format (`{lastRequestedAt:{S:...}}`), not unmarshalled, so `Date.parse(object)` is NaN and `toISOString()` throws RangeError "Invalid time value". Unit tests mock a plain Item, which hid it. Fix: read `old.lastRequestedAt.S` (or unmarshall), add a test with the real shape. | backend-developer |
| [US-008] preferences round trip: saved.version is current+1 expected, got +2 | PRODUCT (minor) or test too strict. A language change bumps PROFILE.version twice: the preferences UpdateCommand (ADD #v 1) and then setLanguage -> updateProfile (ADD #v 1, identity/profile.ts:235). Clients get the right ETag from the response, but the spec says +1. Either setLanguage should not bump in this path, or the test should accept version > current. | backend-developer (decide with spec) |
| [US-013] warn phase writes inactivityWarnedAt: timeout | ENVIRONMENT. account-jobs ran (scheduled 0, retry 1, skipped 2): mailer returns 'skipped' because SSM /truffe-pet-health/dev/messaging/from-email does not exist (no sender, OQ-1), so jobs.ts deliberately does not advance (retry). Not verifiable in dev until a sender is configured. | owner (sender) |

## 3. AWS resources (read-only)
- Step Functions truffe-pet-health-dev-account-purge: ACTIVE, STANDARD; latest execution SUCCEEDED (from the deletion suite).
- EventBridge Scheduler truffe-pet-health-dev-account-jobs-daily: present (ENABLED per list).
- Lambdas export-worker, purge-worker, account-jobs, api-account: Active / Successful. account-jobs has ALLOW_CLOCK_OVERRIDE=true (dev only).
- export-worker async on-failure destination = SQS truffe-pet-health-dev-export-failed; queue depth 0.
- Alarms: account-errors OK, identity-errors OK, reset-signout-failed OK, all av-* OK. truffe-pet-health-dev-api-5xx-rate is in ALARM (datapoint 2.27% at 08:45 UTC, threshold 1): caused by the single 500 from the export bug above on a near-idle API. It should return to OK with traffic or after the fix; not a separate fault.
