# Implementation Plan: Reminders, calendar and email

**Branch**: `004-reminders-calendar-email` | **Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/004-reminders-calendar-email/spec.md`, architecture v1.1 (§5, §8.2, §11, §14, §15, §16, §17), global data model v1.5, ADR-0002, ADR-0003, ADR-0006, ADR-0012, ADR-0014, ADR-0016, slices 000 to 003 as delivered, `iam/README.md`, 003 dev verification (`docs/quality/003-pet-profiles-weight/dev-verification.md`).

> ## Cost decisions for the owner (CD-1 to CD-4)
>
> The 12-month free tier is over. Only the always-free offers count, and dev and prod share one account (ADR-0016), so the allowances are shared. With the recommended options, 004 adds about **USD 0.12-0.20 per env per month**. Only CD-2 adds a new fixed cost (one alarm). Prices are eu-west-1 list prices of 2026-12 and must be verified.
>
> | # | Decision | Options | Extra cost per env per month | Recommended |
> |---|---|---|---|---|
> | **CD-1** | How the sweep hands work to the email sender | **A**: in-process sender. `notification-sweep` calls the sender module itself, one user group at a time, at the configured SES rate (dev 1/s, prod 10/s). No queue and no idle poller. A failed group stays pending and the next run retries it (≤ 3 attempts within 24 h). **B**: SQS `email-send` queue + DLQ + `email-sender` Lambda with an SQS event source mapping (architecture §11.2 and ADR-0003 as first drawn). An idle mapping long-polls all month (≈ 0.5-0.7 M `ReceiveMessage` requests). The 1 M free SQS requests are already used by the av-scan pollers of both envs, so these requests are billed. **C**: async Lambda invoke per user group. Free, but there is no concurrency control without reserved concurrency (the account limit may not allow it), so it risks SES throttling | A: **≈ USD 0**. B: **≈ USD 0.20-0.28** + a DLQ alarm USD 0.10. C: ≈ USD 0 | **A**. The month-12 peak (≈ 1,000 emails at 09:00) takes ≈ 100 s at 10/s, well within NFR-006's 15 min. The sender is a separate module (`notifications/sender.ts`), so moving to B later is wiring only |
> | **CD-2** | Alarm for failed or late reminder sending (NFR-029) | **A**: one alarm `truffe-pet-health-<env>-notification-sweep` on the built-in Lambda `Errors` metric of the sweep (Sum ≥ 1 over 3 × 5 min, missing data = **breaching**, so a stopped schedule also alarms). The sweep fails a run on backlog > 15 min (`NotificationBacklogError`), on a stuck `sending` marker, or on a lease it cannot get for 15 min. **B**: no alarm. Failures show on the dashboard, and nobody is paged. **C**: A + a custom metric `NotificationLagSeconds` with its own alarm | A: **≈ USD 0.10**. B: 0. C: ≈ USD 0.50 (alarm 0.10 + custom metric 0.30 + A) | **A**. One alarm covers stopped, failing and late sending, with no custom metric |
> | **CD-3** | SES bounce-rate (> 2 %) and complaint-rate (> 0.1 %) alarms (NFR-029, NFR-030) | **A**: create them together with the SES enablement (the OQ-1 owner gate), because SES publishes no reputation data before any email is sent. **B**: create them now | A: **0 now**, + USD 0.20 at enablement. B: USD 0.20 now, no data | **A** |
> | **CD-4** | X-Ray on the periodic sweep (8,640 runs a month) | **A**: `Tracing.PASS_THROUGH` on `notification-sweep` (the other 004 functions keep active tracing). **B**: active tracing like every other function | A: 0. B: up to ≈ USD 0.04 once the shared 100,000 free traces are used | **A** |
>
> **Not a 004 decision: enabling SES (OQ-1).** This means the domain (ADR-0014), production access, the dev allow-list and sending at about USD 0.10 per 1,000 emails (≈ USD 3.20 per month for prod at month 12). It stays an **owner gate outside this slice**: no task enables it. Defaults if there is no answer: CD-1 A, CD-2 A, CD-3 A, CD-4 A. Only T031 waits for CD-2, and nothing else waits.

> **Owner decisions (2026-12-24):** CD-1 A, **CD-2 A approved** (sweep alarm, about USD 0.10 per env per month), **CD-3 A** (SES reputation alarms created together with the SES enablement), CD-4 A.

## Summary

Owners plan care with recurring reminders. They see every active pet's reminders in a month, week or agenda calendar. They act from a detail panel: done (with the next occurrence and a health-record prefill), snooze, skip, reschedule by drag and drop or keyboard date picker, edit "this" or "this and following", cancel and delete. They also get in-app notifications in a notification centre.

Reminder emails and the Monday digest are planned per occurrence and lead time in the user's zone (DST-safe, month-end clamped). A 5-minute EventBridge Scheduler sweep (ADR-0006) groups them per user and slot, sends them through SES with one-click unsubscribe, and records idempotent markers. On dev there is no SES sender (OQ-1), so the email step degrades like the 002 mailer: `skipped`, no retry, and the in-app notification is still created. SES bounces and complaints suppress reminder emails and raise an in-app banner. FR-099 (cancel the reminders of a deceased or rehomed pet) plugs into 003's status hook.

New runtime pieces: `api-reminders` (19 routes, one of them public), `notification-sweep` (scheduled, with the in-process sender of CD-1 A), `ses-events` (EventBridge), one schedule, one SES event destination, one EventBridge rule, one SQS failure queue without a consumer, and the CD-2 alarm.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged).
**Primary dependencies (new)**:
- `luxon` and `@types/luxon` in `packages/shared` (architecture §11.4). This is the time-zone and recurrence arithmetic, shared by the API and the web calendar chunk. It is pure JavaScript with no native or Emscripten part, and the bundle import check of T031 still covers it.
- No calendar, drag-and-drop or date-picker library on the web (D9, D10).
- No new AWS SDK client: `client-sesv2`, `client-cognito-identity-provider`, `lib-dynamodb` and `client-ssm` are already dependencies.

Executors check every API in Context7 first, and pin versions (constitution III). For SES v2, they check `SendEmail` `Content.Simple.Headers` (the `List-Unsubscribe` headers) before falling back to `Raw` MIME. For CDK, they check `ConfigurationSet.addEventDestination` with `EventDestination.eventBus` and `aws-scheduler` `Schedule` with `LambdaInvoke` (retry attempts 0).
**Storage**: DynamoDB main table: existing table and indexes, new items in the user and pet partitions, and the GSI2 `SLOT#` bucket already reserved by ADR-0006. No new table, index, capacity or stream change ([data-model.md](./data-model.md)).
**Testing**: Vitest per workspace (+ `aws-sdk-client-mock`, fake timers, an injected clock). It includes a **reserved-word guard** on every captured DynamoDB command (D16), CDK assertions, Playwright (mocked network, axe, CLS, 200-item render timing, 320 px), Lighthouse CI, and opt-in dev acceptance (`RUN_ACCEPTANCE=1`) driven by the sweep's dev test mode (CL-28).
**Target Platform**: AWS eu-west-1; browsers per NFR-024.
**Performance goals**: reminder routes p95 ≤ 400 ms reads and ≤ 800 ms writes warm (NFR-001). The calendar month query is ≤ 4 parallel Queries. Month view with 200 items ≤ 1 s (NFR-002). 99 % of notifications are handed to the channel within 15 min of the slot (NFR-006): 5-min sweep + in-process send.
**Constraints**:
- Dev DynamoDB stays inside the 25/25 provisioned free tier (no capacity change; GSI2 has 3 WCU).
- Boundary headroom: see `iam/README.md`. No boundary change is expected (T007).
- No `Scan`.
- No new browser storage.
- CSP unchanged: no injected `<style>`, no inline style attributes.
- Every wait has a timeout.
- No SES enablement.

