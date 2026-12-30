# Requirements checklist: 009-rabies-rules-engine

Used by spec-compliance-reviewer (T044) and marked by T052. One item per requirement in scope; each item names its evidence.

## Functional requirements

- [X] CHK-FR-152 Rabies status for any date: valid, not yet valid (with the start date), expired (with the end date), invalid (with the failed rule) or unknown (with the missing data), with the rules version applicable to that date (CL-05, CL-06, CL-08, CL-10). Evidence: T014 tests and `rab-*` reference cases; T018 tests; T038; T041; T042 US-051
- [X] CHK-FR-153 RULE-ID-1 and RULE-RAB-1 to RULE-RAB-5 applied in date order; failing RAB-1/RAB-2 vaccinations do not count; approximate birth date → age check "to verify"; vet-written "valid from" and computed one both shown, the later used (CL-05, CL-07). Evidence: reference cases (`rab-before-chip`, `rab-too-young`, `rab-approx-birth-to-verify`, `rab-vet-valid-from-later`, boosters); T014 tests; T042
- [X] CHK-FR-154 Pet profile and dashboard show the status, "valid until", days remaining, per-rule explanation with dates, legal basis, rules version and DISC-4 (CL-11, CL-12). Evidence: T019, T027 tests; T041; T042
- [X] CHK-FR-155 Latest vaccination without "valid until" → "unknown" with the passport prompt; no duration assumed (CL-06). Evidence: `rab-missing-valid-until`; T027 tests; T042
- [X] CHK-FR-156 Booster reminder proposed for a future "valid until" with leads 60, 30, 7 days on the manual (FR-065) and import (FR-146) paths (CL-13). Evidence: T033; T042 (save path on dev)
- [X] CHK-FR-157 Status recomputed on any change of identification, birth date, rabies records, or a new rules version (computed on read, catalogue cache ≤ 10 s) (CL-14). Evidence: T018 tests (chip correction); T038 (publication); T042
- [X] CHK-FR-168 Public "Rules and sources" page in FR and EN without sign-in: each rule in plain language with parameters, legal basis, effective date, last-verified date, official links; drafts never shown (CL-15). Evidence: T020, T028 tests; T041; T042 US-055
- [X] CHK-FR-169 Latest published version with effective date ≤ the evaluated date; current version used and labelled when none; version returned with every result for 010 to record (CL-08). Evidence: `ver-*` reference cases; T017 tests; T038; T038 depth test (2095 clock); T042 (2099-12-31 version listed `scheduled` and `upcoming`, BUG-T038-1); trips re-run by 010 — handed off to 010 (trip re-run)
- [X] CHK-FR-170 Rule used last verified > 12 months ago → "These rules may be outdated: check the official source" (CL-09). Evidence: `stale-*` reference cases; T038; T041
- [X] CHK-FR-200 Rules editors create a draft from the latest version and edit every listed field within bounds; non-editors refused (CL-17, CL-18, CL-25). Evidence: T021, T030 tests; T041; T042 US-068
- [X] CHK-FR-201 Reference cases run against the draft with passed / failed / differs; publication with failures needs an audited justification; cases must run on the current content (CL-20, CL-21). Evidence: T016 runner counts (48 / 2 / 3); T022 tests; T038 (SC-009-005); T041; T042
- [X] CHK-FR-202 Published versions immutable, superseded only by a new version, full history viewable (CL-19). Evidence: T021, T022 tests; T038 (SC-009-003); T042 (PUT on `2026.1` refused)
- [X] CHK-FR-203 Mark the version in force's rules re-verified with source and name, no new content or version (CL-22). Evidence: T023 tests; T038; T041; T042 US-069
- [X] CHK-FR-204 Publication re-evaluates rabies statuses (on read, ≤ 10 s) and signals 010's trip re-evaluation through the catalogue change (CL-24). Evidence: T038 (SC-009-004); T038 depth test with a 2095 clock; T042 (`scheduled` / `upcoming` after publication, today still `2026.1`); trip half re-run by 010 (recorded in the traceability matrix) — handed off to 010 (trip half)
- [X] CHK-FR-205 Rules editors notified in the app when a rule of the version in force has not been verified for 6 months; one notice per stale set (CL-23, CD-1). Evidence: T024 tests; T038; T042 (job runs on dev); CD-1 recorded

## User stories

- [X] CHK-US-051 All 10 product scenarios + refinements pass (literal dates through `?date=` on dev; every value also a reference case). Evidence: T042, T041, T038, T049 — deferred: dev re-run of the "Classification set by you" scenario (test bug fixed, not re-run on dev; the 005 us-018 and us-025 dev re-runs are in the same deferred run)
- [X] CHK-US-055 All 3 product scenarios + refinements pass (trip form of "Version by date" as reference cases, re-run by 010; 13-month staleness with an injected clock). Evidence: T042, T041, T013, T049 — handed off to 010 (trip form of "Version by date")
- [X] CHK-US-068 All 5 product scenarios + refinements pass (US-068 counts proven by the runner fixture set; dev publication at 2099-12-31; trip half of "Re-evaluation" re-run by 010). Evidence: T042, T041, T016, T038, T049 — handed off to 010 (trip half of "Re-evaluation")
- [X] CHK-US-069 Both product scenarios + refinements pass (6-month boundary and dedupe with an injected clock). Evidence: T042, T038, T024, T049

