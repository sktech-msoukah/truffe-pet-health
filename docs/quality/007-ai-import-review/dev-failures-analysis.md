---
investigation_id: INV-2026-12-27-001
feature: 007-ai-import-review
task: T042 (dev acceptance, fake extractor) - failure analysis
status: complete
date: 2026-12-27
target: dev eu-west-1, main 49c7e05 (version tag in every Lambda log line)
inputs: dev-verification.md, .tmp/run007-acceptance.log (run 1), .tmp/run007-acceptance2.log (run 2), CloudWatch Logs 20:30-21:40 UTC, DynamoDB truffe-pet-health-dev-main (Query / COUNT only), offline reproductions in .tmp/repro/
---

# 007 dev acceptance failures: root causes

16 failures (15 in `tests/acceptance/imports`, 1 in `documents/us-043`) come from **7 root causes**: 3 product bugs, 3 test bugs and 1 environment/test-design issue.

| # | Root cause | Class | Failures explained | Owner |
|---|---|---|---|---|
| RC-1 | Worker scrub reads raw `dd.mm.yyyy` dates as phone numbers (`09.05.2027`) | **product bug** | us-045 FR-127/128, us-045 FR-130, us-048 FR-141, us-049 FR-146 booster, us-049 FR-147 | backend-developer |
| RC-2 | `review_incomplete` details return counts, the contract specifies arrays of group ids | **product bug** (plus a test count) | us-048 FR-142 | backend-developer, test-writer |
| RC-3 | `ImportCreateSchema` per-array `.max(10)` hides `too_many_files` | **product bug** | us-044 FR-123 | backend-developer |
| RC-4 | `acceptProposal` helper drops the bumped version, so the follow-up reject is a stale 409 | **test bug** | us-049 FR-146 decline all | test-writer |
| RC-5 | us-047 accepts an unmapped-valence vaccination without choosing valences (CL-16) | **test bug** | us-047 FR-138 edit/reject, then DISC-3 and FR-214 double confirm | test-writer |
| RC-6 | Deletion polls count S3 versions and delete markers on a versioned bucket | **test bug** | us-047 FR-145 discard, us-046 FR-134 originals not kept | test-writer |
| RC-7 | Vault sources have no `sourceSha256`, so the fake extractor returns `other_or_unreadable` | **test bug** (a fake-extractor limit, by design) | us-044 FR-125 | test-writer |
| RC-8 | SC-006-003: p95 of 15 samples is the max; one new-sandbox first call (run 2) and the API GW stage throttle (run 1) | **environment / test design**, not a 007 regression | documents us-043 SC-006-003 | test-writer |

A **latent test conflict appears once RC-1 is fixed**: us-045 FR-131 ("No inferred validity") passes today only because of RC-1. See RC-1, knock-on (d).

---

## RC-1: dates scrubbed as phone numbers before normalisation (product bug)

**Symptom**: the rabies proposal from `passport-legacy-rabies.png` has `validUntil: not_found`, but `date` and `validFrom` (`10.05.2024`) are found.

**How the fake extractor picks its fixture on dev** (ruled out as a cause): it uses the SHA-256 of the scanned staging bytes and the page number. `doc-processor/imports.ts:334` writes `FILE#.sourceSha256 = sha256(staging input)`. `worker/extract.ts:95,249` passes `pageRef { sourceSha256, page }`. `ai/fake.ts:77` looks up `fixtures[sourceSha256].pages[page]` in the statically bundled set (`ai/fixtures-static.ts`, `fixtures/index.json`). The local SHA-256 of `tests/fixtures/imports/passport-legacy-rabies.png` is `9b9eef14...991426`, which equals the index entry. Product, batch and date also come back right, so the right fixture was served.

**Root cause**: `worker/extract.ts:123-142` `storedItems()` runs `looksPersonal(name, value)` (`aggregate/scrub.ts:12-17`) on the **raw** model value before the `PAGE#` checkpoint is written. Only `aggregate()` normalises later. `PHONE_NATIONAL = /(?:\(\d{2,4}\)|\b0\d{1,3})[\s.-]?\d{2,4}(?:[\s.-]?\d{2,4}){2,}/` matches any dot or dash date whose day starts with `0`:

