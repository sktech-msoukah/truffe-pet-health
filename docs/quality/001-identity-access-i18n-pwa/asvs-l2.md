# ASVS 4.0.3 Level 2 checklist: 001 identity, access, i18n, PWA (T059)

- **Task**: T059 [NFR-009] [NFR-014] [NFR-015]
- **Scope**: V2 Authentication, V3 Session management, V7 Error handling and logging (auth events), V13 API (plus V11.1.4 anti-automation, where ASVS puts rate limits). Other chapters (V4 access control, V5 validation, V12 files) are covered by 002, 006 and 011.
- **Reviewed**: spec.md (CL-01 to CL-18), plan.md, ADR-0010 (with its 2026-12-19 amendment), ADR-0012, and the code on branch `001-identity-access-i18n-pwa` at review time (2026-12-19). No code was changed by this review.
- **Re-assessed (T086, 2026-12-22)**: F-1 and F-2 closed with the dev evidence of T085 (`acceptance-dev.md`, re-run after PR #19: `scope-down.acceptance.test.ts` 6/6) and the browser journeys of `qa-acceptance.md` (26/26 PASS on dev). Deployed IAM compared read-only with the repo (see "IAM check on dev" below). No code or AWS resource was changed.
- **Status values**: **Pass** (evidence in code plus a named test), **Inherited** (enforced by Cognito or AWS, shared responsibility, counted as Pass), **Residual** (gap accepted and recorded below), **Finding** (a real gap that needs a fix, listed at the end), **N/A** (does not apply to this design).
- **Path prefixes**: `S/` = `services/api/src/`, `W/` = `apps/web/src/`, `I/` = `infra/`, `Sh/` = `packages/shared/src/`, `T/` = `tests/`.

## Summary

| Chapter | Pass (incl. Inherited) | Residual | Finding | N/A | Total |
|---|---|---|---|---|---|
| V2 Authentication | 39 | 6 | 0 | 4 | 49 |
| V3 Session management | 10 | 3 | 0 | 5 | 18 |
| V7 Errors and logging | 12 | 0 | 0 | 0 | 12 |
| V13 API (+ V11.1.4) | 7 | 2 | 0 | 1 | 10 |
| **Total** | **68** | **11** | **0** | **10** | **89** |

**Verdict (T086, 2026-12-22): PASS, ASVS L2 met for the 001 scope with accepted residuals.** 68 Pass (incl. Inherited), 11 Residual controls (residual items R-01 to R-19, all accepted), 0 Finding, 10 N/A. F-1 High and F-2 Medium are **closed** (verified on dev, T085); F-3 fixed with a residual; F-4 fixed in code, its dev behaviour check (password kept after a trigger failure) stays a T061 follow-up. The three controls that failed on 2026-12-19 (2.2.3, 2.5.5, 3.7.1) now pass. Deployed boundaries and the dev identity Lambda roles match the repo and least privilege.

_Original verdict (2026-12-19): findings F-1 High, F-2 Medium, F-3 Low, F-4 Low; 2.2.3, 2.5.5 and 3.7.1 failing because of F-1 and F-2; dev acceptance suite still empty._

## V2 Authentication

### V2.1 Password security

| ID | Control (short) | Status | Evidence |
|---|---|---|---|
| 2.1.1 | Password ≥ 12 characters | Pass | `Sh/api/auth.ts` `PasswordSchema` (12 to 256 code points); Cognito `minLength: 12` (`I/lib/stacks/auth-stack.ts`). Tests: `auth.test.ts` "[FR-002] accepts 12+ characters with a letter and a digit"; `auth-stack.test.ts` "[PFR-016] [NFR-009] has the password policy: min 12, digits required, nothing else" |
| 2.1.2 | ≥ 64 characters allowed, ≤ 128 refused | Pass | Max 256 (`PASSWORD_MAX_LENGTH`); `me.ts` current-password max 256. Test: `auth.test.ts` `it.each` rejections (PasswordSchema) |
| 2.1.3 | No truncation | Pass | The schema does not trim or truncate, and Cognito's SRP takes the full string. Test: `auth.test.ts` PasswordSchema cases |
| 2.1.4 | Any printable Unicode allowed | Pass | Regex `.` with the `su` flags, `\p{L}`/`\p{Nd}` (letters and digits in any script). Test: `auth.test.ts` "[FR-002] accepts 12+ characters…" |
| 2.1.5 | User can change password | Pass | `S/identity/password.ts` `POST /v1/me/password`. Tests: `password.test.ts` "[US-005] [FR-012] changes the password with the raw access token, emails, audits and answers 204"; `SecuritySettings.test.tsx` "[US-005] [FR-012] changes the password through POST /v1/me/password and confirms" |
| 2.1.6 | Change needs current + new password | Pass | `ChangePasswordRequestSchema`, Cognito `ChangePassword(PreviousPassword)`. Tests: `password.test.ts` "[FR-012] answers 400 INVALID_CREDENTIALS on a wrong current password and writes no audit or email"; `me.test.ts` "[US-005] [FR-002] applies the password rule to the new password only" |
| 2.1.7 | Breached-password check | **Residual R-06** | Not implemented: Cognito compromised-credential detection is Plus tier only (NFR-031, ADR-0010) |
| 2.1.8 | Strength meter | Pass | Live rule checklist with screen-reader status. Tests: `SignUp.test.tsx` "[US-001] [FR-002] live checklist reflects the password rules", "[US-001] [FR-002] [NFR-022] each rule has a translated screen-reader status (met / not met)"; `ResetPassword.test.tsx` "[FR-002] [CL-05] enforces the letter rule client side and updates the live checklist" |
| 2.1.9 | No composition rules | **Residual R-07** | FR-002 (product baseline) requires one letter and one digit. Reset bypass of the letter rule: R-01 |
| 2.1.10 | No periodic rotation or history | Pass | No expiry configured (`auth-stack.ts` has no temporary-password or rotation policy) |
| 2.1.11 | Paste and password managers allowed | Pass | `W/components/ui/PasswordField.tsx`: `autoComplete` `current-password` / `new-password`, no paste blocking; `OtpInput` `one-time-code` |
| 2.1.12 | Show/hide password | Pass | `PasswordField` toggle (aria-pressed), used on SignIn, SignUp, ResetPassword, ChangePasswordForm and MfaDisable |

### V2.2 General authenticator security

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.2.1 | Anti-automation (credential stuffing, brute force, lockout) | Pass (residuals R-02, R-04, R-14) | Pre-auth lockout, 5 attempts then 15 min, for known **and** unknown emails (`S/identity/triggers/pre-auth.ts`, `lockout.ts`, atomic conditional updates); Cognito built-in lockout underneath; per-account limits on password change, MFA disable and sign-out-all; per-IP and per-email limits on sign-up and resend. Tests: `lockout.test.ts` "[US-003] denies the 6th attempt while locked, without writing", "[NFR-011] concurrent attempts: exactly one is the 5th"; `pre-auth.test.ts` "[US-003] unknown user behaves identically: 5 allowed, 6th denied with the same error"; `mfa.test.ts` "[NFR-009] [NFR-011] locked account (pre-auth TOO_MANY_ATTEMPTS): 429 RATE_LIMITED…"; `password.test.ts` "[NFR-011] answers 429 when the per-account limit is exceeded, without calling Cognito". Dev acceptance SC-003: T061 |
| 2.2.2 | No weak authenticators (SMS/email) as MFA | Pass | `mfaSecondFactor: { sms: false, otp: true, email: false }`. Tests: `auth-stack.test.ts` "[PFR-016] [NFR-009] has MFA OPTIONAL with TOTP (software token) only", "[PFR-016] has no advanced security add-on and no SMS configuration" |
| 2.2.3 | Secure notification after a change to authentication details | Pass (F-1, F-2 closed 2026-12-22) | Every change of an authentication detail now goes through the API, which emails and audits it. The pre-token V2 trigger (`S/identity/triggers/pre-token.ts`, pool on Essentials) suppresses `aws.cognito.signin.user.admin` for every client except the server client (fail closed on an unknown client or an SSM failure: `pre-token.test.ts` "[FR-013] suppresses for an unknown or mobile client", "[NFR-009] suppresses and does not throw when the SSM lookup fails", "[FR-015] leaves the server client response unchanged"). Dev (T085): `scope-down.acceptance.test.ts` "scope lacks aws.cognito.signin.user.admin, also after a forced refresh" and "every Cognito self-service call is refused" (UpdateUserAttributes, ChangePassword, SetUserMFAPreference, AssociateSoftwareToken, ...); API paths audited on dev ("wrong current password: 400 INVALID_CREDENTIALS; right one: 204 and audit auth.password.changed", "setup -> TOTP code -> enable (audit auth.mfa.enabled)…", "disable with password + fresh code succeeds (audit auth.mfa.disabled)"); browser journeys US-005, US-006 PASS (`qa-acceptance.md`). Email arrival: MANUAL-OWNER. _Before the fix:_ The API paths email the user: password reset (`post-confirmation.test.ts` "[FR-009] signs out everywhere, bumps tokensValidAfter, emails in the profile language and audits"), password change, MFA enable and disable (`mfa.test.ts` "[US-006] [FR-015] [NFR-014] re-authenticates on the server client, revokes, disables, audits and emails"). But a direct Cognito call with the user's own access token can change the email (F-1), or turn off or replace TOTP, change the password or delete the user (F-2), and none of those sends an email or writes an audit entry |

### V2.3 Authenticator lifecycle

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.3.1 | Initial secrets/activation codes random and expiring | Inherited | Cognito verification codes; the API never generates passwords. Code template placeholder test: `custom-message.test.ts` "[FR-032] every language of every code template carries the placeholder once" |
| 2.3.2 | Supports user-provided devices (FIDO/U2F) | **Residual R-09** | The pool is now Essentials (needed for the pre-token V2 scope-down, F-2), so passkeys/WebAuthn are available but not enabled (R-19). TOTP only |
| 2.3.3 | Renewal instructions for time-bound authenticators | N/A | No expiring authenticators |

### V2.4 Credential storage

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.4.1 | Passwords stored with an approved one-way KDF | Inherited | Cognito stores SRP verifiers. The app never stores passwords, and no password reaches logs (`logger.test.ts` "[PFR-015] [NFR-029] redacts PII and token keys at any depth and in any case") |
| 2.4.2 | Salt ≥ 32 bits, unique | Inherited | Cognito SRP |
| 2.4.3 | PBKDF2 iterations | Inherited | Cognito |
| 2.4.4 | bcrypt work factor | Inherited | Cognito |
| 2.4.5 | Extra KDF iteration with a secret salt | Inherited | Cognito |

### V2.5 Credential recovery

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.5.1 | Activation/recovery secret not sent in clear text | Pass | 6-digit Cognito code by email (TLS to the mail provider), never the password. Templates: `S/identity/mail/templates.ts` |
| 2.5.2 | No password hints or security questions | Pass | None in the schema (`auth-stack.test.ts` "[FR-003] keeps the pool schema to the email standard attribute only") |
| 2.5.3 | Recovery does not reveal the current password | Pass | Reset sets a new password (`confirmResetPassword`) |
| 2.5.4 | No shared or default accounts | Pass | No seeded users; staff roles are groups only (`auth-stack.test.ts` "[PFR-016] creates exactly the three groups admin, support and rules-editor") |
| 2.5.5 | Notification when an authentication factor is changed or replaced | Pass (F-1, F-2 closed 2026-12-22) | Same evidence as 2.2.3: the direct Cognito self-service paths are refused on dev (T085 scope-down 6/6), so MFA, password and email changes only happen through the API, which emails and audits them |
| 2.5.6 | Secure recovery (time-based OTP) | Pass (residual R-01) | `ForgotPassword` code, valid 1 h; neutral response (`ForgotPassword.test.tsx` "[US-004] [FR-009] gives the same confirmation for an unknown user or any other error"); global sign-out, epoch bump, email and audit on reset (`post-confirmation.test.ts` "[FR-009] signs out everywhere…"). Mailbox check: manual QA (US-004) |
| 2.5.7 | Lost OTP/MFA: identity proofing as strong as at enrolment | **Residual R-10** | No self-service recovery. Support path (FR-015, 002 FR-192). Test: `SecuritySettings.test.tsx` "[US-006] [FR-015] shows the lost-authenticator text with the support contact" |

### V2.7 Out-of-band verifiers (email codes)

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.7.1 | No SMS/PSTN | Pass | No SMS role or configuration (`auth-stack.test.ts` "[PFR-016] has no advanced security add-on and no SMS configuration") |
| 2.7.2 | OOB code expires after 10 min | **Residual R-08** | Cognito fixes the verification code at 24 h and the reset code at 1 h. FR-004 and FR-009 require exactly those values |
| 2.7.3 | OOB code single use, bound to the original request | Inherited | Cognito |
| 2.7.4 | Independent secure channel | Pass | Email (the account address). Codes are never shown in the UI or logs (`custom-message.ts` sets only subject and body) |
| 2.7.5 | Only a hashed OOB verifier kept | Inherited | Cognito |
| 2.7.6 | Code from a secure RNG, ≥ 20 bits | Inherited | Cognito 6-digit codes (about 20 bits) |

### V2.8 One-time verifiers (TOTP)

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.8.1 | Defined TOTP lifetime | Inherited | Cognito TOTP 30-s step. Enrolment tests: `MfaSetup.test.tsx` "[US-006] [FR-013] [FR-015] verifies, prefers TOTP, then syncs the server state" |
| 2.8.2 | Seed keys protected | Inherited | Cognito holds the seed. The QR is rendered locally (`W/pages/settings/totp.ts`; `MfaSetup.test.tsx` "[US-006] [FR-013] [NFR-021] shows a local QR data image…") |
| 2.8.3 | Approved crypto for OTP | Inherited | Cognito (RFC 6238) |
| 2.8.4 | TOTP usable once per validity period | Inherited | Cognito. Confirm on dev (T061: replay the same code within 30 s) |
| 2.8.5 | Reuse logged and rejected, user notified | Inherited (partial) | Cognito rejects the code. A wrong code at sign-in counts as a failed lockout attempt (no post-auth reset, spec edge case). Failed MFA disable is audited (`mfa.test.ts` "[US-006] [NFR-014] wrong TOTP code: 400 INVALID_CREDENTIALS, MFA kept, failure audited") |
| 2.8.6 | Revoke a lost OTP device | **Residual R-10** | Support path, 002 FR-192 |

### V2.9 Cryptographic verifiers

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.9.1 to 2.9.3 | Cryptographic keys, nonces, approved algorithms | N/A (3) | No cryptographic device authenticators |

### V2.10 Service authentication

| ID | Control | Status | Evidence |
|---|---|---|---|
| 2.10.1 | No static credentials between services | Pass | Lambda IAM roles with the permissions boundary (`auth-stack.test.ts` "[NFR-013] gives every trigger role the permissions boundary"); server app client without a secret, called with IAM `AdminInitiateAuth` (`auth-stack.test.ts` "[NFR-009] [NFR-015] has a server client with ADMIN_USER_PASSWORD_AUTH only, no secret, no OAuth") |
| 2.10.2 | No default credentials | Pass | None |
| 2.10.3 | Service secrets protected | Pass | Email HMAC key in an SSM SecureString, read at runtime with `ssm:GetParameter` on its exact ARN (`I/lib/constructs/identity-triggers.ts`, `api-stack.ts`) |
| 2.10.4 | No secrets in source or env | Pass | `auth-stack.test.ts` "[FR-003] [NFR-015] passes tables and SSM parameter names to the triggers, with no secret"; `api-stack.test.ts` "[FR-001] [NFR-015] api-identity: arm64, 512 MB / 10 s, env and 30-day log group" |

## V3 Session management

| ID | Control | Status | Evidence |
|---|---|---|---|
| 3.1.1 | No session token in URLs | Pass | Bearer in the `Authorization` header only; access logs carry no token, IP or user agent. Tests: `client.test.ts` "[FR-011] [US-003] sends the bearer and a correlation id, and validates the body"; `api-stack.test.ts` "[PFR-013] [NFR-009] writes JSON access logs to a 30-day log group, without IP or user agent" |
| 3.2.1 | New token at authentication | Inherited | Cognito issues new tokens on every SRP sign-in (device tracking off) |
| 3.2.2 | Token entropy ≥ 64 bits | Inherited | Cognito signed JWTs and opaque refresh tokens |
| 3.2.3 | Tokens stored securely in the browser | **Residual R-05** | Amplify keeps tokens in `localStorage` (CL-18, needed for FR-011). Strict CSP as the XSS control (`web-stack.test.ts` "[PLT-03] [NFR-009] the CSP actually synthesized in every headers policy has no unsafe-* and has frame-ancestors none") |
| 3.2.4 | Approved crypto for tokens | Inherited | Cognito RS256 JWT, checked by the API Gateway JWT authorizer |
| 3.3.1 | Logout and expiry invalidate the session | **Residual R-03, R-11** | Sign-out (this device): Amplify `signOut()` revokes the refresh token (`session.test.ts` "[FR-010] [US-005] signs out this device with Amplify signOut"). Sign-out-all and reset: Cognito global sign-out plus session epoch (`sign-out-all.test.ts` "[US-005] [FR-010] revokes refresh tokens, bumps tokensValidAfter, audits and answers 204", "[NFR-015] the next request with an older token is rejected at once (cache invalidated)"; `session-guard.test.ts` "[FR-010] [NFR-015] 401 errors.sessionExpired when the token predates tokensValidAfter"). Gaps: same-second tokens (R-03), and a single-device sign-out leaves a copied access token usable at the API for up to 60 min (R-11) |
| 3.3.2 | Re-authentication within 30 days (L2: 12 h idle or 30 days) | Pass | Refresh token 30 days, absolute, rotation off; access/ID 60 min. Tests: `auth-stack.test.ts` "[PFR-016] [NFR-009] has access/ID tokens of 60 min, refresh of 30 days and revocation on"; `AuthProvider.test.tsx` "[FR-011] expired refresh token (Hub tokenRefresh_failure) → signedOut with session expired" |
| 3.3.3 | Option to end other sessions after a password change | Pass | "Sign out of all devices" sits on the same Security settings page as the password change (`SecuritySettings.test.tsx` "[US-005] [FR-010] sign out of all devices asks for confirmation, calls the API, then signs out locally"). A password reset ends all sessions automatically (FR-009). An opt-in "sign out other devices" checkbox on the password change is owner question OQ-4 (plan.md), not needed for this control |
| 3.3.4 | View sessions and log out of any or all (after re-entering credentials) | **Residual R-12** | Sign out of all devices exists. There is no list of active sessions (device tracking off, CL-18), and sign-out-all asks only for a confirmation, not for the password |
| 3.4.1 to 3.4.5 | Cookie attributes | N/A (5) | No cookie-based sessions (bearer tokens only) |
| 3.5.1 | User can revoke OAuth refresh tokens | Pass | `enableTokenRevocation: true` on both clients. `signOut` and global sign-out revoke them (`auth-stack.test.ts` "…revocation on") |
| 3.5.2 | Session tokens, not static API secrets | Pass | Cognito JWTs. The public client has no secret (`auth-stack.test.ts` "[PFR-016] [NFR-009] has a public web client without secret") |
| 3.5.3 | Stateless tokens signed and checked | Pass | The JWT authorizer checks the issuer (pool) and audience (web client); the middleware also requires `token_use=access`, a UUID `sub` and `client_id`. Tests: `api-stack.test.ts` "[PFR-013] [NFR-009] has a JWT authorizer with the user pool issuer and the web client audience"; `auth-context.test.ts` `it.each` (rejects id tokens and malformed claims); `password.test.ts` "[NFR-009] answers 401 for an ID token" |
| 3.7.1 | Valid session or re-authentication before sensitive actions | Pass (F-1, F-2 closed 2026-12-22; residual R-18) | The Cognito bypass is closed: a web access token cannot call UpdateUserAttributes, ChangePassword, SetUserMFAPreference, AssociateSoftwareToken/VerifySoftwareToken or DeleteUser (T085 `scope-down.acceptance.test.ts` 6/6 on dev, also after refresh). The only paths left are the API ones below, re-authenticated on the server client. Dev: "disable with password + fresh code succeeds (audit auth.mfa.disabled)"; QA US-006 "disable without code refused (MFA stays Enabled)". _Before the fix:_ API: password change needs the current password; MFA disable needs password + TOTP through the server client (`mfa.test.ts` "[US-006] [FR-015] [NFR-014] re-authenticates on the server client…", "[US-006] [NFR-014] wrong password: 400 INVALID_CREDENTIALS, MFA kept, failure audited"). Bypass: the same actions, plus email change and account deletion, can be done straight against Cognito with the access token alone |

## V7 Error handling and logging (authentication events)

| ID | Control | Status | Evidence |
|---|---|---|---|
| 7.1.1 | No credentials or session tokens in logs | Pass | `PII_LOG_KEYS` redaction, event never logged (`LOG_EVENT=false`), claims never logged. Tests: `logger.test.ts` "[PFR-015] [NFR-029] redacts PII and token keys at any depth and in any case", "[PFR-015] [NFR-029] never logs the incoming event and lists the PII keys normalised"; `audit.test.ts` "[NFR-014] stores no email, IP address or token in the item" |
| 7.1.2 | No other sensitive data in logs | Pass | Emails and IPs only as HMAC (`audit.test.ts` "[NFR-014] rejects a non-hashed email target and a non-hashed IP", "[NFR-014] rejects an actor that looks like an email or an IP address"); unknown-user lockout keyed by HMAC (`pre-auth.test.ts` "[NFR-011] unknown user (userNotFound) is keyed by email HMAC, with no email in the item or the audit") |
| 7.1.3 | Security events logged (auth success and failure, access control failures, validation failures) | Pass | 14 audit actions (`Sh/identity/audit-actions.ts`): sign-up requested, sign-up existing, email verified, sign-in attempt/locked/success, password reset/changed, sign-out-all, MFA enabled/disabled/disable-failed, consents recorded, language. Every sign-in attempt is audited at pre-auth; a failure is an attempt with no matching success. Tests: `pre-auth.test.ts` "[FR-008] allows an attempt and audits auth.signin.attempt (best effort)"; `post-auth.test.ts` "[NFR-014] writes an auth.signin.success audit entry…"; `me.test.ts` "[NFR-014] audit actions are the 14 of data-model §2.7". Dev: `auth.password.changed`, `auth.mfa.enabled`, `auth.mfa.disabled` observed in the audit table by `scope-down.acceptance.test.ts` (T085). The former gap via direct Cognito calls (F-2) is closed: those calls are refused |
| 7.1.4 | Enough context to investigate (time, actor, correlation) | Pass | ULID, timestamp, actor, target, correlation id; audit TTL 1 year (`audit.test.ts` "[NFR-014] sets the TTL to 1 year after the entry", "[NFR-014] writes an entry with keys, indexes, ULID and condition") |
| 7.2.1 | Every authentication decision logged, without secrets | Pass | Same as 7.1.3; the locked denial emits the `SignInLocked` metric in prod (`pre-auth.test.ts` "[NFR-011] emits the SignInLocked EMF metric in prod only") |
| 7.2.2 | Access control failures logged | Pass | Session-guard and authorizer 401s are logged as "Request rejected" with the error code (`error-handler.test.ts` "[PFR-015] [NFR-029] logs 4xx at info level with errorCode only (no error object)"). CloudWatch 30-day retention (1-year audit applies to the NFR-014 events) |
| 7.3.1 | Log injection prevented | Pass | Powertools structured JSON logger: values are encoded, never concatenated |
| 7.3.3 | Logs protected from tampering | Pass | App roles can only `PutItem` on the audit table (`identity-triggers.ts` `AUDIT_WRITERS`, `api-stack.ts` `auditTable.grant(idFn, 'dynamodb:PutItem')`); conditional put `attribute_not_exists` (`audit.test.ts` "…ULID and condition") |
| 7.3.4 | Synchronised time | Inherited | AWS Lambda and DynamoDB time |
| 7.4.1 | Generic error message with a support ID | Pass | `{ code, message }` with the correlation id; Cognito messages never shown (`W/auth/errors.ts`). Tests: `error-handler.test.ts` "[PLT-04] [PFR-015] [NFR-029] maps an unknown error to 500 INTERNAL_ERROR without stack or message"; `session.test.ts` "[US-003] [FR-007] gives the same message for wrong password and unknown user" |
| 7.4.2 | Exception handling throughout | Pass | `mapCognitoError` / `mapReauthError` plus the central `errorHandler` (`cognito.test.ts` "[FR-003] leaves unknown errors untouched") |
| 7.4.3 | Last-resort handler | Pass | `withPlatform` error handler on every route (`error-handler.test.ts` "[PFR-015] maps a thrown non-Error value to 500") |

## V13 API (and V11.1.4 anti-automation)

| ID | Control | Status | Evidence |
|---|---|---|---|
| 13.1.1 | One encoding and parser | Pass | JSON UTF-8 responses only (`S/platform/http.ts`) |
| 13.1.3 | No sensitive data in API URLs | Pass | No token, email or id in paths; 001 routes take no resource id |
| 13.1.4 | Authorization at URI and resource level | Pass | JWT authorizer on every non-public route (`api-routes.test.ts` "[PLT-04] [PFR-013] [NFR-009] every route not in PUBLIC_ROUTES gets the authorizer"; `handler.test.ts` `it.each` protected/public routes); handlers act only on the JWT `sub` (NFR-010 self-only, `session.test.ts` "[US-003] [FR-007] returns the account snapshot of the caller, nothing else") |
| 13.1.5 | Requests with an unexpected content type rejected | **Residual R-13** | Bodies are parsed as JSON whatever the `Content-Type` header says (invalid JSON gives 400: `validate.test.ts` "[PFR-015] [NFR-009] rejects a body that is not JSON with invalid_json"). There is no cookie authentication, so a text/plain cross-site POST carries no credentials |
| 13.2.1 | Only valid HTTP methods enabled | Pass | `handler.test.ts` "[NFR-009] answers 405 on a known path with another method", "[NFR-009] declares exactly the 8 routes of the contract" |
| 13.2.2 | JSON schema validation | Pass | Zod `strictObject` on every body (`mfa.test.ts` "[NFR-009] 400 VALIDATION_FAILED on a malformed code or extra field"; `auth.test.ts` "[FR-002] rejects a weak password, unknown keys and an unsupported locale") |
| 13.2.3 | CSRF protection for cookie-based REST | N/A | Bearer tokens, no cookies; CORS uses explicit origins (`api-stack.test.ts` "[PFR-013] CORS origins: the web origin only") |
| 13.2.5 | Content type checked | **Residual R-13** | Same as 13.1.5 |
| 13.2.6 | Headers and payload trustworthy in transit | Pass | TLS 1.2 minimum on CloudFront and the API custom domain, HSTS 2 years (`api-stack.test.ts` "[PFR-013] [PLT-09] [NFR-009] creates the regional certificate, TLS 1.2 domain, mapping and alias"; `web-stack.test.ts` "[PLT-03] [PFR-017] [NFR-009] security headers policy: HSTS 2 y + includeSubDomains, exact CSP, DENY, nosniff, referrer, Permissions-Policy") |
| 11.1.4 | Anti-automation and rate limits | Pass (residuals R-02, R-04) | ADR-0012 fixed windows: sign-up 10/h per IP prefix and 3/h per email; resend 20/h per IP and 5/h per email, plus a 5/h per-user cap in the custom-message trigger; password 5/15 min, MFA disable 5/15 min, sign-out-all 10/h per account; Gateway route throttle 2 rps / burst 5 on the public auth routes; nonce-gated sign-up (`pre-signup.test.ts` "[US-001] [NFR-011] rejects when there is no pending sign-up"). Tests: `rate-limit.test.ts` "[NFR-011] [FR-004] answers 429 RATE_LIMITED with retry-after and details.retryAfter"; `custom-message.test.ts` "[FR-004] CustomMessage_ResendCode throws above 5 per hour"; `sign-up.test.ts` "[NFR-011] [FR-001] declares the signup-ip and signup-email limits on a public route"; `api-stack.test.ts` "[PFR-013] the stage depends on the two public auth routes named in its RouteSettings" |

## Accepted residuals

Status (T086, 2026-12-22): all residuals R-01 to R-19 **accepted** for 001. R-09 updated (pool on Essentials), R-18 and R-19 added by this re-assessment. Items with a planned revisit: R-06 and R-13 (011), R-10 (002 FR-192), R-15 (optional hardening), R-16 (SQS if `SignUpAttemptEmailDeferred` > 5%). No residual is blocking.

| ID | Residual | Controls | Why accepted / mitigation | Source |
|---|---|---|---|---|
| R-01 | A password reset done by calling Cognito `ConfirmForgotPassword` directly can set a password with no letter. Cognito still enforces at least 12 characters and one digit | 2.1.9, 2.5.6 | Cognito cannot express "one letter". The client enforces it (`ResetPassword.test.tsx` "[FR-002] [CL-05] enforces the letter rule client side…"). Bypassing it only weakens the attacker's own password choice, and ASVS 2.1.9 actually discourages composition rules | spec CL-05 |
| R-02 | Direct Cognito calls (`InitiateAuth`, `RespondToAuthChallenge`, `ForgotPassword`, `ConfirmForgotPassword`, `ConfirmSignUp`) skip the API rate limits. There is no per-IP limit on sign-in or reset | 2.2.1, 11.1.4 | Cognito's own quotas and throttling, the pre-auth lockout (known and unknown emails), Cognito's built-in lockout, and the 5/h resend cap in the custom-message trigger apply. WAF was rejected by the owner (about USD 8-9/month). Revisit if abuse shows in `SignInLocked` or the audit metrics | ADR-0012, ADR-0010 |
| R-03 | An access token issued in the same second as a sign-out-all or reset is not rejected by the session guard (`iat < floor(tokensValidAfter/1000)`, whole seconds) | 3.3.1 | Cognito global sign-out revokes every refresh token, so that token cannot be renewed, and it expires within 60 min. Tests: `session-guard.test.ts` "[FR-010] second precision: a token issued in the same second as the bump is accepted", "…in the previous second is rejected" | spec CL-08 |
| R-04 | The rate limiter and the resend cap fail open on DynamoDB errors. The lockout and the session guard fail closed | 2.2.1, 11.1.4 | Availability over strict limiting for rate counters; Gateway throttles still apply. Lockout: the pre-auth trigger throws, so the sign-in is refused (`lockout.test.ts` "[NFR-011] propagates non-conditional DynamoDB errors"). Session guard: 503 (`session-guard.test.ts` "[NFR-015] 503 (fail closed) when the profile read fails"). Fail-open paths: `rate-limit.test.ts` "[NFR-011] fails open and logs a warning without the subject when DynamoDB fails"; `custom-message.test.ts` "[FR-004] a counter outage does not block the resend email". During a DynamoDB outage the client shows "Too many attempts" for every sign-in (safe but misleading) | plan, ADR-0012 |
| R-05 | Tokens in `localStorage` | 3.2.3 | Needed to stay signed in across app restarts (FR-011). Strict CSP (no `unsafe-*`, no third-party origin), no third-party scripts (NFR-021) | spec CL-18 |
| R-06 | No breached-password check | 2.1.7 | Cognito Plus tier (about USD 0.02/MAU) breaks NFR-031. A local k-anonymity HIBP call would add a third-party request (NFR-021). Revisit in 011 | ADR-0010 |
| R-07 | Composition rule (one letter and one digit) | 2.1.9 | Product requirement FR-002 | product definition |
| R-08 | Email codes live 24 h (verification) and 1 h (reset), not 10 min | 2.7.2 | Fixed Cognito values; FR-004 and FR-009 require them. Codes are single use; resend is capped | spec US-002 notes |
| R-09 | No FIDO/WebAuthn | 2.3.2 | The pool moved to Essentials for F-2, so WebAuthn is available but off (R-19); it needs a client and server design (enrolment through the API, since the admin scope is suppressed). TOTP is available | ADR-0010 (amendment for F-2) |
| R-10 | Lost authenticator: no self-service recovery or revocation in 001 | 2.5.7, 2.8.6 | Support path with email-control check (FR-015); delivered by 002 (FR-192) | spec US-006 |
| R-11 | Sign-out on one device revokes the refresh token, but a copied access token stays valid at the API for up to 60 min (the API Gateway authorizer does not check Cognito revocation, and single-device sign-out does not bump `tokensValidAfter`). Changes to the session epoch take up to 30 s to reach other Lambda instances (profile cache) | 3.3.1 | 60-min token lifetime; "Sign out of all devices" bumps the epoch; SC-004 accepts 30 s | spec CL-08, CL-17 |
| R-12 | No list of active sessions; sign-out-all asks for confirmation only, not the password | 3.3.4 | Device tracking off so MFA is asked at every sign-in (CL-18). Sign-out-all is a protective action (limited to 10/h per account) | spec CL-17, CL-18 |
| R-13 | `Content-Type` not enforced on JSON bodies | 13.1.5, 13.2.5 | No cookie authentication (no CSRF vector); strict Zod parsing. Cheap hardening for 011: reject non-`application/json` bodies with 415 in `validate` | this review |
| R-14 | Anyone who knows an email can lock that account for 15 min with 5 wrong attempts; an abandoned SRP exchange counts as a failure | 2.2.1 | This follows from FR-008 (no CAPTCHA, NFR-011). Same behaviour for unknown emails, so it reveals nothing | ADR-0010 consequences |
| R-15 | On a password reset the post-confirmation trigger bumps `tokensValidAfter` before `AdminUserGlobalSignOut` (`post-confirmation.ts`). A refresh that lands between the two calls (milliseconds) mints an access token newer than the epoch, so it passes the session guard for up to 60 min | 3.3.1, 2.5.6 | Window of a few milliseconds and needs a refresh token already held by the attacker at that instant; the refresh token itself is revoked by the global sign-out right after. Optional hardening: bump again after the sign-out (backend-developer). Carried over from code-review-1/-2 | code-review-2 |
| R-16 | The informational "sign-up attempt" email to an existing account (FR-005) is raced against a 600 ms cap; when the cap wins it is not awaited and may be delayed or dropped if Lambda freezes or recycles the environment | 2.2.3 (informational only) | Best-effort email by design (CL-10); the neutral response is the actual control; the holder can still sign in or reset. `SignUpAttemptEmailDeferred` metric; SQS if above about 5% | spec CL-04 (amended 2026-12-20) |
| R-17 | The password of an UNCONFIRMED re-sign-up travels in the payload of an asynchronous Lambda invocation (`InvocationType: Event`, `identity-signup-replay`) for at most 60 s (`maxEventAge`), with no retry, no on-failure destination and no DLQ. It is encrypted in transit (TLS on the SDK call). Encryption at rest: the AWS Lambda security whitepaper states that asynchronous payloads are queued in a Lambda-managed SQS queue, secured in transit with TLS 1.2+ and encrypted at rest with server-side encryption (key type not stated; checked 2026-12-20, https://docs.aws.amazon.com/whitepapers/latest/security-overview-aws-lambda/). The handler never logs the event or the password (`SignUpReplayEventSchema`, `errorName` only). A failed replay is silent for the user (the neutral 202 is already sent): the handler logs `SIGNUP_REPLAY_FAILED` (`errorName`) and the `identity-errors` alarm fires; the user must sign up again (pending item kept). A failed enqueue logs `SIGNUP_REPLAY_ENQUEUE_FAILED` and still answers 202 | 2.4.1 (the app never stores the password), 7.1.1, 2.2.3 (informational) | Accepted. A DLQ or destination would persist the password in a store the app cannot protect; a retry would send extra codes. The replay is off the request path so the UNCONFIRMED path keeps the CL-04 latency. Pre-hijacking rationale of CL-03: the last submitter must own the password (a plain resend lets a pre-registrant keep his password after the victim confirms) | spec CL-03 amendment (2026-12-20), D19, T090 |
| R-18 | Server-side re-authentication (password change, MFA disable: `AdminInitiateAuth` on the server client, `S/identity/reauth.ts`) runs the pre-auth trigger, so a wrong current password counts toward the sign-in lockout: 5 wrong re-auths lock sign-in for 15 min (a success clears the known-user counter, best effort) | 3.7.1, 2.2.1 | Accepted: it makes the API re-auth as brute-force resistant as sign-in, and only a holder of a valid session can trigger it against himself. The API answers 429 RATE_LIMITED while locked (`mfa.test.ts` "[NFR-009] [NFR-011] locked account (pre-auth TOO_MANY_ATTEMPTS): 429 RATE_LIMITED…"), on top of the per-account limits (5/15 min) | this review (T086) |
| R-19 | The pool runs Cognito Essentials (needed for the pre-token V2 trigger), but its extra features are off: passkeys/WebAuthn, email OTP MFA, refresh-token rotation, managed login | 2.3.2, 3.3.1 | Accepted: TOTP is the only second factor (2.2.2), revocation is on and global sign-out plus the session epoch cover 3.3.1. Cost: 10,000 MAU/month free per account for Essentials, shared by dev and prod (ADR-0016), then USD 0.015/MAU (NFR-031 watch). Revisit refresh-token rotation and passkeys in 011 | ADR-0010 (F-2 amendment), `arbitration-f2-n1.md` |

## Findings (need a fix; no code was changed by this review)

### F-1 High: the web app client lets users write their own `email` attribute straight through Cognito (account takeover from a stolen access token)

- **Where**: `infra/lib/stacks/auth-stack.ts:146-163` (`addClient('WebClient', …)` sets no `writeAttributes`, so the client can write every writable standard attribute).
- **Attack**: with a victim's access token (60 min; `localStorage`, R-05), call `cognito-idp:UpdateUserAttributes` (email = attacker address), then `VerifyUserAttribute` with the code sent to the attacker. `keepOriginal` only delays the change until it is verified, and the attacker controls that verification. Then `ForgotPassword` sends the reset code to the attacker. If MFA is on, it can first be turned off with `SetUserMFAPreference` (F-2). The real owner gets no notice: the reset email goes to the new address, and no audit entry is written. This also skips the future FR-018 re-authentication rule (`auth_time` ≤ 5 min) and leaves `PROFILE.emailHmac` stale.
- **Controls**: 2.2.3, 2.5.5, 3.7.1.
- **Fix (owner: aws-infrastructure-engineer)**: set `writeAttributes` on the web client to the smallest set (e.g. `new ClientAttributes()` with nothing, or only `locale` if an empty list turns out to mean "all" in CloudFormation; the server already writes `locale` with `AdminUpdateUserAttributes`). Also narrow `readAttributes`. Add an `auth-stack.test.ts` assertion that `WriteAttributes` excludes `email`. Confirm on dev (T061) that `aws cognito-idp update-user-attributes --access-token … --user-attributes Name=email,Value=…` is refused. Email change in 002 (FR-018) must go through a server route that uses `AdminUpdateUserAttributes`.

- **Status: CLOSED (T086, 2026-12-22)**, through F-2: on dev the web access token has no `aws.cognito.signin.user.admin` scope, also after a forced refresh, and `UpdateUserAttributes` with it is refused (T085 re-run after PR #19, `scope-down.acceptance.test.ts` 6/6). The web client can still write `email` at the client level (Cognito requires it for a required attribute), which is now unreachable for users; email change in 002 (FR-018) must use a server route with `AdminUpdateUserAttributes`.
- **Resolution (2026-12-20, first dev deploy)**: `writeAttributes = ['locale']` was rejected by Cognito ("Invalid write attributes specified while creating a client": every client must be able to write the pool's required attributes, and `email` is required). The write set is now `email` + `locale` (never `email_verified`). The attack is closed by F-2 instead: the pre-token V2 trigger removes `aws.cognito.signin.user.admin` from every access token except the server client's, so `UpdateUserAttributes` with a web access token is refused (acceptance check in `tests/acceptance/identity/scope-down.acceptance.test.ts`, T084/T085). F-1 is therefore closed only once F-2 is verified on dev.

### F-2 Medium: Cognito self-service APIs reachable with the SRP access token bypass the server-authoritative security actions (CL-09)

- **Where**: design-level. Tokens from SRP always carry the `aws.cognito.signin.user.admin` scope (`infra/lib/stacks/auth-stack.ts:146`). The client enrols MFA directly (`apps/web/src/pages/settings/totp.ts:41`). The server learns the MFA state only when the client calls `POST /v1/me/mfa/sync` (`services/api/src/identity/mfa.ts` `syncMfaState`).
- **What can be done with only the access token**:
  - `SetUserMFAPreference`: turn off TOTP without the password and code that FR-015 requires.
  - `AssociateSoftwareToken` + `VerifySoftwareToken`: enrol or replace TOTP. An attacker can lock the owner out (support recovery only).
  - `ChangePassword`: needs the current password, but skips the FR-012 email, the audit entry and the CL-05 letter rule.
  - `DeleteUser`: deletes the Cognito user outside the 002 deletion flow, with no audit; the DynamoDB data is orphaned.
  
  None of these sends a security email or writes an audit entry (NFR-014).
- **Controls**: 2.2.3, 2.5.5, 3.7.1 (and the 7.1.3 coverage gap).
- **Fix (owner: se-architect for the ADR decision; then aws-infrastructure-engineer and backend-developer)**: options to decide in an ADR-0010 amendment:
  - (a) Detect and notify, which works on Lite at no extra cost. Add an EventBridge rule on the CloudTrail management events of the pool (`SetUserMFAPreference`, `VerifySoftwareToken`, `ChangePassword`, `DeleteUser`, `UpdateUserAttributes`). A Lambda then reconciles `PROFILE.mfaEnabled`, writes the audit entry and sends the security email.
  - (b) Prevent. Use Essentials with a pre-token-generation V2 trigger that suppresses `aws.cognito.signin.user.admin`, and move MFA enrolment and password change fully server-side. Essentials costs USD 0.015/MAU above the free tier.
  
  At minimum, record (a) or accept the gap as a residual.

- **Decision**: option (b), prevent (`arbitration-f2-n1.md`, ADR-0010 amendment): pool on Essentials, pre-token V2 trigger `S/identity/triggers/pre-token.ts` suppresses the admin scope for every client but the server client (fail closed), MFA enrolment and password change moved to the API (T071 to T084).
- **Status: CLOSED (T086, 2026-12-22)**. Dev evidence (T085, `acceptance-dev.md`, re-run after PR #19): `scope-down.acceptance.test.ts` 6/6, web access token without `aws.cognito.signin.user.admin` also after a forced refresh, every Cognito self-service call refused, the token still works on the API, and password change, MFA enable and MFA disable go through the API with their audit entries. Smoke 13/13: pool tier ESSENTIALS, V2_0 pre-token trigger attached. Browser journeys on dev (`qa-acceptance.md`): US-005 and US-006 PASS. Residuals: R-18, R-19. Security email arrival stays a MANUAL-OWNER check.

### F-3 Low: the sign-up response reveals whether an account exists while the Cognito email cap is exhausted

- **Where**: `services/api/src/identity/sign-up.ts:65` (`mapEmailCap`) and `:179`; the same pattern in `services/api/src/identity/resend-code.ts:57` (shows that a sign-up is pending).
- **Issue**: with no domain, Cognito's default sender allows 50 emails per day **per account**, shared by dev and prod. Once that cap is hit, a new email gets `503 EMAIL_DELIVERY_UNAVAILABLE`, while an existing confirmed email still gets the neutral `202` (its informational email goes through SES). The cap can be exhausted on purpose with about 50 sign-ups (10/h per IP prefix, so a handful of prefixes is enough). That breaks FR-005 and CL-04 for as long as the cap is exhausted, and it also blocks real sign-ups (prod shares the cap until it has a domain).
- **Fix (owner: backend-developer; CL-10 wording by se-architect)**: once `LimitExceededException` has been seen, keep a short-lived "email cap reached" flag (DynamoDB item with a TTL until 09:00 UTC) and answer `503` on every sign-up and resend path while it is set, including the existing-account path. Or answer `202` everywhere and show the delivery problem only on the verify page. Add a test that the existing-account path matches the new-account status while the flag is set.
- **Status**: fixed, residual: a global `SYSTEM#EMAIL_CAP` flag (TTL = next 09:00 UTC) is checked first by sign-up and resend-code (503 for every email, latency floor kept) and is set when `LimitExceededException` is seen. The first request(s) racing the flag write (and instances within the 60 s cache window) can still return 503 for a new email while an existing one returns 202.

### F-4 Low (to confirm on dev, T061): if the global sign-out fails during a password reset, sessions stay alive and nothing is audited

- **Where**: `services/api/src/identity/triggers/post-confirmation.ts:61-64`. `adminUserGlobalSignOut` runs first and throws on failure, before `bumpTokensValidAfter`, the email and the audit entry.
- **Issue**: the test "[FR-009] a sign-out failure propagates (the reset must not silently keep sessions)" assumes that throwing undoes the reset. For `PostConfirmation_ConfirmForgotPassword`, Cognito has most likely already stored the new password when the trigger runs. If so, a Cognito throttling error during sign-out leaves the old refresh tokens and access tokens valid, sends no email and writes no `auth.password.reset` entry, and the client shows an error for a reset that actually worked.
- **Fix (owner: backend-developer)**: first check on dev whether the password change survives a trigger failure. If it does, bump `tokensValidAfter` first (no Cognito dependency), then run the global sign-out with SDK retries. Write the audit entry and send the email even when the sign-out fails, and emit a `ResetSignOutFailed` metric and alarm instead of throwing (or throw only after the epoch bump and the audit entry are written).
- **Status**: fixed in code: `tokensValidAfter` is bumped and `auth.password.reset` audited before `AdminUserGlobalSignOut`; on failure it logs `RESET_SIGN_OUT_FAILED`, emits the `ResetSignOutFailed` metric and rethrows. Still to confirm on dev (T061): whether the password change survives a trigger failure; an alarm on the metric is an infra item.

## Follow-ups for the dev acceptance run (T061)

1. SC-003: lockout of a known and an unknown email after 5 attempts, with the same message.
2. SC-004: after sign-out-all, the second session's access token gets 401 within 30 s and its refresh fails.
3. CL-06: a direct `ResendConfirmationCode` is refused above 5/h by the custom-message trigger.
4. F-1/F-2: `UpdateUserAttributes` and the other self-service calls with a web access token are refused. **Done** (T085, scope-down 6/6).
5. F-4: does the reset survive a post-confirmation failure?
6. 2.8.4: a TOTP code replayed within its 30-s window is refused.
7. CL-04 (R-16): p99 of the sign-up paths (new, existing confirmed, existing unconfirmed) and `SignUpAttemptEmailDeferred` count (tasks.md T061 amendment).

## IAM check on dev (T086, 2026-12-22, read-only, account 704031302855)

- **Permissions boundaries**: `truffe-pet-health-dev-app-permissions-boundary` and `truffe-pet-health-prod-app-permissions-boundary`, default version **v3** each, are identical (statement by statement, keys normalised) to `iam/cdk/app-permissions-boundary-{dev,prod}.json` rendered with `<AWS_ACCOUNT_ID>` = 704031302855. No drift, no `apply-iam.sh` run needed.
- **`truffe-pet-health-dev-api-identity`** (role `TruffePetHealth-Dev-Api-IdentityFunctionServiceRole-*`): trust `lambda.amazonaws.com`, dev boundary attached, managed `AWSLambdaBasicExecutionRole` only. Inline: X-Ray put on `*` (no resource level); `lambda:InvokeFunction` on `identity-signup-replay` (+ versions); DynamoDB Get/Put/Update/Delete/Query on `table/truffe-pet-health-dev-main` (+ indexes); `dynamodb:PutItem` only on `table/truffe-pet-health-dev-audit` (append-only, 7.3.3); seven `cognito-idp:Admin*` actions on the dev pool only, each used by the code (`reauth.ts`, `password.ts`, `mfa.ts`, `cognito.ts`); `ssm:GetParameter` on the exact `email-hmac-key` ARN and `ssm:GetParameters` on two exact messaging parameters. Least privilege: **PASS** (the `audit/index/*` resource on PutItem is inert).
- **`truffe-pet-health-dev-identity-signup-replay`** (role `TruffePetHealth-Dev-Api-SignupReplayFunctionService-*`): trust `lambda.amazonaws.com`, dev boundary attached, `AWSLambdaBasicExecutionRole` only. Inline: X-Ray put; `dynamodb:PutItem`/`UpdateItem` on the dev main table; `cognito-idp:AdminDeleteUser`/`AdminGetUser` on the dev pool (the replay `SignUp` is an unauthenticated API and needs no IAM). No read of the audit table, no SSM. Least privilege: **PASS**.
