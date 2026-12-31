# Requirements checklist: 010-travel-readiness

Used by spec-compliance-reviewer (T040) and marked by T048. One item per requirement in scope. Each item names its evidence.

## Functional requirements

- [ ] CHK-FR-046 The dashboard shows upcoming trips (≤ 3, soonest first, with the total) with their readiness status from `latest`, and "Plan a trip" when there are none (CL-23). Evidence: T019, T027 tests; T037; T038 (us-018-trips)
- [ ] CHK-FR-158 A travel plan has a name, 1-10 pets, origin (default home country), destination, entry date, entry time when RULE-ECH-1 can apply, and an optional return date. The limits are refused with the contract codes (CL-01, CL-02, CL-06). Evidence: T004, T015 tests; T023 tests; T038 (US-052)
- [ ] CHK-FR-159 Covered destinations come from the version of the date (coverage route). Outside the pack, or a species outside RULE-TRV-1, gives "not covered by Truffe" with the official link, no checklist and no reminders (CL-03, D14). Evidence: `trv-not-covered-us`; T014 tests; T023; T038
- [ ] CHK-FR-160 Per-pet checklist with the item kinds species, identification, rabies at entry, rabies at return, passport, echinococcus when applicable, young animal, plus the trip item "number of pets". Statuses pass / action needed / fail / cannot determine / not required (CL-05). Evidence: T011 checklist tests and reference cases; T013 tests; T024 tests; T034
- [ ] CHK-FR-161 Each non-passed item states its action and its deadline (`window_start`, `window_end`, `vaccinate_by`, `passport_before`) in plain language. The echinococcus window is shown in the destination zone (CL-13). Evidence: `us053-*` cases; T024 tests (sentences FR and EN); T038 (US-053)
- [ ] CHK-FR-162 Each item shows its legal basis, rules version, last-verified date and official link. The stale warning (FR-170) appears per item and on the result (CL-10, H-4). Evidence: T013 tests; `stale-ech-1-13-months-travel` through the service (T034); T024 tests
- [ ] CHK-FR-163 The overall result reads "appears ready" / "action needed" / "not ready" / "cannot determine" (worst item wins), with DISC-4. The forbidden-wording scan finds nothing (CL-05, CL-24). Evidence: T011; T005 forbidden-wording test; T024 tests; T034
- [ ] CHK-FR-164 Plans are saved, listed upcoming and past, re-evaluated on view (stored only when changed, last 10 results kept with the version used), and re-evaluated after pet data changes and publications, which notify the user when the overall changes (CL-12, CL-15 to CL-18, H-1, H-2). Evidence: T015, T016 (reevaluator), T017 tests; T033 depth (SC-010-003, SC-010-004); T038 (US-054); T044
- [ ] CHK-FR-165 The quick check stores nothing (no plan, no result, no reminder) (CL-19). Evidence: T014 tests (table unchanged); T023 tests; T038
- [ ] CHK-FR-166 National notes of the destination are shown as "information, not evaluated" and do not affect the overall (CL-14). Evidence: `nat-fr-category-1-note`; T013 tests; T024 tests
- [ ] CHK-FR-167 Entry date and time are in the destination zone. Hour windows use real elapsed hours across DST. Nonexistent local times are refused and ambiguous ones take the earlier instant. Treatment instants use the record `timeZone` (CL-06, CL-07). Evidence: `ech-dst-*` cases; T003 tests (two `TZ`); T013, T021 tests; T034
- [ ] CHK-FR-171 "Create reminders" proposes one reminder per action deadline (echinococcus window opens and closes, vaccinate by, passport before), created only after confirmation, never duplicated, refused when outdated (CL-21). Evidence: T016 tests; T026 tests; T038 (US-056)
- [ ] CHK-FR-172 A saved trip appears in the calendar and creates a default reminder 30 and 7 days before entry (future leads only). Moving the trip moves the unchanged pending default reminder. The user may change or remove it (CL-20, CL-22). Evidence: T015, T016, T018, T019 tests; T027 tests; T038 (US-056)

