# Implementation Plan: Health records and dashboard

**Branch**: `005-health-records-dashboard` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/005-health-records-dashboard/spec.md`, architecture v1.1 (§5, §7, §8.2, §11, §14, §15, §16, §17), global data model v1.7, ADR-0002, ADR-0006, ADR-0012, ADR-0016, slices 000 to 004 as delivered, `iam/README.md` (size table of 2026-12-24), the 004 quality reports and follow-ups (FU4-01 to FU4-08).

> ## Owner decisions
>
> **No cost decision is needed for 005.** The slice adds one Lambda function (`api-records`), 11 HTTP API routes and new items in the existing main table, all pay per use, and **no** new alarm, queue, schedule, state machine, bucket, key, index or capacity change. Estimated extra cost: about **USD 0.01-0.03 per env per month** in dev and prod month 1, about **USD 0.15-0.35** in prod month 12 (table below). The free tier is expired; only the always-free offers count, shared by dev and prod (ADR-0016).
>
> **Acceptance cost (informational)**: the 005 suites delete **no pet** (pets are found or created once and reused, records are deleted with `DELETE /records`), so they start **0** Step Functions executions. Slice 004's suites deleted about 170 pets per run (FU4-02); 005 does not add to that.
>
> **Not a 005 decision: enabling SES (OQ-1).** Dose emails (FR-072) are built and tested up to the SES call, like every 004 email. Enabling SES stays the existing owner gate outside this slice.

## Summary

Owners record vaccinations (with species-specific valences, validity dates, a provisional rabies primary/booster classification and a booster reminder proposal), antiparasitic treatments (with an owner-defined recurrence and the echinococcus rules), medication courses (verbatim dosage, three schedule kinds, dose ticking, early stop), vet visits and planned appointments (with the "did it take place?" question) and allergies and conditions. They browse a filterable, searchable timeline per pet, edit with optimistic locking and a conflict dialog, and delete with the "cancel the linked reminders?" question. The pet profile gains the vaccination status per valence, the active condition badges and the courses in progress.

The signed-in home `/app` becomes the dashboard: pet cards (next 3 items, overdue count, rabies slot `unknown` until 009), "Needs attention" with quick actions (done, snooze, open; given/skipped for doses; yes/no for past appointments), the next 30 days grouped by week, and the onboarding empty state. Trips (010) and pending imports (007) get reserved slots only.

Every reminder-like item reuses the 004 engine: boosters and antiparasitic recurrences are ordinary reminder series linked to the record; appointments and dose courses are new **record-managed** series kinds (`appointment`, `dose`). Doses use a **chain**: only the next dose is stored with its single entry, and the in-process sender of 004 advances the chain after each dose time, so every dose gets its in-app (and optional email) reminder without materialising the whole course.

New runtime pieces: `api-records` (10 routes) and `GET /v1/dashboard` in `api-reminders`. Changed 004 code: occurrences, calendar, view, series guards, entry planning, sender (dose chain hook), email templates.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged).
**Primary dependencies (new)**: none. Luxon (004) does the dose-slot and week arithmetic. No form, table, search or date-picker library on the web: the design system, native `<input type="date">`/`type="time"` and the existing TanStack Query cover it. Executors check every API they use in Context7 first and pin versions (constitution III).
**Storage**: DynamoDB main table, existing indexes only: base table, LSI1 (`REC#<date>#<id>`, `OCC#…`), LSI2 (`REC#<category>#<date>#<id>`), GSI1 (`PET#`, `RSER#`, `AGD#`), GSI2 (`SLOT#` entries only). No new table, index, capacity, stream or TTL setting. GSI2 `APPT#` is **not** written (D8). See [data-model.md](./data-model.md).
**Testing**: Vitest per workspace (+ `aws-sdk-client-mock`, injected clocks, `expectAllCommandsSafe` on every repository and handler test), CDK assertions, Playwright (mocked network, axe, CLS, 320 px, FR and EN), Lighthouse CI, opt-in dev acceptance (`RUN_ACCEPTANCE=1`) with the 004 sweep test mode for dose notifications.
**Target Platform**: AWS eu-west-1; browsers per NFR-024.
**Performance goals**: record and dashboard routes p95 ≤ 400 ms reads and ≤ 800 ms writes warm (NFR-001). The dashboard read is 4 parallel GSI1 queries (≈ 4-10 GSI1 RCU typical). Dashboard LCP ≤ 2.5 s, CLS ≤ 0.1 (NFR-002).
**Constraints**:
- Dev DynamoDB stays inside the 25/25 provisioned free tier (no capacity change).
- Boundary headroom is 60 (dev) / 95 (prod) characters: **no boundary change is planned** (T007 confirms).
- No `Scan`. No new browser storage. CSP unchanged: no inline style attributes, no injected `<style>`.
- Every wait has a timeout. Acceptance deletes no pet.
- No SES enablement.

