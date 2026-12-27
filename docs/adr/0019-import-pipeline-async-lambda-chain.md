# 0019. AI import pipeline: event-driven asynchronous Lambda chain instead of a Step Functions state machine

- **Status**: Accepted for spec 007 (se-architect, 2026-12-26). Not a stack deviation: Lambda, EventBridge and SQS are default-stack services. Amends ADR-0003 for the `import-pipeline` only. The owner brief of 2026-12-26 asked for Standard Step Functions only if Express or a Lambda chain is not adequate.
- **Date**: 2026-12-26
- **Requirements**: FR-126, FR-133, FR-134, NFR-003, NFR-008, NFR-012, NFR-016, NFR-027, NFR-029, NFR-031, NFR-034
- **Supersedes**: the `import-pipeline` bullet of ADR-0003 "Decision". The `account-purge` and `pet-purge` state machines are unchanged.

## Context

ADR-0003 planned a Standard state machine: `Prepare` (Wait/Choice loop on the `scan-status` tag), a `Map` over pages (MaxConcurrency 5, one `extract-page` Lambda per page, Retry x3), then `Aggregate` and `Finalize`. Three facts changed after slices 000 to 006:

1. **The account Lambda concurrency limit is 10**, shared by dev, prod and 53 functions (006 R-16, FU6-05). One Lambda invocation per page keeps one concurrent execution busy for the whole Bedrock call (3-15 s of network wait). A `Map` at concurrency 5 takes half of the account; reserved concurrency (planned at dev 2 / prod 10 on `extract-page`) is impossible.
2. **The free tiers are used.** The Step Functions free tier (4,000 transitions) is consumed by the acceptance pet purges (FU4-02). An SQS event source mapping long-polls even when idle (about 0.6 M requests a month per queue, ADR-0003 amendments of 2026-12-22 and 2026-12-24).
3. **The scan reaction already exists as an event.** Slices 003 and 006 react to the `ScanCompleted` EventBridge event in `doc-processor`, which already holds the file validation, sanitising and page rendering code (`pdfjs-dist`, `@napi-rs/canvas`, `sharp`, `heic-decode`). Polling the tag from a state machine would duplicate it.

## Options considered

| Option | Concurrency (account limit 10) | Idle cost | Cost per 10-page import | Fit |
|---|---|---|---|---|
| A. Step Functions **Standard** (ADR-0003) | 1 per page in flight (Map 5) + prepare | 0 | ≈ 45-60 transitions ≈ USD 0.0011-0.0015 (USD 0.025 per 1,000); 30 pages ≈ USD 0.003. Month 12 (2,000 imports) ≈ USD 3-5 | declarative retry and redrive, but per-page Lambdas hold concurrency, the Wait loop polls, more IAM and CDK (state machine role, `states:StartExecution`, log delivery) |
| B. Step Functions **Express** | same as A | 0 | ≈ USD 0.0001 | 5-minute hard limit equals the NFR-003 p95 for 30 pages: no margin for retries or a throttled queue; asynchronous Express runs are at-least-once; no redrive |
| C. **SQS-buffered worker** (event source mapping, `maxConcurrency` 2) | ≤ 2 workers | ≈ USD 0.25/month per queue (idle long polling) | ≈ 0 | natural buffering, but a fixed idle cost per env, against the owner rule "near zero when idle" |
| **D. Event-driven asynchronous Lambda chain** (chosen) | 1 worker per import; Bedrock calls run **in process** (3 at a time) | **0** | ≈ 0 (Lambda requests and GB-s only, see plan "Cost impact") | uses the existing scan event and `doc-processor`; Lambda's own asynchronous event queue absorbs throttling; checkpoints in DynamoDB make every step idempotent |

## Decision

Option D:

1. `POST /v1/imports` writes the import (`draft`) and returns presigned POSTs. The browser uploads to `uploads/<sub>/imports/<importId>/<fileId>`. `POST /v1/imports/{importId}/submit` moves the import to `queued` and reserves the monthly quota.
2. The ClamAV scanner (000) tags the object and publishes `ScanCompleted`. A new rule `truffe-pet-health-<env>-scan-completed-imports` (key wildcard `uploads/*/imports/*`) invokes `doc-processor` **asynchronously** (EventBridge target, retry 2 / 1 h, DLQ `imports-failed`).
3. The **imports branch of `doc-processor`** rejects non-clean files, validates and sanitises the file, renders each page (WebP, longest edge 1,568 px) under `imports/<sub>/<importId>/<fileId>/`, deletes the staging version and decrements `filesPending` on the import.
4. Whichever write sees both `status = queued` and `filesPending = 0` (the submit, or the last file preparation; the two updates are serialised on the same item, so exactly one sees both) invokes `import-worker` with `InvocationType: Event`.
5. **`import-worker`** claims the import with a conditional update (`queued → processing`, or a takeover after the lease, or the same `awsRequestId` on a Lambda retry), extracts the pages through the `PageExtractor` interface with **in-process** concurrency 3, retries each page up to 3 times with exponential backoff and jitter (FR-133), writes one `PAGE#` checkpoint per page, then aggregates, writes the proposals and finalises (status, quota commit or release, spend, notifications). If its remaining time drops below 90 s, it re-invokes itself asynchronously (continuation, at most 3) and the next run skips the checkpointed pages.
6. Every asynchronous target (`doc-processor` from the rule, `import-worker`, the confirm-time `doc-processor` originals job) has `retryAttempts: 2`, `maxEventAge: 6 h` and an on-failure destination to the SQS queue `truffe-pet-health-<env>-imports-failed`, which has **no consumer** (inspection only, no poller, no alarm). Lambda retries throttled asynchronous invocations itself for up to `maxEventAge`, so a full account concurrency only delays imports; it never loses them.
7. An import still `queued` or `processing` 20 minutes after its last progress is shown `failed: processing_timeout` (derived at read time). `POST /v1/imports/{importId}/retry` turns it into a stored `failed`, releases the quota and re-queues it.

