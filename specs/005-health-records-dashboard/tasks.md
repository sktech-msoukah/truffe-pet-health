# Tasks: 005-health-records-dashboard

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/openapi.yaml](./contracts/openapi.yaml)
**Format**: `- [ ] Tnnn [P?] [US-xxx] [FR-xxx] [NFR-xxx] Description (files) (deps) → executor: <agent> · model: <sonnet|haiku|opus> · test: <files>`
`[P]` means the task can run in parallel with the other `[P]` tasks of the same wave (no shared file).

## Global rules (apply to every task)

- Read spec.md CL-01 to CL-26, plan.md D1 to D20 and data-model.md before coding. Check every library API in Context7 first (Luxon for dose slots and ISO weeks, `@middy/http-router`, TanStack Query, CDK `HttpApi` routes).
- **No `Scan`.** Never cache a deny (`loadOwnedPet` with `consistent: true`, uncached). Ids are validated with `Id26`, never with a strict ULID check. Condition-failure items are read **only** through `services/api/src/platform/ddb-errors.ts`.
- **Reserved words**: every attribute name in every DynamoDB expression goes through `ExpressionAttributeNames`. Each repository, handler and worker test calls `expectAllCommandsSafe(ddbMock)` (004 T010 helper).
- **Refines carry `params.code`**. Wire codes are those of the contract `ValidationIssue`.
- **`sideEffects: false` bundles** (004 lesson): never rely on a bare side-effect import. Registrations are exported functions called explicitly at module load (`registerRecordHooks()`, `registerDoseChain()`, `initRateLimitDeps()`), and `check-bundles` asserts their markers (T026).
- **Lambda handlers take one argument**, or `(event, context)`. Never `(event, now = new Date())`. Clocks are injected through module setters in tests.
- **Shared response schemas**: every new field on a 004 schema is **optional**. A task that adds a client call to a new route also adds its default handler to `tests/e2e/fixtures` in the same task (T015).
- **Shared shell, session or fixture changes** (`/app` index, Layout, `tests/e2e/fixtures/*`) need the **full** Playwright suite locally before the PR (T031), not only the new specs. Lazy widgets reserve their space (CLS ≤ 0.1). Grids use `minmax(0, 1fr)` and are checked at 320 px.
- **SES is never enabled** by any task (OQ-1). Dose emails degrade to `skipped: NO_SENDER` like every 004 email.
- **Front end**: no new browser storage (`storage-inventory.test.ts` unchanged), no inline styles, lazy routes, FR/EN strings in the catalogues, WCAG 2.1 AA, 320 px, DISC-1 footer on health screens, DISC-5 next to every dosage.
- **Logs** carry ids, categories, counts and outcome codes only: never record texts, dosage, search terms, vet names (CL-21).
- Agents run **only their own test files** and leave nothing running. Every wait or poll has a timeout (≤ 10 s for GSI reads, ≤ 2 min per smoke step).
- **Acceptance** (`RUN_ACCEPTANCE=1`) reuses users and pets: the 004 main user for every 005 suite, user B (no pet) for US-019, `ACCEPTANCE_USER_A/B` for cross-account. Pets are **found or created by a fixed name** and never deleted (0 Step Functions executions). Records are deleted at the end of each suite. Reminder-creating requests are paced at ≥ 3 s on dev. ≤ 1 sign-up per run.
- Never commit. The orchestrator commits per wave.

## Wave 0: setup

- [x] T001 Create the worktree and branch `005-health-records-dashboard` from main `b6eff9a`, and the spec folder (specs/005-health-records-dashboard/) → executor: MAIN · model: n/a · test: none

## Wave 1: foundations (all [P])