**Scale/scope**: 1 new Lambda function per env, 11 routes (10 + 1), 4 new web routes and about 20 components, changes to 9 modules of 004.

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-042 to FR-045, FR-062 to FR-082, FR-213; US-018, US-019, US-024 to US-030 (+ re-runs of US-022, US-031, US-032, US-034); extension points for FR-046 and FR-047; NFR-001, 002, 009, 010, 011, 013, 014, 019, 020, 021, 022, 023, 024, 032, 034.

**API Gateway (HTTP API)** `truffe-pet-health-<env>-api`, JWT authorizer unchanged. Routes of [contracts/openapi.yaml](./contracts/openapi.yaml), all on the JWT authorizer, none public:

| Route | Lambda |
|---|---|
| `GET` / `POST /v1/pets/{petId}/records` | `api-records` |
| `GET` / `PATCH` / `DELETE /v1/pets/{petId}/records/{recordId}` | `api-records` |
| `POST /v1/pets/{petId}/records/{recordId}/stop` | `api-records` |
| `POST /v1/pets/{petId}/records/{recordId}/complete` | `api-records` |
| `POST /v1/pets/{petId}/records/{recordId}/cancel` | `api-records` |
| `GET /v1/pets/{petId}/records/{recordId}/doses` | `api-records` |
| `GET /v1/pets/{petId}/health-status` | `api-records` |
| `GET /v1/dashboard` | `api-reminders` (004) |

Changed 004 contracts (additive, optional fields only): `CalendarItem` (`kind` values `appointment` and `dose`, optional `recordId`, `dosageText`), `ReminderSeries` (`kind` enum `reminder | dose | appointment`, optional `doseSchedule`, `courseStart`, `courseEnd`, `dosageText`, `managed`), `Occurrence` (optional `completedAt`), `OccurrenceDetail` (optional `record`; action values `complete_appointment`, `cancel_appointment`, `open_course`), `RESOURCE_READ_ONLY` reasons `managed_by_record`, `dose_in_future`, `dose_not_current`.

**Lambda** (all through `AppFunction`: Node 22, arm64, explicit log group 30 d, boundary, active tracing like the other API functions):

| Function | Stack | Memory / timeout | Trigger | Grants (least privilege) |
|---|---|---|---|---|
| `truffe-pet-health-<env>-api-records` (new) | Api | 512 MB / 10 s | HTTP API | main: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` (+ `TransactWriteItems` via the item actions) on the table, `index/LSI1`, `index/LSI2`; SSM `GetParameter` on `api/cursor-hmac-key` **and** `api/email-hmac-key` (D17 of 004: rate limit subject hash). No S3, no KMS, no SES, no Cognito |
| `api-reminders` (004, changed) | Api | unchanged | unchanged | unchanged: the dashboard reads GSI1 and the base table, which the 004 grant covers. Dose marks reuse the occurrence routes and grants |
| `notification-sweep` (004, changed code) | Workflows | unchanged | unchanged | unchanged: the dose chain is `TransactWriteItems` (Update, Delete, Put) on `PET#` items plus entry puts, all inside the 004 grant (T007 confirms `DeleteItem`) |
| `api-pets` (003) | Api | unchanged | unchanged | unchanged (the 004 listener already cancels any series kind) |

**DynamoDB**: no table, index or capacity change. `HealthRecord` gets its first writer (attributes in data-model §2.1); `ReminderSeries` gains the kinds `dose` and `appointment`; `ReminderOccurrence` gains `completedAt`. Dev capacity per action (data-model §4): a record create is 1-2 base WCU (+ LSI copies) plus, with a reminder, the 004 series create (≈ 16-22 base + 2 GSI1 + ≤ 9 GSI2 WCU, absorbed by burst); one dose chain step is ≈ 6 base + 2 GSI1 + 1 GSI2 WCU, at most 12 per course and day.