**Scale/scope**: 3 new Lambda functions per env, 1 schedule, 1 SES event destination, 1 EventBridge rule, 1 SQS queue, 1 alarm (CD-2), 19 routes, 6 web pages or dialogs and about 12 components.

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-083 to FR-107; US-031 to US-039 (+ re-runs of US-008, US-011, US-022); NFR-001, 002, 006, 009, 010, 011, 013, 014, 020, 021, 022, 023, 024, 029, 030 (partly, OQ-1), 031, 032, 034.

**API Gateway (HTTP API)** `truffe-pet-health-<env>-api`, JWT authorizer unchanged. New Lambda integration `api-reminders` with the 19 routes of [contracts/openapi.yaml](./contracts/openapi.yaml):
- 18 routes on the JWT authorizer:
  - calendar: `GET /v1/calendar`, `GET|PUT /v1/calendar/filter`
  - reminders: `GET|POST /v1/reminders`, `GET|DELETE /v1/reminders/{seriesId}`, `POST /v1/reminders/{seriesId}/cancel`
  - occurrences: `GET|PATCH /v1/occurrences/{occurrenceId}`, `POST /v1/occurrences/{occurrenceId}/{done|skip|reschedule}`, `POST|DELETE /v1/occurrences/{occurrenceId}/snooze`
  - notifications: `GET /v1/notifications`, `GET /v1/notifications/unread-count`, `POST /v1/notifications/read`
- **1 public route**: `POST /v1/email/unsubscribe`, added to `PUBLIC_ROUTES` (a reviewed edit of `infra/lib/constructs/api-routes.ts`), with a route throttle of rate 1 / burst 5.

Changed 001/002 contracts:
- `GET /v1/me/session` gains `emailDeliveryIssue` (api-identity).
- `PUT|GET /v1/me/preferences` gains optional `notify.overdueFollowUps` (api-account).

**Lambda** (all through `AppFunction`: Node 22, arm64, explicit log group 30 d, boundary):

