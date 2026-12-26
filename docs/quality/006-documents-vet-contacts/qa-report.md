# T036 QA acceptance, feature 006 (US-042, US-043, US-058)

Date: 2026-12-26. Desk QA built from existing evidence only. I ran nothing against AWS, started no sign-up, left nothing running, committed nothing. API evidence: AWS dev (eu-west-1), main `c85a6b5`, then `d9e13d4` after the P1 fix (PR #54), from `dev-run.md` (T035, 006-only scope). Browser evidence: mocked-network Playwright from `e2e-full-run.md` (T028; chromium, firefox, webkit, mobile-320). Unit and depth evidence: the suites cited in `spec-compliance.md`, `code-review.md` and `security-review.md`.

## Verdict: APPROVED WITH ENV-BLOCKED AND MANUAL

- 47 scenarios (US-042 15, US-043 15, US-058 13, plus 4 re-runs of earlier slices).
- **43 PASS (23 dev, 11 e2e, 9 unit), 1 ENV-BLOCKED, 2 MANUAL, 1 DEFERRED, 0 FAIL.**
- The one product defect found on dev (P1, a password-protected PDF rejected as `infected`, FR-119) was fixed by T039 (R-17) and passed on dev (us-042 10/10 on `d9e13d4`). No open defect.
- Honest limits:
  - Cross-account user-B steps are unverified on dev (no second account). The user-B tests returned early and count as passed vacuously in the dev run. They are not counted as PASS here.
  - After the P1 fix only us-042 was rerun. us-043 (9 passed, 1 skipped) and us-058 (7/7) come from the first run, and the fix does not touch their paths.
  - Two test-only fixes (the `params.max` assertion and the `categories` query parameter) were uncommitted at the time of the dev run. Check they are in the repository before T038.
  - No browser pass on the deployed CloudFront app. Browser behaviour is proven on the mocked network only.
  - 003/004/005 regression suites on dev were out of scope (owner decision). The older e2e specs were rerun (see `e2e-full-run.md`).
  - Not done in the dev run: the R-3 scanner queue check with vault skips, and a separate stored-object metadata read-back beyond us-042 "Location removed".

Evidence keys: DEV = `tests/acceptance/{documents,contacts}/<file>:<line>` on AWS dev. E2E = `tests/e2e/{documents,document-viewer,record-documents,contacts}.spec.ts` (mocked). UNIT = api, shared, web and infra suites (`spec-compliance.md` matrix).

## 1. Counts per story

| Story | Scenarios | PASS dev | PASS e2e | PASS unit | ENV-BLOCKED | MANUAL | DEFERRED | FAIL |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| US-042 Papers in one place | 15 | 10 | 1 | 3 | 0 | 1 | 0 | 0 |
| US-043 View, link, delete | 15 | 6 | 7 | 1 | 1 | 0 | 0 | 0 |
| US-058 Vet details | 13 | 6 | 3 | 2 | 0 | 1 | 1 | 0 |
| Re-runs (US-022, 024/028, 011, 010) | 4 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| **Total** | **47** | **23** | **11** | **9** | **1** | **2** | **1** | **0** |

Dev results by file: us-042 10/10 (rerun after P1), us-043 9 passed and 1 skipped (real 5 min expiry, `RUN_SLOW` not set), us-058 7/7, smoke 61/61.

## 2. Per-scenario table

### US-042 (15)

| Scenario | Verdict | Evidence |
|---|---|---|
| Upload [FR-114, FR-115] | PASS dev | DEV us-042:64; E2E documents:429 |
| Rejected file [FR-119] | PASS dev | DEV us-042:121 (`.docx` as `.pdf` gives `unsupported_format`; the encrypted PDF gives `password_protected` after T039, 10/10 on `d9e13d4`); E2E documents:505; UNIT vault, scan-reaction |
| Too large / too many [FR-114] | PASS dev | DEV us-042:143 (wire issues `file_too_large` and `too_many_files`, limits proven by 400 at 11 MB and 11 files); E2E documents:367, 408 |
| Quota [FR-120] | PASS dev | DEV us-042:179 (counter restored, `usedBytes: 0` after the run); E2E documents:531, 552, 586 |
| Each file is one document [FR-114, FR-115] | PASS dev | DEV us-042:101; E2E documents:429 |
| Account-level document [FR-114] | PASS dev | DEV us-042:101 (in "All documents", in no pet's list) |
| Infected file [FR-119, NFR-012] | PASS dev | DEV us-042:220 (EICAR via `eicarBytes()`, rejected, notification `document_rejected`, staging version gone, never served). SC-006-008 |
| Scan or processing still running [FR-114] | PASS e2e | E2E documents:263, 619; DEV us-043:153 (pending document gives 409); UNIT polling tests |
| Location removed from photos [FR-119, NFR-021] | PASS dev | DEV us-042:253; UNIT `vault-image.test` (no EXIF, XMP, ICC) |
| HEIC photo [FR-114] | MANUAL | UNIT `vault-image.test` (HEIC to JPEG) passes. No HEIC upload on dev and none in a real browser: owner list M2 |
| More than 20 pages [FR-114, FR-119] | PASS dev | DEV us-042:282 (`too_many_pages`, 95 ms to 1.0 s); UNIT `pdf.test` |
| Empty or corrupted file [FR-119] | PASS unit | Empty refused client-side (E2E documents:367); truncated JPEG and corrupted PDF: UNIT `sniff`, `pdf`, `vault-image` tests. Not run on dev |
| Usage shown [FR-120] | PASS dev | DEV us-042:296; E2E documents:68, 241 |
| Two uploads racing the quota [FR-120, NFR-034] | PASS unit | UNIT depth `scenarios/quota-race.test.ts:71-142` (SC-006-006). Not on dev (needs two devices) |
| Upload to an archived pet refused [FR-114] | PASS unit | UNIT `uploads.test`, `quota-race.test.ts:191` (409 `pet_not_active`) |

### US-043 (15)

| Scenario | Verdict | Evidence |
|---|---|---|
| View and download [FR-116] | PASS dev | DEV us-043:107 (3-page PDF, 3 page addresses plus the original, `X-Amz-Expires=300`); E2E document-viewer:50, 107, 309 |
| Link [FR-117] | PASS dev | DEV us-043:191 (each shows the other) |
| Delete [FR-118] | PASS dev | DEV us-043:241 (record keeps its data, no linked document, usage decreases) |
| Access control [FR-121] | ENV-BLOCKED | Blocked part: user B opening my document (no second account). Dev-verifiable parts pass: DEV us-043:129 (tampered expiry gives 403 from S3), us-043:107 (300 s). The real expiry is covered by UNIT `presign.test.ts:108` (injected clock). The slow dev step (`RUN_SLOW=1`, us-043:302) was skipped. The user-B 404 on view, download and metadata (us-043:138) passed vacuously and is NOT verified. UNIT: `cross-account-registry.test` and the contract test |
| Zoom with the keyboard [FR-116, NFR-022] | PASS e2e | E2E document-viewer:217, 250, 282 (steps 100, 150, 200, 300 %, keys + - 0, Reset) |
| Image viewer [FR-116] | PASS unit | UNIT `DocumentViewerPage.test.tsx:153`; E2E document-viewer:138 (one image, no page controls) |
| Link from the record [FR-117] | PASS e2e | E2E record-documents:107, 131, 150; DEV us-043:191 |
| Upload and link from the record [FR-117] | PASS e2e | E2E record-documents:184, 228 (a rejected file is not linked). The auto-link has no record-level unit test (spec-compliance minor) |
| Unlink [FR-117] | PASS e2e | E2E record-documents:254, 277 (undo for 10 s); UNIT `links.test`, `scenarios/links.test` |
| Delete confirmation [FR-118] | PASS e2e | E2E document-viewer:485 (focus on "Keep document", Cancel deletes nothing); DEV us-043:241 (usage decreases) |
| Delete interrupted [FR-118] | PASS e2e | E2E document-viewer:519, documents:331; UNIT `scenarios/delete-resume.test` |
| Deleting a record keeps the document [FR-117, FR-082] | PASS dev | DEV us-043:218 |
| Edit details [FR-115, FR-213] | PASS dev | DEV us-043:173 (stale version refused); E2E document-viewer:400, 424 (Reload, Overwrite) |
| Viewer address expired [FR-121] | PASS e2e | E2E document-viewer:151 (fresh address from `/view`); no long-lived address stored (storage-inventory unchanged) |
| Unscanned file never served [FR-121, NFR-012] | PASS dev | DEV us-043:153 (409 on view and download); UNIT `buckets-scan-gate.test.ts:127-146`; E2E document-viewer:200 |

### US-058 (13)

| Scenario | Verdict | Evidence |
|---|---|---|
| Add a vet [FR-174] | PASS dev | DEV us-058:63 (+33 4 78 00 00 00, primary vet for Rex, on his profile); E2E contacts:137 |
| Invalid phone or email [FR-174] | PASS dev | DEV us-058:90 ("clinique@" refused, nothing created); E2E contacts:104 |
| Tap to call [FR-175] | MANUAL | The `tel:` href and 44 px target at 320 px pass: E2E contacts:489-530; UNIT `ContactActions.test`. "The phone app opens" is a device step: owner list M1 |
| Match from import [FR-176] | DEFERRED | 007 runs it on real imports. UNIT `match.test.ts` passes with "Clinique du Parc" (match), "CLINIQUE DU PARC - Dr Martin" (match, R-01) and "Clinique des Lilas" (no match, proposal). `createContact` exported for 007 |
| Invalid phone [FR-174] | PASS dev | DEV us-058:90; UNIT `phone.test`, `ContactFormPage.test` |
| Number without country code [FR-174] | PASS unit | UNIT `phone.test` and `contacts/service.test` (home country FR gives +33 4 78 00 00 00). R-07 fix verified by spec-compliance |
| Unsafe website [FR-174] | PASS e2e | E2E contacts:104; UNIT `ContactFormPage.test.tsx:56`, `api/contacts.test` (`invalid_url`) |
| Tap to email and open in maps [FR-175] | PASS e2e | E2E contacts:492, 532 (mailto, maps per platform, 44 px); UNIT `maps.test`. Real device open: part of M1 |
| Emergency clinic [FR-174] | PASS e2e | E2E contacts:68 (listed first, badge icon and text); UNIT `ContactsPage.test.tsx:23` |
| One primary vet per pet [FR-174] | PASS dev | DEV us-058:143 (set, clear, set again); UNIT `primary-vet.test`; E2E contacts:343 |
| Select a contact on a visit [FR-176] | PASS dev | DEV us-058:111 (resolved vet on the visit, foreign contact refused); E2E contacts:399, 442 |
| Select a contact on an appointment [FR-176, FR-076] | PASS unit | UNIT `records/documents-vet.test.ts:116-236`, `DetailPanel.test.tsx:351`. The contact is chosen at planning and kept on completion (R-11, accepted) |
| Delete a contact [FR-174] | PASS dev | DEV us-058:174 (Rex has no primary vet, the visit keeps the name as text); E2E contacts:264; UNIT `scenarios/delete-primary.test` |

### Re-runs of earlier slices (4)

| Scenario | Verdict | Evidence |
|---|---|---|
| (US-022, 003) Delete a pet removes its own documents [FR-055] | PASS unit | UNIT `pet-purge-worker.test.ts:213, 458-519`, `scenarios/purge.test`. No pet deleted on dev (005 rule) |
| (US-024/028, 005) A record shows its linked documents [FR-062, FR-075] | PASS dev | DEV us-043:191; E2E record-documents:107; UNIT `documents-vet.test.ts:81`, `RecordDetailPage.test.tsx:373` |
| (US-011, 002) Account deletion removes the vault [FR-024] | PASS unit | UNIT `purge-worker.test.ts:641-697` |
| (US-010, 002) Export contains the vault [FR-020] | PASS unit | UNIT `export-worker.test.ts:702-795` (also covers the R-09 strip-list fix) |

## 3. ENV-BLOCKED

| # | Item | Blocked part | State |
|---|---|---|---|
| E1 | Real email delivery (SES off, OQ-1) | Receiving any email | No 006 scenario sends email (spec: "No ENVIRONMENT-BLOCKED scenario"; `document_rejected` is in-app). Listed for completeness, nothing blocked |
| E2 | Cross-account user-B steps | Needs a second account and `ACCEPTANCE_USER_B_TOKEN` plus seeded ids | Scenario US-043 "Access control" is ENV-BLOCKED on this. Also unverified on dev: the US-058 contact cross-account test (us-058:158) and the 16 new 006 registry entries. To run: seed user A (pet, record, doc, contact) and set `ACCEPTANCE_USER_B_TOKEN`, `ACCEPTANCE_USER_A_*`, `ACCEPTANCE_RESOURCE_IDS`. Unit and contract evidence is green (`cross-account-registry.test`, `openapi-006.test`: 16 routes, JWT authorizer, 404) |

## 4. Reruns and defects

| Item | Result |
|---|---|
| P1 password-protected PDF rejected `infected` (FR-119 vs PFR-009) | Fixed by T039 (R-17, scanner verdict unchanged, consumer maps `Heuristics.Encrypted.PDF` to `password_protected`). Rerun on dev `d9e13d4`: us-042 10/10. Logs show `password_protected`. Side effect: encrypted verdicts emit no scan metric, so the `av-infected-detected` alarm no longer fires for them (FU6-10) |
| R-05 arm64 PDF render | **Proven on dev.** doc-processor arm64, 2,048 MB, 120 s: 25 invocations, 0 errors; 3-page PDF available in 1.5 to 2.3 s; 21 pages rejected in 1.0 s or less; peak 350 MB (17 %) |
| Test assumption fixes | Wire `ValidationIssue` carries `{ path, code }` only (no `params.max`); timeline query parameter is `categories`. Both fixed in tests; the contract wording point is for the architect |
| SC-006-002 | Met: p50 3.5 s, p95 6.4 s, max 6.8 s (target 90 s warm, 180 s cold) |
| SC-006-003 | Met (budget 400 ms p95): list 135, get 94, view 72, download 90, contacts 103 ms. Upload request p95 905 ms against the 800 ms write budget (n=24, includes cold starts, max 1.7 s): above the budget on this sample, watch it (warm p50 131 ms) |
| SC-006-004 | Not proven on dev (E2 above). Unit and contract level only |
| SC-006-005, SC-006-006, SC-006-007, SC-006-008 | Stored-original read-back: us-042:253 (DEV). Quota depth: UNIT quota-race. Log hygiene: UNIT `log-hygiene.test`. EICAR: DEV us-042:220 |

## 5. Open follow-ups (state file, none blocks)

| ID | Item |
|---|---|
| FU6-01 | Render-rendition orphans after a crash on an expired PDF (removed by the account purge) |
| FU6-02 | Dedicated "too complex" rejection reason instead of `corrupted` for the 75 s render budget |
| FU6-03 | Vet picker on the appointment completion form (CL-17; known edge: editing the clinic text keeps the planned `vetContactId`) |
| FU6-04 | doc-processor isolation ADR (security M-1, slice 011) |
| FU6-05 | Lambda concurrency quota increase (account limit is 10), then reserve dev 5 and prod 20 for doc-processor (security M-2, before the first prod release of 006; owner action in Service Quotas) |
| FU6-06 | Throttle alarm on doc-processor (cost gate, about USD 0.10 per month) |
| FU6-07 | Shared viewers get renditions only (slice 014) |
| FU6-08 | Reconciler for documents stuck in `deleting` (global open point 7, slice 011) |
| FU6-09 | `document_rejected` notification keeps the title for 13 months (global open point 8, privacy) |
| FU6-10 | Dedicated `EncryptedScanResult` metric for encrypted verdicts (cost-gated; the warn log keeps them visible) |

Also: `lighthouserc` and LCP and INP assertions follow the 005 note (FU5-LCP). Spec text alignment from spec-compliance (R-01, R-08, R-11, R-12a/b, catalogue wording) is already applied in spec.md ("updated after review").

## 6. Handed to later slices

| Slice | Scenario or part | State in 006 |
|---|---|---|
| 007 | US-058 "Match from import" [FR-176] | `matchVetContact` and `createContact` delivered and unit-tested; 007 runs the scenario on real imports |
| 007 | FR-081 link to the source document | The viewer route `/app/documents/:docId` exists; 007 writes `sourceDocumentId` |
| 014 | FR-121 "viewers the owner explicitly allowed" | 006 authorises the owner only; every document route answers 404 to anyone else |

## 7. Manual checks for the owner's end-of-project list

1. **M1 Tap to call and tap to email on a real phone (FR-175).** Tap the number and the email on a contact, the pet profile card and a record view. The phone app and the mail app must open with the right values. Also try "Open in maps" on iOS, Android and a computer. The hrefs and 44 px targets are already proven by e2e.
2. **M2 Real PDF and HEIC upload in a browser on dev (FR-114, FR-119).** Upload a real iPhone HEIC photo (expect JPEG in the viewer and in "Download original") and a real multi-page PDF from the deployed CloudFront app. Check the zoom and page navigation. Dev proves PDF and image processing by API only, and HEIC by unit only.
3. **M3 Cross-account on dev (E2).** With a second account, run the 16 registry entries and the US-043 and US-058 user-B tests.
4. **M4 Browser pass on the deployed app** (320 px included): vault, upload dialog, viewer, link from a record, delete, contacts, primary vet. Sign-up is rate-limited, so not done.
5. **M5 Optional slow step:** `RUN_SLOW=1` run of the real 5 minute address expiry (us-043:302), if wanted beyond the unit proof.
6. **M6 Owner follow-ups with action:** FU6-05 (Service Quotas request) before prod, and the privacy decision of FU6-09.

## Files

- `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/docs/quality/006-documents-vet-contacts/qa-report.md` (this report)
- Evidence in the same folder: `dev-run.md`, `e2e-full-run.md`, `code-review.md`, `spec-compliance.md`, `security-review.md`, `orchestrator-notes.md`, `iam-precheck.md`, `iam-reconciliation.md`
- Tests: `tests/acceptance/documents/{us-042,us-043}.acceptance.test.ts`, `tests/acceptance/contacts/us-058.acceptance.test.ts`, `tests/e2e/{documents,document-viewer,record-documents,contacts}.spec.ts`
