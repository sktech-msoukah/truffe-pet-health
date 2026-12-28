# Implementation Plan: AI governance and feedback

**Branch**: `008-ai-governance-feedback` | **Date**: 2026-12-28 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/008-ai-governance-feedback/spec.md` (9 FRs, 3 USs, CL-01 to CL-30, OQ-1 to OQ-8), architecture v1.2 (§6, §7, §10.2 + 007 amendment, §14, §16, §17), global data model v1.10 (v1.11 delta in [data-model.md](./data-model.md)), ADR-0004, ADR-0012, ADR-0016, ADR-0018, ADR-0019, the 007 hand-offs (qa-report §Hand-offs, orchestrator notes R-05, R-10, R-22, R-29, R-35, FU7-01, FU7-02).

## Owner constraints (verbatim from the owner brief for 008, binding on every task)

- AWS free tier expired — no new standing-cost resource without owner approval
- no new CloudWatch alarm or custom metric without owner approval (list them as owner cost decisions CD-x with an estimate, default OFF)
- SES stays OFF (OQ-1) — email steps ENV-BLOCKED
- no domain
- region eu-west-1, EEA-only Bedrock (ai.eeaRegions)
- never deploy prod without explicit owner approval (prod only via owner workflow_dispatch)
- no test/agent calls Bedrock except an owner-gated step
- Lambda account concurrency limit 10 (no reserved concurrency)
- dev sign-ups per acceptance run ≤ 2 (Cognito email cap 50/day shared)
- Step Functions free tier used up on dev
- one shared AWS account (never touch *-prod-*)

Lessons from 007 baked into the tasks: run `npm run format:check` in every wave verification; full Playwright on 4 projects before the PR; acceptance helpers must respect the 20 imports/hour limit and the sign-up cap; date fields are not personal data for scrubbing.

## Owner decisions and cost gate

All CD items default to **OFF** (or to config-only values with no standing cost). None blocks the build or the dev deploy.

| ID | Decision | Default (used by this plan) | Estimate | Who / when |
|---|---|---|---|---|
| **CD-1** | AI spend alarm at 80 % of the cap (NFR-029, FU7-02): a CloudWatch Logs metric filter on `AiSpendThresholdCrossed` (one custom metric) + one alarm + an SNS topic to the owner's address | **OFF.** Free substitute: the once-per-month threshold marker and log event (CL-07), the back office spend gauge with the 80 % warning, and a Logs Insights widget. The account Budgets alerts (000) still cover cost overrun | ≈ USD 0.30 (custom metric) + USD 0.10 (alarm) ≈ **USD 0.40/month per env** (≈ USD 0.40 if prod only); SNS email free at this volume | owner, before go-live (011) |
| **CD-2** | AI import failure-rate alarm > 10 % over 1 h (NFR-029, FU7-01): two metric filters on `ImportFinished { outcome }` (2 custom metrics) + one metric-math alarm | **OFF.** Free substitute: the 007 Logs Insights widget of `ImportFinished` outcomes | ≈ USD 0.60 (2 metrics) + USD 0.20-0.30 (metric-math alarm over 2 metrics) ≈ **USD 0.80-0.90/month per env** | owner, before go-live (011) |
| **CD-3** | Prod AI limits (OQ-7; 007 R-22 asked for confirmation before the first prod deploy) | `imports.monthlyImportQuota` 20; `ai.spendCapDefaultMicroUsd` 10,000,000 (USD 10, NFR-031); `ai.spendCapMaxMicroUsd` 20,000,000 (USD 20); `ai.spendGuardMicroUsd` **raised from USD 10 to USD 25** (CL-05: guard ≥ 1.25 × cap maximum, so running imports complete at the cap). Dev unchanged: cap default and maximum USD 0.20, guard USD 0.25 (007 CD-3) | No standing cost. Worst-case monthly Bedrock spend in prod = the cap set by the admin (≤ USD 20) plus the in-flight overshoot (≤ USD 5 by the guard). At the default cap: ≤ USD 10 | owner, before the first prod deploy of 008 |
| **CD-4** | One owner-gated real-Bedrock dev run after a model switch (T039): switch the dev active model to Nova 2 Lite, one 5-page import with `RUN_BEDROCK=1` inside an owner-opened window, switch back | **Not run.** The fake extractor proves FR-196/FR-198 pinning; the real switch is covered by the 007 contract tests per allowed model and by the 011 benchmark | ≈ **USD 0.015** per run (5 pages × ≈ USD 0.0027 Nova 2 Lite, 007 cost table) | owner, per run (only if wanted) |

No other new cost: `api-feedback` (new Lambda, no reserved concurrency, 30-day log group), new HTTP API routes, a few DynamoDB items. See "Cost impact".

## Summary

Slice 008 makes the AI import governable and adds the feedback channel:

- **Runtime AI configuration** (`CONFIG#ai`): the admin selects the active Bedrock model among the **approved** allowed models (benchmark record in deploy config), edits per-model settings, the monthly quota, the global spend cap and the file limits within bounds; every change is versioned (`If-Match`), kept as history and audit-logged in one transaction (`api-admin`).
- **Enforcement in `api-imports`**: the import allowance read (`GET /v1/me/import-allowance`), quota from the config, the global spend-cap pause at create/submit/retry, limits pinned at create, model and settings pinned at submit; the worker uses the pins and writes a free spend threshold signal.
- **DISC-2 safeguard** (FR-199): the processor and region are explicit manifest parameters, fingerprinted; CI fails if they change without a new `disc2` seq; a model switch never touches the notice.
- **Feedback** (new Lambda `api-feedback`): general feedback from every signed-in screen, extraction-problem reports from the review screen with an optional page permission, the support inbox (rules editors see rule errors), the permitted page view (support only, 60 s presigned GET, audited), resolution and retention.
- **Web**: allowance banners (wizard, dashboard, entry points), feedback dialog in the shell and back office, report dialog in the review, back office "AI configuration" and "Feedback" screens, FR-150 label check.
- **Data**: no new table, index, stream or capacity change.

