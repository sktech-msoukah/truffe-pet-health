# Runbook: notifications and the reminder sweep (feature 004)

Last updated: 2026-12-26 (section 9 added for feature 005, task T036). Requirements: FR-101, FR-102, FR-105, FR-107, NFR-006, NFR-029, NFR-030 (plan CD-2 A, CD-3 A). Executor: technical-writer (T041). Open question OQ-1 (SES sender) is an owner gate and is **not enabled** by 004.

This runbook covers:

1. Probe the sweep and read its lag (section 2).
2. Pause and resume the schedule (section 3).
3. Manual catch-up by invoking the sweep (section 4).
4. Stuck `sending` email markers (section 5).
5. Triage of the dead-letter queue `notifications-failed` (section 6).
6. The alarm `truffe-pet-health-<env>-notification-sweep` (section 7).
7. The dose chain of medication courses (feature 005): behaviour after an outage, the `DoseChainAdvanced` outcomes (section 9).
7. The SES enablement checklist for OQ-1 (section 8). This section is a checklist for the owner. Nothing in it is done by 004.

> **Rule for this runbook:** the sweep sends real email once SES is enabled. Read-only steps (probe, logs, `get-schedule`) are safe at any time. Steps that change state (pause, resume, manual run, marker edits) need the maintainer's own judgement. In prod, they need the owner's agreement.

## 1. Before you start

### 1.1 Placeholders and conventions

Replace the placeholders. Never paste a real email address or account ID into a ticket.

| Placeholder | Meaning |
|---|---|
| `<AWS_ACCOUNT_ID>` | 12-digit account ID |
| `<env>` | `dev` or `prod` |
| `<maintainer-profile>` | Your AWS CLI profile that assumes the maintainer operator role, with MFA (see [`iam/README.md`](../../iam/README.md)) |
| `<domain>` | The mail domain of the env (section 8) |
| `<owner-test-address>` | An address the owner controls, used in the dev allow-list |

All commands use `--region eu-west-1`. On **Git Bash (Windows)**, set `MSYS_NO_PATHCONV=1` before the commands. Without it, Git Bash rewrites arguments that start with `/`, such as SSM names (`/truffe-pet-health/...`) and log group names (`/aws/lambda/...`):

```bash
export MSYS_NO_PATHCONV=1
```

Write temporary output to `.tmp/` (git-ignored), for example `.tmp/sweep-probe.json`.

### 1.2 Resource names

`<env>` is `dev` or `prod`.

| Item | Name |
|---|---|
| Sweep Lambda | `truffe-pet-health-<env>-notification-sweep` |
| Sweep log group | `/aws/lambda/truffe-pet-health-<env>-notification-sweep` (30-day retention) |
| Schedule (EventBridge Scheduler) | `truffe-pet-health-<env>-notification-sweep` |
| Schedule group | `truffe-pet-health-<env>-jobs` |
| Schedule role | `truffe-pet-health-<env>-notification-sweep-schedule-role` |
| Alarm (CD-2) | `truffe-pet-health-<env>-notification-sweep` |
| Dead-letter queue | `truffe-pet-health-<env>-notifications-failed` (SQS, no consumer, 14 days retention) |
| SES event Lambda | `truffe-pet-health-<env>-ses-events` (bounce and complaint events) |
| Watermark item | main table, `PK = SYS#JOBS`, `SK = notification-sweep` |
| Sent marker | main table, `PK = USER#<sub>`, `SK = SENT#<slot>#email` |

### 1.3 What the operator may do

From `iam/maintainers/maintainer-operator-policy.json`:

| Action | Dev | Prod |
|---|---|---|
| `lambda:InvokeFunction` on the sweep (probe, run) | yes | yes |
| `scheduler:GetSchedule` and `UpdateSchedule` on the sweep schedule, `iam:PassRole` on its role | yes | yes |
| `cloudwatch:DisableAlarmActions` and `EnableAlarmActions` (any `truffe-pet-health-*` alarm) | yes | yes |
| `sqs:ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes` on `notifications-failed` (triage only; no move task, see section 6.5) | yes | yes |
| `dynamodb:PutItem`, `UpdateItem`, `DeleteItem` on the main table | yes (`dev-main`) | no (only `UpdateItem` on `CONFIG#app` keys) |
| `ssm:GetParameter` on `/truffe-pet-health/*` | yes | yes |
| `lambda:InvokeFunction` on `ses-events` | **no** | **no** |

The operator cannot invoke `ses-events` and cannot write marker items in prod. Anything that needs those is a developer or owner action (sections 5 and 6).

## 2. Probe the sweep and read the lag

The probe is read-only. It reads the watermark (`lastSlot`) with a consistent read. It takes no lease and changes nothing.

```bash
aws lambda invoke --profile <maintainer-profile> --region eu-west-1 \
  --function-name truffe-pet-health-<env>-notification-sweep \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"probe"}' \
  .tmp/sweep-probe.json

cat .tmp/sweep-probe.json
```

**Expected** (healthy):

```json
{"mode":"probe","lastSlot":"2026-12-24T10:15","lagSeconds":120}
```

