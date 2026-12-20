# Arbitration: F-2 (Cognito self-service scope) and N1 (orphan confirmed user), feature 001

Date: 2026-12-19. Author: se-architect. Inputs: `asvs-l2.md` F-2, `data-model-review.md` N1, spec CL-09, plan D1/D5/Cost impact, ADR-0010 amendment 2026-12-19, `infra/lib/stacks/auth-stack.ts`, `services/api/src/identity/**`, `apps/web/src/pages/settings/totp.ts`.

## 1. F-2: facts checked (AWS docs, 2026-12-19)

| Fact | Source |
|---|---|
| Access tokens from user-pools API sign-in (SRP via Amplify) carry only `aws.cognito.signin.user.admin`. | Cognito dev guide, "Authorization models for API and SDK authentication" |
| `ChangePassword`, `SetUserMFAPreference`, `DeleteUser`, `GlobalSignOut`, `UpdateUserAttributes`, `GetUser` accept only an **AccessToken**. `AssociateSoftwareToken` / `VerifySoftwareToken` accept an AccessToken **or** a sign-in Session (the Session is only available during an `MFA_SETUP` challenge, so it is not usable for in-app enrolment while MFA is optional). | same page, token-authorized operations table |
| Pre-token-generation **V2** can put `aws.cognito.signin.user.admin` in `scopesToSuppress`; the docs say this "prevents API requests by the user to read and modify their own profile with the Amazon Cognito user pools API". The trigger also runs on `TokenGeneration_RefreshTokens`, so refreshed tokens stay scoped down. `callerContext.clientId` lets the function scope down the web client only. | Cognito dev guide, "Pre token generation Lambda trigger" |
| V2/V3 events need **Essentials or Plus**. A Lite pool created after 2024-11-22 gets V1 only (ID token). Access-token customisation is included in the Essentials MAU price. | same page; Cognito pricing |
| Pricing: 10,000 MAU/month free per **account** for **Lite and Essentials** (does not expire with the 12-month tier; Plus has no free tier). Above that: Lite USD 0.0055/MAU, Essentials USD 0.015/MAU, Plus USD 0.020/MAU. dev and prod share one account (ADR-0016), so they share the 10k allowance. | Cognito pricing page |
| Refresh-token rotation is **Essentials-only**. Option (c) cannot include it on Lite. | Cognito pricing feature table |
| Managed login / OAuth code flow issues only the requested scopes (the web client allows `openid email profile`, not the admin scope). That would close F-2 on Lite, but sign-in would move to Cognito-hosted pages. | Cognito dev guide; `auth-stack.ts` comment (OAuth kept for later) |
| User-pool API calls, including token-authorized ones, are CloudTrail **management events**. The record holds the user `sub` (`additionalEventData.sub`), not the username, and tokens are hidden. EventBridge receives `AWS API Call via CloudTrail` only when a **trail is logging**. Write events match a rule in the default `ENABLED` state. Delivery is best effort. | Cognito "Logging with CloudTrail"; EventBridge "AWS service events delivered via CloudTrail" |
| The project has no CloudTrail trail today (only mentioned in `nag-suppressions.ts` and `iam/README.md`). | grep of `infra/`, `iam/` |

## 2. F-2: options

| | (a) Essentials + pre-token V2 scope-down | (b) Lite + CloudTrail → EventBridge → Lambda detect-and-notify | (c) Accept residual, 15-min access token |
|---|---|---|---|
| Closes the bypass | **Yes, prevents it.** A stolen web access token is refused by every self-service API. | No. It detects after the fact (best effort, about 1 to 5 min) and can then sign out everywhere and email. A deleted user or a replaced TOTP is already done. | No. It only shortens the window. The refresh token (Amplify default storage, same exposure as the access token under XSS) still mints new access tokens. |
| CL-09 / ASVS 2.2.3, 2.5.5 | Pass | Partial (notifies, cannot prevent) | Fail, carried as residual |
| Side benefits | Refresh-token rotation, password-reuse prevention and passkeys become available (residual R-09 can be reopened later) | Account-wide audit trail (useful for the security baseline anyway) | none |
| Fixed cost | 0 | about USD 0.05 to 0.20/month (trail S3 storage; first management-event copy free; EventBridge AWS-service events free; Lambda inside the free tier) | 0 |