**CloudWatch**: no new alarm (the existing stage-level `Api5xxRateAlarm` covers `api-records`). Free widgets on the existing dashboard: `api-records` p95 latency and errors, `GET /v1/dashboard` p95 (route metric). Structured log outcomes: `RecordWritten { category, op, outcome }`, `DoseChainAdvanced { outcome }`, `DashboardRead { pets, items, ms }`: ids and counts only.

**Cognito, S3, KMS, SES, EventBridge, SQS, Step Functions**: no change.

**IAM impact** (owner: aws-iam-security-engineer, T007 before, T027 after synth):
- **Boundary**: no change expected. `DdbItems` (table and indexes of the env), `SsmConfig`, `Logs`, `NoResourceLevel` (X-Ray) cover `api-records`. T007 confirms that `index/LSI2` matches the `DdbItems` resource pattern.
- **CFN execution policies**: no change expected. Part 1 `LambdaEnvFunctions` covers the function and its permission; the HTTP API routes and integrations are covered by the 000/003/004 API statements. T007 checks the route and integration actions against the part that holds them.
- **Deploy role (dev)**: no change (no new smoke invoke; the existing HTTP smoke calls `GET /v1/dashboard` without a token and expects 401, which needs no IAM).
- **Maintainer policies**: no change (the read-only policy already covers `/aws/lambda/truffe-pet-health-<env>-*` log groups and the env functions by prefix; T007 confirms).
- Size table and changelog in `iam/README.md` (T027, even when nothing changes: "re-measured, unchanged").

**CI/CD impact**:
- `infra/scripts/check-bundles.mjs` (004) already imports every synthesized bundle; T026 confirms that `api-records` is in its list and that its registration markers are asserted (D15).
- `lighthouserc.json` adds `/app` (dashboard) and `/app/pets/<fixture-id>/records`.
- `tests/smoke` adds `GET /v1/dashboard` and `GET /v1/pets/<any>/records` without a token → 401 (route deployed, authorizer attached).
- The new acceptance suites run in the existing acceptance step.

**Stack deviations**: none. **Naming deviation from architecture §5 (not a stack deviation)**: the health context's HTTP Lambda is named `api-records` instead of `api-health`, because `/v1/health` (platform probe) and `packages/shared/src/api/health.ts` (its schema) already use "health". The dashboard lives in `api-reminders`, as §5 already says. T009 records both in an amendment note of architecture §5.

## Cost impact (owner constraint)

Prices: eu-west-1 list prices, 2026-12, to verify. Volumes per NFR-008: dev ≈ 20 users; prod month 1 ≈ 200 MAU; prod month 12 ≈ 2,000 MAU, ≈ 30 records and ≈ 40 API calls per active user per month, and ≈ 300 active courses.

| Item added by 005 | Always-free / pricing | dev | prod month 1 | prod month 12 |
|---|---|---|---|---|
| Lambda `api-records` (≈ 100-200 ms × 512 MB per call) | 1 M requests + 400,000 GB-s/month always free, shared; then USD 0.20/M and USD 0.0000133/GB-s (arm64) | 0 | 0 | 0 (≈ 0.02 if billed) |
| API Gateway HTTP API (records, timeline, dashboard; no polling) | USD 1.11/M, no always-free | ≈ 0.005-0.01 | ≈ 0.01 | ≈ 0.09-0.15 |
| DynamoDB: records, dose chain (≤ 12 steps per course and day), dashboard reads | dev inside 25/25 provisioned; prod on-demand (USD 0.705/M writes, 0.1415/M reads, to verify) | 0 | ≈ 0.01 | ≈ 0.05-0.15 |
| Sweep work for dose entries (004 function, ≈ 3,600 extra dose entries/month at month 12) | same Lambda always-free | 0 | 0 | ≈ 0.01 |
| CloudWatch Logs (1 new log group, 30 d) | 5 GB ingestion free per account, then USD 0.57/GB | < 0.01 | < 0.01 | ≈ 0.01 |
| X-Ray (active tracing per request, like the other API functions) | 100,000 traces/month free, then USD 5/M | 0 | 0 | ≈ 0.01 |
| **Total added** | | **≈ USD 0.01-0.02** | **≈ USD 0.02-0.03** | **≈ USD 0.15-0.35** |

