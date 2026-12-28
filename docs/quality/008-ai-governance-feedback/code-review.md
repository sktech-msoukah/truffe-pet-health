# Code review: 008-ai-governance-feedback (T033, iteration 1)

Date: 2026-12-28 · Executor: code-reviewer · Scope: `git diff origin/main...HEAD` on branch `008-ai-governance-feedback` (HEAD 43dc48f, 5 commits, 308 files). `tests/e2e` (T031, in progress) is out of scope.
Inputs: spec.md (CL-01 to CL-30), plan.md (D1 to D16), data-model.md v1.1, contracts/openapi.yaml; [orchestrator-notes.md](orchestrator-notes.md), [security-review.md](security-review.md), [iam-reconciliation.md](iam-reconciliation.md).
Requirements in scope: FR-148, FR-149, FR-150, FR-196, FR-197, FR-198, FR-199, FR-211, FR-212, US-050, US-067, US-072, NFR-010, NFR-013, NFR-014, NFR-021, NFR-027.
Mode: read-only. No product code changed, no AWS call, no commit.

## Verdict

**CHANGES_REQUESTED.** No critical or high finding. 3 medium findings (one DISC-2 invariant gap, two web state defects on the quota and file-limit paths) and 8 low findings. The backend core is sound: the config transaction, version conditions, strongly consistent config reads, pause-then-quota order, pins, the resolve chain and the page exception all behave as the data model says, and the tests assert real behaviour.

| Severity | Count |
|---|---|
| Critical / High | 0 |
| Medium | 3 (CR-01 to CR-03) |
| Low | 8 (CR-04 to CR-11) |
| Info | 5 |

## Quality gates (run by the reviewer, foreground)

| Gate | Command | Result |
|---|---|---|
| API unit + depth | `services/api`: `npx vitest run src/feedback src/ai-config src/admin src/imports src/platform src/scenarios src/account` | 118 files, 1,633 tests: 1,632 passed, 1 timeout (`imports/scenarios/pipeline.test.ts` first case, 5 s default under load). Re-run alone: 26/26 passed in 50 s (CR-11) |
| Web | `npm test -w @truffe-pet-health/web -- src/admin src/feedback src/features/imports src/components/ui/ui-008.test.tsx src/app src/dashboard src/records --testTimeout=40000 --maxWorkers=2` | 53 files, 418 tests passed |
| i18n parity | key, placeholder and identical-text scan of `admin`, `errors`, `feedback`, `imports`, `legal` (FR/EN) | no missing key, no placeholder mismatch; identical strings are real cognates (Date, Page, Source, Import) |
| Web hygiene | grep of changed web files for `style={`, `localStorage`, `sessionStorage`, `indexedDB`, `dangerouslySetInnerHTML`, `console.log` | none |

Typecheck and `cdk synth` were not re-run (the orchestrator runs them once per wave).

## Focus areas

