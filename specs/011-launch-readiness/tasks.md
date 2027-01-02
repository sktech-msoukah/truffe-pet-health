# Tasks: 011-launch-readiness

**Input**: [spec.md](./spec.md) (CL-01 to CL-34, OQ-1 to OQ-20, LA-01 to LA-12), [plan.md](./plan.md) (owner constraints, cost decisions CD-1 to CD-10, D1 to D13, follow-up disposition, **Owner actions (end of project)** OA-1 to OA-20), [data-model.md](./data-model.md), [contracts/openapi.yaml](./contracts/openapi.yaml), [research.md](./research.md), [quickstart.md](./quickstart.md)
**Format**: `- [ ] Tnnn [P?] [US-xxx] [FR-xxx] [NFR-xxx] Description (files) (deps) → executor: <agent> · model: <sonnet|haiku|opus> · test: <files>`
`[P]` means the task can run in parallel with the other `[P]` tasks of the same wave (no shared file). **CD-gated** tasks must not start before the orchestrator records the owner's approval of that CD in `docs/quality/011-launch-readiness/orchestrator-notes.md`.

## Global rules (apply to every task)

**Read first.** spec.md CL-01 to CL-34, plan.md (owner constraints, cost decisions, D1 to D13) and data-model.md.

**Libraries.** Check every library API in Context7 first:
- PDFKit: `new PDFDocument({ pdfVersion, subset: 'PDF/UA', tagged, lang, displayTitle, info })`, `doc.struct`, `doc.addStructure`, `markContent`/`markStructureContent`/`endMarkedContent`, `doc.table` tagging, `doc.font` with TTF buffers, page events for footers
- `pdfjs-dist` (tests): `getDocument`, `getTextContent`, `getStructTree`, `commonObjs` fonts
- CDK `NodejsFunction` `bundling.nodeModules`, `commandHooks`; `DynamoEventSource` `filters`, `FilterCriteria`, `FilterRule.notExists()`, `SqsDlq`, `maxBatchingWindow`
- Web Share API level 2 (`navigator.canShare({ files })`, `navigator.share`), i18next `addResourceBundle` and `i18next-resources-to-backend`, react-i18next Suspense
- `autocannon` programmatic API; AWS SDK v3 `CreateBackupCommand`, `RestoreTableFromBackupCommand` (`BillingModeOverride`), S3 `ListObjectVersions`, `CopyObject` with `versionId`

**Dependencies.** **Do not run `npm install`.** The orchestrator installs the listed packages in T002. If you think another one is needed, list it in your result instead.

**Owner cost rules.**
- No new CloudWatch alarm, custom metric, metric filter or EMF metric is **deployed** (CD-6 constructs stay behind flags set to `false`; a synth assertion enforces it, T030/T031).
- No schedule, no SQS event source mapping, no Step Functions, no provisioned or reserved concurrency (account limit 10).
- The only new async resources are the CD-1 stream mapping (behind `metrics.aggregator.enabled`) and its failure queue without consumer.
- **CD-gated tasks** (T041 CD-3, T043 CD-4, T044 CD-5, T047 CD-8) refuse to start without the recorded approval.

**No Bedrock, no SES.** No 011 module imports a Bedrock or SES client (guard T032). The only Bedrock calls are the harness run of T041 inside the owner-approved dev window.

**Prod.** **Never touch `*-prod-*` resources and never deploy prod.** Every prod step is an owner action (plan OA-1 to OA-20). Scripts refuse any resource name without `-dev-`.

**Legal content.** Never invent legal facts, identities or rule values. Owner values are written as `[[OQ-n: …]]` placeholders. No placeholder may enter `packages/shared/src/legal/content` (test in T051).

**DynamoDB access.** No `Scan`. Summary reads are strongly consistent. Every attribute name goes through `ExpressionAttributeNames` (`value`, `status`, `state`, `version`, `name`, `outcomes`). Each repository, handler and worker test calls `expectAllCommandsSafe(ddbMock)`. Condition failures are read only through `services/api/src/platform/ddb-errors.ts`.

**Privacy and logs (CL-32).** `api-reports` logs ids, section codes, language, counts, bytes, durations only; never names, phones, record text or the owner block. The aggregator logs counts per entity type. **No metric item holds an id, email, name or text** (invariant, data-model §8).

**`sideEffects: false` bundles.** Registrations are exported functions called at module load (`registerReportsRoutes()`, `registerMetricsAggregator()`), with `check-bundles` markers (T024).

**Handlers.** One argument, or `(event, context)`. Clocks, the DynamoDB client and readers are injected through module setters in tests.

**Grants.** Every grant a code path needs is asserted by a CDK test. Write new actions, keys, prefixes and env vars in your result under "Grants needed" so that T030 and T033 add and check them.

**Shared schemas.** Every new field on an earlier schema is optional or an additive enum value. A task that adds a client call to a new route also adds its default handler to `tests/e2e/fixtures` in the same task.

**Front end.** Lazy routes; `reports` namespace lazy; no new browser storage (`storage-inventory.test.ts` unchanged); no inline styles; FR/EN with U+00A0 typography; WCAG 2.1 AA; 320 px; grids `minmax(0, 1fr)`; widgets reserve their height (CLS ≤ 0.1); status never by colour alone.

**Full Playwright.** T021 changes the i18n loading of every route, T035 the shell: the **full suite on the 4 projects** runs before the PR (T046).

**Acceptance (`RUN_ACCEPTANCE=1`, CL-31).** Sign-ups 0 (≤ 2 hard cap); relative dates; everything created is deleted; refuse unless the table name contains `-dev-`; every request and poll has a timeout (≤ 2 min per step); no unbounded loop; staff TOTP codes never reused within 30 s.

**Scope of test runs.** Agents run **only their own test files** and leave nothing running. Never commit: the orchestrator commits per wave.

### Wave gate (orchestrator, after every wave)

```
npm run lint && npm run typecheck && npm run format:check && npm test && npm run i18n:check -w @truffe-pet-health/shared && (cd infra && npx cdk synth -c env=dev) && node infra/scripts/check-bundles.mjs
```

Any failure is re-delegated to the owning task's executor with the exact output.

## Wave 0: setup

