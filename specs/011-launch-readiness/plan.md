# Implementation Plan: Launch readiness, health summary PDF and operations metrics

**Branch**: `011-launch-readiness` | **Date**: 2027-01-01 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/011-launch-readiness/spec.md` (5 FRs, 2 USs, 12 launch activities LA-01 to LA-12, CL-01 to CL-34, OQ-1 to OQ-20), architecture (§5 reports and admin, §12, §14, §16, §19), global data model v1.13 (v1.14 delta in [data-model.md](./data-model.md)), ADR-0003, ADR-0012, ADR-0014, ADR-0015, ADR-0016, ADR-0018, the 011 hand-offs in `docs/quality/` (001 ASVS R-06/R-13; 004 S-8, R-15, R-17; 005 FU5-02/04/05; 006 M-1, FU6-04/05/06/08/09/11; 007 FU7-01/02/06/07/10; 008 hand-offs 1-6, FU8-03/04/06; 009 FU9-02/06/07, I-2/I-3/I-4, OQ-2; 010 I-1/I-3/I-4, CD-3, TBT note), `.factory/state.json` follow-ups.

## Owner constraints (binding on every task)

- AWS free tier expired: every item with an AWS cost is a cost decision **CD-n** below, with dev and prod USD and a recommended default. Nothing that spends runs before its CD is approved.
- **No new CloudWatch alarm, custom metric, metric filter or EMF metric** without owner approval (CD-6 code is built behind flags set to `false`).
- **No Bedrock call** without owner approval (CD-3). **SES stays OFF** (CD-7). **No domain.**
- Region eu-west-1; one shared account (ADR-0016): **never touch `*-prod-*`**; **the orchestrator never deploys prod** (owner `workflow_dispatch` only).
- Lambda account concurrency limit **10** (shared with prod): no reserved or provisioned concurrency; 011 adds at most **1** concurrent execution in steady state (the aggregator's stream poller invocation); load tests cap client concurrency at 4.
- Dev sign-ups ≤ 2 per run; **target 0** for 011 (CL-31).
- The owner does all manual tests at the end of the project; prod-deployment preparation is an owner checklist ("Owner actions (end of project)" below), never an orchestrator task.
- IAM: new actions go into `iam/` JSON; the orchestrator applies **dev only** (`--envs dev`); prod is owner-run.
- Never write the full EICAR string; no secrets; test emails `qa@example.com`-based.

Lessons baked into the tasks: `npm run format:check` in every wave gate; full Playwright on 4 projects before the PR (011 changes the i18n loading of every route, the shell, the pet profile and the back office navigation); acceptance helpers respect the sign-up cap and restore what they change; `ExpressionAttributeNames` everywhere; explicit registrations with `check-bundles` markers (`sideEffects: false`); agents run only their own tests and leave nothing running; every wait loop has a timeout.

## Cost decisions (owner)


**Owner decisions (2027-01-01):** CD-1 metrics consumer **ON**; CD-2 PDF Lambda **ON**; CD-3 Bedrock benchmark **approved, Nova Lite only, capped at USD 0.50** (one run, the orchestrator opens and closes the window); CD-4 dev restore drill, CD-5 bounded dev load test and CD-8 end-of-project dev regression run **approved** (once each); CD-6 prod alarms and CD-7 domain + SES **decided at the end of the project** (built switched off, owner list); CD-9 and CD-10 stay OFF.
All prices are eu-west-1 list prices without free tier (to verify). "One-off" items run once (NFR-007 drill: again every 6 months).

| ID | Decision | Dev (USD) | Prod (USD) | Recommended default | Task that spends |
|---|---|---|---|---|---|
| **CD-1** | **Metrics aggregator**: second main-table stream consumer (`metrics-aggregator`, 256 MB, batch 100, window 60 s, 2 filters) + SQS `metrics-aggregation-failed` without consumer + 30-day log group. Needed by FR-206 (no other way to count without Scan). Stream reads by Lambda triggers are not billed; filtered-out records are not invoked | < 0.001/month | month 1 ≈ 0.005/month; month 12 ≈ 0.03-0.08/month (≈ 2-5 k invocations, ≈ 20-50 k on-demand WRU of `ADD`s, ≈ 5 k RRU marker reads) | **ON** dev and prod (`metrics.aggregator.enabled = true`), like 010 CD-1 | T030 (deploy via merge) |
| **CD-2** | **Health summary PDF Lambda** `api-reports` (1,024 MB, 15 s, synchronous, no S3/KMS, 30-day log group). Alternative rejected: SQS worker of architecture §12 (polling ≈ +0.20-0.30/month per env, 010 CD-2 measurement) | ≈ 0 (pay per use) | month 1 ≈ 0.001/month; month 12 ≈ 0.02-0.05/month (≈ 1,000 PDFs × 2 s × 1 GB + API requests) | **ON** | T030 |
| **CD-3** | **Bedrock NFR-026 benchmark** (LA-02): one harness run on ≥ 30 synthetic documents (≈ 60 pages), inside an owner-approved dev window, cap `--max-usd 0.50`. Worst case per model (3,000 in / 1,500 out tokens per page): **Nova Lite ≈ 0.04**, Nova 2 Lite ≈ 0.35, Claude Haiku 4.5 ≈ 0.69 (one re-run after a fix doubles it) | 0.04 (Nova Lite only) to 1.08 (all three), one-off | 0 (the real approval record is copied into the prod config; no prod Bedrock call) | **Approve Nova Lite only** (the prod default model, ADR/007 CD-1). Nova 2 Lite optional (only if the owner may switch later). Haiku not recommended (its running cost breaks NFR-031 at month 12) | T041 |
| **CD-4** | **Restore drill** (NFR-007, LA-07): dev `CreateBackup` + `RestoreTableFromBackup` to an on-demand table, sample check, delete both within the hour; S3 noncurrent-version restore of one test object | ≈ 0.01-0.05 one-off (+ same every 6 months) | owner-run optional prod drill (PITR restore to `*-prod-restore-drill-*`, delete after): ≈ 0.05-0.20 one-off at launch size | **Dev drill ON** after approval; **prod drill recommended** before the public launch as an owner action (OA-12) | T043 |
| **CD-5** | **Bounded dev load test** (NFR-008/NFR-001, LA-08): ≈ 2,400 requests at 4 req/s for 10 min + warm-up, 3 fake-extractor imports of 3 pages (ClamAV scans), 20 uploads. 10x scale by analysis only. Never in prod | ≈ 0.02-0.10 one-off | 0 | **ON** after approval (run when no prod traffic exists: pre-launch) | T044 |
| **CD-6** | **NFR-029 alarms** (code built behind `alarms.<name>.enabled`, all `false`), per env per month: (a) AI import failure rate > 10 %/1 h (2 metric filters + math alarm, FU7-01/008 CD-2) ≈ 0.80-0.90; (b) AI spend ≥ 80 % of cap (custom metric + alarm, FU7-02/008 CD-1) ≈ 0.40; (c) SES bounce > 2 % / complaint > 0.1 % (free SES reputation metrics, 2 alarms) ≈ 0.20, only with CD-7; (d) trip re-evaluator errors + failure queue (010 CD-3) ≈ 0.20; (e) doc-processor throttles (FU6-06) ≈ 0.10; (f) dose chain stuck (FU5-04, filter + alarm) ≈ 0.40; (g) rules-staleness job failure (009 CD-2) ≈ 0.10; (h) metrics aggregator errors + iterator age ≈ 0.20 | all OFF: 0 (all on ≈ 2.4-2.5/month) | recommended set ≈ 1.2-1.5/month (all on ≈ 2.4-2.5/month) | **Prod ON for (a), (b), and (c) when SES is enabled** (the NFR-029 explicit alerts still missing; error rate, late reminders and budgets already exist); **dev all OFF**; (d)-(h) OFF (free Logs Insights widgets) | flag flip by the owner's config PR (OA-8); no 011 task deploys an alarm |
| **CD-7** | **Domain + SES production access** (NFR-030, F-021 email reminders, Cognito email via SES instead of the default 50 emails/day): Route 53 domain ≈ 10-15/year + hosted zone 0.50/month (shared), SES 0.10 per 1,000 emails, production access request free | keep OFF: 0 (optional dev identity ≈ 0.05/month) | ≈ 1.5/month fixed (zone + domain amortised) + SES ≈ 0.25/month at month 1, ≈ 3.20/month at month 12 (already in architecture §14) | **ON for prod before the public launch** (launch-blocking for email reminders and security emails); dev stays OFF | owner (OA-6); LA-10 runbook only |
| **CD-8** | **End-of-project dev regression run** (deferred suites 002 admin, 004, 005 us-018/us-025, 007 imports, 008 governance, 009 us-051, two-user cross-account, plus 011): Step Functions pet-purge transitions beyond the free tier ≈ 0.10 per full run, Lambda/API negligible, Bedrock 0 (fake extractor), sign-ups ≤ 2 per run | ≈ 0.10-0.30 one-off (one run + one re-run) | 0 | **ON, once**, after the owner's go-ahead | T047 |
| **CD-9** | **Backup changes**: dev PITR on (≈ 0.01-0.02/month), AWS Backup plan for prod (≈ 0.10-0.50/month at month 12), cross-region copy (transfer + storage) | 0 (keep PITR off) | 0 (keep PITR 35 days, already on and costed in §14) | **OFF**: prod PITR 35 days meets RPO ≈ 5 min and the 35-day backup purge of NFR-020; a longer AWS Backup retention would break NFR-020 | none |
| **CD-10** | **Breached-password check** (ASVS 2.1.7, 001 R-06): Cognito Plus ≈ 0.02/MAU | 0 | month 12 ≈ 40/month (2,000 MAU): breaks NFR-031 | **OFF** (residual R-06 stays accepted; re-assessed by T039) | none |

No other new cost: 2 new Lambdas without reserved concurrency, 2 routes, a few metric items, one sparse GSI2 key on deleting documents (CL-29), shorter TTL on one notification type. Free owner action with no cost: the Lambda concurrency quota increase (FU6-05, OA-5).

## Summary

Slice 011 closes the MVP (M5, public-launch readiness):

- **F-036 health summary PDF** (FR-177 to FR-180): new `api-reports` Lambda renders a tagged PDF/UA with PDFKit synchronously from confirmed data, in FR or EN, with the chosen sections; the web page offers download and the Web Share API on mobile. Nothing is stored.
- **F-044 operations metrics** (FR-206): new `metrics-aggregator` stream consumer writes anonymous counters; two direct counters (sign-ups, quick travel checks); `GET /v1/admin/metrics` and a back office page for the three staff roles with the FR-206 aggregates and G1 to G8.
- **Launch activities** LA-01 to LA-12: accessibility audit and fixes, NFR-026 benchmark set and run (CD-3), usability protocol, rules verification worksheet, final legal drafts, RoPA and DPIA screening, restore drill (CD-4), bounded load test (CD-5), full ASVS L2 review, email go-live and prod launch runbooks, NFR-029 alarm constructs behind flags (CD-6).
- **Folded follow-ups**: per-route i18n loading (FU9-06, `/rules` LCP back to 2.5 s, `/app` TBT margin), Lambda bundle trimming (FU9-07), rate limits fail closed on cost-bearing scopes (010 I-3, 009 I-3, FU8-03), 415 on non-JSON bodies (R-13), 010 I-1/I-4, doc-processor isolation ADR (FU6-04), stuck-deleting reconciler (FU6-08), `document_rejected` TTL (open point 8), IAM trims and triage statements (FU8-04, R-15, R-17), shell CLS and overlap fixes (FU7-07, FU8-06), PWA flake (FU5-05).

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js 22 (Lambda arm64), React 18 + Vite (web)
**Primary Dependencies**: existing (AWS SDK v3, Powertools, middy, Zod, Luxon, TanStack Query, react-hook-form, i18next, `pdfjs-dist` for tests). **New**: `pdfkit` (MIT, tagged PDF and PDF/UA subset, tables since 0.17) + `@types/pdfkit` in `services/api`; Noto Sans Regular/Bold TTF (SIL OFL, committed assets with `OFL.txt`); `autocannon` (MIT) as a devDependency of `tools/load`; optionally `i18next-resources-to-backend` (MIT, i18next org) in `apps/web` if the 010 `addResourceBundle` pattern does not cover every route cleanly (T021 decides). Each new package is installed once by the orchestrator (Wave 0, T002), not by agents.
**Storage**: DynamoDB `main` (`METRICS#*` global partitions, `UserCounters` attributes, `Document` GSI2 `DOCDELETE`); no S3 write for PDFs.
**Testing**: Vitest (renderer tests parse the PDF with `pdfjs-dist`: text, `getStructTree()`, fonts; aggregator tests with stream event fixtures and the in-memory table; handler tests with aws-sdk-client-mock), Playwright (mocked network, 4 projects, stubbed `navigator.share`/`canShare`), API acceptance on dev, CDK assertions, IAM policy tests, contract tests, Lighthouse CI, axe.
**Target Platform**: AWS eu-west-1, browsers of NFR-024.
**Performance Goals**: PDF p95 ≤ 3 s warm (CL-10); metrics read ≤ 400 ms p95; NFR-002 on every page including `/rules`.
**Constraints**: owner constraints above; dev DynamoDB fixed provisioned capacity; Lambda sync response 6 MB (PDF guard 4 MB raw); HTTP API integration timeout 30 s; stream consumers ≤ 2 (ADR-0003, reached).
**Scale/Scope**: month 12: ≈ 1,000 PDFs/month, ≈ 100-200 k metric-relevant stream records/month (mostly `NotificationEntry` and `ReminderOccurrence`).

