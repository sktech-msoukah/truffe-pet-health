# Feature Specification: Reminders, calendar and email

**Feature Branch**: `004-reminders-calendar-email`
**Created**: 2026-12-24
**Status**: Ready for implementation. There is no blocking product question. The owner has four cost decisions (CD-1 to CD-4) and the non-blocking questions OQ-2 to OQ-12 in plan.md, each with a default. Real email delivery stays behind the existing owner gate OQ-1 (no SES sender on dev).
**Input**: Feature map row 4 (`docs/architecture/feature-map.md` v1.1); product definition v1.1 (F-019, F-020, F-021, J3, J7, the business data entities Reminder, Reminder occurrence and Notification, A-12, A-14); architecture v1.1 §5, §8.2 (AP-16 to AP-24), §11, §15, §16; global data model v1.5 (§4.1, §4.2, §5, §6, §7, §8, §9, §11); ADR-0002, ADR-0003, ADR-0006, ADR-0012, ADR-0014, ADR-0016. Also slices 000 to 003 as delivered: `services/api/src/platform/*`, `identity/mail/mailer.ts`, `account/{registry,preferences,deletion,export-worker,jobs}.ts`, `pets/{hooks,status}.ts`, `packages/shared/src/model/keys.ts`, `infra/lib/stacks/messaging-stack.ts`, `infra/lib/constructs/app-function.ts`. Finally, the orchestrator brief of 2026-12-24 (owner constraints and the lessons of 003 dev acceptance).

## Scope and traceability notes

- Slice 004 owns **25 FRs** and **9 USs** (feature map, per-slice table): FR-083 to FR-107 and US-031 to US-039. They are copied below **verbatim with their original IDs**. No FR or US is renumbered, and no new product ID is created. Refinements are clarifications `CL-xx` that cite the FR they detail.
- **Scenarios of earlier slices that 004 re-runs** (feature map rule 3, binding):
  - **US-022 "Mark as deceased" (003)**, FR-099 part. "Her reminders are cancelled" and "hidden from … calendar" run here. The dashboard part runs in 005.
  - **US-022 "Delete permanently" (003)**, reminders part. The pet purge already empties `PET#<petId>` and deletes `NE#<petId>#`. 004 re-runs it with real series, occurrences and entries.
  - **US-011 "No more emails after deletion" (002, FR-024)**. 004 re-runs it end to end at the sender boundary.
  - **US-008 "reminder emails are sent at 07:30 Dublin time" (002, FR-017, FR-019)**. 004 re-runs it on the entry slots and the sweep. Inbox delivery is ENVIRONMENT-BLOCKED (OQ-1).
  - **US-008 "Disable email reminders … I still receive security and account emails" (002)**. 004 re-runs the reminder part.
- **Scenarios that later slices complete** (rule 3):
  - FR-084 lists "appointments, medication doses, travel dates and travel deadlines". In 004 the calendar shows **reminder occurrences**: every category, including appointment-category reminders with a time. The calendar item model is open (`kind`). **005** adds appointment records and medication doses and re-runs US-031 "Items distinguishable" with them. **010** adds trips and travel deadlines.
  - FR-086 "open the related record": the action exists when `sourceRecordId` is set. Records arrive in **005**, which re-runs US-032 "Detail panel" for that action.
  - FR-093 "offer to create the corresponding health record pre-filled": 004 returns the prefill and shows the offer. Saving the record is the **005** record form, and 005 re-runs the record part of US-034 "Done creates record and next occurrence". 004 runs the "next occurrence" part (OQ-5).
  - FR-100 lists "import ready or failed" (007) and "travel result changed" (010). 004 delivers the centre and the `writeNotification` helper, and wires reminders, export ready (002) and security events. 007 and 010 add their types.
- **ENVIRONMENT-BLOCKED by OQ-1** (no SES sender on dev, SES sandbox, no domain; enabling SES is an owner cost gate). The email path is built and unit-tested, and on dev every step up to the SES call is verified (entries, slots, grouping, rendered content, markers with outcome `skipped: NO_SENDER`, in-app notifications). **Inbox delivery** is not verified for the scenarios marked **[ENV-BLOCKED: OQ-1]** below. The list is in the "ENVIRONMENT-BLOCKED scenarios" table at the end of this spec.
- **Carry-overs from 000 to 003** (binding): ownership answers 404 (NFR-010). `loadOwnedPet` is never cached and is strongly consistent. Read-only pets answer 409 `RESOURCE_READ_ONLY`. Deterministic ids come from `Idempotency-Key`. Ids are `Id26`, never a strict ULID check. Condition-failure items are read only through `platform/ddb-errors.ts`. Never cache a deny. No `Scan`. No new browser storage. Lazy routes. The error model is `{ code, message, details? }`, with `params.code` wire codes on refines. Other carry-overs: the signed cursor, the export and purge registry, the pet purge units, the `onPetStatusChanged` and `onNotifyPreferencesChanged` hooks, the mailer's "skipped" degradation, and `useUserFormat()`, `useFormDraft` and `useOfflineAwareSubmit`.
- **Lessons from 003 dev acceptance** (binding, plan D16 to D20):
  - DynamoDB reserved words go through `ExpressionAttributeNames`, and a unit guard asserts this on every captured command.
  - Every Lambda that rate-limits or hashes gets `ssm:GetParameter` on `api/email-hmac-key`, and an infra test asserts it.
  - Every built bundle is imported in pure ESM in CI.
  - Every refine carries `params.code`.
  - A post-deploy smoke step exercises the sweep and the sender.
- **NFRs verified here** (architecture §16): NFR-006 (primary), NFR-022 (keyboard rescheduling, accessible emails), NFR-023 (DST, month end, leap year, primary for reminders), NFR-029 (late or failed reminder sending), NFR-030 (deliverability, partly ENVIRONMENT-BLOCKED), NFR-034 (double "Done"). Extended here: NFR-001, NFR-002 (calendar month view with 200 items ≤ 1 s), NFR-009, NFR-010, NFR-011, NFR-013, NFR-014, NFR-020, NFR-021, NFR-024, NFR-031, NFR-032.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-019 Interactive calendar**

- **FR-083** The system MUST provide month, week and agenda (list) views of the calendar; the default view MUST be month on wide screens and agenda on phones.
- **FR-084** The calendar MUST show reminders, appointments, medication doses, travel dates and travel deadlines, distinguished per pet by colour and per category by icon and label (never by colour alone).
- **FR-085** The system MUST allow filtering the calendar by pet(s) and category; the filter MUST persist on the device.
- **FR-086** Selecting an item MUST open a detail panel with the available actions: mark done, snooze, skip, reschedule, edit and open the related record.
- **FR-087** The system MUST allow quick creation of a reminder or appointment from a selected day (pet, title, category, date and time, recurrence, lead times).
- **FR-088** The system MUST allow rescheduling an item by drag-and-drop on pointer devices and by a date picker on all devices, including keyboard-only use.
- **FR-089** The system MUST provide navigation to today, the previous and next period, and a chosen date.

**F-020 Reminders, recurrence and states**

- **FR-090** A reminder MUST have: pet, title, category (vaccination, antiparasitic, medication, appointment, travel, weight, other), due date with optional time, recurrence rule, lead times (chosen among 0, 1, 3, 7, 14, 30 and 60 days), channels, notes and an optional link to a source record.
- **FR-091** The system MUST support recurrence: none; every N days, weeks, months or years; ending never, after N occurrences or on a date. A monthly recurrence on a day that does not exist in a month MUST fall on the last day of that month.
- **FR-092** The system MUST compute reminder states in the user's time zone: scheduled, due soon (due within 7 days), due today, overdue, done, skipped, cancelled.
- **FR-093** Marking a reminder done MUST record the completion date (default today, editable, not in the future). For vaccination and antiparasitic reminders, the system MUST offer to create the corresponding health record pre-filled. For a recurring reminder, the next occurrence MUST be computed from the due date or from the completion date according to the reminder's "repeat from" setting (default: completion date).
- **FR-094** The system MUST allow snoozing a reminder's notifications by 1 day, 3 days, 1 week or to a chosen date; snoozing MUST NOT change the due date or the overdue state.
- **FR-095** The system MUST allow skipping one occurrence of a recurring reminder, with an optional reason, and schedule the next one.
- **FR-096** For a recurring reminder, edits MUST apply either to "this occurrence" or to "this and following occurrences", as chosen by the user.
- **FR-097** The system MUST allow cancelling or deleting a reminder; a cancelled reminder MUST send no further notification.
- **FR-098** For an overdue reminder, the system MUST send follow-up notifications 1 day and 7 days after the due date and then stop; the user MAY disable follow-ups in preferences.
- **FR-099** The system MUST automatically cancel future reminders of a pet that becomes deceased or rehomed, or is deleted.
- **FR-100** The system MUST provide an in-app notification centre listing notifications (reminders, import ready or failed, export ready, travel result changed, security events) with an unread counter and mark-as-read.

