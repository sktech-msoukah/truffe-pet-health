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