## Technical Context

**Language/Version**: TypeScript 5.x, Node.js 22 (Lambda arm64), React 18 + Vite (web)
**Primary Dependencies**: existing only: AWS SDK v3 (`lib-dynamodb`, `client-s3`, `s3-request-presigner`, `client-cognito-identity-provider` for the staff guard), Powertools, middy, Zod, TanStack Query, react-hook-form, i18next. **No new dependency.**
**Storage**: DynamoDB `main` (`CONFIG#ai`, `AISPEND#`, `USER#<sub>/QUOTA#`, `USER#<sub>/FEEDBACK#`, `IMPORT#` META), `audit` table; S3 documents bucket read-only for the page view (`imports/*/pages/*`, `vault/*/pages/*`)
**Testing**: Vitest (unit, depth with the in-memory table and aws-sdk-client-mock, injected clocks), Playwright (mocked network, 4 projects), API acceptance on dev (fake extractor), CDK assertions, IAM policy tests, contract tests
**Target Platform**: AWS eu-west-1, browsers of NFR-024
**Performance Goals**: NFR-001 on the new routes (allowance ≤ 3 strongly consistent `GetItem`s; inbox page ≤ 1 GSI2 query + 1 `BatchGetItem`)
**Constraints**: the owner constraints above; account Lambda concurrency 10; dev DynamoDB fixed provisioned capacity (free tier 25/25)
**Scale/Scope**: month 12: 2,000 MAU, ≈ 100 feedback items/month, a few config changes/month

## AWS Architecture Impact

### Routes (all JWT authorizer + session guard; `/v1/admin/*` also the staff guard)