**F-021 Email reminders and digest**

- **FR-101** The system MUST send a reminder email at the user's preferred time (in the user's time zone) on each lead-time day and on the due day, when email reminders are enabled globally and on the reminder; reminders with a due time (appointments, doses) MUST use the lead time relative to that time when the lead time is 0 days.
- **FR-102** The system MUST group into one email all reminder notifications due for the same user at the same sending time.
- **FR-103** Reminder emails MUST contain the pet name(s), item titles, due dates and states, a link to the item, and a link to manage preferences; they MUST support one-click unsubscription from reminder emails; they MUST NOT contain owner address, phone or document content.
- **FR-104** When the weekly digest is enabled, the system MUST send every Monday at the preferred time a summary of overdue items and items due in the next 7 days; no digest is sent when there is nothing to report.
- **FR-105** After a permanent delivery failure or a spam complaint, the system MUST stop sending reminder emails to that address and show an in-app banner asking the user to check or change the email address.
- **FR-106** Account and security emails (verification, password reset, email change, MFA change, export ready, deletion confirmation, material terms change) MUST be sent regardless of reminder preferences.
- **FR-107** If a scheduled sending is missed because of an outage, the system MUST send it within 24 hours of the planned time if the item is not yet done; otherwise it MUST only appear in-app.

Cited but owned elsewhere: **FR-017** and **FR-019** (002): preferences and display in the user's zone. 004 adds the follow-up switch of FR-098 to the same `notify` object. **FR-024** (002): account deletion stops emails. **FR-054** and **FR-055** (003): pet status and deletion. **FR-039** (001): offline behaviour of the new screens. **FR-071**, **FR-072** and **FR-077** (005): doses and appointment records plug into the same series and entries.

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-002** On a mid-range phone over 4G, the dashboard MUST reach Largest Contentful Paint ≤ 2.5 s (p75), Interaction to Next Paint ≤ 200 ms and Cumulative Layout Shift ≤ 0.1; calendar month view with 200 items MUST render in ≤ 1 s.
- **NFR-006** 99% of reminder notifications MUST be handed to the delivery channel within 15 minutes of the scheduled time; a given occurrence and lead-time MUST never be notified twice on the same channel.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-030** Email deliverability: sending domain authenticated (sender policy, domain signature, domain policy aligned); bounce rate < 2% and complaint rate < 0.1%.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-034** Concurrency: simultaneous actions from several devices MUST never create duplicates or lose updates (FR-093, FR-213, FR-214).

---

## User Scenarios & Testing _(mandatory)_

Scenarios are copied from the product definition with their IDs. Scenarios marked _(004 refinement)_ add testable detail from the clarifications below and do not change the meaning. **[ENV-BLOCKED: OQ-1]** marks the part of a scenario that needs a real inbox. Every such scenario also has a dev-verifiable part, stated under it.

### US-031 - See and filter all pets' care in one calendar (Priority: P1)

As Marc, I want to see all my pets' care in one calendar and filter it, so that I can plan my week. _(FR-083, FR-084, FR-085, FR-089)_

**Why this priority**: the calendar is the core loop (J3). Every reminder action starts from it.

**Independent Test**: on dev, create reminders for two pets, then open `/app/calendar` on desktop and at 320 px. Switch views, filter, reload, then jump to a date. Suites: `tests/acceptance/reminders/us-031.acceptance.test.ts` and `tests/e2e/calendar.spec.ts`.

```gherkin
Scenario: Views [FR-083]
  Given I use a desktop browser
  When I open the calendar
  Then the month view is shown and I can switch to week and agenda
  Given I use a phone
  Then the agenda view is shown by default

Scenario: Items distinguishable [FR-084]
  Then each item shows the pet colour, a category icon and a text label

Scenario: Filter persists [FR-085]
  When I filter on "Rex" and "Medication"
  And I reload the app on the same device
  Then the filter is still applied

Scenario: Navigation [FR-089]
  When I choose "Jump to date" 2027-03-01
  Then the calendar shows March 2027, and "Today" brings me back

Scenario: Empty period [FR-083]
  Given no item in January 2027
  Then the agenda shows "Nothing planned" with a "Add a reminder" action
```

004 runs "Items distinguishable" for reminder occurrences of every category. 005 re-runs it with appointment records and doses, and 010 with trips and deadlines.

Refinements _(004)_:

```gherkin
Scenario: Projected occurrences of a recurring reminder [FR-083] [FR-091] (CL-04, CL-14)
  Given "Vermifuge" for Rex is due 2026-12-01 every 3 months
  When I open March 2027
  Then the 2027-03-01 occurrence is shown, although only the 2026-12-01 occurrence is stored

Scenario: Archived pets are hidden [FR-054] [FR-084] (CL-13, CL-14)
  Given Mina is deceased
  Then none of Mina's items appear in the calendar, and Mina is not offered in the pet filter

Scenario: Month view with 200 items renders quickly [NFR-002] (CL-26)
  Given 200 items in one month
  When I open that month on a mid-range phone profile
  Then the month view is rendered in 1 s or less

Scenario: Narrow screen [NFR-024] (CL-14)
  Given a 320 px wide screen
  Then the agenda and the controls fit without horizontal scrolling
```

### US-032 - Act on calendar items directly (Priority: P1)

As an owner, I want to act on calendar items directly, so that the calendar is interactive and quick. _(FR-086, FR-087, FR-088)_

**Independent Test**: on dev, open an item and use every action. Quick-add on a day. Reschedule by drag and drop, then with the keyboard only. Suites: `tests/acceptance/reminders/us-032.acceptance.test.ts` and `tests/e2e/calendar-actions.spec.ts`.

```gherkin
Scenario: Detail panel [FR-086]
  When I click Rex's deworming on 2026-12-01
  Then a panel offers Done, Snooze, Skip, Reschedule, Edit and "Open record"

Scenario: Quick add [FR-087]
  When I click 2026-12-05 and enter "Rendez-vous toilettage" for Mina at 14:00
  Then the item appears on 2026-12-05

Scenario: Drag and drop and keyboard alternative [FR-088]
  When I drag the appointment from 2026-12-05 to 2026-12-06
  Then it is moved and its reminders follow
  When I use only the keyboard and choose "Reschedule" then 2026-12-07 in the date picker
  Then it is moved as well

Scenario: Cannot move into the past a done item [FR-088]
  Given an item already marked done
  Then it cannot be dragged
```

004 runs every scenario. "Open record" is offered only when the item has a source record (none exists before 005), and 005 re-runs that action.

Refinements _(004)_:

```gherkin
Scenario: Reminders follow a reschedule [FR-088] [FR-101] (CL-10, CL-18)
  Given an appointment on 2026-12-05 at 14:00 with lead times 1 and 0 days
  When I move it to 2026-12-06
  Then its pending notifications are re-planned for 2026-12-05 at my send time and 2026-12-06 at 14:00, and the old ones are removed

Scenario: Done item refused by the server too [FR-088] (CL-10)
  When a request reschedules an occurrence that is done, skipped or cancelled
  Then it is refused as read-only and nothing changes

Scenario: Quick add uses my defaults [FR-087] [FR-017] (CL-15)
  Given my default lead times are 7 and 0 days
  When I open quick add
  Then the lead times 7 and 0 days are preselected and the date is the selected day
```

### US-033 - Create recurring reminders with my own lead times (Priority: P1)

