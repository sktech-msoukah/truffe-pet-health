# Implementation Plan: Travel readiness, trip re-evaluation and travel deadline reminders

**Branch**: `010-travel-readiness` | **Date**: 2026-12-31 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/010-travel-readiness/spec.md` (13 FRs, 4 USs, CL-01 to CL-31, OQ-1 to OQ-17, hand-offs H-1 to H-6), architecture (§5 travel context, §8.2 AP-33 to AP-35, §11.4, §12, §13 + 009 amendment, §14, §16), global data model v1.12 (v1.13 delta in [data-model.md](./data-model.md)), ADR-0003, ADR-0006, ADR-0007 (+ 009 amendment), ADR-0016, ADR-0017, the 009 hand-offs (`docs/quality/009-rabies-rules-engine/qa-report.md` "To 010", spec-compliance I-4, code-review CR-10, orchestrator notes T015/T016/FU9-06/FU9-07), the 004 reminders and notification code, the 005 dashboard `trips` slot and antiparasitic records, the 003 `pet-purge` `trips` unit. Research notes: [research.md](./research.md). Run book for a reviewer: [quickstart.md](./quickstart.md).

## Owner constraints (binding on every task)

- AWS free tier expired: no new standing-cost resource without an owner cost decision (CD-n) with numbers and a default OFF unless clearly free
- no new CloudWatch alarm, custom metric, metric filter or EMF metric
- no Bedrock; SES stays OFF (OQ-1): trip-change emails ride the existing 004 email path, disabled by config
- region eu-west-1; one shared account (ADR-0016): never touch `*-prod-*`; never deploy prod (owner `workflow_dispatch` only); no domain
- Lambda account concurrency limit **10**: no reserved or provisioned concurrency; asynchronous paths sized so that 010 adds at most **2** concurrent executions in steady state (one stream shard poller invocation + one fan-out chain)
- dev sign-ups per acceptance run ≤ 2 (target 0 for 010, CL-28); no dev rules publication (009 dev data immutable)
- `/rules` keeps its 4 s Lighthouse budget (FU9-06, 011); the new 010 pages meet the default 2.5 s LCP: lazy routes, `travel` i18n namespace lazy (CL-24, CL-31)
- IAM: new actions go into `iam/` JSON; the orchestrator applies **dev only**; prod is owner-run at the end of the project
- never write the full EICAR string; no secrets; test emails `qa@example.com`-based

Lessons from 007 to 009 baked into the tasks: `npm run format:check` in every wave gate; full Playwright on 4 projects before the PR (dashboard, calendar, navigation, notification centre and the 005 treatment form change); acceptance helpers respect the sign-up cap and restore what they change; date fields are not personal data for scrubbing; `ExpressionAttributeNames` for every attribute name; explicit registrations with `check-bundles` markers (`sideEffects: false`); instants with offsets only (CR-10); the reference cases bundled in `api-rules` are regenerated when the engine changes.

## Owner decisions and cost gate

| ID | Decision | Default (used by this plan) | Estimate (eu-west-1 list prices, to verify) | Who / when |
|---|---|---|---|---|
| **CD-1** | **DynamoDB stream consumer** for FR-164 / FR-204: one Lambda event source mapping on the existing main table stream (`NEW_AND_OLD_IMAGES`, created in 000) with 4 event filters, batch 50, window 5 s, parallelization factor 1, on-failure SQS queue `trip-reevaluation-failed` (no consumer) | **ON** in dev and prod (`travel.reevaluator.enabled = true`): FR-164 "re-evaluate … whenever the pet's data or the rules version changes" and the trip half of FR-204 need it. Clearly near-free: stream `GetRecords` calls made by Lambda triggers are not billed; filtered-out records are not invoked; an SQS queue with no consumer and no messages costs nothing. If OFF: no mapping is synthesised and trips refresh **on view only** (FR-164 and FR-204 trip half degraded, recorded as a deviation) | Invocations only for matching records. dev ≈ 200-1,000/month; prod month 1 ≈ 2,000-5,000, month 12 ≈ 30,000-60,000 (pet, identification, passport, vaccination and antiparasitic writes, batched 5 s) × ≈ 150 ms × 512 MB ≈ 2,300-4,600 GB-s. Lambda ≈ USD 0.20/M requests + USD 0.0000133/GB-s (arm64) ≈ **USD 0.01-0.07/month prod month 12**, **< USD 0.001 dev**. Publication fan-out: a few runs per publication (≈ 5 publications/year). SQS queue: USD 0 idle | **owner approved ON, 2026-12-31** |
| **CD-2** | **SQS fan-out queue** `trip-reevaluation` with a Lambda consumer (the architecture's original design, ADR-0003) | **OFF.** Replaced by an asynchronous self-invoked chain of `trip-reevaluator` (CL-18; ADR-0003 amendment T008): same result, no long-polling. Config `travel.fanout.mode = 'self-invoke'` (`'sqs'` is not built in 010) | An SQS event source mapping long-polls all month: ≈ 0.5-0.7 M `ReceiveMessage` per queue and env (004 measurement), dev + prod ≈ 1.0-1.4 M against the 1 M free requests already used by the `av-scan` pollers → ≈ **USD 0.40-0.60/month for the account** | owner, before go-live (011) |
| **CD-3** | **Alarms** on `trip-reevaluator` (`Errors` ≥ 1 over 15 min) and the failure queue depth (> 0), with SNS email (NFR-029 style) | **OFF.** Free substitute: a Logs Insights widget on the existing operator dashboard (`TripReevaluated`, `TripFanoutProgress`, `TripReevaluationFailed`, `TravelCheckFailed`) and the failure queue visible in the console | 2 standard alarms ≈ **USD 0.20/month per env** (no custom metric) | owner, before go-live (011) |
| **CD-4** | **Daily refresh schedule** of upcoming trips (time-driven changes: a window passing, a validity starting), notifying changes (OQ-9) | **OFF** (FR-164 does not require it; the result refreshes on view and the reminders read `latest`). Config flag `travel.dailyRefresh.enabled = false`; the handler path exists only as the fan-out code reused with `trigger: 'daily'` | 1 Scheduler schedule, 30 runs/month ≈ **< USD 0.001/month per env** + DynamoDB reads of upcoming trips | owner, before go-live (011) |

No other new cost: `api-travel` (new HTTP Lambda, no reserved concurrency, 30-day log group), `trip-reevaluator` (new worker, 30-day log group), 9 new HTTP API routes, a few items per trip, a 1-item read per trip reminder send. See "Cost impact". SES (OQ-1) and the domain stay owner gates outside this slice.

## Summary

Slice 010 turns the 009 travel rule kinds into the travel-readiness product (F-031), travel deadline reminders (F-033) and the dashboard trips (F-010 FR-046):

- **Engine 1.1.0** (`packages/rules-engine`, pure): `buildChecklist` (the FR-160 items: species, identification, rabies at entry, rabies at return, passport, echinococcus, young animal, number of pets), the FR-161 deadlines `vaccinate_by` and `passport_before`, RULE-TRV-2 "cannot determine" on missing rabies data (US-052 "Missing data", OQ-3), new reference cases (US-052/053 literal values, trip "version by date", DST 08:00). `ENGINE_MAJOR` stays 1 (no content shape change).
- **`api-travel`** (new HTTP Lambda): coverage, quick check (`POST /v1/travel-checks`, nothing stored), travel plans CRUD with results history (last 10, version recorded), re-evaluation on view, deadline reminders, default trip reminder, rate limits.
- **`trip-reevaluator`** (new worker, CD-1): main table stream consumer (pet data changes → the pet's upcoming trips; `RulesCatalog` publication → fan-out over all upcoming trips by an asynchronous self-invoked chain, CD-2 OFF), trip-change notifications in-app (+ the 004 email entry, OQ-1).
- **004 changes**: reminder kinds `trip` and `trip_deadline`, the sender reads the trip readiness for trip reminders and renders the `trip_change` email entry; the calendar gains a trips layer; the dashboard fills `trips`.
- **005 change**: antiparasitic echinococcus records store their `timeZone` (OQ-2).
- **003 change**: the `pet-purge` `trips` unit (registered by 010).
- **Web**: lazy trip pages (wizard, quick check, checklist, list, detail, reminders dialog), dashboard trips card, calendar trip item, notification rendering, the treatment time-zone field.
- **Data**: no new table, index, stream setting, TTL setting or capacity change. Entities `TravelPlan`, `CheckResult`, `PetTripLink` (keys designed in v1.0, first writer 010).

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js 22 (Lambda arm64), React 18 + Vite (web)
**Primary Dependencies**: existing only: AWS SDK v3 (`lib-dynamodb`, `client-lambda` for the self-invoke, already used by 007 `import-worker`), Powertools, middy, Zod, Luxon, TanStack Query, react-hook-form, i18next, Node `crypto` (SHA-256). **No new external dependency, no new workspace, no `npm install`.**
**Storage**: DynamoDB `main` (user partition `TRIP#…`, pet partition `TRIPREF#…`, GSI2 `TRIPMONTH#…`, the existing stream), no audit write (owner actions, not staff)
**Testing**: Vitest (engine cases and unit tests, service and handler tests with the in-memory table and aws-sdk-client-mock, injected clocks, stream event fixtures), Playwright (mocked network, 4 projects), API acceptance on dev, CDK assertions, IAM policy tests, contract tests, Lighthouse CI
**Target Platform**: AWS eu-west-1, browsers of NFR-024
**Performance Goals**: NFR-004 travel check ≤ 1 s p95 (target ≤ 400 ms warm, CL-30); NFR-001 on the other routes
**Constraints**: owner constraints above; dev DynamoDB fixed provisioned capacity (free tier 25/25); item size 400 KB (`CheckResult` ≤ ≈ 40 KB with 10 pets)
**Scale/Scope**: month 12: 2,000 MAU, ≈ 8,000 pets, ≈ 1,000-2,000 upcoming trips (≈ 5,000 at 10x), ≈ 10,000-20,000 trip views/month, ≈ 5 publications/year

