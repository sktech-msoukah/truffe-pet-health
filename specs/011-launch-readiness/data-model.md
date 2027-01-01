# Data model delta: 011-launch-readiness (global data model v1.14)

**Version**: 1.0 (se-architect, 2027-01-01). Reviewed and merged into `docs/architecture/data-model.md` v1.14 by T003 (dynamodb-data-modeler), which fills §9.
**Base**: global data model v1.13 (010). No new table, index, stream setting, TTL setting or capacity change.

## 1. Summary of changes

| Entity | Change | Writer | Reader |
|---|---|---|---|
| `MetricAggregate` | first writer; key families `METRICS#<yyyy-mm>`, `METRICS#ALL`, `METRICS#META` (§2.1) | `metrics-aggregator` (stream); `api-identity`, `api-travel` (direct `ADD`) | `api-admin` (`GET /v1/admin/metrics`) |
| `UserCounters` (002) | additive attributes `mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth` (§2.2) | `metrics-aggregator` only | `metrics-aggregator` only |
| `Document` (006) | sparse GSI2 `DOCDELETE` while `status = deleting` (§2.3) | `api-documents` (set), delete path (clear by item delete), `account-jobs` (reconciler) | `account-jobs` |
| `Notification` (004) | `document_rejected`: TTL created + 30 days (was 13 months) for new items (§2.4) | `doc-processor` vault branch | unchanged |
| `SummaryJob` | **not written** (synchronous PDF, spec CL-01); registry entry kept as reserved | none | none |
| Rate-limit windows | new scope `summary-pdf-sub` | `api-reports` | `api-reports` |

## 2. Entities

### 2.1 `MetricAggregate` (global, no personal data)

| PK | SK | Attributes | TTL |
|---|---|---|---|
| `METRICS#<yyyy-mm>` (UTC month of the event) | `<metric>#<dimension>` (`_` when none) | `value` (number, `ADD`), `updatedAt` | none (≈ 100 items a month, ≈ 1,200 a year; a later slice may add TTL) |
| `METRICS#ALL` | `<stock>#<dimension>` | `value` (number, `ADD`, may go down), `updatedAt` | none |
| `METRICS#META` | `COLLECTION` | `collectedFrom` (ISO instant, set once with `attribute_not_exists`), `updatedAt` | none |

Rules:
- Metric names and dimensions come only from `packages/shared/src/metrics/catalogue.ts`; the aggregator refuses (skips and logs `MetricUnknown`) anything else. Dimensions are closed enums: species (`dog`, `cat`, `ferret`), outcome (`inapp`, `email`), reason (`bounce`, `complaint`), histogram bucket (`le15`, `le30`, `le45`, `le60`, `le90`, `le120`, `le180`, `le300`, `le600`, `gt600`), cohort month (`yyyy-mm`). **No id, email, name, pet name or free text is ever a key or an attribute.**
- `keys.metric(month, name, dim)`, `keys.metricStock(name, dim)`, `keys.metricsCollection()` in `packages/shared/src/model/keys.ts` (existing `pk.metrics(month)` reused).
- `DATA_REGISTRY.MetricAggregate` stays `{ location: 'global', exported: false, purge: 'none (no personal data)' }`.

Example:
```json
{ "PK": "METRICS#2027-02", "SK": "importsReady#_", "entityType": "MetricAggregate", "value": 41, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#2027-02", "SK": "importSeconds#le90", "entityType": "MetricAggregate", "value": 17, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#2027-02", "SK": "g1Activated#2027-02", "entityType": "MetricAggregate", "value": 12, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#ALL", "SK": "pets#dog", "entityType": "MetricAggregate", "value": 233, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#META", "SK": "COLLECTION", "entityType": "MetricAggregate", "collectedFrom": "2027-01-10T10:02:11Z", "updatedAt": "2027-01-10T10:02:11Z" }
```

Cohort counters (`g1Activated#<cohort>`, `g6Retained#<cohort>`, `g4Resolved7#<dueMonth>`, `g4Due#<dueMonth>`) are written in the partition of the **cohort or due month**, not of the event month, so the read of month M finds its goal numerators and denominators in `METRICS#<M>`.