```
node: "09.05.2027" -> PHONE_NATIONAL true      "10.05.2024" -> false
      "05.03.2026" -> true                     "2027-05-09" -> false (ISO, after normalise)
```

`storedItems` turns the field into `{ status: 'not_found' }`. The unit tests never see this: `normalise.test.ts` and `aggregate/index.test.ts` feed the fixtures straight into `aggregate()`, where `scrubItems` runs **after** `normalisePage` on ISO dates. The worker tests do not assert any date that starts with `0`.

**Evidence**
- Offline repro `.tmp/repro/rabies-scrub.ts` (tsx): `storedItems` on the fixture gives `validUntil {"status":"not_found"}` and keeps `date {"status":"found","value":"10.05.2024",...}`.
- DynamoDB (Query on `IMPORT#<id>`, `PAGE#` prefix, run 2 leftovers still within TTL): `PAGE#` items of imports `XVYR45YXFRXWK88RH9BWDYH17P`, `SWGV7TJGA9NH1K86F5FWXCYANW`, `K7W1T32BGSYADYDDCYYFE22T06` and `2MVJPWXSZ00QH5MZQVHRQ6T0S9`, section `rabies_vaccination`: `date found "10.05.2024"`, `validFrom found "10.05.2024"`, **`validUntil {"s":"not_found"}`**. The `other_vaccinations` page in the same imports keeps `validUntil found "20/03/2027"`: slashes are not phone separators.
- Offline repro `.tmp/repro/nine.ts`: the 9-file us-045 batch run through `storedItems` and then `aggregate` gives the dev result (`validUntil not_found`). Without the worker scrub it gives `found 2027-05-09`.

**Impact beyond the tests**: any real model output with a dot or dash date on day 01 to 09 (`date`, `validFrom`, `validUntil`, `dateOfBirth`, `implantationDate`, `issueDate`) is silently erased. Expect about 30 % of passport dates.

**Fix** (backend-developer)
1. `services/api/src/imports/aggregate/scrub.ts`: exempt date and time fields from the phone patterns. The e-mail check stays. Change the signature to `looksPersonal(name, value, kind?)` and skip `PHONE_INTL` and `PHONE_NATIONAL` when `name === 'time'` or when `kind` is given and `DATE_FIELDS[kind].includes(name)` (`packages/shared/src/imports/extraction.ts:213`). Call it from `scrubField(name, field, kind)` / `scrubItems` with `item.kind`.
2. `services/api/src/imports/worker/extract.ts:135`: pass `item.kind` to `looksPersonal(name, f.value, item.kind)` (`RawItem` already carries `kind`).
3. Tests:
   - `worker/extract.test.ts`: `storedItems` on the `passport-legacy-rabies` fixture keeps `validUntil` `09.05.2027`.
   - `aggregate/scrub.test.ts`: `looksPersonal('validUntil','09.05.2027','rabies_vaccination') === false`, and a `clinicName` "06 12 34 56 78" is still personal.
   - The scenario suite (`scenarios/pipeline.test.ts`): one assertion that the rabies proposal built by the worker has `validUntil 2027-05-09`, so the worker path is covered end to end.

**Knock-ons explained by RC-1**
- (a) us-045 FR-127/128 (`valueOf(rabies,'validUntil')` undefined) and FR-130 (`status not_found`).
- (b) us-048 FR-141: the merge fills only empty fields. The import has no `validUntil`, so the existing record stays without one (line 119).
- (c) us-049 FR-146 booster and FR-147 update: `reminder-proposals.ts:310-340` derives a booster from `validUntil`. Only the `Rappel DHPPi` (stamped page, `20/03/2027`, leads `[7,0]`, which is correct for a non-rabies valence) is offered, with no `Rabies booster` 60/30/7 (`RABIES_BOOSTER_LEADS`, line 49).
- (d) **Latent conflict, us-045 FR-131** ("page without valid until gives not_found"). In the 9-file import, `rabies-no-valid-until.png` and `passport-legacy-rabies.png` have the same kind, date and product. Both go to the "unassigned" group, because the two chips make two numbered groups and the rabies files carry no identity (`group.ts`). So they **merge into one proposal** (`merge.ts` `recordKey`, CL-16 "same record on several pages becomes one proposal"). `.tmp/repro/nine.ts` shows one `rabies_vaccination` proposal in group `g3` with sources from both files. Today that merged proposal is `not_found`, so FR-131 passes. After the fix it will be `found 2027-05-09`, and **FR-131 will fail** while FR-127/130 pass. **Test fix** (test-writer): in `tests/acceptance/imports/us-045.acceptance.test.ts`, drop `rabies-no-valid-until.png` from the 9-file batch and give FR-131 its own one-file import (`runImport(suite, { target, files: [fixture('rabies-no-valid-until.png')] })`). The merge behaviour is correct per CL-16.

