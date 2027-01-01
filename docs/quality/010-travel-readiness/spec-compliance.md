# 010 travel readiness, trip re-evaluation and travel deadline reminders: spec compliance review (T040), iteration 1

Reviewer: spec-compliance-reviewer · Date: 2026-12-31 · Branch `010-travel-readiness`, commit `6c9d41b` (base `68d5656`).
Inputs: `specs/010-travel-readiness/{spec.md, plan.md, data-model.md v1.1 (T002 amendments), contracts/openapi.yaml, tasks.md, checklists/requirements.md}`, the `aws-stack-standards` skill, `docs/quality/010-travel-readiness/{iam-precheck.md, iam-reconciliation.md, visual-a11y.md, code-review.md, security-review.md}`, the 30 travel reference cases in `packages/rules-engine/fixtures/reference-cases/`, the ADR-0003 and ADR-0007 amendments, and the global data model v1.13.

Scope note: the review covers the committed state `6c9d41b`. While it ran, the T039 fix loop changed 28 application files in the working tree, uncommitted: the engine `checklist.ts` / `evaluate.ts` (CR-03, CR-10), `write.ts`, `fanout.ts`, `notify.ts`, `purge-unit.ts`, `reevaluator.ts`, `sender.ts` and `shared/api/travel.ts` (L-1), plus 2 new reference cases. This review changed no application code and committed nothing. Those working-tree changes are not reviewed here. They are re-checked in iteration 2.

Owner decisions taken as given (checked for consistency, not re-opened): CD-1 stream consumer ON (owner, 2026-12-31); CD-2 SQS fan-out, CD-3 alarms and CD-4 daily refresh OFF; SES OFF (OQ-1: trip-change email ENV-BLOCKED, written to the 004 path and skipped `NO_SENDER`); no Bedrock; Lighthouse budget 4 s on `/rules` only, 2.5 s on the new trip pages; OQ-1 to OQ-17 defaults; data-model T002 amendments F-01 to F-18.

Pending by plan, not counted as defects: **T044** dev verification (acceptance suites, SC-010-002 timings, SC-010-003 latency, SC-010-006 deployed resources, shard count, bundle sizes, 005 us-018 re-run), **T037** (the 4 travel Playwright specs are written but untracked, and the full 4-project run is not recorded: `e2e-full-run.md` does not exist yet), T045 QA, T046 matrix rows in `docs/quality/traceability-matrix.md`, T047 as-built, T048 checklist marking. T039 (code review) and T041 (security review) have reports, and their fixes are in flight.

## Verdict

**CHANGES_REQUESTED.** 0 blockers, 2 majors, 9 minors (on `6c9d41b`).

- **SC-M1** (FR-161, CL-13, US-053): an expired or invalid rabies vaccination on the entry date (`fail`) gets no `vaccinate_by` deadline, no `vaccinateBy` parameter and no reminder proposal. FR-161 requires an action and its deadline for every item that is not passed. This is the same defect as code review **CR-03**, and the working tree has an uncommitted fix (`needsVaccinateBy`, `trv-rabies-expired-vaccinate-by-2026-12-25.json`). It is closed only once that fix is committed and green.
- **SC-M2** (FR-160 "More than 5 pets", FR-158 / CL-02 "At most 10 pets"): the trip wizard caps pet selection at `coverage.maxAnimals` (RULE-NB-1 = 5) and silently drops the 6th tick. The user cannot build a 6-pet trip in the UI, so the NB-1 warning (US-052) cannot be reached there. An 11th pet is not refused with "at most 10 pets per trip": the tick is just ignored.

Apart from these two items, the slice matches the spec closely. Every one of the 30 travel reference cases goes through the real 010 service path (`UNEXPRESSIBLE` is empty), and the checklist overall equals the engine overall in each case. The 009 interpretations are confirmed and the OQ-3 change is recorded in the ADR-0007 amendment. The publication fan-out (H-1) is proved over 250 trips with a forced continuation. Every new entity is in the export and purge registries and in the cross-account suite (H-6). The cost rules hold: one stream mapping and one queue without a consumer, and no alarm, schedule, metric, concurrency setting, SES or Bedrock.

## Checks

The machine was saturated while this review ran: two Playwright suites (T037 and another agent) were running alongside the T039 fix loop. Several runs were killed (exit 143) or timed out, so the table separates "pass" from "not confirmed".

| Check | Source | Result |
|---|---|---|
| typecheck | reviewer: `npm run typecheck` (web, api, av-scanner, rules-engine passed; `shared` was killed with exit 143, then passed when re-run alone); `tests` and `infra` `tsc --noEmit` timed out at 400 s | **pass** for 5 workspaces; **not confirmed** for `tests` and `infra` |
| lint | reviewer: the workspace lint was killed by the 600 s timeout during `apps/web`; a scoped `eslint` on the 010 paths also timed out (900 s, exit 124) | **not confirmed** (orchestrator run needed) |
| tests: rules-engine | reviewer: `packages/rules-engine` `npx vitest run` | **pass**: 16 files, 191 tests (79 cases, 30 travel; 009 runner counts 48 / 2 / 3 unchanged) |
| tests: API (010 scope) | reviewer: `services/api` `src/travel`, `src/scenarios/travel.depth.test.ts`, `reminders/{dashboard,calendar}`, `src/notifications`, `pets/pet-purge-worker`, `account/{registry,export-worker,purge-worker}`, `src/records`, `src/rules`, `scenarios/rules.depth` (`--testTimeout=90000`; the working tree included the in-flight T039 edits) | **pass**: 88 files, 1,617 tests. A first run with the default timeout had load timeouts only; the depth suite alone passes 28/28 |
| tests: contract | reviewer: `tests` `openapi-010`, `cross-account-registry`, `openapi-004`, `openapi-005` | 274/275. **1 failure caused by the uncommitted T039 edit**: `openapi-010.test.ts:801` expects `invalid_characters` for `'a\u0007b'`, but the working-tree `TripNameSchema` now strips control characters (security L-1). The fix loop must update the test with the schema. Not a defect of `6c9d41b` |
| tests: guards | reviewer: `guards/no-ses-bedrock-in-travel.test.ts` | **pass** (3) |
| tests: infra | reviewer: `infra` `test/travel.test.ts`, `invariants.test.ts`, `check-bundles.test.ts` | **pass**: 3 files, 138 tests (CD-1 mapping with 4 filters, async config, failure queue, exact grants, no alarm/schedule, flag OFF gives no mapping) |
| tests: web (010 scope) | reviewer: `apps/web` `src/travel`, `TripsCard`, `src/calendar`, `NotificationCentrePage` | **not confirmed**: 60/61, with 13 forks workers that failed to start (`Timeout waiting for worker to respond`) and 1 timeout (`TripsListPage.test.tsx:55`, 20 s). Earlier `App.test.tsx` and `DashboardPage.test.tsx` failures differed between runs, which points to load timeouts. The orchestrator must run the full suite once |
| i18n | reviewer: `npm run i18n:check -w packages/shared` | **pass** (FR and EN complete, including the lazy `travel` and `rules-travel` files) |
| synth | reviewer: `npx cdk synth -c env=dev -q` | **not confirmed**: timed out at 900 s (exit 124) while bundling, with no error before the timeout; the infra assertions above synthesise the stacks in-process and pass |
| Playwright full suite, 4 projects | `e2e-full-run.md` | **pending T037** (file absent) |
| Visual and a11y pass | `visual-a11y.md` (T035) | **pass** at 320, 768, 1,024 and 1,280 px (chromium), with 320 px in FR and EN; Firefox and WebKit are left to T037 |

