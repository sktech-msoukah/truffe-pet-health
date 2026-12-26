# Code review: 006 documents vault + vet contacts (T030)

- Branch `006-documents-vet-contacts`, HEAD `64aba8c`, diff base `main` `8bb0e7c` (`git diff 8bb0e7c...HEAD`)
- Reviewer: code-reviewer (T030), 2026-12-26
- Scope: `services/api/src/{documents,contacts,doc-processor}`, the 006 changes in `records`, `pets`, `account`, `platform`; `packages/shared` (documents, contacts, api, keys); `apps/web/src/{documents,contacts}` and the 006 changes in `records`, `pets`, `api`, `components/ui`, `calendar`; infra (`api-stack`, `pets`, `malware-scan`, `install-native-modules.mjs`, `check-bundles.mjs`). `tests/e2e` is out of scope (still in progress).
- Method: read-only static review against spec.md, plan.md, data-model.md (with T002 amendments) and orchestrator-notes R-01..R-14. Following the orchestrator's instruction, I ran no test suite, type-check, build or synth, because a Playwright run was already using the machine. The orchestrator's wave gates cover those checks.

## Verdict: CHANGES_REQUESTED

The review found 1 MAJOR, 8 MINOR and 8 NIT findings, and no CRITICAL one.

Most of the hard parts are correct:
- The conditional writes and counters are sound: the quota condition `used <= quota - size`, single-decrement link pairs through `attribute_exists` on `LINK#REC#`, `linkCount = :readLinkCount` on pet removal, the `docLinkCount` guard on the final record delete, and the `#version`/`#status` guards on every state change.
- The resumable delete is idempotent: the final transaction is conditioned on `deleting`, so `sizeBytes` is released exactly once.
- The R-13 second pass closes the purge gap.
- The vault branch never deletes the files of an `available` document in any reachable path.
- Logs carry ids, counts, outcomes and durations only.
- The 003 retry contract holds: conflicts go to 503 through `transact`, never to 404 or 409.

The one MAJOR finding is an operational one. Because of how Lambda spaces its async retries, the 5-minute processing takeover can almost never happen. Any transient failure of the first processor attempt therefore ends with the upload stuck in `processing_failed`.

## Challenged decisions (R-xx)

| Note | Position |
|---|---|
| R-10 (`render()` regex) | **Tighten** it, see MINOR-1. The regex and the catch-all blocks in `pdf.ts` and `vault-image.ts` turn infrastructure faults (out of memory, our own encoder failing) into a permanent `corrupted` rejection. |
| R-10 (`rejected` after a failed commit ends `duplicate`) | Accepted. |
| R-04 / R-08 (deletes without `VersionId`) | Accepted, provided T032 keeps the 30-day noncurrent expiry (CL-11 allows at most 30 days). See NIT-3 about the delete markers this creates. |
| R-07 (phone refine) | Verified fixed: `ContactCreateSchema` now does only the loose check (`packages/shared/src/api/contacts.ts:76`), and the service decides with the home country. |
| R-08 (idempotent replay checked first) | Only partly true. The rate-limit middleware runs before the replay check, see MINOR-3. |
| R-11 (second `RecordLinksPending` becomes 503) | Accepted. |
| R-12 (`RecordView.vetContactId` loose) | Verified typed now (`packages/shared/src/api/records.ts:679`). |
| R-13 (owner `DOC#` query on every pet purge) | Accepted: the cost is bounded and there is no new index. |
| R-14 (api-documents `BatchWriteItem`) | Remove it (NIT-7). |

## Findings

### MAJOR-1: the processing takeover is practically unreachable, so a transient fault in the first attempt fails the upload for good

- **Where**:
  - `packages/shared/src/documents/limits.ts:62` (`processingTakeoverSeconds: 300`)
  - `services/api/src/documents/repository.ts:490-505` (takeover condition `#started < now - 300 s`)
  - `services/api/src/doc-processor/vault.ts:461-465` (a fresh `processing` item throws `DocumentInProgressError`)
  - `infra/lib/constructs/pets.ts:164-166` (async `retryAttempts: 2`, `onFailure` to `pets-failed`)
