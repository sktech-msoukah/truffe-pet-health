# Data model: 010-travel-readiness

> Version 1.1 · 2026-12-31 · Author: se-architect (owner of this file for 010); reviewed by dynamodb-data-modeler in T002 (amendments marked **(T002)**, review in §9). The global data model **v1.13** is written from §1 and §9.
> Baseline: `docs/architecture/data-model.md` v1.12 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY, stream `NEW_AND_OLD_IMAGES`; travel keys of §4.1 and §4.2, examples of §5.1 and §5.2, AP-33 to AP-35 and the `trip-reevaluator` filters of §14 designed in v1.0 but never written). Spec: [spec.md](./spec.md) CL-01 to CL-31. Plan: [plan.md](./plan.md) D1 to D15.

## 1. Delta to the global data model (input for v1.13)

| Area | Change |
|---|---|
| §4.1 `TravelPlan` | **First writer 010** (`api-travel`; `trip-reevaluator` updates `latest`, `pet-purge-worker` removes pets). Attributes final (§2.1). Keys unchanged: `TRIP#<tripId>`, `LSI1SK = TRIP#<lastDay>#<tripId>`, `GSI2 TRIPMONTH#<yyyy-mm of lastDay>` / `<entryAtUtc>#<sub>#<tripId>`. The v1.0 example's `entryLocal` is split into `entryDate` + `entryTime` (nullable, OQ-11); `saved` is dropped (a stored plan is always saved; the quick check stores nothing) |
| §4.1 `CheckResult` | **First writer 010**. Attributes final (§2.2): `rules` summary, per pet `items[]` with the checklist shape (CL-05), `resultHash`, `trigger`. Last 10 per plan, older deleted in the same transaction. Status values use the engine's snake case (`action_needed`), not the v1.0 example's `action-needed` |
| §4.2 `PetTripLink` | **First writer 010** (§2.3). Adds `lastDay` (redundant with the key, for readers). **(T002)** `entryAtUtc` of the v1.0 example is **not** stored (nobody reads it and an entry-time edit would leave a stale copy, F-09) |
| §4.1 `UserCounters` | new attribute `tripCount` (≤ 100, CL-02) |
| §4.1 `TravelPlan` **(T002)** | adds `requestHash` (create replay versus key reuse, F-06) |
| §4.2 `ReminderSeries` | `kind` gains `trip` and `trip_deadline` (open string); `sourceTripId` written for the first time (§2.4) |
| §4.1 `NotificationEntry` | new kind `trip_change`, channel `email` only. **(T002)** key `NE#TRIPCHG#<tripId>#<notificationId>` (not `<hash8>`: F-02), new builder `keys.tripChangeEntry`; 004 attributes required by the re-plan and the sender (§2.5) |
| §4.1 `Notification` | new type `trip_result_changed` (§2.5); reminder notifications of `kind: trip` series carry `params.readiness` |
| §5.2 `HealthRecord` | antiparasitic `timeZone` (optional IANA, written for `type: echinococcus` from 010; §2.6). **(T002)** Stored in the **existing 005 `zone` attribute** (no new attribute, F-18) |
| §6 | AP-33, AP-34, AP-35 refined; new AP-73 to AP-88 (§4) |
| §9 | travel transactions (§3): **(T002)** create ≤ 23 items, update ≤ 34, delete ≤ 23, evaluation store ≤ 10, purge-unit step 2 / ≤ 13 |
| §11 | registry entries already exist (`TravelPlan`, `CheckResult` exported; `PetTripLink` not exported); `pet-purge` `trips` unit becomes real (§7) |
| §12 | `CheckResult` ≤ ≈ 40 KB (10 pets), guard 100 KB (§6); `TravelPlan` ≤ ≈ 3 KB; **(T002)** `TRIPMONTH#` buckets span 37 months (F-01) |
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
| `defaultReminder` | the default 004 series of CL-20 (absent when no lead was in the future, or after the user deleted it: the trip never recreates a deleted one, the field becomes `{ …, deleted: true }` when the trip view sees the series gone). **(T002)** Written **in the create transaction** (the `seriesId` is deterministic), then `createSeries` runs; a create replay (same `requestHash`) calls `createSeries` again (idempotent by key) so a crash between the two never reads as "deleted by the user" (F-12). The `trips` purge unit `REMOVE`s it when its `petId` is the purged pet (the series went with the pet partition), so the next save re-anchors |
| `version` | optimistic lock (`If-Match`); +1 on every write (owner edit, re-evaluation, purge unit) |
| `requestHash` **(T002)** | SHA-256 of the canonical create body, written at create only. A create whose `TRIP#` put fails reads `ALL_OLD`: same hash → 200 replay; other hash → 409 `idempotency_key_reused` (the 008 `Feedback` rule, F-06). Not exported |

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
| retention | last 10 per trip (product entity); deleted with the trip, the account partition, or by the 11th result's transaction. **(T002)** The writer reads the result keys **SC** (`ProjectionExpression SK`) and deletes every key beyond the newest 9 (≤ 3 per transaction), so a drift self-heals (F-10) |