## Reference cases through the service path (H-3, SC-010-001)

There are 30 `kind: travel` cases: the 20 from 009, the 10 from the plan's "Reference cases added", and `ech-ireland-window-15-to-19-dec`. They run in `services/api/src/travel/reference-cases.service.test.ts` through `loadOwnedPets / loadFactsFor → evaluateTrip → buildChecklist → toCheckResultView`. `UNEXPRESSIBLE` is empty. Per case, the test asserts the overall (in the stored core and in the view), the per-rule statuses, params and deadlines, the ordered checklist, the rules version and selection, the stale flags, worst-item-wins and the hash stability.

| Gherkin value (spec) | Reference case(s) | Match |
|---|---|---|
| US-052 "Ready for Spain" (legacy passport 2019-05-10, today 2026-11-28, entry 2026-12-20 10:00, return 2027-01-05) | `us052-spain-ready-legacy-passport`, `trv-spain-ready-no-ech` | yes |
| "Ireland needs echinococcus", window 15/12/2026 10:00 to 19/12/2026 10:00 | `ech-ireland-window-15-to-19-dec` | yes |
| "Treatment outside the window", 22 h | `ech-22h-before-fail` | yes |
| "Owner-administered not counted" (FR-069) | `ech-owner-administered-action` | yes |
| "Exempt Finland to Norway" | `ech-direct-fi-to-no-exempt` | yes |
| "Cat to Ireland" | `ech-cat-not-applicable` | yes |
| "Rabies expires during the stay" 2027-02-20 / 2027-03-10 | `us052-rabies-expires-during-stay-2027-02-20`, `trv-rabies-expires-during-stay` | yes (OQ-4: pass with a warning) |
| "More than 5 pets" | `nb-6-animals-checklist-count-item`, `nb-6-animals-warning`, `nb-5-animals-ok` | yes in the engine and the API (the UI cannot reach it, **SC-M2**) |
| "Young animal" 10 weeks | `yng-10-weeks-cannot-determine` | yes |
| "Missing data" (OQ-3) | `us052-missing-rabies-cannot-determine` | yes |
| "Not covered" US | `trv-not-covered-us` | yes |
| "DST" 2027-03-29 08:00 Dublin | `ech-dst-dublin-2027-03-29-0800`, `ech-dst-dublin-2027-03-29` | yes |
| "Rules version for the entry date" 2027-07-10 / 2027-01-10 (H-2) | `ver-trip-2027-07-10-uses-2027.1`, `ver-trip-2027-01-10-uses-2026.1` | yes |
| "Stale rule" RULE-ECH-1 at 13 months (H-4) | `stale-ech-1-13-months-travel` | yes |
| US-053 "vaccinate by 25/12/2026" for entry 2027-01-15 | `us053-vaccinate-by-2026-12-25` | yes (unknown rabies only; expired/invalid: **SC-M1**) |
| US-053 "Legacy passport after 2028" | `us053-passport-before-2028-01-01`, `psp-legacy-2028-02-01-fail` | yes |
| US-053 "National note" category 1 | `nat-fr-category-1-note` | yes |
| NFR-028 boundaries 24 h / 120 h / 121 h | `ech-24h-exact-pass`, `ech-120h-exact-pass`, `ech-121h-fail` | yes |
| OQ-6 window passed with no treatment | `ech-no-treatment-after-window-action-needed` | yes |

The interpretations are confirmed as CL-04 (a) to (e) states: worst item wins, NB-1 `action_needed`, ECH-1 with no treatment stays `action_needed`, TRV-2 checks passport presence only, and an owner-administered treatment is `action_needed`. The OQ-3 change (TRV-2 unknown → `cannot_determine`) is in the ADR-0007 amendment (2026-12-31). `ENGINE_VERSION` is 1.1.0 and `ENGINE_MAJOR` stays 1.

## Traceability matrix (requirement → code → passing test)

Status vocabulary: `IMPLEMENTED+TESTED` · `IMPLEMENTED-UNTESTED` · `PARTIAL` · `MISSING` · `DEVIATES`. A "Pending" entry names evidence that the plan schedules later (T037, T044, T046). Pending evidence is not counted as missing.

### Functional requirements