---

## RC-2: `review_incomplete` details shape (product bug, plus a test expectation)

**Symptom**: us-048 FR-142 line 189: `details.unresolvedMismatches?.length` expected 2, got undefined.

**Root cause**: the contract (`contracts/openapi.yaml:1164-1169`) defines `unassignedGroups` and `unresolvedMismatches` as **arrays of strings** (group ids). The code returns integers: `review-model.ts:69-89` `GroupGaps { unassignedGroups: number; unresolvedMismatches: number }` and `confirm/index.ts:160-167`. The us-049 decline run's 409 body confirms it on dev: `"unassignedGroups":0,"unresolvedMismatches":0`. The unit test `routes/confirm.test.ts:355-360` asserts the number (`unassignedGroups: 1`), so it locked in the deviation.

**Fix**
- backend-developer: `services/api/src/imports/review-model.ts` `groupGaps()` returns `{ unassignedGroups: string[]; unresolvedMismatches: string[] }` (push `String(g.groupId)`). In `review-model.ts:306-307`, `canConfirm` uses `.length === 0`. `confirm/index.ts:160` uses `.length > 0` and passes the arrays in `details`. Update `routes/confirm.test.ts:359` to `unassignedGroups: ['<groupId>']` and add an `unresolvedMismatches` case. Check `grep -rn unassignedGroups apps/` (no web consumer found today).
- test-writer: `groupGaps` counts only groups with an **accepted** proposal (CL-14/15: nothing is written for a group whose proposals are all rejected). The test rejects Bruno's identification first, so only Mimosa's group blocks. In `tests/acceptance/imports/us-048.acceptance.test.ts:189`, change the assertion to `expect(blocked.body.details?.unresolvedMismatches).toEqual([mimosa!.groupId])`. The alternative is to accept both identifications and expect both ids. If the owner wants "a mismatch blocks even with nothing accepted", that is a spec change for se-architect, not a code bug.

---

## RC-3: 11 files give `too_big` instead of `too_many_files` (product bug)

**Symptom**: us-044 FR-123 line 205: no `too_many_files` in `details.issues`.

**Root cause**: `packages/shared/src/api/imports.ts:152-153` puts `.max(L.maxFiles)` on `files` and `vaultDocIds`. With 11 `files`, Zod fails the array check (`too_big`, path `files`) and the object `superRefine` (lines 155-185), which emits `too_many_files`, does not run. The contract (`openapi.yaml:86-89`, `:587`) promises `too_many_files`. The unit test `imports.test.ts:77-86` uses 10 files + 1 vault id, which passes both array maxima, so it misses the case.

**Evidence**: `.tmp/repro/eleven.ts` (tsx) on `ImportCreateSchema` with 11 png files gives `[{"code":"too_big","path":["files"]}]`.

**Fix** (backend-developer): in `packages/shared/src/api/imports.ts`, drop `.max(L.maxFiles)` from both arrays and let the object-level total check report `too_many_files`. This is the 006 pattern (`api/documents.ts:147-156`, the array `superRefine` with `addIssue('too_many_files')`). If a hard bound is wanted against oversized bodies, add a large one (for example `.max(100)`) that the documented limit never reaches. Add unit cases: 11 `files` alone and 11 `vaultDocIds` alone give `too_many_files` and no `too_big`. Then check that the web wizard still refuses before any request (CL-02). Note that the 31-page part of FR-123 **never ran on dev**, because the test stopped at line 205. It needs the next run.