## AWS Architecture Impact

### Routes

| Method | Path | Lambda | Auth | FR | Notes |
|---|---|---|---|---|---|
| POST | `/v1/pets/{petId}/summary` | `api-reports` (new) | JWT + session guard + ownership | FR-177 to FR-180 | CL-01 to CL-10; binary response; rate `summary-pdf-sub` 20/h fail closed |
| GET | `/v1/admin/metrics` | `api-admin` (changed) | JWT + staff guard (support, rules-editor, admin; MFA) | FR-206 | CL-15, CL-17; `?month=` |

Changed (no new path): every body-carrying route answers 415 on a non-JSON `Content-Type` (CL-27a); rate limits of the listed scopes fail closed (CL-26).

### Lambda functions

| Function | New / changed | Memory / timeout | Grants (each asserted by a CDK test; T006 pre-check, T033 reconciliation) |
|---|---|---|---|
| `api-reports` | **new** (`AppFunction`; `bundling.nodeModules: ['pdfkit']`, fonts copied by `commandHooks`) | 1,024 MB / 15 s | DynamoDB `main`: `GetItem`, `BatchGetItem`, `Query` (base, LSI1, LSI2; GSI1 only if the contact lookup needs it, T006) with `LeadingKeys` `USER#*`, `PET#*`, `RATE#*`; SSM `GetParameter` on the rate-limit key. No `IMPORT#*` (CL-05, IAM-enforced), no S3, KMS, Cognito, Bedrock, SES, no write except `RATE#` |
| `metrics-aggregator` | **new** (`AppFunction`), stream source (CD-1) | 256 MB / 60 s | stream read (CDK grant); DynamoDB `main`: `UpdateItem` with `LeadingKeys` `METRICS#*`, `USER#*` (COUNTERS markers), `GetItem` `USER#*` (PROFILE `createdAt`); `sqs:SendMessage` to `metrics-aggregation-failed` |
| `api-admin` | changed | unchanged | + `Query`/`GetItem` `METRICS#*` (add to its LeadingKeys allow-list); **FU8-04**: `AISPEND#*` reduced to `GetItem` if no writer path needs more (T006 confirms) |
| `api-identity` | changed (direct counter) | unchanged | + `UpdateItem` `METRICS#*` |
| `api-travel` | changed (direct counter, I-4 is in `trip-reevaluator`) | unchanged | + `UpdateItem` `METRICS#*` |
| `account-jobs` | changed (CL-29 reconciler) | unchanged | + GSI2 `Query` on `DOCDELETE`, the 006 document delete actions (S3 `DeleteObject` on `vault/*`, links) if not already granted (T006) |
| `api-documents` | changed (sets/clears `DOCDELETE`) | unchanged | none expected |
| `trip-reevaluator` | changed (CL-27c guard) | unchanged | none |