| Function | Stack | Memory / timeout | Trigger | Grants (least privilege) |
|---|---|---|---|---|
| `truffe-pet-health-<env>-api-reminders` | Api | 512 MB / 10 s | HTTP API | main: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `TransactWriteItems`, `ConditionCheckItem` on the table and `index/GSI1`, `index/LSI1`; audit: `PutItem`; SSM `GetParameter` on `api/cursor-hmac-key` **and** `api/email-hmac-key` (rate-limit subject hash, unsubscribe token; D17) |
| `truffe-pet-health-<env>-notification-sweep` | Workflows | 512 MB / 290 s (run budget 240 s), `Tracing.PASS_THROUGH` (CD-4) | EventBridge Scheduler `rate(5 minutes)`, retry 0 (the next run catches up), flexible window off | main: `GetItem`, `BatchGetItem`, `Query` (table, `index/GSI1`, `index/GSI2`), `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `TransactWriteItems`; SES `ses:SendEmail` on the env identity and `configuration-set/truffe-pet-health-<env>-default` (the call is made only when a sender exists); `cognito-idp:AdminGetUser` on the env user pool; SSM `GetParameter(s)` on `messaging/from-email`, `messaging/configuration-set-name` and `api/email-hmac-key` (unsubscribe token) |
| `truffe-pet-health-<env>-ses-events` | Workflows | 256 MB / 30 s | EventBridge rule `ses-events` (async, 2 retries, max event age 6 h, DLQ `notifications-failed`) | main: `Query` on `index/GSI2` (`EMAIL#`), `UpdateItem` on `USER#*` `PROFILE` (leading keys not restricted; the role touches only `PROFILE`, enforced by code and test); SSM `GetParameter` on `api/email-hmac-key` (email HMAC) |
| `api-pets` (003, changed) | Api | unchanged | unchanged | the FR-099 listener needs `Query` on `index/GSI1` (`RSER#`), `TransactWriteItems`, and `Query` + `BatchWriteItem` on `USER#<sub>` `NE#`; `BatchWriteItem` is not in the 003 grant list, so **T007 confirms and T028 adds it** |
| `api-account` (002, changed) | Api | unchanged | unchanged | + `BatchWriteItem` / `Query` on the user partition for re-planning on time-zone, send-time and digest changes (**check in T007**) |
| `api-identity` (001, changed) | Api | unchanged | unchanged | + `TransactWriteItems` on `USER#*` (`NOTIF#` + `COUNTERS`) for the security-event notifications (**check in T007**) |
| `export-worker` (002, changed) | Workflows | unchanged | unchanged | + `TransactWriteItems` (`writeNotification`) (**check in T007**) |

**EventBridge Scheduler**: schedule `truffe-pet-health-<env>-notification-sweep` in the existing env schedule group (Foundation), `rate(5 minutes)`, target `LambdaInvoke` with input `{ "mode": "run" }`, retry policy `maximumRetryAttempts: 0`, no DLQ (a missed run is caught up by the next one; the CD-2 alarm sees missing invocations). Execution role created by the construct (`lambda:InvokeFunction` on the sweep only).

**SES** (Messaging stack): configuration set `truffe-pet-health-<env>-default` (000) gets an **event destination to the EventBridge default bus** for `BOUNCE` and `COMPLAINT` (no SNS, no Firehose). This is free and works without a sender, so **nothing is enabled**. The identity, the sandbox status and the sending stay as 000 left them (OQ-1).

**EventBridge rule** `truffe-pet-health-<env>-ses-events` through `EnvScopedRule`:
- `source: ['aws.ses']`, `detail-type: ['Email Bounced', 'Email Complaint Received']`
- env field `detail.mail.tags.ses:configuration-set: ['truffe-pet-health-<env>-default']`

The target is `ses-events` (retries 2, max event age 6 h, DLQ `notifications-failed`). The executor verifies the exact detail-types in Context7 or the SES docs.

**SQS**: `truffe-pet-health-<env>-notifications-failed` (SSE-SQS, 14-day retention, **no consumer**, no idle polling cost): the DLQ of the `ses-events` rule target and the on-failure destination of the async invoke config.

**DynamoDB**: no new table, index or capacity change. New entity `CalendarFilter`. `NotificationEntry` key change (no channel segment, data-model §1, D5). Dev capacity: creating one reminder writes ≤ 9 entries into GSI2 (3 WCU/s): the writes are absorbed by burst capacity, the acceptance suites pace creates at ≥ 3 s, and the data modeler reviews it in T002.

**CloudWatch**:
- CD-2 alarm (option A).
- Dashboard widgets (free on the existing dashboard): `api-reminders` latency p95 and errors, sweep duration, errors and invocations, `ses-events` errors, `notifications-failed` depth.
- Structured log outcomes instead of custom metrics (002 D11): `SweepRun { slots, users, entries, sent, skipped, failed, lagSeconds }`, `NotificationSent { outcome, reason }` with ids and counts only.
- The existing mailer metrics are unchanged.

**Cognito**: no change (`AdminGetUser` already allowed by the boundary `CognitoAdmin` statement).

**IAM impact** (owner: aws-iam-security-engineer, T007 before, T032 after synth):
- **Boundary**: no change expected. `DdbItems`, `SsmConfig`, `Ses` (`ses:SendEmail` and `SendRawEmail` on `identity/*` and `configuration-set/truffe-pet-health-<env>-*`), `CognitoAdmin` (`AdminGetUser`), `SfnLambda` (`lambda:InvokeFunction`), `SqsSns` and `Events` are present. T007 confirms against the Service Authorization Reference, including `scheduler.amazonaws.com` as a trust principal for the schedule role.
- **CFN execution policies**: part 2 already allows `scheduler:CreateSchedule|UpdateSchedule|DeleteSchedule`. T007 checks the SES `CreateConfigurationSetEventDestination` action (and its update and delete), the EventBridge rule, the queue, the log groups and the schedule-role name pattern.
- **Deploy role (dev only)**: + `lambda:InvokeFunction` on `truffe-pet-health-dev-notification-sweep` and `truffe-pet-health-dev-ses-events` for the post-deploy smoke (D20), next to the existing `InvokeDevAvSelftest` statement. Prod gets no invoke: the prod smoke reads the watermark through the probe in a later release decision.
- **Maintainer policies**:
  - operator: `lambda:InvokeFunction` on the sweep (manual catch-up), `sqs:ReceiveMessage|DeleteMessage|GetQueueAttributes` on `notifications-failed`, `scheduler:GetSchedule|UpdateSchedule` on the sweep schedule (pause or resume in an incident);
  - read-only: `scheduler:Get*|List*` and `ses:GetConfigurationSetEventDestinations`.