---

## RC-4: decline-all, stale version after a refused accept (test bug)

**Symptom**: us-049 "Declined..." confirm 409 `review_incomplete`, `undecided: 2`.

**Evidence** (api-imports `Request rejected`, run 2, import `Y2BN72CV8H1SNSMPBKPF9YBFC7`: 3 files, 4 proposals = rabies, DHPPi, 2 prescription pages):

```
20:55:12.797 ACKNOWLEDGEMENT_REQUIRED 409   accept -> ack needed
20:55:13.754 VALIDATION_FAILED 400          accept after ack refused (prescription 1)
20:55:14.219 VERSION_CONFLICT 409           reject with the ORIGINAL version
20:55:14.685 ACKNOWLEDGEMENT_REQUIRED 409
20:55:15.633 VALIDATION_FAILED 400          prescription 2
20:55:16.106 VERSION_CONFLICT 409           reject, stale version again
20:55:18.124 RESOURCE_READ_ONLY 409         confirm: review_incomplete, undecided 2
```

**Root cause**: `tests/acceptance/imports/helpers.ts:641-659` `acceptProposal`. When the 409 asks for acknowledgement, the helper ticks the fields, which bumps the version, and accepts again. If that accept is refused (400), the helper returns `{ ok:false }` **without the current proposal**. The test (`us-049.acceptance.test.ts:263-271`) then calls `rejectProposal(s, id, p)` with the stale `p.version`, gets 409 `VERSION_CONFLICT`, and ignores the result. `decideAll` (`helpers.ts:676-697`) has the same latent bug (there it throws). The 400 on the 2025 prescription is the expected FR-140 manual-entry validation. The test already plans for it with "else reject".

**Fix** (test-writer): in `acceptProposal`, return `proposal: current` (the ticked body) on every failure path, for example `{ ok:false, status, error, proposal: current }`. In `decideAll` and the us-049 decline test, reject with `a.proposal ?? p`. In the us-049 test, also assert the reject's `ok`, so that a stale reject fails at the right line.

---

## RC-5: us-047 edit-and-reject: valences not chosen (test bug), with 2 knock-ons

**Symptom**: 400 `VALIDATION_FAILED [fields.valences required]` (dev log `20:55:41.850 VALIDATION_FAILED 400` in the us-047 window).

**Root cause**: the `handwritten-date.json` fixture has `valencesText: not_found`. `aggregate/build.ts:22-33` therefore adds the synthetic `valences` field (`not_found`, `requiresAck`). `proposal-body.ts:297-305` `mapRecordBody` returns `fieldIssue('valences','required')` when no valence is mapped or chosen. That is CL-16 ("an unmapped valence leaves `valences` empty and flagged for **choice**") together with CL-20 (same validation as manual entry, where `valencesMin: 1`). Acknowledging the field alone does not give a value. The test sends only `edits: { date: '2025-04-03' }`.

**Fix** (test-writer): `tests/acceptance/imports/us-047.acceptance.test.ts:180-182`, `edits: { date: '2025-04-03', valences: 'DHPPi' }`. `valenceCodes()` (`proposal-body.ts:232`) accepts codes or abbreviations. Optionally assert `corrected.proposal?.fields.valences` `edited: true`.

**Knock-ons**:
- "Every proposal decided / DISC-3" (`undecided` 3, not 0): the previous test stopped before rejecting the stamped page and accepting rabies.
- FR-214 double confirm (both 409 `review_incomplete`): same cause.

Both pass once RC-5 is fixed. No product gap: `postConfirm disc3:false` answered 400 and nothing was written, as asserted before the failing line.

---

## RC-6: deletion polls never see an empty prefix (test bug)

**Symptom**: us-047 FR-145 discard and us-046 FR-134 "originals not kept" time out after 90 s.

