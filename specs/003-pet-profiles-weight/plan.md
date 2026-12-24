# Implementation Plan: Pet profiles and weight log

**Branch**: `003-pet-profiles-weight` | **Date**: 2026-12-23 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/003-pet-profiles-weight/spec.md`, architecture v1.1 (§5, §8.3, §9, §12, §16, §17), global data model v1.4, ADR-0002, ADR-0003, ADR-0009, ADR-0013, ADR-0016, slices 000 to 002 as delivered, `iam/README.md` (size table: boundary headroom 60 dev / 95 prod characters).

> ## Owner decision C-1: DECIDED 2026-12-23, option A (alarm `pets-failed`, about USD 0.11-0.15 per env per month). T031 unblocked.
>
> 003 adds about **USD 0.01-0.05 per env per month** without a new alarm. The free tier is expired and the account already uses more than the 10 free CloudWatch alarms, so **one new alarm costs about USD 0.10 per env per month** (USD 0.20 for dev + prod).
>
> | Option              | What                                                                                                                                                                                                                                                                                                     | Extra cost per env per month       |
> | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
> | **A (recommended)** | One single-metric alarm `truffe-pet-health-<env>-pets-failed` on the `pets-failed` queue depth. Every failure path of 003 ends in that queue: photo-processing failures (EventBridge target DLQ and async-invoke failure destination) and failed pet purges (the state machine `Catch` sends a message). | ≈ **USD 0.10** + ≈ 0.01-0.05 usage |
> | B                   | No new alarm. Failures stay visible on the dashboard and in the queue, but nobody is paged. A stuck pet purge is still restarted by the daily reconciler.                                                                                                                                                | ≈ USD 0.01-0.05                    |
>
> Everything else in 003 is pay-per-use and stays at cents. Default if no answer: **A** (NFR-029 asks for alerts on failed background jobs). The rest of the slice does not wait for this decision.

## Summary

Owners create, edit, archive, reactivate and delete pet profiles with identification, passport (derived model and provisional acceptance), the French dog category and a square photo, and keep a weight log with a chart and an accessible table. The work reuses the 000-002 building blocks: platform middleware (session guard, error model, rate limits, cursor), `keys.ts`, the export/purge registry, the purge helpers, the ClamAV gate and `ScanCompleted` contract, `useUserFormat`, `useFormDraft`, `useOfflineAwareSubmit`, `FilePicker` and the UI kit. New runtime pieces: `api-pets` (19 routes), the `doc-processor` worker (first reaction to `ScanCompleted`: photos), the `pet-purge` Step Functions workflow with its worker, and one SQS failure queue without a consumer.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged).
**Primary dependencies (new)**: `sharp` (libvips, decode/resize/re-encode, metadata stripped by default; Lambda zip bundle with the `linux-arm64` prebuilt, T028), `heic-decode` (libheif compiled to WebAssembly, HEIC/HEIF decode, because the sharp prebuilt has no HEVC decoder), `file-type` (magic-byte detection), `@aws-sdk/s3-presigned-post` (presigned POST), `@aws-sdk/util-dynamodb` (made explicit: `unmarshall` of wire-format condition-failure items); web: no chart or cropper library by default (D7, D8). Executors check every library's current API in Context7 and pin versions (constitution III).
**Storage**: DynamoDB main (existing table and indexes, new items and one sparse GSI2 bucket), S3 documents (existing bucket: `uploads/<sub>/photos/<petId>/<photoId>` staging, `photos/<sub>/<petId>/<photoId>/{source,display-<rev>,thumb-<rev>}.webp`), CMK of ADR-0013.
**Testing**: Vitest per workspace (+ `aws-sdk-client-mock`), CDK assertions, Playwright (mocked network, axe, CLS), Lighthouse CI, opt-in acceptance against dev (`RUN_ACCEPTANCE=1`) including the real scanner.
**Target Platform**: AWS eu-west-1; browsers per NFR-024.
**Performance goals**: pet routes p95 ≤ 400 ms reads / ≤ 800 ms writes warm (NFR-001); photo visible ≤ 60 s after upload with a warm scanner; pet purge ≤ 15 min for 200 weights + photo on dev; LCP ≤ 2.5 s, CLS ≤ 0.1 on the new pages (NFR-002).
**Constraints**: dev DynamoDB inside the 25/25 provisioned free tier (no capacity change); boundary headroom 60/95 characters (no boundary change planned); no `Scan`; no new browser storage; CSP unchanged (`img-src` and `connect-src` already allow the documents bucket host, `style-src 'self'` forbids injected `<style>` tags); every wait has a timeout.
**Scale/scope**: 3 new Lambda functions per env (`api-pets`, `doc-processor`, `pet-purge-worker`), 1 state machine, 1 EventBridge rule, 1 SQS queue, 19 routes, 5 web pages and about 8 components.

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-048 to FR-061; US-020 to US-023; NFR-001, 002, 009, 010, 011, 012, 013, 014, 020, 021, 022, 023, 024, 029, 031, 032, 034, 035 (003 parts).

**API Gateway (HTTP API)** `truffe-pet-health-<env>-api`, JWT authorizer unchanged, no public route. New Lambda integration `api-pets` with the 19 routes of [contracts/openapi.yaml](./contracts/openapi.yaml):
`GET|POST /v1/pets`, `POST /v1/pets/identification-check`, `GET|PATCH /v1/pets/{petId}`, `PUT|DELETE /v1/pets/{petId}/identification`, `PUT|DELETE /v1/pets/{petId}/passport`, `POST /v1/pets/{petId}/status`, `POST /v1/pets/{petId}/deletion`, `POST /v1/pets/{petId}/photo/uploads`, `GET /v1/pets/{petId}/photo/uploads/{photoId}`, `PUT /v1/pets/{petId}/photo/crop`, `DELETE /v1/pets/{petId}/photo`, `GET|POST /v1/pets/{petId}/weights`, `PUT|DELETE /v1/pets/{petId}/weights/{weightId}`.
Route throttle: `POST /v1/pets/{petId}/photo/uploads` rate 2 / burst 5 (the stage default stays 10/20).

**Lambda** (all through `AppFunction`: Node 22, arm64, explicit log group 30 d, X-Ray, boundary):

| Function                                                                                                                  | Stack     | Memory / timeout                    | Trigger                                                                                                                            | Grants (least privilege)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `truffe-pet-health-<env>-api-pets`                                                                                        | Api       | 512 MB / 10 s                       | HTTP API                                                                                                                           | main: `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `TransactWriteItems`, `ConditionCheckItem` on the table and `index/GSI1`, `index/LSI1`; audit: `PutItem`; S3 documents: `PutObject` on `uploads/*/photos/*` (presigned POST signer), `GetObject` on `photos/*` (presigned GET), `DeleteObject` on `photos/*` (photo removal); KMS `GenerateDataKey`, `Decrypt` on the user-content CMK with `kms:ViaService = s3.eu-west-1.amazonaws.com`; `lambda:InvokeFunction` on `doc-processor` (crop); `states:StartExecution` on `pet-purge`; SSM `cursor-hmac-key`, `email-hmac-key` (rate-limit subject subkey, NFR-011) |
| `truffe-pet-health-<env>-doc-processor` (role name **`truffe-pet-health-<env>-doc-processor-role`**, reserved by 000 D11) | Workflows | 1,536 MB / 60 s, ephemeral 1,024 MB | EventBridge rule `scan-completed-photos` (async, 2 retries, on-failure → `pets-failed`); synchronous invoke from `api-pets` (crop) | main: `GetItem`, `UpdateItem`, `TransactWriteItems`; S3 documents: `GetObject`, `GetObjectVersion` (the read pins the `VersionId`, CR2-01), `DeleteObject`, `DeleteObjectVersion` on `uploads/*/photos/*` (the scan gate denies both read actions the same way until `scan-status=clean`; KMS decrypt is covered by the `kms:Decrypt` via S3 grant); `PutObject` + `PutObjectTagging` on `photos/*` with `s3:RequestObjectTagKeys` limited to `scan-status`; `GetObject`, `DeleteObject` on `photos/*`; KMS `GenerateDataKey`, `Decrypt` via S3                                                                                                                                                                                    |
| `truffe-pet-health-<env>-pet-purge-worker`                                                                                | Workflows | 512 MB / 60 s                       | invoked by `pet-purge`                                                                                                             | main: `Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`; audit `PutItem`; S3 documents: `ListBucket` + `ListBucketVersions` with `s3:prefix` in `photos/*`, `uploads/*`, `DeleteObject`, `DeleteObjectVersion` on `photos/*` and `uploads/*/photos/*`                                                                                                                                                                                                                                                                                                                         |
| `account-jobs` (002, changed)                                                                                             | Workflows | unchanged                           | unchanged                                                                                                                          | + `states:StartExecution`, `states:DescribeExecution` on `pet-purge` (reconciler of `PETPURGE`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `export-worker` (002)                                                                                                     | Workflows | unchanged                           | unchanged                                                                                                                          | unchanged (already reads `photos/*`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `purge-worker` (002)                                                                                                      | Workflows | unchanged                           | unchanged                                                                                                                          | unchanged (already deletes `photos/<sub>/`, `uploads/<sub>/`, `PET#` partitions)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

**Step Functions** `truffe-pet-health-<env>-pet-purge` (Standard), same shape as `account-purge`: one task per unit {`notifications`, `documents`, `trips`, `s3`, `partition`, `complete`} in sequence, each looping on a continuation token through a `Choice` (max 200 iterations per unit, then fail); `Retry` on `Lambda.TooManyRequestsException` and `States.TaskFailed` (3 attempts, backoff 2.0); `Catch` → `Fail` directly (no SQS task; the EventBridge rule on the FAILED/TIMED_OUT/ABORTED status is the single path to `pets-failed`, one message per failure, `{ kind: 'pet-purge', status, executionArn }`, CR2-03); execution timeout 1 h; logging level `ERROR`, `includeExecutionData: false`, X-Ray on. Execution name = petId (exactly-once start; a retry after a closed execution uses `<petId>-r<n>`).

**EventBridge**: rule `truffe-pet-health-<env>-scan-completed-photos` through `EnvScopedRule`: `source: ['truffe.av']`, `detail-type: ['ScanCompleted']`, `detail.env: [<env>]`, `detail.bucket: [<documents bucket name>]`, `detail.key: [{ wildcard: 'uploads/*/photos/*' }]`. Target `doc-processor` with `retryAttempts: 2`, `maxEventAge: 1 h`, dead-letter queue `pets-failed`. The processor's own async invoke config keeps `MaximumEventAgeInSeconds = 21600` (6 h): a late photo is processed safely (24 h upload TTL, newest-wins, active-pet condition), whereas a dropped event would leave the GPS-bearing original in staging for 31 days (code-review-1 decision, CR-13).

**SQS**: `truffe-pet-health-<env>-pets-failed` (SSE-SQS, 14-day retention, **no consumer**, no idle polling cost).

**S3**: no bucket change. `uploads/` already expires after 31 days (abandoned photo uploads, NFR-035); `photos/` noncurrent versions expire after 30 days (replaced or removed photos disappear within 35 days, NFR-020). The `photos/` prefix is not scanned (renditions are written clean by `doc-processor`, ADR-0009) and not gated for reads; the gate statements (000) are unchanged.

**DynamoDB**: no new table, index or capacity change ([data-model.md](./data-model.md)). One new sparse GSI2 bucket `PETPURGE`. Dev writes peak at the purge of a large pet (burst + backoff).

**CloudWatch**: option A of C-1: alarm `pets-failed` (queue `ApproximateNumberOfMessagesVisible` > 0 over 15 min → SNS alarm topic). Dashboard widgets: `api-pets` latency/errors, `doc-processor` duration/errors, `pet-purge` executions, queue depth (dashboards are already paid per dashboard; widgets are free). Structured log outcomes (`PhotoProcessed { outcome, durationMs }`, `PetPurgeUnit`) instead of custom metrics (002 D11).

**Cognito**: no change.

**IAM impact** (owner: aws-iam-security-engineer, T005 before, T033 after synth):

- **Boundary**: no change expected: `DdbItems` (`dynamodb:*Item`, `Query` on `truffe-pet-health-<env>-*`), `S3Env` (`s3:GetObject*`, `s3:PutObject*` incl. tagging, `s3:DeleteObject*`, `s3:ListBucket*`), `KmsViaService`, `SfnLambda` (`states:StartExecution`, `lambda:InvokeFunction`), `SqsSns` (`sqs:SendMessage` for the state machine role), `Events` are all there. T005 confirms against the Service Authorization Reference; `s3:ListBucketVersions` is matched by `s3:ListBucket*`.
- **CFN execution policies**: state machine, rule, queue, log groups and alarm are covered by part 2 provided the names stay under the env prefix (`truffe-pet-health-<env>-*`, `/truffe-pet-health/<env>/states/pet-purge`); the explicitly named role `truffe-pet-health-<env>-doc-processor-role` must match part 4's role-name pattern with the boundary condition (check; add the pattern if part 4 only allows `TruffePetHealth-<Env>-*` role names).
- **Bucket policy**: unchanged; the reserved `doc-processor-role` ARN already appears in the tag-write exemptions.
- **KMS key policy**: unchanged (`DenyDataKeyUseOutsideEnvRoles` matches `truffe-pet-health-<env>-*` roles); identity grants as in the table.
- **Maintainer policies**: operator: `states:StartExecution`, `states:RedriveExecution`, `states:DescribeExecution`, `states:ListExecutions` on `pet-purge`; `sqs:ReceiveMessage`/`DeleteMessage`/`GetQueueAttributes` on `pets-failed` (triage); `dynamodb:UpdateItem` on `CONFIG#app` is already covered by the dev-data operator statement (check prod: runbook step for `maxActivePets`, OQ-3). Read-only: `states:Describe*`/`List*` already cover the new machine (check).
- **Deploy policy / trust**: unchanged.

**CI/CD impact**: `ci.yml`: no new job; `lighthouserc.json` gains `/app/pets` and `/app/pets/new`; `cdk synth` now installs the `sharp` linux-arm64 package during bundling (network access, no Docker: T028/T032 prove it on the CI runner). `deploy.yml`: unchanged (the acceptance step runs the new 003 suites; they need no new variable).

**Stack deviations**: none. The `pet-purge` workflow applies ADR-0003 (multi-step job on Step Functions); `doc-processor` is the consumer foreseen by ADR-0009.

## Cost impact (owner constraint)

Prices: eu-west-1 list prices, 2026-12, to verify. The 12-month free tier is expired; only always-free offers count; dev and prod share one account (ADR-0016), so the allowances are shared.

| Item added by 003                                                            | Always-free / pricing                               | dev (≈ 20 users, ≈ 50 photos)        | prod month 1 (100 MAU, 300 pets) | prod month 12 (8,000 pets)                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------ | -------------------------------- | ------------------------------------------------------------- |
| 3 Lambda functions (+ scanner time for photos)                               | 1M requests + 400,000 GB-s/month shared             | 0                                    | 0                                | 0 (doc-processor ≈ 4.5 GB-s per photo, scanner ≈ 6 GB-s warm) |
| API Gateway HTTP API                                                         | USD 1.11 per million, no always-free                | ≈ 0.01                               | ≈ 0.02                           | ≈ 0.30                                                        |
| S3 storage (3 WebP renditions ≈ 350 KB per pet + 30-day noncurrent versions) | USD 0.023/GB-month                                  | < 0.01                               | < 0.01                           | ≈ 0.07                                                        |
| S3 requests (POST, GET, PUT, DELETE, LIST)                                   | USD 0.005 per 1,000 PUT/LIST, 0.0004 per 1,000 GET  | < 0.01                               | < 0.01                           | ≈ 0.05                                                        |
| KMS via S3 (bucket key)                                                      | 20,000 requests/month free                          | 0                                    | 0                                | 0                                                             |
| Step Functions Standard `pet-purge`                                          | 4,000 transitions/month free                        | 0                                    | 0                                | 0 (≈ 15 transitions per deletion)                             |
| EventBridge rule on `ScanCompleted`                                          | matching free; events already published by 000      | 0                                    | 0                                | 0                                                             |
| SQS `pets-failed` (no consumer)                                              | 1M requests/month free                              | 0                                    | 0                                | 0                                                             |
| DynamoDB                                                                     | dev inside 25/25 provisioned; prod on-demand        | 0                                    | < 0.01                           | ≈ 0.10                                                        |
| CloudWatch Logs (3 log groups + SFN, 30 d)                                   | 5 GB ingestion free per account                     | < 0.01                               | < 0.01                           | ≈ 0.02                                                        |
| **CloudWatch alarm `pets-failed` (option A of C-1)**                         | above the 10 free alarms: USD 0.10 per alarm metric | **0.10**                             | **0.10**                         | **0.10**                                                      |
| **Total added**                                                              |                                                     | **≈ USD 0.11-0.15** (B: ≈ 0.01-0.05) | **≈ USD 0.12-0.15**              | **≈ USD 0.65**                                                |

No fixed-price resource, no new paid service. Future cost triggers: photo storage grows with pets (≈ USD 0.01 per 1,000 pets per month).

### Design decisions recorded for 003

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                   | Rationale                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| D1  | **One HTTP Lambda `api-pets`** for pets, identification, passport, photo and weights (architecture §5 context `pets`), with `@middy/http-router` and the `route()` options of 002.                                                                                                                                                                                         | fewer cold starts; one least-privilege role                                                                          |
| D2  | **Deterministic create ids** from a required `Idempotency-Key` (CL-02) instead of Powertools Idempotency.                                                                                                                                                                                                                                                                  | no new persistence layer or `IDEMP#` writes; same pattern as the import confirmation (global model §9)               |
| D3  | **Ownership and owner context are never cached** (`platform/ownership.ts`, `platform/owner-context.ts`): `GetItem META` per request (strongly consistent on writes) and `GetItem PROFILE` projection `timeZone, homeCountry` where a rule needs them. `CONFIG#app` limits are cached 60 s and **re-read uncached before any refusal** (`withFreshLimit`).                  | 002 lesson: a cached deny outlives the change that lifts it (a just-created pet, a raised limit, a new home country) |
| D4  | **Wire-format condition failures**: one helper `platform/ddb-errors.ts` (`conditionFailedItem(err)`, `cancellationItems(err)`) unmarshalls `Item` from `ConditionalCheckFailedException` and `TransactionCanceledException.CancellationReasons[]`; 002's `exports.ts` parser moves there. Every 409 with a current item goes through it.                                   | 002 lesson (PR #29)                                                                                                  |
| D5  | **Photo pipeline in a separate worker `doc-processor`** with the reserved role name, reacting to `ScanCompleted` filtered on env, bucket and key wildcard; crop adjustments call it synchronously. `sharp` stays out of `api-pets` (cold start, NFR-001). 006 adds its document branch to the same function.                                                               | ADR-0009 contract; architecture §5                                                                                   |
| D6  | **Crop**: the client picks the square on a local preview when the browser can decode the file (JPEG, PNG, WebP; HEIC on Safari) and sends `{ left, top, size }` fractions with the upload; otherwise the processor centre-crops and the profile offers "Adjust crop" on the sanitised `source` rendition.                                                                  | HEIC is not decodable in Chrome/Firefox; one server pipeline for every format                                        |
| D7  | **Cropper**: a small in-house component on the design-system (square frame, pointer drag and pinch, plus native range inputs for zoom and position, so keyboard and screen readers work). A library (`react-easy-crop`) may replace it only if Context7 confirms it works without injected `<style>` (CSP `style-src 'self'`) and meets the keyboard criteria.             | CSP and WCAG constraints; small code                                                                                 |
| D8  | **Weight chart**: hand-written SVG (`<polyline>`/`<circle>`, time-proportional axis, ≤ 150 lines), no chart library; the accessible table is the primary data view. `d3-scale` only if the executor needs tick computation (≈ 6 KB gzip, lazy chunk).                                                                                                                      | no injected styles, small lazy chunk, LCP budget                                                                     |
| D9  | **Pet deletion by Step Functions `pet-purge`** + `pet-purge-worker`, with the generic purge helpers extracted from 002's `purge-worker` into `platform/partition-purge.ts` (behaviour unchanged, 002 tests stay green). Units for 004/006/010 are named now and are no-ops until their slice registers them. The 002 daily reconciler also restarts stale `PETPURGE` pets. | API timeout 10 s; a large pet partition takes minutes at 8 WCU in dev; one tested deletion engine                    |
| D10 | **Status hook** `pets/hooks.ts#onPetStatusChanged` and **pet guard** `platform/ownership.ts#loadOwnedPet(sub, petId, { requireActive })` are the extension points for 004 (FR-099) and 005 (records read-only).                                                                                                                                                            | FR-054 split across slices without re-work                                                                           |
| D11 | **Photo URLs**: presigned GET valid 30 minutes from a signing time rounded down to the quarter hour (stable URL within the quarter, so the browser HTTP cache reuses it, and at least 15 minutes left at any moment), `ResponseCacheControl: private, max-age=900`. No CloudFront path for user content.                                                                   | NFR-002 without public objects                                                                                       |
| D12 | **No new browser storage**: drafts through `useFormDraft` (`truffe.draft.*`); object URLs for previews only in memory; no SW runtime caching of API or S3. The privacy policy (versioned legal text) is not touched.                                                                                                                                                       | 002 lesson; no re-acceptance campaign                                                                                |
| D13 | **Provisional rules**: tattoo cut-off, passport transition date and legacy end date in `packages/shared/src/pets/rule-params.ts` with the A-05 values, a `provisional: true` flag and a UI note "rule being verified" until 009 publishes the catalogue; 009/010 swap the source.                                                                                          | FR-049/FR-050 need a status now; A-05 forbids treating these values as verified                                      |
| D14 | **Lazy pages and reserved space** (CL-19): routes `/app/pets`, `/app/pets/new`, `/app/pets/:petId`, `/app/pets/:petId/edit`, `/app/pets/:petId/weight` are lazy chunks; `PetAvatar` has fixed square dimensions and a species placeholder; skeletons match the final size.                                                                                                 | NFR-002 budgets                                                                                                      |
| D15 | **Only active pets count** toward the limit; `COUNTERS.activePets` is maintained in the same transactions as create, status change and deletion; `petsTotal` (support view, 002) is decremented by the purge `complete` unit.                                                                                                                                              | FR-057; data model §9                                                                                                |

## Constitution Check

_GATE: must pass before Phase 0 research. Re-checked after Phase 1 design._

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" maps 14 FRs, 4 USs and 18 NFRs.
- [x] Default AWS serverless stack (Principle X): HTTP API, Lambda, DynamoDB, S3, Step Functions, EventBridge, SQS, CDK. No deviation.
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T005 (pre-check, maintainer policies) and T033 (post-synth reconciliation, size table, changelog).
- [x] Authorizer + in-handler authorization on every route; Zod at boundaries: all 19 routes on the JWT authorizer, session guard, `loadOwnedPet` (404 on mismatch), schemas in `packages/shared/src/api/pets.ts`; `doc-processor` validates the event with `ScanCompletedEventSchema` and re-checks the owner from the key against the items.
- [x] No `Scan`; keys match data-model.md: GetItem/Query/TransactWrite/BatchWrite only; jobs use the GSI2 `PETPURGE` bucket.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): ≈ USD 0.01-0.15 per env per month (C-1); no event source mapping, no always-on resource.
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: functions, role, state machine, rule, queue, alarm and log groups follow the 000 helpers.
- [x] Accessibility (Principle XIV): axe in Vitest and Playwright on every 003 screen, keyboard-operable cropper and chart alternatives, 44 px targets, no colour-only information.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: server-generated S3 keys, presigned POST without tagging, scan gate unchanged, magic-byte check and re-encoding, metadata stripped, no public object, no PII in logs, audit of deletions.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/003-pet-profiles-weight/
├── spec.md
├── plan.md                    # this file
├── data-model.md
├── contracts/openapi.yaml
├── tasks.md
└── checklists/requirements.md
```

### Source Code (repository root; new files marked +, changed files marked ~)

```text
packages/shared/src/
├── model/keys.ts                          ~ PetPhotoUpload, keys.petPhotoUpload, SK_PREFIX.photoUpload, gsi2.petPurgePending,
│                                            s3Keys.petPhoto*, TTL_SECONDS.petPhotoUpload, DATA_REGISTRY (Pet.files, PetPhotoUpload)
├── api/pets.ts                            + Zod mirrors of contracts/openapi.yaml
├── pets/species.ts                        + SPECIES_CAPABILITIES (FR-058)
├── pets/identification.ts                 + normalise, isoCompliant, tattooEuStatus (FR-049, FR-052)
├── pets/passport.ts                       + deriveModel, passportStatus (FR-050)
├── pets/rule-params.ts                    + provisional A-05 parameters (D13)
├── pets/limits.ts                         + defaults (20 pets, 1,000 weights, 10 MB, rate limits), PETS_RATE_SCOPES
├── pets/audit-actions.ts                  + pets.pet.deletion.requested, pets.pet.deleted (merged into AuditAction)
├── pets/photo.ts                          + allowed types, crop schema, rendition sizes, upload states
├── errors.ts                              ~ LIMIT_REACHED, RESOURCE_READ_ONLY
├── identity/audit-actions.ts              ~ merge PetsAuditAction
├── index.ts                               ~ exports
└── i18n/{fr,en}/pets.json                 + namespace; ~ errors.json, common.json (nav)

services/api/src/
├── platform/ddb-errors.ts                 + wire-format condition-failure items (D4)
├── platform/ownership.ts                  + loadOwnedPet (D3, D10)
├── platform/owner-context.ts              + readOwnerContext (timeZone, homeCountry; uncached)
├── platform/app-config.ts                 + CONFIG#app reader, 60-s cache, withFreshLimit (D3)
├── platform/partition-purge.ts            + deleteKeys, purgePartition, deleteS3Prefix (moved from purge-worker, D9)
├── platform/deterministic-id.ts           + idFromIdempotencyKey (D2)
├── account/purge-worker.ts                ~ imports the moved helpers (no behaviour change)
├── account/exports.ts                     ~ uses platform/ddb-errors.ts
├── account/export-worker.ts               ~ skips pets in `deleting`
├── account/jobs.ts                        ~ reconcilePhase also restarts stale PETPURGE pets
├── pets/handler.ts                        + router (19 routes)
├── pets/pets.ts                           + list, create, get, patch
├── pets/identification.ts                 + PUT/DELETE identification, identification-check
├── pets/passport.ts                       + PUT/DELETE passport
├── pets/status.ts                         + status change
├── pets/deletion.ts                       + deletion request + StartExecution
├── pets/hooks.ts                          + onPetStatusChanged registry (no-op until 004)
├── pets/photo-routes.ts                   + upload presign, upload status, crop, remove
├── pets/photo-urls.ts                     + presigned GET with rounded signing time (D11)
├── pets/weights.ts                        + list, add, edit, delete
├── pets/view.ts                           + PetDetail/PetSummary mappers, derived statuses, warnings
├── pets/pet-purge-worker.ts               + units notifications|documents|trips|s3|partition|complete
└── doc-processor/{handler,photo,image}.ts + ScanCompleted + crop dispatcher, photo pipeline, sharp/heic-decode/file-type
services/api/test-fixtures/photos/         + fixtures (README with provenance)

apps/web/src/
├── api/pets.ts                            + query hooks, upload helper with bounded polling
├── pets/routes.ts                         + lazy route definitions; ~ app/routes.tsx, app/Layout.tsx (nav), pages/AppPlaceholder.tsx (link)
├── pets/PetListPage.tsx                   + active and archived lists
├── pets/PetFormPage.tsx                   + create and edit (profile, identification, passport, category, photo)
├── pets/PetProfilePage.tsx                + view, derived statuses, status actions, delete, photo
├── pets/WeightPage.tsx                    + chart, ranges, table, add/edit/delete
├── pets/components/*                      + IdentificationFields, PassportFields, PhotoField, DeletePetDialog, WeightChart, WeightTable, WeightForm
├── components/ui/{ImageCropper,PetAvatar,SegmentedControl,ConfirmByTyping}.tsx  + design system (props only)
└── styles/pets.css                        + page styles

infra/
├── lib/constructs/app-function.ts         ~ roleName, nodeModules (sharp linux-arm64)
├── lib/constructs/pets.ts                 + doc-processor, pet-purge worker + state machine, rule, queue
├── lib/stacks/api-stack.ts                ~ api-pets + routes + throttle + grants
├── lib/stacks/workflows-stack.ts          ~ Pets construct; account-jobs grant
├── lib/stacks/observability-stack.ts      ~ pets-failed alarm (C-1) + widgets
└── test/**                                ~ assertions

iam/                                       ~ maintainer policies, README changelog and size table (CFN part 4 if needed)
tests/
├── contract/openapi-003.test.ts           + Zod <-> OpenAPI, router <-> contract
├── acceptance/cross-account/registry.ts   ~ 19 entries
├── acceptance/pets/*.acceptance.test.ts   + US-020..US-023 on dev
└── e2e/pets*.spec.ts                      + mocked UI flows, axe, CLS, 320 px
lighthouserc.json                          ~ /app/pets, /app/pets/new
docs/architecture/{architecture,data-model}.md ~ photo keys, pet purge, PETPURGE, v1.5
docs/runbooks/pets.md                      + pet-purge redrive, limits change, failed-queue triage
```

### Configuration (`infra/config`)

No new per-env setting. Constants in code: `doc-processor` 1,536 MB / 60 s; `pet-purge` timeout 1 h; route throttle rate 2 / burst 5 on photo uploads. `maxActivePets` and `maxWeightEntriesPerPet` are runtime config (`CONFIG#app`), defaults in `packages/shared/src/pets/limits.ts`.

### Stack outputs

`PetPurgeStateMachineArn`, `DocProcessorFunctionName`, `PetsFailedQueueUrl` (Workflows) for the runbook and the acceptance tests.

## Changes to slices 000 to 002 (all additive, recorded for the reviewers)

| Area                               | Change                                                               | Why                                                   |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `account/purge-worker.ts`          | helpers moved to `platform/partition-purge.ts`                       | reuse by `pet-purge-worker` (D9); 002 tests unchanged |
| `account/exports.ts`               | wire-format parser moved to `platform/ddb-errors.ts`                 | single helper (D4)                                    |
| `account/export-worker.ts`         | skip `Pet.status = deleting` pets; `Pet.files` source exported       | CL-21                                                 |
| `account/jobs.ts` `reconcilePhase` | also queries GSI2 `PETPURGE` older than 1 h and restarts `pet-purge` | CL-12                                                 |
| `keys.ts`                          | new entity, keys, registry entries                                   | CL-21                                                 |
| `errors.ts`                        | `LIMIT_REACHED`, `RESOURCE_READ_ONLY`                                | CL-03, CL-11                                          |
| `AppFunction`                      | `roleName`, `nodeModules`                                            | D5                                                    |
| app shell                          | nav item "My pets", `/app` placeholder link                          | US-020                                                |

## Risks

| #   | Risk                                                                    | Mitigation                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-1 | `sharp` native binary bundling for linux-arm64 from Windows/x64 runners | install `@img/sharp-linux-arm64` with `npm install --os=linux --cpu=arm64` in the bundling command hooks (T028), synth test checks the asset contains it, dev smoke processes a photo; fallback: Lambda layer built in CI |
| R-2 | HEIC decode time and memory (12 MP photo ≈ 48 MB RGBA)                  | 1,536 MB, `limitInputPixels` 50 MP, dimension check before decode, timeout 60 s                                                                                                                                           |
| R-3 | Cold scanner (20-40 s) makes the photo appear late                      | client polls every 2 s for at most 120 s, then a calm message; the profile shows the photo when ready                                                                                                                     |
| R-4 | HEIC test fixture with GPS needs a HEIC encoder                         | T012 builds it with libheif `heif-enc` or macOS `sips` + `exiftool` and commits it with provenance; no real personal photo (OQ-8)                                                                                         |

## Complexity Tracking

Empty: no constitution violation.

## Open questions for the owner (also in the return message)

**Owner decision (blocks T031 only)**

- **C-1**: alarm `pets-failed` (option A, ≈ USD 0.10 per env per month) or none (option B). Default A.

**Non-blocking product questions (defaults applied, change later without re-design)**

- **OQ-1**: legacy passport acceptance boundary: accepted on dates **before** 2028-01-01 (default), or including that day? 009/010 settle it with reference cases (NFR-028).
- **OQ-2**: until the rules catalogue is verified (A-05, 009), the tattoo and passport statuses are shown with "rule being verified" (default). Alternative: hide them until 009.
- **OQ-3**: FR-057 "administrator-configurable": no admin screen exists for this limit (FR-197 covers AI limits only). Default: operator runbook on `CONFIG#app` (CloudTrail records it). Alternative: add the pet limit to the 008 configuration screen.
- **OQ-4**: one passport per pet in the MVP (default); keep a history of replaced passports later?
- **OQ-5**: cap of 1,000 weight entries per pet (default; about 19 years of weekly weighing).
- **OQ-6**: archived pets read-only in full (profile, identification, passport, photo, weights) until reactivated (default), or keep the profile notes editable?
- **OQ-7**: the Service-Public page for the dog category: technical-writer verifies the URL (T040); the owner confirms it is the page wanted.
- **OQ-8**: HEIC test fixture: synthetic image produced on a Mac or with libheif (default). Only if no encoder is available, the owner provides one synthetic HEIC with fake GPS data (never a personal photo).

**Blocking product questions**: none.