No reserved or provisioned concurrency. Bundles: every API `index.mjs` ≤ 1.0 MB (CL-25); `api-reports` ships PDFKit as a node module and fonts as assets (zip ≈ 6-8 MB unzipped, well within limits), `index.mjs` ≤ 1.5 MB.

### DynamoDB

No new table, index, stream setting or capacity change. New items: `METRICS#<month>` (≈ 60-120 counters per month), `METRICS#ALL` (≈ 20 stocks), `METRICS#META/COLLECTION`; additive attributes on `UserCounters`; sparse `DOCDELETE` GSI2 key on `Document` while `deleting`. Dev writes: aggregator ≤ 1 batch per minute with activity, ≤ ~40 `ADD`s per batch (within the fixed dev WCU and burst).

### Streams and async

- Event source mapping `metrics-aggregator` on the main table stream (CD-1): 2 filters (data-model §4), `startingPosition: LATEST`, `batchSize: 100`, `maxBatchingWindow: 60 s`, `bisectBatchOnFunctionError: true`, `reportBatchItemFailures: true`, `retryAttempts: 5`, `maxRecordAge: 24 h`, `parallelizationFactor: 1`, `onFailure: SqsOnFailureDestination(metrics-aggregation-failed)`.
- SQS `metrics-aggregation-failed`: SSE-SQS, 14 days, `enforceSSL`, no consumer, no alarm.
- The stream then has 2 consumers (ADR-0003 maximum): `trip-reevaluator` and `metrics-aggregator`. A third consumer would need an ADR (EventBridge Pipes or a fan-out).