As Marc, I want to create recurring reminders with my own lead times, so that I am warned in advance. _(FR-090, FR-091)_

**Independent Test**: create the scenario reminders through the API on dev and read the calendar range. Unit suite: `packages/shared/src/time/recurrence.test.ts` (month-end, leap years). Acceptance: `tests/acceptance/reminders/us-033.acceptance.test.ts`.

```gherkin
Scenario: Create recurring reminder [FR-090, FR-091]
  When I create "Vermifuge" for Rex, category antiparasitic, due 2026-12-01, every 3 months, lead times 7 and 1 days
  Then occurrences are scheduled on 2026-12-01, 2027-03-01, 2027-06-01...

Scenario: Month-end rule [FR-091]
  When a monthly reminder starts on 2027-01-31
  Then the next occurrences are 2027-02-28, 2027-03-31, 2027-04-30

Scenario: Ends after N [FR-091]
  When I set "ends after 3 occurrences"
  Then exactly 3 occurrences exist

Scenario: Missing title [FR-090]
  When I save without a title
  Then the reminder is not created
```

Refinements _(004)_:

```gherkin
Scenario: Leap day yearly [FR-091] [NFR-023] (CL-03)
  When a yearly reminder starts on 2028-02-29
  Then the next occurrences are 2029-02-28, 2030-02-28, 2031-02-28 and 2032-02-29

Scenario: Ends on a date [FR-091] (CL-03)
  When a weekly reminder starts on 2027-01-04 and ends on 2027-01-25
  Then exactly 4 occurrences exist

Scenario: Lead time longer than the interval [FR-090] (CL-03, OQ-2)
  When I create a weekly reminder with a 14-day lead time
  Then it is refused with "the lead time must be shorter than the repetition interval"

Scenario: Retried create does not duplicate [FR-090] [NFR-034] (CL-02)
  Given my "Create" request timed out on the network
  When the app retries it with the same Idempotency-Key
  Then exactly one reminder exists

Scenario: Archived pet [FR-090] [FR-054] (CL-01)
  When I create a reminder for a deceased pet
  Then it is refused as read-only
```

### US-034 - Mark done, snooze or skip (Priority: P1)

As an owner, I want to mark reminders done, snooze or skip them, so that the calendar matches what really happened. _(FR-092, FR-093, FR-094, FR-095)_

**Independent Test**: on dev, run each action on real occurrences and check the state, the next occurrence and the planned notifications. Unit suites: `packages/shared/src/time/state.test.ts` and `services/api/src/reminders/occurrence-actions.test.ts`. Acceptance: `tests/acceptance/reminders/us-034.acceptance.test.ts`.

```gherkin
Scenario: States [FR-092]
  Given today is 2026-11-28 in Europe/Paris
  Then a reminder due 2026-12-03 is "due soon", due 2026-11-28 is "due today", due 2026-11-25 is "overdue"

Scenario: Done creates record and next occurrence [FR-093]
  Given "Vermifuge" due 2026-12-01, every 3 months, repeat from completion
  When I mark it done on 2026-12-03 and accept the pre-filled antiparasitic record
  Then the record is saved with date 2026-12-03 and the next occurrence is 2027-03-03

Scenario: Done date in the future refused [FR-093]
  When I set the completion date to tomorrow
  Then it is refused

Scenario: Snooze keeps due date [FR-094]
  Given an overdue reminder
  When I snooze it 3 days
  Then no notification is sent for 3 days and it remains "overdue"

Scenario: Skip [FR-095]
  When I skip the 2026-12-01 occurrence with reason "traité chez le vétérinaire"
  Then it is marked skipped and the next occurrence stays scheduled

Scenario: Double tap on Done [FR-093]
  When I tap "Done" twice quickly, or on two devices at the same time
  Then only one completion and one next occurrence are recorded
```

004 runs "Done creates record and next occurrence" for the completion, the next occurrence (2027-03-03) and the offer with its pre-filled values (category, pet, date 2026-12-03, title). 005 re-runs the record-saving part (OQ-5).

Refinements _(004)_:

```gherkin
Scenario: Repeat from the due date [FR-093] (CL-06)
  Given "Vermifuge" due 2026-12-01, every 3 months, repeat from the due date
  When I mark it done on 2026-12-03
  Then the next occurrence is 2027-03-01

Scenario: State at the day boundary in my zone [FR-092] [NFR-023] (CL-05)
  Given my time zone is Pacific/Auckland and it is already 2026-11-29 there while it is still 2026-11-28 in Paris
  Then a reminder due 2026-11-28 is "overdue" for me

Scenario: Snooze wake-up [FR-094] (CL-07, OQ-8)
  Given an overdue reminder snoozed 3 days on 2026-12-04
  Then one notification is sent on 2026-12-07 at my send time if it is still not done

Scenario: Last occurrence done [FR-093] [FR-091] (CL-06)
  Given a reminder that ends after 2 occurrences, the second one pending
  When I mark it done
  Then no further occurrence is scheduled and the reminder is shown as ended
```

### US-035 - Edit or cancel recurring reminders, and get follow-ups (Priority: P1)

As an owner, I want to edit or cancel recurring reminders and get follow-ups when I forget, so that nothing slips. _(FR-096, FR-097, FR-098)_

**Independent Test**: edit with both scopes, cancel, then check the follow-up entries. On dev, the follow-up sending is driven by the dev clock override of the sweep (CL-28). Acceptance: `tests/acceptance/reminders/us-035.acceptance.test.ts`.

```gherkin
Scenario: Edit this and following [FR-096]
  When I change the time of the 2027-03-01 occurrence and choose "this and following"
  Then 2027-03-01 and later occurrences change, 2026-12-01 does not

Scenario: Cancel [FR-097]
  When I cancel the reminder
  Then no further notification is sent for it

Scenario: Overdue follow-ups [FR-098]
  Given a reminder due 2026-12-01 not done
  Then follow-ups are sent on 2026-12-02 and 2026-12-08 and none afterwards
  Given I disabled follow-ups
  Then only the due-day notification is sent
```

"Overdue follow-ups": on dev, 004 verifies that the in-app notifications and the email attempts (outcome `skipped: NO_SENDER`) happen on 2026-12-02 and 2026-12-08 only. Receiving the emails is **[ENV-BLOCKED: OQ-1]**.

Refinements _(004)_:

```gherkin
Scenario: Edit this occurrence only [FR-096] (CL-09)
  When I change the title of the 2027-03-01 occurrence and choose "this occurrence"
  Then only 2027-03-01 shows the new title

Scenario: Delete [FR-097] (CL-11)
  When I delete the reminder
  Then it and its history disappear from the calendar and no notification is sent

Scenario: Done before the follow-up [FR-098] (CL-12)
  Given a reminder due 2026-12-01 marked done on 2026-12-02 at 08:00, before my 09:00 send time
  Then no follow-up is sent
```

### US-036 - Notification centre (Priority: P2)

As a user, I want a notification centre, so that I can see what the app told me even if I missed an email. _(FR-100)_

**Independent Test**: on dev, trigger reminder notifications with the sweep override, then open the bell, mark them read and check the counter. Acceptance: `tests/acceptance/reminders/us-036.acceptance.test.ts`. E2E: `tests/e2e/notifications.spec.ts`.

```gherkin
Scenario: Notification centre [FR-100]
  Given 3 unread notifications
  Then the bell shows "3"
  When I open them and mark all read
  Then the counter disappears

Scenario: No notifications [FR-100]
  Then the centre shows "No notifications yet"
```

Refinements _(004)_:

```gherkin
Scenario: Export ready and security events in the centre [FR-100] (CL-17)
  When my data export is ready, or I change my password
  Then a notification appears in the centre and the counter increases

Scenario: In-app even without email [FR-100] [FR-101] (CL-18)
  Given email reminders are disabled
  When a reminder lead-time slot passes
  Then the notification appears in the centre
```

### US-037 - Reminder emails at my chosen time, grouped (Priority: P1)

As Claire, I want reminder emails at the time I chose, grouped per day, so that I am informed without spam. _(FR-101, FR-102, FR-103, FR-107)_

