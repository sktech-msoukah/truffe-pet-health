# Data model deltas: 005-health-records-dashboard

> Version 1.0 · 2026-12-25 · Author: se-architect; to be reviewed and amended by dynamodb-data-modeler in T002 (findings go in §10; amendments marked **(T002)**). Global data model to be bumped to **v1.8** (attributes, access patterns and one unused GSI2 bucket; §9).
> Base: global data model v1.7 (`docs/architecture/data-model.md`), `packages/shared/src/model/keys.ts`, 004 data model v1.2 (`specs/004-reminders-calendar-email/data-model.md`).
> Scope: F-010 (FR-042 to FR-045), F-013 to F-018 (FR-062 to FR-082, FR-213), CL-01 to CL-26 of [spec.md](./spec.md). **No new table, no new index, no new entity type, no capacity, stream or TTL setting change.**

## 1. Summary of changes

| # | Change | Where |
|---|---|---|
| 1 | First writer of **`HealthRecord`** (keys of v1.0 kept: `PET#<petId>/REC#<recordId>`, LSI1 `REC#<date>#<recordId>`, LSI2 `REC#<category>#<date>#<recordId>`). Per-category attribute catalogue fixed; `searchText` normalisation; `reminderSeriesId` / `doseSeriesId`; `status` for visits, conditions; `stoppedOn`, `stopReason` for courses | §2.1 |
| 2 | `HealthRecord.rabiesClassification` holds the **owner's value only**; the computed classification is derived at read time (CL-04). The v1.7 example attribute `classificationOverride` is **removed** (never written) | §2.1 |
| 3 | **GSI2 `APPT#<date>` is not written** (FR-077 uses the appointment series' pending occurrence through GSI1 `AGD#P#`, plan D8). `gsi2.appointmentDue` stays in `keys.ts`, marked unused | §2.1, §9 |
| 4 | `ReminderSeries.kind` gains **`dose`** and **`appointment`** (record-managed series) with the attributes `doseSchedule`, `courseStart`, `courseEnd`, `dosageText` (dose) and `managedBy = 'record'` | §2.2 |
| 5 | `ReminderOccurrence` of a dose: `completedAt` (marking instant), never `overrides`; `currentSeq` of a dose series means "next dose by time" (chain, CL-09) | §2.3 |
| 6 | `NotificationEntry` of a dose: lead `L000` only, `channels` from `doseEmails`, no `F001`/`F007`; appointment series: leads only, no follow-ups | §2.4 |
| 7 | `Notification` params of a dose (`titleKey notifications.dose.due`, `dosageText`) | §2.4 |
| 8 | New rate-limit scope `health-write-sub` | §2.5 |
| 9 | Access patterns 005-A to 005-N (records, timeline, health status, doses, dose chain, dashboard); AP-11, AP-12, AP-13, AP-15, AP-18 refined | §3 |

`keys.ts` deltas (T003):
- `HEALTH_RECORD_CATEGORIES` exported (`HealthRecordCategory` unchanged: `vaccination`, `antiparasitic`, `medication`, `visit`, `condition`);
- `SeriesKind = 'reminder' | 'dose' | 'appointment'` exported;
- `ID_SCOPES` (or the existing `idFromKey` scope union) gains `'record'` and `'dose'`;
- `gsi2.appointmentDue` gets a `@deprecated unused since 005 (data-model v1.8)` comment; no caller;
- no new `ENTITY_TYPES`, no new `DATA_REGISTRY` entry.

## 2. Entities and keys

### 2.1 HealthRecord (`PET#<petId>` / `REC#<recordId>`)

**Common attributes** (every category):

| Attribute | Type | Rule |
|---|---|---|
| `PK`, `SK` | S | `keys.healthRecord(petId, recordId)` |
| `LSI1SK` | S | `lsi1.recordByDate(date, recordId)` = `REC#<date>#<recordId>`; rewritten when `date` changes |
| `LSI2SK` | S | `lsi2.recordByCategory(category, date, recordId)` = `REC#<category>#<date>#<recordId>`; rewritten when `date` changes |
| `entityType` | S | `HealthRecord` |
| `ownerId` | S | owner `sub` (checked on every read, CL-01) |
| `petId`, `recordId` | S | `recordId = idFromKey(sub, 'record', <Idempotency-Key>)` (`Id26`, not a ULID) |
| `category` | S | `vaccination` \| `antiparasitic` \| `medication` \| `visit` \| `condition` (immutable) |
| `date` | S | `YYYY-MM-DD` (conditions: `since` expanded to its first day, or the creation local date) |
| `notes` | S | ≤ 2,000, optional |
| `vetName`, `clinic` | S | ≤ 120, optional (006 adds `vetContactId`) |
| `searchText` | S | `buildSearchText(record)`: `normaliseSearch` of the searchable fields joined by a space (CL-12); ≤ ≈ 3,000 characters; rewritten on every text change |
| `origin` | S | `manual` (005) \| `ai-import` (007) |
| `importId`, `proposalId`, `confirmedBy`, `confirmedAt`, `editedFields` | S / L | 007 only (global v1.7 example), never written by 005 |
| `reminderSeriesId` | S | booster (vaccination), recurrence (antiparasitic) or appointment (visit planned) series id, deterministic (CL-05, CL-07, CL-10); absent when none |
| `doseSeriesId` | S | medication only (CL-09) |
| `createdAt`, `updatedAt` | S | ISO instants |
| `version` | N | starts at 1; `SET version = version + 1` on every update (FR-213) |

**Per category** (only these attributes are written; Zod `strictObject` per category):

| Category | Attributes |
|---|---|
| `vaccination` | `valences` (L of S, 1-10), `otherLabel?`, `isRabies` (BOOL, derived), `product?`, `manufacturer?`, `batch?`, `validFrom?`, `validUntil?`, `rabiesClassification?` (`primary_single` \| `primary_dose_1` \| `primary_dose_2` \| `booster`, owner value only) |
| `antiparasitic` | `type` (`internal` \| `external` \| `combined` \| `echinococcus`), `product?`, `time?` (`HH:MM`), `zone?` (owner zone at save, with `time`), `administeredBy` (`owner` \| `vet`), `recurrence?` (`{ every, unit }` as entered, for display; the series is the source of truth) |
| `medication` | `medication`, `dosageText` (verbatim), `route?`, `schedule` (M, §5.1), `start`, `end` (M: `{ type: 'until', date }` \| `{ type: 'days', count }` \| `{ type: 'ongoing' }`), `lastDay?` (derived from `end`, for queries and display), `prescriber?`, `doseEmails` (BOOL), `stoppedOn?`, `stopReason?` |
| `visit` | `status` (`completed` \| `planned` \| `cancelled`), `visitType`, `reason?`, `time?` (required when `planned`), `zone?`, `completedFromAppointment?` (BOOL, set by `complete`) |
| `condition` | `name`, `conditionType` (`allergy` \| `intolerance` \| `chronic` \| `other`), `since?` (`YYYY` \| `YYYY-MM` \| `YYYY-MM-DD`), `status` (`active` \| `resolved`), `resolvedOn?` |

Derived at read time, **never stored** (plan D6): rabies classification (computed), status per valence, course status (`active` / `ended` / `stopped`), dose display states, `echinococcusCountsForTravel`, `warnings`.

**Item examples** (DynamoDB document form):

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "REC#7K2M3N4P5Q6R7S8T9V0W1X2Y3Z", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-03-01#7K2M3N4P5Q6R7S8T9V0W1X2Y3Z", "LSI2SK": "REC#vaccination#2026-03-01#7K2M3N4P5Q6R7S8T9V0W1X2Y3Z",
  "ownerId": "5f0c...5f60", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "recordId": "7K2M3N4P5Q6R7S8T9V0W1X2Y3Z",
  "category": "vaccination", "date": "2026-03-01",
  "valences": ["distemper", "hepatitis", "parvovirus", "leptospirosis"], "isRabies": false,
  "product": "Nobivac DHPPi+L4", "manufacturer": "MSD", "batch": "A123", "validUntil": "2027-03-01",
  "vetName": "Dr Martin", "clinic": "Clinique du Parc", "searchText": "nobivac dhppi+l4 msd a123 dr martin clinique du parc",
  "origin": "manual", "reminderSeriesId": "Q8R2S4T6V8W0X2Y4Z6A8B0C2D4",
  "createdAt": "2026-12-25T09:00:00.000Z", "updatedAt": "2026-12-25T09:00:00.000Z", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#1A2B...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-11-01#1A2B...", "LSI2SK": "REC#antiparasitic#2026-11-01#1A2B...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "1A2B...", "category": "antiparasitic", "date": "2026-11-01",
  "type": "external", "product": "Frontline Combo", "administeredBy": "owner", "recurrence": { "every": 1, "unit": "months" },
  "searchText": "frontline combo", "origin": "manual", "reminderSeriesId": "3C4D...",
  "createdAt": "…", "updatedAt": "…", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#5E6F...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-11-28#5E6F...", "LSI2SK": "REC#medication#2026-11-28#5E6F...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "5E6F...", "category": "medication", "date": "2026-11-28",
  "medication": "Amoxicilline", "dosageText": "1 comprimé matin et soir", "route": "oral",
  "schedule": { "kind": "times", "times": ["08:00", "20:00"] }, "start": "2026-11-28",
  "end": { "type": "days", "count": 10 }, "lastDay": "2026-12-07", "prescriber": "Dr Martin", "doseEmails": false,
  "searchText": "amoxicilline 1 comprime matin et soir dr martin", "origin": "manual", "doseSeriesId": "7G8H...",
  "createdAt": "…", "updatedAt": "…", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#9J0K...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-12-12#9J0K...", "LSI2SK": "REC#visit#2026-12-12#9J0K...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "9J0K...", "category": "visit", "date": "2026-12-12",
  "status": "planned", "visitType": "check_up", "reason": "Bilan annuel", "time": "10:30", "zone": "Europe/Paris",
  "clinic": "Clinique du Parc", "searchText": "bilan annuel clinique du parc", "origin": "manual", "reminderSeriesId": "1M2N...",
  "createdAt": "…", "updatedAt": "…", "version": 1 }
