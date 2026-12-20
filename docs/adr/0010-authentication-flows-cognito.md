# 0010. Authentication flows: Cognito Essentials with a custom FR/EN UI, server-gated sign-up and trigger-based lockout

- **Status**: Accepted (default stack: Cognito User Pool)
- **Date**: 2026-11-28
- **Requirements**: FR-001 to FR-015, FR-018, FR-023, FR-031, FR-190, FR-215, NFR-009, NFR-011, NFR-014, NFR-015, NFR-031

## Context

The product needs:
- sign-up that records Terms/Privacy versions, the age declaration and the language before the account exists (FR-003, FR-006);
- a neutral response for existing emails, plus an informational email to the real owner (FR-005);
- a password rule of "≥ 12 characters, at least one letter and one digit" (FR-002);
- a 15-minute throttle after 5 consecutive failures (FR-008);
- a 30-day session with ≤ 1 h access credentials and revocation (FR-011, NFR-015);
- TOTP MFA, mandatory for staff (FR-013, FR-014);
- full FR/EN branding;
- later, native apps signing into the same account (FR-210).

## Options considered

| Option | Notes |
|---|---|
| Cognito managed login (Hosted UI) | quick, but limited control over consent checkboxes, neutral sign-up and the FR/EN copy; FR-005 is not achievable (SignUp reveals existing users) |
| **Custom UI with Amplify Auth v6 (SRP) + a public `POST /v1/auth/sign-up` endpoint + Cognito triggers** | full UX control, FR-005 achievable server-side, works in Capacitor |
| Cognito Plus tier (threat protection, adaptive auth) | about $0.02/MAU: ≈ $40/month at month 12, which breaks NFR-031 |
| Own auth server | against the default stack, high risk |

## Decision

- **Sign-up** goes through `POST /v1/auth/sign-up` (public, per-IP and per-email rate limits). It validates with Zod (email, the password rule including "one letter", consents, age ≥ 15, locale) and calls Cognito `SignUp` with client metadata carrying the consent versions and an **HMAC token**. On `UsernameExistsException` it returns the same 202 response and sends the informational email (FR-005). The **pre sign-up trigger** rejects any SignUp without a valid HMAC token, so the Cognito API cannot be used directly to bypass consent.
- **Lockout**: the pre-auth trigger counts attempts since the last success (`LOCKOUT#<sub>`, atomic) and denies for 15 minutes from the 5th; the post-auth trigger resets the count. This is on top of Cognito's built-in exponential lockout. Sign-in attempts and successes are audit-logged (NFR-014). Unknown users get Cognito's generic error (`PreventUserExistenceErrors`).
- **Tokens**: access/ID 60 min, refresh 30 days, revocation on. The API middleware's **session epoch** (`tokensValidAfter` and status on the user item) rejects tokens issued before a global sign-out, a password reset or a deletion.
- **MFA**: TOTP optional for users. For staff, the back-office middleware checks group membership **and** an enabled TOTP via `AdminGetUser` (5-min cache), and answers 404 otherwise (FR-014, FR-190). The UI guides staff to enable MFA.
- **Emails**: the Cognito custom message trigger renders the FR/EN templates, sent through SES (once the domain is verified). The post-confirmation trigger handles reset follow-ups (global sign-out + security email).
- **Re-authentication for sensitive actions** (deletion FR-023, email change FR-018): the client re-runs SRP (with MFA if enabled). The server requires `auth_time` ≤ 5 minutes.
- **Clients**: `web` now; `mobile` in v2 (separate public client, deep-link callbacks). OAuth code + PKCE is configured on `web` for future managed or social login, but not used in the MVP.

## Consequences

- An abandoned sign-in attempt counts as a failure for the lockout (accepted, documented in spec 001).
- "Too many attempts" can only appear for existing accounts, because Cognito does not run triggers for unknown users. Mitigation: generic wording and per-IP limits (ADR-0012).
- If Cognito pricing changes, or the Plus tier becomes cheap, revisit using its threat protection.

