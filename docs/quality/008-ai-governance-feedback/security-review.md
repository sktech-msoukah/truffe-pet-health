# Security review: 008-ai-governance-feedback (T035)

Date: 2026-12-28 · Executor: aws-iam-security-engineer · Requirements: NFR-009, NFR-010, NFR-013, NFR-014, NFR-017, NFR-021 (FR-196, FR-211, FR-212, CL-10, CL-12, CL-16 to CL-25, CL-29)

Inputs: spec.md, plan.md, data-model.md, contracts/openapi.yaml; [iam-precheck.md](iam-precheck.md), [iam-reconciliation.md](iam-reconciliation.md), [orchestrator-notes.md](orchestrator-notes.md); code in `services/api/src/{feedback,ai-config,admin,imports}`, `services/api/src/platform/{audit.ts,cursor.ts,middleware/{validate,staff-guard,rate-limit,error-handler}.ts}`, `packages/shared/src/{api/feedback.ts,api/ai-config.ts,ai/config.ts,feedback/limits.ts}`, `apps/web/src/{feedback,admin,features/imports,components/ui/UserText.tsx}`, `infra/lib/constructs/{feedback,app-function}.ts`, `infra/lib/stacks/api-stack.ts`, `infra/config/{schema,shared}.ts`.

Mode: read-only. No product code change, no AWS call, no commit.

## Verdict

**APPROVED.** No critical, high or medium finding. 3 low findings (hardening, none blocks the PR) and 5 informational notes. The residuals R-1 and R-2 are confirmed as accepted; R-3 stays open for the T038 live run; O-1 is accepted.

| Severity | Count |
|---|---|
| Critical / High / Medium | 0 |
| Low | 3 (L-1 to L-3) |
| Info | 5 (I-1 to I-5) |

Unit tests run (from `services/api`, foreground): `vitest run src/feedback src/ai-config src/admin src/platform/middleware/validate.test.ts src/platform/audit.test.ts src/platform/middleware/staff-guard.test.ts`. Result: **21 files, 268 tests passed**, including `feedback/log-hygiene.test.ts` and `feedback/page-access.test.ts`.

## 1. FR-212 page exception, end to end

