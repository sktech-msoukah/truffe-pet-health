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
