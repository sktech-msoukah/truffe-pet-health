# 005 spec compliance review (T034)

Date: 2026-12-26 · branch `005-health-records-dashboard` at `1c96c2b` · reviewer: spec-compliance-reviewer · iteration 1
Inputs: spec.md (CL-01 to CL-26), checklists/requirements.md, contracts/openapi.yaml, data-model.md, tasks.md, orchestrator-notes.md (R-1 to R-23), e2e-full-run.md, visual/README.md, iam-precheck.md, iam-reconciliation.md.

## Verdict: CHANGES_REQUESTED

1 blocker (a time-dependent unit test now fails, so `npm test` is red) and 3 major findings: DISC-5 is missing from the in-app dose notification, the provisional classifier's "unknown" prompt is missing and its UI labels are untested, and the US-019 "coming soon" page has the wrong link. All four are small, local fixes. The rest of the slice matches the spec, the contract and the data model closely. The extension points FR-046 and FR-047, the provisional classifier (value, source and `provisional: true`), the 4 re-run scenarios, the contract (10 + 1 routes) and the key and index usage all conform.

**Coverage: 47 / 55** requirement items IMPLEMENTED+TESTED (CHK001 to CHK055). 6 are PARTIAL (FR-045, FR-063, FR-073, US-019, US-025, US-027). 1 is covered by written acceptance, pending the dev run (NFR-001). 1 is pending T040 (NFR-032). Nothing is MISSING.

## Checks run (targeted, bounded, nothing left running)

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces) | pass |
| `npm run lint` (all workspaces) | pass |
| api unit: `src/records` (incl. scenarios), `reminders/{dashboard,calendar,doses}`, `notifications/scenarios/doses` | 24 files, 457 tests, pass |
| api 004 regression: `src/reminders`, `src/notifications/scenarios` | 19 files, 465 tests, pass |
| api: export worker, pet purge worker, pet-status listener, occurrences, series, view, materialise, sender, templates | 11 files, 339 tests, pass |
| shared: `records/*`, `api/{records,dashboard,refine-codes}`, `time/doses`, `i18n` | 179 tests, pass |
| web: dashboard, records, pets profile sections, DetailPanel, api hooks, routes | 23 files, **1 failed** / 171 passed (finding S-1) |
| contract: `openapi-005.test.ts`, `cross-account-registry.test.ts` | 2 files, 167 tests, pass |
| `cdk synth -c env=dev` | not re-run here. `infra/` and `iam/` are unchanged since the fresh T027 dev synth of 2026-12-25 (exit 0, iam-reconciliation.md), and only test files changed under `services/` in `1c96c2b`. The orchestrator's wave run covers it before the PR |
| Full Playwright (T031) | 1105 passed / 2 failed (pre-existing PWA flake FU4-01, not 005) / 25 skipped (e2e-full-run.md) |
| Dev acceptance `tests/acceptance/records/*` | written, not run (T038 after merge) |

## Findings