## User stories

- [ ] CHK-US-052 All product scenarios plus refinements pass. Literal dates come from reference cases through the service path; dev uses relative dates (CL-28). Evidence: T034, T038, T037, T045
- [ ] CHK-US-053 All product scenarios plus refinements pass (deadlines, legal basis, stale warning, national notes). Evidence: T034, T038, T037, T045
- [ ] CHK-US-054 All product scenarios plus refinements pass (saved, listed, re-evaluated, notified once; past trips through depth tests). Evidence: T033, T038, T044, T045
- [ ] CHK-US-056 All product scenarios plus refinements pass (default reminders, deadline reminders, calendar). Evidence: T033, T038, T037, T045

## Hand-offs from 009

- [ ] CHK-H-1 Trip half of FR-204: a publication re-evaluates 100 % of upcoming trips and 0 past ones, and notifies only the changed users (fan-out chain with continuation). Evidence: T017 tests; T033 depth (250 trips, forced continuation); matrix row (T046)
- [ ] CHK-H-2 US-055 "Version by date" for a trip, and FR-169 "recorded with the result": every stored result has `rules.version`, `selection`, `effectiveFrom`. Evidence: `ver-trip-*` cases; T015 tests; T038
- [ ] CHK-H-3 FR-169 travel acceptance: all 20 travel cases of 009 plus the 010 cases pass through the service path, including worst-item-wins, ECH-1 and NB-1. The changed interpretation (TRV-2 to `cannot_determine`) is recorded with its reason (OQ-3). Evidence: T034; T011; ADR-0007 amendment (T008)
- [ ] CHK-H-4 The stale-rules warning appears on a travel result (RULE-ECH-1 at 13 months). Evidence: T034; T024 tests
- [ ] CHK-H-5 CR-10: every 010 input instant requires `Z` or an offset (`OffsetInstantSchema`, `parseInstant`). Evidence: T003 tests; T036 contract; T039
- [ ] CHK-H-6 Every new entity is in the export and purge registries and the cross-account suite. Evidence: T029, T020, T036
- [ ] CHK-H-7 The `rules:check.*` travel keys are complete in FR and EN (lazy namespace). Evidence: T005 `i18n:check`

## Re-run scenarios

- [ ] CHK-RR-005-US-018 "Trips and pending imports" (FR-046 half): the dashboard shows the trip with its status. Evidence: T027 tests; T038 (us-018-trips)
- [ ] CHK-RR-009-US-068 "Re-evaluation" (trip half). Evidence: T033 depth; T017 tests (dev publication not allowed, CL-28)
- [ ] CHK-RR-009-US-055 "Version by date" (trip) and "Stale rules warning" (travel). Evidence: T034; T024 tests
- [ ] CHK-RR-005-US-026 "Owner-administered echinococcus": not counted by the travel checker. Evidence: `ech-owner-administered-action`; T034; T038
- [ ] CHK-RR-004-US-032 "Detail panel": the trip item and trip reminders open from the calendar. Evidence: T027 tests; T037

## Non-functional requirements

