# Requirements checklist: 011-launch-readiness

Used by spec-compliance-reviewer (T056) and marked by T062. One item per requirement in scope. Each item names its evidence. Items that depend on an owner action or a cost decision stay open with the reason ("pending OA-n" / "pending CD-n") until done.

## Functional requirements

- [ ] CHK-FR-177 The summary PDF offers the seven FR-177 sections in that order (identification and passport, active allergies and conditions, current courses, vaccinations with validity, antiparasitics of the last 12 months, vet visits of a chosen period with default 12 months, primary vet and emergency contacts) and the optional owner name and phone, off by default, typed and never stored; empty sections print "No records" (CL-02, CL-03, CL-06, OQ-1). Evidence: T011, T012, T013 tests; T026 tests; T054 (US-059)
- [ ] CHK-FR-178 Language (FR or EN) and sections are chosen before generation; the PDF language is independent of the interface; no section → disabled button and 400 `too_small` (CL-02, CL-09). Evidence: T011 (language), T026 tests, T028, T054
- [ ] CHK-FR-179 Every page shows DISC-6 in the PDF language; the header shows the generation date, time and zone; only confirmed data (no `IMPORT#` read, IAM-enforced; ai-import records need `confirmedBy`) (CL-04, CL-05). Evidence: T011; T030 synth assertion (no `IMPORT#` leading key); T054 (import ready for review)
- [ ] CHK-FR-180 Download with the CL-09 file name on every browser; "Share" through the Web Share API only when `canShare({ files })`; cancel is not an error (CL-09, R-03). Evidence: T027 tests; T028 (stubbed share); OA-14 device check (pending)
- [ ] CHK-FR-206 The back office metrics page shows, for the current and previous month and without personal data: sign-ups, verified users, MAU, pets per species, imports (count, success and failure rates, median and p95 time), AI spend against the cap, field edit rate, reminders sent, email bounces and complaints, export and deletion requests, travel checks, and G1 to G8 with target and status word; support and rules editor can read, none can configure (CL-11 to CL-18). Evidence: T015 fixtures; T016 tests (scan for personal data); T025 tests; T028; T045 (staff roles); T054 (US-070)

## User stories

- [ ] CHK-US-059 All product scenarios plus refinements pass (renderer proofs, UI, dev acceptance; share sheet on a real phone pending OA-14). Evidence: T011, T028, T054, T059
- [ ] CHK-US-070 All product scenarios plus refinements pass (admin, support, rules editor; not collected; email disabled). Evidence: T015, T016, T028, T045, T054, T059

## Launch activities

- [ ] CHK-LA-01 Accessibility audit: 0 serious or critical axe violation on every route at 320 px and 1280 px in FR and EN, keyboard walk, emails scanned, PDF structure checked; fixes done or owner-accepted; manual list handed to the owner (NFR-022). Evidence: T034, T035, T046; OA-14 (pending)
- [ ] CHK-LA-02 NFR-026 benchmark: synthetic set of ≥ 30 documents with the required coverage and a passing dry run; real run per approved model with gates; real records only for passing models (NFR-026, NFR-027). Evidence: T040; T041, T042 (pending CD-3)
- [ ] CHK-LA-03 Usability protocol complete (tasks, 3-minute rule, consent, sheets) (NFR-025). Evidence: T048; sessions pending OA-3
- [ ] CHK-LA-04 Rules verification worksheet lists every value, citation and link of 2026.1 with the EUR-Lex reference (A-05, NFR-028). Evidence: T049; verification pending OA-4
- [ ] CHK-LA-05 Legal drafts v2 (legal notice with AWS EMEA SARL, Ireland eu-west-1, CloudFront; Terms; Privacy; AI disclaimer; accessibility statement) with placeholders marked; promotion only after sign-off (NFR-033). Evidence: T036; T051 pending OA-2
- [ ] CHK-LA-06 Record of processing and DPIA screening complete, including failure queues, staff names in rules items and metric markers (NFR-018). Evidence: T052; sign-off pending OA-11
- [ ] CHK-LA-07 Dev restore drill done with timings and cleanup; prod procedure in the runbook (NFR-007). Evidence: T043 (pending CD-4), T053; prod drill OA-12 (optional)
- [ ] CHK-LA-08 Bounded dev load test: reads ≤ 400 ms p95, writes ≤ 800 ms p95 excluding cold starts; 10x and 50 concurrent imports by analysis; FU6-11 re-measured (NFR-008, NFR-001). Evidence: T044 (pending CD-5)
- [ ] CHK-LA-09 ASVS 4.0 L2 review complete with no open High; R-06, R-13, 009 I-2/I-4, 010 I-3 dispositioned (NFR-009). Evidence: T039
- [ ] CHK-LA-10 Email go-live runbook (SES production access text, DKIM, MAIL FROM, DMARC, Cognito via SES, checks) (NFR-030). Evidence: T053; enablement pending OA-6 (CD-7)
- [ ] CHK-LA-11 Every NFR-029 alert exists as a deployed alarm or as a flagged construct with the owner decision recorded; Logs Insights widgets for 011 (NFR-029). Evidence: T030, T031 tests; OA-8 (pending)
- [ ] CHK-LA-12 Prod launch runbook lists OA-1 to OA-13 in order with checks and rollback; no task deploys prod. Evidence: T053