- [x] T001 Create the worktree and branch `011-launch-readiness` from main, move the spec folder onto it, create `docs/quality/011-launch-readiness/orchestrator-notes.md` with a "Cost decisions" section (one line per CD: pending / approved on <date>) (specs/011-launch-readiness/) → executor: MAIN · model: n/a · test: none
- [x] T002 Install the new dependencies once: `pdfkit` and `@types/pdfkit` in `services/api`; `autocannon` in a new private workspace `tools/load` (or as a root devDependency if workspaces exclude `tools/`); `i18next-resources-to-backend` in `apps/web` only if T021's first step asks for it. Record versions in the orchestrator notes (package.json files, package-lock.json) (deps: T001) → executor: MAIN · model: n/a · test: `npm run typecheck`

## Wave 1: foundations (all [P])

- [x] T003 [P] [FR-206] [FR-177] [NFR-021] Review data-model.md and write the global data model **v1.14**.
  - Review points R-1 to R-8 of data-model §9 (read the 002/003/010 `COUNTERS` writers, the 007 import `META` and `PROP#` writers, the 004 `NotificationEntry` and `ses-events` attributes, the 004 occurrence state changes, the 010 `TravelPlan` update paths, the 006 delete path).
  - Check the 2 stream filters against the 4,096-character pattern limit and the consumer maximum (2).
  - Fill §9, amend data-model.md if needed, and mark the amendments **(T003)**.
  - Write v1.14 in docs/architecture/data-model.md: header, §4.1 (`UserCounters` markers, `SummaryJob` unused), §4.4 (`MetricAggregate` families), §5 examples, §6 AP-89 to AP-94, §8 (`document_rejected` TTL), §11 registry notes, §14 (`metrics-aggregator` filters, exact JSON), §17 points 7, 8, 12 (closed or moved).
  - (deps: none) → executor: dynamodb-data-modeler · model: opus · test: none (review)
- [x] T004 [P] [FR-177] [FR-178] [FR-206] [NFR-011] Shared schemas and keys.
  - `packages/shared/src/api/reports.ts`: `SUMMARY_SECTIONS` (FR-177 order), `SummaryRequestSchema` (strict; CL-02), visits periods.
  - `packages/shared/src/api/metrics.ts`: `MetricsResponseSchema` and its parts, mirroring contracts/openapi.yaml.
  - `packages/shared/src/metrics/catalogue.ts`: metric names, closed dimensions, histogram buckets, goal definitions and targets (CL-13, CL-14, data-model §3), `percentileFromHistogram()`, `ratio()`, goal status (`not_enough_data` when the denominator < 10 or the window is incomplete).
  - `packages/shared/src/reports/limits.ts`: 200 rows, 2,000 characters, 4 MB guard, rate scope `summary-pdf-sub` 20/h.
  - `packages/shared/src/api/errors.ts`: `UNSUPPORTED_MEDIA_TYPE`, reasons `summary_too_large`, `rate_limit_store_unavailable`.
  - `packages/shared/src/model/keys.ts`: `keys.metric`, `keys.metricStock`, `keys.metricsCollection`, `gsi2.docDelete`, `TTL_SECONDS.notificationDocumentRejected`.
  - (deps: none; T003 amendments applied when they land) → executor: backend-developer · model: sonnet · test: `packages/shared/src/{api/reports,api/metrics,metrics/catalogue,model/keys}.test.ts`
- [x] T005 [P] [FR-178] [FR-179] [FR-206] [NFR-023] i18n catalogues.
  - New lazy namespace `reports` in `packages/shared/src/i18n/{fr,en}/reports.json`: web form, result, share and download, PDF labels (section titles, field labels, "No records", "and {n} more not shown", "valid until", "expired on", "Generated on {date}, {time} ({zone})", "Page {n} of {total}", archived and deceased), the DISC-5 and DISC-6 copies exactly as spec.md.
  - Admin metrics keys in `admin.json` (page, tables, goal names G1 to G8 with the target wording, status words "met", "not met", "not enough data", "not collected", "no data (email disabled)", "collected since", "months in UTC").
  - Register `reports` in `packages/shared/src/i18n/check.ts`; run the forbidden-wording scan on it.
  - (deps: none) → executor: frontend-developer · model: sonnet · test: `npm run i18n:check -w @truffe-pet-health/shared`
- [x] T006 [P] [NFR-013] IAM pre-check (docs/quality/011-launch-readiness/iam-precheck.md).
  - Roles `api-reports` and `metrics-aggregator`: statements, leading keys (no `IMPORT#*` for `api-reports`), stream read, SQS send; boundary coverage and remaining boundary characters.
  - Changes: `api-admin` (`METRICS#*` read; FU8-04 `AISPEND#*` trim), `api-identity`, `api-travel` (`METRICS#*` update), `account-jobs` (GSI2 `DOCDELETE` query and the 006 delete actions).
  - Operator and maintainer triage statements for `*-dev-*-failed` queues (004 R-15, R-17; 010 note), dev and prod JSON (prod applied by the owner).
  - CFN execution policy needs for `nodeModules` bundling (none expected).
  - (deps: none) → executor: aws-iam-security-engineer · model: opus · test: none (review)
- [x] T007 [P] Deploy config keys `reports.enabled`, `reports.rateLimitPerHour`, `metrics.aggregator.{enabled,batchSize,batchWindowSeconds}`, `alarms.<8 names>.enabled` (all `false`) with validators (infra/config/{schema,shared,dev,prod,types}.ts) (deps: none) → executor: aws-infrastructure-engineer · model: haiku · test: `infra/test/config.test.ts`
- [x] T008 [P] [FR-178] [FR-180] [FR-206] [NFR-022] UI design notes for the summary page (form, section picker, result with download/share, 320 px) and the metrics page (tables, goals, month picker), using the existing primitives; tokens and states; no colour-only status (docs/quality/011-launch-readiness/ui-design.md) (deps: none) → executor: nextjs-ui-designer · model: sonnet · test: none
- [x] T009 [P] ADR-0003 amendment (synchronous summary PDF, no SQS worker and no `summaries/` object; second stream consumer `metrics-aggregator` reaches the maximum of 2) and a dated amendment note in architecture §5 (reports, admin rows) and §12 (docs/adr/0003-async-job-orchestration.md, docs/architecture/architecture.md) (deps: none) → executor: technical-writer · model: haiku · test: none
- [x] T010 [P] [NFR-009] [NFR-012] ADR-0020 doc-processor parser isolation (CL-28): threat, options A and B, cost and effort, compensating controls with evidence (file:line), recommendation (default B for the MVP, A in v1.1), the owner's sign-off box (OA-10); track FU7-10 (imports branch writes) (docs/adr/0020-doc-processor-parser-isolation.md) (deps: none) → executor: aws-iam-security-engineer · model: opus · test: none