| ID | Sev | Req | What is wrong → expected | Location | Fix | Owner |
|---|---|---|---|---|---|---|
| S-1 | **blocker** | FR-074, CL-26, NFR-032 | The unit test hard-codes `TODAY = '2026-12-25'`, but `StopCourseDialog` reads the real clock through `useToday()`. Since 2026-12-26 it fails: `expected 2026-12-25, received 2026-12-26`. `npm test` (and so CI) is red. CL-26 asks unit tests to inject the clock | `apps/web/src/records/components/test-utils.tsx:14`, `apps/web/src/records/components/StopCourseDialog.test.tsx:57-59` | In the record component tests that depend on today, fake only `Date` (`vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))`, restored in `afterEach`), or derive `TODAY` from `todayInZone('Europe/Paris')`. Check `DoseList.test.tsx`, which shares the same `TODAY` | test-writer |
| S-2 | major | FR-073, CL-08, CL-09, US-027 "Dosage shown verbatim" | The in-app dose notification shows the dosage (`notifications.dose.due`), but without DISC-5. The catalogue key `notifications.dose.disc5` exists (en/fr) and is used nowhere. CL-08 asks for DISC-5 "next to the dosage on every course screen, dose item, dose notification and dose email". Email, dashboard, calendar, course screens and profile have it | `apps/web/src/notifications/NotificationCentrePage.tsx:109`, `apps/web/src/api/notifications.ts:144-160`, `packages/shared/src/i18n/en/notifications.json:50` | When `titleKey` is `notifications.dose.due`, render `Disc5Notice` with `notifications:dose.disc5` under the item in the notification centre (and in the bell list if it shows the text). Add a NotificationCentrePage test with a dose notification that asserts the dosage verbatim plus DISC-5 | frontend-developer (test: test-writer) |
| S-3 | major | FR-063, CL-04, US-025 "Previous validity unknown" and "User override" | (a) The `unknown` result shows only "Classification unknown (computed)". The prompt to enter the previous "valid until" is not implemented. (b) No web test (unit or e2e) asserts the record-view labels "booster (computed)", "primary (computed)", "classification unknown (computed)" or "…, classification set by you". The API side is tested (`view.test.ts:108-130`, us-025 acceptance). (c) The wording uses ", classification set by you" where spec line 275 has " · classification set by you" (minor) | `apps/web/src/records/components/recordFields.tsx:53-60`, `packages/shared/src/i18n/{en,fr}/records.json:115-127` | Add `records.rabies.unknownPrompt` (FR/EN, e.g. "Enter the 'valid until' date of the previous rabies vaccination to compute it") shown with the unknown label. Link it to the timeline filtered on vaccinations (`?categories=vaccination`). Align the separator with the spec. Add RecordDetailPage tests for the 4 labels and the prompt, and assert that the provisional hint stays in the form | frontend-developer (test: test-writer) |
| S-4 | major | FR-045, CL-17, US-019 "Import action before 007" | The "coming soon" page links "Back to home" → `/app`. The scenario asks for "a link back to 'Add a pet'". No test covers the page content | `apps/web/src/pages/ImportComingSoon.tsx:14`, `packages/shared/src/i18n/en/dashboard.json:93` (and fr) | Link to `/app/pets/new` with the label "Add a pet" (keeping a home link is fine). Add a routes or page test that `/app/imports/new` renders the heading and the "Add a pet" link | frontend-developer |
| S-5 | minor | FR-076, CL-10 (R-15 still open) | Editing `reason` or `visitType` of a planned appointment does not refresh the series and occurrence `title`, so the calendar and dashboard keep the old title (CL-10: title = reason or visit-type label). Only a date or time change touches the series | `services/api/src/records/appointments.ts:288-291` | When `reason` or `visitType` changes on a planned visit with a series, add an `Update RSER SET title` (and the pending `OCC` title, if stored) to the transaction, through a T012 builder. Add a unit test | backend-developer |
| S-6 | minor | CL-08 edge case "doses unavailable / repair", plan R-2 | `repairCourse` exists, but no route or UI action reaches it. The contract has no repair route, `records.course.dosesUnavailable` is unused, and the plan R-2 runbook step cites "the repair route". Healing works only through the create replay (same `Idempotency-Key`) and the re-seed on course writes | `services/api/src/records/courses.ts:731`, `packages/shared/src/i18n/en/records.json:391`, spec.md:599, plan.md:273 | se-architect decides: either add `POST …/records/{recordId}/repair` (contract, router, cross-account registry, UI action on a missing series), or amend the spec edge case and the R-2 runbook text (T036) to the replay and re-seed behaviour | se-architect → backend-developer / frontend-developer |
| S-7 | minor | CL-09 (R-14) | The spec says dose `seriesId = idFromKey(sub, 'dose', <key>)`. The implementation uses `idFromKey(sub, 'dose', recordId)`, accepted in R-14 ("spec CL-09 text to align in T034") | spec.md:626 | Edit CL-09: "`seriesId = idFromKey(sub, 'dose', recordId)` (recordId itself derives from the key; lets a missing series heal without the key)". This reviewer is read-only on the spec | se-architect |
| S-8 | minor | NFR-032 | Wrong traceability tags in e2e titles: `record-forms.spec.ts:106` "[US-027]" (antiparasitic → US-026); `:179,210,235` "[US-028]" (course → US-027); `:249,270` "[US-029]" (visits → US-028); `:318-337` "[FR-066]" (future-date offers → FR-064); `courses.spec.ts:396` "[FR-088]" (done → record is FR-093) | `tests/e2e/record-forms.spec.ts`, `tests/e2e/courses.spec.ts` | Retag the titles. The T040 matrix must use the corrected IDs | test-writer |
| S-9 | minor | CHK058, plan D16 | `check-bundles` asserts `records.hooks-registered` for `api-records` and `notifications.dose-chain-hook` for the sweep. `initRateLimitDeps()` has no marker. It is an explicit call at module load (tree-shake safe, as in the other handlers), so the risk is low | `infra/scripts/check-bundles.mjs:35` | Optional: emit and assert a `rate-limit-deps` marker, or note in tasks.md that the explicit call is the guarantee | cicd-github-actions-engineer |