### 2.2 `UserCounters` metric markers (user partition, `USER#<sub>` / `COUNTERS`)

| Attribute | Set when | Condition | Effect |
|---|---|---|---|
| `mVerifiedAt` | `UserProfile` INSERT seen | `attribute_not_exists(mVerifiedAt)` | copy of `PROFILE.createdAt` (post-confirmation = verification) for later G1/G6 checks without a PROFILE read |
| `mFirstPetAt` | first `Pet` INSERT of the owner | `attribute_not_exists(mFirstPetAt)` | success → `ADD pets.firstPetUsers`; if `event time − mVerifiedAt ≤ 7 days` → `ADD METRICS#<cohort>/g1Activated#<cohort>` |
| `mFirstTripAt` | first `TravelPlan` INSERT | `attribute_not_exists(mFirstTripAt)` | success → `ADD METRICS#ALL/usersWithTrip#_` |
| `mRetained30At` | `UserActivity` MODIFY with a new `lastSignInAt` whose day offset from `mVerifiedAt` is 23-37 | `attribute_not_exists(mRetained30At)` | success → `ADD METRICS#<cohort>/g6Retained#<cohort>` |
| `mImportMonth` | `Import` MODIFY to `confirmed` | `attribute_not_exists(mImportMonth) OR mImportMonth <> :m` | success → `ADD METRICS#<m>/g2Users#_` |

- `UpdateItem` on `COUNTERS` with `SET #et = if_not_exists(#et, :UserCounters), <marker> = :v` and the condition above; a `ConditionalCheckFailed` means "already counted" (not an error). The 002/003/010 writers of `COUNTERS` update other attributes with their own conditions: no interference (different attributes; their conditions do not reference `m*`). T003 confirms no writer uses a whole-item `PutItem` on `COUNTERS`.
- When `mVerifiedAt` is absent (users verified before `collectedFrom`), G1 and G6 markers are not evaluated for that user (they belong to cohorts before collection).
- Registry: `UserCounters` stays `exported: false`, purged with the user partition. The markers are internal operational metadata, listed in the record of processing (T036).
- The owner for `Pet`, `Import` and `TravelPlan` events comes from `ownerId` of the new image (pets: `META.ownerId`; imports: `META.ownerId`/`sub`, T003 confirms the attribute name; trips: `ownerId` checked against `PK`, same guard as CL-27c).

### 2.3 `Document` `DOCDELETE` (006, CL-29)

- When `api-documents` moves a document to `deleting`: `SET GSI2PK = :DOCDELETE, GSI2SK = <deleteRequestedAt>#<sub>#<docId>` in the same update (condition unchanged).
- The final delete of the item removes the key. The 006 retry path keeps it.
- `account-jobs` (daily 03:00 Paris, existing): `Query GSI2 GSI2PK = DOCDELETE AND GSI2SK < <now − 1 h>`, ≤ 100 items per run (`Limit` + one page), re-runs the 006 delete for each (S3 objects of `vault/<sub>/<docId>/`, links, item). Dev GSI2 cost: 1 WCU per document delete, reads ≤ 1 RCU per run.
- Keys: `gsi2.docDelete(deleteRequestedAt, sub, docId)` in `keys.ts`. The `lastKey` of a continuation is never stored (≤ 100 per run, no watermark needed).

### 2.4 `Notification` `document_rejected` TTL (CL-30)

`TTL_SECONDS.notificationDocumentRejected = 30 × 86,400`; the 006 writer uses it for `type = document_rejected`; other types keep 13 months. Existing items are unchanged.

## 3. Metric catalogue (sources)

Event month = UTC month of `ApproximateCreationDateTime` of the stream record (or of the request for direct counters).