- **Why**: Lambda retries an async invocation 1 minute after the first error, then 2 minutes after the second. Suppose the first attempt starts at T0 (that is `processingStartedAt`) and fails after d seconds. Typical failures are an S3 5xx, 6 `TransactionConflict` in a row on `COUNTERS` during a 10-file upload, or a `writeNotification` error, so d is a few seconds. Retry 1 then runs at about T0+d+60 s and retry 2 at about T0+d+180 s. Both are earlier than T0+300 s, so both find a fresh `processing` item, throw `DocumentInProgressError`, and the event goes to the DLQ. The document stays `processing` until it reads `processing_failed` at 15 minutes, and the user has to upload again. Only the Lambda timeout case (d close to 120 s) can reach the takeover, and only just. data-model §8 says that "a throw waits for the 5-minute takeover on the async retry". That premise does not hold with this retry configuration.
- **Fix** (pick one, the first is preferred):
  1. Set the takeover to a little more than the function timeout plus a margin, for example 150 s (timeout 120 s). Then **fence** the commit (006-G) and the reject (006-H) on the attempt, with `#processingStartedAt = :mine` added to the `DOC#` conditions in `vault.ts:294` and `repository.ts:537`. With the fence, a still-running stale attempt can never commit or reject over the attempt that took over. It also removes the clean-up TOCTOU described in MINOR-2.
  2. Alternatively, when a non-`DocFileError` error is thrown, reset the item before rethrowing (best effort): `SET #status = :pending REMOVE #started`, conditioned on `#status = :processing AND #started = :mine`. A retry then restarts at once. This does not cover a timeout or an out-of-memory crash, so keep option 1's fence anyway.
  3. Whichever option is chosen, add a unit test that drives the real retry spacing: a failure at d=5 s, then retries at +60 s and +180 s on the injected clock. The test must show that the document finishes `available`.
- **Owner**: backend-developer (code and test); dynamodb-data-modeler to update the data-model §4 and §8 text and the takeover constant.

### MINOR-1 (R-10): `render()` and the pipelines map infrastructure faults to `corrupted`

- **Where**:
  - `services/api/src/doc-processor/vault.ts:243-250`
  - `services/api/src/doc-processor/pdf.ts:123-125` (`catch {}` around the page render)
  - `services/api/src/doc-processor/vault-image.ts:96-98` (`catch {}` around encoding)
- **Why**:
  - `RangeError` is also what V8 throws on `Array buffer allocation failed` and `Invalid typed array length`, that is, memory pressure with 20 pages at 1,600 px on 2 GB.
  - The regex `/sharp|Input|VipsJpeg|webp|image/i` matches almost every libvips message (`VipsImage: ...`, `Input buffer ...`, `... out of memory` messages that name an image). It even matches `Input image exceeds pixel limit`, which should be `image_too_large`.
  - In the PDF branch, the only sharp calls inside `render()` (`thumbnailOf`, `sizeOf`) run on WebP we produced ourselves, so a failure there is not the user's file at fault.
  - A permanent `corrupted` rejection (and its notification) for a transient fault is wrong, and the user is told the file is broken.
- **Fix**:
  - Drop the regex.
  - Map to `corrupted` only the decode or parse stages that see user bytes: the pdfjs `getDocument` and `getPage` operator errors, and the `decode()` of `image.ts`.
  - Let encode, resize and metadata failures on our own renditions propagate (async retry).
  - In `pdf.ts`, rethrow a `RangeError` whose message matches `/allocation failed|invalid (typed )?array length/i`, and catch only the pdfjs `render().promise` rejection as `corrupted`.
  - Do the same in `vault-image.ts`.
  - Add tests for an allocation-style `RangeError` (expect a rethrow) and for a pixel-limit sharp error (expect `image_too_large`).
- **Owner**: backend-developer.

### MINOR-2: vault clean-up re-read is a check-then-act on concurrent attempts, and the `doc_changed` order deletes before checking

- **Where**:
  - `services/api/src/doc-processor/vault.ts:478-487` (`rejectWith`: re-read, then delete the written keys, then reject)
  - `services/api/src/doc-processor/vault.ts:535-548`
- **Why**: two problems.
  - The written keys are deterministic and shared by every attempt. If another attempt commits `available` between the re-read and `deleteVaultQuietly`, the available document loses its files. With today's timings (timeout 120 s, takeover 300 s) two live attempts cannot overlap, so this cannot happen yet. It becomes reachable as soon as MAJOR-1 shortens the takeover.
  - In `doc_changed`, the vault keys are deleted before the `processing` branch is tested (line 539, then 548).
- **Fix**:
  - Reject first: 006-H is the fence, conditioned on this attempt once MAJOR-1's fence is in.
  - Delete the written keys only when `rejectDocument` returned `rejected` (or, for `quota` and `no_pets`, after the fenced reject succeeds).
  - In `doc_changed`, test `processing` (throw) before any delete.
