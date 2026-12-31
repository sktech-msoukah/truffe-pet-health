# Data model: 010-travel-readiness

> Version 1.0 · 2026-12-31 · Author: se-architect (owner of this file for 010); to be reviewed by dynamodb-data-modeler in T002 (amendments marked **(T002)**, review in §9). The global data model **v1.13** is written from §1.
> Baseline: `docs/architecture/data-model.md` v1.12 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY, stream `NEW_AND_OLD_IMAGES`; travel keys of §4.1 and §4.2, examples of §5.1 and §5.2, AP-33 to AP-35 and the `trip-reevaluator` filters of §14 designed in v1.0 but never written). Spec: [spec.md](./spec.md) CL-01 to CL-31. Plan: [plan.md](./plan.md) D1 to D15.

## 1. Delta to the global data model (input for v1.13)

| Area | Change |
|---|---|
| §4.1 `TravelPlan` | **First writer 010** (`api-travel`; `trip-reevaluator` updates `latest`, `pet-purge-worker` removes pets). Attributes final (§2.1). Keys unchanged: `TRIP#<tripId>`, `LSI1SK = TRIP#<lastDay>#<tripId>`, `GSI2 TRIPMONTH#<yyyy-mm of lastDay>` / `<entryAtUtc>#<sub>#<tripId>`. The v1.0 example's `entryLocal` is split into `entryDate` + `entryTime` (nullable, OQ-11); `saved` is dropped (a stored plan is always saved; the quick check stores nothing) |
| §4.1 `CheckResult` | **First writer 010**. Attributes final (§2.2): `rules` summary, per pet `items[]` with the checklist shape (CL-05), `resultHash`, `trigger`. Last 10 per plan, older deleted in the same transaction. Status values use the engine's snake case (`action_needed`), not the v1.0 example's `action-needed` |
| §4.2 `PetTripLink` | **First writer 010** (§2.3). Adds `lastDay` (redundant with the key, for readers) |
| §4.1 `UserCounters` | new attribute `tripCount` (≤ 100, CL-02) |
| §4.2 `ReminderSeries` | `kind` gains `trip` and `trip_deadline` (open string); `sourceTripId` written for the first time (§2.4) |
| §4.1 `NotificationEntry` | new kind `trip_change`, channel `email` only, key `NE#TRIPCHG#<tripId>#<hash8>` (§2.5) **(T002: check the 004 key parser, `keys.notificationEntry` and the sweep's SK parsing accept the new prefix)** |
| §4.1 `Notification` | new type `trip_result_changed` (§2.5); reminder notifications of `kind: trip` series carry `params.readiness` |
| §5.2 `HealthRecord` | antiparasitic `timeZone` (optional IANA, written for `type: echinococcus` from 010; §2.6) |
| §6 | AP-33, AP-34, AP-35 refined; new AP-73 to AP-88 (§4) |
| §9 | travel transactions (§3): create ≤ 13 items, update ≤ 24, delete ≤ 23, evaluation store ≤ 6, purge-unit step ≤ 4 |
| §11 | registry entries already exist (`TravelPlan`, `CheckResult` exported; `PetTripLink` not exported); `pet-purge` `trips` unit becomes real (§7) |
| §12 | `CheckResult` ≤ ≈ 40 KB (10 pets), guard 100 KB (§6); `TravelPlan` ≤ ≈ 3 KB |
| §14 | `trip-reevaluator` built with the 3 v1.0 patterns **plus** pattern 4 `RulesCatalog` MODIFY (§5); the `Pet` MODIFY code filter list fixed |
| §17 | open point 4 closed: `TRIP_HORIZON_MONTHS = 24` enforced by validation (entry ≤ today + 24 months) |

No table, index, stream setting, TTL attribute or capacity change. No seed.

## 2. Entities

### 2.1 TravelPlan (`PK = USER#<sub>`, `SK = TRIP#<tripId>`)

```json
{ "PK": "USER#5f0c...5f60", "SK": "TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L2", "entityType": "TravelPlan",
  "LSI1SK": "TRIP#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2",
  "GSI2PK": "TRIPMONTH#2027-01", "GSI2SK": "2026-12-20T09:00:00Z#5f0c...5f60#01JDZ2B3C4D5E6F7G8H9J0K1L2",
  "ownerId": "5f0c...5f60", "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2",
  "name": "Espagne décembre 2026", "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"],
  "origin": "FR", "destination": "ES", "directFromOrigin": true,
  "entryDate": "2026-12-20", "entryTime": "10:00", "entryZone": "Europe/Madrid", "entryAtUtc": "2026-12-20T09:00:00Z",
  "returnDate": "2027-01-05", "lastDay": "2027-01-05",
  "latest": { "evaluatedAt": "2026-11-28T08:00:00.000Z", "overall": "pass", "reason": null,
              "rulesPack": "eu-internal", "rulesVersion": "2026.1", "selection": "effective", "stale": false,
              "resultHash": "b1f0…(64 hex)", "petOverall": { "01JDX5K8Q2N3V4W5X6Y7Z8A9BC": "pass" } },
  "defaultReminder": { "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "seriesId": "01JE…", "entryDate": "2026-12-20" },
  "createdAt": "2026-11-25T18:00:00.000Z", "updatedAt": "2026-11-28T08:00:00.000Z", "version": 3 }
```

| Attribute | Rule |
|---|---|
| `tripId` | `idFromKey(sub, 'trip', <Idempotency-Key>)` (`Id26`, not a ULID: validate with `^[0-9A-HJKMNP-TV-Z]{26}$`); new ID scope `trip` in `keys.ts` |
| `name` | 1-80 code points, plain text (control characters removed, no `<` `>`), never logged |
| `petIds` | 1-10 unique, the owner's pets; order = the user's order (the first active one anchors the default reminder, CL-20) |
| `origin`, `destination` | `COUNTRY_CODES` ∪ {`GB-NIR`} (origin: `COUNTRY_CODES`) |
| `entryDate`, `entryTime`, `entryZone`, `entryAtUtc` | `entryZone` = `countryZones[destination]` of the version used at the last write (for not-covered destinations: the shared `COUNTRY_ZONES` default zone of the country, `packages/shared/src/reference`); `entryAtUtc` = `entryDate`T(`entryTime` ?? `12:00`) in `entryZone`, ISO `…Z` (CL-06) |
| `returnDate`, `lastDay` | `lastDay = returnDate ?? entryDate`; LSI1 and GSI2 are derived from it and **rewritten with it** |
| `latest` | summary of the newest stored `CheckResult` (§2.2), read by the dashboard, the calendar, the sender and every re-evaluation (hash comparison). `reason` = `rules_unavailable` or null; `petOverall` per pet (dashboard and trip list icons) |
| `defaultReminder` | the default 004 series of CL-20 (absent when no lead was in the future, or after the user deleted it: the trip never recreates a deleted one, the field becomes `{ …, deleted: true }` when the trip view sees the series gone) |
| `version` | optimistic lock (`If-Match`); +1 on every write (owner edit, re-evaluation, purge unit) |

Not stored: pet names (read from `META` at view time), check items (in `CheckResult`), deadline proposals (derived from the latest result at view time, CL-21).

### 2.2 CheckResult (`PK = USER#<sub>`, `SK = TRIP#<tripId>#RES#<evaluatedAt>`)

```json
{ "PK": "USER#5f0c...5f60", "SK": "TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L2#RES#2026-11-28T08:00:00.000Z", "entityType": "CheckResult",
  "ownerId": "5f0c...5f60", "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2",
  "evaluatedAt": "2026-11-28T08:00:00.000Z", "trigger": "pet_change", "engineVersion": "1.1.0",
  "rules": { "packId": "eu-internal", "version": "2026.1", "selection": "effective", "effectiveFrom": "2026-04-22",
             "lastVerifiedOn": "2026-11-10", "stale": false, "staleRules": [] },
  "overall": "action_needed", "reason": null,
  "entry": { "at": "2026-12-20T10:00:00Z", "localDate": "2026-12-20", "zone": "Europe/Dublin" },
  "tripItems": [ { "item": "count", "ruleCode": "RULE-NB-1", "status": "pass", "reasonKey": "pass", "params": { "count": 1, "maxAnimals": 5 } } ],
  "pets": [ { "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "overall": "action_needed", "items": [
      { "item": "echinococcus", "ruleCode": "RULE-ECH-1", "status": "action_needed", "reasonKey": "missing",
        "params": { "entryAt": "2026-12-20T10:00:00Z", "windowStart": "2026-12-15T10:00:00Z", "windowEnd": "2026-12-19T10:00:00Z", "minHours": 24, "maxHours": 120 },
        "deadlines": [ { "kind": "window_start", "at": "2026-12-15T10:00:00Z" }, { "kind": "window_end", "at": "2026-12-19T10:00:00Z" } ],
        "actions": [], "lastVerifiedOn": "2026-11-10", "stale": false } ] } ],
  "nationalNoteIds": [],
  "resultHash": "c7d2…(64 hex)" }
```

| Attribute | Rule |
|---|---|
| SK | `evaluatedAt` with milliseconds (`toISOString()`); two results in the same millisecond for the same trip are prevented by the `version` condition on the trip (only one writer wins) |
| `trigger` | `create`, `update`, `view`, `pet_change`, `rules_published` (`daily` reserved for CD-4) |
| `rules` | 009 `rulesUsed` summary (CL-10); legal-basis texts are **not** stored (they are content of the immutable version, re-read in the caller's language at view time) |
| `pets[].items[]` | the engine checklist items (CL-05) plus `lastVerifiedOn` and `stale` per item; no pet name, no pet value beyond what the item params carry (dates of validity, window instants, hours) |
| `resultHash` | SHA-256 hex of the canonical JSON (sorted keys) of `rules` (including `lastVerifiedOn`: a re-verification changes DISC-4, so it is a new result, but the overall is unchanged, so it never notifies), `overall`, `reason`, `entry`, `tripItems`, `pets`, `nationalNoteIds`, `engineVersion` |
| retention | last 10 per trip (product entity); deleted with the trip, the account partition, or by the 11th result's transaction |

Ad hoc quick-check results are never stored (FR-165).

### 2.3 PetTripLink (`PK = PET#<petId>`, `SK = TRIPREF#<lastDay>#<tripId>`)

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2", "entityType": "PetTripLink",
  "ownerId": "5f0c...5f60", "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2", "entryAtUtc": "2026-12-20T09:00:00Z", "lastDay": "2027-01-05",
  "createdAt": "2026-11-25T18:00:00.000Z" }
```

One per pet of the trip. Written, moved (delete + put when `lastDay` changes) and deleted in the trip's transactions. Not exported (internal index); purged with the pet partition and by the `trips` purge unit.

### 2.4 ReminderSeries (004) for trips

| Field | Default trip reminder (CL-20) | Deadline reminder (CL-21) |
|---|---|---|
| `seriesId` | `idFromKey(sub, 'reminder', 'trip#<tripId>#default#<entryDate>')` | `idFromKey(sub, 'reminder', 'trip#<tripId>#<proposalId>')` |
| `PK` | `PET#<anchorPetId>` | `PET#<petId of the item>` |
| `kind` | `trip` | `trip_deadline` |
| `category` | `travel` | `travel` |
| `sourceTripId` | `tripId` | `tripId` |
| `anchorDate` / `dueTime` | entry date / time in the owner's zone | due date / time in the owner's zone (window instants converted) |
| `recurrence` | none | none |
| `leadDays` | `[30, 7]` filtered to future send dates | `[0]` (`ech_*`), `[7, 0]` (`vaccinate_by`), `[30, 7]` (`passport_before`), filtered to future |
| `title` | "Trip to <destination>: <entry date>" (≤ 120) | proposal title (≤ 120) |

The 004 routes treat both kinds like `reminder` (editable, deletable: FR-172 "MAY change or remove"); `managedBy` is **not** set. `version > 1` on the series means "changed by the user" (CL-20).

### 2.5 Notifications

- `Notification` type `trip_result_changed` (user partition, 13-month TTL, exported with the notifications): `titleKey: 'notifications.tripResultChanged.title'`, `params { tripId, destination, from, to, reasonItem, reasonKey }` (codes only, no names), `link: '/app/trips/<tripId>'`, id `notificationIdAt(evaluatedAt, 'trip#<tripId>#<resultHash>')`.
- Reminder notifications of a `kind: trip` series: the 004 `reminder` type with `params.readiness` ∈ `pass`, `action_needed`, `fail`, `cannot_determine`, `not_covered` (read from `TRIP.latest.overall` at send time; absent when the trip is gone).
- `NotificationEntry` kind `trip_change` (email copy, CL-16): `SK = NE#TRIPCHG#<tripId>#<first 8 hex of resultHash>`, `channels ['email']`, `GSI2PK SLOT#<next 5-min UTC slot>#<shard>`, `params` as the notification, TTL as 004 entries. Written only when the user's 004 email reminders preference is on. Processed by the 004 sweep and sender (template `trip_change`); with OQ-1 the outcome is `skipped: NO_SENDER`.

### 2.6 HealthRecord (005) antiparasitic `timeZone`

Optional IANA zone (`Intl` valid, ≤ 64). Written by the 005 create and update routes for `type: echinococcus` (body value, else the owner's profile zone at save). Readers: the travel facts loader (CL-07, CL-08). Records without it (saved before 010, or by the 007 import path) are read in the owner's current profile zone. LSI2 copy carries it (projection ALL).

## 3. Transactions (main table only; no audit)

| Operation | Items | Conditions |
|---|---|---|
| **Create trip** (CL-19) | Put `TRIP#` · Put `TRIPREF#` × n (≤ 10) · Put first `RES#` · Update `COUNTERS` `ADD tripCount :1` | `TRIP#` `attribute_not_exists(PK)` (replay → read and answer the existing trip after the owner check); `COUNTERS` `attribute_not_exists(tripCount) OR tripCount < :max` (else 409 `LIMIT_REACHED`); links `attribute_not_exists(PK)`. ≤ 13 items |
| **Update trip** (CL-19) | Update `TRIP#` · Delete old `TRIPREF#` × ≤ 10 · Put new `TRIPREF#` × ≤ 10 · Put `RES#` (if hash changed) · Delete oldest `RES#` (if 10 exist) | `TRIP#` `#version = :v AND #lastDay >= :today` (stale → 409 `VERSION_CONFLICT`; past → 409 `trip_past`, read the `ALL_OLD` item through `platform/ddb-errors.ts`). Unchanged links are not rewritten. ≤ 24 items |
| **Delete trip** (CL-19) | Delete `TRIP#` · Delete `TRIPREF#` × ≤ 10 · Delete `RES#` × ≤ 10 · Update `COUNTERS` `ADD tripCount :-1` | `TRIP#` `#version = :v`. ≤ 23 items. Then (outside the transaction, idempotent) the trip's pending series are cancelled through the 004 cancel helper |
| **Store evaluation** (view, stream, fan-out; CL-12, CL-15, CL-16) | Update `TRIP#` (`latest`, `version`, `updatedAt`) · Put `RES#` · Delete oldest `RES#`? · Put `NOTIF#`? · Update `COUNTERS` (`unreadNotifications`)? · Put `NE#TRIPCHG#`? | `TRIP#` `#version = :v AND #latest.#hash <> :hash`; `NOTIF#` `attribute_not_exists(PK)`; `COUNTERS` as 004 `writeNotification` (read-before condition). On `TRIP#` condition failure: re-read; if the stored hash equals the new one, done; else retry once with the new version; then give up (the next event or view will store it). ≤ 6 items |
| **Purge unit step** (CL-26) | Update `TRIP#` (`petIds` without the pet, `version`) · Delete `TRIPREF#` — or, last pet: Delete `TRIP#` · Delete `TRIPREF#` · Update `COUNTERS` (results deleted in a following `BatchWriteItem` loop) | `TRIP#` `#version = :v AND contains(#petIds, :petId)`. ≤ 4 items |

Every attribute name goes through `ExpressionAttributeNames` (reserved words: `version`, `name`, `status`, `latest`, `hash`, `lastDay`, `trigger`, `count`, `items`). Condition-failure items are read only through `platform/ddb-errors.ts`. `ClientRequestToken` = digest of the built request (009 F-07) on the create, update and delete transactions.

## 4. Access patterns

Notation as the global model §6: route · index · consistency · cardinality (RCU/WCU at dev scale).

| AP | Pattern | Operation | Index | Consistency · bound |
|---|---|---|---|---|
| AP-33 (refined) | List the user's trips: upcoming (`lastDay ≥ today`) sorted by entry; past (`lastDay < today`) newest first | upcoming: `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, all pages (≤ 100 trips, account cap), sort by `entryAtUtc` in memory, page 20 with an HMAC cursor (index in the sorted list + `lastDay` floor); past: `LSI1SK BETWEEN TRIP#0000 AND TRIP#<yesterday>#~`, `ScanIndexForward=false`, `Limit 20`, cursor = `LastEvaluatedKey` (HMAC). LSI1SK `TRIP#` never matches other `LSI1SK` families (`DOC#`, `CONTACT#`, `REC#`, `WEIGHT#`, `OCC#`) | LSI1 | EC · ≤ 100 (≈ 2-10 RCU) |
| AP-34 (refined) | Upcoming trips of pet P (stream re-evaluation) | `Query PK=PET#<petId>, SK BETWEEN TRIPREF#<today> AND TRIPREF#~` (today in Europe/Paris minus 1 day, a safe floor for every EU zone; past ones filtered after the trip read), then `GetItem USER#<ownerId>/TRIP#<tripId>` each | base | SC · ≤ 20 links |
| AP-35 (refined) | All upcoming trips (publication fan-out) | for `m` from the current month to + `TRIP_HORIZON_MONTHS` (25 buckets): `Query GSI2 GSI2PK=TRIPMONTH#<m>`, pages of 100 keys, `BatchGetItem` the base trips, skip `lastDay < today`; cursor `{ monthIndex, lastEvaluatedKey }` | GSI2 (KEYS_ONLY) | EC (keys) + SC? **EC base reads** (the conditional write protects correctness) · all upcoming |
| AP-73 | Coverage for a date | 009 AP-36 (`CATALOG` cached ≤ 10 s, content cached by checksum) | base | EC cached · 1 |
| AP-74 | Travel facts of ≤ 10 pets (CL-08) | `BatchGetItem` `PET#<id>/META` + `PET#<id>/IDENT` (SC); per pet (concurrency 5): passport (003 helper: `Query PK=PET#<id>, SK begins_with PASSPORT#`, `Limit` per 003), rabies vaccinations (009 AP-12 LSI2 `REC#vaccination#`, SC), echinococcus treatments `Query LSI2 PK=PET#<id>, LSI2SK BETWEEN REC#antiparasitic#<entryDate − ceil(maxHours/24) − 2 days> AND REC#antiparasitic#<entryDate>#~` with `FilterExpression #type = :echinococcus` (SC) | base + LSI2 | SC · ≈ 4-8 RCU per pet |
| AP-75 | Create trip | §3 create; owner check through AP-74's `META` reads (`ownerId`) | base | — · ≤ 13 items (≈ 26-40 WCU in a transaction) |
| AP-76 | Get trip (re-evaluate on view) | `GetItem USER#<sub>/TRIP#<id>` (SC) → AP-74 → evaluate → §3 store if hash changed | base | SC · 1 + facts |
| AP-77 | Update trip | `GetItem` (SC) + AP-74 + §3 update | base | SC |
| AP-78 | Delete trip | `GetItem` (SC) + `Query SK begins_with TRIP#<id>#RES#` (keys, ≤ 10) + §3 delete + 004 cancel | base | SC · ≤ 23 items |
| AP-79 | Results history | `Query PK=USER#<sub>, SK begins_with TRIP#<id>#RES#, ScanIndexForward=false, Limit 10` (`before` cursor: `SK < TRIP#<id>#RES#<before>`) | base | EC · ≤ 10 (≤ 40 KB each: ≤ 100 RCU worst, ≈ 5 typical) |
| AP-80 | Deadline proposals with their `created` flag | from the latest `RES#` (AP-79 `Limit 1`) + `BatchGetItem PET#<petId>/RSER#<seriesId>` for each proposal (≤ 20) | base | SC · ≤ 20 |
| AP-81 | Create deadline reminders | 004 `createSeries` per selected proposal (its own transaction, idempotent by key) | base | — |
| AP-82 | Stream batch (pet data change) | parse records; skip non-evaluated `Pet` MODIFY; group by `petId`; AP-34 per pet; AP-74 + evaluate + §3 store per distinct trip | — | SC |
| AP-83 | Fan-out run (publication) | wait for the catalogue to show `versionId` (≤ 3 EC reads 5 s apart); AP-35 chunk; AP-74 + evaluate + §3 store per trip; self-invoke with the cursor | GSI2 | — · ≤ 100 trips per run |
| AP-84 | Dashboard trips (FR-046) | `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, ≤ 50, project the summary attributes, sort by `entryAtUtc`, first 3 + total | LSI1 | EC · ≤ 50 (≈ 1-5 RCU) |
| AP-85 | Calendar trips layer | `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<from> AND TRIP#~`, filter `entryDate ≤ to` in memory, ≤ 50 | LSI1 | EC · ≤ 50 |
| AP-86 | Sender readiness for a trip reminder | `GetItem USER#<sub>/TRIP#<sourceTripId>` (projection `latest.overall`) | base | EC · 1 per send |
| AP-87 | Pet purge `trips` unit | `Query PK=PET#<petId>, SK begins_with TRIPREF#` (all, continuation) → §3 purge step per link → results of deleted trips: `Query SK begins_with TRIP#<id>#RES#` + `BatchWriteItem` deletes → 004 cancel of the trip's pending series | base | SC |
| AP-88 | Account purge / export | unchanged (002): `Query PK=USER#<sub>` walks `TRIP#…` and `RES#…`; pet partitions remove `TRIPREF#` | base | — |

No `Scan`. Trip ids are validated with `Id26`; pet ids with `Id26`; country codes with the shared lists.

## 5. Stream consumer `trip-reevaluator` (global §14)

Filters (4 patterns; the Lambda quota is 5 per event source mapping):

```json
{ "Filters": [
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"PetIdentification\",\"Passport\",\"Pet\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"HealthRecord\"]},\"category\":{\"S\":[\"vaccination\",\"antiparasitic\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"REMOVE\"],\"userIdentity\":{\"principalId\":[{\"exists\":false}]},\"dynamodb\":{\"OldImage\":{\"entityType\":{\"S\":[\"PetIdentification\",\"Passport\",\"HealthRecord\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"RulesCatalog\"]}}}}" }
] }
```

- **(T002)** check that the `userIdentity` `exists: false` matcher is supported by the CDK / Lambda version in use (global §14 note); if not, drop that clause and filter TTL removals in code (`record.userIdentity?.type === 'Service'`).
- Code filters: `Pet` MODIFY is evaluated only when one of `species`, `birthDate`, `birthDateApproximate`, `status`, `frenchCategory` differs between `OldImage` and `NewImage`; `HealthRecord` antiparasitic only when `type = echinococcus` in either image; `RulesCatalog` only when `NewImage.published` is longer than `OldImage.published` (publication), never for draft, discard or verification writes (009 F-13).
- The `PK` of a pet record gives the `petId`; the owner comes from the link item (`ownerId`); a pet with `status = deleting` is skipped.
- Images are unmarshalled with `@aws-sdk/util-dynamodb` (`unmarshall`, already a transitive dependency of `lib-dynamodb`).
- `metrics-aggregator` (011) stays the second consumer; this mapping is the first.

## 6. Limits and sizes

| Item | Expected | Guard |
|---|---|---|
| TravelPlan | ≈ 1-3 KB (name ≤ 80 four-byte characters, 10 pet ids, `latest` with 10 `petOverall`) | Zod limits |
| CheckResult | ≈ 3 KB for 1 pet; ≈ 30-40 KB for 10 pets × 8 items | marshalled size checked before the put; > 100 KB → store without `params` of `pass` items and log `CheckResultTrimmed` (never expected) |
| PetTripLink | ≈ 0.2 KB | — |
| Trips per account | ≤ 100 (`COUNTERS.tripCount`) | 409 `LIMIT_REACHED` |
| Upcoming trips in one `TRIPMONTH#` bucket | ≈ a few thousand at 10x (July) | paged 100 keys; KEYS_ONLY ≈ 0.2 KB per key |

Hot partitions: none new. A user's partition takes ≤ 6 items per evaluation store; the fan-out spreads over users. The `TRIPMONTH#` GSI2 partitions are read once per publication.

**dev capacity** (fixed provisioned, global §13): unchanged. A trip create transaction costs ≈ 2 × (1 + n + 1 + 1) WCU (≈ 8 WCU for 1 pet, ≈ 26 for 10) on the base and ≤ 2 WCU on GSI2: absorbed by burst capacity and SDK retries (user action, rare). A fan-out run on dev (a handful of trips) costs < 50 RCU and < 30 WCU in total.

**prod** (on-demand): month 12 ≈ 20,000 evaluations stored at most ≈ 6 items × 2 WCU-units each (transaction) ≈ 0.25 M WRU and ≈ 0.4 M RRU (facts) per month ≈ USD 0.05-0.10.

## 7. Registry, export, purge

| Entity | Location | Exported | Purged by |
|---|---|---|---|
| `TravelPlan` | user partition | yes (travel plans) | account purge (user partition); trip delete; `trips` unit when no pet is left |
| `CheckResult` | user partition | yes (results, with the plan) | same as the plan; the 11th result's transaction |
| `PetTripLink` | pet partition | no | pet partition purge; `trips` unit; trip update/delete |
| `Notification` `trip_result_changed` | user partition | yes (notifications) | account purge; 13-month TTL |
| `NotificationEntry` `trip_change` | user partition | no (004 rule) | account purge; 004 TTL |
| `ReminderSeries` / occurrences `trip`, `trip_deadline` | pet partition | yes (reminders, 004) | pet purge; account purge; trip delete cancels pending ones (history kept as 004 does) |

The `pet-purge` **`trips` unit** (AP-87) is registered by `services/api/src/travel/purge-unit.ts` (`registerTripsPurgeUnit()` called at module load of `pet-purge-worker`, `check-bundles` marker). Account purge needs no 010 code (the user partition walk deletes every `TRIP#…` item; pet partitions delete `TRIPREF#`). The export worker includes `TravelPlan` and `CheckResult` through `DATA_REGISTRY` (tests in T029).

## 8. Invariants

1. A `TravelPlan` exists ⇔ one `PetTripLink` per pet in `petIds`, each with the trip's `lastDay` (maintained in the same transactions).
2. `LSI1SK`, `GSI2PK`, `GSI2SK` are always derived from the current `lastDay`, `entryAtUtc`, owner and trip id.
3. `latest.resultHash` = `resultHash` of the newest `RES#` item of the trip; ≤ 10 `RES#` items per trip.
4. A notification `trip_result_changed` exists only for a stored result whose overall differs from the previous `latest.overall`, for an upcoming trip, written by the re-evaluator (never by a view or an owner edit).
5. `COUNTERS.tripCount` = number of `TRIP#` plans of the user (± a transient purge-unit step); ≤ 100.
6. No 010 write touches `RULES#*`, the audit table, or another user's partition.
7. Every instant stored is UTC `…Z`; every instant parsed goes through `parseInstant` (offset required).

## 9. Review (T002, dynamodb-data-modeler)

To be filled by T002: findings F-01 … with severity, the accepted amendments marked **(T002)** above, and the global v1.13 sections written. Points to check at least: the `#latest.#hash <> :hash` condition (nested attribute through placeholders), LSI1 `TRIP#` range keys versus other LSI1 families in the user partition, the AP-34 floor date across zones, the AP-35 EC base reads, the purge-unit continuation and its interplay with the user-partition purge when an account and a pet are deleted together, the `NE#TRIPCHG#` key against the 004 parsers, the `ClientRequestToken` rule for the update transaction when links move, dev WCU for 10-pet creates, the `CheckResult` size guard.