NFR-031 still holds (architecture §14: dev ≈ USD 2.5-3.5 with 004, prod month 12 ≈ USD 19-28, against USD 20 and 60). Future cost triggers: none from 005. Dose emails, once SES is enabled (OQ-1), add ≈ USD 0.10 per 1,000 dose emails (off by default, FR-072).

### Design decisions recorded for 005

| # | Decision | Rationale |
|---|---|---|
| D1 | **One HTTP Lambda `api-records`** for the 10 record routes (health context, architecture §5), with `@middy/http-router` and the `route()` options of 002 to 004; the dashboard is one more route in `api-reminders` (§5 puts F-010 in the reminders context, and the dashboard reads the same GSI1 items as the calendar). | one role per context; the dashboard reuses `expandSeries`, `occurrenceState` and the calendar mappers without a second bundle |
| D2 | **One `HealthRecord` item per record** with a `category` discriminator; Zod discriminated unions in `packages/shared/src/api/records.ts` (create, patch and view per category). | global model §4.2; one repository, one timeline query |
| D3 | **Reminders of records reuse the 004 engine.** Boosters (FR-065) and antiparasitic recurrences (FR-068) are **user-managed** `kind = 'reminder'` series created through `createSeries` with `sourceRecordId`; appointments (FR-076) and courses (FR-071) are **record-managed** series (`kind = 'appointment'`, `kind = 'dose'`) that the reminder routes refuse to edit, cancel or delete (`managed_by_record`). | one calendar, one sweep, one sender, one notification centre; the user keeps control of plain reminders while record-owned items stay consistent with their record |
| D4 | **Dose chain** (CL-09): only the next dose is stored `pending` with one lead-0 entry; the 004 sender calls `advanceDoseChain` after processing it; past unrecorded doses are projected (`not_recorded`), and marking one materialises it. `doseSlot(schedule, start, seq)` is pure and computed from the start (wall-clock arithmetic in the owner's zone, Luxon gap-forward rule of 004). | every dose gets its in-app reminder (FR-072) with at most one stored pending dose and one GSI2 entry per course; no per-course job, no new schedule; DST-safe like 004 |
| D5 | **Two-step writes with replay healing**: the record transaction (`ConditionCheck META` owner + active, `Put REC attribute_not_exists`) then the linked series through the 004 internal API, both with ids derived from the same `Idempotency-Key` (`#booster`, `#recurrence`, `#appointment`, dose `idFromKey(sub, 'dose', key)`). A retry with the same key completes the missing step. | keeps 004's create transaction untouched; the same healing pattern as the 004 entry writes |
| D6 | **Computed values are derived at read time, never stored**: rabies classification (CL-04, provisional), status per valence (CL-06), course status (CL-08), dose display states (CL-09), `echinococcusCountsForTravel` (CL-07). Only owner inputs are stored. | the 003 passport-model principle: 009 and 010 change rules without a backfill; nothing goes stale with time |
| D7 | **Provisional rabies classifier** in `packages/shared/src/records/rabies-classification.ts` marked `provisional: true` (like `pets/rule-params.ts`), RULE-RAB-4 reading only; 009 replaces the module and re-runs US-025. | FR-063 must show a computed value now; the rules engine (ADR-0007) is 009 |
| D8 | **No GSI2 `APPT#` bucket.** FR-077's question is driven by the appointment series' pending occurrence with a past due date, which the dashboard and calendar already read through GSI1 `AGD#P#`. `gsi2.appointmentDue` stays in `keys.ts`, marked unused (global data model v1.8). | saves GSI2 writes (3 WCU in dev) and a job nobody needs |
| D9 | **Timeline query plan**: one category → LSI2 range; several or none → LSI1 range with a category filter; text → `contains(searchText, :wN)` per word on the normalised `searchText`; newest first; page 50; signed cursor. | AP-11/AP-12 of the global model; FR-080 searches a few hundred records per pet; no search index (global model §3 "Rejected") |
| D10 | **Optimistic locking everywhere** (`If-Match`, 409 with `details.current`), with a conflict dialog offering Reload or Overwrite and keeping the draft. | FR-213, NFR-034; same contract as 003/004 |
| D11 | **Dashboard read** (`reminders/dashboard.ts`): 4 parallel GSI1 queries (`PET#active#`, `AGD#P#` ≤ today + 30, `AGD#H#<today>`, `RSER#`), projection of reminder and appointment series to today + 30, dose expansion for today and the 30-day counts, collapse of courses, ISO weeks in the owner's zone. No S3 signing (photos from `GET /v1/pets`). | NFR-001 (one request, bounded reads), no IAM widening of `api-reminders` |
| D12 | **Extension slots** for FR-046 and FR-047: optional `trips` and `imports` fields (absent in 005) and `DashboardSection` slots that render nothing when absent. | 007 and 010 add data without a layout change; no fixture breaks (004 lesson) |
| D13 | **All new response fields on 004 schemas are optional**, and the new 005 response fields that later slices fill (`documents`, `linkedReminders`, `warnings`) are present from day one. The shared e2e fixtures get default handlers for `/v1/dashboard`, `/v1/pets/*/records*` and `/v1/pets/*/health-status` in the same task that adds the client calls (T015). | 004 lesson "required new fields break older fixtures" |
| D14 | **Shell change** (`/app` index → dashboard) runs the **full** Playwright suite locally before the PR (T031), and every lazy dashboard section reserves its size. | 004 lesson: shared shell changes broke 27 older specs in CI |
| D15 | **Explicit registration** in `sideEffects: false` bundles: `records/handler.ts` calls `registerRecordHooks()` and `initRateLimitDeps()` at module load (exported functions, not bare imports); the sweep handler calls `registerDoseChain()` (sender hook). `check-bundles` asserts a marker per registration. | 004 lesson (bare side-effect imports were tree-shaken) |
| D16 | **Handlers take one argument** (or `(event, context)`); clocks are injected through module setters in tests. | 004 lesson (`(event, now = new Date())` broke on Lambda) |
| D17 | **Reserved words**: `expectAllCommandsSafe(ddbMock)` in every 005 repository and handler test. 005 attribute names that are or may be reserved: `status`, `date`, `time`, `zone`, `name`, `type`, `state`, `version`, `kind`, `route`, `end`, `start`, `count`, `days`, `every`. Every expression uses `#placeholders`. | 003/004 lesson |
| D18 | **Search text normalisation** in shared (`normaliseSearch`: NFKD, strip combining marks, lower case, collapse spaces), used to write `searchText` and to normalise `q`, so the client never needs it. | FR-080 "Nobivac", French accents ("stérilisation") |
| D19 | **Dosage is never touched**: `dosageText` bypasses the trim transform of the other text fields, is compared byte for byte in tests, and is rendered with `white-space: pre-wrap` through `UserText` (003). | FR-073 |
| D20 | **Acceptance data reuse**: one main user (004 helper), user B with no pet for US-019, pets found or created by a fixed name and reused across runs, records created per run and deleted at the end of each suite (no SFN), dose notifications driven by the 004 sweep test mode. | Cognito sign-up caps, Step Functions free tier used up (FU4-02) |

## Constitution Check

_GATE: must pass before Phase 0 research. Re-checked after Phase 1 design._

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" maps 26 FRs, 9 USs, 4 re-run scenarios, 2 extension points and 15 NFRs.
- [x] Default AWS serverless stack (Principle X): HTTP API, Lambda, DynamoDB, CDK. No deviation. The function name `api-records` refines architecture §5 (amendment note, T009).
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T007 (pre-check) and T027 (post-synth reconciliation, size table, changelog). No new permission is expected.
- [x] Authorizer + in-handler authorization on every route; Zod at boundaries: 11 routes on the JWT authorizer, session guard, `loadOwnedPet` (404) on every pet-scoped route; strict schemas in `packages/shared/src/api/{records,dashboard}.ts`.
- [x] No `Scan`; keys match data-model.md: GetItem, BatchGetItem, Query (base, LSI1, LSI2, GSI1), TransactWrite and BatchWrite only.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): ≈ USD 0.01-0.35 per env per month; nothing fixed.
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: `api-records` and its log group follow the 000 helpers.
- [x] Accessibility (Principle XIV): status labels with icons and text (never colour alone), keyboard quick actions, focus management after actions, the conflict and delete dialogs focus-trapped, 44 px targets, 320 px layouts, axe in component tests and Playwright, DISC-1 and DISC-5.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: no public route, no new secret, no S3 or KMS grant, no health content in logs (CL-21), no AI.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/005-health-records-dashboard/
├── spec.md
├── plan.md                    # this file
├── data-model.md
├── contracts/openapi.yaml
├── tasks.md
└── checklists/requirements.md
```

### Source Code (repository root; new files marked +, changed files marked ~)

```text
packages/shared/src/
├── model/keys.ts                          ~ series kinds, HEALTH_RECORD_CATEGORIES, gsi2.appointmentDue marked unused, dose id scope
├── records/valences.ts                    + species valence lists (FR-062)
├── records/vaccination-status.ts          + vaccinationStatus (FR-066)
├── records/rabies-classification.ts       + classifyRabies, provisional (FR-063, D7)
├── records/echinococcus.ts                + echinococcusCountsForTravel (FR-069)
├── records/search.ts                      + normaliseSearch, buildSearchText (FR-080, D18)
├── records/titles.ts                      + timeline title/subtitle per category (catalogue keys)
├── records/limits.ts                      + text maxima, date windows, RECORD_RATE_SCOPES
├── time/doses.ts                          + doseSlot, expandDoses, firstSeqAfter, dosesPerDay, courseLastDay (FR-070, FR-071, D4)
├── time/planning.ts                       ~ kind-aware: dose = lead 0 only, no follow-ups for dose and appointment
├── api/records.ts                         + Zod mirrors (create/patch/view per category, timeline, doses, health status, stop, complete, cancel)
├── api/dashboard.ts                       + Zod mirrors (dashboard response, item kinds, extension fields)
├── api/reminders.ts                       ~ optional fields and widened enums (plan "Changed 004 contracts")
└── i18n/{fr,en}/{records,dashboard}.json + namespaces; ~ reminders.json, calendar.json, notifications.json, email.json, errors.json, common.json