## AWS Architecture Impact

### Routes

| Method | Path | Lambda | Auth | FR | Notes |
|---|---|---|---|---|---|
| GET | `/v1/travel/coverage` | `api-travel` (new) | JWT + session guard | FR-159, FR-158 | CL-03; `?date=`; `private, max-age=300` |
| POST | `/v1/travel-checks` | `api-travel` | JWT + session guard, pets owned | FR-165, FR-160 to FR-163, FR-166, FR-167 | CL-04 to CL-14; nothing stored; rate `travel-check-sub` |
| GET | `/v1/travel-plans` | `api-travel` | owner | FR-164 | CL-19; `scope=upcoming\|past`, cursor |
| POST | `/v1/travel-plans` | `api-travel` | owner | FR-158, FR-164, FR-172 | CL-19, CL-20; `Idempotency-Key` |
| GET | `/v1/travel-plans/{tripId}` | `api-travel` | owner | FR-164, FR-160 to FR-163, FR-171 | CL-15, CL-21; re-evaluated on view |
| PUT | `/v1/travel-plans/{tripId}` | `api-travel` | owner | FR-158, FR-164, FR-172 | CL-19, CL-20; `If-Match` |
| DELETE | `/v1/travel-plans/{tripId}` | `api-travel` | owner | FR-164 | CL-19; `If-Match` |
| GET | `/v1/travel-plans/{tripId}/results` | `api-travel` | owner | FR-164, FR-169 | CL-12; last 10 |
| POST | `/v1/travel-plans/{tripId}/deadline-reminders` | `api-travel` | owner | FR-171 | CL-21; `Idempotency-Key` |

