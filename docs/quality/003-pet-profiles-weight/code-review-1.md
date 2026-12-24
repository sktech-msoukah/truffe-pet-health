# Code review 1: 003 pet profiles and weight log (T038)

- **Task**: T038 [NFR-009] [NFR-013], code review of the whole slice
- **Scope**: `git diff origin/main...HEAD` on branch `003-pet-profiles-weight` (5 commits, waves 0-4, 162 files, +20,366 / -203)
- **Reviewer**: code-reviewer (Opus), 2026-12-24
- **Checked against**: plan.md D1-D15 and "AWS Architecture Impact", tasks.md "Global rules (all tasks)" and "Wave 4 inputs", data-model.md section 8 (F-01 to F-21), CL-13, CL-20, `iam-reconciliation.md`

## Verdict: CHANGES_REQUESTED

The slice is well built and follows the plan closely. Two findings block approval:

- **CR-01 (High)**: personal data reaches CloudWatch Logs through the error objects of 5xx responses (CL-20).
- **CR-02 (Medium)**: the synchronous crop route has no rate limit, and each call runs a 1,536 MB Lambda.

Everything else is Low or Info and can be fixed in the same round or later.

| Severity | Count | IDs |
|---|---|---|
| High | 1 | CR-01 |
| Medium | 1 | CR-02 |
| Low | 10 | CR-03 to CR-12 |
| Info / decision | 1 | CR-13 (doc-processor `maxEventAge` 6 h: **keep it**) |

## Focus checklist

| Focus point | Result | Evidence |
|---|---|---|
| No cached deny (D3) | Pass, one Low nuance | `platform/ownership.ts:107-127`: `ConsistentRead: true`, no cache (F-03). `platform/owner-context.ts:223-243` has no cache. `platform/app-config.ts:185-192`: `withFreshLimit` re-reads before it refuses. Create, reactivation and weight cap refusals all go through it (`pets/pets.ts:430`, `pets/status.ts:128`, `pets/weights.ts:270`). The list view's display of the limit comes from the cache (CR-09) |
| Wire-format helper (D4) for every condition-failure item | Pass | Every read of `Item` or `CancellationReasons` goes through `platform/ddb-errors.ts` (`conditionFailedItem`, `cancellationReasons`). A grep of the slice finds no direct parse outside the helper. 002's `exports.ts` now uses it (`account/exports.ts`) |
| No Scan, no PartiQL | Pass | No `ScanCommand` or `ExecuteStatement` in the slice. `PETS_TABLE_ACTIONS` (`infra/lib/stacks/api-stack.ts`) has no Scan |
| No PII in logs (CL-20) | **Fail** (CR-01) | Explicit log calls carry ids, statuses and counts only. Error objects logged on 5xx carry item contents |
| Bounded waits and loops | Pass, Low nuances | Query loops are capped at 10 pages (`pets.ts:83`, `weights.ts:126`). Transactions use 3 or 5 attempts. The client poll is capped by count and time (`apps/web/src/api/pets.ts:444-460`). The state machine allows ≤ 200 iterations per unit and 1 h per execution. The reconciler is capped at 20 pages and 20 restarts. The native install has a 300 s timeout. See CR-07 (no backoff) and CR-08 (iteration cap off by one, timeout not reported) |
| Lazy routes (D14) | Pass | `apps/web/src/pets/routes.ts`: five `lazy` routes with dynamic `import()`, registered in `app/routes.tsx` |
| Idempotency and If-Match | Pass | Create ids are deterministic (`pets.ts:296`, `weights.ts:206`). Replays are detected before the counter reason is read (F-10, `pets.ts:418`, `weights.ts:258`). `If-Match` is required on PATCH, status, weight PUT and DELETE, identification and passport DELETE, and optional on create-or-replace PUTs (`pets/common.ts:103-120`). Version conditions sit in the same write as the change |
| F-04: `petsTotal` decrement in the same transaction as the final META delete | Pass | `pets/pet-purge-worker.ts:112-150`: `[Delete META attribute_exists AND status = deleting, Update COUNTERS ADD petsTotal -1]` with no `> 0` condition. A failed META condition means a retry, which returns with nothing written. `complete` writes only the audit (`:185-197`) |
| Photo pipeline: staging deleted | Pass, Low nuance | The staging object is deleted on every outcome: gone (`doc-processor/photo.ts:280`), rejected (`:196`), ready (`:334`). See CR-06 (the object version is kept) |
| Photo pipeline: metadata stripped | Pass | `doc-processor/image.ts`: raw RGBA decode with `.rotate()` and sRGB, no `withMetadata` or `keepExif`. Every rendition is re-encoded from raw pixels (`:150-173`) |
| Photo pipeline: 70 s takeover | Pass | `PHOTO_TIMING.processingTakeoverSeconds = 70` (`packages/shared/src/pets/photo.ts`). The condition `processing AND processingStartedAt < now - 70 s` is at `doc-processor/photo.ts:137`. A fresh `processing` item throws `PhotoInProgressError`, so Lambda retries (F-06) |
| Presigned POST conditions | Pass | `pets/photo-routes.ts:90-104`: exact bucket and key (library), pinned `Content-Type` field plus an `eq` condition, `content-length-range 1..10,485,760`, 600 s expiry, no tagging or ACL field. A tagged POST is also denied by the `ScanGateDenyPutObjectWithTags` statement. The bucket policy has no SSE header condition (default SSE-KMS), so no SSE field is needed |
| IAM least privilege (infra) | Pass, Low nuance | Statements use literal ARNs and exact prefixes. The doc-processor tagged put is limited to `s3:RequestObjectTagKeys = scan-status`. api-pets invokes only `doc-processor` and starts only `pet-purge`. `DescribeExecution` is limited to `pet-purge:*` executions. See CR-06 (`s3:DeleteObjectVersion` granted but unused) |

