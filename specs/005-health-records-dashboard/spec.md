# Feature Specification: Health records and dashboard

**Feature Branch**: `005-health-records-dashboard`
**Created**: 2026-12-25
**Status**: Ready for implementation. There is no blocking product question and no owner cost decision (plan.md "Cost impact"). The non-blocking questions OQ-2 to OQ-15 in plan.md each have a default. Dose email delivery stays behind the existing owner gate OQ-1 (no SES sender on dev).
**Input**: Feature map row 5 (`docs/architecture/feature-map.md` v1.1, allocation rules 2, 3 and 5); product definition v1.1 (F-010, F-013 to F-018, the business data entities Health record, Vaccination, Medication course, Vet visit / appointment, Dose occurrence, Reminder, DISC-1, DISC-5); architecture v1.1 §5, §7, §8.2, §11, §16; global data model v1.7 (§3, §4.2, §5.2, §6 AP-07, AP-11 to AP-19, §9, §11, §12, §17); ADR-0002, ADR-0006, ADR-0012, ADR-0016. Also slices 000 to 004 as delivered: `services/api/src/{platform,pets,reminders,notifications}/*`, `packages/shared/src/{model/keys.ts,time/*,api/reminders.ts,pets/rule-params.ts}`, `apps/web/src/{calendar,pets,app}/*`, `infra/lib/stacks/api-stack.ts`. Finally, the orchestrator brief of 2026-12-25 and the 004 lessons (`docs/quality/004-reminders-calendar-email/{orchestrator-notes,dev-verification,qa-report}.md`, `.factory/state.json` follow-ups FU4-01 to FU4-08).

## Scope and traceability notes

- Slice 005 owns **26 FRs** and **9 USs** (feature map, per-slice table): FR-042 to FR-045, FR-062 to FR-082, FR-213, and US-018, US-019, US-024 to US-030. They are copied below **verbatim with their original IDs**. No FR or US is renumbered, and no new product ID is created. Refinements are clarifications `CL-xx` that cite the FR they detail.
- **Split feature F-010** (allocation rule 2): FR-042 to FR-045 are built here. **FR-046** (trips on the dashboard) belongs to **010** and **FR-047** (pending imports) to **007**. 005 specifies only their **extension points** (CL-17): optional response fields and reserved dashboard sections that render nothing while absent. The US-018 scenario "Trips and pending imports" runs in 007 (imports part) and 010 (trips part), not here.
- **FR-042 rabies badge** (allocation rule 5): the card shows a rabies status slot whose value is `unknown` until **009** delivers FR-154. 009 re-runs US-018 "Pet cards" for the rabies value.
- **Scenarios of earlier slices that 005 re-runs** (rule 3, binding):
  - **US-022 "Mark as deceased" (003)**, dashboard part: "she has no card on the dashboard" (same as US-018 "Archived pets hidden").
  - **US-031 "Items distinguishable" (004)** with appointment records and medication doses (004 spec line "005 re-runs it").
  - **US-032 "Detail panel" (004)**, the "open the related record" action (FR-086), now that records exist.
  - **US-034 "Done creates record and next occurrence" (004)**, the record-saving part (004 OQ-5). The `VITE_FEATURE_RECORDS` flag of 004 is removed.
  - **US-026's FR-058 part** ("Not available for cats") is run here (feature map rule 3: US-026 is owned by 005; FR-058 belongs to 003).
- **Scenarios that later slices complete** (rule 3):
  - FR-063 "the classification computed by the rabies rules (F-030)": 005 ships a **provisional** classifier (RULE-RAB-4 reading only, labelled provisional like `pets/rule-params.ts`) and shows its result. **009** replaces it with the rules engine and re-runs US-025, including "the validity explanation shows 'classification set by you'" inside the FR-154 explanation.
  - FR-069 "the travel checker MUST NOT count it": 005 stores the inputs and exposes the pure predicate `echinococcusCountsForTravel`. **010** re-runs US-026 "Owner-administered echinococcus" for the travel-checker part.
  - FR-062, FR-067, FR-070, FR-075 "linked documents" and FR-081 "link to the source document": documents arrive in **006**. 005 returns `documents: []` on every record (a field that is present from now on, so later fixtures do not break) and 006 fills it.
  - FR-075 and FR-076 "vet contact": contacts arrive in **006**. 005 stores free-text `vetName` and `clinic`; 006 adds the contact picker and `vetContactId`.
  - FR-081 "AI import with link to the import and source document": records with `origin = ai-import` are written by **007**. 005 builds the display and the schema, tests it with fixtures, and 007 re-runs US-030 "Origin shown" on real imports.
  - FR-078 "shown in the health summary": the summary PDF is **011** (F-036). 005 exposes the active conditions in `GET /v1/pets/{petId}/health-status`, which 011 reads.
- **ENVIRONMENT-BLOCKED by OQ-1** (no SES sender on dev, unchanged since 004): the inbox part of US-027 "Enable dose emails". Every step up to the SES call is verified on dev through the 004 sweep test mode (`capture`). See the table at the end.
- **Carry-overs from 000 to 004** (binding): ownership answers 404 (NFR-010). `loadOwnedPet` is never cached and is strongly consistent. Read-only pets answer 409 `RESOURCE_READ_ONLY`. Deterministic ids come from `Idempotency-Key`. Ids are `Id26`, never a strict ULID check. Condition-failure items are read only through `platform/ddb-errors.ts`. Never cache a deny. No `Scan`. No new browser storage. Lazy routes. The error model is `{ code, message, details? }`, with `params.code` wire codes on every refine. Other carry-overs: the signed cursor, the export and purge registry, the pet purge units, the `onPetStatusChanged` hook, `createSeries` (004 internal API), `writeEntries`/`replaceEntries`/`cancelEntries`, `useUserFormat()`, `useFormDraft`, `useOfflineAwareSubmit`, `Disc1Footer`.
- **Lessons from 004** (binding, plan D16 to D22): explicit registration in `sideEffects:false` bundles (no bare side-effect imports); Lambda handlers take one argument (or `(event, context)`); every change to shared shell, session or fixtures runs the **full** Playwright suite locally before the PR; lazy shell widgets reserve their space (CLS ≤ 0.1); grid layouts use `minmax(0, 1fr)` at 320 px; new fields on shared response schemas are **optional** or the e2e fixtures are updated in the same task; acceptance suites reuse users and pets and delete no pet; `expectAllCommandsSafe` on every new repository test; every foreign-id route goes into the cross-account registry.
- **NFRs verified here** (architecture §16): NFR-002 (dashboard web vitals, primary with 004 and 011), NFR-034 (FR-213 concurrent edits, primary with 004 and 007). Extended here: NFR-001, NFR-009, NFR-010, NFR-011, NFR-013, NFR-014, NFR-019, NFR-020, NFR-021, NFR-022, NFR-023, NFR-024, NFR-032.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-010 Dashboard** (FR-042 to FR-045; FR-046 → 010, FR-047 → 007)

- **FR-042** After sign-in, the system MUST show a dashboard with one card per active pet: photo, name, species, rabies validity status (F-030), the next 3 upcoming items and the number of overdue items.
- **FR-043** The dashboard MUST show a "Needs attention" list of overdue and due-today items across all pets, sorted by due date, with quick actions mark done, snooze and open.
- **FR-044** The dashboard MUST show the upcoming items of the next 30 days across all pets, grouped by week.
- **FR-045** When the user has no pet, the dashboard MUST show an onboarding empty state with two actions: "Add a pet" and "Import from a passport or document".

**F-013 Vaccinations**

- **FR-062** The system MUST allow the owner to record a vaccination: pet, vaccination date (required), valence(s) chosen from a species-specific list (dogs: rabies, distemper, hepatitis, parvovirus, leptospirosis, parainfluenza, kennel cough, Lyme disease, leishmaniasis, other; cats: rabies, panleukopenia, calicivirus, herpesvirus, feline leukaemia, chlamydia, other; ferrets: rabies, distemper, other), product name, manufacturer, batch number, vet or clinic, "valid from" and "valid until" dates as written by the vet, notes and linked documents.
- **FR-063** For a rabies vaccination, the system MUST allow indicating whether it is a primary vaccination (single dose, or first or second dose of a primary protocol) or a booster; when the user does not indicate it, the classification computed by the rabies rules (F-030) MUST be shown and MAY be overridden, the override being shown in the validity explanation.
- **FR-064** The system MUST reject a vaccination date in the future (planned vaccinations are reminders or appointments) and a "valid until" date that is not after the vaccination date.
- **FR-065** When a "valid until" date is recorded, the system MUST propose, at save time, a booster reminder due on that date with default lead times (rabies: 60, 30 and 7 days; other valences: 30 and 7 days); the proposal is on by default and the owner can change or decline it.
- **FR-066** The system MUST show a vaccination status per valence on the pet profile: up to date, expiring within 30 days, expired, or "no end date recorded".