Field meaning:

- `lastSlot`: the last 5-minute slot the sweep has fully processed (`YYYY-MM-DDTHH:mm`, no timezone suffix).
- `lagSeconds`: the time between the current slot and `lastSlot`, floored at 0.
- `lastSlot: null` with `lagSeconds: 0`: the sweep has never completed a slot (first deploy, or the watermark was never written). Check section 3 (is the schedule enabled?) and the logs (section 7.3).

| `lagSeconds` | Reading |
|---|---|
| 0 to 600 | Normal. The schedule runs every 5 minutes, so one or two slots of lag is expected. |
| 600 to 900 | Watch it. Run the probe again in 5 minutes. |
| above 900 | Backlog. The code fails the run with `NotificationBacklogError` when `lastSlot` is older than 15 minutes. Go to section 4 (manual catch-up) after you have checked section 7.3. |

A probe that fails with `FunctionError` in the response header is a code or configuration problem. Keep the `.tmp/sweep-probe.json` error text and escalate to the developer.

## 3. Pause and resume the schedule

Use this when you must stop the sweep, for example during an incident with a runaway send, or during a planned change. Pausing the schedule stops invocations. The alarm then sees missing invocations as breaching, so **disable the alarm actions while paused** and enable them again after resume (section 3.3).

### 3.1 Read the schedule (always do this first)

`UpdateSchedule` replaces the whole schedule. It does not patch one field. Read the current definition, then resubmit it with the one field you change.

```bash
aws scheduler get-schedule --profile <maintainer-profile> --region eu-west-1 \
  --group-name truffe-pet-health-<env>-jobs \
  --name truffe-pet-health-<env>-notification-sweep \
  > .tmp/sweep-schedule.json

cat .tmp/sweep-schedule.json
```

**Expected**: `"State": "ENABLED"` (or `"DISABLED"` if already paused), `ScheduleExpression` `rate(5 minutes)`, a `Target` with the sweep ARN, the schedule-role ARN and `Input` `{"mode":"run"}`, and `RetryPolicy.MaximumRetryAttempts` `0`.

Copy the `Target` object into `.tmp/sweep-target.json`, with the same `Arn`, `RoleArn`, `Input` and `RetryPolicy` as `get-schedule` returned. Copy `FlexibleTimeWindow` exactly as returned.

### 3.2 Pause, then resume

Pause (`--state DISABLED`):

```bash
aws scheduler update-schedule --profile <maintainer-profile> --region eu-west-1 \
  --group-name truffe-pet-health-<env>-jobs \
  --name truffe-pet-health-<env>-notification-sweep \
  --schedule-expression "rate(5 minutes)" \
  --flexible-time-window "$(jq -c .FlexibleTimeWindow .tmp/sweep-schedule.json)" \
  --target file://.tmp/sweep-target.json \
  --state DISABLED
```

Resume (`--state ENABLED`): the same command with `--state ENABLED`.

**Expected**: the command returns the schedule ARN. Then `get-schedule` shows `"State": "DISABLED"` (or `ENABLED` after resume). Check the state again before you move on. A typo in the target can change the schedule's role or input, so compare the `Target` block with `.tmp/sweep-schedule.json`.

> `jq` is needed for the `--flexible-time-window` line. If it is not installed, copy the value by hand from `.tmp/sweep-schedule.json`.

### 3.3 Silence the alarm while paused

```bash
aws cloudwatch disable-alarm-actions --profile <maintainer-profile> --region eu-west-1 \
  --alarm-names truffe-pet-health-<env>-notification-sweep

# After resume, and after the probe shows the lag is falling:
aws cloudwatch enable-alarm-actions --profile <maintainer-profile> --region eu-west-1 \
  --alarm-names truffe-pet-health-<env>-notification-sweep
```

**Expected**: no output. Check with `aws cloudwatch describe-alarms --alarm-names truffe-pet-health-<env>-notification-sweep --query 'MetricAlarms[0].ActionsEnabled'`. Do not leave the actions disabled after the resume. That would hide a real failure.

### 3.4 Pausing in prod

A prod pause stops every reminder and digest email until resume. Get the owner's agreement first, and write the start and end times in the incident note.

## 4. Manual catch-up (invoke `run`)

Use this when the probe shows a backlog and the schedule itself is running. A manual run does the same work as a scheduled one. It is safe to repeat because of the markers and the lease:

- The lease (`leaseUntil`, 270 s) makes a second run return `{"mode":"run","skipped":"lease_held"}` while the first one is running. A run never processes slots in parallel.
- A `sent`, `skipped` or `failed` marker stops a second send. A `sending` marker is never taken over (section 5).

```bash
aws lambda invoke --profile <maintainer-profile> --region eu-west-1 \
  --function-name truffe-pet-health-<env>-notification-sweep \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"run"}' \
  .tmp/sweep-run.json

cat .tmp/sweep-run.json
```

**Expected** (a run that made progress):

```json
{"mode":"run","lastSlot":"2026-12-24T10:20","slotsAdvanced":3,"groups":41,"stoppedByBudget":false}
```

How to read it:

- `stoppedByBudget: true`: the run used its 240 s budget and stopped before the end. The watermark stays on the unfinished slot. Run again, after the previous run has released the lease (wait 5 minutes if you see `lease_held`). Do not start a loop. Check the probe between runs.
- `skipped: "lease_held"`: another run is active (the schedule or a second manual run). Wait, then probe.
- The `FunctionError` header, or an error name in the payload, means the run finished with an error. The three names are in section 7.2. The watermark has still moved for every slot that completed.
- Many runs in a row that still report `stoppedByBudget` mean the backlog is larger than one run can clear. Escalate to the developer (rate limits `SES_SEND_RATE` and `SWEEP_GROUPS_PER_SECOND` are in the Lambda environment).

**Do not** invoke `{"mode":"test", ...}`. Test mode works only in dev (`ALLOW_CLOCK_OVERRIDE=true`) and never moves the watermark. In prod it is refused.

In prod, a manual run sends real email. Run it only when the probe shows a backlog. Never run it in a loop.

## 5. Stuck `sending` markers

### 5.1 What the error means

Each email has a marker item (`SENT#<slot>#email` under the user's partition) with a `state`. The sender follows this protocol:

1. It writes `sending` with `attribute_not_exists`, so a second writer cannot start the same email.
2. It calls SES.
3. It writes `sent`, `skipped` (no sender, not on the allow-list, and similar) or `failed` (**SES answered with an error**).

If SES does not answer (timeout, network error, crash after the call), the marker **stays `sending`**. The email may have been accepted by SES, so the code never resends it. This is a deliberate choice (NFR-006, no duplicate mail).

The sender then reacts as follows (data-model 10.2 B). **An unknown email never holds the slot and never blocks other users.**

- While the marker is younger than 15 minutes, the sender **moves the user's entries aside**: they keep their planned slot and are queued (`retrySlot`) in the first slot after the marker is 15 minutes old. The in-app notification that was already written is recorded in `outcomes`, so it is not written twice. The sweep moves on. The log shows `SesOutcomeUnknown` (and the metric of the same name).
- The age is measured from the marker's `updatedAt` (a retry `failed` to `sending` restarts the clock), not from its creation.
- In that later slot, if the marker has turned `sent` or `skipped`, the entries are finalised from it with no SES call. If it is still `sending` and older than 15 minutes (`STUCK_SENDING_MS`), the group is **stuck** and this is the end of the road: there is **no SES call**, each entry gets `email: skipped:SES_UNKNOWN` (status `sent` when its in-app notification was delivered, else `skipped` with reason `SES_UNKNOWN`), and the **marker stays `sending`** as evidence until its 30-day TTL. The run logs `StuckSending` with the slot and counts the metric `StuckSending`. The logs have no user identifier.
- The run then fails with `StuckSendingError` after it has advanced the watermark. The error feeds the CD-2 alarm (section 7). It fires once per stuck group, because the entries are final and the slot is not read again.

**So: a stuck marker is an email whose delivery is unknown. Nothing resends it automatically. Only a person decides what to do.** The entries of that email show `SES_UNKNOWN` in their `outcomes` (and in `reason` when no channel was delivered), which is the evidence for the incident note.

### 5.1.1 Failing groups, `SweepGroupParked` and `SENDER_ERROR`

A user group whose processing **throws** (a malformed entry, a bug, a dependency error) no longer stops the other users (data-model 10.2 A):

- The sweep moves that group's entries aside: `groupFailures` grows by 1 and the entries are re-queued about 10 minutes later (`GROUP_RETRY_DELAY_MS`). It logs `SweepGroupFailed` (with `errorName` only) and counts the metric **`SweepGroupParked`**. This alone does **not** fail the run and does not raise the alarm.
- After the **third** failure (`MAX_GROUP_FAILURES`), or when the planned slot is more than 24 hours old, the entries are finalised with the reason **`SENDER_ERROR`** (a channel already delivered, such as in-app, stays `sent`). The metric **`SenderErrorSkipped`** counts these entries, and the run ends with `SweepGroupError` (alarm) after it has advanced the watermark.
- **Circuit breaker.** When 3 groups fail in a row in the same run, the cause is probably a dependency (DynamoDB throttling, Cognito, SSM), not the users. The run then **stops without advancing the slot**, the third group is not parked (so the outage does not use up the tries of every user), and it ends with `SweepGroupError`. The slot is also held when moving a group aside itself fails. The next run starts again from the same slot.


### 5.2 Find the stuck markers

The logs give you the slot, the environment and the time. They do not give you the user. This is by design: no user data in logs.

```bash
START=$(( ($(date +%s) - 86400) * 1000 ))

aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-<env>-notification-sweep \
  --start-time "$START" \
  --filter-pattern '?StuckSending ?SesOutcomeUnknown' \
  --query 'events[].[timestamp,message]' --output text
```

**Expected**: one line per event, with the slot in the JSON. If there are none, there are no stuck markers in the last 24 hours. Note the slot, the environment and the time in the incident note.

Do not scan the main table to find a marker. A scan reads every user's data, and the operator has no scan permission in prod. Give the slot and the time to the developer, who finds the marker with the data-model key `USER#<sub>` / `SENT#<slot>#email`.

To see whether SES actually sent something in the window, use the SES sending metrics in CloudWatch (namespace `AWS/SES`, metric `Send`) for the same period. This is evidence only. It cannot tell you which user was affected.

### 5.3 What to do

1. Do **not** resend the email yourself, and do not change the marker to get a retry. The sweep will not resend a `sending` marker, and you must not do it by hand either.
2. Record the slot, the environment, the time and the SES send count for the window.
3. Escalate to the developer. The decision belongs to the owner, because it may mean a user got an email twice or never got one. The options are:
   - Leave the marker as it is (default). The email is treated as unknown and nothing else happens.
   - Set the marker to `skipped` with a reason, if the SES evidence shows that no email was sent. This must be done by a developer, and the reason must be recorded.
4. **Never set a marker to `failed`.** A `failed` marker re-queues the entries (`failed` to `sending` on a later attempt, up to 3 attempts within 24 hours). That sends the email again.
5. In dev, the operator may edit items with `PutItem`/`UpdateItem` (the dev policy). Check the reason with the developer first. In prod, the operator cannot edit a marker. Prod marker fixes are a developer action with the owner's agreement.

## 6. Triage the dead-letter queue `notifications-failed`

### 6.1 Where the messages come from

`notifications-failed` is an SQS queue with **no consumer**. It receives:

| Source | When |
|---|---|
| Lambda async destination of `ses-events` | An SES bounce or complaint event failed after 2 retries, or after its 6-hour maximum event age |
| EventBridge target dead-letter queue of the rule `ses-events` (env-scoped, `ses:configuration-set` tag) | The same events, when the target invocation failed and retries were used up |

The message body is the failed event (or the Lambda destination record). **A bounce or complaint event contains the recipient's email address.** Treat the body as personal data:

- Do not paste the body into a ticket, a chat or a log.
- Record the message ID, the source, the time and the error type. Nothing else.

Retention is 14 days. Triage within that time.

**Personal data at rest (S-8).** The queue holds SES event bodies, with recipient addresses and mail headers, for up to 14 days (SSE-SQS, TLS-only, readable only by maintainer operators). **Operators must not copy message bodies out of the queue**: no `receive-message` output saved to a file, no copy into a ticket, chat, spreadsheet or another queue. Read on screen, record the message ID, source, time and error type, then delete. This processing (purpose: bounce and complaint suppression, FR-105; retention 14 days) must be listed in the record of processing, which is a slice 011 deliverable (NFR-018); no privacy register exists in `docs/` yet.

### 6.2 Count and read

```bash
QUEUE_URL=$(aws sqs get-queue-url --profile <maintainer-profile> --region eu-west-1 \
  --queue-name truffe-pet-health-<env>-notifications-failed \
  --query QueueUrl --output text)

aws sqs get-queue-attributes --profile <maintainer-profile> --region eu-west-1 \
  --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages
```

**Expected**: a number. Zero means nothing to triage.

To read messages without losing them, use a visibility timeout. The message comes back after 5 minutes if you do not delete it:

```bash
aws sqs receive-message --profile <maintainer-profile> --region eu-west-1 \
  --queue-url "$QUEUE_URL" --max-number-of-messages 10 --visibility-timeout 300 \
  --message-attribute-names All
```

Write the message IDs and the error type (look for `errorType` or `errorMessage` in the body, without the address) into the incident note.

### 6.3 Find the cause

Read the `ses-events` logs for the same time window, with the same filter approach as section 5.2:

```bash
aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-<env>-ses-events \
  --start-time "$START" --filter-pattern '?ERROR ?error' \
  --query 'events[].[timestamp,message]' --output text
```

### 6.4 Decide

| Cause | Action |
|---|---|
| Throttling or timeout, now resolved | Record the ID and the error type, then delete the message. No replay (see 6.5). |
| Code bug, now fixed | Record the IDs, report them to the developer, then delete the messages after the fix is deployed. No replay (see 6.5). |
| Bad or unexpected event (for example, an address already suppressed) | Record the ID, then delete the message. No retry. |
| Unknown or malformed body | Keep the message. Note its ID and escalate. Do not delete a message you do not understand. |

Delete a message only after its outcome is recorded:

```bash
aws sqs delete-message --profile <maintainer-profile> --region eu-west-1 \
  --queue-url "$QUEUE_URL" --receipt-handle "<ReceiptHandle>"
```

### 6.5 No re-drive: triage is receive, read, delete

Triage of `notifications-failed` is **receive, read and delete** (sections 6.2 to 6.4). There is **no move**:

- An SQS message move task (`StartMessageMoveTask`) only works when the source queue is the dead-letter queue of another SQS queue's redrive policy. `notifications-failed` is a Lambda on-failure destination and an EventBridge target DLQ, so a move task cannot work on it. The operator policy grants the move-task actions only on `truffe-pet-health-*-dlq` queues (security review S-3, R-15).
- **Replaying an event into `ses-events` is not an operator action.** The operator cannot invoke `ses-events`, and that is intended (an invoke could forge a bounce). The decision (security review S-3, option (b)) is that a missed suppression is caught by the **next bounce or complaint** from the same address, and by SES's own handling of hard bounces and complaints. Revisit at SES enablement (section 8).

If a large batch of events failed and the owner wants them replayed anyway, that is a developer change, decided by the owner. It is not done from this runbook.

## 7. The alarm `truffe-pet-health-<env>-notification-sweep`

### 7.1 What it watches

The alarm is the CD-2 option A alarm (owner decision 2026-12-24). It watches the built-in Lambda `Errors` metric of the sweep (statistic `Sum`, period 5 minutes). It fires when the sweep reports an error, or does not run, in the last three 5-minute periods. Missing data counts as **breaching**, so a stopped or paused schedule also fires the alarm. The alarm action is the Foundation alarm topic (SNS). The owner receives it there.

The alarm fires on any error the sweep throws (section 7.2), and on a missing run.

### 7.2 The error names and what they mean

| Error name | Meaning | Action |
|---|---|---|
| `NotificationBacklogError` | `lastSlot` is older than 15 minutes. The sweep is behind. | Probe (section 2). Check the errors below first. Then manual catch-up (section 4). |
| `StuckSendingError` | A `sending` marker is older than 15 minutes and its entries were finalised `SES_UNKNOWN`. The email outcome is unknown. | Section 5. Nothing is resent. |
| `SweepGroupError` | One of: the circuit breaker opened (3 groups failed in a row, the slot was **not** advanced, the next run retries it), moving a failed group aside failed, or entries were finalised `SENDER_ERROR` (the slot **was** advanced). | Look for the events `SweepGroupFailed` (`errorName`) and `SweepGroupParkFailed` in the logs, and the metric `SenderErrorSkipped`. A single `SweepGroupParked` is not an error (section 5.1.1). If it repeats across runs, escalate to the developer. |
| Timeout (the Lambda 290 s limit) | Not expected. The run budget is 240 s and stops earlier by design. | Escalate. A repeated timeout means the code or the data volume changed. |

The code logs `SweepRun` with the counts after every run (`lastSlot`, `slotsAdvanced`, `groups`, `stoppedByBudget`, `stuck`, `parkedGroups`, `senderErrors`, `halted`).

Custom metrics of the sweep (namespace of the platform logger): `SweepGroupParked` (a failed group moved aside for another try), `SenderErrorSkipped` (entries finalised `SENDER_ERROR`), `StuckSending` (a group finalised `SES_UNKNOWN`), `SesOutcomeUnknown` (an SES call with an unknown outcome).

Entry reasons added by this behaviour: `SES_UNKNOWN` (the email outcome stayed unknown, never resent) and `SENDER_ERROR` (the group kept failing). Look at the entry's `outcomes` and `reason` when a user asks why a reminder email did not arrive.

### 7.3 Read the logs

```bash
START=$(( ($(date +%s) - 3600) * 1000 ))

aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-<env>-notification-sweep \
  --start-time "$START" \
  --filter-pattern '?SweepRun ?SweepGroupFailed ?SweepGroupParkFailed ?StuckSending ?SesOutcomeUnknown' \
  --query 'events[].[timestamp,message]' --output text
```

**Expected** during a healthy hour: one `SweepRun` line every 5 minutes, with `"stuck":0`, `"halted":false` and no `SweepGroupFailed`.

### 7.4 Alarm is firing and the sweep looks healthy

Check, in order: the schedule state (section 3.1), the probe, then the logs. If the schedule is `DISABLED` and nobody paused it on purpose, resume it (section 3.2). If it was paused for a planned change, the alarm is expected. Keep it muted with section 3.3 until the resume.

## 8. SES enablement checklist (OQ-1)

Enabling SES is an **owner gate outside the 004 slice**. No 004 task enables it. Cost: about USD 0.10 per 1,000 emails sent, plus CD-3 alarms of about USD 0.20 per env per month (plan, section 14). Do the steps in order. Each step has a check. Do not skip the allow-list in dev (step 5).

| # | Step | Where it is set | Check |
|---|---|---|---|
| 1 | Domain configured (ADR-0014). Dev uses a subdomain of the same domain. | `domain.name` and `domain.hostedZoneId` in `infra/config/shared.ts` | `cdk synth` for the env succeeds without credentials |
| 2 | Domain identity and **DKIM** (Easy DKIM 2048-bit). CDK writes the 3 DKIM CNAMEs in the hosted zone. | Messaging stack (CDK). Identity: `<domain>` in prod, `dev.<domain>` in dev. | `aws sesv2 get-email-identity --email-identity <domain>`: `VerifiedForSendingStatus` `true` and `DkimAttributes.Status` `SUCCESS` |
| 3 | **SPF** through the custom MAIL FROM `bounce.<domain>` (MX and SPF TXT written by CDK, `USE_DEFAULT_VALUE` on MX failure). | Messaging stack (CDK) | `aws sesv2 get-email-identity` shows `MailFromAttributes.MailFromDomainStatus` `SUCCESS`. `dig +short TXT bounce.<domain>` returns `"v=spf1 include:amazonses.com ~all"` |
| 4 | **DMARC** `_dmarc.<domain>` TXT: `v=DMARC1; p=quarantine; rua=mailto:<dmarc-report-address>; adkim=s; aspf=s`. Move to `p=reject` after 4 clean weeks (config value). | Messaging stack (CDK). The apex TXT is not managed by CDK (ADR-0014 §1). | `dig +short TXT _dmarc.<domain>` returns the record |
| 5 | **Dev allow-list.** An empty list means **everyone** (`identity/mail/mailer.ts`). Set it before any dev email can be sent. It is enforced at synth: a dev env with an SES identity and an empty list fails (`[NFR-014]`, ADR-0016); `-c emailAllowList=<a>,<b>` is a local-only override used by `npm run synth:domain`, never by `deploy.yml`. | `emailAllowList` in `infra/config/dev.ts` (currently `[]`). Passed to the Lambdas as `EMAIL_ALLOW_LIST`. | `EMAIL_ALLOW_LIST` is non-empty on the sweep and on the auth mailer. Only the owner's test addresses are in it. |
| 6 | **Production access** for SES in eu-west-1. Request once, after the domain identity is verified. The account is shared (ADR-0016), so dev benefits too. | AWS console or support case (manual). Not in CDK. | `aws sesv2 get-account --query ProductionAccessEnabled` returns `true`. `false` means sandbox: only verified addresses receive mail. |
| 7 | **SSM `messaging/from-email`** = `no-reply@<domain>` (prod) or `no-reply@dev.<domain>` (dev). CDK writes it from the config, and only when a sender exists. **Do not create it by hand.** | `/truffe-pet-health/<env>/messaging/from-email` | `aws ssm get-parameter --profile <maintainer-profile> --region eu-west-1 --name /truffe-pet-health/<env>/messaging/from-email --query Parameter.Value --output text` |
| 8 | **`API_BASE_URL`** (domain mode only). The workflows stack sets it to `https://api.<domain>` (dev: `https://api.dev.<domain>`). In fallback mode it is absent, because there is no custom domain. Enablement needs domain mode. | Lambda environment, from the config | `aws lambda get-function-configuration --profile <maintainer-profile> --region eu-west-1 --function-name truffe-pet-health-<env>-notification-sweep --query Environment.Variables.API_BASE_URL --output text` |
| 9 | Configuration set `truffe-pet-health-<env>-default` sends bounce and complaint events to EventBridge (004). Check the rule. | Messaging stack and the `ses-events` rule (CDK) | The rule `truffe-pet-health-<env>-ses-events` is enabled |
| 10 | **CD-3 SES reputation alarms** (owner decision A): bounce rate above 2 %, complaint rate above 0.1 % (NFR-030). Create them **at** the enablement, because SES publishes no reputation data before the first send. | **Not in code yet.** Create them in the observability stack with the Foundation alarm topic, on the `AWS/SES` metrics `Reputation.BounceRate` and `Reputation.ComplaintRate`. The alarm names are not decided. | `aws cloudwatch describe-alarms --alarm-name-prefix truffe-pet-health-<env>-ses` lists them. Owner to decide: the reputation metrics are account-wide (ADR-0016), so decide which env's alarms carry them. |
| 11 | **Smoke test on dev.** Run the probe (section 2), then a manual run (section 4), and check the logs (section 7.3). Use the SES mailbox simulator for a bounce test (`bounce@simulator.amazonaws.com`) and an address on the allow-list for a real delivery. | Dev only | Probe lag normal. The run shows `stuck: 0`. The `sent` count matches the allow-listed addresses. |

### 8.1 Stop and roll back

If the bounce or complaint rate rises, or the owner asks you to stop all sending:

1. Pause the sweep (section 3.2). This stops reminders and digests. The alarms stay silent while you do this (section 3.3).
2. Turn off account-level sending in SES with the owner's agreement: `aws sesv2 put-account-sending-attributes --profile <maintainer-profile> --region eu-west-1 --no-sending-enabled`. Turn it back on with `--sending-enabled`. This stops all SES sending for both envs (account is shared).
3. Addresses that bounced or complained are suppressed by SES and by the app (FR-105). Do not remove suppressions to "fix" a rate. Ask the owner first.

## 9. Dose chain (005)

Feature 005 (medication courses) sends its dose reminders through the same sweep. This section covers the dose chain only. Requirements: FR-071, FR-072, FR-073, NFR-023, NFR-034, CL-08, CL-09 and plan R-2 of `specs/005-health-records-dashboard/`. The source files are `services/api/src/reminders/doses.ts` (chain logic), `services/api/src/notifications/sender.ts` (the hook call) and `services/api/src/notifications/sweep-handler.ts` (where the hook is registered), and `services/api/src/records/courses.ts` (course writes and repair).

### 9.1 How the chain works

- A medication course owns one dose series in the reminder engine. **Only the current dose is stored**, as one pending occurrence with one entry (in-app, plus email when the course has `doseEmails` on). Later doses are not stored. The dashboard and calendar compute them from the schedule (**projected**).
- After the sweep processes the entry of dose k, the sender calls `advanceDoseChain`. It runs in one DynamoDB transaction: it moves `currentSeq` to the first dose whose send slot is after the current 5-minute slot, deletes the occurrence of dose k if it is still pending (the dose shows as "not recorded" again), and stores the occurrence and entry of the next dose.
- The hook runs after every processed dose entry except three cases: `NOT_PENDING`, `PET_NOT_ACTIVE` and `USER_NOT_ACTIVE`. It runs whether the in-app notification was sent, skipped, or (for email) re-queued, moved aside or deferred. Dose emails are not retried.
- When no dose is left after the course end, the series ends (`state = ended`).
- A failing hook is logged and does not fail the sweep batch (section 9.4).

### 9.2 After a sweep outage longer than 24 h

The sweep reads only entries of the last 24 hours (R-2), so a chain whose current entry is older than that is never picked up again. The effects are:

- **No dose notification is sent for the missed doses, and none is sent late.** When the chain re-seeds, it jumps to the first dose after now.
- **The doses still show.** The dashboard and calendar keep computing them from the schedule. Past doses with no mark are "not recorded", and today's dose is "due".
- **Nothing re-seeds the chain on its own.** `reseedDoseChain` is called only by course writes (`courses.ts`) and dose marks (`occurrences.ts`). The sweep does not call it.
- **The chain re-seeds on the next course write** (create, edit or stop of the course, while it is active), **or on the next dose mark**. Since the R-2 fix, a mark on a later dose (later today, or a past dose) also re-seeds the chain, not only a mark on the current dose. Re-seeding is best effort: if it fails, the user's action still succeeds and a log line is written (section 9.4).
- **Opening a course does not re-seed it.** Reading is not a write. The R-2 plan step "open each active course" does not match the code. The actual trigger is a course write or a dose mark.

### 9.3 The repair action (not yet exposed)

`repairCourse` exists in `services/api/src/records/courses.ts`, but **it has no API route yet**. No handler calls it, and `specs/005-health-records-dashboard/contracts/openapi.yaml` does not define it. This is a contract gap and a follow-up for the developer. Until the route exists, neither the UI nor an operator can call it.

What the function does, once it is wired:

- If the dose series is missing (a crash between the two steps of a course create, CL-08), it re-runs the series creation with the stored ids. The operation is idempotent. It logs `CourseRepaired`.
- If the series exists, it re-seeds the chain, the same way as a course write.
- It returns the course record.

CL-08 describes a "repair" action on a course whose doses are unavailable. That UI action has no backend route to call today.

**Operator action now:** there is none. Escalate a course with "doses unavailable" to the developer.

### 9.4 Reading the `DoseChainAdvanced` outcomes

`DoseChainAdvanced` lines come only from the sweep. `advanceDoseChain` is registered in `sweep-handler.ts`, so the lines are in the sweep log group, not in the API log group.

Log group: `/aws/lambda/truffe-pet-health-<env>-notification-sweep`.

| `outcome` | Level and where | Meaning | Operator action |
|---|---|---|---|
| `advanced` | info, `advanceDoseChain` | The chain moved on from dose `seq` to the next dose. The log line carries the processed dose, not the new one. | None. |
| `ended` | info, `advanceDoseChain` | The processed dose was the last one. The series ended. | None for a normal course end. If a user says doses stopped early, check the course end date with them. This is a data question, not an operator fix. |
| `superseded` | info, `advanceDoseChain` | The guard failed, so nothing changed. Either the series is no longer active (for example stopped), its owner differs, or `currentSeq` is no longer `seq`. A user mark or a course write during the sweep causes this, as the race in CL-09 describes. | None when rare. A burst of `superseded` for one series with no user activity is unexpected: escalate. |
| `error` | Written twice for one storage error. First an info line from `advanceDoseChain` (with `correlationId`), then an error line from `sender.ts` with `errorName`. | A storage error in the chain transaction. The batch continues. | Check the sweep logs in the same window (section 7.3) and the `errorName`. Escalate to the developer if it repeats for the same series or across runs. The operator cannot re-drive the step. The chain heals on the next course write or dose mark (section 9.2). |

All lines carry ids, sequence numbers and outcome codes. None carries dose text or dosage.

Read the last 24 hours with the JSON filter (the logger writes JSON):

```bash
export MSYS_NO_PATHCONV=1

START=$(( ($(date +%s) - 86400) * 1000 ))

aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-<env>-notification-sweep \
  --start-time "$START" \
  --filter-pattern '{ $.event = "DoseChainAdvanced" }' \
  --query 'events[].message' --output text
```

To count the outcomes, open CloudWatch Logs Insights on the same log group and run:

```text
fields @timestamp, outcome, seq
| filter event = "DoseChainAdvanced"
| stats count(*) as lines by outcome, bin(1h)
```

**Expected** in a healthy hour: `advanced` lines for the doses that were sent, and no `error` lines.

The related re-seed events are not `DoseChainAdvanced`. They come from the API:

| Event | Outcome | Where | Meaning |
|---|---|---|---|
| `DoseChainReseeded` | `reseeded` or `ended` | info, `doses.ts` | A stale chain was moved (or ended) by a course write or a dose mark. |
| `DoseChainReseeded` | `error` | warn, `occurrences.ts` | The re-seed on a dose mark failed. The mark still succeeded. |
| `DoseChainReseedFailed` | (none) | warn, `courses.ts` | The re-seed on a course write failed. The write still succeeded. |
| `CourseRepaired` | (none) | info, `courses.ts` | `repairCourse` re-created a missing dose series (no route yet, section 9.3). |

These four lines come from the API (course and dose-mark handlers), not from the sweep. Search the log group of the API function that serves the reminders routes. Its name follows the `truffe-pet-health-<env>-...` pattern (section 1.2). The exact name is not in this runbook yet.

### 9.5 Alarms and dashboard widgets

What exists in `infra/lib/stacks/observability-stack.ts`:

- **Alarm `truffe-pet-health-<env>-notification-sweep`** (section 7). It watches the sweep's Lambda `Errors` metric. It fires when the sweep errors, or does not run, in the last three 5-minute periods. A stopped sweep fires it. This is the signal for a sweep outage.
- **Dashboard `truffe-pet-health-<env>-platform`**, with these widgets: `notification-sweep duration (ms)`, `notification-sweep invocations and errors`, `ses-events errors`, `notifications-failed depth`, and an alarm status widget that lists the notification-sweep alarm.

What does **not** exist:

- **No alarm covers a stuck dose chain.** The sweep keeps running after a 24 h outage, so its `Errors` metric stays at 0 and the alarm stays quiet. A dose-chain `error` is caught in the sender and never fails the batch, so it does not fire the alarm either.
- **No metric filter and no dashboard widget for `DoseChainAdvanced` or `DoseChainReseeded`.** The stack has no `MetricFilter`.

After an outage longer than 24 hours:

1. Restore the sweep (section 3.2 for a pause, section 7.4 for a firing alarm).
2. Probe until `lagSeconds` is back in the normal range (section 2).
3. Read the `DoseChainAdvanced` lines for the window (section 9.4). Expect `error` lines only if the storage failed.
4. Tell the owner that dose reminders may be missing for courses that no one has touched. Those courses re-seed when their next course write or dose mark happens. There is no automatic check and no operator repair (section 9.3).

## 10. Common pitfalls

- **`UpdateSchedule` without the full target** resets the target to defaults. Always start from `get-schedule` (section 3.1).
- **`lastSlot: null` after a deploy** is normal until the first run completes. Do not invoke `run` only to fill it in. Check the schedule first.
- **Git Bash rewrites `/truffe-pet-health/...`** into a Windows path. Set `MSYS_NO_PATHCONV=1` (section 1.1).
- **The alarm stays silent while paused** if you leave its actions disabled. Enable them again after the resume (section 3.3).
- **Dev test mode consumes the slot for the entries it lists (CR-09).** The test mode (`ALLOW_CLOCK_OVERRIDE`, dev only) processes the user's **real** entries and finalises them `skipped: TEST_CAPTURE`, with a marker `SENT#<slot>#email` in state `skipped`. A later real run for that user and slot finalises only the entries that marker lists. The other entries of that slot are **not lost**: they are deferred to the next slot and sent there (data-model 10.3 rule 2). To test again, create a new reminder.
- **A `sending` marker is not a retry.** Leave it, escalate, and never set it to `failed` (section 5.3).
- **A move task on `notifications-failed`** fails: the queue is not an SQS redrive DLQ. Triage is receive, read, delete (section 6.5).
- **An empty dev allow-list allows everyone.** Set it before enabling dev sending (section 8, step 5).

## 11. Open items

- **OQ-1 (SES sender):** owner gate. Section 8 is the checklist. Until the owner enables SES, inbox delivery is environment-blocked, and the sweep writes markers with `skipped: NO_SENDER` on dev.
- **CD-3 (SES reputation alarms):** create at enablement. The alarm names and the env they live in are not decided (section 8, step 10).
- **Replay of failed `ses-events` records (section 6.5):** none by design (S-3 option (b)). Revisit at SES enablement (OQ-1).
- **Commands in this runbook** were written from the source and the policy files. They have not been run against AWS. Run the read-only commands (probe, `get-schedule`, `filter-log-events`) once in dev and update any detail that differs.

## Related

- [`docs/runbooks/pets.md`](pets.md): the pet purge state machine and the `pets-failed` queue.
- [`docs/runbooks/platform-foundation.md`](platform-foundation.md): account setup, first deploy and rollback.
- [`iam/README.md`](../../iam/README.md): the maintainer roles and how the operator policy is applied.
- [`docs/adr/0014-domain-dns-certificates-email.md`](../adr/0014-domain-dns-certificates-email.md): the domain, DNS, certificate and SES identity decisions.
- [`specs/004-reminders-calendar-email/plan.md`](../../specs/004-reminders-calendar-email/plan.md): decisions CD-1 to CD-4 and the cost table.
