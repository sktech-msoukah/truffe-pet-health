# ASVS 4.0.3 Level 2 review: launch readiness LA-09 (T039)

- **Task**: T039 [NFR-009] [NFR-010] [NFR-011] [NFR-013] [NFR-014] · CL-23 · checklist items CHK-LA-09, CHK-I-3, CHK-NFR-013, CHK-NFR-014, CHK-NFR-021
- **Date**: 2027-01-01 · Executor: aws-iam-security-engineer · Branch `011-launch-readiness` at `a288de6`
- **Scope (CL-23)**: V1, V4, V5, V8, V9, V10, V11, V12, V14 assessed for the whole MVP (000 to 011); V2, V3, V7, V13 re-checked against `docs/quality/001-identity-access-i18n-pwa/asvs-l2.md`. Residuals R-01 to R-19 re-confirmed, R-06 and R-13 revisited; 009 I-2, I-4 and 010 I-3 dispositioned.
- **Method**: code and infra read on the branch, earlier reviews as evidence where the code has not changed since (002, 003 ASVS; 004 to 010 security reviews; IAM reconciliations up to 011 T033). Read-only: no code, IAM or AWS change. **No AWS call** (SSO expired): the live checks are in `security-review.md` §6.
- **Status values**: as in 001: **Pass** (incl. Inherited), **Residual** (accepted, listed), **Finding** (needs a fix, routed), **N/A**.
- **Path prefixes**: `S/` = `services/api/src/`, `W/` = `apps/web/src/`, `I/` = `infra/`, `Sh/` = `packages/shared/src/`.
- The 011 code review (findings S-1 to S-9) is in `security-review.md`.

## Verdict: PASS, ASVS L2 met for the MVP with accepted residuals; no open High

| Chapter | Pass | Residual | Finding | N/A |
|---|---|---|---|---|
| V1 Architecture | 10 | 1 (M-1 / ADR-0020) | 0 | 1 |
| V2 Authentication (re-check) | 39 | 6 | 0 | 4 |
| V3 Session (re-check) | 10 | 3 | 0 | 5 |
| V4 Access control | 9 | 0 | 0 | 0 |
| V5 Validation, encoding | 10 | 0 | 0 | 3 |
| V7 Errors, logging (re-check) | 12 | 0 | 0 | 0 |
| V8 Data protection | 9 | 1 (R-05) | 0 | 0 |
| V9 Communications | 3 | 0 | 0 | 1 |
| V10 Malicious code | 5 | 0 | 0 | 1 |
| V11 Business logic | 6 | 2 (R-02, R-04) | 1 (S-1 Medium) | 0 |
| V12 Files | 12 | 0 | 0 | 3 |
| V13 API (re-check) | 9 | 0 | 0 | 1 |
| V14 Configuration | 9 | 0 | 1 (S-2 Low) | 1 |

Findings: **0 High**, 1 Medium (S-1, availability, blocks the prod launch only through OA-5), 1 Low (S-2). R-13 is **closed**; 13.1.5 and 13.2.5 now pass.

## V1 Architecture, design, threat modelling