Changed (no new path): `GET /v1/dashboard` (`trips`, `tripsTotal`, CL-23), `GET /v1/calendar` (`trips` layer, CL-22), `GET /v1/notifications` (type `trip_result_changed`; reminder notifications of trip series carry `readiness`), 005 antiparasitic create/update/view (`timeZone`, CL-07), 004 series views (`kind` `trip` / `trip_deadline`, `sourceTripId` exposed).

### Lambda functions

| Function | New / changed | Memory / timeout | Grants (each asserted by a CDK test; T006 pre-check, T032 reconciliation) |
|---|---|---|---|
| `api-travel` | **new** (`AppFunction`) | 512 MB / 10 s | DynamoDB `main`: `GetItem`, `BatchGetItem`, `Query` (base, LSI1, LSI2), `PutItem`, `UpdateItem`, `DeleteItem`, `TransactWriteItems`, `ConditionCheckItem` with `ForAllValues:StringLike dynamodb:LeadingKeys` = `USER#*`, `PET#*`, `RULES#*`, `RATE#*` (the 004 `createSeries` writes `PET#` series/occurrences and `USER#` entries; `RULES#*` read only in code); no `Scan`, no GSI1/GSI2 access, no audit, S3, KMS, Cognito, Bedrock, SES. SSM `GetParameter` on the rate-limit key (`initRateLimitDeps()`) and the cursor HMAC key |
| `trip-reevaluator` | **new** (`AppFunction`), stream event source (CD-1) + async self-invoke | 512 MB / 300 s (fan-out budget 240 s) | stream read on the main table stream (`DescribeStream`, `GetRecords`, `GetShardIterator`, `ListStreams`, CDK grant); DynamoDB `main`: `GetItem`, `BatchGetItem`, `Query` (base, LSI2, **GSI2** for `TRIPMONTH#`), `PutItem`, `UpdateItem`, `DeleteItem`, `TransactWriteItems` (LeadingKeys `USER#*`, `PET#*`, `RULES#*`; GSI2 queries are on the index ARN); `lambda:InvokeFunction` on **its own ARN only** (built from the function name, no CDK cycle, the 007 `import-worker` pattern); `sqs:SendMessage` on `trip-reevaluation-failed` (async and stream on-failure destination). No Cognito, S3, KMS, Bedrock, SES, audit |
| `api-reminders` | changed | unchanged | dashboard and calendar read `USER#<sub>` LSI1 `TRIP#` (expected covered by its current statement; T006 confirms) |
| `notification-sweep` | changed (sender) | unchanged | `GetItem` on `USER#<sub>/TRIP#<id>` for the readiness (expected covered; T006 confirms) |
| `pet-purge-worker` | changed (`trips` unit) | unchanged | `Query PET#<id>` `TRIPREF#`, `UpdateItem`/`DeleteItem`/`TransactWriteItems` on `USER#<sub>/TRIP#…` and results, reminder cancellation in `PET#` (T006 checks LeadingKeys on its role) |
| `api-records` | changed (antiparasitic `timeZone`) | unchanged | none |

No reserved or provisioned concurrency. Stream mapping: `parallelizationFactor: 1`, so its concurrency equals the number of open stream shards (1-2 for this table size; data-model §5 risk note); the fan-out chain is sequential (one execution at a time per publication). Bundles: `api-travel` includes the engine and the 004 reminders module (expected ≈ 1.2 MB, FU9-07 context); `trip-reevaluator` the engine and the notification writer (≈ 1 MB). `check-bundles` markers in T031.

### DynamoDB