| Req | Description | Code location | Test(s) | Pending | Status |
|---|---|---|---|---|---|
| FR-046 | Dashboard upcoming trips with readiness (CL-23) | `services/api/src/reminders/dashboard.ts:338-362` (≤ 3 + `tripsTotal`, `DashboardTripsFailed`); `apps/web/src/dashboard/components/TripsCard.tsx` | `dashboard.test.ts`, `TripsCard.test.tsx` ("[US-018] … status in words", "absent trips … Plan a trip"), acceptance `us-018-trips.acceptance.test.ts` (written) | T044 | IMPLEMENTED+TESTED (minor **SC-m7**: country code shown) |
| FR-158 | Plan input: name, 1-10 pets, origin default home, destination, entry date/time (time when ECH-1 applies), optional return (CL-01, CL-02, CL-06) | `packages/shared/src/api/travel.ts` (`TravelPlanInputSchema`, refines), `services/api/src/travel/{dates,evaluate}.ts:250-262` (`entry_time_required`, `nonexistent_local_time`), `routes/create.ts` (`LIMIT_REACHED`, `idempotency_key_reused`); web `TripWizard.tsx` | `create.test.ts`, `update.test.ts`, `evaluate.test.ts`, `facts.test.ts` (two TZ), `openapi-010` bounds, `TripWizard.test.tsx`, acceptance US-052 (time required, 11 pets → 400) | T044, T037 | **PARTIAL**: the API matches; the wizard caps at 5 and ignores the 11th tick without a message (**SC-M2**) |
| FR-159 | Covered destinations from the version; others "not covered" + EU link, no result (CL-03, D14) | `routes/coverage.ts`, `evaluate.ts` (`inScope`), web `NotCovered.tsx`, wizard "Other destinations" | `coverage.test.ts`, `trv-not-covered-us`, `QuickCheckPage.test.tsx`, acceptance US-052 coverage / not covered | T044 | IMPLEMENTED+TESTED |
| FR-160 | Per-pet checklist with item statuses (CL-04, CL-05) | `packages/rules-engine/src/travel/{checklist,evaluate}.ts`; `services/api/src/travel/{evaluate,view}.ts`; web `TripChecklist.tsx`, `ChecklistItem.tsx` | `checklist.test.ts` (7), the 30 cases through the service, `ChecklistItem.test.tsx`, `TripChecklist.test.tsx`, acceptance US-052 (equality with a local engine run) | T044, T037 | **PARTIAL**: the 6-pet scenario cannot be reached in the UI (**SC-M2**); minor CL-05 deviation for a missing identification (**SC-m6**) |
| FR-161 | Action and deadline in plain language, vet-worded (CL-13) | engine deadlines `window_start/end`, `vaccinate_by`, `passport_before`; i18n `travel:item.*`; web `DeadlineText.tsx` | `us053-*` cases, `checklist.test.ts`, `travel-wording.test.ts`, `ChecklistItem.test.tsx`, acceptance US-053 | T044 | **PARTIAL**: no `vaccinate_by` on expired/invalid rabies (**SC-M1** = CR-03, fix in flight) |
| FR-162 | Legal basis, version, last verified, link per item; stale warning (CL-10) | `view.ts` (rule block per item), web `ChecklistItem.tsx` (`StaleWarning`), `TripChecklist.tsx` (`Disc4`) | `view.test.ts`, service cases "stale flags follow the case", `stale-ech-1-13-months-travel`, `ChecklistItem.test.tsx`, acceptance US-053 "Legal basis and freshness" | T044 | IMPLEMENTED+TESTED |
| FR-163 | Four overall words + DISC-4, no certainty wording (CL-05, CL-24) | `buildChecklist` overall; `useTravelWords.ts`; `Disc4` | service "worst item wins", `travel-wording.test.ts` (FR + EN forbidden words), `TripChecklist.test.tsx`, acceptance US-053 "Wording" | T044 | IMPLEMENTED+TESTED |
| FR-164 | Save, list upcoming/past, re-evaluate on view, data change and rules change, notify on overall change (CL-12, CL-15 to CL-19) | `routes/{create,list,get,update,delete,results}.ts`, `write.ts`, `hash.ts`, `reevaluator.ts`, `fanout.ts`, `notify.ts`; infra CD-1 mapping | route tests, `write.test.ts`, `reevaluator.test.ts`, `fanout.test.ts`, `notify.test.ts`, depth (28: one notification per change, races, crashes, email preference, past trips, 250-trip fan-out), acceptance US-054 | T044 (SC-010-003); email **ENV-BLOCKED: OQ-1** | IMPLEMENTED+TESTED (code-review CR-01 high and CR-02 medium touch this path; fixes in flight, re-checked in iteration 2) |
| FR-165 | Quick check stores nothing | `routes/quick-check.ts` | `quick-check.test.ts` (table unchanged), `QuickCheckPage.test.tsx`, acceptance "Quick check" | T044 | IMPLEMENTED+TESTED |
| FR-166 | National notes "information, not evaluated", destination only, per pet when an attribute matches (CL-14) | engine `nationalNotesFor`, `evaluate.ts` (`PET_ATTRIBUTE_NOTES`), web `NationalNotes.tsx` | `nat-fr-category-1-note`, `view.test.ts`, acceptance US-053 "destination only" | T044 | IMPLEMENTED+TESTED |
| FR-167 | Destination zone, real elapsed hours across DST, gap refused, overlap earlier, treatment `timeZone` (CL-06, CL-07, OQ-2, F-18) | `travel/evaluate.ts` (`entryPointOf`, `pinnedLocal`), `facts.ts` (record `zone`), 005 `records/fields.ts`, web `AntiparasiticFields.tsx` | `ech-dst-*`, `facts.test.ts` (nonexistent/ambiguous under `TZ=America/New_York` and `UTC`), `instant.test.ts` (two TZ), `evaluate.test.ts:85`, records tests, acceptance US-052 (gap → 400, DST) | T044 | IMPLEMENTED+TESTED (minor **SC-m8**: zone label wording) |
| FR-171 | Deadline reminders, one or all, only after confirmation, no duplicates, outdated refused (CL-21) | `reminders.ts` (`deriveProposals`, `withCreatedFlags`, `createDeadlineReminders`), `routes/deadline-reminders.ts`, web `CreateRemindersDialog.tsx` | `reminders.test.ts`, `deadline-reminders.test.ts`, `CreateRemindersDialog.test.tsx`, acceptance US-056 (one, then all, no duplicate; nothing without confirmation) | T044, T037 | **DEVIATES** (minor): proposals are derived from passed items as well (**SC-m1**); outdated deadline reminders are not listed (**SC-m2**) |
| FR-172 | Trip in the calendar; default reminders 30/7 days, future leads only; moved with the trip; user may change or remove (CL-20, CL-22) | `reminders.ts` (`DEFAULT_TRIP_LEADS`, `futureLeads`, move/cancel), `notifications/sender.ts` (readiness), `reminders/calendar.ts` (trips layer); web `calendar/components/TripItem.tsx`, `TripRemindersSection.tsx` | `reminders.test.ts`, depth "[US-056] [FR-172] [CL-20]" (5), `sender.test.ts`, `calendar.test.ts`, `CalendarPage.test.tsx`, `NotificationCentrePage.test.tsx` (readiness line), acceptance US-056 | T044, T037 | IMPLEMENTED+TESTED (minor **SC-m3**: calendar detail panel / grouping) |

### User stories

| Req | Product scenarios + refinements | Offline evidence (passing) | Pending | Status |
|---|---|---|---|---|
| US-052 | 14 + 8 | the 30 cases through the service, `checklist.test.ts`, route and evaluate tests, `TripWizard`/`QuickCheckPage`/`ChecklistItem` tests, acceptance `us-052` (13 tests written) | T044, T037, T045 | **PARTIAL**: "More than 5 pets" and "At most 10 pets" in the UI (**SC-M2**); dev suite gaps (**SC-m4**) |
| US-053 | 5 + 5 | `us053-*` and `nat-*` cases, `travel-wording.test.ts`, `ChecklistItem.test.tsx`, acceptance `us-053` (7) | T044, T037, T045 | **PARTIAL**: expired/invalid rabies deadline (**SC-M1**) |
| US-054 | 3 + 9 | depth (pet change, publication, past trips, races), route tests, `notify.test.ts`, acceptance `us-054` (8; "rules change" is depth-only by the spec dev note) | T044 (SC-010-003), T045 | IMPLEMENTED+TESTED offline |
| US-056 | 2 + 7 | depth default-reminder suite, `reminders.test.ts`, `deadline-reminders.test.ts`, `sender.test.ts`, `CreateRemindersDialog.test.tsx`, `CalendarPage.test.tsx`, acceptance `us-056` (7) | T044, T037, T045 | IMPLEMENTED+TESTED offline (minors SC-m1 to SC-m3) |

### Hand-offs from 009

