# Requirements checklist: 011-launch-readiness

Used by spec-compliance-reviewer (T056) and marked by T062. One item per requirement in scope. Each item names its evidence. Items that depend on an owner action or a cost decision stay open with the reason ("pending OA-n" / "pending CD-n") until done.

## Functional requirements

- [x] CHK-FR-177 The summary PDF offers the seven FR-177 sections in that order (identification and passport, active allergies and conditions, current courses, vaccinations with validity, antiparasitics of the last 12 months, vet visits of a chosen period with default 12 months, primary vet and emergency contacts) and the optional owner name and phone, off by default, typed and never stored; empty sections print "No records" (CL-02, CL-03, CL-06, OQ-1). Evidence: T011, T012, T013 tests; T026 tests; T054 (US-059)
- [x] CHK-FR-178 Language (FR or EN) and sections are chosen before generation; the PDF language is independent of the interface; no section → disabled button and 400 `too_small` (CL-02, CL-09). Evidence: T011 (language), T026 tests, T028, T054
- [x] CHK-FR-179 Every page shows DISC-6 in the PDF language; the header shows the generation date, time and zone; only confirmed data (no `IMPORT#` read, IAM-enforced; ai-import records need `confirmedBy`) (CL-04, CL-05). Evidence: T011; T030 synth assertion (no `IMPORT#` leading key); T054 (import ready for review)
- [ ] CHK-FR-180 Download with the CL-09 file name on every browser; "Share" through the Web Share API only when `canShare({ files })`; cancel is not an error (CL-09, R-03). Evidence: T027 tests; T028 (stubbed share); OA-14 device check (pending) (owner: OA-14)
- [x] CHK-FR-206 The back office metrics page shows, for the current and previous month and without personal data: sign-ups, verified users, MAU, pets per species, imports (count, success and failure rates, median and p95 time), AI spend against the cap, field edit rate, reminders sent, email bounces and complaints, export and deletion requests, travel checks, and G1 to G8 with target and status word; support and rules editor can read, none can configure (CL-11 to CL-18). Evidence: T015 fixtures; T016 tests (scan for personal data); T025 tests; T028; T045 (staff roles); T054 (US-070)

## User stories

- [ ] CHK-US-059 All product scenarios plus refinements pass (renderer proofs, UI, dev acceptance; share sheet on a real phone pending OA-14). Evidence: T011, T028, T054, T059 (owner: OA-14, share sheet on a real phone)
- [x] CHK-US-070 All product scenarios plus refinements pass (admin, support, rules editor; not collected; email disabled). Evidence: T015, T016, T028, T045, T054, T059

## Launch activities