| ID | Status | Evidence |
|---|---|---|
| 1.1.1-1.1.2 Secure SDLC, threat modelling per feature | Pass | SDD per feature: spec/plan with security sections, IAM pre-check before build and reconciliation after (`docs/quality/00N-*/iam-precheck.md`, `iam-reconciliation.md`), a security review per feature (004 to 011) |
| 1.1.4 Trust boundaries documented | Pass | `docs/architecture/architecture.md`; public routes listed in `PUBLIC_ROUTES` with the authorizer test `api-routes.test.ts` "every route not in PUBLIC_ROUTES gets the authorizer" |
| 1.1.5 / 1.1.6 Central, vetted security controls | Pass | One middleware chain for every route (`S/platform/middleware/index.ts`: auth context, session guard, staff guard, validate (415/400), rate limit, error handler) |
| 1.2.1-1.2.3 Unique low-privilege identities, no shared secrets between components | Pass | One role per Lambda with literal ARNs and `dynamodb:LeadingKeys` conditions, every role under the app permissions boundary (011 T033 §1-3, `ReportsFunctionServiceRole`, `MetricsAggregatorFunctionServiceRole` included); no static credentials, OIDC for CI |
| 1.4.1 Trusted enforcement points | Pass | Server-side only; the web app never decides access |
| 1.4.4 Single vetted access-control mechanism | Pass | `loadOwnedPet` (pets), `USER#<sub>` keys (account data), `staffGuard` (TOTP + live group) |
| 1.5.x Input and output architecture | Pass | Shared Zod schemas (`Sh/api/*`) for requests and responses (`okValidated`, `parseResponseBody`) |
| 1.6.x Key management | Pass | User-content CMK (ADR-0013) via `kms:ViaService`; HMAC keys in SSM SecureString, read by parameter ARN |
| 1.8.1-1.8.2 Data classification and protection levels | Pass | Record of processing / DPIA screening (T052, OA-11 pending owner sign-off); health data handled as sensitive (NFR-020) |
| 1.12.2 User uploads isolated | **Residual (M-1)** | Doc-processor runs untrusted-file parsers in the privileged committer process. ADR-0020 (Proposed): option B for the MVP with compensating controls (ClamAV first, no scripting, size/page caps, 75 s render budget G-1 done, per-prefix writes), option A in v1.1. Accepted only when the owner signs **OA-10** |
| 1.14.x Build/deploy config | Pass | see V14 |
| 1.9.x (mutual TLS between components) | N/A | AWS service endpoints only (SDK over TLS) |

## V2 Authentication (re-check against 001)

No change to the identity code path in 011 except the fail-closed limiter modes (T019) and the 415 guard (T020); the 001 table still holds.

| Item | Result |
|---|---|
| 2.1.x password policy, 2.2.x anti-automation, 2.5.x recovery, 2.8.x TOTP, 2.10.x service auth | Unchanged, **Pass** |
| 2.2.1 anti-automation | Strengthened: sign-up (ip, email) and resend (ip, email) now **fail closed** 503 + `Retry-After: 5` (`S/identity/sign-up.ts:114-115`, `resend-code.ts:27-28`; `rate-limit-modes.test.ts`). R-04 narrowed (see §4) |
| 2.1.7 breached passwords | **Residual R-06**, re-assessed in §4 |
| 2.3.2, 2.5.7, 2.7.2, 2.8.6, 2.1.9 | Residuals R-07 to R-10, R-19 re-confirmed (§4) |

## V3 Session management (re-check against 001)

Unchanged: Cognito JWT bearer, 60 min access, 30-day refresh, session epoch guard on every route including the 011 summary (`reports/handler.test.ts` "[NFR-009] 401 when the session was invalidated") and admin metrics. Residuals R-03, R-05, R-11, R-12, R-15 re-confirmed.

## V4 Access control

| ID | Status | Evidence |
|---|---|---|
| 4.1.1 Enforced at a trusted service layer | Pass | JWT authorizer on every non-public route; `sub` from the token only. 011: `POST /v1/pets/{petId}/summary` is not public (`I/lib/constructs/reports.ts:12`; `reports/handler.test.ts` "401 without a JWT") |
| 4.1.2 Attributes not user-manipulable | Pass | `ownerId` never read from a body; `strictObject` bodies (`SummaryRequestSchema` strict, unknown field → 400) |
| 4.1.3 Least privilege | Pass | T033: `api-reports` reads `USER#*`/`PET#*` on the base table, LSI1, LSI2 only (no GSI, no `IMPORT#`, no write except `RATE#`); `metrics-aggregator` `METRICS#*` + `USER#*` markers only; `api-admin` `METRICS#*`, `AISPEND#*` read-only (FU8-04 closed) |
| 4.1.5 Fail securely | Pass | Ownership: missing, other owner and `deleting` all 404 (`S/platform/ownership.ts`); staff guard failures 404; limiter store down on abusable scopes → 503, never silently allowed |
| 4.2.1 IDOR | Pass | 011: `loadSummaryData` runs `loadOwnedPet(sub, petId)` before every other read, and every later key is `PET#<that petId>` or `USER#<sub>` (`S/reports/data.ts`); test "[NFR-010] 404 for another user or a deleting pet". Earlier features: 003/006/010 reviews. Registries extended (T045) |
| 4.2.2 CSRF | Pass | Bearer in a header, no cookie; CORS explicit origins, `allowCredentials: false` (`I/lib/stacks/api-stack.ts:446-460`) |
| 4.3.1 Admin interfaces MFA | Pass | `GET /v1/admin/metrics` behind `staffGuard` (support, rules-editor, admin; TOTP live) |
| 4.3.2 Directory browsing / metadata | Pass | No listing route; S3 private with BPA |
| 4.3.3 Step-up for sensitive actions | Pass | Password change, MFA disable, account deletion re-authenticated (001/002) |

