# Code review: 007 AI import and review (T037)

- Branch `007-ai-import-review`, HEAD `3da1d39`, diff base `origin/main` `9a37613` (`git diff origin/main...HEAD`, 438 files)
- Reviewer: code-reviewer (T037), 2026-12-27
- Scope: `services/api/src/imports/**` (routes, repository, quota, trigger, worker, aggregate, confirm, ai), `services/api/src/doc-processor/{imports,import-originals,handler}.ts`, the 007 changes in `records/{create,view,courses}.ts`, `reminders/dashboard.ts`, `account/{export-worker,purge-worker,registry,acceptances}.ts`, `packages/shared/src/{imports,model/keys,api/imports}`, `infra/lib/constructs/{imports,malware-scan,buckets,account}.ts`, `infra/lib/stacks/{api,workflows}-stack.ts`, `infra/scripts/check-bundles.mjs`, and `apps/web/src/features/imports` plus the shared UI pieces (inline styles and storage only).
- Method: read-only static review against spec.md (CL-01 to CL-33), plan.md, data-model.md, contracts/openapi.yaml, ADR-0019 and orchestrator-notes R-01 to R-25 (settled; not reopened). I ran no suite: lint, typecheck, shared 872, api 3509, web 1040, contract 667, infra 1040 and synth were already green at HEAD. No AWS or Bedrock call was made.

## Verdict: CHANGES_REQUESTED

The review found **0 blockers, 2 major, 6 minor and 7 nit** findings.

Most of the hard parts are correct:
- **Trigger exactly once** (D1): `claimTrigger` is one conditional `UpdateItem` evaluated on the committed item (`attribute_not_exists(triggeredAt) AND status = queued AND filesPending = 0`). Submit, every preparation, the `duplicate` path of the processor and retry all call it. Retry `REMOVE`s `triggeredAt`, `continuation`, `workerRequestId` and `leaseUntil`, so a retried import can trigger and claim again.
- **Claim, lease and continuation** (D2, D4): `claimRun` accepts `queued`, an expired lease or the same `awsRequestId` (a Lambda async retry), and requires `continuation <= :c`. `releaseForContinuation` bumps the counter and releases the lease before the self-invoke, so a late retry of an older run cannot claim next to its successor. The bound is 3, enforced both by the Zod schema and by the handler. `recordProgress` and `finaliseImport` are fenced on `workerRequestId`.
- **Async configs**: `import-worker` has retry 2, max event age 6 h and on-failure `imports-failed`. The rule target has retry 2 / 1 h with the DLQ `imports-failed`. `doc-processor` keeps `pets-failed` (R-22, accepted).
- **Quota idempotency**: the reservation, commit and release run in the same transaction as the status change. The guards are `quotaCommitted` and `quotaReleased` with `attribute_not_exists`. `needsReservation` matches R-11. A Lambda retry after a committed finalise fails the status condition.
- **DynamoDB**: every attribute name in every expression is aliased (reserved words). There is no `Scan` or PartiQL anywhere in the slice. Ownership and status reads are strongly consistent, and no deny is cached. Condition-failure items are read through `platform/ddb-errors.ts`, with one exception (CR-007-15).
- **Ids**: the ids are deterministic (`importId` from the Idempotency-Key, `fileId` from `<importId>#<index>`, `proposalId`, `PAGE#<fileId>#<page3>`, `imp-<importId>-<proposalId>` records, `imp-<importId>-<groupId>` pets, `imp-<importId>-vet-<sha8>` contacts, `imp-<importId>-<fileId>` documents). Path and key parsing are Id26-strict.
- **Scan gate**: `imports/` is added to `DOC_PROCESSOR_WRITE_PREFIXES` only. `notClean` and `noTagDelete` now cover it, and `uploads/` stays outside, so doc-processor still cannot forge a clean staging object. `api-imports` has no `PutObject` on `imports/*`.
- **Presigned URLs**: each upload gets an exact key, `Content-Type` pinned with `eq`, `content-length-range` pinned to the declared size, and 600 s, with no tagging or ACL field. Page GETs last 300 s and carry `no-store`. `s3:ListBucket` is limited to `uploads/*/imports/*`.
- **Extractor isolation**: `getExtractor` refuses `fake` when `APP_ENV`/`ENV_NAME` is `prod`, and `AppFunction` sets `APP_ENV` everywhere. Submit pins `amazon-bedrock` in prod. `tests/guards/no-bedrock-in-tests.test.ts` is in place, and the fixtures are static JSON imports (R-08).
- **Prompt and schema**: the prompt is a constant with no user text and the content-as-data rule first. There is one forced tool with temperature 0, the output is re-validated with strict Zod schemas, and `max_tokens` or a missing tool use counts as `invalid`.
- **Logs**: they carry ids, outcomes, counts, tokens and durations only. No label, key, URL, prompt, model output or owner email reaches a log (notify resolves the address and never logs it).
- **Registrations and handlers**: the explicit registrations (`imports.routes-registered`, `imports.extractors-registered`, `doc-processor.branches-registered`) are asserted by check-bundles. No handler uses the callback form.
- **Web**: there is no inline style and no web storage in `apps/web/src/features/imports` or the new UI pieces.
- **003/005/006 regressions**: none found. `records/create.ts` applies the import origin and `deferDoseSeries` only when `ctx.origin` or the extension flag is set, and the manual path is unchanged. `records/view.ts` hides `proposalId`, `sourceDocumentId` and `sourcePage` and adds the origin fields. `courses.ts` returns early only with `deferDoseSeries`. Export and purge add `imports/<sub>/` and the metadata projection. The dashboard's extra GSI1 query is caught and never blocks the dashboard.