**F-014 Antiparasitic treatments**

- **FR-067** The system MUST allow the owner to record an antiparasitic treatment: type (internal/dewormer, external/flea-tick, combined, or echinococcus treatment for dogs), product name, date (and time, required for echinococcus treatment), administered by (owner or vet), vet name and clinic (required for echinococcus treatment), notes and linked documents.
- **FR-068** The system MUST allow the owner to attach an optional recurrence that they define (every N days, weeks or months), which creates a recurring reminder; the system MUST NOT suggest or pre-fill a clinical interval.
- **FR-069** When an echinococcus treatment is recorded as administered by the owner, the system MUST warn that only a treatment administered and recorded in the passport by a vet counts for travel, and the travel checker MUST NOT count it.

**F-015 Medication and treatment courses**

- **FR-070** The system MUST allow the owner to record a medication course as prescribed: medication name, dosage exactly as written (free text), route (optional list: oral, topical, injection, eye, ear, other), schedule (N times per day at given times, or every N hours, or on given weekdays), start date, end date or duration in days or "ongoing", prescriber, linked prescription document and notes.
- **FR-071** The system MUST generate dose occurrences in the calendar from the schedule and allow each dose to be marked given or skipped, with the timestamp recorded.
- **FR-072** Email reminders for individual doses MUST be off by default and MAY be enabled per course; in-app dose reminders MUST always be shown.
- **FR-073** The system MUST NOT calculate, suggest, validate or modify a dosage; it MUST display the dosage text exactly as entered or confirmed, together with DISC-5.
- **FR-074** The system MUST end a course at its end date, and MUST allow the owner to stop a course early, recording the stop date and an optional reason; future doses are then removed.

**F-016 Vet visits, check-ups, procedures and appointments**

- **FR-075** The system MUST allow the owner to record a past vet visit: date, type (check-up, consultation, emergency, surgery or procedure, dental, test or lab, other), reason (free text), vet contact, notes and linked documents.
- **FR-076** The system MUST allow the owner to plan a future appointment (date, time, vet contact, reason) that appears in the calendar with a default reminder 1 day before.
- **FR-077** After an appointment's date has passed, the system MUST ask the owner to complete it (convert it into a visit record, pre-filled) or mark it as cancelled.

**F-017 Allergies and known conditions**

- **FR-078** The system MUST allow the owner to record allergies, intolerances and known conditions: name (free text), type (allergy, intolerance, chronic condition, other), since date, status (active or resolved) and notes; active items MUST be shown prominently on the pet profile and in the health summary.
- **FR-079** The system MUST NOT interpret, link or suggest anything from these entries (no drug-interaction or diagnosis logic).

**F-018 Health timeline and record management**

- **FR-080** The system MUST show a chronological timeline of all records of a pet, filterable by category and date range and searchable by text (product name, reason, notes).
- **FR-081** Each record MUST show its origin (manual entry, or AI import with link to the import and source document), creation and last-modification dates.
- **FR-082** The system MUST allow editing and deleting records; deletion MUST require confirmation, and deleting a record linked to future reminders MUST ask whether to cancel them.
- **FR-213** The system MUST detect that a record was modified elsewhere (another device or session) since the user opened it and, on save, show the conflict and let the user reload or overwrite, without silently losing either version.

Cited but owned elsewhere: **FR-046** (010) and **FR-047** (007): dashboard extension points only. **FR-054**, **FR-055** and **FR-058** (003): pet status, deletion and species-specific features. **FR-084**, **FR-086**, **FR-090** to **FR-099**, **FR-101**, **FR-107** (004): the calendar, reminders and the notification pipeline that doses and appointments plug into. **FR-154** (009): the rabies status value on the card. **FR-039** (001): offline behaviour of the new screens.

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-002** On a mid-range phone over 4G, the dashboard MUST reach Largest Contentful Paint ≤ 2.5 s (p75), Interaction to Next Paint ≤ 200 ms and Cumulative Layout Shift ≤ 0.1; calendar month view with 200 items MUST render in ≤ 1 s.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-019** Data subject rights MUST be honoured: access and portability through export (FR-020, legal limit 1 month, target 24 h), erasure (FR-023, ≤ 30 days), rectification by in-app editing, and a privacy contact address in the Privacy Policy answered within 1 month.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-034** Concurrency: simultaneous actions from several devices MUST never create duplicates or lose updates (FR-093, FR-213, FR-214).

---

## User Scenarios & Testing _(mandatory)_

Scenarios are copied from the product definition with their IDs. Scenarios marked _(005 refinement)_ add testable detail from the clarifications below and do not change the meaning. **Fixed dates** in the copied scenarios ("today is 2026-11-28") are run with dates relative to the real today on dev, and with an injected clock in unit and e2e tests (CL-26).

### US-018 - One screen for what is due and overdue (Priority: P1)

As Marc, I want one screen showing what is due and overdue for all my pets, so that I know what to do today. _(FR-042, FR-043, FR-044, FR-046, FR-047)_

**Why this priority**: the dashboard is the signed-in home (`/app`) and the entry to the core loop.

**Independent Test**: on dev, one reused user with 2 dogs and 1 cat, reminders due yesterday and today, a course and an appointment; open `/app` on desktop and at 320 px. Suites: `tests/acceptance/records/us-018.acceptance.test.ts`, `tests/e2e/dashboard.spec.ts`.

```gherkin
Scenario: Pet cards [FR-042]
  Given I have 2 dogs and 1 cat
  When I open the dashboard
  Then I see 3 cards with photo, name, species, rabies status, next 3 items and overdue count

Scenario: Needs attention and quick action [FR-043]
  Given Rex's deworming was due yesterday and Mina's flea treatment is due today
  Then both appear under "Needs attention", oldest first
  When I tap "Done" on Rex's deworming
  Then it disappears from the list and the next occurrence is scheduled

Scenario: Next 30 days [FR-044]
  Then items due in the next 30 days are listed grouped by week

Scenario: Trips and pending imports [FR-046, FR-047]
  Given a trip to Ireland on 2026-12-20 with status "Action needed" and an import ready for review
  Then the dashboard shows the trip with "Action needed" and the import with "Review now" and its deletion date

Scenario: Archived pets hidden [FR-042]
  Given my cat is marked "deceased"
  Then she has no card on the dashboard
```

"Trips and pending imports" is **not run in 005**: 007 runs the import part (FR-047) and 010 the trip part (FR-046). 005 runs a unit test that the dashboard renders nothing (no empty section, no layout shift) while `trips` and `imports` are absent (CL-17). "Pet cards" runs with the rabies status `unknown` (rule 5); 009 re-runs it with the computed value.

Refinements _(005)_:

```gherkin
Scenario: Snooze from the dashboard keeps it in Needs attention [FR-043] (CL-16)
  Given Rex's deworming is overdue
  When I snooze it 1 day from the dashboard
  Then it stays under "Needs attention" as overdue, marked "snoozed until <tomorrow>"

Scenario: Open from the dashboard [FR-043] (CL-17)
  When I tap "Open" on an item
  Then the calendar detail panel of that occurrence opens (or the record, for an appointment)

Scenario: Today's doses [FR-043] [FR-071] (CL-16)
  Given Rex's course has doses today at 08:00 and 20:00 and the 08:00 dose is not recorded
  Then "Needs attention" lists both doses of today with "Given" and "Skipped" actions
  And unrecorded doses of earlier days are not listed

Scenario: Courses collapsed in the upcoming list [FR-042] [FR-044] (CL-16, OQ-6)
  Given a twice-daily course for 10 days
  Then Rex's card counts the course as one upcoming item "next dose <date time>"
  And each week of the 30-day list shows the course once with its dose count for that week

Scenario: Appointment to confirm [FR-043] [FR-077] (CL-10)
  Given an appointment dated yesterday that is still planned
  Then it is listed under "Needs attention" with "Did this appointment take place?" and the actions "Yes" and "No"

Scenario: Week grouping in my zone [FR-044] [NFR-023] (CL-16)
  Given my time zone is Pacific/Auckland
  Then weeks start on Monday in my zone and "today" is my local date
```

### US-019 - Guided to my first pet (Priority: P1)

As a new user, I want to be guided to my first pet, so that I get value immediately. _(FR-045)_