- **Owner**: backend-developer.

### MINOR-3: the rate limit is consumed before the idempotent replay

- **Where**:
  - `services/api/src/documents/handler.ts:104` (`rateLimit` on `postUploads`), compared with the comment at `services/api/src/documents/uploads.ts:2-4` and `:92-96`
  - `services/api/src/contacts/handler.ts:84` (same pattern on `postContact`)
- **Why**: the route middleware counts and can refuse with 429 before `requestUploads` checks the replay. A client that retries a timed-out upload (the normal reason to send the same `Idempotency-Key`) burns a slot each time and can get 429 instead of the stored answer. This contradicts the stated order ("answered before any quota or rate decision") and the 003 F-10 rule.
- **Fix**: run the replay lookup before the limiter. One way is a `rateLimit.skipWhen(replay)` hook in the route options. Another is to move the limiter call into the service, after the `batchGetDocuments` replay check (or, for contacts, after a `GetItem` of the derived contact id). Add a test: limit exhausted, then a replay returns 200 `Idempotent-Replay`.
- **Owner**: backend-developer.

### MINOR-4: contact delete clears the pets' primary vet before its own conditional delete

- **Where**: `services/api/src/contacts/service.ts:319-335`.
- **Why**: if a concurrent PATCH bumps the version between the read (line 317) and the transaction, the delete answers 409. By then the primary vet has already been removed from every pet, which is a side effect of a refused request. Readers already treat a dangling `primaryVetContactId` as none (`pets/pets.ts` `isPrimaryVetDangling`, D10).
- **Fix**: delete the contact and its counter first (the conditioned transaction), then clear the pets best effort. A failure to clear leaves a dangling id, which is already handled.
- **Owner**: backend-developer.

### MINOR-5: the web client does not resume a delete answered 503 with `retry-after`

- **Where**:
  - `apps/web/src/api/documents.ts:434-459` (`useDeleteDocument`)
  - `apps/web/src/documents/DocumentViewerPage.tsx:174-190`
- **Why**: the server design (D9, 006-N) relies on the client retrying a budget-stopped delete. The hook surfaces the 503 as "delete failed" and leaves the document `deleting` until the user finds and clicks the resume action. On dev throttling, a 20-link document will regularly need one retry.
- **Fix**: in `mutationFn`, when `ApiClientError.status === 503` and a `retry-after` header is present, wait that long and resend without `If-Match`. Do this at most 3 times, then show the error. Add a test with a fake timer. spec-compliance should confirm the expected UX against FR-118 / CL-11.
- **Owner**: frontend-developer.

### MINOR-6: after the 3-minute polling budget, the documents that are ready are never reported

- **Where**:
  - `apps/web/src/api/documents.ts:223` (`done` requires every id settled)
  - `apps/web/src/documents/UploadDialog.tsx:422-429`
  - `apps/web/src/records/components/RecordDocuments.tsx:100-110` and `:190-193`
- **Why**: with 10 files, a single file still `processing` at 3 minutes keeps `done` false for good. As a result, `onAvailable` is never called for the 9 available ones ("Upload and link" does not link them), the vault list and usage are not invalidated, and `waiting` / "left early" stays on screen indefinitely. MAJOR-1 makes the stuck-file case more likely.
- **Fix**:
  - Treat `timedOut` as an end too. Announce the ids that are `available` once, and keep polling the remaining ids at the slow rate while the host is mounted. The alternative is to stop polling and show "still checking".
  - Clear `waiting` when that end is reached.
  - Add a test with one id pending past `POLL_STOP_MS`.
- **Owner**: frontend-developer.

### MINOR-7: reopening the upload dialog aborts the previous session's uploads and drops its callbacks

- **Where**:
  - `apps/web/src/documents/UploadDialog.tsx:111-119` (a new `key` on every open)
  - `apps/web/src/documents/UploadDialog.tsx:214-219` (unmount aborts `abort.current`)
  - `apps/web/src/documents/UploadDialog.tsx:208`, `:348-349` and `:406-407` (one controller ref, overwritten by `retryFile`)