## Issues

### High

#### CR-01. Pet names, notes, identification numbers and weight notes can be logged through 5xx error objects (CL-20, NFR-014)

- **Where**: `services/api/src/platform/middleware/error-handler.ts:24` logs `{ error }` for every 5xx response. Powertools Logger 2.37 `formatError` copies every enumerable property of the error and formats `cause` the same way, recursively (`node_modules/@aws-lambda-powertools/logger/lib/esm/formatter/LogFormatter.js:37-53`). That includes `CancellationReasons[].Item` of a `TransactionCanceledException` and `Item` of a `ConditionalCheckFailedException`. These items are the `ALL_OLD` images the 003 code asks for: `name`, `notes`, `breed`, `colour`, the identification `number`, the weight `note`.
- **003 paths that reach it**:
  - `pets/common.ts:160-161` (`transact`) and `pets/weights.ts:185` (`transact`) wrap the cancellation as `ServiceUnavailableError({ cause: err })`. Take a cancellation that mixes a `ConditionalCheckFailed` META or IDENT reason (with its item) and a `TransactionConflict` reason. A concurrent double submit of the same create can produce exactly that. After 3 attempts the result is a 503, and the log line holds the pet's name and notes.
  - `pets/deletion.ts:274` and `:280` rethrow the raw cancellation after 3 attempts, which gives a 500. Its first reason carries the META item with the name.
  - `pets/status.ts:94` rethrows the raw cancellation, which gives a 500. The META item can be in it.
- **Fix**: sanitise at the platform level so that every route is covered, not only the 003 ones. Two options:
  - In `errorHandler`, log only `name`, `message`, `$metadata.httpStatusCode` and the reason `Code`s.
  - Use a custom Powertools `LogFormatter` whose `formatError` drops `Item`, `CancellationReasons[].Item` and `Attributes`.

  Then map the raw rethrows in `deletion.ts` and `status.ts` to `ServiceUnavailableError`, as F-10 asks ("then 503, never 404/409"). Add a test that a 503 built from a wire-format cancellation with a `name` attribute logs no `name` value.
- **Owner**: backend-developer

### Medium

#### CR-02. `PUT /v1/pets/{petId}/photo/crop` has no rate limit (NFR-011, NFR-031)

