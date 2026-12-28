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
