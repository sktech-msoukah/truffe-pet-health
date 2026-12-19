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
