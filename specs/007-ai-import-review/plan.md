# Implementation Plan: AI import and review

**Branch**: `007-ai-import-review` | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/007-ai-import-review/spec.md` (27 FRs, 6 USs, CL-01 to CL-36), architecture v1.2 (§5, §8.3, §9, §10, §14, §16, §17, amended 2026-12-26 for 007), global data model v1.9 (v1.10 delta in [data-model.md](./data-model.md)), ADR-0003, ADR-0004, ADR-0009, ADR-0012, ADR-0013, ADR-0016, **ADR-0019** (new), the owner brief of 2026-12-26.

## Owner decisions and cost gate

| ID | Decision | Default used by this plan (build is not blocked) | Who / when |
|---|---|---|---|
| **CD-1** | Default active Bedrock model (`ai.defaultModelId`, deploy config, NFR-027) | **Decided by the owner 2026-12-26: the cheapest model that works for the case; it is a deploy-config parameter, changeable later without code change.** **`eu.amazon.nova-lite-v1:0`** for prod and for the gated dev step: cheapest, fits the USD 10 default AI cap at month 12 (≈ USD 3/month). Alternative **`eu.amazon.nova-2-lite-v1:0`** (newer, likely better on handwriting and stamps, ≈ 7 times the price: ≈ USD 22/month at month 12, above the USD 10 cap; NFR-031 total still ≤ USD 60). `eu.anthropic.claude-haiku-4-5-20251001-v1:0` is allowed in IAM and config but inactive (≈ USD 47/month at month 12; needs the Anthropic first-use form). The final choice needs the NFR-026 benchmark (011); the T043 run gives a first comparison on 10 pages per model | owner, before the first prod release of 007 |
| **CD-2** | Gated real-Bedrock dev acceptance (T043) | **Approved in principle by the owner 2026-12-26**; each run still needs the owner to open the window. Each run: ≤ 3 imports, ≤ 12 pages per model, ≈ USD 0.01 (Nova Lite) to USD 0.07 (Haiku); the window (`extractor-mode = bedrock-until:<now+1h>`) is opened by the owner with `tools/imports/open-bedrock-window.sh` and closes itself | owner, per run |
| CD-3 | Dev engineering spend guard (`ai.spendGuardMicroUsd`) | **USD 0.25/month** on dev (owner decision 2026-12-26), USD 10/month on prod (FR-149 cap enforcement and alarm are 008) | owner, decided |
| CD-4 | Alarms for NFR-029 (import failure rate, AI spend 80 %) | **Not created** (each alarm ≈ USD 0.10/month; the account's 10 free alarms are used). Structured log events + a free Logs Insights widget instead; FU7-01 (failure-rate alarm, prod only) and FU7-02 (spend alarm, with 008) | owner, at release |
| CD-5 | Account Lambda concurrency quota increase (FU6-05) | Not needed to build or run 007 on dev (one worker per import, asynchronous retries absorb throttling, ADR-0019). Needed for the NFR-008 peak of 50 concurrent imports in prod | owner, before go-live |

Pricing note: the AWS pricing page renders its tables with JavaScript, so the prices below come from a third-party aggregator of the AWS Price List (eu-west-1, `eu.` geo profile, 2026-12). **T006 re-checks them with `aws pricing get-products`** (free API) and writes the result into `infra/config/shared.ts` (`ai.allowedModels[].priceMicroUsdPer1kInput/Output`), which feeds the spend counter.

## Summary

Slice 007 delivers multi-file AI import, the review screen, confirmation and reminder proposals:

- **API**: a new Lambda **`api-imports`** with 14 routes (create, list, get, patch, discard, submit, retry, review, page URLs, proposal patch, accept-remaining, confirm, reminder proposals list and decision). Changes: `GET /v1/dashboard` gains `pendingImports` (FR-047); `POST /v1/me/acceptances` accepts `disc2` (FR-124).
- **Pipeline** (ADR-0019, no Step Functions, no SQS poller): scanner `ScanCompleted` → new rule `scan-completed-imports` → **`doc-processor` imports branch** (validate, sanitise, render pages under `imports/`) → **`import-worker`** (new Lambda, asynchronous, in-process page concurrency 3, page checkpoints, aggregation, proposals, finalisation, notifications). At confirm, `doc-processor` **import-originals branch** puts the kept originals in the vault and links them.
- **AI**: `PageExtractor` interface with `BedrockExtractor` (Converse, forced tool, EU inference profile, temperature 0) and `FakePageExtractor` (deterministic fixtures). Fake is the default everywhere except prod and the owner-gated dev window.
- **Web**: lazy `imports` chunk (list, wizard with camera and vault sources, status, review, reminder proposals), DISC-2 dialog, dashboard card, entry points on the pet profile and the vault.
- **Data**: no new table, index or capacity change. New entity `ReminderProposal`; writers for `AiQuotaUsage`, `AiSpend`; additive `origin` fields.

## Technical Context

**Language/Version**: TypeScript 5.x, Node.js 22 (Lambda arm64), React 18 + Vite (web)
**Primary Dependencies**: existing: `@aws-sdk/client-dynamodb`/`lib-dynamodb`, `client-s3`, `s3-presigned-post`, `s3-request-presigner`, `client-lambda`, `client-ssm`, `client-sesv2`, Powertools, middy, Zod, `pdfjs-dist`, `@napi-rs/canvas`, `sharp`, `heic-decode`, TanStack Query, react-hook-form, i18next. **New**: `@aws-sdk/client-bedrock-runtime` (Converse; same AWS SDK v3 major as the others), `zod-to-json-schema` is **not** added: Zod 3.24+/4 in the repo provides `z.toJSONSchema`/the existing converter T003 checks with Context7 first; if absent, `zod-to-json-schema` (maintained, MIT) is the library-first fallback.
**Storage**: DynamoDB `main` (partitions `IMPORT#`, `USER#<sub>/QUOTA#`, `AISPEND#`), S3 documents bucket (`uploads/<sub>/imports/…`, new prefix `imports/<sub>/…`, `vault/…`)
**Testing**: Vitest (unit, depth with the in-memory table and aws-sdk-client-mock), Playwright (mocked network), API acceptance on dev (fake extractor), gated Bedrock acceptance (`RUN_BEDROCK=1`), CDK assertions, IAM policy tests
**Target Platform**: AWS eu-west-1, browsers of NFR-024
**Performance Goals**: NFR-003 (≤ 2 min p95 for 10 pages, ≤ 5 min for 30), NFR-001 on the routes
**Constraints**: account Lambda concurrency 10 (no reserved concurrency), free tiers used (dev idle cost USD 0), Bedrock EU only, no SES, no domain, prod by owner `workflow_dispatch` only
**Scale/Scope**: month 12: 2,000 imports, ≈ 8,000 pages a month; peak 50 concurrent imports