### S3, Scheduler, Step Functions

No change (no `summaries/` writes; CL-29 reuses the existing daily `account-jobs` schedule).

### CloudWatch

- No new alarm, custom metric, metric filter or EMF metric deployed. CD-6 alarm constructs exist in code behind `alarms.<name>.enabled` (schema default `false`; a CDK test asserts 0 new `AWS::CloudWatch::Alarm` with the committed config).
- Log groups of `api-reports` and `metrics-aggregator` with 30-day retention (ADR-0011).
- Logs Insights widgets added to the existing operator dashboard (CL-33).

### IAM impact (input for aws-iam-security-engineer, T006 and T033)

- **New roles** `api-reports`, `metrics-aggregator`, both with the env permissions boundary (check boundary length: ≈ 5,950/6,144 characters; no boundary statement should be needed because DynamoDB, stream read and SQS send are already allowed for `truffe-pet-health-<env>-*`).
- **Changed roles**: `api-admin` (+ `METRICS#*` read, FU8-04 trim), `api-identity` and `api-travel` (+ `METRICS#*` update), `account-jobs` (CL-29).
- **Maintainer/operator policies** (004 R-15, R-17; 010 iam-precheck note): one triage statement pattern covering `*-dev-*-failed` queues (`sqs:ReceiveMessage`, `GetQueueAttributes`, `ChangeMessageVisibility`; `DeleteMessage` only for the operator role) for dev; prod statement written but applied by the owner.
- **CFN execution policies**: `lambda:CreateEventSourceMapping`, SQS queue actions already allowed (010). Check nothing new is needed for `nodeModules` bundling (asset only).
- Owner action: `iam/apply-iam.sh --envs prod` at the end (OA-1); the orchestrator applies dev if T033 says a JSON changed.

### CI/CD impact

- `ci.yml`: no new job. `check-bundles`: markers `-api-reports` → `reports.routes-registered`, `-metrics-aggregator` → `metrics.aggregator-registered`; **size budgets** per function (CL-25).
- `lighthouserc.json`: keep the `/rules` LCP exception at 4,000 ms until FU11-05 (owner action OA-18); every other URL at 2,500 ms; add `/app/pets/01P99999999999999999999999/summary`.
- `deploy.yml`: unchanged. Smoke `tests/smoke/reports.smoke.test.ts`: `POST /v1/pets/{id}/summary` and `GET /v1/admin/metrics` → 401 without a token.
- Follow-up CI-PUSH (state file): restore the CI push trigger only if at most one PR is open when T038 runs (else leave).
- Guards: `no-bedrock-in-tests` stays green; a new guard asserts no 011 module imports an SES or Bedrock client.

### Stack deviations

None. Architecture refinements (not deviations), recorded by T009: **ADR-0003 amendment** (health summary PDF synchronous, no SQS worker, no `summaries/` object; second stream consumer reaches the maximum of 2); **ADR-0020** (doc-processor parser isolation decision, CL-28, written by T010). New dependency `pdfkit` was already named by architecture §12.

## Cost impact

| Item | dev idle | dev with runs | prod month 1 | prod month 12 |
|---|---|---|---|---|
| `metrics-aggregator` + DynamoDB `ADD`s (CD-1) | < 0.001 | < 0.001 | ≈ 0.005 | ≈ 0.03-0.08 |
| `api-reports` (CD-2) | 0 | ≈ 0 | ≈ 0.001 | ≈ 0.02-0.05 |
| `api-admin` metrics reads, direct counters | 0 | 0 | ≈ 0 | ≈ 0.01 |
| 2 log groups (< 50 MB/month) | 0 | ≈ 0 | ≈ 0.01 | ≈ 0.02 |
| SQS failure queue (no consumer) | 0 | 0 | 0 | 0 |
| **011 standing total (defaults)** | **< 0.001** | **≈ 0** | **≈ 0.02** | **≈ 0.08-0.16** |
| One-off: CD-3 / CD-4 / CD-5 / CD-8 (if approved) | 0.04 / 0.05 / 0.10 / 0.30 (max ≈ 0.50 with Nova Lite only) | | prod drill OA-12 ≈ 0.05-0.20 | |
| CD-6 recommended prod alarms (if approved) | 0 | | +1.2-1.5 | +1.2-1.5 |
| CD-7 domain + SES (if approved) | 0 | | ≈ +1.75 | ≈ +4.7 |

NFR-031 holds: prod month 12 stays within the architecture §14 envelope (≈ USD 18-27 + ≈ 6.5 with CD-6 and CD-7) ≤ 60; dev unchanged.

## Design decisions

