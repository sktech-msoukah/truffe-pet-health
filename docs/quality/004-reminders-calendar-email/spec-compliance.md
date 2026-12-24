# Spec compliance review: 004-reminders-calendar-email (T039, iteration 1)

- **Reviewer**: spec-compliance-reviewer (opus) · **Date**: 2026-12-24 · **Branch**: `004-reminders-calendar-email` (worktree `truffe-pet-health-004`, HEAD `6150881` plus uncommitted T034/T036/T041 work)
- **Reviewed against**: `specs/004-reminders-calendar-email/{spec.md, checklists/requirements.md (CHK001-CHK070), contracts/openapi.yaml (19 operations), data-model.md v1.1 + §9 F-01..F-16, tasks.md}`, `docs/quality/004-reminders-calendar-email/orchestrator-notes.md` R-1..R-16
- **Method**: each requirement traced to its implementing module and to at least one test asserting it (ID-tagged test names first, then behaviour). I read the code for the high-risk paths: the calendar projection, the sweep watermark, the List-Unsubscribe header, the rate limits, ownership, the schedule trust, `PUBLIC_ROUTES` and the registry. Application code was not changed.
- **Scope notes** (from the brief): ENV-BLOCKED (OQ-1: no SES sender, no domain) parts count as satisfied when they are asserted up to the SES boundary and unit-tested. The T036 dev acceptance suites are written but not run yet (they run in T043 after the deploy). The T035 Playwright specs are written. The axe `label-content-name-mismatch` fix on NotificationBell, DayCell and CalendarItem is in progress, so it is not counted as a finding here.

## Verdict

**CHANGES_REQUESTED**: one major finding (M-1, from R-1: a calendar projection defect that has no test), and `npm test` is not green yet (the shared i18n check is broken by the in-progress label-in-name fix; the web timeouts come from machine load and pass in isolation). Every other requirement is implemented and has tests at the level this stage allows. There are no blockers.

## Checks (run 2026-12-24 from PROJECT_DIR on a heavily loaded machine: about 42 node processes from parallel agents)

| Check | Result |
|---|---|
| `npm run typecheck` | **pass** (every workspace, exit 0) |
| `npm run lint` | **pass**. web, api, av-scanner, shared and infra were clean in the full run. The `tests` workspace hit my 10-minute cap under load, and a rerun (`npm run lint -w tests`) passed, exit 0 |
| `npm test` | **fail at the time of the run, with every failure explained; it must be re-run green after the in-progress fix lands**. api 1711 passed, 2 skipped (115 files). av-scanner 196 passed. tests/contract 306 passed (9 files, incl. `openapi-004` and `cross-account-registry`). infra 867 + 10 passed (rerun after the full run hit my 25-minute cap). **web**: 23 failed out of 545 in the full run. 20 were `Test timed out in 5000ms`, and 8 files failed with `Failed to start forks worker`, including pre-004 screens such as SignUp, App and AuditLog. All 16 affected files pass in isolation (`vitest run --maxWorkers=2 --testTimeout=20000`: 196/196), so these failures came from machine load, not from regressions. **shared**: 3 failed in `i18n/check.test.ts`, because `common.json` `bell.unreadWord` has `{count}` in FR and no placeholder in EN. Both catalogues, `NotificationBell.tsx`, `DayCell.tsx` and `CalendarItem.tsx` were modified (uncommitted) at 16:16, during this review, by the label-in-name axe fix in progress. Per the brief this is in progress, not a finding, but the fix is not done until `i18n/check.test.ts` is green |
| `npx cdk synth -c env=dev` | **pass** (8 stacks, exit 0; output to the scratchpad, not `infra/cdk.out`) |
| Playwright (T035) | not run by this review. The specs are written and the axe fix is in progress |
| Dev acceptance (T036) | not run (T043, after deploy) |


## Findings (routed to owner)