| Req | Evidence (passing) | Pending | Status |
|---|---|---|---|
| H-1 trip half of FR-204 (US-068 "Re-evaluation") | `reevaluator.ts` ("published grew" only), `fanout.ts` (37 `TRIPMONTH#` buckets, F-01; chunk 100 / 240 s; catalogue wait); depth "250 trips in 3 months … chunks of 100", "duplicate chain writes nothing", "FORCED continuation", "draft save or verification starts no fan-out", "two-versions catalogue (real engine)" | T046 matrix row; CR-02 fix (month anchor) re-checked in iteration 2 | IMPLEMENTED+TESTED |
| H-2 version by entry date + recorded with the result | `ver-trip-*` cases, service "the rules version and the selection are recorded", `write.test.ts`, acceptance US-054 "Save the trip … stored with its rules version" | T044 | IMPLEMENTED+TESTED |
| H-3 20 travel cases of 009 through the 010 service, interpretations confirmed | table above (30 cases, `UNEXPRESSIBLE` empty); ADR-0007 amendment (OQ-3) | none | IMPLEMENTED+TESTED |
| H-4 stale warning on a travel result | `stale-ech-1-13-months-travel`; service "[FR-162] [H-4] … marks the result stale without changing it"; `ChecklistItem.tsx` `StaleWarning` | none | IMPLEMENTED+TESTED |
| H-5 CR-10 instants with offset | `shared/time/instant.ts` (single pattern, used by `parseInstant`), `TravelResultsQuerySchema.before = OffsetInstantSchema`, `instant.test.ts` (two TZ); code-review "CR-10 instants with offset: PASS" | none | IMPLEMENTED+TESTED |
| H-6 export / purge registries and cross-account | `export-worker.test.ts`, `registry.test.ts` (3 × CL-26), `purge-worker.test.ts`, `purge-unit.test.ts`, depth "pet purge with a shared trip"; `tests/acceptance/cross-account/registry.ts` (7 foreign-id entries + 2 self-only routes = the 9 operations), `cross-account-registry.test.ts` | T044 live cross-account | IMPLEMENTED+TESTED |
| H-7 `rules:check.*` travel keys, lazy namespace | `packages/shared/src/i18n/{fr,en}/rules-travel.json`, `apps/web/src/travel/i18n.ts` (`addResourceBundle`), `i18n:check` pass, `travel/i18n.test.tsx` | none | IMPLEMENTED+TESTED |

### Re-run scenarios

| Req | Evidence (passing) | Pending | Status |
|---|---|---|---|
| 005 US-018 "Trips and pending imports" (FR-046 half) | `dashboard.test.ts`, `TripsCard.test.tsx`, acceptance `us-018-trips` (written) | T044 | IMPLEMENTED+TESTED |
| 009 US-068 "Re-evaluation" (trip half) | depth "[US-068] [FR-204] [FR-164] [H-1] trip half … two-versions catalogue (real engine)" (no dev publication, CL-28) | none | IMPLEMENTED+TESTED |
| 009 US-055 "Version by date" (trip) and "Stale rules warning" (travel) | `ver-trip-*`, `stale-ech-1-13-months-travel` through the service, acceptance US-052 "[CL-04] rules version … of the entry date" | T044 | IMPLEMENTED+TESTED |
| 005 US-026 "Owner-administered echinococcus" (travel half) | `ech-owner-administered-action` through the service, i18n `echinococcus.owner_administered` | T044 (dev scenario absent, **SC-m4**) | IMPLEMENTED+TESTED offline |
| 004 US-032 "Detail panel" (trip item and trip reminders) | `DetailPanel.tsx:285` (a `trip` / `trip_deadline` series links to its trip), `CalendarItem.test.tsx` ("labels a trip reminder and a deadline reminder"), `CalendarPage.test.tsx` (trip with readiness and checklist link) | T037 | **DEVIATES** (minor): the trip is a list item with a link, not a span item with a detail panel grouping its reminders (**SC-m3**) |

### Non-functional requirements

| Req | Evidence | Status |
|---|---|---|
| NFR-001 | route timings | pending T044 (not counted) |
| NFR-004 | depth "a 10-pet trip view answers in under 1 s in-process"; CL-30 read plan (1 `BatchGetItem` + ≤ 3 queries per pet) | IMPLEMENTED+TESTED offline (SC-010-002 pending T044) |
| NFR-010 | route tests (foreign trip / pet → 404), `loadOwnedPets` all-or-404, cross-account registry (9 ops), acceptance "[NFR-010] [CL-27]", security review (ownership in the worker from the link and the trip) | IMPLEMENTED+TESTED (live run T044) |
| NFR-011 | `rate-limits.ts` (`travel-check-sub`, `travel-write-sub`, 60/h); 429 tests on quick check, create, update, delete | IMPLEMENTED+TESTED (deadline-reminders 429 untested, **SC-m5**) |
| NFR-013 | `infra/test/travel.test.ts` (exact actions, LeadingKeys, GSI2 query only, self-invoke on its own ARN, SQS on the failure queue only, no S3/KMS/Cognito/Bedrock/SES/Scan), `iam-reconciliation.md` PASS (no JSON change; F-4 LSI1 dropped in `6c9d41b`), `security-review.md` | IMPLEMENTED+TESTED |
| NFR-014 | log payloads carry ids, codes and counts only (`create.ts:172`, `notify.ts:305`, `fanout.ts:271`); `evaluate.test.ts:311` | IMPLEMENTED+TESTED (route and worker log assertions thin, **SC-m5**) |
| NFR-019 | export of `TravelPlan` and `CheckResult`; `trips` purge unit; account purge | IMPLEMENTED+TESTED |
| NFR-020 | last 10 results (F-10), 13-month notification TTL, 30-day log groups (`travel.test.ts:132`) | IMPLEMENTED+TESTED |
| NFR-021 | notification params are codes only (`notify.test.ts`, `NotificationCentrePage.test.tsx`), no third-party tool | IMPLEMENTED+TESTED |
| NFR-022 | T035 (`travel-visual.a11y.spec.ts`: axe 0, 44 px, focus, reduced motion, CLS ≤ 0.1 at 320 to 1,280 px, FR and EN at 320 px); component axe tests | IMPLEMENTED+TESTED offline (keyboard e2e and other browsers pending T037) |
| NFR-023 | `i18n:check` pass, French U+00A0, DST and leap cases, two-TZ tests | IMPLEMENTED+TESTED |
| NFR-024 | T035 at 320 to 1,280 px on chromium and mobile-320 | pending T037 (4 projects; not counted) |
| NFR-028 | 30 travel cases, every listed boundary, `no-literals.test.ts` (no hard-coded 24, 120, 2028-01-01, FI/IE/MT) | IMPLEMENTED+TESTED |
| NFR-031 | `travel.test.ts` "[NFR-031] the Travel construct creates only functions, logs, IAM, routes, the queue, the mapping and the async config", "one Logs Insights widget … no travel alarm", flag OFF gives no mapping | IMPLEMENTED+TESTED offline (deployed check T044) |
| NFR-032 | this table; matrix rows are T046 | pending T046 (not counted) |
| NFR-034 | `If-Match` 409 `VERSION_CONFLICT` with `details.current`, `Idempotency-Key` replays, hash-based idempotency, deterministic notification and series ids; depth races and crashes | IMPLEMENTED+TESTED |