| Method | Path | Lambda | Roles | FR | Notes |
|---|---|---|---|---|---|
| GET | `/v1/me/import-allowance` | `api-imports` | user | FR-148, FR-149 | CL-01; `no-store` |
| POST | `/v1/feedback` | `api-feedback` (new) | user (any signed-in, staff included) | FR-211 | `Idempotency-Key`; rate scopes CL-17 |
| GET | `/v1/admin/ai-config` | `api-admin` | admin | FR-196, FR-197, FR-198 | CL-11; `ETag` |
| PUT | `/v1/admin/ai-config` | `api-admin` | admin | FR-196, FR-197, FR-198 | `If-Match`; one transaction with history and audit |
| GET | `/v1/admin/feedback` | `api-feedback` | support, admin, rules-editor (rule_error only) | FR-212 | signed cursor |
| GET | `/v1/admin/feedback/{userId}/{feedbackId}` | `api-feedback` | support, admin, rules-editor (rule_error only) | FR-212 | audited `feedback.viewed` |
| GET | `/v1/admin/feedback/{userId}/{feedbackId}/page` | `api-feedback` | **support** | FR-212 | CL-21; presigned GET 60 s; audited |
| POST | `/v1/admin/feedback/{userId}/{feedbackId}/resolve` | `api-feedback` | support, admin | FR-212 | `If-Match`; audited |

Changed (no new path): `POST /v1/imports`, `POST /v1/imports/{importId}/submit`, `POST /v1/imports/{importId}/retry` (configured quota and limits, pause check, pins; additive 409/400 details); `GET /v1/admin/users/{userId}` (quota month and limit, CL-28); `POST /v1/admin/users/{userId}/quota-reset` (month, CL-28); `GET /v1/admin/me` (adds the `ai-config` and `feedback` capabilities for the back office navigation, additive).

`/v1/me/import-allowance` is a static path served by `api-imports` (no conflict with `/v1/imports/{importId}`, which the middy router would match for `/v1/imports/<anything>`).

### Lambda functions

| Function | New / changed | Memory / timeout | Grants (each asserted by a CDK test, 007 D21) |
|---|---|---|---|
| `api-feedback` | **new** (`AppFunction`) | 512 MB / 10 s | DynamoDB `GetItem`, `PutItem`, `UpdateItem`, `Query`, `BatchGetItem` on `main` (no `LeadingKeys` restriction possible because it reads `IMPORT#*` and `USER#*`; no `DeleteItem`, no `Scan`) and `Query` on `index/GSI2`; audit table `PutItem` (also inside the resolve `TransactWriteItems` across both tables, data-model §4); S3 `GetObject` on `documents` `imports/*/pages/*` and `vault/*/pages/*` only (presign signer and `HeadObject`); KMS user-content key `Decrypt` with `kms:ViaService = s3.eu-west-1.amazonaws.com`; SSM `GetParameter` on `api/cursor-hmac-key` and the rate-limit key used by `initRateLimitDeps()`; Cognito `AdminGetUser`, `AdminListGroupsForUser` (staff guard). No `PutObject`, no tagging, no Bedrock, no SES |
| `api-admin` | changed | unchanged | `ADMIN_LEADING_KEYS` gains **`AISPEND#*`** (read for the gauge; `CONFIG#*` already allowed); `TransactWriteItems` across `main` (`CONFIG#ai` items) and the audit table (`PutItem` condition already allowed); env `AI_ALLOWED_MODELS` (same JSON as the worker, with approval flags) and `AI_DEFAULTS` |
| `api-imports` | changed | unchanged | none new expected (item actions on `main` already cover `CONFIG#ai` and `AISPEND#` reads; T006 confirms); env `AI_ALLOWED_MODELS` (with approval flags), `AI_DEFAULTS` (quota, cap default, limits) |
| `import-worker` | changed | unchanged | `GetItem` `CONFIG#ai` (cached 60 s) and `UpdateItem` on `AISPEND#` with the threshold markers (already item actions on `main`); env unchanged except `AI_DEFAULTS` |

No reserved or provisioned concurrency. No new asynchronous path.

### DynamoDB

No new table, index, stream, TTL setting or capacity change. Items: `CONFIG#ai/CURRENT`, `CONFIG#ai/HIST#…` (TTL 1 year), `USER#<sub>/FEEDBACK#…` (GSI2 `FEEDBACK#open|resolved`, KEYS_ONLY, TTL after resolution), `AISPEND#` markers, import `META` pins. No seed script: an absent `CONFIG#ai` reads as the deploy defaults (CL-09). Dev write load: negligible (≤ 10 config writes and ≤ 50 feedback writes per acceptance run).