Informational (no action in 005): FR-077 "Appointment to confirm" (past-dated planned appointment) can be shown only with mocked Playwright, because the API refuses to plan in the past (R-22). The visual pass open items are the calendar desktop month items at 28 px (pointer-only dense grid) and the shell header CLS 0.007 after the T031 fix. Both are tracked in visual/README.md and e2e-full-run.md. The traceability matrix rows for 005 are T040 (pending).

## Per-requirement matrix

Legend: **I+T** IMPLEMENTED+TESTED · **PARTIAL** · **ACC-PENDING** covered by written acceptance, pending the dev run (T038) · **→ 0xx** a later slice re-runs a part. Paths: `api` = `services/api/src`, `sh` = `packages/shared/src`, `web` = `apps/web/src`, `acc` = `tests/acceptance/records`, `e2e` = `tests/e2e`.

### Functional requirements

| Req | Code | Tests | Status |
|---|---|---|---|
| FR-042 cards, rabies slot `unknown`, next 3, overdue count, archived hidden | api/reminders/dashboard.ts; web/dashboard/components/PetCard.tsx | api/reminders/dashboard.test.ts (archived dropped, course once); web PetCard.test, DashboardPage.test; e2e dashboard.spec:94; acc us-018:74, reruns:61 | I+T (→ 009 rabies value) |
| FR-043 needs attention, oldest first, done/snooze/open, given/skipped, yes/no | api/reminders/dashboard.ts; web/dashboard/components/{NeedsAttentionList,QuickActions}.tsx | dashboard.test (snoozed overdue kept); web NeedsAttentionList.test, DashboardPage.test:181 (open → `?occurrence=`); e2e dashboard.spec:126-214; acc us-018:96,167,196,236 | I+T |
| FR-044 next 30 days by ISO week in the owner's zone, courses collapsed | api/reminders/dashboard.ts; web UpcomingWeeks.tsx | dashboard.test (Pacific/Auckland); web UpcomingWeeks.test; acc us-018:136,218,268 | I+T |
| FR-045 empty state, two actions, archived link, import coming soon | web/dashboard/components/EmptyState.tsx; web/pages/ImportComingSoon.tsx | DashboardPage.test:60-80; e2e dashboard.spec:81; acc us-019:43 | **PARTIAL** (S-4) |
| FR-046 / FR-047 extension points | sh/api/dashboard.ts:87-89 (optional `trips`, `imports`); contract `Dashboard.trips/imports`; web DashboardSection.tsx, DashboardPage.tsx:104-110; api dashboard.ts (never emitted) | DashboardSection.test (absent / empty / filled), DashboardPage.test:84 (no `[data-section]`); acc us-018:256, us-019:55; contract openapi-005 | I+T (→ 010, 007 scenarios) |
| FR-062 vaccination fields, species valences (API + form) | sh/records/valences.ts; api/records/{create,fields}.ts; web forms/VaccinationFields.tsx | valences.test; create.test; contract text limits; e2e record-forms:94; acc us-024:81,204 | I+T |
| FR-063 classification, provisional, computed or user | sh/records/rabies-classification.ts (`provisional = true`); api/records/view.ts:93-100; web recordFields.tsx:53-60, VaccinationFields.tsx:124 | rabies-classification.test; view.test:108-130; RecordFormPage.test:192 (provisional hint); acc us-025:56-100 | **PARTIAL** (S-3, → 009) |
| FR-064 future date, valid-until rule, offers | sh/api/records.ts refines; api/records/fields.ts; web RecordFormPage.tsx | records.test (shared), create.test; e2e record-forms:319,337; acc us-024:144,150 | I+T |
| FR-065 booster proposal, 60/30/7 or 30/7, on by default, declinable | web forms/BoosterProposal.tsx; api/records/linked-series.ts | linked-series.test; e2e record-forms:38,69,84; acc us-024:81,106,123,134 | I+T |
| FR-066 status per valence on the profile | sh/records/vaccination-status.ts; api/records/health-status.ts; web pets/components/VaccinationStatus.tsx | vaccination-status.test; health-status.test; VaccinationStatus.test:21; acc us-024:159 | I+T |
| FR-067 antiparasitic fields, echinococcus dog only, required time/vet/clinic | api/records/fields.ts; web forms/AntiparasiticFields.tsx | create.test; e2e record-forms:147; acc us-026:85,128 | I+T |
| FR-068 owner recurrence, no suggestion | api/records/linked-series.ts; web forms/RecurrenceFields.tsx | linked-series.test; e2e record-forms:106,132; acc us-026:61,80,145 | I+T |
| FR-069 owner echinococcus warning, `echinococcusCountsForTravel` | sh/records/echinococcus.ts; api/records/view.ts | echinococcus.test; view.test; e2e record-forms:147,168; acc us-026:94,111 | I+T (→ 010 checker) |
| FR-070 course fields, 3 schedule kinds, end, end before start rejected | sh/time/doses.ts; api/records/courses.ts; web forms/{MedicationFields,DoseScheduleEditor}.tsx | doses.test; courses.test; scenarios/doses-dst; e2e record-forms:180-235; acc us-027:92,278,296,318 | I+T |
| FR-071 dose occurrences, given/skipped with the marking time | api/reminders/{doses,occurrences,calendar}.ts; web DoseList.tsx | doses.test, doses-chain.test, scenarios/dose-races; DoseList.test; e2e courses.spec:74-116; acc us-027:160,190,202,228 | I+T |
| FR-072 dose emails off by default, per course; in-app always | api/notifications/{materialise,sender}.ts | notifications/scenarios/doses.test; courses.test; acc us-027:115,357,385 | I+T ([ENV-BLOCKED: OQ-1] email receipt) |
| FR-073 dosage verbatim plus DISC-5 everywhere | sh/api/records.ts (no trim); api/notifications/templates.ts:226,264; web Disc5Notice in DoseList, recordFields, MedicationFields, NeedsAttentionList, DetailPanel, ActiveCourses | templates.test; ActiveCourses.test:20; e2e record-forms:180; acc us-027:431 | **PARTIAL** (S-2: in-app notification) |
| FR-074 natural end, early stop, future doses removed | api/records/courses.ts (stop), api/reminders/doses.ts (endDoseSeries); web StopCourseDialog.tsx | courses.test:633; scenarios/course-lifecycle; e2e courses.spec:127-171; acc us-027:250,414; **StopCourseDialog.test red** (S-1) | I+T (test defect S-1) |
| FR-075 past visit | api/records/{create,fields}.ts; web forms/VisitFields.tsx | create.test; acc us-028:74,134 | I+T |
| FR-076 planned appointment, calendar, reminder 1 day before | api/records/appointments.ts; web forms/AppointmentFields.tsx | appointments.test; useDragReschedule.test:76; e2e record-forms:249,270, courses.spec:251; acc us-028:96,111,128,192 | I+T ([ENV-BLOCKED: OQ-1] email; S-5 minor) |
| FR-077 complete (prefilled) or cancel, dashboard and calendar | api/records/appointments.ts; web CompleteAppointmentDialog.tsx, QuickActions, DetailPanel (R-18) | appointments.test, scenarios/appointment-lifecycle; CompleteAppointmentDialog.test; e2e dashboard.spec:174,199, courses.spec:207,233,351,375; acc us-028:145,177 | I+T |
| FR-078 conditions, prominent on profile, health status | api/records/{conditions,health-status}.ts; web ActiveConditions.tsx | health-status.test; ActiveConditions.test:20-63; e2e record-forms:293; acc us-029:56,74,95 | I+T (→ 011 PDF) |
| FR-079 no interpretation | (absence) | api/records/no-interpretation.test.ts; ActiveConditions.test:51; acc us-029:115 | I+T |
| FR-080 timeline, category/date filters, accent-insensitive search, empty states | sh/records/search.ts; api/records/timeline.ts; web TimelinePage.tsx | search.test; timeline.test; TimelinePage.test; e2e records.spec:53-117; acc us-030:94-177 | I+T |
| FR-081 origin, dates, ai-import line | api/records/view.ts; web OriginLine.tsx | view.test; OriginLine.test; e2e records.spec:135,154; acc us-030:205 | I+T (→ 007 real import, 006 link) |
| FR-082 edit, delete, confirmation, reminder question, not found | api/records/{update,delete,handler}.ts; web DeleteRecordDialog.tsx | update.test, delete.test, handler.test:293; DeleteRecordDialog.test; e2e records.spec:187-265; acc us-030:215,271,293,320 | I+T |
| FR-213 conflict detection, reload or overwrite | api/records/repository.ts (ALL_OLD via ddb-errors); web ConflictDialog.tsx | scenarios/concurrent-edit; ConflictDialog.test; e2e record-forms:386,421, courses.spec:171; acc us-030:247 | I+T |