| Area | Result | Evidence |
|---|---|---|
| Config transaction and version conditions | PASS (CR-04 low) | `ai-config/write.ts:120-200`: 3 Puts, `#version = :v` or `attribute_not_exists(PK)` at v0, `ALL_OLD`, items built once, ≤ 3 retries on retryable cancellations, reasons read through `ddb-errors.ts`; `admin/ai-config.ts:225` checks `If-Match` against a consistent read before validating, a lost race maps to 409 with a fresh view (`:241`) |
| Strongly consistent config reads, no deny caching | PASS | `api-imports` and `api-admin` call `readAiRuntimeConfig({ consistent: true })` with no `cacheMs` (create `:189`, submit/retry via `readAllowanceInputs`, admin `:198,224,245`, user-metadata); only the worker passes `cacheMs: 60_000` (`worker/handler.ts:92`) |
| Pause and quota paths and their order | PASS server-side (CR-01 web) | `allowance.ts:143-155` pause first, quota only on create; submit `:66` and retry `:167` check the pause after the replay branch and before any write; the 007 reservation stays authoritative; 409 details carry `used` and `resetsOn` |
| Pins and worker settings | PASS (CR-05 latent) | submit and retry pin `effectiveModelId`, `settingsFor(...)`, `cfg-v<n>`; retry re-pins only when `needsReservation` (`repository.ts:1381`); worker reads `META.modelSettings` (`extract.ts:213-230`) and `META.limits.maxPages` (`finalise.ts:283-292`); Bedrock maps them to `inferenceConfig` |
| DISC-2 invariant | GAP (CR-03) | the manifest computes its fingerprint from `AI_PROCESSOR`, so the invariant test cannot fail |
| Feedback routes | PASS (CR-09, CR-10 low) | replay before rate limit, conditional `PutItem` with `ALL_OLD`, server-resolved import reference with owner 404 and no oracle, GSI2 KEYS_ONLY loop ≤ 3 calls with status re-check, audit before response, `AuditWriteError` → 503 |
| Page access | PASS | role, category, `importRef`, `open`, strict `pagePermissionUntil > now`, keys only from stored ids, 403/404 → `page_unavailable`, presign 60 s, `no-store`, URL never logged (security review section 1 confirmed) |
| Resolve race | PASS server, low on web (CR-06) | `ALL_OLD` decides without re-read; exactly one audit entry; concurrent resolve test (`resolve.test.ts:137`) |
| Web state handling | CR-01, CR-02, CR-06, CR-07, CR-08 | allowance cache from 409 (`allowance.ts:89-97`), conflict dialog keeps the edited snapshot until reload (`AiConfigPage.tsx:539-559`), page URL query `gcTime 0`, `retry false`, dropped on resolve (`api-feedback.ts:141-176`) |
| i18n FR/EN | PASS (one stale text, CR-02) | parity scan clean; `errors.issue.too_many_pages` still says 30 |
| Tests assert real behaviour | PASS (CR-03, CR-11) | transaction shapes, conditions, tokens, audit counts, consistency flags and `expectAllCommandsSafe` are asserted on the mocked commands; two DISC-2 tests are tautological |

## Findings