```
No `GSI2PK`/`GSI2SK` on planned visits (change 3).
```json
{ "PK": "PET#01JDX5...", "SK": "REC#3P4Q...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2025-01-01#3P4Q...", "LSI2SK": "REC#condition#2025-01-01#3P4Q...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "3P4Q...", "category": "condition", "date": "2025-01-01",
  "name": "Poulet", "conditionType": "allergy", "since": "2025-01", "status": "active",
  "searchText": "poulet", "origin": "manual", "createdAt": "…", "updatedAt": "…", "version": 1 }
```

**Size**: ≤ 4 KB typical; worst case ≈ 9 KB with 2,000 four-byte characters of notes, because `searchText` repeats the notes (global §12 guard "notes ≤ 2,000 chars"). Each write also writes the LSI1 and LSI2 copies (projection ALL) from base WCU.

### 2.2 ReminderSeries (`PET#<petId>` / `RSER#<seriesId>`), new kinds

Common to the two new kinds: `managedBy = 'record'`, `sourceRecordId` (required), `recurrence = { type: 'none' }` on appointments; the 004 reminder routes answer 409 `managed_by_record` for edit, split, cancel and delete (CL-09, CL-10). User-managed series created for records (booster, antiparasitic recurrence) stay `kind = 'reminder'` without `managedBy`.