- Size table and changelog in `iam/README.md`.

**CI/CD impact**:
- `ci.yml` gets a **bundle import check** (D18): after `cdk synth`, every `NodejsFunction` asset `index.mjs` is imported in a pure Node 22 ESM child process with stub env vars and no AWS call at import. It fails on `__dirname`/`require` errors or missing native files, with a 60-s timeout per bundle.
- `lighthouserc.json` adds `/app/calendar`.
- `deploy.yml` gets an **async-path smoke** after the dev deploy (D20), each step bounded at 2 min:
  1. invoke the sweep in `probe` mode and assert `lagSeconds ≤ 900`;
  2. invoke `ses-events` with a synthetic permanent-bounce event for an address that matches no user (`smoke-unknown@example.invalid`) and assert the result `{ ignored: 1 }`;
  3. assert the schedule state is `ENABLED`.
- The new acceptance suites run in the existing acceptance step.

**Stack deviations**: none. All services are on the default stack. CD-1 A **refines** ADR-0006 and ADR-0003 (in-process sender instead of the `email-send` SQS queue). Both ADRs get an amendment note (T009), and the architecture §5, §11.2 and §14 rows are updated (T009).

## Cost impact (owner constraint)

Prices: eu-west-1 list prices, 2026-12, to verify. The 12-month free tier is expired. Only always-free offers count, and they are shared by dev and prod (ADR-0016). Volumes per NFR-008: dev ≈ 20 users and a few hundred reminders; prod month 1 2,000 reminder emails; prod month 12 30,000 reminder emails.

| Item added by 004 | Always-free / pricing | dev | prod month 1 | prod month 12 |
|---|---|---|---|---|
| EventBridge Scheduler, 8,640 runs/month | 14 M invocations/month free, then USD 1.00/M | 0 (≤ 0.01) | 0 (≤ 0.01) | 0 (≤ 0.01) |
| Lambda `notification-sweep` (≈ 0.3-0.5 s × 512 MB per idle run; send time at peaks) | 1 M requests + 400,000 GB-s/month shared, then USD 0.20/M and USD 0.0000133/GB-s (arm64) | 0 (≈ 0.03 if billed) | 0 (≈ 0.03) | 0 (≈ 0.05) |
| Lambda `api-reminders`, `ses-events` | same | 0 | 0 | 0 |
| API Gateway HTTP API (calendar, actions, bell refetch on focus/route at most once per 60 s, no polling) | USD 1.11/M, no always-free | ≈ 0.01-0.02 | ≈ 0.03 | ≈ 0.20-0.35 |
| DynamoDB: sweep (4 shard queries + watermark per run ≈ 35,000 queries and 17,000 small writes/month), entries, occurrences, notifications | dev inside 25/25 provisioned; prod on-demand | 0 | ≈ 0.03-0.06 | ≈ 0.30-0.60 |
| CloudWatch Logs (3 log groups, 30 d; the sweep logs one line per idle run, ≈ 10 MB/month) | 5 GB ingestion free per account, then USD 0.57/GB | < 0.01 | < 0.01 | ≈ 0.02 |
| SES configuration-set event destination + EventBridge rule (AWS service events on the default bus) | free | 0 | 0 | 0 |
| SQS `notifications-failed` (no consumer) | 1 M requests free (requests only on failures) | 0 | 0 | 0 |
| X-Ray (CD-4 A: sweep pass-through; other functions per request) | 100,000 traces/month free, then USD 5/M | 0 | 0 | ≈ 0.01 |
| **CloudWatch alarm `notification-sweep` (CD-2 A)** | above the 10 free alarms: USD 0.10 per standard alarm | **0.10** | **0.10** | **0.10** |
| SES sending (**not enabled by 004**, OQ-1) | USD 0.10 per 1,000 | 0 | (0.20 once enabled) | (≈ 3.20 once enabled, already in architecture §14) |
| **Total added (recommended CD-1 A, CD-2 A, CD-3 A, CD-4 A)** | | **≈ USD 0.12-0.15** | **≈ USD 0.15-0.20** | **≈ USD 0.65-1.15** (+ SES ≈ 3.20 when enabled) |

NFR-031 still holds: architecture §14 puts dev at ≈ USD 2.5-3.5 and prod month 12 at ≈ USD 18-27, against limits of USD 20 and 60. Future cost triggers:
- CD-3 alarms (+ USD 0.20 per env) at SES enablement;
- web push (012) adds a channel on the same entries, with no new scheduler;
- if NFR-006 measurements ever demand it, the sweep rate can go to 1 minute (≈ 43,000 runs, still ≈ USD 0.05).

### Design decisions recorded for 004

