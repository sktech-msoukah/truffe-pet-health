# Runbook: operations metrics (FR-206, CD-1)

Requirements: FR-206, NFR-029, CL-13 to CL-18. Executor: technical-writer (011 T053). `<env>` is `dev` or `prod`. Region `eu-west-1`. Profile `<operator-profile>` (maintainer operator).

Metrics hold **no personal data**: names and dimensions are closed enums from `packages/shared/src/metrics/catalogue.ts`; no id, email, name or free text is ever a key or attribute.

## Contents

1. What is collected and how
2. Read the metrics
3. Definitions: goals G1 to G8
4. "Not collected" and other empty values
5. The failure queue and re-drive
6. Disable or re-enable collection (CD-1)
7. Alarms (CD-6 (h))

## 1. What is collected and how

- The Lambda `truffe-pet-health-<env>-metrics-aggregator` (256 MB, 60 s) is the second consumer of the main table stream (after `trip-reevaluator`). It reads 4 filtered patterns (batch 100, window 60 s, bisect on error, 5 retries, 24 h max record age).
- It writes counters with `ADD` into the main table `truffe-pet-health-<env>-main`, items `METRICS#<yyyy-mm>`, `METRICS#ALL` (stocks) and `METRICS#META/COLLECTION` (`collectedFrom`, written once by the first successful batch).
- Per-user idempotency markers (`mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth`) sit on the user's own items, so a replayed stream record never counts twice. Removals by TTL are excluded.
- Failed records go to the SQS queue `truffe-pet-health-<env>-metrics-aggregation-failed` (14 days, no consumer, no alarm unless CD-6 (h) is on).

## 2. Read the metrics

Staff page: **Admin > Metrics** (roles support, rules-editor, admin; MFA required). API: `GET /v1/admin/metrics?month=<yyyy-mm>` (current UTC month by default, back 12 months, `Cache-Control: no-store`).

Read the raw aggregate directly when the page is down (counts only, safe to read):

```bash
aws dynamodb get-item --table-name truffe-pet-health-<env>-main \
  --key '{"PK":{"S":"METRICS#META"},"SK":{"S":"COLLECTION"}}' --region eu-west-1 --profile <operator-profile>
aws dynamodb query --table-name truffe-pet-health-<env>-main \
  --key-condition-expression 'PK = :p' --expression-attribute-values '{":p":{"S":"METRICS#<yyyy-mm>"}}' \
  --region eu-west-1 --profile <operator-profile>
```

(The operator policy reads dev main-table items; in prod it does not. In prod use the staff page, or the read-only audit profile per `iam/README.md`.)

## 3. Definitions: goals G1 to G8

Status is `not_enough_data` when the denominator is below 10 or the window is not complete.

