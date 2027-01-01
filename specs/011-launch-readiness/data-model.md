# Data model delta: 011-launch-readiness (global data model v1.14)

**Version**: 1.1 (T003, dynamodb-data-modeler, 2027-01-01; v1.0 se-architect, same day). Reviewed and merged into `docs/architecture/data-model.md` v1.14. Review in §9; every amendment is marked **(T003)** with its finding id (F-01 to F-14).
**Base**: global data model v1.13 (010). No new table, index, stream setting, TTL setting or capacity change.

## 1. Summary of changes

| Entity | Change | Writer | Reader |
|---|---|---|---|
| `MetricAggregate` | first writer; key families `METRICS#<yyyy-mm>`, `METRICS#ALL`, `METRICS#META` (§2.1) | `metrics-aggregator` (stream); `api-identity`, `api-travel` (direct `ADD`) | `api-admin` (`GET /v1/admin/metrics`) |
| `UserCounters` (002) | additive attributes `mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth` (§2.2) | `metrics-aggregator` only | `metrics-aggregator` only |
| `Document` (006) | sparse GSI2 `DOCDELETE` while `status = deleting` (§2.3) | `api-documents` user delete **and (T003, F-10) the pet purge unit** (set), final delete (clear by item delete), `account-jobs` (reconciler) | `account-jobs` |
| `Notification` (004) | `document_rejected`: TTL created + 30 days (was 13 months) for new items (§2.4) | `doc-processor` vault branch **and (T003, F-11) the 007 originals branch** (`doc-processor/import-originals.ts`) | unchanged |
| `SummaryJob` | **not written** (synchronous PDF, spec CL-01); registry entry kept as reserved | none | none |
| `MonthlyActive` | (T003, F-01) **never written** by any slice (no writer exists in the code base); MAU is derived from `UserActivity` (§3); entity kept as reserved | none | none |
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
- (T003, F-12) **Stocks** in `METRICS#ALL` (exact keys): `verifiedUsers#_`, `pets#<species>`, `firstPetUsers#_` (users with ≥ 1 pet since collection; informational, no goal uses it), `usersWithTrip#_` (G5 numerator). `firstPetUsers` is a **stock name** with dimension `_`, not the metric `pets` with a dimension `firstPetUsers`.

Example:
```json
{ "PK": "METRICS#2027-02", "SK": "importsReady#_", "entityType": "MetricAggregate", "value": 41, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#2027-02", "SK": "importSeconds#le90", "entityType": "MetricAggregate", "value": 17, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#2027-02", "SK": "g1Activated#2027-02", "entityType": "MetricAggregate", "value": 12, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#ALL", "SK": "pets#dog", "entityType": "MetricAggregate", "value": 233, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#ALL", "SK": "firstPetUsers#_", "entityType": "MetricAggregate", "value": 180, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#META", "SK": "COLLECTION", "entityType": "MetricAggregate", "collectedFrom": "2027-01-10T10:02:11Z", "updatedAt": "2027-01-10T10:02:11Z" }
```

Cohort counters (`g1Activated#<cohort>`, `g6Retained#<cohort>`, `g4Resolved7#<dueMonth>`, `g4Due#<dueMonth>`) are written in the partition of the **cohort or due month**, not of the event month, so the read of month M finds its goal numerators and denominators in `METRICS#<M>`. The G1/G6 denominator is `verified#_` of the cohort month (the verification month is the cohort month).

### 2.2 `UserCounters` metric markers (user partition, `USER#<sub>` / `COUNTERS`)