**Independent Test**: unit suites `services/api/src/notifications/{materialise,sweep,sender,templates}.test.ts` (DST matrix, grouping, idempotency, catch-up). On dev, `tests/acceptance/reminders/us-037.acceptance.test.ts` checks the planned slots, runs the sweep with the dev override (CL-28), and checks the markers, the captured rendering and the unsubscribe endpoint.

```gherkin
Scenario: Lead-time and due-day emails [FR-101]
  Given Rex's rabies booster due 2027-02-28 with lead times 60, 30, 7 and send time 09:00 Europe/Paris
  Then emails are sent at 09:00 Paris time on 2026-12-30, 2027-01-29, 2027-02-21 and 2027-02-28

Scenario: Grouping [FR-102]
  Given 3 reminders for 2 pets are due on the same morning
  Then I receive one email listing the 3 items

Scenario: Content and unsubscribe [FR-103]
  Then the email shows pet names, titles, dates and links, but no address, phone or document content
  When I click the one-click unsubscribe link
  Then email reminders are disabled and I see a confirmation page

Scenario: Missed sending catch-up [FR-107]
  Given the sending of 09:00 failed because of an outage, recovered at 15:00 the same day
  Then the email is sent at recovery
  Given the outage lasted more than 24 hours
  Then the email is not sent and the item is visible in-app
```

Dev-verifiable parts and **[ENV-BLOCKED: OQ-1]** parts:
- "Lead-time and due-day emails": on dev, the four entries sit in the UTC slots `2026-12-30T08:00`, `2027-01-29T08:00`, `2027-02-21T08:00` and `2027-02-28T08:00`. Running the sweep at those slots gives one email attempt each. Receiving them is ENV-BLOCKED.
- "Grouping": on dev, one `SentMarker` lists the 3 entries and the captured rendering lists the 3 items. Receiving one email is ENV-BLOCKED.
- "Content and unsubscribe": on dev, the content is checked on the captured rendering, and the unsubscribe link of that rendering is followed. The mail client's one-click header (RFC 8058 POST from the mailbox provider) is ENV-BLOCKED.
- "Missed sending catch-up": on dev, the sweep with `asOf` = slot + 6 h makes an attempt, and with slot + 25 h it makes none. Delivery is ENV-BLOCKED.

Refinements _(004)_:

```gherkin
Scenario: Daylight saving time [FR-101] [NFR-023] (CL-18)
  Given send time 09:00 Europe/Paris
  Then the email of 2027-03-27 is planned at 08:00 UTC and the one of 2027-03-29 at 07:00 UTC
  Given send time 02:30 Europe/Paris
  Then on 2027-03-28 (02:30 does not exist) it is planned at 03:30 local time
  And on 2027-10-31 (02:30 occurs twice) it is planned once, at the first 02:30

Scenario: Month end and the 31st [FR-091] [FR-101] (CL-03, CL-18)
  Given a monthly reminder on the 31st with a 1-day lead time
  Then in April the lead-time email is planned on 2027-04-29 and the due-day email on 2027-04-30

Scenario: Never twice [NFR-006] (CL-18)
  Given two sweep runs overlap, or the sender is retried after a timeout
  Then each occurrence and lead time is notified at most once per channel

Scenario: Time zone change re-plans [FR-101] [FR-017] (CL-18)
  Given reminders planned at 09:00 Europe/Paris
  When I change my time zone to Europe/Dublin
  Then the pending notifications are re-planned at 09:00 Dublin time

Scenario: No sender configured [FR-101] (CL-18)
  Given no email sender is configured in the environment
  When a slot is processed
  Then the email is recorded as skipped once, it is not retried, and the in-app notification is created

Scenario: Email disabled on the reminder [FR-101] (CL-02)
  Given a reminder whose channels do not include email
  Then only the in-app notification is created
```

### US-038 - Optional Monday digest (Priority: P3)

As Marc, I want an optional Monday digest, so that I plan the week for all my pets. _(FR-104)_

**Independent Test**: unit suite `services/api/src/notifications/digest.test.ts`. On dev, `tests/acceptance/reminders/us-038.acceptance.test.ts` enables the digest, runs the sweep with the dev override at the Monday slot, and checks the captured rendering or the absence of an attempt.

```gherkin
Scenario: Digest sent [FR-104]
  Given the digest is enabled
  Then on Monday at my sending time I receive overdue items and items due within 7 days

Scenario: Nothing to report [FR-104]
  Given nothing is overdue or due within 7 days
  Then no digest is sent
```

"Digest sent": on dev, the captured rendering lists the overdue and next-7-days items. Receipt is **[ENV-BLOCKED: OQ-1]**. "Nothing to report" is fully verified on dev: there is no attempt, and the entry for the next Monday is written.

Refinements _(004)_:

```gherkin
Scenario: Digest and reminders the same Monday morning [FR-102] [FR-104] (CL-21)
  Given the digest is enabled and a reminder is due at the same Monday send time
  Then one email holds both the due reminder and the weekly summary

Scenario: Digest disabled [FR-104] (CL-21)
  When I disable the weekly digest
  Then no digest is sent the next Monday
```

### US-039 - Account emails always arrive, and I am told when my address bounces (Priority: P2)

As a user, I want account emails to always arrive and to be told when my address bounces, so that I do not miss important messages. _(FR-105, FR-106)_

**Independent Test**: unit suites `services/api/src/notifications/ses-events.test.ts` and `identity/mail/mailer.test.ts`. On dev, `tests/acceptance/reminders/us-039.acceptance.test.ts` invokes `ses-events` with a synthetic SES "Bounce/Permanent" event for the test user, checks the banner flag in the session, and checks that the sender skips with reason `SUPPRESSED`.

```gherkin
Scenario: Hard bounce [FR-105]
  Given my mailbox no longer exists
  When a reminder email bounces permanently
  Then reminder emails stop and I see a banner "We cannot reach your email address"

Scenario: Transactional always sent [FR-106]
  Given I disabled email reminders
  When I request a password reset
  Then I receive the reset email
```

- "Hard bounce": a real bounce (an SES send to the mailbox simulator) is **[ENV-BLOCKED: OQ-1]**. The reaction to the SES event, the banner and the stop are verified on dev with a synthetic event.
- "Transactional always sent": the reset email is sent by Cognito's default sender on dev (no SES needed). The automated part asserts that no transactional path reads `notify.emailReminders`. Receipt is checked manually by QA (T044). The app-sent security emails (password changed, MFA change, through the mailer) are **[ENV-BLOCKED: OQ-1]**.

Refinements _(004)_:

```gherkin
Scenario: Complaint [FR-105] (CL-22)
  When a recipient marks a reminder email as spam
  Then reminder emails stop and the banner is shown

Scenario: Soft bounce ignored [FR-105] (CL-22)
  When a reminder email bounces temporarily (mailbox full)
  Then nothing changes

Scenario: Banner cleared after an email change [FR-105] [FR-018] (CL-22)
  Given the banner is shown
  When I change and verify my email address
  Then the banner disappears and reminder emails resume
```

### Re-run scenarios of earlier slices

```gherkin
Scenario: (US-022, 003) Mark as deceased cancels reminders [FR-054, FR-099] (CL-13)
  Given Mina has 3 future reminders
  When I mark Mina as deceased
  Then her reminders are cancelled, no notification is sent for them, and she is hidden from the calendar
  When I reactivate Mina
  Then the cancelled reminders stay cancelled

Scenario: (US-022, 003) Delete permanently removes reminders [FR-055, FR-099]
  When I delete Rex and type "Rex" to confirm
  Then within 15 minutes no reminder series, occurrence or planned notification of Rex remains

Scenario: (US-011, 002) No more emails after deletion [FR-024]
  Given I have planned reminder notifications
  When I delete my account
  Then no notification is processed for me afterwards

Scenario: (US-008, 002) Reminder time in my zone [FR-017, FR-019]
  Given my time zone is Europe/Dublin and my send time is 07:30
  Then my reminder notifications are planned at 07:30 Dublin time
```

### Edge Cases