| Id | Severity | File:line | Owner | Finding | Fix |
|---|---|---|---|---|---|
| CR-01 | Medium | `apps/web/src/features/imports/ImportStatus.tsx:225-228` (also `:167-171`) | frontend-developer | The retry button is blocked whenever `gate.block !== null`, including `monthly_imports`. A retry from `partially_completed` never reserves quota (`needsReservation` is true only for `failed`, `services/api/src/imports/quota.ts:151-152`; CL-02 "retry (from `failed`) reserve"), so a user with an exhausted quota cannot continue a partially completed import although the server would accept it [FR-148] [FR-133] | Block retry on `ai_spend_cap` always, and on `monthly_imports` only when `view.status === 'failed'`; show the reason text under the same rule; add a test: quota 20/20 + `partially_completed` → retry enabled, `failed` → disabled |
| CR-02 | Medium | `apps/web/src/features/imports/ImportWizard.tsx:157-171`, `:195-199`; `packages/shared/src/i18n/{en,fr}/errors.json:67` | frontend-developer (i18n text: frontend-developer) | The wizard still checks and words file and page limits with the absolute `IMPORT_LIMITS` (10/30), not the configured `allowance.limits` (CL-01, CL-12). When an admin lowers `maxFiles` or `maxPages`, the wizard accepts the sources, then the server answers 400 `too_many_files`/`too_many_pages { max }`, which `errorMessage` does not map (generic `wizard.failed`); a 409 `import_pages` is worded with the constant 30, not `details.max`; `errors.issue.too_many_pages` hard-codes "30" in both languages [FR-197] [FR-123] | Use `gate.allowance?.limits ?? IMPORT_LIMITS` for the client checks and messages; map 400 `VALIDATION_FAILED` issues `too_many_files`/`too_many_pages` with `params.max`, and 409 `import_files`/`import_pages` with `details.max`; change the two catalogue texts to `{max, number}`; add wizard tests with `limits { maxFiles: 3, maxPages: 5 }` |
| CR-03 | Medium | `packages/shared/src/legal/manifest.ts:106-107`; tests `packages/shared/src/legal/manifest.test.ts:94-112`, `services/api/src/ai-config/validate.test.ts:191-199` | backend-developer | The `disc2` seq 1 entry derives `params` and `processorFingerprint` from `AI_PROCESSOR` at module load. A change of `AI_PROCESSOR` therefore rewrites the published entry instead of forcing a new seq, and the invariant test "latest fingerprint equals `processorFingerprint(AI_PROCESSOR)`" is true by construction. The second test compares the entry with modified copies, not with the source, so it cannot fail either. Only the literal `params` assertion of the older test still catches a `displayName` or `region` change; a change of `id` passes everything [FR-199] [NFR-027] [NFR-033] (CL-16) | Write the seq 1 entry with literals: `params: { processor: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' }` and `processorFingerprint: '<hex of amazon-bedrock|eu>'`; keep the test that compares the latest entry with `processorFingerprint(AI_PROCESSOR)` and `AI_PROCESSOR.displayName/region` (it now fails on any code change without a new entry); drop the tautological "modified copy" test or turn it into a test of the comparison helper |
| CR-04 | Low | `services/api/src/ai-config/write.ts:142-143`, `:186-189` | backend-developer | `ClientRequestToken` is deterministic across HTTP requests (`staffSub|fromVersion|bodyHash`) while the items are not (`changedAt`, `auditId` are new per request). The in-request retries resend the same command, so this determinism adds nothing; the version check at `admin/ai-config.ts:225` already covers cross-request replays. If DynamoDB keeps the token of a cancelled call, an admin who gets a 503 (persistent `TransactionConflict`) and saves the same body again within 10 minutes receives `IdempotentParameterMismatchException`, mapped to a 409 whose current view has the admin's own version: the conflict dialog reloads the same version and the save keeps failing. The comment "already applied" is also not guaranteed | Derive the token from the built items (`sha256(auditId | fromVersion)`), and map `IdempotentParameterMismatchException` to `ServiceUnavailableError` (or re-read and answer 409 only if the version moved); add a test |
| CR-05 | Low (latent) | `services/api/src/ai-config/validate.ts:122-135`; `services/api/src/ai-config/read.ts:187`, `:139` | backend-developer | The R-01 fix compares and prunes model settings against the global `AI_CONFIG_DEFAULT_MODEL_SETTINGS`, while the resolver merges deploy per-model settings (`AI_DEFAULTS.modelSettings`) under the stored map. If a deploy ever sets per-model defaults, an admin who sets a model to 2,000/0/60 has the entry dropped as "default" and the runtime silently uses the deploy value; an unedited save reports `modelSettings` changed. Not reachable today: the CDK emits no `modelSettings` (`infra/lib/constructs/imports.ts:137`) | Either remove `modelSettings` from `parseDeployDefaults` (one source of defaults), or expose the deploy per-model map on `AiRuntimeConfig` and use it in `effective()` and `isDefault()` (and in `settingsFor`); add a test with a deploy per-model default |
| CR-06 | Low | `apps/web/src/admin/FeedbackDetail.tsx:303-309` | frontend-developer | `SourcePage` renders on `showPage` alone. When the detail becomes `resolved` by another path than this screen's resolve (409 conflict body, refetch on focus after a colleague resolved it), the page and its URL stay on screen until closed or expired. The server refuses new URLs, so the exposure is ≤ 60 s, but the screen contradicts the "permission ended" state [FR-212] (CL-22) | Render `SourcePage` only when `showPage && item.status === 'open' && canViewPage`, and reset `showPage` when the status changes; add a test with a detail refetched as resolved |
| CR-07 | Low | `apps/web/src/admin/AdminGuard.tsx:57-58`; `apps/web/src/api/admin.ts` (`useAdminMe`) | frontend-developer | Open R-02: `useAdminMe` is typed `{ roles }` and the guard casts the data to `AdminMeSchema` to read `capabilities` | Type `useAdminMe` with `z.infer<typeof AdminMeSchema>` (parse with that schema) and remove the cast |
| CR-08 | Low | `apps/web/src/features/imports/ReportProblemDialog.tsx:57`, `:90`; `apps/web/src/feedback/FeedbackDialog.tsx:52`, `:76` | frontend-developer | One `Idempotency-Key` is kept for the life of the form and renewed only on success. If a first send was stored but its response was lost (timeout, 503 after the write), and the user edits the text or the page box before sending again, the server answers 409 `idempotency_key_reused` and the report cannot be sent from this form | Renew the key when the body changes after a failed attempt (keep it when the user resends the same body); add a test |
| CR-09 | Low | `services/api/src/feedback/common.ts:134-145`; `services/api/src/admin/ai-config.ts:259-267` | backend-developer | Security I-5: a 503 built from `AuditWriteError` or `ServiceUnavailableError` is answered without a log line, so an audit-table outage on staff routes is visible only in the access log | Log `{ event: 'AuditWriteFailed' or 'ServiceUnavailable', correlationId, errorName }` (no data, no URL) before returning the 503 |
| CR-10 | Low | `services/api/src/ai-config/read.ts:200-210` | backend-developer | `AiConfigActiveModelInvalid` is logged by `resolveAiConfig` on every read while the stored model is not deployed: every allowance read, create, submit and retry in `api-imports` and every admin GET. The runbook and the dashboard widget count these events (`observability-stack.ts:563-582`, `docs/runbooks/imports.md:403-411`), so counts mean requests, not occurrences | Log once per container and `(version, activeModelId)` (module-level memo), or log only on the pin paths (submit, retry) and the admin GET; keep the `warnings` field of the view as is |
| CR-11 | Low | `services/api/src/imports/scenarios/pipeline.test.ts:31` | test-writer | The first scenario hits the 5 s default timeout when run with the other 117 files (cold module evaluation); it passes alone (26/26, 50 s). A flaky gate in the full wave | Give the scenario `describe` a timeout (for example `{ timeout: 30_000 }`) or warm the world in `beforeAll` |