## Re-run scenarios

- [X] CHK-RR-005-US-018 "Pet cards" shows the computed rabies value (CL-11). Evidence: T019 tests; T041; T048 (005 us-018 suite) — deferred: 005 us-018 dev run (sign-up cap; depth and e2e cover the slot)
- [X] CHK-RR-005-US-024 "Record a vaccination" proposes the rabies booster with 60, 30, 7 days (FR-065 with FR-156). Evidence: T033; T042
- [X] CHK-RR-005-US-025 "Classification computed and shown" and "User override" with the engine; "classification set by you" in the FR-154 explanation (CL-07). Evidence: T016, T018, T027 tests; T048 (005 us-025 suite) — deferred: 005 us-025 dev run (sign-up cap)
- [X] CHK-RR-007-US-049 "Booster proposal" after an import with 60, 30, 7 days (FR-146 with FR-156). Evidence: T033
- [X] CHK-RR-002-US-066 The 6 `rules.*` staff actions are audit-logged (CL-26). Evidence: T021, T022, T023 tests; T042

## Non-functional requirements

- [X] CHK-NFR-001 Admin and public routes within the read/write targets. Evidence: T048 timings
- [X] CHK-NFR-004 Rabies status ≤ 1 s p95 (target ≤ 300 ms warm). Evidence: T038 (20-pet dashboard), T048 (SC-009-002)
- [X] CHK-NFR-010 Rabies status of another user's pet → 404; admin routes → 404 for non-staff and support-only (CL-33). Evidence: T018 tests; T040 — deferred: live two-user cross-account run (tokens, env-blocked; the 404 behaviour is proven by unit tests and the dev cross-account registry)
- [X] CHK-NFR-011 Admin write and run rate limits; public route throttle (CL-27). Evidence: T020 tests; T035
- [X] CHK-NFR-013 Least privilege of `api-rules` (LeadingKeys `RULES#*`, `RATE#*`; `USER#*` `GetItem` only) and `rules-staleness-job`; boundary on both; staff MFA. Evidence: T008, T037, T045
- [X] CHK-NFR-014 Every rules staff action audited (1 year); no rule text, justification, source or pet value in logs (CL-26, CL-30). Evidence: T020 log-hygiene; T021 to T023 tests; T045
- [X] CHK-NFR-021 Public page and results carry no editor names; no third-party tool. Evidence: T020 tests; T045
- [X] CHK-NFR-022 WCAG 2.1 AA on the panel, card, public page and back office screens; statuses never by colour alone; keyboard only. Evidence: T011, T027 to T031 tests (axe); T039; T041
- [X] CHK-NFR-023 FR and EN complete; calendar-day arithmetic, leap years, month ends, DST for the travel kinds (CL-05, CL-28). Evidence: T007 completeness; reference cases (`rab-leap-*`, `rab-month-end-31`, `ech-dst-dublin-2027-03-29`); T041
- [X] CHK-NFR-024 320 px to desktop on the supported browsers. Evidence: T039; T041 (4 projects)
- [X] CHK-NFR-028 ≥ 40 reference cases (this slice: 69 (49 rabies, 20 travel)) with every listed boundary, legal basis per rule in the content, staleness job and 6-month cycle tools, runbook. Evidence: T013, T016 (CI), T024, T046
- [X] CHK-NFR-031 No standing cost added (SC-009-006); CD-1 pay-per-use, CD-2 OFF. Evidence: T035 synth assertion; T048
- [X] CHK-NFR-032 Every FR traced to an automated acceptance test; matrix updated. Evidence: T042, T050

## Legal content and owner gates

- [X] CHK-LEGAL-01 The seed `2026.1` copies the product-definition values and citations only, has no `lastVerified`, and cannot be published until each rule has a verification date and source (CL-03, CL-21, OQ-2). Evidence: T012, T016 seed test, T022 tests
- [X] CHK-LEGAL-02 `docs/rules/eu-internal-2026.1-sources.md` lists every value and link with its source and "to verify" status, and the OQ-4/5/6/11/12 readings. Evidence: T012, T044
- [X] CHK-LEGAL-03 No version is published in prod by any task; the first prod publication is an owner / rules-editor action (011 hand-off). Evidence: T046 runbook checklist, T049 — handed off to 011 (first prod publication)

## Success criteria

- [X] CHK-SC-009-001 100 % of ≥ 48 reference cases pass in CI. Evidence: T013 to T016
- [X] CHK-SC-009-002 Rabies route ≤ 300 ms p95 warm, ≤ 1 s with a catalogue miss. Evidence: T048
- [X] CHK-SC-009-003 0 published versions changed. Evidence: T038
- [X] CHK-SC-009-004 Publication applied to reads > 10 s later in 100 % of cases. Evidence: T038
- [X] CHK-SC-009-005 0 publications bypassing a gate. Evidence: T022, T038
- [X] CHK-SC-009-006 Dev idle cost ≤ USD 0.01/month; one schedule; 0 Bedrock and 0 SES calls. Evidence: T035, T048
- [X] CHK-SC-009-007 i18n complete, axe 0 violations, keyboard operable. Evidence: T007, T039, T041
- [X] CHK-SC-009-008 Full Playwright suite on 4 projects green before the PR. Evidence: T041 (`e2e-full-run.md`)