No new table, index, stream, TTL setting or capacity change. Items: `TravelPlan` (≈ 1-2 KB) and `CheckResult` (≈ 3-40 KB) in the owner's partition, `PetTripLink` (≈ 0.2 KB) per pet, `UserCounters.tripCount`. GSI2 `TRIPMONTH#` writes are KEYS_ONLY (dev GSI2 3 WCU, a trip write ≤ 1 WCU there). Dev capacity unchanged (data-model §6).

### Streams and async

- One event source mapping on the main table stream (CD-1): filters of data-model §5 (4 of the 5 allowed), `startingPosition: LATEST`, `batchSize: 50`, `maxBatchingWindow: 5 s`, `bisectBatchOnFunctionError: true`, `reportBatchItemFailures: true`, `retryAttempts: 5`, `maxRecordAge: 24 h`, `parallelizationFactor: 1`, `onFailure: SqsOnFailureDestination(trip-reevaluation-failed)`.
- Asynchronous self-invocation for the publication fan-out: `retryAttempts: 2`, `maxEventAge: 6 h`, `onFailure: SqsDestination(trip-reevaluation-failed)` (`EventInvokeConfig`).
- SQS `trip-reevaluation-failed`: SSE-SQS, 14 days, `enforceSSL`, no consumer, no alarm (CD-3 OFF).

### S3, Scheduler, Step Functions

No change. CD-4 OFF: no schedule. `pet-purge` state machine unchanged (its `trips` unit becomes real code in the worker).

### CloudWatch

- No new alarm, custom metric, metric filter or EMF metric (CD-3 OFF).
- Log groups of `api-travel` and `trip-reevaluator` with the 30-day retention (ADR-0011).
- One Logs Insights query widget (`TripReevaluated`, `TripFanoutProgress`, `TripReevaluationFailed`, `TravelCheckFailed`, `DashboardTripsFailed`) added to the existing operator dashboard (no new dashboard).

### IAM impact (input for aws-iam-security-engineer, T006 and T032)

- **New role `api-travel`** with the env permissions boundary (table above). It is the first function that calls `createSeries` from another context (007 did it from `api-imports`: same grants pattern).
- **New role `trip-reevaluator`** with the boundary: stream read (boundary statement 1 already allows `DescribeStream`, `GetRecords`, `GetShardIterator`, `ListStreams`), GSI2 query, self-invoke (`lambda:InvokeFunction` is in the boundary for `truffe-pet-health-<env>-*` functions), `sqs:SendMessage` (in the boundary for `truffe-pet-health-<env>-*` queues).
- **Changed roles** `api-reminders`, `notification-sweep`, `pet-purge-worker`: T006 confirms whether their current statements already reach `USER#*/TRIP#*` and LSI1; any missing action is added by T030 with a CDK test.
- **CFN execution policies**: `lambda:CreateEventSourceMapping` and the SQS queue actions are already allowed (dev and prod policy part 1 and 2); `lambda:PutFunctionEventInvokeConfig` must be checked (T006).
- **Deploy and maintainer policies**: no change expected. Optional (T006 decides): operator `sqs:ReceiveMessage`/`PurgeQueue` on `*-dev-trip-reevaluation-failed` for inspection; prod not included.
- Owner action: `iam/apply-iam.sh` **only if** T032 says a JSON file changed; the orchestrator applies dev; prod is owner-run at the end of the project.

### CI/CD impact

- `ci.yml`: no new job. Engine cases run in `npm test`. `check-bundles`: `-api-travel` → `travel.routes-registered`, `-trip-reevaluator` → `travel.reevaluator-registered` and `rules-engine.evaluate-travel`, `-pet-purge-worker` → `travel.purge-unit-registered` (T031).
- `lighthouserc.json`: + `http://127.0.0.1:4173/app/trips` and `http://127.0.0.1:4173/app/trips/new` (default 2,500 ms matrix entry; not the `/rules` exception).
- `deploy.yml`: unchanged. Smoke (`tests/smoke/travel.smoke.test.ts`): `GET /v1/travel/coverage`, `POST /v1/travel-checks`, `GET /v1/travel-plans` → 401 without a token (≤ 2 min).
- Guards: `tests/guards/no-bedrock-in-tests.test.ts` stays green; a new guard asserts no 010 module imports an SES or Bedrock client.

### Stack deviations

None. One architecture refinement (not a stack deviation), recorded as an **ADR-0003 amendment** by T008: the publication fan-out uses an asynchronous self-invoked Lambda chain instead of the `trip-reevaluation` SQS queue (CD-2), for cost (no long-polling) and the concurrency limit. One **ADR-0007 amendment**: engine 1.1.0 (checklist mapping, deadline kinds, RULE-TRV-2 `cannot_determine` on missing rabies data).

## Cost impact

