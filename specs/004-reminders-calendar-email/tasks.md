# Tasks: 004-reminders-calendar-email

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/openapi.yaml](./contracts/openapi.yaml)
**Format**: `- [ ] Tnnn [P?] [US-xxx] [FR-xxx] [NFR-xxx] Description (files) (deps) → executor: <agent> · model: <sonnet|haiku|opus> · test: <files>`
`[P]` means the task can run in parallel with the other `[P]` tasks of the same wave (no shared file).

## Global rules (apply to every task)

- Read spec.md CL-01 to CL-28, plan.md D1 to D22 and data-model.md before coding. Check every library API in Context7 first (Luxon, SES v2 `SendEmail` headers, CDK `ConfigurationSet.addEventDestination`, `aws-scheduler`).
- **No `Scan`.** Never cache a deny (`loadOwnedPet` with `consistent: true`, uncached). Ids are validated with `Id26`, never with a strict ULID check. Condition-failure items are read **only** through `services/api/src/platform/ddb-errors.ts`.
- **Reserved words** (lesson of 003): every attribute name in every DynamoDB expression goes through `ExpressionAttributeNames`. Each handler and worker test calls `expectAllCommandsSafe(ddbMock)` (T010).
- **Refines carry `params.code`** (lesson of 003). Wire codes are those of the contract `ValidationIssue`.
- **SSM grants** (lesson of 003): every function that rate-limits or hashes reads `api/email-hmac-key`, and the infra test asserts it (T028, T029).
- **ESM bundles** (lesson of 003): no new native or Emscripten dependency. T031's import check covers every bundle.
- **SES is never enabled** by any task (OQ-1 owner gate). Email sending is behind config. Without a sender it degrades to `skipped: NO_SENDER`, with no retry and the in-app notification still created.
- **Front end**: no new browser storage (`storage-inventory.test.ts` stays unchanged), no inline styles (`style=` is forbidden by lint), lazy routes, FR/EN strings in the catalogues, WCAG 2.1 AA, 320 px.
- Logs carry ids, slots, counts and outcome codes only.
- Agents run **only their own test files** and leave nothing running. Every wait or poll has a timeout (≤ 10 s for GSI reads, ≤ 15 min for purges, ≤ 2 min per smoke step).
- Acceptance suites (`RUN_ACCEPTANCE=1`) **reuse users**: one main user for all 004 suites plus one user for the account-deletion re-run (≤ 2 sign-ups per run; the Cognito limit is 10 per hour per IP). Cross-account checks use the existing `ACCEPTANCE_USER_A/B` tokens. Pace reminder creates at ≥ 3 s on dev.
- Never commit. The orchestrator commits per wave.

## Wave 0: setup

- [x] T001 Create the worktree and branch `004-reminders-calendar-email` from main `6a3dacc`, and the spec folder (specs/004-reminders-calendar-email/) → executor: MAIN · model: n/a · test: none

## Wave 1: foundations (all [P])