**Deletion does happen, quickly**
- Discard is **synchronous** in the DELETE request: `routes/discard.ts` calls `completeDiscard()`, then `repository.ts:1711-1785` (`deleteImportChildren`: consistent Query, `BatchWriteItem` deletes, `DeleteObjects` of the deterministic keys; then `finishDiscard` sets `discardStep = done`). DynamoDB: `IMPORT#3EG1WE0314ETP0AE235YT6J130` and `IMPORT#2GV9BJMAF7VS0AD8SKWZJWD5X5` hold only `META` (`status discarded`, `discardStep done`). The children are gone.
- "Originals not kept" is asynchronous, through the `import-originals` branch of doc-processor. Dev log: `20:57:58.791 ImportOriginalsDone outcome originals_done importId 99B03RVKHAA7XBCS604603TT30 keepOriginals false durationMs 87`, 3 s after the confirm.

**Root cause**: the documents bucket is **versioned** (`infra/lib/constructs/buckets.ts:207`). The design deletes without `VersionId` (`infra/lib/constructs/imports.ts:282` comment, `documents/storage.ts:28-44`), so each delete leaves a delete marker and a noncurrent version that the `imports/` lifecycle expires after 1 day (`buckets.ts:58-60,100`, FR-134 / NFR-035). The test helper `s3KeysUnder` (`tests/acceptance/pets/helpers.ts:235-249`) runs `s3api list-object-versions` and returns **Versions + DeleteMarkers**. After a correct delete it is never empty within 90 s.

**Fix** (test-writer): add `currentKeysUnder(rt, bucket, prefix)` to `tests/acceptance/pets/helpers.ts`, using `s3api list-objects-v2 --prefix` (current objects only). Use it in `us-047.acceptance.test.ts:271` and `us-046.acceptance.test.ts:175`. Keep `s3KeysUnder` where versions matter (006 purge checks). Optionally also assert that a `DeleteMarker` exists per key (proof of the delete). No product change.

---

## RC-7: vault sources give 0 proposals with the fake extractor (test bug)

**Symptom**: us-044 FR-125, `review.proposals.length` 0 (expected at least 2).

