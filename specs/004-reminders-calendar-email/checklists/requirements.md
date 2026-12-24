# Requirements checklist: 004-reminders-calendar-email

Used by spec-compliance-reviewer (T039) and marked by T046. One item per requirement in scope. `[ENV-BLOCKED: OQ-1]` items are checked when the dev-verifiable part passes and the blocked part is listed in the QA report.

## Functional requirements

- [ ] CHK001 FR-083: month, week, agenda; month by default on wide screens, agenda on phones
- [ ] CHK002 FR-084: items distinguished by pet colour plus category icon and label (never colour alone)
- [ ] CHK003 FR-085: filter by pets and categories, persisted (server-side CALFILTER, OQ-3)
- [ ] CHK004 FR-086: detail panel with Done, Snooze, Skip, Reschedule, Edit, Open record
- [ ] CHK005 FR-087: quick create from a selected day
- [ ] CHK006 FR-088: reschedule by drag and drop and by a keyboard-operable date picker
- [ ] CHK007 FR-089: Today, previous, next, jump to date
- [ ] CHK008 FR-090: reminder fields (pet, title, 7 categories, date and time, recurrence, leads, channels, notes, source record)
- [ ] CHK009 FR-091: recurrence none or every N units, ends never/after/on; month-end clamping
- [ ] CHK010 FR-092: states computed in the user's time zone
- [ ] CHK011 FR-093: done with completion date not in the future, record prefill, next occurrence by repeat-from
- [ ] CHK012 FR-094: snooze 1d/3d/1w/date without changing due date or overdue state
- [ ] CHK013 FR-095: skip one occurrence with optional reason, next one scheduled
- [ ] CHK014 FR-096: edit this occurrence or this and following
- [ ] CHK015 FR-097: cancel or delete; cancelled sends nothing
- [ ] CHK016 FR-098: follow-ups at +1 and +7 days, then stop; can be disabled [ENV-BLOCKED: OQ-1 email receipt]
- [ ] CHK017 FR-099: deceased, rehomed or deleted pet cancels future reminders
- [ ] CHK018 FR-100: notification centre with unread counter and mark as read
- [ ] CHK019 FR-101: emails at the preferred local time on each lead day and the due day; timed lead 0 uses the due time [ENV-BLOCKED: OQ-1 inbox receipt]
- [ ] CHK020 FR-102: one grouped email per user and sending time [ENV-BLOCKED: OQ-1 inbox receipt]
- [ ] CHK021 FR-103: email content, preferences link, one-click unsubscribe, no address/phone/documents [ENV-BLOCKED: OQ-1 mail-client one-click header]
- [ ] CHK022 FR-104: Monday digest; none when empty [ENV-BLOCKED: OQ-1 inbox receipt]
- [ ] CHK023 FR-105: bounce or complaint stops reminder emails and shows a banner [ENV-BLOCKED: OQ-1 real SES bounce]
- [ ] CHK024 FR-106: account and security emails ignore reminder preferences [ENV-BLOCKED: OQ-1 app-mailer security emails]
- [ ] CHK025 FR-107: catch-up within 24 h, else in-app only [ENV-BLOCKED: OQ-1 delivery at recovery]

## User stories

- [ ] CHK026 US-031: see and filter all pets' care in one calendar; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK027 US-032: act on calendar items directly; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK028 US-033: create recurring reminders with own lead times; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK029 US-034: mark done, snooze or skip; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK030 US-035: edit or cancel recurring reminders, follow-ups; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK031 US-036: notification centre; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK032 US-037: reminder emails at my time, grouped; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK033 US-038: optional Monday digest; every scenario and refinement passes (acceptance or e2e)
- [ ] CHK034 US-039: account emails always arrive; bounce banner; every scenario and refinement passes (acceptance or e2e)

## Re-run scenarios of earlier slices

- [ ] CHK035 US-022 (003) mark as deceased cancels reminders and hides the pet [FR-054, FR-099]
- [ ] CHK036 US-022 (003) delete permanently removes series, occurrences and entries [FR-055, FR-099]
- [ ] CHK037 US-011 (002) no notification processed after account deletion [FR-024]
- [ ] CHK038 US-008 (002) 07:30 Dublin planning [FR-017, FR-019] [ENV-BLOCKED: OQ-1 inbox receipt]

## Non-functional requirements

- [ ] CHK039 NFR-001: p95 400/800 ms on reminder routes
- [ ] CHK040 NFR-002: month view with 200 items <= 1 s; lazy chunks; Lighthouse /app/calendar
- [ ] CHK041 NFR-006: 99% within 15 min; never twice per occurrence, lead and channel
- [ ] CHK042 NFR-009: public unsubscribe route hardened (HMAC token, POST only, no oracle)
- [ ] CHK043 NFR-010: cross-account 404 on the 18 authenticated routes
- [ ] CHK044 NFR-011: reminder-write-sub and unsubscribe-ip limits, route throttle
- [ ] CHK045 NFR-013: least privilege of the 3 new roles; SSM grants asserted; no secret to client
- [ ] CHK046 NFR-014: no titles, notes, reasons, names, emails or tokens in logs
- [ ] CHK047 NFR-020: TTL of entries, markers and notifications; purge and export
- [ ] CHK048 NFR-021: no tracking in emails; no new browser storage
- [ ] CHK049 NFR-022: WCAG 2.1 AA incl. keyboard reschedule and accessible emails
- [ ] CHK050 NFR-023: DST, month-end and leap-year matrices; FR/EN complete
- [ ] CHK051 NFR-024: 320 px and supported browsers
- [ ] CHK052 NFR-029: structured sweep logs; CD-2 alarm; dashboard widgets
- [ ] CHK053 NFR-030: deliverability (ENV-BLOCKED: OQ-1; CD-3 at SES enablement)
- [ ] CHK054 NFR-031: added cost within plan.md estimate
- [ ] CHK055 NFR-032: every FR traced to an automated test or a documented manual check
- [ ] CHK056 NFR-034: double done and concurrent actions never duplicate

## Registry, cross-slice and lessons of 003

- [ ] CHK057 CalendarFilter in DATA_REGISTRY (user-partition, exported); NotificationEntry key change applied; global data model v1.6 written (T002)
- [ ] CHK058 Export includes series, occurrences, notifications and the filter; excludes entries and markers
- [ ] CHK059 writeNotification used by the sender, the export worker and the security events (counter consistent)
- [ ] CHK060 Every DynamoDB expression uses ExpressionAttributeNames; expectAllCommandsSafe in every 004 handler and worker test
- [ ] CHK061 ssm:GetParameter on api/email-hmac-key asserted for api-reminders, notification-sweep and ses-events
- [ ] CHK062 CI imports every synthesized Lambda bundle in pure ESM
- [ ] CHK063 Every custom refine carries params.code (refine-codes test)
- [ ] CHK064 Post-deploy smoke exercises the sweep probe and ses-events; schedule enabled
- [ ] CHK065 ALLOW_CLOCK_OVERRIDE absent from the prod synth
- [ ] CHK066 No Scan; no cached deny; Id26 validation; condition failures read through platform/ddb-errors.ts
- [ ] CHK067 No new browser storage; no inline styles; lazy routes for the 004 pages
- [ ] CHK068 No task enables SES (OQ-1); without a sender the email step is skipped once, never retried, in-app still created
- [ ] CHK069 ADR-0006 and ADR-0003 amendment notes and architecture §5, §11.2, §14 updated (T009)
- [ ] CHK070 iam/ JSON, README changelog and size table updated (T032)