### Owner gates and success criteria

| Item | Evidence | Status |
|---|---|---|
| CHK-OWN-01 CD list in the PR body | T043 | pending |
| CHK-OWN-02 no reserved/provisioned concurrency, parallelization 1, sequential fan-out | `travel.test.ts` "CD-1 mapping: settings…", "no concurrency" | met |
| CHK-OWN-03 ≤ 2 sign-ups (target 0), no dev publication | acceptance helpers reuse the main user and Rex, `-dev-` guard, no publication call | met in code; run in T044 |
| CHK-OWN-04 IAM JSON only if T032 says so | `iam-reconciliation.md`: no JSON change, `apply-iam.sh` not needed | met |
| CHK-OWN-05 no SES or Bedrock client | `no-ses-bedrock-in-travel.test.ts`, `no-literals.test.ts:33` | met |
| SC-010-001 | 30/30 cases through the service | met |
| SC-010-002, SC-010-003 (latency) | — | pending T044 |
| SC-010-004 | depth 250 trips, forced continuation | met |
| SC-010-005 | route tests, cross-account registry | met offline |
| SC-010-006 | synth assertion (`travel.test.ts:389`), guard | offline part met; deployed part pending T044 |
| SC-010-007 | i18n complete, forbidden-wording scan, T035 axe 0 | partly met; keyboard e2e pending T037 |
| SC-010-008 | `e2e-full-run.md` | pending T037 |
| SC-010-009 | `lighthouserc.json` `/app/trips` and `/app/trips/new` on the default 2,500 ms matrix entry, `/rules` alone at 4,000 ms; lazy `travel` namespace | configured; CI Lighthouse and bundle delta pending (T043, T047) |

## Contract, data model, tasks and standards

- **Contract**: the 6 paths and 9 operations of `contracts/openapi.yaml` match `services/api/src/travel/handler.ts` and the CDK route table, where all 9 routes are on the JWT authorizer (`travel.test.ts:142`). The shared Zod schemas mirror the contract (`openapi-010.test.ts`, green on `6c9d41b`; see the Checks note about the in-flight L-1 edit). The web client parses every response with the shared schemas (`apps/web/src/travel/api.ts`).
- **Data model**: the keys are `TRIP#<tripId>`, LSI1 `TRIP#<lastDay>#<tripId>`, GSI2 `TRIPMONTH#`, `RES#<evaluatedAt>` and `TRIPREF#<lastDay>#<tripId>`, as in v1.1. The T002 amendments are applied: F-01 (37 buckets), F-02 (`NE#TRIPCHG#<tripId>#<notificationId>`), F-04 (missing-path condition), F-05 (`PROFILE` ConditionCheck), F-06 (`requestHash`), F-07 (`META` ConditionCheck), F-10, F-11, F-13 (cursor `BETWEEN`), F-16 (`pet_unavailable`) and F-18 (`timeZone` stored as `zone`). There is no `ScanCommand` in `travel/`, the dashboard, the calendar, the sender or the purge worker. The global data model is at v1.13.
- **Tasks**: T001 to T036 and T038 are `[X]` and their artifacts exist. T037 is open: the specs are written but untracked, and no full run is recorded. T039 and T041 have reports, with fixes in flight. T040 is this review. T042 to T048 come later. No task was skipped silently.
- **Standards**: the JWT authorizer is on every travel route, and the handlers check ownership. Staff have no travel route. There are no secrets in the code. CI/CD is unchanged and OIDC only: `.github/` has no diff, and the only `iam/` change is a one-line README entry. The `check-bundles` markers are added for `api-travel`, `trip-reevaluator` and `pet-purge-worker`. There is no stack deviation, and the ADR-0003 and ADR-0007 amendments are written.
- **Cost constraints**: there is one stream event source mapping (CD-1, ON by the owner) and one SQS queue without a consumer, plus one async invoke config. There is no alarm (CD-3 OFF), schedule (CD-4 OFF), metric filter, custom metric, SQS event source mapping (CD-2 OFF), or reserved or provisioned concurrency. The only addition to the existing dashboard is a Logs Insights widget. There is no SES and no Bedrock.

## Findings

Format: `[SEV] [REQ] what is wrong → expected → file:line → owner`.

### Major

- **SC-M1** `[SEV: major] [FR-161] [US-053] [CL-13] [FR-171]` On `6c9d41b`, `generalConditionsItem` (`packages/rules-engine/src/travel/evaluate.ts:110-113`) and `buildChecklist` (`checklist.ts:65-71`) attach `vaccinate_by` only when the rabies status is `unknown`. An expired or invalid vaccination on the entry date (`rabies_entry` `fail`) has no deadline: the sentence `travel:item.rabies_entry.rabies_expired` ("a new vaccination is needed") gives no date, and `deriveProposals` (`services/api/src/travel/reminders.ts:405`) offers no "vet appointment for rabies vaccination by …" reminder. This is the most common real-world failure, for example any of Rex's trips after 28/02/2027. → Attach `vaccinate_by` (entry date − RULE-RAB-3 `waitingDays`) to `rabies_entry` items with status `expired` or `invalid` for an animal that is not young. Add the date to the `rabies_expired` / `rabies_invalid` sentences in FR and EN, and add reference cases for both statuses through the service path. This is the same item as **CR-03**: the uncommitted working-tree fix (`needsVaccinateBy`, `trv-rabies-expired-vaccinate-by-2026-12-25.json`) closes it once it is committed and green, and an `invalid` case is also needed. → owner: **backend-developer** (engine, i18n sentence), with **test-writer** for the cases.
- **SC-M2** `[SEV: major] [FR-160 "More than 5 pets"] [FR-158] [CL-02 "At most 10 pets per trip"] [US-052]` `TripWizard.tsx:394` sets `maxPets = cov?.maxAnimals ?? 10`, and the pet checkbox handler (`:432-436`) keeps `[...cur, p.petId].slice(0, maxPets)`. `coverage.maxAnimals` is the RULE-NB-1 limit (5, CL-03), so the 6th tick is dropped silently. A user with 6 pets cannot build the trip that FR-160 must warn about, and the hint reads "Choose between 1 and 5 pets". The 11th pet is never refused with "at most 10 pets per trip" either: the tick is ignored. The API is right (`petsPerTrip` 10, `too_big`), but the UI contradicts both scenarios. → Cap the selection at `TRAVEL_LIMITS.petsPerTrip` (10), never at `maxAnimals`. Show the field error "at most 10 pets per trip" when an 11th is ticked (or disable the remaining boxes with that text). Let the check run with 6 pets so the `count` item appears. Add `TripWizard.test.tsx` cases (6 pets → the request carries 6 and the result shows the count warning; 11 → the error text) and a step in `travel-wizard.spec.ts`. → `apps/web/src/travel/TripWizard.tsx:394,425,432-436` → owner: **frontend-developer**