### Low, backend, contract alignment (folded into CR-02)

`services/api/src/imports/routes/create.ts:77-79` answers 400 `too_many_pages { max }` for the upload estimates, but `:199-205` answers 409 `LIMIT_REACHED { limit: 'import_pages', max }` when vault pages push the total over the same configured limit. CL-12 names the 400. Owner backend-developer: use the 400 `too_many_pages { max }` for the total too (or record the 409 as the 007 behaviour in the contract), so the web maps one code; the web fix of CR-02 must handle whichever stays.

## Info (no action required)

- **I-1 (R-01 closed).** `validate.ts:120-137` now compares effective settings; the unedited web save returns `no_changes`, and the stored map stays minimal. Residual risk is CR-05.
- **I-2 (R-03).** The page frame reserves 1200 × 1600 (`FeedbackDetail.tsx:44-46`). `AspectBox` keeps the space, so there is no layout shift; a landscape page is letterboxed. Acceptable for a support-only view; adding `width/height` to the page-URL response would be a contract change for 011.
- **I-3.** A replay of `POST /v1/feedback` after the report was resolved answers `status: 'open'` (`create.ts:59`), because the contract `FeedbackCreated.status` is the literal `open`. Harmless; noted for the contract owner.
- **I-4.** After a successful config save, a failing spend read in `buildView` (`admin/ai-config.ts:257`) answers 5xx although the change is saved; the next GET shows it. Rare (one consistent `GetItem`); acceptable.
- **I-5.** The allowance cache is not invalidated after a successful create or submit; with `staleTime 0` every remount and focus refetches, so screens converge. No action.

## Regressions 002 / 005 / 007

- 002: `user-metadata.ts` now reads the limit through the resolver (consistent, no 60 s cache) and the quota month in the owner's zone (CL-28); `admin/me`, `users`, `handler` tests green. `ADMIN_LEADING_KEYS` gains `AISPEND#*` only.
- 005/006: export projection of `Feedback` (`export-worker.ts:407-418`) keeps `importRef { importId, field }` and drops `requestHash`; purge covered by `purge-worker.test.ts`.
- 007: create, submit, retry, worker, spend and finalise suites green with an absent `CONFIG#ai`; `addSpend` removed as asked in the orchestrator notes; `checkImportCounts` replaced by the configured limits (see the contract note above).

