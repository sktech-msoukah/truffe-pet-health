# ASVS 4.0.3 Level 2 checklist: 002 account, privacy, back office (T055)

Date: 2026-12-22 · Requirements: NFR-009, NFR-013, NFR-014, FR-194 (also FR-018, FR-020/021, FR-023/024, FR-190, FR-215) · Executor: aws-iam-security-engineer · Scope: the code on branch `002-account-privacy-backoffice` (waves 1-4) and the dev/prod synth. 001 items not touched by 002 keep the verdicts of `docs/quality/001-identity-access-i18n-pwa/asvs-l2.md`.

## Summary

**PASS with residuals.** No High or Medium finding. Two Low findings (F-1 lockout clear after a correct password, F-2 export key prefix check) and two accepted residuals (R-1 no sign-in audit entry for a deleting account, R-2 404 also on a Cognito outage). IAM: see `iam-reconciliation.md` (PASS, no policy change).

## V2 Authentication (re-authentication for sensitive actions)

| ASVS | Requirement | Verdict | Evidence |
|---|---|---|---|
| 2.2.1 | Anti-automation (lockout, rate limits) | Pass, F-1 Low | Wrong password on `POST /v1/me/deletion` and `/v1/me/email-change(/verify)` goes through `AdminInitiateAuth` on the server client, so the pre-auth lockout counts it (FR-008) and `TOO_MANY_ATTEMPTS` maps to 429 (`reauth.ts mapReauthError`). Per-account limits (`deletion-sub` 5 / 15 min, email-change scopes) and the API stage throttle (2 rps, burst 5 on the sensitive routes) apply on top. See F-1 for the lockout clear on the "password right, code missing" branch. |
| 2.5.x / 3.7.1 | Re-authentication before account deletion and email change | Pass | `deletion-route.ts proveIdentity`: password and, when the account has TOTP, the code (an unanswered `SOFTWARE_TOKEN_MFA` challenge is 400 `INVALID_CREDENTIALS`, nothing written). The re-auth refresh token is revoked in `finally`. Email change re-authenticates at both steps (`email-change.ts`) and changes the attribute only with `AdminUpdateUserAttributes`; the web token has no `aws.cognito.signin.user.admin` scope (001 F-2, pre-token V2), so no self-service bypass. |
| 2.8.x | TOTP | Pass | The code is checked by Cognito (`AdminRespondToAuthChallenge`); a wrong code is 400 without side effects. Staff cannot disable their own TOTP: `identity/mfa.ts` refuses with `StaffMfaRequiredError` after a **live** group check (token claim not trusted), before any credential is consumed. |
| 2.2.3 | Notification of authentication-detail changes | Pass | Email change: code to the new address, notice to the old one; deletion: confirmation email (step 6); support MFA reset: `mfaResetBySupport` email. All audited. |

## V4 Access control (back office)

| ASVS | Requirement | Verdict | Evidence |
|---|---|---|---|
| 4.1.1 / 4.1.3 | Server-side enforcement, least privilege | Pass | Every `/v1/admin/*` route runs session guard then `staffGuard`: role in the token **and** confirmed live by `AdminListGroupsForUser`, **and** TOTP enabled per `AdminGetUser.UserMFASettingList`; cached 60 s. `api-admin` IAM is limited to the listed partitions by `dynamodb:LeadingKeys` with a `Null` guard (F-02) and has no S3/KMS. |
| 4.1.5 / FR-190 | Fail securely; no disclosure of the back office | Pass (R-2) | Any guard failure (no role, role not confirmed, no MFA, Cognito error) gives the same plain 404 `NOT_FOUND`; the reason stays in the error `cause` (logs only). A Cognito read error is not cached, so the next request re-checks. Both Cognito reads run on every miss (no early exit, same work). |
| 4.2.1 | IDOR / horizontal access | Pass | Account routes take the `sub` from the JWT only; exports are read with the key `USER#<sub>/EXPORT#<id>` (F-2 adds a defence-in-depth check). Admin actions: never on oneself (`self_action`, `self_role_change`), a `support`-only caller cannot act on a staff account (`target_is_staff`). |
| 4.3.1 | Admin interfaces use MFA | Pass | Staff guard requires TOTP live; an admin resetting another staff member's MFA removes that member's back-office access until TOTP is re-enrolled (safe by design). |

## V7 Error handling and logging

| ASVS | Requirement | Verdict | Evidence |
|---|---|---|---|
| 7.1.1 / 7.1.2 | No credentials, tokens or personal data in logs | Pass | Deletion, email change, export and admin handlers log error names and correlation ids only; addresses masked; no password, code, token, URL or address in logs or audit. |
| 7.1.3 / 7.2.1 / 7.2.2 | Security events and access-control decisions are logged | Pass (R-1) | Audit entries (append-only table, IAM Deny on Update/Delete/BatchWrite) for deletion requested/completed, export requested/downloaded, email change, every admin action (with `reason`) and admin search (FR-194). Back-office denials are logged with the reason in `cause`. See R-1 for the sign-in of a deleting account. |
| 7.1.4 | Sufficient detail to investigate | Pass | Each entry: action, actor, target, correlation id, time; admin entries carry the staff reason; the deletion evidence keeps `requestedAt`, `completedAt`, `trigger`, `expiresAt` only (FR-027). |

