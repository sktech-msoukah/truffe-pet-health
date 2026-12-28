# 008 AI governance and feedback: spec compliance review (T034), iteration 1

Reviewer: spec-compliance-reviewer · Date: 2026-12-28 · Branch `008-ai-governance-feedback`, commit `43dc48f` (base `origin/main`).
Inputs: `specs/008-ai-governance-feedback/{spec.md, plan.md, data-model.md, contracts/openapi.yaml, tasks.md, checklists/requirements.md}`, the roles matrix (spec "Roles and permissions"), the `aws-stack-standards` skill, `iam-precheck.md`, `iam-reconciliation.md`, `security-review.md`, `orchestrator-notes.md` and `code-review.md` (T033, written in parallel).

Scope note: the review is of the committed state `43dc48f`. While it ran, the T033 fixes (CR-01 to CR-11) were being applied as uncommitted changes in the worktree (about 35 modified files), and the T031 Playwright specs were being written (untracked). The test runs below used the worktree as it was between 08:44 and 09:20. The findings are checked against `HEAD` (`git show HEAD:<file>`), so they hold until those fixes are committed.

Pending, not missing (as instructed): T031 Playwright specs and the full 4-project run (`e2e-full-run.md`), T032 dev acceptance suites (written, they run in T038), T038 dev verification, T040 QA, T041 traceability matrix rows, T043 checklist marking.

## Verdict

**CHANGES_REQUESTED.** 0 blockers, 3 majors, 5 minors. All four checks pass.

The 3 majors are the same defects as code-review CR-01, CR-02 and CR-03. They are raised here because each one breaks a spec statement: the FR-199 CI safeguard (CL-16 (3)), the configured-limit wording of the US-044 re-run (CL-12), and the "retry from `partially_completed` does not reserve" rule (CL-02). The fixes are already in progress in the worktree. Iteration 2 only needs to confirm them once they are committed.

The backend, infra, IAM and contract work matches the spec closely. Every one of the 9 FRs has implementing code and passing unit, depth or contract tests that carry the FR ID.

## Checks (run by the reviewer, foreground or bounded background, timeout ≤ 900 s)

| Check | Command | Result |
|---|---|---|
| typecheck | `npm run typecheck` (all workspaces) | **pass** (exit 0) |
| lint | `npm run lint` (all workspaces) | **pass** (exit 0, 446 s; worktree state including the in-progress T031/T033 files) |
| tests: API (008 scope) | `services/api`: `npx vitest run src/ai-config src/feedback src/imports/allowance.test.ts src/imports/routes src/imports/ai/{spend,bedrock}.test.ts src/imports/disc2.test.ts src/imports/worker/{extract,finalise}.test.ts src/admin/{ai-config,me,handler,user-metadata,users}.test.ts src/account/{export,purge}-worker.test.ts src/scenarios/{governance,feedback}.depth.test.ts src/platform/audit.test.ts` | **pass**: 41 files, 639 tests |
| tests: shared | `packages/shared`: `npx vitest run src/ai src/feedback src/api src/legal src/i18n src/model src/account` | **pass**: 29 files, 550 tests |
| tests: contract + guards | `tests`: `npx vitest run --config vitest.contract.config.ts contract/openapi-008.test.ts contract/cross-account-registry.test.ts contract/openapi-007.test.ts contract/openapi-002.test.ts guards` | **pass**: 5 files, 244 tests (no-Bedrock guard green) |
| tests: web (008 scope) | `apps/web`: `npx vitest run --testTimeout=40000 --maxWorkers=2 src/admin src/feedback src/features/imports src/components/ui/ui-008.test.tsx src/dashboard src/records/components/OriginLine.test.tsx src/records/TimelinePage.test.tsx src/app/App.test.tsx src/app/Footer.test.tsx` | **pass**: 43 files, 310 tests |
| tests: infra (008 scope) | `infra`: `npx vitest run test/config.test.ts test/feedback.test.ts test/imports.test.ts test/stacks/api-stack.test.ts` | **pass**: 4 files, 330 tests |
| synth | `infra`: `npx cdk synth -c env=dev -q` | **pass** (exit 0, 682 s on a loaded machine; 3 expected config warnings). A first attempt with a 600 s timeout was killed while bundling (exit 124). That was not a code failure |

The full `npm test` was not run, following the machine-load rule (the orchestrator runs it once per wave). Code review reports one load-related timeout in `imports/scenarios/pipeline.test.ts` (CR-11) in the full API run.

## Traceability table (requirement → code → passing test)

Status vocabulary: `IMPLEMENTED+TESTED` · `IMPLEMENTED-UNTESTED` · `PARTIAL` · `MISSING` · `DEVIATES`. "Pending" names evidence that is scheduled for later (T031, T032 run in T038, T040, T041). Pending evidence is not counted as missing.

### Functional requirements

