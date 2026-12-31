# Runbook: travel readiness (feature 010)

Requirements: FR-046, FR-158 to FR-167, FR-171, FR-172, US-052, US-053, US-054, US-056, NFR-004, NFR-023, NFR-028. Executor: technical-writer (T042).

This runbook covers the people who operate trip readiness:

1. How readiness is computed (section 1).
2. The stream mapping and the shard check (section 2).
3. The publication fan-out chain (section 3).
4. Re-drive from the failure queue (section 4).
5. Disable the re-evaluator, CD-1 (section 5).
6. CD-2, CD-3 and CD-4: what each would add (section 6).
7. Trip-change emails once SES is on, OQ-1 (section 7).
8. Log events to watch (section 8).

Never type a real user's data (pet name, chip number, dates, email) into a ticket or a note. Use placeholders such as `<tripId>`, `<versionId>` and `<sub>`.

## 1. How readiness is computed

- The result of a trip comes from the rules engine of feature 009, run on the pet facts (identification, passport, vaccinations, antiparasitic treatments), the destination, and the entry date and time.
- The entry time is wall-clock time in the destination zone (`countryZones` of the rules version). It is converted to a UTC instant with Luxon. A time that does not exist (spring-forward gap) is refused with 400 `nonexistent_local_time`. An ambiguous time (fall-back) uses the earlier instant (CL-06).
- The time is required only when the 24-120 hour rule for dogs applies (RULE-ECH-1). Otherwise the engine uses 12:00 local time (OQ-11).
- The zone label is the localised zone city plus the zone, without nested brackets (for example "Dublin time, IST"). This is the amended wording of CL-06.
- A result is stored as `latest` on the trip item, with a history of `RES#` items (the last 4). A result is stored only when its hash changes.
- A result is recomputed on four triggers: create or update (no notification), a view (when the stored version or hash is stale), a change in pet data (the stream, section 2), and a new published rules version (the fan-out, section 3).
- A notification `trip_result_changed` is written only when the overall status changes for an upcoming trip, by the stream handler or the fan-out. A view or an owner edit never writes one.
- The calendar shows trips as a list strip above the calendar items (CL-22, amended). Each entry has its date span, a status icon with text, and a link to the checklist.

## 2. The stream mapping and the shard check

CD-1 is ON in dev and prod (owner approved, 2026-12-31). One Lambda event source mapping reads the main table stream and calls `trip-reevaluator`.

| Setting | Value |
|---|---|
| Start position | `LATEST` |
| Batch size / window | 50 / 5 seconds |
| Parallelization factor | 1 |
| Retries / max record age | 5 / 24 hours |
| Batch handling | `bisectBatchOnFunctionError`, `reportBatchItemFailures` |
| On failure | SQS `truffe-pet-health-<env>-trip-reevaluation-failed` |

Four event filters keep the invocations to what matters: identification, passport and pet changes; vaccination and antiparasitic records; service removals of those items (TTL removals are excluded); and rules catalogue publications. A pet change that touches no evaluated field is ignored by the handler.

The mapping runs one execution per open shard. The account limit is 10 concurrent executions, and 010 plans for at most 2. Check the shard count (read-only):

```bash
aws dynamodbstreams describe-stream --stream-arn <main table stream arn> --query 'StreamDescription.Shards[].ShardId'
```

Expected outcome: one or two shards on a table of this size. If the count grows, look for `Throttles` on `trip-reevaluator` in the console. If throttling appears, raise it with the owner (CD-3 alarms, section 6).

## 3. The publication fan-out chain

Publishing a rules version (feature 009) adds an item to the rules catalogue. The stream handler sees it and starts one fan-out for that version.

1. The handler writes a start marker `USER#FANOUT#<versionId>` with sort key `MARKER` and `expiresAt` 1 hour after creation. It is a conditional put (`attribute_not_exists(PK) OR expiresAt < now`), so a redelivered stream record within the hour finds the marker and starts nothing. DynamoDB TTL deletes lazily, so the condition checks `expiresAt` itself. A redelivery after the hour may start a second chain, which is harmless because stores are idempotent by result hash. The marker sits in a pseudo user partition because the worker has no write access to `RULES#*`. It cannot collide with a Cognito sub. If the invoke fails, the marker is removed so the retry can start the chain. If that delete fails, the log shows `FanoutMarkerCleanupFailed`: wait one hour, or delete the item `USER#FANOUT#<versionId>` / `MARKER` in the dev table, then re-invoke as in the deploy note below.
2. The chain waits (up to 3 reads, 5 seconds apart) until the catalogue shows the new version.
3. It queries GSI2 `TRIPMONTH#<yyyy-mm>`. The bucket is the month of the trip's last day, and a trip can end up to 36 months ahead. The chain reads **39 buckets**: the anchor month minus 1, to the anchor month plus 37, plus 1. The two extra buckets cover the UTC versus destination-zone edge (CR-05). The anchor month is fixed when the chain starts and carried in the event.
4. For each page of up to 100 trips it reads the trips, skips past ones, and re-evaluates each (trigger `rules_published`). Writes are idempotent: a duplicate chain finds the stored hash and writes nothing.
5. After 100 trips or 240 seconds the function invokes itself asynchronously with the cursor `{ versionId, anchorMonth, monthIndex, lastEvaluatedKey }`. The chain is sequential, so it uses one execution.
6. A trip that fails is logged and left for the next view or event.