services/api/src/
├── records/handler.ts                     + router (10 routes), explicit registrations (D15)
├── records/repository.ts                  + get/put/update/delete with keys, LSI keys, searchText, version, ddb-errors mapping
├── records/create.ts                      + POST per category, two-step writes with replay healing (D5)
├── records/update.ts                      + PATCH per category, course edits, appointment reschedule
├── records/delete.ts                      + DELETE with reminders=cancel|keep, managed series removal
├── records/appointments.ts                + complete, cancel (FR-077)
├── records/courses.ts                     + stop, doses list (AP-15), repair (FR-074)
├── records/timeline.ts                    + timeline query plan (D9), signed cursor
├── records/health-status.ts               + vaccination status, active conditions, active courses
├── records/linked-series.ts               + booster, recurrence, appointment and dose series through the 004 internal API
├── records/view.ts                        + mappers (origin, classification, warnings, linkedReminders, documents: [])
├── records/rate-limits.ts                 + health-write-sub
├── reminders/doses.ts                     + createDoseSeries, advanceDoseChain, reseedDoseChain, markPastDose, endDoseSeries, replaceDoseSeries, listDoses
├── reminders/dashboard.ts                 + GET /v1/dashboard (D11)
├── reminders/handler.ts                   ~ + dashboard route
├── reminders/occurrences.ts               ~ kind branches: dose done/skip (current or past), managed_by_record guards, appointment internal close
├── reminders/series.ts                    ~ managed_by_record guards on edit/cancel/delete; internal bypass for records
├── reminders/calendar.ts                  ~ kinds appointment and dose, dose expansion, recordId, dosageText
├── reminders/view.ts                      ~ kind-aware actions and views, record summary
├── notifications/materialise.ts           ~ dose entries (lead 0, channels from doseEmails), no follow-ups for managed kinds
├── notifications/sender.ts                ~ dose chain hook after finalise (registered, D15), dose params
├── notifications/templates.ts             ~ dose section (dosage verbatim + DISC-5), appointment wording
└── notifications/sweep-handler.ts         ~ registerDoseChain() at load

