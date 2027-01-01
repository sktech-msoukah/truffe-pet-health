# Security review: 011-launch-readiness (T039)

Date: 2027-01-01 · Executor: aws-iam-security-engineer · Branch `011-launch-readiness` at `a288de6` · Requirements: NFR-009, NFR-010, NFR-011, NFR-013, NFR-014, NFR-021

Scope: the 011 code (`services/api/src/reports/**`, `metrics/**`, `admin/metrics.ts`, `platform/middleware/rate-limit.ts`, `platform/middleware/validate.ts`, `platform/http.ts`), the web side of the summary (`apps/web/src/reports/**`, `vite.config.ts` service worker), the 011 infra constructs (`infra/lib/constructs/reports.ts`, `api-stack.ts` CORS) and the IAM result of T033 (`iam-reconciliation.md`). Read-only: no code, no IAM file and no AWS resource was changed. **No AWS call** (SSO session expired): the AWS-side checks are listed in section 6.

The ASVS 4.0.3 L2 checklist (LA-09, CL-23) is in `asvs-l2.md` next to this file.

## Verdict: PASS, no open High

| Severity | Count | IDs |
|---|---|---|
| High | 0 | |
| Medium | 1 | S-1 (summary route availability under the 10-concurrency account quota) |
| Low | 2 | S-2 (no `nosniff` on API responses), S-3 (export request fails as 500, not 503) |
| Info / accepted | 6 | S-4 to S-9 |

Carry-overs closed or accepted: 010 I-3 **closed** (T019), 009 I-2 **accepted**, 009 I-4 **accepted** (v1.1 proposal), R-13 **closed** (T020), R-06 **re-accepted** (CD-10 OFF), 006 M-1 **linked to ADR-0020** (Proposed, owner sign-off OA-10).

## 1. 011 specifics (task T039 list)

| Item | Result | Evidence |
|---|---|---|
| Binary response headers | PASS | `reports/handler.ts`: `content-type: application/pdf`, `content-disposition: attachment; filename="health-summary.pdf"` (constant, no pet name), `cache-control: no-store`. `platform/http.ts withStandardHeaders` keeps `application/pdf` only for a 200 base64 body; every other response is forced back to JSON + `no-store`. Tests: `handler.test.ts` "[US-059] [FR-177] [FR-180] renders a real PDF as a base64 binary response with the contract headers", "[FR-177] the filename never carries the pet name". Missing `x-content-type-options: nosniff`: S-2 |
| No storage | PASS | The route writes only the `RATE#` window (`UpdateItem`); no S3, no `SummaryJob` item (CL-01). IAM has no S3 and no `PutItem` (T033 §1). Web: the PDF is a `Blob` with an object URL revoked on unmount (`SummaryResult.tsx`), shared as a `File` through `navigator.share`; the service worker caches no API call (`vite.config.ts` runtime caching matches `/config.json` only) |
| IAM leading keys | PASS | T033 §1-2 on the synthesised templates: `ReportsRead` `GetItem`/`Query` on the table, `index/LSI1`, `index/LSI2` with `LeadingKeys [USER#*, PET#*]` (no GSI, no `IMPORT#`, `BatchGetItem` removed by L-1); `ReportsRate` `UpdateItem` `RATE#*` only; `metrics-aggregator` `METRICS#*` and `USER#*` only; boundary on both roles |
| Ownership (NFR-010) | PASS | `loadSummaryData` calls `loadOwnedPet(sub, petId)` first (strongly consistent, 404 for another owner, missing or `deleting`); the later reads use that `petId` and the caller's `sub` only. Rate limit runs before ownership, so the 404 leaks nothing and costs the caller a window. Test "[NFR-010] 404 for another user or a deleting pet (ownership)". Staff never reach pet data: `api-reports` has no staff route, `admin/metrics.ts` reads `METRICS#*`, `CONFIG#`, `AISPEND#` only (T033 §3) |
| Owner block never logged | PASS | `owner.name`/`owner.phone` are validated (`SummaryOwnerSchema`, strict, sanitised, 80/30 code points), rendered into the PDF and never stored. Logs: `SummaryGenerated { petId, sections, language, bytes, ms }`, `SummaryUnconfirmedRecordSkipped { petId, count }`, `SummaryFailed { code }`; validation errors carry `{ path, code }` only; the event is never logged (`LOG_EVENT=false`). Tests "[NFR-021] SummaryGenerated carries ids, sections, language, bytes and ms only", "SummaryFailed carries the error code only". Residual: S-6 |
| Metrics privacy (NFR-021) | PASS | Keys are built from a catalogue name and a closed-enum dimension only (`metrics/rules.ts incrementKey`, `isValidMetricDimension`); an unknown name is logged `MetricUnknown` and never written. Markers live in the user's own `COUNTERS` item (purged with the account, invariant 6). `admin/metrics.ts` returns aggregates only, validated by `MetricsResponseSchema`; no third-party analytics (CSP and no script origin, unchanged). Direct counters (`metrics/direct.ts`) never throw and write no id |
| Fail-closed scopes (CL-26) | PASS with S-3, S-4, S-5 | `rate-limit.ts` 503 `SERVICE_UNAVAILABLE { reason: rate_limit_store_unavailable }` + `Retry-After: 5`, log `RateLimitStoreUnavailable { scope, errorName }`. Closed: sign-up (ip, email), resend (ip, email), document upload (sub, ip), photo upload, import upload (sub, ip), import submit/retry, feedback create (sub, ip), admin AI config, summary PDF. Table test `rate-limit-modes.test.ts` with a source scan that keeps the closed set complete |
| ADR-0020 linkage | Linked, pending owner | `docs/adr/0020-doc-processor-parser-isolation.md` is **Proposed** (option B for the MVP with compensating controls, option A in v1.1). 006 M-1 stays Medium, accepted only once the owner signs OA-10. G-1 (render budget) is done (T018) |