| # | Finding |
|---|---|
| M-1 | `[SEV: major] [FR-088] [FR-096] [FR-083] (CL-04, R-1)` After a **projected** occurrence is rescheduled or edited (scope `this`) to a date outside the queried window, the calendar shows it twice: once as the stored override at its new date, and again as a projected ghost at its original date in the original window. `getCalendar` builds `storedSeqs` only from the `AGD#P#`/`AGD#H#` items whose due date is **inside** `[from, to]`, and `expandSeries` skips only those seqs. **Expected** (CL-04): "projected on read by `expandSeries`, which skips materialised seqs", meaning every materialised seq of the series, wherever its date now falls. The ghost is actionable: the detail panel shows it, and acting on it would try to materialise a seq that already exists (409). No test covers it. **Fix**: the data-model decision that R-1 already flags (keep the pending override seqs on `RSER`, bounded by the 50-override cap of F-11, or run one bounded `Query PET#<petId> SK BETWEEN OCC#<seriesId>#<currentSeq+1>…` per series that has overrides), then pass the complete set to `expandSeries`. Add a `calendar.test.ts` case: an override moved from March to April does not appear in March and appears once in April. → `services/api/src/reminders/calendar.ts:174-197`, `packages/shared/src/time/recurrence.ts:87` → **owner: dynamodb-data-modeler (decision), then backend-developer (fix and test)** |
| m-1 | `[SEV: minor] [NFR-010] (SC-004-002)` The cross-account registry classes `GET /v1/reminders` as self-only, but the route takes `?petId`, and a foreign `petId` must give 404 (`listSeries` calls `loadOwnedPet`, `series.ts:569`). This is unit-tested (`series.test.ts:286`), but the dev cross-account run sends no foreign `petId`. **Expected**: one entry `GET /v1/reminders?petId=<A's pet>` → 404. → `tests/acceptance/cross-account/registry.ts` (the 004 `selfOnlyRoutes` block) → **owner: test-writer** |
| m-2 | `[SEV: minor] [NFR-013] (R-13)` The trust policy of the sweep Scheduler role has `aws:SourceAccount` but no `aws:SourceArn` (`arn:aws:scheduler:eu-west-1:<acct>:schedule/truffe-pet-health-<env>-jobs/*`). This is a confused-deputy hardening step, and T040 decides it. → `infra/lib/constructs/reminders.ts:159-160` → **owner: aws-infrastructure-engineer** (T040 decides) |
| m-3 | `[SEV: minor] [FR-107] (CL-18, R-11)` On the first run (no watermark), the sweep seeds `lastSlot` with the previous slot and does not back-fill. If that first run fails before it writes the watermark, the next run seeds from its own previous slot, and the slot in between is never processed. CL-18 states the window as `(max(lastSlot, now − 24 h), …]`. The no-back-fill seed is documented (global model §15), and it matters once per environment. **Expected**: either persist the seed before processing or accept and document it. Can be deferred as a follow-up. → `services/api/src/notifications/sweep.ts:318-322` → **owner: backend-developer** |
| m-4 | `[SEV: minor] [NFR-010]` CHK043 says "the 17 authenticated routes", while spec SC-004-002, the contract and T034 say 18 (19 operations minus the public unsubscribe). → `specs/004-reminders-calendar-email/checklists/requirements.md:59` → **owner: se-architect** (T046 can fix the wording when it marks the item) |
| m-5 | `[SEV: minor] [FR-083]` The header comment of the router says "occurrences (6)", but it serves 7 occurrence operations (3 + 5 + 7 + 3 + 1 = 19). The contract test asserts 19, so this is the comment only. → `services/api/src/reminders/handler.ts:3` → **owner: backend-developer** |

