# Requirements checklist: 007-ai-import-review

Used by spec-compliance-reviewer (T038) and marked by T047. One item per requirement in scope; each item names its evidence.

## Functional requirements

- [x] CHK-FR-047 Dashboard shows imports waiting for review with "Review now" and the deletion date (CL-29). Evidence: T022, T025 tests; T035; T036 (US-018 pending half)
- [x] CHK-FR-123 Start from dashboard, pet page or vault; target pet or "new pet from a passport"; 1-10 files, camera or picker, ≤ 30 pages; limits refused before submit, server re-check after preparation (CL-02). Evidence: T003, T018, T023 tests; T035; T036 US-044
- [x] CHK-FR-124 DISC-2 shown before the first import with the processor and EU processing, acknowledgement and version recorded; create refused without it (CL-03). Evidence: T015, T023 tests; T035; T036
- [x] CHK-FR-125 Vault documents usable as sources without re-upload, never deleted by the import (CL-06). Evidence: T018, T021 tests; T031; T036
- [ ] CHK-FR-126 Background processing with per-import and per-file statuses; user may leave; in-app notification, email when enabled (CL-04, CL-05, CL-07). Evidence: T014, T017 tests; T031; T036 (open: email step ENV-BLOCKED, OQ-1) (open: email step ENV-BLOCKED (SES off, OQ-1); in-app part verified on dev)
- [x] CHK-FR-127 Page document type and passport section recognised (CL-08). Evidence: T003, T012 tests; T036 (fake); T043 (real model, owner-gated)
- [x] CHK-FR-128 Identification, passport, rabies and other vaccinations, antiparasitics, prescriptions and examinations extracted as proposals (CL-09, CL-16). Evidence: T003, T011, T012 tests; T033; T036; T043
- [x] CHK-FR-129 Owner section and third-party personal data never extracted or stored (CL-10). Evidence: T003 schema test, T012 scrub tests; T031 privacy; T036; T043 (0 leaks)
- [x] CHK-FR-130 Confidence per value and source file/page, location when available (CL-11). Evidence: T012, T024 tests; T035; T036
- [ ] CHK-FR-131 Absent, illegible or uncertain values left empty and flagged; no inference (CL-12). Evidence: T003, T012 tests; T036; T043 (open: real-model stamped-batch scenario failed on Nova Lite and its assertion was relaxed (R-35), not re-run; see qa-report.md N1)
- [x] CHK-FR-132 Proposals grouped per pet; each group assigned (CL-14). Evidence: T012, T018 tests; T035; T036
- [ ] CHK-FR-133 3 automatic retries then failed; retry and manual entry; failed imports not counted (CL-26, CL-30). Evidence: T010, T013, T017 tests; T031 (SC-007-007); T036 US-046 (open: fake-extractor attempt-counter flake (QA N2) fixed on 007-close-out, dev re-verification pending)
- [x] CHK-FR-134 Originals kept in the vault and linked unless "do not keep"; unconfirmed imports deleted after 30 days; deletion date shown (CL-27). Evidence: T013, T021, T027 tests; T031; T036
- [x] CHK-FR-135 Dates normalised day-month-year; ambiguous order or year → low confidence (CL-13). Evidence: T003 dates tests; T036
- [x] CHK-FR-136 Review side by side on wide screens, stacked with a toggle on phones, field location highlighted, zoom, grouped by record type, editable (CL-17). Evidence: T024 tests; T030; T035; T036
- [x] CHK-FR-137 Nothing saved before confirmation; "Not saved, to review" shown (CL-18). Evidence: T031 partition snapshot; T035
- [x] CHK-FR-138 Accept, edit then accept, or reject; each flagged field acknowledged before accept (CL-19). Evidence: T003 flags, T019, T024 tests; T035; T036
- [x] CHK-FR-139 "Accept all remaining" only without unacknowledged flags (CL-19). Evidence: T019, T024 tests; T035
- [x] CHK-FR-140 Same validation as manual entry (CL-20). Evidence: T019 tests; T035; T036
- [x] CHK-FR-141 Possible duplicate flagged with default "skip"; add anyway or merge empty fields only (CL-21). Evidence: T012, T019 tests; T035; T036 US-048
- [x] CHK-FR-142 Pet matching by identification number, blocking mismatch with three resolutions, new pet only from confirmed identification (CL-15). Evidence: T012, T019 tests; T035; T036
- [x] CHK-FR-143 DISC-3 required next to DISC-1; origin, confirming user, timestamp and edited fields stored (CL-23). Evidence: T019, T024 tests; T035; T036
- [x] CHK-FR-144 Review progress autosaved and resumable on another device; conflicts handled (CL-24). Evidence: T016, T019, T024 tests; T035; T036
- [x] CHK-FR-145 Discard with confirmation, files deleted except vault sources (CL-25). Evidence: T018, T023 tests; T031; T035
- [x] CHK-FR-146 Reminder proposals only from confirmed data (booster for future valid-until, doses for complete schedules, recurrence only with a written interval); accept, edit or decline each; none without acceptance (CL-28). Evidence: T020, T025 tests; T035; T036 US-049
- [x] CHK-FR-147 Equivalent future reminder within 7 days → update proposed instead of a duplicate (CL-28). Evidence: T020 tests; T035; T036
- [x] CHK-FR-214 Same proposal confirmed more than once (double tap, two devices, interrupted) creates the record once (CL-23). Evidence: T019 tests; T031; T036