| Item | dev idle | dev with acceptance runs | prod month 1 | prod month 12 |
|---|---|---|---|---|
| `api-travel` Lambda (≈ 10,000-20,000 requests/month at month 12, 512 MB, ≈ 60-150 ms) | 0 | ≈ 0 | ≈ 0.001 | ≈ 0.02 |
| `trip-reevaluator` (CD-1, stream-filtered invocations, fan-out runs) | < 0.001 | < 0.001 | ≈ 0.002 | ≈ 0.01-0.07 |
| DynamoDB (trip reads and writes; facts reads ≈ 4-8 RCU per pet evaluation, on-demand in prod) | 0 (provisioned free) | 0 | ≈ 0.005 | ≈ 0.05-0.10 |
| API Gateway (9 routes, ≈ 20,000 requests/month at month 12) | 0 | ≈ 0 | ≈ 0.002 | ≈ 0.02 |
| CloudWatch Logs (2 new log groups, < 100 MB/month) | 0 | ≈ 0 | ≈ 0.01 | ≈ 0.03 |
| SQS `trip-reevaluation-failed` (no consumer) | 0 | 0 | 0 | 0 |
| Sweep readiness read (1 `GetItem` per trip reminder send) | 0 | 0 | ≈ 0 | ≈ 0.001 |
| **010 total, defaults** | **< 0.001** | **≈ 0.00** | **≈ 0.02** | **≈ 0.13-0.24** |
| CD-2 SQS fan-out (if approved) | +0.20-0.30 | | +0.20-0.30 | +0.20-0.30 |
| CD-3 alarms (if approved) | +0.20 | | +0.20 | +0.20 |
| CD-4 daily refresh (if approved) | < 0.001 | | < 0.001 | ≈ 0.01 |

NFR-031 holds: prod month 12 stays within the architecture §14 envelope (+ ≈ USD 0.25 at most), dev unchanged. No Bedrock, no SES spend.

## Design decisions

- **D1 — Engine owns the checklist** (CL-05). The FR-160 item list, the overall and the FR-161 deadline kinds are pure functions in `packages/rules-engine/src/travel/checklist.ts`, so the reference cases prove the exact user-facing result, the API is a thin mapping (rule metadata, language, version), and the web never re-derives a status. `ENGINE_VERSION` 1.1.0; `ENGINE_MAJOR` stays 1 (the version document shape is unchanged, 009 `supportsContent` unaffected). `services/api/src/rules/reference-cases.generated.ts` (the cases bundled in `api-rules` for draft runs) is regenerated in the same task.
- **D2 — One version per trip, chosen by the entry date** (CL-09). Every item of every pet uses the version of the entry date (destination zone), including "rabies at return"; the selection and the version are stored with the result (FR-169).
- **D3 — Stored results only on change** (CL-12). `resultHash` over the canonical result (minus time and trigger) decides whether to store a `CheckResult` and whether the overall changed; it also makes every re-evaluation path idempotent (view, stream, fan-out, retries, duplicates). Last 10 kept in the same transaction.
- **D4 — Notification inside the result transaction** (CL-16). `[Update TRIP latest (condition version), Put RES, Delete oldest RES?, Put NOTIF, Update COUNTERS, Put NE email?]` ≤ 6 items; the notification id comes from the result hash, so a change notifies once per user whatever the number of paths that saw it.
- **D5 — Stream consumer with filters, not a fan-out of every write** (CL-17, CD-1). The 4 filters keep invocations to pet data and catalogue changes; the handler ignores `Pet` MODIFY records that change no evaluated field (old versus new image) and groups by pet. Concurrency = shard count (no `maxConcurrency` on stream mappings): with `parallelizationFactor 1` and a 5 s window this is ≈ 1 execution in steady state.
- **D6 — Publication fan-out by asynchronous self-invocation** (CL-18, CD-2 OFF). The stream handler only detects "published grew" and starts the chain; each run handles ≤ 100 trips or 240 s, then re-invokes itself with the cursor (months × `LastEvaluatedKey`). Sequential, so concurrency 1; idempotent by D3; failures go to the failure queue (no consumer, inspected by an operator). It waits until its catalogue read shows the new version (10 s cache, 009 CL-14).
- **D7 — Facts loader shared by the API and the re-evaluator** (CL-08). `services/api/src/travel/facts.ts` reuses 009 `rabies-facts.ts` (`queryRabiesVaccinations`, `identificationFact`, `birthDateFact`) and the 003 passport helper; all reads strongly consistent; ≤ 10 pets with a concurrency of 5.
- **D8 — Instants with offsets only** (CL-07, CR-10). One pattern in `packages/shared/src/time/instant.ts` used by the engine's `parseInstant`, by Zod (`OffsetInstantSchema`) and by the treatment instant builder; tests under two `TZ` values.
- **D9 — Treatment time zone on the record** (CL-07, OQ-2). An additive optional `timeZone` on 005 antiparasitic records (server default = profile zone at save) makes the Gherkin "12:00 Irish time" representable and stops a later profile zone change from moving a past treatment.
- **D10 — Trip reminders are 004 series** (CL-20, CL-21). `createSeries` with `kind` `trip` / `trip_deadline`, `sourceTripId`, deterministic Idempotency-Keys (`trip#<tripId>#default#<entryDate>`, `trip#<tripId>#<proposalId>`), so retries and "create all" never duplicate and the trip can find its series without a new index (`idFromKey`). The user edits or deletes them with the 004 routes; the trip only moves or cancels **unchanged pending** default series.
- **D11 — Readiness at send time** (CL-20). The 004 sender reads `TRIP.latest.overall` for entries of `kind: 'trip'` series (one `GetItem`) instead of storing a status in the series; `latest` is kept current by D3 to D6.
- **D12 — Dashboard and calendar read `latest`** (CL-22, CL-23). No evaluation on those reads (NFR-002, cost); the trip view is where a fresh evaluation happens (CL-15).
- **D13 — Lazy i18n** (CL-24, FU9-06). The `travel` namespace and the travel `rules:check.*` keys live in `packages/shared/src/i18n/{fr,en}/travel.json` and `rules-travel.json`, imported only by the travel route chunks and registered with `i18n.addResourceBundle(lng, ns, res, true, false)`; `i18n:check` includes them. The main bundle gains only the small eager additions (≤ 5 KB gzip, SC-010-009).
- **D14 — Not covered is not a result** (FR-159). Origin or destination outside the pack, or a species outside RULE-TRV-1: `overall: not_covered`, no checklist, no deadlines, no reminders; a saved trip can still exist (the user may plan it) and is shown "not covered by Truffe" with the official link.
- **D15 — No audit entries**: trips are owner data, not staff actions (NFR-014 lists staff and security events); writes are logged with ids only (CL-29).