## 2. Findings

### S-1 Medium: the summary route can use a large share of the 10-concurrency account quota

- **Where**: `infra/lib/constructs/reports.ts` (1,024 MB, 15 s timeout, no route throttle, no reserved concurrency); the only per-route throttle in config is the public rules route (`infra/config/shared.ts:94`). Account quota is 10 until OA-5 (FU6-05, ADR-0019).
- **Issue**: the render is CPU-bound and may take up to the 12 s budget. The per-account limit is 20/h, but a few accounts (or one account with a burst of concurrent requests, all counted in the same window) can keep several environments busy for 12 s each. With a 10-concurrency account quota shared by every API function, dev and prod (ADR-0016), this throttles the whole API for other users. No data exposure.
- **Fix (owner: aws-infrastructure-engineer)**: add a route throttle on `POST /v1/pets/{petId}/summary` in the stage `RouteSettings` (for example rate 2 / burst 4, same pattern as `PUBLIC_RULES_THROTTLE`, with an `api-stack.test.ts` assertion). **And (owner, OA-5)**: raise the Lambda concurrency quota before the prod launch; then consider reserved concurrency for `api-reports` (e.g. 3) in the config PR of OA-5. Not blocking the slice merge; blocking the prod launch unless OA-5 is done.

### S-2 Low: API responses carry no `x-content-type-options: nosniff` (ASVS 14.4.4)

- **Where**: `services/api/src/platform/http.ts baseHeaders` (only `content-type`, `cache-control`, `x-correlation-id`). CloudFront sets `nosniff` for the web origin only (`web-stack.ts`); the HTTP API has no header policy.
- **Risk**: very low (bearer-token API, POST-only PDF with `attachment`, JSON everywhere, CORS to the web origin only), but the ASVS control fails, and the new binary response is the first non-JSON body.
- **Fix (owner: backend-developer)**: add `x-content-type-options: nosniff` (and, optionally, `content-security-policy: default-src 'none'; frame-ancestors 'none'` for 14.4.3 / 14.4.7) to `baseHeaders`, so `withStandardHeaders` applies it to every response, including the 415/429/503 paths; one `http.test.ts` case. One-line change, recommended before the PR.

### S-3 Low: the export request fails as 500, not 503 + `Retry-After`