### S3

No new prefix, lifecycle, notification or bucket-policy change. `api-feedback` only signs GETs on existing page renditions. The scan gate (clean-only reads on `vault/*`) applies unchanged; `imports/*` objects are written clean by `doc-processor` (007).

### CloudWatch

- No new alarm, no custom metric, no metric filter (CD-1, CD-2 default OFF). No EMF metric from the new code.
- Log group of `api-feedback` with the 30-day retention (ADR-0011).
- One Logs Insights query widget (`AiSpendThresholdCrossed`, `AiConfigActiveModelInvalid`) added to the existing operator dashboard (no new dashboard).

### Bedrock

No change: the allowed models, the IAM narrowing and `ai.eeaRegions` stay the 007 deploy config. Adding a `benchmark` record to a model does not change IAM.

### IAM impact

- **New role** `api-feedback` (table above), with the env permissions boundary. T006 checks every action and resource against the boundary (S3 `GetObject` on `imports/*` and `vault/*` and KMS via S3 already exist for `api-imports`; Cognito read actions exist for `api-admin`), so the boundary is expected **unchanged**; if not, T006 proposes a compaction (006 practice).
- **`api-admin`**: `LeadingKeys` + `AISPEND#*`; cross-table transaction (CDK grant on both tables; the audit-table explicit deny of `UpdateItem`/`DeleteItem`/`BatchWriteItem` stays).
- **CFN execution policy**: unchanged expected (Lambda, log group, routes, integrations already covered).
- **Maintainer policies**: unchanged (feedback items are user data in `main`; the read-only maintainers already cannot read prod items).
- **The FR-212 exception** (architecture §6) is the only staff path to a document page: one role (`api-feedback`), one handler, GET only on `pages/` renditions, 60 s, audited, permission checked in code. Recorded in the security review (T035).
- Owner action: `iam/apply-iam.sh` only if T027 says a JSON file changed (expected: no).

### CI/CD impact

- `ci.yml`: no new job. `check-bundles` gains the `api-feedback` marker (`feedback.routes-registered`) and the new `api-admin` route markers.
- `deploy.yml`: unchanged (acceptance suites are not run in CI, 007 R-23). Smoke: `GET /v1/me/import-allowance` and `POST /v1/feedback` → 401 without a token.
- The 007 guard `tests/guards/no-bedrock-in-tests.test.ts` stays green (no new Bedrock import).

### Stack deviations

None.

## Cost impact

| Item | dev idle | dev with acceptance runs | prod month 1 | prod month 12 |
|---|---|---|---|---|
| `api-feedback` Lambda (≈ 100-2,000 requests/month, 512 MB, ≈ 100 ms) | 0 | ≈ 0 | ≈ 0 | ≈ 0.01 |
| Allowance reads (1 per wizard open; month 12 ≈ 3,000 × 3 RCU on-demand) | 0 (provisioned free) | 0 | ≈ 0.001 | ≈ 0.003 |
| Config reads at create/submit (strongly consistent, 2 per import) | 0 | 0 | ≈ 0.0002 | ≈ 0.002 |
| Feedback items and GSI2 (≈ 100/month, ≤ 3 KB) | 0 | 0 | ≈ 0 | ≈ 0.001 |
| API Gateway (new routes, ≈ 5,000 requests/month at month 12) | 0 | ≈ 0 | ≈ 0.001 | ≈ 0.005 |
| CloudWatch Logs (`api-feedback`, events) | 0 | ≈ 0 | ≈ 0.01 | ≈ 0.02 |
| S3 GET + HEAD for permitted pages (≈ 20/month) | 0 | 0 | ≈ 0 | ≈ 0 |
| **008 total, defaults** | **0.00** | **≈ 0.00** | **≈ 0.01** | **≈ 0.04** |
| CD-1 spend alarm (if approved) | +0.40 | +0.40 | +0.40 | +0.40 |
| CD-2 failure-rate alarm (if approved) | +0.85 | +0.85 | +0.85 | +0.85 |