**Evidence**: worker log for `2GV9BJMAF7VS0AD8SKWZJWD5X5` (2 vault files): `ImportPageExtracted` x2 `outcome done`, `ImportFinished ready_for_review files 2 pagesDone 2 proposals 0`. The vault pipeline itself works (pages read from `vault/` keys, `worker/extract.ts:96-99`; the test's view, `source vault`, and `uploads: []` assertions passed).

**Root cause**: the fake extractor is keyed by `FILE#.sourceSha256`, which is "of the scanned staging bytes" (spec CL-05) and is written only by the imports branch of doc-processor for **uploads**. `routes/create.ts:225-237` builds vault `FILE#` items without it, which is by design (`worker/extract.ts:51` "empty for a vault source without one"). With `sourceSha256 = ''`, `fake.ts:78` returns `other_or_unreadable`. The 006 vault stores a re-encoded image (`vault-image.ts`), so even a hash of the vault object would not match the fixture index.

**Fix** (test-writer): in `tests/acceptance/imports/us-044.acceptance.test.ts:275`, assert what the fake extractor can show for vault sources: `review.pages` has 2 entries with `outcome: 'done'` and `fileId`s of the two vault files, and `done.view.status` is `ready_for_review`. Drop `proposals.length >= 2` in fake mode, with a comment that the real-model run (`bedrock.acceptance.test.ts`, T043) covers extracted content. A product alternative (copy a staging hash onto the 006 `Document` at vault processing and into `FILE#.sourceSha256`) changes the 006 data model for a test-only benefit. It is not recommended. If wanted, it goes to se-architect.

---

## RC-8: documents us-043 SC-006-003 (environment / test design, not a 007 regression)

**Run 2 (view p95 509 ms)**. The api-documents platform reports for the measurement window (20:53:32-20:53:36 UTC) show warm invocations of 7 to 60 ms on sandbox `...fffb08`. A request started at `20:53:35.080` (179 ms) and its report ended at `35.261`. The next sequential call arrived at `35.242`, while that sandbox was still finishing, so it went to a **new sandbox** `...63ee0c`. That sandbox was proactively initialised at `20:53:32.845` (`initDurationMs 723.9`) and its first invoke took **490.7 ms** (lazy SDK, KMS and S3 client setup). 490 ms plus about 20 ms of network is the 509 ms sample. `measureRead` (`tests/acceptance/documents/helpers.ts:337-354`) takes 15 samples, and `p95()` (`tests/acceptance/identity/helpers.ts:142-145`) picks index `ceil(15*0.95)-1 = 14`, **the maximum**. So one outlier fails the budget. Run 1 measured the same route at p95 87 ms. No file under `services/api/src/documents` changed since 006 (`git log` last commit `ffc8839`, 006), and warm durations are unchanged.

**Run 1 (download 429)**. The 4 routes are timed back to back: 4 x (2 warm-ups + 15) = 68 calls at about 20 calls/s. The dev stage throttle is `apiThrottle { rateLimit: 10, burstLimit: 20 }` (`infra/config/dev.ts:35`, `api-stack.ts:442-443`). The documents routes have no app-level read limit (`documents/handler.ts`), and api-documents logged no `Request rejected 429` in 20:36-20:52. The 429 therefore came from API Gateway, once the burst bucket was empty, on the last route. The record and document cleanups that answered 429 in run 1 fit the same pattern. 007 adds 8 import suites that poll the API on the same stage, which makes this more likely than in 006.

**Fix** (test-writer), in `tests/acceptance/documents/helpers.ts` `measureRead`:
- (a) pace the samples under the stage rate, for example `await sleep(120)` between calls (about 8 calls/s, well under 10 rps / 20 burst), and pause about 2 s between routes;
- (b) take 40 samples (p95 is then the 38th of 40, so one cold sandbox does not decide it), or retry a single 429 once after `retry-after` without recording it.

No product or infra change is needed. Raising the dev stage throttle is possible (aws-infrastructure-engineer, `infra/config/dev.ts`) but not recommended: the low limit is a deliberate cost guard.

---

## Other observations (no test failed on them)

1. **doc-processor `TransactionConflictException`** at `20:55:26.305` (`DocProcessorFailed`, request `7d77400c...`): it happened during the parallel preparation of the 9 files of `3EG1WE0314ETP0AE235YT6J130`. Nine concurrent `FILE# + META ADD filesPending -1` transactions collide on META. The Lambda async retry recovered it, and all 9 files were prepared and the import finished. It is cosmetic, but every 9-file batch logs an ERROR and loses about 1 s. Optional (backend-developer): retry `TransactionConflictException` in process (2 to 3 tries with jitter) in the `completeFilePreparation` path of `doc-processor/imports.ts`, so that the error alarm does not fire on normal batches.
2. Leftover `PAGE#` checkpoints of imports owned by deleted test users remain until their TTL (`expiresAt`). This is expected (TTL clean-up). No action.

## Next run

After RC-1 to RC-7 and the us-045 FR-131 split (RC-1 d) are fixed, rerun the 10 files of run 2. That needs **2 sign-ups** (main plus the us-044 "fresh" DISC-2 user), mindful of the cap reset at 09:00 UTC. us-044 FR-123's 31-page batch and the 2 skipped us-044 tests have not run on dev yet.

## Method and tools

- Tier 0 (project): spec.md CL-02/05/14/15/16/20, contracts/openapi.yaml, data-model 007, tasks T014/T018/T036, code under `services/api/src/imports/**`, `doc-processor/{imports,import-originals}.ts`, `packages/shared/src/api/imports.ts`, the infra buckets, the dev config, and the acceptance helpers and suites.
- Read-only AWS (profile AdministratorAccess-704031302855, eu-west-1): `logs filter-log-events` on `truffe-pet-health-dev-{import-worker,api-imports,api-documents,api-records,doc-processor}`; `dynamodb query` on `IMPORT#<id>` partitions (no Scan). No write, no Bedrock call, nothing in prod.
- Offline reproductions (tsx, no network): `.tmp/repro/rabies-scrub.ts`, `.tmp/repro/nine.ts`, `.tmp/repro/eleven.ts`.
- Context7 was not needed: every finding is in project code (Zod array `.max` short-circuiting the object refinement was reproduced directly).