Monthly Cognito cost (one account, dev + prod MAU summed against the shared 10k allowance; Lambda for the trigger stays inside the always-free 1M requests up to about 15k MAU, then under USD 0.50):

| Total MAU | Lite (today) | Essentials (a) | Delta (a) | (b) | (c) |
|---|---|---|---|---|---|
| dev only (< 50) | 0 | 0 | 0 | +0.05 to 0.20 | 0 |
| 1,000 | 0 | 0 | 0 | +0.05 to 0.20 | 0 |
| 10,000 | 0 | 0 | 0 | +0.10 to 0.30 | 0 |
| 20,000 | 55.00 | 150.00 | **+95.00** | +0.20 to 0.50 | 0 |

Rejected: managed login (zero cost, but rewrites the US-002/US-003 sign-in, lockout and MFA UX onto Cognito-hosted pages, loses the FR/EN copy and accessibility control of NFR-021/022, and adds redirect handling in the PWA). Too much scope for 001.

## 3. F-2: decision

**Recommend (a).** It is the only option that removes the bypass instead of observing it. It costs nothing up to 10,000 total MAU and +USD 0.0095/MAU above that (+USD 95/month at 20k). It also makes CL-09 fully server-authoritative, because MFA enable now needs password re-authentication too.

**Owner approval needed: YES.** This is not a stack deviation: it stays on Cognito and is the 000 default plan (Essentials). It is a **cost decision**, because it reverses plan D1 / ADR-0010 amendment item 1 and changes SC-008's "no paid Cognito feature" wording. If the owner declines, fall back to **(b) + (c)** and record F-2 as residual R-15, to be revisited before prod.

Design for (a):
- Trigger `services/api/src/identity/triggers/pre-token.ts`, V2. If `callerContext.clientId === WEB_CLIENT_ID`, `accessTokenGeneration.scopesToSuppress = ['aws.cognito.signin.user.admin']`. The server client is left unchanged: it is reachable only through IAM `AdminInitiateAuth`, so its 5-min tokens keep the scope for server-side calls.
- **Password change** (`POST /v1/me/password`, contract unchanged): the server re-authenticates with `AdminInitiateAuth` on the server client. Either tokens or a `SOFTWARE_TOKEN_MFA` challenge prove the current password; `NotAuthorizedException` maps to `INVALID_CREDENTIALS`. Then `AdminSetUserPassword(Permanent=true)`, revoke any server tokens, email, audit. The caller's token is no longer passed to `ChangePassword`.
- **MFA enable** replaces `POST /v1/me/mfa/sync`:
  - `POST /v1/me/mfa/setup {password}`: re-authenticate (no MFA yet, so tokens come back), `AssociateSoftwareToken(serverAccessToken)`, revoke, return `{ secret }`. The QR code is still built locally.
  - `POST /v1/me/mfa/enable {password, code}`: re-authenticate, `VerifySoftwareToken`, `AdminSetUserMFAPreference(TOTP preferred)`, revoke, update `PROFILE.mfaEnabled`, audit, email.
  - The web form keeps the password in memory between the two calls (typed once).
- **MFA disable** is unchanged (it already uses the server client and `AdminSetUserMFAPreference`).
- **Web (Amplify v6)**:
  - Remove `setUpTOTP`, `verifyTOTPSetup`, `updateMFAPreference`, `fetchMFAPreference` and `fetchUserAttributes` (all would now fail).
  - Read the email from `fetchAuthSession().tokens.idToken.payload.email` or `GET /v1/session`, and the MFA state from `PROFILE.mfaEnabled` (session).
  - Sign-out-all already goes through `POST /v1/me/sign-out-all`. Never call `signOut({ global: true })`.
  - Plain `signOut()` (RevokeToken, refresh-token auth), `signIn`, `confirmSignIn` (Session), `fetchAuthSession` and refresh are unaffected.
- Cross-slice note for 002: account deletion must use `AdminDeleteUser` server-side. The client `deleteUser()` will fail by design.

## 4. F-2: tasks (if (a) is approved)