The two MAJOR findings are recovery gaps that leave an import stuck without any user action that can fix it:
- **CR-007-01**: a file whose preparation never completes keeps `filesPending > 0` for good, and "Retry" cannot recover it.
- **CR-007-02**: `originalsJob` is written after the `confirmed` transition, in a separate write, so a failure between the two loses the originals job for good.

## R-xx rulings: code vs. decision

| Note | Position |
|---|---|
| R-11 (retry reservation) | Matches `needsReservation` and `retryImport`. |
| R-12 (30-page total in the worker) | Matches (`totalPages` before any AI call, `finaliseFailed('too_many_pages')`). |
| R-13 (vault sources always linked) | Matches `processImportOriginals` (links vault sources with or without keep). |
| R-14 (open: English proposal titles) | Confirmed: titles are hard-coded English, see CR-007-07. |
| R-15 (0 proposals stays `ready_for_review`) | Matches `finaliseRun` (`donePages.length === 0` is the only `failed` case). |
| R-17 (`deferDoseSeries`, origin view) | Matches; no regression on the manual path. |
| R-20 (originals re-invoke on replay) | Matches for `originalsJob.status = pending`, but the `pending` marker itself is not written atomically with `confirmed`, see CR-007-02. |
| R-22 (doc-processor keeps `pets-failed`) | Matches `infra/lib/constructs/imports.ts`. |
| D20 / CL-26 ("retry ... invokes the worker") | Contradicted when `filesPending > 0`, see CR-007-01. |

## Findings

### CR-007-01 (MAJOR): an import whose file preparation never completes cannot be recovered; "Retry" is a no-op and the worker's `upload_missing` grace path is unreachable

- **Where**:
  - `services/api/src/imports/trigger.ts:64` (the trigger condition requires `filesPending = 0`)
  - `services/api/src/imports/routes/retry.ts:121` (retry only calls `triggerIfReady`)
  - `services/api/src/imports/worker/handler.ts:69-95` and `:169` (`failStaleUploads`, the CL-04 10-minute grace)
  - `services/api/src/doc-processor/imports.ts:307-316` (any non-`DocFileError` is rethrown with the file left `checking`)
  - `services/api/src/imports/repository.ts:69` (`FILE_CHECKING_TAKEOVER_MS` 150 s)
- **Evidence**: `filesPending` is decremented only by `completeFilePreparation`. Four things leave a file `uploading` or `checking` with no decrement:
  - a scan event that never arrives (data-model §10 accepts this as "derived timeout, recoverable by retry");
  - a `doc-processor` run that exhausts its async retries, for example an out-of-memory error or sharp failing on our own rendition;
  - a timeout;
  - an S3 error on every attempt.

  Because of the 150 s takeover, the first async retry (+60 s) always throws `ImportFileInProgressError`, so in practice only one attempt is really retried.

  After 20 minutes the import reads `failed: processing_timeout`. `POST /retry` then moves META back to `queued`, but `triggerIfReady` fails its `filesPending = 0` condition and nothing invokes the worker. Twenty minutes later the import reads timed out again, and the loop never ends. The reservation is kept the whole time, because a derived timeout keeps its reservation (R-11).

  `failStaleUploads` is the code that would end such a file `upload_missing`, but it runs only inside a worker run, and no worker run can start while `filesPending > 0`. Its unit test (`worker/handler.test.ts:160`) invokes the handler directly, so it covers a path that production cannot reach. The only way out for the user is "Discard".