- **Where**: `services/api/src/pets/photo-routes.ts:214-215` (`route({ schemas })` with no `rateLimit`). Each call is a synchronous invoke of `doc-processor`: 1,536 MB, decode and render of a 2,048 px source, about 1-3 GB-s per call.
- **Impact**: only the stage default throttle (10 rps, burst 20) bounds the route. One authenticated user looping on it could use up the shared 400,000 GB-s always-free Lambda allowance in a few hours. The upload route has `pet-photo-sub` and `pet-photo-ip`, but the crop route, which costs as much or more per call, has neither.
- **Fix**: apply `PHOTO_UPLOAD_RATE_LIMITS`, or a dedicated `pet-crop-sub` scope (for example 60/h), to `putPhotoCrop`. If a new scope is added, record it in data-model §2.8. Add a test in `photo-routes.test.ts`.
- **Owner**: backend-developer (scope wording: dynamodb-data-modeler if a new scope is added)

### Low

#### CR-03. Crash-recovery branch never deletes the previous photo folder (F-08, NFR-020)

- **Where**: `services/api/src/doc-processor/photo.ts:320-333`. Take an attempt that crashes after the META switch and before the cleanup. Its retry gets `alreadyApplied: true` from `applyToPet`, skips the `previous-photo` deletion, and goes on to `ready`. The previous `photoId` folder keeps **current** objects, which the noncurrent lifecycle never removes. Only a pet or account purge removes them.
- **Fix**: in the `alreadyApplied` case, find the previous folder another way. One option is to store `previousPhotoId` and `previousPhotoRev` on the `PetPhotoUpload` item before the META update. Another is to accept the gap and record it as a known residual in data-model §3.
- **Owner**: backend-developer

#### CR-04. HEIC dimension check relies on a byte search for `ispe` (NFR-009, "pixel bomb rejected without decoding")

- **Where**: `services/api/src/doc-processor/image.ts:74-87` and `:100-106`. The check takes the largest `ispe` box found anywhere in the buffer. A crafted HEIF whose `ispe` boxes understate the coded size passes the check and is decoded in full by `heic-decode`. The post-decode `assertPixels` then runs too late to prevent an out-of-memory crash at 1,536 MB.
- **Impact**: the uploader can only hurt their own uploads: one invocation fails, there are 2 retries, the event lands in `pets-failed` and the alarm fires. The 20/h rate limit bounds it. This is not a confidentiality issue.
- **Fix**: read the dimensions through the parsed item properties, for example libheif's handle `width` and `height` before `decode`. Another option is to refuse HEIC files above a byte-size ratio. Add a crafted fixture test. Track it for the T040 security review.
- **Owner**: backend-developer

#### CR-05. Weight edit does not re-check the pet status in the write (FR-054)

- **Where**: `services/api/src/pets/weights.ts:315-343`. The route checks `loadOwnedPet(..., { requireActive: true })`, then runs an `UpdateItem` on `WEIGHT#` whose condition does not involve META. A pet archived between the two calls can still have a weight edited. Add (003-J) and delete (003-K) do not have this gap: they are transactions with a `META status = active` condition.
- **Fix**: use a two-item transaction (`ConditionCheck` META `status = active AND ownerId = :sub` plus `Update WEIGHT#`), or accept the race and record it. The transaction costs 2× WCU (F-09 logic), so accepting it with a note in data-model §4 is reasonable.
- **Owner**: backend-developer (decision: dynamodb-data-modeler)

#### CR-06. Staging objects are deleted without `VersionId`, and `s3:DeleteObjectVersion` is granted but unused (NFR-013, NFR-021)

- **Where**: `services/api/src/doc-processor/photo.ts:83-84` (`DeleteObjectCommand` without `VersionId`, used at `:196`, `:280` and `:334`). The grant is in `infra/lib/constructs/pets.ts:156-160`.
- **Impact**: the original upload, with its EXIF and GPS, stays as a noncurrent version until the `uploads-expire` noncurrent rule removes it about 1 day later (`buckets.ts:55`). That is acceptable, but the grant either should be used or should not exist.
- **Fix** (preferred): delete the staging object by `VersionId`, taken from the `ScanCompleted` detail if it carries one, or from a `HeadObject`. The GPS-bearing original then disappears at once, and the grant is justified. Otherwise remove `s3:DeleteObjectVersion` from the doc-processor role and from the plan table.
- **Owner**: backend-developer (code) and aws-infrastructure-engineer (grant)

#### CR-07. Retry loops without backoff, and raw errors instead of 503

- **Where**:
  - `services/api/src/pets/pet-purge-worker.ts:113-143`: 5 immediate attempts with no sleep.
  - `services/api/src/pets/status.ts:88-94`: 3 immediate attempts.
  - `services/api/src/pets/deletion.ts:273-275`: an immediate `continue`.