| # | Decision | Rationale |
|---|---|---|
| D1 | **One HTTP Lambda `api-reminders`** for calendar, reminders, occurrences, notifications and the public unsubscribe route (architecture §5 contexts `reminders` + `notifications`; no separate `api-public` yet), with `@middy/http-router` and the `route()` options of 002/003. | fewer cold starts, one role; the public route is isolated by `PUBLIC_ROUTES` and its own throttle and rate limit |
| D2 | **Sweep + in-process sender** (CD-1 A). `notifications/sweep.ts` (lease, watermark, slots, grouping) calls `notifications/sender.ts` (per user group: checks, in-app, email, markers) inside `notification-sweep`, paced by a token bucket at `SES_SEND_RATE` (dev 1, prod 10). | ADR-0006 grouping and idempotency with no idle queue cost; the SES rate is controlled exactly; switching to SQS later is wiring only |
| D3 | **Only the current occurrence is materialised**; later ones are projected by the pure `expandSeries` (shared, used by the API and by tests). On-demand materialisation for edits, skips and reschedules of projected occurrences (CL-04). | global model §4.2 and ADR-0006 consequence; few writes |
| D4 | **Recurrence from the anchor with Luxon clamping**; `repeatFrom = completion` resets the anchor (CL-03, CL-06). Lead < interval is validated (OQ-2). | FR-091 month-end rule (01-31 → 02-28 → 03-31); deterministic and testable |
| D5 | **One `NotificationEntry` per occurrence × lead** carrying `channels`, instead of one per channel (global model v1.5 had one per channel; no entry exists yet). SentMarkers stay per slot × channel. | halves the GSI2 writes (dev GSI2 has 3 WCU); preference checks happen at send time anyway |
| D6 | **Preferences are read at send time** (`emailReminders`, `overdueFollowUps`, suppression, user status, pet status). Only `timeZone`, `sendTime` and `weeklyDigest` re-plan entries (through the 002 `onNotifyPreferencesChanged` hook, whose field set gains `notify.weeklyDigest`). | fewer rewrites; a stale entry can never send a wrong email |
| D7 | **Idempotency layers**: deterministic ids (series from `Idempotency-Key`, seq + 1 with `attribute_not_exists`, split series, notification ids from the entry SK + slot); state + version conditions on every occurrence transition; `SentMarker` `attribute_not_exists` + bounded `failed → sending` retry; sweep lease + `lastSlot = :old` watermark. Condition failures are read through `platform/ddb-errors.ts`. | NFR-006, NFR-034; 003 D4 |
| D8 | **Unsubscribe token**: HMAC with an HKDF subkey `unsubscribe` of the existing `api/email-hmac-key` (no new secret); POST-only public route; web page with the token in the URL fragment. | RFC 8058; no new SecureString; link scanners change nothing |
| D9 | **Calendar UI in-house** (CSS grid month and week, list agenda) on the design system; no FullCalendar-type library (it injects `<style>`, which the CSP `style-src 'self'` forbids, and adds about 100 KB). | CSP, bundle size, WCAG control |
| D10 | **Drag and drop with Pointer Events, no inline styles**: the item is not translated; the hovered day cell gets `.is-drop-target`; the drop calls reschedule. The keyboard and touch alternative is the native date (and time) input in the Reschedule dialog. | FR-088, NFR-022, the owner's "no inline styles" rule |
| D11 | **Calendar filter server-side** (`CALFILTER` user item) instead of a new browser storage key (OQ-3). View and date in the URL. | owner constraint "no new browser storage"; FR-085 "survives a reload on the same device" |
| D12 | **Single notification writer** `writeNotification` with a deterministic id and a counter in the same transaction; the 002 export worker and the 001/002 security paths are migrated to it. | FR-100 counter correctness; one tested code path |
| D13 | **SES events through the configuration set to EventBridge** (no SNS topic); the user is resolved by the existing GSI2 `EMAIL#<hmac>` lookup (no email stored). | free, no new topic, no PII copy |
| D14 | **Email address read with `AdminGetUser` at send time** (global model open point #2 closed: no `email` copy on `PROFILE`). It is called once per user group (≤ 1,000 calls at the month-12 peak), within Cognito's `UserRead` quota. | no PII duplication, no sync on email change |
| D15 | **Listeners in the bundles that change the data**: `api-pets` imports `reminders/listeners/pet-status.ts` (FR-099), `api-account` imports `reminders/listeners/preferences.ts` (re-plan). Both are registered at module load, and their failure is logged and never fails the request. The sender's checks are the safety net. | 003 D10 and 002 CL-06 hooks are in-process |
| D16 | **Reserved-word guard** (lesson of 003): `platform/ddb-reserved.ts` with the DynamoDB reserved word list and `assertSafeExpressions(command)`. It checks every name in `ProjectionExpression`, `KeyConditionExpression`, `FilterExpression`, `ConditionExpression` and `UpdateExpression` that is not a `#placeholder`. A test helper `expectAllCommandsSafe(ddbMock)` runs in **every** 004 handler and worker test, and it is retro-fitted on `owner-context.test.ts`. Attribute names of 004 that are, or may be, reserved words: `state`, `status`, `name`, `timeZone`, `read`, `kind`, `channels`, `version`, `count`. T010 checks each against the official list, and every handler addresses all attributes through `#placeholders` anyway. | the `timeZone` projection bug of 003 was hidden by mocks |
| D17 | **SSM grant assertion** (lesson of 003): an infra test helper `expectSsmRead(role, 'api/email-hmac-key')` applied to `api-reminders`, `notification-sweep` and `ses-events`, plus a generic test that every function whose entry imports `platform/middleware/rate-limit` or `platform/secrets` has the grant (entry → import scan at synth). | the 003 `api-pets` rate limit failed open on dev |
| D18 | **Bundle import check in CI** (lesson of 003, follow-up): `infra/scripts/check-bundles.mjs` imports every synthesized `NodejsFunction` asset in pure ESM. | the `__dirname` init crash of `doc-processor` reached dev |
| D19 | **Wire codes on every refine**: every custom Zod refine of `api/reminders.ts` and `api/notifications.ts` sets `params.code`, and a shared test enumerates the schemas and asserts that each custom issue maps to a contract code. | 003 refine issues lacked `params.code` |
| D20 | **Post-deploy smoke of the async path**: sweep `probe` (lag ≤ 900 s), `ses-events` synthetic ignore, schedule enabled; bounded steps (D20 is the 003 follow-up "exercise the new async path"). | catch init crashes and a stopped schedule on dev at deploy time |
| D21 | **Dev test mode of the sweep** (CL-28): `ALLOW_CLOCK_OVERRIDE=true` in dev only (infra test: absent in prod synth); test mode processes the given slots for one user, never moves the watermark, returns rendered emails instead of calling SES. | verifies FR-101 to FR-104 and FR-107 on dev without SES (OQ-1) |
| D22 | **Lazy chunks and reserved space** (CL-26): `/app/calendar`, `/app/reminders/new`, `/app/reminders/:seriesId/edit`, `/app/notifications`, `/email/unsubscribe` (public). The bell and banner are tiny components in the shell (no Luxon). | NFR-002 |

## Constitution Check

_GATE: must pass before Phase 0 research. Re-checked after Phase 1 design._

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" maps 25 FRs, 9 USs, 4 re-run scenarios and 19 NFRs.
- [x] Default AWS serverless stack (Principle X): HTTP API, Lambda, DynamoDB, EventBridge Scheduler, EventBridge, SES, SQS, CDK. No deviation. CD-1 A refines ADR-0006 and ADR-0003 within the default stack (amendment notes, T009).
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T007 (pre-check, deploy-role smoke invoke, maintainer policies) and T032 (post-synth reconciliation, size table, changelog).
- [x] Authorizer + in-handler authorization on every route; Zod at boundaries: 18 routes on the JWT authorizer with the session guard and `loadOwnedPet` (404); the one public route is listed in `PUBLIC_ROUTES`, verifies an HMAC token, is rate-limited and throttled, and is POST only. Schemas live in `packages/shared/src/api/{reminders,notifications}.ts`. `ses-events` validates the event with a Zod schema and trusts only its env's configuration-set tag.
- [x] No `Scan`; keys match data-model.md: GetItem, BatchGetItem, Query, TransactWrite and BatchWrite only; the sweep uses the GSI2 `SLOT#` bucket and the bounce lookup uses GSI2 `EMAIL#`.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): ≈ USD 0.12-0.20 per env per month with the recommended options; no event source mapping, no idle poller; the only fixed item is the CD-2 alarm (owner decision).
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: functions, schedule, rule, queue, alarm and log groups follow the 000 helpers.
- [x] Accessibility (Principle XIV): keyboard reschedule alternative, a focus-trapped detail dialog, a grid with roving `tabindex`, icons + labels + pet names (never colour alone), 44 px targets, reduced motion, accessible HTML emails; axe in component tests and Playwright.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: one public route, POST only, HMAC token, rate limit; no email stored; no PII in logs; SES stays as 000 left it (no enablement); the dev clock override exists in dev only.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/004-reminders-calendar-email/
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
├── model/keys.ts                          ~ NotificationEntry keys without channel (D5), lead 'SNOOZE' (S001), CalendarFilter entity,
│                                            keys.calendarFilter, keys.notification(Id26), TTL_SECONDS.pendingEntry, DATA_REGISTRY.CalendarFilter
├── time/zone.ts                           + Luxon: localToUtc (gap forward, ambiguous earlier), todayInZone (re-export), isValidZone
├── time/recurrence.ts                     + occurrenceDate(anchor, k, rule), expandSeries(series, from, to), nextAfter(...), endsReached
├── time/state.ts                          + occurrenceState(occ, today), snoozed flag
├── time/planning.ts                       + planEntries(occurrence, series, prefs, now): leads, F1, F7, SNOOZE, slots
├── api/reminders.ts                       + Zod mirrors (series, occurrences, calendar, filter, actions, issue codes with params.code)
├── api/notifications.ts                   + Zod mirrors (notifications, unread, read, unsubscribe)
├── api/account.ts                         ~ NotifyPreferencesSchema.overdueFollowUps (optional, default true)
├── api/me.ts                              ~ SessionResponseSchema.emailDeliveryIssue
├── reminders/limits.ts                    + REMINDER_RATE_SCOPES, range limits, palette size, SES rate defaults
├── errors.ts                              ~ (no new code; RESOURCE_READ_ONLY reasons occurrence_closed, occurrence_not_current)
└── i18n/{fr,en}/{calendar,reminders,notifications}.json + namespaces; ~ email.json (reminder, digest), common.json (nav, bell), errors.json