Expected outcome: `TripFanoutProgress` log lines with `evaluated`, `changed` and `notified` counts, until a run ends with no continuation. Dev has no rules publication in the acceptance suites, so the fan-out is proven by tests.

## 4. Re-drive from the failure queue

The queue `truffe-pet-health-<env>-trip-reevaluation-failed` has no consumer and no alarm. It should be empty. A message holds either the metadata of a failed stream batch or a fan-out cursor.

1. Open the queue in the SQS console and read a message (do not delete it yet).
2. Find the cause in the `trip-reevaluator` log group (`TripReevaluationFailed`). Fix it first (a permission, a bug, a bad item).
3. For a failed stream batch: no replay is needed for correctness. The next view of the trip corrects the stored result. Do not edit the pet record just to trigger a replay. Accept the view-on-read behaviour.
4. For a fan-out cursor: invoke `trip-reevaluator` once with the cursor as the event (the same JSON shape as in section 3, step 5), using the console Test tab. The run continues the chain from that point.
5. Delete the message once the run is done. Messages expire after 14 days.

## 5. Disable the re-evaluator (CD-1 flag)

The flag is `travel.reevaluator.enabled` in the environment config (`true` in dev and prod).

1. Set it to `false` for the environment.
2. Run `npm run lint && npm run typecheck && npm test && (cd infra && npx cdk synth -c env=dev)`, then merge. The deploy removes the stream mapping. The function, its grants and the failure queue stay.
3. Effect: trips refresh on view only. Pet-data and rules-publication changes no longer cause `trip_result_changed` notifications. Record this as a deviation from FR-164 and the trip half of FR-204.

Cost of leaving it ON: about USD 0.01 to 0.07 per month in prod at month 12, under USD 0.001 in dev.

## 6. CD-2, CD-3 and CD-4

All three are OFF. Each needs the owner's approval first. Record the approval with its date in `docs/quality/010-travel-readiness/orchestrator-notes.md`.

| Decision | What it adds | Cost | How |
|---|---|---|---|
| CD-2 SQS fan-out | A `trip-reevaluation` queue and a consumer in place of the self-invoke chain | About USD 0.40 to 0.60 per month for the account (long polling) | The schema refuses `travel.fanout.mode = 'sqs'` in 010. Needs a new code path, an ADR-0003 amendment and an IAM update |
| CD-3 alarms | Alarms on `trip-reevaluator` `Errors` (15 minutes) and the failure queue depth, with an SNS email | About USD 0.20 per month per environment | Set `travel.alarms.enabled = true` (the schema refuses it until approved). Add the construct, the SNS email from the environment config, the IAM actions, and update the synth assertion of SC-010-006. Never write the address in code or here |
| CD-4 daily refresh | One schedule that re-evaluates upcoming trips for time-driven changes (a window passing, a validity starting) | Under USD 0.001 per month per environment | Set `travel.dailyRefresh.enabled = true`. Add the schedule and its role. The fan-out code is reused with `trigger: 'daily'`. Decide OQ-9 (notify or not) first |

Until CD-3 is approved, use the Logs Insights widget on the operator dashboard (`TripReevaluated`, `TripFanoutProgress`, `TripReevaluationFailed`, `TravelCheckFailed`) and check the failure queue by hand.

## 7. Trip-change emails once SES is on (OQ-1)

SES is OFF. A trip change already writes a notification entry `NE#TRIPCHG#<tripId>#<notificationId>` of kind `trip_change`, channel `email`, through the 004 email path. The path is disabled by configuration, so no email is sent.

When the owner enables SES and the sender domain (an owner gate outside 010):

1. Follow the 004 notification runbook (`docs/runbooks/notifications.md`) to enable the email channel.
2. Confirm that `trip_change` entries are picked up and that the owner's email preferences are respected.
3. Send one test to a mailbox the owner controls (an example.com address in docs and tickets only).

## 8. Log events

| Event | Meaning |
|---|---|
| `TripReevaluated` | A stream or fan-out evaluation stored a result (ids and counts only) |
| `TripFanoutProgress` | One fan-out run finished: `versionId`, `evaluated`, `changed`, `notified` |
| `TripReevaluationFailed` | One trip or batch failed (it goes to the failure queue for a batch) |
| `TravelCheckFailed` | A quick check or a view evaluation failed |

## Related

- `specs/010-travel-readiness/spec.md` (CL-06, CL-17, CL-18, CL-22, OQ-1, OQ-9)
- `specs/010-travel-readiness/plan.md` (CD-1 to CD-4, the cost table)
- `specs/010-travel-readiness/quickstart.md` (reviewer run book)
- `docs/runbooks/rules.md` (publishing a rules version)
- `docs/runbooks/notifications.md` (the email path)

## Deploy note: fan-out event shape (010 review CR2-06)

The fan-out event carries `anchorMonth` since review round 1. A fan-out chain still running from an older deployment, with an event that has no `anchorMonth`, fails strict parsing and goes to the failure queue. Deploy when no rules publication is in progress. If an older chain was cut off, publish the catalogue version again or re-invoke `trip-reevaluator` with a new event: `{kind:'fanout', versionId, anchorMonth, monthIndex:-1}`.