## V5 Validation, sanitisation, encoding

| ID | Status | Evidence |
|---|---|---|
| 5.1.1 HTTP parameter pollution | Pass | HTTP API payload v2 joins repeated query values; schemas accept a single value |
| 5.1.2 Mass assignment | Pass | `strictObject` everywhere; 011 `SummaryRequestSchema`, `SummaryOwnerSchema` strict |
| 5.1.3 Positive validation | Pass | Enums for language, sections (unique, 1..7), visits period (3/6/12/24/all); `MetricsQuerySchema` + `resolveMonth` range (current + 12) |
| 5.1.4 Structured data typed | Pass | Zod for path, query, body; response schemas for metrics |
| 5.1.5 Redirects | N/A | No server redirect built from input |
| 5.2.1 / 5.2.2 Sanitise untrusted text | Pass | Free text through `sanitiseFeedbackText` (control characters) and code-point bounds; React escapes on output |
| 5.2.4 / 5.2.5 No eval or template injection | Pass | No `eval`/`new Function` in app code (Zod JIT disabled for the CSP, `W/platform/zod-csp.ts`); PDF text drawn by PDFKit as text runs, placeholders filled by a fixed pattern (`pdf/document.ts fillPage`) |
| 5.2.6 SSRF | N/A | No server fetch of a user URL |
| 5.3.1 Output encoding per context | Pass | JSON serialisation; PDF strings via PDFKit (no raw PDF operators from input); no HTML email built from unescaped input (004 review) |
| 5.3.3 XSS | Pass | React, strict CSP without `unsafe-*` (`web-stack.test.ts`) |
| 5.3.4 / 5.3.5 Injection (NoSQL) | Pass | DynamoDB expressions with placeholders only; key segments are validated ids |
| 5.3.7-5.3.10 LDAP, OS, XPath, XML | N/A | Not used |
| 5.5.x Deserialisation | Pass | `JSON.parse` only, inside `parseJsonBody` (400 `invalid_json`); 415 before parsing when the type is not JSON (R-13 closed) |

## V7 Errors and logging (re-check against 001)

| Item | Result |
|---|---|
| 7.1.1 / 7.1.2 No secrets or personal data in logs | **Pass** for 011 (CL-32): `SummaryGenerated { petId, sections, language, bytes, ms }`, `SummaryUnconfirmedRecordSkipped { petId, count }`, `SummaryFailed { code }`; the owner block is never logged; aggregator logs counts, metric names and error names (`metrics/aggregator.ts`). Tests `reports/handler.test.ts` "[NFR-021] …" ×3. Info S-6 (5xx stack kept, no user text expected), S-7 (stream sequence number, not personal data) |
| 7.1.3 Security events | Pass: `RateLimitStoreUnavailable { scope }` (error), `Rate limit exceeded { scope, limit }`, `MetricsViewed { role }` (OQ-11 default, S-8) |
| 7.1.4, 7.2.x, 7.3.x, 7.4.x | Unchanged, **Pass** (generic `{ code, message }` with correlation id; 415/429/503 bodies carry no input) |

## V8 Data protection