services/api/src/
├── platform/ddb-reserved.ts               + reserved words + assertSafeExpressions + test helper (D16)
├── platform/secrets.ts                    ~ SubkeyLabel 'unsubscribe'
├── notifications/write.ts                 + writeNotification (D12)
├── notifications/materialise.ts           + writeEntries / replaceEntries / cancelEntries / replanUser / digest entry
├── notifications/sweep.ts                 + lease, watermark, slots, shards, grouping, modes run|probe|test (CL-28)
├── notifications/sender.ts                + per-user checks, in-app, email grouping, markers, digest merge, pacing
├── notifications/digest.ts                + digest content (AP-18 + projection)
├── notifications/templates.ts             + reminder + digest email rendering (FR/EN, accessible HTML + text, headers)
├── notifications/unsubscribe-token.ts     + sign / verify (HKDF 'unsubscribe')
├── notifications/unsubscribe.ts           + public POST route
├── notifications/centre.ts                + list, unread count, mark read
├── notifications/ses-events.ts            + EventBridge handler (bounce, complaint)
├── notifications/sweep-handler.ts         + Lambda entry of notification-sweep
├── reminders/handler.ts                   + router (19 routes)
├── reminders/series.ts                    + createSeries (also the internal API for 005/007/010), list, get, cancel, delete
├── reminders/occurrences.ts               + get, done, snooze, unsnooze, skip, reschedule, patch (this|following, split)
├── reminders/calendar.ts                  + calendar read (AP-17 + expansion), filter get/put
├── reminders/view.ts                      + mappers, pet colours, states, ids
├── reminders/listeners/pet-status.ts      + FR-099 (registered in api-pets)
├── reminders/listeners/preferences.ts     + re-plan on timeZone/sendTime/weeklyDigest (registered in api-account)
├── identity/mail/mailer.ts                ~ optional headers + message tags; 'skipped' semantics unchanged
├── identity/session.ts                    ~ emailDeliveryIssue
├── identity/{password,mfa,sign-out-all}.ts ~ writeNotification on security events
├── account/preferences.ts                 ~ NOTIFY_HOOK_FIELDS += notify.weeklyDigest; overdueFollowUps default
├── account/email-change.ts                ~ verify sets emailDeliveryStatus = delivering
├── account/export-worker.ts               ~ export-ready notification through writeNotification
├── account/handler.ts                     ~ import the preferences listener
└── pets/handler.ts                        ~ import the pet-status listener

