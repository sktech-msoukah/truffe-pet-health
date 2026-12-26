# Data model deltas: 005-health-records-dashboard

> Version 1.1 · 2026-12-25 · Author: se-architect (1.0); reviewed and amended by dynamodb-data-modeler in T002 (1.1: findings in §10, amendments marked **(T002)**, verdict APPROVED WITH AMENDMENTS, no key change). Global data model bumped to **v1.8** (`docs/architecture/data-model.md`).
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
| `date` | S | `YYYY-MM-DD` (conditions: `since` expanded to its first day, or the creation local date; **(T002)** medication: `date = start`, rewritten with `start`, so LSI2 `REC#medication#<date>` is the course start that 005-C bounds) |
| `notes` | S | ≤ 2,000, optional |
| `vetName`, `clinic` | S | ≤ 120, optional (006 adds `vetContactId`) |
| `searchText` | S | `buildSearchText(record)`: `normaliseSearch` of the searchable fields joined by a space (CL-12); rewritten on every text change. **(T002)** bound: the **unique** normalised tokens in first-seen order (per-word `contains` never needs a repeated or cross-word substring), truncated on a token boundary to **3,000 code points**; absent when empty. NFKD can expand a character (up to 18 for U+FDFA), so the cap is applied after normalisation; the tail of very long notes is then not searchable (documented, accepted) |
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

