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

## 4. Re-run after PR #29 (main 4e16f2e, deploy run 51297190497)
- Smoke: 35/35 passed.
- Acceptance (account + deletion, no CLI timeout flags, hookTimeout 180000 now in the config): 20/21 passed. The [FR-022] 429 and the [US-008] single version bump now pass. The only non-pass is [US-013] warn phase: ENVIRONMENT-BLOCKED by OQ-1 (no sender, SSM from-email absent), not a product failure.
- Admin suite (T054): skipped again (needs ACCEPTANCE_STAFF_BOOTSTRAP=1 and a first admin).
- Cleanup: 0 users left in the pool.
- Alarm truffe-pet-health-dev-api-5xx-rate: OK (datapoint 0.0, no new 500s).

## 5. Admin acceptance (T054), main 4e16f2e, ACCEPTANCE_STAFF_BOOTSTRAP=1
- First run as written: 4 pass, 7 fail. Root cause was not the product logic but two server-side caches that the suite did not allow for (classification: TEST timing, with a product note):
  1. Session guard caches the PROFILE 30 s per Lambda container (session-guard.ts). A fresh user who accepts the terms on one Lambda gets 409 TERMS_ACCEPTANCE_REQUIRED on another for up to 30 s (/v1/me/mfa/setup on api-identity).
  2. Staff guard caches the live Cognito check 60 s per sub, negative results included (staff-guard.ts). The first test ("staff without MFA gets 404") seeds a negative entry, so after enabling MFA, or adding the admin group, admin routes return 404 for up to 60 s. This is the documented design (grants "at the next token refresh", removals within 60 s).
  3. Test bug: after the disable/enable test the target's tokens were revoked, so the next test got 401 on /v1/me/mfa/setup.
- Test fixes (tests/acceptance/admin/admin.acceptance.test.ts, uncommitted): wait 35 s after the acknowledgements, 65 s after MFA enable and after the admin group grant, and re-sign-in the target after enable.
- Final run: 11/11 passed. Staff and target users cleaned up (pool holds no QA users). The owner's admin account was not used or changed.
- Product note for backend/architect: the grant-side delay (up to 60 s for MFA enable or a new role, 30 s after accepting terms across Lambdas) is by design but user-visible; consider invalidating on acceptance or not caching negative staff results.

## 6. Final re-run after PR #31 (main 2d2ac82, deploy run 51340762058)
Smoke 35/35; admin acceptance (T054) 11/11 with no waits; test users cleaned (only the owner account remains, untouched).