## Reference cases added (T011, test-first; the 20 travel cases of 009 stay unchanged)

| Case id | Scenario | Expected (summary) |
|---|---|---|
| `us052-spain-ready-legacy-passport` | US-052 "Ready for Spain" with the literal Background (legacy passport issued 2019-05-10, today 2026-11-28, entry 2026-12-20 10:00, return 2027-01-05) | overall `pass`; identification, rabies entry, rabies return, passport `pass`; no echinococcus item |
| `us052-rabies-expires-during-stay-2027-02-20` | entry 2027-02-20, return 2027-03-10 | `rabies_return` pass with warning, `validUntil 2027-02-28`; overall `pass` (OQ-4) |
| `us052-missing-rabies-cannot-determine` | Max, adult, no rabies record | `rabies_entry` `cannot_determine`, actions `add_vaccination`, `import_passport`; overall `cannot_determine` (OQ-3) |
| `us053-vaccinate-by-2026-12-25` | Max, no vaccination, entry 2027-01-15 | deadline `vaccinate_by` `2026-12-25` |
| `us053-passport-before-2028-01-01` | legacy passport, entry 2028-02-01 | passport `fail`, deadline `passport_before` `2028-01-01` |
| `ver-trip-2027-07-10-uses-2027.1` | catalogue `two-versions` (2026.1 @ 2026-04-22, 2027.1 @ 2027-06-01), entry 2027-07-10 | rules version `2027.1`, selection `effective` |
| `ver-trip-2027-01-10-uses-2026.1` | same catalogue, entry 2027-01-10 | rules version `2026.1` |
| `ech-dst-dublin-2027-03-29-0800` | US-052 "DST" literal: entry 2027-03-29 08:00 Europe/Dublin | window start `2027-03-24T07:00:00Z` (07:00 local GMT), end `2027-03-28T07:00:00Z` (08:00 local IST): real elapsed hours across the 2027-03-28 01:00 UTC change, so the local start and end times differ by one hour |
| `nb-6-animals-checklist-count-item` | 6 pets | trip item `count` `action_needed`; overall `action_needed` (OQ-5) |
| `ech-no-treatment-after-window-action-needed` | today after the window end, no treatment | `action_needed` (OQ-6) |

The window instants of `ech-dst-dublin-2027-03-29-0800` are computed by the test-writer from real elapsed hours (entry 2027-03-29 08:00 IST = 07:00 UTC; start = entry − 120 h = 2027-03-24 07:00 UTC; end = entry − 24 h = 2027-03-28 07:00 UTC; the expected values in the table above are indicative and **must be recomputed** by T011 before the engine change). Total travel cases ≥ 30; engine total ≥ 79.

## Constitution Check

| Gate | Status | Evidence |
|---|---|---|
| I. Context first | PASS | spec "Input"; tasks require reading CL-01 to CL-31 and the 009 hand-offs |
| II. Single source of truth | PASS | schemas in `packages/shared` (`api/travel.ts`, `travel/limits.ts`, `time/instant.ts`), checklist in the engine (D1), contract mirrored by Zod (T036) |
| III. Library first | PASS | Luxon, Zod, Node crypto, the 004/009 modules; no new dependency |
| IV. DRY | PASS | one facts loader for API and worker (D7); 004 `createSeries` and `writeNotification` reused; 009 catalogue and staleness reused |
| V. Strict types | PASS | strict TS; exhaustive `switch` on item kinds and statuses |
| VI. Atomic tasks | PASS | tasks.md, one task per agent call |
| VII. Quality gates | PASS | wave gate (lint, typecheck, format, tests, synth, i18n check) |
| VIII. Progressive specification | PASS | spec → plan → data model → contract → tasks |
| IX. Traceability | PASS | tasks.md traceability table; checklist; reference cases named after the Gherkin; hand-offs H-1 to H-6 traced |
| X. AWS serverless by default | PASS | Lambda, HTTP API, DynamoDB stream, async invoke; no new service family |
| XI. OIDC and IAM as code | PASS | T006 / T032; boundary on both new roles |
| XII-XIII. Errors and observability | PASS | `ApiError` contract; structured logs with ids; free Logs Insights widget; no alarm (CD-3) |
| XIV. Accessibility | PASS | CL-31; T035, T037 |
| Security: ownership, 404, no staff access | PASS | CL-27; cross-account registry (T036) |
| Cost: no standing cost without an owner decision | PASS | CD-1 near-free with numbers (ON), CD-2 to CD-4 OFF; SC-010-006 synth assertion |
| Legal content not invented | PASS | values, citations and links only from the published version (009); no hard-coded rule value in 010 code (a test greps for literals 24, 120, `2028-01-01`, `FI`/`IE`/`MT` in `services/api/src/travel`) |