| ID | Status | Evidence |
|---|---|---|
| 8.1.1 Sensitive data not cached server-side | Pass | `no-store` on every API response (`S/platform/http.ts baseHeaders`), only the 009 public rules (`public`, ≤ 3600) and 010 coverage (`private, max-age=300`) exceptions, walked by `http.test.ts` "[NFR-010] [I-1] only the travel coverage route sets a private, max-age policy". Summary PDF `no-store` |
| 8.1.2 / 8.1.3 Minimal parameters, no sensitive data in URLs | Pass | Summary options and the owner block travel in the POST body; the URL carries the pet id only |
| 8.1.4 Abnormal request volume | Pass | Per-subject limits (summary 20/h/sub, fail closed); stage throttle (prod 50/100). See S-1 |
| 8.2.1 Anti-caching headers | Pass | as 8.1.1 |
| 8.2.2 Browser storage | **Residual R-05** (tokens in `localStorage`); 011 PDF kept in memory as a `Blob`, object URL revoked on unmount (`W/reports/SummaryResult.tsx`); the service worker caches no API call (`apps/web/vite.config.ts` runtime caching `/config.json` only) |
| 8.2.3 Cleared after session end | Pass | Amplify `signOut()` clears its token storage (001 3.3.1); the summary Blob lives only in component memory |
| 8.3.1 Sensitive data in body or header | Pass | as 8.1.2 |
| 8.3.2 User can delete / export | Pass | 002 export and purge; 011 CL-29 reconciles stuck `deleting` documents daily (T018) |
| 8.3.4 / 8.3.5 Logged access to sensitive data, data inventory | Pass | RoPA (T052, OA-11 pending); summary generation logged with ids only |
| 8.3.7 Encrypted at rest | Pass | DynamoDB AWS-owned encryption, S3 SSE-KMS CMK, SQS SSE (the new `metrics-aggregation-failed` queue SSE-SQS, T033 §2) |
| 8.3.8 Retention | Pass | Rate windows TTL (window + 1 h); `document_rejected` 30-day TTL (CL-30); nothing stored by the summary route (CL-01); metric items hold no personal data |

## V9 Communications

| ID | Status | Evidence |
|---|---|---|
| 9.1.1 TLS for all client connectivity | Pass | CloudFront and the API custom domain TLS 1.2 minimum, HSTS 2 years on the web origin (001 13.2.6); every bucket `enforceSSL` (`I/lib/constructs/buckets.ts:178`, `account.ts:188`, `imports.ts:382`, `malware-scan.ts:346,353`) |
| 9.1.2 / 9.1.3 Strong ciphers and protocols | Pass (Inherited) | AWS-managed security policies (TLS 1.2) |
| 9.2.1-9.2.2 Server-side TLS | Pass | AWS SDK v3 over HTTPS to every service endpoint |
| 9.2.3-9.2.5 Internal mutual auth, revocation | N/A | No internal non-AWS connection |

## V10 Malicious code

| ID | Status | Evidence |
|---|---|---|
| 10.2.1 No phone-home / data collection | Pass | No third-party script or analytics (NFR-021); metrics computed server-side from own data (CL-11 to CL-13) |
| 10.2.3 No back doors, hidden features | Pass | Staff roles are Cognito groups only; no debug route; no seeded account |
| 10.3.1 Update integrity | Pass | PWA updates from own origin with a prompt (FR-039) |
| 10.3.2 Dependency integrity | Pass | `package-lock.json`, Dependabot (`.github/dependabot.yml`), `npm audit --audit-level=high --omit=dev` in CI (`ci.yml:92-93`); every GitHub Action pinned by commit SHA; new 011 packages (`pdfkit` 0.21.0) audited at T002 |
| 10.3.3 Subdomain takeover | Pass | No custom domain record outside the CDK stacks today (CD-7 OFF); re-check the DNS records at the domain go-live (OA-6) |
| 10.2.2 / 10.2.4-10.2.6 Time bombs, logic bombs | N/A | Reviewed code contains none; not mechanically verifiable |

## V11 Business logic

