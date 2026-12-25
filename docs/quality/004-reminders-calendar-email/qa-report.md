# T044 QA acceptance, feature 004 (US-031 to US-039)

Date: 2026-12-25. Target for the API evidence: AWS dev (eu-west-1), deploy run 51690531405 (PR #43, commit 4910987), taken from `dev-verification.md` run 2. Browser e2e: local, chromium, mocked API (`vite preview` build). Nothing run against prod, SES off (OQ-1), no AWS write, no sign-up, nothing committed.

## Verdict: APPROVED WITH ENV-BLOCKED

- 68 scenarios (64 in US-031 to US-039, 4 re-runs of earlier slices): **59 PASS, 8 ENV-BLOCKED, 1 MANUAL-PENDING, 0 FAIL.**
- No product defect found. Every ENV-BLOCKED scenario has its dev-verifiable part passing; only the real inbox step is open.
- The browser e2e of the 004 specs: **42/42 passed** on chromium (1.8 min).

What this run did and did not do (honest scope):
- I did not re-run the AWS dev acceptance suites. I used the T043 run 2 results (74/74 reminders, cross-account 30/30, regression green) as the dev evidence.
- I ran the browser e2e locally (mocked network). I did not do a browser pass on the deployed CloudFront app (not cheap: sign-up is rate limited per IP and Cognito mail is capped, see T043 and 003 QA). So **"deployed web UI against the real API" is not verified by a browser**. The API side of the same flows is verified on dev.
- Only the chromium desktop project was run here (1280 px). The `mobile-320`, firefox and webkit projects ran in CI on PR #42 (see follow-ups).
- Uncommitted work to commit before the verify-and-mark: the 4 test fixes of T043 (`tests/acceptance/reminders/us-034`, `us-037`, `tests/acceptance/identity/identity` and `scope-down`) and `dev-verification.md`.

## 1. Story table

Evidence keys: DEV = `tests/acceptance/reminders/us-03x.acceptance.test.ts` on AWS dev (T043 run 2). E2E = `tests/e2e/*.spec.ts` (this run, chromium, 42/42; CI also runs 320 px, firefox, webkit). UNIT = unit or scenario suite. Both sides are listed when both exist.

| Story | Scenarios | PASS | ENV-BLOCKED | MANUAL-PENDING | FAIL |
|---|---|---|---|---|---|
| US-031 Calendar and filter | 9 | 9 | 0 | 0 | 0 |
| US-032 Act on items | 7 | 7 | 0 | 0 | 0 |
| US-033 Recurring reminders | 9 | 9 | 0 | 0 | 0 |
| US-034 Done, snooze, skip | 10 | 10 | 0 | 0 | 0 |
| US-035 Edit, cancel, follow-ups | 6 | 5 | 1 | 0 | 0 |
| US-036 Notification centre | 4 | 4 | 0 | 0 | 0 |
| US-037 Reminder emails | 10 | 6 | 4 | 0 | 0 |
| US-038 Monday digest | 4 | 3 | 1 | 0 | 0 |
| US-039 Account emails and bounces | 5 | 2 | 2 | 1 | 0 |
| Re-runs (US-022 x2, US-011, US-008) | 4 | 4 | 0 | 0 | 0 |
| **Total** | **68** | **59** | **8** | **1** | **0** |

Test paths: DEV files are `tests/acceptance/reminders/us-031..us-039.acceptance.test.ts` and `reruns.acceptance.test.ts`; E2E files are `tests/e2e/calendar.spec.ts`, `calendar-actions.spec.ts`, `notifications.spec.ts`, `unsubscribe.spec.ts`.

### US-031 (9 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| Views [FR-083] (month desktop, agenda phone) | PASS | E2E calendar.spec "view switch", month/week/agenda; UNIT `apps/web/src/calendar/CalendarPage.test.tsx:121` (agenda default below 48rem); DEV "views" |
| Items distinguishable [FR-084] | PASS | DEV (colour, category, title on every item); E2E month grid labelled, axe EN and FR |
| Filter persists [FR-085] | PASS | DEV (PUT then GET, query narrows); E2E "filter is saved and survives a reload", "category filter narrows" |
| Navigation, jump to date [FR-089] | PASS | DEV (92-day window, 400 beyond); E2E previous/next/today, jump to date, keyboard arrows |
| Empty period [FR-083] | PASS | DEV empty window; E2E "Nothing planned" heading with add action |
| Projected occurrences [FR-091] | PASS | DEV (2027-03-01 shown, not stored); UNIT `recurrence.test.ts` |
| Archived pets hidden [FR-054] | PASS | DEV (no Mina item, not in pets list) |
| 200 items renders in 1 s [NFR-002] | PASS | E2E perf test (chromium, passed this run); DEV 92-day daily window within the latency budget and cap |
| Narrow screen 320 px [NFR-024] | PASS | E2E `expectNoHorizontalScroll` and axe on the `mobile-320` project (CI, PR #42). Not run locally (chromium only) |

### US-032 (7 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| Detail panel [FR-086] | PASS | DEV (Done, Snooze, Skip, Reschedule, Edit offered); E2E panel details, focus returns, Escape. "Open record" appears only with a `sourceRecordId` (none before 005, re-run in 005) |
| Quick add [FR-087] | PASS | DEV (14:00 appointment on its day); E2E click on a day creates it |
| Drag and drop and keyboard alternative [FR-088] | PASS | DEV (date moves, entries re-planned, keyboard value moves); E2E drag, and the keyboard-only reschedule with visible focus ring |
| Done item cannot be dragged | PASS | E2E "a done item cannot be dragged" |
| Reminders follow a reschedule [FR-101] | PASS | DEV |
| Done item refused by the server | PASS | DEV 409 `RESOURCE_READ_ONLY` `occurrence_closed`, nothing changes |
| Quick add uses my defaults [FR-017] | PASS | DEV (preferences hold 7 and 0); E2E quick-add form |

### US-033 (9 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| Create recurring reminder | PASS | DEV 2026-12-01, 2027-03-01, 2027-06-01 with leads 7 and 1 |
| Month-end rule | PASS | DEV (02-28, 03-31, 04-30, read month by month); UNIT `recurrence.test.ts` |
| Ends after N | PASS | DEV (3 occurrences) |
| Missing title | PASS | DEV 400, issue `required` on `title` |
| Leap day yearly [NFR-023] | PASS | DEV for the dates inside the 24-month horizon (OQ-12); UNIT `recurrence.test.ts` for 2029 to 2032 |
| Ends on a date | PASS | DEV (4 occurrences) |
| Lead time longer than interval | PASS | DEV 400 `lead_exceeds_interval` |
| Retried create does not duplicate | PASS | DEV same key, 200 replay, one series |
| Archived pet | PASS | DEV 409 `RESOURCE_READ_ONLY` |

### US-034 (10 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| States | PASS | DEV; UNIT `packages/shared/src/time/state.test.ts` |
| Done creates record and next occurrence | PASS | DEV (next from completion, `recordPrefill`). Saving the record is the 005 form, as the spec states (OQ-5) |
| Done date in the future refused | PASS | DEV 400 `date_in_future` |
| Snooze keeps due date | PASS | DEV |
| Skip | PASS | DEV (skipped, next from the due date) |
| Double tap on Done | PASS | DEV (same key replays, other key conflicts, one next; two devices, one completion) |
| Repeat from the due date | PASS | DEV |
| State at the day boundary in my zone | PASS | DEV (Pacific/Auckland) |
| Snooze wake-up | PASS | DEV (one `reminder_snooze` notification, once). Was a test fault F1 in T043, fixed |
| Last occurrence done | PASS | DEV (ended, no next) |

### US-035 (5 PASS, 1 ENV-BLOCKED)

| Scenario | Result | Evidence |
|---|---|---|
| Edit this and following | PASS | DEV |
| Edit this occurrence only | PASS | DEV |
| Cancel | PASS | DEV (history kept, no entry planned) |
| Delete | PASS | DEV |
| Done before the follow-up | PASS | DEV |
| Overdue follow-ups [FR-098] | ENV-BLOCKED | DEV: F1/F7 entries on D+1 and D+7 only, none with follow-ups disabled. Receiving the email is blocked (section 2) |

### US-036 (4 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| Notification centre (3 unread, mark all read) | PASS | DEV (counter +3, then 0); E2E bell announces the count, mark all read, mark one, pagination |
| No notifications | PASS | E2E "an empty centre says so" |
| Export ready and security events | PASS | DEV (export ready raises the counter); UNIT `notifications/centre.test.ts`, `security.ts` call sites |
| In-app even without email | PASS | DEV |

### US-037 (6 PASS, 4 ENV-BLOCKED)

| Scenario | Result | Evidence |
|---|---|---|
| Lead-time and due-day emails | ENV-BLOCKED | DEV: 4 entries at 09:00 Paris (60, 30, 7, 0); sweep attempt recorded. No inbox |
| Grouping | ENV-BLOCKED | DEV: one email rendering for 3 reminders of 2 pets; UNIT `write-grouped.test.ts`, `sender.test.ts`. No inbox |
| Content and unsubscribe | ENV-BLOCKED | DEV: no address or phone in the rendering, unsubscribe link disables email, same answer twice, bad token 400, GET not routed; E2E unsubscribe page (4 scenarios plus FR axe). The mail client RFC 8058 POST is open |
| Missed sending catch-up | ENV-BLOCKED | DEV: rendered at slot + 6 h; probe lag at most 900 s; UNIT `sweep.test.ts` (> 24 h cut-off) |
| Daylight saving | PASS | DEV (08:00 and 07:00 UTC, 02:30 gap and overlap); UNIT `scenarios/dst.test.ts`, `planning.test.ts` |
| Month end and the 31st | PASS | DEV; UNIT `scenarios/month-end.test.ts` |
| Never twice | PASS | DEV (overlapping sweeps); UNIT `scenarios/idempotency.test.ts`, `sender-idempotency.test.ts` |
| Time zone change re-plans | PASS | DEV (09:00 Paris to 09:00 Dublin); UNIT `scenarios/replan.test.ts` |
| No sender configured | PASS | DEV (marker `skipped: NO_SENDER` once, no retry, in-app item exists) |
| Email disabled on the reminder | PASS | DEV |

### US-038 (3 PASS, 1 ENV-BLOCKED)

| Scenario | Result | Evidence |
|---|---|---|
| Digest sent | ENV-BLOCKED | DEV: captured rendering lists overdue and next-7-days items; UNIT `digest.test.ts`. No inbox |
| Nothing to report | PASS | DEV (no attempt) |
| Digest and reminders the same Monday | PASS | DEV (one email, both sections) |
| Digest disabled | PASS | DEV |

The T043 run 1 bug (listeners tree-shaken) is fixed on dev, and these four pass on run 2.

### US-039 (2 PASS, 2 ENV-BLOCKED, 1 MANUAL-PENDING)

| Scenario | Result | Evidence |
|---|---|---|
| Hard bounce | ENV-BLOCKED | DEV: synthetic Permanent bounce suppresses, session shows `emailDeliveryIssue`, sender skips `SUPPRESSED`; UNIT `ses-events.test.ts`. A real SES bounce is blocked |
| Transactional always sent | MANUAL-PENDING | Cognito reset email with reminders disabled: owner check, section 3. DEV and UNIT cover the code path (`transactional-independence.test.ts`, password reset requested with reminders off). App-sent security emails are ENV-BLOCKED |
| Complaint | PASS | DEV (after the test-data reset), UNIT |
| Soft bounce ignored | PASS | DEV, UNIT |
| Banner cleared after an email change | ENV-BLOCKED | DEV covers step 1 only (the clearing needs the emailed code); UNIT of `email-change.ts` |

### Re-runs of earlier slices (4 PASS)

| Scenario | Result | Evidence |
|---|---|---|
| US-022 Mark as deceased cancels reminders | PASS | DEV `reruns`; UNIT `reminders/listeners/pet-status.test.ts` (listener now in the bundle) |
| US-022 Delete permanently removes reminders | PASS | DEV `reruns` (pet purge, 73 executions all SUCCEEDED in T043) |
| US-011 No more emails after deletion | PASS | DEV `reruns`; the sender-side "deleting user" skip in UNIT |
| US-008 Reminder time in my zone (Dublin 07:30) | PASS | DEV slot `T07:30Z` winter; inbox part ENV-BLOCKED (section 2) |

## 2. ENV-BLOCKED list (SES off, OQ-1)

| # | Item | Scenario | Dev evidence | Unit or scenario evidence |
|---|---|---|---|---|
| E1 | US-013 inactivity warning writes `inactivityWarnedAt` | account suite "US-013 warn phase asOf = now + 37 months" (T043 E1, the only failing dev test) | `account-jobs` logs `SecurityEmailSkipped template=inactivityWarning reason=NO_SENDER`, phase answers `retry: 2`. By design (`services/api/src/account/jobs.ts:265-266`) a skipped send is not a delivered notice. Not a 004 regression | `account/jobs` unit tests. Prove it once a verified sender exists |
| E2 | Reminder email receipt (lead time, due day, F1/F7 follow-ups) | US-037 Lead-time and due-day, US-035 Overdue follow-ups, US-008 re-run | entries in the right UTC slots, markers `skipped: NO_SENDER`, in-app notifications, follow-ups only on D+1 and D+7 | `materialise.test.ts`, `sweep.test.ts`, `sender.test.ts`, `scenarios/*` |
| E3 | Grouped email receipt | US-037 Grouping | one rendering listing 3 items, one marker | `write-grouped.test.ts` |
| E4 | Mail-client one-click unsubscribe (RFC 8058 POST) | US-037 Content and unsubscribe | rendered link followed, `emailReminders = false`, header present when an API base is configured (the test is tagged ENV-BLOCKED) | `unsubscribe.test.ts`, `unsubscribe-token.test.ts`, `templates.test.ts`, E2E unsubscribe page |
| E5 | Catch-up delivery at recovery | US-037 Missed sending | test-mode sweep at slot + 6 h renders, probe lag at most 900 s | `sweep.test.ts` (24 h cut-off) |
| E6 | Weekly digest receipt | US-038 Digest sent | captured Monday rendering | `digest.test.ts` |
| E7 | Real permanent bounce or complaint from SES | US-039 Hard bounce | synthetic SES event on `ses-events` | `ses-events.test.ts` |
| E8 | Banner cleared after an email change | US-039 | step 1 accepted | `email-change` unit |
| E9 | App-sent security emails (password changed, MFA change, export ready) | US-039 Transactional | in-app security notifications created | `mailer.test.ts`, `transactional-independence.test.ts` |
| E10 | NFR-030 deliverability (SPF, DKIM, DMARC, rates) | n/a | none | needs the domain (ADR-0014); CD-3 alarms come with SES enablement |

## 3. MANUAL-PENDING for the owner (end of project)

Do these once SES or the domain exists, or earlier where marked "no SES needed". Do not paste real addresses into the repository.

**M1. US-039 Cognito reset email arrives with reminders disabled (no SES needed, Cognito default sender).**
1. Sign in to the dev web app (CloudFront URL of the dev stack) with the owner account. Open Settings, Notifications.
2. Turn off "Email reminders" and save. Confirm the page shows it saved.
3. Sign out. On the sign-in page choose "Forgot password" and enter the owner email.
4. Expected: the Cognito reset email (code or link) arrives in the inbox (check spam too) within a few minutes, with reminders still off. Complete the reset to confirm the code works.
5. Note: the Cognito default sender is capped (about 50 per day, flag `SYSTEM#EMAIL_CAP`). Do it outside a test run day.
6. Restore "Email reminders" if wanted. Record the result (date, arrived yes/no) in `docs/quality/004-reminders-calendar-email/`.

**M2. After SES is enabled on dev (OQ-1, owner cost gate, with `EMAIL_ALLOW_LIST` set per the S-2 guard):**
- M2a. Create a reminder due tomorrow with lead time 1 day and the owner's send time set 10 minutes ahead. Check one grouped email arrives, in French and in English, readable in a mail client, with no owner address, phone or notes in it, and links that open the item and the preferences page.
- M2b. In a real mail client (Gmail or Apple Mail) use its native "Unsubscribe" button on a reminder email. Check Settings shows email reminders off (RFC 8058 POST).
- M2c. Re-run the account suite test for the US-013 inactivity warning (E1) with a sender configured.
- M2d. Send a reminder to the SES mailbox simulator bounce address and check the "We cannot reach your email address" banner appears and reminder emails stop. Then change the email and check the banner disappears.
- M2e. Check app-sent security emails (password change, MFA change, export ready) arrive with reminders disabled.
- M2f. Check the Monday digest at the send time with overdue and next-7-days items, and no mail when nothing is due.
- M2g. Check SPF, DKIM and DMARC alignment on a received message (NFR-030).

**M3. Product decision R-18:** the unsubscribe page POSTs on load (one click, as spec FR-103 says). A scanner that executes JavaScript in a visible tab could still unsubscribe. Decide whether to keep it or add a confirm button (needs a spec change).

## 4. Follow-ups (not blockers)

CI-flaky tests seen on PR #42 (all passed on retry, none involve 004 specs):
1. `tests/e2e/auth.spec.ts:293` expired session (chromium and webkit).
2. `tests/e2e/shell.a11y.spec.ts:201` focus moves to the heading (chromium).
3. Intermittent webkit failures in the pwa and pets specs.

Owner: test-writer. Suggested approach: look at timing (wait for the route or focus instead of a fixed delay), then re-check under the 4-worker CI load.

Other follow-ups:
- Commit the 4 T043 test fixes and `dev-verification.md` (small PR), then the verify-and-mark of T043, T044, T045, T046.
- Add the cross-account real-resources harness as a permanent test (T043 next steps).
- Browser pass on the deployed web app with a QA user (sign-up is limited per IP per hour, so plan it in a quiet hour). Not done here.
- From the code review, orchestrator notes and security review, still marked as non-blocking: R-11 (first sweep seeds `lastSlot` with no back-fill), R-12 (omit List-Unsubscribe when the API base is empty), R-15 (the `notifications-failed` queue redrive permission), R-17 and S-5, S-8 (record of processing in slice 011), nits CR-12 to CR-14. Reviews' verdicts: code-review APPROVED, spec-compliance APPROVED (round 2), security APPROVED (round 3).
- CI must keep `npm run synth:all` green (security review S-11 gate).

## 5. Run log

- E2E command: `cd tests && npx playwright test -c e2e/playwright.config.ts e2e/calendar.spec.ts e2e/calendar-actions.spec.ts e2e/notifications.spec.ts e2e/unsubscribe.spec.ts --project=chromium`, 20 min bound, result **42 passed (1.8 min)**, exit 0. Spec split: calendar (US-031), calendar-actions (US-032), notifications (US-036), unsubscribe (US-037). The 3 `[R-10]` visual tests passed.
- `docs/quality/004-reminders-calendar-email/visual` restored with `git checkout`; the worktree has only the five uncommitted files listed above. No server or browser left running (port 4173 shows only TIME_WAIT sockets).
- No AWS call, no sign-up, no QA user created, nothing under `*-prod-*`.
