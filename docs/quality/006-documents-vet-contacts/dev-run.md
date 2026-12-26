# 006 dev run (T035, scope: 006 only)

Date: 2026-12-26 (19:03 to 19:10 UTC). Target: AWS dev (eu-west-1, stacks `TruffePetHealth-Dev-*`), main merged as c85a6b5 (the `version` field of the Lambda logs reads c85a6b5). Tests from the branch `006-documents-vet-contacts` (bcc3f7d) plus 2 test-only fixes (uncommitted). Prod untouched. The run user is the reused acceptance account of 005 (no new sign-up, no Cognito email sent). Nothing deletes a pet, so 0 Step Functions executions from this run.

**Verdict at the first run: PARTIAL (P1 fixed and rerun green, see "Rerun after P1 fix" at the end). 25 passed, 1 failed (PRODUCT BUG P1, FR-119), 1 skipped (RUN_SLOW). Smoke 61/61.**

## Results

| Step | Result |
|---|---|
| Smoke (4 files incl. `documents.smoke.test.ts`) | 61 passed, 0 failed |
| Acceptance 006, run 1 (3 files, 27 tests, 131 s) | 23 passed, 3 failed, 1 skipped |
| Rerun of us-042 + us-058 after fixing 2 test assumptions (73 s) | 16 passed, 1 failed (P1), us-043 not rerun (it passed) |

| File | Final | Notes |
|---|---|---|
| acceptance/documents/us-042 (US-042) | 9 pass, 1 fail | fail = P1 (password-protected PDF) |
| acceptance/documents/us-043 (US-043) | 9 pass, 1 skipped | skipped = real 5 min expiry (RUN_SLOW not set, as instructed) |
| acceptance/contacts/us-058 (US-058) | 7 pass | |

Per user story: US-042 9/10, US-043 9/9 run (1 skipped), US-058 7/7.

## Failures

1. US-042 FR-119 "Rejected file" (assertion `reason: password_protected`): **PRODUCT BUG P1.** The password-protected PDF is rejected with `reason: "infected"` instead of `password_protected`; the `.docx` renamed `.pdf` correctly gives `unsupported_format`. Evidence: av-scanner log `instream(local): Heuristics.Encrypted.PDF FOUND` then `AV scan completed status=infected` (ScanResult=1); doc-processor `DocumentProcessed outcome=infected` for that docId. Root cause: `services/av-scanner/config/clamd.conf:40 AlertEncrypted yes` (000 PFR-009, unit test `clamd-client.test.ts` "maps encrypted PDFs to infected") makes ClamAV flag every encrypted PDF before the processor can classify it, so the `password_protected` rejection of FR-119 is unreachable on dev, and the owner gets an "infected" message for a harmless file. Owner: backend-developer / aws-infrastructure-engineer with se-architect (spec conflict between 000 PFR-009 and 006 FR-119: either `AlertEncrypted no` for documents, or classify `Heuristics.Encrypted.PDF` as `password_protected` in the scanner/processor). Test kept strict. It was rerun once and failed identically (deterministic).
2. US-042 FR-114 "Too large / too many": test assumption, fixed. The wire `ValidationIssue` is `{ path, code }` only (`toValidationIssues` drops params), so `params.max` is not in the response. The test now checks the code and the path (`file_too_large` on `sizeBytes`, `too_many_files`); the 10 MB and 10 file limits are still proven by the 400 responses at 11 MB and 11 files. Note: the contract text says "params.max = ..." for these codes; it is not on the wire, which is consistent with all other issues, so this is a contract wording point for the architect, not a defect.
3. US-058 FR-174 "Delete": test assumption, fixed. The timeline query parameter is `categories` (not `category`); `category=visit` is rejected by the strict query schema. Passed on rerun (primary vet removed from the pet, visit kept the vet name as text).

Other T029 assumptions (LIMIT_REACHED 409 + details, staging key format, pet `primaryVetContactId`, notification `document_rejected` with `params.docId`, visit `vetContactId`, `contact_not_found`) held: their tests passed.

## Timings (`.tmp/acceptance-006-timings.jsonl`, both runs combined, us-042 and us-058 appear twice)

| Metric | n | p50 | p95 | max |
|---|---|---|---|---|
| SC-006-002 upload-to-final (jpeg, 1 and 3 page PDF, rejections) | 25 | 3.5 s | 6.4 s | 6.8 s |
| POST /v1/documents/uploads | 24 | 131 ms | 905 ms | 1.7 s |
| SC-006-003 GET /v1/documents | 15 | 88 ms | 135 ms | 135 ms |
| SC-006-003 GET /v1/documents/{docId} | 15 | 50 ms | 94 ms | 94 ms |
| SC-006-003 GET .../view | 15 | 48 ms | 72 ms | 72 ms |
| SC-006-003 GET .../download | 15 | 47 ms | 90 ms | 90 ms |
| SC-006-003 GET /v1/contacts | 30 | 57 ms | 103 ms | 131 ms |