### Minor (can be deferred as follow-ups)

- **SC-m1** `[SEV: minor] [FR-171] [CL-13] [CL-21]` `deriveProposals` (`reminders.ts:379-404`) builds proposals from the deadlines of every item, whatever its status. The engine attaches `window_start` and `window_end` to a passed RULE-ECH-1 item (`echinococcus.ts:51`) and `passport_before` to every legacy passport, including `legacy_accepted` `pass` far from the cut-off (`passport.ts:19-28`). As a result, a trip that "appears ready" after an in-window vet treatment still proposes "Echinococcus treatment window closes soon", and every trip with a legacy passport proposes "new passport before 01/01/2028". CL-13 limits `passport_before` to a fail or to an entry within 6 months of the cut-off, and FR-171 speaks of action deadlines. → Derive proposals only from items whose status is not `pass` or `not_required`, and attach `passport_before` per CL-13 (or amend CL-13 if the owner wants the reminder always). Add a reminders test for each case. → `services/api/src/travel/reminders.ts:379`; `packages/rules-engine/src/travel/passport.ts:19-28` → owner: **backend-developer**
- **SC-m2** `[SEV: minor] [FR-171] [CL-21]` CL-21 says that when a deadline changes, "the old reminder stays … and the view lists it under 'Reminders for this trip' with 'no longer matches the checklist'". `plan-view.ts:159-171` lists only the deadline reminders whose proposal still exists, always with `matchesChecklist: true`, so an outdated deadline reminder disappears from the trip page. `TripRemindersSection.tsx` does not render the `reminders[]` deadline entries either. → Keep the ids of the created proposals on the trip (or look up the series by the `trip#<tripId>#` key family), list them with `matchesChecklist: false` when no current proposal matches, and render the list with the hint. → `services/api/src/travel/plan-view.ts:147-172`; `apps/web/src/travel/TripRemindersSection.tsx` → owner: **backend-developer** (view), **frontend-developer** (list)
- **SC-m3** `[SEV: minor] [FR-172] [CL-22] [004 US-032 re-run]` The calendar shows trips as a separate "Trips" list above the grid (`CalendarPage.tsx:299-306`, `TripItem.tsx`). Each entry has its span text, readiness and a checklist link. CL-22 asks for a span item from entry to return that opens a detail panel, with the trip's reminder occurrences grouped under it. The US-056 Gherkin is met (dates, readiness, link). → Either build the span item with the detail panel and the grouping, or have se-architect amend CL-22 to the list form. → `apps/web/src/calendar/CalendarPage.tsx:299`; `apps/web/src/calendar/components/TripItem.tsx` → owner: **frontend-developer** (or **se-architect** for the spec text)
- **SC-m4** `[SEV: minor] [US-052 "Treatment outside the window", "Owner-administered treatment not counted"] [005 US-026 re-run] [CL-28]` The US-052 spec dev note specifies the dev variant of "Treatment outside the window" (entry = now + 3 h, vet treatment = entry − 22 h), and CHK-RR-005-US-026 names T038 as evidence for the owner-administered scenario. Neither is in `us-052.acceptance.test.ts`. The US-054 suite also has no "non-publication catalogue change is ignored, if a staff user exists, else skip" step from its dev note. The literal values are proven in CI (`ech-22h-before-fail`, `ech-owner-administered-action`, depth "draft save or verification"), so the gap is in dev acceptance only. → Add the two US-052 scenarios (with cleanup of the treatment records) and the conditional US-054 step before T044 runs. → `tests/acceptance/travel/us-052.acceptance.test.ts`, `us-054.acceptance.test.ts` → owner: **test-writer**
- **SC-m5** `[SEV: minor] [NFR-011] [NFR-014] [CL-25] [CL-29]` `POST /v1/travel-plans/{tripId}/deadline-reminders` applies `TRAVEL_WRITE_RATE_LIMIT` (`routes/deadline-reminders.ts:51`) but has no 429 test (create, update, delete and the quick check each have one). Log hygiene is asserted only in `evaluate.test.ts:311`, while the checklist names T013 to T017. → Add a 429 + `Retry-After` case to `deadline-reminders.test.ts`, and assert in `create.test.ts` and `reevaluator.test.ts` that no logged field holds the trip name, a pet name or a treatment time. → owner: **test-writer**
- **SC-m6** `[SEV: minor] [FR-160] [CL-05]` CL-05 lists the identification item as `cannot_determine` "missing" when no identification is recorded. `identificationPart` (`evaluate.ts`, 009 behaviour kept) gives `action_needed` `identification_missing`. The overall is unchanged in practice, because the rabies status is then `unknown` and `rabies_entry` is `cannot_determine`. However, the item status differs from the spec, and CL-04 lists only the TRV-2 rabies change as an interpretation change. → Either return `cannot_determine` for a missing identification and add a case, or have se-architect amend CL-05 to `action_needed` (an action the owner can take). → owner: **se-architect** (decide), then **backend-developer**
- **SC-m7** `[SEV: minor] [FR-046] [CL-23]` The dashboard trips card shows the destination as a country code ("IE") instead of its name (noted as not fixed in `visual-a11y.md`). The calendar item already uses `regionName`. → Use `regionName(trip.destination, lang)` in `TripsCard.tsx`. → owner: **frontend-developer**
- **SC-m8** `[SEV: minor] [FR-167] [CL-06 refinement "Entry date and time in the destination zone"] [spec text]` The refinement expects the form to say "Irish time (Europe/Dublin)". After the T035 fix (no nested parentheses), the label reads "{city} time, {zone}" ("Dublin time, Europe/Dublin"). This is reasonable, but it differs from the spec text, and the country form ("Irish") is not used. → se-architect aligns the CL-06 wording with the T035 label (or the label adopts the country adjective). → `packages/shared/src/i18n/{en,fr}/travel.json` `wizard.zoneLabel`; `spec.md` CL-06 → owner: **se-architect** (spec text)
- **SC-m9** `[SEV: minor] [cleanup] [NFR-014]` `TravelCheckFailed` is listed in the Logs Insights widget (`infra/lib/stacks/observability-stack.ts:612-620`) and in plan "CloudWatch", but no code logs it. `apps/web/src/travel/TravelPlaceholder.tsx` is still imported as an unreachable fallback in `travel/routes.ts:38`. → Log `TravelCheckFailed` (ids and codes only) on an unexpected quick-check error, or remove it from the widget. Remove the placeholder fallback (the route test already asserts that it is never in the static graph). → owner: **backend-developer** (log), **frontend-developer** (placeholder)

### Informational (no action for this iteration)

