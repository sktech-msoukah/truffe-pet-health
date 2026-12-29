# Requirements checklist: 008-ai-governance-feedback

Used by spec-compliance-reviewer (T034) and marked by T043. One item per requirement in scope; each item names its evidence.

## Functional requirements

- [x] CHK-FR-148 Monthly import quota per user (default 20, admin-configurable); remaining quota shown before upload; exhausted → imports blocked with the reset date, manual entry available (CL-01, CL-02, CL-03, CL-06). Evidence: T011, T019 tests; T028; T031; T032 US-050
- [x] CHK-FR-149 Global monthly AI spend cap; reached → new imports paused for all users with a banner; in-progress imports complete; automatic resume at the next month or when the cap is raised (CL-04, CL-05, CL-06). Evidence: T011, T012 tests; T028 (cap reached mid-import, rollover); T031; T032
- [x] CHK-FR-150 Every AI-import record shows "Imported with AI, confirmed by you on <date>", never with an empty date (CL-08). Evidence: T023 tests; T031; T032
- [x] CHK-FR-196 Admin selects the active model from the approved list only (approval = recorded NFR-026 pass in deploy config); applies to new imports; imports in progress finish with their model (CL-10, CL-14). Evidence: T010, T016 tests; T028 (SC-008-003, SC-008-004); T031; T032 US-067
- [x] CHK-FR-197 Per-model settings and global quota, spend cap and file limits configurable within the FR-123 bounds; out-of-bounds refused (CL-11, CL-12, CL-13). Evidence: T003, T010, T016 tests; T031; T032
- [x] CHK-FR-198 Processor and model recorded on each import; every configuration change audit-logged with history (CL-11, CL-14, CL-15). Evidence: T010 (transaction), T011, T016 tests; T028; T032 (META pins, audit entry)
- [x] CHK-FR-199 DISC-2 names the processor and region; a processor or region change forces re-acknowledgement before the next import; a model change does not (CL-16). Evidence: T013 tests (CI invariant, seq 2), T019 tests; T031 (updated notice); T032 (no re-ack after switch)
- [x] CHK-FR-211 Feedback from any signed-in screen (4 categories, ≤ 2,000 characters); extraction-problem report from the review screen with optional page permission for that report only (CL-17, CL-18). Evidence: T014, T020 tests; T031; T032 US-072
- [x] CHK-FR-212 Support lists, reads, resolves; page visible only with permission, until resolution or 30 days; feedback deleted 12 months after resolution; rules editors read rule errors (CL-19 to CL-24). Evidence: T015 tests (page-access with clock); T024; T028 (SC-008-005); T031; T032

## User stories

- [x] CHK-US-050 All 4 product scenarios + refinements pass (dev-adapted values per spec dev notes). Evidence: T032, T031, T040
- [x] CHK-US-067 All 6 product scenarios + refinements pass; processor-change scenario proven in CI and e2e (dev cannot change the processor). Evidence: T032, T031, T013, T040
- [x] CHK-US-072 All 3 product scenarios + refinements pass; 30-day and 12-month rules proven with an injected clock. Evidence: T032, T031, T028, T040

## Re-run scenarios

- [x] CHK-RR-002-US-065 Support metadata quota and quota reset use the owner's time-zone month and the configured limit (CL-28). Evidence: T017 tests; T038 (002 admin suite) (unit and depth tests; the 002 dev regression suite was deferred by the owner)
- [x] CHK-RR-002-US-066 The 4 new staff actions are in the audit log (CL-11, CL-23). Evidence: T015, T016 tests; T032
- [x] CHK-RR-007-US-044 Configured file and page limits refused with the configured maximum; DISC-2 names the region (CL-12, CL-16). Evidence: T011, T012, T019 tests; T038 (007 suite) (unit and e2e tests; the 007 dev regression suite was deferred by the owner)

## Non-functional requirements

- [x] CHK-NFR-010 No cross-account access on the new routes; reports on another user's import → 404; admin routes → 404 for non-staff and wrong roles (CL-29). Evidence: T030 (live two-user run on dev deferred by the owner; local and contract tests pass)
- [x] CHK-NFR-011 Feedback rate limits per account and per origin; config PUT rate limit (CL-11, CL-17). Evidence: T014, T016 tests
- [x] CHK-NFR-013 Least privilege of `api-feedback` and the `api-admin` change; boundary on the new role; staff MFA; no secret to the client. Evidence: T006, T027, T035
- [x] CHK-NFR-014 Configuration changes and staff actions audited and kept 1 year; no feedback text, URL or key in logs (CL-23, CL-25). Evidence: T014 log-hygiene, T015, T016 tests; T035
- [x] CHK-NFR-017 No Bedrock change; approval cannot add a model outside the EEA-only allowed list; region classified `eu` (CL-10, CL-16). Evidence: T007, T013 tests; T035
- [x] CHK-NFR-020 Feedback 12 months after resolution (TTL), history 1 year, purge with the account (CL-22, CL-24). Evidence: T015, T024 tests; T028
- [x] CHK-NFR-021 No third-party tool for feedback; logs without personal data. Evidence: T014 log-hygiene; T035
- [x] CHK-NFR-022 WCAG 2.1 AA on the new screens and dialogs, keyboard only, 44 px targets, no colour-only gauge or banner. Evidence: T009, T019 to T022 tests (axe); T029; T031
- [x] CHK-NFR-023 FR and EN complete; dates time-zone safe (month boundaries) (CL-26). Evidence: T005 completeness; T011 month tests; T031 (FR and EN)
- [x] CHK-NFR-024 320 px to desktop on the supported browsers. Evidence: T029; T031 (4 projects)
- [ ] CHK-NFR-026 Activation only with a recorded benchmark pass; prod refuses synthetic records (real records in 011). Evidence: T007, T010 tests; T034
- [x] CHK-NFR-027 Model switch is configuration only, without release and without user-visible change. Evidence: T010, T011, T012 tests; T028; T032
- [x] CHK-NFR-029 AI spend 80 % signal (free part: marker, log event, gauge, widget); alarms are owner decisions CD-1/CD-2 (default OFF). Evidence: T012, T021, T025 tests; T038 (open: alarms not created unless the owner approves)
- [x] CHK-NFR-031 Default cap USD 10 (prod), no standing cost added (SC-008-006), guard ≥ 1.25 × cap maximum (CL-05). Evidence: T007 config tests; T025 synth assertion; T038
- [x] CHK-NFR-032 Every FR traced to an automated acceptance test; matrix updated. Evidence: T032, T041
- [x] CHK-NFR-033 DISC-2 and the FR-150 label in place (AI Act transparency). Evidence: T013, T019, T023 tests; T031

## Success criteria

- [x] CHK-SC-008-001 Allowance and server refusals agree. Evidence: T011 tests, T028
- [x] CHK-SC-008-002 A saved change applies to the next request. Evidence: T028
- [x] CHK-SC-008-003 No import pinned to a non-approved or non-allowed model. Evidence: T010, T028, T032
- [x] CHK-SC-008-004 In-progress imports keep their pinned model and settings. Evidence: T028
- [x] CHK-SC-008-005 No page URL outside a valid permission; every URL audited. Evidence: T015, T028
- [x] CHK-SC-008-006 Dev idle cost USD 0.00; 0 Bedrock invocations from tests. Evidence: T025, T038
- [x] CHK-SC-008-007 i18n complete, axe 0 violations, keyboard operable. Evidence: T005, T029, T031
- [x] CHK-SC-008-008 Full Playwright suite on 4 projects green before the PR. Evidence: T031 (`e2e-full-run.md`)