| ID | Status | Evidence |
|---|---|---|
| 11.1.1 Sequential steps | Pass | Import state machine (007), acceptance gate 409 before paid work (summary: "409 when the terms acceptance is pending") |
| 11.1.2 / 11.1.3 Business limits | Pass | Summary 20/h/sub; section and row caps (200 rows, 2,000 chars), 4 MB output guard (503 `summary_too_large`), 12 s render budget (503) |
| 11.1.4 Anti-automation | Pass with **Finding S-1 (Medium)** and **Residuals R-02, R-04** | CL-26 per-scope modes (table test `rate-limit-modes.test.ts`). S-1: the CPU-bound summary route has no route throttle while the account Lambda concurrency quota is 10 (OA-5) |
| 11.1.5 Business-logic limits fail securely | Pass | Cost-bearing scopes fail closed (sign-up, resend, uploads, import submit/retry, feedback, admin AI config, summary); the export gate is DB-enforced and fails as 500 with no work done (S-3, accepted); the Cognito `resend-user` trigger cap fails open (S-4, accepted under R-04) |
| 11.1.6 Time-of-check races | Pass | Conditional writes for the export gate, markers (`attribute_not_exists`), `mVerifiedAt` transaction with `PROFILE` ConditionCheck (`S/metrics/markers.ts`); rate counters atomic `ADD` |
| 11.1.7 Monitoring of unusual activity | Pass | `RateLimitStoreUnavailable`, `Rate limit exceeded`, `SignInLocked`; launch alarms exist as flagged constructs (T031, CD-6 OFF, OA-8) |
| 11.1.8 Configurable alerting | Pass (flagged) | 10 alarms behind config flags, all false (CD-6 decision at the end of the project) |

## V12 Files and resources

Assessed on the 003, 006 and 007 designs (unchanged in 011 apart from CL-29 and CL-30) and on the summary route.

| ID | Status | Evidence |
|---|---|---|
| 12.1.1 Large files | Pass | POST policy `content-length-range` per kind (photos 10 MB, documents and imports per 006/007); summary output capped at 4 MB |
| 12.1.2 Decompression bombs | Pass | 50 MP pixel cap, header-only probe, HEIC `ispe` pre-check (003); PDF page caps (006/007) |
| 12.1.3 Per-user quota | Pass | Upload limits fail closed (sub and ip); per-pet document caps (006) |
| 12.2.1 Content-based type check | Pass | `file-type` magic bytes against an allow-list; declared type ignored |
| 12.3.1 / 12.3.2 No user filename in paths, no traversal | Pass | Server-built keys with validated ULID/GUID segments; summary filename is the constant `health-summary.pdf` (test "[FR-177] the filename never carries the pet name") |
| 12.3.3-12.3.6 RFI, SSRF, command, template via files | N/A | None |
| 12.4.1 Stored outside the web root | Pass | Private buckets (BPA `BLOCK_ALL`, BucketOwnerEnforced, SSE-KMS); no CloudFront path to user content; summary never stored |
| 12.4.2 Antivirus | Pass | ClamAV scan gate before any use (ADR-0009); doc-processor not exempt from the gate |
| 12.5.1 / 12.5.2 Served types, never executed | Pass | Re-encoded renditions with server-set content types; presigned GET with `attachment`; summary `application/pdf` + `attachment` |
| 12.6.1 SSRF allow-list | Pass (N/A in substance) | No server-side fetch of user URLs; Bedrock called with bytes, not URLs |
| 12.1.x for the parser process | see V1 1.12.2 | Residual M-1 / ADR-0020 |
| Orphan cleanup | Pass | Stuck `deleting` documents reconciled daily, ≤ 100 per run (CL-29, T018); `s3:DeleteObject` limited to `vault/*` and `uploads/*/docs/*` (T033 F-2) |

## V13 API (re-check against 001)

