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
