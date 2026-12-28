# 008 orchestrator notes: routed findings

Binding on the named tasks. Sources: T002 data-model review (DM-*), T006 IAM pre-check (IAM F-*, docs/quality/008-ai-governance-feedback/iam-precheck.md), T003/T004 hand-back (SH-*).

## Wave 2

- **T010** (DM-3): export a pure `buildAuditItem(input, { now, newId })` from `services/api/src/platform/audit.ts` (keep `writeAudit` using it) so transactions can `Put` the audit item; T015 reuses it. Build the 3 items once (`changedAt` = audit `ts`, fixed `auditId`) and resend identical items on each retry with a `ClientRequestToken`, so a retry after a lost response is not a false 409. Audit `details` are `Record<string,string>`: `changed` comma-joined, versions as decimal strings. `HIST.changed` uses contract names (`spendCapUsd`). Store `temperature` as the validated decimal so re-saving gives `no_changes`. Use `createAiConfigDocumentSchema({ spendCapMaxMicroUsd })` and `aiConfigUpdateToDocument` from shared (SH-4, SH-spend).
- **T011** (DM-7): allowance = `readOwnerContext` then QUOTA, CONFIG and AISPEND in parallel (4 SC reads, 2 round trips). Add `ai_spend_cap` to `IMPORT_LIMIT_NAMES` in imports/limits.ts if it is the source of the 409 limit names (SH-1).
- **T012** (DM-5): spend `ADD` with `ReturnValues: ALL_NEW` so already-set markers are seen and never re-attempted.
- **T013** (SH): import `AI_PROCESSOR`, `processorFingerprint` from `@truffe-pet-health/shared/ai/processor`.
- **T014** (DM-2, defect in the plan): the proposal SK is `PROP#<groupId>#<recordType>#<proposalId>`; find the proposal with the 007 `queryProposals(importId)` (SC) and `proposalIdOf`, like the 007 PATCH route, never `GetItem PROP#<proposalId>`. Write the GSI2SK with the category (`gsi2.feedback(status, createdAt, category, sub, feedbackId)`).
- **T015**: (DM-4) `AuditWriteError` must become 503 `ServiceUnavailableError` in get and page routes. Resolve: `ReturnValuesOnConditionCheckFailure: ALL_OLD` (absent → 404, already resolved → 200 replay with no audit, other version → 409). Page fallback: `GetItem USER#<sub>/DOC#<idFromKey(sub,'document','imp-<importId>-<fileId>')>`, no META read. List with category filter: index `Limit 100`, match category on keys, ≤ 3 index calls, then one `BatchGetItem` of matches; drop purged/expired/status-mismatch items. (IAM F-5) without ListBucket, HeadObject on a missing or not-clean key returns 403: map 403 and 404 to `page_unavailable`; do not add ListBucket. (IAM F-6) presign `expiresIn: 60`, key only via `keys.ts` from stored ids, never log the URL. Only `page.ts` imports the presigner.
- **T016** (DM-6): history read eventually consistent; PUT response puts the just-written HIST item first (no re-read); `changed` uses contract names.
- **All**: audit action count is now 46 (SH-8). Error reasons/limits in `errors.json` are camelCase (`aiSpendCap`, `noPagePermission`, `pagePermissionEnded`, `pageUnavailable`); issue keys snake_case.

## Wave 4 (infra)

- **T025** (IAM F-1..F-4): `api-feedback` main-table statement with `FEEDBACK_LEADING_KEYS = [USER#*, IMPORT#*, RATE#*]` + `Null` guard, table ARN only; `addToRolePolicy` with exact actions, no `grant*` helpers; negative CDK tests (no PutObject*, tagging, DeleteObject, ListBucket, Bedrock, SES; audit PutItem only; Query on GSI2 only). `api-admin`: only `AISPEND#*` added to `ADMIN_LEADING_KEYS`, extend the F-02 test. Invariant: no other role gains GetObject on `vault/*`/`imports/*`; no bucket-policy `aws:PrincipalArn` exemption.
- **T027** (IAM F-8): post-synth check against iam-precheck.md §1-2, audit deny intact, every role has the boundary, re-run simulation, re-check live dev boundary version.
- Open (DM-8, pre-existing): `ADMIN_LEADING_KEYS` lacks `SYS#*` listed in global data-model §11. T025 decides (keep code as is unless a reader of `SYS#*` exists in api-admin) and fixes the doc or the code.

## Owner (end of project)

- Live dev boundary is v5 (old Bedrock statements); `bash iam/apply-iam.sh --profile <admin>` before the first prod deploy (carried from 007). Nothing new for 008.