### User stories and re-runs

| Req | Evidence | Status |
|---|---|---|
| US-018 | every scenario run in 005 has unit and e2e coverage, plus acc us-018. "Trips and pending imports" is handed to 007 and 010 (extension point tested). "Appointment to confirm" is mocked e2e only (R-22) | I+T (acc pending dev) |
| US-019 | "Empty state" and "Only archived pets" pass. "Import action before 007" deviates (S-4) | **PARTIAL** |
| US-024 | all 6 scenarios and 6 refinements: unit, e2e and acc us-024 | I+T |
| US-025 | the API is correct for all 5 scenarios. The UI "unknown" prompt is missing and the UI labels are untested (S-3) | **PARTIAL** (→ 009) |
| US-026 | all 5 scenarios and 3 refinements; the checker part goes to 010 | I+T |
| US-027 | all scenarios and refinements except "Dosage shown verbatim … every … reminder … with DISC-5" (S-2). E1 is ENV-BLOCKED | **PARTIAL** |
| US-028 | all 3 scenarios and 5 refinements | I+T |
| US-029 | all 3 scenarios and 2 refinements | I+T |
| US-030 | all 6 scenarios and 6 refinements, incl. "Edit on an archived pet" (update.test:323, delete.test:200, create.test:370) | I+T (→ 007 origin) |
| Re-run US-022 (003) | api/reminders/listeners/pet-status.test (dose and appointment series cancelled), dashboard.test (archived dropped), acc reruns:61 | I+T |
| Re-run US-031 (004) | e2e courses.spec:311; acc reruns:129 | I+T |
| Re-run US-032 (004) | e2e courses.spec:325,351,375; acc reruns:166 | I+T |
| Re-run US-034 (004) | e2e courses.spec:396, dashboard.spec:157; acc reruns:184. `VITE_FEATURE_RECORDS` and `recordsAvailable` are gone from `apps/web` | I+T |