| Metric key (`<name>#<dim>`) | Partition | Source | Condition (old → new image) |
|---|---|---|---|
| `signups#_` | event month | direct, `api-identity` sign-up success | Cognito `SignUp` returned |
| `verified#_`; stock `verifiedUsers#_` (+1) | event month; ALL | `UserProfile` INSERT | always; also sets `mVerifiedAt` |
| stock `verifiedUsers#_` (−1) | ALL | `UserProfile` REMOVE (no `userIdentity`) | account purge |
| `mau#_` | event month | `MonthlyActive` INSERT | always |
| `petsCreated#<species>`; stock `pets#<species>` (+1) | event month; ALL | `Pet` INSERT | species in enum |
| stock `pets#<species>` (−1) | ALL | `Pet` REMOVE (no `userIdentity`) | pet or account purge |
| `importsSubmitted#_` | event month | `Import` MODIFY | `status` becomes `queued` the first time (`submittedAt` absent in old, present in new) |
| `importsReady#_`, `importSeconds#<bucket>` | event month | `Import` MODIFY | `status` → `ready_for_review` (old ≠ new); seconds = `readyAt − submittedAt` |
| `importsFailed#_` | event month | `Import` MODIFY | `status` → `failed` (old ≠ new) |
| `importsConfirmed#_` | event month | `Import` MODIFY | `status` → `confirmed`; also `mImportMonth` marker (G2) |
| `fieldsFound#_`, `fieldsEdited#_` | event month | `ExtractionProposal` MODIFY | `confirmState` → `done`; found = fields with `status = found`; edited = keys of `edited` that are found fields |
| `remindersSent#<inapp\|email>` | event month | `NotificationEntry` MODIFY | `status` `pending` → `sent`, per delivered outcome in `outcomes` |
| `emailsSent#_` | event month | `NotificationEntry` MODIFY | as above, email outcome delivered (with SES off: stays 0) |
| `emailSuppressed#<bounce\|complaint>` | event month | `UserProfile` MODIFY | suppression reason attribute absent in old, present in new (004 `ses-events` attribute) |
| `exportRequests#_` | event month | `DataExport` INSERT | always |
| `deletionRequests#_` | event month | `DeletionEvidence` INSERT | always |
| `travelChecks#quick` | event month | direct, `api-travel` quick check success | 200 answer |
| `travelChecks#trip` | event month | `TravelPlan` INSERT, or MODIFY with `version` increased by a user edit (not `latest`-only updates by the re-evaluator: old and new differ in user fields) | T003 names the discriminating attributes |
| `g4Due#<dueMonth>` (+1 / −1) | due month | `ReminderOccurrence` INSERT (+1, state pending); MODIFY → `cancelled` from pending (−1); REMOVE of a pending occurrence with no `userIdentity` (−1) | due month from `dueLocal` |
| `g4Resolved7#<dueMonth>` | due month | `ReminderOccurrence` MODIFY pending → `done`/`skipped` | resolution local date − due date ≤ 7 days |
| `g7Unconfirmed#_` | event month | `HealthRecord` INSERT | `origin.type = ai-import` and no `origin.confirmedBy` (expected 0) |
| markers G1, G5, G6 | cohort month / ALL | `Pet` INSERT, `TravelPlan` INSERT, `UserActivity` MODIFY | §2.2 |

Live reads (not stored by 011): AI spend = `AISPEND#<month>/TOTAL.spentMicroUsd`; cap = `CONFIG#ai/CURRENT.spendCapMicroUsd` or the deploy default.

## 4. Stream filter (`metrics-aggregator`, 2 of 5 patterns)

```json
{ "Filters": [
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"MonthlyActive\",\"Pet\",\"Import\",\"ExtractionProposal\",\"NotificationEntry\",\"DataExport\",\"DeletionEvidence\",\"TravelPlan\",\"ReminderOccurrence\",\"UserActivity\",\"HealthRecord\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"REMOVE\"],\"userIdentity\":{\"principalId\":[{\"exists\":false}]},\"dynamodb\":{\"OldImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"Pet\",\"ReminderOccurrence\"]}}}}" }
] }
```

Code allow-lists (the filter cannot compare images): `HealthRecord` only on INSERT; `NotificationEntry` only pending → sent; `Pet` MODIFY ignored; `Import` only the listed status transitions; `TravelPlan` MODIFY only on user edits; `UserActivity` only when `lastSignInAt` changed and `mVerifiedAt` may be in window (read of `COUNTERS` only then). TTL removals are excluded by the `userIdentity` pattern. The handler also skips `userIdentity.type = Service` in code (010 rule).