- **Why**: the file header says the state lives on while the dialog is closed so that polling can continue. Reopening the dialog, for example a second "Upload and link" while the first batch is still sending, remounts the body. The unmount aborts the in-flight POSTs of the first batch and loses its polling and `onAvailable`, so those documents are never linked. Separately, the unmount aborts only the last controller: after a `retryFile`, the earlier sends keep running and call `setRows` on an unmounted component.
- **Fix**:
  - Keep one body per batch. Either do not remount while a batch is `sending` or `tracking` (only reset the form), or lift the batch (rows, tracked ids, callbacks) into the host.
  - Track every controller in a `Set` and abort all of them on unmount.
- **Owner**: frontend-developer.

### MINOR-8: accessibility, focus is lost after an unlink and at the zoom limits

- **Where**:
  - `apps/web/src/records/components/RecordDocuments.tsx:165-175` (the Unlink button disappears with its row when the record is refetched)
  - `apps/web/src/components/ui/ZoomControls.tsx:51`, `:62` and `:73` (a button becomes `disabled` while focused, at 100 % and 300 %)
- **Why**: in both cases keyboard and screen-reader focus falls back to `<body>`, which fails WCAG 2.4.3 (focus order). After an unlink the user also has to find the Undo button, which is in the live region.
- **Fix**:
  - After a successful unlink, move focus to the Undo button (it is rendered at once), and to the section heading once Undo expires.
  - In ZoomControls, use `aria-disabled="true"` plus a no-op handler instead of `disabled`, or move focus to the opposite button when a limit is reached.
  - Extend `ui-006.test.tsx` and `RecordDetailPage.test.tsx` with `document.activeElement` assertions.
- **Owner**: frontend-developer (accessibility-tester to re-check).

### NIT-1: the injected clock is bypassed in several reads

- **Where**:
  - `services/api/src/documents/presign.ts:294` and `:322`, and `services/api/src/documents/links.ts:52`: `getOwnedDocument` is called without `now`, so `isExpired` uses `new Date()` (`repository.ts:234`, `:261`).
  - `services/api/src/documents/presign.ts:239`: `createPresignedPost` signs with the system clock while `expiresAt` uses `documentsNow()`.
- **Fix**: pass `{ now: documentsNow() }`, or make `documentsNow()` the default in `getDocumentItem` and `batchGetDocuments`. For the POST, note the limitation or wrap it in a fake system time in tests.
- **Owner**: backend-developer.

### NIT-2: the `documents.hooks-registered` and `contacts.hooks-registered` markers prove nothing

- **Where**: `services/api/src/documents/handler.ts:60-62`, `services/api/src/contacts/handler.ts:44-46`, and `infra/scripts/check-bundles.mjs` `REQUIRED_MARKERS`.
- **Why**: each function only returns a literal and is exported from the entry, so the string is always in the bundle, whatever is tree-shaken. The `sideEffects: false` guard that does matter, the pet-purge `documents` unit, is real (`pets/pet-purge-worker.ts:84`, with the marker asserted on `-pet-purge-worker`).
- **Fix**: keep the markers only if a real registration is added later, or document them as placeholders in `check-bundles.mjs`.
- **Owner**: backend-developer.

### NIT-3: `gone()` and staging deletes on the versioned bucket

- **Where**: `services/api/src/doc-processor/vault.ts:445-450` and `:119-126`, `:440`.
- **Why**:
  - Every `gone` event deletes 23 keys (including 20 pages that usually never existed). Each one creates a delete marker in the versioned bucket. This is harmless with marker expiry, but it is wasted work.
  - When the event has no `versionId`, the staging delete only adds a marker, and the unscanned upload version stays as a noncurrent version.
- **Fix**: in `gone()`, use the stored `pages` when the item is `deleting`, and skip vault deletes when the item is missing and was never available. Make sure the lifecycle rule expires noncurrent `uploads/*/docs/*` versions quickly (T032).
- **Owner**: backend-developer, aws-infrastructure-engineer (lifecycle).

### NIT-4: upload replay edge cases

- **Where**: `services/api/src/documents/uploads.ts:179` and `:88-96`.
- **Why**:
  - The replay path in the catch uses `now: new Date(0)`, so a pending item past its TTL that has not yet been removed gets fresh POST forms. The processor then discards that upload as `gone`.
  - The same key reused with a different file count or body is not detected. The response silently describes the first request.
- **Fix**: use the real `now` and treat expired items as absent; there is no need for a fresh `pending_upload`. Optionally, store a body hash on the first item and answer 422 on a mismatch, following the 003 idempotency pattern if one exists.
- **Owner**: backend-developer.

### NIT-5: a step-1 delete cancellation with no condition item maps to 404