## Project Structure

Legend: `+` new, `~` changed.

```text
packages/rules-engine/
  src/travel/
    + checklist.ts            # buildChecklist (FR-160 items, overall), deadlines vaccinate_by / passport_before (D1)
    ~ evaluate.ts             # RULE-TRV-2 rabies unknown → cannot_determine (OQ-3); rabies actions passed through
    ~ types.ts                # TravelDeadline kinds + date; ChecklistItem, Checklist
    ~ index.ts
  ~ src/version.ts            # ENGINE_VERSION 1.1.0
  ~ src/dates.ts              # parseInstant imports INSTANT_WITH_OFFSET_PATTERN (CR-10)
  ~ src/cases/schema.ts       # expected deadlines kinds, expected checklist (optional)
  ~ src/cases/runner.ts       # projects the checklist when a case expects it
  + fixtures/reference-cases/{us052-*,us053-*,ver-trip-*,ech-dst-dublin-2027-03-29-0800,nb-6-animals-checklist-count-item,ech-no-treatment-after-window-action-needed}.json
packages/shared/src/
  time/+ instant.ts           # INSTANT_WITH_OFFSET_PATTERN, OffsetInstantSchema
  travel/+ limits.ts          # pets per trip, trips per account, stay, horizon, rate scopes, fan-out chunk
  api/
    + travel.ts               # mirror of contracts/openapi.yaml
    ~ dashboard.ts            # DashboardTripSchema, trips, tripsTotal
    ~ reminders.ts            # CalendarTripSchema, trips layer; series kinds trip / trip_deadline; sourceTripId in views
    ~ notifications.ts        # type trip_result_changed
    ~ records.ts              # antiparasitic timeZone (optional)
    ~ errors.ts               # new reasons and issue codes
  model/~ keys.ts             # ID scope 'trip', counters tripCount, TRIP_HORIZON_MONTHS (exists)
  i18n/
    + fr/travel.json, en/travel.json, fr/rules-travel.json, en/rules-travel.json   # lazy (D13)
    ~ fr|en/{dashboard,calendar,notifications,errors,records}.json
    ~ check.ts                # includes the lazy files
services/api/src/
  travel/
    + facts.ts, evaluate.ts, view.ts, hash.ts, repository.ts, write.ts, reminders.ts, rate-limits.ts
    + handler.ts              # api-travel router, registerTravelRoutes()
    + routes/{coverage,quick-check,list,create,get,update,delete,results,deadline-reminders}.ts
    + reevaluator.ts          # trip-reevaluator handler: stream + fan-out, registerReevaluator()
    + fanout.ts, notify.ts
    + purge-unit.ts           # pet-purge 'trips' unit, registerTripsPurgeUnit()
  reminders/~ dashboard.ts, calendar.ts, series.ts (kinds)
  notifications/~ sender.ts, templates.ts (trip readiness, trip_change)
  records/~ create.ts, update.ts, fields.ts, view.ts (antiparasitic timeZone)
  pets/~ pet-purge-worker.ts (imports the trips unit registration)
apps/web/src/
  travel/
    + api.ts, i18n.ts (lazy bundle registration), routes.ts
    + TripWizard.tsx, QuickCheckPage.tsx, TripChecklist.tsx, ChecklistItem.tsx, DeadlineText.tsx,
      NationalNotes.tsx, TripsListPage.tsx, TripDetailPage.tsx, TripHistory.tsx, CreateRemindersDialog.tsx,
      TripRemindersSection.tsx, NotCovered.tsx
  dashboard/components/+ TripsCard.tsx, ~ DashboardPage.tsx
  calendar/~ CalendarPage.tsx, components/* (trip item), panels.tsx
  notifications/~ (trip_result_changed, readiness)
  records/forms/~ AntiparasiticFields.tsx (time zone)
  app/~ routes.tsx, Layout.tsx (navigation "Trips")
  components/ui/+ Stepper.tsx, ZoneLabel.tsx (if absent)
infra/
  config/~ shared.ts, dev.ts, prod.ts, schema.ts, types.ts   # travel.*
  lib/constructs/+ travel.ts            # api-travel, routes, trip-reevaluator, stream mapping, queue, invoke config
  lib/stacks/~ api-stack.ts, workflows-stack.ts, observability-stack.ts
  test/+ travel.test.ts, ~ invariants.test.ts, ~ config.test.ts, ~ api-stack.test.ts
infra/scripts/~ check-bundles.mjs
lighthouserc.json ~ (+ /app/trips, /app/trips/new)
tests/
  + acceptance/travel/{helpers,us-052,us-053,us-054,us-056,us-018-trips}.acceptance.test.ts
  ~ acceptance/cross-account/registry.ts
  + contract/openapi-010.test.ts
  + e2e/{travel-wizard,travel-checklist,trips,trip-reminders}.spec.ts
  ~ e2e/fixtures/*            # default handlers (coverage, empty trips, dashboard/calendar trips empty)
  + smoke/travel.smoke.test.ts
  + guards/no-ses-bedrock-in-travel.test.ts
docs/
  runbooks/+ travel.md
  adr/~ 0003-async-job-orchestration.md, ~ 0007-versioned-data-driven-rules-engine.md (amendments)
```