Volume (month 12): `NotificationEntry` MODIFY ≈ 60-100 k, `ReminderOccurrence` ≈ 20-40 k, the rest ≈ 10-20 k records a month → with batch 100 and window 60 s, ≈ 2-5 k invocations a month. Reads: `COUNTERS` `GetItem` on sign-in records only (≈ 5 k a month).

## 5. Transactions and writes

- Aggregator: per batch, reduce records to `Map<(PK, SK), delta>`, then `UpdateItem ADD #v :d SET #u = :now, #et = if_not_exists(#et, :MetricAggregate)` per key, ≤ 10 in parallel. Markers (§2.2) are evaluated before their counters, one conditional `UpdateItem` each. No `TransactWriteItems` (independent counters; D6).
- Failure: a thrown error for a record → `batchItemFailures` with its sequence number; poison records reach the failure queue after 5 retries or 24 h.
- `collectedFrom`: first successful batch writes `METRICS#META/COLLECTION` with `attribute_not_exists(PK)` (ignore the conditional failure).
- Direct counters: one `UpdateItem ADD` (no condition), errors logged, never thrown.

## 6. Access patterns

| AP | Operation | Index | Volume · consistency · items |
|---|---|---|---|
| AP-43 (existing) | `Query PK=METRICS#<m>` (current and previous months) | base | L · EC · ≤ 200 |
| AP-89 | `Query PK=METRICS#ALL` | base | L · EC · ≤ 50 |
| AP-90 | `GetItem METRICS#META/COLLECTION` | base | L · EC · 1 |
| AP-91 | Aggregator `UpdateItem ADD METRICS#…` | base | M (≈ 20-50 k/month at month 12) |
| AP-92 | Aggregator marker `UpdateItem USER#<sub>/COUNTERS` (conditional) and `GetItem` on sign-in | base | M |
| AP-93 | `Query GSI2 GSI2PK=DOCDELETE, GSI2SK < :cut` (daily) | GSI2 | L · EC · ≤ 100 |
| AP-94 | Summary read: `GetItem PET#/META`, `IDENT`, `Query PET#/PASSPORT#`, `Query LSI2 REC#<category>#` per selected category (date range for antiparasitics and visits), `GetItem USER#/PROFILE` (zone), `Query USER# begins_with CONTACT#` (emergency + primary) | base, LSI2 | L · **SC** · ≤ 7 queries, ≤ 1,500 items |

AP-40 (`SummaryJob`) is not used by 011.

## 7. Dev capacity (fixed provisioned, free-tier shape)

Aggregator writes land on the base table (no index keys on `MetricAggregate`; `COUNTERS` has no index key): a busy dev minute (acceptance run) ≈ 30-50 `ADD`s in one batch, absorbed by burst capacity; SDK retries handle throttles. Summary reads ≤ 1,500 items at 4 KB ≈ ≤ 400 RCU per generation in the worst case (long history): dev pets are small (≈ 20-60 items, ≤ 20 RCU). DOCDELETE: 1 GSI2 WCU per delete.

## 8. Invariants

1. No `MetricAggregate` attribute or key holds an identifier or text of a user, pet, staff member or document.
2. A distinct-user goal counter changes at most once per user and cohort (conditional markers).
3. `api-reports` never reads an `IMPORT#` partition (IAM leading keys) and never writes outside `RATE#`.
4. The summary route stores nothing (no `SummaryJob`, no S3 object).
5. A `Document` with `GSI2PK = DOCDELETE` has `status = deleting`.

## 9. Review (T003 fills this section)

| # | Point | Verdict | Change |
|---|---|---|---|
| R-1 | `UserCounters` writers and whole-item puts | | |
| R-2 | Import owner attribute and `status` values (`queued`, `ready_for_review`, `failed`, `confirmed`) | | |
| R-3 | `TravelPlan` user-edit discriminator | | |
| R-4 | `NotificationEntry` `outcomes` shape for in-app/email | | |
| R-5 | SES suppression attribute name on `PROFILE` | | |
| R-6 | `ReminderOccurrence` resolution date attribute (`completedOn`, skip date) and due month | | |
| R-7 | Filter size (≤ 4,096 characters per pattern) and the 5-filter quota | | |
| R-8 | DOCDELETE GSI2 write cost in dev, and the 006 delete path re-entry | | |