| Item | Result |
|---|---|
| 13.1.5 / 13.2.5 Content type enforced | **Pass, R-13 closed** (T020): 415 `UNSUPPORTED_MEDIA_TYPE` for any body without `application/json` (charset allowed), before validation and before the rate limit; bodiless requests unaffected (`S/platform/middleware/validate.ts assertJsonContentType`; `validate.test.ts` "[NFR-009] [R-13] rejects a body sent as text/plain or form data with 415", "rejects a body without any content type", "a request without a body needs no content type", "the 415 comes before any validation issue and never echoes the input"). Presigned uploads go to S3 directly, not through the API |
| 13.1.3 / 13.1.4 Authorization per URI and resource | Pass (see V4) |
| 13.2.1 Methods | Pass: `reports/handler.test.ts` "405 with another method, 404 on an unknown path" |
| 13.2.2 Schema validation | Pass |
| 13.2.3 CSRF | N/A (bearer only) |
| 13.2.6 Transport | Pass |
| Binary response (011) | Pass: only a 200 base64 `application/pdf` keeps its type; error paths are JSON (`withStandardHeaders`) |

## V14 Configuration

| ID | Status | Evidence |
|---|---|---|
| 14.1.1-14.1.3 Repeatable, automated, secure build and deploy | Pass | CDK v2, GitHub Actions with OIDC, no long-lived keys; `permissions: {}` at workflow level and per-job grants in `deploy.yml`; prod only by the owner's `workflow_dispatch` (ADR-0015) |
| 14.1.5 Config integrity | Pass | Committed config validated by a schema (`I/config/schema.ts`), config tests (alarm flags false, reports/metrics bounds) |
| 14.2.1 Components up to date | Pass | Dependabot + `npm audit` high gate; known moderate `aws-cdk-lib` glob/minimatch advisories are build-time only |
| 14.2.2 Unneeded features off | Pass | Cognito Essentials extras off (R-19); no debug routes; `LOG_EVENT=false` |
| 14.2.3 No third-party assets without SRI | Pass | No external asset; fonts vendored (Noto Sans OFL in the reports bundle, own-origin web fonts) |
| 14.2.4-14.2.6 SBOM, trusted sources, sandboxing | Pass | Lockfile, npm registry only; the native parsers are isolated by ADR-0020 (Residual M-1, see V1) |
| 14.3.2 Debug off in prod | Pass | No debug route, the event is never logged (`LOG_EVENT=false`), no stack trace in responses (`error-handler.test.ts` "maps an unknown error to 500 INTERNAL_ERROR without stack or message") |
| 14.3.3 No version disclosure | Pass | Responses carry no server banner from the app; API Gateway headers only |
| 14.4.1 Content-Type with charset on every response | Pass | `application/json` on every response (JSON is UTF-8 by RFC 8259); `application/pdf` on the summary |
| 14.4.2 `Content-Disposition: attachment` for API file responses | Pass | Summary PDF and presigned export/document GETs |
| 14.4.3 CSP | Pass (web) | Strict CSP on the web origin; API responses are data only (optional hardening in S-2) |
| 14.4.4 `X-Content-Type-Options: nosniff` on all responses | **Finding S-2 (Low)** | Set by CloudFront for the web origin only; API responses lack it (`S/platform/http.ts baseHeaders`). Owner: backend-developer, one header + one test |
| 14.4.5 HSTS | Pass | Web origin HSTS 2 years with includeSubDomains |
| 14.4.6 Referrer-Policy | Pass | `strict-origin-when-cross-origin` (web) |
| 14.4.7 Framing | Pass | `frame-ancestors 'none'` + `X-Frame-Options: DENY` (web); API JSON is not framable content |
| 14.5.1 Only needed HTTP methods | Pass | Router 405; CORS method list explicit |
| 14.5.2 Origin header not used for authz | Pass | Bearer only |
| 14.5.3 CORS allow-list | Pass | `allowOrigins` = web origin (+ `http://localhost:5173` in dev only, `I/config/dev.ts:56`; prod `[]`) |
| 14.5.4 Proxy-added headers not trusted | N/A | `sourceIp` comes from API Gateway `requestContext`, not from `X-Forwarded-For` |

## 4. Residuals R-01 to R-19 (re-confirmed 2027-01-01)