## Routing summary

| Owner | Findings |
|---|---|
| frontend-developer | CR-01, CR-02 (web part and i18n texts), CR-06, CR-07, CR-08 |
| backend-developer | CR-03, CR-04, CR-05, CR-09, CR-10, the create 400/409 alignment |
| test-writer | CR-11 |
| aws-infrastructure-engineer, technical-writer | none (runbook wording follows CR-10 if the log rule changes) |

Merge rule: CR-01 to CR-03 must be fixed before T037; the low findings may be fixed in the same pass or carried with an explicit note in the PR body.

---

# Iteration 2 (2026-12-28)

Scope: `git diff 43dc48f..b663ef0` (1 commit, "review loop 1 fixes and Playwright specs") plus the T031 Playwright specs now in `tests/e2e` (`import-allowance`, `feedback`, `backoffice-ai`, `backoffice-feedback`, fixtures `governance-setup.ts`, `account-api.ts`). Same rules: read-only, no AWS, no commit.

## Verdict

**APPROVED.** All 11 iteration-1 findings are fixed, each with a test that exercises the behaviour. I found no regression. Two info notes remain; neither blocks T037.

## Gates re-run by the reviewer (foreground)

| Gate | Result |
|---|---|
| `services/api`: `npx vitest run src/ai-config src/admin/ai-config.test.ts src/feedback src/imports/scenarios/pipeline.test.ts` | 13 files, 159 tests passed |
| `packages/shared`: `npx vitest run src/legal src/ai` | 4 files, 29 tests passed |
| web: `FeedbackDetail`, `AdminLayout`, `ImportStatus`, `ImportWizard`, `ReportProblemDialog`, `FeedbackDialog` tests | 6 files, 58 tests passed |
| Full suites | not re-run; the orchestrator's run on b663ef0 is recorded in the coordinator message and in [e2e-full-run.md](e2e-full-run.md) |

## Fix verification

| Id | Status | Evidence |
|---|---|---|
| CR-01 | Fixed | `ImportStatus.tsx:143-146`: `retryBlocked` = pause, or `monthly_imports` only when `view.status === 'failed'`; the reason and `aria-describedby` follow the same rule. Tests: 20/20 + `partially_completed` enabled, 20/20 + `failed` disabled, pause blocks `partially_completed` |
| CR-02 | Fixed | `ImportWizard.tsx:105-107` uses `allowance.limits` (absolute limits only before load) for pre-checks, the vault picker and the summary; `errorMessage` maps 400 `too_many_files`/`too_many_pages` (`params.max`) and 409 `import_files`/`import_pages` (`details.max`); `errors.issue.too_many_pages` and `imports` reason texts no longer say 30 (FR/EN). The 409 `import_pages` for vault totals stays and is now written into spec CL-12 (SC-m1). Tests: configured 3 files / 5 pages |
| CR-03 | Fixed | `manifest.ts:104-106` holds literals (`params`, fingerprint `64a836f4…bb2d`) and no longer imports `AI_PROCESSOR`. `manifest.test.ts` and `validate.test.ts:191-199` compare the literal with `processorFingerprint(AI_PROCESSOR)` and with the hex, so a code change without a new seq now fails. The tautological test is removed |
| CR-04 | Fixed | `write.ts:142-143`: the token is `sha256(auditId | fromVersion)`; the command is built once, so retries inside one request resend the same token and a new request gets a new one. `IdempotentParameterMismatchException` maps to 503 (`:186-188`). Tests cover both |
| CR-05 | Fixed | `read.ts` exposes `deployModelSettings`; `validate.ts:122-134` prunes and compares against `deployModelSettings[id] ?? global defaults`, the same source `resolveAiConfig` merges. Test with a deploy per-model default: sending it is `no_changes`, and setting the global defaults is kept as a change |
| CR-06 | Fixed | `FeedbackDetail.tsx:303`: `showPage && item.status === 'open' && canViewPage`. The test resolves through a 409 whose current item is `resolved` and asserts that the image and the URL are gone from the DOM |
| CR-07 | Fixed | `api/admin.ts`: `useAdminMe(): UseQueryResult<AdminMe>` (`z.infer<typeof AdminMeSchema>`); the cast in `AdminGuard.tsx` is removed |
| CR-08 | Fixed | `ReportProblemDialog.tsx` and `FeedbackDialog.tsx`: the key is renewed when the body signature differs from the last attempt and kept for a plain resend; reset on success. Tested |
| CR-09 | Fixed | `feedback/common.ts:40-52` `logAuditWriteFailed` (event, action, correlationId, errorName); used by `guarded(…, action)` on the 5 feedback routes and by the PUT config 503. `log-hygiene.test.ts` and `admin/ai-config.test.ts` assert the line and that no reason text leaks. See I-6 |
| CR-10 | Fixed | `read.ts:205-216`: logged once per container and `(version, activeModelId)`; the memo is cleared by `resetAiConfigCache`. Tested (1 line for 2 reads, a second line for a new version) |
| CR-11 | Fixed | `pipeline.test.ts:30`: `describe(…, { timeout: 60_000 })` |