- **D1 — Synchronous PDF, nothing stored** (CL-01). A summary is a few pages (≤ 200 rows per section): PDFKit renders in well under the 15 s timeout, so a queue, a job item, an S3 object with its KMS calls and lifecycle, polling and a purge unit add cost and surface for no user benefit. Health data never rests in a second place. The base64 response stays under the 6 MB Lambda limit (4 MB raw guard).
- **D2 — Tagged PDF/UA with embedded fonts** (CL-07). PDFKit's `subset: 'PDF/UA'`, `tagged: true`, structure elements and table tags; the 14 standard fonts cannot be embedded, so Noto Sans TTF is shipped. Tests read the structure tree with `pdfjs-dist` (already a dependency).
- **D3 — Confirmed data by construction, IAM-enforced** (CL-05). The renderer reads only the pet partition, the owner's contacts and the profile; `api-reports` has no `IMPORT#*` leading key, so proposals cannot be read even by mistake.
- **D4 — Owner contact typed, never stored** (OQ-1). No new personal data field in the profile.
- **D5 — Metrics from the stream, counts only** (CL-11). The aggregator sums a batch in memory and writes one `ADD` per key, with allow-listed dimensions. No Scan, no schedule, no rollup job: ratios, percentiles and goals are computed on read.
- **D6 — At-least-once tolerated for counters, at most once for distinct users** (clarified 2027-01-01, T055 CR-5: never counted twice; a failure after the marker can lose one count). A retried batch may count twice (rare: `bisect` + `reportBatchItemFailures`); per-batch dedupe items would double the writes. Distinct-user metrics (G1, G2, G5, G6) use conditional `SET ... attribute_not_exists` markers on `UserCounters`, so a retry never counts a user twice.
- **D7 — Percentiles from a fixed histogram** (CL-13). Median and p95 import time are the upper bounds of 10 buckets ("≤ 90 s"), exact enough against the NFR-003 budgets (2 and 5 min).
- **D8 — Direct counters only where no record exists** (CL-12): sign-ups (unverified users have no item) and quick checks (nothing stored). Best effort, never fails the request.
- **D9 — Read-only page for every staff role**; no audit entry (no personal data read); `no-store`.
- **D10 — Per-route i18n** (CL-24). The entry chunk keeps only the namespaces the shell needs; each route chunk registers its namespaces before render (Suspense boundary reserves the height, CLS unchanged).
- **D11 — Fail closed where abuse costs money** (CL-26); fail open where the stage throttle suffices.
- **D12 — Alarms as code behind flags** (CD-6): the owner's approval becomes a one-line config change in a PR, not new work; the committed config deploys none.
- **D13 — Launch activities produce evidence, owner actions stay with the owner**: every LA writes its evidence under `docs/quality/011-launch-readiness/`; anything needing a human, a legal signature, a real user or prod is in "Owner actions (end of project)".

## Follow-up disposition (grep of `docs/quality` for 011 and the state file)

| Item | Source | Disposition in 011 |
|---|---|---|
| FU9-06 `/rules` LCP 2.5 s | 009 notes, owner 2026-12-30 | T021, T022 (CL-24, SC-011-007); `/rules` keeps a 4,000 ms exception until FU11-05, owner action OA-18 |
| `/app` TBT 206 ms once | 010 run, memory | T021 (target median ≤ 150 ms); CI 167 ms is within the 200 ms budget but above the 150 ms margin (FU11-01), owner action OA-18 |
| FU9-07 bundle sizes (incl. `api-travel`) | 009 notes, 010 | T023, T024 (CL-25) |
| I-3 rate limits fail open | 010 security; 009 I-3; 008 I-2 / FU8-03 | T019 (CL-26) |
| R-13 415 on non-JSON; 010 I-1, I-4 | 001 ASVS; 010 security | T020 (CL-27) |
| R-06 breached passwords | 001 ASVS | T039 re-assessment; CD-10 OFF |
| 009 I-2 (public route shares `api-rules`), I-4 (shared anonymous throttle) | 009 security | T039 (accept or propose) |
| M-1 / FU6-04, FU7-10 doc-processor isolation | 006, 007 security | T010 ADR-0020 (CL-28, OQ-14, OA-10) |
| FU6-08 / open point 7 stuck `deleting` | 006, data model | T018 (CL-29) |
| Open point 8 / FU6-09 `document_rejected` title | data model | T018 (CL-30) |
| Open point 12, 004 S-8, R-17 record of processing | data model, 004 | T052 (RoPA) |
| FU8-04 `AISPEND#*` write; R-15, R-17 triage statements | 008, 004 | T006, T033 |
| FU7-07, FU8-06 shell CLS, overlap | 007, 008 | T035 (a11y fixes) |
| FU5-05 / FU4-01 PWA flake | 005 | T037 |
| FU5-02 import cycle | 005 | T023 (bundle trimming) |
| FU6-11 uploads p95 905 ms | 006 | T044 (load test re-measure) |
| 008 hand-off 1 real NFR-026 records | 008 QA | T040, T041, T042 (CD-3) |
| FU7-01, FU7-02, FU5-04, FU6-06, FU6-10, 009 CD-2, 010 CD-3, 008 CD-1/CD-2 alarms | several | CD-6, T031 (flags off); FU6-10 custom metric: not built (stays owner decision, low value) |
| 008 CD-3 prod AI limits; 009 prod items; 010 deploy note | 008, 009, 010 | Owner actions OA-1, OA-7, OA-11, OA-13 |
| FU6-05 concurrency quota | 006 | OA-5 |
| Deferred dev regressions | 002, 004, 005, 007, 008, 009 | T047 (CD-8) |
| FU9-02 booster leads; FU5-09 appointment title; FU7-06 originals sweep; M3/R-18 unsubscribe UX | 009, 005, 007, 004 | Owner product decisions OA-17 (OQ-13, OQ-16, OQ-17); no code in 011 |
| FU5-01 repair route, FU5-03, FU5-08, FU6-01/02/03/07, FU7-03/04/05/08/09/11/12/13/14, FU8-01/02/05, CR2-04 registry note | various (Low/Info, later) | **Not in 011** (backlog for v1.1; listed so nothing is lost) |
| CI-PUSH trigger | state file | T038 (conditional) |

## Constitution Check