- **Where**: `services/api/src/documents/delete.ts:275-280`.
- **Why**: a non-condition cancellation, such as `ValidationError` on a `PDOC#` item, has no item at index 0 and falls into `mapFailure`, which answers 404.
- **Fix**: rethrow unless `reasons[0].code === 'ConditionalCheckFailed'`.
- **Owner**: backend-developer.

### NIT-6: download fallback to stale data

- **Where**: `apps/web/src/documents/DocumentViewerPage.tsx:162-167`.
- **Why**: when the refetch fails, `result.data` may still hold the previous URL (up to 4 minutes old), so the download starts with it instead of showing the error.
- **Fix**: check `result.isError` first.
- **Owner**: frontend-developer.

### NIT-7: unused `BatchWriteItem` grant on api-documents (R-14)

- **Where**: `infra/lib/stacks/api-stack.ts` (api-documents grants).
- **Fix**: remove the grant and assert its absence in `api-stack.test.ts`, as part of T024.
- **Owner**: aws-iam-security-engineer, aws-infrastructure-engineer.

### NIT-8: Idempotency-Key schema borrowed from reminders

- **Where**: `services/api/src/documents/handler.ts:27`, `services/api/src/contacts/handler.ts:21` (`ReminderIdempotencyKeySchema`).
- **Fix**: export a neutral `IdempotencyKeySchema` from `shared/api`, or alias it there. This is readability only.
- **Owner**: typescript-types-specialist or backend-developer.

## Checked and found correct (no action)

- **006-A upload**:
  - Deterministic ids per key and index.
  - One transaction with the pet checks and `attribute_not_exists` puts; a put failing with the same owner is a replay.
  - Quota fast refusal re-read uncached (`withFreshLimit`).
  - At most 100 items.
- **006-G commit**:
  - Reason indexes are correct (0 for the document, 1 for the counters, 2+2i for the pets).
  - Dropped pets are rewritten through `#petIds = :remaining`.
  - The uncached quota re-check happens once.
  - `REMOVE expiresAt`.
  - The first-file quota hole (`attribute_not_exists(used)`) is closed in code (`vault.ts:509-513`).
- **006-N delete**:
  - The step-1 transaction removes every `PDOC#`.
  - Steps resume from `deleteStep`; `setStep` returns false once the document is gone.
  - The final transaction is idempotent through its `#status = :deleting` condition.
  - The 503 maps to `retry-after`.
- **006-L / 006-M / 006-R links**:
  - The failure precedence matches data-model §3.
  - An existing link answers a 200 replay.
  - Orphan pairs retry without the missing counter side.
  - Record delete step 0 runs after the version check; the final delete is guarded by `docLinkCount`, with one re-run.
- **006-K patch**:
  - The `linkCount = :readLinkCount` guard.
  - `PDOC#` rewrites for kept pets when a display field changes, with `LSI1SK` following `docDate`.
  - The worst case stays under 100 items.
- **006-S purge**: (a), (b), (c) and the R-13 second pass with a phase cursor; budget expiry returns a cursor.
- **Contacts**:
  - Primary vet set is [ConditionCheck CONTACT#, Update META].
  - Dangling ids read as none.
  - The counter is guarded at the maximum.
  - LSI1 list reads are consistent.
- **Security**:
  - The scan gate is widened to `vault/*` only for the doc-processor principal, with the tag condition kept.
  - The doc-processor has no `GetObject` on `vault/`.
  - The presigned POST pins the key, `Content-Type` and the exact length, with no tagging or ACL field.
  - `TapAction` whitelists URL schemes.
- **Infra**: `install-native-modules` REQUIRED and FORBIDDEN lists, the `check-bundles` doc-processor asset assertions and the canvas lockfile integrity check are coherent with R-05 and R-14.
- **Export strip list** (R-09) includes `thumbKey`, `stagingVersionId`, `deleteStep` and `processingStartedAt`.

## Routing summary

| Owner | Findings |
|---|---|
| backend-developer | MAJOR-1, MINOR-1, MINOR-2, MINOR-3, MINOR-4, NIT-1, NIT-2, NIT-3, NIT-4, NIT-5, NIT-8 |
| dynamodb-data-modeler | MAJOR-1 (data-model §4/§8 wording, takeover value) |
| frontend-developer | MINOR-5, MINOR-6, MINOR-7, MINOR-8, NIT-6 |
| aws-infrastructure-engineer / aws-iam-security-engineer | NIT-3 (lifecycle), NIT-7 |