- **Impact**: under `TransactionConflict` or throttling, the retries fire within milliseconds and are likely to fail for the same reason. `common.ts#transact` and `weights.ts#transact` already do jittered backoff.
- **Fix**: reuse `common.ts#transact`, or add the same jittered backoff, in `status.ts` and `deletion.ts`. In the worker, add a short backoff; the Step Functions retry stays as the outer bound. Together with CR-01, end in `ServiceUnavailableError`.
- **Owner**: backend-developer

#### CR-08. `pet-purge`: iteration cap allows 201 calls, and an execution timeout is not reported to `pets-failed`

- **Where**: `infra/lib/constructs/pets.ts:295-317`. The counter starts at 0, and the first call is not counted when `count >= 200` is checked. A unit therefore runs 201 calls, against the constant's doc "the first one included". The 1 h timeout at `:334` has no `Catch` (an execution-level timeout cannot be caught). A timed-out purge sends no `pets-failed` message and does not trigger the C-1 alarm. Only the daily reconciler restarts it after more than 1 h.
- **Fix**: either init `count` at 1 or compare with `MAX_UNIT_ITERATIONS - 1`, then align `pets.test.ts`. For the timeout, add a CloudWatch alarm on `ExecutionsTimedOut` and `ExecutionsFailed` of `pet-purge` (one alarm, about USD 0.10 per month, owner decision like C-1), or document that the reconciler is the only safety net in the T041 runbook.
- **Owner**: aws-infrastructure-engineer (alarm decision: owner, see C-1)

#### CR-09. Pet list reports the limit from the 60 s cache (D3 spirit)

- **Where**: `services/api/src/pets/pets.ts:127`, `:134` and `:171`. `limits.maxActivePets` comes from `getAppLimits()` (cached), and the UI disables "Add a pet" at the limit (T023). For up to 60 s after an operator raises the limit, the list shows a refusal that the server would no longer make.
- **Fix**: when `active.length >= cached max`, re-read with `getAppLimits({ fresh: true })` before answering. This costs one extra 1 RCU read, and only at the limit.
- **Owner**: backend-developer

#### CR-10. Presigned GET validity is 30 min, while CL-13 and D11 say 15 min

- **Where**: `services/api/src/pets/photo-urls.ts:305-307`. `URL_VALIDITY_SECONDS = 1,800` from the rounded signing time, so a URL stays valid 15-30 min from the moment it is issued.
- **Assessment**: the design is sound. Without the doubling, a URL issued late in a quarter hour would expire almost at once. The difference from the spec is not recorded, though.
- **Fix**: add one line to plan D11 and CL-13 ("valid 15-30 min: 30 min from the rounded signing time"). No code change.
- **Owner**: se-architect

#### CR-11. Duplicate check ignores `UnprocessedKeys`

- **Where**: `services/api/src/pets/identification.ts:83-96`. Under throttling, `BatchGetItem` can return fewer names, and the duplicate warning silently omits pets (FR-052).
- **Fix**: retry `UnprocessedKeys` once or twice with backoff (bounded), or fall back to listing the petIds without names.
- **Owner**: backend-developer

#### CR-12. The native module install does not verify tarball integrity

- **Where**: `infra/scripts/install-native-modules.mjs`. It runs `npm install name@<locked version>` without a lockfile, so the `integrity` hash recorded in the root `package-lock.json` is not checked for `sharp`, `@img/sharp-linux-arm64` or `@img/sharp-libvips-linux-arm64`. Mitigations are in place: exact version pin, `--ignore-scripts`, the registry's version immutability, and a 300 s timeout.
- **Fix**: after the install, compare the `dist.integrity` of the installed packages (from `npm view` or the temp lockfile) with the root lockfile entries for the same names, and fail the synth on a mismatch. Another option is to write a temp `package-lock.json` holding those entries and run `npm ci --os=linux --cpu=arm64`.
- **Owner**: aws-infrastructure-engineer (CI angle: cicd-github-actions-engineer)

### Info: decision on the IAM reconciliation open point

#### CR-13. doc-processor async invoke `maxEventAge` 6 h: **acceptable, keep 6 h**