## From T013 (DISC-2 safeguard, done)

- **T010 / validate.test.ts**: add case "a model switch never changes the disc2 seq": `const before = currentVersion('disc2', now)?.seq;` run the switch; `expect(currentVersion('disc2', now)?.seq).toBe(before); expect(before).toBe(1);` and `currentVersion('disc2', now)?.processorFingerprint === processorFingerprint(AI_PROCESSOR)` (imports `@truffe-pet-health/shared/legal/resolve`, `@truffe-pet-health/shared/ai/processor`).
- **T019 / T031**: `Disc2Dialog.tsx` reads only `params.processor`; it may also show `params.region` (`'eu'` → i18n `legal.regions.eu`).

## From T010 (AI runtime config, done)

API: `readAiRuntimeConfig({ consistent, cacheMs? }, deps?)` → `AiRuntimeConfig` (`version`, `activeModelId`, `effectiveModelId`, `modelSettings`, `monthlyImportQuota`, `spendCapMicroUsd`, `spendCapMaxMicroUsd`, `fileLimits`, `allowedModels`, `approvedModelIds`, `deployDefaultModelId`, `document`, `updatedAt?`, `updatedBy?`); `settingsFor(config, modelId)`; `configVersionPin(config)` → `cfg-v<n>` or undefined at v0 (then keep the 007 `AI_CONFIG_VERSION` hash). `validateAiConfigUpdate(rawBody, current)` → `{ document, reason, changed }`, throws `ValidationError` with `params { min, max }`. `writeAiConfig({ staffSub, actorRoles?, expectedVersion, document, before, changed, reason, correlationId, sourceIpHash? })` → `{ version, changedAt, auditId, history }`. `buildAuditItem(input, { now, newId? })` in platform/audit.ts.

- **T016**: pass the RAW body to `validateAiConfigUpdate` (the generic validate middleware drops `params`). Catch `AiConfigVersionConflict` → fresh SC read → `new ConflictError({ details: { current: <AiConfigView> } })`. Map `AuditWriteError` → 503. Use `history` from the write result as the first history row (no re-read).
- **T011 / T012**: api-imports reads `{ consistent: true }` (no cache); the worker reads `{ consistent: false, cacheMs: 60_000 }`.
- **T025**: emit env `AI_DEFAULTS` JSON exactly `{ defaultModelId, monthlyImportQuota, spendCapMicroUsd, spendCapMaxMicroUsd, fileLimits: { maxFiles, maxPages }, modelSettings?: { [modelId]: { maxOutputTokens, temperature, timeoutSeconds } } }` from `config.ai` and `config.imports`; `AI_ALLOWED_MODELS` = `ai.allowedModels` JSON incl. `benchmark`; `APP_ENV` (`dev` → dev rules; anything else → prod rules) on api-imports, api-admin, import-worker. Without `AI_DEFAULTS` the code falls back to quota 20 / cap 200,000: tests must assert the env var is present on all three functions.

## From T018 (web data layer, done)

- Imports: `useImportAllowance`, `allowanceBlock(a)` → `'ai_spend_cap' | 'monthly_imports' | null`, `applyAllowanceError(queryClient, error)` / `useApplyAllowanceError()` for 409 LIMIT_REACHED (apps/web/src/features/imports/allowance.ts).
- Feedback: `useCreateFeedback`, `useIdempotencyKey` (apps/web/src/feedback/api.ts).
- Admin: `useAiConfig`, `useSaveAiConfig` (caches `details.current` on 409), `aiConfigConflict` (apps/web/src/admin/api-ai.ts); `useFeedbackList` (infinite), `useFeedbackDetail`, `useResolveFeedback`, `useFeedbackPageUrl` (on demand, gcTime 0, no retry — URL in memory only), `feedbackPageRefusal(error)` (apps/web/src/admin/api-feedback.ts).
- **T020 / T022**: wire `details.reason` is snake_case (`no_page_permission`, `page_permission_ended`, `page_unavailable`); i18n keys are camelCase (`errors.reason.noPagePermission`…): map explicitly.
- e2e: default allowance 20/20 and feedback 201 in `mock-cognito.ts`; stateful `installGovernanceApi(page)` (tests/e2e/fixtures/governance-api.ts), included by `installImportsApi` as `api.governance`; admin `aiConfig` / `feedback` opt-in fields on `AccountApi` (default null → 404).

## From T012 (done)

