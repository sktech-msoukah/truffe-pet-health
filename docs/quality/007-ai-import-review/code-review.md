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

---

## Iteration 2 (review loop 2, fix commit `4324301`, diff vs `3da1d39`)

- Reviewer: code-reviewer, 2026-12-27. Read-only. Rulings R-26 to R-31 taken as settled and checked against the code, not reopened.
- Method: read `git show 4324301` (repository, retry, confirm, finalise, extract, handler, ai/*, reminder-proposals, export, create, pages, infra `imports.ts`/config, both boundaries, `iam/README.md`) plus the code it depends on (`aggregate/group.ts`, `aggregate/merge.ts`, `aggregate/build.ts`, `doc-processor/imports.ts`, `confirm` loop and preflight, `beginDiscard`, `patch.ts`). Targeted run: `finalise`, `routes/retry`, `routes/confirm`, `worker/extract`, `worker/handler`, `scenarios/failures` test files, 6 files / 113 tests passed. No AWS or Bedrock call.

### Verdict: CHANGES_REQUESTED

**0 blocker, 1 major, 1 minor, 4 nit** new findings. 14 of the 15 iteration-1 findings are resolved or accepted. CR-007-03 is fixed in a way that brings in a new MAJOR defect (CR-007-16): the merge can attach the owner's work to the wrong pet or the wrong record. Before the fix that work was dropped, which was safe.

### Status of the iteration-1 findings

| ID | Status | Notes |
|---|---|---|
| CR-007-01 (MAJOR) | **Resolved** | `failStaleFile` (`repository.ts:1479`) is one transaction: FILE# `uploading/checking -> failed upload_missing` and META `filesPending - 1` on `status = queued AND filesPending > 0`. It runs after `retryImport` has set `queued` (`retry.ts:149`), so its META condition holds, and the trigger follows. Race with a late preparation: `completeFilePreparation` is fenced on `status = checking AND stagingVersionId` (`repository.ts:822`), so only one of the two decrements commits. A loser preparation goes `fenced -> afterFenceLoss -> duplicate()` (it deletes staging and calls the idempotent trigger), and a loser `failStaleFile` writes nothing. `filesPending` stays exact. The worker-side `failStaleUploads` is removed, which is correct now that `filesPending = 0` implies every file was decided. Three scenario tests: scan never delivered, doc-processor out of retries, late scan after retry. Small leftovers: CR-007-19 and CR-007-21. |
| CR-007-02 (MAJOR) | **Resolved** | `originalsJob = {status: pending, invokedAt}` is in the `finishConfirm` META update (`repository.ts:1967`), and the separate `setOriginalsJob('pending')` is gone. The replay re-invokes when the marker is `pending` or absent. The import-originals job is idempotent (R-13), so a re-invoke on every replay while `pending` is safe. Covered by a test. |
| CR-007-03 (MINOR) | **Not resolved: replaced by CR-007-16 (MAJOR)** | The merge matches stored and fresh items on keys that are positional, so they do not identify the same pet or record across a re-run. |
| CR-007-04 (MINOR) | **Resolved** | Lanes are wrapped (`guarded`). The first error aborts a shared controller, the other lanes stop before their next page and do not retry. `ExtractRunFailure` carries the summary, and the handler records the spend before rethrowing. No double count: the Lambda retry plans only pages without a `done` checkpoint, and its outcomes are its own. Leftover: CR-007-18. |
| CR-007-05 (MINOR) | **Accepted (R-30)** | `createBedrockClient` sets `maxAttempts: 1` (also used by the benchmark). The threshold is 270 s against a worst page of 255 s (4 x 60 s + 15 s backoff, `BACKOFF_MS` 1/4/10 s checked) and a 900 s timeout (`IMPORT_WORKER_TIMEOUT_SECONDS`). A run therefore gets about 630 s of extraction. In the worst case 15 s remain for finalise, which normally takes a few seconds (no AI call). The per-attempt deadline was not added; the larger threshold covers the same risk. |
| CR-007-06 (MINOR) | **Resolved (R-27), with follow-up CR-007-17** | The preflight `assertPetsUsable` answers 409 `pet_not_active` before `confirming`. A permanent unit error (`NotFound`, `ResourceReadOnly`, `Validation`) runs `abortConfirm` (`confirming -> ready_for_review`, condition `status = confirming AND ownerId`, `version + 1`, `confirmProgress` removed). Infrastructure errors keep `confirming`. The transition table is updated. Tests cover both branches. |
| CR-007-07 (MINOR) | **Resolved (R-28)** | Titles come from `resources[lang].imports.reminders.*` through `IntlMessageFormat`, in `PROFILE.language` (default `fr`). Extracted text is passed as a parameter, never as the pattern, so there is no ICU injection. `intl-messageformat` is a declared api dependency. FR test added. |
| CR-007-08 (MINOR) | **Resolved** | `importId` is derived from `PK` for `Import` entries (`export-worker.ts:403`). Test asserts it. |
| CR-007-09 (NIT) | **Resolved** | `writeFailed` stores `max(1, attempts)`, so only `resetFailedPages` produces `attempts = 0`. |
| CR-007-10 (NIT) | **Resolved** | `Id26Schema` in `claim.ts` and `doc-processor/handler.ts`. |
| CR-007-11 (NIT) | **Resolved** | The event is pre-parsed, and `ImportWorkerSkipped`/`ImportWorkerFailed` carry `importId` and `continuation`. Test added. |
| CR-007-12 (NIT) | **Resolved** | Upload forms are returned only for `draft`. |
| CR-007-13 (NIT) | **Resolved** | 409 `file_not_available` for upload files of a `confirmed` import whose originals job is `done`. Vault files are still served. |
| CR-007-14 (NIT) | **Resolved** | A non-derived `queued`/`processing` import answers its current view (`retry.ts:114`). See CR-007-21 for one edge. |
| CR-007-15 (NIT) | **Resolved** | The line is gone with `failStaleUploads`. `failStaleFile` uses `isTransactionCanceled`. |

### SEC-007-02..06, checked in passing

- SEC-007-01 (R-29): the CDK role has one foundation-model ARN per model and EEA region, keeps the `ArnLike bedrock:InferenceProfileArn` condition and uses the 3 exact profiles. The schema enum is closed to the 6 EEA regions and has no duplicates. The boundary `BedrockEea` allows the 6 regions (`arn:aws:bedrock:<r>::*`) and the eu-west-1 `eu.*` profiles. The removed allow-side condition is still enforced by `DenyBedrockDirect`, and `DenyRegions` still exempts `bedrock:InvokeModel*` for cross-region routing. Correct. Nit: CR-007-20.
- SEC-007-02: `isProd` and the extractor mode read `APP_ENV` only. OK.
- SEC-007-03: `URL_LIKE` (`://` or a leading `www.`) is refused in `isAllowedValue`. Bare domains such as `vet.fr` still pass. That is acceptable: the rule exists to stop clickable injected links, and the web app renders values as text. OK.
- SEC-007-04: the stored page content uses the aggregation's `looksPersonal`, and a shared-fixture test is added. OK.
- SEC-007-05: the follow-up is tracked as FU7-10. OK.
- SEC-007-06: the benchmark client is pinned to `BENCHMARK_REGION` with `maxAttempts: 1`. OK.

### New findings

#### CR-007-16 (MAJOR): the retry merge matches on positional ids, so owner work (pet assignment, field edits) can move to a different pet or record

- **Where**:
  - `services/api/src/imports/worker/finalise.ts:230` (`mergeProposals`, matched on `SK`)
  - `services/api/src/imports/worker/finalise.ts:264-283` (`mergeGroups`, matched on `groupId`; `:275` carries `assignment`)
  - `services/api/src/imports/worker/finalise.ts:419` and `:472` (call sites)
  - `services/api/src/imports/aggregate/group.ts:116` (`groupId: makeGroupId(i + 1)`, the position of the identity key in page order)
  - `services/api/src/imports/aggregate/merge.ts:49-60` (an undated or unnamed item gets the key `<kind>|u<seq>`, a running counter)
  - `services/api/src/imports/aggregate/build.ts:65` (`proposalId = hash(importId|groupId|item.key)`)
- **Evidence**: R-26 says that "same identity" proposals and groups keep the owner's work. The merge's identities are positional, though:
  - `G1`, `G2` and so on are numbered by the order in which the identity keys first appear across the pages.
  - `u<seq>` keys are numbered by the order of the items in the page list.

  A retry of a `partially_completed` import exists to re-extract the pages that failed. When a failed page comes before the pages that succeeded, both numberings shift. Take a two-pet passport file where page 1 (Bella) failed and pages 2-3 (Rex) were read:
  1. Run 1: `G1 = Rex`. The owner assigns `G1` to their existing pet X (Rex) and edits a Rex vaccine.
  2. Retry: page 1 is read, so `G1 = Bella` and `G2 = Rex`.
  3. `mergeGroups` gives the new `G1` (Bella) the stored assignment "pet X", and it overrides a fresh automatic assignment if there is one (`:275` copies `previous.assignment` whenever it is defined). The new `G2` (Rex) starts unassigned.
  4. The Rex proposals now hash to new `SK`s (the `groupId` changed). The edited old Rex proposal is kept as stale owner work (`mergeProposals`, second loop), still with `groupId: G1`, so it now sits under Bella's group, which is assigned to X.
  5. The fresh Rex proposals appear again under `G2` without the edits, so the review shows duplicates.

  At confirm, Bella's records are written to pet X unless the owner notices that the assignment silently moved. The same happens inside one group: an edit on `vaccination|u2` is applied to whatever undated vaccine is second after the re-run.

  The 6 KB per-proposal cap is still checked, but the kept stale proposals are added on top of up to 200 fresh ones. `replaceProposals` then throws `RangeError('too many proposals')`, and every Lambda retry fails the same way until the event reaches `imports-failed`.

  A smaller point: `duplicateAction` and `vetMatch` are copied from the stored item even when the aggregation set them and the owner never touched them. A fresh `duplicateOf` can therefore pair with a stale action.

  The new tests cover only the stable case, where the failed page comes after the read page and there is one group.
- **Fix** (pick one):
  1. Recommended, smallest and safe: carry owner work only when the identity really matches.
     - Groups match on `identity` (the same normalised `number`, or the same folded `name` when neither side has a number), never on `groupId`. An assignment moves to the fresh group with that identity, and a fresh automatic assignment is never overridden by a stale automatic one.
     - Proposals match on (group identity, `recordType`, `item.key`), and only when `item.key` is not a `u<seq>` key.
     - Unmatched stale owner work is not re-attached to a group. Drop it, or keep it only if its own group identity still exists, remapped to that group's new id.
     - Only copy `duplicateAction`/`vetMatch` when the owner set them. That needs an owner-set flag, or keep the fresh value whenever the fresh `duplicateOf` differs.
     - Cap the merged list at `MAX_PROPOSALS_PER_IMPORT`, dropping stale ones first.
  2. Alternative (CR-007-03 option 1): refuse the retry (`import_not_retryable`, reason `owner_work`) when any proposal has `edited`/`acknowledged`/`useDocumentValue` set or any group has an owner assignment or resolution, and let the UI say that a retry resets the review. Remove the merge.

  Add tests for both shifts: a failed earlier page bringing a new identity (the assignment must follow Rex, not `G1`), and an earlier undated item (the edit must not move to another `u` item).
- **Owner**: backend-developer (code), test-writer (shift tests). If option 2 is chosen, se-architect amends R-26.

#### CR-007-17 (MINOR): after `abortConfirm`, a partly written import is `ready_for_review` again, and discard, PATCH and the preflight do not know this

- **Where**:
  - `services/api/src/imports/confirm/index.ts:454` (abort)
  - `packages/shared/src/imports/limits.ts:101` (`IMPORT_NO_DISCARD_STATUSES = [confirming, confirmed]`)
  - `services/api/src/imports/routes/patch.ts:42` (`PATCHABLE_STATUSES`; there is no `confirmState` check on a proposal)
  - `services/api/src/imports/confirm/index.ts:167-177` (`newPets` counts every `new_pet` group)
- **Evidence**: R-27 chose to go back to `ready_for_review` and not to skip the failing unit. The units already written (`confirmState = done`: pets, profile updates, records and contacts with deterministic ids) stay written, but the import is now in a state that allows:
  1. **Discard.** It deletes the PROP# items and the `imports/` objects, and no originals job will ever run. Records already written keep `origin.importId` and `origin.sourceDocumentId` pointing at vault documents that will never exist (keep originals) and at an import that is gone. This is the situation CL-25 avoids by forbidding discard from `confirming`.
  2. **PATCH of a written proposal** (reject it, or edit fields). The record already exists. The next confirm skips the `done` unit, so the edit is silently ignored, and the result counts drift.
  3. **Reassigning a group whose units are already written.** The remaining records go to the new pet while the written ones stay on the old one (`createdPets` comes from `createdPetId`, so for `new_pet` groups the reassignment is ignored).
  4. **A re-confirm checks pet capacity again**, counting the `new_pet` groups whose pet was already created. An owner at limit - 1 then gets `LIMIT_REACHED` and can never finish, and discard (point 1) is the only way out.
- **Fix**: on abort, write a marker (`confirmStartedAt`, or keep a `partialConfirm` flag) and:
  - make `beginDiscard` refuse it (`409 import_partially_confirmed`), or allow it only after a dedicated "finish without the failing unit" path;
  - make PATCH refuse proposal writes when `confirmState` is set, and group assignment changes for groups that have a `done` unit;
  - make preflight leave out the groups whose pet unit is `done` (`createdPetId` present) from `newPets`.

  Add a test: abort, then discard, gets 409; abort, then re-confirm at the pet limit, succeeds.
- **Owner**: backend-developer. se-architect to add a one-line note to R-27 / CL-25.

#### CR-007-18 (NIT): a page whose retry is cut short by the lane abort is checkpointed `failed`, so the Lambda retry does not re-extract it

- **Where**: `services/api/src/imports/ai/retry.ts:45` (`signal.aborted` causes a rethrow) and `services/api/src/imports/worker/extract.ts:304` (`writeFailed(..., error.attempts)` with `attempts >= 1`)
- **Evidence**: when lane A fails on a storage error, lane B's in-flight page that comes back `retryable` is no longer retried, which is correct. It is then written `failed ai_unavailable` with `attempts >= 1`, so the async retry that follows the rethrow skips it (`planPages`), and the import ends `partially_completed` for a page that had a single transient error.

  In the same path, a page whose `putPageResult` threw was billed but is not in `outcomes`. Its first billing is never recorded, and its re-extraction is billed and recorded a second time.
- **Fix**: when the signal is aborted, return a non-checkpointed `aborted` outcome (no `writeFailed`), so the page stays unplanned for the retry. Optionally push the billed outcome before `putPageResult` so that its cost counts.
- **Owner**: backend-developer.

#### CR-007-19 (NIT): retry can end a file that `doc-processor` is preparing at that moment

- **Where**: `services/api/src/imports/repository.ts:1487` (the condition is `status IN (uploading, checking)`, with no `checkingAt` test)
- **Evidence**: a scan event that arrives late (after the 20-minute derived timeout, just before the owner clicks Retry) puts the file in `checking` with a fresh `checkingAt`. Retry then fails it `upload_missing` even though its preparation would have succeeded seconds later. The fenced commit loses (`duplicate()`), and the renditions it already wrote stay in `imports/` until the lifecycle removes them. The outcome is consistent but needlessly lossy.
- **Fix**: for `checking`, add `#checkingAt < :stale` (the same 150 s `FILE_CHECKING_TAKEOVER_MS` as the takeover). A fresh `checking` file is left alone, and its own commit triggers the worker.
- **Owner**: backend-developer.

#### CR-007-20 (NIT): the boundary's `DenyBedrockNonEu` still uses the `eu-*` foundation-model wildcard

- **Where**: `iam/cdk/app-permissions-boundary-{dev,prod}.json` (`DenyBedrockNonEu.NotResource[1]` `arn:aws:bedrock:eu-*::foundation-model/*`)
- **Evidence**: the result is correct today, because the `BedrockEea` allow is the narrower list. The explicit deny, however, does not cover eu-west-2 and eu-central-2. If the allow is ever widened (for example back to `eu-*` to save characters), the deny will not catch it.
- **Fix**: when the size budget allows, list the 6 EEA regions in the deny as well. Otherwise add a guard test in `infra/test` that asserts the boundary allow has no `eu-*` resource. Accepting this as is, with the README note, is fine.
- **Owner**: aws-iam-security-engineer.

#### CR-007-21 (NIT): a retry that fails after `retryImport` leaves the import `queued` and not triggered, and a resend now answers 200 without triggering

- **Where**: `services/api/src/imports/routes/retry.ts:114` (early return) and `:139-152` (`resetFailedPages`/`failStaleFiles` after the transition, then `asUnavailable`)
- **Evidence**: if `resetFailedPages` or `failStaleFiles` throws, META is `queued` with `triggeredAt` removed and the client gets a 503. Its resend now takes the CR-007-14 branch and answers the view with 200, but nothing invokes the worker. The import only recovers through the next derived timeout, 20 minutes later, and a second retry.
- **Fix**: in the early-return branch, run the idempotent recovery steps before answering: `failStaleFiles` (it is a no-op when nothing is stale), then `triggerIfReady(importId, now)` (a no-op when `triggeredAt` is set or `filesPending > 0`).
- **Owner**: backend-developer.

### Counts (iteration 2)

| Severity | Count | IDs |
|---|---|---|
| Blocker | 0 | |
| Major | 1 | CR-007-16 |
| Minor | 1 | CR-007-17 |
| Nit | 4 | CR-007-18, CR-007-19, CR-007-20, CR-007-21 |

Iteration-1 findings: 13 resolved (CR-007-01, -02, -04, -06 to -15), 1 accepted (CR-007-05, R-30), 1 not resolved (CR-007-03, superseded by CR-007-16).