| Goal | Meaning | Numerator / denominator | Target |
|---|---|---|---|
| G1 | Activation: verified users of cohort month M with a first pet within 7 days | `g1Activated#M` / `verified#_` of M | at least 60 % |
| G2 | Import adoption: monthly active users who confirmed an AI import in M | `g2Users#_` / `mau#_` | at least 40 % |
| G3 | AI extraction accuracy: found fields the user did not edit | (`fieldsFound − fieldsEdited`) / `fieldsFound` | at least 85 % |
| G4 | Reminders resolved within 7 days of due, for due month M (shown once M ended plus 7 days; dose occurrences included) | `g4Resolved7#M` / `g4Due#M` | at least 70 % |
| G5 | Travel adoption: verified users who created a trip | `usersWithTrip#_` / `verifiedUsers#_` (plus a trend of travel checks, M against M-1) | at least 20 % |
| G6 | 30-day retention: cohort M users active on day 23 to 37 (shown after day 37 of the cohort's last day) | `g6Retained#M` / `verified#_` of M | at least 30 % |
| G7 | AI records saved without user confirmation (must stay zero; the structural part is 0 by design) | `g7Unconfirmed#_` | exactly 0 |
| G8 | Email deliverability | (`emailsSent − emailSuppressed#bounce`) / `emailsSent` | at least 98 % |

Other counters: signups, verified, mau, petsCreated (by species), imports (submitted, ready, failed, confirmed), `importSeconds` (histogram buckets `le15` to `gt600`, used for the import time percentiles), remindersSent (`inapp` or `email`), exportRequests, deletionRequests, travelChecks.

Ratios above 1 are clamped to 1 (a known dev-only residue for G4 when an occurrence was materialised before collection started).

## 4. "Not collected" and other empty values

A value shows `null` with a reason, never a fake 0:

| Reason | Meaning | What to do |
|---|---|---|
| `not_collected` | The month is before `collectedFrom`, or nothing has been collected yet | Nothing. Collection started at `collectedFrom`; earlier months are not back-filled. Prod starts before the first user, so prod has no gap |
| `collection_disabled` | `metrics.aggregator.enabled` is `false`, so no mapping exists | Section 6 to turn it on |
| `email_disabled` | Email is off (no sender in SSM `messaging/from-email`); G8 and email counters | Goes away after [`email-go-live.md`](./email-go-live.md) |
| `window_not_complete` | The goal's window (G4 plus 7 days, G6 day 37) is not over yet | Wait |
| `not_enough_data` | Denominator below 10 | Wait for volume |

The counters are not exact accounting. They are operational indicators: retries after a partial failure can, in rare cases, skip an event, and there is no back-fill after an outage longer than 24 hours (records older than 24 hours are dropped to the failure queue).

## 5. The failure queue and re-drive

Queue: `truffe-pet-health-<env>-metrics-aggregation-failed`. The operator policy allows receive, change visibility and delete, but **no move task and no purge**, so "re-drive" means replaying the source, not moving messages.

```bash
QUEUE_URL=$(aws sqs get-queue-url --queue-name truffe-pet-health-<env>-metrics-aggregation-failed \
  --region eu-west-1 --profile <operator-profile> --query QueueUrl --output text)
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages \
  --region eu-west-1 --profile <operator-profile>
```

Failure messages describe stream batches (shard and sequence information), not user data, but treat the body like any operator queue: read on screen, note the message id and error type, do not paste bodies elsewhere.

1. Read one message with a visibility timeout and find the cause in the logs:

   ```bash
   aws sqs receive-message --queue-url "$QUEUE_URL" --max-number-of-messages 1 --visibility-timeout 300 \
     --region eu-west-1 --profile <operator-profile>
   aws logs tail /aws/lambda/truffe-pet-health-<env>-metrics-aggregator --since 24h \
     --region eu-west-1 --profile <operator-profile> --filter-pattern '?MetricUnknown ?ERROR'
   ```

2. Decide:
   - Cause fixed in code (for example an unknown metric): deploy the fix; the lost counts are **not replayed** (DynamoDB stream records expire after 24 hours). Accept the gap, and note it in the incident record.
   - Cause transient (throttling): nothing to replay; the next batches continue.
3. Delete the messages once noted:

   ```bash
   aws sqs delete-message --queue-url "$QUEUE_URL" --receipt-handle "<RECEIPT_HANDLE>" \
     --region eu-west-1 --profile <operator-profile>
   ```

`MetricUnknown` in the logs means a metric outside the catalogue was skipped; it is not a failure of the queue.

## 6. Disable or re-enable collection (CD-1)

Collection is ON by default in both envs: `metrics: { aggregator: { enabled: true, ... } }` in `infra/config/<env>.ts` (owner decision CD-1, 2027-01-01). The function, its grants and the queue stay either way; only the stream mapping is removed when it is off.

**Disable** (stops the consumer cost, about USD 0.5 a month at month 12 in prod):

1. Set `enabled: false` under `metrics.aggregator` in `infra/config/<env>.ts` in a pull request, merge. Dev deploys from `main`; **prod deploys only by the owner's `workflow_dispatch`** (ADR-0015).
2. Check:

   ```bash
   aws lambda list-event-source-mappings --function-name truffe-pet-health-<env>-metrics-aggregator \
     --region eu-west-1 --profile <operator-profile> --query 'EventSourceMappings[].[State,UUID]'
   ```

   **Expected**: an empty list.

The metrics page then shows `collection_disabled`. Existing counters are kept. Events during the off period are not collected and are not back-filled on re-enable; `collectedFrom` stays at the first collection, so months with a gap show partial numbers. Note the gap for the period.

**Emergency stop** without a deploy (an operator can do it in dev; in prod it is owner-only and a config change is preferred, because the next deploy would re-create the mapping):

```bash
aws lambda update-event-source-mapping --uuid <UUID> --no-enabled --region eu-west-1 --profile <admin-profile>
```

**Re-enable**: set `enabled: true` and deploy, or `--enabled` on the same UUID. It resumes from the stream position within 24 hours, or from the trim horizon otherwise.

## 7. Alarms (CD-6 (h))

Built behind `alarms.metricsAggregator.enabled` (currently `false` in both envs): `truffe-pet-health-<env>-metrics-aggregator-errors` and `truffe-pet-health-<env>-metrics-aggregator-iterator-age`, about USD 0.20 a month. Until then, read the free Logs Insights widgets on the dashboard and check the failure queue depth weekly. Enabling is the owner's config pull request (OA-8).