- [ ] CHK-LA-01 Accessibility audit: 0 serious or critical axe violation on every route at 320 px and 1280 px in FR and EN, keyboard walk, emails scanned, PDF structure checked; fixes done or owner-accepted; manual list handed to the owner (NFR-022). Evidence: T034, T035, T046; OA-14 (pending) (owner: OA-14, manual screen-reader and device checks)
- [ ] CHK-LA-02 NFR-026 benchmark: synthetic set of ≥ 30 documents with the required coverage and a passing dry run; real run per approved model with gates; real records only for passing models (NFR-026, NFR-027). Evidence: T040; T041, T042 (pending CD-3) (CD-3 run done: Nova Lite FAIL on the NFR-026 gates; T042 N/A; owner: OA-9)
- [ ] CHK-LA-03 Usability protocol complete (tasks, 3-minute rule, consent, sheets) (NFR-025). Evidence: T048; sessions pending OA-3 (owner: OA-3, sessions not run)
- [ ] CHK-LA-04 Rules verification worksheet lists every value, citation and link of 2026.1 with the EUR-Lex reference (A-05, NFR-028). Evidence: T049; verification pending OA-4 (owner: OA-4, verification not done)
- [ ] CHK-LA-05 Legal drafts v2 (legal notice with AWS EMEA SARL, Ireland eu-west-1, CloudFront; Terms; Privacy; AI disclaimer; accessibility statement) with placeholders marked; promotion only after sign-off (NFR-033). Evidence: T036; T051 pending OA-2 (owner: OA-2, T051 promotion not done)
- [ ] CHK-LA-06 Record of processing and DPIA screening complete, including failure queues, staff names in rules items and metric markers (NFR-018). Evidence: T052; sign-off pending OA-11 (owner: OA-11, sign-off pending)
- [ ] CHK-LA-07 Dev restore drill done with timings and cleanup; prod procedure in the runbook (NFR-007). Evidence: T043 (pending CD-4), T053; prod drill OA-12 (optional) (S3 version-restore step blocked by documents KMS deny, see restore-drill.md; owner: OA-19; prod drill owner: OA-12)
- [x] CHK-LA-08 Bounded dev load test: reads ≤ 400 ms p95, writes ≤ 800 ms p95 excluding cold starts; 10x and 50 concurrent imports by analysis; FU6-11 re-measured (NFR-008, NFR-001). Evidence: T044 (pending CD-5)
- [x] CHK-LA-09 ASVS 4.0 L2 review complete with no open High; R-06, R-13, 009 I-2/I-4, 010 I-3 dispositioned (NFR-009). Evidence: T039
- [ ] CHK-LA-10 Email go-live runbook (SES production access text, DKIM, MAIL FROM, DMARC, Cognito via SES, checks) (NFR-030). Evidence: T053; enablement pending OA-6 (CD-7) (CD-7 OFF; owner: OA-6)
- [ ] CHK-LA-11 Every NFR-029 alert exists as a deployed alarm or as a flagged construct with the owner decision recorded; Logs Insights widgets for 011 (NFR-029). Evidence: T030, T031 tests; OA-8 (pending) (owner: OA-8)
- [x] CHK-LA-12 Prod launch runbook lists OA-1 to OA-20 in order with checks and rollback; no task deploys prod. Evidence: T053 `docs/runbooks/prod-launch.md` (OA-15 to OA-17 added 2027-01-02)

## Folded follow-ups

- [ ] CHK-FU9-06 `/rules` Lighthouse LCP ≤ 2,500 ms with the exception removed; entry chunk ≤ 450 KB. Evidence: T021, T022, Lighthouse CI (/rules LCP not met: main 3,632 ms, branch 3,884 ms; exception kept at 4,000 ms per CL-24 amendment; no lhci result recorded in web-perf.md)
- [ ] CHK-TBT `/app` TBT median ≤ 150 ms (budget 200 ms). Evidence: T021 report, Lighthouse CI (/app TBT median 217 ms on branch, 167 ms on main; not met; no lhci result recorded)
- [ ] CHK-FU9-07 Every API `index.mjs` ≤ 1.0 MB (`api-reports` ≤ 1.5 MB), enforced by `check-bundles`. Evidence: T023, T024, T058 (imports 1.24 MB and account 1.21 MB still above 1.0 MB in bundles.md; confirm against check-bundles CDK figures)
- [x] CHK-I-3 Rate-limit modes per scope, fail closed on the listed scopes with 503 and `Retry-After`. Evidence: T019 tests; T039
- [x] CHK-R-13 415 on non-JSON bodies; 010 I-1 tests; 010 I-4 guard. Evidence: T020 tests
- [ ] CHK-M-1 ADR-0020 written with options, evidence and recommendation; owner sign-off pending OA-10. Evidence: T010 (owner: OA-10)
- [x] CHK-OP7 Documents stuck in `deleting` are reconciled daily (≤ 100 per run). Evidence: T018 tests
- [x] CHK-OP8 `document_rejected` notifications expire after 30 days. Evidence: T018 tests
- [x] CHK-IAM FU8-04 trim and failure-queue triage statements; dev applied if needed; prod JSON ready for OA-1. Evidence: T006, T033, T061
- [x] CHK-SHELL FU7-07 and FU8-06 fixed (CLS ≤ 0.1 at 768 px and after session resolution; no overlap). Evidence: T035, T046
- [x] CHK-PWA FU5-05 PWA update tests serialised; no flake over the 4 projects. Evidence: T037, T046
- [ ] CHK-REG Deferred dev regressions run once at the end of the project. Evidence: T047 (pending CD-8) (CD-8 approved, end-of-project run not executed; regression-run.md absent)