## Configuration (deploy config, `infra/config/*.ts`)

| Key | dev | prod | Notes |
|---|---|---|---|
| `travel.reevaluator.enabled` | `true` | `true` | CD-1 (owner may set `false`: no mapping synthesised) |
| `travel.reevaluator.batchSize` / `batchWindowSeconds` | 50 / 5 | 50 / 5 | validator 1-100 / 0-60 |
| `travel.fanout.mode` | `self-invoke` | `self-invoke` | CD-2; `sqs` refused by the schema in 010 |
| `travel.fanout.chunkTrips` / `budgetSeconds` | 100 / 240 | 100 / 240 | validator 10-500 / 30-270 |
| `travel.alarms.enabled` | `false` | `false` | CD-3 (no alarm synthesised; the schema refuses `true` until approved) |
| `travel.dailyRefresh.enabled` | `false` | `false` | CD-4 |
| `rules.packId` | `eu-internal` | `eu-internal` | env `RULES_PACK_ID` on `api-travel`, `trip-reevaluator` (009 key) |

## Changes to earlier slices

- 003: `pet-purge` `trips` unit (code registered by 010; state machine unchanged).
- 004: series kinds `trip`, `trip_deadline` (open `kind` string; views expose `sourceTripId`); sender: readiness for trip reminders, `trip_change` email entry kind and template; calendar `trips` layer; notification centre renders `trip_result_changed`.
- 005: dashboard `trips` filled (the reserved optional array becomes `DashboardTrip[]`, additive), antiparasitic `timeZone` (optional, additive; the 005 payloads still parse).
- 009: engine 1.1.0 (D1), `parseInstant` pattern moved to shared (D8), `reference-cases.generated.ts` regenerated; no change to `api-rules` routes or data.
- 002: none (registry entries already declared; tests extended).

## Risks

| Risk | Mitigation |
|---|---|
| Stream shard count grows (prod) and the mapping's concurrency eats into the 10-execution account limit | `parallelizationFactor 1`, 5 s window, short invocations; T044 records the shard count on dev; the runbook lists `aws dynamodbstreams describe-stream` and the throttling check; CD-3 alarm available if approved |
| `Pet` META MODIFY noise (weights, photos) invokes the consumer often | handler compares old/new evaluated fields and returns early (no reads); invocations are pay-per-use (≈ USD 0.01/month) |
| Engine 1.1.0 changes a 009 interpretation (TRV-2 missing data) | product scenario US-052 wins (OQ-3); only `kind: travel` cases are affected; reviewers check every 009 case still green; `api-rules` bundled cases regenerated |
| Literal Gherkin dates are in the past on dev | every literal value is a reference case through the 010 service (SC-010-001); dev uses relative dates and asserts equality with a local engine run (CL-28) |
| Fan-out duplicated (stream retry) or interrupted | idempotent per trip (result hash); continuation cursor; failure queue; at most one change notification per hash |
| Reminder anchoring when pets change | D10 rules: only unchanged pending default series are moved or cancelled; re-anchor on save; depth tests |
| Lighthouse budget on the new pages | lazy routes and lazy `travel` namespace (D13); Lighthouse URLs added; SC-010-009 |
| Shared dashboard, calendar, navigation, notification and record form changes break older e2e specs | full Playwright on 4 projects before the PR (T037, SC-010-008) |
| 005 record schema change (`timeZone`) breaks 005/007 imports or payloads | optional field, server default; 005 and 007 tests stay green; the 007 import path writes no `timeZone` (read in the profile zone) |
| Bundle sizes above 1 MB (FU9-07) | measured in T047 as-built; no effect on NFR-001 at 009; trimming is 011 |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Stream consumer (CD-1) | FR-164 "whenever the pet's data … changes" and the trip half of FR-204 | re-evaluating only on view misses the notification FR-164 requires |
| Self-invoked fan-out chain | one publication must reach every upcoming trip without SQS polling cost or extra concurrency | SQS consumer (CD-2) bills polling; one long invocation can exceed 15 min at 10x scale |
| Result hash | idempotency across 3 evaluation paths and retries, "store only on change", "notify once" | comparing objects field by field in every path duplicates logic and misses retries |
| `timeZone` on treatment records | FR-167 needs a real instant for the treatment | interpreting in the destination zone is wrong for treatments given at home; the profile zone moves when the user changes it |

## Open questions

See spec.md "Open questions" OQ-1 to OQ-17; all have defaults, the owner checks them at the end of the project. Cost decisions CD-1 (default ON, near-free with numbers), CD-2, CD-3 and CD-4 (default OFF) above.