- I-1: the code-review findings CR-01 (high: store retry onto a newer trip), CR-02 (medium: the fan-out month anchor across a month boundary), CR-04 to CR-09 and security L-1 touch FR-164, H-1 and FR-158 correctness. They are owned by the T039 and T041 loops. Iteration 2 re-checks the spec behaviour after their fixes, and in particular that the L-1 name sanitising keeps CL-01 "plain text" and that `openapi-010.test.ts:801` is updated with it.
- I-2: the email half of FR-164 and the trip reminder email are **ENV-BLOCKED: OQ-1** (SES OFF). The entry is written when the preference is on, and the sender records `skipped: NO_SENDER`. This is consistent with the owner decision.
- I-3: US-054 "Re-evaluation on rules change" and "Past trips" are depth-only by the spec dev note (009 dev data is immutable, and no dev publication is allowed). The depth proofs exist and pass.
- I-4: `docs/quality/traceability-matrix.md` has no 010 rows yet (T046, after T045). The table above is its input, so the global matrix was not edited in this iteration. The checklist items stay unticked until T048.

## Coverage

- Requirements: 13 FR + 4 US + 7 hand-offs (H-1 to H-7) + 5 re-runs + 16 NFR = 45. **35/45 are IMPLEMENTED+TESTED.**
  - 5 are PARTIAL: FR-158, FR-160 and US-052 (SC-M2), and FR-161 and US-053 (SC-M1).
  - 2 are DEVIATES (minor): FR-171 (SC-m1, SC-m2) and the 004 US-032 re-run (SC-m3).
  - 3 are pending by plan and not counted as defects: NFR-001 (T044), NFR-024 (T037) and NFR-032 (T046).
  - There are no MISSING and no IMPLEMENTED-UNTESTED items.
  - Once SC-M1 and SC-M2 are fixed, the count becomes 40/45, with the 2 DEVIATES items left as minor follow-ups and 3 items pending.
- Reference cases: 30 travel cases (79 in total), all passing through the service path.
- Success criteria: SC-010-001, 004 and 005 are met offline. SC-010-006 and 007 are partly met. SC-010-002, 003, 008 and 009 are pending (T044, T037, T043 and T047).

## FINDINGS_BY_OWNER

- backend-developer: SC-M1 (major, = CR-03, fix in flight), SC-m1, SC-m2 (view), SC-m6 (after the se-architect decision), SC-m9 (log)
- frontend-developer: SC-M2 (major), SC-m2 (list), SC-m3, SC-m7, SC-m9 (placeholder)
- aws-infrastructure-engineer: none
- aws-iam-security-engineer: none (no JSON change; prod `apply-iam.sh` is not needed for 010)
- test-writer: SC-M1 (cases), SC-m4, SC-m5
- se-architect (spec text): SC-m3 (if the list form is accepted), SC-m6 (decide), SC-m8

## Iteration 2

Reviewer: spec-compliance-reviewer · Date: 2026-12-31 · Commit `c27b9a2` (fix diff `6c9d41b..c27b9a2`, 69 files). Inputs added: `orchestrator-notes.md` (decisions in place of se-architect: CR-03, CR-10, SC-m3, SC-m6, SC-m8), the CL-06 and CL-22 amendments in `spec.md`, and `e2e-full-run.md` (T037). No code edited, nothing committed.

### Verdict

**APPROVED.** 0 blockers, 0 majors. SC-M1 and SC-M2 are closed, as are SC-m1 to SC-m7 and SC-m9. SC-m8 is only partly closed: it becomes the new minor SC-m10. Three new minors (SC-m10 to SC-m12) can be deferred as follow-up tasks. Items that need the dev run (T044) or T046 are still pending and are not counted as failures.

### Checks (targeted, `--testTimeout=30000`, no timeouts to re-run)

| Check | Result |
|---|---|
| typecheck (`tsc --noEmit`: shared, rules-engine, services/api, apps/web, tests) | **pass** (5/5; `tests` is now confirmed, it timed out in iteration 1) |
| lint (`eslint` on the 60 changed `.ts`/`.tsx` files) | **pass** (no output) |
| rules-engine, all files | **pass**: 16 files, 192 tests (adds 3 cases: `trv-rabies-expired-vaccinate-by-2026-12-25`, `trv-rabies-invalid-vaccinate-by-2026-12-25`, `trv-rabies-missing-valid-until-enter-first`) |
| shared `api/travel.test.ts`, `i18n/travel-wording.test.ts` | **pass**: 2 files, 44 tests |
| services/api `src/travel`, `travel.depth`, `notifications/sender`, `platform/http` | **pass**: 26 files, 598 tests (includes the 33 travel cases through the service path) |
| apps/web `src/travel`, `app/routes.test`, `TripsCard.test` | **pass**: 13 files, 71 tests |
| contract `openapi-010.test.ts` | **pass**: 71 tests (the iteration 1 failure on `invalid_characters` is fixed: the contract text and the test now follow L-1) |
| Playwright, 4 projects (T037, `e2e-full-run.md`) | **pass after re-runs**: chromium 565 + 31 flakes that pass alone; mobile-320 603; firefox 585 + 1 flake; webkit 575 + 5 flakes + 1 test fix. Nothing fails after the re-runs, and no product bug was found |
| synth `npx cdk synth -c env=dev -q` | **pass**: all 8 dev stacks synthesised (exit 0, one existing config-warning annotation); now confirmed, it timed out in iteration 1 |

### Round 1 findings