- **What it governs**: `infra/lib/constructs/pets.ts:149-153` sets `MaximumEventAgeInSeconds` 21,600 on the `EventInvokeConfig`. This applies only to **asynchronous** invocations, which here means the `ScanCompleted` events after EventBridge has handed them to Lambda. It does **not** apply to the crop path, which is a synchronous `RequestResponse` invoke (`photo-routes.ts:199`). The EventBridge target's `maxEventAge: 1 h` (`:194`), which the plan fixes, bounds a different stage: EventBridge retrying a refused `Invoke` call.
- **Why 6 h is the better value here**:
  1. **Privacy**: if an event is dropped to `pets-failed` (which has no consumer), nothing deletes its staging object, and the GPS-bearing original stays until the 31-day `uploads-expire` lifecycle. If the same event is processed late, within 6 h, the processor deletes the staging object at once. A longer delivery window therefore keeps less raw data.
  2. **Safety of late processing**: the late path is already covered. A `PetPhotoUpload` TTL of 24 h is ≫ 6 h + 1 h (F-15 still holds). Newest-wins on `photoRequestedAt` (F-07) stops a late event from replacing a newer photo. The META condition `status = active AND ownerId` refuses a late event for an archived pet, and the missing-item branch (`gone`) handles a deleted pet.
  3. **Throttling resilience**: dev and prod share one account (ADR-0016), so the account-level concurrency is shared. Throttling is the main reason an accepted async event waits, and 6 h lets it ride out a burst without manual triage.
  4. **The global rules are still met**: the wait is bounded at about 7 h end to end. Function errors are still retried only twice (≈ 3 min) before `pets-failed`, so real failures still reach the C-1 alarm quickly.
- **Trade-off accepted**: an event stuck in throttling only surfaces in `pets-failed` after 6 h.
- **Action** (docs only): se-architect adds one sentence to the plan's Lambda table or EventBridge paragraph, and to architecture §9: "async invoke config: 2 retries, max event age 6 h (throttling window; late delivery is safe, see F-07/F-15)". aws-infrastructure-engineer adds an assertion on `MaximumEventAgeInSeconds: 21600` in `infra/test/constructs/pets.test.ts` if there is none.
- **Owner**: se-architect (doc), aws-infrastructure-engineer (test)

## Positive patterns

- A single D4 helper is used everywhere, including the F-10 retryable-reason classification (`hasRetryableCancellation`). The META reason is evaluated before the COUNTERS reason, so a replay at the limit is a replay.
- `withFreshLimit` is used for every refusal. Ownership is consistent and never cached. The owner context is never cached.
- F-04, F-06, F-07, F-08 and F-11 are implemented as amended: one transaction for the final delete, the 70 s takeover, `photoRequestedAt` kept on removal, explicit folder deletes, and `Id26` validation in the key builders and `parseStagingKey`.
- The `ScanCompleted` consumer re-checks env, bucket and exact key shape, and treats the EventBridge pattern only as a coarse filter. Keys are never logged.
- Least-privilege IAM: literal ARNs and the tag-key condition on the tagged put. The explicit doc-processor role keeps the `ServiceRole` construct id, so the existing nag registry entries still apply. There is no cross-stack token (deterministic names).
- The web side adds no new browser storage. Drafts go only through `useFormDraft`, which a test asserts.
- The client poll has a count cap, a time cap and an `AbortSignal`.

## Validation

- **Gates reported by the orchestrator** (not re-run here, per the machine-load rule): format, lint and typecheck clean; tests shared 354, api 1,066, web about 450, infra 695 + 118; `synth` dev and prod clean with cdk-nag.
- **Not run by this review**: Context7 checks (none needed: the review relied on the installed Powertools source, which was read directly) and Beads tasks (optional in the factory pipeline, none created).
- **In progress in parallel, not reviewed**: `tests/contract`, `tests/e2e`, `tests/acceptance` (T035-T037).

## Routing

| Owner | Findings |
|---|---|
| backend-developer | CR-01 (blocking), CR-02 (blocking), CR-03, CR-04, CR-05, CR-06 (code), CR-07, CR-09, CR-11 |
| aws-infrastructure-engineer | CR-06 (grant), CR-08, CR-12, CR-13 (test) |
| se-architect | CR-10, CR-13 (doc) |
| dynamodb-data-modeler | CR-02 (scope, if new), CR-05 (decision) |
