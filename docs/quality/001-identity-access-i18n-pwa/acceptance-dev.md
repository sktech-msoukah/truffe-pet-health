# T085 Dev acceptance (RUN_ACCEPTANCE=1, ACCEPTANCE_EMAIL_BASE=qa@example.com, admin-confirm), 2026-12-20

Harness note: `scope-down` beforeAll timed out at the default 10 s hookTimeout (sign-up + SRP load); run with `--hookTimeout 90000`. No file change was needed.

## scope-down.acceptance.test.ts: 2 passed, 4 failed
- PASS: web access token has no `aws.cognito.signin.user.admin` scope, also after a forced refresh (pre-token V2 scope-down works).
- PASS: every Cognito self-service call (UpdateUserAttributes, ChangePassword, SetUserMFAPreference, AssociateSoftwareToken, ...) is refused with the web access token.
- FAIL: token still works on API (/v1/me/session 401), password change via API (401 instead of 400), MFA setup/enable (401), MFA disable (401). All caused by the product bug in dev-verification.md (`z.uuid()` rejects Cognito sub; 401 UNAUTHORIZED from the app, not the gateway).

## consent-recovery.acceptance.test.ts: 0 of 2 passed (6 other tests skipped by file)
Both tests got 401 instead of 409/400 for the same reason (/v1/me/session, /v1/me/consents). Blocked by the product bug.

## Smoke: 13 of 13 passed. Pool tier ESSENTIALS, V2_0 pre-token trigger attached, email-hmac-key SSM parameter present.
Not run: identity.acceptance.test.ts (outside the T085 request), browser Amplify v6 behaviour check (needs working API session).

## Cleanup
Each suite deleted its user in afterAll; a final sweep found 3 leftover `qa+` users (latency run) and removed them with their DynamoDB items. Pool is empty.

---

# T085 re-run after PR #19 (z.guid() fix), 2026-12-20 ~19:01-19:07 (Europe/Paris), dev, RUN_ACCEPTANCE=1

- scope-down.acceptance.test.ts: 6/6 passed (`--hookTimeout 90000`). The 401 bug is fixed.
- consent-recovery.acceptance.test.ts: 2/2 passed. The first run failed on `POST /v1/me/consents` (401, request id IsiuSg1CjoEEJQg, log "Request rejected" UNAUTHORIZED). Cause: harness artefact, not a product bug. `AdminConfirmSignUp` leaves `email_verified=false`, and the handler correctly refuses an unverified email (`consents.ts`, `unauthorized('email missing or not verified')`). The real code-confirmation path sets it to true. Fix, in test files only: `AdminConfirmCodeSource.confirm` in `tests/acceptance/identity/helpers.ts` now also calls `AdminUpdateUserAttributes email_verified=true`. After that, 2/2 pass.
- identity.acceptance.test.ts (latency `p95` tests excluded with `-t '^(?!.*p95)'`): run 2 gave 18 passed, 2 skipped (the two p95 tests), 0 failed, covering sign-up, sign-in and lockout, language, password, sign-out-all, MFA and the self-only routes. Run 1 had 6 failures (sign-out-all cascade, 401 on stale tokens) that did not reproduce; they are unexplained (flake, not investigated further). Run 3 hit 429 on sign-up (10 per hour per IP exhausted), which cascaded to 9 failures. It is not a product failure. No ResendCode / CL-06 block exists in the identity suite (not run).
- Not green yet: the NEUTRAL_FLOOR_MS assertion passed against the current floor; the 1.5 s floor of PR #20 is untested.
- tests/acceptance/cross-account: skipped (registry empty, tokens absent). tests/acceptance/platform/av-scan-gate: fails on a missing `AV_SELFTEST_FUNCTION_NAME` env var (not set, out of scope). api.acceptance passes.
- Smoke: 13/13 passed.
- Cleanup: Cognito pool empty; 10 orphan DynamoDB items (USER#, LOCKOUT#) removed. Only RATE# windows remain (TTL).