- **Fix**:
  1. In `retryImportRoute`, before the trigger, fail every upload `FILE#` still `uploading` or `checking` whose `submittedAt` is older than `UPLOAD_GRACE_MS`, with `upload_missing`. Use one transaction per file: [FILE# `SET status = failed, reason = upload_missing` with condition `status IN (uploading, checking)`, META `ADD filesPending -1` with condition `status = queued`]. This keeps `filesPending` consistent, and the existing trigger then fires.
  2. Delete the now-redundant worker-side `failStaleUploads`, or keep it only as a defensive no-op and say so in a comment.
  3. Add a scenario test (`scenarios/failures.test.ts`) for "scan event never delivered, then retry after 20 minutes": the worker runs, the other files are extracted, and the stuck file is `upload_missing`. Add a second one where `doc-processor` throws on all three attempts.
- **Owner**: backend-developer (code), test-writer (scenario tests).

### CR-007-02 (MAJOR): `originalsJob: pending` is written after the `confirmed` transition, not with it, so a failure in between loses the originals job for good

- **Where**:
  - `services/api/src/imports/confirm/index.ts:420-429` (`finishConfirm`, then `setOriginalsJob('pending')`, then the invoke)
  - `services/api/src/imports/confirm/index.ts:346-356` (the replay re-invokes only when `originalsJob.status === 'pending'`)
  - `services/api/src/imports/repository.ts:1909` (`finishConfirm`) and `:1967` (`setOriginalsJob`)
- **Evidence**: `finishConfirm` commits `confirmed`, and only after that does a separate `UpdateItem` write `originalsJob = { status: 'pending' }`. If that update throws (throttling, or a 503 from `transact`), or the Lambda times out between the two writes, the request fails. The client then re-posts, as it does on any 5xx. META is now `confirmed` with no `originalsJob`, so the replay branch skips the invoke and answers 200.

  The consequences are:
  - Kept originals never become vault documents, even though the records already carry `origin.sourceDocumentId` pointing at those deterministic ids.
  - Vault sources are never linked (R-13).
  - The `imports/` objects stay until the 30-day lifecycle.

  This is the same recovery class as PB-007-01 (R-20). R-20 fixed the failed invoke, but this ordering hole remains.
- **Fix**:
  1. Write `originalsJob = { status: 'pending', invokedAt }` inside the `finishConfirm` transaction, as part of the META update item.
  2. Drop the separate `setOriginalsJob('pending')` call.
  3. Belt and braces: in the confirmed-replay branch, also re-invoke when `originalsJob` is absent.
  4. Add a unit test that makes the post-transition write fail and asserts that the next POST re-invokes the job.
- **Owner**: backend-developer.

### CR-007-03 (MINOR): a retry of a `partially_completed` import silently discards the owner's edits, acknowledgements and group work

- **Where**:
  - `services/api/src/imports/routes/retry.ts:82-87` (only `decision` blocks a retry)
  - `services/api/src/imports/worker/finalise.ts:369` (`replaceProposals` puts fresh `PROP#` items: `edited: {}`, `acknowledged`, `decision: undecided`)
  - `services/api/src/imports/worker/finalise.ts:395-405` (`META.groups` rewritten from the aggregation)
- **Evidence**: `PATCHABLE_STATUSES` includes `partially_completed`, so the owner can autosave field edits, tick acknowledgements, assign groups and resolve a chip mismatch, all without deciding a proposal. Retry is still offered. The next finalise overwrites every `PROP#` (a BatchWrite put) and every `META.groups` entry, and all of that work is lost without a word.
- **Fix** (pick one):
  1. Treat any proposal with a non-empty `edited` or `acknowledged`, or any group with an `assignment` or `mismatch.resolution` set by PATCH, as a decision for `canRetry`.
  2. Preferred: in `finaliseRun`, when a `PROP#` with the same id already exists, keep its `edited`, `acknowledged`, `useDocumentValue` and `vetMatch` choices, and merge the stored group assignments and resolutions by `groupId`.

  Add a test for "autosave, then retry, then the edit is still there" (or for "retry refused", if option 1 is chosen).
- **Owner**: backend-developer.

### CR-007-04 (MINOR): the spend of a crashed run is never recorded, and a failing lane leaves the other lanes calling Bedrock

- **Where**:
  - `services/api/src/imports/worker/handler.ts:204-205` (`recordRunSpend` only after `extractPages` resolves)
  - `services/api/src/imports/worker/extract.ts:296-299` and `:378` (a non-extractor error is rethrown; `Promise.all` rejects on the first lane)
- **Evidence**: suppose a `putPageResult` or `readRunState` throws (a DynamoDB 5xx).
  - The handler rethrows before `recordRunSpend`, so the pages billed in that run (already checkpointed `done`) are never added to `AISPEND#<month>`. The Lambda retry skips those `done` pages, so their cost is gone for good. The engineering guard (CD-3, USD 0.25 in dev) under-counts exactly in the error scenarios where spend matters.
  - `Promise.all` rejects while the other lanes are still awaiting Converse calls. Those calls keep running (and billing) until the invocation ends, and their results are discarded.
- **Fix**:
  - Use `Promise.allSettled` for the lanes. Set a shared `stopped = 'lost'`-like flag on the first error so the other lanes stop after their current page, then rethrow the first error.
  - Record the spend in a `finally` block with whatever outcomes were collected; `addSpend` is an `ADD` and the outcomes come from this run only, so no double count is possible.
  - Add a test: two lanes, one throws, and the spend of the other lane's billed page is recorded.
- **Owner**: backend-developer.

### CR-007-05 (MINOR): the 90 s continuation threshold is shorter than the worst-case duration of one page, and the SDK's own retries multiply the D8 budget

- **Where**:
  - `services/api/src/imports/worker/extract.ts:35` and `:342` (the time check runs only before a page starts)
  - `services/api/src/imports/ai/retry.ts:20-48` (no deadline)
  - `services/api/src/imports/ai/bedrock.ts:147` (`new BedrockRuntimeClient({})`, default `maxAttempts` 3)
- **Evidence**:
  - A page may make 4 attempts. Each `retryable` error can arrive just before the 60 s abort (a slow `ServiceUnavailable` or `ModelError`), and backoff adds up to 15 s, so one page can take about 255 s. A lane that starts a page with 91 s left can therefore run past the 900 s Lambda timeout. The timeout costs one of the two async retries. Checkpointed pages are kept, but two such timeouts send the event to `imports-failed`.
  - Separately, the SDK's standard retry mode retries throttling up to 3 times inside each of our attempts, all within the same 60 s abort. That is up to 12 calls per page instead of the 4 that D8 specifies.
- **Fix**:
  1. Pass a deadline to `retryExtraction`: do not start a new attempt or backoff when `remainingMs() - CONTINUATION_THRESHOLD_MS < pageCallTimeoutMs`. The page then ends `failed: ai_unavailable` without being checkpointed as retried (or is left unplanned for the continuation).
  2. Construct `BedrockRuntimeClient({ maxAttempts: 1 })` so D8 is the only retry policy.
  3. Add a unit test where the remaining time is short and the extractor is slow-retryable: the lane stops and the continuation picks the page up.
- **Owner**: backend-developer.

### CR-007-06 (MINOR): no exit from `confirming` when one unit fails for good

- **Where**:
  - `services/api/src/imports/confirm/index.ts:402-417` (any error from `writeUnit` fails the request; the unit stays `writing`)
  - `services/api/src/imports/status.ts` (`confirming` offers only `review`; CL-25 forbids discard)
- **Evidence**: preflight runs once. Some failures between preflight and the unit write repeat on every resume:
  - the target or matched pet is archived or deleted (`loadOwnedPet requireActive` returns 409 or 404, and `createRecord` answers `pet_not_active`);
  - a merge target changes category;
  - a `createContact` validation error (`ContactCreateSchema`) on extracted vet names.

  The import then stays `confirming` for good. Some records are already written, the import can be neither discarded nor edited, and the client loop gives up after 20 posts. It only disappears at the 30-day TTL, and the user cannot finish or abandon it.
- **Fix**:
  - Map unit-level permanent errors (`NotFoundError`, `ResourceReadOnlyError`, `ValidationError` from a writer) to `completeProposalForConfirm` with `skippedReason: 'target_unavailable'` (or `'invalid'`), so the confirm always reaches `confirmed`, and count them in `ConfirmResult`.
  - Keep infrastructure errors (5xx, throttling) as they are.
  - Add a test: the pet is archived after preflight, the confirm still ends `confirmed`, and that proposal is skipped.
- **Owner**: backend-developer (code; the `ConfirmResult` count needs a contract note from se-architect).

### CR-007-07 (MINOR, R-14 open point): reminder proposal titles are generated in English

- **Where**: `services/api/src/imports/reminder-proposals.ts:259-262` (`'Rabies booster'`, `'Vaccine booster'`, `'<x> booster'`) and `:329` (`'Antiparasitic treatment'`, `'<x> treatment'`)
- **Evidence**: an accepted proposal becomes a 004 reminder series whose `title` is this English string. A French-speaking owner gets "Rabies booster" in the calendar, the dashboard and the reminder emails. The 004 reminder titles follow the user's language.
- **Fix**: read `PROFILE.language` once in `deriveReminderProposals` and build the titles from new `imports.json` keys (FR and EN). Alternatively store a `titleKey` with params and resolve it at read time, the way notifications do. Add a FR test.
- **Owner**: backend-developer.

### CR-007-08 (MINOR): the GDPR export of an `Import` has no `importId`

- **Where**:
  - `services/api/src/account/export-worker.ts:396-406` (the projection is applied after `stripInternal` has removed `PK`)
  - `packages/shared/src/model/keys.ts` (`Import` projection lists `importId`)
  - `services/api/src/imports/repository.ts:217-236` (`buildImportMeta` writes no `importId` attribute)
- **Evidence**: the projection keeps `importId`, but no such attribute exists on META. `PK` is stripped first, so every exported `Import` has no identifier at all. The exported records do carry `origin.importId`, so the archive cannot be joined. The test (`export-worker.test.ts:975`) only checks that keys are a subset of the allowed list, not that `importId` is present.
- **Fix**: when an entry has a projection and `entityType === 'Import'`, set `out.importId = String(item.PK).replace(/^IMPORT#/, '')` before filtering. The alternative is to write `importId` on META at create, which is cheaper to read but needs a data-model note. Assert `importId` in the export test.
- **Owner**: backend-developer.

### CR-007-09 (NIT): `PAGE#` failed checkpoints with `attempts = 0` double as the "reset by retry" sentinel

- **Where**: `services/api/src/imports/worker/extract.ts:85` and `:229`/`:237` (spend guard and page-image failures are written with `attempts: 0`)
- **Evidence**: a page failed by the spend guard or by an S3 read error is planned again by every continuation and by every Lambda retry, as if a user retry had reset it. In most cases the effect is harmless or even useful. Still, the plan's meaning ("a `failed` checkpoint reset by a retry") does not match the data, and a guard-failed page on a 3-continuation import is re-checked up to 4 times.
- **Fix**: write `retryReset: true` in `resetFailedPages` and plan on that flag, or store the real attempt count (1) for these failures. Update the comment.
- **Owner**: backend-developer.

### CR-007-10 (NIT): local Id26 regexes duplicate `Id26Schema`

- **Where**: `services/api/src/imports/worker/claim.ts:100`; `services/api/src/doc-processor/handler.ts` (`OriginalsInvokeSchema.importId`)
- **Fix**: use `Id26Schema` from `@truffe-pet-health/shared/api/pets`.
- **Owner**: backend-developer.

### CR-007-11 (NIT): two worker log lines carry no `importId` (NFR-029)

- **Where**: `services/api/src/imports/worker/handler.ts:163` (`ImportWorkerSkipped`) and `:228` (`ImportWorkerFailed`)
- **Evidence**: these are the two lines an operator needs when triaging `imports-failed`, and ADR-0019 "Consequences" promises `importId` on every step.
- **Fix**: parse the event first (the `WorkerEventSchema` result is available in `claimImport`) and log `importId` and `continuation` when they are valid.
- **Owner**: backend-developer.

### CR-007-12 (NIT): a create replay after submit re-issues presigned POSTs

- **Where**: `services/api/src/imports/routes/create.ts:111-125` and `:138` (`uploadForms` for every `uploading` file, whatever the import status)
- **Evidence**: a replayed `POST /v1/imports` on a `queued` import (a file still waiting for its scan) returns a fresh 10-minute POST for the same key. A re-upload is harmless because the staging version is fenced, but it should not be possible after submit.
- **Fix**: return `uploads: []` unless `meta.status === 'draft'`.
- **Owner**: backend-developer.

### CR-007-13 (NIT): page URLs are signed for a `confirmed` import whose `imports/` objects were deleted

- **Where**: `services/api/src/imports/routes/pages.ts:21` (`confirmed` is in `PAGE_STATUSES`) and `services/api/src/doc-processor/import-originals.ts:706-716` (every uploaded file's `imports/` objects are deleted, keep or not)
- **Evidence**: once `originalsJob` is `done`, the route answers 200 with URLs that S3 answers 404 to.
- **Fix**: for `confirmed`, serve vault sources only, or answer 409 `file_not_available` for upload files once `originalsJob.status === 'done'`.
- **Owner**: backend-developer.

### CR-007-14 (NIT): `POST /retry` requires an `Idempotency-Key` but does not replay

- **Where**: `services/api/src/imports/routes/retry.ts:143` (the key is only validated) and `:87`
- **Evidence**: a network-level resend of a successful retry finds the import `queued` and answers 409 `import_not_retryable`, while submit answers the current view in the same case. The web client then shows an error for a retry that worked.
- **Fix**: when the stored status is `queued` or `processing` and not stale, return the current view with 200 instead of 409. Alternatively, store the key's outcome the way create does.
- **Owner**: backend-developer.

### CR-007-15 (NIT): the condition-failure check bypasses the shared helper

- **Where**: `services/api/src/imports/worker/handler.ts:89-91` (`(error as { name?: string }).name !== 'ConditionalCheckFailedException'`)
- **Fix**: use `isConditionFailed` from `pets/common.ts` (the convention everywhere else in the slice). This line moves or disappears with CR-007-01.
- **Owner**: backend-developer.

## Checklist (T037)

| Item | Result |
|---|---|
| ADR-0019: trigger exactly once | OK (`trigger.ts:56-90`); recovery gap when `filesPending > 0`, see CR-007-01 |
| ADR-0019: claim / lease | OK (`repository.ts:875-923`; `recordProgress` and `finaliseImport` fenced on `workerRequestId`) |
| ADR-0019: continuation bound | OK, at most 3 (`claim.ts:105`, `handler.ts:211`); per-page time budget, see CR-007-05 |
| ADR-0019: async configs | OK (worker 2 / 6 h / `imports-failed`; rule 2 / 1 h / DLQ; doc-processor `pets-failed` per R-22) |
| Quota idempotency | OK (reserve, commit and release in the status transaction, `quotaCommitted` / `quotaReleased` guards) |
| ddb-errors usage | OK, except CR-007-15 |
| Reserved words | OK (all names aliased; `setClause` validates names) |
| No Scan | OK |
| No deny caching | OK (consistent reads for ownership, status, pet and vault documents) |
| Id26 ids | OK (`Id26Schema` on every path param; keys validated in `s3Keys`); duplicates, see CR-007-10 |
| Confirm idempotency and ordering | Order OK (pets, profile, records, merges; contact before its record); per-unit claim and deterministic writes OK; gaps, see CR-007-02 and CR-007-06 |
| Deterministic ids | OK |
| Scan-gate change | OK (`imports/` only in `DOC_PROCESSOR_WRITE_PREFIXES`; `uploads/` still excluded) |
| Presign conditions and lifetimes | OK (exact key, type, size, 600 s; GET 300 s `no-store`); CR-007-12 and CR-007-13 are nits |
| Extractor isolation | OK (prod refuses `fake` through `APP_ENV`; no-Bedrock guard; static fixtures) |
| Prompt and schema | OK |
| Log hygiene (no PII, no owner email) | OK; CR-007-11 is a traceability nit |
| Explicit registrations | OK (three markers asserted by check-bundles) |
| One-argument handlers | OK (no callback-form handler; the worker takes `(event, context?)` like the other workers) |
| No inline styles, no web storage | OK |
| 003/005/006 regressions (`records/create.ts`, `records/view.ts`, `records/courses.ts`, export, purge) | None found; export gap, see CR-007-08 |

## Counts

| Severity | Count | IDs |
|---|---|---|
| Blocker | 0 | |
| Major | 2 | CR-007-01, CR-007-02 |
| Minor | 6 | CR-007-03, CR-007-04, CR-007-05, CR-007-06, CR-007-07, CR-007-08 |
| Nit | 7 | CR-007-09, CR-007-10, CR-007-11, CR-007-12, CR-007-13, CR-007-14, CR-007-15 |