**`kind = 'appointment'`**: `title` (reason or visit-type label), `category = appointment`, `anchorDate` = appointment date, `dueTime` (required), `leadDays` (default `[1]`), `channels`, `repeatFrom = completion` (unused), `state`. Ends when the appointment is completed (`state = ended`) or cancelled (`state = cancelled`).

**`kind = 'dose'`**:

```json
{ "PK": "PET#01JDX5...", "SK": "RSER#7G8H...", "entityType": "ReminderSeries",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "RSER#01JDX5...#7G8H...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "kind": "dose", "managedBy": "record", "sourceRecordId": "5E6F...",
  "title": "Amoxicilline", "dosageText": "1 comprimé matin et soir", "category": "medication",
  "doseSchedule": { "kind": "times", "times": ["08:00", "20:00"] }, "courseStart": "2026-11-28", "courseEnd": "2026-12-07",
  "anchorDate": "2026-11-28", "anchorSeq": 1, "recurrence": { "type": "none" }, "repeatFrom": "due",
  "leadDays": [0], "channels": ["inapp"], "currentSeq": 4, "state": "active",
  "createdAt": "…", "updatedAt": "…", "version": 3 }
```

- `courseEnd`: the last local day (`lastDay` of the record), or absent for `ongoing`; on stop, `courseEnd = stoppedOn`.
- `recurrence = { type: 'none' }` keeps the 004 schema valid; **`expandSeries` is never called on a dose series**: every reader branches on `kind` and uses `expandDoses` (§5.1).
- `currentSeq` is the **next dose by time** (chain). `materialisedSeqs` is never set (dose occurrences are never overridden; doses marked out of order are always before `currentSeq`).
- `dosageText` and `title` are snapshots, rewritten in the same `TransactWriteItems` as the record update (CL-08).
- `version` moves on every chain step (the chain's own condition is `currentSeq = :k`, not the version, so a user edit and a chain step never fail each other spuriously; edits use `#version = :v`).

### 2.3 ReminderOccurrence (`PET#<petId>` / `OCC#<seriesId>#<seq6>`), dose and appointment

- **Dose**: stored only when (a) it is the current dose (`pending`, GSI1 `AGD#P#<dueDate>#<HH:MM>#…`), or (b) it has been marked (`done` or `skipped`, GSI1 `AGD#H#…`). Marking sets `completedOn` (local date of the marking), `completedAt` (ISO instant, "given at 08:14"), `doneKey` (hashed `Idempotency-Key`, 004). A skip sets `skipReason?` (≤ 200, never logged) and `completedAt`. No `overrides`, no `snoozedUntil`.
- **Appointment**: one occurrence (`seq` 1), `dueDate`/`dueTime` = the appointment; rescheduled through the record (CL-10, 004 reschedule semantics, `overrides: ['dueDate', 'dueTime']` not used: the series anchor and the occurrence are both rewritten because the series has one occurrence); closed `done` by `complete`, `cancelled` by `cancel` (`cancelReason: 'user'`).

```json
{ "PK": "PET#01JDX5...", "SK": "OCC#7G8H...#000003", "entityType": "ReminderOccurrence",
  "LSI1SK": "OCC#2026-11-29#7G8H...#000003",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "AGD#H#2026-11-29#08:00#01JDX5...#7G8H...#000003",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "seriesId": "7G8H...", "seq": 3, "title": "Amoxicilline", "category": "medication",
  "dueDate": "2026-11-29", "dueTime": "08:00", "state": "done", "completedOn": "2026-11-29", "completedAt": "2026-11-29T07:14:09.000Z",
  "doneKey": "…", "closedAt": "2026-11-29T07:14:09.000Z", "version": 2 }
```

### 2.4 NotificationEntry and Notification (004 entities)

- **Dose entry**: one per current dose, SK `NE#<petId>#<seriesId>#<seq6>#L000`, `kind = 'reminder'`, `localDate` = dose date, `localTime` = dose time (timed lead 0 = due time, 004 OQ-4), `channels = series.channels`. No `F001`/`F007`/`S001`. Written by `createDoseSeries`, by the done path (next dose), by `advanceDoseChain` and by `reseedDoseChain`.
- **Appointment entries**: one per lead of `leadDays` (default `L001`), no follow-ups (OQ-9).
- **Dose in-app notification**: `type: 'reminder'`, `titleKey: 'notifications.dose.due'`, `params: { occurrenceId, dueDate, dueTime, petName, title, dosageText }`, `petId` set (purged with the pet, 004 review F-14), `link: /app/calendar?occurrence=<occurrenceId>`. The 13-month TTL of 004 applies.

### 2.5 RateLimitWindow scopes of 005

| Scope | Subject | Limit | Routes |
|---|---|---|---|
| `health-write-sub` | `sub` (HMAC, `api/email-hmac-key`) | 300 per hour | record create, patch, delete, stop, complete, cancel |

Dose marks keep the 004 scope `reminder-write-sub` (they go through the occurrence routes).

## 3. Access patterns of 005

Capacity notes use dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6/5, GSI2 3/3). A `HealthRecord` write costs its size in base WCU **three times** (base + LSI1 + LSI2 copies, projection ALL); a transaction doubles each item's cost. `RSER` and `OCC` writes also write GSI1; entry writes also write GSI2.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| 005-A | create record | `loadOwnedPet` (AP-08, SC), then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active`, Put `REC` `attribute_not_exists(PK)` with `ReturnValuesOnConditionCheckFailure: ALL_OLD`]; then, when a reminder is attached, the 004-A series create (booster, recurrence, appointment) or `createDoseSeries` (005-K) | base + LSI1 + LSI2 (+ 004-A) | M · SC | record ≈ 2 × 3 × 2 KB ≈ 12 base WCU (transaction, 3 copies), + the series (≈ 16-22 base + 2 GSI1 + ≤ 9 GSI2, 004-A) |
| AP-13 (refined) | get record | `GetItem PET#<petId>/REC#<recordId>` (SC); `ownerId` checked | base | H · SC | 1 RCU (≤ 4 KB) |
| AP-13 (refined) | update record | `UpdateItem ... ConditionExpression #version = :v AND ownerId = :sub` (`SET … , #version = #version + :one, updatedAt, LSI1SK/LSI2SK` when the date changes, `searchText` when a text changes), `ReturnValues: ALL_NEW`, `ReturnValuesOnConditionCheckFailure: ALL_OLD` (409 with current, FR-213); course edits that touch the dose series: `TransactWriteItems` [Update `REC`, Update `RSER` (`title`, `dosageText`, `channels`, `courseEnd`; `#version = :sv`)] then entry replacement | base + LSI1 + LSI2 (+ GSI1) | M · SC | ≈ 6-12 base WCU; + 2-4 base + 1 GSI1 for the series |
| 005-B | delete record | `GetItem REC` (SC) → linked series per CL-14 (004-F cancel, 004-G delete, or `UpdateItem RSER REMOVE sourceRecordId` for `keep`) → `DeleteItem REC` `#version = :v` (record **last**, so a retried `DELETE` still finds its series) | base + LSI1 + LSI2 (+ 004-F/G) | L · SC | 3 copies + series cost |
| AP-11 (refined) | timeline, several or no category | `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'REC#<from>' AND 'REC#<to>#~'`, `ScanIndexForward=false`, `Limit` = page size; `FilterExpression` `#category IN (:c1, …)` (when a subset) `AND contains(#searchText, :w1) AND …` (per word); signed cursor on `LastEvaluatedKey` | LSI1 | H · EC | ≤ 50 items read per page, ≈ 13-25 RCU (EC, 4 KB per 0.5 RCU); the filter does not reduce read cost |
| AP-12 (refined) | timeline, one category | `Query LSI2 PK=PET#<petId>, LSI2SK BETWEEN 'REC#<category>#<from>' AND 'REC#<category>#<to>#~'`, `ScanIndexForward=false`, text filter as above | LSI2 | H · EC | ≤ 50 items per page |
| 005-C | health status | in parallel: `Query LSI2 PK=PET#<petId>, begins_with(LSI2SK, 'REC#vaccination#')` (all pages, ≤ 200), `Query LSI2 begins_with 'REC#condition#'` `FilterExpression #status = :active`, `Query LSI2 begins_with 'REC#medication#'` with `LSI2SK ≥ 'REC#medication#<today − 365 d>'` (active courses computed in memory: not stopped and `lastDay ≥ today` or ongoing); next dose of each course from its series (`BatchGetItem RSER`, ≤ 20) | LSI2 + base | H · EC | ≈ 3-10 RCU typical |
| AP-15 (refined) | doses of a course in `[from, to]` (≤ 92 days) | `GetItem REC` (SC) + `GetItem RSER` (SC); `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'OCC#<from>' AND 'OCC#<to>~'` `FilterExpression seriesId = :sid` (stored doses); `expandDoses(schedule, start, courseEnd, from, to)` in memory, stored seqs replace projected ones | base + LSI1 | M · EC | ≤ 92 × 12 projected (no read cost), stored ≤ a few hundred small items |
| 005-D | stop course | `TransactWriteItems` [Update `REC` (`stoppedOn`, `stopReason`, `#version = :v`), Update `RSER` (`courseEnd = :stoppedOn`, and when the current dose is after it: `#state = :ended`, `REMOVE currentSeq, GSI1PK, GSI1SK`), Delete current `OCC` (`#state = :pending`) when after `stoppedOn`]; then `cancelEntries` of that dose | base + LSI1 + LSI2 + GSI1 + GSI2 | L · SC | ≈ 14-20 base + 2 GSI1 + 1 GSI2 |
| 005-E | complete appointment | `TransactWriteItems` [Update `REC` (`#status = :planned AND #version = :v` → `completed`, fields, `completedFromAppointment = true`, LSI keys if the date changed), Update `OCC#…#000001` (`#state = :pending` → `done`, `AGD#H#`), Update `RSER` (`state = ended`, `REMOVE GSI1PK, GSI1SK, currentSeq`)]; then `cancelEntries` | base + LSI1 + LSI2 + GSI1 | L · SC | ≈ 16-20 base + 2 GSI1 |
| 005-F | cancel appointment | same shape with `status = cancelled`, `OCC` → `cancelled`, `RSER` → `cancelled` | as 005-E | L · SC | as 005-E |
| 005-G | reschedule a planned appointment (PATCH date/time) | `TransactWriteItems` [Update `REC` (`#version = :v`, `date`, `time`, LSI keys), Update `RSER` (`anchorDate`, `dueTime`), Update `OCC#…#000001` (`dueDate`, `dueTime`, `LSI1SK`, `GSI1SK`; `#state = :pending`)]; then `replaceEntries` | base + LSI1 + LSI2 + GSI1 + GSI2 | L · SC | ≈ 16-24 base + 2 GSI1 + ≤ 8 GSI2 |
| 005-H | mark a past dose (seq < `currentSeq`) | `GetItem RSER` (SC, `currentSeq`, `doseSchedule`, `courseEnd`, `state`) → `doseSlot` must exist and be on or before today → `TransactWriteItems` [ConditionCheck `META` active, Put `OCC#<sid>#<seq6>` (`done`/`skipped`, `AGD#H#`, `attribute_not_exists(PK)`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`)]; existing with the same `doneKey` → replay 200; another key → 409 `VERSION_CONFLICT` with the stored dose | base + LSI1 + GSI1 | M · SC | ≈ 4 base + 1 GSI1 |
| 005-I | mark the current dose | 004 AP-19 done/skip transaction unchanged, with the next seq from `doseSlot` and `repeatFrom = due`; the next dose put is the next **by time**; then entries of the next dose (one `L000`) | as AP-19 | M · SC | as AP-19 (≈ 10-16 base + 4 GSI1 + 2 GSI2) |
| 005-J | dose chain step (sender, after the entry of dose k) | `TransactWriteItems` [Update `RSER` `SET currentSeq = :next, updatedAt ADD #version :one` (`currentSeq = :k AND #state = :active`) — or `SET #state = :ended REMOVE currentSeq, GSI1PK, GSI1SK` when there is no next dose before `courseEnd`; Delete `OCC k` (`#state = :pending`; omitted when the sender saw it closed); Put `OCC next` (`attribute_not_exists(PK)`)], then `PutItem` of the next entry (`attribute_not_exists(PK)`). `next` = the first seq whose send instant is after the current slot (bounded loop ≤ 12 × 3 days of slots) | base + LSI1 + GSI1 + GSI2 | J per dose · SC | ≈ 6-8 base + 2 GSI1 + 1 GSI2 per step; ≤ 12 per course and day |
| 005-K | create dose series | `TransactWriteItems` [ConditionCheck `META` active, Put `RSER` (`attribute_not_exists`), Put current `OCC` (first seq after the current slot; none when the course is entirely in the past → series `ended`)], then the entry | base + LSI1 + GSI1 + GSI2 | M · SC | ≈ 8-10 base + 2 GSI1 + 1 GSI2 |
| 005-L | re-seed a stale chain (any course write or dose mark when `currentSeq`'s dose is before the current slot) | same as 005-J with `:k = currentSeq` | as 005-J | L · SC | as 005-J |
| AP-18 (refined) | dashboard | in parallel: (1) `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'PET#active#')`; (2) `Query GSI1 BETWEEN 'AGD#P#' AND 'AGD#P#<today+30>#~'` (pending: overdue, today, next 30 days; includes current doses and past planned appointments); (3) `Query GSI1 BETWEEN 'AGD#H#<today>' AND 'AGD#H#<today>#~'` (closed today: doses given or skipped today, so they are not listed as due); (4) `Query GSI1 begins_with 'RSER#'` (active series: projection of reminder series to today + 30, dose expansion for today and the week counts). Items of non-active pets dropped. Pages bounded (≤ 5 per query) | GSI1 | VH · EC | ≈ 4-10 GSI1 RCU typical (≤ 150 pending, ≤ 100 series) |
| 005-M | dashboard quick actions | 004 AP-19 (done, skip), 004-C (snooze), 005-H/005-I (doses), 005-E/005-F (appointments) | | M · SC | as referenced |
| 005-N | calendar with doses (AP-17 refined) | unchanged queries; for each active dose series, `expandDoses` over `[from, to]` skipping seqs whose stored item was returned by `AGD#P#`/`AGD#H#` in the range (dose items never move, so the in-range check is exact) | GSI1 | VH · EC | unchanged |

No `Scan`, no new index, no capacity change. **Reserved words** (plan D17): every expression uses `#placeholders`; unit tests call `expectAllCommandsSafe` and cover at least `status`, `date`, `time`, `zone`, `name`, `type`, `state`, `version`, `kind`, `route`, `end`, `start`, `count`, `days`, `every`, `category`.

## 4. Transactions and conflicts

- **Sizes**: record create 2, course edit with series 2, stop 3, complete/cancel 3, appointment reschedule 3, dose mark (past) 2, dose chain step 3, dose series create 3; 004 transactions unchanged. All within 100 items and 4 MB.
- **Condition failures** go only through `platform/ddb-errors.ts` (003 D4):
  - `META` check failed → 404 (owner mismatch, missing, `deleting`) or 409 `pet_not_active`.
  - `REC` put failed with an item of the same owner → **replay** (200, `Idempotent-Replay: true`), then the linked-series step is re-run (idempotent); this reason wins over every other one.
  - `REC` update/delete with a version mismatch → 409 `VERSION_CONFLICT` with `details.current` (record view of `ALL_OLD`).
  - `REC` complete/cancel with `#status ≠ planned` → 409 `RESOURCE_READ_ONLY` `{ reason: 'appointment_not_planned' }`.
  - Dose: `OCC` put of a past dose failed → read the item: same `doneKey` → replay, else 409 `VERSION_CONFLICT` with the stored dose. Current-dose done lost because the chain moved → re-read once and take the past-dose path.
  - Chain step lost (`currentSeq ≠ :k` or series not active) → no-op, logged `DoseChainAdvanced { outcome: 'superseded' }`.
  - `TransactionConflict`, throttling and capacity reasons: bounded retry (3, jittered), then 503. Never 404 or 409.
- **Idempotency-Key** on `POST /v1/pets/{petId}/records` (record id and linked series ids derived from it) and on dose "done" (004 `doneKey`). **If-Match** `"v<version>"` on `PATCH`, `DELETE`, `stop`, `complete`, `cancel` (missing → 400 `VALIDATION_FAILED`, path `If-Match`).
- **Two-step writes** (plan D5): record first, series second; the series step is idempotent through deterministic ids; a missing series is read as "no reminder" (and, for a course, "doses unavailable" with the repair action).

## 5. Dose arithmetic, chain and dashboard details

### 5.1 `packages/shared/src/time/doses.ts` (pure, no I/O)

- `slotsPerDay(schedule, weekday)`: `times` → `times.length` every day; `weekdays` → `times.length` on the listed days, 0 otherwise; `every_hours` → derived from the wall-clock sequence.
- `doseSlot(schedule, start, seq) → { dueDate, dueTime } | null`:
  - `times`: day index `d = floor((seq − 1) / n)`, time `times[(seq − 1) mod n]`, date `start + d days`.
  - `weekdays`: walk the days from `start` (≤ 7 per week, O(1) per full week: `perWeek = days.length × n`), so seq maps to (week, day, time) without iterating more than 7 days.
  - `every_hours`: minutes `m = toMinutes(firstTime) + (seq − 1) × every × 60`; date `start + floor(m / 1440) days`, time `m mod 1440` (wall clock: DST never shifts dose times; a nonexistent local time is moved forward by the gap at send time through 004 `localToUtc`).
  - `null` when the date is after `courseEnd` (or `stoppedOn`).
- `expandDoses(schedule, start, courseEnd, from, to, cap = 500)` → the slots in `[from, to]`, in order, using `firstSeqOnOrAfter(from)` (O(1)) and stepping forward.
- `firstSeqAfter(schedule, start, courseEnd, instant, zone)` → the first seq whose send instant (`localToUtc`, floored to the 5-minute slot) is after the slot of `instant` (used by 005-J, 005-K, 005-L).
- Tests: the DST matrix of 004 (Europe/Paris 2027-03-28 and 2027-10-31 with doses at 02:00, 02:30, 03:00; America/New_York 2027-03-14; Pacific/Auckland 2027-04-04), every 8 h across midnight, weekdays starting mid-week, a leap day (2028-02-29), `days` count 1 and 365, `ongoing` with the 24-month horizon.

### 5.2 Dose chain (CL-09)

Sender hook (`registerDoseChain()` in `sweep-handler.ts`, D15): after `finalise` of an entry whose series is `kind = 'dose'` (outcome sent or skipped for any reason except `PET_NOT_ACTIVE`, user not active, or series not active), call `advanceDoseChain(sub, ref, now)` (005-J). The hook runs after the in-app and email outcomes are stored, inside the 240-s sweep budget; a failure is logged (`DoseChainAdvanced { outcome: 'error' }`) and retried by the re-seed of the next course action (R-2 in plan.md). The sender's existing checks stay: the current dose must be `pending` and stored, `expectedLocalDate` must match, the pet must be active.

### 5.3 Dashboard composition (`reminders/dashboard.ts`, pure after the 4 reads)

1. Active pets from (1), in creation order (004 colour order).
2. Pending items from (2): `state` by 004 `occurrenceState(occ, today)`; appointments with `dueDate < today` get `actions = ['complete_appointment', 'cancel_appointment', 'open']`; doses with `dueDate = today` are kept for `needsAttention`, other pending doses are ignored (they are only the chain's current dose).
3. Projections from (4): reminder series via `expandSeries(series, tomorrow, today + 30)` skipping stored seqs (004 rule with `materialisedSeqs`); dose series via `expandDoses(…, today, today)` minus the closed doses of (3) (today's list) and via `expandDoses(…, tomorrow, today + 30)` for the per-week counts.
4. `needsAttention` = overdue + due-today reminders and appointments + today's unrecorded doses, sorted by `dueDate`, `dueTime` (untimed first), pet order.
5. `pets[].next` = per pet, the first 3 items with `dueDate ≥ today` among reminders, appointments and one collapsed `course` item per active course (its next unrecorded dose of today or later); `overdueCount` = overdue reminders + past planned appointments.
6. `upcoming` = items from tomorrow to today + 30, grouped by the Monday of their ISO week in the owner's zone; courses collapsed to one `course` item per week with `doseCount`.

## 6. TTL

No change. Records, series, occurrences and links have no TTL (kept with the pet, "Business data entities"). Dose entries follow the 004 entry TTL (`sendAtUtc + 30 d`).

## 7. Registry (`DATA_REGISTRY`) and GDPR flows

- No new entity type. `HealthRecord`: `location: 'pet-partition'`, `exported: true`, purged with `PET#<petId>` (existing entry). The export JSON drops `searchText`, `LSI*`, `GSI*` keys (derived data), keeps every owner input.
- Dose and appointment series and occurrences: existing `ReminderSeries` / `ReminderOccurrence` entries (exported, pet partition). Dose entries: `NotificationEntry` (not exported; deleted by the pet purge `notifications` unit and by the account purge).
- Pet deletion: the `pet-purge` `partition` unit deletes `REC#`, `RSER#`, `OCC#` items; its `notifications` unit deletes `NE#<petId>#` entries and the pet's reminder `NOTIF#` items (dose notifications carry `petId`, §2.4). No change to the purge code; T019 adds tests with 005 fixtures.
- Account deletion: unchanged (GSI1 enumeration finds the pets).
- Rectification (NFR-019): every owner input is editable through `PATCH`, except `category` and `origin` (delete and re-create).

## 8. Cross-slice contracts

| Slice | Contract |
|---|---|
| 006 documents and contacts | fills `documents` (`RecordDocumentLink` items `LINK#REC#<recordId>#DOC#<docId>`, global §4.2) and adds `vetContactId` to the create/patch schemas of vaccination, antiparasitic and visit; the record delete then also deletes its links (`LINK#REC#…` and mirrors) in 005-B |
| 007 AI import | writes records with `origin = ai-import`, `recordId` from `importId#proposalId` (global §9), `importId`, `proposalId`, `confirmedBy`, `confirmedAt`, `editedFields`, using `records/repository.ts#putRecord` and `records/linked-series.ts` for booster and recurrence proposals (FR-146); adds `imports` to the dashboard response |
| 009 rabies | replaces `records/rabies-classification.ts` (same signature, `provisional: false`), fills `pets[].rabies` on the dashboard and `rabies` in `health-status`, reads AP-12 (`REC#vaccination#`, `isRabies`) |
| 010 travel | reads `echinococcusCountsForTravel`, antiparasitic `time`/`zone`, adds `trips` to the dashboard response |
| 011 summary PDF | reads `GET /v1/pets/{petId}/health-status` (active conditions, courses, vaccinations) and the timeline |

## 9. Global data model v1.8 (for T002)

Changes to apply to `docs/architecture/data-model.md`:
- header: "Changes in 1.8 (T002, slice 005)" listing the items below;
- §3: GSI2 "Used by" loses "appointment follow-up (FR-077)"; LSI2 "Used by" gains "health status (005-C), timeline by category (AP-12 refined)";
- §4.2: the `HealthRecord` GSI2 column becomes empty (was `APPT#<date>` for planned appointments), `ReminderSeries` note on kinds `dose` and `appointment`;
- §5.2: the `HealthRecord` examples follow §2.1 (vaccination without `classificationOverride`; visit planned without `GSI2PK`; medication with `doseSeriesId`, `schedule` kinds, `lastDay`); a dose `ReminderSeries` example (§2.2); the dose `ReminderOccurrence` with `completedAt` (§2.3);
- §6: AP-11, AP-12, AP-13, AP-15, AP-17, AP-18 refined, AP-49 to AP-52 added (health status 005-C, dose chain 005-J/K/L, appointment completion 005-E/F/G, dose mark 005-H); the cross-partition note gains the dashboard (4 parallel GSI1 queries);
- §9: transaction sizes for 005 (§4);
- §12: GSI2 job buckets list loses `APPT#<date>`;
- §17: open point 3 (`Pet.rabiesSnapshot`) unchanged (009).

## 10. Review (T002, dynamodb-data-modeler)

To be filled by T002: capacity of 005-A with reminders on dev GSI1/GSI2, the dashboard read cost at month-12 volume, the timeline filter cost, the dose chain write rate, the `searchText` size bound, and the v1.8 global edits.