| Req | Code | Passing tests (this run) | Pending | Status |
|---|---|---|---|---|
| FR-148 quota, remaining before upload, exhausted → reset date + manual entry (CL-01/02/03/06/28) | `services/api/src/imports/allowance.ts`, `imports/routes/{allowance,create,submit,retry}.ts`, `admin/{user-metadata,users}.ts`; web `features/imports/{allowance.ts,AllowanceBanner.tsx,ImportEntry.tsx,useAllowanceGate.ts,ImportWizard.tsx}`, `dashboard/DashboardPage.tsx`, `pets/PetProfilePage.tsx`, `documents/DocumentsPage.tsx` | `imports/allowance.test.ts` (18/20 → 2 left; Paris and Auckland month boundaries; lowered quota → 0), `imports/routes/{allowance,create,submit,retry}.test.ts`, `imports/routes/no-ai-gate.test.ts` (CL-03 route inventory), `admin/{user-metadata,users}.test.ts` (CL-28), `scenarios/governance.depth.test.ts`, `openapi-008` "[FR-148] LIMIT_REACHED … used, resetsOn"; web `AllowanceBanner.test.tsx`, `ImportWizard.test.tsx`, `DashboardPage.test.tsx` | T031 `import-allowance.spec.ts`; T032 US-050 quota 20 with 18 and 20 seeded | IMPLEMENTED+TESTED (see **SC-M3** for the retry gate) |
| FR-149 global cap, pause banner, in-progress completes, automatic resume (CL-04/05/06/07) | `imports/allowance.ts` (`pauseOf`, `assertAiNotPaused`), `routes/{create,submit,retry}.ts`, `imports/ai/spend.ts` (markers), `infra/config/{dev,prod,schema}.ts` (cap default and maximum, guard ≥ 1.25 × max) | `allowance.test.ts` (cap 0 → no `resumesOn`; spend ≥ cap → next UTC month), `submit.test.ts` (paused submit keeps the draft), `retry.test.ts`, `ai/spend.test.ts` (80/100 markers once), `governance.depth.test.ts` ("cap reached with an import in progress: it completes …", Paris 31 Dec and Los Angeles 1 Jan), `infra/test/config.test.ts` (guard 1.2 × max refused) | T031; T032 "Cap 0 pauses … second existing user … in progress completes", "Cap raised" | IMPLEMENTED+TESTED |
| FR-150 "Imported with AI, confirmed by you on <date>", never an empty date (CL-08) | `apps/web/src/records/components/OriginLine.tsx:31-32` (falls back to `createdAt`), 005 `TimelineRow` badge | `OriginLine.test.tsx` "[FR-150] [CL-08] … uses createdAt, never an empty date (EN)/(FR)", `TimelinePage.test.tsx` "[FR-150] … %s record shows the badge" (every category) | T031 label; T032 "its record carries the Imported with AI origin data" | IMPLEMENTED+TESTED |
| FR-196 active model from the approved list only; new imports; in-progress keeps its model (CL-10/14) | `ai-config/{read,validate,write}.ts`, `admin/ai-config.ts`, `shared/ai/config.ts` (`approvedModelIds`), `infra/config/shared.ts:64-75` (dev synthetic records for Nova only), `infra/config/schema.ts:285-289` (prod refuses `synthetic`); web `admin/AiConfigPage.tsx` | `ai-config/validate.test.ts` (Haiku → `model_not_approved`; unchanged non-approved active kept), `admin/ai-config.test.ts`, `governance.depth.test.ts` ("a switch between submit and the worker run …", "[CL-14] active model removed …", "[CL-10] unapproved model refused"), `infra/test/config.test.ts` (prod synthetic refused); web `AiConfigPage.test.tsx` (radio disabled for non-approved) | T031 `backoffice-ai.spec.ts`; T032 US-067 switch with pins; T039 optional (CD-4, not run) | IMPLEMENTED+TESTED |
| FR-197 per-model settings, quota, cap, file limits within the FR-123 bounds (CL-11/12/13) | `shared/ai/config.ts` (strict schemas, bounds), `shared/api/ai-config.ts`, `ai-config/validate.ts`, `imports/routes/create.ts:66-79` (configured limits), `imports/ai/bedrock.ts` (settings → `inferenceConfig`), `worker/{extract,finalise}.ts` | `shared/ai/config.test.ts` (quota 0 and 1,001, maxFiles 11, 0.015 refused), `validate.test.ts` (maxFiles 50 → `out_of_bounds`), `bedrock.test.ts` (maxTokens 3,000 reaches `inferenceConfig`), `worker/finalise.test.ts` (maxPages 5 → `too_many_pages`), `openapi-008` bounds block, depth "quota, cap and file limits take effect at once" | T031; T032 "quota 30 + cap 0.15 + settings → next import pins", "file limit out of bounds" | IMPLEMENTED+TESTED server side; web wording **PARTIAL** (**SC-M2**) |
| FR-198 processor and model recorded on each import; every config change audit-logged with history (CL-11/14/15) | `imports/routes/{submit,retry}.ts` (pins `processor`, `modelId`, `modelSettings`, `configVersion`), `ai-config/write.ts` (3-item transaction CURRENT + HIST + audit `ai_config.updated`) | `ai-config/write.test.ts` (transaction holds CURRENT, HIST and audit), `admin/ai-config.test.ts` (v+1 with history and audit; conflict 409 with current; reason missing 400), `submit.test.ts` (pins), depth switch test | T032 "META pins, audit entry" | IMPLEMENTED+TESTED |
| FR-199 DISC-2 names processor and region; processor or region change forces re-acknowledgement; model change does not (CL-16) | `shared/ai/processor.ts`, `shared/legal/manifest.ts:106-107`, `imports/disc2.ts` (007, unchanged), web `features/imports/Disc2Dialog.tsx:40-48` | `imports/disc2.test.ts` "[FR-199] stored seq 1 with a manifest at seq 2 → 409 { disc2, 2 }; seq 2 passes", `validate.test.ts` "[FR-199] a model switch never changes the disc2 seq", `manifest.test.ts:84-92` (literal params), `infra/test/config.test.ts` (eeaRegions classify `eu`), `openapi-008` "[FR-199] processor and region are not editable"; web `Disc2Dialog.test.tsx` (seq 2 names the region) | T031 updated notice; T032 "no new acknowledgement is asked" | **PARTIAL** (**SC-M1**: the CI invariant of CL-16 (3) cannot fail for a processor `id` change) |
| FR-211 feedback from any signed-in screen (4 categories, ≤ 2,000), extraction-problem report with optional page permission (CL-17/18/19) | `services/api/src/feedback/{handler,import-ref,repository,rate-limits}.ts`, `routes/create.ts`; `shared/feedback/limits.ts`, `shared/api/feedback.ts`; web `feedback/{FeedbackEntry,FeedbackDialog,support}.tsx`, `app/ShellRoute.tsx:75,122`, `admin/AdminLayout.tsx:65`, `features/imports/{ReportProblemDialog,FieldRow}.tsx`; `infra/lib/constructs/feedback.ts` | `feedback/routes/create.test.ts` (2,500 → 400 `too_big` 2,000; another user's import → 404, no write; `allowPage` → +30 d; replay 200; other body 409; 429 per account and per IP), `feedback/import-ref.test.ts`, `feedback/log-hygiene.test.ts`, `shared/feedback/limits.test.ts` (2,000 emoji code points), `openapi-008` FR-211 block, `cross-account-registry` (`POST /v1/feedback?importRef=foreign`); web `FeedbackDialog.test.tsx`, `ReportProblemDialog.test.tsx` (box unticked by default), `FieldRow.test.tsx`, `Footer.test.tsx`, `App.test.tsx` | T031 `feedback.spec.ts`; T032 us-072 "Feedback is created …", "Report a problem with the page permission …" | IMPLEMENTED+TESTED |
| FR-212 support lists, reads, resolves; page only with permission until resolved or 30 days; delete 12 months after resolution; rules editors read rule errors (CL-20 to CL-24) | `feedback/routes/{list,get,page,resolve}.ts`, `feedback/{page-access,view,common}.ts` (`mayViewPage` = support only), `feedback/repository.ts:223-287` (resolve: REMOVE permission, TTL 365 d), `account/export-worker.ts` (CL-24 projection); web `admin/{FeedbackInbox,FeedbackDetail}.tsx` | `feedback/page-access.test.ts` (30 d − 1 s allowed, + 1 s ended; resolved → ended; vault fallback; `page_unavailable`), `routes/{list,get,page,resolve}.test.ts` (rules editor rule errors only, cannot resolve; double resolve → one audit; audit failure → 503 and no URL), `scenarios/feedback.depth.test.ts` (SC-008-005, resolve races), `account/{export,purge}-worker.test.ts`; web `FeedbackInbox.test.tsx`, `FeedbackDetail.test.tsx` (admin only: no page button; permission ended) | T031 `backoffice-feedback.spec.ts`; T032 us-072 support, rules editor, admin-only, resolve with `expiresAt` | IMPLEMENTED+TESTED |

### User stories

| Req | Product scenarios + refinements | Offline evidence (passing) | Pending | Status |
|---|---|---|---|---|
| US-050 | 4 + 8 | allowance, create/submit/retry route tests, governance depth suite, OriginLine/Timeline tests, AllowanceBanner/ImportWizard/Dashboard tests | T031, T032 (run in T038), T040 | IMPLEMENTED+TESTED offline; acceptance pending. Note **SC-M3** (retry gate on `partially_completed`) |
| US-067 | 6 + 7 | validate/write/read tests, admin ai-config tests, depth switch and fallback tests, disc2 seq-2 test, AiConfigPage tests | T031, T032, T040; T039 optional | IMPLEMENTED+TESTED offline, except the "Re-acknowledgement safeguard" CI proof (**SC-M1**) |
| US-072 | 3 + 10 | feedback create, import-ref, page-access, list/get/page/resolve tests, feedback depth suite (30 days and 12 months with an injected clock), FeedbackDialog/ReportProblemDialog/Inbox/Detail tests | T031, T032, T040 | IMPLEMENTED+TESTED offline; acceptance pending |

Dev-adapted values in T032 match the spec dev notes: quota 20 seeded at 18 then 20 and restored; cap 0 (no resume date) then raised; quota 30, cap USD 0.15 (dev maximum 0.20), model B `maxOutputTokens` 3,000; Haiku as the unapproved model; fake extractor only; one staff sign-up; `CONFIG#ai` restored in `afterAll`.

### Re-run scenarios

| Req | Evidence (passing) | Pending | Status |
|---|---|---|---|
| RR 002 US-065 (quota month in the owner's time zone, configured limit, CL-28) | `admin/user-metadata.test.ts`, `admin/users.test.ts`, depth "a reset of the owner quota is visible at once" | T038 002 admin suite | IMPLEMENTED+TESTED |
| RR 002 US-066 (4 new staff actions audited) | `write.test.ts`, `routes/{get,page,resolve}.test.ts`, `shared/account/audit-limits.test.ts` (46 actions) | T032 audit reads | IMPLEMENTED+TESTED |
| RR 007 US-044 (configured file and page limits with the configured maximum; DISC-2 names the region) | `create.test.ts`, `finalise.test.ts`, `Disc2Dialog.test.tsx` | T038 007 suite | Server side IMPLEMENTED+TESTED; web **PARTIAL** (**SC-M2**: wizard checks the absolute 10/30 and the text hard-codes "30") |

### Non-functional requirements

| Req | Evidence | Status |
|---|---|---|
| NFR-010 | `cross-account/registry.ts` (allowance, foreign `importRef`, `staffRoutes008`), `cross-account-registry.test.ts`, `openapi-008` "[NFR-010] every 008 route is authenticated" and "[NFR-013] … 404 (never 403)" | IMPLEMENTED+TESTED (live cross-account run in T038) |
| NFR-011 | `create.test.ts` 429 per account (10/h) and per IP (30/h); `admin/ai-config.test.ts` scope `admin-ai-config-sub`; `openapi-008` rate-scope test | IMPLEMENTED+TESTED |
| NFR-013 | `infra/test/feedback.test.ts` (exact statements, no PutObject/Delete/ListBucket/Bedrock/SES, boundary), `api-stack.test.ts` (`AISPEND#*` LeadingKeys), iam-reconciliation PASS, security-review APPROVED | IMPLEMENTED+TESTED |
| NFR-014 | audit in the transaction (`write.test.ts`), audit before response (`get`/`page` tests), `log-hygiene.test.ts`, staff reason never logged (grep of `admin/ai-config.ts`, `ai-config/write.ts`) | IMPLEMENTED+TESTED |
| NFR-017 | `infra/config/schema.ts:155-196` (EEA-only, classifies `eu`), strict admin schema without processor or region, no Bedrock change (iam-reconciliation) | IMPLEMENTED+TESTED |
| NFR-020 | `repository.ts` resolve TTL 365 d, HIST TTL 1 year (`keys.ts` `ttl`), `purge-worker.test.ts`, `export-worker.test.ts` | IMPLEMENTED+TESTED |
| NFR-021 | no third-party tool; `log-hygiene.test.ts` | IMPLEMENTED+TESTED |
| NFR-022 | axe in `ui-008.test.tsx`, AllowanceBanner, ImportWizard, Disc2Dialog, AiConfigPage, FeedbackDialog, Inbox and Detail tests; T029 screenshots in `visual/` | IMPLEMENTED+TESTED (component level); T031 keyboard and axe on 4 projects pending |
| NFR-023 | `shared/i18n` completeness and check tests; Paris, Auckland and Los Angeles month tests | IMPLEMENTED+TESTED |
| NFR-024 | T029 screenshots at 320, 768, 1,024 and 1,280 px | PARTIAL: 4-project Playwright run pending (T031) |
| NFR-026 | approval = recorded record in deploy config, prod refuses `synthetic`, no approve control (`AiConfigPage.test.tsx`), `dev-synthetic-approval.md` | IMPLEMENTED+TESTED. Real records come in 011 (hand-off). The prod deploy default model is active "Not benchmarked yet" by the 007 CD-1 owner decision (CL-10 exception) |
| NFR-027 | pins at submit, worker uses pins only, depth switch test, no user-visible change (pins not in the view or the export, CL-15) | IMPLEMENTED+TESTED |
| NFR-029 | `spend.ts` markers + `AiSpendThresholdCrossed`, `observability-stack.ts:563-582` Logs Insights widget, `UsageGauge` 80 % warning; no alarm or metric (CD-1, CD-2 OFF) | IMPLEMENTED+TESTED (free part); alarms are owner decisions |
| NFR-031 | prod cap default 10, maximum 20, guard 25 (`prod.ts:49-51`); `feedback.test.ts:463-483` synth assertion (no alarm, metric filter, state machine, mapping, reserved concurrency) | IMPLEMENTED+TESTED (dev idle cost in T038) |
| NFR-032 | this table; `openapi-008.test.ts` | PARTIAL: `docs/quality/traceability-matrix.md` has no 008 rows yet (T041, after T040) |
| NFR-033 | DISC-2 parameters, FR-150 label tests | IMPLEMENTED+TESTED, with the reservation of **SC-M1** |

### Success criteria

| SC | Evidence | Status |
|---|---|---|
| SC-008-001 | `allowance.test.ts`, depth "quota, cap and file limits take effect at once", reset test | met (offline) |
| SC-008-002 | depth "PUT then immediate create/submit"; `read.ts` consistent read with no cache in `api-imports` | met (offline) |
| SC-008-003 | `validate.test.ts`, depth "[CL-10]", "[CL-14]" | met (offline); T032 pending |
| SC-008-004 | depth "a switch between submit and the worker run" | met |
| SC-008-005 | `page-access.test.ts`, `feedback.depth.test.ts` (30 d + 1 s, resolved, gone, admin without support; every URL audited) | met |
| SC-008-006 | synth assertion (`feedback.test.ts`), `no-bedrock-in-tests` guard green | offline part met; dev part pending (T038) |
| SC-008-007 | i18n completeness, component axe | met at component level; keyboard and axe e2e pending (T031) |
| SC-008-008 | none yet | pending (T031 `e2e-full-run.md`) |

## Contract, data model, tasks and standards

- **Contract** (`contracts/openapi.yaml`): the 8 operations, their roles (`x-staff-roles`), 401/404 documentation, error details (`ai_spend_cap`, `used`, `resetsOn`, `resumesOn`), issue codes and rate scopes match the routers, the CDK route tables and the shared Zod schemas (`tests/contract/openapi-008.test.ts`, all green). The web clients use the shared schemas (`apps/web/src/admin/api-ai.ts`, `api-feedback.ts`, `features/imports/allowance.ts`, `feedback/api.ts`). One documented divergence is minor **SC-m1**.
- **Data model**: keys match data-model §2: `CONFIG#ai/CURRENT`, `HIST#<changedAt>#<version6>`, `USER#<sub>/FEEDBACK#<id>`, GSI2 `FEEDBACK#<status>` / `<createdAt>#<category>#<sub>#<id>`, TTLs. There is no `ScanCommand` in `feedback/`, `ai-config/`, `admin/` or `imports/`. The inbox uses a GSI2 `Query` + `BatchGetItem` (AP-42). The allowance reads are strongly consistent `GetItem`s (AP-57).
- **Roles matrix**: the page view is `support` only (`feedback/routes/page.ts:29`, `common.ts:28`, depth "an admin without the support role never gets the page"). The rules editor sees rule errors only and cannot resolve or open a page (`list.ts:100`, `get.ts:32`, `resolve.ts:29`). AI configuration is admin only (`admin/ai-config.ts:37`; `me.ts:20` capabilities). The reporter's email is not shown (OQ-3). The user-metadata link appears only for roles that manage users (`FeedbackDetail.tsx:225`).
- **Tasks**: T001 to T030, T032, T035 and T036 are `[X]` and their artifacts exist. T031 and T033 are open (in progress). T034 is this review. T037 to T043 come later. Nothing was skipped silently.
- **Standards**: every new route uses the JWT authorizer (`infra/lib/constructs/feedback.ts:29-35`, contract test). Ownership and role checks are done in the handlers. No secret is in the code. `api-feedback` has exact `addToRolePolicy` statements, `LeadingKeys`, the boundary and a 30-day log group. No IAM JSON change was needed (`iam-reconciliation.md` verdict PASS, `apply-iam.sh` not needed for 008; the open 007 v5 boundary item is carried over). CI/CD is unchanged and OIDC only. The `check-bundles` markers were added. There is no stack deviation.
- **Cost constraints**: no new alarm, metric filter, schedule, state machine, event source mapping or reserved concurrency (synth assertion). CD-1 to CD-4 default to OFF (plan). SES is not touched.
- **CL-05 cap versus guard**: the validator requires `default ≤ max` and `guard ≥ 1.25 × max` (`schema.ts:175-189`). Dev is 0.20 / 0.20 / 0.25 and prod is 10 / 20 / 25. Compliant.
- **CL-10 against NFR-026**: an admin cannot approve a model (no control; approval is a reviewed deploy-config record). Prod refuses synthetic records. The PUT refuses a switch to a non-approved model and allows keeping the current active one. Compliant.

## Findings

Format: `[SEV] [REQ] what is wrong → expected → file:line → owner`.

### Major

- **SC-M1** `[SEV: major] [FR-199] [NFR-033] [CL-16 (3)]` The CI invariant that should force a new `disc2` seq when the processor or the region changes is tautological. The seq 1 entry builds its `params` and `processorFingerprint` from `AI_PROCESSOR` at module load. Changing `AI_PROCESSOR` therefore silently rewrites the published seq 1 notice. Users who acknowledged seq 1 are then never asked again, which is the exact failure FR-199 guards against. The test "latest fingerprint equals `processorFingerprint(AI_PROCESSOR)`" is true by construction. The "changing the region … fails the invariant" test compares modified copies, not the source. Only the literal `params` assertion at `manifest.test.ts:84-92` catches a `displayName` or `region` change, and an `id` change passes every test. → The seq 1 entry must hold literals (`params: { processor: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' }`, `processorFingerprint: '<sha256 of amazon-bedrock|eu>'`). The invariant then compares that entry with `AI_PROCESSOR` and fails on any change without a new entry. Same as code-review CR-03. → `packages/shared/src/legal/manifest.ts:106-107`; `packages/shared/src/legal/manifest.test.ts:94-112` → owner: **backend-developer**
- **SC-M2** `[SEV: major] [FR-197] [FR-123] [RR 007 US-044] [CL-01, CL-12]` The wizard still checks and words file and page limits with the absolute `IMPORT_LIMITS` (10 files, 30 pages) instead of the configured `allowance.limits`. When an admin lowers the limits, the user can choose sources that the server then refuses with 400 `too_many_files`/`too_many_pages { max }`. That refusal is not mapped and shows a generic failure. In addition, `errors.issue.too_many_pages` hard-codes "30" in both languages. The re-run "configured file and page limits refused with the configured maximum" (CHK-RR-007-US-044) therefore fails in the UI. → Use `allowance.limits` (fall back to `IMPORT_LIMITS`) for the client checks and messages. Map the 400 issues with `params.max` and the 409 `import_files`/`import_pages` with `details.max`. Change the catalogue texts to `{max, number}`. Add wizard tests with `limits { maxFiles: 3, maxPages: 5 }`. Same as code-review CR-02. → `apps/web/src/features/imports/ImportWizard.tsx:93,157-166` (HEAD); `packages/shared/src/i18n/{en,fr}/errors.json:67` → owner: **frontend-developer**
- **SC-M3** `[SEV: major] [FR-148] [FR-133] [CL-02, CL-04]` The import status screen disables "Retry" whenever the allowance blocks (`gate.block !== null`), including on `monthly_imports`. By CL-02 and the 007 reservation, only a retry from `failed` reserves quota. A retry from `partially_completed` does not, so the server would accept it. A user with an exhausted quota therefore cannot finish a partially completed import, which goes beyond FR-148 ("block **new** imports"). The pause (`ai_spend_cap`) must still block every retry (CL-04). → Block retry on `ai_spend_cap` always, and on `monthly_imports` only when `status === 'failed'`, with the reason text under the same rule. Add tests: quota 20/20 + `partially_completed` → enabled; `failed` → disabled. Same as code-review CR-01. → `apps/web/src/features/imports/ImportStatus.tsx:167-171,225-228` (HEAD) → owner: **frontend-developer**

### Minor (can be deferred as follow-ups)

- **SC-m1** `[SEV: minor] [FR-197] [CL-12]` When the uploads plus the vault documents exceed the configured `maxPages`, `POST /v1/imports` answers 409 `LIMIT_REACHED import_pages { max: <configured> }` (the 007 shape). It does not answer 400 `too_many_pages { max }` as CL-12 and the contract summary (`openapi.yaml:25-27`) describe. The configured maximum is correct, and the 007 contract still lists `import_pages`. → Either answer 400 `too_many_pages` for the combined total, or add one sentence to CL-12 and the contract summary saying that the vault-inclusive total keeps the 007 409 `import_pages` with the configured `max`. The web mapping is part of SC-M2. → `services/api/src/imports/routes/create.ts:199-206` → owner: **backend-developer** (or se-architect for the spec sentence)
- **SC-m2** `[SEV: minor] [NFR-029] [CL-07]` The `AiSpendThresholdCrossed` log carries `totalMicroUsd`, while CL-07 names `spentMicroUsd`. The runbook query (`docs/runbooks/imports.md:395`) uses `totalMicroUsd`, so operations are consistent. Only the spec wording differs. → Rename the field to `spentMicroUsd` (and the runbook query), or amend CL-07. → `services/api/src/imports/ai/spend.ts:146-151` → owner: **backend-developer**
- **SC-m3** `[SEV: minor] [CL-22] [FR-212]` After a resolve that this screen did not make (a 409 body, or a refetch after a colleague resolved), the detail keeps showing the source page until it is closed or expires (≤ 60 s). The server refuses new URLs, but the screen contradicts "Page permission ended". → Render `SourcePage` only while `status === 'open'`. Same as code-review CR-06. → `apps/web/src/admin/FeedbackDetail.tsx:303-309` → owner: **frontend-developer**
- **SC-m4** `[SEV: minor] [NFR-029] [CL-14]` At HEAD, `AiConfigActiveModelInvalid` is logged on every config read, while the runbook says "once per container and (version, model)". A fix is already in the worktree (`read.ts` memo). → Commit it with a test. Same as code-review CR-10. → `services/api/src/ai-config/read.ts:200-210` (HEAD) → owner: **backend-developer**
- **SC-m5** `[SEV: minor] [housekeeping]` Commit `43dc48f` rewrites 15 screenshots of slice 004 (`docs/quality/004-reminders-calendar-email/visual/*.png`) with no 008 task naming them. This is probably a side effect of the T029 visual run after the shell change (feedback entry in the footer). → Keep them only if they are a deliberate refresh (say so in the PR body), else restore them from `origin/main`. → `docs/quality/004-reminders-calendar-email/visual/` → owner: **nextjs-ui-designer**

### Informational (no action for this iteration)

- I-1: CR-05 (latent): `validate.ts` prunes and compares model settings against the global defaults, while `read.ts` would merge deploy per-model defaults. This cannot happen today, because the CDK emits no `modelSettings` (`infra/lib/constructs/imports.ts:137`).
- I-2: `docs/quality/traceability-matrix.md` has no 008 section yet. It is planned in T041, after T040. This review's table is the input for it. That is why this reviewer did not edit the matrix in iteration 1.
- I-3: the requirements checklist items are still unticked. T043 marks them after T040.
- I-4: R-3 of the security review (`LeadingKeys` per item inside `TransactWriteItems`) is proven live only in T038.

## Coverage

- Requirements: 9 FR + 3 US + 3 re-runs + 16 NFR = 31. **24/31 are IMPLEMENTED+TESTED.** 7 are PARTIAL: FR-197 and RR 007 US-044 (SC-M2), FR-199 and US-067 (SC-M1), US-050 (SC-M3), and NFR-024 and NFR-032 (their evidence is pending: T031, T041). There are no MISSING, no IMPLEMENTED-UNTESTED and no DEVIATES items. Once SC-M1 to SC-M3 are fixed, the count becomes 29/31, with the last 2 waiting on the pending tasks.
- Success criteria: 6/8 met offline. SC-008-006 (dev part) and SC-008-008 are pending.

## FINDINGS_BY_OWNER

- backend-developer: SC-M1 (major), SC-m1, SC-m2, SC-m4
- frontend-developer: SC-M2 (major), SC-M3 (major), SC-m3
- aws-infrastructure-engineer: none
- aws-iam-security-engineer: none
- test-writer: none (the SC-M1 to SC-M3 test additions belong to the owners' fixes; T031 and T032 evidence pending)
- nextjs-ui-designer: SC-m5

## Iteration 2 entry criteria

SC-M1 to SC-M3 fixed and committed with tests. Typecheck, lint, the 008 test scope and the dev synth green again. SC-m1 to SC-m5 either fixed or logged as follow-ups in `orchestrator-notes.md`.

---

# Iteration 2 (commit `b663ef0`)

Date: 2026-12-28. Scope: `git diff 43dc48f..b663ef0` (64 files). No file under `infra/` changed, so synth was not re-run, as the coordinator agreed. The worktree was clean when this check ran.

## Verdict

**APPROVED.** 0 blockers, 0 majors, 0 open minors. The remaining items are pending evidence from later tasks (T038 dev run, T041 matrix), not defects.

## Resolution of iteration 1 findings

| Finding | Resolution in `b663ef0` | Verified |
|---|---|---|
| SC-M1 (FR-199, CL-16 (3)) | `packages/shared/src/legal/manifest.ts:104-106`: the seq 1 entry now holds literals (`params { processor: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' }`, `processorFingerprint '64a836f4…bb2d'`), and the `AI_PROCESSOR` import was removed. `manifest.test.ts:94-106` compares the latest entry with `processorFingerprint(AI_PROCESSOR)` and with the literal hash. The tautological "modified copy" test was removed | **Fixed.** The literal equals `sha256("amazon-bedrock|eu")` (recomputed). Any change of `AI_PROCESSOR` id, region or name without a new `disc2` seq now fails the test |
| SC-M2 (FR-197, RR 007 US-044, CL-12) | `ImportWizard.tsx`: `maxFiles` and `maxPages` come from `gate.allowance.limits`, with the 007 constants used only until the allowance loads. They drive the client checks, the vault selector and the summary. 400 `too_many_files`/`too_many_pages` are mapped with `params.max`, and 409 `import_files`/`import_pages` with `details.max`. The catalogue texts no longer hard-code 30 (`errors.issue.too_many_pages` takes `{max, number}`; `imports` failure text is neutral, in FR and EN). Tests: `ImportWizard.test.tsx:327-362` (limits 3 and 5, 400 `too_many_pages` with max 5) | **Fixed** |
| SC-M3 (FR-148, FR-133, CL-02, CL-04) | `ImportStatus.tsx:143-146`: `retryBlocked = ai_spend_cap \|\| (monthly_imports && status === 'failed')`, and the reason text follows the same rule. Tests: `ImportStatus.test.tsx:219` (20/20 + `partially_completed` → enabled), `:240` (pause blocks `partially_completed`), and the `failed` case | **Fixed** |
| SC-m1 (CL-12) | spec CL-12 now says the vault-inclusive page total keeps the 007 409 `import_pages` with the configured `max`. The web maps it with `details.max` | **Resolved** (spec matches the build) |
| SC-m2 (CL-07) | spec CL-07 now names `totalMicroUsd` and `ReturnValues: ALL_NEW` (as built, data-model T002) | **Resolved** |
| SC-m3 (CL-22) | `FeedbackDetail.tsx`: `SourcePage` renders only when `showPage && item.status === 'open' && canViewPage`. Test with a detail resolved (`FeedbackDetail.test.tsx:113`) | **Fixed** |
| SC-m4 (CL-14, NFR-029) | `ai-config/read.ts`: the `AiConfigActiveModelInvalid` log has a per-container memo on `(version, activeModelId)`, with a test in `read.test.ts` | **Fixed** |
| SC-m5 (housekeeping) | the 15 slice 004 screenshots were restored. `git diff origin/main b663ef0 -- docs/quality/004-reminders-calendar-email` is empty | **Fixed** |

The other code-review items in the same commit (CR-04 transaction token, CR-07 typed `useAdminMe`, CR-08 idempotency key renewal, CR-09 503 log, CR-11 timeout) do not change any spec statement. They are noted, not re-reviewed here.

## Evidence updated from "pending"

- **T031 Playwright** (`tests/e2e/{import-allowance,feedback,backoffice-ai,backoffice-feedback}.spec.ts`, `governance-visual.a11y.spec.ts`): 57 behaviour tests (13 + 8 + 14 + 22) pass on chromium, firefox, webkit and mobile-320. They cover the allowance (2 left, exhausted with the date and manual entry, paused with and without a date, 409 mapping), DISC-2 at seq 2 naming the region, feedback from the shell and the back office (2,500 characters refused), the report with the permission box off by default, the AI page (switch, unapproved disabled, out of bounds, conflict, history), the inbox for each role (page view, resolve), the label, keyboard-only paths, and axe at 320 px and desktop in FR and EN.
- **SC-008-008** (`e2e-full-run.md`): 485 tests per project. Final state: chromium 480/0 failed, webkit 467/0, mobile-320 479/0, firefox 471 with 1 failure. That failure was `auth.spec.ts:128`, an older race in the sign-up spec that 008 did not cause. It was fixed by the orchestrator and passed 3/3 with `--repeat-each=3`. The load flakes on webkit and firefox passed on rerun. No older spec broke because of 008's shell or dashboard changes. **Met.**
- **NFR-022, NFR-024, SC-008-007**: the e2e keyboard and axe runs on the 4 projects are now present. **IMPLEMENTED+TESTED.**
- FR-148 to FR-150, FR-196, FR-197, FR-199, FR-211, FR-212 and US-050, US-067, US-072 now have the UI acceptance evidence of T031 in addition to the unit, depth and contract tests.

## Checks for iteration 2

| Check | Result |
|---|---|
| Orchestrator full local run on `b663ef0` (reported) | api 3,795 passed / 2 skipped; shared 933; web 1,130; contract 754; infra 869 / 14 skipped (green) |
| Reviewer confirmation (foreground) | `packages/shared` `src/legal src/i18n`: 5 files, 59 passed. `apps/web` `ImportStatus`, `ImportWizard`, `FeedbackDetail` tests (`--testTimeout=40000 --maxWorkers=2`): 3 files, 43 passed |
| synth | not re-run: no `infra/` change since iteration 1 (iteration 1 dev synth passed) |

## Coverage (iteration 2)

- Requirements: **30/31 IMPLEMENTED+TESTED** (9 FR, 3 US, 3 re-runs, 15 of 16 NFRs). The remaining item, **NFR-032**, is PARTIAL only because the 008 rows of `docs/quality/traceability-matrix.md` are written by T041 after T040. The traceability table of this report is its input.
- Success criteria: 7/8 met. SC-008-006 is met offline (synth assertion, no-Bedrock guard); its dev part (idle cost, `AWS/Bedrock Invocations` = 0, `AISPEND#` unchanged) is recorded in T038.
- Still pending by plan, not missing: T032 dev acceptance run and the R-3 live `LeadingKeys` proof (T038), QA (T040), matrix (T041), checklist marking (T043).

## Findings (iteration 2)

None open. `FINDINGS_BY_OWNER`: all agents none.