Ad hoc quick-check results are never stored (FR-165).

### 2.3 PetTripLink (`PK = PET#<petId>`, `SK = TRIPREF#<lastDay>#<tripId>`)

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2", "entityType": "PetTripLink",
  "ownerId": "5f0c...5f60", "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2", "lastDay": "2027-01-05",
  "createdAt": "2026-11-25T18:00:00.000Z" }
```

One per pet of the trip. Written, moved (delete + put when `lastDay` changes) and deleted in the trip's transactions. **(T002)** No `entryAtUtc` (F-09). Per pet, the update computes old and new keys: equal → no operation (two operations on one item in a transaction are a `ValidationException`, F-08); else delete the old key (pet was in the trip) and put the new one (pet is in the trip). Not exported (internal index); purged with the pet partition and by the `trips` purge unit.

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
- `NotificationEntry` kind `trip_change` (email copy, CL-16): ~~`SK = NE#TRIPCHG#<tripId>#<first 8 hex of resultHash>`~~ **(T002)** `SK = NE#TRIPCHG#<tripId>#<notificationId>` (the `Id26` of the `trip_result_changed` notification of the same transaction; F-02: a hash prefix repeats when a result flips A → B → A within the entry's 30-day TTL, and the put would then cancel the whole store forever), `channels` a **String Set** `{'email'}` (the sender reads `instanceof Set`; a list gives no channel), `GSI2PK SLOT#<next 5-min UTC slot>#<slotShard(sub)>`, `GSI2SK <sub>#<SK>` (`gsi2.slot`), `params` as the notification, TTL as 004 entries. Written only when the user's 004 email reminders preference is on. Processed by the 004 sweep and sender (template `trip_change`); with OQ-1 the outcome is `skipped: NO_SENDER`.
- **(T002)** Required 004 attributes (F-03): `entityType`, `kind: 'trip_change'`, `status: 'pending'`, `slot`, `sendAtUtc`, `localDate` and `localTime` (the slot in the owner's zone), `computedWith { timeZone, sendTime }` (profile values at write), `attempts: 0`, `tripId`, `expiresAt = sendAtUtc + 30 d`, `createdAt`, `version: 1`; no `occurrenceId`, no `petId`. Reason: 004 `replanUser` reads every pending `NE#` item of the user and computes a send from `localDate`/`localTime`; an entry without them breaks the preference re-plan. 004 prefixes stay disjoint: `NE#<petId>#` (26 Crockford characters) never matches `NE#TRIPCHG#`, `NE#DIGEST#` never matches it either. T018: the sender handles `kind === 'trip_change'` **before** the occurrence path (else `NOT_PENDING`), skips it when `TRIP#` is gone (`TRIP_GONE`), and never sends in-app for it.

### 2.6 HealthRecord (005) antiparasitic `timeZone`

Optional IANA zone (`Intl` valid, ≤ 64). Written by the 005 create and update routes for `type: echinococcus` (body value, else the owner's profile zone at save). Readers: the travel facts loader (CL-07, CL-08). Records without it (saved before 010, or by the 007 import path) are read in the owner's current profile zone. LSI2 copy carries it (projection ALL).

**(T002, F-18)** 005 already stores `zone` (the owner's zone at save) on every record that has a `time` (`records/fields.ts` `withDerived`: set on create and when the time changes, removed with the time), and 007 imports go through the same code. The API field `timeZone` is therefore **stored as `zone`**: a body `timeZone` overrides the profile default; otherwise the 005 rule applies unchanged. No second attribute (two zones on one record could disagree). The facts loader reads `zone` (fallback: the profile zone, for a date-only treatment); the record view returns it as `timeZone`. Records saved before 010 with a time already carry the zone of their save, which is the right one.

## 3. Transactions (main table only; no audit)

| Operation | Items | Conditions |
|---|---|---|
| **Create trip** (CL-19) | Put `TRIP#` · Put `TRIPREF#` × n (≤ 10) · Put first `RES#` · Update `COUNTERS` `ADD tripCount :1` · **(T002)** ConditionCheck `PET#<id>/META` × n | `TRIP#` `attribute_not_exists(PK)` with `ALL_OLD` (replay → `requestHash` rule of §2.1); `COUNTERS` `attribute_not_exists(tripCount) OR tripCount < :max` (else 409 `LIMIT_REACHED`), `SET entityType = if_not_exists(entityType, :t)`; links `attribute_not_exists(PK)`; **(T002)** `META` `ownerId = :sub AND #status <> :deleting` (a pet whose purge started between the facts read and the write would get an orphan link, F-07). ~~≤ 13~~ ≤ 23 items |
| **Update trip** (CL-19) | Update `TRIP#` · Delete old `TRIPREF#` × ≤ 10 · Put new `TRIPREF#` × ≤ 10 · Put `RES#` (if hash changed) · Delete oldest `RES#` (≤ 3, F-10) · **(T002)** ConditionCheck `META` of each **added** pet (≤ 10) | `TRIP#` `#version = :v AND #lastDay >= :today` (stale → 409 `VERSION_CONFLICT`; past → 409 `trip_past`, read the `ALL_OLD` item through `platform/ddb-errors.ts`). Unchanged links are not rewritten (equal old and new key: no operation, F-08). Added pets: `ownerId = :sub AND #status <> :deleting`. ~~≤ 24~~ ≤ 34 items |
| **Delete trip** (CL-19) | Delete `TRIP#` · Delete `TRIPREF#` × ≤ 10 · Delete `RES#` × ≤ 10 · Update `COUNTERS` `ADD tripCount :-1` | `TRIP#` `#version = :v`. ≤ 23 items (result keys read SC; more than 10 found → the rest in a following `BatchWriteItem`). Then (outside the transaction, idempotent) the trip's pending series are cancelled through the 004 cancel helper. **(T002)** A pending `NE#TRIPCHG#<tripId>#` entry is left to the sender (`TRIP_GONE`) |
| **Store evaluation** (view, stream, fan-out; CL-12, CL-15, CL-16) | Update `TRIP#` (`latest`, `version`, `updatedAt`) · Put `RES#` · Delete oldest `RES#` (0-3)? · Put `NOTIF#`? · Update `COUNTERS` (`unreadNotifications`)? · Put `NE#TRIPCHG#`? · **(T002)** ConditionCheck `USER#<sub>/PROFILE` | `TRIP#` `#version = :v AND (attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)` with `#latest → latest`, `#hash → resultHash` (a comparison on a missing path is false, F-04); `NOTIF#` `attribute_not_exists(PK)`; `COUNTERS` as 004 `writeNotification` (read-before condition); **(T002)** `PROFILE` `#status = :active` (F-05: the account purge walks the user partition in SK order, `NE#`/`NOTIF#` before `TRIP#`, so a late store would leave orphans). Cancellation reasons per item through `ddb-errors.ts`: `TRIP#` → re-read (SC); absent → done; same stored hash → done; else retry once with the new version, then give up (the next event or view stores it); `COUNTERS` only → once more with `createdAt` after `notificationsReadBefore` (004 F-04 rule, same notification id); `PROFILE` → done (account closing). `ClientRequestToken` = digest of the built request on every attempt. ~~≤ 6~~ ≤ 10 items |
| **Purge unit step** (CL-26) | Update `TRIP#` (`petIds` without the pet, `REMOVE #latest.#po.#pid`, `defaultReminder` removed when anchored on the pet, `version`) · Delete `TRIPREF#` — or, last pet: Delete `TRIP#` · Delete `TRIPREF#` · Update `COUNTERS` `ADD tripCount :-1` · **(T002)** Delete every `RES#` (≤ 10, keys read SC) **in the same transaction** | `TRIP#` `#version = :v AND contains(#petIds, :petId)`; a missing `TRIP#` (account purge ran) or a missing link → step done. **(T002)** 2 items, or ≤ 13 for the last pet (F-11: results deleted after the transaction would be orphaned by a crash, because the link that finds them is gone). No 004 cancel is needed: a removed pet's series lived in its own (purged) partition, and a one-pet trip's series all did |

Every attribute name goes through `ExpressionAttributeNames` (reserved words: `version`, `name`, `status`, `latest`, `hash`, `lastDay`, `trigger`, `count`, `items`). Condition-failure items are read only through `platform/ddb-errors.ts`. `ClientRequestToken` = digest of the built request (009 F-07) on the create, update and delete transactions.

## 4. Access patterns

Notation as the global model §6: route · index · consistency · cardinality (RCU/WCU at dev scale).

| AP | Pattern | Operation | Index | Consistency · bound |
|---|---|---|---|---|
| AP-33 (refined) | List the user's trips: upcoming (`lastDay ≥ today`) sorted by entry; past (`lastDay < today`) newest first | upcoming: `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, all pages (≤ 100 trips, account cap), sort by `entryAtUtc` in memory, page 20 with an HMAC cursor (index in the sorted list + `lastDay` floor); past: `LSI1SK BETWEEN TRIP#0000 AND TRIP#<yesterday>#~`, `ScanIndexForward=false`, `Limit 20`, cursor = `LastEvaluatedKey` (HMAC). LSI1SK `TRIP#` never matches other `LSI1SK` families (`DOC#`, `CONTACT#`, `REC#`, `WEIGHT#`, `OCC#`) | LSI1 | EC · ≤ 100 (≈ 2-10 RCU) |
| AP-34 (refined) | Upcoming trips of pet P (stream re-evaluation) | `Query PK=PET#<petId>, SK BETWEEN TRIPREF#<floor> AND TRIPREF#~` (**(T002)** floor = UTC date minus 1 day: `lastDay` is compared with today in the **owner's** zone, any IANA zone from UTC−12 to UTC+14, and no zone is more than one calendar day behind UTC; past ones filtered after the trip read), all pages, then `GetItem USER#<ownerId>/TRIP#<tripId>` each | base | SC · ≤ 100 links (typically 1-3) |
| AP-35 (refined) | All upcoming trips (publication fan-out) | for `m` from the current month to ~~+ `TRIP_HORIZON_MONTHS` (25 buckets)~~ **(T002)** + `TRIP_FANOUT_MONTHS` = `TRIP_HORIZON_MONTHS` + 12 (37 buckets, plus one margin bucket each side = 39 queries, `TRIP_FANOUT_MARGIN_MONTHS`, anchored on the `anchorMonth` carried by the self-invoke event (CR-02, CR-05): the bucket is the month of `lastDay`, and `lastDay` may be entry + 365 days, F-01): `Query GSI2 GSI2PK=TRIPMONTH#<m>`, pages of 100 keys, `BatchGetItem` the base trips, skip `lastDay < today`; cursor `{ monthIndex, lastEvaluatedKey }` | GSI2 (KEYS_ONLY) | EC (keys) + SC? **EC base reads** (the conditional write protects correctness) · all upcoming |
| AP-73 | Coverage for a date | 009 AP-36 (`CATALOG` cached ≤ 10 s, content cached by checksum) | base | EC cached · 1 |
| AP-74 | Travel facts of ≤ 10 pets (CL-08) | `BatchGetItem` `PET#<id>/META` + `PET#<id>/IDENT` (SC); per pet (concurrency 5): passport (003 helper: `Query PK=PET#<id>, SK begins_with PASSPORT#`, `Limit` per 003), rabies vaccinations (009 AP-12 LSI2 `REC#vaccination#`, SC), echinococcus treatments `Query LSI2 PK=PET#<id>, LSI2SK BETWEEN REC#antiparasitic#<entryDate − ceil(maxHours/24) − 2 days> AND REC#antiparasitic#<entryDate>#~` with `FilterExpression #type = :echinococcus` (SC) | base + LSI2 | SC · ≈ 4-8 RCU per pet |
| AP-75 | Create trip | §3 create; owner check through AP-74's `META` reads (`ownerId`) | base | — · ≤ 13 items (≈ 26-40 WCU in a transaction) |
| AP-76 | Get trip (re-evaluate on view) | `GetItem USER#<sub>/TRIP#<id>` (SC) → AP-74 → evaluate → §3 store if hash changed | base | SC · 1 + facts |
| AP-77 | Update trip | `GetItem` (SC) + AP-74 + **(T002)** result keys (`Query SK begins_with TRIP#<id>#RES#`, SC, `ProjectionExpression SK`) + §3 update | base | SC |
| AP-78 | Delete trip | `GetItem` (SC) + `Query SK begins_with TRIP#<id>#RES#` (keys, ≤ 10) + §3 delete + 004 cancel | base | SC · ≤ 23 items |
| AP-79 | Results history | `Query PK=USER#<sub>, SK begins_with TRIP#<id>#RES#, ScanIndexForward=false, Limit 10` (`before` cursor: ~~`SK < TRIP#<id>#RES#<before>`~~ **(T002)** `SK BETWEEN TRIP#<id>#RES# AND TRIP#<id>#RES#<before>`, `Limit 11`, the item equal to `before` dropped in code; a bare `SK <` would run past the trip's results into the `TRIP#<id>` item and other trips, F-13) | base | EC · ≤ 10 (≤ 40 KB each: ≤ 100 RCU worst, ≈ 5 typical) |
| AP-80 | Deadline proposals with their `created` flag | from the latest `RES#` (AP-79 `Limit 1`) + `BatchGetItem PET#<petId>/RSER#<seriesId>` for each proposal (≤ 20) | base | SC · ≤ 20 |
| AP-81 | Create deadline reminders | 004 `createSeries` per selected proposal (its own transaction, idempotent by key) | base | — |
| AP-82 | Stream batch (pet data change) | parse records; skip non-evaluated `Pet` MODIFY; group by `petId`; AP-34 per pet; AP-74 + evaluate + §3 store per distinct trip | — | SC |
| AP-83 | Fan-out run (publication) | wait for the catalogue to show `versionId` (≤ 3 EC reads 5 s apart); AP-35 chunk; AP-74 + evaluate + §3 store per trip; self-invoke with the cursor | GSI2 | — · ≤ 100 trips per run |
| AP-84 | Dashboard trips (FR-046) | `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, ≤ 50, project the summary attributes, sort by `entryAtUtc`, first 3 + total | LSI1 | EC · ≤ 50 (≈ 1-5 RCU) |
| AP-85 | Calendar trips layer | `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<from> AND TRIP#~`, filter `entryDate ≤ to` in memory, ≤ 50 | LSI1 | EC · ≤ 50 |
| AP-86 | Sender readiness for a trip reminder | `GetItem USER#<sub>/TRIP#<sourceTripId>` (projection `latest.overall`) | base | EC · 1 per send |
| AP-87 | Pet purge `trips` unit | `Query PK=PET#<petId>, SK begins_with TRIPREF#` (all, continuation) → §3 purge step per link → results of deleted trips: `Query SK begins_with TRIP#<id>#RES#` + `BatchWriteItem` deletes → 004 cancel of the trip's pending series | base | SC |
| AP-88 | Account purge / export | unchanged (002): `Query PK=USER#<sub>` walks `TRIP#…` and `RES#…`; pet partitions remove `TRIPREF#` | base | — |
| AP-89 | Outdated trip deadline reminders on the plan view (FR-161, review SC-m2, added 2026-12-31) | per trip pet: `Query PK=PET#<petId>, SK begins_with RSER#`, projection of the 9 fields the view uses, filter `ownerId`, `sourceTripId`, `kind = trip_deadline`, `state = active` in memory; ≤ 10 pages per pet (warning code `TripDeadlineSeriesCapReached`); series of a pet removed from the trip are not listed (see review SC-m11) | base | EC · ≤ 10 pets × 1 query |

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

- **(T002)** Checked: Lambda event filtering supports `{ "exists": false }` on leaf fields (EventBridge syntax), `principalId` is a leaf, and CDK 2.279 renders it with `FilterRule.notExists()`. Keep the clause **and** the code guard (`record.userIdentity?.type === 'Service'` → skip) so a filter change never re-evaluates on TTL removals (F-14).
- **(T002)** `HealthRecord` MODIFY: evaluated only when a fact field differs between the images (`date`, `time`, `zone`, `timeZone`, `type`, `valences`, `isRabies`, `validFrom`, `validUntil`, `rabiesClassification`, `administeredBy`); 006 `docLinkCount` and 005 `searchText`/`notes`/`reminderSeriesId` writes are ignored (F-15).
- **(T002)** A trip with a pet whose `META` is missing or `deleting` is not stored (no write; the `trips` purge unit updates it). The facts loader returns a typed `pet_unavailable` instead of throwing (F-16).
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

**dev capacity** (fixed provisioned, global §13): unchanged. ~~A trip create transaction costs ≈ 2 × (1 + n + 1 + 1) WCU (≈ 8 WCU for 1 pet, ≈ 26 for 10)~~ **(T002, F-17)** Transactional writes cost 2 WCU per KB and the `TRIP#` write also writes its LSI1 copy (projection ALL) on the base capacity: a 1-pet create ≈ 2 × (2 × 1 + 1 + 3 + 1 + 1) ≈ 16 base WCU; a 10-pet create ≈ 2 × (2 × 3 + 10 + 40 + 1) + 10 ConditionChecks × 2 × 2 ≈ 150 base WCU, + 1 GSI2 WCU. Each re-evaluation store ≈ 2 × (2 × 3 + size of `RES#` + 1-3) ≈ 20 WCU (1 pet) to ≈ 100 WCU (10 pets). All within dev burst capacity (8 WCU × 300 s = 2,400) for user actions; a 10-pet create is ≈ 20 s of base WCU, so acceptance suites must not create 10-pet trips in a loop (SDK retries, then 503). Reads: a trip view (AP-76) ≈ 4-8 RCU per pet SC (≈ 40-80 for 10 pets). A fan-out run on dev (a handful of trips) costs < 100 RCU and < 150 WCU in total.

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

1. A `TravelPlan` exists ⇔ one `PetTripLink` per pet in `petIds`, each with the trip's `lastDay` (maintained in the same transactions; **(T002)** every pet of a link write is ConditionChecked not `deleting`).
2. `LSI1SK`, `GSI2PK`, `GSI2SK` are always derived from the current `lastDay`, `entryAtUtc`, owner and trip id.
3. `latest.resultHash` = `resultHash` of the newest `RES#` item of the trip; ≤ 10 `RES#` items per trip.
4. A notification `trip_result_changed` exists only for a stored result whose overall differs from the previous `latest.overall`, for an upcoming trip, written by the re-evaluator or the fan-out (never by a view or an owner edit). **(T002)** No travel write lands in a user partition whose `PROFILE.status` is not `active` (ConditionCheck in the store transaction).
5. `COUNTERS.tripCount` = number of `TRIP#` plans of the user (± a transient purge-unit step); ≤ 100.
6. No 010 write touches `RULES#*` or the audit table; **(T002)** no request-path write touches another user's partition (the worker writes each trip into its owner's partition only).
7. Every instant stored is UTC `…Z`; every instant parsed goes through `parseInstant` (offset required).

## 9. Review (T002, dynamodb-data-modeler)

Verdict: **approved with amendments** (all marked **(T002)** above and applied to the global model v1.13). No table, index, stream setting, TTL attribute or capacity change; no stack deviation. Severity: H = wrong behaviour or data loss if built as written; M = correctness under a race or a broken neighbour feature; L = cost, clarity or defence in depth.

| # | Sev | Finding | Amendment | Applied by |
|---|---|---|---|---|
| F-01 | H | `TRIPMONTH#` is the month of `lastDay`, and `lastDay` may be entry + 365 days (CL-02), so a trip can sit up to 36 months ahead: the 25-bucket fan-out would miss trips whose return is more than 24 months away | `TRIP_FANOUT_MONTHS = TRIP_HORIZON_MONTHS + 12` and `TRIP_MAX_STAY_DAYS = 365` in `packages/shared/src/travel/limits.ts`; AP-35 queries 37 buckets (≈ 0.5 RCU per empty bucket) | T004 (constants), T017 (`fanout.ts`) |
| F-02 | H | `NE#TRIPCHG#<tripId>#<hash8>` repeats when a result flips A → B → A within the 30-day entry TTL: the `attribute_not_exists` put cancels the whole store, so the trip never stores result A again | SK `NE#TRIPCHG#<tripId>#<notificationId>`; `keys.tripChangeEntry(sub, tripId, notificationId)` | T004 (`keys.ts`), T017 |
| F-03 | M | 004 `replanUser` reads every pending `NE#` item and computes a send from `localDate`/`localTime`; the sender treats an entry without `occurrenceId` as `NOT_PENDING` and reads `channels` only as a Set | entry attributes of §2.5 (String Set `channels`, `localDate`, `localTime`, `computedWith`, `slot`, `sendAtUtc`, `status`, `attempts`); sender branch `trip_change` before the occurrence path, `TRIP_GONE` when the trip is deleted. Prefix check: `NE#<petId>#` and `NE#DIGEST#` never match `NE#TRIPCHG#` (pet purge, pet-status listener, account deletion and re-plan prefixes are safe) | T017 (`notify.ts`), T018 |
| F-04 | M | `#latest.#hash <> :hash` is false when the path is missing (a comparison on a missing attribute never matches) | `(attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)`; nested placeholders `#latest`, `#hash → resultHash` are valid. The clause is redundant with `#version = :v` but kept as a guard | T015 (`write.ts`) |
| F-05 | M | Account purge step 7 deletes the user partition in SK order (`NE#`, `NOTIF#` before `TRIP#`); a stream or fan-out store landing in between leaves `RES#`, `NOTIF#` and `NE#` items after the purge | ConditionCheck `PROFILE #status = :active` in the store transaction (≤ 10 items); cancellation → done | T015, T017 |
| F-06 | M | A create replay cannot tell a retry from an `Idempotency-Key` reused with another body | `TravelPlan.requestHash` (create only, not exported), 409 `idempotency_key_reused` as 008 | T004 (error reason if in the shared enum), T015 |
| F-07 | M | A pet whose purge starts between the facts read and the write gets a `TRIPREF#` after its `trips` unit ran (orphan link, trip naming a deleted pet) | ConditionCheck `META ownerId = :sub AND #status <> :deleting` per pet on create and per added pet on update (006 pattern) | T015 |
| F-08 | M | Same pet, same `lastDay`: a delete and a put of the same `TRIPREF#` key in one transaction is a `ValidationException` | per pet: equal keys → no operation; else delete old / put new | T015 |
| F-09 | L | `PetTripLink.entryAtUtc` (v1.0 example) is read by nobody and goes stale on an entry-time edit, because unchanged links are not rewritten | not stored | T004 (if a schema mirrors it), T015 |
| F-10 | L | The last-10 rule read with EC keys could leave 11 results after a race | result keys read SC, delete all beyond the newest 9 (≤ 3 per transaction) | T015 |
| F-11 | M | Purge unit, last pet: results deleted **after** the transaction are orphaned by a crash, because the deleted link is the only way back to them | delete the ≤ 10 `RES#` inside the final transaction (≤ 13 items); no 004 cancel needed in the unit (the pet's series are in its own purged partition); a missing `TRIP#` or link = step done. Continuation: re-query `begins_with TRIPREF#` from the start each iteration (processed links are gone), ≤ 45 s per invocation as the other units | T020 |
| F-12 | L | `defaultReminder` written after the create transaction can be lost by a crash, and a missing series would then read as "deleted by the user" | written in the create transaction (deterministic `seriesId`); a create replay calls `createSeries` again; the purge unit removes it when anchored on the purged pet | T015, T016, T020 |
| F-13 | M | AP-79 `before` cursor as a bare `SK < …` runs past the trip's results into the `TRIP#<id>` item and other trips | `SK BETWEEN TRIP#<id>#RES# AND TRIP#<id>#RES#<before>`, `Limit 11`, drop the `before` item | T013 (`repository.ts`) |
| F-14 | L | `userIdentity.principalId` `exists: false` | supported (leaf field; `FilterRule.notExists()` in CDK 2.279); keep the filter and a code guard | T017, T030 |
| F-15 | L | `HealthRecord` MODIFY records from 006 link counters and 005 text edits trigger useless evaluations (≈ 4-8 RCU per pet each) | code allow-list of fact fields (§5) | T017 |
| F-16 | M | A trip whose pet is `deleting` or gone cannot be evaluated: AP-74's ownership check would throw on every stream record of that pet and fail the batch | facts loader returns `pet_unavailable`; the store is skipped (no write); the purge unit updates the trip | T013 (`facts.ts`), T017 |
| F-17 | L | The dev WCU estimate ignored the `RES#` size, the transactional factor, the LSI1 copy and the ConditionChecks | corrected in §6 (≈ 16 WCU for 1 pet, ≈ 150 for 10; burst capacity) | none (documentation) |
| F-18 | M | 005 already stores `zone` (owner's zone at save) on every record with a `time`, 007 imports included; a new `timeZone` attribute would duplicate it and could disagree | API field `timeZone` stored as the existing `zone`; body value overrides the profile default; facts read `zone`, fallback profile zone (§2.6) | T021, T013 (`facts.ts`); T004 keeps the API name `timeZone` |

Checked without change:
- **LSI1 `TRIP#` ranges**: user-partition `LSI1SK` families are `DOC#`, `CONTACT#`, `TRIP#` only (`REC#`, `WEIGHT#`, `OCC#`, `PDOC#` are in pet partitions; `CheckResult` and `PetTripLink` carry no `LSI1SK`); `BETWEEN TRIP#<date> AND TRIP#~` and `BETWEEN TRIP#0000 AND TRIP#<yesterday>#~` stay inside the family (`~` 0x7E sorts after digits and `#`). AP-33 upcoming reads ≤ 100 trips (≈ 25-40 RCU EC worst, LSI projection does not lower the charge).
- **AP-35 EC base reads**: an EC `BatchGetItem` may return a stale or deleted trip; the store's `#version` condition fails, the SC re-read decides (absent → done). Correct.
- **AP-74 echinococcus range**: the `− ceil(maxHours/24) − 2 days` floor covers the record zone versus the destination zone; `maxHours` comes from the version (no literal).
- **`ClientRequestToken`**: the token is a digest of the built request, so moved links are part of the token; an SDK retry resends the identical request (success after a lost response); a client retry rebuilds and gets 409 `VERSION_CONFLICT` with `details.current` (the applied change), which is the protocol. Tokens are valid 10 minutes.
- **`CheckResult` size guard**: ≈ 40 KB for 10 pets × 8 items; the 100 KB trim of `pass` params keeps the transaction (≤ 10 items) far below 4 MB and the item below 400 KB.
- **Hot partitions**: none new; `TRIPMONTH#2027-07` stays a few thousand keys at 10x, read once per publication.
- **Transactions**: create ≤ 23, update ≤ 34, delete ≤ 23, store ≤ 10, purge step 2 / ≤ 13 (limit 100 items, 4 MB).
