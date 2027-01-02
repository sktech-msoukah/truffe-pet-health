# 010 Travel readiness: QA acceptance (T045)

**Verdict: PASSED (dev re-run 2027-01-02), with one open non-scenario item.** 52 Gherkin scenarios (US-052 22, US-053 10, US-054 12, US-056 8): **34 PASS, 18 PASS-LOCAL, 0 PENDING-DEV-RERUN, 0 FAIL, 0 scenario-level ENV-BLOCKED** (two ENV-BLOCKED sub-items, see the end). The 8 scenarios that were PENDING-DEV-RERUN passed in the dev re-run after the 011 deploy (us-052 14/14, us-054 9/9, us-056 7/7). SC-010-003 (notification within 60 s) is now exercised on dev: the fixture changes the overall result, the `trip_result_changed` notification is asserted, and the stream re-evaluation was stored about 3 s after the last record write (trip-reevaluator log 11:05:03.7 UTC for a write at 11:05:00-01). Open item (not a Gherkin scenario): the 005 dashboard latency test SC-005-003 (`records/us-018`) still fails on its client-side n=15 p95 in 3 of 3 runs because of a single outlier each time; see "Re-run scenarios of earlier slices".

Update 2027-01-02: the PENDING-DEV-RERUN rows below were re-run on dev (main `86545cf`, 011 deployed) and are now PASS; the text of the original T045 paragraph below is kept as written.