Bedrock spend is unchanged by 008 at the default model and cap; the cap now **bounds** it (prod ≤ the admin cap, default USD 10, maximum USD 20, plus ≤ USD 5 overshoot under the guard). NFR-031 holds: prod month 12 stays ≈ USD 20-29 (architecture §14 + 007), dev ≈ USD 2.5-3.5.

## Design decisions

- **D1 — Approval is deploy config, activation is runtime** (CL-10). The approved list is a reviewed repository fact (`ai.allowedModels[].benchmark`), so an admin cannot self-approve a model, and approval travels with the IAM narrowing that the same list generates (007 R-10). The admin switches only among approved models. This keeps NFR-027 ("configuration, not release") for the switch, and NFR-026 ("pass before activation") enforceable in code.
- **D2 — One resolver for the runtime config** (`services/api/src/ai-config/read.ts`): `readAiRuntimeConfig({ consistent })` merges `CONFIG#ai/CURRENT` over the deploy defaults (`AI_DEFAULTS`, `AI_ALLOWED_MODELS` env JSON) and returns `{ version, activeModelId, effectiveModelId, modelSettings, monthlyImportQuota, spendCapMicroUsd, fileLimits, approvedModelIds }`. `api-imports` always reads consistent (never cached: SC-008-002); the worker caches 60 s (signal only); `api-admin` reads consistent for the page and the PUT.
- **D3 — Validation in one place** (`services/api/src/ai-config/validate.ts`): bounds from `packages/shared/src/ai/config.ts` (CL-12), approval (CL-10), unknown models, `no_changes`. Used by the PUT handler; the shared Zod schema mirrors the bounds for the web form.
- **D4 — Atomic change record** (`services/api/src/ai-config/write.ts`): `TransactWriteItems` [Put `CURRENT` with the version condition, Put `HIST#<changedAt>#<version>`, Put audit entry] across the main and audit tables (3 items). The audit entry id is built with the 002 `auditEntry` helper (day, shard, ts, ulid). A transaction cancellation on `CURRENT` maps to 409 with a fresh read for `details.current`.
- **D5 — Pause check** (`services/api/src/imports/allowance.ts`): `computeAllowance(sub, now)` = 3 consistent `GetItem`s (`PROFILE.timeZone` is already read by the routes; `QUOTA#`, `CONFIG#ai`, `AISPEND#`) → `{ monthlyQuota, used, remaining, resetsOn, aiPaused, pause, limits }`; `assertCanStartAi(allowance)` throws the 409s of CL-02/CL-04. Called by `create` (fast refusal), `submit` and `retry` before their transactions (the quota reservation stays the 007 conditional `ADD`, the only authoritative quota check).
- **D6 — Month arithmetic**: quota month and `resetsOn` with the 007 `quotaMonthOf(timeZone)` + Luxon `startOf('month').plus({ months: 1 })` in the owner's zone; spend month and `resumesOn` in UTC (007 `monthOf`). Tests: Europe/Paris DST months, Pacific/Auckland, 31 December → 1 January.
- **D7 — Pins**: `META.limits` at create, `META.modelSettings` and `cfg-v<version>` at submit (CL-14). The worker's `extract.ts` passes `modelSettings` to `extractPage(..., { modelId, timeoutMs, maxOutputTokens, temperature })` (the `PageExtractor` options gain two optional fields; `BedrockExtractor` maps them to `inferenceConfig`; fake ignores them). `finalise.ts` uses `META.limits?.maxPages ?? 30` for `too_many_pages`.
- **D8 — Threshold signal** (`services/api/src/imports/ai/spend.ts`): `recordSpend` returns the new total (`UPDATED_NEW`); `markThresholds(month, total, cap)` does ≤ 2 conditional `UpdateItem`s (`SET alert80At` / `alert100At` with `attribute_not_exists`), logs `AiSpendThresholdCrossed` on success only. A failure is logged and never fails the run.
- **D9 — DISC-2 fingerprint** (CL-16): `processorFingerprint(p) = sha256(`${p.id}|${p.region}`)` in `packages/shared/src/ai/processor.ts`; `packages/shared/src/legal/manifest.test.ts` asserts `currentVersion('disc2').processorFingerprint === processorFingerprint(AI_PROCESSOR)` and that every `ai.eeaRegions` entry maps to `eu` (infra config test). The dialog reads `params.processor` and `params.region` from the manifest entry.
- **D10 — Feedback ids and keys**: `feedbackId = idFromKey(sub, 'feedback', key)` (`Id26`); replay with the same key and body → 200 the stored item; another body → 409 `idempotency_key_reused`. GSI2 `FEEDBACK#<status>` with `GSI2SK = <createdAt>#<sub>#<feedbackId>` (global keys helper `gsi2.feedback`).
- **D11 — Import reference resolution at report time** (`services/api/src/feedback/import-ref.ts`): consistent `GetItem IMPORT#<id>/META` (owner check), `GetItem PROP#<proposalId>` (field names from the proposal body, source reference), `GetItem FILE#<fileId>` (`source`, `docId`); stores ids only. No S3 call at report time.
- **D12 — Page access** (`services/api/src/feedback/page-access.ts`): pure decision `pageDecision(feedback, roles, now)` → `allowed | no_page_permission | page_permission_ended`, then `resolvePageObject(ref)` (CL-21 order, `HeadObject`, `Document` status check), then presign 60 s, then audit. The decision function is exhaustively unit-tested with an injected clock (SC-008-005).
- **D13 — Inbox query**: `Query GSI2 GSI2PK = FEEDBACK#<status>, ScanIndexForward = false, Limit = 50` then `BatchGetItem` (KEYS_ONLY index); category filter in memory with the AP-11 internal loop (≤ 3 index pages per request) and a signed cursor; rules editors always filter `rule_error`.
- **D14 — Staff routes in `api-feedback`, not `api-admin`**, so `api-admin` keeps no S3/KMS grant (architecture §6); the staff guard middleware is shared (`platform/middleware/staff-guard.ts`).
- **D15 — Web**: allowance hook `useImportAllowance()` (TanStack Query, `staleTime` 0, refetch on window focus) used by the wizard, dashboard and entry points; one `AllowanceBanner` component; `FeedbackDialog` and `ReportProblemDialog` lazy; back office routes `ai` (admin) and `feedback` (support, admin, rules-editor) behind `GET /v1/admin/me` capabilities; presigned page URL kept in memory only (no browser storage, `storage-inventory.test.ts` unchanged).
- **D16 — 002 fixes** (CL-28) in `admin/user-metadata.ts` and `admin/users.ts` reuse `quotaMonthOf` and the D2 resolver; their 002 tests are extended, not rewritten.