## Wave 2: services (test-first for the renderer and the aggregator)

- [x] T011 [P] [US-059] [FR-177] [FR-178] [FR-179] Renderer tests first.
  - Fixtures: a pet with every section populated (incl. an expired vaccination, antiparasitics at −11 and −13 months, visits at −2 and −14 months, an active course with dosage, an allergy, a primary vet, an emergency clinic), a pet with no records, an archived pet, an ai-import record without `confirmedBy`, long free text with bidi and control characters, 250 visits.
  - Tests on the view model (`model.ts`) and on the rendered PDF parsed with `pdfjs-dist`: every US-059 scenario and refinement of spec.md; FR and EN; section order; caps; DISC-6 and "Page n of N" on every page; DISC-5 under courses; generation date with zone; structure tree (`Document`, `H1`, `H2`, `Table`/`TH`, `L`/`LI`), `Lang`, title, fonts embedded; no owner block unless requested; no value of the proposal fixture.
  - (services/api/src/reports/{model,pdf/document}.test.ts, services/api/src/reports/fixtures/*) (deps: T004, T005) → executor: test-writer · model: sonnet · test: the files (red until T012, T013)
- [x] T012 [US-059] [FR-177] [FR-179] Confirmed-data loader and view model (CL-03 to CL-06, D3).
  - `data.ts`: AP-94 reads (SC), reusing the 003/005/006 read helpers; only `PET#`, `USER#` partitions; contacts = primary vet + `emergency`.
  - `model.ts`: pure section view model (order, filters by period in the owner's zone with Luxon, caps, "No records", validity words, archived/deceased header, CL-05 guard with `SummaryUnconfirmedRecordSkipped`).
  - (services/api/src/reports/{data,model}.ts) (deps: T004, T011) → executor: backend-developer · model: sonnet · test: `services/api/src/reports/{data,model}.test.ts`
- [X] T013 [US-059] [FR-177] [FR-178] [FR-179] [NFR-022] PDF rendering (CL-07, D2). → Artifacts: [document.ts](../../services/api/src/reports/pdf/document.ts)
  - Add Noto Sans Regular and Bold TTF and `OFL.txt` under `services/api/assets/fonts/` (from the official Noto fonts repository; record the source URL and version in `OFL.txt` header comment or a README).
  - `pdf/document.ts`, `pdf/sections.ts`, `pdf/table.ts`, `pdf/fonts.ts`: PDFKit with `pdfVersion '1.7'`, `subset 'PDF/UA'`, `tagged`, `lang`, `displayTitle`, structure elements, tables with header cells, footers as `Artifact`, sanitised text (008 `sanitiseFeedbackText`), contrast ≥ 4.5:1.
  - Font path resolution works both in tests and in the Lambda asset (`process.env.LAMBDA_TASK_ROOT`).
  - (services/api/src/reports/pdf/*, services/api/assets/fonts/*) (deps: T002, T012) → executor: backend-developer · model: sonnet · test: `services/api/src/reports/pdf/document.test.ts` (T011 green)
- [X] T014 [US-059] [FR-177] [FR-180] [NFR-010] [NFR-011] `api-reports` handler. → Artifacts: [handler.ts](../../services/api/src/reports/handler.ts)
  - `handler.ts` with `registerReportsRoutes()`: `POST /v1/pets/{petId}/summary`, JWT + session guard + ownership (404 for another user or `deleting`), `SummaryRequestSchema`, rate limit `summary-pdf-sub` 20/h **fail closed**, 12 s render budget, 4 MB guard → 503 `summary_too_large`, binary response (`isBase64Encoded`, headers of the contract), logs per CL-32 (`SummaryGenerated { petId, sections, language, bytes, ms }`, `SummaryFailed { code }`).
  - A test renders one PDF through the handler with the real PDFKit and fonts; after T030, the orchestrator runs it once against the synthesized asset folder (`cdk.out/asset.*`) to prove the bundling (recorded in the notes).
  - (services/api/src/reports/handler.ts) (deps: T013) → executor: backend-developer · model: sonnet · test: `services/api/src/reports/handler.test.ts`
- [x] T015 [P] [US-070] [FR-206] [NFR-021] Metrics aggregator (CL-11, CL-13, CL-14, CL-18, D5, D6).
  - `rules.ts` (pure): stream record → increments per data-model §3, with the code allow-lists of §4 (old versus new image).
  - `markers.ts`: the `UserCounters` conditional markers of §2.2 (G1, G2, G5, G6), evaluated before their counters.
  - `aggregator.ts` with `registerMetricsAggregator()`: batch reduce, `UpdateItem ADD` per key (≤ 10 in parallel), `collectedFrom` once, `batchItemFailures`, skip `userIdentity.type = Service`, logs `MetricsBatchAggregated { records, writes }`.
  - Fixture tests for every row of §3 (INSERT, MODIFY, REMOVE, ignored transitions), duplicates (marker idempotency), unknown metrics, the invariant "no id or text in any written key or attribute".
  - (services/api/src/metrics/{rules,markers,aggregator}.ts) (deps: T004, T003 review if available) → executor: backend-developer · model: sonnet · test: `services/api/src/metrics/*.test.ts`
- [x] T016 [P] [US-070] [FR-206] Admin metrics route (CL-15, CL-17, D9): `GET /v1/admin/metrics?month=` in `api-admin` (staff guard: any staff role, MFA), reads AP-43/89/90 + AI spend and cap (reuse the 008 gauge code) + benchmark record from the deploy config; goal computation from the catalogue; `null`/reasons for not collected, email disabled, collection disabled; `no-store`; log `MetricsViewed { role }`; response parsed by `MetricsResponseSchema` in tests; a test scans the JSON for `@` and fixture names (services/api/src/admin/{metrics,handler}.ts) (deps: T004) → executor: backend-developer · model: sonnet · test: `services/api/src/admin/metrics.test.ts`, `handler.test.ts`
- [X] T017 [P] [FR-206] Direct counters (CL-12, D8): `services/api/src/metrics/direct.ts` `incrementMetric(name, dim?)` best effort; call it after a successful sign-up (`identity/sign-up.ts`) and a successful quick check (`travel/routes/quick-check.ts`); a DynamoDB error is logged `MetricWriteFailed { metric }` and never changes the answer (deps: T004) → executor: backend-developer · model: haiku · test: `services/api/src/metrics/direct.test.ts`, the two existing route tests extended
  → Artifacts: [direct.ts](services/api/src/metrics/direct.ts), [direct.test.ts](services/api/src/metrics/direct.test.ts)
- [X] T018 [P] [NFR-020] Document follow-ups (CL-29, CL-30).
  - `api-documents`: set `DOCDELETE` GSI2 keys when a document moves to `deleting` (same update).
  - `account-jobs`: the daily reconciler pass (AP-93, ≤ 100 per run, re-run the 006 delete path), log `DocumentDeleteReconciled { count }`.
  - `doc-processor` vault branch: `document_rejected` notifications with the 30-day TTL.
  - (services/api/src/documents/*, services/api/src/account/jobs.ts, services/api/src/doc-processor/vault.ts) (deps: T004) → executor: backend-developer · model: sonnet · test: the existing test files of those modules extended
- [x] T019 [P] [NFR-011] Rate-limit failure modes (CL-26, D11): per-scope `failOpen` in the route options; fail closed (503 `SERVICE_UNAVAILABLE { reason: rate_limit_store_unavailable }`, `Retry-After: 5`, log `RateLimitStoreUnavailable { scope }`) for sign-up, verification resend, password reset start, document, photo and import uploads, import submit and retry, export request, feedback create, summary PDF, admin AI config; a table-driven test lists every scope of the code base with its mode (services/api/src/platform/middleware/rate-limit.ts and the route files that declare the scopes) (deps: T004) → executor: backend-developer · model: sonnet · test: `services/api/src/platform/middleware/rate-limit.test.ts`, `rate-limit-modes.test.ts`
- [X] T020 [P] [NFR-009] [NFR-010] Platform hardening (CL-27): (a) 415 `UNSUPPORTED_MEDIA_TYPE` for body-carrying requests without `application/json`; (b) private cache exception unit cases in `http.test.ts` and a route-table walk asserting only the coverage route emits `private, max-age`; (c) `TripOwnerMismatch` guard in the trip worker (services/api/src/platform/{middleware/validate.ts,http.ts}, services/api/src/travel/notify.ts or fanout.ts) (deps: T004) → executor: backend-developer · model: sonnet · test: `platform/middleware/validate.test.ts`, `platform/http.test.ts`, `travel/notify.test.ts`

## Wave 3: web performance, bundles and screens

- [x] T021 [NFR-002] [NFR-023] Per-route i18n loading (FU9-06, `/app` TBT; CL-24, D10).
  - Keep only the shell namespaces eager; every feature namespace is registered by its route chunk (010 pattern or `i18next-resources-to-backend`: decide first, and ask for the package in your result if needed; do not install).
  - A Suspense fallback that reserves height; typed namespaces stay central (type-only JSON imports).
  - Measure before and after: entry chunk size (target ≤ 450 KB), local Lighthouse `/rules` LCP and `/app` TBT (median of 3); record in `docs/quality/011-launch-readiness/web-perf.md`.
  - (apps/web/src/i18n/*, apps/web/src/app/routes.tsx, the feature route modules) (deps: T005) → executor: frontend-developer · model: sonnet · test: `apps/web/src/i18n/*.test.ts`, affected page tests
- [x] T022 [NFR-002] Lighthouse CI: remove the `/rules` exception (one matrix entry, LCP 2,500 ms, CLS 0.1, TBT 200 ms) and add `/app/pets/01P99999999999999999999999/summary` (lighthouserc.json) (deps: T021, T026) → executor: cicd-github-actions-engineer · model: haiku · test: `npx lhci autorun` (orchestrator)
- [X] T023 [P] [NFR-001] Lambda bundle trimming (FU9-07, FU5-02; CL-25): esbuild metafile report per API function (script `infra/scripts/bundle-report.mjs`, output in `.tmp/`); move the classification helper out of `records/view.ts` so `api-documents` no longer bundles the engine; break the `materialise.ts` ↔ `doses.ts` cycle; remove barrel imports that pull the engine or the 004 module wholesale (`api-travel`); report sizes before and after in `docs/quality/011-launch-readiness/bundles.md` (services/api/src/**, infra/scripts/bundle-report.mjs) (deps: Wave 2) → executor: backend-developer · model: sonnet · test: affected unit tests; `node infra/scripts/check-bundles.mjs`
- [x] T024 [NFR-001] `check-bundles`: markers `-api-reports` → `reports.routes-registered`, `-metrics-aggregator` → `metrics.aggregator-registered`; per-function size budgets (API ≤ 1.0 MB, `api-reports` ≤ 1.5 MB) failing CI (infra/scripts/check-bundles.mjs) (deps: T023, T030) → executor: cicd-github-actions-engineer · model: haiku · test: `node infra/scripts/check-bundles.mjs` on a fresh synth
- [x] T025 [P] [US-070] [FR-206] [NFR-022] Metrics page `/admin/metrics` (CL-16): lazy back office route, nav entry for support, rules editor and admin, month picker, current/previous/change tables, goals table with status words, "collected since" and "months in UTC" notes, loading and error states, e2e default handler (apps/web/src/admin/metrics/*, apps/web/src/admin/* nav, tests/e2e/fixtures/*) (deps: T004, T005, T008) → executor: frontend-developer · model: sonnet · test: `apps/web/src/admin/metrics/*.test.tsx`
- [x] T026 [P] [US-059] [FR-177] [FR-178] [NFR-022] Summary page form (CL-09): lazy route `/app/pets/:petId/summary`, pet profile entry "Health summary (PDF)", seven section checkboxes, visits period, language radio (default account language), owner box revealing name and phone with the "not saved" note, "Generate" disabled with no section, e2e default handler (apps/web/src/reports/{routes,i18n,api,SummaryPage,SectionPicker}.tsx, apps/web/src/pets/* entry, tests/e2e/fixtures/*) (deps: T004, T005, T008) → executor: frontend-developer · model: sonnet · test: `apps/web/src/reports/SummaryPage.test.tsx`
- [x] T027 [US-059] [FR-180] [NFR-024] Summary result: fetch the PDF as a blob, "Download" with the file name of CL-09, "Share" only when `navigator.canShare({ files })`, share in the button's own user gesture, `AbortError` ignored, errors (429 with retry time, 503) in words (apps/web/src/reports/{SummaryResult,share}.ts(x)) (deps: T026) → executor: frontend-developer · model: sonnet · test: `apps/web/src/reports/{SummaryResult,share}.test.tsx`
- [x] T028 [P] [US-059] [US-070] [NFR-022] [NFR-024] Playwright specs `summary` (form, download, stubbed share and canShare, 320 px, keyboard, axe) and `admin-metrics` (roles, tables, axe), mocked network (tests/e2e/{summary,admin-metrics}.spec.ts) (deps: T025, T027) → executor: test-writer · model: sonnet · test: the two specs on chromium and mobile-320
- [x] T029 [P] [NFR-022] Visual and a11y pass of the two new pages at 320 px and 1280 px in FR and EN (screenshots in docs/quality/011-launch-readiness/visual/) (deps: T025, T027) → executor: nextjs-ui-designer · model: sonnet · test: none

## Wave 4: infrastructure, IAM and CI

- [x] T030 [FR-177] [FR-206] [NFR-029] [NFR-031] Infrastructure (CD-1, CD-2).
  - `infra/lib/constructs/reports.ts`: `api-reports` (`AppFunction`, 1,024 MB, 15 s, `nodeModules: ['pdfkit']`, fonts copied by `commandHooks`, 30-day logs, no reserved concurrency), the route, grants of plan "Lambda functions".
  - `infra/lib/constructs/metrics.ts`: `metrics-aggregator` (256 MB, 60 s), stream mapping with the 2 filters of data-model §4 and the settings of plan "Streams and async", queue `metrics-aggregation-failed` (SSE-SQS, 14 days, `enforceSSL`, no consumer), behind `metrics.aggregator.enabled`.
  - `api-admin`, `api-identity`, `api-travel`, `account-jobs` grant changes; the admin metrics route.
  - Logs Insights widgets on the existing operator dashboard (CL-33).
  - Synth assertions: SC-011-006 (one new mapping, one queue without consumer, 2 new functions, 0 new alarms, schedules, state machines, metric filters, reserved concurrency), no `IMPORT#` leading key on `api-reports`.
  - (infra/lib/constructs/{reports,metrics}.ts, infra/lib/stacks/{api-stack,observability-stack}.ts, infra/test/{reports,metrics,invariants}.test.ts) (deps: T006, T007, Wave 2) → executor: aws-infrastructure-engineer · model: sonnet · test: the infra test files
- [x] T031 [NFR-029] Alarm constructs behind flags (CD-6, D12): `infra/lib/constructs/launch-alarms.ts` with the 8 alarms (a)-(h) of plan CD-6, SNS topic reuse, each created only when its flag is true; tests: committed config → 0 alarms; a test config with each flag true → the expected alarm (threshold, period, evaluation, metric math) (infra/lib/constructs/launch-alarms.ts, infra/test/launch-alarms.test.ts) (deps: T007) → executor: aws-infrastructure-engineer · model: sonnet · test: `infra/test/launch-alarms.test.ts`
- [x] T032 [P] Smoke and guards: `tests/smoke/reports.smoke.test.ts` (summary and admin metrics → 401 without a token, ≤ 2 min); `tests/guards/no-ses-bedrock-in-011.test.ts` (no SES/Bedrock client import under `services/api/src/{reports,metrics}`) (deps: T014, T016) → executor: cicd-github-actions-engineer · model: haiku · test: the two files
- [x] T033 [NFR-013] IAM reconciliation (docs/quality/011-launch-readiness/iam-reconciliation.md): compare T006 with the synthesized roles; update `iam/*.json` (triage statements, any boundary or CFN change) and `iam/README.md` changelog; state whether `apply-iam.sh --envs dev` is needed (the orchestrator runs it, dry-run first) and list the prod part for OA-1; Access Analyzer commands for the owner (deps: T030) → executor: aws-iam-security-engineer · model: opus · test: `iam/*.test.*` if present, else policy JSON lint

## Wave 5: launch activities and follow-ups (parallel unless noted)

- [x] T034 [P] [NFR-022] [NFR-024] Accessibility audit LA-01 (docs/quality/011-launch-readiness/a11y-audit.md): axe on every route at 320 px and 1280 px in FR and EN (Playwright, mocked network); keyboard walk of every flow (incl. calendar rescheduling, import review, trip wizard, summary, back office); reduced motion; touch targets; contrast; the rendered email templates scanned with axe; the summary PDF structure check (from T011 tests); findings routed with severity; the manual list for the owner (screen readers, devices, PAC/veraPDF) feeding OA-14 (deps: Wave 3) → executor: qa-acceptance-tester · model: sonnet · test: none
- [x] T035 [NFR-022] [NFR-002] Accessibility and layout fixes from T034, plus FU7-07 (shell CLS 0.342 at 768 px, "Notifications" link overlapping the language switcher) and FU8-06 (header height change when the session resolves) (apps/web/src/app/*, affected components) (deps: T034) → executor: frontend-developer · model: sonnet · test: affected component tests; CLS checks in `tests/e2e/shell-layout.spec.ts`
- [x] T036 [P] [NFR-033] Legal drafts LA-05 (not bundled): `docs/legal/drafts/{fr,en}/legal-notice.v2.md` (host Amazon Web Services EMEA SARL, Luxembourg; data hosted in Ireland, AWS region eu-west-1; static files through CloudFront edge locations; `[[OQ-3]]` and `[[OQ-5]]` placeholders), `terms.v2.md`, `privacy.v2.md` (processors: AWS incl. Amazon Bedrock in the EU; retention table; rights; contact placeholder), `ai-disclaimer.v2.md`, `accessibility.v2.md` (written from T034's result, OQ-20), each with a change summary against v1 and a "material?" note for FR-029; a checklist of what the legal reviewer must confirm (PRD open question 2) (docs/legal/drafts/**) (deps: T034 for the accessibility statement only) → executor: technical-writer · model: sonnet · test: none
- [x] T037 [P] PWA flake FU5-05/FU4-01: serialise the two `pwa.spec.ts` update tests across projects (shared `sw.js` write), e.g. a dedicated serial project or a file lock (tests/e2e/pwa.spec.ts, tests/e2e/playwright.config.ts) (deps: none) → executor: test-writer · model: haiku · test: `npx playwright test e2e/pwa.spec.ts` on the 4 projects
- [x] T038 [P] CI-PUSH follow-up: only if at most one PR is open, restore the CI `push` trigger (`branches-ignore: [main]`) and its contract assertion; otherwise report "skipped" (.github/workflows/ci.yml, its contract test) (deps: none) → executor: cicd-github-actions-engineer · model: haiku · test: the workflow contract test — **skipped 2027-01-01: 6 PRs open (rule: at most one)**
- [x] T039 [P] [NFR-009] [NFR-010] [NFR-011] [NFR-013] [NFR-014] ASVS L2 review LA-09 and the 011 security review (docs/quality/011-launch-readiness/asvs-l2.md, security-review.md): CL-23 scope; R-01 to R-19 re-confirmed, R-06 (CD-10) and R-13 (T020) revisited; 009 I-2, I-4 and 010 I-3 closed or accepted; 011 specifics (binary response headers, no storage, IAM leading keys, owner block never logged, metrics privacy, fail-closed scopes, ADR-0020 linkage); no open High (deps: T019, T020, T030, T033) → executor: aws-iam-security-engineer · model: opus · test: none
- [x] T040 [P] [NFR-026] Benchmark set (CL-19): committed generators `tools/ai-benchmark/make-set.ts` and `make-truth.ts` producing ≥ 30 synthetic documents in `.tmp/benchmark-set/` (both passport models, booklets, prescriptions; fr, de, it, es (+ nl); handwriting-style fonts with OFL licence; stamp overlays; fictitious owner sections) and `ground-truth.json` valid against the schema; run the **dry run** (cost 0) and record coverage per tag and language (docs/quality/011-launch-readiness/benchmark-set.md) (deps: none) → executor: test-writer · model: sonnet · test: `npm run test:tools`, dry run
- [x] T041 [NFR-026] [NFR-027] **CD-gated (CD-3)** Benchmark run: only the models the owner approved (default Nova Lite), `--confirm-cost --max-usd 0.50`, inside the dev window the orchestrator opens and closes (parameter back to `fake` afterwards, checked); one report per model in docs/quality/011-launch-readiness/benchmark-<model>.md with gates, tokens, cost, findings (file and field only, no value) (deps: T040, CD-3 approval) → executor: integration-tester · model: sonnet · test: harness exit code
- [ ] T042 [NFR-026] [NFR-027] Real benchmark records: for each model that passed in T041, add `benchmark: { reportRef, passedOn, synthetic: false }` to `AI_ALLOWED_MODELS` (prod and dev inherit); config tests prove prod accepts the real record and still refuses synthetic ones (infra/config/shared.ts, infra/test/config.test.ts) (deps: T041 pass) → executor: aws-infrastructure-engineer · model: haiku · test: `infra/test/config.test.ts` N/A: Nova Lite failed NFR-026 gates, OA-9.
- [x] T043 [NFR-007] **CD-gated (CD-4)** Restore drill LA-07 (CL-21): script `tools/drill/restore-drill.ts` (dev-only guards, `--confirm`, cleanup in `finally`, every wait bounded ≤ 30 min), README; run it once; report timings, sample checksums, cleanup proof and the RPO/RTO statement (docs/quality/011-launch-readiness/restore-drill.md) (deps: CD-4 approval) → executor: integration-tester · model: sonnet · test: `tools/drill/restore-drill.test.ts` (mocked SDK) + the run — S3 version-restore step blocked by the documents KMS deny, see OA-19
- [x] T045 [P] [NFR-010] [FR-206] Contract and registries: `tests/contract/openapi-011.test.ts` (Zod schemas of `api/reports.ts`, `api/metrics.ts` against the contract, examples parse, error codes match); cross-account registry entry for the summary route (foreign `petId` → 404); staff-role registry: support and rules editor read metrics and get 404 (never 403, amended 2027-01-01) on every configuration route (tests/contract/openapi-011.test.ts, tests/acceptance/cross-account/registry.ts, staff-role registry file) (deps: Wave 2) → executor: test-writer · model: sonnet · test: the files
- [x] T046 [NFR-022] [NFR-024] Full Playwright suite on the 4 projects (chromium, firefox, webkit, mobile-320), recorded in docs/quality/011-launch-readiness/e2e-full-run.md (SC-011-010) (deps: T021, T028, T035, T037) → executor: test-writer · model: sonnet · test: `npx playwright test`
- [x] T048 [P] [NFR-025] Usability protocol LA-03 (docs/quality/011-launch-readiness/usability-protocol.md): participant profile and recruiting note, consent text (FR/EN), device and environment (OQ-18), the three tasks with starting states (a pet-less account; a vaccination to record; a 3-page synthetic import), the "without help" rule, 3-minute timing, success criteria (≥ 4 of 5), observation and results sheets, how to turn findings into issues (deps: none) → executor: technical-writer · model: haiku · test: none
- [x] T049 [P] [NFR-028] Rules verification worksheet LA-04 (docs/rules/2026.1-verification-worksheet.md): every parameter, covered destination, zone, citation and official link of the seeded 2026.1 content, the EUR-Lex reference to open, a verdict and corrected-value column, and the prod publication steps (MFA rules editor, reference cases, never the dev synthetic content) (deps: none) → executor: technical-writer · model: haiku · test: none
- [x] T052 [P] [NFR-018] [NFR-017] [NFR-020] Record of processing and DPIA screening LA-06 (docs/compliance/record-of-processing.md, docs/compliance/dpia-screening.md): purposes, lawful bases, categories, recipients (AWS incl. Bedrock, EU regions), no transfer outside the EEA, retention per entity (from the data model), logs 30 days, backups 35 days, failure queues (`notifications-failed`, `export-failed`, `imports-failed`, `pets-failed`, `trip-reevaluation-failed`, `metrics-aggregation-failed`), staff names in rules items (open point 12), metric markers, security measures; DPIA screening against the CNIL/EDPB criteria with a reasoned conclusion and the owner's sign-off box (OA-11) (deps: T003) → executor: technical-writer · model: sonnet · test: none
- [x] T053 [P] [NFR-007] [NFR-030] Runbooks (docs/runbooks/{restore,email-go-live,prod-launch,metrics}.md): restore (prod PITR to a new table, swap, S3 version restore, every 6 months); email go-live LA-10 (domain config, SES production access request text, DKIM/MAIL FROM/DMARC, Cognito to SES, CD-6 (c), post-enable checks M2a-g); prod launch LA-12 (the OA-1 to OA-13 steps in order with commands, checks and rollback); metrics (definitions, "not collected", failure queue re-drive, disabling CD-1) (deps: T030, T031) → executor: technical-writer · model: sonnet · test: none
- [x] T054 [P] [US-059] [US-070] [FR-177] [FR-178] [FR-179] [FR-180] [FR-206] Dev acceptance suites (CL-31): `tests/acceptance/reports/us-059.acceptance.test.ts` (sections, language, owner block, confirmed data with a fake-extractor import ready for review, 404 cross-account, 429 after 20) and `tests/acceptance/metrics/us-070.acceptance.test.ts` (admin and support read, 404 (never 403, amended 2027-01-01) on configuration for support, deltas after one pet create and delete with a ≤ 2 min poll, no personal data); 0 sign-ups; cleanup; `-dev-` guard (deps: Wave 2) → executor: test-writer · model: sonnet · test: `RUN_ACCEPTANCE=1` run by T058 (locally: skipped)
- [x] T055 Code review of the slice: renderer correctness and tagging, data loader (no `IMPORT#`, SC reads), binary response, aggregator rules and idempotency, goal formulas, rate-limit modes, 415, bundle changes, i18n loading, infra and flags (docs/quality/011-launch-readiness/code-review.md) (deps: T030 to T046 except CD-gated ones) → executor: code-reviewer · model: opus · test: none
- [x] T056 Spec compliance against spec.md, plan.md, data-model.md, the contract and checklists/requirements.md, including every LA and every folded follow-up of plan "Follow-up disposition" (docs/quality/011-launch-readiness/spec-compliance.md) (deps: T030 to T046 except CD-gated ones) → executor: spec-compliance-reviewer · model: opus · test: none

## Wave 6: release of the slice

- [x] T057 Open the PR, wait for green CI, merge to main (auto-deploy dev). The PR body lists CD-1 and CD-2 (ON, numbers), the CD-gated activities done or pending, CD-6/7/9/10 OFF, the OQ defaults (OQ-1, OQ-2, OQ-8, OQ-12, OQ-14 highlighted), the ADR changes, `apply-iam.sh` only if T033 says so, and "Owner actions: see plan.md" (deps: T055, T056, T039 passing; T046 recorded) → executor: MAIN · model: n/a · test: CI
- [x] T044 [NFR-008] [NFR-001] **CD-gated (CD-5)** Load test LA-08 (CL-22) on the deployed dev API: `tools/load/{run,profile}.ts` and README (dev-URL guard, ≤ 4 connections, bounded duration, token from the acceptance helper, 0 sign-ups), the 3 fake imports and 20 uploads (FU6-11); report p50/p95/p99 per route, throttles, 5xx, cold starts, and the 10x / 50-imports capacity analysis (docs/quality/011-launch-readiness/load-test.md) (deps: T057, CD-5 approval) → executor: integration-tester · model: sonnet · test: `tools/load/profile.test.ts` + the run
- [x] T058 Dev verification: T054 suites, smoke, cross-account; SC-011-002 (summary p95 over ≥ 20 requests, warm and cold), SC-011-006 (deployed resources, 0 SES, Bedrock only in the CD-3 window), bundle sizes and cold starts before/after T023 (docs/quality/011-launch-readiness/dev-verification.md) (deps: T057) → executor: integration-tester · model: sonnet · test: T054 suites, T032 smoke
- [x] T059 [US-059] [US-070] QA acceptance against spec.md (US scenarios, LA evidence set SC-011-009, the owner-only items clearly listed as pending owner actions) (docs/quality/011-launch-readiness/qa-report.md) (deps: T058) → executor: qa-acceptance-tester · model: sonnet · test: none
- [x] T050 [P] [NFR-032] Traceability matrix release pass: rows for FR-177 to FR-180, FR-206, US-059, US-070, the LAs and NFR-007/008/009/018/022/025/026/029/030/033; check that all 193 MVP FRs and 63 USs have a test or a manual-test reference (SC-011-011) (docs/quality/traceability-matrix.md) (deps: T059) → executor: technical-writer · model: haiku · test: none
- [x] T060 [P] As-built pass: architecture §5, §12, §14, §16 (functions, routes, stream consumers, bundle sizes, measured timings), feature map status (docs/architecture/{architecture,feature-map}.md) (deps: T058) → executor: technical-writer · model: haiku · test: none
- [x] T061 [NFR-013] IAM final pass of the MVP (factory release step): every role against least privilege, boundaries, OIDC trust and the prod JSON the owner will apply in OA-1 (docs/quality/011-launch-readiness/iam-final-pass.md) (deps: T033, T058) → executor: aws-iam-security-engineer · model: opus · test: none
- [x] T062 [P] Mark the tasks and checklist items done after verifying that each file exists and each test passes; CD-gated or owner-blocked items stay open with their reason (specs/011-launch-readiness/{tasks.md,checklists/requirements.md}) (deps: T059) → executor: test-writer · model: haiku · test: none

## Wave 7: end of project (after the owner's inputs; not blocking the slice merge)

- [ ] T047 **CD-gated (CD-8)** End-of-project dev regression run: 002 admin, 004 reminders/identity/account, 005 us-018/us-025 with 009 us-051 in one process (2 sign-ups), 007 imports (fake extractor), 008 governance, two-user cross-account (reuse the second user if present), 011 suites; ≤ 2 sign-ups per run, bounded polls; results and re-run list in docs/quality/011-launch-readiness/regression-run.md (deps: T057, CD-8 approval) → executor: integration-tester · model: sonnet · test: the listed suites OPEN: CD-8 approved, end-of-project run not executed yet.
- [ ] T051 [NFR-033] **Owner-blocked (OA-2)** Promote the signed-off legal drafts: copy into `packages/shared/src/legal/content/{fr,en}/` as new versions, append manifest entries (`seq` 2, `material` per the review, `effectiveAt`), run `rehash-legal.mjs`; add a test that fails if `[[` appears in any manifest file (packages/shared/src/legal/**) (deps: T036, OA-2 done) → executor: technical-writer · model: haiku · test: `packages/shared/src/legal/manifest.test.ts` OPEN: owner-blocked (OA-2), signed-off drafts not promoted yet.

## Dependencies

| Task | Depends on |
|---|---|
| T011 | T004, T005 |
| T012 | T004, T011 |
| T013 | T002, T012 |
| T014 | T013 |
| T015 | T004 (T003 review) |
| T016, T017, T018, T019, T020 | T004 |
| T021 | T005 |
| T022 | T021, T026 |
| T023 | Wave 2 |
| T024 | T023, T030 |
| T025, T026 | T004, T005, T008 |
| T027 | T026 |
| T028, T029 | T025, T027 |
| T030 | T006, T007, Wave 2 |
| T031 | T007 |
| T032 | T014, T016 |
| T033 | T030 |
| T034 | Wave 3 |
| T035 | T034 |
| T036 | T034 (accessibility statement) |
| T039 | T019, T020, T030, T033 |
| T041 | T040 + CD-3 |
| T042 | T041 |
| T043 | CD-4 |
| T045, T054 | Wave 2 |
| T046 | T021, T028, T035, T037 |
| T052 | T003 |
| T053 | T030, T031 |
| T055, T056 | T030 to T046 (CD-gated excluded) |
| T057 | T055, T056, T039; T046 recorded |
| T044 | T057 + CD-5 |
| T058 | T057 |
| T059 | T058 |
| T050, T062 | T059 |
| T060 | T058 |
| T061 | T033, T058 |
| T047 | T057 + CD-8 |
| T051 | T036 + OA-2 |

**Critical path**: T004 → T011 → T012 → T013 → T014 → T030 → T033 → T039 → T057 → T058 → T059.
CD-gated and owner-blocked tasks (T041, T042, T043, T044, T047, T051) never block the slice merge: if not approved, they stay open in tasks.md and appear in the QA report and the owner list.

## Wave plan

| Wave | Tasks | Count | Executors |
|---|---|---|---|
| 0 | T001, T002 | 2 | MAIN |
| 1 | T003 to T010 (parallel) | 8 | dynamodb-data-modeler, backend-developer, frontend-developer, aws-iam-security-engineer ×2, aws-infrastructure-engineer, nextjs-ui-designer, technical-writer |
| 2 | T011 → T012 → T013 → T014; T015 to T020 in parallel | 10 | test-writer, backend-developer ×9 |
| 3 | T021, T023, T025, T026 in parallel; then T027, T022, T024, T028, T029 | 9 | frontend-developer ×4, backend-developer, cicd-github-actions-engineer ×2, test-writer, nextjs-ui-designer |
| 4 | T030, T031; then T032, T033 | 4 | aws-infrastructure-engineer ×2, cicd-github-actions-engineer, aws-iam-security-engineer |
| 5 | T034, T036, T037, T038, T040, T045, T048, T049, T052, T053, T054 in parallel; T035 after T034; T039; T041 → T042 and T043 if approved; T046; then T055, T056 | 20 | qa-acceptance-tester, frontend-developer, technical-writer ×5, test-writer ×5, cicd-github-actions-engineer, aws-iam-security-engineer, integration-tester ×2, aws-infrastructure-engineer, code-reviewer, spec-compliance-reviewer |
| 6 | T057 (MAIN); T044 if approved, T058; T059; then T050, T060, T061, T062 | 7 | MAIN, integration-tester ×2, qa-acceptance-tester, technical-writer ×2, aws-iam-security-engineer, test-writer |
| 7 | T047 (CD-8), T051 (OA-2) | 2 | integration-tester, technical-writer |
| **Total** | | **62** | |

## Executor summary

| Executor | Tasks | Count | Model |
|---|---|---|---|
| backend-developer | T004, T012, T013, T014, T015, T016, T018, T019, T020, T023 (sonnet); T017 (haiku) | 11 | sonnet ×10, haiku ×1 |
| frontend-developer | T005, T021, T025, T026, T027, T035 | 6 | sonnet ×6 |
| nextjs-ui-designer | T008, T029 | 2 | sonnet ×2 |
| aws-infrastructure-engineer | T030, T031 (sonnet); T007, T042 (haiku) | 4 | sonnet ×2, haiku ×2 |
| cicd-github-actions-engineer | T022, T024, T032, T038 | 4 | haiku ×4 |
| aws-iam-security-engineer | T006, T010, T033, T039, T061 | 5 | opus ×5 |
| dynamodb-data-modeler | T003 | 1 | opus |
| test-writer | T011, T028, T040, T045, T046, T054 (sonnet); T037, T062 (haiku) | 8 | sonnet ×6, haiku ×2 |
| integration-tester | T041, T043, T044, T047, T058 | 5 | sonnet ×5 |
| qa-acceptance-tester | T034, T059 | 2 | sonnet ×2 |
| technical-writer | T036, T052, T053 (sonnet); T009, T048, T049, T050, T051, T060 (haiku) | 9 | sonnet ×3, haiku ×6 |
| code-reviewer | T055 | 1 | opus |
| spec-compliance-reviewer | T056 | 1 | opus |
| MAIN | T001, T002, T057 | 3 | n/a |
| **Total** | | **62** | sonnet 36 · haiku 15 · opus 8 · n/a 3 |

## Traceability

| Requirement | Tasks (implementation → tests) |
|---|---|
| FR-177 | T004, T012, T013, T014, T026 → T011, T012/T013 tests, T028, T054 (US-059) |
| FR-178 | T004, T005, T013, T026 → T011 (language), T026 tests, T028, T054 |
| FR-179 | T005, T012, T013 → T011 (DISC-6, date, no proposal), T054 (import ready for review) |
| FR-180 | T014, T027 → T027 tests (canShare, download), T028 (stubbed share), OA-14 (device) |
| FR-206 | T004, T015, T016, T017, T025, T030 → T015 fixtures, T016 tests, T028, T045, T054 (US-070) |
| US-059 | T054 (acceptance), T011 (renderer), T028 (UI), T059 (QA) |
| US-070 | T054 (acceptance), T015, T016, T028, T045 (staff roles), T059 |
| LA-01 / NFR-022 | T034, T035, T013, T029 → T046, T034 report, OA-14 |
| LA-02 / NFR-026, NFR-027 | T040, T041, T042 → harness gates, T042 config tests |
| LA-03 / NFR-025 | T048 → OA-3 |
| LA-04 / NFR-028 | T049 → OA-4 |
| LA-05 / NFR-033 | T036, T051 → manifest tests, OA-2 |
| LA-06 / NFR-018 | T052 → OA-11 |
| LA-07 / NFR-007 | T043, T053 → drill report, OA-12 |
| LA-08 / NFR-008, NFR-001 | T044, T023 → load report, T058 |
| LA-09 / NFR-009 | T039, T019, T020, T010 → ASVS report |
| LA-10 / NFR-030 | T053 → OA-6 |
| LA-11 / NFR-029 | T030 (widgets), T031 (flagged alarms) → T031 tests, OA-8 |
| LA-12 | T053 → OA-13 |
| NFR-002 (FU9-06, TBT) | T021, T022, T035 → Lighthouse CI, T021 report |
| NFR-010 | T014, T045 → T045, T039 |
| NFR-011 | T014, T019 → T019 tests |
| NFR-013, NFR-014 | T006, T030, T033, T061 → T039 |
| NFR-020 | T018, T052 → T018 tests |
| NFR-021 | T015, T016 → invariant and scan tests, T039 |
| NFR-023 | T005, T021 → i18n check |
| NFR-031 | T030 → SC-011-006 synth assertion, T058 |
| NFR-032 | T054, T050 |