**Size**: ≤ 2 KB typical (no notes), ≤ 4 KB with 1,000 Latin characters of notes. **(T002)** Worst case ≈ 24 KB: notes 2,000 × 4 bytes (8 KB) + dosage 500 × 4 bytes (2 KB) + other texts (≈ 2 KB) + `searchText` ≤ 3,000 code points × 4 bytes (12 KB). Far under 400 KB; the cost is in WCU: each write also writes the LSI1 and LSI2 copies (projection ALL) from base WCU, so a worst-case create costs ≈ 150 base WCU (absorbed by burst in dev, rare).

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
- `version` moves on every chain step (the chain's own condition is `currentSeq = :k`, not the version). **(T002)** So that a chain step never makes a course edit fail spuriously, the **record** carries the user's optimistic lock: a course edit's `RSER` update is conditioned on `sourceRecordId = :rid` (plus `currentSeq = :k` when it deletes or replaces the current dose, see 005-D and the `end` edits), **never on the series `version`**. The 004 done/skip transaction keeps `#version = :v` on `RSER`: a failure there means the chain or a course edit moved the series, and the handler re-reads once and re-dispatches (current-dose or past-dose path).
- **(T002) Re-activation**: extending `end` of a course whose series is `ended` (CL-08 allows it while not stopped) re-seeds the series: `TransactWriteItems` [Update `RSER` `SET #state = :active, currentSeq = :next, courseEnd, GSI1PK, GSI1SK` (`#state = :ended AND sourceRecordId = :rid`), Put `OCC next` (`attribute_not_exists(PK)`)], then the entry. No re-activation of a `stopped` course (the record has `stoppedOn`) or a `cancelled` series.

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

- **Dose entry**: one per current dose, SK `NE#<petId>#<seriesId>#<seq6>#L000`, `kind = 'reminder'`, `localDate` = dose date, `localTime` = dose time (timed lead 0 = due time, 004 OQ-4), `channels = series.channels`. No `F001`/`F007`/`S001`. Written by `createDoseSeries`, by the done path (next dose), by `advanceDoseChain` and by `reseedDoseChain`. **(T002)** Its slot is the dose's **send slot** (§5.1 `doseSendSlot`, strictly increasing by seq), and every writer picks the next dose with the **same `now`** it passes to the materialiser's "slot after the current slot" check (one clock read per step), so a chosen dose is never dropped by that check and the chain cannot stop silently.
- **(T002) Sender read**: the 004 sender's `BatchGetItem` projection (`PK, SK, #state, #status, #name, title, dueDate, dueTime, snoozedUntil, ownerId`) gains `#kind` and `dosageText` (`ExpressionAttributeNames` `#kind: 'kind'`), so it can branch on `kind = 'dose'` (titleKey, `dosageText` param, chain hook) without a second read. `currentSeq` is not needed there: `advanceDoseChain` re-reads the series (SC GetItem, 1 RCU) and conditions on `currentSeq = :k` with `k` from the entry's occurrence ref.
- **Appointment entries**: one per lead of `leadDays` (default `L001`), no follow-ups (OQ-9).
- **Dose in-app notification**: `type: 'reminder'`, `titleKey: 'notifications.dose.due'`, `params: { occurrenceId, dueDate, dueTime, petName, title, dosageText }`, `petId` set (purged with the pet, 004 review F-14), `link: /app/calendar?occurrence=<occurrenceId>`. The 13-month TTL of 004 applies.

### 2.5 RateLimitWindow scopes of 005

| Scope | Subject | Limit | Routes |
|---|---|---|---|
| `health-write-sub` | `sub` (HMAC, `api/email-hmac-key`) | 300 per hour | record create, patch, delete, stop, complete, cancel |

Dose marks keep the 004 scope `reminder-write-sub` (they go through the occurrence routes).

## 3. Access patterns of 005

Capacity notes use dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6/5, GSI2 3/3). A `HealthRecord` write costs its size in base WCU **three times** (base + LSI1 + LSI2 copies, projection ALL); a transaction doubles each item's cost (counted conservatively on the LSI copies too); a `ConditionCheck` costs like a transactional write of the checked item (`META` ≈ 1-2 KB → 2-4 WCU). `RSER` and `OCC` writes also write GSI1; entry writes also write GSI2. Query cost is the **sum** of the returned (pre-filter) item sizes rounded up to 4 KB, × 0.5 for EC. **(T002)** figures re-checked in §10.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| 005-A | create record | `loadOwnedPet` (AP-08, SC), then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active`, Put `REC` `attribute_not_exists(PK)` with `ReturnValuesOnConditionCheckFailure: ALL_OLD`]; then, when a reminder is attached, the 004-A series create (booster, recurrence, appointment) or `createDoseSeries` (005-K) | base + LSI1 + LSI2 (+ 004-A) | M · SC | **(T002)** record ≈ 4 (`META` check) + 2 × 3 × 2 KB = 12 → ≈ 16 base WCU typical; + booster/recurrence/appointment series (004-A ≈ 16-22 base + 2 GSI1 + ≤ 9 GSI2) → ≈ 32-38 base + 2 GSI1 + ≤ 9 GSI2; + dose series instead (005-K) → ≈ 24-26 base + 2 GSI1 + 1 GSI2. GSI2 (3 WCU) is the binding index: keep acceptance creates with reminders at ≥ 3 s (§10.1) |
| AP-13 (refined) | get record | `GetItem PET#<petId>/REC#<recordId>` (SC); `ownerId` checked | base | H · SC | 1 RCU (≤ 4 KB) |
| AP-13 (refined) | update record | `UpdateItem ... ConditionExpression #version = :v AND ownerId = :sub` (`SET … , #version = #version + :one, updatedAt, LSI1SK/LSI2SK` when the date changes, `searchText` when a text changes), `ReturnValues: ALL_NEW`, `ReturnValuesOnConditionCheckFailure: ALL_OLD` (409 with current, FR-213); course edits that touch the dose series: `TransactWriteItems` [Update `REC`, Update `RSER` (`title`, `dosageText`, `channels`, `courseEnd`; `#version = :sv`)] then entry replacement | base + LSI1 + LSI2 (+ GSI1) | M · SC | ≈ 6-12 base WCU; + 2-4 base + 1 GSI1 for the series |
| 005-B | delete record | `GetItem REC` (SC) → linked series per CL-14 (004-F cancel, 004-G delete, or `UpdateItem RSER REMOVE sourceRecordId` for `keep`) → `DeleteItem REC` `#version = :v` (record **last**, so a retried `DELETE` still finds its series) | base + LSI1 + LSI2 (+ 004-F/G) | L · SC | 3 copies + series cost |
| AP-11 (refined) | timeline, several or no category | `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'REC#<from>' AND 'REC#<to>#~'`, `ScanIndexForward=false`, `Limit` = page size; `FilterExpression` `#category IN (:c1, …)` (when a subset) `AND contains(#searchText, :w1) AND …` (per word); signed cursor on `LastEvaluatedKey` | LSI1 | H · EC | ≤ 50 items read per page, ≈ 13-25 RCU (EC, 4 KB per 0.5 RCU); the filter does not reduce read cost. **(T002)** With a filter (`q` or a category subset) the handler loops internally: DynamoDB `Limit` 100, at most **2 calls (≤ 200 items evaluated)** per request, stops at `limit` matches; when it stops inside a DynamoDB page the cursor is built from the last returned match's keys (`PK`, `SK`, `LSI1SK`/`LSI2SK`), else from `LastEvaluatedKey`. Worst ≈ 25-50 RCU EC per request; `ProjectionExpression` limited to the list fields (payload, not RCU) |
| AP-12 (refined) | timeline, one category | `Query LSI2 PK=PET#<petId>, LSI2SK BETWEEN 'REC#<category>#<from>' AND 'REC#<category>#<to>#~'`, `ScanIndexForward=false`, text filter as above | LSI2 | H · EC | ≤ 50 items per page; **(T002)** same internal loop as AP-11 when `q` is set |
| 005-C | health status | in parallel: `Query LSI2 PK=PET#<petId>, begins_with(LSI2SK, 'REC#vaccination#')` (all pages, ≤ 200), `Query LSI2 begins_with 'REC#condition#'` `FilterExpression #status = :active`, `Query LSI2 PK=PET#<petId>, LSI2SK BETWEEN 'REC#medication#<today − 365 d>' AND 'REC#medication#~'` (bounded courses: `lastDay − start ≤ 364` and `date = start`, so every bounded course active today is in the window), and **(T002)** `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'RSER#<petId>#')` (active series of this pet, sparse; `kind = dose` kept in memory) instead of `BatchGetItem RSER`: it gives the next dose of each course and catches **`ongoing` courses started more than 365 days ago** (their `REC` items fetched with `BatchGetItem`, ≤ 20, when not in the LSI2 window). Active courses in memory: no `stoppedOn` and (`lastDay ≥ today` or ongoing) | LSI2 + GSI1 + base | H · EC | ≈ 3-10 RCU typical (+ ≈ 0.5-1 GSI1 RCU); a pet with 10 years of history ≈ 15-25 RCU |
| AP-15 (refined) | doses of a course in `[from, to]` (≤ 92 days) | `GetItem REC` (SC) + `GetItem RSER` (SC); `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'OCC#<from>' AND 'OCC#<to>~'` `FilterExpression seriesId = :sid` (stored doses); `expandDoses(schedule, start, courseEnd, from, to)` in memory, stored seqs replace projected ones | base + LSI1 | M · **SC (T002)** | ≤ 92 × 12 projected (no read cost), stored ≤ a few hundred small items. **(T002)** `ConsistentRead: true` on the LSI1 query (LSIs allow it; the list is re-read right after a dose is marked; ≤ 2-10 RCU) |
| 005-D | stop course | `TransactWriteItems` [Update `REC` (`stoppedOn`, `stopReason`, `#version = :v`), Update `RSER` (`courseEnd = :stoppedOn`, and when the current dose is after it: `#state = :ended`, `REMOVE currentSeq, GSI1PK, GSI1SK`; **(T002)** condition `sourceRecordId = :rid AND currentSeq = :k`, no series version), Delete current `OCC` (`#state = :pending`) when after `stoppedOn`]; then `cancelEntries` of that dose. **(T002)** A cancellation on `RSER` or `OCC` only (chain moved) → re-read and retry once; the same rule applies to an `end` edit that shortens the course before the current dose | base + LSI1 + LSI2 + GSI1 + GSI2 | L · SC | ≈ 14-20 base + 2 GSI1 + 1 GSI2 |
| 005-E | complete appointment | `TransactWriteItems` [Update `REC` (`#status = :planned AND #version = :v` → `completed`, fields, `completedFromAppointment = true`, LSI keys if the date changed), Update `OCC#…#000001` (`#state = :pending` → `done`, `AGD#H#`), Update `RSER` (`state = ended`, `REMOVE GSI1PK, GSI1SK, currentSeq`)]; then `cancelEntries` | base + LSI1 + LSI2 + GSI1 | L · SC | ≈ 16-20 base + 2 GSI1 |
| 005-F | cancel appointment | same shape with `status = cancelled`, `OCC` → `cancelled`, `RSER` → `cancelled` | as 005-E | L · SC | as 005-E |
| 005-G | reschedule a planned appointment (PATCH date/time) | `TransactWriteItems` [Update `REC` (`#version = :v`, `date`, `time`, LSI keys), Update `RSER` (`anchorDate`, `dueTime`), Update `OCC#…#000001` (`dueDate`, `dueTime`, `LSI1SK`, `GSI1SK`; `#state = :pending`)]; then `replaceEntries` | base + LSI1 + LSI2 + GSI1 + GSI2 | L · SC | ≈ 16-24 base + 2 GSI1 + ≤ 8 GSI2 |
| 005-H | mark a past dose (seq < `currentSeq`) | `GetItem RSER` (SC, `currentSeq`, `doseSchedule`, `courseEnd`, `state`) → `doseSlot` must exist and be on or before today → `TransactWriteItems` [ConditionCheck `META` active, Put `OCC#<sid>#<seq6>` (`done`/`skipped`, `AGD#H#`, `attribute_not_exists(PK)`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`)]; existing with the same `doneKey` → replay 200; another key → 409 `VERSION_CONFLICT` with the stored dose | base + LSI1 + GSI1 | M · SC | ≈ 4 base + 1 GSI1 |
| 005-I | mark the current dose | 004 AP-19 done/skip transaction unchanged, with the next seq from `doseSlot` and `repeatFrom = due`; the next dose put is the next **by time**; then entries of the next dose (one `L000`). **(T002)** next = the first seq > k whose send slot is after `slotFloor(now)` (k + 1 unless the chain is stale, which re-seeds in the same step) | as AP-19 | M · SC | as AP-19 (≈ 10-16 base + 4 GSI1 + 2 GSI2) |
| 005-J | dose chain step (sender, after the entry of dose k) | `TransactWriteItems` [Update `RSER` `SET currentSeq = :next, updatedAt ADD #version :one` (`currentSeq = :k AND #state = :active`) — or `SET #state = :ended REMOVE currentSeq, GSI1PK, GSI1SK` when there is no next dose before `courseEnd`; Delete `OCC k` (`#state = :pending`; omitted when the sender saw it closed); Put `OCC next` (`attribute_not_exists(PK)`)], then `PutItem` of the next entry (`attribute_not_exists(PK)`). `next` = the first seq whose send instant is after the current slot (bounded loop ≤ 12 × 3 days of slots). **(T002)** "current slot" = `slotFloor(now)` of the step (not the processed entry's slot, so a late sweep skips missed doses instead of planning dropped entries), send slots from `doseSendSlot` (§5.1) | base + LSI1 + GSI1 + GSI2 | J per dose · SC | **(T002)** ≈ 7-9 base + **3 GSI1** (RSER update, OCC delete, OCC put) + 1 GSI2 per step (≈ 13 WRU on demand); ≤ 12 per course and day |
| 005-K | create dose series | `TransactWriteItems` [ConditionCheck `META` active, Put `RSER` (`attribute_not_exists`), Put current `OCC` (first seq after the current slot; none when the course is entirely in the past → series `ended`)], then the entry | base + LSI1 + GSI1 + GSI2 | M · SC | ≈ 8-10 base + 2 GSI1 + 1 GSI2 |
| 005-L | re-seed a stale chain (any course write or dose mark when `currentSeq`'s dose is before the current slot) | same as 005-J with `:k = currentSeq` | as 005-J | L · SC | as 005-J |
| AP-18 (refined) | dashboard | in parallel: (1) `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'PET#active#')`; (2) `Query GSI1 BETWEEN 'AGD#P#' AND 'AGD#P#<today+30>#~'` (pending: overdue, today, next 30 days; includes current doses and past planned appointments); (3) `Query GSI1 BETWEEN 'AGD#H#<today>' AND 'AGD#H#<today>#~'` (**(T002)** closed items **due today**: the agenda key holds `dueDate`, not the marking date; that is exactly the set to subtract from today's dose expansion; closed reminders due today are ignored); (4) `Query GSI1 begins_with 'RSER#'` (active series: projection of reminder series to today + 30, dose expansion for today and the week counts). Items of non-active pets dropped. Pages bounded (≤ 5 per query) | GSI1 | VH · EC | ≈ 4-10 GSI1 RCU typical (≤ 150 pending, ≤ 100 series). **(T002)** minimum 2 RCU (4 queries × 0.5); typical user (2 pets, 10 series, 1 course) ≈ 2.5-4 RCU; heavy user (100 series with 2,000-char notes) ≈ 120 RCU over ≤ 5 pages per query, the NFR-001 outlier to watch in T037 |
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
  - Dose: `OCC` put of a past dose failed → read the item: same `doneKey` → replay, else 409 `VERSION_CONFLICT` with the stored dose. Current-dose done lost because the chain moved → re-read once and take the past-dose path. **(T002)** The re-read **re-dispatches** (the series may have moved because of a course edit, with `currentSeq` unchanged: then the current-dose path is retried once); a second loss → 409 `VERSION_CONFLICT` with the current dose.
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
- **(T002)** `doseSendSlot(schedule, start, seq, zone)`: send slots must be **strictly increasing by seq**, or the chain skips a dose. The 004 gap-forward rule can invert two doses on a spring-forward night (Europe/Paris 2027-03-28, doses 02:30 and 03:00: 02:30 → 03:30 CEST, after the 03:00 dose). Rule: `sendSlot(seq) = max(slotFloor(localToUtc(doseSlot(seq))), sendSlot(seq − 1) + 5 min)`, computed from the first dose of the same local day (≤ 12 doses, O(1) per call). The displayed `dueTime` is unchanged (wall clock); only the notification is late (03:00 dose notified at 03:35), never lost or inverted. `firstSeqAfter` and every dose-entry writer use `doseSendSlot`. 30-minute spacing (CL-08) and `every ≥ 2 h` guarantee at most one dose per slot outside gap nights. Test: the 02:00/02:30/03:00 Paris case gives three distinct increasing slots.
- Tests: the DST matrix of 004 (Europe/Paris 2027-03-28 and 2027-10-31 with doses at 02:00, 02:30, 03:00; America/New_York 2027-03-14; Pacific/Auckland 2027-04-04), every 8 h across midnight, weekdays starting mid-week, a leap day (2028-02-29), `days` count 1 and 365, `ongoing` with the 24-month horizon.

### 5.2 Dose chain (CL-09)

Sender hook (`registerDoseChain()` in `sweep-handler.ts`, D15): after `finalise` of an entry whose series is `kind = 'dose'` (outcome sent or skipped for any reason except `PET_NOT_ACTIVE`, user not active, or series not active), call `advanceDoseChain(sub, ref, now)` (005-J). **(T002)** Two refinements: (a) the hook also does **not** run on `NOT_PENDING` (the occurrence was already closed by the user, whose done path moved the chain: a transaction there would only fail and still consume WCU); (b) the hook runs as soon as the **in-app outcome is stored**, also when the email part is re-queued after an SES error (`retrySlot`): otherwise a 10-minute-plus email retry delays the chain past the next dose. The chain then deletes `OCC k`, so the re-queued dose email is finalised `skipped: NOT_PENDING` on retry: **dose emails are not retried** (accepted: in-app is the guaranteed channel, FR-072, and SES is off, OQ-1). A second hook call for the same k (after the retried finalise) is a no-op through `currentSeq = :k`. The hook runs after the in-app and email outcomes are stored, inside the 240-s sweep budget; a failure is logged (`DoseChainAdvanced { outcome: 'error' }`) and retried by the re-seed of the next course action (R-2 in plan.md). The sender's existing checks stay: the current dose must be `pending` and stored, `expectedLocalDate` must match, the pet must be active.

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
- §6: AP-11, AP-12, AP-13, AP-15, AP-17, AP-18 refined, AP-49 to AP-52 added (AP-49 health status 005-C, AP-50 dose series and chain 005-I/J/K/L, AP-51 appointment complete/cancel/reschedule 005-E/F/G, AP-52 past-dose mark 005-H; AP-13 absorbs record create 005-A, delete 005-B and stop 005-D); the cross-partition note gains the dashboard (4 parallel GSI1 queries) and health status (LSI2 + GSI1);
- §9: transaction sizes for 005 (§4);
- §12: GSI2 job buckets list loses `APPT#<date>`;
- §17: open point 3 (`Pet.rabiesSnapshot`) unchanged (009).

## 10. Review (T002, dynamodb-data-modeler)

**Verdict: APPROVED WITH AMENDMENTS.** No key, index, table, capacity, stream or TTL change: the 1.0 keys stand, and `keys.ts` deltas (§1) are unchanged. The amendments are behaviour and query-plan rules (marked **(T002)** above) plus one read grant (GSI1 for `api-records`). Global data model written as **v1.8**.

### 10.1 Dev capacity of 005-A with a linked reminder

| Step | Base WCU | GSI1 WCU | GSI2 WCU |
|---|---|---|---|
| Record transaction: `ConditionCheck META` (≈ 1.5 KB) + `Put REC` (≈ 2 KB, base + LSI1 + LSI2 copies), transactional | ≈ 4 + 12 = 16 | 0 | 0 |
| + booster / antiparasitic recurrence / appointment series (004-A: `ConditionCheck META`, `Put RSER`, `Put OCC#000001`, then ≤ 9 entries in `BatchWriteItem`) | ≈ 16-22 | 2 | ≤ 9 (≤ 7 leads + F001 + F007; appointment ≤ 7, no follow-ups) |
| or + dose series (005-K: check, `RSER`, current `OCC`, 1 entry) | ≈ 8-10 | 2 | 1 |
| **Total with a booster** | **≈ 32-38** | **2** | **≤ 9** |
| **Total with a course** | **≈ 24-26** | **2** | **1** |

Dev refills 8 base, 5 GSI1 and 3 GSI2 WCU per second, plus burst (≤ 300 s of unused capacity: ≈ 2,400 base, 900 GSI2). At the 004 pacing of one create every **3 s**, GSI2 refills exactly 9 units per create (break-even) and the base table overspends ≈ 10-14 units per create from burst, so ≈ 170 consecutive booster creates fit before throttling; an acceptance run creates a few dozen. **Keep ≥ 3 s between reminder-creating requests** (R-3); creates without a reminder may go at 2 s. A GSI throttle also throttles the base write, so every `BatchWriteItem` of entries keeps the `UnprocessedItems` backoff loop. Worst-case record (≈ 24 KB, §2.1) ≈ 150 base WCU: burst, rare.

### 10.2 Dose chain write rate (005-J)

- Per step: `Update RSER` (≈ 1 KB, GSI1 copy), `Delete OCC k` (LSI1 + GSI1 copies), `Put OCC next` (LSI1 + GSI1), then the entry `PutItem` (GSI2): ≈ 7-9 base + **3** GSI1 (1.0 said 2) + 1 GSI2 WCU; ≈ 13 WRU on demand. The sender's own work on the dose entry (entry finalise, in-app notification transaction, reads) adds ≈ 6 WRU and ≈ 6 RRU.
- Rate: ≤ 12 per course and day (CL-08), ≥ 30 minutes apart, so at most one dose per course per slot (§5.1 `doseSendSlot` keeps this true on DST nights).
- **Dev** (≈ 20 users, a handful of courses): ≈ 15-40 steps per day; a busy 08:00 slot with 5 courses ≈ 45 base WCU in a few seconds, absorbed by burst.
- **Prod month 12**: if "≈ 300 active courses" (plan) means 300 at the same time at ≈ 3 doses per day: ≈ 27,000 steps per month → ≈ 27,000 × ≈ 19 WRU ≈ 0.5 M WRU ≈ **USD 0.35-0.40 per month** (eu-west-1 ≈ USD 0.705/M WRU, to verify) + ≈ 0.16 M RRU (≈ USD 0.02). If it means 300 courses started per month (≈ 7-10 days each, ≈ 80 concurrent): ≈ USD 0.10. **The plan's "≈ 3,600 extra dose entries/month" understates the first reading by ≈ 7×**; at most it moves the plan's DynamoDB line from ≈ 0.05-0.15 to ≈ 0.10-0.45 and the 005 total to ≈ USD 0.25-0.65 at month 12, still no owner decision (NFR-031 holds). Hot partitions: steps land in each pet's own partition and GSI1 user partition; the 08:00 slot at 10× (≈ 3,000 courses) is ≈ 40 k WRU over the ≈ 100 s run, far under the per-partition and table limits.
- **Sweep outage > 24 h** (R-2): the chain stalls (entries are never re-queried), doses stay visible (projected), any course write or dose mark re-seeds (005-L). Accepted.

### 10.3 005-C (health status) and AP-18 (dashboard) read cost at month-12 volume

- **AP-18**: 4 GSI1 queries, EC, each rounded up to 4 KB (minimum 2 RCU per load). Typical user (2 pets, 10 series, 1 course, ≈ 12 pending items): (1) ≈ 0.5, (2) ≈ 1, (3) ≈ 0.5, (4) ≈ 1-2 → **≈ 2.5-4 RRU per load**. Month 12: 2,000 MAU × ≈ 15 home loads ≈ 30,000 loads ≈ 0.12 M RRU ≈ **USD 0.02/month**. Heavy user (100 series with 2,000-character notes, GSI1 projects ALL): (4) ≈ 900 KB ≈ 112 RRU over ≤ 5 pages: the NFR-001 latency outlier to measure in T037 (latency, not cost). A `ProjectionExpression` reduces payload and Lambda memory but not RCU. No change needed.
- **(T002) 005-C bug fixed**: the 1.0 medication window `LSI2SK ≥ REC#medication#<today − 365 d>` missed `ongoing` courses started more than 365 days ago. Fix in §3: keep the window (correct for bounded courses because `date = start` and `lastDay − start ≤ 364`) and replace `BatchGetItem RSER` with `Query GSI1 begins_with RSER#<petId>#` (active series of the pet), which also gives each course's next dose. This needs a **read grant `dynamodb:Query` on `index/GSI1` for `api-records`** (T025; the boundary `table/truffe-pet-health-<env>-*` already matches `…/index/GSI1`, T007 to confirm). Fallback without a grant change: `Query PK=PET#<petId>, begins_with(SK, 'RSER#')` with `FilterExpression #kind = :dose AND #state = :active` (reads every series of the pet, growing with history: ≈ 12 RCU after years). Cost: typical pet ≈ 3-10 RRU + ≈ 0.5-1 GSI1 RRU; 10 years of history ≈ 15-25 RRU. Month 12: ≈ 10,000 profile views ≈ 0.1 M RRU ≈ USD 0.015.

### 10.4 Timeline filter cost (AP-11 / AP-12)

`FilterExpression` is applied after the read: RCU is the sum of the evaluated items, and `Limit` counts evaluated items, so a 1.0 page of `Limit 50` with `q` could return 0 matches and a cursor (R-6). **(T002)** With a filter, the handler reads with `Limit 100`, at most 2 calls (≤ 200 evaluated items) per request, and stops at `limit` matches; a page cut inside a DynamoDB page gets a cursor built from the last returned match's table and index keys (valid `ExclusiveStartKey`). Cost: ≤ 200 × 1-2 KB ≈ 25-50 RCU EC per request (dev: from burst; a pet has at most a few hundred records, so an exhaustive no-match search over 300 records is 2 requests). Without a filter: ≤ 50 items, ≈ 6-13 RCU. Values bound as `:wN` (quotes, `%`, `*` plain text), names through `#category`, `#searchText`. The cursor fingerprint includes `categories`, `from`, `to` and the **normalised** `q` (never logged). EC is kept (the create/edit responses update the client cache; read-after-write lag is sub-second).

### 10.5 `searchText` size bound

Searchable inputs (CL-02): at most ≈ 2,520 (vaccination), 2,980 (medication), 2,740 (visit) characters before normalisation. NFKD can expand compatibility characters (U+FDFA → 18 characters), so a raw-length bound is not enough. **(T002)** `buildSearchText` (T003) keeps **unique tokens** in first-seen order (safe: each word of `q` is matched separately and a word has no space) and truncates on a token boundary to **3,000 code points**, after normalisation; empty → attribute absent. Bytes ≤ 12 KB (4-byte characters), typical 50-300 bytes. `normaliseSearch` of `q` uses the same function, so matching is consistent; `œ`, `ß` (no NFKD decomposition) match themselves. Global §12 `HealthRecord` row corrected (≈ 24 KB worst case, not 4 KB).

### 10.6 Removal of GSI2 `APPT#<date>`

Approved. No writer ever existed (no backfill, no migration); `keys.ts` keeps `gsi2.appointmentDue` as deprecated (its two existing tests stay). FR-077 is covered by GSI1 `AGD#P#`: the appointment's single occurrence stays pending past its date (no follow-ups, OQ-9), so the dashboard query (2), which has no lower bound, and the calendar AP-17 range both return it. Saves ≈ 2 GSI2 WCU per planned appointment (put + remove) and a daily job. GSI2 "Used by" and §12 bucket list updated in v1.8.

### 10.7 Dose `currentSeq` semantics against the 004 sender checks

The 004 sender checks, per entry: occurrence `pending`, series `active`, `expectedLocalDate(e) = e.localDate` (lead 0 → `dueDate`), not snoozed past the slot, pet active and owned, user active. It does **not** compare `currentSeq`. For doses this is sound because the chain invariant is "at most one stored `pending` dose per series, and it is `currentSeq`": every writer that moves `currentSeq` deletes or closes the old `OCC` in the same transaction (005-I, 005-J, 005-L, 005-D). Interleavings checked:
- user marks dose k, then the chain step for k: `currentSeq = :k` fails → no-op (`superseded`);
- chain step first, then the user's done on k: the `OCC k` update (`#state = :pending AND #version = :v`) and the `RSER` version both fail → re-read once → k < `currentSeq` → past-dose path (`Put OCC k` `attribute_not_exists`) → one record of the dose;
- course edit and chain step together: **(T002)** fixed by conditioning the edit's `RSER` update on `sourceRecordId` (+ `currentSeq = :k` when it touches the current dose) instead of the series `version`; the 1.0 text claimed "never fail each other" while the chain bumps `version` and edits checked `#version = :sv`;
- email retry after an SES error: **(T002)** chain runs once the in-app outcome is stored; the retried dose email is then skipped `NOT_PENDING` (doses: no email retry, accepted);
- DST spring-forward inversion: **(T002)** `doseSendSlot` makes send slots strictly increasing (§5.1);
- late sweep (backlog): **(T002)** `next` is chosen after `slotFloor(now)`, with the same `now` as the materialiser's drop check, so the chosen dose's entry is never dropped.
- The sender's projection gains `#kind` and `dosageText` (§2.4) — the only 004 read change.
- `snoozedUntil` and `overrides` are never set on doses (snooze is refused `managed_by_record`), so the 004 `SNOOZED` and override branches never apply; `materialisedSeqs` stays absent, and `expandSeries` is never called on a dose series.
- A dose series has `repeatFrom = due` and `recurrence = none`: a 004 reader that forgets the `kind` branch would compute one occurrence only; T012 must route every reader (`occurrences`, `calendar`, `view`, `pet-status` listener) through `kind`. The 004 pet-status listener cancels any series kind (unchanged).

### 10.8 Other checks

- **No `Scan`**; every access pattern above names its key condition. Reserved words: the 1.0 list plus `kind` (now in the sender projection) and `searchText`/`category` as placeholders by convention.
- **Transactions**: largest 005 transaction is 3 items (re-activation 2), far under 100 items / 4 MB; the record delete of a fully marked 365-day course (≤ 4,380 stored doses × 3 copies ≈ 13 k base WCU in dev, ≈ 27 min at 8 WCU/s) stays the bounded 202 `deleting` loop of CL-14 with `UnprocessedItems` backoff.
- **Item collections**: a fully marked 365-day course adds ≈ 5 MB to the pet partition (with LSI1 copies); 10 GB is out of reach.
- **Sequence width**: `seq6` allows 999,999 doses: an `ongoing` course at 12 doses per day lasts 228 years.
- **Pagination**: signed cursors per global §10; the doses list (AP-15) is bounded by its 92-day range and needs no cursor.
- **Prod**: on-demand, PITR 35 days, deletion protection and `RETAIN` unchanged. **Dev**: fixed 25/25 provisioned, unchanged.
- **TTL**: none on records, series, occurrences (§6), confirmed.
- **No case for RDS**: the timeline is per pet (few hundred items), the dashboard is per user; no ad-hoc reporting or cross-entity integrity beyond 3-item transactions. No ADR.

### 10.9 Amendments that need code (owners)

| # | Amendment | Owner task |
|---|---|---|
| A1 | `buildSearchText`: unique tokens, first-seen order, cap 3,000 code points on a token boundary after `normaliseSearch`; empty → no attribute (§2.1, §10.5) | T003 (test in `records/search.test.ts`), T011 writes it |
| A2 | Medication `date = start` (rewritten with `start`); bounded course length ≤ 365 days kept on create **and** on `end` edits (005-C window relies on it) | T005 (refine), T011, T014 |
| A3 | `doseSendSlot` (strictly increasing send slots, §5.1) used by `firstSeqAfter` and every dose-entry writer; test the Paris 02:00/02:30/03:00 night | T004, T012, T013 |
| A4 | Chain and done-path `next` chosen after `slotFloor(now)` with one clock read shared with the materialiser's drop check (§2.4, 005-I, 005-J) | T012, T013 |
| A5 | Course edits, stop and `end` shortening: `RSER` condition `sourceRecordId = :rid` (+ `currentSeq = :k` when the current dose is deleted or replaced), never the series `version`; one re-read and retry on an `RSER`/`OCC`-only cancellation (§2.2, 005-D) | T012 (`endDoseSeries`, `replaceDoseSeries`), T014 |
| A6 | Re-activation of an `ended` dose series when `end` is extended (§2.2) | T012 (`reseedDoseChain`), T014 |
| A7 | Done/skip on a dose: a lost transaction re-reads once and **re-dispatches** (current or past path), then 409 (§4) | T012 |
| A8 | Sender projection adds `#kind`, `dosageText`; chain hook skips `NOT_PENDING` and runs once the in-app outcome is stored, also when the email is re-queued (§2.4, §5.2) | T013 |
| A9 | Timeline internal loop with a filter (`Limit 100`, ≤ 2 calls, cursor from the last returned match), list-field `ProjectionExpression` (AP-11, AP-12) | T016 |
| A10 | Health status: LSI2 medication window `BETWEEN` (upper `REC#medication#~`), `Query GSI1 begins_with RSER#<petId>#` for next doses and old `ongoing` courses (+ `BatchGetItem REC` for those outside the window) | T016 |
| A11 | `api-records` grant: `dynamodb:Query` on `index/GSI1` (read only); CDK assertion | T025 (T007 confirms the boundary, no JSON change) |
| A12 | Doses list (AP-15): `ConsistentRead: true` on the LSI1 query | T014 |

No key or attribute **name** changes for T003 or T012 beyond A1 (search text content) and the new pure function of A3.

### 10.10 Global data model v1.8 (done by T002)

`docs/architecture/data-model.md`: header (changes in 1.8), §3 (GSI2 loses FR-077; LSI2 and GSI1 "used by" gain 005), §4.2 (`HealthRecord` GSI2 empty, `ReminderSeries` kinds), §5.2 (record examples per §2.1, dose `ReminderSeries`, dose `ReminderOccurrence`), §6 (AP-11 to AP-18 refined, AP-49 to AP-52 added, cross-partition note), §9 (005 transaction sizes, series version rule), §12 (`HealthRecord` size row, GSI2 bucket list without `APPT#`). §17 open point 3 unchanged.