## V8 Data protection (export)

| ASVS | Requirement | Verdict | Evidence |
|---|---|---|---|
| 8.1.x / 8.3.x | Sensitive data at rest and in transit | Pass | Archive `exports/<sub>/<exportId>.zip` in the exports bucket, SSE-KMS with the user-content CMK (bucket key), TLS-only bucket policy, lifecycle 7 days, `availableUntil` enforced before presigning. |
| 8.2.x / 8.3.4 | Client-side exposure of sensitive data | Pass (F-2 Low) | Download URL: presigned GET, **300 s**, `ResponseContentDisposition: attachment`, issued only when `status = ready` and before `availableUntil`; `downloadedAt` recorded and `export.downloaded` audited. The URL is returned to the authenticated user only, never emailed or logged. IAM read is `exports/*` only (no `summaries/`, no documents). |
| 8.3.2 / FR-024 | Data deletion | Pass | Purge: identity first, then data units, user partition, S3 versions and delete markers under the 5 user prefixes, then the evidence. Pending exports are cancelled at deletion time. |

## V13 API

| ASVS | Requirement | Verdict | Evidence |
|---|---|---|---|
| 13.1.x / 13.2.1 | Authn on every route, method allow-list | Pass | The 10 account and 12 admin routes are explicit method+path routes on the JWT authorizer (no `ANY`, no proxy). |
| 13.2.2 / 13.2.5 | Schema validation | Pass | Zod schemas from `packages/shared` on every body and parameter. |
| 11.1.4 | Anti-automation | Pass | Stage throttles (sensitive routes 2 rps / burst 5, admin 2 rps / burst 10) plus per-account DynamoDB rate limits (deletion, exports gate 24 h, admin search). |

## Points raised during implementation (verdicts)

- **(a) Correct password, missing TOTP code, lockout cleared (`clearLockoutAfterReauth`)**: does not weaken password guessing (the counter is cleared only after the correct password, and a wrong password still counts). It does let someone who already holds the victim's access token **and** password reset the counter between wrong-code attempts, so the FR-008 lockout no longer bounds TOTP guesses on the re-auth routes; the per-route limits (about 5 per 15 min) still do. **F-1, Low** (backend-developer): undo only this call's attempt (atomic decrement of the counter, floor 0) instead of deleting the item, in `identity/reauth.ts`.
- **(b) post-auth skips the sign-in audit entry for a deleting account**: acceptable. **R-1, accepted residual**. The session guard answers 401 for `status != active`, so the tokens open nothing; the window is short (the purge removes the Cognito identity first); not writing new personal data after a deletion request is a privacy choice. Cognito and CloudWatch (`post-auth activity skipped (account deleting)`) still record the attempt.
- **(c) Staff guard 404 on any failure; no staff MFA disable**: Pass. Fail-closed, no disclosure of the route, live checks. **R-2, accepted residual**: a Cognito outage shows staff a 404 instead of a 503 (operational, visible in logs and the `account-errors`/API 5xx alarms).
- **(d) Export download presign**: Pass. 5 min, `attachment`, readiness and expiry checked, audited. **F-2, Low** (backend-developer): check `item.s3Key.startsWith(\`exports/${sub}/\`)` before presigning, since the role can read every `exports/*` object.
- **(e) Dev-only clock override**: Pass. Prod schema refuses `allowClockOverride: true` (unit test), the prod template has no `ALLOW_CLOCK_OVERRIDE` (synth test), and the handler refuses `asOf` unless the variable is exactly `true`. The operator policy may invoke only `truffe-pet-health-dev-account-jobs` directly; only the maintainer admin (break-glass, `lambda:*`) could change a prod function's environment, which is outside the threat model of this control.

## Findings

| ID | Severity | Finding | Owner |
|---|---|---|---|
| F-1 | Low | Lockout cleared on "correct password, code missing" (point a); replace the delete with a decrement of one. | backend-developer |
| F-2 | Low | No `exports/<sub>/` prefix check on `s3Key` before presigning (point d). | backend-developer |

## Accepted residuals

| ID | Residual | ASVS |
|---|---|---|
| R-1 | No `auth.signin.success` audit entry for an account in `deleting` state (point b) | 7.1.3 |
| R-2 | Back-office guard answers 404 also on a Cognito error (point c) | 4.1.5 |
| R-3 | Dev boundary headroom 60 characters: the next new service needs a compaction first (`iam-reconciliation.md`) | n/a |