- [X] T002 [P] [FR-062] [FR-071] [FR-077] [FR-080] [FR-042] [NFR-001] Review data-model.md: dev capacity of 005-A with a linked reminder, 005-J chain rate, 005-C and AP-18 (dashboard) read cost at month-12 volume, the timeline filter cost (AP-11/AP-12), the `searchText` size bound, the removal of GSI2 `APPT#`, the dose `currentSeq` semantics against the 004 sender checks. Fill §10 and mark amendments **(T002)**. Write global data model **v1.8** (docs/architecture/data-model.md: header, §3, §4.2, §5.2, §6 AP-11..AP-18 + AP-49..AP-52, §9, §12) (deps: none; T003 and T012 apply any key amendment before Wave 2) → executor: dynamodb-data-modeler · model: opus · test: none (review)
- [X] T003 [P] [FR-062] [FR-080] [FR-078] keys.ts and shared record constants: `HEALTH_RECORD_CATEGORIES`, `SeriesKind`, id scopes `'record'` and `'dose'`, `gsi2.appointmentDue` marked unused; `records/valences.ts` (species lists of FR-062), `records/limits.ts` (text maxima, date windows, `RECORD_RATE_SCOPES` `health-write-sub` 300/h), `records/search.ts` (`normaliseSearch`, `buildSearchText`, D18), `records/titles.ts` (title and subtitle keys per category) (packages/shared/src/model/keys.ts, packages/shared/src/records/{valences,limits,search,titles}.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/model/keys.test.ts, packages/shared/src/records/{valences,search,titles}.test.ts
- [X] T004 [P] [FR-070] [FR-071] [FR-072] [FR-076] [NFR-023] Shared dose arithmetic and kind-aware planning: `time/doses.ts` (`doseSlot`, `expandDoses`, `firstSeqOnOrAfter`, `firstSeqAfter`, `slotsPerDay`, `courseLastDay`; times, every_hours wall-clock, weekdays; ≤ 12 per day; 30-minute spacing) and `time/planning.ts` (dose: lead 0 only at the dose time; dose and appointment: no `F1`/`F7`). DST matrix of data-model §5.1, every 8 h across midnight, weekdays starting mid-week, leap day, `days` 1 and 365, `ongoing` with the 24-month horizon. Existing 004 planning tests stay green (packages/shared/src/time/{doses,planning}.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/time/doses.test.ts, packages/shared/src/time/planning.test.ts
- [X] T005 [P] [FR-042] [FR-043] [FR-044] [FR-062] [FR-063] [FR-065] [FR-067] [FR-068] [FR-070] [FR-074] [FR-075] [FR-076] [FR-077] [FR-078] [FR-080] [FR-082] [FR-213] Shared Zod schemas mirroring contracts/openapi.yaml: `api/records.ts` (create, patch and view per category as discriminated unions, booster, recurrence, schedule, course end, stop, complete, timeline query and page, doses, health status; `dosageText` without trim, D19), `api/dashboard.ts` (response, items, weeks, reserved optional `trips` and `imports`), `api/reminders.ts` (optional fields and widened enums of plan "Changed 004 contracts"). Every custom refine sets `params.code` (packages/shared/src/api/{records,dashboard,reminders}.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/api/{records,dashboard}.test.ts, packages/shared/src/api/refine-codes.test.ts (extended), packages/shared/src/api/reminders.test.ts (004 payloads still parse)
- [X] T006 [P] [FR-042] [FR-043] [FR-044] [FR-045] [FR-062] [FR-066] [FR-069] [FR-073] [FR-077] [FR-078] [FR-080] [FR-081] [FR-213] [NFR-023] i18n catalogues FR and EN: namespaces `records` (categories, valences, types, routes, visit types, condition types, statuses, origin lines, timeline empty states, conflict dialog, delete dialog, booster titles, echinococcus warning, DISC-5) and `dashboard` (sections, empty state, quick actions, appointment question, course collapse, rabies slot); additions to `reminders.json`, `calendar.json` (kinds, managed items), `notifications.json` (`notifications.dose.due`), `email.json` (dose section with DISC-5), `errors.json` (new issue codes and read-only reasons), `common.json` (nav "Home"). The completeness check stays green (packages/shared/src/i18n/{fr,en}/*.json) (deps: none) → executor: frontend-developer · model: sonnet · test: packages/shared/src/i18n/completeness.test.ts
- [X] T007 [P] [NFR-013] IAM pre-check: confirm the boundary covers `api-records` (main table, `index/LSI1`, `index/LSI2`, SSM `api/cursor-hmac-key` and `api/email-hmac-key`, logs, X-Ray) without a change (budget 60/95 characters); confirm `notification-sweep` and `api-reminders` need no new action for the dose chain and the dashboard; confirm the CFN execution policies cover the new function, its permission, routes and integrations; confirm the maintainer read-only and operator policies need nothing. Record the result in docs/quality/005-health-records-dashboard/iam-precheck.md and, only if needed, draft the JSON changes (iam/*.json, iam/README.md) (deps: none) → executor: aws-iam-security-engineer · model: opus · test: iam size check, `aws accessanalyzer validate-policy` when available
- [X] T008 [P] [FR-042] [FR-066] [FR-078] [FR-080] [FR-073] [NFR-022] Design-system additions (props only, no inline styles): `StatusBadge` (icon + text label per status, never colour alone), `ConditionBadge` ("Active allergy: …"), `FilterChips` (toggle chips with `aria-pressed`), `WeekHeading` (week range label), `Disc5Notice` (DISC-5 block), `Skeleton` sizes for cards and lists (reserved space) (apps/web/src/components/ui/{StatusBadge,ConditionBadge,FilterChips,WeekHeading,Disc5Notice,Skeleton}.tsx, apps/web/src/styles/tokens.css) (deps: none) → executor: nextjs-ui-designer · model: sonnet · test: apps/web/src/components/ui/ui-005.test.tsx (axe)
- [X] T009 [P] Amendment notes: architecture §5 (health context Lambda `api-records`, dashboard route in `api-reminders`), §8.2 (FR-077 without the GSI2 `APPT#` job), §16 NFR-002/NFR-034 rows cite 005 (docs/architecture/architecture.md) (deps: none) → executor: technical-writer · model: haiku · test: none
- [X] T010 [P] [US-024] [US-025] [US-026] [FR-063] [FR-066] [FR-069] Pure record rules: `records/vaccination-status.ts` (CL-06), `records/rabies-classification.ts` (CL-04, `provisional: true`, RULE-RAB-4 reading only), `records/echinococcus.ts` (`echinococcusCountsForTravel`, CL-07) (packages/shared/src/records/{vaccination-status,rabies-classification,echinococcus}.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/records/{vaccination-status,rabies-classification,echinococcus}.test.ts (scenario dates of US-024/US-025 with an injected today, boundary at 30 days, ties by date then id)

## Wave 2: domain services

- [ ] T011 [US-024] [US-026] [US-029] [US-030] [FR-062] [FR-064] [FR-065] [FR-067] [FR-068] [FR-069] [FR-075] [FR-078] [FR-079] [FR-081] [FR-082] [FR-213] [NFR-034] Record domain (non-course, non-appointment parts): `records/repository.ts` (keys, LSI keys, `searchText`, version conditions, `ReturnValuesOnConditionCheckFailure: ALL_OLD`, ddb-errors mapping), `records/create.ts` (per category; two-step writes with replay healing D5), `records/update.ts` (per category; LSI and search rewrites), `records/delete.ts` (`reminders=cancel|keep`, `reminders_choice_required`, managed series removal, record last), `records/linked-series.ts` (booster and antiparasitic recurrence through the 004 `createSeries` internal API; deterministic ids), `records/view.ts` (origin, computed classification, warnings, `linkedReminders`, `documents: []`) (services/api/src/records/{repository,create,update,delete,linked-series,view}.ts) (deps: T003, T005, T010) → executor: backend-developer · model: sonnet · test: services/api/src/records/{repository,create,update,delete,linked-series,view}.test.ts, services/api/src/records/no-interpretation.test.ts (FR-079 static import check)
- [ ] T012 [P] [US-027] [FR-071] [FR-072] [FR-074] [NFR-034] Dose engine in the reminders context: `reminders/doses.ts` (`createDoseSeries`, `advanceDoseChain`, `reseedDoseChain`, `markPastDose`, `endDoseSeries`, `replaceDoseSeries`, `listDoses`), and kind branches in `reminders/occurrences.ts` (dose done/skip on the current or a past dose, `dose_in_future`, `dose_not_current`, one re-read when the chain moved; `managed_by_record` guards; internal close and reschedule for appointments), `reminders/series.ts` (guards on edit, split, cancel, delete; internal bypass for records), `reminders/view.ts` (kind-aware actions, record summary). All 004 tests stay green (services/api/src/reminders/{doses,occurrences,series,view}.ts) (deps: T003, T004, T005) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/{doses,doses-chain}.test.ts, services/api/src/reminders/{occurrences,occurrence-actions,series,view}.test.ts (extended)
- [ ] T013 [US-027] [US-028] [FR-071] [FR-072] [FR-073] [FR-076] [NFR-006] Notification pipeline for doses and appointments: `notifications/materialise.ts` (dose entries `L000` with the course channels, no follow-ups for managed kinds), `notifications/sender.ts` (dose-chain hook after `finalise`, registered by `registerDoseChain()`; dose params `dosageText`, titleKey `notifications.dose.due`), `notifications/templates.ts` (dose section: dosage verbatim + DISC-5, FR/EN; appointment wording), `notifications/sweep-handler.ts` (`registerDoseChain()` at load) (services/api/src/notifications/{materialise,sender,templates,sweep-handler}.ts) (deps: T004, T012 interface) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{materialise,sender,templates,sweep-handler}.test.ts (extended), services/api/src/notifications/scenarios/doses.test.ts
- [ ] T014 [US-027] [US-028] [FR-070] [FR-071] [FR-074] [FR-076] [FR-077] Courses and appointments: `records/courses.ts` (course create through `createDoseSeries`, edit rules of CL-08 incl. `course_has_recorded_doses` and `use_stop`, `stop`, doses list AP-15, repair of a missing dose series), `records/appointments.ts` (plan with the `kind = 'appointment'` series, reschedule through the internal 004 reschedule, `complete` with prefilled fields, `cancel`, `appointment_not_planned`, `appointment_not_due`, `date_in_past`) (services/api/src/records/{courses,appointments}.ts) (deps: T011, T012) → executor: backend-developer · model: sonnet · test: services/api/src/records/{courses,appointments}.test.ts
- [ ] T015 [P] [US-018] [US-030] [FR-042] [FR-080] [FR-213] [NFR-002] Web data layer, routes and fixtures: TanStack Query hooks (`api/records.ts`, `api/dashboard.ts`: `If-Match`, one `Idempotency-Key` per submission, 409 conflict surfaced with `details.current`), lazy routes `dashboard` (`/app` index, replacing `AppPlaceholder`) and `records` (`/app/pets/:petId/records`, `/records/new`, `/records/:recordId`, `/records/:recordId/edit`), `/app/imports/new` → `ImportComingSoon` (OQ-13), nav "Home"; remove the 004 flag `VITE_FEATURE_RECORDS` (`recordsAvailable()` and its tests); **default handlers** for `/v1/dashboard`, `/v1/pets/*/records*` and `/v1/pets/*/health-status` in `tests/e2e/fixtures` so every older spec gets an empty dashboard and empty records (apps/web/src/api/{records,dashboard}.ts, apps/web/src/dashboard/routes.ts, apps/web/src/records/routes.ts, apps/web/src/app/routes.tsx, apps/web/src/app/Layout.tsx, apps/web/src/pages/ImportComingSoon.tsx, apps/web/src/calendar/components/DetailPanel.tsx (flag only), tests/e2e/fixtures/{health-api,dashboard-api,screens}.ts) (deps: T005, T006) → executor: frontend-developer · model: sonnet · test: apps/web/src/api/{records,dashboard}.test.ts, apps/web/src/app/routes.test.tsx, apps/web/src/calendar/components/DetailPanel.test.tsx (flag removed)

## Wave 3: handlers, reads and screens

- [ ] T016 [P] [US-024] [US-029] [US-030] [FR-066] [FR-078] [FR-080] [NFR-001] [NFR-010] Timeline and health status: `records/timeline.ts` (query plan D9: LSI2 for one category, LSI1 + filter otherwise, per-word `contains` on `searchText`, newest first, page 50, signed cursor bound to pet, filters and caller, `INVALID_CURSOR`), `records/health-status.ts` (005-C: vaccination status, active conditions ordered per CL-11, active courses with next dose, `rabies: { status: 'unknown' }`) (services/api/src/records/{timeline,health-status}.ts) (deps: T010, T011) → executor: backend-developer · model: sonnet · test: services/api/src/records/{timeline,health-status}.test.ts (30-record fixture: "Nobivac" in 2025, accents, quotes and `%` as plain text, empty result, cursor tampering)
- [ ] T017 [P] [US-018] [US-019] [FR-042] [FR-043] [FR-044] [FR-045] [FR-076] [FR-071] [FR-084] [NFR-001] [NFR-023] Dashboard and calendar kinds: `reminders/dashboard.ts` (AP-18 refined: 4 parallel GSI1 queries, composition of data-model §5.3, ISO weeks in the owner's zone, collapsed courses, today's doses, past appointments with their actions, `hasArchivedPets`, no `trips`/`imports`), `GET /v1/dashboard` in `reminders/handler.ts`, `reminders/calendar.ts` (kinds `appointment` and `dose`, dose expansion skipping stored seqs in range, optional `recordId`, `dosageText`) (services/api/src/reminders/{dashboard,calendar,handler}.ts) (deps: T004, T012) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/{dashboard,calendar,handler}.test.ts (Pacific/Auckland week start, archived pet dropped, snoozed overdue kept, course counted once)
- [ ] T018 [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [US-030] [FR-082] [FR-213] [NFR-010] [NFR-011] Router of `api-records`: 10 routes with the `route()` options (auth, `health-write-sub` rate scope on writes, `If-Match`, `Idempotency-Key`), session guard, `loadOwnedPet`, 404 on a record of another pet, `registerRecordHooks()` and `initRateLimitDeps()` at load; one-argument handler (services/api/src/records/{handler,rate-limits}.ts) (deps: T011, T014, T016) → executor: backend-developer · model: sonnet · test: services/api/src/records/handler.test.ts, services/api/src/records/log-hygiene.test.ts (CL-21: no record text in any log line)
- [ ] T019 [P] [FR-024] [FR-055] [FR-099] [NFR-019] [NFR-020] Registry, export, purge and pet status with 005 items: export fixtures (every record category, dose and appointment series and occurrences; `searchText` and index keys dropped from the export), pet purge with records, a dose series, a planned appointment and dose entries, the 004 pet-status listener cancelling dose and appointment series (CL-24) (services/api/src/account/export-worker.test.ts, services/api/src/pets/pet-purge-worker.test.ts, services/api/src/reminders/listeners/pet-status.test.ts) (deps: T003, T011, T012) → executor: test-writer · model: sonnet · test: the listed files
- [ ] T020 [P] [US-018] [US-019] [FR-042] [FR-043] [FR-044] [FR-045] [NFR-002] [NFR-022] [NFR-024] DashboardPage: sections of CL-17 (Needs attention with quick actions and focus management, pet cards with `PetAvatar`, rabies slot, overdue count and next 3, next 30 days by week, collapsed courses), empty state with the two actions and the archived-pets link, reserved `DashboardSection` slots `trips` and `imports` that render nothing when absent, skeletons with the final size, `minmax(0, 1fr)` grids, DISC-1 footer; data from `GET /v1/dashboard` and `GET /v1/pets` in parallel (apps/web/src/dashboard/DashboardPage.tsx, apps/web/src/dashboard/components/{PetCard,NeedsAttentionList,UpcomingWeeks,QuickActions,DashboardSection,EmptyState}.tsx, apps/web/src/styles/dashboard.css) (deps: T008, T015) → executor: frontend-developer · model: sonnet · test: apps/web/src/dashboard/{DashboardPage,PetCard,NeedsAttentionList,UpcomingWeeks,DashboardSection}.test.tsx (axe; absent `trips`/`imports` render nothing)
- [ ] T021 [P] [US-030] [FR-080] [FR-081] [FR-082] [FR-213] [NFR-022] Timeline and record detail: `TimelinePage` (category chips, date range, search box, filters in the URL, pagination, "No record matches these filters" + "Clear filters", "No health record yet" + "Add a record"), `RecordDetailPage` (fields per category, `OriginLine`, linked reminders, edit, `DeleteRecordDialog` with the reminder question when needed), `ConflictDialog` (mine vs current, Reload, Overwrite, draft kept) used by every edit form (apps/web/src/records/{TimelinePage,RecordDetailPage}.tsx, apps/web/src/records/components/{ConflictDialog,DeleteRecordDialog,OriginLine}.tsx, apps/web/src/styles/records.css) (deps: T008, T015) → executor: frontend-developer · model: sonnet · test: apps/web/src/records/{TimelinePage,RecordDetailPage}.test.tsx, apps/web/src/records/components/{ConflictDialog,DeleteRecordDialog,OriginLine}.test.tsx
- [ ] T022 [P] [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [FR-062] [FR-063] [FR-064] [FR-065] [FR-067] [FR-068] [FR-069] [FR-070] [FR-073] [FR-075] [FR-076] [FR-078] [FR-093] Record forms: `RecordFormPage` (category picker, create and edit, `useFormDraft`, `useOfflineAwareSubmit`, server issues mapped to fields, future-date offers "Create a reminder" / "Plan an appointment" / "Record a past visit"), subforms `VaccinationFields` (species valence list, classification select with the computed hint), `BoosterProposal` (on by default per CL-05, leads 60/30/7 or 30/7), `AntiparasiticFields` (echinococcus only for dogs, required time/vet/clinic, owner warning), `RecurrenceFields` (empty by default, no suggestion; leads filtered by the interval), `MedicationFields` + `DoseScheduleEditor` (three kinds, DISC-5, dosage textarea untouched), `VisitFields`, `AppointmentFields` (default 1 day before), `ConditionFields` (partial "since"); the 004 prefill (`state.prefill`) without recurrence or booster when the prefill names an active recurring series (apps/web/src/records/RecordFormPage.tsx, apps/web/src/records/forms/*.tsx) (deps: T008, T015) → executor: frontend-developer · model: sonnet · test: apps/web/src/records/RecordFormPage.test.tsx, apps/web/src/records/forms/*.test.tsx
- [ ] T023 [US-027] [US-028] [US-029] [US-024] [FR-066] [FR-071] [FR-074] [FR-077] [FR-078] Course, appointment and profile sections: `DoseList` (dose states of CL-09, Given/Skipped with `Idempotency-Key`, "given at 08:14"), `StopCourseDialog`, `CompleteAppointmentDialog` (prefilled visit fields) and `CancelAppointment` action, plugged into `RecordDetailPage`; `PetProfilePage` additions of CL-19 (condition badges in the header, vaccination status, treatments in progress, latest records), each section with a reserved skeleton (apps/web/src/records/components/{DoseList,StopCourseDialog,CompleteAppointmentDialog}.tsx, apps/web/src/records/RecordDetailPage.tsx, apps/web/src/pets/PetProfilePage.tsx, apps/web/src/pets/components/{VaccinationStatus,ActiveConditions,ActiveCourses}.tsx) (deps: T008, T015, T021) → executor: frontend-developer · model: sonnet · test: apps/web/src/records/components/{DoseList,StopCourseDialog,CompleteAppointmentDialog}.test.tsx, apps/web/src/pets/PetProfilePage.test.tsx (extended), apps/web/src/pets/components/{VaccinationStatus,ActiveConditions,ActiveCourses}.test.tsx
- [ ] T024 [P] [US-028] [US-027] [FR-071] [FR-076] [FR-084] [FR-086] [FR-093] Calendar for appointments and doses: `CalendarItem` kinds (icons and labels, not draggable when managed), `useDragReschedule` (managed items refused), `DetailPanel` by kind (appointment: Open appointment, Snooze, Took place, Cancelled; dose: dosage verbatim + DISC-5, Given, Skipped, Open course; reminder: Open record whenever `recordId`), record prefill offer always on (apps/web/src/calendar/components/{CalendarItem,DetailPanel}.tsx, apps/web/src/calendar/useDragReschedule.ts) (deps: T015) → executor: frontend-developer · model: sonnet · test: apps/web/src/calendar/components/DetailPanel.test.tsx, apps/web/src/calendar/useDragReschedule.test.tsx, apps/web/src/calendar/CalendarPage.test.tsx (extended)

## Wave 4: wiring, infrastructure, CI and depth tests

- [ ] T025 [P] [NFR-001] [NFR-011] [NFR-013] Api stack: `api-records` (512 MB, 10 s, active tracing) with its 10 routes and grants (plan table: table, `index/LSI1`, `index/LSI2`; SSM cursor and email HMAC keys; no S3, KMS, SES or Cognito), `GET /v1/dashboard` on `api-reminders` (no new grant), output `RecordsApiFunctionName`; observability widgets only (no alarm). Infra tests: routes, `expectSsmRead(api-records, …)`, no S3/KMS grant on `api-reminders`, every route on the JWT authorizer (infra/lib/stacks/{api,observability}-stack.ts, infra/test/**) (deps: T007, T017, T018) → executor: aws-infrastructure-engineer · model: sonnet · test: infra/test/api-stack.test.ts, infra/test/ssm-grants.test.ts, infra/test/stacks/observability-stack.test.ts
- [ ] T026 [P] [NFR-002] [NFR-032] CI and smoke: `lighthouserc.json` adds `/app` (dashboard, mocked) and `/app/pets/<fixture-id>/records`; `tests/smoke/records.smoke.test.ts` (`GET /v1/dashboard` and `GET /v1/pets/<any>/records` without a token → 401, ≤ 2 min); confirm `infra/scripts/check-bundles.mjs` imports `api-records` and asserts the `registerRecordHooks`, `registerDoseChain` and `initRateLimitDeps` markers (lighthouserc.json, tests/smoke/records.smoke.test.ts, infra/scripts/check-bundles.mjs) (deps: T025) → executor: cicd-github-actions-engineer · model: haiku · test: the smoke test, a local run of check-bundles against `cdk.out`
- [ ] T027 [NFR-013] IAM reconciliation after synth: the boundary against every synthesized role (`api-records` new; `api-reminders`, `notification-sweep` unchanged); CFN policies; maintainer policies; size table re-measured and changelog in iam/README.md (iam/*.json, iam/README.md) (deps: T025) → executor: aws-iam-security-engineer · model: opus · test: iam size check, Access Analyzer validation when available
- [ ] T028 [P] [NFR-022] [NFR-024] Visual and accessibility pass on the 005 screens at 320 px, 768 px and desktop: status labels and icons, condition badges, focus after quick actions, dialogs (conflict, delete, stop, complete), 44 px targets, reduced motion, `minmax(0, 1fr)` grids, no inline styles; screenshots in docs/quality/005-health-records-dashboard/visual/ (apps/web/src/dashboard/**, apps/web/src/records/**, apps/web/src/pets/**, apps/web/src/styles/{dashboard,records}.css) (deps: T020, T021, T022, T023, T024) → executor: nextjs-ui-designer · model: sonnet · test: the component tests of T020 to T024 (axe)
- [ ] T029 [P] [US-027] [US-030] [FR-071] [FR-072] [FR-074] [FR-213] [NFR-023] [NFR-034] Depth suite across modules: dose course end to end (create → current dose → entry slot → sweep → chain step → next entry) on Europe/Paris 2027-03-28 and 2027-10-31 at 02:30; every 8 h across midnight; weekdays; a user "Given" racing the chain step; two devices marking the same dose; stop with a recorded later dose refused; natural end; re-seed after a stale chain; record create crash between the two steps healed by replay; two concurrent PATCHes (one 409 with current); the full 004 depth suite (`notifications/scenarios/*`) re-run unchanged as the regression gate (R-1) (services/api/src/records/scenarios/*.test.ts, services/api/src/notifications/scenarios/doses.test.ts) (deps: T012, T013, T014) → executor: test-writer · model: sonnet · test: services/api/src/records/scenarios/{doses-dst,dose-races,course-lifecycle,two-step-replay,concurrent-edit}.test.ts

## Wave 5: verification

- [ ] T030 [P] [NFR-010] [NFR-032] Contract and cross-account: `tests/contract/openapi-005.test.ts` (Zod against OpenAPI for every 005 schema and the 004 additions, router against contract for the 10 `api-records` routes and the dashboard route, every refine code in the contract); the cross-account registry gains the 11 routes and the dose and appointment branches of the 004 occurrence routes (user B gets 404 on user A's records, timeline, health status, doses and record actions; user B's dashboard never lists user A's items) (tests/contract/openapi-005.test.ts, tests/acceptance/cross-account/registry.ts) (deps: T018, T025) → executor: test-writer · model: sonnet · test: the listed files
- [ ] T031 [P] [US-018] [US-019] [US-024] [US-026] [US-027] [US-028] [US-029] [US-030] [FR-042] [FR-043] [FR-044] [FR-045] [FR-066] [FR-073] [FR-080] [FR-081] [FR-082] [FR-213] [NFR-002] [NFR-022] [NFR-024] Playwright on the mocked network: dashboard (cards, needs attention, quick actions, weeks, empty state, CLS ≤ 0.1 with 3 pets and 20 items), record forms per category (booster proposal, recurrence empty, echinococcus rules, dose schedule, future-date offers), timeline filters and search with the empty result, origin lines (manual and an `ai-import` fixture), delete with the reminder question, conflict dialog (reload and overwrite), course doses and stop, appointment question yes/no, calendar re-runs (US-031 items, US-032 open record, US-034 done → record form), axe at 320 px and desktop in FR and EN. Then run the **full** Playwright suite (all projects available locally) and record the result in docs/quality/005-health-records-dashboard/e2e-full-run.md (tests/e2e/{dashboard,records,record-forms,courses}.spec.ts, tests/e2e/fixtures/health-api.ts) (deps: T020, T021, T022, T023, T024) → executor: test-writer · model: sonnet · test: the listed files + full suite
- [ ] T032 [US-018] [US-019] [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [US-030] [FR-042..FR-045] [FR-062..FR-082] [FR-213] [NFR-001] [NFR-032] Dev acceptance suites (`RUN_ACCEPTANCE=1`): helpers reuse the 004 main user and find or create pets by fixed names (2 dogs "Rex"/"Max", 1 cat "Mina", 1 ferret "Furet"; **no pet deletion**), user B for US-019; dates relative to today (CL-26); records created per suite and deleted at the end; reminder-creating calls paced ≥ 3 s; GSI reads polled ≤ 10 s; dose notifications through the 004 sweep test mode (`asOf`, `onlySub`, `slots`, `capture`), the dose email part tagged `[ENV-BLOCKED: OQ-1]`; US-022 deceased re-run with "Mina" (then reactivated); route timings recorded for SC-005-003 (tests/acceptance/records/{helpers,us-018,us-019,us-024,us-025,us-026,us-027,us-028,us-029,us-030,reruns}.acceptance.test.ts) (deps: T025, T026) → executor: test-writer · model: sonnet · test: the listed files
- [ ] T033 [P] Code review of the whole slice (ddb-errors usage, reserved words, no Scan, no deny caching, Id26, idempotency and two-step healing, dose chain conditions, 004 regressions, explicit registrations, one-argument handlers, no inline styles, no storage, log hygiene) (docs/quality/005-health-records-dashboard/code-review.md) (deps: T025 to T032) → executor: code-reviewer · model: opus · test: none
- [ ] T034 [P] Spec compliance review against checklists/requirements.md, including the extension points (FR-046, FR-047), the provisional classifier label and the re-run scenarios (docs/quality/005-health-records-dashboard/spec-compliance.md) (deps: T025 to T032) → executor: spec-compliance-reviewer · model: opus · test: none
- [ ] T035 [P] [NFR-009] [NFR-010] [NFR-013] [NFR-014] Security review: access control on the 11 routes and the occurrence branches (404 rules, record of another pet), input validation (strict schemas, search text as data, dosage text stored verbatim but rendered safely), health content in logs and emails (dose emails carry the dosage by FR-073: confirm nothing else), least privilege of `api-records` (docs/quality/005-health-records-dashboard/security-review.md) (deps: T027, T030) → executor: aws-iam-security-engineer · model: opus · test: none

## Wave 6: release of the slice

- [ ] T036 [P] Runbook: dose chain behaviour after a sweep outage of more than 24 h (doses still shown, re-seed on the next course action, the repair action), how to read `DoseChainAdvanced` outcomes (docs/runbooks/notifications.md) (deps: T013) → executor: technical-writer · model: haiku · test: none
- [ ] T037 Open the PR, wait for green CI, merge to main (auto-deploy dev) (deps: T033, T034, T035 all passing) → executor: MAIN · model: n/a · test: CI
- [ ] T038 Dev run: 005 acceptance, smoke, cross-account and the 004/003 regression suites on dev after deploy (plan sign-ups: ≤ 2 for the whole run; check the Cognito email cap first); record the results and the Step Functions executions started (expected 0 from 005) (docs/quality/005-health-records-dashboard/dev-verification.md) (deps: T037) → executor: integration-tester · model: sonnet · test: T032 suites, T026 smoke
- [ ] T039 [US-018] [US-019] [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [US-030] QA acceptance against spec.md, the ENV-BLOCKED list with its unit and dev evidence, and the scenarios handed to 007, 009 and 010 (docs/quality/005-health-records-dashboard/qa-report.md) (deps: T038) → executor: qa-acceptance-tester · model: sonnet · test: none
- [ ] T040 [P] Traceability matrix: rows for FR-042 to FR-045, FR-062 to FR-082, FR-213, US-018, US-019, US-024 to US-030 and the re-runs, with test files, ENV-BLOCKED marks and the later-slice hand-offs (docs/quality/traceability-matrix.md) (deps: T039) → executor: technical-writer · model: haiku · test: none
- [ ] T041 [P] Mark the tasks and checklist items done after verifying each file exists and each test passes (specs/005-health-records-dashboard/{tasks.md,checklists/requirements.md}) (deps: T039) → executor: test-writer · model: haiku · test: none

## Dependencies

| Task | Depends on |
|---|---|
| T011 | T003, T005, T010 |
| T012 | T003, T004, T005 |
| T013 | T004, T012 (interface) |
| T014 | T011, T012 |
| T015 | T005, T006 |
| T016 | T010, T011 |
| T017 | T004, T012 |
| T018 | T011, T014, T016 |
| T019 | T003, T011, T012 |
| T020, T021, T022 | T008, T015 |
| T023 | T008, T015, T021 |
| T024 | T015 |
| T025 | T007, T017, T018 |
| T026, T027 | T025 |
| T028 | T020 to T024 |
| T029 | T012, T013, T014 |
| T030 | T018, T025 |
| T031 | T020 to T024 |
| T032 | T025, T026 |
| T033, T034 | T025 to T032 |
| T035 | T027, T030 |
| T036 | T013 |
| T037 | T033, T034, T035 |
| T038 | T037 |
| T039 | T038 |
| T040, T041 | T039 |

T002 (data model review) runs in Wave 1 next to T003 and T004. If T002 amends keys or attributes, T003 and T012 apply the amendment before their Wave 2 code depends on it.

**Critical path**: T004 → T012 → T014 → T018 → T025 → T026 → T032 → T033/T034 → T037 → T038 → T039.

## Executor summary

| Executor | Tasks | Count | Model |
|---|---|---|---|
| backend-developer | T003, T004, T005, T010, T011, T012, T013, T014, T016, T017, T018 | 11 | sonnet |
| frontend-developer | T006, T015, T020, T021, T022, T023, T024 | 7 | sonnet |
| nextjs-ui-designer | T008, T028 | 2 | sonnet |
| aws-infrastructure-engineer | T025 | 1 | sonnet |
| cicd-github-actions-engineer | T026 | 1 | haiku |
| aws-iam-security-engineer | T007, T027, T035 | 3 | opus |
| dynamodb-data-modeler | T002 | 1 | opus |
| test-writer | T019, T029, T030, T031, T032 (sonnet); T041 (haiku) | 6 | sonnet ×5, haiku ×1 |
| code-reviewer | T033 | 1 | opus |
| spec-compliance-reviewer | T034 | 1 | opus |
| integration-tester | T038 | 1 | sonnet |
| qa-acceptance-tester | T039 | 1 | sonnet |
| technical-writer | T009, T036, T040 | 3 | haiku |
| MAIN | T001 (done), T037 | 2 | n/a |
| **Total** | | **41** | sonnet 28 · opus 6 · haiku 5 · n/a 2 |

## Traceability

| Requirement | Tasks (implementation → tests) |
|---|---|
| FR-042 | T005, T017, T020 → T031, T032 (US-018); rabies value → 009 |
| FR-043 | T017, T020 → T031, T032 |
| FR-044 | T017, T020 → T031, T032 |
| FR-045 | T015, T020 → T031, T032 (US-019) |
| FR-046, FR-047 | extension points T005, T020 (absent fields render nothing) → T020 unit test; scenarios → 010, 007 |
| FR-062 | T003, T005, T011, T022 → T031, T032 (US-024) |
| FR-063 | T010, T011, T022 → T032 (US-025); validity explanation → 009 |
| FR-064 | T005, T011, T022 → T031, T032 |
| FR-065 | T011, T022 → T031, T032 |
| FR-066 | T010, T016, T023 → T031, T032 |
| FR-067 | T005, T011, T022 → T031, T032 (US-026) |
| FR-068 | T011, T022 → T031, T032 |
| FR-069 | T010, T011, T022 → T031, T032; travel checker → 010 |
| FR-070 | T004, T005, T014, T022 → T029, T031, T032 (US-027) |
| FR-071 | T004, T012, T013, T014, T023, T024 → T029, T031, T032 |
| FR-072 | T012, T013, T014 → T029, T032 [ENV-BLOCKED email receipt] |
| FR-073 | T005, T013, T022, T023 → T031, T032 |
| FR-074 | T012, T014, T023 → T029, T031, T032 |
| FR-075 | T011, T022 → T031, T032 (US-028) |
| FR-076 | T013, T014, T022, T024 → T031, T032 [ENV-BLOCKED email of the reminder] |
| FR-077 | T014, T017, T020, T023 → T031, T032 |
| FR-078 | T011, T016, T022, T023 → T031, T032 (US-029); health summary → 011 |
| FR-079 | T011 (static test) → T031 |
| FR-080 | T003, T016, T021 → T031, T032 (US-030) |
| FR-081 | T011, T021 → T031 (ai-import fixture), T032; real import → 007 |
| FR-082 | T011, T018, T021 → T030, T031, T032 |
| FR-213 | T011, T015, T021 → T029, T031, T032 |
| US-018, US-019, US-024 to US-030 | T032 (acceptance), T031 (UI), T039 (QA) |
| Re-runs US-022, US-031, US-032, US-034 | T019, T024 → T031, T032 |
| NFR-001 | T016, T017, T025 → T032 timings, T038 |
| NFR-002 | T015, T020, T026 → T031 (CLS), Lighthouse CI |
| NFR-009, NFR-013, NFR-014 | T007, T018, T025, T027 → T035 |
| NFR-010 | T018 → T030 |
| NFR-011 | T018 → T030 (429 on writes) |
| NFR-019, NFR-020 | T011, T019 → T032 |
| NFR-021 | T015 (no storage), T018 (logs) → T031, T035 |
| NFR-022, NFR-024 | T008, T020 to T024, T028 → T031 |
| NFR-023 | T004, T006, T017 → T029 |
| NFR-032 | T032, T040 |
| NFR-034 | T011, T012 → T029 |