apps/web/src/
├── api/{records,dashboard}.ts             + TanStack Query hooks (If-Match, Idempotency-Key per submission, 409 conflict handling)
├── dashboard/routes.ts                    + lazy `/app` index; ~ app/routes.tsx (AppPlaceholder replaced)
├── dashboard/DashboardPage.tsx            + sections, empty state, reserved slots
├── dashboard/components/*                 + PetCard, NeedsAttentionList, UpcomingWeeks, QuickActions, DashboardSection, EmptyState
├── records/routes.ts                      + lazy record routes
├── records/TimelinePage.tsx               + filters in the URL, search, pagination, empty states
├── records/RecordDetailPage.tsx           + origin line, linked reminders, delete dialog, course doses, appointment actions
├── records/RecordFormPage.tsx             + category picker + subforms, prefill from 004 done, future-date offers
├── records/forms/*                        + VaccinationFields, BoosterProposal, AntiparasiticFields, RecurrenceFields, MedicationFields,
│                                            DoseScheduleEditor, VisitFields, AppointmentFields, ConditionFields
├── records/components/*                   + ConflictDialog, DeleteRecordDialog, OriginLine, DoseList, StopCourseDialog, CompleteAppointmentDialog
├── pets/PetProfilePage.tsx                ~ condition badges, vaccination status, courses in progress, latest records (CL-19)
├── calendar/components/DetailPanel.tsx    ~ kinds, record summary, flag removed, appointment and dose actions
├── calendar/components/CalendarItem.tsx   ~ kinds (icons, not draggable when managed)
├── calendar/useDragReschedule.ts          ~ managed items not draggable
├── pages/ImportComingSoon.tsx             + placeholder for `/app/imports/new` until 007 (OQ-13)
├── components/ui/{StatusBadge,ConditionBadge,FilterChips,WeekHeading,Disc5Notice}.tsx + design system (props only)
└── styles/{dashboard,records}.css         + page styles (tokens, minmax(0, 1fr) grids)

infra/
├── lib/stacks/api-stack.ts                ~ api-records + 10 routes + grants; dashboard route on api-reminders
├── lib/stacks/observability-stack.ts      ~ widgets (no alarm)
└── test/**                                ~ assertions: routes, grants, expectSsmRead on api-records, no S3/KMS grant on api-reminders

iam/README.md                              ~ changelog + size table re-measured (no policy change expected)
lighthouserc.json                          ~ /app, /app/pets/<id>/records
tests/
├── contract/openapi-005.test.ts           + Zod <-> OpenAPI, router <-> contract
├── acceptance/cross-account/registry.ts   ~ + 11 routes and the dose/appointment branches
├── acceptance/records/*.acceptance.test.ts + US-018, US-019, US-024..US-030, reruns; helpers (reused users and pets)
├── smoke/records.smoke.test.ts            + 401 without token on the new routes
└── e2e/{dashboard,records,record-forms,courses}.spec.ts + mocked UI flows, axe, 320 px, CLS; ~ fixtures (default handlers)
docs/architecture/{architecture,data-model}.md ~ §5 amendment (api-records, dashboard), global data model v1.8
docs/runbooks/notifications.md             ~ dose chain: behaviour after an outage > 24 h, repair
```

### Configuration (`infra/config`)

No new `EnvConfig` key. `api-records` gets the existing env vars of API functions (`MAIN_TABLE_NAME`, `APP_ENV`, `CURSOR_HMAC_KEY_PARAM`, `EMAIL_HMAC_KEY_PARAM`, `POWERTOOLS_*`). Constants in code: timeline page 50 (max 100), `q` ≤ 100 characters, dashboard horizon 30 days, ≤ 12 doses per day, schedule `every` 2-72 h, course length ≤ 365 days when bounded, `health-write-sub` 300/h.

### Stack outputs

`RecordsApiFunctionName` (Api) for the runbook and the acceptance helpers.

## Changes to slices 000 to 004 (all additive, recorded for the reviewers)

| Area | Change | Why |
|---|---|---|
| `keys.ts` | series kinds, dose id scope, `gsi2.appointmentDue` unused | D3, D4, D8 |
| `api/reminders.ts` | optional fields and widened enums | CL-18, D13 |
| `time/planning.ts` | kind-aware leads (dose lead 0, no follow-ups for managed kinds) | CL-09, CL-10 |
| `reminders/occurrences.ts`, `series.ts`, `view.ts` | dose and appointment branches, `managed_by_record` guards | CL-09, CL-10, CL-18 |
| `reminders/calendar.ts` | dose expansion, kinds | CL-18 |
| `reminders/handler.ts` | dashboard route | D1 |
| `notifications/{materialise,sender,templates,sweep-handler}.ts` | dose entries, chain hook, dose email section | D4, CL-09 |
| `apps/web` app shell | `/app` index = dashboard; nav "Home" | US-018, D14 |
| `apps/web` calendar | kinds, managed items, flag removed | CL-18 |
| `apps/web` pet profile | health sections | CL-19 |
| `tests/e2e/fixtures` | default handlers for the new routes | D13 |

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R-1 | The 004 engine changes (occurrences, sender) regress reminders | every 004 test stays green; a dedicated regression run of the 004 depth suite (`notifications/scenarios/*`) in T029; kind branches are additive (`kind === 'dose'` / `'appointment'` paths only) |
| R-2 | A sweep outage of more than 24 h stops dose chains (entries older than 24 h are never queried) | CD-2 alarm of 004 fires; doses stay visible (projected); any course action re-seeds; runbook step "after an outage > 24 h, open each active course or run the repair route" (T041); low impact (in-app reminders only) |
| R-3 | Dev GSI1 (5 WCU) throttles when acceptance creates many records with reminders | pace creates at ≥ 3 s (004 rule), BatchWrite `UnprocessedItems` loop, burst capacity; the data modeler reviews the numbers (T002) |
| R-4 | The dashboard read grows with many series (each projected to today + 30) | bounded: ≤ 100 active series per user in practice, `expandSeries` capped at 500 items; NFR-001 measured in T037 |
| R-5 | The shell change breaks older e2e specs (FU4-01 flakiness, 004 lesson) | default fixture handlers (T015), full Playwright run before the PR (T031), skeletons with reserved space |
| R-6 | Timeline text search with `FilterExpression` returns sparse pages | the UI loads the next page on scroll or "More"; at most a few hundred records per pet; documented |
| R-7 | Provisional rabies classification misleads before 009 | label "(computed)" + `provisional` flag; the UI shows "rule being verified" like 003; 009 replaces it |

## Complexity Tracking

Empty: no constitution violation.

## Open questions for the owner (also in the return message)

**Owner gate (existing, not decided by 005)**

- **OQ-1**: SES sender. Dose emails (FR-072) and the appointment day-before email are built and verified up to the SES call; inbox delivery is ENVIRONMENT-BLOCKED (spec table).

**Cost decisions**: none (top of this file).

**Non-blocking product questions (defaults applied, change later without re-design)**

- **OQ-2**: the dashboard rabies slot shows "Rabies validity: not computed yet" until 009 (feature map rule 5).
- **OQ-3**: FR-063's computed classification is provisional (RULE-RAB-4 reading: booster within the previous validity, else primary; unknown without the previous "valid until") until 009.
- **OQ-4**: vet and clinic are free text until 006 adds the contact picker.
- **OQ-5**: linked documents and the "source document" link appear with 006 and 007 (`documents: []` until then).
- **OQ-6**: courses are collapsed into one item in the pet card's "next 3" and in each week of "next 30 days"; "Needs attention" lists only today's unrecorded doses (older unrecorded doses are not listed or counted). Alternative: list every dose (noisy with 3 doses a day).
- **OQ-7**: "every N hours" accepts 2 to 72 hours in local wall-clock time; times of a day are at least 30 minutes apart; at most 12 doses per day.
- **OQ-8**: the schedule and start of a course cannot change once a dose is recorded (stop it and record a new course). The end date, dosage text, route, prescriber, notes and dose emails can change at any time.
- **OQ-9**: appointments get no overdue follow-up notifications; the "did it take place?" question is asked in the app (dashboard and calendar). Alternative: a follow-up notification the day after.
- **OQ-10**: weight entries are not part of the health timeline (they have their own screen, 003).
- **OQ-11**: deleting a record but keeping its reminders keeps the reminder and removes its link to the record.
- **OQ-12**: editing a vaccination's "valid until" does not move an existing booster reminder; the record view shows the reminder's date next to the new "valid until" with an "Edit reminder" link.
- **OQ-13**: "Import from a passport or document" opens a "coming soon" page until 007.
- **OQ-14**: a planned appointment of a pet that becomes deceased or rehomed stays planned in the record history (its reminder is cancelled by 004).
- **OQ-15**: the booster proposal is off by default when "valid until" is already in the past (historic vaccination), on otherwise.

**Blocking product questions**: none.