- [X] T002 [P] [FR-090] [FR-091] [FR-100] [FR-101] [NFR-006] Review data-model.md: capacity of 004-A, AP-19 and AP-21 on dev GSI1 and GSI2, the entry key change (D5), the `S001` lead, the deterministic notification id, `notificationsReadBefore`, the split bounds, AP-17 and AP-22 cost. Fill §9 and mark amendments **(T002)**. Write global data model v1.6 (docs/architecture/data-model.md §4.1, §5, §6, §7, §8, §17) → executor: dynamodb-data-modeler · model: opus · test: none (review)
- [X] T003 [P] [FR-094] [FR-100] [FR-101] [FR-085] keys.ts deltas: `keys.notificationEntry(sub, occ, lead)` without channel, `keys.digestEntry(sub, monday)`, lead `SNOOZE` / `S001` + `parseLeadSeg`, `keys.calendarFilter`, `notificationIdAt(atIso, dedupeKey)` (Id26, time-ordered), `TTL_SECONDS.pendingEntry`, `DATA_REGISTRY.CalendarFilter`, `ENTITY_TYPES` (packages/shared/src/model/keys.ts) (deps: none; T002 may amend) → executor: backend-developer · model: sonnet · test: packages/shared/src/model/keys.test.ts → Artifacts: [keys.ts](../../packages/shared/src/model/keys.ts), [keys.test.ts](../../packages/shared/src/model/keys.test.ts)
- [X] T004 [P] [FR-091] [FR-092] [FR-101] [NFR-023] Shared time module with Luxon (add `luxon` + `@types/luxon` to packages/shared, pinned): `time/zone.ts` (`localToUtc` with gap forward and ambiguous earlier, `todayInZone`, `isValidZone`), `time/recurrence.ts` (`occurrenceDate` from the anchor with clamping, `expandSeries`, `nextAfter`, end rules, 24-month horizon), `time/state.ts` (`occurrenceState`, snoozed flag), `time/planning.ts` (`planEntries`: leads, `F1`, `F7`, `S001`, timed lead 0 = due time, past slots dropped, snooze window). The DST matrix covers Europe/Paris 2027-03-28 and 2027-10-31, America/New_York 2027-03-14 and Pacific/Auckland 2027-04-04, with send times 00:00, 02:30, 09:00 and 23:55. Month-end: every 29th, 30th and 31st over 24 months. Leap: 2028-02-29 yearly (packages/shared/src/time/*) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/time/{zone,recurrence,state,planning}.test.ts
- [X] T005 [P] [FR-083] [FR-086] [FR-087] [FR-088] [FR-090] [FR-091] [FR-093] [FR-094] [FR-095] [FR-096] [FR-098] [FR-100] [FR-103] [FR-105] Shared Zod schemas mirroring contracts/openapi.yaml: `api/reminders.ts` (create, series, occurrence, edit with scopes, done, snooze, skip, reschedule, calendar query and response, filter), `api/notifications.ts` (notification, page, mark read, unsubscribe), `api/account.ts` (`notify.overdueFollowUps` optional, default true), `api/me.ts` (`emailDeliveryIssue`), `reminders/limits.ts` (rate scopes, ranges, palette size). Every custom refine sets `params.code` (D19) (packages/shared/src/api/{reminders,notifications,account,me}.ts, packages/shared/src/reminders/limits.ts) (deps: none) → executor: backend-developer · model: sonnet · test: packages/shared/src/api/{reminders,notifications}.test.ts, packages/shared/src/api/refine-codes.test.ts → Artifacts: [reminders.ts](../../packages/shared/src/api/reminders.ts), [notifications.ts](../../packages/shared/src/api/notifications.ts), [limits.ts](../../packages/shared/src/reminders/limits.ts), [refine-codes.test.ts](../../packages/shared/src/api/refine-codes.test.ts)
- [X] T006 [P] [FR-083] [FR-084] [FR-100] [FR-103] [FR-104] [FR-105] [NFR-023] i18n catalogues FR and EN: namespaces `calendar`, `reminders`, `notifications`; `email.json` additions (reminder subject and body, digest, unsubscribe footer, state labels); `common.json` (nav "Calendar", bell, banner); `errors.json` (new issue codes and read-only reasons). The completeness check stays green (packages/shared/src/i18n/{fr,en}/*.json) (deps: none) → executor: frontend-developer · model: sonnet · test: packages/shared/src/i18n/completeness.test.ts
- [X] T007 [P] [NFR-013] IAM pre-check: confirm the boundary covers every 004 action (SES `SendEmail` on the env identity and configuration set, `AdminGetUser`, Scheduler role trust, `lambda:InvokeFunction`, SSM paths); confirm the CFN execution policies cover `ses:CreateConfigurationSetEventDestination` (and update and delete), the rule, the queue, the schedule and the role names; list the grant changes of `api-pets` (`BatchWriteItem`), `api-account`, `api-identity` and `export-worker`; draft the `deploy-policy-dev.json` smoke invoke statement and the maintainer operator and read-only additions (iam/*.json, iam/README.md) (deps: none) → executor: aws-iam-security-engineer · model: opus · test: iam policy size check, `aws accessanalyzer validate-policy` when available
- [X] T008 [P] [FR-084] [NFR-022] Design-system additions: `CategoryIcon` (7 icons + text label), `PetColourDot` (8 palette tokens, ≥ 3:1 against the surface), `DayCell` (grid cell with `aria-selected` and a drop-target class), `Menu` (keyboard menu button); pet palette tokens in tokens.css; no inline styles (apps/web/src/components/ui/{CategoryIcon,PetColourDot,DayCell,Menu}.tsx, apps/web/src/styles/tokens.css) (deps: none) → executor: nextjs-ui-designer · model: sonnet · test: apps/web/src/components/ui/{CategoryIcon,PetColourDot,DayCell,Menu}.test.tsx (axe)
- [X] T009 [P] Amendment notes: ADR-0006 and ADR-0003 (in-process sender, CD-1 A, NotificationEntry per occurrence × lead); architecture §5 (functions), §11.2 (sender), §14 (cost rows) (docs/adr/0006-*.md, docs/adr/0003-*.md, docs/architecture/architecture.md) (deps: none) → executor: technical-writer · model: haiku · test: none
- [X] T010 [P] [NFR-006] Reserved-word guard: the DynamoDB reserved word list, `assertSafeExpressions(command)` and the test helper `expectAllCommandsSafe(ddbMock)`; retro-fit on `platform/owner-context.test.ts` and `pets/*.test.ts` (one assertion each) (services/api/src/platform/ddb-reserved.ts, services/api/src/test-support/ddb-safe.ts) (deps: none) → executor: backend-developer · model: sonnet · test: services/api/src/platform/ddb-reserved.test.ts → Artifacts: [ddb-reserved.ts](../../services/api/src/platform/ddb-reserved.ts), [ddb-safe.ts](../../services/api/src/test-support/ddb-safe.ts)

## Wave 2: domain services

- [X] T011 [US-033] [US-034] [US-035] [FR-090] [FR-091] [FR-093] [FR-094] [FR-095] [FR-096] [FR-097] [NFR-034] Reminder domain: `reminders/series.ts` (`createSeries`, the internal API for 005, 007 and 010, with deterministic ids and replay; list; get; cancel; delete with the bounded loop), `reminders/occurrences.ts` (materialise-on-demand, done with `recordPrefill`, snooze and unsnooze, skip, reschedule, edit `this` and `following` with the split), `reminders/view.ts` (mappers, colours, states). Transactions and condition mapping per data-model §4 through `ddb-errors.ts`. Entry rewriting through `notifications/materialise.ts` (`writeEntries`, `replaceEntries`, `cancelEntries`, digest entry) (services/api/src/reminders/{series,occurrences,view}.ts, services/api/src/notifications/materialise.ts) (deps: T003, T004, T005, T010) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/{series,occurrences,occurrence-actions,view}.test.ts, services/api/src/notifications/materialise.test.ts → Artifacts: [series.ts](../../services/api/src/reminders/series.ts), [occurrences.ts](../../services/api/src/reminders/occurrences.ts), [view.ts](../../services/api/src/reminders/view.ts), [materialise.ts](../../services/api/src/notifications/materialise.ts)
- [X] T012 [P] [US-037] [US-038] [FR-102] [FR-103] [FR-104] [NFR-022] Email rendering and unsubscribe token: `notifications/templates.ts` (reminder email grouped by pet, digest section, FR/EN, accessible HTML + text, no notes, address, phone or documents, links, headers `List-Unsubscribe` and `List-Unsubscribe-Post`), `notifications/unsubscribe-token.ts` (HKDF subkey `unsubscribe`), `platform/secrets.ts` (SubkeyLabel), `identity/mail/mailer.ts` (optional headers and message tags; `Simple.Headers` after a Context7 check, else a minimal raw MIME builder, R-3; the `skipped` semantics unchanged) (services/api/src/notifications/{templates,unsubscribe-token}.ts, services/api/src/platform/secrets.ts, services/api/src/identity/mail/mailer.ts) (deps: T005, T006) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{templates,unsubscribe-token}.test.ts, services/api/src/identity/mail/mailer.test.ts → Artifacts: [templates.ts](../../services/api/src/notifications/templates.ts), [unsubscribe-token.ts](../../services/api/src/notifications/unsubscribe-token.ts), [secrets.ts](../../services/api/src/platform/secrets.ts), [mailer.ts](../../services/api/src/identity/mail/mailer.ts)
- [X] T013 [P] [US-031] [US-032] [US-036] [FR-083] [FR-100] Web data layer and shell: TanStack Query hooks (calendar, filter, reminders, occurrences, notifications; `If-Match`, one `Idempotency-Key` per submission, conflict handling), lazy routes `/app/calendar`, `/app/reminders/new`, `/app/reminders/:seriesId/edit`, `/app/notifications` and public `/email/unsubscribe`, nav item, bell and banner slots in Layout (apps/web/src/api/{reminders,notifications}.ts, apps/web/src/calendar/routes.ts, apps/web/src/app/{routes,Layout}.tsx) (deps: T005, T006) → executor: frontend-developer · model: sonnet · test: apps/web/src/api/{reminders,notifications}.test.ts, apps/web/src/app/routes.test.tsx
- [X] T014 [P] [US-036] [US-039] [FR-099] [FR-100] [FR-105] [FR-017] Cross-slice hooks: (T002 additions: reminder notifications carry a top-level `petId`, and the 003 pet purge `notifications` unit deletes them and adjusts the unread counter, in `services/api/src/pets/pet-purge-worker.ts` + test (F-14); fix the 002 export-worker `titleKey` to `notifications.export.ready`; tighten `emailDeliveryIssue` to required in `SessionResponseSchema`) `notifications/write.ts` (`writeNotification`, D12); `reminders/listeners/pet-status.ts` (FR-099, registered by importing it in `pets/handler.ts`); `reminders/listeners/preferences.ts` (re-plan on `timeZone` and `sendTime`, digest on/off; registered in `account/handler.ts`); `account/preferences.ts` (`NOTIFY_HOOK_FIELDS += notify.weeklyDigest`, `overdueFollowUps` default); `identity/session.ts` (`emailDeliveryIssue`); `account/email-change.ts` (verified change sets `delivering`); `account/export-worker.ts` (export-ready through `writeNotification`); security-event notifications in `identity/{password,mfa,sign-out-all}.ts` (services/api/src/notifications/write.ts, services/api/src/reminders/listeners/*.ts, listed files) (deps: T003, T004, T005, T010) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/write.test.ts, services/api/src/reminders/listeners/{pet-status,preferences}.test.ts, services/api/src/identity/session.test.ts, services/api/src/account/{email-change,export-worker,preferences}.test.ts

## Wave 3: handlers, workers and screens

- [X] T015 [P] [US-033] [US-035] [FR-090] [FR-091] [FR-097] [NFR-010] [NFR-011] Reminder routes: `POST/GET /v1/reminders`, `GET/DELETE /v1/reminders/{seriesId}`, `POST /v1/reminders/{seriesId}/cancel`, with session guard, `loadOwnedPet`, `reminder-write-sub` rate limit, `If-Match`, `Idempotency-Key` (services/api/src/reminders/routes/series-routes.ts) (deps: T011) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/routes/series-routes.test.ts
- [X] T016 [P] [US-032] [US-034] [US-035] [FR-086] [FR-088] [FR-093] [FR-094] [FR-095] [FR-096] [NFR-034] Occurrence routes: `GET/PATCH /v1/occurrences/{occurrenceId}`, `POST …/done`, `POST/DELETE …/snooze`, `POST …/skip`, `POST …/reschedule`. Occurrence id decoding with a 404 on a foreign pet; read-only reasons; double-tap replay vs 409 (services/api/src/reminders/routes/occurrence-routes.ts) (deps: T011) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/routes/occurrence-routes.test.ts
- [X] T017 [P] [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [NFR-001] Calendar read and filter: `GET /v1/calendar` (AP-17 parallel queries, expansion, active pets only, colours, ≤ 92 days, ≤ 500 items, `truncated`), `GET/PUT /v1/calendar/filter` (services/api/src/reminders/calendar.ts) (deps: T011) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/calendar.test.ts → Artifacts: [calendar.ts](services/api/src/reminders/calendar.ts), [calendar.test.ts](services/api/src/reminders/calendar.test.ts)
- [X] T018 [P] [US-036] [FR-100] Notification centre routes: list (signed cursor, read display through `notificationsReadBefore`), unread count (clamped), mark read (ids or all) (services/api/src/notifications/centre.ts) (deps: T014) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/centre.test.ts → Artifacts: [centre.ts](services/api/src/notifications/centre.ts), [centre.test.ts](services/api/src/notifications/centre.test.ts)
- [X] T019 [US-037] [FR-101] [FR-107] [NFR-006] [NFR-029] Sweep: `notifications/sweep.ts` (lease, watermark advance per slot, 24 h window, shards, pagination, user grouping, 240 s budget, `NotificationBacklogError`, `StuckSending`), modes `run`, `probe` and dev-only `test` (`ALLOW_CLOCK_OVERRIDE`), Lambda entry `notifications/sweep-handler.ts`. Tests cover overlapping runs (lease), a crash between slots, the 24 h boundary (slot + 6 h sent, slot + 25 h never queried), first run without a watermark, and the test mode never touching the watermark (services/api/src/notifications/{sweep,sweep-handler}.ts) (deps: T011, T014) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{sweep,sweep-handler}.test.ts → Artifacts: [sweep.ts](services/api/src/notifications/sweep.ts), [sweep-handler.ts](services/api/src/notifications/sweep-handler.ts)
- [X] T020 [US-035] [US-037] [US-038] [FR-098] [FR-101] [FR-102] [FR-104] [FR-107] [NFR-006] Sender and digest: `notifications/sender.ts` (per-user checks of CL-18, in-app through `writeNotification`, one grouped email per user and slot, the marker protocol, `failed` retry ≤ 3, degraded `NO_SENDER` and `NOT_ALLOW_LISTED` with no retry, the token-bucket pace, `AdminGetUser`, digest merge), `notifications/digest.ts` (content, empty → skipped, next Monday entry). Idempotency suite: a retried sender after a timeout, concurrent groups, an SES failure then a retry, duplicate in-app writes (services/api/src/notifications/{sender,digest}.ts) (deps: T012, T014, T019 interface only) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{sender,digest,sender-idempotency}.test.ts → Artifacts: [sender.ts](services/api/src/notifications/sender.ts), [digest.ts](services/api/src/notifications/digest.ts), [write.ts](services/api/src/notifications/write.ts)
- [X] T021 [P] [US-037] [US-039] [FR-103] [FR-105] [FR-106] [NFR-011] SES events and unsubscribe: `notifications/ses-events.ts` (Zod-validated EventBridge event, env configuration-set check, permanent bounce and complaint → `suppressed` via GSI2 `EMAIL#`, transient and unknown ignored, address never logged), `notifications/unsubscribe.ts` (public POST, form, empty or JSON body, `unsubscribe-ip` rate limit, no oracle, audit). Also the FR-106 test asserting that no transactional call site reads `notify.emailReminders` (services/api/src/notifications/{ses-events,unsubscribe}.ts) (deps: T012, T014) → executor: backend-developer · model: sonnet · test: services/api/src/notifications/{ses-events,unsubscribe}.test.ts, services/api/src/identity/mail/transactional-independence.test.ts
- [X] T022 [P] [FR-024] [FR-055] [FR-099] [NFR-020] Registry, export and purge with 004 items: export fixtures (series, occurrences, notifications, filter; no entries or markers), pet purge with series, occurrences and entries, account deletion re-run (`cancelUserNotifications` then sender skip) (services/api/src/account/{export-worker,deletion}.test.ts, services/api/src/pets/pet-purge-worker.test.ts) (deps: T003, T011, T014) → executor: test-writer · model: sonnet · test: the listed files
- [X] T023 [P] [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [NFR-002] [NFR-022] [NFR-024] CalendarPage: month (CSS grid, roving `tabindex`, Monday start), week, agenda; toolbar (Today, Previous, Next, Jump to date with a native date input); view and date in the URL; filter bar backed by `/v1/calendar/filter`; items with pet colour, pet name, category icon and label; empty state; default view by `matchMedia('(min-width: 48rem)')`; reserved grid size (no CLS) (apps/web/src/calendar/CalendarPage.tsx, apps/web/src/calendar/components/{MonthGrid,WeekGrid,AgendaList,CalendarItem,FilterBar}.tsx, apps/web/src/styles/calendar.css) (deps: T008, T013) → executor: frontend-developer · model: sonnet · test: apps/web/src/calendar/{CalendarPage,MonthGrid,AgendaList,FilterBar}.test.tsx (axe)
- [X] T024 [P] [US-032] [US-034] [US-035] [FR-086] [FR-088] [FR-093] [FR-094] [FR-095] [FR-096] [FR-097] [NFR-022] Detail panel and actions: `DetailPanel` (focus-trapped dialog; actions by state; "Open record" only with `sourceRecordId`; record-prefill offer behind the `records` flag, OQ-5), `RescheduleDialog` (native date and time inputs, keyboard only), `SnoozeMenu`, `SkipDialog`, `ScopeDialog`, `useDragReschedule` (Pointer Events, `.is-drop-target` class, closed items not draggable, no inline styles) (apps/web/src/calendar/components/{DetailPanel,RescheduleDialog,SnoozeMenu,SkipDialog,ScopeDialog}.tsx, apps/web/src/calendar/useDragReschedule.ts) (deps: T008, T013) → executor: frontend-developer · model: sonnet · test: apps/web/src/calendar/components/{DetailPanel,RescheduleDialog,SnoozeMenu,SkipDialog,ScopeDialog}.test.tsx, apps/web/src/calendar/useDragReschedule.test.ts
- [X] T025 [P] [US-032] [US-033] [FR-087] [FR-090] [FR-091] Reminder forms: `QuickAddDialog` (from a day cell or the Add button; lead times from `notify.defaultLeadDays`) and `ReminderFormPage` (recurrence editor, end rule, leads, channels, repeat-from, notes; `useFormDraft`; `useOfflineAwareSubmit`; server issues mapped to fields) (apps/web/src/calendar/components/QuickAddDialog.tsx, apps/web/src/reminders/ReminderFormPage.tsx) (deps: T008, T013) → executor: frontend-developer · model: sonnet · test: apps/web/src/calendar/components/QuickAddDialog.test.tsx, apps/web/src/reminders/ReminderFormPage.test.tsx
- [X] T026 [P] [US-036] [US-037] [US-039] [FR-098] [FR-100] [FR-103] [FR-105] Notification UI: `NotificationCentrePage` (list, mark read, mark all, empty state), `NotificationBell` (count with `aria-label`, polite announcement, refetch on focus and route change with `staleTime` 60 s, no interval), `EmailDeliveryBanner` (session flag, link to the email change), `UnsubscribePage` (public; token from the fragment; POST on load; confirmation and preferences link; error state), follow-ups switch in `NotificationSettings` (apps/web/src/notifications/*.tsx, apps/web/src/pages/UnsubscribePage.tsx, apps/web/src/pages/settings/NotificationSettings.tsx) (deps: T008, T013) → executor: frontend-developer · model: sonnet · test: apps/web/src/notifications/{NotificationCentrePage,NotificationBell,EmailDeliveryBanner}.test.tsx, apps/web/src/pages/UnsubscribePage.test.tsx, apps/web/src/pages/settings/NotificationSettings.test.tsx

## Wave 4: wiring, infrastructure, CI and depth tests

- [X] T027 [FR-083] [FR-100] [FR-103] Router of `api-reminders`: 19 routes with the `route()` options (auth or public, rate scope, If-Match, Idempotency-Key) (services/api/src/reminders/handler.ts) (deps: T015, T016, T017, T018, T021) → executor: backend-developer · model: sonnet · test: services/api/src/reminders/handler.test.ts → Artifacts: [handler.ts](services/api/src/reminders/handler.ts), [handler.test.ts](services/api/src/reminders/handler.test.ts)
- [X] T028 [P] [NFR-001] [NFR-011] [NFR-013] Api stack: `api-reminders` (512 MB, 10 s), its 19 routes, the `PUBLIC_ROUTES` entry and the route throttle (rate 1, burst 5) of `POST /v1/email/unsubscribe`, its grants (plan table), and the changed grants of `api-pets` (`BatchWriteItem`), `api-account` and `api-identity`. The `expectSsmRead` helper asserts `api/email-hmac-key` and `api/cursor-hmac-key` on `api-reminders`, plus the generic test that every function importing rate-limit or secrets has the grant (D17) (infra/lib/stacks/api-stack.ts, infra/lib/constructs/api-routes.ts, infra/test/helpers/expect-ssm-read.ts) (deps: T007, T027) → executor: aws-infrastructure-engineer · model: sonnet · test: infra/test/api-stack.test.ts, infra/test/ssm-grants.test.ts
- [X] T029 [P] [FR-101] [FR-105] [FR-107] [NFR-006] [NFR-013] Reminders construct in the Workflows stack: `notification-sweep` (512 MB, 290 s, `Tracing.PASS_THROUGH` per CD-4, env `SES_SEND_RATE`, `ALLOW_CLOCK_OVERRIDE` dev only), its `rate(5 minutes)` schedule (retry 0, own role), `ses-events` (256 MB, 30 s), the `EnvScopedRule` on the configuration-set tag, the DLQ queue `notifications-failed` (SSE-SQS, 14 days), grants per plan, and the `export-worker` grant. Messaging stack: configuration-set event destination to the EventBridge default bus for BOUNCE and COMPLAINT, with **no SES enablement**. Outputs. Infra tests assert the SSM reads (D17), that `ALLOW_CLOCK_OVERRIDE` is absent from the prod synth, retry 0, and the rule pattern (infra/lib/constructs/reminders.ts, infra/lib/stacks/{workflows,messaging}-stack.ts, infra/config/*) (deps: T007, T019, T020, T021) → executor: aws-infrastructure-engineer · model: sonnet · test: infra/test/reminders.test.ts, infra/test/messaging-stack.test.ts
- [X] T030 [P] [NFR-029] Observability: the CD-2 option A alarm (`Errors` Sum ≥ 1 over 3 × 5 min, missing data breaching, the existing alarm topic) and dashboard widgets. If the owner chose CD-2 B, widgets only (infra/lib/stacks/observability-stack.ts) (deps: T029; owner decision CD-2) → executor: aws-infrastructure-engineer · model: sonnet · test: infra/test/stacks/observability-stack.test.ts
- [X] T031 [P] [NFR-002] [NFR-006] [NFR-032] CI and deploy: `infra/scripts/check-bundles.mjs` (import each synthesized `NodejsFunction` asset in pure Node 22 ESM, stub env, 60 s per bundle) as a `ci.yml` step after synth; `deploy.yml` async-path smoke after the dev deploy (sweep `probe` lag ≤ 900 s, `ses-events` synthetic unknown-address bounce → `ignored`, schedule `ENABLED`; each step ≤ 2 min); `tests/smoke/notifications.smoke.test.ts`; `lighthouserc.json` adds `/app/calendar` (.github/workflows/{ci,deploy}.yml, infra/scripts/check-bundles.mjs, tests/smoke/notifications.smoke.test.ts, lighthouserc.json) (deps: T029) → executor: cicd-github-actions-engineer · model: sonnet · test: the smoke test, a local run of check-bundles against `cdk.out`
- [X] T032 [NFR-013] IAM reconciliation after synth: the boundary against every synthesized role; the `deploy-policy-dev.json` smoke invoke on `truffe-pet-health-dev-notification-sweep` and `truffe-pet-health-dev-ses-events` (dev only, never prod); the maintainer operator and read-only additions; the size table and changelog in iam/README.md; `apply-iam.sh` unchanged or updated (iam/*.json, iam/README.md) (deps: T028, T029, T031) → executor: aws-iam-security-engineer · model: opus · test: iam size check, Access Analyzer validation when available
- [X] T033 [P] [NFR-022] [NFR-024] Visual and accessibility pass on the 004 screens at 320 px, 768 px and desktop: contrast of the pet palette, focus order, 44 px targets, reduced motion, no inline styles (apps/web/src/calendar/**, apps/web/src/notifications/**, apps/web/src/styles/calendar.css) (deps: T023, T024, T025, T026) → executor: nextjs-ui-designer · model: sonnet · test: the component tests of T023 to T026 (axe)
- [X] T037 [P] [FR-091] [FR-101] [NFR-006] [NFR-023] [NFR-034] Depth suite across modules: DST end-to-end from create to entry slot to sweep slot (Europe/Paris 2027-03-28 and 2027-10-31, send time 02:30 and 09:00, timed lead 0), the 31st across short months through done and the next entry, the Feb 29 yearly series, a time zone change re-plan (Paris to Dublin, US-008 07:30), concurrent sweeps and a retried sender giving one attempt per entry, and a double done with two keys (services/api/src/notifications/scenarios/*.test.ts) (deps: T011, T019, T020) → executor: test-writer · model: sonnet · test: services/api/src/notifications/scenarios/{dst,month-end,idempotency,replan}.test.ts

## Wave 5: verification

- [X] T034 [P] [NFR-010] [NFR-032] Contract and cross-account: `tests/contract/openapi-004.test.ts` (Zod against OpenAPI, router against contract, `PUBLIC_ROUTES` holds exactly the 4 public routes, every refine code is in the contract); the cross-account registry gains the 18 authenticated routes (user B gets 404 on user A's series, occurrences and notifications) (tests/contract/openapi-004.test.ts, tests/acceptance/cross-account/registry.ts) (deps: T027, T028) → executor: test-writer · model: sonnet · test: the listed files
- [X] T035 [P] [US-031] [US-032] [US-036] [US-037] [FR-083] [FR-084] [FR-085] [FR-086] [FR-087] [FR-088] [FR-089] [FR-100] [FR-103] [NFR-002] [NFR-022] [NFR-024] Playwright on the mocked network: calendar views, the filter surviving a reload, navigation and jump to date, the detail panel, quick add, drag and drop **and** keyboard-only reschedule, the notification centre and bell, the unsubscribe page from a fragment token, axe at 320 px and desktop in FR and EN, and the 200-item month rendered in ≤ 1 s (tests/e2e/{calendar,calendar-actions,notifications,unsubscribe}.spec.ts) (deps: T023, T024, T025, T026) → executor: test-writer · model: sonnet · test: the listed files
- [X] T036 [US-031] [US-032] [US-033] [US-034] [US-035] [US-036] [US-037] [US-038] [US-039] [FR-083..FR-107] [NFR-006] [NFR-032] Dev acceptance suites (`RUN_ACCEPTANCE=1`): one shared helper creates or reuses one main user per run; the deletion re-run uses a second user; reminder creates are paced at ≥ 3 s; the sweep runs in dev test mode (`asOf`, `onlySub`, `slots`, `capture`) for FR-098 and FR-101 to FR-104 and FR-107; a synthetic SES event goes to `ses-events` for FR-105; GSI reads are polled for ≤ 10 s and the purge for ≤ 15 min; the re-runs US-022 (deceased and delete), US-011 and US-008. Each ENV-BLOCKED part is asserted up to the SES boundary and tagged `[ENV-BLOCKED: OQ-1]` in its test name (tests/acceptance/reminders/{helpers,us-031..us-039,reruns}.acceptance.test.ts) (deps: T028, T029, T031) → executor: test-writer · model: sonnet · test: the listed files
- [X] T038 [P] Code review of the whole slice (ddb-errors usage, reserved words, no Scan, no deny caching, Id26, idempotency, no inline styles, no storage, logs) (docs/quality/004-reminders-calendar-email/code-review.md) (deps: T027 to T037) → executor: code-reviewer · model: opus · test: none
- [X] T039 [P] Spec compliance review against checklists/requirements.md (docs/quality/004-reminders-calendar-email/spec-compliance.md) (deps: T027 to T037) → executor: spec-compliance-reviewer · model: opus · test: none
- [X] T040 [P] [NFR-009] [NFR-013] [NFR-014] Security review: the public unsubscribe route (token, oracle, rate limit, GET not routed), the dev clock override absent in prod, the SES event trust (env tag), PII in logs and emails, and least privilege of the 3 new roles (docs/quality/004-reminders-calendar-email/security-review.md) (deps: T032, T034) → executor: aws-iam-security-engineer · model: opus · test: none

## Wave 6: release of the slice

- [X] T041 [P] Runbook: sweep operations (probe, lag, pause and resume the schedule, manual catch-up by invoke, stuck `sending` markers, DLQ triage), and the **SES enablement checklist for OQ-1** (domain, DKIM, SPF, DMARC, production access, allow-list, `messaging/from-email`, CD-3 alarms), documentation only with no enablement (docs/runbooks/notifications.md) (deps: T029, T031) → executor: technical-writer · model: haiku · test: none
- [X] T042 Open the PR, wait for green CI, merge to main (auto-deploy dev) (deps: T038, T039, T040 all passing) → executor: MAIN · model: n/a · test: CI
- [X] T043 Dev run: full acceptance, smoke and cross-account on dev after deploy; record the results (docs/quality/004-reminders-calendar-email/dev-verification.md) (deps: T042) → executor: integration-tester · model: sonnet · test: T036 suites, T031 smoke
- [X] T044 [US-031] [US-032] [US-033] [US-034] [US-035] [US-036] [US-037] [US-038] [US-039] QA acceptance against spec.md, including the manual check that the Cognito reset email arrives with reminders disabled (US-039) and the ENV-BLOCKED list with its unit and dev evidence (docs/quality/004-reminders-calendar-email/qa-report.md) (deps: T043) → executor: qa-acceptance-tester · model: sonnet · test: none
- [X] T045 [P] Traceability matrix: rows for FR-083 to FR-107, US-031 to US-039 and the re-runs, with test files and ENV-BLOCKED marks (docs/quality/traceability-matrix.md) (deps: T044) → executor: technical-writer · model: haiku · test: none
- [X] T046 [P] Mark the tasks and checklist items done after verifying each file exists and each test passes (specs/004-reminders-calendar-email/{tasks.md,checklists/requirements.md}) (deps: T044) → executor: test-writer · model: haiku · test: none

## Dependencies

| Task | Depends on |
|---|---|
| T011 | T003, T004, T005, T010 |
| T012 | T005, T006 |
| T013 | T005, T006 |
| T014 | T003, T004, T005, T010 |
| T015, T016, T017 | T011 |
| T018 | T014 |
| T019 | T011, T014 |
| T020 | T012, T014, T019 (interface) |
| T021 | T012, T014 |
| T022 | T003, T011, T014 |
| T023 to T026 | T008, T013 |
| T027 | T015, T016, T017, T018, T021 |
| T028 | T007, T027 |
| T029 | T007, T019, T020, T021 |
| T030 | T029, owner decision CD-2 |
| T031 | T029 |
| T032 | T028, T029, T031 |
| T033 | T023 to T026 |
| T037 | T011, T019, T020 |
| T034 | T027, T028 |
| T035 | T023 to T026 |
| T036 | T028, T029, T031 |
| T038, T039 | T027 to T037 |
| T040 | T032, T034 |
| T041 | T029, T031 |
| T042 | T038, T039, T040 |
| T043 | T042 |
| T044 | T043 |
| T045, T046 | T044 |

T002 (data model review) runs in Wave 1 next to T003. If T002 amends keys, T003 applies the amendment before Wave 2 starts.

**Critical path**: T004 → T011 → T019 → T020 → T029 → T031 → T036 → T038/T039 → T042 → T043 → T044.

## Executor summary

| Executor | Tasks | Count | Model |
|---|---|---|---|
| backend-developer | T003, T004, T005, T010, T011, T012, T014, T015, T016, T017, T018, T019, T020, T021, T027 | 15 | sonnet |
| frontend-developer | T006, T013, T023, T024, T025, T026 | 6 | sonnet |
| nextjs-ui-designer | T008, T033 | 2 | sonnet |
| aws-infrastructure-engineer | T028, T029, T030 | 3 | sonnet |
| cicd-github-actions-engineer | T031 | 1 | sonnet |
| aws-iam-security-engineer | T007, T032, T040 | 3 | opus |
| dynamodb-data-modeler | T002 | 1 | opus |
| test-writer | T022, T034, T035, T036, T037 (sonnet); T046 (haiku) | 6 | sonnet ×5, haiku ×1 |
| code-reviewer | T038 | 1 | opus |
| spec-compliance-reviewer | T039 | 1 | opus |
| integration-tester | T043 | 1 | sonnet |
| qa-acceptance-tester | T044 | 1 | sonnet |
| technical-writer | T009, T041, T045 | 3 | haiku |
| MAIN | T001 (done), T042 | 2 | n/a |
| **Total** | | **46** | |

## Traceability

| Requirement | Tasks (implementation → tests) |
|---|---|
| FR-083 | T005, T013, T017, T023 → T035, T036 (US-031) |
| FR-084 | T008, T017, T023 → T035, T036 |
| FR-085 | T005, T017, T023 → T035, T036 |
| FR-086 | T016, T024 → T035, T036 (US-032) |
| FR-087 | T011, T025 → T035, T036 |
| FR-088 | T016, T024 → T035 (drag and drop, keyboard), T036 |
| FR-089 | T023 → T035 |
| FR-090 | T005, T011, T015, T025 → T036 (US-033) |
| FR-091 | T004, T011 → T037, T036 |
| FR-092 | T004, T017 → T036 (US-034) |
| FR-093 | T011, T016, T024 → T037, T036 (005 re-runs the record save) |
| FR-094 | T004, T011, T016, T024 → T036 |
| FR-095 | T011, T016, T024 → T036 |
| FR-096 | T011, T016, T024 → T036 (US-035) |
| FR-097 | T011, T015, T024 → T036 |
| FR-098 | T004, T014, T020, T026 → T037, T036 [ENV-BLOCKED email receipt] |
| FR-099 | T014, T022 → T036 (US-022 re-run) |
| FR-100 | T014, T018, T026 → T035, T036 (US-036) |
| FR-101 | T004, T019, T020 → T037, T036 (US-037) [ENV-BLOCKED receipt] |
| FR-102 | T020 → T036 [ENV-BLOCKED receipt] |
| FR-103 | T012, T021, T026 → T035, T036 [ENV-BLOCKED mail-client header] |
| FR-104 | T020 → T036 (US-038) [ENV-BLOCKED receipt] |
| FR-105 | T014, T021, T026, T029 → T036 (US-039, synthetic event) [ENV-BLOCKED real bounce] |
| FR-106 | T021 → T044 (manual Cognito reset email) [ENV-BLOCKED app-mailer security emails] |
| FR-107 | T019, T020 → T037, T036 [ENV-BLOCKED delivery] |
| US-031 to US-039 | T036 (acceptance), T035 (UI), T044 (QA) |
| Re-runs US-022, US-011, US-008 | T022, T037, T036 |
| NFR-001 | T017, T028 → T043 |
| NFR-002 | T023, T031 → T035 |
| NFR-006 | T019, T020 → T037 |
| NFR-009, NFR-011, NFR-013, NFR-014 | T007, T021, T028, T029, T032 → T040 |
| NFR-010 | T015 to T018 → T034 |
| NFR-020, NFR-021 | T012, T022 → T036 |
| NFR-022, NFR-024 | T008, T023 to T026, T033 → T035 |
| NFR-023 | T004 → T037 |
| NFR-029 | T019, T030 → T031 smoke |
| NFR-030 | ENV-BLOCKED (OQ-1); runbook T041 |
| NFR-031 | plan.md cost table → T043 cost check |
| NFR-032 | T036, T045 |
| NFR-034 | T011, T016 → T037 |
