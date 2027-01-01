# 0003. Async job orchestration: Step Functions for multi-step workflows, SQS + Lambda for single-step jobs

- **Status**: Accepted (Step Functions, SQS and EventBridge are listed async services of the default stack: not a deviation)
- **Date**: 2026-11-28
- **Requirements**: FR-021, FR-024, FR-126, FR-133, FR-177, NFR-003, NFR-006, NFR-008, NFR-029, NFR-034

## Context

Truffe has several background jobs:
- AI import: wait for the malware scan, validate, split up to 30 pages, extract each page with retries, aggregate, notify. It is the critical one (NFR-003: ≤ 2 min p95 for 10 pages, ≤ 5 min for 30).
- GDPR export (up to 500 MB of originals).
- Health summary PDF.
- Account purge: many partitions and S3 prefixes, which must complete reliably within 30 days.
- Reminder email sending.
- Travel plan re-evaluation fan-out.

Each Lambda must stay well under the 15-minute limit.

## Options considered

| Option | Fit | Cost at month 12 |
|---|---|---|
| SQS chains + DynamoDB counters for fan-in, for everything | possible, but custom retry, fan-in, partial-failure and timeout logic: lots of code to get right | ≈ $0 |
| **Step Functions Standard for multi-step (import, purge), SQS + Lambda for single-step** | declarative retry/backoff/catch (FR-133), Map fan-out with MaxConcurrency, exactly-once start via the execution name (idempotent submit), visual debugging, redrive. Single-step jobs need no state machine | SFN ≈ 50,000 transitions − 4,000 free ≈ $1.20. SQS free |
| Step Functions Express | cheaper per run | 5-minute hard limit: no margin for the 30-page p95 of NFR-003 plus retries; at-least-once semantics |
| ECS Fargate tasks | long jobs | not needed: every step fits in a Lambda; a deviation from the stack |

## Decision

- **`import-pipeline`** (Standard): `Prepare` (wait for the scan via a Wait/Choice polling loop on the object tag, max 2 min; validate; render pages) → `Map` over pages (MaxConcurrency 5; `ExtractPage` Lambda, timeout 90 s, Retry 3x with exponential backoff and jitter on throttling, timeout and 5xx) → `Aggregate` → `Finalize` (commit or release the quota, notify). Catch → `MarkFailed` (release the quota). Total execution timeout 10 min. Execution name = `importId`.
- **`account-purge`** (Standard): Map over the pet partitions and S3 prefixes, delete in batches, revoke grants (v1.1), write the completion evidence. Retries with backoff. Failure alarm. Operators can redrive it.
- **SQS + Lambda** (each queue has a DLQ with maxReceiveCount 5 and a DLQ-depth alarm): `export` (10-min worker, streaming ZIP), `summary-pdf` (60 s), `email-send` (concurrency sized to the SES rate), `trip-reevaluation` (fan-out on rules publication), `doc-processing` (vault validation/sanitising after a clean scan).
- **EventBridge Scheduler** for cron triggers (see ADR-0006). **DynamoDB Streams** with Lambda event filtering for reactions to data changes (travel re-evaluation, metrics). At most 2 consumers on the stream.
- Correlation: the `importId`/`jobId` is propagated in every payload and logged by Powertools (NFR-029).

## Consequences

- The import status is the DynamoDB item, updated by the tasks. The client polls it. Step Functions is an implementation detail and never exposed.
- The aws-iam-security-engineer adds `states:StartExecution` (API roles) and the SFN execution roles. The CFN execution policy covers `states:*` on `truffe-pet-health-*` state machines.
- If one day a single step needs more than 15 minutes (for example exports beyond 5 GB), revisit with a Fargate task through a new ADR.

## Amendment (2026-12-22, spec 002)

**GDPR export: asynchronous Lambda invocation instead of the `export` SQS queue.** `api-account` invokes `truffe-pet-health-<env>-export-worker` with `InvocationType: Event` (the D19 pattern of spec 001), with `maximumRetryAttempts: 2`, `maxEventAge: 6 h` and an on-failure destination to an SQS queue `truffe-pet-health-<env>-export-failed` that has **no consumer** (inspection only, depth alarm). Reasons: a Lambda event source mapping on an SQS queue long-polls even when idle (about 0.6-0.7 M requests per month per queue, so about USD 0.25/month for dev + prod once the shared 1 M free requests are already used by the `av-scan` queues), while exports are rare (at most 1 per user per 24 h). The async invoke gives the same retries and the same failure visibility, at zero idle cost. The payload (`exportId`, `sub`) holds no secret. The export item status in DynamoDB stays the source of truth; the daily `account-jobs` run marks exports still `pending` after 24 h as `failed` (FR-021 limit) and the user can request a new one. The `account-purge` state machine is unchanged (Step Functions Standard, started by the deletion handler, the support action or the inactivity job). Not a stack deviation.

## Amendment (2026-12-24, spec 004, owner decision CD-1 A)