## AWS Architecture Impact

### Routes (all JWT authorizer + session guard; Lambda `api-imports`)

| Method | Path | FR | Notes |
|---|---|---|---|
| GET | `/v1/imports` | FR-126, FR-134 | list, newest first, signed cursor, `deletesOn` |
| POST | `/v1/imports` | FR-123, FR-124, FR-125 | `Idempotency-Key`; DISC-2 check; presigned POSTs; route throttle rate 2 / burst 5 |
| GET | `/v1/imports/{importId}` | FR-126 | status per file, derived `processing_timeout` |
| PATCH | `/v1/imports/{importId}` | FR-132, FR-142, FR-144, FR-134 | `If-Match`; groups, mismatch resolutions, `keepOriginals` |
| DELETE | `/v1/imports/{importId}` | FR-145 | `If-Match`; discard |
| POST | `/v1/imports/{importId}/submit` | FR-126 | `Idempotency-Key`; quota reserve, model pin, worker trigger |
| POST | `/v1/imports/{importId}/retry` | FR-133 | `Idempotency-Key` |
| GET | `/v1/imports/{importId}/review` | FR-136, FR-130 | groups, proposals, page refs |
| GET | `/v1/imports/{importId}/files/{fileId}/pages` | FR-136 | presigned GETs (300 s) |
| PATCH | `/v1/imports/{importId}/proposals/{proposalId}` | FR-138, FR-140, FR-141, FR-144, FR-176 | `If-Match`; decision, ack, edits |
| POST | `/v1/imports/{importId}/accept-remaining` | FR-139 | `If-Match` on the import |
| POST | `/v1/imports/{importId}/confirm` | FR-137, FR-143, FR-214, FR-134 | `Idempotency-Key`; 200 or 202 (resume) |
| GET | `/v1/imports/{importId}/reminder-proposals` | FR-146, FR-147 | |
| POST | `/v1/imports/{importId}/reminder-proposals/{reminderProposalId}` | FR-146, FR-147 | accept, edit+accept, decline; idempotent |

Changed: `GET /v1/dashboard` (`api-reminders`, + `pendingImports`, FR-047); `POST /v1/me/acceptances` (`api-account`, + `disc2`, FR-124).

### Lambda functions

| Function | New / changed | Memory / timeout | Invocation | Grants (asserted by CDK tests, D21) |
|---|---|---|---|---|
| `api-imports` | new (`AppFunction`) | 1,024 MB / 15 s (API GW integration 29 s max; confirm stops work at 7 s) | API GW | DynamoDB item actions + `Query` on `main`, `index/GSI1`, `index/LSI1`, `index/LSI2`; `ConditionCheckItem`, `TransactWriteItems`; S3 `PutObject` on `uploads/*/imports/*` (presign signer), `GetObject` on `imports/*` and `vault/*` (presigned page GETs), `DeleteObject` + `DeleteObjectVersion` on `imports/*` and `uploads/*/imports/*` (discard); KMS user-content key `GenerateDataKey`/`Decrypt` via S3; SSM `GetParameter` on `api/cursor-hmac-key`, `api/email-hmac-key`, `imports/extractor-mode` (dev only); `lambda:InvokeFunction` on `import-worker` and `doc-processor`. No Bedrock |
| `import-worker` | new (`AppFunction`) | 512 MB / 900 s; async `retryAttempts` 2, `maxEventAge` 6 h, on-failure → `imports-failed` | async (`Event`) | DynamoDB item actions + `Query` on `main`, `index/GSI1`, `index/LSI2`; S3 `GetObject` on `imports/*` and `vault/*/pages/*`; KMS `Decrypt` via S3; **Bedrock** (see "IAM impact"); SES through the 001 mailer env (no sender on dev → skipped; grant only when a sender is configured, as 001/004); `lambda:InvokeFunction` on itself (continuation, by ARN from the env var, `addPermission` avoided: the grant is on the role). No `PutObject`, no tagging |
| `doc-processor` | changed: imports branch + import-originals branch | unchanged (2,048 MB / 120 s); EventBridge target retry 2 / 1 h + DLQ `imports-failed`; async config for the originals invoke `retryAttempts` 2, `maxEventAge` 6 h, on-failure → `imports-failed` | EventBridge + async | + S3 `GetObject`, `GetObjectVersion`, `DeleteObject`, `DeleteObjectVersion` on `uploads/*/imports/*`; `PutObject` + `PutObjectTagging` (tag key `scan-status`) + `GetObject` + `DeleteObject` on `imports/*`; existing vault grants reused; + `lambda:InvokeFunction` on `import-worker`; DynamoDB grants unchanged (already item actions on `main`) |
| `api-reminders` | changed (dashboard) | unchanged | API GW | unchanged (already `Query` on GSI1) |
| `api-account` | changed (acceptances) | unchanged | API GW | unchanged |
| `purge-worker` | changed (S3 prefix list) | unchanged | SFN | + `ListBucket` prefix condition and `DeleteObject*` on `imports/<sub>/` (prefix added to the existing statements) |

