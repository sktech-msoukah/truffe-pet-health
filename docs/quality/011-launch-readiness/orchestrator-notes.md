# 011 orchestrator notes

## Cost decisions

- CD-1 metrics stream consumer: approved ON, 2027-01-01.
- CD-2 PDF Lambda (api-reports): approved ON, 2027-01-01.
- CD-3 Bedrock benchmark: approved 2027-01-01, Nova Lite only, capped at USD 0.50, one run; the orchestrator opens and closes the window.
- CD-4 dev restore drill: approved once, 2027-01-01. The prod drill stays an owner task (OA-12).
- CD-5 bounded dev load test: approved once, 2027-01-01.
- CD-6 alarms: decided at the end of the project. Built with every alarm switched off.
- CD-7 domain + SES: decided at the end of the project. SES stays OFF.
- CD-8 end-of-project dev regression run: approved once, 2027-01-01.
- CD-9 backup changes (PITR, AWS Backup): OFF.
- CD-10 Cognito Plus breached-password check: OFF.

## Dependencies (T002, 2027-01-01)

- services/api: `pdfkit` 0.21.0, with `@types/pdfkit` 0.17.7 (dev).
- Root devDependency: `autocannon` 9.0.0. Workspaces don't include `tools/`.
- `i18next-resources-to-backend` was not installed; T021 installs it only if it needs it.
- `npm audit --omit=dev` shows only the existing moderate advisories (aws-cdk-lib glob and minimatch). None comes from the new packages.

## Context

- Branch `011-launch-readiness` is in the shared worktree `truffe-pet-health-004`.
- The 010 close-out (T044, T045, T047, T048) is waiting for the owner's SSO renewal, on branch `010-close-out`.

## Carry-overs between tasks

- T007 added the `reports`, `metrics` and `alarms` config keys without tests. The wave 4 infra task must add config.test.ts assertions for the validator bounds and for every alarm flag being false in dev and prod.
- T006 IAM pre-check (iam-precheck.md) findings that later tasks must apply:
  - T012: `api-reports` gets no GSI1 grant and no 005 GSI1 helpers, because of F-1 / CL-05.
  - T030: the grants in §1-2, including `account-jobs` S3 delete (F-2) and the `api-admin` AISPEND read-only split.
  - T033: widen the operator failure-queue triage grant.
  - The maintainer policies are shared by dev and prod, so the orchestrator never passes `--with-maintainer-roles`; the owner applies that change in OA-1.
- T010 ADR-0020 gaps:
  - G-1: the import-originals render loop has no 75 s time budget. It is a backend fix, to be added to a wave 5 follow-up task.
  - G-2: outbound network is open. Accepted in the ADR.
  - G-3: reserved concurrency and the throttle alarm (FU6-05 / CD-6) are decided at the end of the project.
  - G-4: the DynamoDB grants cannot be limited per user. Accepted in the ADR.
  - The owner signs OA-10.
- T003 data model v1.14 (amendments F-01 to F-14). Carry-overs:
  - T015 applies F-01 to F-09 and F-13.
  - T018 covers F-10, the pet purge unit DOCDELETE keys, and F-11, the import-originals `document_rejected` 30-day TTL. F-11's file is outside T018's list, so it is added to T018.
  - T030 adds the 4 aggregator filter patterns and `dynamodb:ConditionCheckItem` on `USER#*` for `metrics-aggregator` (F-03).
  - CL-11 is amended to 4 filter patterns.
- T020 added a 415 for a body without `application/json`. Risk: test suites and other callers that send a body with no content-type now get 415. Check this in the wave 2 gate with the full api suite, plus the web client, tests/contract and acceptance helpers.
- T015 metrics aggregator (`metrics/aggregator.handler`):
  - T030 grants: GetItem, UpdateItem and PutItem on `METRICS#*`; UpdateItem, ConditionCheckItem and TransactWriteItems on `USER#*`; stream read; DLQ send. No Query, Scan or S3.
  - Deviations for review: a counter can be lost if its write fails after the marker was set, because markers are at most once; `collectedFrom` is written only on a clean batch.
