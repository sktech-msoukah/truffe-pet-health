# Requirements checklist: 005-health-records-dashboard

Used by spec-compliance-reviewer (T034) and marked by T041. One item per requirement in scope. `[ENV-BLOCKED: OQ-1]` items are checked when the dev-verifiable part passes and the blocked part is listed in the QA report. Items marked "→ 00x" have a part that a later slice re-runs; they are checked when the 005 part passes.

## Functional requirements

- [x] CHK001 FR-042: one card per active pet with photo, name, species, rabies status slot (`unknown` until 009), next 3 items and overdue count; archived pets have no card (→ 009 for the rabies value)
- [x] CHK002 FR-043: "Needs attention" with overdue and due-today items across pets, oldest first, quick actions done, snooze, open (given/skipped for today's doses, yes/no for past appointments)
- [x] CHK003 FR-044: next 30 days across pets grouped by ISO week in the owner's zone; courses collapsed per week
- [x] CHK004 FR-045: empty state with "Add a pet" and "Import from a passport or document", no empty list or error
- [x] CHK005 FR-046 / FR-047 extension points: optional `trips` and `imports` fields and reserved sections render nothing while absent (→ 010, 007 for the scenarios)
- [x] CHK006 FR-062: vaccination fields; species-specific valence lists enforced by the API and the form
- [x] CHK007 FR-063: primary/booster set by the owner, or computed (provisional) and shown "(computed)"; override shown "classification set by you" (→ 009 for the validity explanation)
- [x] CHK008 FR-064: future vaccination date and "valid until" not after the date rejected; reminder/appointment offered instead
- [x] CHK009 FR-065: booster reminder proposed at save on the "valid until" date, on by default, leads 60/30/7 (rabies) or 30/7; can be changed or declined
- [x] CHK010 FR-066: status per valence on the profile: up to date, expiring within 30 days, expired, no end date recorded (icon + text)
- [x] CHK011 FR-067: antiparasitic fields; echinococcus only for dogs, time, vet name and clinic required for it
- [x] CHK012 FR-068: optional owner-defined recurrence (every N days, weeks, months) creating a recurring reminder; no suggested or prefilled interval
- [x] CHK013 FR-069: owner-administered echinococcus warning; `echinococcusCountsForTravel` false (→ 010 for the checker)
- [x] CHK014 FR-070: course fields; three schedule kinds; end date, duration or ongoing; end before start rejected
- [x] CHK015 FR-071: dose occurrences in the calendar from the schedule; each dose marked given or skipped with the marking time
- [ ] CHK016 FR-072: dose emails off by default, enabled per course; in-app dose reminders always [ENV-BLOCKED: OQ-1 email receipt]
- [x] CHK017 FR-073: dosage stored and shown verbatim with DISC-5 on every screen, notification and email; nothing computes or suggests a dose
- [x] CHK018 FR-074: course ends at its end date; early stop with date and optional reason; future doses removed
- [x] CHK019 FR-075: past visit with date, type, reason, vet (free text until 006), notes
- [ ] CHK020 FR-076: planned appointment with date, time, vet, reason; in the calendar; default reminder 1 day before [ENV-BLOCKED: OQ-1 email of the reminder]
- [x] CHK021 FR-077: after the date, the owner is asked to complete (prefilled visit) or cancel; in the dashboard and the calendar
- [x] CHK022 FR-078: allergies, intolerances, conditions with type, since, status, notes; active items prominent on the profile; exposed for the health summary (→ 011 for the PDF)
- [x] CHK023 FR-079: no interpretation, link or suggestion from conditions (static test + UI check)
- [x] CHK024 FR-080: chronological timeline filterable by category and date range, searchable by text (accent and case insensitive), empty-result state with "clear filters"
- [x] CHK025 FR-081: origin (manual, or AI import with import and source document link), creation and modification dates (→ 007 for real imports, 006 for the document link)
- [x] CHK026 FR-082: edit and delete; delete confirmation; the "cancel linked reminders?" question applied; another user's record → not found
- [x] CHK027 FR-213: a record changed elsewhere is detected on save; reload or overwrite; nothing lost silently

## User stories

- [x] CHK028 US-018: one screen for due and overdue; every scenario run in 005 and every refinement passes ("Trips and pending imports" → 007, 010)
- [x] CHK029 US-019: guided to the first pet; every scenario and refinement passes
- [x] CHK030 US-024: vaccinations with validity; every scenario and refinement passes
- [x] CHK031 US-025: primary or booster; every scenario and refinement passes (→ 009 re-runs "User override" in the validity explanation)
- [x] CHK032 US-026: flea and worm treatments; every scenario and refinement passes (→ 010 re-runs the checker part)
- [ ] CHK033 US-027: prescribed course and doses; every scenario and refinement passes (ENV-BLOCKED: OQ-1, E1 inbox step)
- [ ] CHK034 US-028: visits and appointments; every scenario and refinement passes (ENV-BLOCKED: OQ-1, E2 day-before email)
- [x] CHK035 US-029: allergies and conditions; every scenario and refinement passes
- [x] CHK036 US-030: browse, filter, edit, delete; every scenario and refinement passes (→ 007 re-runs "Origin shown" on a real import)

## Re-run scenarios of earlier slices

- [x] CHK037 US-022 (003) "Mark as deceased": no dashboard card; dose series cancelled
- [x] CHK038 US-031 (004) "Items distinguishable" with appointments and doses
- [x] CHK039 US-032 (004) "Detail panel": "Open record" opens the linked record
- [x] CHK040 US-034 (004) "Done creates record": the record-saving part, without recurrence when the series already recurs; `VITE_FEATURE_RECORDS` flag removed

## Non-functional requirements

- [x] CHK041 NFR-001: record, timeline and dashboard routes ≤ 400 ms p95 reads, ≤ 800 ms p95 writes warm (acceptance timings on dev)
- [ ] CHK042 NFR-002: dashboard LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 (Lighthouse CI on `/app`, Playwright CLS test); skeletons reserve space (OPEN: no Lighthouse LCP/INP run evidenced; only the Playwright CLS test)
- [x] CHK043 NFR-009: strict schemas on every route, search text and dosage handled as data, CSP unchanged (no inline styles)
- [x] CHK044 NFR-010: cross-account suite covers the 11 routes and the dose/appointment occurrence branches; all answer 404
- [x] CHK045 NFR-011: `health-write-sub` 300/h on record writes, 429 with `retry-after`
- [x] CHK046 NFR-013: `api-records` least privilege (no S3, KMS, SES, Cognito); IAM reconciliation recorded; boundary unchanged or updated with the size table
- [x] CHK047 NFR-014: no record text, dosage, search term, vet name or clinic in any log line (log-hygiene test)
- [x] CHK048 NFR-019: every owner input is editable (rectification) and exported
- [x] CHK049 NFR-020: records and dose/appointment series exported; removed by the pet purge and the account purge
- [x] CHK050 NFR-021: no new browser storage (`storage-inventory.test.ts` unchanged); filters in the URL; no tracker
- [x] CHK051 NFR-022: keyboard quick actions with focus management, focus-trapped dialogs, status icons + text, 44 px targets, axe clean in FR and EN
- [x] CHK052 NFR-023: FR and EN complete; dose times and weeks DST-safe and leap-year correct (depth suite)
- [x] CHK053 NFR-024: every 005 screen usable at 320 px (`minmax(0, 1fr)` grids), supported browsers in CI
- [x] CHK054 NFR-032: traceability matrix rows for every 005 FR and US with test files
- [x] CHK055 NFR-034: concurrent edits give one 409 with the current record; double dose marks give one completion; record create replays are idempotent

## Delivery gates

- [x] CHK056 Full Playwright suite run locally before the PR (shell change), result recorded (T031)
- [x] CHK057 All 004 unit and depth tests green after the engine changes (R-1)
- [x] CHK058 `check-bundles` imports `api-records` and asserts the explicit registration markers
- [x] CHK059 Dev acceptance deleted no pet (0 Step Functions executions from 005 suites) and used ≤ 2 sign-ups
- [x] CHK060 Global data model v1.8 written (T002) and `keys.ts` consistent with it