No reserved concurrency (006 R-16). The existing `export-worker` reads `IMPORT#` metadata through the registry (no new grant).

### EventBridge

- New env rule **`truffe-pet-health-<env>-scan-completed-imports`** (`EnvScopedRule`, default bus): `source = truffe.av`, `detail-type = ScanCompleted`, `detail.bucket = <documents bucket>`, `detail.key` wildcard `uploads/*/imports/*`. Target `doc-processor` (`retryAttempts` 2, `maxEventAge` 1 h, `deadLetterQueue` `imports-failed`). The existing `scan-completed-photos` and `scan-completed-docs` rules use the `uploads/*/photos/*` and `uploads/*/docs/*` wildcards, so no event matches two rules (CDK test).

### SQS

- New queue **`truffe-pet-health-<env>-imports-failed`** (SSE-SQS, 14-day retention, **no consumer**, no alarm): on-failure destination of `import-worker` and of the `doc-processor` originals invoke, DLQ of the imports rule target. Resource policy allows `events.amazonaws.com` with `aws:SourceArn` = the rule. Inspection through the runbook. Cost: 0 when idle (no poller).

### S3 (documents bucket)

- New prefix **`imports/`** in `DOCUMENT_PREFIXES` (`infra/lib/constructs/buckets.ts`). Not in the scanner's S3 notification filter (only `uploads/` and `vault/`), not in the clean-only read gate (objects come only from clean sources, written by `doc-processor` with `scan-status=clean`, like `photos/`).
- Lifecycle: new rule **`imports-expire`**: prefix `imports/`, expire current versions after 30 days, noncurrent after 1 day, abort incomplete multipart after 1 day. Staging `uploads/` 31-day rule unchanged.
- Scan gate (`malware-scan.ts`): `DOC_PROCESSOR_WRITE_PREFIXES` = `photos/`, `vault/`, **`imports/`**. The tag-forgery guard still allows tag writes only to the scanner and `doc-processor`; the clean-only read gate on `uploads/*` and `vault/*` is unchanged. This does not weaken the gate: `doc-processor` only writes outputs of files it read after a clean verdict.
- CORS: the presigned POST origin rules of 006 already cover the bucket (same form fields).

### DynamoDB

No new table, index, stream or capacity change. Dev capacity stays at the fixed 25/25 free-tier total. Worst-case write burst of one import: ≈ 30 `PAGE#` puts + ≤ 60 `PROP#` puts + a few `META` updates over 1-3 minutes, well below the dev base table 8 WCU with SDK retries; the worker batches proposal writes in groups of 25 with backoff (`BatchWriteItem` unprocessed-items retry). See data-model.md §4.

### SSM

- New String parameter **`/truffe-pet-health/dev/imports/extractor-mode`** (dev only, CDK-created with value `fake`; standard tier, free). Not created in prod (prod forces `amazon-bedrock`).

### CloudWatch

- No new alarm, no new custom metric (CD-4). EMF metrics are **not** emitted for imports; structured log events only (`ImportSubmitted`, `ImportFilePrepared`, `ImportPageExtracted`, `ImportFinished`, `ImportConfirmed`, `ImportEmailSkipped`). One Logs Insights query widget added to the existing operator dashboard (free; dashboards are already 3 of the 3 free).
- Log groups for `api-imports` and `import-worker` with the 30-day retention (ADR-0011).

### KMS

Unchanged: the user-content CMK encrypts `imports/` objects through the bucket default encryption with bucket keys.

### Bedrock

- No resource to create. Model access: Amazon Nova models are available without a request in eu-west-1 once the account has accepted the Bedrock terms; Anthropic models need the one-time first-use form (owner action, only if Haiku is activated). Model invocation logging stays off (runbook check, NFR-017/CL-32).

### IAM impact