| Attribute | Set when | Condition | Effect |
|---|---|---|---|
| `mVerifiedAt` | `UserProfile` INSERT seen | `attribute_not_exists(mVerifiedAt)`; (T003, F-03) in a `TransactWriteItems` with a `ConditionCheck` `attribute_exists(PK)` on `USER#<sub>/PROFILE` | copy of `PROFILE.createdAt` (post-confirmation = verification) for later G1/G6 checks without a PROFILE read |
| `mFirstPetAt` | first `Pet` INSERT of the owner | (T003, F-03) `attribute_exists(mVerifiedAt) AND attribute_not_exists(mFirstPetAt)` | success → `ADD METRICS#ALL/firstPetUsers#_`; if `event time − mVerifiedAt ≤ 7 days` → `ADD METRICS#<cohort>/g1Activated#<cohort>` |
| `mFirstTripAt` | first `TravelPlan` INSERT | (T003, F-03) `attribute_exists(mVerifiedAt) AND attribute_not_exists(mFirstTripAt)` | success → `ADD METRICS#ALL/usersWithTrip#_` |
| `mRetained30At` | `UserActivity` INSERT or MODIFY with a new `lastSignInAt` whose day offset from `mVerifiedAt` is 23-37 | (T003, F-03) `attribute_exists(mVerifiedAt) AND attribute_not_exists(mRetained30At)` | success → `ADD METRICS#<cohort>/g6Retained#<cohort>` |
| `mImportMonth` | `Import` MODIFY to `confirmed` | (T003, F-03) `attribute_exists(mVerifiedAt) AND (attribute_not_exists(mImportMonth) OR mImportMonth <> :m)` | success → `ADD METRICS#<m>/g2Users#_` |