| ID | Task | Owner |
|---|---|---|
| A1 | ADR-0010 amendment 2 (Essentials restored, D1 reversed, scope-down); plan D1/D5/Cost impact, SC-008 wording, CL-09; openapi (`/me/mfa/setup`, `/me/mfa/enable`, remove `/me/mfa/sync`); tasks.md entries | se-architect |
| A2 | `featurePlan: ESSENTIALS`; pre-token trigger with `LambdaVersion.V2_0` and env `WEB_CLIENT_ID`; `auth-stack.test.ts` assertions | aws-infrastructure-engineer |
| A3 | Add `cognito-idp:AdminSetUserPassword` for `api-identity` (no IAM needed for the token-authorized calls); check boundary headroom; update `iam/` JSON | aws-iam-security-engineer |
| A4 | `pre-token.ts` and tests (web client suppressed, server client untouched, refresh source) | backend-developer |
| A5 | `password.ts` re-auth + `AdminSetUserPassword`; `mfa.ts` setup/enable, remove sync; unit tests | backend-developer |
| A6 | `totp.ts`, `MfaSetup.tsx`, security settings: server endpoints, ID-token email, no `fetch*` / `global` calls; component tests | frontend-developer |
| A7 | Dev acceptance: with a web access token, `SetUserMFAPreference`, `ChangePassword`, `DeleteUser`, `GlobalSignOut`, `AssociateSoftwareToken` and `UpdateUserAttributes` all return `NotAuthorizedException`; enable/disable/change-password flows send email and audit | integration-tester |

If declined, use (b) + (c) instead:
- aws-infrastructure-engineer: a trail limited to management events, with an S3 bucket and lifecycle.
- backend-developer: an EventBridge rule on `cognito-idp.amazonaws.com` `eventName` in [SetUserMFAPreference, AssociateSoftwareToken, VerifySoftwareToken, ChangePassword, DeleteUser, GlobalSignOut, UpdateUserAttributes], plus a Lambda that runs `AdminUserGlobalSignOut`, bumps `tokensValidAfter`, emails and audits. Move the server password path to `AdminSetUserPassword` so that any token-authorized event is client-originated.
- aws-infrastructure-engineer: set `TOKEN_VALIDITY.access` to 15 min.
- aws-iam-security-engineer: IAM changes for the above.
- se-architect: record R-15.

## 5. N1: decision

The constraint is FR-003: consents must be recorded before the account is used. A user who is `CONFIRMED` without a PROFILE has not used the account yet. **Recovery at first sign-in** therefore satisfies FR-003 and reuses the existing `TERMS_ACCEPTANCE_REQUIRED` error code (already in `packages/shared/src/errors.ts` and the 001 openapi), which 002's FR-029 gate will also use.

Rejected alternatives:
- Deleting or disabling the Cognito user in post-confirmation: racy inside the trigger, and it leaves the email blocked (`UsernameExists`) or the user confused.
- Silently creating a profile without consents: violates FR-003.

| ID | Task | Owner |
|---|---|---|
| N1-a | `post-confirmation.ts`: call `getProfile(sub)` first (retry: info log, return). On a genuine miss: `warn` `SIGNUP_RECORD_MISSING` (no PII). Ships together with C1 (expired pending items are treated as absent). | backend-developer |
| N1-b | Session guard: missing PROFILE with an otherwise valid access token → **403 `TERMS_ACCEPTANCE_REQUIRED`** (instead of 401) on every route except the new `POST /v1/me/consents`. `status !== active` and `tokensValidAfter` stay 401. | backend-developer |
| N1-c | `POST /v1/me/consents {acceptTerms, acceptPrivacy, age15, language}` (same Zod rules as sign-up): `AdminGetUser(sub)` for the email → HMAC, then `createProfileWithConsents` with `acceptedAt = now` and the current legal versions; idempotent on `ConditionalCheckFailed`; audit `auth.consents.recorded` (new action). Unit tests. | backend-developer |
| N1-d | Web: on `TERMS_ACCEPTANCE_REQUIRED` after sign-in, route to a consent screen that reuses the sign-up consent fields, then retry the session call; FR/EN keys; component test | frontend-developer |
| N1-e | openapi path, `checklists/requirements.md` FR-003 line, data-model note (profile created by recovery), tasks.md | se-architect |
| N1-f | Acceptance: confirm a user whose `SIGNUP#` was deleted → sign in → consent screen → profile with 3 consents → app usable | integration-tester |