Noted, not findings (T040's decision; they match the spec text today):
- **R-14**: an empty dev `EMAIL_ALLOW_LIST` means "send to everyone". This matches CL-18 ("a recipient outside a **non-empty** allow-list"), and nothing is sent today (no SES identity). The runbook's SES enablement checklist must set the allow-list before OQ-1 is lifted.
- **R-15**: the `notifications-failed` queue is an EventBridge/Lambda DLQ, so the operator `sqs:StartMessageMoveTask` redrive may not apply. This is operations only (runbook §6.5).

Closed orchestrator notes, verified in the code: **R-3** (grants in IAM changelog T032), **R-4** (`initRateLimitDeps()` at load, public unsubscribe wired, `handler.ts:18,27`), **R-5/R-6** (`REMINDER_WRITE_RATE_LIMIT` shared by the filter, series, occurrence and mark-read routes: `calendar.ts:296`, `centre.ts:331`), **R-7** (sweep env, 512 MB, 290 s, retry 0, PASS_THROUGH: `reminders.ts:100-120`), **R-9** (the 320 px month column is 45.7 px: `calendar.css:103-113`), **R-12** (no `List-Unsubscribe` header without an API base: `templates.ts:115`; the api-reminders dashboard widgets: `observability-stack.ts:499-510`). R-2, R-8, R-10, R-16 belong to T038, T035, T043 and T044.

## Traceability matrix (checklist CHK001-CHK070)

Statuses: `IMPLEMENTED+TESTED`, `IMPLEMENTED-UNTESTED`, `PARTIAL`, `MISSING` and `DEVIATES`, as defined in the review instructions. "ENV-BLOCKED ok" means the part up to the SES boundary is implemented and tested, and only receipt or delivery is blocked by OQ-1. "Dev run pending" means the T036 suite exists and runs in T043. Paths are relative to `services/api/src` (api), `packages/shared/src` (shared), `apps/web/src` (web), `tests/` and `infra/`.

### Functional requirements

| CHK | Req | Implementation | Tests | Status |
|---|---|---|---|---|
| 001 | FR-083 views, default by width | web `calendar/CalendarPage.tsx`, `components/{MonthGrid,WeekGrid,AgendaList}.tsx`; api `reminders/calendar.ts` | web `CalendarPage.test.tsx:121` (agenda below 48rem), `AgendaList.test.tsx`; `e2e/calendar.spec.ts:33-101`; `acceptance/reminders/us-031:68,126` | IMPLEMENTED+TESTED (dev run pending). Affected by M-1 (duplicate projected item) |
| 002 | FR-084 pet colour + icon + label | web `components/ui/{CategoryIcon,PetColourDot,DayCell}.tsx`, `calendar/components/CalendarItem.tsx`; api `reminders/view.ts` (`petColourIndex`) | `CategoryIcon/PetColourDot/DayCell.test.tsx`, `MonthGrid.test.tsx`, `calendar.test.ts`; `e2e/calendar.spec.ts:33`; `us-031:78` | IMPLEMENTED+TESTED (004 scope: reminder occurrences; 005 and 010 add kinds) |
| 003 | FR-085 filter persisted (server `CALFILTER`, OQ-3) | api `reminders/calendar.ts:225-299`; shared `model/keys.ts` (`calendarFilter`); web `calendar/components/FilterBar.tsx` | `calendar.test.ts`, `FilterBar.test.tsx`; `e2e/calendar.spec.ts:112` (survives a reload); `us-031:92` | IMPLEMENTED+TESTED. "On the device" is met by the server-side filter (CL-14, OQ-3, owner rule: no new browser storage) |
| 004 | FR-086 detail panel actions | web `calendar/components/DetailPanel.tsx`, `SnoozeMenu`, `SkipDialog`, `ScopeDialog`, `RescheduleDialog`; api `reminders/routes/occurrence-routes.ts` | `DetailPanel.test.tsx:133` (Open record only with `sourceRecordId`); `e2e/calendar-actions.spec.ts:56-101`; `us-032:50` | IMPLEMENTED+TESTED ("Open record" is re-run in 005) |
| 005 | FR-087 quick add from a day | web `calendar/components/QuickAddDialog.tsx`; api `reminders/routes/series-routes.ts` | `QuickAddDialog.test.tsx`; `e2e/calendar-actions.spec.ts:114-174`; `us-032:67,131` | IMPLEMENTED+TESTED |
| 006 | FR-088 drag and drop + keyboard date picker | web `calendar/useDragReschedule.ts`, `RescheduleDialog.tsx`; api `reminders/occurrences.ts` (reschedule, `occurrence_closed`) | `useDragReschedule.test.tsx:76`, `RescheduleDialog.test.tsx`, `occurrence-actions.test.ts`; `e2e/calendar-actions.spec.ts:188-326` (drag, done not draggable, keyboard only); `us-032:83-111` | IMPLEMENTED+TESTED, **except M-1** (a rescheduled projected occurrence leaves a ghost in its original window) |
| 007 | FR-089 today, previous, next, jump | web `CalendarPage.tsx` toolbar (URL `?view&date`) | `CalendarPage.test.tsx`; `e2e/calendar.spec.ts:155,171,182`; `us-031:116` | IMPLEMENTED+TESTED |
| 008 | FR-090 reminder fields | shared `api/reminders.ts`, `reminders/limits.ts`; api `reminders/series.ts`; web `reminders/ReminderFormPage.tsx` | shared `api/reminders.test.ts`, `refine-codes.test.ts`; `series.test.ts`, `series-routes.test.ts`; `ReminderFormPage.test.tsx`; `contract/openapi-004.test.ts:270`; `us-033:85,137,151,170` | IMPLEMENTED+TESTED |
| 009 | FR-091 recurrence, end rules, month-end clamp | shared `time/recurrence.ts` | `time/recurrence.test.ts` (24-month month-end matrix, leap years), `notifications/scenarios/month-end.test.ts`; `us-033:43-117`, `us-034:238` | IMPLEMENTED+TESTED |
| 010 | FR-092 states in the user's zone | shared `time/state.ts`, `time/zone.ts`; api `reminders/view.ts` | `time/state.test.ts`, `zone.test.ts`, `view.test.ts`; `us-034:65,222` (Pacific/Auckland) | IMPLEMENTED+TESTED |
| 011 | FR-093 done, not in the future, prefill, repeat-from | api `reminders/occurrences.ts` (done transaction, `doneKey`, `recordPrefill`); web `DetailPanel.tsx` (offer behind the `records` flag) | `occurrences.test.ts`, `occurrence-routes.test.ts`, `DetailPanel.test.tsx:157`; `scenarios/idempotency.test.ts`; `us-034:71,91,167,189,208,238` | IMPLEMENTED+TESTED (005 re-runs the record save, OQ-5) |
| 012 | FR-094 snooze keeps due date and state | api `reminders/occurrences.ts` (snooze, unsnooze), shared `time/planning.ts` (`S001`) | `occurrence-actions.test.ts`, `planning.test.ts`, `SnoozeMenu.test.tsx`, `state.test.ts`; `us-034:98,121` | IMPLEMENTED+TESTED |
| 013 | FR-095 skip with reason | api `reminders/occurrences.ts` (skip, projected materialised as `skipped`) | `occurrences.test.ts`, `SkipDialog.test.tsx`; `us-034:146` | IMPLEMENTED+TESTED |
| 014 | FR-096 edit this / this and following | api `reminders/occurrences.ts` (override, split, 50-override cap `:260,1073`) | `occurrences.test.ts`, `occurrence-actions.test.ts`, `ScopeDialog.test.tsx`; `us-035:65,89` | IMPLEMENTED+TESTED; an edit of a projected occurrence's `dueDate` with scope `this` has the M-1 ghost too |
| 015 | FR-097 cancel or delete; cancelled sends nothing | api `reminders/series.ts` (cancel, bounded delete, 202), `notifications/materialise.ts` (`cancelEntries`) | `series.test.ts`, `series-routes.test.ts`, `materialise.test.ts`; `us-035:106,126` | IMPLEMENTED+TESTED |
| 016 | FR-098 follow-ups F1/F7, can be disabled | shared `time/planning.ts`; api `notifications/sender.ts` (`overdueFollowUps`), `account/preferences.ts`; web `pages/settings/NotificationSettings.tsx` | `planning.test.ts`, `sender.test.ts`, `preferences.test.ts`, `NotificationSettings.test.tsx`; `us-035:139,166,191` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (email receipt) |
| 017 | FR-099 deceased, rehomed or deleted pet cancels | api `reminders/listeners/pet-status.ts` (registered `pets/handler.ts:13`), `pets/pet-purge-worker.ts` (F-14), sender pet-active check | `listeners/pet-status.test.ts`, `series.test.ts`, `pet-purge-worker.test.ts:277`, `pets/status.test.ts`; `acceptance/reminders/reruns:66,148` | IMPLEMENTED+TESTED (dev run pending) |
| 018 | FR-100 centre, unread counter, mark read | api `notifications/{centre,write,security}.ts`; web `notifications/{NotificationCentrePage,NotificationBell}.tsx` | `centre.test.ts`, `write.test.ts`, `write-grouped.test.ts`, `NotificationBell.test.tsx`, `NotificationCentrePage.test.tsx`; `identity/password.test.ts`, `sign-out-all.test.ts`, `account/email-change.test.ts`; `e2e/notifications.spec.ts`; `us-036:51-134` | IMPLEMENTED+TESTED (007 and 010 add their notification types) |
| 019 | FR-101 emails at local time on lead and due days; timed lead 0 | shared `time/planning.ts`, `time/zone.ts`; api `notifications/{materialise,sweep,sender}.ts` | `planning.test.ts` (DST matrix), `scenarios/dst.test.ts`, `sweep.test.ts`, `sender.test.ts`; `us-037:62,184,201,293,318` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (inbox) |
| 020 | FR-102 one grouped email per user and slot | api `notifications/sweep.ts` (open group merged across pages, F-05b), `sender.ts` | `sender.test.ts`, `sweep.test.ts`, `sender-idempotency.test.ts`, `templates.test.ts`; `us-037:87`, `us-038:84` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| 021 | FR-103 content, preferences link, one-click unsubscribe, no PII | api `notifications/{templates,unsubscribe-token,unsubscribe}.ts`, `identity/mail/mailer.ts`; web `pages/UnsubscribePage.tsx` | `templates.test.ts`, `unsubscribe-token.test.ts`, `unsubscribe.test.ts:57-153`, `mailer.test.ts`, `UnsubscribePage.test.tsx`; `e2e/unsubscribe.spec.ts`; `contract/openapi-004.test.ts:392`; `us-037:87-149` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (mail-client header; R-12 fix verified) |
| 022 | FR-104 Monday digest; none when empty | api `notifications/digest.ts`, `sender.ts` (merge), `reminders/listeners/preferences.ts` | `digest.test.ts`, `sender.test.ts`, `templates.test.ts`; `us-038:64-100` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |
| 023 | FR-105 bounce or complaint stops reminder emails; banner | api `notifications/ses-events.ts`, `identity/session.ts:53`, `account/email-change.ts:304`; web `notifications/EmailDeliveryBanner.tsx`; infra messaging event destination and rule | `ses-events.test.ts`, `session.test.ts`, `email-change.test.ts`, `EmailDeliveryBanner.test.tsx`, `infra/test/stacks/messaging-stack.test.ts`, `constructs/reminders.test.ts`; `us-039:57-101` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (real SES bounce) |
| 024 | FR-106 account and security emails ignore reminder preferences | api `identity/mail/mailer.ts` call sites | `identity/mail/transactional-independence.test.ts`, `mailer.test.ts`, `account/deletion.test.ts`; `us-039:117` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (app-mailer security emails; the Cognito reset email is checked manually in T044) |
| 025 | FR-107 catch-up within 24 h, else in-app only | api `notifications/sweep.ts:318-322` (24 h window), `sender.ts` | `sweep.test.ts` (slot + 6 h sent, slot + 25 h never queried), `sender.test.ts`; `us-037:164,178` | IMPLEMENTED+TESTED · ENV-BLOCKED ok (see m-3, first-run edge) |

### User stories

| CHK | Req | Evidence (acceptance on dev, e2e mocked, unit) | Status |
|---|---|---|---|
| 026 | US-031 | `acceptance/reminders/us-031` (8 scenarios incl. projected, archived, 92-day budget), `e2e/calendar.spec.ts` (views, filter reload, nav, jump, keyboard grid, axe FR/EN at 320 px and desktop, `expectNoHorizontalScroll`, 200 items ≤ 1 s) | IMPLEMENTED+TESTED except the M-1 projection case; dev run pending (T043), T035 run pending |
| 027 | US-032 | `us-032` (6), `e2e/calendar-actions.spec.ts` (panel, quick add, drag, keyboard reschedule, closed items) | IMPLEMENTED+TESTED except M-1; dev run pending |
| 028 | US-033 | `us-033` (9 scenarios, incl. leap day, ends on, lead > interval, replay, archived pet) | IMPLEMENTED+TESTED; dev run pending |
| 029 | US-034 | `us-034` (11 scenarios, incl. double tap and two devices) | IMPLEMENTED+TESTED; dev run pending |
| 030 | US-035 | `us-035` (7 scenarios) | IMPLEMENTED+TESTED; ENV-BLOCKED ok (follow-up receipt) |
| 031 | US-036 | `us-036` (5), `e2e/notifications.spec.ts` (9); security-event notifications unit-tested in `identity/{password,sign-out-all}.test.ts`, `account/email-change.test.ts` | IMPLEMENTED+TESTED |
| 032 | US-037 | `us-037` (12 incl. DST, month end, never twice, TZ re-plan, NO_SENDER, email channel off), `e2e/unsubscribe.spec.ts` | IMPLEMENTED+TESTED; ENV-BLOCKED ok |
| 033 | US-038 | `us-038` (4) | IMPLEMENTED+TESTED; ENV-BLOCKED ok |
| 034 | US-039 | `us-039` (6, synthetic SES events) | IMPLEMENTED+TESTED; ENV-BLOCKED ok (real bounce; banner clearing needs the emailed code, unit-tested in `email-change.test.ts`) |

### Re-runs of earlier slices

| CHK | Req | Evidence | Status |
|---|---|---|---|
| 035 | US-022 deceased [FR-054, FR-099] | `reruns:66`, `listeners/pet-status.test.ts`, `series.test.ts` (`cancelSeriesForPet`) | IMPLEMENTED+TESTED (dev run pending) |
| 036 | US-022 delete [FR-055, FR-099] | `reruns:148` (≤ 15 min), `pet-purge-worker.test.ts:277` | IMPLEMENTED+TESTED (dev run pending) |
| 037 | US-011 [FR-024] | `reruns:116`, `account/deletion.test.ts`, sender user-status check (`sender.test.ts`) | IMPLEMENTED+TESTED (dev run pending) |
| 038 | US-008 07:30 Dublin [FR-017, FR-019] | `reruns:99`, `scenarios/replan.test.ts` | IMPLEMENTED+TESTED · ENV-BLOCKED ok |

### Non-functional requirements

| CHK | Req | Implementation / evidence | Status |
|---|---|---|---|
| 039 | NFR-001 p95 400/800 ms | api-reminders 512 MB (`api-stack.ts`); `us-031:140` (latency budget) | PARTIAL: measured only on dev in T043 (SC-004-006) |
| 040 | NFR-002 200 items ≤ 1 s, lazy chunks, Lighthouse | `calendar/routes.ts` (lazy), `e2e/calendar.spec.ts:237`, `lighthouserc.json` (`/app/calendar`) | IMPLEMENTED+TESTED (T035 run pending) |
| 041 | NFR-006 99% within 15 min; never twice | `sweep.ts` (lease, watermark), `sender.ts` (marker protocol F-06/F-08); `sender-idempotency.test.ts`, `scenarios/idempotency.test.ts`, `us-037:245`; CD-2 alarm | IMPLEMENTED+TESTED |
| 042 | NFR-009 public unsubscribe hardened | `unsubscribe.ts`, `unsubscribe-token.ts` (HKDF `unsubscribe`), POST only; `unsubscribe.test.ts`, `contract/openapi-004.test.ts:379,392`, `us-037:135` | IMPLEMENTED+TESTED (T040 security review pending) |
| 043 | NFR-010 cross-account 404 | `platform/ownership.ts` (`consistent: true` by default), `series.ts`/`occurrences.ts` ownerId checks; `contract/cross-account-registry.test.ts`, `acceptance/cross-account/registry.ts` (11 foreign-id + 7 self-only = 18) | IMPLEMENTED+TESTED (m-1: `?petId` on the list route; m-4: the checklist says 17) |
| 044 | NFR-011 reminder-write-sub, unsubscribe-ip, route throttle | `reminders/rate-limits.ts`, `unsubscribe.ts:36`, `api-routes.ts` throttle; `unsubscribe.test.ts:145`, `infra/test/stacks/api-stack.test.ts` | IMPLEMENTED+TESTED |
| 045 | NFR-013 least privilege of the 3 roles, SSM grants | `infra/lib/constructs/reminders.ts`, `api-stack.ts`; `infra/test/ssm-grants.test.ts:91,118`, `constructs/reminders.test.ts:117`; `iam/README.md` changelog T007/T032 | IMPLEMENTED+TESTED (m-2: SourceArn; T040 pending) |
| 046 | NFR-014 no PII or tokens in logs | logger calls carry counts and codes (`calendar.ts:208`, `ses-events.ts`); `unsubscribe.test.ts:153`, `ses-events.test.ts` (address never logged) | IMPLEMENTED+TESTED (T038/T040 review the log lines in depth) |
| 047 | NFR-020 TTL, purge, export | shared `model/keys.ts` `TTL_SECONDS`, `DATA_REGISTRY`; `export-worker.test.ts:372`, `pet-purge-worker.test.ts:277`, `keys.test.ts` | IMPLEMENTED+TESTED |
| 048 | NFR-021 no tracking in emails, no new storage | `templates.ts` (no pixel), no `localStorage`/`sessionStorage`/`indexedDB` in the 004 web code (grep); `templates.test.ts`; `storage-inventory.test.ts` unchanged | IMPLEMENTED+TESTED |
| 049 | NFR-022 WCAG 2.1 AA, keyboard reschedule, accessible emails | 13 web test files with axe; `e2e` axe FR and EN at 320 px and desktop; keyboard reschedule `calendar-actions.spec.ts:259`; `templates.test.ts` (lang, list, text part) | IMPLEMENTED+TESTED. The label-in-name axe fix is in progress (T035, excluded by the brief) |
| 050 | NFR-023 DST, month-end, leap; FR/EN | `time/*.test.ts` (DST matrix: Paris, New York, Auckland × 00:00/02:30/09:00/23:55), `scenarios/{dst,month-end}.test.ts`; `i18n/completeness.test.ts` | IMPLEMENTED+TESTED |
| 051 | NFR-024 320 px and browsers | Playwright projects chromium, firefox, webkit, mobile-320; `expectNoHorizontalScroll` in every 004 `checkPage` | IMPLEMENTED+TESTED (T035 run pending) |
| 052 | NFR-029 structured logs, CD-2 alarm, widgets | `observability-stack.ts:252-261` (alarm), `:471-510` (sweep, ses-events, DLQ, api-reminders widgets); `sweep.ts` `NotificationBacklogError`/`StuckSending`; `infra/test` observability | IMPLEMENTED+TESTED |
| 053 | NFR-030 deliverability | runbook `docs/runbooks/notifications.md` (SES enablement checklist) | ENV-BLOCKED (OQ-1, ADR-0014); nothing to verify before the domain exists |
| 054 | NFR-031 cost within plan | plan.md cost table; no new table, index or capacity (data-model §9) | PARTIAL: the cost check is T043 |
| 055 | NFR-032 every FR traced | this matrix; ID-tagged test names for FR-083..FR-107 (4 to 18 test files each) | IMPLEMENTED+TESTED (final matrix is T045) |
| 056 | NFR-034 double done / concurrency | `occurrences.ts` (`doneKey`, version conditions via `ddb-errors.ts`); `scenarios/idempotency.test.ts`, `us-034:167,189` | IMPLEMENTED+TESTED |

### Registry, cross-slice and lessons of 003

| CHK | Item | Evidence | Status |
|---|---|---|---|
| 057 | CalendarFilter in DATA_REGISTRY; entry key change; global model v1.6 | `keys.ts:88,1102`; `docs/architecture/data-model.md` v1.6 header | IMPLEMENTED+TESTED (`keys.test.ts`, `registry.test.ts`) |
| 058 | Export includes series, occurrences, notifications, filter; excludes entries and markers | `export-worker.test.ts:372` | IMPLEMENTED+TESTED |
| 059 | writeNotification used by the sender, export worker, security events | callers `sender.ts`, `account/export-worker.ts`, `notifications/security.ts` ← `identity/{password,mfa,sign-out-all}.ts`, `account/email-change.ts` | IMPLEMENTED+TESTED |
| 060 | ExpressionAttributeNames; `expectAllCommandsSafe` in every 004 handler/worker test | 43 api test files call it; the 4 without it (`view`, `listeners/pet-status`, `templates`, `unsubscribe-token`) send no DynamoDB command (pure or mocked) | IMPLEMENTED+TESTED |
| 061 | ssm:GetParameter on api/email-hmac-key for api-reminders, sweep, ses-events | `infra/test/ssm-grants.test.ts:91,118`, `constructs/reminders.test.ts:133,164` | IMPLEMENTED+TESTED |
| 062 | CI imports every bundle in pure ESM | `.github/workflows/ci.yml:83` → `infra/scripts/check-bundles.mjs` | IMPLEMENTED (runs in CI, T042) |
| 063 | Every custom refine carries params.code | `shared/api/refine-codes.test.ts`, `contract/openapi-004.test.ts:319,325` | IMPLEMENTED+TESTED |
| 064 | Post-deploy smoke: probe, ses-events, schedule enabled | `.github/workflows/deploy.yml:397-454`, `tests/smoke/notifications.smoke.test.ts` | IMPLEMENTED (runs in T042/T043) |
| 065 | ALLOW_CLOCK_OVERRIDE absent from prod synth | `infra/test/constructs/reminders.test.ts:62-84` | IMPLEMENTED+TESTED |
| 066 | No Scan; no cached deny; Id26; ddb-errors | no `ScanCommand` in `services/api/src` (grep); `loadOwnedPet` defaults to `ConsistentRead: true` and is uncached (`platform/ownership.ts:39`); boundary Deny on Scan | IMPLEMENTED+TESTED (T038 reviews it in depth) |
| 067 | No new storage, no inline styles, lazy routes | grep: no storage APIs and no `style=` in the 004 web code; `calendar/routes.ts:38-64` lazy; `app/routes.test.tsx` | IMPLEMENTED+TESTED |
| 068 | No task enables SES; NO_SENDER skipped once, in-app created | no SES identity in synth (iam/README T032); `sender.test.ts`, `us-037:293` | IMPLEMENTED+TESTED |
| 069 | ADR-0006, ADR-0003 amendments; architecture §5, §11.2, §14 | `docs/adr/0006-*.md`, `docs/adr/0003-*.md`, `docs/architecture/architecture.md:217-218` | IMPLEMENTED (documentation) |
| 070 | iam/ JSON, README changelog, size table | `iam/README.md:41,223,261,262` | IMPLEMENTED (Access Analyzer validated per T032) |

**Coverage**: 63 of 70 items are IMPLEMENTED+TESTED (some with dev or Playwright runs pending). 4 are IMPLEMENTED, with CI or deploy evidence still to come or documentation only (CHK062, 064, 069, 070). 1 is ENV-BLOCKED (CHK053, NFR-030). 2 are PARTIAL until T043 (CHK039 NFR-001, CHK054 NFR-031). M-1 affects the FR-083/FR-088/FR-096 rows (CHK001, 006, 014, 026, 027), which are counted IMPLEMENTED+TESTED for their stated scenarios but carry the defect. None is MISSING.

## Contract and data model

- **Contract** (19 operations): `tests/contract/openapi-004.test.ts` asserts the router, the API stack route table and the contract are equal; 18 routes authenticated, the unsubscribe public and POST only; `PUBLIC_ROUTES` holds exactly the 4 public routes; If-Match and Idempotency-Key per operation; the Zod mirrors parse contract samples; refine codes are the same set. The web client (`apps/web/src/api/{reminders,notifications}.ts`) parses every response with the shared schemas. The uncommitted change `CalendarItemSchema.kind` is now required, which matches CL-14 and the contract.
- **Data model**: keys and indexes follow data-model §2 to §5 (GSI1 `AGD#P#`/`AGD#H#`/`RSER#`/`PET#active#`, GSI2 `SLOT#`, `CALFILTER`, `SYS#JOBS`). There is no `Scan`. Every calendar query is bounded to 5 pages and sets `truncated`. F-05 (re-queue through `GSI2PK`), F-06 (`failed` only on an SES answer), F-08 (`#status AND #slot` guard), F-11 (override cap `occurrences.ts:260`) and F-14 (reminder notifications removed by the pet purge) are implemented. **R-1/M-1 is the one data-model gap**: CL-04's "skips materialised seqs" cannot be met from the AP-17 window queries alone.

## Tasks

T001-T034, T036, T037 and T041 are `[X]` with their artifacts present. T035 (Playwright run plus the axe fix in progress), T038 (code review) and T040 (security review) are open in this wave. T042-T046 come later. No task was silently skipped. T039 is marked `[X]` with this report.

## Follow-ups that can be deferred (minor)

m-1 to m-5 above. m-2 and m-3 can be closed by the T040 decision. m-4 and m-5 are wording fixes.