## Non-functional requirements (verified or extended here)

- [ ] CHK-NFR-001 Summary p95 ≤ 3 s warm, ≤ 6 s cold (job-class, CL-10); metrics read ≤ 400 ms p95; load test results. Evidence: T058 (summary warm p95 1.15 s, cold 2.9 s), T044 (reads p95 169 ms). Open: no dev p95 of `GET /v1/admin/metrics` yet (m-15, measured in T047, CD-8)
- [ ] CHK-NFR-002 Lighthouse budgets on every URL. Evidence: T022, CI (Lighthouse budgets not met on /rules and /app; see FU9-06 and TBT)
- [ ] CHK-NFR-007 See CHK-LA-07 (see LA-07)
- [x] CHK-NFR-008 See CHK-LA-08
- [x] CHK-NFR-009 See CHK-LA-09
- [x] CHK-NFR-010 Summary route 404 for another user's pet; staff never read pet data; registries extended. Evidence: T014 tests, T045
- [x] CHK-NFR-011 Summary rate limit 20/h (fail closed); modes table. Evidence: T014, T019 tests
- [x] CHK-NFR-013 Least privilege of `api-reports` and `metrics-aggregator`; no secret client-side. Evidence: T030 tests, T033, T039
- [x] CHK-NFR-014 Log hygiene of the two new functions (CL-32); metrics views logged. Evidence: T014, T015, T016 tests; T039
- [x] CHK-NFR-017 No new processor; Bedrock only in the EU window of T041; RoPA states processors. Evidence: T052, T041
- [ ] CHK-NFR-018 See CHK-LA-06 (see LA-06, owner: OA-11)
- [x] CHK-NFR-020 Nothing stored by the summary route; metric items hold no personal data; `document_rejected` TTL. Evidence: T014, T015, T018 tests
- [x] CHK-NFR-021 Metrics computed server-side from aggregated data only; no third-party analytics. Evidence: T015, T016 tests; T039
- [ ] CHK-NFR-022 Tagged PDF/UA (structure, language, title, embedded fonts); UI pages AA. Evidence: T011, T013, T028, T034; OA-14 PAC/veraPDF (pending) (owner: OA-14, PAC or veraPDF check pending)
- [x] CHK-NFR-023 `reports` namespace complete FR/EN, lazy; per-route loading keeps the i18n check green. Evidence: T005, T021
- [ ] CHK-NFR-024 Share on iOS 16.4+/Android, download everywhere, 320 px. Evidence: T027, T028; OA-14 (pending) (owner: OA-14)
- [ ] CHK-NFR-025 See CHK-LA-03 (see LA-03, owner: OA-3)
- [ ] CHK-NFR-026 See CHK-LA-02 (CD-3 run done, Nova Lite FAIL; T042 N/A; owner: OA-9)
- [ ] CHK-NFR-027 Prod accepts only real benchmark records. Evidence: T042 tests (no real benchmark record; T042 N/A; owner: OA-9)
- [ ] CHK-NFR-028 See CHK-LA-04 (see LA-04, owner: OA-4)
- [ ] CHK-NFR-029 See CHK-LA-11 (see LA-11, owner: OA-8)
- [ ] CHK-NFR-030 See CHK-LA-10 (see LA-10, owner: OA-6, CD-7)
- [ ] CHK-NFR-031 Dev idle cost added ≤ USD 0.01/month: synth assertion and deployed-resource check; every CD recorded. Evidence: T030, T058, orchestrator notes (no USD 0.01/month idle-cost figure recorded in dev-verification.md)
- [ ] CHK-NFR-032 Traceability matrix covers all 193 MVP FRs and 63 USs. Evidence: T050 (T050 open, traceability release pass not done)
- [ ] CHK-NFR-033 See CHK-LA-05 (see LA-05, owner: OA-2)