| Control | Evidence | Result |
|---|---|---|
| Role | `routes/page.ts:29` `staff: { roles: ['support'] }`. The staff guard (`platform/middleware/staff-guard.ts:96-136`) sets `staffRoles` to the intersection of route roles, token groups and live Cognito groups, with TOTP required. An admin without `support` gets 404. `pageDecision` checks `support` again (`page-access.ts:30`) | PASS |
| Permission | `page-access.ts:31-39`: `category = extraction_problem` with `importRef`, `status = open`, `pagePermissionUntil` present and strictly `> now`. `pagePermissionUntil` is set only by the server (`repository.ts:68,77-79`, `createdAt + 30 days`) and only when the user ticked the box | PASS |
| Clock | One `now` per request from `feedbackNow()` (system clock in prod; injectable only from tests, `common.ts:10-18`). Used for the decision, the presign `signingDate` and `expiresAt` | PASS |
| Resolution ends it | Resolve transaction `REMOVE pagePermissionUntil` and `status = resolved` (`repository.ts:234-236`); `pageDecision` returns `page_permission_ended` for any resolved item (`page-access.ts:35`) | PASS |
| Resolution chain | Key built only from stored ids: the reporter's sub comes from the item PK (`subOfItem`), `importId/fileId/page/docId` from `importRef`, which the server derived at report time from the caller's own import (`import-ref.ts:73-106`: `getImportDetail` checks `META.ownerId === sub`, source page taken from the proposal, `docId` from the caller's `FILE#` item). The vault fallback reads `USER#<reporter>/DOC#<docId>` and requires `available` (`page-access.ts:65-75`). No request value reaches a key; a page of another user cannot be named | PASS |
| Existence | `HeadObject`; 403 and 404 both mean "not there" (no `ListBucket`, IAM F-5); a not-clean vault page also answers 403 through the scan gate and maps to `page_unavailable` (`page-access.ts:42-62`) | PASS |
| Presign lifetime | `expiresIn: FEEDBACK_LIMITS.pageUrlSeconds` = 60 (`page.ts:45-49`, `limits.ts`); response `Cache-Control: no-store` (`page.ts:67-70`); web query `gcTime 0`, `staleTime 0`, `retry: false`, URL in memory only (`apps/web/src/admin/api-feedback.ts:141-155`) | PASS |
| Audit before response | `feedback.page_viewed` written after the presign (local) and before the response; an `AuditWriteError` becomes 503 and the URL is dropped (`page.ts:50-58`, `common.ts:34-54`). Details: `category` only | PASS |
| URL and key never logged | The only log line is `{ event, correlationId, feedbackId }` (`page.ts:59-63`); `log-hygiene.test.ts` passes; API access logs use `$context.routeKey` (template, no concrete path or query, `api-stack.ts:343-353`); Powertools `logEvent` is off | PASS |
| IAM | Only `api-feedback` has `s3:GetObject` on `imports/*/pages/*` and `vault/*/pages/*` (iam-reconciliation section 2); no write, tag, delete, list; KMS `Decrypt` via S3 only; scan gate bucket policy unchanged | PASS |

**R-1 (accepted, confirmed).** IAM cannot bind the GET to one report's sub. The code decision above is the control. Only `feedback/page-access.ts` (`HeadObject`) and `feedback/routes/page.ts` (presigner) import the S3 client or `documents/storage`; no other `api-feedback` route can reach S3 (grep over `services/api/src/feedback`, tests excluded).

## 2. Access control on the 6 staff operations

| Operation | Roles in code | Category rule | Result |
|---|---|---|---|
| `GET /v1/admin/feedback` | support, admin, rules-editor (`list.ts:92`) | a rules editor alone is forced to `rule_error`; another category gives an empty page (`list.ts:100-104`); the signed cursor is bound to `status` and category (`list.ts:105-112`, `platform/cursor.ts:96-100`), so a rules editor cannot replay an unfiltered cursor | PASS |
| `GET /v1/admin/feedback/{userId}/{feedbackId}` | support, admin, rules-editor (`get.ts:21`) | another category gives 404 before the audit (`get.ts:32`) | PASS |
| `GET …/page` | support (`page.ts:29`) | section 1 | PASS |
| `POST …/resolve` | support, admin (`resolve.ts:31`) | `If-Match`; transaction with the audit item; replay of a resolved report writes no second entry | PASS |
| `GET /v1/admin/ai-config` | admin (`admin/ai-config.ts:36-38`) | - | PASS |
| `PUT /v1/admin/ai-config` | admin | `If-Match`, rate scope `admin-ai-config-sub` 30/h | PASS |

Every staff route returns 404 to non-staff, to staff without the route's role and to staff without TOTP (002 guard, unchanged). Path ids are schema-validated (`UserIdSchema`, `Id26Schema`) and the item key is the caller-supplied `userId` only on staff routes, which are allowed to read any user's feedback by design (FR-212). The reporter's email is never in a view (`view.ts`). `POST /v1/feedback` acts only on the caller: a foreign, missing, expired or discarded import is 404 before any proposal read, so there is no existence oracle (`import-ref.ts:77-78`, CL-29).

## 3. Admin self-approval impossible (CL-10)

- The approved list is `approvedModelIds(allowed, env)` from the deploy env var `AI_ALLOWED_MODELS` (`ai-config/read.ts:222`, `packages/shared/src/ai/config.ts:82-90`). The PUT schema is strict and has no `benchmark`, `approval`, `allowedModels`, processor or region field (`ai/config.ts:167-173`, `api/ai-config.ts:51`). The back office has no approve control.
- Switching to a model without a record is refused (`model_not_approved`), switching to a model outside the deploy list is `unknown_model` (`ai-config/validate.ts:104-115`). Keeping the current unapproved active model is allowed by CL-10.
- Synthetic records: refused at synth time for prod (`infra/config/schema.ts:285-289`) **and** ignored at run time unless `APP_ENV === 'dev'` (any other value gets prod rules, `read.ts:165-166`). Defence in depth: PASS.
- The only role that can write `CONFIG#ai` through a scoped statement is `api-admin`. (`api-imports` and `import-worker` keep their 007 unconditioned item actions on the main table, unchanged by 008.)

## 4. Config tampering (CL-12, CL-16)

- Strict schema with bounds: quota 1-1,000, cap 0 to the deploy maximum, step 0.01, files 1-10, pages 1-30, `maxOutputTokens` 500-4,000, `temperature` 0-1 step 0.1, `timeoutSeconds` 15-60; `modelSettings` keys must be deploy model ids. The handler validates the raw body itself (`admin/ai-config.ts:362-366`).
- The resolver re-validates every stored attribute and falls back to defaults on any invalid value (`read.ts:169-228`); an active model no longer deployed falls back to the deploy default with a log event.
- No processor or region in the document; the DISC-2 fingerprint test makes a processor change a release with a new `disc2` seq (CL-16).
- One transaction writes `CURRENT` (version condition), `HIST#` and the audit item with a deterministic `ClientRequestToken` (`ai-config/write.ts:120-200`): no config change without an audit entry. PASS.

## 5. Feedback input handling

- Text: CRLF/CR to LF, every `\p{Cc}` except LF and TAB removed (NUL and C1 included), trim, 1-2,000 **code points** (`limits.ts:66-82`, `api/feedback.ts:24-44`). The server re-validates; the response schemas parse the stored text again. PASS, with L-2.
- `context.screen`: regex `^/[a-z0-9/:_-]{1,120}$`; `importRef.field`: `^[a-zA-Z][a-zA-Z0-9]{0,39}$` and must be in the proposal's field catalogue; ids are `Id26`; strict objects everywhere. PASS (I-3).
- Rendering: no `dangerouslySetInnerHTML`, `innerHTML`, markdown or linkify library in `apps/web/src/{feedback,admin,features/imports}` (grep). Text and preview go through `UserText` (React text node, `translate="no"`, `FeedbackDetail.tsx:279-280`, `FeedbackInbox.tsx:51`); `screen` in a `<code>` text node; the config history `reason` in a text `span` (`AiConfigPage.tsx:354`); `reportRef` is not a link. PASS.
- Rate limits: `feedback-create-sub` 10/h and `feedback-create-ip` 30/h, applied after the replay check and before the import reference, so refused import probes also count (`create.ts:85-97,132-135`); 429 with `Retry-After`. Staff reads `admin-read-sub`, resolve `admin-write-sub`, config PUT `admin-ai-config-sub` 30/h. PASS (I-2, I-4).

## 6. Least privilege

- `api-feedback`: the 7 statements of iam-precheck section 1, confirmed on the synthesized policies (iam-reconciliation, 68/68 simulation cases): `LeadingKeys` allow-list `USER#*`, `IMPORT#*`, `RATE#*` with a `Null` guard on the table ARN only; `Query` on `index/GSI2` only; audit `PutItem` only; S3 `GetObject` on page renditions only; KMS `Decrypt` via S3; 2 SSM parameters; 2 Cognito read actions. No `grant*` helper (`infra/lib/constructs/feedback.ts:110-160`). PASS, with L-1.
- `api-admin`: only `AISPEND#*` added to `ADMIN_LEADING_KEYS` (`api-stack.ts:313-318,825`); no S3, no documents KMS, no Bedrock.
- **O-1 (accepted).** `AISPEND#*` gets the 4 item actions of the shared statement, while `api-admin` only reads the month total. A compromised `api-admin` could rewrite the spend total, but it can already rewrite `CONFIG#ai` (including the cap) through the same statement, so the blast radius does not grow. Splitting is optional, later.
- **R-2 (accepted, confirmed).** `Query` on GSI2 is unconditioned; GSI2 is KEYS_ONLY, so other sparse entries expose keys only, and their base items stay behind `LeadingKeys`. The code queries only `GSI2PK = FEEDBACK#<status>` (`repository.ts:159-177`), and the list re-checks the base item status.
- **R-3 (open, T038).** The resolve and config transactions rely on DynamoDB evaluating `LeadingKeys` per item inside `TransactWriteItems`. This cannot be proven read-only; the dev acceptance runs of T038 (`us-072` resolve, `ai-governance` switch) are the live proof. An `AccessDeniedException` there is an IAM item, not a reason to drop the condition.

## 7. Log hygiene (CL-25, NFR-014, NFR-021)

- New log lines in `feedback/*`, `ai-config/*`, `admin/ai-config.ts` and the changed import paths carry ids, categories, counts, versions, model ids, months and amounts only: `FeedbackCreated { feedbackId, category, hasImportRef, pagePermission }`, `FeedbackListed { returned, examined, filtered }`, `FeedbackViewed`, `FeedbackPageViewed`, `FeedbackResolved`, `AiConfigHistoryReadFailed { errorName }`, `AiConfigActiveModelInvalid { activeModelId, fallbackModelId, version }`, `AiSpendThresholdCrossed`, `ImportSpendCapUnreadable { importId }`. No text, field value, S3 key, URL, cursor or staff reason. The config `reason` goes to the audit table and `HIST#` only.
- Platform: the event is never logged (`logEvent` off); 4xx logs `{ errorCode, statusCode }`; 5xx logs a sanitised error (`error-handler.ts`); API access logs hold the route template, never the concrete path or the `cursor` query.
- Audit entries: `details.category` only for feedback (never text); `ai_config.updated` with `changed`, versions and `activeModelId`. PASS.

## 8. Validation `params` passthrough (`platform/middleware/validate.ts:37-64`)

`params` is copied only from `custom` issues, only for names matching `^[a-zA-Z]{1,20}$`, and only finite numbers or strings matching `^[a-z0-9_.:-]{1,40}$`. Every refine in `packages/shared/src` that sets `params` beyond `code` uses constants (`min`, `max`, `minimum`, `maximum` from limit tables, grep over `api/*.ts`, `ai/config.ts`); none passes an input value. The `ai-config` validator builds its own issues with numeric `min`/`max` only (`ai-config/validate.ts:84-96`). No user-supplied value is echoed through `params`. PASS (I-1 for paths).

## 9. Findings

| Id | Severity | File:line | Owner | Finding and fix |
|---|---|---|---|---|
| L-1 | Low | `infra/lib/constructs/feedback.ts:44-53`, `:129-132` | aws-infrastructure-engineer (policy shape: aws-iam-security-engineer) | `MainItems` grants `PutItem` and `UpdateItem` on `IMPORT#*`, although `api-feedback` only **reads** import partitions (`META`, `FILE#`, `PROP#`). This role parses untrusted user text; if it were compromised it could rewrite any import's `META` (including `ownerId`). Hardening: split into a read statement (`GetItem`, `BatchGetItem`, `Query` on `USER#*`, `IMPORT#*`, `RATE#*`) and a write statement (`PutItem`, `UpdateItem` on `USER#*`, `RATE#*` only), same `Null` guard; extend `infra/test/feedback.test.ts`. Not blocking (no code path writes `IMPORT#`; the boundary and other guards are unchanged) |
| L-2 | Low | `packages/shared/src/feedback/limits.ts:77-82` | backend-developer | The sanitiser removes `\p{Cc}` but keeps Unicode format characters: bidi overrides and isolates (U+202A-U+202E, U+2066-U+2069), zero-width characters (U+200B-U+200F, U+2060, U+FEFF). A reporter can make the text shown to support render in a misleading order (Trojan-Source style). Lone surrogates are also counted as one code point and stored as is. Suggested: also strip the bidi controls (or the whole `\p{Cf}` except ZWJ U+200D), apply `String.prototype.toWellFormed()` (Node 22) before counting, keep the web counter on the same shared function; add unit cases |
| L-3 | Low | `packages/shared/src/api/ai-config.ts:57` | backend-developer | The config `reason` is only trimmed and length-checked (in UTF-16 units). It is admin input, stored in the audit table and `HIST#` (1 year) and shown in the history table. Apply the same normaliser as feedback text (control and bidi characters removed, length in code points) so audit records stay clean and readable |
| I-1 | Info | `services/api/src/ai-config/validate.ts:93`, `:114` | backend-developer (optional) | Issue paths can contain a caller-supplied `modelSettings` key (`unknown_model`, or a key that fails `ModelIdSchema`). This is the admin's own input reflected in a JSON body of an admin-only route, not a leak. Optional: report the key's position instead of the key |
| I-2 | Info | `services/api/src/platform/middleware/rate-limit.ts:121-123`, `:148-155` | none (platform design) | The rate limiter fails open on a DynamoDB error (platform default since 001). It applies to `feedback-create-*` and `admin-ai-config-sub`. Accepted for availability; API Gateway stage throttling stays the backstop. Recorded so the 011 hardening review sees it |
| I-3 | Info | `packages/shared/src/feedback/limits.ts:39`; `apps/web/src/feedback/support.ts:12-27` | none | "`screen` is never an id" is enforced by the web (`screenPattern` replaces route params); the server regex accepts any lower-case segment, so a hand-crafted request could store an id there. It is the caller's own data and only ids are possible; no action |
| I-4 | Info | `services/api/src/feedback/routes/create.ts:85-90` | none | Replays (same `Idempotency-Key`) are answered before the rate limit, as designed (D10). Each replay costs one consistent `GetItem`; bounded by API throttling |
| I-5 | Info | `services/api/src/feedback/common.ts:43-54`; `services/api/src/admin/ai-config.ts:398-406` | backend-developer (optional) | A 503 built by `guarded()` / `unavailableResponse` is returned without a log line, so an audit-table outage on the staff routes shows only as 503 in the API access log. Optional: log `{ event: 'AuditWriteFailed', action, correlationId, errorName }` (no data) before answering |

## 10. Residuals and observations

| Id | Status after T035 |
|---|---|
| R-1 | Accepted. Code decision confirmed (section 1); only `page-access.ts` and `page.ts` touch S3 |
| R-2 | Accepted. KEYS_ONLY index; code queries `FEEDBACK#<status>` only |
| R-3 | Open until T038 (live `TransactWriteItems` with `LeadingKeys`) |
| O-1 | Accepted (no blast-radius increase); optional split later |

## 11. Owner actions

None for 008. The carried-over 007 action stays: run `bash iam/apply-iam.sh --profile <admin-profile>` before the first prod deploy (live dev boundary still v5).
