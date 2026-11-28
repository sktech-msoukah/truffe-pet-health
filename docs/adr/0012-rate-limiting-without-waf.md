# 0012. Rate limiting: API Gateway throttles + application counters in DynamoDB; AWS WAF optional for prod

- **Status**: Accepted for the application-level design. AWS WAF: Rejected for now (owner decision 2026-11-28, revisit if abuse appears)
- **Date**: 2026-11-28
- **Requirements**: NFR-011, FR-004, FR-008, FR-022, FR-148, NFR-031

## Context

NFR-011 requires rate limits per account **and per network origin** on sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback, and mitigation of automated sign-up abuse **without third-party tracking** (no reCAPTCHA). The API Gateway HTTP API offers stage and route throttles but no per-client limits and no WAF integration. Sign-in and password reset go directly to Cognito.

## Options considered

| Option | Per-account | Per-IP | Cost per month |
|---|---|---|---|
| **A. Route throttles + app counters (DynamoDB fixed windows with TTL, keyed by `sub` and by source IP /24 or /64) + Cognito lockout triggers + HMAC-gated sign-up** | yes | yes on API routes; Cognito's own protections for direct Cognito calls | ≈ $0 |
| B. A + AWS WAF on CloudFront (API proxied under `/api/*`) with rate-based rules | yes | yes, including the edge | ≈ $8-9 per env (web ACL $5 + rules $1 each + requests) |
| C. Switch to the REST API + WAF + usage plans | yes | yes | REST is about 3.5x the HTTP API request price, plus WAF |

## Decision

- **A** for the MVP. A `rateLimit({ key: 'ip' | 'sub', limit, windowSec })` middleware covers the public sign-up and resend routes (per IP and per email hash), uploads, imports, exports (1 per 24 h, FR-022), and feedback. Exceeded limits return 429 `RATE_LIMITED` with `retryAfter`.
- **B (AWS WAF, prod only)** was proposed as an optional hardening step (≈ $8-9/month) and **rejected by the owner for the MVP**. No WAF resources are created and the config has no WAF flag. Revisit if abuse appears (sign-up spam, credential stuffing visible in the audit metrics); adding a CloudFront web ACL later needs no API change.

## Consequences

- The counters are cheap writes on the main table (on-demand in prod).
- Direct Cognito endpoints (InitiateAuth, ForgotPassword) are protected by Cognito's built-in throttling and the lockout triggers only. That residual risk is accepted for the MVP.

## Owner decision (2026-11-28)

No AWS WAF in the MVP. Application-level rate counters only.