SC-006-002 target (90 s warm, 180 s cold): met with a wide margin (max 6.8 s). SC-006-003 budget (400 ms p95): met on all 5 reads.

## R-05: arm64 PDF render on dev

Doc-processor: nodejs22.x, arm64, 2,048 MB, timeout 120 s. Logs of the last hour: 25 invocations, all `platform.report status=success`, 0 error or warning lines, 25 `DocumentProcessed`: 17 available, 4 infected, 2 unsupported_format, 2 too_many_pages.

- Multi-page PDF (3 pages) reached `available` with `pages: 3` and its page renditions (test asserts `pages` and the viewer page list): render durations 2,284 ms, 1,547 ms, 1,838 ms (the first was the 3-page timing run of run 1; all warm).
- 21-page PDF: `too_many_pages` in 1,022 ms and 95 ms.
- Single images: 190 to 600 ms. Cold starts: init 0.84 to 1.06 s.
- Max memory used over all invocations: 350 MB of 2,048 MB (17 percent); 343 to 350 MB on the PDF renders.
- Verdict R-05: arm64 render proven on dev, large headroom in memory and time (memory could be lowered later if cost matters).

## Skipped steps and why

- Cross-account (user B) scenarios of us-043 and us-058 and the 006 cross-account registry entries (step 3): no user B token was available (a second sign-up was not authorised for this run). The tests returned early with the logged warning, so they count as passed vacuously in the numbers above and are NOT verified. To prove them, seed user A (pet, record, doc, contact) and set `ACCEPTANCE_USER_B_TOKEN`, `ACCEPTANCE_USER_A_*`, `ACCEPTANCE_RESOURCE_IDS` (petId, recordId, docId, contactId).
- US-043 real expiry (5 min 10 s): RUN_SLOW not set.
- 003/004/005 regression suites: out of scope by owner decision.

## Quota and cleanup

- The quota test passed and its restore assertion held: after the run `GET /v1/documents/usage` answers `usedBytes: 0` and `COUNTERS.storageBytesUsed` is absent (as before the run).
- Leftovers after the run (read through the API): 0 documents, 0 contacts. No cleanup error was logged by the trackers. The fixed pets Rex and Mina and the run user were kept (not deleted, by design).
- Step Functions executions started by 006: 0 (no pet deleted). Not checked in the console.

## Not done

Stored-object metadata check and the R-3 scanner queue behaviour with vault skips were not part of this scoped run. T035 stays unticked (P1 open; the cross-account step is unproven).

## Rerun after P1 fix

Date: 2026-12-26 (20:09 to 20:11 UTC). Target: AWS dev, main d9e13d4 (PR #54, deploy run 51999153547, scanner image rebuilt; the `version` field of the doc-processor logs reads d9e13d4). Only `acceptance/documents/us-042.acceptance.test.ts` was rerun, same env as before.

**Result: US-042 10/10 passed (79 s). P1 is closed.** With the earlier runs: US-042 10/10, US-043 9 passed + 1 skipped (RUN_SLOW), US-058 7/7, smoke 61/61.

Log evidence (last 30 minutes, read-only):
- doc-processor: 11 `DocumentProcessed` lines of the rerun: 6 available, 1 unsupported_format, 1 **password_protected**, 1 infected (EICAR), 1 too_many_pages, plus 1 more available. The encrypted PDF reports `outcome=password_protected`, 110 ms after the `.docx` renamed `.pdf` (`unsupported_format`).
- av-scanner: `Heuristics.Encrypted.PDF FOUND` then `AV scan completed status=infected, signature=Heuristics.Encrypted.PDF` at 20:10:18, and this line carries NO `ScanResult` metric (every other scan of the rerun, clean and EICAR, has one). So the gate still tags the object infected but the infected-detected metric is not fed by encrypted PDFs.
- Alarm `av-infected-detected` (dev): `describe-alarm-history` shows only the run 1 transitions (OK to ALARM 19:05:50 UTC, back to OK 19:24:50 UTC, caused by the earlier encrypted-PDF and EICAR ScanResult metrics). No state change during or after the rerun; current state OK. The rerun's EICAR scan still emits its ScanResult metric (expected).

Closure: T035 ticked with scope 006 only by owner decision. The cross-account user-B steps stay unverified (no second account) and are on the end-of-project list. The 005/004/003 regression suites were out of scope.