**Independent Test**: the reused acceptance user B (no pet) opens `/app`. Suites: `tests/acceptance/records/us-019.acceptance.test.ts` (API: `pets: []`), `tests/e2e/dashboard.spec.ts`.

```gherkin
Scenario: Empty state [FR-045]
  Given I have no pet
  When I open the dashboard
  Then I see "Add a pet" and "Import from a passport or document"
  And no empty lists or errors are shown
```

Refinements _(005)_:

```gherkin
Scenario: Import action before 007 [FR-045] (CL-17, OQ-13)
  When I choose "Import from a passport or document"
  Then the import route opens a "coming soon" page with a link back to "Add a pet"

Scenario: Only archived pets [FR-045] (CL-17)
  Given my only pet is marked "rehomed"
  Then I see the empty state with a link to my archived pets
```

### US-024 - Record vaccinations with their validity (Priority: P1)

As an owner, I want to record vaccinations with their validity, so that I see what is up to date and get booster reminders. _(FR-062, FR-064, FR-065, FR-066)_

**Independent Test**: on dev, record vaccinations for a reused dog and a reused ferret, decline and accept the booster, read the status per valence. Unit: `packages/shared/src/records/{valences,vaccination-status}.test.ts`, `services/api/src/records/records.test.ts`. Acceptance: `tests/acceptance/records/us-024.acceptance.test.ts`.

```gherkin
Scenario: Record a vaccination [FR-062, FR-065]
  When I record for Rex a "distemper, hepatitis, parvovirus, leptospirosis" vaccination on 2026-03-01, valid until 2027-03-01, batch "A123"
  Then the record is saved
  And a booster reminder due 2027-03-01 with lead times 30 and 7 days is proposed, enabled by default

Scenario: Decline the reminder [FR-065]
  When I untick the booster reminder before saving
  Then the record is saved without reminder

Scenario: Future date rejected [FR-064]
  When I enter a vaccination date of 2026-12-15 (today is 2026-11-28)
  Then the record is rejected and I am offered to create a reminder or appointment instead

Scenario: Inconsistent validity [FR-064]
  When "valid until" is before the vaccination date
  Then the record is rejected

Scenario: Status per valence [FR-066]
  Given leptospirosis valid until 2026-12-10 and rabies valid until 2026-10-01
  Then the profile shows leptospirosis "expires in 12 days" and rabies "expired"

Scenario: Species lists [FR-062]
  Given I record a vaccination for a ferret
  Then the valence list offers only rabies, distemper and other
```

Refinements _(005)_:

```gherkin
Scenario: Rabies booster lead times [FR-065] (CL-05)
  When I record a rabies vaccination valid until a future date
  Then the proposed booster reminder has lead times 60, 30 and 7 days

Scenario: Booster saved with the record [FR-065] (CL-05)
  When I keep the booster proposal and save
  Then the reminder appears in the calendar on the "valid until" date, linked to the record ("Open record")

Scenario: Valence not allowed for the species [FR-062] (CL-03)
  When the API receives "leishmaniasis" for a cat
  Then it answers 400 with issue "valence_not_for_species" on that valence

Scenario: Valid until equal to the date [FR-064] (CL-03)
  When "valid until" equals the vaccination date
  Then the record is rejected with issue "valid_until_not_after_date"

Scenario: No end date recorded [FR-066] (CL-06)
  Given a parvovirus vaccination without "valid until"
  Then parvovirus shows "no end date recorded"

Scenario: Latest vaccination wins per valence [FR-066] (CL-06)
  Given rabies valid until 2026-10-01 and a later rabies vaccination valid until 2029-10-01
  Then rabies shows "up to date"
```

### US-025 - Primary vaccination or booster (Priority: P2)

As Claire, I want to record whether a rabies injection was a primary vaccination or a booster, so that travel validity is computed correctly. _(FR-063)_

**Independent Test**: unit `packages/shared/src/records/rabies-classification.test.ts`; acceptance `tests/acceptance/records/us-025.acceptance.test.ts`.

```gherkin
Scenario: Classification computed and shown [FR-063]
  Given Rex has a rabies vaccination on 2025-03-01 valid until 2026-03-01
  When I record a rabies vaccination on 2026-02-20 without classification
  Then it is shown as "booster (computed)"

Scenario: User override [FR-063]
  When I mark it as "primary, dose 1 of 2"
  Then the validity explanation shows "classification set by you"
```

005 runs both scenarios on the record view: the classification label shows "booster (computed)", and after the override, "primary, dose 1 of 2 · classification set by you". The full validity explanation (FR-154) is 009, which re-runs "User override" inside it (OQ-3).

Refinements _(005)_:

```gherkin
Scenario: Late injection is a new primary [FR-063] (CL-04)
  Given Rex has a rabies vaccination valid until 2026-03-01
  When I record a rabies vaccination on 2026-03-05 without classification
  Then it is shown as "primary (computed)"

Scenario: Previous validity unknown [FR-063] (CL-04)
  Given the previous rabies vaccination has no "valid until"
  Then the new one is shown as "classification unknown (computed)" with the prompt to enter the previous "valid until"

Scenario: Classification only for rabies [FR-063] (CL-04)
  When the API receives a classification on a vaccination without the rabies valence
  Then it answers 400 with issue "classification_not_rabies"
```

### US-026 - Flea and worm treatments with my own schedule (Priority: P1)

As Marc, I want to log flea and worm treatments with my own schedule, so that I am reminded on time. _(FR-067, FR-068, FR-069)_

**Independent Test**: unit `services/api/src/records/records.test.ts`, `packages/shared/src/records/echinococcus.test.ts`; acceptance `tests/acceptance/records/us-026.acceptance.test.ts`.

```gherkin
Scenario: Log external treatment with recurrence [FR-067, FR-068]
  When I record for Rex a flea-tick product on 2026-11-01, administered by owner, repeat every 1 month
  Then the record is saved and a recurring reminder is created starting 2026-12-01

Scenario: No suggested interval [FR-068]
  When I open the recurrence field
  Then it is empty and no interval is suggested

Scenario: Echinococcus requires time and vet [FR-067]
  When I record an echinococcus treatment without time or vet
  Then the record is rejected with both fields flagged

Scenario: Owner-administered echinococcus [FR-069]
  When I record an echinococcus treatment administered by the owner
  Then I see a warning that it will not count for travel
  And the travel checker does not count it

Scenario: Not available for cats [FR-058, FR-067]
  Given a cat
  Then "echinococcus treatment" is not offered as a type
```

"And the travel checker does not count it": 005 asserts `echinococcusCountsForTravel(record) === false` and the stored `administeredBy = owner`; 010 re-runs it in the checker.

Refinements _(005)_:

```gherkin
Scenario: Echinococcus refused for a cat by the API [FR-058] [FR-067] (CL-07)
  When the API receives type "echinococcus" for a cat or a ferret
  Then it answers 400 with issue "type_not_for_species"

Scenario: Recurrence lead times must fit the interval [FR-068] (CL-07)
  When I choose "every 1 month" and a 60-day lead time
  Then the record is rejected with issue "lead_exceeds_interval" and nothing is saved

Scenario: Echinococcus by a vet counts [FR-069] (CL-07)
  When I record an echinococcus treatment by a vet with date, time, vet name and clinic
  Then no warning is shown
```

### US-027 - Prescribed course and dose ticking (Priority: P1)

As Marc, I want to record my dog's prescribed course and tick doses, so that I never miss or double a dose. _(FR-070, FR-071, FR-072, FR-073, FR-074)_

**Independent Test**: unit `packages/shared/src/time/doses.test.ts`, `services/api/src/reminders/doses.test.ts`, `services/api/src/records/courses.test.ts`, `services/api/src/notifications/scenarios/doses.test.ts`; acceptance `tests/acceptance/records/us-027.acceptance.test.ts` (sweep in dev test mode with `capture`); e2e `tests/e2e/courses.spec.ts`.

```gherkin
Scenario: Record a 10-day course [FR-070, FR-071]
  When I record "Amoxicilline", dosage "1 comprimé matin et soir", twice a day at 08:00 and 20:00, from 2026-11-28 for 10 days
  Then 20 dose occurrences appear in the calendar
  And email reminders for doses are off

Scenario: Mark a dose [FR-071]
  When I mark the 08:00 dose of 2026-11-29 as given
  Then it is shown as given with the time I marked it

Scenario: Dosage shown verbatim [FR-073]
  Then every screen and reminder shows "1 comprimé matin et soir" exactly, with DISC-5
  And no field computes or suggests a dose

Scenario: Enable dose emails [FR-072]
  When I enable email for this course
  Then I receive an email at each dose time

Scenario: Stop early [FR-074]
  When I stop the course on 2026-12-02 with reason "vet decision"
  Then doses after that date are removed and the course shows "stopped 02/12/2026"

Scenario: Invalid schedule [FR-070]
  When the end date is before the start date
  Then the course is rejected
```