## Folded follow-ups

- [ ] CHK-FU9-06 `/rules` Lighthouse LCP ≤ 2,500 ms with the exception removed; entry chunk ≤ 450 KB. Evidence: T021, T022, Lighthouse CI
- [ ] CHK-TBT `/app` TBT median ≤ 150 ms (budget 200 ms). Evidence: T021 report, Lighthouse CI
- [ ] CHK-FU9-07 Every API `index.mjs` ≤ 1.0 MB (`api-reports` ≤ 1.5 MB), enforced by `check-bundles`. Evidence: T023, T024, T058
- [ ] CHK-I-3 Rate-limit modes per scope, fail closed on the listed scopes with 503 and `Retry-After`. Evidence: T019 tests; T039
- [ ] CHK-R-13 415 on non-JSON bodies; 010 I-1 tests; 010 I-4 guard. Evidence: T020 tests
- [ ] CHK-M-1 ADR-0020 written with options, evidence and recommendation; owner sign-off pending OA-10. Evidence: T010
- [ ] CHK-OP7 Documents stuck in `deleting` are reconciled daily (≤ 100 per run). Evidence: T018 tests
- [ ] CHK-OP8 `document_rejected` notifications expire after 30 days. Evidence: T018 tests
- [ ] CHK-IAM FU8-04 trim and failure-queue triage statements; dev applied if needed; prod JSON ready for OA-1. Evidence: T006, T033, T061
- [ ] CHK-SHELL FU7-07 and FU8-06 fixed (CLS ≤ 0.1 at 768 px and after session resolution; no overlap). Evidence: T035, T046
- [ ] CHK-PWA FU5-05 PWA update tests serialised; no flake over the 4 projects. Evidence: T037, T046
- [ ] CHK-REG Deferred dev regressions run once at the end of the project. Evidence: T047 (pending CD-8)

## Non-functional requirements (verified or extended here)

- [ ] CHK-NFR-001 Summary p95 ≤ 3 s warm, ≤ 6 s cold (job-class, CL-10); metrics read ≤ 400 ms p95; load test results. Evidence: T058, T044
- [ ] CHK-NFR-002 Lighthouse budgets on every URL. Evidence: T022, CI
- [ ] CHK-NFR-007 See CHK-LA-07
- [ ] CHK-NFR-008 See CHK-LA-08
- [ ] CHK-NFR-009 See CHK-LA-09
- [ ] CHK-NFR-010 Summary route 404 for another user's pet; staff never read pet data; registries extended. Evidence: T014 tests, T045
- [ ] CHK-NFR-011 Summary rate limit 20/h (fail closed); modes table. Evidence: T014, T019 tests
- [ ] CHK-NFR-013 Least privilege of `api-reports` and `metrics-aggregator`; no secret client-side. Evidence: T030 tests, T033, T039
- [ ] CHK-NFR-014 Log hygiene of the two new functions (CL-32); metrics views logged. Evidence: T014, T015, T016 tests; T039
- [ ] CHK-NFR-017 No new processor; Bedrock only in the EU window of T041; RoPA states processors. Evidence: T052, T041
- [ ] CHK-NFR-018 See CHK-LA-06
- [ ] CHK-NFR-020 Nothing stored by the summary route; metric items hold no personal data; `document_rejected` TTL. Evidence: T014, T015, T018 tests
- [ ] CHK-NFR-021 Metrics computed server-side from aggregated data only; no third-party analytics. Evidence: T015, T016 tests; T039
- [ ] CHK-NFR-022 Tagged PDF/UA (structure, language, title, embedded fonts); UI pages AA. Evidence: T011, T013, T028, T034; OA-14 PAC/veraPDF (pending)
- [ ] CHK-NFR-023 `reports` namespace complete FR/EN, lazy; per-route loading keeps the i18n check green. Evidence: T005, T021
- [ ] CHK-NFR-024 Share on iOS 16.4+/Android, download everywhere, 320 px. Evidence: T027, T028; OA-14 (pending)
- [ ] CHK-NFR-025 See CHK-LA-03
- [ ] CHK-NFR-026 See CHK-LA-02
- [ ] CHK-NFR-027 Prod accepts only real benchmark records. Evidence: T042 tests
- [ ] CHK-NFR-028 See CHK-LA-04
- [ ] CHK-NFR-029 See CHK-LA-11
- [ ] CHK-NFR-030 See CHK-LA-10
- [ ] CHK-NFR-031 Dev idle cost added ≤ USD 0.01/month: synth assertion and deployed-resource check; every CD recorded. Evidence: T030, T058, orchestrator notes
- [ ] CHK-NFR-032 Traceability matrix covers all 193 MVP FRs and 63 USs. Evidence: T050
- [ ] CHK-NFR-033 See CHK-LA-05
