# Requirements checklist: 006-documents-vet-contacts

Used by spec-compliance-reviewer (T031) and marked by T038. One item per requirement in scope; each item names its evidence.

## Functional requirements

- [ ] CHK-FR-114 Upload JPEG, PNG, HEIC/HEIF, WebP and PDF (≤ 10 MB, ≤ 20 pages, ≤ 10 files per action) linked to one or more pets or the account; limits refused before any upload with the applicable limit (CL-02, CL-03, CL-04). Evidence: T010, T011, T018 tests; T028; T029 US-042 (open: HEIC real upload on dev and in a browser is MANUAL, owner list M2; HEIC is unit-tested only)
- [X] CHK-FR-115 Title, type (8 FR-115 values), optional date, pets and notes on every document; edit after upload; filter by type and pet (CL-03, CL-13). Evidence: T004, T010, T018, T019 tests; T028
- [X] CHK-FR-116 In-app viewer with page navigation and zoom (100-300 %, keyboard), download of the original (CL-07). Evidence: T009, T019 tests; T028; T029 US-043
- [X] CHK-FR-117 Documents linked to health records both ways (record view `documents`, document view `linkedRecords`), idempotent link/unlink, ≤ 20 each way (CL-10). Evidence: T010, T013, T020 tests; T026 links; T029 US-043
- [X] CHK-FR-118 Delete after confirmation; linked records keep their data; resumable deletion releases usage (CL-11). Evidence: T010, T019 tests; T026 delete-resume; T029 US-043
- [X] CHK-FR-119 Real type checked by content; unsupported, corrupted, password-protected and too-many-pages files rejected with a clear reason (CL-05, CL-06). Evidence: T009, T011, T039 tests; T029 (docx-as-pdf, password PDF; password PDF via the scanner verdict, R-17, updated after dev run, 2026-12-26)
- [X] CHK-FR-120 Per-account quota (default 500 MB, configurable), usage shown, refusal before upload and atomic commit at availability (CL-08). Evidence: T010, T011 tests; T026 quota-race; T029 quota scenario (or tagged fallback)
- [ ] CHK-FR-121 Private access only to the owner, short-lived (5 min) URLs, 404 for other users (CL-09, CL-23). Evidence: T015, T022; T027 cross-account; T029 (`X-Amz-Expires=300`, tampered expiry 403). Viewer access → 014 (open: ENV-BLOCKED, user-B 404 on dev not verified, no second account; real 5 min expiry only with RUN_SLOW, unit-proven)
- [X] CHK-FR-174 Vet contacts with clinic, vet, phone, email, address, website, notes, emergency flag; primary vet per pet; ≤ 100 contacts (CL-14, CL-15, CL-19). Evidence: T012, T016, T021 tests; T026; T029 US-058
- [ ] CHK-FR-175 Tap to call, tap to email, open in maps (per platform), 44 px targets (CL-16). Evidence: T003 maps/phone tests, T021 tests, T028 mobile viewport; device step on the owner's end-of-project list (open: MANUAL, the phone app opening on a real device is owner list M1)
- [X] CHK-FR-176 Contact selectable on vaccination, antiparasitic, medication, visit and appointment (picker fills the texts); matching helper `matchVetContact` and `createContact` service delivered for 007 (CL-17, CL-18). Evidence: T003 match tests, T012, T013, T020 tests; T029 US-058; import matching scenario → 007

## User stories

- [ ] CHK-US-042 Upload documents: every scenario of spec.md US-042 passes (UI T028, API T029, QA T036) (open: HEIC upload scenario is MANUAL, owner list M2, per qa-report.md)
- [ ] CHK-US-043 View, download, link and delete documents: every scenario of US-043 passes (T028, T029, T036) (open: ENV-BLOCKED, "Access control" user-B scenario, no second account on dev)
- [X] CHK-US-058 Manage vet contacts: every scenario of US-058 passes, the device "Tap to call" step listed as manual (T028, T029, T036)