**Reminder emails: in-process sender instead of an `email-send` queue.** The architecture first drew the reminder email path as an SQS queue `email-send` with an `email-sender` consumer. Spec 004 adds neither. `notification-sweep` calls the sender module (`notifications/sender.ts`) itself, one user group at a time, paced at the SES rate. No Step Functions state machine is used for email either. Reason: an SQS event source mapping long-polls even when idle (about 0.5-0.7 M `ReceiveMessage` requests a month, billed because the shared 1 M free requests are used by the `av-scan` pollers), while the in-process sender costs about USD 0 and gives exact SES pacing. The sender is a separate module, so a later move to a queue is wiring only. The import and account-purge orchestration in this ADR is unchanged. Not a stack deviation. See also the amendment of the same date to ADR-0006.

## Amendment (2026-12-26, spec 007, ADR-0019)

**The `import-pipeline` Standard state machine is superseded by ADR-0019.** The bullet `import-pipeline` (Standard) of the Decision section no longer applies: the AI import runs as an event-driven asynchronous Lambda chain (`doc-processor` imports branch, then `import-worker` invoked with `Event`), with no Step Functions state machine, no Map, no Wait loop and no reserved concurrency on `extract-page`. The `import-pipeline` execution name `importId` is replaced by the deterministic ids and conditional state transitions of ADR-0019 (NFR-034). Reasons: the account Lambda concurrency limit of 10, the Step Functions free tier used by the acceptance purges, and the existing `ScanCompleted` reaction in `doc-processor`. The `account-purge` (and `pet-purge`) state machines, the SQS queues of the Decision section and every earlier amendment of this ADR are unchanged. Not a stack deviation. Requirements: FR-126, FR-133, NFR-003, NFR-008, NFR-034.

## Amendment (2026-12-31, spec 010, CD-2)

**Travel publication fan-out: asynchronous self-invoked Lambda chain instead of the `trip-reevaluation` SQS queue.** The Decision bullet for SQS + Lambda lists a `trip-reevaluation` queue (fan-out on rules publication). Spec 010 does not build it. The `trip-reevaluator` worker is triggered by the `RulesCatalog` stream filter when a version is published, and it re-evaluates every upcoming trip by an asynchronous self-invoked chain. Each run handles at most 100 trips or 240 s, then invokes itself with the cursor (months × `LastEvaluatedKey`). The chain runs sequentially (concurrency 1), and it waits until its catalogue read shows the new version (10 s cache). Each re-evaluation is idempotent through the result hash (only a changed result is stored and notifies), so retries and duplicate invocations are safe. Failed invocations go to a failure queue with no consumer (inspection only, operator-driven). Reason: an SQS event source mapping long-polls even when idle (about 0.5-0.7 M `ReceiveMessage` requests per month per queue and environment), which would add about USD 0.40-0.60 a month to the account, while publications are rare. The self-invoked chain has no idle cost and keeps the concurrency limit under control. Config `travel.fanout.mode = 'self-invoke'`; the value `'sqs'` is refused by the schema in spec 010, so the SQS path can be added later with a new decision. The default is OFF for the SQS option (CD-2), and the owner confirms it before go-live (spec 011). Requirements: FR-204, FR-164, NFR-002, NFR-029, CL-17, CL-18. Not a stack deviation. See `specs/010-travel-readiness/plan.md` (CD-2, D3, D5, D6).

## Amendment (2027-01-01, spec 011, CD-1 and CD-2)

**Health summary PDF: synchronous Lambda instead of the `summary-pdf` SQS worker.** Architecture §12 drew the health summary as an SQS queue `summary-pdf` with a `summary-pdf-worker`. Spec 011 builds neither. `POST /v1/pets/{petId}/summary` is served synchronously by `api-reports` (1,024 MB, 15 s): PDFKit renders a tagged PDF/UA in the request and the binary PDF is returned at once. Nothing is stored: no `summaries/` S3 object, no job item, no presigned URL. Reasons: a summary is a few pages (at most 200 rows per section), rendered in well under the timeout; an SQS event source mapping long-polls even when idle (about USD 0.20-0.30 a month per environment, measured in 010), while the synchronous path has no idle cost and keeps health data from resting in a second place. The raw PDF is guarded at 4 MB to stay under the 6 MB synchronous Lambda response limit. `SummaryJob` and its key family stay reserved and unused. Not a stack deviation. Requirements: FR-177 to FR-180, NFR-022.

**Stream consumers: `metrics-aggregator` is the second consumer of the main table stream.** It sits beside `trip-reevaluator` and reaches the maximum of 2 consumers set by this ADR. It has its own event source mapping, role and failure destination (SQS `metrics-aggregation-failed`, no consumer). It aggregates counts only and writes no personal data (`METRICS#` items). No rollup job is built: the counters are written as events arrive. A third consumer needs a new ADR (EventBridge Pipes or a fan-out). Not a stack deviation. Requirements: FR-206, NFR-029. See `specs/011-launch-readiness/plan.md` (CD-1, CD-2, D1, D5).