## Constitution Check

| Gate | Status | Evidence |
|---|---|---|
| Default AWS stack | PASS | Lambda, HTTP API, DynamoDB, S3 only; no new service family |
| Deviations have an ADR and the owner's decision | PASS | none |
| Least privilege, boundary on every role, no long-lived keys | PASS | role table; one new role; T006/T027 |
| EU only, Bedrock `eu.` profiles only | PASS | no Bedrock change; approval cannot add a model outside `ai.allowedModels` |
| Every upload scanned before use | PASS | no new upload path; pages read are clean renditions |
| Encryption at rest and in transit | PASS | unchanged |
| Staff MFA, staff never see pet data except FR-212 | PASS | 002 staff guard; page view support-only, permission-checked, audited (CL-21) |
| Traceability F → FR → US → task → test | PASS | tasks.md traceability table; checklist |
| Tests before or with implementation; acceptance per US | PASS | tasks.md waves |
| Cost: dev idle USD 0, no alarm or metric without approval | PASS | cost table; CD-1/CD-2 OFF; SC-008-006 |
| a11y WCAG 2.1 AA | PASS | CL-27; T029, T031 |
| i18n FR/EN complete | PASS | CL-26; completeness check |
| No secrets in client or repo | PASS | no secret added |

## Project Structure