| Gate | Status | Evidence |
|---|---|---|
| I. Context first | PASS | spec "Input"; tasks require reading CL-01 to CL-34 and the follow-up table |
| II. Single source of truth | PASS | `packages/shared` (`api/reports.ts`, `api/metrics.ts`, `metrics/catalogue.ts`, `reports/sections.ts`); contract mirrored by Zod (T045) |
| III. Library first | PASS | PDFKit, Noto Sans, autocannon, pdfjs-dist (tests); `i18next-resources-to-backend` if needed |
| IV. DRY | PASS | one metric catalogue for aggregator, API and web; 008 sanitiser reused; 005/006 read helpers reused by the renderer |
| V. Strict types | PASS | strict TS; exhaustive switches on sections, metric names and entity types |
| VI. Atomic tasks | PASS | tasks.md |
| VII. Quality gates | PASS | wave gate (lint, typecheck, format, tests, synth, i18n check, check-bundles) |
| VIII. Progressive specification | PASS | spec → plan → data model → contract → tasks |
| IX. Traceability | PASS | tasks.md traceability table; checklist; matrix release pass (T050) |
| X. AWS serverless by default | PASS | Lambda, HTTP API, DynamoDB stream; no new service family |
| XI. OIDC and IAM as code | PASS | T006, T033; boundary on both new roles; prod IAM by the owner |
| XII-XIII. Errors and observability | PASS | `ApiError`; structured logs; Logs Insights widgets; alarms as flagged code (CD-6) |
| XIV. Accessibility | PASS | LA-01 audit (T034), tagged PDF (D2), T035 fixes |
| Security: ownership, 404, staff least privilege, no data for staff | PASS | CL-05, CL-15; registries (T045); ASVS L2 (T039) |
| Cost: no standing cost without an owner decision | PASS | CD-1, CD-2 near-free with numbers (ON), all spending one-offs gated, CD-6/7/9/10 OFF; SC-011-006 synth assertion |
| Legal content not invented | PASS | drafts mark every owner value; publication only after owner sign-off (OA-2); rules worksheet lists sources, verification by the owner (OA-4) |

## Project Structure

Legend: `+` new, `~` changed.

```text
packages/shared/src/
  api/+ reports.ts            # SummaryRequestSchema, SUMMARY_SECTIONS, visits periods
  api/+ metrics.ts            # MetricsResponseSchema (mirror of the contract)
  api/~ errors.ts             # UNSUPPORTED_MEDIA_TYPE, reasons summary_too_large, rate_limit_store_unavailable
  metrics/+ catalogue.ts      # metric names, dimensions, buckets, goal definitions and targets
  reports/+ limits.ts         # row caps, text caps, size guard, rate scope
  model/~ keys.ts             # keys.metric(month, name, dim), keys.metricStock, keys.metricsCollection, gsi2.docDelete, TTL document_rejected
  i18n/+ fr/reports.json, en/reports.json   # lazy; PDF and web labels, DISC-5/DISC-6 copies
  i18n/~ fr|en/admin.json     # metrics page
  i18n/~ check.ts
services/api/
  + assets/fonts/NotoSans-Regular.ttf, NotoSans-Bold.ttf, OFL.txt
  src/reports/
    + handler.ts              # api-reports router, registerReportsRoutes()
    + data.ts                 # confirmed-data loader (pet partition, contacts, profile zone)
    + model.ts                # section view model (pure), caps, formatting with Luxon + catalogue
    + pdf/document.ts, pdf/sections.ts, pdf/table.ts, pdf/fonts.ts   # PDFKit rendering, tags, artifacts
  src/metrics/
    + aggregator.ts           # stream handler, registerMetricsAggregator()
    + rules.ts                # record → counter increments (pure)
    + markers.ts              # UserCounters conditional markers (G1, G2, G5, G6)
    + direct.ts               # incrementMetric() best effort (api-identity, api-travel)
  src/admin/+ metrics.ts      # GET /v1/admin/metrics (reads, goal computation)
  src/admin/~ handler.ts
  src/identity/~ sign-up.ts   # signups counter
  src/travel/~ routes/quick-check.ts, reevaluator.ts|notify.ts (CL-27c)
  src/platform/~ middleware/rate-limit.ts, middleware/validate.ts (415), http.test.ts
  src/documents/~ delete path (DOCDELETE set/clear), notifications TTL for document_rejected
  src/account/~ jobs.ts       # DOCDELETE reconciler
apps/web/src/
  reports/+ api.ts, i18n.ts, routes.ts, SummaryPage.tsx, SectionPicker.tsx, SummaryResult.tsx, share.ts
  admin/metrics/+ MetricsPage.tsx, MetricsTable.tsx, GoalsTable.tsx, api.ts
  pets/~ profile action "Health summary (PDF)"
  admin/~ navigation entry
  i18n/~ index.ts + per-route namespace loading (FU9-06)
  app/~ routes.tsx, Layout/shell CLS fixes (FU7-07, FU8-06)
infra/
  config/~ shared.ts (AI_ALLOWED_MODELS benchmark records after T042), dev.ts, prod.ts, schema.ts   # reports.*, metrics.*, alarms.*
  lib/constructs/+ reports.ts, + metrics.ts, + launch-alarms.ts (flagged)
  lib/stacks/~ api-stack.ts, observability-stack.ts
  scripts/~ check-bundles.mjs (markers + size budgets)
  test/+ reports.test.ts, + metrics.test.ts, + launch-alarms.test.ts, ~ invariants.test.ts
iam/~ *.json, README.md (changelog)
lighthouserc.json ~
tools/
  ai-benchmark/+ make-set.ts, make-truth.ts        # synthetic set generator (CL-19)
  load/+ package.json, run.ts, profile.ts, README.md   # autocannon runner (CL-22)
  drill/+ restore-drill.ts, README.md               # dev-only restore drill (CL-21)
tests/
  + acceptance/reports/us-059.acceptance.test.ts
  + acceptance/metrics/us-070.acceptance.test.ts
  ~ acceptance/cross-account/registry.ts, acceptance/staff-roles registry
  + contract/openapi-011.test.ts
  + e2e/{summary,admin-metrics}.spec.ts, ~ e2e/pwa.spec.ts (serial)
  + smoke/reports.smoke.test.ts
  + guards/no-ses-bedrock-in-011.test.ts
docs/
  adr/~ 0003-async-job-orchestration.md (amendment), + 0020-doc-processor-parser-isolation.md
  runbooks/+ restore.md, + email-go-live.md, + prod-launch.md, + metrics.md, ~ platform-foundation.md (reports)
  compliance/+ record-of-processing.md, + dpia-screening.md
  legal/drafts/+ {fr,en}/{legal-notice.v2,terms.v2,privacy.v2,ai-disclaimer.v2,accessibility.v2}.md   # not bundled
  rules/+ 2026.1-verification-worksheet.md
  quality/011-launch-readiness/+ a11y-audit.md, benchmark-*.md, usability-protocol.md, restore-drill.md, load-test.md, asvs-l2.md, ...
```