"Enable dose emails": the inbox part is **[ENV-BLOCKED: OQ-1]**. On dev, the acceptance suite asserts that the dose entry carries the `email` channel after the switch, and that the sweep test mode renders one email per dose slot with the dosage text verbatim and DISC-5.

Refinements _(005)_:

```gherkin
Scenario: In-app dose reminder always [FR-072] (CL-09)
  Given email for the course is off
  When a dose time is reached
  Then an in-app notification is created for that dose and no email is planned

Scenario: Every N hours across midnight [FR-070] [NFR-023] (CL-08)
  When I record a course every 8 hours from 2026-11-28 at 22:00 for 2 days
  Then the doses are 22:00, 06:00, 14:00, 22:00, 06:00, 14:00 local time, starting 2026-11-28

Scenario: Given weekdays [FR-070] (CL-08)
  When I record a course on Monday and Thursday at 09:00, ongoing
  Then doses appear every Monday and Thursday at 09:00 until I stop the course

Scenario: Dose time on a DST change [FR-071] [NFR-023] (CL-09)
  Given my zone is Europe/Paris and a dose at 02:30 on 2027-03-28
  Then its in-app reminder is planned at 03:30 CEST (time moved forward by the gap)

Scenario: A past dose can be recorded later [FR-071] (CL-09)
  Given yesterday's 20:00 dose was not recorded
  When I mark it as given today
  Then it is shown as given, with today's marking time

Scenario: A dose on a future day cannot be marked [FR-071] (CL-09)
  When I mark tomorrow's dose as given
  Then it is refused with reason "dose_in_future"

Scenario: Double tap on Given [FR-071] [NFR-034] (CL-09)
  When I tap "Given" twice quickly, or on two devices at the same time
  Then the dose is recorded once

Scenario: Stop date before a recorded dose [FR-074] (CL-08)
  Given a dose of 2026-12-03 is recorded as given
  When I stop the course on 2026-12-02
  Then it is refused with issue "stop_before_recorded_dose"

Scenario: Natural end [FR-074] (CL-08)
  Given a 10-day course
  When the last dose time has passed
  Then the course shows "ended" and no further dose is planned

Scenario: Dosage is never parsed [FR-073] (CL-08)
  When I enter the dosage "½ cp 2x/j — ne pas dépasser"
  Then it is stored and shown exactly as typed, and no other field changes
```

### US-028 - Visits and appointments (Priority: P1)

As an owner, I want to record visits and plan appointments, so that the history is complete and I do not forget the next visit. _(FR-075, FR-076, FR-077)_

**Independent Test**: unit `services/api/src/records/appointments.test.ts`; acceptance `tests/acceptance/records/us-028.acceptance.test.ts`; e2e `tests/e2e/records.spec.ts`.

```gherkin
Scenario: Record a surgery [FR-075]
  When I record a "surgery or procedure" on 2026-06-10, reason "stérilisation", vet "Clinique du Parc"
  Then it appears in Mina's timeline

Scenario: Plan an appointment [FR-076]
  When I plan a check-up on 2026-12-12 at 10:30
  Then it appears in the calendar and a reminder is set for 2026-12-11

Scenario: Complete a past appointment [FR-077]
  Given the appointment of 2026-12-12 has passed
  When I open the app on 2026-12-13
  Then I am asked "Did this appointment take place?"
  When I answer yes
  Then a visit record pre-filled with date, vet and reason opens for confirmation
```

Refinements _(005)_:

```gherkin
Scenario: Cancel a past appointment [FR-077] (CL-10)
  When I answer "No" to "Did this appointment take place?"
  Then the appointment is marked cancelled, it leaves "Needs attention", and it stays in the timeline as "cancelled"

Scenario: Reschedule an appointment [FR-076] (CL-10)
  When I change the planned appointment to 2026-12-14 at 09:00
  Then the calendar item moves and its reminder is set for 2026-12-13

Scenario: Appointment in the past refused [FR-076] (CL-10)
  When I plan an appointment for yesterday
  Then it is rejected with issue "date_in_past" and I am offered to record a past visit instead

Scenario: Visit in the future refused [FR-075] (CL-10)
  When I record a past visit dated tomorrow
  Then it is rejected with issue "date_in_future" and I am offered to plan an appointment instead

Scenario: Calendar actions for an appointment [FR-076] [FR-086] (CL-18)
  When I open the appointment in the calendar
  Then the panel offers "Open appointment", "Snooze" and, once its date has passed, "Took place" and "Cancelled"
  And drag and drop does not move it (it moves through the appointment form)
```

### US-029 - Allergies and known conditions (Priority: P2)

As Léa, I want to note my cat's allergies, so that any vet or sitter sees them first. _(FR-078, FR-079)_

**Independent Test**: acceptance `tests/acceptance/records/us-029.acceptance.test.ts`; e2e `tests/e2e/records.spec.ts`; static test `services/api/src/records/no-interpretation.test.ts`.

```gherkin
Scenario: Record an allergy [FR-078]
  When I add the allergy "chicken" since 2025-01
  Then it appears as an "Active allergy" badge at the top of the profile

Scenario: Resolved condition [FR-078]
  When I mark it as resolved
  Then it moves to the history and is no longer highlighted

Scenario: No interpretation [FR-079]
  Given an allergy "penicillin" and a course of "Amoxicilline"
  Then the app shows no warning or suggestion linking them
```

Refinements _(005)_:

```gherkin
Scenario: Month precision for "since" [FR-078] (CL-11)
  When I enter "since 2025-01" without a day
  Then it is stored as month precision and shown "since January 2025"

Scenario: Several active items, allergies first [FR-078] (CL-11)
  Given an active allergy, an active intolerance and a resolved condition
  Then the profile header shows the two active items, allergies first, and the resolved one only in the history
```

### US-030 - Browse, filter, edit and delete the history (Priority: P1)

As an owner, I want to browse, filter, edit and delete my pet's history, so that it stays accurate. _(FR-080, FR-081, FR-082, FR-213)_

**Independent Test**: unit `services/api/src/records/timeline.test.ts`, `services/api/src/records/records.test.ts`; acceptance `tests/acceptance/records/us-030.acceptance.test.ts`; e2e `tests/e2e/records.spec.ts` (conflict dialog, empty filter, delete dialog).

```gherkin
Scenario: Filter timeline [FR-080]
  Given Rex has 30 records
  When I filter "Vaccinations" in 2025 and search "Nobivac"
  Then only matching vaccinations of 2025 are shown

Scenario: Empty filter result [FR-080]
  When no record matches
  Then I see "No record matches these filters" and a "clear filters" action

Scenario: Origin shown [FR-081]
  Given a record created by AI import
  Then it shows "Imported with AI, confirmed by you on 28/11/2026" with a link to the source document

Scenario: Delete with reminders [FR-082]
  Given a vaccination record linked to a booster reminder
  When I delete it
  Then I am asked whether to cancel the reminder too, and my choice is applied

Scenario: Concurrent edit [FR-213]
  Given I opened Rex's vaccination on my laptop and then changed its batch on my phone
  When I save a change on the laptop
  Then I am told the record changed on another device and can reload or overwrite

Scenario: Unauthorised edit [FR-082]
  When Marc tries to modify a record of Claire's pet
  Then he gets "not found" and nothing changes
```

"Origin shown" runs in 005 on a fixture record with `origin = ai-import` (unit and e2e, mocked network; the document link shows when 006 provides `documents`). 007 re-runs it on a real import (CL-13).

Refinements _(005)_:

```gherkin
Scenario: Manual origin and dates [FR-081] (CL-13)
  Given a record I entered by hand
  Then it shows "Entered by you", its creation date and its last modification date

Scenario: Accent-insensitive search [FR-080] (CL-12)
  When I search "sterilisation"
  Then the visit with reason "stérilisation" is found

Scenario: Delete a course [FR-082] [FR-074] (CL-14)
  When I delete a medication course and confirm
  Then the course, its dose series and its planned doses are removed, and recorded doses go with it

Scenario: Delete confirmation [FR-082] (CL-14)
  When I choose "Delete" and then "Cancel" in the confirmation
  Then nothing is deleted

Scenario: Overwrite after a conflict [FR-213] (CL-15)
  Given the conflict dialog is shown
  When I choose "Overwrite"
  Then my version is saved over the other one and the other version is shown to me before I confirm

Scenario: Edit on an archived pet [FR-082] (CL-01)
  Given my pet is marked deceased
  Then its records are readable and every edit is refused with reason "pet_not_active"
```