| ID | Status | Evidence |
|---|---|---|
| SC-M1 (FR-161, CL-13) | **closed** | `needsVaccinateBy` (`packages/rules-engine/src/travel/evaluate.ts:216-221`) applies to unknown, expired and invalid rabies, not to young animals, and is used by both `generalConditionsItem` and `buildChecklist` (`checklist.ts:80-87`). The deadline reaches `deriveProposals` because the item status is `fail`. New expired and invalid cases pass through the service. The date is shown by the deadline line (`travel:deadline.vaccinate_by`, `DeadlineText`). The `rabies_expired` / `rabies_invalid` sentences still have no date. That is acceptable because the date is shown next to them (see I-5) |
| SC-M2 (FR-158, FR-160, CL-02) | **closed** | `TripWizard.tsx:397` caps at `TRAVEL_LIMITS.petsPerTrip` (10). An 11th tick is refused with `petsTooMany` (`role="alert"`) and is never dropped. Tests: `TripWizard.test.tsx:201` (6 pets submitted) and `:214` (11th refused). There is no e2e step yet (SC-m12) |
| SC-m1 (FR-171) | **closed** | `reminders.ts:380-383`: proposals come only from items that are not `pass` or `not_required`, so a passed ECH window and a `legacy_accepted` passport no longer propose reminders. Tested in `reminders.test.ts` |
| SC-m2 (CL-21) | **closed** | `listTripDeadlineSeries` plus `plan-view.ts:149-168` list the unmatched active `trip_deadline` series with `matchesChecklist: false`. `TripRemindersSection.tsx` renders them under "Reminders to review" with an edit link. Tested in `get.test.ts` ("[SC-m2] … matchesChecklist false") and `TripRemindersSection.test.tsx`. See SC-m11 |
| SC-m3 (CL-22, 004 US-032) | **closed by amendment** | CL-22 is amended to the list strip (orchestrator decision), which matches `CalendarPage.tsx` / `TripItem.tsx` |
| SC-m4 (US-052, US-054, 005 US-026) | **closed (written)** | `us-052.acceptance.test.ts` adds "Treatment outside the window" (22 h) and "Owner-administered". `us-054` adds the conditional "non-publication catalogue change is ignored". These run in T044 |
| SC-m5 (NFR-011, NFR-014) | **closed** | `deadline-reminders.test.ts:269` checks 429 + `Retry-After`. `log-hygiene.test.ts` (view, update, delete, TravelCheckFailed), `create.test.ts` and `reevaluator.test.ts` check that logs carry ids and codes only |
| SC-m6 (CL-05) | **closed** | `identificationPart` gives `cannot_determine` `identification_missing` (orchestrator decision: follow CL-05). Asserted in `evaluate.test.ts:146`. All 33 cases are still green |
| SC-m7 (FR-046) | **closed (no change needed)** | `TripsCard.tsx:52` already used `regionName(trip.destination, lang)` on `6c9d41b`. The round 1 finding repeated an outdated note from `visual-a11y.md` |
| SC-m8 (CL-06) | **partly closed → SC-m10** | CL-06 is amended to "Dublin time, IST". Checklist deadlines follow it (`DeadlineText.tsx:48` uses the short zone name), but the wizard hint does not (see SC-m10) |
| SC-m9 (NFR-014, cleanup) | **closed** | `logCheckFailed` (`plan-common.ts:43-55`, codes only) is called from the quick check and the view. `TravelPlaceholder.tsx` is deleted and `routes.ts` no longer loads it |

Round 1 informational items: CR-01, CR-02/CR-05 (39 month buckets: `TRIP_FANOUT_MARGIN_MONTHS`, documented in AP-35), CR-06, CR-08 (the earlier instant on a fall-back, `time.test.ts`) and L-1 (contract description updated, CL-01 plain text kept) are reflected in the spec artefacts and are green. Their correctness is the code reviewer's call.

### New findings (minor, can be deferred)

- **SC-m10** `[SEV: minor] [FR-167] [CL-06 amended]` The wizard time hint passes the IANA name as `{zone}` (`apps/web/src/travel/TripWizard.tsx:534`, giving "Dublin time, Europe/Dublin"). Amended CL-06 and the checklist (`DeadlineText.tsx` `zoneName().short`) say "Dublin time, IST". → Use the same short zone name in the wizard hint (share `zoneName`). → owner: **frontend-developer**
- **SC-m11** `[SEV: minor] [CL-30] [NFR-004] [data-model]` `listTripDeadlineSeries` (`services/api/src/travel/reminders.ts:447-479`) adds one `Query PK=PET#<id>, begins_with(SK,'RSER#')` per pet to every trip view (up to 10 pages per pet, filtered in memory). It is a Query and not a Scan, but it goes past the CL-30 read plan ("≤ 3 queries per pet"), and AP-80/AP-81 of the 010 data model do not list it. It also skips the series of a pet that has since been removed from the trip, which CL-21 says should still be listed. → Document the access pattern in `specs/010-travel-readiness/data-model.md` (or read the active series through GSI1 `RSER#<petId>#`), check the cost in the T044 SC-010-002 timings, and decide whether removed pets' series are in scope. → owner: **backend-developer** (with **dynamodb-data-modeler** for the AP entry)
- **SC-m12** `[SEV: minor] [FR-160 "More than 5 pets"] [US-052]` The SC-M2 fix is unit-tested only. `travel-wizard.spec.ts` has no 6-pet step (request carries 6, the count item is shown) and no 11th-tick step. → Add both to the e2e spec. → owner: **test-writer**

### Informational

- I-5: for an expired or invalid vaccination, the deadline line reads "A **primary** rabies vaccination must be given on or before {date}" (`travel:deadline.vaccinate_by`). For a re-vaccination, "primary" is only right when the previous one lapsed, which is the case for `expired`. Worth a wording check by the vet reviewer, with no spec change.

### Updated matrix summary

| Req | Iteration 1 | Iteration 2 |
|---|---|---|
| FR-158 | PARTIAL (SC-M2) | IMPLEMENTED+TESTED |
| FR-160 | PARTIAL (SC-M2, SC-m6) | IMPLEMENTED+TESTED |
| FR-161 | PARTIAL (SC-M1) | IMPLEMENTED+TESTED |
| FR-167 | IMPLEMENTED+TESTED (SC-m8) | IMPLEMENTED+TESTED (minor SC-m10) |
| FR-171 | DEVIATES (SC-m1, SC-m2) | IMPLEMENTED+TESTED (minor SC-m11) |
| FR-172 / 004 US-032 re-run | IMPLEMENTED+TESTED / DEVIATES (SC-m3) | IMPLEMENTED+TESTED (CL-22 amended) |
| US-052 | PARTIAL | IMPLEMENTED+TESTED offline (T044, T045 pending) |
| US-053 | PARTIAL | IMPLEMENTED+TESTED offline (T044, T045 pending) |
| NFR-011, NFR-014 | IMPLEMENTED+TESTED (SC-m5 thin) | IMPLEMENTED+TESTED |
| NFR-022 | offline; keyboard and other browsers pending T037 | IMPLEMENTED+TESTED (T037, 4 projects) |
| NFR-024 | pending T037 | **IMPLEMENTED+TESTED**: full suite green on chromium, mobile-320, firefox and webkit after the re-runs (`e2e-full-run.md`), with the 4 new travel specs in FR and EN |
| SC-010-007, SC-010-008 | partly met / pending T037 | met |

**Coverage: 43/45 IMPLEMENTED+TESTED.** No PARTIAL, DEVIATES, MISSING or IMPLEMENTED-UNTESTED items. NFR-001 is pending T044 and NFR-032 is pending T046 (matrix rows), so the global `traceability-matrix.md` is still left to T046. The remaining dev-only evidence is T044: SC-010-002, SC-010-003, SC-010-006 deployed, the acceptance suites and the 005 us-018 re-run. Also pending: CHK-OWN-01 (T043) and SC-010-009 (CI Lighthouse, T043/T047).

### FINDINGS_BY_OWNER (iteration 2)

- backend-developer: SC-m11 (minor)
- frontend-developer: SC-m10 (minor)
- aws-infrastructure-engineer: none
- aws-iam-security-engineer: none (no IAM change in the fix diff; `listTripDeadlineSeries` runs in `api-travel`, which already reads `PET#` partitions)
- test-writer: SC-m12 (minor)