## Configuration (deploy config, `infra/config/*.ts`)

| Key | dev | prod | Notes |
|---|---|---|---|
| `reports.enabled` | `true` | `true` | CD-2 |
| `reports.rateLimitPerHour` | 20 | 20 | validator 1-100 |
| `metrics.aggregator.enabled` | `true` | `true` | CD-1 (`false`: no mapping synthesised) |
| `metrics.aggregator.batchSize` / `batchWindowSeconds` | 100 / 60 | 100 / 60 | validator 1-1000 / 0-300 |
| `alarms.aiFailureRate.enabled`, `alarms.aiSpend80.enabled`, `alarms.sesReputation.enabled`, `alarms.tripReevaluator.enabled`, `alarms.docProcessorThrottle.enabled`, `alarms.doseChain.enabled`, `alarms.rulesStaleness.enabled`, `alarms.metricsAggregator.enabled` | all `false` | all `false` | CD-6; the owner's PR flips the approved ones (recommended prod: first two, the third with SES) |
| `ai.allowedModels[].benchmark` | unchanged (synthetic for Nova models) | real record only for models that passed (T042) | NFR-026/027 |

## Changes to earlier slices

- 001: sign-up direct counter; 415 middleware (all routes).
- 002: `api-admin` metrics route and grants; staff-role registry extended; `account-jobs` DOCDELETE pass.
- 004/006: `document_rejected` TTL 30 days; DOCDELETE on the document delete path.
- 007/008: prod benchmark records (config only).
- 009: `/rules` LCP exception (4,000 ms) stays until the FU11-05 prerender (owner action OA-18); i18n `rules` namespace per route.
- 010: quick-check direct counter; `trip-reevaluator` owner guard; bundle trimming.
- All: rate-limit failure modes per scope; per-route i18n loading (every route chunk).

## Risks

| Risk | Mitigation |
|---|---|
| PDFKit bundling with esbuild (AFM data, fontkit) | `nodeModules: ['pdfkit']` and TTF fonts only (no standard fonts); a synth + local invoke test renders a PDF from the bundled asset (T014) |
| PDF/UA conformance beyond automated checks | structure tests with `pdfjs-dist`; PAC/veraPDF check by the owner (OA-14); issues routed as fixes |
| Per-route i18n breaks older e2e specs (missing keys flash, Suspense) | one namespace loader with a Suspense boundary reserving height; full Playwright on 4 projects (T046); i18n check |
| Bundle trimming changes import order and drops `sideEffects` registrations | `check-bundles` markers and size budgets on a fresh synth (T024) |
| Fail-closed limiter turns a DynamoDB blip into 503s on sign-up/uploads | only the listed scopes; `Retry-After: 5`; the same DynamoDB blip would fail the main write anyway; logged event in the Logs Insights widget |
| Aggregator double counts on retries | documented tolerance (D6); distinct users at most once (never double counted); failure queue keeps poison batches |
| Stream consumers at the maximum (2) | ADR-0003 amendment states it; a third consumer needs an ADR |
| Load test in the shared account throttles prod | pre-launch only, client concurrency ≤ 4, 10 min, dev API only (script guard) |
| Benchmark fails for Nova Lite | prod stays "Not benchmarked yet" (imports blocked in prod until a model passes) and the owner decides (OA-9): improve prompts, add Nova 2 Lite run (CD-3 option) |
| Legal drafts published with placeholders | drafts live outside the manifest; T051 promotes only after OA-2; a test fails if `[[` appears in any manifest file |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Second stream consumer | FR-206 counts without Scan or per-feature writes in every handler | adding `ADD`s in 12 handlers spreads metric code, grants and failure paths across the code base |
| `UserCounters` markers | distinct-user goals (G1, G2, G5, G6) at most once, never double counted | counting events double counts users; a separate marker entity needs new registry entries |
| Histogram buckets | median and p95 without storing every duration | storing durations per import is unbounded and needs a job to compute percentiles |
| Alarm constructs behind flags | the owner's approval must be a config flip, not new work at launch time | writing the alarms only after approval delays the launch by a slice of work |

## Owner actions (end of project)

The single list of everything only the owner can do. The build prepares every artefact named here. Order is the recommended execution order at the end of the project.