### Re-run scenarios of earlier slices

```gherkin
Scenario: (US-022, 003) Mark as deceased hides the dashboard card [FR-054] [FR-042]
  Given Mina has reminders and an active course
  When I mark Mina as deceased
  Then she has no card on the dashboard and none of her items is listed there
  And her course doses are no longer planned (FR-099 of 004 cancels the dose series)

Scenario: (US-031, 004) Items distinguishable with appointments and doses [FR-084]
  Given an appointment and a course for Rex
  Then each calendar item shows the pet colour, a category icon and a text label ("Appointment", "Medication")

Scenario: (US-032, 004) Detail panel opens the record [FR-086]
  Given the booster reminder created with a vaccination
  When I open it in the calendar and choose "Open record"
  Then the vaccination record opens

Scenario: (US-034, 004) Done creates the record [FR-093]
  Given "Vermifuge" due 2026-12-01, every 3 months, repeat from completion
  When I mark it done on 2026-12-03 and accept the pre-filled antiparasitic record
  Then the record form opens with pet, category, date 2026-12-03 and product prefilled, without a recurrence field
  And after saving, the record is in the timeline dated 2026-12-03 and the next occurrence is 2027-03-03
```

### Edge Cases

- A record of another user, a record id addressed under another pet id, a pet in `deleting`, or a missing item: **404 `NOT_FOUND`** on every route (CL-01, NFR-010).
- A record whose linked series no longer exists (crash between the record write and the series write, healed on the client's retry with the same `Idempotency-Key`): readers show "no reminder" (CL-05).
- A record of category `medication` whose dose series is missing: the course shows "doses unavailable" with a retry of the dose load. Healing happens server-side: a replay of the create with the same Idempotency-Key re-runs the second step, and the service function `repairCourse` re-creates the series from the stored ids (idempotent). A user-facing "repair" route is **deferred** (follow-up FU5-repair, orchestrator decision R-25) (CL-08).
- A dose chain stuck after a sweep outage of more than 24 h: no dose notification until the next action on the course, which re-seeds the chain; doses still appear on the dashboard and calendar, computed from the schedule (CL-09, plan R-2).
- Two devices mark the same dose at the same time with different keys: one completion, the second gets 409 `VERSION_CONFLICT` with the current dose (CL-09).
- A user marks the current dose while the sweep advances the chain: the handler retries once on the fresh state, and the dose is recorded once (CL-09).
- An appointment whose pet becomes deceased: its reminder is cancelled by 004 (FR-099), the record stays `planned` and is no longer asked about (it is not on the dashboard of an archived pet) (CL-24).
- A timeline search with a quote, `%`, `*` or emoji: treated as plain text (no injection, no wildcard) (CL-12).
- A timeline with more than 50 matches: pages of 50 with a signed cursor; a tampered cursor answers 400 `INVALID_CURSOR` (CL-12).
- A very old record (1995) or a record dated before the pet's birth date: accepted (owners transcribe paper history), shown as entered (CL-02).
- Offline: every write control is disabled with the 001 explanation; the dashboard and timeline show the last loaded data from the TanStack Query memory cache only; nothing is persisted (FR-039, CL-21).
- The overwrite of a conflict races a third edit: the second save gets a new 409 and the dialog is shown again (CL-15).

---

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| CL | Detail | Cites |
|---|---|---|
| CL-01 | **Ownership and ids.** Every record route is pet scoped: `/v1/pets/{petId}/records…`. It calls `loadOwnedPet(sub, petId, { consistent: true })` (003, never cached). A missing pet, another owner or a pet in `deleting` gives 404, and so does a `recordId` that is not in `PET#<petId>` (no cross-pet lookup exists). The record item's `ownerId` must equal `sub` (404 otherwise). Writes require an active pet (409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`); reads of an archived pet's records stay allowed. `recordId = idFromKey(sub, 'record', <Idempotency-Key>)` (`Id26`); a replay answers 200 + `Idempotent-Replay: true` with the stored record, and the replay reason wins over every other condition failure (003 F-10). | FR-082, NFR-010, NFR-034 |
| CL-02 | **Common record fields.** `category` is one of `vaccination`, `antiparasitic`, `medication`, `visit`, `condition`. `date` is `YYYY-MM-DD`, from 1995-01-01 to today + 2 years in the owner's zone (category rules below narrow it). Free texts are trimmed, contain no control characters (issue `invalid_characters`) and have these maxima: `product`, `manufacturer`, `medication`, `prescriber`, `vetName`, `clinic`, condition `name`: 120; `batch`: 40; `reason`: 500; `dosageText`: 500 (**not trimmed**, CL-08); `notes`: 2,000; `stopReason`: 200. `vetContactId` and document links are **not accepted** before 006 (strict schemas reject unknown keys: issue `unrecognized_keys`). Every record view carries `documents: []` (006 fills it), `origin`, `createdAt`, `updatedAt`, `version`. A date before the pet's birth date is accepted (paper history). | FR-062, FR-067, FR-070, FR-075, FR-078, FR-081 |
| CL-03 | **Vaccination.** `valences`: 1 to 10 unique values from the pet species list of FR-062 (`packages/shared/src/records/valences.ts`; `valence_not_for_species`, `duplicate_valence`). `other` takes an optional `otherLabel` (≤ 60). `date` ≤ today in the owner's zone, else issue `date_in_future` (the UI then offers "Create a reminder" → `/app/reminders/new` prefilled, and "Plan an appointment"). `validFrom` (optional) ≥ `date` (`valid_from_before_date`). `validUntil` (optional) > `date` (`valid_until_not_after_date`) and > `validFrom` when both exist (`valid_until_not_after_valid_from`). `product`, `manufacturer`, `batch`, `vetName`, `clinic`, `notes` optional. `isRabies` is derived (`valences` includes `rabies`) and stored for the LSI2 filter. | FR-062, FR-064 |
| CL-04 | **Rabies classification (provisional until 009).** Optional `rabiesClassification` set by the owner: `primary_single`, `primary_dose_1`, `primary_dose_2`, `booster` (issue `classification_not_rabies` when the record has no rabies valence). When absent, the view computes it at read time with the pure, provisional `classifyRabies(history, record)` in `packages/shared/src/records/rabies-classification.ts`: the latest earlier rabies vaccination (by date, then id) has `validUntil ≥ date` → `booster`; there is none, or its `validUntil < date` → `primary`; its `validUntil` is missing → `unknown`. Only the user value is stored; the computed value is never stored (like the 003 passport model), so 009 can change the rule without a backfill. View: `rabiesClassification: { value, source: 'user' \| 'computed', provisional: true }`. Labels: "booster (computed)", "primary (computed)", "classification unknown (computed)", and for a user value, its label + "classification set by you". The module carries `provisional: true` and 009 replaces it (OQ-3). | FR-063 |
| CL-05 | **Booster proposal.** `POST` accepts `booster: { title, dueDate, leadDays } \| null` only on a vaccination with `validUntil` (issue `booster_without_valid_until`). The form shows the proposal **on by default** when `validUntil` is today or later, with `dueDate = validUntil`, `leadDays` = `[60, 30, 7]` when the valences include rabies, else `[30, 7]`, and `title` from the catalogue ("Rappel <valences>" / "<valences> booster", editable, 1-120). When `validUntil` is in the past, the proposal is shown **off** with the hint "this date has passed" (an immediately overdue reminder is rarely wanted). Lead days and channels follow 004 CL-02 (`[0..7]` values among 0, 1, 3, 7, 14, 30, 60; channels `['inapp', 'email']`). The server creates a 004 series through `createSeries` (internal API): `seriesId = idFromKey(sub, 'reminder', <key>#booster)`, category `vaccination`, recurrence none, `sourceRecordId = recordId`, `kind = 'reminder'` (user managed: it can be edited, cancelled or deleted in the calendar). The record stores `reminderSeriesId`. Order: record transaction first, then the series; a crash between them heals on the client's retry (same key). A series that does not exist is read as "no reminder". | FR-065 |
| CL-06 | **Status per valence** (pure `vaccinationStatus(records, species, today)` in `packages/shared/src/records/vaccination-status.ts`). For each valence that appears in at least one vaccination of the pet: take the latest vaccination containing it (by `date`, then `recordId`). No `validUntil` → `no_end_date`; `validUntil < today` → `expired` (with the date); `validUntil ≤ today + 30 days` → `expiring` (with `daysLeft`, "expires in 12 days"); else `up_to_date` (with the date). `today` is the owner's local date. Valences never recorded are not listed. `other` is listed once per distinct `otherLabel` (or once as "other"). Served by `GET /v1/pets/{petId}/health-status` (LSI2 `REC#vaccination#`). Shown on the pet profile with an icon **and** a text label per status (never colour alone). | FR-066, NFR-022 |
| CL-07 | **Antiparasitic.** `type`: `internal`, `external`, `combined`, `echinococcus`. `echinococcus` only for dogs (`type_not_for_species`, FR-058); the UI does not offer it for cats and ferrets. `date` ≤ today (`date_in_future`). `time` (`HH:MM`) optional, **required** for echinococcus; `zone` = the owner's `timeZone` at save time, stored with the time. `administeredBy`: `owner` or `vet` (required). `vetName` and `clinic` are **both required** for echinococcus (one `required` issue per missing field, so both are flagged). **Recurrence** (FR-068): optional `recurrence: { every, unit }` with `unit` in `days` (1-366), `weeks` (1-52), `months` (1-24); the field has **no default and no suggestion**. With a recurrence, `reminder: { title, leadDays }` is required; the server creates a 004 series (`idFromKey(sub, 'reminder', <key>#recurrence)`, category `antiparasitic`, `anchorDate = date + every × unit` (Luxon clamping), ends never, `repeatFrom = completion`, `sourceRecordId`), and 004's `lead_exceeds_interval` rule applies (issue on `reminder.leadDays`, nothing saved). The form preselects the leads from `notify.defaultLeadDays` that fit the interval. **FR-069**: when `type = echinococcus` and `administeredBy = owner`, the view carries `warnings: ['echinococcus_owner_not_counted']`, the form shows the warning before saving, and the pure predicate `echinococcusCountsForTravel(record)` (`packages/shared/src/records/echinococcus.ts`: type echinococcus, administered by a vet, time, vet name and clinic present) returns false. 010 uses the predicate. | FR-067, FR-068, FR-069, FR-058 |
| CL-08 | **Medication course.** Fields: `medication` (required), `dosageText` (required, 1-500, stored and returned **byte for byte**: no trim, no case or Unicode change, no parsing; only control characters other than line breaks are refused), `route` (optional: `oral`, `topical`, `injection`, `eye`, `ear`, `other`), `schedule`, `start` (required; from today − 1 year to today + 1 year), `end` (one of `{ type: 'until', date }` with `date ≥ start`, else issue `end_before_start`; `{ type: 'days', count }` with 1-365, which gives the last day `start + count − 1`; `{ type: 'ongoing' }`), `prescriber`, `notes`, `doseEmails` (default **false**). **Schedule** (`packages/shared/src/time/doses.ts`, pure): `{ kind: 'times', times }` with 1-12 unique `HH:MM`, sorted, at least 30 minutes apart (`times_too_close`); `{ kind: 'every_hours', every, firstTime }` with `every` 2-72 hours (wall-clock arithmetic in the owner's zone: dose k is at `firstTime + k × every` hours of local time counted from `start`, so 22:00 every 8 h gives 22:00, 06:00, 14:00); `{ kind: 'weekdays', days, times }` with 1-7 unique ISO weekdays (1 = Monday) and 1-12 times as above. At most 12 doses per day. **DISC-5** is shown next to the dosage on every course screen, dose item, dose notification and dose email. **Status** (derived): `active`, `ended` (the last dose time has passed, or `end` < today), `stopped` (with `stoppedOn`). **Stop** (FR-074): `POST …/records/{recordId}/stop { stoppedOn, reason? }` with `If-Match`: `stoppedOn` from `start` to today, and not before the latest recorded (given or skipped) dose (`stop_before_recorded_dose`). Doses dated after `stoppedOn` are removed from the projection, the current dose is cancelled when it is after `stoppedOn`, the series ends, and its entries are deleted. The course shows "stopped 02/12/2026" (`useUserFormat`). **Edit**: `dosageText`, `route`, `prescriber`, `notes`, `doseEmails` and `end` (extend or shorten; not before the latest recorded dose; a shortening into the past is refused with `use_stop`) are editable at any time; `schedule` and `start` only while no dose is recorded (else 409 `RESOURCE_READ_ONLY` `{ reason: 'course_has_recorded_doses' }`, the UI proposes "stop this course and record a new one", OQ-8). The series carries snapshots of `title` (= medication) and `dosageText`, rewritten in the same transaction as the record. | FR-070, FR-073, FR-074 |
| CL-09 | **Doses (004 engine, `kind = 'dose'`).** A course owns one `ReminderSeries` with `kind = 'dose'`, `doseSchedule`, `courseEnd`, `repeatFrom = due`, `leadDays = [0]`, `channels = ['inapp']` or `['inapp', 'email']` (`doseEmails`), `sourceRecordId = recordId`, `seriesId = idFromKey(sub, 'dose', recordId)` (R-14: derived from the record id, so a replay and a repair find the same series). Dose `seq` k (1-based) is the k-th slot of the schedule from `start` (`doseSlot(schedule, start, seq) → { dueDate, dueTime }`). **Current dose** = the first dose whose send instant is after the current 5-minute slot (not the lowest pending one, unlike reminders). Only the current dose is stored `pending` with its single lead-0 entry (in-app always, email when enabled; **no follow-ups** for doses). **Chain**: after the sender processes the entry of dose k (any outcome), `advanceDoseChain(sub, ref)` runs one `TransactWriteItems`: Update `RSER SET currentSeq = :next` (condition `currentSeq = :k AND #state = :active`), Delete `OCC k` when still `pending` (it becomes projected again, displayed "not recorded"), Put `OCC next` (`attribute_not_exists`), then puts the next entry; past the course end, the series ends (`state = ended`, GSI1 key removed). A lost condition is a no-op (the user or another run already moved it). **Marking** reuses `POST /v1/occurrences/{occurrenceId}/done` (UI label "Given") and `/skip` (label "Skipped") with `Idempotency-Key` / `If-Match` like 004: on the current dose it closes it and puts the next one (`repeatFrom = due`); on a **past** dose (seq < `currentSeq`, projected) it materialises it as `done` or `skipped` (`attribute_not_exists`, a concurrent second key gets 409 `VERSION_CONFLICT` with the stored dose). `completedOn` = today and `completedAt` = the marking instant ("given at 08:14"). A dose on a later day → 409 `RESOURCE_READ_ONLY` `{ reason: 'dose_in_future' }`; doses of today after the current one → `{ reason: 'dose_not_current' }`. When the chain moved during the request (condition lost on the current dose), the handler re-reads once and applies the past-dose path. Snooze, reschedule, edit and series cancel/delete on dose series → 409 `{ reason: 'managed_by_record' }`. **Display states** of a dose: `given`, `skipped`, `due` (today, not recorded), `upcoming`, `not_recorded` (past day, not recorded), `cancelled`. **Re-seed**: every course write and dose mark re-seeds a chain whose current dose lies before now (bounded to the first future slot). **Dose notifications**: titleKey `notifications.dose.due`, params `{ title, dosageText, petName, dueDate, dueTime }`; the dose email section shows the dosage verbatim and DISC-5 (FR-073). | FR-071, FR-072, FR-073, NFR-023, NFR-034 |
| CL-10 | **Visits and appointments.** One `visit` record with `status`: `completed` (a past visit: `date` ≤ today, else `date_in_future` with the offer "Plan an appointment"), `planned` (a future appointment) or `cancelled`. Fields: `visitType` (`check_up`, `consultation`, `emergency`, `surgery`, `dental`, `test`, `other`; required), `reason` (≤ 500), `vetName`, `clinic`, `notes`, `date`, `time` (optional for completed visits, **required** for planned ones). **Plan** (FR-076): `status = planned`, local date-time strictly after now (`date_in_past`, with the offer "Record a past visit"), `reminder: { leadDays }` with default `[1]` ("1 day before"; any FR-090 set, possibly empty), channels `['inapp', 'email']`. The server creates a series `kind = 'appointment'` (`idFromKey(sub, 'reminder', <key>#appointment)`, category `appointment`, title = `reason` or the visit-type label, `dueDate`/`dueTime`, recurrence none, `sourceRecordId`); the calendar shows it. **No follow-ups** are planned for appointment series (the question replaces them, OQ-9). Editing the date or time of a planned appointment reschedules its current occurrence (internal call of the 004 reschedule, entries re-planned) in the same request. **Complete** (FR-077): `POST …/records/{recordId}/complete` with `If-Match` and the visit fields prefilled by the UI from the appointment (date, time, type, vet, clinic, reason; all editable, `date` ≤ today); allowed from the appointment day (`appointment_not_due` before); the record becomes `completed`, the occurrence is closed `done` internally, the series ends. **Cancel**: `POST …/records/{recordId}/cancel` with `If-Match`: `status = cancelled`, the series is cancelled (004 CL-11 semantics, entries deleted). Both answer 409 `{ reason: 'appointment_not_planned' }` on a record that is not planned. **Asking** (FR-077): a planned appointment whose date is before today is a pending `appointment` occurrence with a past due date. It appears in the dashboard "Needs attention" (CL-16) as "Did this appointment take place?" with "Yes" (opens the visit form prefilled for confirmation, then `complete`) and "No" (`cancel`), and in the calendar detail panel with the same two actions. The global GSI2 bucket `APPT#<date>` is **not written** (no job needs it; data-model §1). | FR-075, FR-076, FR-077 |
| CL-11 | **Conditions.** Fields: `name` (required), `conditionType` (`allergy`, `intolerance`, `chronic`, `other`; required), `since` (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`; optional; stored with its precision and shown accordingly: "since January 2025"), `status` (`active`, `resolved`; default `active`), `resolvedOn` (optional, set when resolved), `notes`. The record `date` used for timeline order is `since` expanded to its first day, or the creation date when `since` is absent. **Prominence**: the pet profile header shows every active item as a badge with the type label ("Active allergy: chicken"), allergies first, then intolerances, chronic conditions, other, then by name. Resolved items appear only in the timeline and the history list. **FR-079**: no code reads conditions together with medications or vaccinations. A static test asserts that no module under `services/api/src/records` or `apps/web/src` other than the condition view and form imports the condition fields, and an e2e test checks that the course screens show no warning or suggestion. | FR-078, FR-079 |
| CL-12 | **Timeline.** `GET /v1/pets/{petId}/records?categories&from&to&q&limit&cursor`. Newest first (`date` desc, then `recordId` desc). `categories`: comma-separated subset of the 5 categories (a single category uses LSI2 `REC#<category>#…`, several or none use LSI1 with a category filter). `from`/`to`: local dates, inclusive, `to ≥ from` (`range_inverted`). `q`: 1-100 characters, never logged; matched against the stored `searchText` (product, manufacturer, batch, medication, dosage text, prescriber, reason, condition name, vet name, clinic, notes), normalised by `normaliseSearch` (NFKD, diacritics removed, lower case, whitespace collapsed); every word of `q` must match (`contains` per word in a `FilterExpression`, values bound as attribute values, so quotes, `%` or `*` are plain text). `limit` 1-100 (default 50), signed cursor (global model §10) bound to the pet, the filters and the caller. Each item: `{ recordId, category, date, time?, title, subtitle?, status?, origin, hasReminder, updatedAt, version }`, with `title` derived per category (product or valences, type + product, medication, visit type + reason, condition name). Weight entries are not in the timeline (OQ-10). The UI shows category chips, a date range and a search box; **empty result**: "No record matches these filters" + "Clear filters"; **no records at all**: "No health record yet" + "Add a record". | FR-080, NFR-010 |
| CL-13 | **Origin.** `origin: 'manual'` (005 writes only this) or `'ai-import'` (007). The view gives `origin`, `createdAt`, `updatedAt` and, for AI records, `import: { importId, confirmedAt }` and `sourceDocumentId?` (from `documents`, 006/007). Display: "Entered by you · created 28/11/2026 · modified 29/11/2026"; for AI: "Imported with AI, confirmed by you on 28/11/2026" + "View source document" (shown only when the document link exists). Dates through `useUserFormat()` in the owner's zone. | FR-081 |
| CL-14 | **Edit and delete.** `PATCH …/records/{recordId}` with `If-Match` takes the category's editable fields (not `category`, not `origin`, not the linked series). A date change rewrites `LSI1SK`/`LSI2SK` in the same update; any text change rewrites `searchText`. `DELETE …/records/{recordId}?reminders=cancel\|keep` with `If-Match` after a UI confirmation dialog. When the record has an **active user-managed** linked series (booster or antiparasitic recurrence), `reminders` is required (else 400 issue `reminders_choice_required`): `cancel` cancels the series (004 CL-11 cancel: history kept, entries deleted), `keep` keeps it and removes its `sourceRecordId` (the calendar then offers no "Open record"). **Record-managed** series (dose, appointment) are always deleted with the record (004 CL-11 delete: series, occurrences and entries, bounded loop; a large course answers 202 `{ status: 'deleting' }` and finishes on retry). The record view lists `linkedReminders: [{ seriesId, kind, state, nextDueDate? }]` so the UI can ask the question. | FR-082 |
| CL-15 | **Concurrent edits (FR-213).** Every record has `version` (ETag `"v<version>"`). `PATCH`, `DELETE`, `stop`, `complete` and `cancel` require `If-Match`; a stale version answers 409 `VERSION_CONFLICT` with `details.current` (the current record view, read with `ReturnValuesOnConditionCheckFailure: ALL_OLD` through `ddb-errors.ts`). The UI shows a **conflict dialog** ("This record changed on another device") with the fields that differ (mine vs current), "Reload" (discard my changes, show the current record) and "Overwrite" (resend my changes with the current version; a new 409 shows the dialog again). Nothing is lost silently: the form keeps my draft (`useFormDraft`) until I choose. | FR-213, NFR-034 |
| CL-16 | **Dashboard data.** `GET /v1/dashboard` (in `api-reminders`) answers in one request: `today` (owner zone), `pets` (active pets in creation order, each with `petId`, `rabies: { status: 'unknown' }` (009 fills it, rule 5), `overdueCount`, `next` (≤ 3 items with due date ≥ today, ordered by date and time)), `needsAttention` (items across active pets that are overdue or due today, oldest due date first, then time, then pet), `upcoming` (items due from tomorrow to today + 30 days, grouped by ISO week starting Monday in the owner's zone: `[{ weekStart, items }]`). Items: `{ id, kind: 'reminder' \| 'appointment' \| 'dose' \| 'course', occurrenceId?, seriesId, petId, category, title, dueDate, dueTime?, state, snoozedUntil?, recordId?, actions }`. **Rules**: overdue and due-today reminders and appointments come from the pending occurrences (AP-18); later ones also from the series projection (004 `expandSeries`). **Doses**: `needsAttention` lists today's doses not yet recorded (each one, with "Given" and "Skipped"); unrecorded doses of earlier days are not listed and not counted. In `next` and `upcoming`, a course is **collapsed** into one item `kind = 'course'` ("next dose <date time>" in `next`; "<n> doses this week" per week in `upcoming`) (OQ-6). `overdueCount` counts overdue reminders and past planned appointments of the pet. A snoozed overdue item stays in `needsAttention` with `snoozedUntil` (004 FR-094: snooze does not change the overdue state). Photos, names and species come from `GET /v1/pets` (003, already cached by the client), so `api-reminders` gets no S3 or KMS grant. Optional extension fields `trips` (010) and `imports` (007) are reserved and absent in 005 (CL-17). | FR-042, FR-043, FR-044, FR-071, NFR-001 |
| CL-17 | **Dashboard UI.** `/app` (index route, lazy chunk `dashboard`) replaces the 001 placeholder. Layout (single column at 320 px, `grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr))` for cards; every grid track uses `minmax(0, 1fr)`): (1) "Needs attention" (hidden when empty), (2) pet cards, (3) "Next 30 days" (hidden when empty), then the reserved sections. **Card**: photo (003 `PetAvatar`), name, species label, rabies status label (`unknown`: "Rabies validity: not computed yet"), overdue count ("2 overdue", text + icon), the next 3 items, a link to the profile. **Quick actions** (FR-043): reminders: "Done" (004 done with `Idempotency-Key`; the record prefill offer of 004 is shown for vaccination and antiparasitic), "Snooze" (004 snooze menu: 1 day, 3 days, 1 week, date), "Open" (calendar detail panel `?occurrence=`); doses: "Given", "Skipped", "Open course"; appointments to confirm: "Yes", "No", "Open". After an action the dashboard query is invalidated and the item leaves or updates; focus moves to the next item or the section heading (announced politely). **Empty state** (FR-045): no active pet → a card with "Add a pet" (`/app/pets/new`) and "Import from a passport or document" (`/app/imports/new`, which shows a "coming soon" page until 007, OQ-13), no empty list, no error; with archived pets only, a link "See archived pets". **Reserved sections** (FR-046, FR-047): `DashboardSection` slots `trips` (010) and `imports` (007) render nothing while the response has no such field, so there is no empty heading and no layout shift. **Skeletons** reserve the final size of every section (CLS ≤ 0.1). DISC-1 footer (`Disc1Footer`). | FR-042, FR-043, FR-044, FR-045, NFR-002, NFR-022, NFR-024 |
| CL-18 | **Calendar integration (004 re-runs).** `GET /v1/calendar` (004 CL-14) now emits `kind`: `reminder`, `appointment` (series `kind = 'appointment'`, category `appointment`) and `dose` (dose series, category `medication`, expanded with `doseSlot`; stored doses of the range are found by the existing `AGD#H`/`AGD#P` queries and skipped in the projection, because dose occurrences never move). New optional item fields: `recordId` (= `sourceRecordId`) and `dosageText` (doses). `OccurrenceDetailSchema` gains an optional `record` summary (`{ recordId, category, title, dosageText?, status? }`) and the action enum gains `complete_appointment`, `cancel_appointment` and `open_course` (optional values, older fixtures stay valid). Detail panel by kind: **reminder** unchanged, "Open record" when `recordId` exists; **appointment**: "Open appointment", "Snooze", and once the date has passed "Took place" / "Cancelled"; reschedule goes through the appointment form, and the item is not draggable; **dose**: dosage verbatim + DISC-5, "Given", "Skipped", "Open course"; not draggable. The 004 flag `VITE_FEATURE_RECORDS` is removed: the record-prefill offer and "Open record" are always on. The 004 record-prefill route `/app/pets/:petId/records/new` (router `state.prefill`) opens the record form with pet, category, date and title (as product); when the prefill names an **active recurring** series (`reminderSeriesId`), the form hides the recurrence and booster proposal, because the reminder already exists. | FR-084, FR-086, FR-093, FR-076, FR-071 |
| CL-19 | **Pet profile additions** (003 `PetProfilePage`). Header: active condition badges (CL-11). Sections (each lazy-loaded data with a reserved skeleton): "Vaccination status" (CL-06 list: valence, status label + icon, date or days left, link to the record), "Treatments in progress" (active courses: medication, dosage verbatim + DISC-5, next dose, "Open course"), "Health record" (latest 5 timeline items + "See all" → `/app/pets/:petId/records` + "Add a record"). Data: `GET /v1/pets/{petId}/health-status` (`{ vaccinations, conditions: active only, courses: active only, rabies: { status: 'unknown' } }`) and the first timeline page with `limit=5`. | FR-066, FR-078, FR-080 |
| CL-20 | **Rate limits** (ADR-0012, NFR-011): new scope `health-write-sub` 300 writes per hour per account (create, edit, delete, stop, complete, cancel). Dose marks use the 004 `reminder-write-sub` scope (same routes). Reads use the stage throttle. 429 `RATE_LIMITED` with `retry-after`. `api-records` reads `api/email-hmac-key` (subject hash) and `api/cursor-hmac-key` (timeline cursor). | NFR-011 |
| CL-21 | **Privacy, storage and logs.** No new browser storage: drafts through `useFormDraft` (memory), filters in the URL (`?categories=vaccination&from=2025-01-01&to=2025-12-31&q=…`; `q` stays in the URL of the user's own tab only and is never sent to a third party), no API response cached by the service worker. `storage-inventory.test.ts` stays green without edits. Logs carry ids, categories, counts and outcome codes only: never product names, batch numbers, dosage texts, reasons, notes, condition names, search terms, vet names or clinics (NFR-014). A logger test feeds a record through every handler and asserts none of its texts reaches the log output. | NFR-014, NFR-021, FR-030 |
| CL-22 | **Web performance.** Lazy route chunks: `dashboard` (`/app`), `records` (`/app/pets/:petId/records`, `/records/new`, `/records/:recordId`, `/records/:recordId/edit`). Luxon loads only in chunks that need it (dates are formatted with `useUserFormat`). The dashboard's first render waits for `GET /v1/dashboard` and `GET /v1/pets` in parallel (no waterfall); skeletons reserve the final layout. Lighthouse CI adds `/app` (dashboard, mocked) and `/app/pets/<id>/records`. A Playwright test asserts CLS ≤ 0.1 on the dashboard (mocked 3 pets, 20 items) with the existing `cls.ts` helper. | NFR-002 |
| CL-23 | **Registry, export and purge.** No new entity type. `HealthRecord` (exported, purged with `PET#<petId>`) gains attributes only (data-model §2). Dose and appointment series and occurrences are `ReminderSeries` / `ReminderOccurrence` (exported, purged with the pet partition); their entries are `NotificationEntry` (not exported, deleted by the 003/004 pet purge `notifications` unit). 005 adds export and purge tests with 005 fixture items. | FR-024, FR-055, NFR-020, NFR-019 |
| CL-24 | **Pet status.** On `active → deceased \| rehomed`, the 004 listener cancels every active series of the pet, including dose and appointment series (no change needed; a test asserts it). Records stay; a planned appointment of an archived pet stays `planned` and is not asked about (archived pets are not on the dashboard). Reactivation restores nothing (003 CL-11): the owner records a new course or appointment. | FR-054, FR-099 |
| CL-25 | **Cross-account.** The cross-account registry gains every 005 route (11) and the dose and appointment branches of the 004 occurrence routes: user B gets 404 on user A's records, timeline, health status, course doses and record actions, and user B's dashboard never lists user A's items. | NFR-010 |
| CL-26 | **Test clocks and fixed dates.** Unit and e2e tests inject `now` (no `Date` default parameter in handlers: handlers take one argument, `(event)` or `(event, context)`; 004 lesson). Dev acceptance replaces the fixed dates of the copied scenarios by dates relative to the real today (for example "today − 1 day" for "yesterday", "today + 14 days" for 2026-12-12). | NFR-032 |

### Functional requirements of this slice

FR-042 to FR-045, FR-062 to FR-082 and FR-213 as copied above, with CL-01 to CL-26. FR-046 and FR-047 get extension points only (CL-16, CL-17).

### Key Entities _(details in data-model.md)_

- **HealthRecord** (`PET#<petId>/REC#<recordId>`, LSI1 by date, LSI2 by category and date): one item per record; subtype attributes per category (vaccination, antiparasitic, medication, visit, condition); `searchText`, `origin`, `reminderSeriesId` or `doseSeriesId`, `version`.
- **ReminderSeries** (004 entity): new kinds `dose` (with `doseSchedule`, `courseEnd`, `dosageText` snapshot) and `appointment`.
- **ReminderOccurrence** (004 entity): dose occurrences (`completedAt`), appointment occurrences.
- **NotificationEntry** and **Notification** (004 entities): dose entries (lead 0, no follow-ups) and dose notifications.

---

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-005-001**: every scenario of US-018 (except "Trips and pending imports", owned by 007 and 010), US-019 and US-024 to US-030, and every re-run scenario, passes in dev acceptance or in e2e on the mocked network.
- **SC-005-002**: the dashboard reaches LCP ≤ 2.5 s, INP ≤ 200 ms and CLS ≤ 0.1 in Lighthouse CI (mobile profile) and in the Playwright CLS test, with 3 pets and 20 items (NFR-002).
- **SC-005-003**: `GET /v1/dashboard` and `GET /v1/pets/{petId}/records` answer in ≤ 400 ms p95 warm on dev with the acceptance data (30 records, 3 pets, 2 courses), measured from the acceptance run's timings (NFR-001).
- **SC-005-004**: two concurrent edits of one record never lose a version: the second save always gets 409 with the current record (unit and acceptance, NFR-034).
- **SC-005-005**: zero cross-account access on the 11 new routes and the dose and appointment branches (cross-account suite).
- **SC-005-006**: no log line of the slice contains a record text (logger test, CL-21).
- **SC-005-007**: a 10-day twice-daily course gives exactly 20 doses in the calendar, and one in-app notification per dose time on dev (sweep test mode).

## ENVIRONMENT-BLOCKED scenarios (OQ-1: no SES sender on dev)

| # | Scenario | Blocked part | Verified on dev instead |
|---|---|---|---|
| E1 | US-027 "Enable dose emails" [FR-072] | receiving an email at each dose time | the dose entry gets the `email` channel; the sweep test mode (`capture`) renders one email per dose slot with the dosage verbatim and DISC-5; the marker outcome is `skipped: NO_SENDER` in normal mode |
| E2 | US-028 "Plan an appointment" [FR-076], email part of the day-before reminder | receiving the email | the lead-1 entry exists in the right slot; the in-app notification is created (004 path) |