### Non-functional requirements

| Req | Evidence | Status |
|---|---|---|
| NFR-001 | acc us-018:263, us-030:336 (timings, SC-005-003) | ACC-PENDING (T038) |
| NFR-002 | e2e dashboard.spec:251 CLS ≤ 0.1 (chromium and mobile-320); `lighthouserc.json` adds `/app` and `/app/pets/<id>/records`; reserved skeletons (visual/README.md) | I+T (Lighthouse runs in CI) |
| NFR-009 | strict Zod schemas (`unrecognized_keys`, acc us-030:320), search values bound (timeline.test, acc us-030:169), dosage rendered through `UserText` and escaped in email, no `[style]` (visual/README.md) | I+T |
| NFR-010 | handler.test:293; contract cross-account registry (11 routes plus dose and appointment branches) | I+T (dev cross-account run in T038) |
| NFR-011 | handler.test:221,420 (429 `health-write-sub`) | I+T |
| NFR-013 | infra/test api-stack and ssm-grants; iam-reconciliation.md (NO CHANGE, boundary 60/95 left) | I+T |
| NFR-014 | api/records/log-hygiene.test.ts | I+T |
| NFR-019 / NFR-020 | export-worker.test, pet-purge-worker.test (005 fixtures); PATCH nullable (R-16) | I+T |
| NFR-021 | `storage-inventory` unchanged against main; filters in the URL (records.spec:81) | I+T |
| NFR-022 | axe FR/EN at 320 px and desktop (dashboard, record-forms:471, courses:420); 44 px targets (visual pass) | I+T |
| NFR-023 | doses.test DST matrix, scenarios/doses-dst; i18n completeness | I+T |
| NFR-024 | full Playwright on chromium, firefox, webkit and mobile-320; `minmax(0, 1fr)`, no overflow at 320 px | I+T |
| NFR-032 | 005 rows of the traceability matrix not yet written (T040); tag errors (S-8) | PENDING (T040) |
| NFR-034 | scenarios/{concurrent-edit,dose-races,two-step-replay}; acc us-027:202, us-030:247 | I+T |