apps/web/src/
├── api/{reminders,notifications}.ts       + TanStack Query hooks (If-Match, Idempotency-Key per submission, conflicts)
├── calendar/routes.ts                     + lazy routes; ~ app/routes.tsx (incl. public /email/unsubscribe), app/Layout.tsx (nav, bell, banner)
├── calendar/CalendarPage.tsx              + views month|week|agenda, toolbar, filter, URL state, empty state
├── calendar/components/*                  + MonthGrid, WeekGrid, AgendaList, CalendarItem, FilterBar, DetailPanel, RescheduleDialog,
│                                            SnoozeMenu, SkipDialog, ScopeDialog, QuickAddDialog, useDragReschedule
├── reminders/ReminderFormPage.tsx         + full create/edit form (recurrence editor, leads, channels, repeat-from, ends)
├── notifications/NotificationCentrePage.tsx + list, mark read, empty state
├── notifications/{NotificationBell,EmailDeliveryBanner}.tsx + shell components
├── pages/UnsubscribePage.tsx              + public, fragment token, POST on load, confirmation
├── pages/settings/NotificationSettings.tsx ~ follow-ups switch
├── components/ui/{CategoryIcon,PetColourDot,DayCell,Menu}.tsx + design system (props only)
└── styles/calendar.css                    + page styles (tokens; pet palette tokens in tokens.css)

infra/
├── lib/constructs/reminders.ts            + notification-sweep + schedule, ses-events + rule + DLQ queue
├── lib/constructs/api-routes.ts           ~ PUBLIC_ROUTES += 'POST /v1/email/unsubscribe'
├── lib/stacks/api-stack.ts                ~ api-reminders + routes + throttle + grants; changed grants of api-pets/api-account/api-identity
├── lib/stacks/messaging-stack.ts          ~ configuration-set event destination (EventBridge, BOUNCE + COMPLAINT)
├── lib/stacks/workflows-stack.ts          ~ Reminders construct; export-worker grant
├── lib/stacks/observability-stack.ts      ~ CD-2 alarm + widgets
├── scripts/check-bundles.mjs              + ESM import of every synthesized bundle (D18)
└── test/**                                ~ assertions incl. expectSsmRead helper (D17), no ALLOW_CLOCK_OVERRIDE in prod

iam/                                       ~ deploy-policy-dev (smoke invoke), maintainer policies, README changelog and size table
.github/workflows/{ci,deploy}.yml          ~ bundle import check; async-path smoke
tests/
├── contract/openapi-004.test.ts           + Zod <-> OpenAPI, router <-> contract, PUBLIC_ROUTES
├── acceptance/cross-account/registry.ts   ~ 17 entries
├── acceptance/reminders/*.acceptance.test.ts + US-031..US-039 + re-runs, helpers (one reused user, sweep test mode)
├── smoke/notifications.smoke.test.ts      + probe / ses-events / schedule (D20)
└── e2e/{calendar,calendar-actions,notifications,unsubscribe}.spec.ts + mocked UI flows, axe, 320 px, 200-item timing
lighthouserc.json                          ~ /app/calendar
docs/architecture/{architecture,data-model}.md ~ §5, §11.2, §14 (CD-1), v1.6 data model
docs/adr/0006-*.md, 0003-*.md               ~ amendment notes (in-process sender)
docs/runbooks/notifications.md             + sweep operations, catch-up, pause, SES enablement checklist (OQ-1)
```

### Configuration (`infra/config`)

New typed keys in `EnvConfig`:
- `notifications: { sesSendRatePerSecond }`: dev 1 (SES sandbox rate), prod 10.
- `allowClockOverride`: dev `true`, prod `false` (asserted).

These come from existing config:
- `webBaseUrl` and `apiBaseUrl`, used for the email links: from the existing domain or CloudFront outputs, passed as env vars.
- `emailAllowList`: existing.

Constants in code:
- sweep timeout 290 s, run budget 240 s, lease 270 s;
- catch-up window 24 h, backlog threshold 15 min;
- marker stuck threshold 15 min, max send attempts 3;
- calendar range ≤ 92 days and ≤ 500 items.

### Stack outputs

`NotificationSweepFunctionName`, `SesEventsFunctionName`, `NotificationsFailedQueueUrl` and `NotificationSweepScheduleName` (Workflows), for the smoke, the runbook and the acceptance tests.

## Changes to slices 000 to 003 (all additive, recorded for the reviewers)

| Area | Change | Why |
|---|---|---|
| `keys.ts` | `NotificationEntry` keys without channel, `SNOOZE` lead, `CalendarFilter`, deterministic notification id | D5, CL-27 |
| `api/account.ts` | `notify.overdueFollowUps` optional (default true) | FR-098, CL-12 |
| `api/me.ts` + `identity/session.ts` | `emailDeliveryIssue` | FR-105, CL-22 |
| `account/preferences.ts` | hook fields + `notify.weeklyDigest` | CL-18, CL-21 |
| `account/email-change.ts` | verified change sets `emailDeliveryStatus = delivering` | CL-22 |
| `account/export-worker.ts` | export-ready notification through `writeNotification` (counter) | CL-17 |
| `identity/{password,mfa,sign-out-all}.ts` | security-event notifications | FR-100, CL-17 |
| `identity/mail/mailer.ts` | optional headers and message tags | CL-19 |
| `platform/secrets.ts` | subkey `unsubscribe` | CL-20 |
| `pets/handler.ts`, `account/handler.ts` | listener imports | D15 |
| `api-routes.ts` | `PUBLIC_ROUTES` + unsubscribe | CL-20 |
| `messaging-stack.ts` | configuration-set event destination | CL-22 |
| app shell | nav "Calendar", bell, email banner, public unsubscribe route | US-031, US-036, US-039 |

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R-1 | Dev GSI2 (3 WCU) throttles on reminder creation (≤ 9 entries) and on re-planning after a time-zone change (≤ 200 entries) | burst capacity, SDK retries with backoff, BatchWrite of 25 with `UnprocessedItems` loop and a 5-s budget per request (the rest is re-planned lazily by the sender's check that `computedWith` matches the profile; T002 reviews it); acceptance pacing ≥ 3 s per create |
| R-2 | Luxon DST semantics differ from the spec rule (gap or ambiguity) | T004 pins the behaviour with explicit tests and, when Luxon's default differs, normalises it in `localToUtc` |
| R-3 | SES v2 `Simple` content does not accept `List-Unsubscribe` headers in the SDK version in use | Context7 check in T012; fallback `Content.Raw` with a minimal MIME builder (≤ 60 lines, unit-tested) |
| R-4 | The sweep run exceeds the budget at peaks (5x month-12 ≈ 5,000 emails at 10/s ≈ 8 min) | the watermark stays on the unfinished slot and the next run continues (overall < 15 min at 5x); the CD-2 alarm signals a backlog > 15 min; the rate can be raised once SES production access gives more |
| R-5 | The dev test mode becomes an abuse path | only with `ALLOW_CLOCK_OVERRIDE=true` (dev), only by direct invoke (no route), limited to one user and explicit slots; an infra test asserts it is absent in prod |
| R-6 | Listener failure (FR-099) leaves pending entries of an archived pet | the sender skips non-active pets; calendar reads active pets only; the pet purge deletes everything |

## Complexity Tracking

Empty: no constitution violation.

## Open questions for the owner (also in the return message)

**Owner gate (existing, not decided by 004)**

- **OQ-1**: SES sender (domain or verified address, sandbox exit, dev allow-list). 004 builds and unit-tests the email path with real sending behind config. Until the owner enables SES, inbox delivery is ENVIRONMENT-BLOCKED (spec table). No 004 task enables SES.

**Cost decisions**: CD-1 to CD-4 (top of this file). Defaults: A, A, A, A.

**Non-blocking product questions (defaults applied, change later without re-design)**

- **OQ-2**: a lead time must be shorter than the repetition interval (default: refused with a clear message). Alternative: allow it and drop the lead notifications that fall before the previous occurrence is closed.
- **OQ-3**: FR-085 "persist on the device": the filter is stored on the account (server-side, also follows the user to other devices) because no new browser storage is allowed (default). Alternative: a new `localStorage` key, which needs a privacy policy update (versioned legal text).
- **OQ-4**: FR-101 "lead time relative to that time when the lead time is 0 days": a timed item's due-day notification is sent at the due time (literal reading, default). Alternative: a fixed offset before the time (for example 2 hours).
- **OQ-5**: FR-093 record prefill: 004 offers it and passes the prefill. Saving the record is the 005 record form, and 005 re-runs that part (default). Before 005, the offer is hidden behind a feature flag (`records` not available).
- **OQ-6**: FR-098 "MAY disable follow-ups in preferences": new switch "Follow-up reminders when overdue" in Settings → Notifications, default on (FR-017 does not list it).
- **OQ-7**: unsubscribe links do not expire (default). Alternative: 1 year.
- **OQ-8**: snooze sends one wake-up notification at the end of the snooze if the item is still pending (default). Alternative: silence only.
- **OQ-9**: the email address is read from Cognito at send time (default; no copy in the table).
- **OQ-10**: pet colours come from an 8-colour palette by creation order (default). Alternative: a colour chosen by the user (later, needs a pet field).
- **OQ-11**: weeks start on Monday in both languages (EU product, default).
- **OQ-12**: projected occurrences are shown up to 24 months ahead of today in the calendar (default); beyond that the calendar shows the series summary only.

**Blocking product questions**: none.