## Re-run scenarios of earlier slices

- [X] CHK-RR-US-022 Pet purge `documents` unit: single-pet document deleted with usage released; shared document keeps the other pet (T017, T026)
- [X] CHK-RR-US-024-028 Record views show linked documents; record delete removes links and keeps documents; 005 tests green (T013, T026, T028)
- [X] CHK-RR-US-010 Export contains available originals under `files/Document/<docId>/` and contacts, links as items (T017)
- [X] CHK-RR-US-011 Account purge removes documents, contacts, vault and staging objects (T017)

## Non-functional requirements

- [ ] CHK-NFR-001 p95 ≤ 400 ms (list, view, URLs, contacts), ≤ 800 ms upload request; timings recorded (T029, T035) (open: upload request p95 905 ms on the dev sample (n=24, incl. cold starts) exceeds the 800 ms budget; reads within budget)
- [X] CHK-NFR-007 Bucket versioning and lifecycle unchanged and asserted (T022)
- [X] CHK-NFR-009 Encryption at rest with the existing user-content CMK, TLS only (T022, T032)
- [X] CHK-NFR-010 Ownership on every route; cross-account 404 (T027)
- [X] CHK-NFR-011 Rate limits on uploads and writes; route throttle on uploads (T015, T016, T022, T027)
- [X] CHK-NFR-012 Every upload scanned before use; infected files rejected and deleted (T011, T026, T029 with `eicarBytes()`)
- [X] CHK-NFR-013 Least-privilege roles; no IAM JSON change or the owner told to run `apply-iam.sh` (T006, T024)
- [X] CHK-NFR-014 Logs without personal data or URLs; deletions logged with ids (T015, T016 log-hygiene tests, T032)
- [X] CHK-NFR-017 Data in eu-west-1 only (T022, T032)
- [X] CHK-NFR-019 Rectification: every document and contact field editable (T010, T012, T019, T021)
- [X] CHK-NFR-020 Erasure: document delete, pet purge, account purge remove items and all S3 versions (T010, T017, T026)
- [X] CHK-NFR-021 Metadata (EXIF, GPS) stripped, no third-party script, no new browser storage (T009, T029, T032)
- [X] CHK-NFR-022 WCAG 2.1 AA: keyboard viewer, focus-trapped dialogs, status as text + icon, axe clean (T025, T028)
- [X] CHK-NFR-023 FR and EN catalogues complete (T005)
- [X] CHK-NFR-024 320 px and supported browsers (T025, T028)
- [X] CHK-NFR-032 Acceptance and contract tests per user story (T027, T029)
- [X] CHK-NFR-034 Idempotent creates, versioned updates, safe retries (T010, T011, T012, T026)
- [X] CHK-NFR-035 Staging objects deleted after processing; abandoned uploads expire with the lifecycle (T011, T022, T026)

## Delivery gates

- [X] CHK-GATE-COST No new fixed-cost resource synthesized (no KMS key, alarm, metric, queue, NAT, endpoint) (T022, T024)
- [X] CHK-GATE-BUNDLES `check-bundles` markers for `api-documents`, `api-contacts`, `pet-purge-worker`; arm64 canvas binary present (T023)
- [X] CHK-GATE-E2E Full Playwright suite green (T028 e2e-full-run.md): local full run 1415/8 failures fixed, affected specs 606/606, then the full suite green on all four projects in CI for PR #48 and #54 (e2e-full-run.md §5)
- [X] CHK-GATE-EICAR `eicar-repo-scan.test.ts` green; no EICAR fragment added (T030)
- [X] CHK-GATE-PROD No `*-prod-*` resource touched; no SES enabled (T030, T035)
- [X] CHK-GATE-TRACE Traceability matrix rows for every FR/US above (T037) (T037: 36 rows in docs/quality/traceability-matrix.md)