| ID | Status 011 | Note |
|---|---|---|
| R-01 | Accepted | Unchanged |
| R-02 | Accepted | Unchanged; WAF still rejected (cost). Reset start has no API route (S-5) |
| R-03 | Accepted | Unchanged |
| R-04 | **Accepted, narrowed** | The API limiter now fails closed on every abusable scope (CL-26, T019). What stays fail-open: the non-abusable scopes (document/import writes, import confirm, travel, rules admin, reads), backed by the stage throttle; the Cognito `resend-user` trigger cap (S-4), bounded by Cognito throttling and the email quota. Re-assess the trigger cap at CD-7 (SES) |
| R-05 | Accepted | Unchanged; the summary PDF is never persisted in the browser |
| R-06 | **Re-accepted** (CD-10 OFF) | Cognito Plus compromised-credential detection ≈ USD 0.02/MAU, ≈ 40/month at 2,000 MAU, breaks NFR-031. Compensating: 12-character minimum, pre-auth lockout (5 then 15 min, known and unknown emails), optional TOTP, per-account limits on password change. A third-party HIBP k-anonymity call breaks NFR-021. **v1.1 option** (owner: se-architect to decide): a server-side check of the new password against a bundled list of the most common breached passwords (for example the top 100,000, about 1 MB, hashed) on sign-up and password change; cost 0, no third party; the direct Cognito reset path (R-01) would stay unchecked |
| R-07, R-08 | Accepted | Unchanged |
| R-09, R-19 | Accepted | Passkeys and refresh-token rotation stay off for the MVP (client and server design needed); candidates for v1.1 |
| R-10 | Accepted | Support path delivered by 002 (FR-192) |
| R-11, R-12 | Accepted | Unchanged |
| R-13 | **Closed** | T020, see V13 |
| R-14 | Accepted | Unchanged |
| R-15 | Accepted | Optional hardening still open (backend-developer) |
| R-16 | Accepted | Watch `SignUpAttemptEmailDeferred` after launch |
| R-17, R-18 | Accepted | Unchanged |

## 5. Carry-overs from 009 and 010

| ID | Disposition | Reason |
|---|---|---|
| 009 I-2 (public rules route shares `api-rules`) | **Accepted** | Router + authorizer + staff guard separate the public read from the staff writes; v1.1 option: a read-only function with `GetItem RULES#` (aws-infrastructure-engineer) |
| 009 I-4 (shared anonymous throttle 5/10) | **Accepted for the MVP** | Availability of a public, non-personal page only; v1.1 option: CloudFront behaviour with a 300 s cache in front of the route (aws-infrastructure-engineer) |
| 010 I-3 (fail-open limits; stale `If-Match` before the limit) | **Closed** (first half, T019) / **Accepted** (second half, CL-26) | Per-scope modes with a table test; the pre-limit 409 path is reads only under the stage throttle |

## 6. Routing of what is open

| ID | Severity | Owner | Blocks |
|---|---|---|---|
| S-1 | Medium | aws-infrastructure-engineer (route throttle + test); owner OA-5 (quota) | prod launch through OA-5, not the PR |
| S-2 | Low | backend-developer (`nosniff` in `baseHeaders` + test) | nothing; recommended before the PR |
| M-1 (ADR-0020) | Medium, residual | owner OA-10 sign-off | prod launch (risk acceptance) |
| R-06 v1.1 option | Info | se-architect | nothing |
| 009 I-2, I-4 v1.1 options | Info | aws-infrastructure-engineer | nothing |
| AWS-side checks A-1 to A-7 | n/a | orchestrator (T058) and owner (OA-1, OA-5, OA-10) | see `security-review.md` §6 |

CHK-LA-09: **met** (ASVS L2 review complete, no open High; R-06, R-13, 009 I-2/I-4, 010 I-3 dispositioned). CHK-I-3: met (modes per scope, 503 + `Retry-After` on the listed scopes; exceptions S-3, S-4, S-5 recorded). CHK-NFR-013, CHK-NFR-014, CHK-NFR-021: met for the 011 functions.