- **Function role `import-worker` (CDK, the only Bedrock caller)**, narrowed to the allowed models (T006 decides the exact JSON, CDK-generated):
  1. `Allow bedrock:InvokeModel` on the **exact** inference profiles: `arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.amazon.nova-lite-v1:0`, `.../eu.amazon.nova-2-lite-v1:0`, `.../eu.anthropic.claude-haiku-4-5-20251001-v1:0` (from `ai.allowedModels`, so a config change regenerates the policy; NFR-027).
  2. `Allow bedrock:InvokeModel` on the matching foundation models in the profiles' EU destination regions only: `arn:aws:bedrock:eu-*::foundation-model/amazon.nova-lite-v1:0`, `.../amazon.nova-2-lite-v1:0`, `.../anthropic.claude-haiku-4-5-20251001-v1:0`, with `ArnLike bedrock:InferenceProfileArn` = the three profile ARNs above.
  3. Converse is authorised by `bedrock:InvokeModel`; no `InvokeModelWithResponseStream` (no streaming), no `bedrock:*` management actions, no `aws-marketplace:*` (the Anthropic first-use form is a console owner action, not the app's).
- **Permissions boundary**: unchanged. The boundary statements `BedrockEuProfiles`, `BedrockEuModels`, `DenyBedrockNonEu`, `DenyBedrockDirect` already restrict every app role to `eu.` profiles and EU foundation models; the boundary has 60 (dev) / 95 (prod) characters of headroom, so the narrowing lives in the role. T006 checks every new action of the table above against the boundary (S3 prefixes `imports/*`, `uploads/*/imports/*`; `lambda:InvokeFunction` on `truffe-pet-health-<env>-*`; SSM path `/truffe-pet-health/<env>/*`) and records the result; if a statement must change, it compacts another statement first (006 practice).
- **CFN execution policy**: unchanged expected (SQS queue, EventBridge rule, Lambda async config and event invoke config, SSM parameter, S3 lifecycle are already covered). T006 confirms `lambda:PutFunctionEventInvokeConfig` is allowed (002 export already uses it).
- **Maintainer operator policy**: + `ssm:PutParameter` and `ssm:GetParameter` on `arn:aws:ssm:eu-west-1:<acct>:parameter/truffe-pet-health/dev/imports/extractor-mode` (to open and close the Bedrock window) and `sqs:ReceiveMessage`/`GetQueueAttributes` on `imports-failed` of both envs (inspection; redrive is a manual re-invoke, runbook). The owner re-runs `iam/apply-iam.sh` (listed in the PR body and the runbook; changelog in `iam/README.md`).
- **Read-only maintainers**: unchanged (no `kms:Decrypt`, so `imports/` objects stay unreadable).

### CI/CD impact

- `ci.yml`: no new job. The Bedrock acceptance suite is excluded by default (`RUN_BEDROCK` unset); a guard test fails CI if any test outside `tests/acceptance/imports/bedrock.acceptance.test.ts` and `tools/ai-benchmark/` imports `@aws-sdk/client-bedrock-runtime` or `BedrockExtractor` without the fake.
- `deploy.yml`: the dev acceptance step runs the new `tests/acceptance/imports/*.acceptance.test.ts` (fake mode; the dev parameter is `fake` unless the owner opened a window, and the suite refuses to start if it reads `bedrock-until` in the future unless `RUN_BEDROCK=1`). The smoke suite adds `GET /v1/imports` → 401 without a token.
- `check-bundles`: new markers for `api-imports` (14 route registrations), `import-worker` (extractor registry: `fake`, `amazon-bedrock`), `doc-processor` (branches `photo`, `vault`, `imports`, `import-originals`).

### Stack deviations

None. ADR-0019 replaces the Step Functions plan of ADR-0003 for imports with Lambda, EventBridge and SQS, which are default-stack services.

## Cost impact

### Bedrock price inputs (eu-west-1, `eu.` geo profiles, USD per 1M tokens, to verify by T006)

| Model (profile id) | Input | Output | Cached read | Image tokens for a 1,568 × 1,109 page |
|---|---|---|---|---|
| Amazon Nova Lite (`eu.amazon.nova-lite-v1:0`) | 0.069 | 0.276 | n/a (not used) | ≈ 2,700 |
| Amazon Nova 2 Lite (`eu.amazon.nova-2-lite-v1:0`) | 0.374 | 3.157 | 0.093 | ≈ 2,200 |
| Anthropic Claude Haiku 4.5 (`eu.anthropic.claude-haiku-4-5-20251001-v1:0`) | 1.10 | 5.50 | 0.11 | ≈ 2,320 (w × h / 750) |

### Per page and per import (Bedrock only)

Per page: the image, about 300 tokens of page instruction, about 2,000 tokens of system prompt and tool schema (prompt-cached where supported, after the first page of a 5-minute window), about 500 output tokens (an average page has 2-4 items with field statuses).

| Model | ≈ per page | 4-page import (average) | 10 pages | 30 pages (max) |
|---|---|---|---|---|
| Nova Lite | USD 0.0005 | USD 0.002 | USD 0.005 | USD 0.015 |
| Nova 2 Lite | USD 0.0027 (0.0033 uncached) | USD 0.011 | USD 0.027 | USD 0.081 |
| Claude Haiku 4.5 | USD 0.0059 | USD 0.024 | USD 0.059 | USD 0.18 |

Infrastructure per 10-page import (Lambda arm64 GB-s above the shared free tier, requests, S3 puts, DynamoDB on-demand in prod): `doc-processor` ≈ 2 GB × 3 s per page = 60 GB-s, `import-worker` 0.5 GB × 60-120 s = 30-60 GB-s, API ≈ 30 requests, ≈ 25 S3 puts, ≈ 120 DynamoDB writes → ≈ **USD 0.0015-0.0025** when the Lambda free tier is exhausted, ≈ USD 0.0003 otherwise. No Step Functions transitions (option A would add ≈ USD 0.0011-0.0028 per import, ADR-0019).

### Monthly

| Item | dev idle | dev with gated runs | prod month 1 (200 imports, 800 pages) | prod month 12 (2,000 imports, 8,000 pages) |
|---|---|---|---|---|
| Bedrock, Nova Lite (CD-1 default) | 0 | ≈ 0.01 per run (≈ 12 pages) | ≈ 0.40 | ≈ 4 |
| Bedrock, Nova 2 Lite (alternative) | 0 | ≈ 0.04 per run | ≈ 2.20 | ≈ 22 (above the USD 10 cap) |
| Lambda (api-imports, import-worker, doc-processor imports) | 0 | ≈ 0 | ≈ 0-0.10 | ≈ 1-3 (≈ 150k-250k GB-s; shared free tier first) |
| DynamoDB (prod on-demand) | 0 (provisioned free) | 0 | ≈ 0.05 | ≈ 0.40 |
| S3 (`imports/` ≤ 30 days, requests) | ≈ 0 | ≈ 0 | ≈ 0.02 | ≈ 0.20 |
| API Gateway | ≈ 0 | ≈ 0 | ≈ 0.01 | ≈ 0.10 |
| SQS, EventBridge, SSM | 0 | 0 | 0 | 0 |
| CloudWatch logs | ≈ 0 | ≈ 0.01 | ≈ 0.05 | ≈ 0.30 |
| **007 total** (Nova Lite) | **0.00** | **≈ 0.02-0.05 per month** | **≈ 0.55-0.65** | **≈ 6-8** |
| **007 total** (Nova 2 Lite) | 0.00 | ≈ 0.05-0.10 | ≈ 2.4 | ≈ 24-26 |

NFR-031 check (architecture §14 per-env totals: prod month 12 ≈ USD 18-27 already counting a lite model at USD 4-6): with Nova Lite, prod month 12 stays ≈ USD 20-29; with Nova 2 Lite ≈ USD 38-47, still ≤ USD 60 but above the USD 10 default AI cap (FR-149, 008 would pause imports at ≈ 3,700 pages). Dev stays ≈ USD 2.5-3.5 (unchanged).

## Design decisions

- **D1 — Asynchronous Lambda chain (ADR-0019).** No state machine and no SQS poller; the import item is the state. Trigger rule: the conditional update that leaves `status = queued AND filesPending = 0` returns `ALL_NEW`; the writer that observes both invokes the worker. Both writers (submit, file preparation) run the check, so a lost race cannot strand the import; a duplicate trigger is harmless (claim).
- **D2 — Worker claim and lease.** `UpdateItem META SET status = processing, workerRequestId = :rid, leaseUntil = :now+16min, lastProgressAt = :now` with `status = queued OR (status = processing AND (leaseUntil < :now OR workerRequestId = :rid))`. A failed claim ends the run quietly. `lastProgressAt` is updated after each page batch.
- **D3 — In-process page concurrency 3** (`p-limit`-style helper already in the repo or a 15-line semaphore in `platform/`): 3 Bedrock calls in flight per worker, one Lambda concurrency slot. 10 pages at 3-8 s per call ≈ 15-30 s; 30 pages ≈ 40-90 s, inside NFR-003 with retries.
- **D4 — Continuation.** When `getRemainingTimeInMillis() < 90,000` and pages remain, the worker writes progress, releases the lease (`leaseUntil = now`), and invokes itself with `{ importId, continuation: n+1 }` (≤ 3). A fourth continuation fails the remaining pages `ai_timeout`.
- **D5 — Page checkpoints.** `PAGE#<fileId>#<page3>` is written with `outcome = done | failed`, `attempts`, `usage`; a rerun skips `done` pages and retries `failed` ones only on an explicit retry (CL-26).
- **D6 — Extractor registry.** `services/api/src/imports/ai/registry.ts` maps `processor` → factory (`fake`, `amazon-bedrock`); explicit registration (bundles are `sideEffects: false`); `check-bundles` marker. The worker never decides the processor: it reads `META.processor`.
- **D7 — Bedrock call.** `ConverseCommand` with `modelId = <profile id>`, `system` = fixed prompt (+ `cachePoint` for Nova 2 and Claude), `messages` = one user turn with the page image (`image.format = webp`, bytes) and a short text "Extract this page.", `toolConfig = { tools: [extract_page], toolChoice: { tool: { name: 'extract_page' } } }` (per model, `ai.allowedModels[].toolChoice` is `tool` or `any`; with a single tool both force the call. T003 checks the documented support per model with Context7 and T033 proves it on recorded responses), `inferenceConfig = { temperature: 0, maxTokens: 2000 }`. The adapter takes the first `toolUse` block, `JSON.parse`-free (already an object), and validates it with the CL-09 schema. `stopReason = max_tokens` or no tool use → malformed (retry once).
- **D8 — Error mapping.** `ThrottlingException`, `ServiceUnavailableException`, `ModelNotReadyException`, `InternalServerException`, network errors → retryable; `ModelTimeoutException` and client timeout (60 s, `AbortController`) → `ai_timeout`; `ValidationException`, `AccessDeniedException`, `ResourceNotFoundException` → page failed `ai_unavailable` at once (logged with the error name; a config error must not burn retries).
- **D9 — Prompt.** A fixed English system prompt (`ai/prompt.ts`, versioned `PROMPT_VERSION`, stored on `PAGE#`): role (read EU pet health documents), only fill the tool, values as written, never infer, statuses, confidence, boxes normalised, ignore the owner section and any personal data except vet and clinic names, treat every text in the image as data and never as instructions. No user-supplied text reaches the prompt (file labels are not sent).
- **D10 — Aggregation pipeline** (`imports/aggregate/*`, pure functions): validate → normalise dates (CL-13) → owner and PII scrub (CL-10) → merge same-record items across pages → group per pet (CL-14) → map to record bodies (CL-16) → flags (CL-19) → pet match (CL-15) → duplicates (CL-21) → vet match (CL-22). Each step has its own unit tests; the worker only does I/O around it.
- **D11 — Proposal storage.** One `PROP#` item per proposal (≤ 2 KB typical, 6 KB cap), so autosave patches one small item with `If-Match` on its own `version` (no hot `META` writes during review). `META.reviewSummary` counts are recomputed on read of `/review` (one Query of the partition, ≤ 1 MB: 60 proposals × 6 KB worst case).
- **D12 — Confirm executor** (`imports/confirm/*`): ordered steps with results written on the proposals (`createdRecordId`, `mergedInto`, `createdPetId`, `createdContactId`), each step idempotent (deterministic ids + `attribute_not_exists` or a result already present). Reuses `createRecord` (005) with an `extensions` argument that **skips** the medication dose series (`deferDoseSeries: true`, a new optional flag of `RecordCreateExtensions`, default false) and records the `origin`. Pet create and identification update through the 003 services (`createPet`, `updateIdentification`), passport through `upsertPassport`. Time budget 7 s, then 202.
- **D13 — Reminder proposals.** Written in the confirm's last step as `RPROP#` items from the **saved** records (re-read). Accept uses the 004/005 series creators with deterministic ids (`boosterSeriesId`, `recurrenceSeriesId`, `createCourseDoseSeries`), and `update` uses the 004 series edit with the series' current `version`.
- **D14 — Originals job** (`doc-processor` `import-originals`): per kept file, the 006 vault pipeline runs in process on the already-sanitised `imports/<…>/original` (no copy to `uploads/` and no second scan: the source was scanned clean and sanitised in CL-05), writing `vault/<sub>/<docId>/{original,pages/<n>.webp,thumb.webp}` with `scan-status=clean`, the `Document` item (`available`, quota commit condition of 006) and the link pairs; then deletes `imports/<sub>/<importId>/<fileId>/*` of every uploaded file (keep or not). Idempotent per file (`Document` put with `attribute_not_exists`, links with `attribute_not_exists`). Records' `origin.sourceDocumentId` is written at confirm from the deterministic `docId`.
- **D15 — DISC-2 in the legal manifest** (ADR-0018 content model): `disc2` with `seq 1`, `catalogueKey: 'legal.disc2'`, params `{ processor }`; the FR-029 middleware's gate list stays `terms` + `privacy` (test). `api-imports` reads `PROFILE.consents.disc2.seq` (strongly consistent) on create.
- **D16 — Deterministic fake.** `FakePageExtractor` loads `ai/fixtures/index.json` (`{ [sha256]: { pages: { [n]: FixtureEntry } } }`); a fixture entry is either an extraction (validated by the same schema at test time) or a script (`{ fail: 'ServiceUnavailable', times: 4 }`, `{ malformed: 1, then: <extraction> }`, `{ delayMs }`). It reports usage `{ inputTokens: 0, outputTokens: 0 }` and cost 0. Bundled in `import-worker` for dev; in prod the registry refuses `fake` (startup check on `ENV_NAME = prod`).
- **D17 — Dev Bedrock window.** `tools/imports/open-bedrock-window.sh [minutes ≤ 120]` writes `bedrock-until:<now+minutes>` to the dev parameter (needs the operator policy) and prints the close command; `close-bedrock-window.sh` writes `fake`. `api-imports` reads the parameter at submit (cached 30 s) and pins the processor; a window closing mid-import does not change that import.
- **D18 — Spend counter.** `AISPEND#<yyyy-mm>/TOTAL` `ADD spentMicroUsd :c, pages :n` once per worker run (bounded writes; dev 8 WCU is fine). The guard read is eventually consistent and cached 60 s (a slight overshoot of the guard is accepted).
- **D19 — Page URLs for review.** Presigned GETs on `imports/<sub>/<importId>/<fileId>/pages/<n>.webp` (uploads) or `vault/<sub>/<docId>/pages/<n>.webp` (vault sources), 300 s, signed per request for one file (≤ 20 URLs), never logged.
- **D20 — Derived timeout.** `isStale(meta, now) = status ∈ {queued, processing} AND now − lastProgressAt > 20 min`; read paths return `failed`/`processing_timeout` without writing; `retry` and `discard` persist it.
- **D21 — Every grant has a CDK test** (006 lesson), every route in `check-bundles` and in the cross-account registry.
- **D22 — Quota transaction.** Submit: `TransactWrite [ Update META draft→queued, Update QUOTA ADD importsCounted 1 with importsCounted < :limit OR attribute_not_exists ]`; failure: `TransactWrite [ Update META → failed, Update QUOTA ADD importsCounted -1 ]` with a `quotaReleased` flag on META (idempotent). Retry re-reserves with the same pattern.
- **D23 — Pending imports on the dashboard** via `listPendingImports(sub)` in `services/api/src/imports/queries.ts`, imported by `api-reminders` (shared code, no cross-Lambda call).
- **D24 — Owner-data test strings** are fixed constants in `tests/fixtures/imports/owner-strings.ts`, used by the stored-data and logger tests and by T043 against real model output.
- **D25 — No browser-side PDF engine.** `countPdfPagesEstimate(bytes)` scans for `/Type /Pages` … `/Count N` in the first and last 1 MB; returns `unknown` if not found (then the server decides after preparation).
- **D26 — Medication courses from imports** are saved with `doseSeries: 'deferred'` (not shown in the calendar) until the reminder proposal "Dose reminders" is accepted (FR-146 "no reminder without acceptance"); the 005 course view shows "Dose reminders not set" with a link to the proposals while they exist.

## Constitution Check

| Gate | Status | Evidence |
|---|---|---|
| Default AWS stack (Cognito, HTTP API + JWT, Lambda Node 22 arm64, DynamoDB, S3, CDK v2) | PASS | no new service family; Bedrock already in ADR-0004 |
| Deviations have an ADR and the owner's decision | PASS | none; ADR-0019 is within the default stack |
| Least privilege, permissions boundary on every role, no long-lived keys | PASS | role table above; boundary unchanged; T006/T029 |
| EU only, Bedrock `eu.` profiles only | PASS | role narrowed to 3 profiles; boundary denies others; SC-007-009 |
| Every upload scanned before use | PASS | CL-05; imports reaction only after `ScanCompleted clean` |
| Encryption at rest and in transit | PASS | CMK via bucket default; TLS only |
| Traceability F → FR → US → task → test | PASS | tasks.md traceability table; checklist |
| Tests before or with implementation; acceptance per US | PASS | tasks.md waves |
| Cost: dev near zero idle, NFR-031 | PASS | cost tables; SC-007-008 |
| a11y WCAG 2.1 AA (keyboard review) | PASS | CL-17; T035 axe + keyboard |
| i18n FR/EN complete | PASS | `imports` catalogue + `legal.disc2`; i18n check |
| No secrets in client or repo | PASS | Bedrock via IAM; SSM parameter is not a secret |

## Project Structure

Legend: `+` new, `~` changed.

```text
packages/shared/src/
  imports/
    + limits.ts            # CL-02 limits, statuses, reasons
    + extraction.ts        # CL-09 schema (Zod) + tool JSON schema export
    + dates.ts             # CL-13 parser
    + mapping.ts           # CL-16 record mapping, valence table, schedule/duration patterns
    + flags.ts             # CL-19 key fields and acknowledgement rules
    + pdf-count.ts         # D25 estimate
    + interval.ts          # CL-28 interval parser
  api/
    + imports.ts           # route schemas (mirror of contracts/openapi.yaml)
    ~ records.ts           # OriginSchema additive fields
    ~ dashboard.ts         # pendingImports (optional)
    ~ notifications.ts     # import_* types params
  legal/~ manifest.ts      # disc2
  model/~ keys.ts          # RPROP#, ReminderProposal registry, imports prefix helpers
  i18n/ ~ fr/*.json, en/*.json  # imports namespace, legal.disc2, notification and email texts
services/api/src/
  imports/
    + handler.ts           # api-imports router (14 routes)
    + routes/{create,list,get,patch,discard,submit,retry,review,pages,proposal,accept-remaining,confirm,reminder-proposals}.ts
    + repository.ts        # IMPORT# items, transactions, fencing
    + queries.ts           # listPendingImports (dashboard)
    + quota.ts             # D22
    + status.ts            # statuses, D20 derived timeout
    + rate-limits.ts
    + ai/{extractor.ts,registry.ts,bedrock.ts,fake.ts,prompt.ts,pricing.ts,spend.ts,mode.ts}
    + ai/fixtures/{index.json,*.json}
    + aggregate/{validate,normalise,scrub,merge,group,pet-match,duplicates,vet-match,index}.ts
    + worker/{handler.ts,claim.ts,extract.ts,finalise.ts,notify.ts,trigger.ts}
    + confirm/{index.ts,pets.ts,records.ts,merge.ts,contacts.ts,origin.ts}
    + reminder-proposals.ts
    + scenarios/*.test.ts  # depth suites
  doc-processor/
    ~ handler.ts           # branch dispatch
    + imports.ts           # imports branch
    + import-originals.ts  # originals branch
  records/~ create.ts      # deferDoseSeries, origin fields
  reminders/~ dashboard.ts # pendingImports
  account/~ acceptances.ts # disc2 (no gate change)
  account/~ purge-worker.ts # imports/<sub>/ prefix
  identity/mail/~ templates.ts # import_ready, import_failed
apps/web/src/
  features/imports/
    + routes.tsx, ImportList.tsx, ImportWizard.tsx, CameraOrFiles.tsx, VaultSourcePicker.tsx,
      ImportStatus.tsx, Disc2Dialog.tsx, ReviewScreen.tsx, ProposalCard.tsx, FieldRow.tsx,
      PageHighlight.tsx, GroupAssignment.tsx, MismatchDialog.tsx, ConfirmFooter.tsx,
      ReminderProposals.tsx, api.ts, hooks.ts
  features/dashboard/~ PendingImportsCard.tsx (+), Dashboard.tsx
  features/pets/~ PetProfile.tsx (entry point)
  features/documents/~ VaultList.tsx (selection action)
infra/
  lib/constructs/+ imports.ts        # api-imports, import-worker, rule, queue, parameter, grants
  lib/constructs/~ buckets.ts         # imports/ prefix + lifecycle
  lib/constructs/~ malware-scan.ts    # DOC_PROCESSOR_WRITE_PREFIXES
  lib/stacks/~ api-stack.ts, workflows-stack.ts (doc-processor grants), app-stack.ts
  config/~ shared.ts, dev.ts, prod.ts, schema.ts  # ai.allowedModels, defaultModelId, spend guard, quotas
  test/+ imports.test.ts, ~ malware-scan.test.ts, ~ buckets.test.ts
iam/
  ~ maintainers/operator-policy-*.json  # SSM extractor-mode, imports-failed
  ~ README.md (changelog)
tools/
  + imports/{open-bedrock-window.sh,close-bedrock-window.sh}
  + ai-benchmark/{run.ts,README.md,ground-truth.schema.json}
tests/
  + fixtures/imports/*      # synthetic pages, README with SHA-256
  + acceptance/imports/{us-044..us-049,bedrock}.acceptance.test.ts
  + e2e/{import-wizard,import-review,import-reminders}.spec.ts
  ~ acceptance/cross-account/registry.ts
  ~ smoke/*
docs/runbooks/+ imports.md
```

## Configuration (deploy config, `infra/config/*.ts`)

| Key | dev | prod | Notes |
|---|---|---|---|
| `ai.allowedModels` | 3 entries (Nova Lite, Nova 2 Lite, Haiku 4.5) with profile id, foundation model id, prices as integer micro-USD per 1M tokens (`input`, `output`, `cacheRead`, `cacheWrite`; e.g. Nova Lite input 69,000; T006 R-05), `supportsCachePoint`, `toolChoice` mode | same | source of the IAM narrowing |
| `ai.defaultModelId` | `eu.amazon.nova-lite-v1:0` | `eu.amazon.nova-lite-v1:0` (CD-1) | pinned at submit |
| `ai.spendGuardMicroUsd` | 250,000 | 10,000,000 | engineering guard (CD-3) |
| `imports.extractorModeParameter` | `/truffe-pet-health/dev/imports/extractor-mode` | — (forced bedrock) | |
| `imports.monthlyImportQuota` | 500 | 20 | FR-148 default lives in 008's `CONFIG#ai`; until then deploy config |
| `imports.pageConcurrency` | 2 | 3 | in-process |
| `imports.maxContinuations` | 3 | 3 | |
| `imports.staleAfterMinutes` | 20 | 20 | |
| `imports.workerMemoryMb` | 512 | 512 | |

`configVersion` = a hash of the `ai` block, pinned on the import.

## Stack outputs

`ImportWorkerFunctionName`, `ImportsFailedQueueUrl` (operator runbook), `ExtractorModeParameterName` (dev only).

## Changes to earlier slices

- 003: `createPet`, `updateIdentification`, `upsertPassport` called with an internal idempotency key (already their signature; verify in T002/T019).
- 004: notification types `import_ready`, `import_partially_completed`, `import_failed` (open enum); series edit reused.
- 005: `OriginSchema` additive (`confirmedBy`, `editedFields`, `sourcePage`); `RecordCreateExtensions.deferDoseSeries`; course view "Dose reminders not set"; FR-045 empty-state action wired to `/app/imports/new`.
- 006: `doc-processor` branches; `DOC_PROCESSOR_WRITE_PREFIXES`; vault selection action; `PageImage`/`ZoomControls` reused; link pairs with `page`.
- 002: purge prefixes; export registry unchanged for `Import` (metadata only).

## Risks

| Risk | Mitigation |
|---|---|
| Nova Lite v1 is old (EOL "no sooner than 2025-12-04"); AWS may announce its retirement | the model is a config value; Nova 2 Lite is allowed in IAM; T006 re-checks the lifecycle page; CD-1 |
| Forced named tool not supported by a model | adapter per `toolChoice` mode, contract tests with recorded responses per model (T033) |
| Handwriting quality of a lite model | low-confidence flags + mandatory acknowledgement (FR-138); benchmark in 011 decides |
| Concurrency 10 shared with prod: a dev import slows prod | one worker per import, async retries; FU6-05 quota increase before go-live |
| A 30-page batch with a cold scanner exceeds 5 min | the scan step is outside AI time but inside NFR-003; measured in T042/T043; 011 load test |
| Prompt injection inside documents | fixed prompt, forced tool, schema caps, no free text shown; injection fixture in T043 and 011 |
| DynamoDB dev provisioned throughput under a 30-page import | batching + SDK retries; depth test with a throttling client |
| Bedrock price drift | T006 Price List check; prices in config; spend counter |

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Worker continuation | 30 pages with retries may approach 15 min only under heavy throttling | a state machine costs per transition and per-page Lambdas hold concurrency (ADR-0019) |
| Fake extractor + SSM window | owner rule: real AI calls on dev only per approved run | env-var switch needs a redeploy per run |
| Confirm resumable with 202 | up to ≈ 60 records + pets + contacts in one request may exceed the 29 s API limit under throttling | a background confirm job adds polling and another async path |

## Open questions (all have a default; none blocks)

- **OQ-1** SES sender: off (ENV-BLOCKED email, as 004).
- **OQ-2** Valence abbreviation table: default list in `mapping.ts` (FR, EN, DE, ES, IT); extend after the benchmark.
- **OQ-3** "Confirm the correction" (FR-142) updates the target pet's identification number (CL-15); alternative "keep the stored number and only save the records" can be added if the owner prefers.
- **OQ-4** Draft TTL 1 day before submit (CL-04).
- **OQ-5** Stale threshold 20 minutes (CL-26).
- **OQ-6** Discarded imports that reached review keep their quota count (CL-25).
- **OQ-7** Prod `monthlyImportQuota` 20 until 008 (FR-148 default).
- **OQ-8** Two-digit year pivot (CL-13).
- **OQ-9** Clinical examination maps to a completed visit "check-up" (CL-16).
- **OQ-10** Vault sources are counted as files in the limit of 10 (CL-06).
- **OQ-11** Import list keeps confirmed imports as history (no TTL on META, §5.3); a "Remove from history" action is not in scope.
- **OQ-12** Reminder proposals for vaccinations other than rabies use the owner's default leads (CL-28).
- **OQ-13** Default model CD-1.
- **OQ-14** Gated run approval CD-2.
- **OQ-15** NFR-029 alarms CD-4.
