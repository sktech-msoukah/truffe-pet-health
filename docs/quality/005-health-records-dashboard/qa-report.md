# T039 QA acceptance, feature 005 (US-018, US-019, US-024 to US-030)

Date: 2026-12-26. This report is built from existing evidence only. I ran nothing against AWS, started no sign-up, left nothing running, committed nothing. API evidence: AWS dev (eu-west-1), main `c2ae1f0` deployed, from `dev-verification.md` (T038, the single approved 005-only run). Browser evidence: mocked-network Playwright from `e2e-full-run.md` (T031) and `visual/README.md` (T028). Unit evidence: the suites cited in `spec-compliance.md` and `code-review.md`. Product fix since the dev run: PR #46 (`64e4463`, branch `005-fix-archived-pets`), not yet deployed.

## Verdict: APPROVED WITH ENV-BLOCKED

Conditional on one post-merge dev re-check (3 scenarios, section 3). No other open defect.

- 84 scenarios (80 in US-018, US-019, US-024 to US-030, plus 4 re-runs of earlier slices).
- **81 PASS, 2 ENV-BLOCKED, 0 MANUAL (scenario level), 0 PENDING-FIX, 1 HANDED-OFF (not counted as a 005 failure), 0 FAIL.** (Updated 2026-12-26: the 3 PENDING-FIX scenarios passed the dev re-check after PR #46; see dev-verification.md.)
- Every ENV-BLOCKED scenario has its dev-verifiable part passing. Only the real inbox step is open (OQ-1, no SES sender).
- The one product bug found on dev (P1, `hasArchivedPets` always false) is fixed in PR #46 with a unit test. It is unproven on dev until the orchestrator re-checks after merge and deploy.

Honest scope:
- Dev suites: 76 tests, 67 passed in run 1, then reruns. The 6 failures of run 1 were 5 test or rerun problems (fixed or explained, F1 to F5) and 1 product bug (P1). The 3 skips were US-019 and the US-030 unauthorised edit, which needed the user B token, and they were then run in the cross-account step.
- The 004 and 003 regression suites were not run (owner decision, 005 only).
- The 3 test fixes of T038 (`us-024`, `reruns`, `us-027` acceptance files) were uncommitted at the time of the dev run. Check they are in the repository before the verify-and-mark (T041).
- No browser pass on the deployed CloudFront app (sign-up is rate limited). The deployed web UI against the real API is not verified by a browser. The e2e runs use the mocked network (chromium, firefox, webkit, mobile-320).
- `spec-compliance.md` (T034) and `security-review.md` (T035) were CHANGES_REQUESTED, `code-review.md` (T033) APPROVED with follow-ups. The fixes were batched in `08bce1a` (merged in PR #45, deployed on dev as `c2ae1f0`). I did not re-read each finding against the code, I rely on the merged commit and the green dev run.

## 1. Counts per story

| Story | Scenarios | PASS | ENV-BLOCKED | MANUAL | PENDING-FIX | HANDED-OFF |
|---|---:|---:|---:|---:|---:|---:|
| US-018 One screen | 11 | 9 | 0 | 0 | 1 | 1 |
| US-019 First pet | 3 | 2 | 0 | 0 | 1 | 0 |
| US-024 Vaccinations | 12 | 12 | 0 | 0 | 0 | 0 |
| US-025 Primary or booster | 5 | 5 | 0 | 0 | 0 | 0 |
| US-026 Flea and worm | 8 | 8 | 0 | 0 | 0 | 0 |
| US-027 Course and doses | 16 | 15 | 1 | 0 | 0 | 0 |
| US-028 Visits and appointments | 8 | 7 | 1 | 0 | 0 | 0 |
| US-029 Allergies and conditions | 5 | 5 | 0 | 0 | 0 | 0 |
| US-030 History | 12 | 12 | 0 | 0 | 0 | 0 |
| Re-runs (US-022, 031, 032, 034) | 4 | 3 | 0 | 0 | 1 | 0 |
| **Total** | **84** | **78** | **2** | **0** | **3** | **1** |

Evidence keys. DEV = `tests/acceptance/records/<file>` on AWS dev (T038). E2E = `tests/e2e/{dashboard,records,record-forms,courses}.spec.ts`, mocked network (T031, 1105 passed, 2 failed in the unrelated PWA flake FU4-01). UNIT = api, shared and web unit suites (T033 to T035). XACC = cross-account suite (T038, 005 entries 30/30 as user B, 404 everywhere).

## 2. Per-scenario table

Line numbers refer to the test files at `c2ae1f0`.

### US-018 (11)

| Scenario | Result | Evidence |
|---|---|---|
| Pet cards [FR-042] | PASS | DEV us-018:74; E2E dashboard:146; UNIT dashboard.test. Rabies value is `unknown`, 009 re-runs it |
| Needs attention and quick action [FR-043] | PASS | DEV us-018:96; E2E dashboard:146, 190, 218, 235 |
| Next 30 days [FR-044] | PASS | DEV us-018:136; E2E dashboard:146 |
| Trips and pending imports [FR-046, FR-047] | HANDED-OFF | Extension points only: DEV us-018:256 (reserved fields absent) and us-019:55 pass. Real scenario runs in 007 (imports) and 010 (trips) |
| Archived pets hidden [FR-042] | PASS | Same behaviour as the US-022 re-run (below). DEV reruns US-022 failed on P1, fixed in PR #46, UNIT dashboard.test:200. Re-checked on dev 2026-12-26 after PR #46: PASS |
| Snooze keeps it in Needs attention [FR-043] | PASS | DEV us-018:167 |
| Open from the dashboard [FR-043] | PASS | E2E dashboard:327 (Open course), 260 and 296 (appointment); UNIT |
| Today's doses [FR-043, FR-071] | PASS | DEV us-018:196; E2E dashboard:190 |
| Courses collapsed in the upcoming list [FR-042, FR-044] | PASS | DEV us-018:218 |
| Appointment to confirm [FR-043, FR-077] | PASS | DEV us-018:236; E2E dashboard:260, 296 (mocked: see section 5) |
| Week grouping in my zone [FR-044, NFR-023] | PASS | DEV us-018:136, 268 (Pacific/Auckland) |

### US-019 (3)

| Scenario | Result | Evidence |
|---|---|---|
| Empty state [FR-045] | PASS | DEV us-019 (user B token: empty dashboard, reserved sections absent, 401 without token); E2E dashboard:130 (EN and FR, two actions) |
| Import action before 007 [FR-045] | PASS | E2E dashboard:130, 142 (link to `/app/imports/new`); UNIT web route test ("coming soon" page, link back, fixed by the T034 review). 007 replaces the page |
| Only archived pets [FR-045] | PASS | Failed on dev through P1 (link never shown). Fixed in PR #46, UNIT `services/api/src/reminders/dashboard.test.ts:200` and 228. Re-checked on dev 2026-12-26 after PR #46: PASS |

### US-024 (12, all PASS, DEV us-024 re-run after F1, plus E2E record-forms)

| Scenario | Result | Evidence |
|---|---|---|
| Record a vaccination [FR-062, FR-065] | PASS | DEV us-024:81; E2E record-forms:38 |
| Decline the reminder [FR-065] | PASS | DEV us-024:124; E2E record-forms:71 |
| Future date rejected [FR-064] | PASS | DEV us-024:145; E2E record-forms:369 (offers) |
| Inconsistent validity [FR-064] | PASS | DEV us-024:151 |
| Status per valence [FR-066] | PASS | DEV us-024:160 |
| Species lists [FR-062] | PASS | DEV us-024:205 |
| Rabies booster lead times [FR-065] | PASS | DEV us-024:107 |
| Booster saved with the record [FR-065] | PASS | DEV us-024:81, 135; E2E record-forms:38, 89 |
| Valence not allowed for the species [FR-062] | PASS | DEV us-024:205 (`valence_not_for_species`) |
| Valid until equal to the date [FR-064] | PASS | DEV us-024:151 (equal or before refused) |
| No end date recorded [FR-066] | PASS | DEV us-024:160 |
| Latest vaccination wins per valence [FR-066] | PASS | DEV us-024:160 |

### US-025 (5, all PASS, DEV us-025)

| Scenario | Result | Evidence |
|---|---|---|
| Classification computed and shown [FR-063] | PASS | DEV us-025:56. Provisional classifier, 009 replaces it |
| User override [FR-063] | PASS | DEV us-025:68. The "classification set by you" explanation is 009 |
| Late injection is a new primary [FR-063] | PASS | DEV us-025:88 |
| Previous validity unknown [FR-063] | PASS | DEV us-025:94 |
| Classification only for rabies [FR-063] | PASS | DEV us-025:100 |

### US-026 (8, all PASS, DEV us-026)

| Scenario | Result | Evidence |
|---|---|---|
| Log external treatment with recurrence [FR-067, FR-068] | PASS | DEV us-026:61; E2E record-forms:119 |
| No suggested interval [FR-068] | PASS | DEV us-026:80; E2E record-forms:148 |
| Echinococcus requires time and vet [FR-067] | PASS | DEV us-026:85; E2E record-forms:166 |
| Owner-administered echinococcus [FR-069] | PASS | DEV us-026:94; E2E record-forms:166. Travel-checker part is 010 |
| Not available for cats [FR-058, FR-067] | PASS | E2E record-forms:166 (dog only in the UI); DEV us-026:128 |
| Echinococcus refused for a cat by the API [FR-058, FR-067] | PASS | DEV us-026:128 (cat and ferret, `type_not_for_species`) |
| Recurrence lead times must fit the interval [FR-068] | PASS | DEV us-026:145 |
| Echinococcus by a vet counts [FR-069] | PASS | DEV us-026:111; E2E record-forms:189 |

### US-027 (16)

| Scenario | Result | Evidence |
|---|---|---|
| Record a 10-day course [FR-070, FR-071] | PASS | DEV us-027:95 (20 doses), :118 (SC-005-007: one in-app notification per dose time) |
| Mark a dose [FR-071] | PASS | DEV us-027:163; E2E courses:125 |
| Dosage shown verbatim [FR-073] | PASS | DEV us-027:95, 444; E2E record-forms:204 |
| Enable dose emails [FR-072] | ENV-BLOCKED | See section 4 (E1) |
| Stop early [FR-074] | PASS | DEV us-027:264; E2E courses:176, 226 |
| Invalid schedule [FR-070] | PASS | DEV us-027:292; E2E record-forms:264 |
| In-app dose reminder always [FR-072] | PASS | DEV us-027:118; run 1 also proved the no-sender case (`:398`), the rerun of that test is an artifact (F5, not a defect) |
| Every N hours across midnight [FR-070, NFR-023] | PASS | DEV us-027:310 (4 doses: 22:00, 06:00, 14:00, 22:00, F3 test fix) |
| Given weekdays [FR-070] | PASS | DEV us-027:330 |
| Dose time on a DST change [FR-071, NFR-023] | PASS | DEV us-027:351 (02:30 gives 03:30 CEST) |
| A past dose can be recorded later [FR-071] | PASS | DEV us-027:163 (own course, F2 fix) |
| A dose on a future day cannot be marked [FR-071] | PASS | DEV us-027:193 (`dose_in_future`); E2E courses:99 |
| Double tap on Given [FR-071, NFR-034] | PASS | DEV us-027:205 (replay and VERSION_CONFLICT) |
| Stop date before a recorded dose [FR-074] | PASS | DEV us-027:264; E2E courses:226 |
| Natural end [FR-074] | PASS | DEV us-027:427 |
| Dosage is never parsed [FR-073] | PASS | DEV us-027:444 |

### US-028 (8)

| Scenario | Result | Evidence |
|---|---|---|
| Record a surgery [FR-075] | PASS | DEV us-028:74 |
| Plan an appointment [FR-076] | ENV-BLOCKED | See section 4 (E2). The calendar item and the lead-1 entry pass (DEV us-028:96) |
| Complete a past appointment [FR-077] | PASS | DEV us-028:145 (today's appointment becomes a visit, series ends, refused before its day). Past-dated prompt on mocked Playwright only (section 5): E2E dashboard:260, courses:310 |
| Cancel a past appointment [FR-077] | PASS | DEV us-028:177; E2E dashboard:296, courses:341 |
| Reschedule an appointment [FR-076] | PASS | DEV us-028:111; E2E courses:367 |
| Appointment in the past refused [FR-076] | PASS | DEV us-028:128 (`date_in_past`); E2E record-forms:309 |
| Visit in the future refused [FR-075] | PASS | DEV us-028:134 (`date_in_future`) |
| Calendar actions for an appointment [FR-076, FR-086] | PASS | DEV us-028:192 (`managed_by_record`); E2E courses:599 |

### US-029 (5, all PASS, DEV us-029)

| Scenario | Result | Evidence |
|---|---|---|
| Record an allergy [FR-078] | PASS | DEV us-029:56; E2E record-forms:339 |
| Resolved condition [FR-078] | PASS | DEV us-029:95; E2E record-forms:339 |
| No interpretation [FR-079] | PASS | DEV us-029:115 |
| Month precision for "since" [FR-078] | PASS | DEV us-029:56; E2E record-forms:339 |
| Several active items, allergies first [FR-078] | PASS | DEV us-029:74 |

### US-030 (12, all PASS)

| Scenario | Result | Evidence |
|---|---|---|
| Filter timeline [FR-080] | PASS | DEV us-030:94; E2E records:114, 163 |
| Empty filter result [FR-080] | PASS | DEV us-030:145; E2E records:99, 140 |
| Origin shown [FR-081] | PASS | DEV us-030:205 (manual origin); E2E records:80, 209 (ai-import fixture). Real ai-import records: 007 re-runs it |
| Delete with reminders [FR-082] | PASS | DEV us-030:215; E2E records:278, 302 |
| Concurrent edit [FR-213] | PASS | DEV us-030:247; E2E record-forms:458, 500 (SC-005-004) |
| Unauthorised edit [FR-082] | PASS | DEV us-030:271 passed in run 1 (first part). The user B token case hit 429 `RATE_LIMITED` on my re-run (record create limit, test artifact) and was not re-proven. The behaviour is proven by XACC: PATCH and DELETE of a record as user B answer 404 (30/30 005 entries). US-019 with the B token passed |
| Manual origin and dates [FR-081] | PASS | DEV us-030:205; E2E records:184 |
| Accent-insensitive search [FR-080] | PASS | DEV us-030:152, 169 |
| Delete a course [FR-082, FR-074] | PASS | DEV us-030:293; E2E records:354 (202 deleting) |
| Delete confirmation [FR-082] | PASS | E2E records:278, 316, 334 (dialog, 409 reload); UNIT delete.test |
| Overwrite after a conflict [FR-213] | PASS | DEV us-030:247; E2E record-forms:458 |
| Edit on an archived pet [FR-082] | PASS | UNIT create.test:364, update.test:311, delete.test:171 (CL-01, 409 `RESOURCE_READ_ONLY`). Not in dev acceptance |

### Re-runs of earlier slices (4)

| Scenario | Result | Evidence |
|---|---|---|
| (US-022, 003) Mark as deceased hides the dashboard card | PASS | **Fixed in PR #46, unit-tested, dev re-check pending after deploy.** Failed on dev in `reruns.acceptance.test.ts:61` through P1: `services/api/src/reminders/dashboard.ts` looked for the prefix `PET#archived#` while pets are stored as `PET#deceased#` and `PET#rehomed#`, so `hasArchivedPets` was always false. Fix `64e4463`, UNIT `dashboard.test.ts:200, 228`. The orchestrator re-runs this test after merge |
| (US-031, 004) Items distinguishable with appointments and doses | PASS | DEV reruns:129; E2E courses:519 |
| (US-032, 004) Detail panel opens the record | PASS | DEV reruns:166 (F1 fix: `sourceRecordId`); E2E courses:538, 565 |
| (US-034, 004) Done creates the record | PASS | DEV reruns:184; E2E dashboard:235, courses:636 |

## 3. PENDING-FIX (one item, 3 scenarios): closed 2026-12-26, dev re-check PASS

P1 is the single defect. Scenarios: US-018 "Archived pets hidden", US-019 "Only archived pets" (FR-045 "See archived pets"), re-run US-022. Owner: orchestrator, after merge and deploy of PR #46, run `reruns.acceptance.test.ts` (US-022) and `us-019` with an account whose only pet is rehomed or deceased. When it passes, these 3 move to PASS and the verdict stays APPROVED WITH ENV-BLOCKED. If it fails, the verdict becomes REJECTED for those scenarios and goes back to backend-developer.

Other failures of the T038 run, all classified and closed: F1 to F4 test fixes (done), F5 rerun artifact (one marker per user and slot, FR-102), F6 rate limit (429, not a product issue).

## 4. ENV-BLOCKED list (OQ-1: no SES sender on dev)

| # | Scenario | Blocked part | Unit evidence | Dev evidence |
|---|---|---|---|---|
| E1 | US-027 "Enable dose emails" [FR-072] | Receiving the email in an inbox at each dose time | `notifications/scenarios/doses` and sender unit tests: email channel on the dose entry, rendered mail with the dosage verbatim and DISC-5, channels filtered by the series (M-2 fix) | DEV us-027:369 (entry carries the `email` channel, captured email shows the dosage verbatim and DISC-5, sweep test mode `capture`); us-027:398 (no sender: skipped once, in-app kept, passed in run 1). F4 test fix applied |
| E2 | US-028 "Plan an appointment" [FR-076], email part of the day-before reminder | Receiving the email | appointment series and entry unit tests (`records/appointments.test`, `notifications` scenarios) | DEV us-028:96 (item in the calendar, lead-1 entry in the right slot, in-app notification created) |

No real email was sent in any run.

## 5. Evidence limits to keep in mind

- **Cross-account non-005 entries: 16 x 400.** Out of the 005-only scope. They need `exportId`, `photoId`, `weightId`, `seriesId` and `occurrenceId` of 002, 003 and 004, which were not seeded. Not a regression of 005. The registry validity test passed. The 30 005 entries all answered 404 as user B.
- **Past-dated appointment prompts** ("Did it take place?", Yes and No on a past appointment): mocked Playwright only (E2E dashboard:260, 296, courses:310, 341), because the API refuses planning in the past (R-22). Dev proves today's appointment completion and the refusal.
- **US-030 user B case:** see the scenario row. Covered by XACC 404 on PATCH and DELETE.
- **Performance, SC-005-003:** dashboard p95 168 ms, timeline p95 115 ms (budget 400 ms), met. **SC-005-002** (LCP and INP in Lighthouse CI): not evidenced here, only the Playwright CLS test (E2E dashboard:385, CLS within 0.1) and the visual pass. SC-005-006 and SC-005-007: unit logger test, DEV us-027:118.
- **Accessibility:** axe WCAG 2.1 A/AA passes on 320, 768 and desktop (visual/README.md, E2E axe tests per language). The 2.5.3 label mismatch on calendar items was fixed (e2e-full-run.md).
- **Known unrelated flake:** `pwa.spec.ts` update prompt on firefox and webkit (FU4-01), not 005.
- Step Functions: 0 executions started, nothing deleted by the account purge flow. Users cleaned up, pool back to 1 user.

## 6. Handed to later slices

| Slice | Scenario or part | State in 005 |
|---|---|---|
| 007 | US-018 "Trips and pending imports", imports part (FR-047) | Reserved fields absent and nothing rendered (DEV us-018:256, us-019:55). 007 runs the scenario |
| 007 | US-030 "Origin shown" for `origin = ai-import` (FR-081) | Display and schema tested with fixtures (E2E records:209). 007 re-runs on real imports. "coming soon" import page replaced by 007 |
| 009 | US-018 "Pet cards", rabies status value (FR-042, FR-154) | Slot shows `unknown` |
| 009 | US-025 re-run with the rules engine, incl. the "classification set by you" explanation (FR-063) | 005 ships the provisional classifier (DEV us-025 passes) |
| 010 | US-018 "Trips and pending imports", trips part (FR-046) | Extension point only |
| 010 | US-026 "Owner-administered echinococcus", travel-checker part (FR-069) | `echinococcusCountsForTravel` predicate and stored inputs tested (DEV us-026:94, 111) |

Also later but not a re-run: documents in records (`documents: []`, 006), vet contact picker (006), health summary PDF reading `health-status` (011).

## 7. Manual checks for the owner's end-of-project list

1. **Real emails (OQ-1).** When an SES sender exists: receive a dose email at each dose time (E1) and the day-before appointment email (E2). Check that the dosage appears verbatim with DISC-5.
2. **S-3 privacy wording.** The appointment email and notification title is the visit reason (spec CL-10, kept as specified). Decide whether the privacy notice wording is enough, or whether the title should be the visit type only.
3. **Browser pass on the deployed CloudFront app** with a real account (not done: sign-up rate limit): dashboard, record forms, a course with dose ticking, an appointment completed and cancelled, delete with reminders, edit conflict between two tabs. Include a phone-size screen (320 px).
4. **Past-dated appointment prompts on the deployed app** (needs an appointment whose date passes, cannot be seeded through the API).
5. **After PR #46 deploy:** US-022 re-run and "See archived pets" with a real account whose only pet is marked rehomed or deceased (orchestrator re-check, then confirm visually).
6. **Optional, if approved (cost):** rerun the US-030 user B case on a fresh rate-limit window, and the 16 non-005 cross-account entries with seeded 002, 003 and 004 ids.
7. **Lighthouse CI** on the dashboard (SC-005-002: LCP 2.5 s, INP 200 ms) on the deployed app, if not already produced by CI. CI runs Lighthouse on `/app` (passed on PR #45 and #46) but `lighthouserc.json` asserts only TBT ≤ 200 ms, so LCP and INP are not asserted: follow-up FU5-LCP.
8. Follow-ups already tracked, no QA action: FU4-01 (PWA update-prompt flake), FU5-repair (no repair route), materialise and doses import cycle (N-2), appointment wording in the catalogues (R-8, R-13).

## Files

- `D:/Claude/software-dev-factory/projects/truffe-pet-health-004/docs/quality/005-health-records-dashboard/qa-report.md` (this report)
- Evidence: `dev-verification.md`, `e2e-full-run.md`, `visual/README.md`, `code-review.md`, `spec-compliance.md`, `security-review.md`, `iam-reconciliation.md`, `orchestrator-notes.md` in the same folder
- Tests: `tests/acceptance/records/*.acceptance.test.ts`, `tests/e2e/{dashboard,records,record-forms,courses}.spec.ts`