- A reminder of another user, an occurrence id with a foreign `petId`, a pet in `deleting`, or a missing item: **404 `NOT_FOUND`** on every route (CL-01, NFR-010).
- A projected (not stored) occurrence is opened, edited, rescheduled or skipped: it is materialised on demand with its deterministic `seq` (CL-04). "Done" and "snooze" apply to the current occurrence only.
- A recurrence whose next date falls after the "ends on" date ends the series (`state = ended`, CL-03).
- A send time that does not exist (spring forward) or that occurs twice (fall back) in the user's zone (CL-18).
- A time zone change while a sweep is running: the sender re-reads the profile, and a re-planned entry no longer sits in the slot being processed (CL-18).
- A user with `status = disabled` or `deleting`, an unverified email, a suppressed address, a pet that is not active, or a snoozed or closed occurrence: the email entry is skipped with a reason, never retried (CL-18).
- An SES throttle or 5xx: the marker is `failed`, and the next sweep runs retry it at most 3 times within the 24 h window (CL-18).
- The sweep stops for more than 24 h: entries older than 24 h are never queried again and expire through TTL 30 days after their send time. Their occurrences stay visible in the calendar (FR-107).
- An unsubscribe token for a deleted account, or a token signed with a rotated key: answer 200 with nothing changed for a deleted account (no account oracle), and 400 for a bad signature (CL-20).
- Offline: every write control is disabled with the 001 explanation. The calendar shows the last loaded data from the TanStack Query memory cache only. Nothing is persisted (FR-039, CL-25).
- Two browsers change the calendar filter: the last write wins (no `If-Match` on the filter, CL-14).