No regression found in the touched code: the feedback route bodies changed only by the extra `action` argument (whitespace-insensitive diff); `settingsFor` and the pins are unchanged; the 15 slice-004 screenshots rewritten by 43dc48f are restored from `origin/main` (SC-m5).

## Playwright specs (T031)

- They cover the slice's user-facing rules: allowance remaining / exhausted / paused with and without a date, 409 mapping on create, dashboard and entry points, DISC-2 seq 2 "updated notice" with the region, the "Imported with AI" label, the feedback entry (2,500 characters refused, idempotency key sent, 429 keeps the text, offline), the report dialog (box off by default, `importRef` and `allowPage`, review untouched), the AI config page (admin only, unapproved model disabled, `If-Match` `"v3"`, out-of-bounds focus, `noChanges`, conflict dialog loads the colleague's values), the inbox and detail by role (support, admin without support, rules editor), the page refusals in words, the page view with zoom, plain-text rendering, resolve with confirmation, and keyboard-only paths.
- The assertions check behaviour: request bodies and headers captured by the mock, "nothing sent" checks (`writes`/`puts` empty), focus targets, `aria-disabled` with accessible descriptions. No `waitForTimeout`, `test.only` or storage access in the 4 specs.
- The page view asserts that the presigned address is neither in the page URL nor in the DOM text (`backoffice-feedback.spec.ts:128-129`).
- `e2e-full-run.md` records 4 projects with the new 57 tests green after spec fixes; the remaining failures are documented load flakes unrelated to 008, and `auth.spec.ts:128` is fixed in this commit.

## Remaining notes (info, no action required for T037)

| Id | File:line | Owner | Note |
|---|---|---|---|
| I-6 | `services/api/src/feedback/common.ts:40-52` (used at `:66-69` and `admin/ai-config.ts:267`) | backend-developer (optional) | The `AuditWriteFailed` event is written for every 503 of these routes, also when the cause is not the audit table (a persistent `TransactionConflict`, an S3 `HeadObject` 5xx). `errorName` tells them apart, but a Logs Insights query on the event name over-counts audit outages. Optional: name it `StaffRouteUnavailable` with `cause: 'audit' | 'other'`, or log `AuditWriteFailed` only when `err instanceof AuditWriteError` |
| I-7 | `tests/e2e/backoffice-feedback.spec.ts:121` | test-writer (optional) | `getByText(/2026/).first()` is a weak check of the permission end date; asserting the formatted `permission.active` text with the seeded date would pin it. The e2e specs do not repeat the CR-01 (retry of `partially_completed` with the quota exhausted) and CR-02 (configured limits in the wizard) cases; the unit tests cover them, so this is optional |

Iteration-1 I-1 to I-5 stand as written.