Target: evidence only from existing artifacts. Nothing was run here: no AWS call, no Playwright, no test execution. Where the table says PASS, the proof is the T044 dev run (2027-01-01, main = PR #65, before commit df49060); PASS-LOCAL means unit, service-path, depth or mocked e2e only, "not verified against AWS".

Sources: `dev-verification.md` (T044), `e2e-full-run.md` (T037), `spec-compliance.md` (iteration 2 APPROVED, 43/45), `code-review.md` (APPROVED with low items), `security-review.md` (APPROVED), `visual-a11y.md`, `orchestrator-notes.md`. Spec: `specs/010-travel-readiness/spec.md`.

## Literal dates (T034, H-3, H-4)
The spec values are in the past on dev (today is after 2026-12-20), so the dev suites use relative dates and compare with the local engine. The literal values are proved locally: 30 `kind: travel` reference cases run through the service path in `services/api/src/travel/reference-cases.service.test.ts` (`us052-spain-ready-legacy-passport`, `ech-ireland-window-15-to-19-dec`, `ech-22h-before-fail`, `ech-owner-administered-action`, `ech-direct-fi-to-no-exempt`, `ech-cat-not-applicable`, `us052-rabies-expires-during-stay-2027-02-20`, `nb-6-animals-*`, `yng-10-weeks-cannot-determine`, `us052-missing-rabies-cannot-determine`, `trv-not-covered-us`, `ech-dst-dublin-2027-03-29*`, `ver-trip-*`, `stale-ech-1-13-months-travel`, `us053-*`, `nat-fr-category-1-note`, `psp-legacy-2028-02-01-fail`), plus the guard `services/api/src/travel/no-literals.test.ts` (no rule value in the service). Match table: `spec-compliance.md` "Reference cases through the service path". Both are PASS-LOCAL.

## US-052 Per-pet travel checklist
Dev file: `tests/acceptance/travel/us-052.acceptance.test.ts` (13 of 14 pass on dev).

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Ready for Spain | PASS | dev us-052 "Ready for Spain" (parity with the local engine); literal case `us052-spain-ready-legacy-passport` |
| 2 | Ireland needs echinococcus treatment | PASS | dev us-052 (window entry-120 h to entry-24 h); `ech-ireland-window-15-to-19-dec` |
| 3 | Treatment outside the window | PASS | dev us-052 (22 h), `ech-22h-before-fail` |
| 4 | Owner-administered treatment not counted | PASS | dev us-052, `ech-owner-administered-action` |
| 5 | Exempt when coming directly from a listed country | PASS | dev us-052 (FI to NO), `ech-direct-fi-to-no-exempt` |
| 6 | Cat to Ireland | PASS-LOCAL | `ech-cat-not-applicable` (no dev test) |
| 7 | Rabies expires during the stay | PASS-LOCAL | `us052-rabies-expires-during-stay-2027-02-20`, `trv-rabies-expires-during-stay` (OQ-4: pass with a warning) |
| 8 | More than 5 pets | PASS-LOCAL | `nb-6-animals-*`; the wizard cap is 10 (SC-M2 closed, `TripWizard.test.tsx:201,214`); no e2e step (SC-m12, minor, open) |
| 9 | Young animal | PASS-LOCAL | `yng-10-weeks-cannot-determine` |
| 10 | Missing data | PASS | dev re-run 2027-01-02 (us-052, 14 of 14 pass after the expectation fix in df49060). Earlier: dev failed on a test bug (Max has no identification, so the answer is `add_identification` only, per RULE-TRV-2 CL-05). Local case `us052-missing-rabies-cannot-determine` passes. Fix the expectation, then re-run |
| 11 | Destination not covered | PASS | dev us-052, `trv-not-covered-us` |
| 12 | Time required for echinococcus destinations | PASS | dev us-052 (400 `entry_time_required`) |
| 13 | Quick check | PASS | dev us-052 (nothing stored); e2e `travel-wizard.spec.ts` |
| 14 | DST | PASS | dev us-052 (real elapsed hours), `ech-dst-dublin-2027-03-29*` |
| 15 | Origin defaults to the home country | PASS-LOCAL | `evaluate.test.ts`, `TripWizard.test.tsx` |
| 16 | Entry date and time in the destination zone | PASS | dev us-052 (400 `nonexistent_local_time`); fall-back rule `time.test.ts` |
| 17 | Treatment time zone | PASS-LOCAL | `evaluate.test.ts`, `facts.ts` tests |
| 18 | Rules version for the entry date | PASS | dev us-052 (CL-04); `ver-trip-2027-07-10-uses-2027.1`, `ver-trip-2027-01-10-uses-2026.1` |
| 19 | Stale rule on a travel result | PASS-LOCAL | `stale-ech-1-13-months-travel` (H-4); stale warning in `travel-checklist.spec.ts` (mocked) |
| 20 | No rules version published | PASS-LOCAL | `evaluate.test.ts`; "rules unavailable" state in `travel-checklist.spec.ts` (cannot be induced on shared dev) |
| 21 | Pets of another user | PASS-LOCAL | dev probe of a non-owned pet id returns 404 (us-052); true cross-account is ENV-BLOCKED (below) |
| 22 | At most 10 pets per trip | PASS | dev us-052 (11 refused); UI `petsTooMany` in `TripWizard.test.tsx:214` |

## US-053 Deadlines, legal basis and national notes
Dev file: `us-053.acceptance.test.ts` (7 tests, all pass). The two conditional tests (legacy passport, rabies ends) depend on Rex holding those records, which the dev fixture does not create, so they pass without proving the scenario. They are therefore counted as PASS-LOCAL.

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Deadline for a missing rabies vaccination | PASS | dev us-053; `us053-vaccinate-by-2026-12-25`, `trv-rabies-expired-vaccinate-by-2026-12-25`, `trv-rabies-invalid-vaccinate-by-2026-12-25` (SC-M1 closed) |
| 2 | Legacy passport after 2028 | PASS-LOCAL | `us053-passport-before-2028-01-01`, `psp-legacy-2028-02-01-fail` |
| 3 | Legal basis and freshness | PASS | dev us-053 |
| 4 | Wording | PASS | dev us-053; `travel-wording.test.ts` |
| 5 | National note | PASS-LOCAL | `nat-fr-category-1-note` |
| 6 | Echinococcus deadline in plain language | PASS | dev us-053 (window instants and params); `travel-checklist.spec.ts` (mocked, EN and FR); zone label "Dublin time, IST" (`visual-a11y.md` #1; SC-m10 minor: the wizard hint still shows the IANA name) |
| 7 | Rabies ends during the stay, in plain language | PASS-LOCAL | `trv-rabies-expires-during-stay`; `ChecklistItem.test.tsx` |
| 8 | Overall wording | PASS | dev us-053 (four words, DISC-4) |
| 9 | Actions are never treatment advice | PASS | dev us-053 (action codes, no product or dose); `travel-wording.test.ts` |
| 10 | National notes of the destination only | PASS | dev us-053 (Spain shows no other note) |

## US-054 Saved trips kept up to date
Dev file: `us-054.acceptance.test.ts` (passes on dev, but SC-010-003 is not proven). The fixture gave Rex no identification and no rabies record, so the overall stays `cannot_determine` and no notification is ever expected. T044 measured server-side only: the stream trigger stored the re-evaluation 2.5 to 3.9 s after the record POST (`trigger: pet_change`, `outcome: stored`), against a 60 s budget. The fixture was rewritten after T044 (identification plus rabies for Rex) and needs a dev re-run.

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Re-evaluation on data change | PASS | dev re-run 2027-01-02 (us-054, 9 of 9: the fixture now changes the overall result and the `trip_result_changed` notification is asserted within the 100 s poll). Earlier: pipeline latency measured, notification not asserted. Local: `reevaluator.test.ts`, `travel.depth.test.ts` |
| 2 | Re-evaluation on rules change | PASS-LOCAL | depth-only by the spec dev note: `travel.depth.test.ts`, `fanout.test.ts` |
| 3 | Past trips | PASS | dev us-054 (scope=past / upcoming) |
| 4 | Re-evaluated on view | PASS | dev us-054 (no new result, no notification) |
| 5 | Recorded with the result | PASS | dev us-054 (stored with rules version, equals local engine) |
| 6 | Publication re-evaluates every upcoming trip | PASS-LOCAL | depth, 250 trips through `fanout.ts` (H-1, SC-010-004); no rules publication was run on dev |
| 7 | A rules change that is not a publication | PASS-LOCAL | `reevaluator.test.ts`; the dev test is conditional on a staff user and is not proof |
| 8 | One notification per change | PASS | dev re-run 2027-01-02 (us-054, exactly one notification after the change). Earlier: same fixture issue; local `notify.test.ts` passes |
| 9 | No notification for my own trip edit | PASS | dev us-054 |
| 10 | Edit with a stale copy | PASS | dev us-054 (409, nothing overwritten) |
| 11 | Delete a trip | PASS | dev us-054 and us-056 (pending reminders removed) |
| 12 | Trip of another user | PASS-LOCAL | dev 404 on an unknown id; true cross-account is ENV-BLOCKED |

## US-056 Reminders from the trip checklist
Dev file: `us-056.acceptance.test.ts` (3 of 7 pass; 4 fail, see `dev-verification.md` failures 3 to 6). The product gap (`sourceTripId` missing from the series view) was fixed in commit df49060 with unit tests, not yet verified on dev. Failures 4 and 5 (`deadlineProposals` empty, then an empty proposal id sent) are knock-ons of failure 3, root-caused after T044 (orchestrator, with the backend fix): test 1 read `proposalIds` after the failing `sourceTripId` assertion, so the array stayed empty for tests 3 and 4. The plan view was never shown to return empty proposals (`deriveProposals` unit tests cover `ech_window_opens`). The test now collects and asserts the proposals first (df49060). Failure 6 is a test bug: the trip is in the `trips[]` layer, not `calendar.items`.

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Create deadline reminders | PASS | dev re-run 2027-01-02 (us-056, 7 of 7). Earlier: dev proposals empty (failure 4); local `reminders.test.ts`, `deadline-reminders.test.ts`, `CreateRemindersDialog.test.tsx`; e2e `trip-reminders.spec.ts` (mocked) |
| 2 | Trip reminders | PASS | dev re-run 2027-01-02 (us-056: `sourceTripId` present, 40-day case passes). Earlier: half passed on dev (trip 20 days ahead: only the 7-day lead); the 40-day case failed on `sourceTripId` (fixed in df49060) |
| 3 | One by one or all at once, after confirmation | PASS | dev re-run 2027-01-02 (us-056). Earlier: dev failure 5 (consequence of 4); local dialog and route tests pass |
| 4 | Nothing without confirmation | PASS | dev re-run 2027-01-02 (us-056). Earlier: dev failure 4 (no proposals to count); local `trip-reminders.spec.ts` asserts no call before confirm |
| 5 | Other deadline reminders | PASS-LOCAL | `reminders.test.ts` (`vaccinate_by`, `passport_before`), SC-m1 closed |
| 6 | Change or remove a trip reminder | PASS-LOCAL | depth default-reminder suite, `sender.test.ts` |
| 7 | Trip date changed | PASS | dev us-056 (unchanged default reminder moves); depth for the "I changed it" branch |
| 8 | Trip in the calendar | PASS | dev re-run 2027-01-02 (us-056, assertion reads `trips[]`). Earlier: dev test bug (read `calendar.items`); local `CalendarPage.test.tsx`, `trips.spec.ts` (CL-22 amended to the list strip) |

## Re-run scenarios of earlier slices (spec "Re-run")
- 005 US-018 "Trips and pending imports" (FR-046 half): PASS on dev for the trips half (`records/us-018`, 9 of 10 pass in every run, re-run 2027-01-02 included). The dashboard latency test SC-005-003 (`GET /v1/dashboard` p95 <= 400 ms over n = 15) FAILED again, 3 of 3 times, each time on ONE outlier because the p95 of 15 samples is the maximum: 1081 ms (2027-01-01), 1047 ms (2027-01-02 11:04 UTC, a Lambda cold start of `api-reminders` with Init Duration 711 ms in the middle of the sequential calls) and 479 ms (11:07 UTC, warm, no cold start). The other 14 samples of each run are 91 to 324 ms (median about 130 to 150 ms client side); API access log, 45 dashboard calls 11:03 to 11:09 UTC: p50 154 ms, 2 calls above 1 s (1023 and 1833 ms, cold). Classification: cold-start and n = 15 method weakness, not a functional defect; the criterion is NOT proven by the test as written. Suggested: measure with n >= 40 (p95 tolerates 2 outliers) or exclude the first call after a gap. Dashboard card: `trips.spec.ts`, `TripsCard` tests.
- 009 US-068 (trip half), US-055, "Stale rules warning": covered by rows US-054 6, US-052 18 and 19.
- 005 US-026 (echinococcus by the owner): US-052 4.
- 004 US-032 (detail panel, trip item): PASS-LOCAL (`CalendarPage.test.tsx`).

## Non-functional and quality gates (from the artifacts)
- SC-010-002 met on dev (warm check p95 163 ms, with the cold miss 204 ms, one request at 2021 ms cold; trip view p95 about 219 ms).
- SC-010-006 met on dev (one stream mapping, 4 filters, no reserved concurrency, failure queue empty, one active shard, no trip alarm or schedule, no Bedrock or SES call by 010).
- UI: full Playwright run on chromium, mobile-320, firefox and webkit, no remaining failure (50 new tests, EN and FR); a11y and visual pass 0 axe violations (T035). Mocked network, so PASS-LOCAL for the scenarios.
- Reviews: code APPROVED, spec compliance APPROVED (43/45 coverage), security APPROVED. Open minors: SC-m10, SC-m11, SC-m12, security L-1 carried items, I-3 carried to 011.
- Smoke: the 3 travel smoke tests pass on dev. The 2 011 smoke tests fail only because dev runs 010 and has no 011 deploy.

## Hand-offs and ENV-BLOCKED
- CD-2 (SQS fan-out), CD-3 (trip alarms) and CD-4 (daily refresh) of 010 stay OFF (`orchestrator-notes.md`). The dev check confirms no trip alarm and no trip schedule, and the fan-out is the in-stream path. CD-1 (stream consumer) is ON. Not counted as defects.
- OQ-1 trip-change email: ENV-BLOCKED (SES off). The email is written on the 004 path and skipped with `NO_SENDER`; only the in-app notification is a scenario here.
- Cross-account isolation on dev (NFR-010, including the 010 registry entries): ENV-BLOCKED, `acceptance/cross-account` ran 2 pass and 122 skipped (no second dev user). Local tests cover it.
- The 011 CD-3 Bedrock benchmark (73 invocations 15:31 to 15:42 UTC) is not 010 traffic (`dev-verification.md`).

## Owner routing and re-run list (after the 011 deploy)
- test-writer: us-052 "Missing data" expectation (failure 2); us-056 calendar assertion to read `trips[]` (failure 6); us-054 fixture check (identification plus rabies, SC-010-003 timing); add a fixture for the two conditional us-053 cases; SC-m12 e2e steps for 6 and 11 pets.
- backend-developer: root-cause the empty `deadlineProposals` on the Ireland trip (`services/api/src/travel/reminders.ts` around 415-425) unless the test fixture explains it (Rex without identification gives `cannot_determine`, which may carry no deadline); confirm `sourceTripId` in the calendar/occurrence view (`reminders/calendar.ts`); SC-m11.
- frontend-developer: SC-m10 (wizard zone hint short name).
- Re-run on dev: `acceptance/travel` (us-052, us-054, us-056) and `records/us-018` in one process (1 sign-up).

(Done 2027-01-02, see the verdict line.) Once those re-runs pass, the 8 pending scenarios become PASS and the verdict becomes PASSED (PASS-LOCAL items stay local by nature: past literal dates, the unpublished state, publication fan-out).