- Worker now calls `recordSpendAndMark` (cap from `readAiRuntimeConfig({ consistent: false, cacheMs: 60_000 })`; unreadable config → `ImportSpendCapUnreadable` log, spend still written) and `exceedsPageLimit(run)`.
- **Cleanup after T011**: `addSpend` in imports/repository.ts and in worker/fake-store.ts `storeFunctions` are unused; remove them (orchestrator or T011 follow-up).

## From T014/T015 and T016/T017 (done) — for T025

- **api-feedback**: entry `services/api/src/feedback/handler.ts` export `handler`; routes POST /v1/feedback (any signed-in user), GET /v1/admin/feedback, GET /v1/admin/feedback/{userId}/{feedbackId} (support, admin, rules-editor), GET …/page (support only), POST …/resolve (support, admin). Env: MAIN_TABLE_NAME, AUDIT_TABLE_NAME, DOCUMENTS_BUCKET, USER_POOL_ID, APP_ENV + the platform/secrets env used by api-admin (rate-limit HMAC). SSM: api/cursor-hmac-key (decrypt), api/email-hmac-key. DDB on main: GetItem, Query (base + GSI2), BatchGetItem, PutItem, UpdateItem; audit PutItem only. S3 GetObject only (HeadObject + presign), KMS Decrypt via S3, Cognito AdminGetUser/AdminListGroupsForUser. Rate scopes feedback-create-sub/ip + existing admin-read-sub/admin-write-sub.
- **api-admin**: 14 routes (12 from 002 + GET/PUT /v1/admin/ai-config). Needs env `AI_DEFAULTS`, `AI_ALLOWED_MODELS`, `APP_ENV`. DDB: GetItem/Query/PutItem on CONFIG#ai (covered by CONFIG#*), GetItem AISPEND#* (new leading key), audit PutItem.
- Run api vitest from services/api (`npm test -w services/api`): from the repo root `test-setup.ts` is skipped and gives false 503s.

## Open items for the review loop

- **R-01 (FIXED, validate.ts effective comparison)** no_changes vs defaults: the web PUT (T021) sends `modelSettings` for every listed model with the effective values. `changedKeys` compares stored documents; if `current.document.modelSettings` lacks a model (defaults), an unedited save may report `modelSettings` changed instead of `no_changes`. Reviewer: confirm; fix in validate.ts by comparing effective settings (`settingsFor`) or in the web by sending only edited/stored entries.
- **R-02**: `useAdminMe` (apps/web/src/admin/api/admin.ts) is typed `{ roles }`; AdminGuard casts to `AdminMeSchema`. Type the hook properly.
- **R-03**: page-URL response has no image dimensions; PageImage reserves a 1200x1600 frame (CLS acceptable?).

## T035 security review (APPROVED) follow-ups

- L-1 (infra, api-feedback writes on IMPORT#*) → T025 agent, in progress.
- L-2 / L-3 (bidi and zero-width chars, lone surrogates in feedback text and config reason) → shared agent, in progress.
- I-5 (503 from audit failure not logged) → optional, take with the code-review fixes.
- I-2 (rate limiter fails open) → note for 011.

## Review loop 1 (code review CHANGES_REQUESTED, spec compliance CHANGES_REQUESTED)

- Fixed: CR-01..CR-11 (SC-M1..M3, SC-m3, SC-m4 are the same defects).
- SC-m1: spec CL-12 now states the as-built 409 `import_pages` for vault totals (kept: 007 contract); web maps 400 and 409.
- SC-m2: spec CL-07 now names `totalMicroUsd` and `ReturnValues: ALL_NEW`.
- SC-m5: the 15 slice-004 screenshots rewritten by 43dc48f are restored from origin/main (not deliberate).

## Review loop 2: code review APPROVED, spec compliance APPROVED (b663ef0)

Follow-ups (non-blocking):
- FU8-01 (I-6): `AuditWriteFailed` is logged for every 503 on feedback/admin-ai-config routes, not only audit failures; log only for `AuditWriteError` or add a cause field.
- FU8-02 (I-7): pin the seeded permission end date in tests/e2e/backoffice-feedback.spec.ts:121.
- FU8-03 (security I-2): rate limiter fails open on DynamoDB errors (feedback-create, admin-ai-config included) → 011 review.
- FU8-04 (security O-1): api-admin `AISPEND#*` allows writes it never makes; optional read-only split.
- FU8-05: web feedback counter counts characters the server strips (bidi, zero-width) and does not trim; errs on the safe side.
- FU8-06: the shell header changes height when the session resolves (signed-out → signed-in nav wraps at 768 px): a pre-existing CLS of ~0.05 locally, larger on CI fonts (001 shell). The 008 CLS test now measures after the shell settles. Separate shell ticket.