| # | Action | Prepared by | Needed for |
|---|---|---|---|
| OA-1 | Renew the SSO session; run `iam/apply-iam.sh --dry-run`, then `--envs prod` (and `--with-maintainer-roles` if T033 says so); re-run Access Analyzer / `simulate-custom-policy` for 007 to 011 | T033, `iam/README.md` | first prod deploy |
| OA-2 | **Legal**: supply the publisher identity (name, legal form and capital, address, SIREN/RCS or non-professional statement, VAT, director of publication) and the support/privacy contact email (PRD open question 1; legal notice OQ-3/OQ-5); have the Terms, Privacy Policy, AI disclaimer, DISC-1 to DISC-6 wording and accessibility statement reviewed (PRD open question 2); sign off the drafts | T036 drafts in `docs/legal/drafts/`, T051 promotion | NFR-033, public launch |
| OA-3 | **Usability test** with 5 first-time users on phones (NFR-025), following the protocol; record results in the sheet (where: OQ-18) | T048 protocol | NFR-025, public launch |
| OA-4 | **Rules**: verify every value, citation and link of rules version 2026.1 against EUR-Lex (009 OQ-2, A-05) with the worksheet; then, in prod, an MFA-enabled rules editor publishes the verified version (never the dev synthetic content) | T049 worksheet, `docs/runbooks/rules.md` | NFR-028, travel and rabies results in prod |
| OA-5 | Ask AWS for a Lambda concurrency quota increase (Service Quotas, free; FU6-05); then approve reserving doc-processor concurrency (dev 5, prod 20) in a config PR | T053 `docs/runbooks/prod-launch.md` | NFR-008 peaks, prod stability |
| OA-6 | **CD-7**: buy or choose the domain, fill the domain config, request **SES production access** (request text in the runbook), confirm the DNS records, then enable email in prod; decide the SES sender address | T053 `docs/runbooks/email-go-live.md` | NFR-030, F-021 email, Cognito email volume |
| OA-7 | Confirm the prod AI limits (008 CD-3: quota 20, cap default USD 10, cap maximum USD 20, engineering guard USD 25) and that Bedrock invocation logging is off | 008 plan, T053 runbook | prod imports |
| OA-8 | **CD-6**: decide the alarms (recommended prod: AI failure rate, AI spend 80 %, SES reputation once email is on) and merge the config flip | T031 constructs | NFR-029 |
| OA-9 | **CD-3**: approve the Bedrock benchmark (recommended Nova Lite only, cap USD 0.50); if a model fails, decide (retry after changes, test Nova 2 Lite, or launch with imports disabled in prod) | T040 set, T041 run | NFR-026, prod imports |
| OA-10 | Sign the doc-processor isolation risk acceptance (ADR-0020, OQ-14) or schedule option A before launch | T010 | NFR-009 / 006 M-1 |
| OA-11 | Sign the **record of processing** and the **DPIA screening** (NFR-018); confirm the AWS DPA (including Bedrock) applies | T052 | NFR-018, NFR-017 |
| OA-12 | Optional but recommended: prod restore drill (PITR to `*-prod-restore-drill-*`, check, delete; CD-4 prod) | T053 `docs/runbooks/restore.md` | NFR-007 |
| OA-13 | **First prod deployment**: follow `docs/runbooks/prod-launch.md` (checks: no rules publication in progress, 010 fan-out event note; `ALLOW_CLOCK_OVERRIDE` absent; config values; then `workflow_dispatch` of `deploy.yml` for prod, smoke, create the staff admin account with MFA, first rules publication OA-4, benchmark record present) | T053 `docs/runbooks/prod-launch.md` | public launch |
| OA-14 | **Manual tests** (all deferred to the end): 001 password reset and PWA install; 003 camera upload on iPhone/Android, VoiceOver and TalkBack passes; 004 M1 and, after SES, M2a-g; 005 real inbox checks and the 320 px browser pass; 006 tap-to-call/email, HEIC and real PDF upload; 007 real documents and two-user cross-account; 010 trip flows on a phone; 011 share sheet on a phone, PDF check with PAC or veraPDF, screen reader pass on the summary and metrics pages | T034 audit list, T046, QA reports | NFR-022, NFR-024 |
| OA-15 | **CD-8**: approve the end-of-project dev regression run (≤ 2 sign-ups per run) | T047 | NFR-032 |
| OA-16 | Approve CD-4 (dev drill) and CD-5 (bounded dev load test) before T043 and T044 run | T043, T044 | NFR-007, NFR-008 |
| OA-17 | Product decisions with defaults in place: FU9-02 booster leads (OQ-13), FU5-09 appointment email title (OQ-17), FU7-06 originals sweep (OQ-16), 004 M3/R-18 unsubscribe page behaviour, trademark and domain check of the name "Truffe" (A-17) | spec OQs | before SES / launch |
| OA-18 | **Performance exceptions**: accept the launch performance exceptions or ask for the fix first. `/rules` LCP keeps a 4,000 ms Lighthouse exception (CI 3.6 to 3.9 s) against the 2,500 ms target the owner asked for (FU9-06); the fix is FU11-05 (prerender the heading and intro). `/app` TBT is 167 ms in CI, within the 200 ms budget but above the 150 ms margin (FU11-01) | CL-24 (second amendment), SC-011-007, `docs/quality/011-launch-readiness/web-perf.md` | NFR-001, SC-011-007 |
| OA-19 | **Document-version restore identity**: the documents KMS key policy explicitly denies the administrator SSO role, so the LA-07 S3 noncurrent-version step could not run on dev. Pick a break-glass restore role that the key allows, or accept the deny and restore through a documented process, before the prod drill (OA-12) | `docs/quality/011-launch-readiness/restore-drill.md`, `docs/runbooks/restore.md` §6 and §8 | NFR-007, LA-07 |
| OA-20 | Acknowledge the **global summary-PDF throttle**: rate 0.25/s, burst 2, shared by all callers together. Accepted for the MVP so the PDF route cannot starve the account concurrency of 10 (review S-1). About 15 PDFs per minute for the whole service; revisit after the OA-5 quota increase (FU11-03). Informational, no action required for launch | `docs/quality/011-launch-readiness/dev-verification.md` finding 1 | NFR-011 |