---

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| CL | Detail | Cites |
|---|---|---|
| CL-01 | **Ownership and ids.** A series is addressed by `seriesId` (`Id26`). An occurrence is addressed by `occurrenceId = <petId>.<seriesId>.<seq6>` (`encodeOccurrenceRef`, pattern `^[0-9A-HJKMNP-TV-Z]{26}\.[0-9A-HJKMNP-TV-Z]{26}\.[0-9]{6}$`). Every route decodes the `petId` and calls `loadOwnedPet(sub, petId, { consistent: true, requireActive })` (003, never cached). A missing pet, another owner or a pet in `deleting` gives 404. The series item's `ownerId` must also equal `sub` (404 otherwise). Writes require an active pet (409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`); reads of an archived pet's history stay allowed. | FR-090, NFR-010 |
| CL-02 | **Reminder fields.** `petId` is required. `title` is required, trimmed, 1-120 characters with no control characters (a missing title gives issue `required` on `title`). `category` is one of the 7 FR-090 values. `dueDate` is `YYYY-MM-DD`, within today − 5 years and today + 10 years in the owner's zone. `dueTime` is `HH:MM` or absent. `leadDays` holds 0 to 7 unique values among {0, 1, 3, 7, 14, 30, 60}; it defaults to `notify.defaultLeadDays` on the client and is sorted descending. `channels` always contains `inapp` and may add `email` (default `['inapp','email']`). `notes` is at most 2,000 characters. `sourceRecordId` is an optional `Id26`, stored as given (005 validates its existence). `repeatFrom` is `completion` (default) or `due`. `POST /v1/reminders` requires `Idempotency-Key`: `seriesId = idFromKey(sub, 'reminder', key)`, and a replay answers 200 + `Idempotent-Replay: true`. Every custom refine carries `params.code` (lesson of 003). | FR-090, FR-087, NFR-034 |
| CL-03 | **Recurrence.** `{ type: 'none' }` or `{ type: 'every', every: N, unit, ends }` with N in 1-366 days, 1-52 weeks, 1-24 months or 1-10 years. `ends` is `{ type: 'never' }`, `{ type: 'after', count: 1-999 }` or `{ type: 'on', date }` with date ≥ `dueDate`. Occurrence `k` (0-based) of an anchor is `anchor.plus({ [unit]: k × N })` computed **from the anchor** with Luxon's clamping, so 2027-01-31 monthly gives 02-28, 03-31, 04-30, and 2028-02-29 yearly gives 2029-02-28 … 2032-02-29. "Ends after N" counts every seq of the series, whether done, skipped, pending or projected. "Ends on" keeps the occurrences with a due date ≤ that date. **Lead time vs interval** (OQ-2): every lead day must be shorter than the interval length in days (N for days, 7N for weeks, 28N for months, 365N for years), else issue `lead_exceeds_interval`. A lead could otherwise fall before the previous occurrence is closed, which "only the current occurrence is materialised" cannot plan. | FR-091, NFR-023 |
| CL-04 | **Materialisation.** A series stores its **current** occurrence (the lowest pending `seq`) plus every closed (history) occurrence and every override (CL-09). Later occurrences are **projected on read** by the shared pure function `expandSeries(series, from, to)`, which skips materialised seqs. A projected occurrence is materialised on demand (edit, reschedule, skip) with `attribute_not_exists(PK)`, so concurrent materialisations are idempotent. Closing the current occurrence puts the next one in the same transaction (deterministic `seq + 1`, or the existing override when it is already materialised). "Exactly 3 occurrences exist" means the series ends after `seq 3`, and the calendar shows exactly 3 items for the series. | FR-091, FR-093, FR-095 |
| CL-05 | **States** (pure `occurrenceState(occ, todayInZone)`): `done`, `skipped` and `cancelled` are stored. For pending occurrences: due date < today → `overdue`; = today → `due_today`; ≤ today + 7 days → `due_soon`; else `scheduled`. Today is computed in the owner's `PROFILE.timeZone` at read time (server for API responses, client for display refresh after midnight). The state is date-based: a timed item stays `due_today` after its time on that day. `snoozed: true` is a separate flag while `snoozedUntil > today`. | FR-092, NFR-023 |
| CL-06 | **Done.** `POST /v1/occurrences/{occurrenceId}/done { completedOn? }` requires `Idempotency-Key` and works on the **current** pending occurrence only (else 409 `RESOURCE_READ_ONLY` `{ reason: 'occurrence_not_current' }`). `completedOn` defaults to today in the owner's zone; after today → issue `date_in_future`; before 2000-01-01 → `out_of_range`. One `TransactWriteItems`: Update `OCC` `state = done, completedOn` (condition `#state = :pending AND #version = :v`, GSI1 to `AGD#H#`), Put the next `OCC` (`attribute_not_exists(PK)`), Update `RSER` (`currentSeq`, `anchor` and `anchorSeq` when `repeatFrom = completion`, `state = ended` when no next occurrence). Then the entries are rewritten (CL-18). Next due date: `repeatFrom = completion` → `completedOn + N units` (the anchor resets to `completedOn`); `repeatFrom = due` → the next projected date from the anchor. A double tap with the **same** key → 200 replay with the same result. A concurrent "done" with **another** key (two devices) → 409 `VERSION_CONFLICT` with the current occurrence (state `done`), unmarshalled through `ddb-errors.ts`. Exactly one completion and one next occurrence exist either way (NFR-034). The response holds `next` (the new current occurrence or null) and, for `vaccination` and `antiparasitic`, `recordPrefill { petId, category, date: completedOn, title }`. The UI offers "Record it in the health record", opened by the 005 record form (OQ-5). | FR-093, NFR-034 |
| CL-07 | **Snooze.** `POST /v1/occurrences/{id}/snooze { preset: '1d' \| '3d' \| '1w' }` or `{ until: 'YYYY-MM-DD' }`, current pending occurrence only, `If-Match`. `until` must be after today and at most today + 365 days (issue `out_of_range`). Presets count from **today** in the owner's zone. The handler sets `snoozedUntil` (local date, exclusive). Every pending entry of the occurrence whose local send date is before `snoozedUntil` is cancelled, and one wake-up entry (lead `SNOOZE`, segment `S001`) is planned at `snoozedUntil` at the send time (OQ-8). Follow-ups after the window stay. Due date and state are unchanged, so an overdue reminder stays `overdue`. A new snooze replaces the previous one. `DELETE /v1/occurrences/{id}/snooze` ends it and re-plans the normal entries. | FR-094 |
| CL-08 | **Skip.** `POST /v1/occurrences/{id}/skip { reason? }` (≤ 200 characters, never logged), `If-Match`, on the current occurrence or on a projected one (materialised as `skipped`). The occurrence becomes `skipped` (history). When it was current, the next occurrence is created from the **due-date** schedule, whatever `repeatFrom` says (a skipped occurrence has no completion date). Allowed on a non-recurring reminder too: the series then ends. | FR-095 |
| CL-09 | **Edit scopes.** `PATCH /v1/occurrences/{id} { scope, changes }`, `If-Match` (the occurrence version when it is materialised, else the series version). `scope: 'this'` takes `dueDate`, `dueTime`, `title` and `notes`: it writes an override on that occurrence (materialised on demand), and entries follow when it is current. `scope: 'following'` takes any CL-02/CL-03 field except `petId`: the series is **split**. The old series gets `endsBeforeSeq = seq` (it keeps the earlier history). A new series `idFromKey(sub, 'split', <seriesId>#<seq>)` starts at that occurrence's (edited) date with `splitFrom`, and "ends after N" carries over the remaining count. The old pending occurrence at or after `seq` is moved to the new series. 2026-12-01 is untouched, and 2027-03-01 and later follow the new series. For a non-recurring reminder the scope is ignored (`this`). | FR-096 |
| CL-10 | **Reschedule.** `POST /v1/occurrences/{id}/reschedule { dueDate, dueTime? }`, `If-Match`. It is the date part of `scope: 'this'`, with the same entry re-planning ("its reminders follow"). A closed occurrence (`done`, `skipped`, `cancelled`) → 409 `RESOURCE_READ_ONLY` `{ reason: 'occurrence_closed' }`, and the UI makes closed items non-draggable. Any valid date within the CL-02 window is allowed. **UI**: in month and week views, pointer drag and drop is in-house Pointer Events code: the dragged item is not moved by inline styles, and the target day cell gets a CSS class. On every device, the detail panel's "Reschedule" opens a dialog with a native `<input type="date">` (and `type="time"` for timed items), fully keyboard operable. | FR-088, NFR-022 |
| CL-11 | **Cancel and delete.** `POST /v1/reminders/{seriesId}/cancel` (`If-Match` on the series): the series becomes `cancelled` (the sparse GSI1 `RSER#` key is removed), the current and override pending occurrences become `cancelled` (`AGD#H#`, `cancelReason: user`), and their entries are deleted. History is kept. `DELETE /v1/reminders/{seriesId}` (`If-Match`): the series, every occurrence and every entry are deleted (bounded BatchWrite loop, ≤ 1,000 items; a larger series answers 202 and finishes in the same request budget or on retry). Both are idempotent: a cancelled series answers 200 again on cancel, and a deleted one answers 404. | FR-097 |
| CL-12 | **Follow-ups.** Each current occurrence gets the entries `F1` (due date + 1 day) and `F7` (due date + 7 days) at the owner's send time (timed items included). At send time they are delivered only if the occurrence is still pending and `notify.overdueFollowUps !== false`. **New preference** `notify.overdueFollowUps` (boolean, default `true`, optional in `NotifyPreferencesSchema` for backward compatibility; shown in Settings → Notifications; OQ-6). There is nothing after `F7`. | FR-098, FR-017 |
| CL-13 | **Pet status (FR-099).** 004 registers an `onPetStatusChanged` listener in the `api-pets` bundle. On `active → deceased \| rehomed`, every active series of the pet becomes `cancelled` (`cancelReason: pet_inactive`), its pending occurrences become `cancelled`, and `NE#<petId>#` entries are deleted. **Safety net**: the sender skips any entry whose pet is not active (the listener's failure is swallowed by design in 003). On deletion, the pet's `deleting` status hides it at once, the sender skips it, and the `pet-purge` units remove `NE#<petId>#` and every `RSER#` and `OCC#` item. Reactivation restores nothing (003 CL-11). The calendar and the pet filter use active pets only (AP-07). | FR-099, FR-054, FR-055 |
| CL-14 | **Calendar.** `GET /v1/calendar?from&to&petIds&categories`: `to − from` ≤ 92 days (the month grid needs 42 days, the agenda pages by 31 days), and at most 500 items (`truncated: true` beyond). The response lists items `{ id, kind: 'reminder', occurrenceId, seriesId, petId, petName, petColour, category, title, dueDate, dueTime, state, snoozedUntil, projected, recurring, sourceRecordId, version }` plus `pets` (active, with colour index) and `today` (in the owner's zone). `kind` is an open enum: 005 adds `appointment` and `dose`, 010 adds `trip` and `travel_deadline`. **Pet colours**: 8 design tokens with ≥ 3:1 contrast against the surface, assigned by the creation order of active pets (cycling after 8). Every item also shows the pet name and a category icon with a text label (never colour alone). **Default view**: month when `matchMedia('(min-width: 48rem)')` matches, agenda otherwise. The view and the date live in the URL (`?view=month&date=2027-03-01`), not in storage. **Navigation**: Today, Previous, Next, and "Jump to date" (native date input). **Week start**: Monday in both languages (OQ-11). **Filter persistence (FR-085)**: `GET/PUT /v1/calendar/filter { petIds, categories }` is stored server-side as the user item `CALFILTER` (last write wins), because the owner rule forbids new browser storage (OQ-3). It survives a reload on the same device (and follows the user to other devices). **Empty agenda**: "Nothing planned" with "Add a reminder". | FR-083, FR-084, FR-085, FR-089, NFR-022, NFR-024 |
| CL-15 | **Quick add.** A day cell (click, Enter or Space) or the "Add" button opens a dialog with pet (active pets), title, category, date (prefilled with the selected day), optional time, recurrence (none by default) and lead times (prefilled from `notify.defaultLeadDays`). An "appointment" is a reminder of category `appointment`, usually with a time (005 links appointment records). The full form (`/app/reminders/new`, `/app/reminders/:seriesId/edit`) adds notes, channels, repeat-from and the end rule. Drafts go through `useFormDraft`. | FR-087, FR-090 |
| CL-16 | **Detail panel.** A modal dialog (focus trapped, Escape closes, focus returns to the item) shows pet, title, category, date and time, state, snooze, recurrence summary and notes. Its actions are Done, Snooze (1 day, 3 days, 1 week, choose a date), Skip (optional reason), Reschedule, Edit (scope prompt for recurring series) and "Open record" (only with `sourceRecordId`; hidden until 005 ships the record pages), plus Cancel reminder and Delete reminder in a secondary menu. Actions that do not apply to the state are not shown. | FR-086 |
| CL-17 | **Notification centre.** `Notification` items (user partition, TTL 13 months) have `type` in `reminder`, `reminder_followup`, `reminder_snooze`, `export_ready`, `security_password_changed`, `security_email_changed`, `security_mfa_changed`, `security_signed_out_all` (007 and 010 add theirs), plus `titleKey`, `params` (ids, dates, pet name and title snapshot), `link`, `read` and `createdAt`. `GET /v1/notifications?limit&cursor` returns them newest first (20, at most 50, signed cursor). `GET /v1/notifications/unread-count` reads `COUNTERS.unreadNotifications`, clamped at ≥ 0. `POST /v1/notifications/read { ids: [≤ 50] }` or `{ all: true }` (one profile write setting `notificationsReadBefore`, see data-model §9 T002). The 002 type `export-ready` is read as `export_ready`. Each write is a `TransactWriteItems` [Update `NOTIF` `#read = :false` → true, Update `COUNTERS ADD -1`]. "All" also sets the counter to 0 at the end. **Single writer helper** `notifications/write.ts#writeNotification(sub, input)`: deterministic `notificationId` from a dedupe key, `TransactWriteItems` [Put `NOTIF` `attribute_not_exists(PK)`, Update `COUNTERS ADD unreadNotifications 1`], idempotent. Its callers are the sender, the 002 export worker (changed: it now goes through the helper, so the counter is right) and the 001/002 security paths (password change, email change, MFA enable/disable/reset, sign-out-all). **Bell**: a header button with the count (`aria-label` "3 unread notifications"; the count is announced politely). It refetches on window focus and on route change, at most once per 60 s, with no interval polling (CD-1 cost note). "No notifications yet" when empty. | FR-100, NFR-022 |
| CL-18 | **Planning and sending (ADR-0006).** *Entries*: one `NotificationEntry` per **current occurrence × lead** (days, `F1`, `F7`, `SNOOZE`), carrying `channels` (data-model §2.4). *Send time*: the local date is the due date − lead days (or + 1 / + 7 for follow-ups), at `notify.sendTime` in `PROFILE.timeZone`. For **lead 0 on a timed occurrence**, the send time is the due time (OQ-4). Conversion uses Luxon `DateTime.fromObject(…, { zone })`. A **nonexistent** local time (spring forward) moves forward by the gap (02:30 on 2027-03-28 → 03:30 CEST). An **ambiguous** one (fall back) uses the earlier offset (02:30 CEST on 2027-10-31). The result is floored to the 5-minute UTC slot. A send instant at or before the current slot is not planned (no past notification), except `F1`/`F7`/`SNOOZE`, which are planned only in the future. Each entry gets TTL `sendAt + 30 days`. *Re-planning*: a create, done, skip, snooze, reschedule, edit, cancel or delete of an occurrence rewrites its entries in the same request (delete old keys, put new ones). A change of `timeZone` or `notify.sendTime` re-plans every pending entry of the user through the 002 hook (Query `NE#`, ≤ 200). A change of `notify.weeklyDigest` writes or cancels the `DIGEST` entry. `emailReminders`, `overdueFollowUps` and suppression are read at send time, so they need no rewrite. *Sweep*: EventBridge Scheduler `rate(5 minutes)` runs `notification-sweep`. It takes a lease on `SYS#JOBS/notification-sweep` (conditional, so runs never overlap) and processes the slots in `(max(lastSlot, now − 24 h), slotFloor(now)]`, every shard, page by page. It groups entries by user and sends one grouped email per user and slot. The watermark advances slot by slot (`lastSlot = :old`) and never past a slot that is not fully processed (time budget 240 s). A slot counts as processed when every user group is delivered, skipped or moved aside; a group that throws is retried 10 minutes later up to 3 times, then skipped `SENDER_ERROR`; an email with an unknown outcome waits until its marker is 15 minutes old, then is closed `SES_UNKNOWN` and never resent; entries that an already used marker does not list move to the next slot, or `TOO_LATE` after 24 h; 3 failing groups in a row stop the run without moving the slot forward (data-model §10.2-§10.3). *Send-time checks per entry*: occurrence pending (and current), not snoozed past the slot, pet active, user `active`, entry not expired. Email also needs `notify.emailReminders`, `email` in the entry's channels, `emailDeliveryStatus ≠ suppressed`, a verified email (`AdminGetUser`, OQ-9), and for `F1`/`F7` `overdueFollowUps ≠ false`. A failed check marks the entry `skipped` with a reason. *In-app*: one `Notification` per delivered entry through `writeNotification` (dedupe key = entry SK + slot). *Email idempotency (NFR-006)*: `PutItem SENT#<slot>#email` (`attribute_not_exists`, `state = sending`). An existing marker in `sending`, `sent` or `skipped` means no send. A `sending` marker older than 15 minutes is logged `StuckSending` and counted as a sweep error, never resent. A `failed` marker is retried (conditional `failed → sending`, `attempts < 3`) on a later run while the slot is within 24 h. *Degraded mode* (mailer rule of 002): no sender configured → marker `skipped`, reason `NO_SENDER`, entries `skipped`, **no retry**, in-app created. A recipient outside a non-empty `EMAIL_ALLOW_LIST` (dev) → `skipped: NOT_ALLOW_LISTED`. *Catch-up (FR-107)*: entries up to 24 h late are sent at recovery if the occurrence is still pending. Older ones are never queried and stay visible in the calendar. *Health*: after a run, if `lastSlot < slotFloor(now − 15 min)` the run ends with `NotificationBacklogError`, which feeds the CD-2 alarm. | FR-101, FR-102, FR-107, NFR-006, NFR-023, NFR-029 |
| CL-19 | **Email content.** The subject is from the catalogue ("Rappels Truffe : 3 soins à prévoir" / "Truffe reminders: 3 care items coming up"). The body groups items by pet: pet name, item title, due date (formatted in the user's language and zone), time when set, state label ("dans 7 jours", "aujourd'hui", "en retard"), and a link to `<webBase>/app/calendar?occurrence=<occurrenceId>`. The footer has "Manage my preferences" (`<webBase>/app/settings/notifications`) and "Unsubscribe from reminder emails" (`<webBase>/email/unsubscribe#t=<token>`). Headers: `List-Unsubscribe: <<apiBase>/v1/email/unsubscribe?t=<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). The email **never** contains notes, owner address, phone, vet contact or document content. HTML is accessible (`lang`, a semantic list, contrast ≥ 4.5:1, no image-only content, no tracking pixel, a text part with the same content). SES message tags are `kind` (`reminder`, `digest`) and `env`. | FR-103, NFR-022, NFR-021 |
| CL-20 | **Unsubscribe.** Token = `base64url(JSON { v: 1, sub, p: 'reminders', iat })` + `.` + `base64url(HMAC-SHA-256)`, with the HKDF subkey `unsubscribe` of `api/email-hmac-key` (002 `secrets.ts`). The token has no expiry (OQ-7) and is revoked by key rotation. `POST /v1/email/unsubscribe?t=<token>` is a **public** route (added to `PUBLIC_ROUTES`). It accepts the RFC 8058 form body `List-Unsubscribe=One-Click`, an empty body or JSON `{}`. **GET is not routed**, so link scanners change nothing. Effect: `notify.emailReminders = false` (conditional `UpdateItem`, `ADD version 1`, creating `notify` from the defaults when absent), plus audit `account.preferences.changed` with reason `unsubscribe` → 200 `{ status: 'unsubscribed' }`. An already-unsubscribed or unknown/deleted account → the same 200 (no oracle). A bad signature or format → 400 `VALIDATION_FAILED` issue `invalid_token`. Rate limit `unsubscribe-ip` 30/h per source IP, plus a route throttle of rate 1 / burst 5. The web page `/email/unsubscribe` (public, lazy) reads the token from the **fragment** (never sent to CloudFront logs), POSTs it on load (one click from the email), and shows the confirmation with "Manage my preferences" (sign-in). | FR-103, NFR-009, NFR-011 |
| CL-21 | **Digest.** When `notify.weeklyDigest` is on, one `DIGEST` entry `NE#DIGEST#<monday>` sits at Monday's local send time. The content is computed at send time: overdue pending occurrences and those due today to today + 7 days, across active pets (AP-18 query), plus projected occurrences in that window. **Empty** → no email, entry `skipped: empty`. After processing, the next Monday's entry is put (deterministic key). In the same slot as reminder entries, it is merged into the same email as a "This week" section (one email per user and slot, FR-102). Disabling the digest deletes the pending entry, and the sender also re-checks the flag. | FR-104, FR-102 |
| CL-22 | **Bounces and complaints.** The `truffe-pet-health-<env>-default` configuration set gets an **event destination → EventBridge default bus** for `BOUNCE` and `COMPLAINT`. A rule (`EnvScopedRule` on the `ses:configuration-set` tag) targets `ses-events`, with retries 2 and a DLQ `notifications-failed`. On a `Permanent` bounce or a complaint, each recipient is resolved through GSI2 `EMAIL#<emailHmac>` (KEYS_ONLY → `sub`), then `PROFILE SET emailDeliveryStatus = suppressed, emailSuppressedAt, emailSuppressedReason` (`bounce` or `complaint`). Transient bounces and unknown addresses are ignored (logged by count only, never the address). `GET /v1/me/session` gains `emailDeliveryIssue: boolean`, which shows the app-shell banner "We cannot reach your email address" with a link to change the email (002). **Clearing**: a successful email-change verification (002 `email-change.ts`, changed) sets `delivering`, and so does the support action (002). Reminder and digest emails stop (`skipped: SUPPRESSED`). Transactional emails ignore reminder preferences (FR-106), and the SES account-level suppression list still applies to them. | FR-105, FR-106, NFR-029 |
| CL-23 | **Transactional emails.** The 001/002 mailer paths (verification, reset through Cognito, email change, MFA change, export ready, deletion confirmation, terms change) never read `notify`. A test asserts that no transactional template call site reads `notify.emailReminders`, and the custom-message trigger has no preference read. | FR-106 |
| CL-24 | **Rate limits** (ADR-0012, NFR-011): `reminder-write-sub` allows 300 writes per hour per account (create, edit, done, skip, snooze, reschedule, cancel, delete, filter) and `unsubscribe-ip` 30 per hour per IP. The route throttle on `POST /v1/email/unsubscribe` is rate 1 / burst 5. Reads use the stage throttle only. The 429 is `RATE_LIMITED` with `retry-after`. Every function that rate-limits reads `api/email-hmac-key` (subject hash). | NFR-011 |
| CL-25 | **Privacy, storage and logs.** No new browser storage: the filter is server-side, drafts go through `useFormDraft`, the view and date live in the URL, and the service worker caches no API response. `storage-inventory.test.ts` stays green without edits, and the privacy policy is unchanged. Logs carry ids, slots, counts and outcome codes only, never titles, notes, skip reasons, pet names, email addresses, tokens or rendered content. | NFR-014, NFR-021, FR-030 |
| CL-26 | **Web performance.** Lazy route chunks: `/app/calendar`, `/app/reminders/*`, `/app/notifications`, `/email/unsubscribe`. Luxon and the calendar code load only in those chunks. The month grid reserves its size (no layout shift) and renders 200 items in ≤ 1 s: a Playwright performance test on a mocked 200-item month measures it on the Moto G4 CPU profile. Lighthouse CI adds `/app/calendar`. | NFR-002 |
| CL-27 | **Registry.** New entity `CalendarFilter` (user partition, exported, purged with the user partition). `NotificationEntry` keys change (data-model §1). `ReminderSeries`, `ReminderOccurrence` and `Notification` are exported (existing entries). Entries and markers are not exported. The pet purge `notifications` unit and the account purge already cover the new items. 004 adds tests with 004 fixture items. | FR-024, FR-055, NFR-020 |
| CL-28 | **Operational test hooks.** `notification-sweep` accepts `{ mode: 'probe' }`: it reads the watermark and the lease and returns `{ lastSlot, lagSeconds }` with no side effect (the post-deploy smoke). **Dev only** (`ALLOW_CLOCK_OVERRIDE=true`, never set in prod; an infra test asserts it): `{ mode: 'test', asOf, onlySub, slots[], capture: true }` processes only the given slots in the user's shard for that user, never moves the watermark, and returns the rendered emails (subject, text, HTML, headers) instead of calling SES. Acceptance uses it to verify FR-101 to FR-104 and FR-107 without SES. Direct invoke needs the maintainer or dev deploy role (`lambda:InvokeFunction` on the dev function). | NFR-006, NFR-032 |

### Functional requirements of this slice

FR-083 to FR-107 as copied above, with CL-01 to CL-28. No other FR is implemented. FR-017 gains the `overdueFollowUps` switch that FR-098 allows.

### Key Entities _(details in data-model.md)_

- **ReminderSeries** (`PET#<petId>/RSER#<seriesId>`, GSI1 `RSER#<petId>#<seriesId>` while active): the rule (title, category, anchor, time, recurrence, repeat-from, leads, channels, notes, source record, current seq, state).
- **ReminderOccurrence** (`PET#<petId>/OCC#<seriesId>#<seq6>`, LSI1 by due date, GSI1 `AGD#P#…` or `AGD#H#…`): due date and time, state, completion, skip reason, snooze, overrides.
- **NotificationEntry** (`USER#<sub>/NE#<petId>#<seriesId>#<seq6>#<lead>` or `NE#DIGEST#<monday>`, GSI2 `SLOT#<slot>#<shard>` while pending): one planned notification with its channels.
- **SentMarker** (`USER#<sub>/SENT#<slot>#<channel>`): dedupe and outcome of one user, slot and channel.
- **Notification** (`USER#<sub>/NOTIF#<id>`): in-app centre item.
- **UserCounters** (`COUNTERS.unreadNotifications`).
- **CalendarFilter** (new, `USER#<sub>/CALFILTER`).
- **SweepWatermark** (`SYS#JOBS/notification-sweep`): `lastSlot`, `leaseUntil`, `runAt`.
- **UserProfile** (`notify.overdueFollowUps` new; `emailDeliveryStatus` written by `ses-events`).

---

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-004-001**: every scenario of US-031 to US-039 and the four re-runs passes as an automated test. The dev-verifiable parts run on dev, in FR and EN where text is asserted (NFR-032). The ENV-BLOCKED parts are listed in the QA report with their unit-level evidence.
- **SC-004-002**: the cross-account suite covers the 18 authenticated reminder routes, and user B gets 404 on each (NFR-010).
- **SC-004-003**: the DST matrix (Europe/Paris 2027-03-28 and 2027-10-31, America/New_York 2027-03-14, Pacific/Auckland 2027-04-04, send times 00:00, 02:30, 09:00 and 23:55), the month-end matrix (every 29th, 30th and 31st across 24 months) and the leap-year cases all pass (NFR-023).
- **SC-004-004**: in the idempotency suite, two concurrent sweep runs, a sender retried after a simulated timeout, a duplicate done, and an SES failure followed by a retry each produce at most one email attempt and one in-app notification per entry (NFR-006, NFR-034).
- **SC-004-005**: on dev, the sweep runs every 5 minutes. The post-deploy smoke reads `lagSeconds` ≤ 900, and the probe and the test mode answer without error.
- **SC-004-006**: the reminder routes meet p95 ≤ 400 ms (reads) and ≤ 800 ms (writes) warm on dev (NFR-001). The calendar month view with 200 items renders in ≤ 1 s (NFR-002).
- **SC-004-007**: axe reports no violation on any 004 screen in both languages at 320 px and on desktop. Keyboard-only reschedule is covered by Playwright (NFR-022, NFR-024).
- **SC-004-008**: every built Lambda bundle imports in pure Node ESM in CI (lesson of 003).
- **SC-004-009**: the extra running cost stays within plan.md "Cost impact" (≈ USD 0.12-0.20 per env per month with the recommended options) (NFR-031).

## ENVIRONMENT-BLOCKED scenarios (OQ-1: no SES sender on dev)

| Scenario | Blocked part | Verified on dev instead |
|---|---|---|
| US-037 Lead-time and due-day emails [FR-101] | receiving the 4 emails at 09:00 Paris | entry slots `…T08:00` UTC, sweep attempts at those slots (`SentMarker` `skipped: NO_SENDER`), in-app notifications |
| US-037 Grouping [FR-102] | receiving one email | one marker with 3 `entrySks`, captured rendering listing the 3 items |
| US-037 Content and unsubscribe [FR-103] | the mailbox provider's one-click header POST, and the link in a real inbox | captured HTML/text and headers (no address, phone or document), the captured link followed to the public page and route, `emailReminders = false` |
| US-037 Missed sending catch-up [FR-107] | delivery at recovery | test-mode sweep at slot + 6 h (attempt) and slot + 25 h (no attempt), item visible in calendar |
| US-035 Overdue follow-ups [FR-098], email part | receiving follow-up emails | `F1`/`F7` entries on 2026-12-02 and 2026-12-08, attempts only on those slots, none with follow-ups disabled |
| US-038 Digest sent [FR-104] | receiving the digest | captured rendering of the Monday digest |
| US-039 Hard bounce [FR-105] | a real permanent bounce from SES | synthetic SES bounce event invoked on `ses-events`, banner flag in the session, sender skip `SUPPRESSED` |
| US-039 Transactional always sent [FR-106] | app-mailer security emails (password changed, MFA change) | unit tests of the mailer and the call sites. The Cognito reset email works with Cognito's default sender and is checked manually in QA |
| US-008 re-run (002) 07:30 Dublin [FR-017] | receiving the email | entry slot `…T07:30` UTC in winter (`…T06:30` in summer) |
| NFR-030 deliverability | DKIM/SPF/DMARC alignment and bounce/complaint rates | none (needs the domain, ADR-0014). The CD-3 alarms are created at the SES enablement |