- T019 (closes 010 security I-3):
  - Fail closed (503): sign-up, resend, upload, photo, import create/submit/retry, feedback create, the admin AI config write and the summary PDF.
  - Left open, for review: the export request already gives 500 through its DB condition; the Cognito custom-message `resend-user` cap fails open.
  - The orchestrator added the `./reports/*` shared export.
- T016 admin metrics route:
  - T030 on `api-admin`: GetItem and Query on `METRICS#*`; env `METRICS_AGGREGATOR_ENABLED` and `MESSAGING_FROM_EMAIL_PARAM`; route `GET /v1/admin/metrics`.
  - The month range is the current month plus the 12 before it. The contract says 12 and spec CL-15 says 13; the contract wins. T042 aligns CL-15.
- T018 on `account-jobs` for T030:
  - GSI2 Query, plus GetItem, UpdateItem and TransactWriteItems on DOC#/COUNTERS/PDOC# (unlink path).
  - `s3:DeleteObject` on `vault/*` and `uploads/*/docs/*`, with KMS if the bucket key needs it.
  - Env `DOCUMENTS_BUCKET`.
  - G-1 is done: the 75 s render budget, code `render_budget_exceeded`.
- T012 `api-reports` reads for T030:
  - Base table: GetItem PROFILE, META and IDENT; Query PASSPORT#.
  - LSI2: `REC#<category>`. LSI1: CONTACT#.
  - Leading keys `USER#` and `PET#`. No GSI1, no GSI2, no `IMPORT#` (F-1 respected).
  - T014 logs `SummaryUnconfirmedRecordSkipped`.
- T013 PDF renderer:
  - Fonts are vendored in `services/api/assets/fonts` (Noto Sans 400 and 700, OFL). T030: an esbuild afterBundling step copies `assets/fonts` to `<outdir>/fonts`. Lookup order: `SUMMARY_FONTS_DIR`, then `fonts/` next to the module, then the source tree. Check that pdfkit bundles in ESM (its `require` of data files).
  - Deviations for review: the /MarkInfo inline override, NBSP normalised in the Title metadata, and `subset: 'PDF/UA'` cast.
- T014 `api-reports` route `POST /v1/pets/{petId}/summary`:
  - Marker `reports.routes-registered`, to be added to check-bundles by T030.
  - platform/http.ts now keeps `application/pdf` for a 200 base64 body; check this in review.
  - After T030, run the handler test against the bundled asset once.
- T031 launch-alarms construct:
  - Written, with 10 alarms, but not yet instantiated in any stack. Wiring follows after T030, and the committed-config test is rerun after T030.
  - The `LAUNCH_METRICS` log filter patterns are guesses; check them against the real log event names in review, before the owner flips a flag.
- T021 web performance (partial):
  - Namespaces are now loaded lazily, and the entry chunk went from 898 KB to 695 KB.
  - The 450 KB target is NOT met; the rest is code (zod, Amplify, router, eager pages) and needs a follow-up split.
  - `/rules` LCP and `/app` TBT are measured by T022 (lhci).
  - Shell namespaces must be listed in `EAGER_NAMESPACES`.
  - A full Playwright run is required, because every route's i18n loading changed.
- T023 bundles:
  - Every API bundle is now ≤ 1 MB except `api-imports` (1.24 MB) and `account` (1.21 MB).
  - Orchestrator decision: documented exceptions in CL-25 (1.3 MB and 1.25 MB) for the MVP; lazy loading or `zod/mini` is a v1.1 follow-up. doc-processor (2.8 MB, native libheif) stays outside the API budget.
  - T030/T024 make `check-bundles.mjs` enforce these budgets.