## Contract versus implementation

- **Routes**: the router in `services/api/src/records/handler.ts:298-307` has exactly the contract's 10 `api-records` operations (listRecords, createRecord, getRecord, updateRecord, deleteRecord, stopCourse, listDoses, completeAppointment, cancelAppointment, getHealthStatus). `GET /v1/dashboard` is in `api-reminders`. `infra/lib/stacks/api-stack.ts:189-205` declares the same 11 routes, all on the JWT authorizer (contract `security: bearerAuth`, none public). `openapi-005.test.ts` "routes vs routers, API stack and PUBLIC_ROUTES" passes.
- **Schemas**: the Zod schemas in `packages/shared/src/api/{records,dashboard,reminders}.ts` match the contract components (`openapi-005.test.ts`: component schemas, samples, text limits, query parameters, all `ValidationIssue` codes, 004 additions as optional fields). They pass, 167 tests together with the registry. The R-16 nullable `*PatchFields` are in both the contract and the shared `clearable()`.
- **Headers and status codes**: `If-Match` on PATCH, DELETE, stop, complete and cancel; `Idempotency-Key` on create, with 201 or 200 + `Idempotent-Replay`; 202 `{ status: 'deleting' }` on a large course delete; 409 `VERSION_CONFLICT` with `details.current`; 409 `RESOURCE_READ_ONLY` reasons; 429 `RATE_LIMITED`. These are covered by handler.test, the e2e delete and conflict specs and the acceptance suites.
- **Client**: `apps/web/src/api/{records,dashboard}.ts` validate every response with the shared schemas (`schema: RecordViewSchema`, `TimelinePageSchema`, `DoseListSchema`, `HealthStatusSchema`, `DashboardSchema`).
- **Gap**: there is no repair route, although the spec edge case and plan R-2 imply one (S-6). This is a spec-internal inconsistency, not a contract drift.

## Data-model check

- `HealthRecord` keys come from `keys.healthRecord`, `lsi1.recordByDate` and `lsi2.recordByCategory` (`REC#<date>#<id>`, `REC#<category>#<date>#<id>`). They are rewritten on a date change (`appointments.ts:269-273`, update.ts), as in data-model §2.1 and AP-13.
- Indexes queried: LSI2 (health status, rabies history), LSI1 or LSI2 (timeline plan D9), GSI1 (health status `RSER#<petId>#`, A10; reused `ownerPetIds`), and the dashboard AP-18 with 4 GSI1 queries. This matches §3 and the synthesized grant (table, GSI1, LSI1, LSI2; iam-reconciliation.md).
- There is no `ScanCommand` in `services/api/src` (non-test), and no GSI2 `APPT#` writer (`gsi2.appointmentDue` is unused, change 3).
- Global data model v1.8 is written (`docs/architecture/data-model.md` header 1.8, 2026-12-25).
- Amendments A1 to A12 are routed and reflected (R-6). The GSI1 grant (A11, R-1, R-9) is present and asserted by the infra tests.

## Standards

The authorizer is on all 11 routes. Ownership goes through `loadOwnedPet` plus the record-in-pet check (404). No secrets were found in the code. No IAM JSON change is needed (T027 NO CHANGE, README changelog updated). `.github/workflows` is untouched by this branch (OIDC unchanged). There is no new browser storage.

## Checklist updates

Checked where the evidence is solid and does not depend on the dev run: CHK001-CHK006, CHK008-CHK015, CHK019, CHK021-CHK027, CHK038-CHK040, CHK043, CHK045-CHK053, CHK055, CHK056-CHK058, CHK060.

Left open:
- CHK007, CHK017, CHK029, CHK031, CHK033: findings S-2, S-3, S-4.
- CHK018: S-1 red test.
- CHK016, CHK020: ENV-BLOCKED, so the dev part waits for T038.
- CHK028, CHK030, CHK032, CHK034-CHK037: user-story items, which wait for the dev acceptance (T038, T039).
- CHK041, CHK044, CHK059: dev run.
- CHK042: Lighthouse CI not run yet.
- CHK054: T040.