- **Where**: `services/api/src/account/exports.ts:148-252` (no `rateLimit` option; the 24 h gate is a conditional write on the export gate item).
- **Assessment**: effectively **fail closed**: a DynamoDB failure on the gate write throws before the worker invoke, so no export is built (no cost). Only the status differs from CL-26 (500 `INTERNAL_ERROR` instead of 503 with `Retry-After`). The test "[NFR-011] exports (DB-enforced, fails as 500) … are documented exceptions" pins the design.
- **Disposition**: **accepted**. Optional hygiene (owner: backend-developer): map a non-conditional error of the gate write to `ServiceUnavailableError` so the client retries; se-architect records the exception in the CL-26 table.

### S-4 Info (accepted): the Cognito `resend-user` cap fails open

- **Where**: `services/api/src/identity/triggers/custom-message.ts:58-67` (`RESEND_USER_LIMIT_UNAVAILABLE` warning, email still sent).
- **Assessment**: the API resend route is fail closed (`resend-ip`, `resend-email`). The trigger cap only protects direct `ResendConfirmationCode` calls (R-02). During a DynamoDB outage those calls are still bounded by Cognito's own throttling and by the email quota of the Cognito default sender (50/day per account, cost 0); failing closed there would block every verification and reset email during the outage. Part of residual **R-04**, re-confirmed.
- **Re-assess when** SES is enabled (CD-7, OA-6): the quota then becomes the SES sending quota (paid, reputation). Owner: se-architect at CD-7.

### S-5 Info: CL-26 names "password reset start" as fail closed, but there is no API route for it

- The reset starts with a direct Cognito `ForgotPassword` (R-02); its email goes through the custom-message trigger (`CustomMessage_ForgotPassword`), which has no rate cap of its own. Bounded by Cognito throttling and the email quota. **N/A** for the limiter; owner **se-architect**: amend the CL-26 wording (no code change).

### S-6 Info (accepted): 5xx logs keep the sanitised error message and stack

- `error-handler.ts sanitizeError` keeps `message` and `stack`. A PDFKit or fontkit exception in the summary route is logged this way. Their messages name glyphs, fonts or structure, not document text, and `SummaryFailed` itself carries the code only. Accepted; if a dev log ever shows user text, backend-developer wraps unknown render errors in `InternalError` without the message.

### S-7 Info: `MetricStreamRecordUnreadable` logs the stream sequence number

- `metrics/aggregator.ts` header says "never an id"; the sequence number is a stream offset, not personal data, and is needed for triage. Doc-only fix (owner: backend-developer, optional).

### S-8 Info (accepted by spec): `MetricsViewed` logs the role, not the staff member

- `admin/metrics.ts` logs `{ role }` only (CL-15, OQ-11 default: no audit entry, a `MetricsViewed` log line). The response holds aggregates without personal data, so no audit entry is needed; the API access log and the correlation id remain. No action.

### S-9 Info (accepted, from T033): L-2 `PutItem` on `METRICS#*`

- DynamoDB IAM cannot narrow by sort key; the partition holds counters only. No action.

## 3. Carry-overs