Legend: `+` new, `~` changed.

```text
packages/shared/src/
  ai/
    + config.ts            # CL-09/CL-12 bounds, defaults, AiConfigDocument schema, cents ↔ micro-USD
    + processor.ts         # CL-16 AI_PROCESSOR, processorFingerprint
  api/
    + ai-config.ts         # admin GET/PUT schemas (mirror of contracts/openapi.yaml)
    + feedback.ts          # feedback create, admin list/detail/page/resolve schemas
    ~ imports.ts           # ImportAllowance; ImportView unchanged
    ~ errors.ts            # limit ai_spend_cap, details used/resetsOn/resumesOn, new issue codes and reasons
    ~ admin.ts             # AdminMe capabilities (additive)
  feedback/+ limits.ts     # categories, text bounds, rate scopes, permission days, retention
  governance/+ audit-actions.ts  # ai_config.updated, feedback.viewed|page_viewed|resolved (merged into AuditAction)
  legal/~ manifest.ts      # disc2 params { processor, region } + processorFingerprint
  model/~ keys.ts          # aiConfigHistory(changedAt, version), feedback GSI2 helper check, AiSpend markers
  i18n/~ fr/*.json, en/*.json  # feedback (new), imports, admin, legal, errors
services/api/src/
  ai-config/
    + read.ts, validate.ts, write.ts   # D2, D3, D4
  imports/
    + allowance.ts         # D5, D6
    + routes/allowance.ts  # GET /v1/me/import-allowance
    ~ handler.ts           # + route
    ~ routes/{create,submit,retry}.ts  # CL-02, CL-04, CL-12, CL-14
    ~ worker/{extract,finalise}.ts     # D7
    ~ ai/{extractor,bedrock}.ts        # settings options (D7)
    ~ ai/spend.ts          # D8
  admin/
    + ai-config.ts         # GET/PUT routes
    ~ handler.ts, me.ts    # routes, capabilities
    ~ user-metadata.ts, users.ts       # D16 (CL-28)
  feedback/
    + handler.ts           # api-feedback router (5 routes), registerFeedbackRoutes()
    + routes/{create,list,get,page,resolve}.ts
    + repository.ts, import-ref.ts, page-access.ts, rate-limits.ts, view.ts
  account/~ export-worker.ts  # Feedback projection (registry already exported: true)
apps/web/src/
  features/imports/
    + allowance.ts, AllowanceBanner.tsx, ReportProblemDialog.tsx
    ~ ImportWizard.tsx, FieldRow.tsx, Disc2Dialog.tsx, api.ts
  feedback/+ api.ts, FeedbackDialog.tsx, FeedbackEntry.tsx
  app/~ Layout.tsx, Footer.tsx        # feedback entry
  dashboard/~ DashboardPage.tsx       # banner
  pets/~ PetProfilePage.tsx, documents/~ DocumentsPage.tsx  # disabled reason only
  records/components/~ OriginLine.tsx # CL-08 fallback
  admin/
    + AiConfigPage.tsx, FeedbackInbox.tsx, FeedbackDetail.tsx, api-ai.ts, api-feedback.ts
    ~ AdminApp.tsx, AdminLayout.tsx, labels.ts
  components/ui/+ TextAreaWithCounter.tsx, UsageGauge.tsx
infra/
  config/~ shared.ts, dev.ts, prod.ts, schema.ts, types.ts  # benchmark records, cap default/max, guard rule
  lib/constructs/+ feedback.ts        # api-feedback, routes, grants
  lib/stacks/~ api-stack.ts           # admin routes, LeadingKeys, env JSON
  lib/constructs/~ imports.ts         # env AI_ALLOWED_MODELS (+ approval), AI_DEFAULTS
  lib/stacks/~ observability-stack.ts # Logs Insights widget query
  test/+ feedback.test.ts, ~ imports.test.ts, ~ api-stack.test.ts, ~ config.test.ts, ~ invariants.test.ts
infra/scripts/~ check-bundles.mjs
tests/
  + acceptance/governance/{ai-governance,us-072}.acceptance.test.ts, helpers.ts
  ~ acceptance/cross-account/registry.ts
  + contract/openapi-008.test.ts
  + e2e/{import-allowance,feedback,backoffice-ai,backoffice-feedback}.spec.ts
  ~ e2e/fixtures/*         # default handlers for the new routes
  ~ smoke/*
docs/runbooks/~ imports.md, + feedback.md
```