## User stories

- [ ] CHK-US-044 Photograph several passport pages at once: every scenario of spec.md US-044 passes (UI T035, API T036, QA T044) (email step ENV-BLOCKED) (open: email step ENV-BLOCKED (OQ-1))
- [ ] CHK-US-045 Read only what is on my documents, with confidence: every scenario passes with the fake extractor (T036) and, when approved, with the real model (T043) (open: stamped-batch real-model scenario re-specified (qa-report.md N1), not re-run)
- [ ] CHK-US-046 Failures handled, uploads not kept forever: every scenario passes (T031, T036, T044) (open: FR-133 dev re-verification pending (QA N2))
- [x] CHK-US-047 Check every value next to the original: every scenario passes (T035, T036, T044)
- [x] CHK-US-048 Duplicates and wrong-pet imports caught: every scenario passes (T035, T036, T044)
- [x] CHK-US-049 Right reminders after an import: every scenario passes (T035, T036, T044)

## Re-run scenarios of earlier slices

- [ ] CHK-RR-US-018 Trips and pending imports: the pending-import half passes (dashboard `pendingImports`); trip half → 010 (T036) (open: trip half handed off to 010; pending-import half passes)
- [x] CHK-RR-US-058 Match from import: known clinic matched, unknown clinic proposed and created only when ticked (T012, T019, T036)
- [x] CHK-RR-US-011 Account purge removes import items, `uploads/<sub>/` and `imports/<sub>/` objects (T026)
- [x] CHK-RR-US-010 Export holds import metadata only (T026)

## Non-functional requirements

- [ ] CHK-NFR-001 p95 ≤ 400 ms reads, ≤ 800 ms writes on the import routes; timings recorded (T036, T042) (open: read-route timings not measured (SC-007-003); write timings recorded)
- [ ] CHK-NFR-003 Upload complete → ready ≤ 2 min p95 for 10 pages (fake on dev T042; real model T043); 30 pages measured in 011 (open: 10-page fake and 11-page real timings recorded; 30-page measurement handed to 011)
- [x] CHK-NFR-008 Pipeline safe under the account concurrency limit 10: one worker per import, asynchronous retries, no reserved concurrency (T027 synth assertion, T031 throttling, T042 throttles observed)
- [x] CHK-NFR-009 Encryption at rest with the user-content CMK, TLS only, ASVS file handling on the imports branch (T027, T039)
- [x] CHK-NFR-010 Ownership on every route; cross-account 404 (T034)
- [x] CHK-NFR-011 Rate limits on create, writes and confirm; route throttle on create (T018, T027, T034)
- [x] CHK-NFR-012 Every upload scanned clean before preparation and AI; infected files rejected (T014, T031, T036 with `eicarBytes()`)
- [x] CHK-NFR-013 No AI credential anywhere (Bedrock through IAM); least-privilege roles; owner told whether to run `apply-iam.sh` (T006, T029, T039)
- [x] CHK-NFR-014 No extracted value, label, key, URL, prompt or model output in logs (T018 log-hygiene, T039)
- [x] CHK-NFR-016 Fixed prompt, forced tool, schema caps, no free text shown; injection page handled (T011, T033, T036, T039, T043)
- [x] CHK-NFR-017 Bedrock only through the allowed `eu.` profiles with EU destinations; invocation logging off (T006, T027, T029, T039; SC-007-009)
- [x] CHK-NFR-019 Export and erasure cover imports (T026)
- [x] CHK-NFR-020 TTLs and lifecycle: drafts 1 day, unconfirmed 30 days, confirmed children 30 days after confirm, `imports/` 30 days (T013, T027, T031)
- [x] CHK-NFR-021 Owner data never extracted; no trackers; metadata stripped from page renditions (T012, T014, T031, T039)
- [x] CHK-NFR-022 Import review fully keyboard-operable, WCAG 2.1 AA (T024, T030, T035)
- [x] CHK-NFR-023 FR and EN complete (T005 completeness test, T035)
- [x] CHK-NFR-024 320 px and supported browsers (T030, T035)
- [ ] CHK-NFR-026 Benchmark harness delivered and gated; the run and report are 011 (T032) (open: harness delivered; the owner-gated run and report are 011)
- [x] CHK-NFR-027 Model switch is a config change (pinned per import, IAM generated from `ai.allowedModels`); contract tests per allowed model (T010, T011, T027, T033)
- [x] CHK-NFR-029 Correlation ids and import log events; free Logs Insights widget; the two alarms deferred by cost rule (FU7-01, FU7-02) (T017, T027, T042)
- [x] CHK-NFR-031 Dev idle cost USD 0 from 007; engineering spend guard; cost per import recorded (T010, T027, T042 SC-007-008, T043)
- [x] CHK-NFR-032 Every FR traced to automated tests; matrix updated (T036, T045: `docs/quality/traceability-matrix.md` section 007-ai-import-review)
- [x] CHK-NFR-034 No duplicates or lost updates: deterministic ids, conditional transitions, `If-Match` (T013, T019, T031)
- [x] CHK-NFR-035 Staging deleted at preparation, `imports/` lifecycle, originals moved to the vault tiering (T014, T021, T027)