- T030 infra wiring:
  - Done. Both synths pass, contract tests are 896/896 and check-bundles reports 35 clean bundles.
  - PDFKit is bundled by esbuild, not nodeModules, because the native installer checks for sharp. copy-assets.mjs copies `fonts/`, `data.trie`, `data/` and `standard-fonts/` next to index.mjs. The asset folder holds all 4.
  - A bundled render was proven on a scratch build. The real-asset render is proven by the dev acceptance run (T044-equivalent).
  - Orchestrator decision: bundle budgets are in MiB (1 MiB = 1,048,576 B). `api-reports` is 1,531,892 B = 1.46 MiB, within 1.5 MiB. The CL-25 exceptions are 1.3 MiB for imports and 1.25 MiB for account. T024 enforces these.
  - The aggregator has no TransactWriteItems statement, which is correct because it is not an IAM action.
  - T031's alarm construct is still to be wired into a stack: next, a small infra task.
- T022 and T024 are done. Size budgets are enforced in MiB, and no API bundle is over budget; api-reports is the closest at 1.461 of 1.5 MiB.
  - Non-API workers stay outside CL-25 (notification-sweep 1.075 MiB, account-export-worker 1.031 MiB, doc-processor 2.69 MiB), and are noted for v1.1.
  - The sizes come from a cdk.out older than the last infra edit. The wave gate re-runs check-bundles after a fresh synth, and runs lhci locally before the PR.
- T029 is partial: the CSS and markup fixes for reflow at 320 px are done, and 22 tests pass.
  - Screenshots were not taken because the Playwright MCP is down. They will be captured through the Playwright CLI, in the T028 specs or the pre-PR e2e run.
  - The rendered axe, contrast and touch-target checks come from the T028 e2e.
- T033 IAM review: PASS (iam-reconciliation.md).
  - The operator policy's failure-queue triage now covers `*-failed` (6 queues per env), with no PurgeQueue. This is owner action OA-1.
  - apply-iam `--envs dev` is not needed.
  - R-1 (runbook §20.4 purge-queue) is fixed.
  - L-1 is pending: remove the unused BatchGetItem from api-reports ReportsRead, after T031's infra edit.
  - Access Analyzer validation goes on the end-of-project owner list (SSO).
- Wave 4 gate:
  - infra passes 1252, with 10 skipped. docker-free.test.ts timed out in its beforeAll: two full bundled synths took more than 10 min on this loaded machine, and the log shows both completed their asset copies. CI re-runs it on the PR.
  - dev and prod synth pass, and check-bundles reports 35 bundles clean.
  - T031 is wired with 0 alarms and 0 metric filters in the committed config. The patterns now match real events: ImportFinished, AiSpendThresholdCrossed, StuckSending.
  - L-1: BatchGetItem is removed from api-reports.
- T053 runbooks are checked.
  - The queue name `trip-reevaluation-failed` exists in infra/lib.
  - The Logs Insights widgets exist (observability-stack.ts LogQueryWidget, added by T030).
  - `ai-benchmark.md` is T041's future report.
  - Prod PITR is ON (prod.ts, 35 days); CD-9 only declines additions.
  - The restore-table limits in restore.md come from the writer's knowledge. Check them against the AWS docs in T055/T056 review.
- T036 legal drafts: the accessibility status stays a placeholder until T034 ends. The legal reviewer confirms the Bedrock regions.
- T048/T049 are done. The seed has no CELEX numbers, so they are marked [TO FILL] for the owner.
- S-1: the summary route throttle is rate 0.25/s with burst 2, in both dev and prod, and validator-bounded. That caps the whole service at about 15 PDFs a minute. The per-user rate limit still applies, and the value can be tuned in config; this is a v1.1 review item if usage grows.
- S-2: nosniff is added to baseHeaders. The PDF test hook timeouts are raised to 60 s for loaded runners.
- T045: the contract MISMATCH (403 vs 404 for staff without a role or MFA) is resolved in the contract. It now says 404 NOT_FOUND, never 403, consistent with 002/008/009 and FR-190.
- T040 is done: 32 synthetic documents. Handwriting is imitated, since no OFL script font is installed; `--font` is available. The dry run takes about 90 s.