## Amendment (2026-12-19, spec 001)

Decided in `specs/001-identity-access-i18n-pwa/plan.md` (D1 to D5). Still the default stack (Cognito User Pool); no deviation.

1. **Feature plan: Lite instead of Essentials.** Every MVP FR is met on Lite (password sign-in, TOTP MFA, all Lambda triggers, token revocation, `PreventUserExistenceErrors`). Essentials-only features (email/passwordless/passkey MFA, password-reuse prevention, access-token customisation, refresh-token rotation, managed-login visual editor) are not needed by any MVP FR. Both plans share the always-free 10,000 MAU per account (not tied to the 12-month free tier); above it Lite is USD 0.0055/MAU and Essentials USD 0.015/MAU. In-place tier update, no pool replacement. Reopen with a new amendment if a later slice needs access-token customisation.
2. **Sign-up gate: nonce instead of HMAC token.** `POST /v1/auth/sign-up` writes a pending sign-up item keyed by the email HMAC (consents, age, language, a random nonce) before calling `SignUp` with the nonce in `ClientMetadata`; the pre sign-up trigger accepts only a fresh matching nonce. Same guarantee, no extra secret (subkeys derived with HKDF from the existing `api/email-hmac-key`).
3. **Unknown-user lockout.** With `PreventUserExistenceErrors = ENABLED`, Cognito invokes the pre-authentication trigger for unknown users with `userNotFound = true`. The trigger counts those attempts by email HMAC, so "too many attempts" appears for unknown emails too. The residual existence leak in the Consequences above is removed.
4. **Explicit, server-authoritative security endpoints** replace the generic `POST /v1/me/security-events`: `POST /v1/me/password` (server calls `ChangePassword` with the caller's token, checks the "one letter" rule, emails), `POST /v1/me/sign-out-all`, `POST /v1/me/mfa/sync` (after the client enables TOTP; the server reads `AdminGetUser`), `POST /v1/me/mfa/disable` (password + code re-verified through a dedicated server app client with `ADMIN_USER_PASSWORD_AUTH`, then `AdminSetUserMFAPreference`).
5. **Email without a domain**: Cognito messages use `COGNITO_DEFAULT` (50 emails per day **per account**, shared by dev and prod, reset 09:00 UTC, not adjustable), which is fine for dev; app emails use the SES fallback identity in sandbox. With a domain, the 000 switch moves Cognito to `withSES` with no code change. Email MFA is not used (Essentials-only, and it requires SES).

## Amendment 2 (2026-12-20, spec 001, owner decision on ASVS finding F-2)

Inputs: `docs/quality/001-identity-access-i18n-pwa/asvs-l2.md` (F-2), `docs/quality/001-identity-access-i18n-pwa/arbitration-f2-n1.md` (option (a)). Owner decision 2026-12-20: option (a) accepted with its cost. Still the default stack (Cognito User Pool), no deviation. **Item 1 of the 2026-12-19 amendment is reversed; items 2, 3 and 5 stand; item 4 is replaced as below.**

1. **Feature plan: Essentials again (reverses amendment 1, item 1).** Reason: F-2. An access token from SRP sign-in carries `aws.cognito.signin.user.admin`, which lets anyone holding it call Cognito self-service APIs directly (`ChangePassword`, `SetUserMFAPreference`, `AssociateSoftwareToken`/`VerifySoftwareToken`, `GlobalSignOut`, `DeleteUser`, `UpdateUserAttributes`). That skips the server-authoritative security actions, their emails and their audit entries (ASVS 2.2.3, 2.5.5, 3.7.1). Only access-token customisation (pre-token generation event **V2_0**) removes that scope, and it needs Essentials or Plus.
   - **Cost**: Lite and Essentials share the always-free 10,000 MAU per account (dev + prod together, ADR-0016). Above that, Essentials costs USD 0.015/MAU against USD 0.0055 for Lite: **+USD 95/month at 20,000 MAU**, 0 up to 10,000. Access-token customisation is included in the Essentials MAU price. The update is in place (`UserPoolTier`), with no pool replacement.
2. **Pre-token-generation trigger** `truffe-pet-health-<env>-cognito-pre-token` (`LambdaVersion: V2_0`). For **every app client except the server client**, it sets `response.claimsAndScopeOverrideDetails.accessTokenGeneration.scopesToSuppress = ['aws.cognito.signin.user.admin']`. It runs on every token issue, including `TokenGeneration_RefreshTokens`, so refreshed tokens stay scoped down. It is an allow-list (only the server client keeps the scope), so the v2 `mobile` client is scoped down by default.
   - **Lookup**: the server client id is read from SSM (`/truffe-pet-health/<env>/auth/server-client-id`, written by the Auth stack, cached 5 min). An env var would create a pool → Lambda → client → pool cycle (plan D7).
   - **Fail-closed**: if the lookup fails, the trigger still suppresses the scope. It never throws, so sign-in never breaks.
   - **Server client**: it is reachable only through IAM-signed `AdminInitiateAuth` from `api-identity`, so its 5-minute tokens keep the scope for server-side token-authorised calls.
3. **Security endpoints (replaces amendment 1, item 4).** Every self-service change to an authentication factor now goes through `api-identity`. The server re-authenticates the user with `AdminInitiateAuth` (`ADMIN_USER_PASSWORD_AUTH`) on the server client.
   - `POST /v1/me/password`: the re-authentication proves the current password, whether it returns tokens or a `SOFTWARE_TOKEN_MFA` challenge. Then `AdminSetUserPassword (Permanent=true)`, `RevokeToken` on any server refresh token, the security email and the audit entry. `ChangePassword` is no longer called: it would need an admin-scoped access token, which an MFA user's re-authentication does not return without a code.
   - `POST /v1/me/mfa/setup {password}`: re-authenticate (tokens are returned, because MFA is off), `AssociateSoftwareToken(serverAccessToken)`, revoke, return the secret. The client builds the QR code locally.
   - `POST /v1/me/mfa/enable {password, code}`: re-authenticate, `VerifySoftwareToken`, `AdminSetUserMFAPreference` (TOTP enabled and preferred), revoke, `PROFILE.mfaEnabled = true`, audit and email.
   - `POST /v1/me/mfa/disable` and `POST /v1/me/sign-out-all` are unchanged. `POST /v1/me/mfa/sync` is removed.
4. **Web client (Amplify v6)**: it uses only `signIn`, `confirmSignIn`, `confirmSignUp`, `resetPassword`, `confirmResetPassword`, `signOut()` (local sign-out plus `RevokeToken`, which is authorised by the refresh token), `fetchAuthSession` (refresh is authorised by the refresh token), `getCurrentUser` (decodes the local tokens) and `Hub`. These calls would now fail by design: `fetchUserAttributes`, `updateUserAttributes`, `setUpTOTP`, `verifyTOTPSetup`, `updateMFAPreference`, `fetchMFAPreference`, `updatePassword`, `deleteUser` and `signOut({ global: true })`. The email comes from the ID token, and the MFA state comes from `GET /v1/me/session`.
5. **Consequences**:
   - Refresh-token rotation, password-reuse prevention and passkeys become available. They are not enabled by 001 (residual R-09 may be reopened later).
   - Slice 002 must do the email change (FR-018) and the account deletion (FR-023) server-side (`AdminUpdateUserAttributes` with the verification code checked through a server-client token, and `AdminDeleteUser`). The client-side `UpdateUserAttributes` and `deleteUser()` are refused.
   - Every server re-authentication goes through the pre-auth and post-auth triggers. It counts toward the lockout, and a successful one is audited as `auth.signin.success`. That is accepted, because it is a real password check.
   - SC-008 now reads "no SMS, WAF, Plus tier or threat protection; Essentials only for access-token customisation".