- `UpdateItem` on `COUNTERS` with `SET #et = if_not_exists(#et, :UserCounters), <marker> = :v` and the condition above; a `ConditionalCheckFailed` means "already counted" or "user verified before collection" (not an error). (T003, R-1) Confirmed: every 002/003/004/006/007/010 writer of `COUNTERS` is an `UpdateItem` (`ADD`/`SET` on its own attributes, conditions only on those attributes); no writer uses a whole-item `PutItem`, none references `m*`.
- (T003, F-03) Why `attribute_exists(mVerifiedAt)` on the later markers: (a) it implements "users verified before `collectedFrom` are not evaluated" in the condition itself (no read), and keeps G5 consistent (`usersWithTrip` and `verifiedUsers` both count from collection); (b) the marker can never **recreate** a `COUNTERS` item in a purged user partition (a late or retried stream record after the account purge fails the condition). `mVerifiedAt` uses the `PROFILE` `ConditionCheck` for the same reason (2 WCU once per user, D6 exception: not a counter). Cancellation reasons: `ConditionCheck` failed → user gone, skip; `Update` failed → already set, skip.
- (T003, F-03) A `TransactionConflict` with a 002/003/006/010 transaction that touches `COUNTERS` at the same instant is possible (markers are written seconds after the user's action, at most ≈ 5 times per user plus once per month with an import). The aggregator retries its own write (SDK retry, then `batchItemFailures`); the user transaction's existing conflict handling applies. Accepted.
- Registry: `UserCounters` stays `exported: false`, purged with the user partition. The markers are internal operational metadata, listed in the record of processing (T052).
- (T003, R-2) The owner of `Pet` and `Import` events is `ownerId` of the new image (pets: `META.ownerId`; imports: `META.ownerId`; there is no `sub` attribute on `META`); trips: `ownerId` checked against `PK` (same guard as CL-27c).

### 2.3 `Document` `DOCDELETE` (006, CL-29)

- When `api-documents` moves a document to `deleting`: `SET GSI2PK = :DOCDELETE, GSI2SK = <deleteRequestedAt>#<sub>#<docId>` in the same update (condition unchanged). (T003, F-10) `deleteRequestedAt` is **not a new attribute**: it is the instant of the transition (the `:now` already written to `updatedAt` by that update). (T003, F-10) The **pet purge unit** (`documents/pet-purge-unit.ts`, transition (a) `available -> deleting` at step `objects`) sets the same keys in its update: every transition to `deleting` sets them (invariant 5).
- The final delete of the item removes the key. The 006 retry path and the `deleteStep` updates keep it.
- `account-jobs` (daily 03:00 Paris, existing): `Query GSI2 GSI2PK = DOCDELETE AND GSI2SK < <now − 1 h ISO>`, ≤ 100 items per run (`Limit` + one page). (T003, F-10) GSI2 is `KEYS_ONLY`: each hit gives the base `PK`/`SK`; the job reads the item (`GetItem`, SC), skips it unless `status = deleting`, and resumes the 006 delete from its `deleteStep` (the same `resumeDeletion` path as a user retry: links, S3 objects of `vault/<sub>/<docId>/`, item + `COUNTERS`). Concurrent resumes (user retry, pet purge, reconciler) are safe: every step is conditional on `#status = :deleting` and the final delete on the item's existence.
- Keys: `gsi2.docDelete(deleteRequestedAt, sub, docId)` in `keys.ts`. The `lastKey` of a continuation is never stored (≤ 100 per run, no watermark needed).
- (T003, R-8) Dev cost: **2** GSI2 WCU per document delete (key set, then item delete), ≤ 1 RCU per reconciler query plus ≤ 1 RCU per hit.

### 2.4 `Notification` `document_rejected` TTL (CL-30)

`TTL_SECONDS.notificationDocumentRejected = 30 × 86,400`; every writer of `type = document_rejected` uses it (T003, F-11: `doc-processor/vault.ts` **and** `doc-processor/import-originals.ts`, the 007 kept-originals branch); other types keep 13 months. Existing items are unchanged.

## 3. Metric catalogue (sources)

Event month = UTC month of `ApproximateCreationDateTime` of the stream record (or of the request for direct counters).

| Metric key (`<name>#<dim>`) | Partition | Source | Condition (old → new image) |
|---|---|---|---|
| `signups#_` | event month | direct, `api-identity` sign-up success | Cognito `SignUp` returned |
| `verified#_`; stock `verifiedUsers#_` (+1) | event month; ALL | `UserProfile` INSERT | always; also sets `mVerifiedAt` |
| stock `verifiedUsers#_` (−1) | ALL | `UserProfile` REMOVE (no `userIdentity`) | account purge; (T003, F-13) only when `OldImage.createdAt ≥ collectedFrom` |
| `mau#_` | event month | (T003, F-01) `UserActivity` INSERT, or MODIFY where the UTC month of `lastSignInAt` differs between the images | once per user and month (`lastSignInAt` only moves forward); MAU = users who signed in (Cognito post-authentication) during the month |
| `petsCreated#<species>`; stock `pets#<species>` (+1) | event month; ALL | `Pet` INSERT | species in enum |
| stock `pets#<species>` (−1) | ALL | `Pet` REMOVE (no `userIdentity`) | pet or account purge; (T003, F-13) only when `OldImage.createdAt ≥ collectedFrom` |
| `importsSubmitted#_` | event month | `Import` MODIFY | (T003, F-04) `submittedAt` absent in old, present in new (status `queued`, or `failed: upload_missing` when every file is missing) |
| `importsReady#_`, `importSeconds#<bucket>` | event month | `Import` MODIFY | (T003, F-04) `readyAt` absent in old, present in new (first transition to `ready_for_review` **or** `partially_completed`; a retry keeps `readyAt`, so an import counts once); seconds = `readyAt − submittedAt`, recorded only when `triggeredAt − submittedAt ≤ 600 s` (a retry re-sets `triggeredAt` to the retry instant: the wait before a retry is not processing time) |
| `importsFailed#_` | event month | `Import` MODIFY | `status` → `failed` (old ≠ new); every failed run counts (a failed-then-retried import counts in both) |
| `importsConfirmed#_` | event month | `Import` MODIFY | `status` → `confirmed` (old `confirming`); also `mImportMonth` marker (G2) |
| `fieldsFound#_`, `fieldsEdited#_` | event month | `ExtractionProposal` MODIFY | `confirmState` → `done`; (T003, F-05) only when `decision = accepted` and `skippedReason` absent (duplicate-skipped and contacts-limit units created nothing); found = fields with `status = found`; edited = keys of `edited` that are found fields |
| `remindersSent#<inapp\|email>` | event month | `NotificationEntry` MODIFY | `status` `pending` → `sent`; (T003, F-06) only `kind = reminder` (not `digest`, not `trip_change`); one per channel whose `outcomes.<channel>` is exactly `sent` (`outcomes` is a map `{ inapp?, email? }` of `sent` or `skipped:<REASON>`) |
| `emailsSent#_` | event month | (T003, F-06) `SentMarker` MODIFY | `state` → `sent` (old ≠ `sent`): one per email accepted by SES (a grouped email covers several entries); with SES off: stays 0 |
| `emailSuppressed#<bounce\|complaint>` | event month | `UserProfile` MODIFY | (T003, F-07) `emailSuppressedAt` present in new and different from old; dimension = new `emailSuppressedReason` (`bounce` = permanent bounce, `complaint`) |
| `exportRequests#_` | event month | `DataExport` INSERT | always |
| `deletionRequests#_` | event month | `DeletionEvidence` INSERT | always |
| `travelChecks#quick` | event month | direct, `api-travel` quick check success | 200 answer |
| `travelChecks#trip` | event month | `TravelPlan` INSERT, or MODIFY by a user edit | (T003, F-08) MODIFY counts when `version` grew **and** at least one user field differs between the images (`name`, `petIds`, `origin`, `destination`, `directFromOrigin`, `entryDate`, `entryTime`, `entryZone`, `returnDate`, `defaultReminder`), **except** when the only user-field change is `petIds` becoming a strict subset (pet purge unit). Re-evaluator writes change only `latest`, `updatedAt`, `version`: never counted |
| `g4Due#<dueMonth>` (+1 / −1) | due month | `ReminderOccurrence` | (T003, F-09) +1: INSERT with `state` in `pending`, `done`, `skipped` (closed occurrences are often inserted directly: only the current occurrence is stored, later ones are materialised on demand); −1: MODIFY `pending` → `cancelled`, REMOVE of a `pending` occurrence with no `userIdentity`; move: MODIFY `pending` → `pending` whose `dueDate` month changed (−1 old month, +1 new month). Due month = month of `dueDate` |
| `g4Resolved7#<dueMonth>` | due month | `ReminderOccurrence` | (T003, F-09) INSERT with `state` `done`/`skipped`, or MODIFY `pending` → `done`/`skipped`, when `resolvedOn − dueDate ≤ 7 days`; `resolvedOn = completedOn` (owner's local date: `done`, and dose skips) `??` UTC date of `closedAt` (plain skip; ±1 day at the boundary accepted) |
| `g7Unconfirmed#_` | event month | `HealthRecord` INSERT | `origin.type = ai-import` and no `origin.confirmedBy` (expected 0) |
| markers G1, G5, G6 | cohort month / ALL | `Pet` INSERT, `TravelPlan` INSERT, `UserActivity` INSERT/MODIFY | §2.2 |

Live reads (not stored by 011): AI spend = `AISPEND#<month>/TOTAL.spentMicroUsd`; cap = `CONFIG#ai/CURRENT.spendCapMicroUsd` or the deploy default.

(T003, F-09) G4 counts every occurrence, **dose occurrences included** (the occurrence item does not carry the series kind; excluding doses would need a `kind` copy on `ReminderOccurrence`, a 005 writer change: open point 13 of the global model).

(T003, F-13) `collectedFrom` is read once per invocation (`GetItem METRICS#META/COLLECTION`, EC, cached for the container's life once set). Prod starts before the first user (CL-18), so the pre-collection guards only matter in dev. Known dev-only residue: a pending occurrence materialised before collection and resolved after adds to `g4Resolved7` without its `g4Due`; readers clamp a ratio at 1.

### 3.1 Goal definitions and targets (T003, F-12; catalogue `GOALS` in `packages/shared/src/metrics/catalogue.ts`)

| Goal | Kind | Numerator | Denominator | Target |
|---|---|---|---|---|
| G1 | ratio (cohort M) | `METRICS#<M>/g1Activated#<M>` | `METRICS#<M>/verified#_` | `gte 0.6` |
| G2 | ratio (month M) | `METRICS#<M>/g2Users#_` | `METRICS#<M>/mau#_` | `gte 0.4` |
| G3 | ratio (month M) | `fieldsFound#_ − fieldsEdited#_` | `fieldsFound#_` | `gte 0.85` |
| G4 | ratio (due month M, shown once M's last day + 7 days has passed) | `g4Resolved7#<M>` | `g4Due#<M>` | `gte 0.7` |
| G5 | ratio (stock) + trend | `METRICS#ALL/usersWithTrip#_`; trend `travelChecks#quick + travelChecks#trip` of M vs M − 1 | `METRICS#ALL/verifiedUsers#_` | `gte 0.2` |
| G6 | ratio (cohort M, shown once day 37 of the last verified day of M has passed) | `METRICS#<M>/g6Retained#<M>` | `METRICS#<M>/verified#_` | `gte 0.3` |
| G7 | count (month M) | `g7Unconfirmed#_`; structural part 0 | none | `eq 0` |
| G8 | ratio (month M) | `emailsSent#_ − emailSuppressed#bounce` | `emailsSent#_` | `gte 0.98` |

Status: `not_enough_data` when the denominator < 10 or the window is incomplete; G8 `email_disabled` while `email.enabled = false`.

## 4. Stream filter (`metrics-aggregator`)

(T003, F-02) **4 patterns** (was 2; quota 5 per event source mapping, the 010 `trip-reevaluator` mapping has its own 4). Splitting by event name keeps the frequent `Pet` MODIFY records (weight and photo writes), `HealthRecord` MODIFY, `DataExport` MODIFY and pending `NotificationEntry` re-plans out of the function. Pattern lengths: 124, 186, 115, 162 characters (limit 4,096 each).

```json
{ "Filters": [
  { "Pattern": "{\"eventName\":[\"INSERT\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"Pet\",\"DataExport\",\"DeletionEvidence\",\"HealthRecord\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"UserActivity\",\"Import\",\"ExtractionProposal\",\"TravelPlan\",\"ReminderOccurrence\",\"SentMarker\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"NotificationEntry\"]},\"status\":{\"S\":[\"sent\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"REMOVE\"],\"userIdentity\":{\"principalId\":[{\"exists\":false}]},\"dynamodb\":{\"OldImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"Pet\",\"ReminderOccurrence\"]}}}}" }
] }
```

`MonthlyActive` is not in the filter (no writer; F-01). Code allow-lists (the filter cannot compare images): `NotificationEntry` only `pending` → `sent` and `kind = reminder`; `Import` only the listed transitions; `ExtractionProposal` only `confirmState` → `done`; `TravelPlan` MODIFY only on user edits (F-08); `UserActivity` only when `lastSignInAt` changed (the handler cannot see `mVerifiedAt` in the record, so it reads `COUNTERS` on every changed `lastSignInAt`, ≈ 5 k a month, projection `mVerifiedAt, mRetained30At`, and skips the marker when the offset is outside 23-37 days or `mRetained30At` is set); `SentMarker` only `state` → `sent`; `UserProfile` MODIFY only for F-07. TTL removals are excluded by the `userIdentity` pattern. The handler also skips `userIdentity.type = Service` in code (010 rule).

Volume (month 12): `NotificationEntry` → `sent` ≈ 30-60 k, `ReminderOccurrence` ≈ 20-40 k, the rest ≈ 10-20 k records a month → with batch 100 and window 60 s, ≈ 2-5 k invocations a month. Reads: `COUNTERS` `GetItem` on sign-in records only (≈ 5 k a month), `METRICS#META` once per container.

## 5. Transactions and writes

- Aggregator: per batch, reduce records to `Map<(PK, SK), delta>`, then `UpdateItem ADD #v :d SET #u = :now, #et = if_not_exists(#et, :MetricAggregate)` per key, ≤ 10 in parallel. Markers (§2.2) are evaluated before their counters, one conditional `UpdateItem` each (`mVerifiedAt`: 2-item transaction, F-03). No `TransactWriteItems` for counters (independent counters; D6).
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
| AP-92 | Aggregator marker `UpdateItem USER#<sub>/COUNTERS` (conditional; `mVerifiedAt` with a `PROFILE` `ConditionCheck`) and `GetItem COUNTERS` on a changed `lastSignInAt` | base | M |
| AP-93 | `Query GSI2 GSI2PK=DOCDELETE, GSI2SK < :cut` (daily), then `GetItem DOC#` (SC) per hit | GSI2, base | L · EC (index) / SC (item) · ≤ 100 |
| AP-94 | Summary read: `GetItem PET#/META`, `IDENT`, `Query PET#/PASSPORT#`, `Query LSI2 REC#<category>#` per selected category (date range for antiparasitics and visits), `GetItem USER#/PROFILE` (zone), `Query USER# begins_with CONTACT#` (emergency + primary) | base, LSI2 | L · **SC** · ≤ 7 queries, ≤ 1,500 items |

AP-40 (`SummaryJob`) is not used by 011.

## 7. Dev capacity (fixed provisioned, free-tier shape)

Aggregator writes land on the base table (no index keys on `MetricAggregate`; `COUNTERS` has no index key): a busy dev minute (acceptance run) ≈ 30-50 `ADD`s in one batch, absorbed by burst capacity; SDK retries handle throttles. Summary reads ≤ 1,500 items at 4 KB ≈ ≤ 400 RCU per generation in the worst case (long history): dev pets are small (≈ 20-60 items, ≤ 20 RCU). DOCDELETE: 2 GSI2 WCU per delete (F-10).

## 8. Invariants

1. No `MetricAggregate` attribute or key holds an identifier or text of a user, pet, staff member or document.
2. A distinct-user goal counter changes at most once per user and cohort (conditional markers).
3. `api-reports` never reads an `IMPORT#` partition (IAM leading keys) and never writes outside `RATE#`.
4. The summary route stores nothing (no `SummaryJob`, no S3 object).
5. A `Document` with `GSI2PK = DOCDELETE` has `status = deleting`; (T003) every transition to `deleting` (user delete, pet purge unit) sets it.
6. (T003) The aggregator never creates a `COUNTERS` item for a user without `PROFILE` (F-03).

## 9. Review (T003)

| # | Point | Verdict | Change |
|---|---|---|---|
| R-1 | `UserCounters` writers and whole-item puts | OK. 24 call sites read: all `UpdateItem` (`contacts/repository.ts`, `documents/repository.ts`, `imports/confirm/pets.ts`, `notifications/{centre,write}.ts`, `pets/{pets,status,deletion,pet-purge-worker}.ts`, `travel/{write,purge-unit}.ts`); none `PutItem`, none conditions on `m*`. Issues found on the markers themselves: a late record could recreate `COUNTERS` after an account purge; pre-collection users were excluded only in code | **F-03**: later markers conditioned on `attribute_exists(mVerifiedAt)`; `mVerifiedAt` with a `PROFILE` `ConditionCheck`; transaction-conflict note (§2.2) |
| R-2 | Import owner attribute and `status` values | Owner = `META.ownerId` (no `sub`). Statuses (`imports/limits.ts`): `draft`, `queued`, `processing`, `ready_for_review`, `partially_completed`, `failed`, `confirming`, `confirmed`, `discarded`. Submit may go straight to `failed` (all files missing); finalise sets `readyAt` for `ready_for_review` and `partially_completed`; retry keeps `submittedAt`/`readyAt`, removes and re-sets `triggeredAt`. `ExtractionProposal` `confirmState = done` is also set on skipped units (`skippedReason`) | **F-04** (submitted by `submittedAt`, ready by first `readyAt`, histogram guard), **F-05** (accepted, not skipped proposals only) |
| R-3 | `TravelPlan` user-edit discriminator | `updateTripTx` rewrites the user fields + `version`; the re-evaluator store writes only `latest`, `updatedAt`, `version`; the `trips` purge unit writes `petIds` (shrinks), `latest.*`, `defaultReminder` removal, `version`. `requestHash` is create-only, not usable | **F-08**: attribute list and the purge exclusion (§3) |
| R-4 | `NotificationEntry` `outcomes` shape | Map `{ inapp?: 'sent' \| 'skipped:<R>', email?: 'sent' \| 'skipped:<R>' }`; `status = sent` when any channel is `sent`. Entry kinds `reminder`, `digest`, `trip_change`. One grouped email covers many entries, while bounces are per address: counting `emailsSent` per entry would inflate the G8 denominator | **F-06**: `remindersSent` only `kind = reminder`; `emailsSent` from `SentMarker` `state` → `sent`; `SentMarker` added to the filter |
| R-5 | SES suppression attribute name on `PROFILE` | `ses-events.ts` sets `emailDeliveryStatus = suppressed`, `emailSuppressedAt`, `emailSuppressedReason` (`bounce` for `Permanent` only, `complaint`) unconditionally; support clear resets only `emailDeliveryStatus`; email change removes both. "Reason absent in old" would miss a re-suppression after a support clear | **F-07**: count on `emailSuppressedAt` changed |
| R-6 | `ReminderOccurrence` resolution date and due month | Due date attribute is `dueDate` (no `dueLocal` attribute; only `LSI1SK` uses it). Done: `completedOn` (owner local date) + `closedAt`; plain skip: `closedAt` only; dose done/skip: `completedOn` + `completedAt` + `closedAt`. **Only the current occurrence is stored**: a done/skip on a projected occurrence and past dose marks are INSERTs already closed; a pending occurrence's `dueDate` can move (override, dose reschedule). No occurrence carries the series kind | **F-09**: INSERT of closed occurrences counts, due-month moves, `resolvedOn` rule, doses included (open point 13) |
| R-7 | Filter size and quota | v1.0 pattern 1 = 262 characters, pattern 2 = 162 (limit 4,096); 2 of 5 used. But pattern 1 admitted every `Pet`/`HealthRecord`/`DataExport` MODIFY and every pending `NotificationEntry` re-plan (≈ 60-100 k a month), all dropped in code; `MonthlyActive` has no writer | **F-02**: 4 patterns (124/186/115/162 characters, 4 of 5); **F-01**: MAU from `UserActivity` |
| R-8 | DOCDELETE GSI2 write cost, 006 delete path re-entry | Cost is 2 GSI2 WCU per delete (set + item delete), not 1. The delete path resumes from `deleteStep` with `#status = :deleting` conditions: safe to re-enter from the reconciler. The pet purge unit also moves documents to `deleting` (not covered in v1.0). GSI2 is `KEYS_ONLY` (item read needed). No `deleteRequestedAt` attribute exists. Second writer of `document_rejected` found (`import-originals.ts`) | **F-10** (both writers set the key, transition instant, reconciler `GetItem` + `resumeDeletion`), **F-11** (both `document_rejected` writers) |
| — | T004 questions (orchestrator) | `pets.firstPetUsers` was ambiguous; goal targets were only in the contract example | **F-12**: stock key `firstPetUsers#_`; §3.1 goal table with targets G1 0.6, G2 0.4, G3 0.85, G4 0.7, G5 0.2, G6 0.3, G7 eq 0, G8 0.98 |
| — | Stocks in dev | `ADD −1` on REMOVE of items created before `collectedFrom` drives dev stocks negative | **F-13**: decrement only when `OldImage.createdAt ≥ collectedFrom` |
| — | Stream consumers | 2 of 2 (`trip-reevaluator`, `metrics-aggregator`): ADR-0003 maximum reached; a third consumer needs an ADR (fan-out through one dispatcher) | **F-14**: recorded in global §14 |

Changes other tasks must pick up: T004 (no key change; catalogue: stock `firstPetUsers#_`, §3.1 goals, `mau` source note), T015 (F-01 to F-09, F-13: rules, markers, filters), T018 (F-10 pet purge unit + reconciler via `GetItem`/`resumeDeletion`; F-11 `import-originals.ts`), T030 (F-02: 4 filter patterns; spec CL-11 and ADR-0003 text say "2 filter patterns"), T006 (F-03: `metrics-aggregator` needs `dynamodb:ConditionCheckItem` on `USER#*` for the `PROFILE` check), T052 (markers).