| ID | Source | Disposition | Reason |
|---|---|---|---|
| 010 I-3 (first half) | 010 security, 009 I-3, 008 I-2 | **Closed** (T019) | Per-scope `failOpen`; abusable and paid scopes fail closed (503 + `Retry-After`); the others fail open with a warning and the stage throttle (prod 50 / 100) as the backstop; table test + source scan |
| 010 I-3 (second half) | 010 security | **Accepted** (CL-26) | Stale `If-Match` and `no_changes` answered before the limit: reads only, no evaluation, bounded by the stage throttle |
| 009 I-2 | 009 security | **Accepted** | The public `GET /v1/public/rules` shares `api-rules` and its staff write grants; separation is the router, the JWT authorizer on every non-public route and the staff guard (token role + live Cognito TOTP/group check). No request input reaches a write on the public path. Splitting a read-only function (`GetItem RULES#`) is a v1.1 hardening item (owner: aws-infrastructure-engineer), no standing cost |
| 009 I-4 | 009 security | **Accepted for the MVP**, v1.1 proposal | One shared anonymous bucket (5 / 10) can be exhausted by one client; impact is availability of a public, non-personal page (the app's own travel checks use authenticated routes). Proposal for v1.1 (owner: aws-infrastructure-engineer): a CloudFront behaviour with a 300 s cache in front of the route (no new service, near-zero cost), which removes the shared-bucket effect |
| R-13 | 001 ASVS | **Closed** (T020) | 415 `UNSUPPORTED_MEDIA_TYPE` for a body without `application/json`, before validation, input never echoed (`validate.test.ts` "[NFR-009] [R-13] …" ×4; `handler.test.ts` "[NFR-009] 415 when the body is not declared as JSON") |
| R-06 | 001 ASVS | **Re-accepted** (CD-10 OFF) | See `asvs-l2.md` §4 |
| 006 M-1 / FU6-04 / FU7-10 | 006, 007 security | **Linked** to ADR-0020 (Proposed) | Accepted only when the owner signs OA-10 |
| 010 I-1, I-4 | 010 security | **Closed** (T020) | `http.test.ts` route-table walk (only coverage emits `private, max-age`); `TripOwnerMismatch` guard in `travel/notify.ts:250` |
| T033 L-1 | 011 IAM | **Closed** | `BatchGetItem` removed (commit `a288de6`) |

## 4. Routing

| ID | Severity | Owner | Action | Blocks |
|---|---|---|---|---|
| S-1 | Medium | aws-infrastructure-engineer; owner (OA-5) | Route throttle on the summary route + test; OA-5 quota increase, then optional reserved concurrency | prod launch (via OA-5), not the PR |
| S-2 | Low | backend-developer | `nosniff` (+ optional API CSP) in `baseHeaders` + `http.test.ts` case | nothing (recommended before the PR) |
| S-3 | Low | backend-developer (optional); se-architect (CL-26 note) | 503 on a gate write failure; record the exception | nothing |
| S-4 | Info | se-architect | Re-assess the trigger cap mode at CD-7 (SES) | nothing |
| S-5 | Info | se-architect | CL-26 wording: no API reset-start route | nothing |
| S-6, S-7 | Info | backend-developer (optional) | see above | nothing |
| 009 I-2, I-4 | Info | aws-infrastructure-engineer | v1.1 backlog | nothing |
| R-06 v1.1 | Info | se-architect | v1.1 option in `asvs-l2.md` §4 | nothing |

## 5. What was not reviewed here

- Dependencies: no new advisory from `pdfkit` 0.21.0 at T002 (`npm audit --omit=dev`: only the known moderate `aws-cdk-lib` glob/minimatch, build-time). Re-run at T055.
- PDF/UA conformance (OA-14) and the rendered bundle with the real fonts on dev (T058).

## 6. AWS-side checks (owner or orchestrator, after SSO renewal)

| # | Who | Check |
|---|---|---|
| A-1 | orchestrator (after the dev deploy, T058) | `aws iam simulate-principal-policy` on the dev `ReportsFunctionServiceRole`: `dynamodb:Query` on `index/GSI1` and `dynamodb:PutItem` on the table → `implicitDeny`; `Query` on `index/LSI2` with `LeadingKeys=PET#x` → `allowed` (commands in `iam-reconciliation.md` §6) |
| A-2 | orchestrator (T058) | Same for `MetricsAggregatorFunctionServiceRole`: `Query` on the table → `implicitDeny`; `UpdateItem` with `LeadingKeys=PET#x` → `implicitDeny` |
| A-3 | orchestrator (T058) | Both deployed roles carry `truffe-pet-health-dev-app-permissions-boundary` (`aws iam get-role --query Role.PermissionsBoundary`) |
| A-4 | orchestrator (T058) | `curl -sD-` of one summary call on dev: headers `application/pdf`, `attachment`, `no-store`; a `text/plain` body gives 415; CloudWatch `SummaryGenerated` entries carry no name or phone (Logs Insights `filter @message like /SummaryGenerated/`) |
| A-5 | owner (OA-1) | Access Analyzer `validate-policy` on the rendered `iam/*` (0 ERROR, 0 SECURITY_WARNING), then `apply-iam.sh --with-maintainer-roles` for the operator policy (T033 §5-6) |
| A-6 | owner (OA-5) | Lambda concurrency quota increase (S-1) |
| A-7 | owner (OA-10) | Sign ADR-0020 (006 M-1 risk acceptance) |