- [ ] CHK-NFR-001 Travel routes within the read/write targets. Evidence: T044 timings
- [ ] CHK-NFR-004 Travel check and trip view ≤ 1 s p95 (target ≤ 400 ms warm). Evidence: T033 (10-pet trip), T044 (SC-010-002)
- [ ] CHK-NFR-010 Another user's trip, or another user's pet in a body, gives 404 on all 9 operations; the re-evaluator never crosses users. Evidence: T014, T015 tests; T036 cross-account registry; T041
- [ ] CHK-NFR-011 Rate limits `travel-check-sub` and `travel-write-sub` (60/hour) return 429 with `Retry-After`. Evidence: T014 tests
- [ ] CHK-NFR-013 Least privilege on `api-travel` and `trip-reevaluator` (LeadingKeys, self-invoke on its own ARN only, failure queue only), with the boundary on both. Evidence: T006, T030, T032, T041
- [ ] CHK-NFR-014 No trip name, pet value or rule text in logs; ids, codes and counts only (CL-29). Evidence: T013 to T017 log-hygiene tests; T041
- [ ] CHK-NFR-019 Plans and results are exported. Account erasure removes trips, results and links. Pet deletion removes the pet from trips (CL-26). Evidence: T020, T029 tests
- [ ] CHK-NFR-020 Results are capped at 10 per plan. Notifications have a 13-month TTL. Log groups are kept 30 days. Evidence: T015 tests; T030 synth
- [ ] CHK-NFR-021 No third-party tool; notification params are codes only. Evidence: T017 tests; T041
- [ ] CHK-NFR-022 WCAG 2.1 AA on the wizard, checklist, list, detail, dialog, dashboard card and calendar item. Statuses are never shown by colour alone. Keyboard only. Evidence: T009, T023 to T027 tests (axe); T035; T037
- [ ] CHK-NFR-023 FR and EN complete including the lazy files. Destination time zone and DST are safe. Evidence: T005; `ech-dst-*` cases; T003 (two `TZ`); T037
- [ ] CHK-NFR-024 320 px to desktop on the 4 projects. Evidence: T035; T037
- [ ] CHK-NFR-028 Travel boundary cases (24 h, 120 h, direct movement, 2028-01-01, DST) through the service. Evidence: T011, T034
- [ ] CHK-NFR-031 Cost: CD-1 near-free (numbers in plan.md), CD-2 to CD-4 OFF, no alarm, metric or schedule (SC-010-006). Evidence: T030 synth assertion; T044
- [ ] CHK-NFR-032 Every FR is traced to an automated acceptance test and the matrix is updated. Evidence: T038, T046
- [ ] CHK-NFR-034 Concurrent edits give 409 `VERSION_CONFLICT`. Replays and duplicate events create no duplicate trip, result, notification or reminder. Evidence: T015, T016, T017 tests; T033

## Owner gates and constraints

- [ ] CHK-OWN-01 CD-1 to CD-4 are listed in the PR body with their defaults. No new alarm or custom metric. Evidence: T043
- [ ] CHK-OWN-02 No reserved or provisioned concurrency. Stream mapping parallelization 1. The fan-out is sequential. Evidence: T030 synth assertion
- [ ] CHK-OWN-03 Dev run uses ≤ 2 sign-ups (target 0) and makes no rules publication. Evidence: T044
- [ ] CHK-OWN-04 IAM JSON is changed only if T032 says so. Dev is applied by the orchestrator; prod is owner-run. Evidence: T032, T043
- [ ] CHK-OWN-05 No SES or Bedrock client is imported by 010 code (guard). Evidence: T031 guard test

## Success criteria

- [ ] CHK-SC-010-001 100 % of travel cases pass through the service path. Evidence: T034
- [ ] CHK-SC-010-002 ≤ 400 ms p95 warm and ≤ 1 s with a catalogue miss. Evidence: T044
- [ ] CHK-SC-010-003 Notification within 60 s p95, exactly once. Evidence: T044, T033
- [ ] CHK-SC-010-004 Publication fan-out reaches 100 % of upcoming trips and 0 past ones. Evidence: T033
- [ ] CHK-SC-010-005 0 cross-account access. Evidence: T036, T014, T015
- [ ] CHK-SC-010-006 Cost and resource assertion. Evidence: T030, T044
- [ ] CHK-SC-010-007 i18n complete, axe 0, keyboard, forbidden wording. Evidence: T005, T035, T037
- [ ] CHK-SC-010-008 Full Playwright suite on 4 projects green before the PR. Evidence: T037
- [ ] CHK-SC-010-009 Lighthouse LCP ≤ 2.5 s and CLS ≤ 0.1 on the trip pages; main bundle ≤ +5 KB gzip. Evidence: T031 (URLs), CI Lighthouse, T047
