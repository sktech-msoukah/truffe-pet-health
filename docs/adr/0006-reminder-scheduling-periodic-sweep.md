# 0006. Reminder scheduling: materialised notification entries plus a 5-minute periodic sweep

- **Status**: Accepted (EventBridge Scheduler, SQS, SES: default stack)
- **Date**: 2026-11-28
- **Requirements**: FR-017, FR-019, FR-091, FR-092, FR-094, FR-098, FR-099, FR-101, FR-102, FR-104, FR-107, NFR-006, NFR-008, NFR-023, NFR-031

## Context

Reminder emails go out at the user's preferred local time on each lead-time day and on the due day (FR-101). Due-time items (appointments, doses) go out at their time. All notifications for the same user and the same sending time are grouped into one email (FR-102). Overdue follow-ups go out at +1 and +7 days (FR-098). Missed sendings are caught up within 24 hours (FR-107). The same occurrence/lead time is never sent twice, and 99% are handed to SES within 15 minutes (NFR-006). Changes to the time zone or send time, snoozes, done, skip, cancel, pet archive and account deletion must all take effect. Volumes: 30,000 reminder emails a month at month 12, 5x headroom.

## Options considered

| Option | Pros | Cons | Cost (month 12) |
|---|---|---|---|
| A. One EventBridge Scheduler one-off schedule per occurrence × lead time | exact timing, no polling | changing the time zone or send time means rewriting all of a user's schedules; snooze, done, skip and cancel each need schedule API calls (≈ 60,000 mutations a month); FR-102 grouping needs a batching step anyway; up to about 1M live schedules at 10x against the 1M default quota; deleting an account means deleting many schedules | ≈ $0 invocations, but high code and failure surface |
| B. One schedule per user and send slot | grouping built in | same churn on preference and time-zone changes; due-time items still need their own schedules | ≈ $0 |
| **C. Materialised "notification entries" in DynamoDB (slot index, UTC 5-min slots) + a sweep every 5 minutes** | grouping, catch-up, cancellation and dedupe are one query plus conditional writes; preference changes re-materialise a few dozen items; easy to test (inject the clock); state is checked again at send time | at most a 5-minute delay; one GSI | ≈ 8,640 Lambda invocations and ≈ 9,000 queries a month ≈ $0 |
| D. Daily batch at a fixed hour | trivial | ignores user send times and due times, so it fails FR-101 | $0 |

## Decision

Option **C**.
- When an occurrence is created or changed, its notification entries are written (one per lead time × channel, plus the follow-ups), with `sendAtUtc` computed with Luxon from the local date, the user's send time and the IANA zone (DST-safe), quantised to 5-minute slots. They are indexed by `SLOT#<UTC slot>#<shard 0-3>`.
- EventBridge Scheduler runs `notification-sweep` at `rate(5 minutes)`. It processes the slots from its watermark to now, capped at 24 h back (FR-107), groups the entries by user, and enqueues one SQS message per user and slot.
- `email-sender` checks the current state again (occurrence open, not snoozed, user active, preferences on, email not suppressed), sends one grouped email, writes in-app notifications, and marks the entries `sent` with conditional writes (dedupe key `user#slot`, NFR-006).
- The weekly digest is a `DIGEST` entry on Mondays, and nothing is sent when it would be empty (FR-104).
- Metrics: `NotificationLagSeconds` and `LateNotifications`. Alarms fire when the lag exceeds 15 min or the DLQ is non-empty.
- Cron jobs (import expiry, inactivity purge, rules staleness, appointment follow-up, metrics rollup) are EventBridge Scheduler schedules in `Europe/Paris`.

## Consequences

- Only the next occurrence of each series is materialised. The calendar expands the series on read.
- Changing the time zone or send time triggers a re-materialisation of the user's pending entries in the same request (a bounded Query + BatchWrite).
- v1.1 web push and v2 native push are additional channels of the same entries. No new scheduler is needed.
- If a measured NFR-006 breach ever comes from the 5-minute granularity, the rate can go to 1 minute (still about $0).

## Amendment (2026-12-24, spec 004, owner decision CD-1 A)

**The sender runs inside the sweep instead of the `email-send` queue.** The Decision above sends one SQS message per user and slot to `email-send`, consumed by `email-sender`. Spec 004 replaces that queue and consumer with an in-process sender:

- `notification-sweep` reads the watermark, queries the slot index, groups the entries by user and slot, and calls the sender module `notifications/sender.ts` for each user group. The sends are paced by a token bucket at the configured SES rate (dev 1/s, prod 10/s). The run budget is 240 s; groups that are not sent in a run stay pending for the next run.
- The work per group does not change: re-check the state at send time, send one grouped email, write the in-app notifications, and mark the entries `sent` with conditional writes (dedupe key `userId#slot`). NFR-006 is unchanged.
- A failed group stays pending. The next run retries it, at most 3 attempts within 24 h.
- Entries are still one per occurrence × lead time × channel, plus the follow-up and digest entries.
- For spec 004, the alarm on failed or late sending is the CD-2 A alarm: one alarm on the `Errors` metric of `notification-sweep` (Sum ≥ 1 over 3 × 5 min, missing data counts as breaching, so a stopped schedule also alarms). The `notifications-failed` SQS queue has no consumer.

**Why.** An SQS event source mapping long-polls even when idle, about 0.5-0.7 M `ReceiveMessage` requests a month. Those requests are billed, because the shared 1 M free SQS requests are already used by the `av-scan` pollers. The in-process sender costs about USD 0 and paces SES exactly. At the month-12 peak (about 1,000 emails at 09:00) the send takes about 100 s at 10/s, well within the 15-minute NFR-006 target. The sender stays a separate module, so moving it to a queue later is wiring only. Not a stack deviation.