## Consequences

- **Concurrency**: one import uses at most 1 `import-worker`, plus `doc-processor` invocations that follow the scanner pace (scanner SQS `maxConcurrency` 2 in dev), plus the API. No reserved concurrency anywhere. 50 concurrent imports (NFR-008 peak) queue in the Lambda asynchronous queue until the concurrency quota is raised (FU6-05, free, owner action before the first prod release).
- **Cost**: no state transitions, no idle poller, no new alarm or custom metric. The only new standing resources (SQS queue without consumer, EventBridge rule, SSM String parameter, log groups) cost nothing when idle.
- **What we give up**: the Step Functions visual history and one-click redrive. Mitigations: the import item is the state (statuses, attempts, `lastProgressAt`), structured logs carry `importId` on every step (NFR-029), the runbook documents re-invoking a stuck import, and the user has a "Retry" action.
- **Idempotency** (NFR-034): deterministic ids (`importId` from the `Idempotency-Key`, `fileId`, `proposalId`, page keys `PAGE#<fileId>#<page3>`), conditional state transitions and page checkpoints replace the execution-name guarantee of Step Functions.
- **Revisit** if imports need human-in-the-loop waits measured in days inside the pipeline, steps longer than 15 minutes, or a visual audit of every run: then go back to Option A with an ADR amendment.
- ADR-0003's reserved concurrency on `extract-page` and the `extract-page`, `import-prepare`, `import-aggregate`, `import-finalize` function names are dropped. Architecture §5, §10 and §14 carry an amendment note (2026-12-26, spec 007).

## Amendment 2026-12-27 (T040, spec 007, ruling R-22)

- **Failure destination of `doc-processor`**: `doc-processor` keeps its single asynchronous on-failure destination `pets-failed`, because a function has one asynchronous configuration. Consequence: an import invocation of `doc-processor` that fails after its retries lands in `pets-failed`, not in `imports-failed`. Only the `scan-completed-imports` rule dead-letter queue is `imports-failed`. The operator triage for `pets-failed` is in `docs/runbooks/documents.md`; the import runbook is `docs/runbooks/imports.md` (section 3).
- **Pending owner confirmation before the first prod deploy**: the prod spend guard (10,000,000 micro-USD, USD 10 per month) and the prod import quota (20 imports per month) are config defaults in `infra/config/prod.ts`. They are not yet confirmed by the owner.

## As-built check (2026-12-27, T046)

- **Functions**: `api-imports` 1,024 MB / 15 s; `import-worker` 512 MB / 900 s (`config.imports.workerMemoryMb`), asynchronous invoke only, `retryAttempts` 2, `maxEventAge` 6 h, on-failure `imports-failed`.
- **`doc-processor`** keeps the on-failure destination `pets-failed` for both its rule invocation and its originals invoke (R-22). Decision step 6 applies to `import-worker` only.
- **Rule and queue**: `scan-completed-imports` (target `doc-processor`, `retryAttempts` 2, `maxEventAge` 1 h, DLQ `imports-failed`); queue `imports-failed` (SSE-SQS, 14 days, no consumer).
- **Continuation and SDK**: threshold 270 s (`CONTINUATION_THRESHOLD_MS`, worst page 255 s); Bedrock SDK `maxAttempts: 1` (R-30).
- **EEA regions** (`ai.eeaRegions`, R-29): eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1, eu-south-2.
- **Measured in 007** (dev verification PASSED WITH FOLLOW-UPS, see `docs/quality/007-ai-import-review/dev-verification.md`): dev with the fake extractor, 3.2 to 9.5 s end to end; real Nova Lite run, 11 pages in 18.6 s, 90,244 input and 3,964 output tokens, USD 0.0073 (`docs/quality/007-ai-import-review/bedrock-run.md`); 0 Lambda throttles and 0 Step Functions executions from 007.