## Configuration (deploy config, `infra/config/*.ts`)

| Key | dev | prod | Notes |
|---|---|---|---|
| `ai.allowedModels[].benchmark` | Nova Lite and Nova 2 Lite: `{ reportRef: 'docs/quality/008-ai-governance-feedback/dev-synthetic-approval.md', passedOn: '2026-12-28', synthetic: true }`; Haiku: none | none until 011 records a real NFR-026 pass | CL-10; prod validator refuses `synthetic` |
| `ai.defaultModelId` | `eu.amazon.nova-lite-v1:0` | `eu.amazon.nova-lite-v1:0` | unchanged (007 CD-1); active while `CONFIG#ai` was never saved |
| `ai.spendCapDefaultMicroUsd` | 200,000 | 10,000,000 | new (CL-05) |
| `ai.spendCapMaxMicroUsd` | 200,000 | 20,000,000 | new (CL-05, CD-3) |
| `ai.spendGuardMicroUsd` | 250,000 (unchanged) | **25,000,000** (was 10,000,000) | CD-3; validator `guard ≥ 1.25 × capMax` |
| `imports.monthlyImportQuota` | 500 | 20 | now the default of `CONFIG#ai.monthlyImportQuota` |
| default `fileLimits` | 10 files / 30 pages | 10 / 30 | FR-123 maxima are also the bounds |
| default `modelSettings` | 2,000 tokens / temperature 0 / 60 s | same | CL-12 |

## Changes to earlier slices

- 002: `admin/user-metadata.ts` and `admin/users.ts` month and limit (CL-28); `admin/me.ts` capabilities; audit action list merged; back office navigation.
- 005: `OriginLine` date fallback (CL-08).
- 007: create/submit/retry checks and pins, worker settings and threshold signal, `PageExtractor` options, `Disc2Dialog` parameters, `FieldRow` report action, entry-point disabled reasons. The 007 tests stay green (the defaults reproduce the 007 behaviour when `CONFIG#ai` is absent).

## Risks

| Risk | Mitigation |
|---|---|
| A wrong cap blocks imports for everyone | admin-only, reason required, history, the pause banner tells users manual entry works; a cap raise applies to the next request |
| The guard stops imports in progress at the cap | validator `guard ≥ 1.25 × capMax` (CL-05) and a depth test with the cap reached mid-import |
| Support sees a page they should not | permission checked in one pure function with clock tests, support role only, 60 s URL, audit per URL, security review T035 |
| The active model is removed from the deploy config | fallback to the default + log event + admin warning (CL-14) |
| Config change during a running acceptance suite of another slice | the governance suite restores the config in `afterAll`; it runs alone in the T038 dev run |
| Tests touching the shared shell break older e2e specs | full Playwright on 4 projects before the PR (T031, 007 lesson) |
| Prod limits not confirmed | CD-3 in the PR body; no prod deploy without the owner |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Approval records in deploy config | NFR-026 must gate activation, and admins must not self-approve | a runtime "approve" button would let one admin bypass the benchmark |
| Page resolution chain (imports → vault) | uploaded page objects move to the vault after confirm (007 D14) | copying the page into a feedback prefix would keep user documents longer than the user's own choices (discard, delete) |
| Cross-table transaction for config + history + audit | FR-198 "every change audit-logged" must not depend on a second write | a best-effort audit after the write can lose the record |

## Open questions

See spec.md "Open questions" OQ-1 to OQ-8; all have defaults. Cost decisions CD-1 to CD-4 above.
