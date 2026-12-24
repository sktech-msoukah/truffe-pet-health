# Data model deltas: 004-reminders-calendar-email

> Version 1.0 · 2026-12-24 · Author: se-architect. To be reviewed and amended by dynamodb-data-modeler in T002 (findings in §9; amendments marked **(T002)**).
> Base: global data model v1.5 (`docs/architecture/data-model.md`), `packages/shared/src/model/keys.ts`, 003 data model (`specs/003-pet-profiles-weight/data-model.md`).
> Scope: F-019, F-020, F-021 (FR-083 to FR-107) and CL-01 to CL-28 of [spec.md](./spec.md). **No new table, no new index, no capacity, stream or TTL setting change.**

## 1. Summary of changes

| # | Change | Where |
|---|---|---|
| 1 | First writers of `ReminderSeries`, `ReminderOccurrence`, `NotificationEntry`, `SentMarker`, `SweepWatermark`; first reminder writer of `Notification` and `COUNTERS.unreadNotifications` (keys of v1.0 kept, except row 2) | §2.1-§2.6 |
| 2 | **`NotificationEntry` SK loses its channel segment**: `NE#<petId>#<seriesId>#<seq6>#<lead>` with a `channels` attribute (plan D5). Digest: `NE#DIGEST#<monday>`. No entry exists before 004, so there is no migration | §2.3 |
| 3 | **New lead segment `S001`** (snooze wake-up, CL-07) beside `L000`-`L060`, `F001` and `F007` | §2.3 |
| 4 | **New entity `CalendarFilter`** `USER#<sub>/CALFILTER` (CL-14, OQ-3); registry `user-partition`, exported | §2.7, §7 |
| 5 | `Notification` SK id becomes **time-ordered and deterministic**: the first 10 characters are the ULID time of the event, the last 16 come from `sha256(dedupeKey)` (Crockford base32), so retries never duplicate and the list stays newest first | §2.5 |
| 6 | `UserCounters`: `unreadNotifications` writers and the new `notificationsReadBefore` ("mark all read" in O(1)) | §2.6 |
| 7 | `SweepWatermark`: `leaseUntil`, `leaseOwner` added | §2.8 |
| 8 | `UserProfile`: `notify.overdueFollowUps` (optional, default true), `emailDeliveryStatus = suppressed` + `emailSuppressedAt` + `emailSuppressedReason` (writer `ses-events`) | §2.9 |
| 9 | Rate-limit scopes of 004 | §2.10 |

`keys.ts` deltas (T003):
- `keys.notificationEntry(sub, occ, lead)` (no channel) and `keys.digestEntry(sub, mondayDate)`;
- `NotificationLead` gains `'SNOOZE'` and `leadSeg('SNOOZE') = 'S001'`, with `parseLeadSeg` as the inverse;
- `ENTITY_TYPES += 'CalendarFilter'` and `keys.calendarFilter(sub)` (`SK = CALFILTER`);
- `notificationIdAt(atIso, dedupeKey)`, which must pass the `Id26` pattern;
- `TTL_SECONDS.pendingEntry = 30 * 86_400`, counted from `sendAtUtc`;
- `DATA_REGISTRY.CalendarFilter`.

`keys.sentMarker(sub, slot, channel)` stays as it is. `keys.test.ts` covers every builder, including an `S001` round trip and a deterministic notification id whose first character is above `7`.

## 2. Entities and keys

Shared example ids (global model §5): owner `sub = 5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60`, pet Rex `01JDX5K8Q2N3V4W5X6Y7Z8A9BC`, series `Z7Q2M9C1K8T3N6V0B5X2R7W1HA` (deterministic, starts with `Z`, so it is **not a ULID**: validate with `Id26`). Fixtures also use the non-RFC GUID `0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d` (002 rule).

### 2.1 ReminderSeries (`PET#<petId>` / `RSER#<seriesId>`)

| Attribute | Type | Notes |
|---|---|---|
| `GSI1PK`, `GSI1SK` | S | while `state = active` only: `USER#<ownerSub>` / `RSER#<petId>#<seriesId>` (`gsi1.activeSeries`); removed when the series ends or is cancelled |
| `ownerId`, `petId` | S | checked on every request (CL-01) |
| `kind` | S | `reminder` (005 adds `dose` course-series) |
| `title` | S | 1-120 (CL-02) |
| `category` | S | the 7 FR-090 values |
| `anchorDate`, `anchorSeq` | S, N | the recurrence anchor. `anchorDate` is the first due date at creation and moves to `completedOn` when `repeatFrom = completion` (CL-06). Occurrence `seq` falls on `anchorDate + (seq − anchorSeq) × interval` |
| `dueTime` | S | `HH:MM` or absent |
| `recurrence` | M | `{ type: 'none' }` or `{ type: 'every', every, unit, ends: { type: 'never' } \| { type: 'after', count } \| { type: 'on', date } }` |
| `endsBeforeSeq` | N | set by a "this and following" split (CL-09): no occurrence with `seq ≥ endsBeforeSeq` |
| `repeatFrom` | S | `completion` (default) \| `due` |
| `leadDays` | L of N | sorted descending, ≤ 7 |
| `channels` | SS | `inapp` always, `email` optional |
| `notes` | S | ≤ 2,000 (never logged) |
| `sourceRecordId`, `sourceTripId` | S | optional `Id26` |
| `currentSeq` | N | the seq of the current pending occurrence, absent when ended |
| `state` | S | `active` \| `ended` \| `cancelled` |
| `cancelReason` | S | `user` \| `pet_inactive` |
| `splitFrom` | M | `{ seriesId, seq }` when created by a split |
| `createdAt`, `updatedAt`, `version` | S, S, N | `If-Match` on cancel, delete and "following" edits |

```json
{
  "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "SK": "RSER#Z7Q2M9C1K8T3N6V0B5X2R7W1HA",
  "entityType": "ReminderSeries",
  "GSI1PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "GSI1SK": "RSER#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "kind": "reminder",
  "title": "Vermifuge",
  "category": "antiparasitic",
  "anchorDate": "2026-12-01",
  "anchorSeq": 1,
  "dueTime": null,
  "recurrence": { "type": "every", "every": 3, "unit": "month", "ends": { "type": "never" } },
  "repeatFrom": "completion",
  "leadDays": [7, 1],
  "channels": ["email", "inapp"],
  "notes": null,
  "sourceRecordId": null,
  "currentSeq": 1,
  "state": "active",
  "createdAt": "2026-11-28T08:00:00Z",
  "updatedAt": "2026-11-28T08:00:00Z",
  "version": 1
}
```

**Deterministic id** (CL-02): `seriesId = idFromKey(sub, 'reminder', <Idempotency-Key>)` (`platform/deterministic-id.ts`). The create transaction puts `RSER` with `attribute_not_exists(PK)`. If that condition fails and the existing item has the same owner, it is a replay (200 + existing resource). Split series: `idFromKey(sub, 'split', '<seriesId>#<seq>')`.

### 2.2 ReminderOccurrence (`PET#<petId>` / `OCC#<seriesId>#<seq6>`)

| Attribute | Type | Notes |
|---|---|---|
| `LSI1SK` | S | `OCC#<dueDate>#<seriesId>#<seq6>` (`lsi1.occurrenceByDue`), rewritten on reschedule |
| `GSI1PK`, `GSI1SK` | S | `USER#<ownerSub>` / `AGD#P#<dueDate>#<HH:MM or --:-->#<petId>#<seriesId>#<seq6>` while pending, `AGD#H#…` once closed (`gsi1.agenda`) |
| `ownerId`, `petId`, `seriesId`, `seq` | S, S, S, N | |
| `title`, `category` | S | denormalised from the series, so the calendar reads the agenda only. A `this` override changes `title` here only (`overrides` lists the overridden fields) |
| `dueDate`, `dueTime` | S | local date and time in the owner's zone |
| `state` | S | `pending` \| `done` \| `skipped` \| `cancelled` (**reserved word: always `#state`**) |
| `completedOn` | S | local date (done) |
| `skipReason` | S | ≤ 200, never logged |
| `snoozedUntil` | S | local date, exclusive |
| `cancelReason` | S | `user` \| `pet_inactive` \| `series_cancelled` |
| `overrides` | SS | among `dueDate`, `dueTime`, `title`, `notes` (CL-09) |
| `notes` | S | only when overridden |
| `closedAt`, `createdAt`, `updatedAt`, `version` | S, S, S, N | |

```json
{
  "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "SK": "OCC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001",
  "entityType": "ReminderOccurrence",
  "LSI1SK": "OCC#2026-12-01#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001",
  "GSI1PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "GSI1SK": "AGD#P#2026-12-01#--:--#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "seriesId": "Z7Q2M9C1K8T3N6V0B5X2R7W1HA",
  "seq": 1,
  "title": "Vermifuge",
  "category": "antiparasitic",
  "dueDate": "2026-12-01",
  "dueTime": null,
  "state": "pending",
  "snoozedUntil": null,
  "createdAt": "2026-11-28T08:00:00Z",
  "updatedAt": "2026-11-28T08:00:00Z",
  "version": 1
}
```

After "done" on 2026-12-03 (`repeatFrom = completion`): `state = done`, `completedOn = 2026-12-03`, `GSI1SK = AGD#H#2026-12-01#…#000001`, `closedAt`. The next occurrence `OCC#…#000002` is put with `dueDate = 2027-03-03`, and the series gets `anchorDate = 2026-12-03`, `anchorSeq = 1` (occurrence `seq` = anchor + (seq − 1) × 3 months) and `currentSeq = 2`.

**Projected occurrences** are not items. `expandSeries(series, from, to)` (shared, pure) yields `{ seq, dueDate, dueTime, projected: true }` for every seq > `currentSeq`, within the end rule, that is not materialised. The calendar merges the materialised items first. An action on a projected occurrence materialises it with `attribute_not_exists(PK)` (deterministic SK).

### 2.3 NotificationEntry (`USER#<sub>` / `NE#…`), changed key (plan D5)

| Attribute | Type | Notes |
|---|---|---|
| SK | S | reminder: `NE#<petId>#<seriesId>#<seq6>#<lead>` with lead `L000`, `L001`, `L003`, `L007`, `L014`, `L030`, `L060`, `F001`, `F007` or `S001`. Digest: `NE#DIGEST#<mondayDate>` |
| `GSI2PK`, `GSI2SK` | S | while `status = pending` only: `SLOT#<utcSlot>#<shard>` / `<sub>#<SK>` (`gsi2.slot`; shard = `fnv1a32(sub) % 4`) |
| `kind` | S | `reminder` \| `followup` \| `snooze` \| `digest` |
| `status` | S | `pending` \| `sent` \| `skipped` \| `cancelled` (**reserved: `#status`**) |
| `reason` | S | when skipped: `NO_SENDER`, `NOT_ALLOW_LISTED`, `SUPPRESSED`, `EMAIL_DISABLED`, `FOLLOWUPS_DISABLED`, `NOT_PENDING`, `SNOOZED`, `PET_NOT_ACTIVE`, `USER_NOT_ACTIVE`, `EMAIL_UNVERIFIED`, `TOO_LATE`, `empty` (digest) |
| `channels` | SS | `inapp` and/or `email` (from the series at planning time). Digest: `email` |
| `petId`, `occurrenceId` | S | `occurrenceId = <petId>.<seriesId>.<seq6>` |
| `localDate`, `localTime` | S | the local send date. `localTime` is set only for lead 0 on a timed item (the due time, OQ-4); otherwise the profile `sendTime` applies. Re-planning needs only the entry (§5.3) |
| `sendAtUtc`, `slot` | S | computed instant and its 5-min slot |
| `computedWith` | M | `{ timeZone, sendTime }` used for `sendAtUtc` (the sender skips and re-plans an entry whose `computedWith` no longer matches the profile, R-1) |
| `attempts` | N | email send attempts (≤ 3, CL-18) |
| `sentAt` | S | when processed |
| `expiresAt` | N | pending: `sendAtUtc + 30 d`; terminal: processed + 30 d (TTL, NFR-006 debugging) |
| `createdAt`, `version` | S, N | |

```json
{
  "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "SK": "NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001#L007",
  "entityType": "NotificationEntry",
  "GSI2PK": "SLOT#2026-11-24T08:00#2",
  "GSI2SK": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60#NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001#L007",
  "kind": "reminder",
  "status": "pending",
  "channels": ["email", "inapp"],
  "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "occurrenceId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC.Z7Q2M9C1K8T3N6V0B5X2R7W1HA.000001",
  "localDate": "2026-11-24",
  "sendAtUtc": "2026-11-24T08:00:00Z",
  "slot": "2026-11-24T08:00",
  "computedWith": { "timeZone": "Europe/Paris", "sendTime": "09:00" },
  "attempts": 0,
  "expiresAt": 1798704000,
  "createdAt": "2026-11-20T10:00:00Z",
  "version": 1
}
```

(The shard value `2` in the example is illustrative; `slotShard(sub)` gives the real one.)

After processing: `status = sent | skipped`, `reason`, `sentAt`, `REMOVE GSI2PK, GSI2SK`, `expiresAt = sentAt + 30 d`.

### 2.4 SentMarker (`USER#<sub>` / `SENT#<slot>#email`)

Only the `email` channel uses a marker: in-app idempotency comes from the deterministic notification id (§2.5).

| Attribute | Notes |
|---|---|
| `state` | `sending` \| `sent` \| `skipped` \| `failed` (**`#state`**) |
| `reason` | skip or failure reason (`NO_SENDER`, `NOT_ALLOW_LISTED`, `SUPPRESSED`, `EMAIL_UNVERIFIED`, `EMAIL_DISABLED`, `SES_ERROR:<name>`) |
| `entrySks` | L of S: the entries grouped in this email (FR-102 evidence) |
| `includesDigest` | BOOL |
| `attempts`, `sesMessageId`, `at`, `updatedAt` | |
| `expiresAt` | `at + 30 d` |

```json
{
  "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "SK": "SENT#2026-11-24T08:00#email",
  "entityType": "SentMarker",
  "state": "skipped",
  "reason": "NO_SENDER",
  "entrySks": [
    "NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#Z7Q2M9C1K8T3N6V0B5X2R7W1HA#000001#L007",
    "NE#01JDY9…#01JE0…#000003#L000"
  ],
  "includesDigest": false,
  "attempts": 1,
  "at": "2026-11-24T08:00:41Z",
  "expiresAt": 1798532441
}
```

Transitions:
- `PutItem` `state = sending` with `attribute_not_exists(PK)`.
- `sending → sent | skipped | failed`: unconditional update by the same run.
- `failed → sending`: `#state = :failed AND attempts < :three` (a later run, slot ≤ 24 h old).
- A `sending` marker older than 15 minutes is never taken over. The run logs `StuckSending` and ends with an error (CD-2 alarm).

### 2.5 Notification (`USER#<sub>` / `NOTIF#<notificationId>`), existing entity

`notificationId = ulidTime(at) + crockford(sha256(dedupeKey))[0..16]`: 26 Crockford characters, `Id26`. `at` is the slot instant for reminder notifications and the event time otherwise. `dedupeKey` is `<entrySK>#<slot>` for reminders, `export#<exportId>` for exports and `security#<action>#<eventId>` for security events. The SK therefore sorts by time (newest first with `ScanIndexForward=false`), and a retry rewrites the same key, which `attribute_not_exists(PK)` makes a no-op. The 002 export worker keeps its `exportId` (a ULID, already time-ordered) through `writeNotification` with `dedupeKey = export#<exportId>`.

| Attribute | Notes |
|---|---|
| `type` | CL-17 list |
| `channel` | `inapp` |
| `read` | BOOL (**reserved: `#read`**) |
| `titleKey`, `params` | i18n key + values: ids, `dueDate`, `lead`, and the `petName` and `title` snapshot (the user's own data, shown in-app and exported) |
| `link` | in-app path, for example `/app/calendar?occurrence=<occurrenceId>` |
| `createdAt`, `expiresAt` | TTL 13 months (`TTL_SECONDS.notification`) |

```json
{
  "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "SK": "NOTIF#01JDCK1M00Q3V8X1B6N9R2T5W7",
  "entityType": "Notification",
  "type": "reminder",
  "channel": "inapp",
  "read": false,
  "titleKey": "notifications.reminder.lead",
  "params": {
    "occurrenceId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC.Z7Q2M9C1K8T3N6V0B5X2R7W1HA.000001",
    "dueDate": "2026-12-01",
    "leadDays": 7,
    "petName": "Rex",
    "title": "Vermifuge"
  },
  "link": "/app/calendar?occurrence=01JDX5K8Q2N3V4W5X6Y7Z8A9BC.Z7Q2M9C1K8T3N6V0B5X2R7W1HA.000001",
  "createdAt": "2026-11-24T08:00:41Z",
  "expiresAt": 1832660441
}
```

### 2.6 UserCounters (`USER#<sub>` / `COUNTERS`), existing

| Attribute | Writers in 004 |
|---|---|
| `unreadNotifications` | `writeNotification`: `ADD 1` in the same transaction as the `NOTIF` put. Mark one read: `ADD -1` in a transaction with the `NOTIF` update (`#read = :false`) and the condition `attribute_not_exists(notificationsReadBefore) OR notificationsReadBefore < :createdAt`. If only the counter condition fails, the item is already counted as read: the handler then does a plain `UpdateItem NOTIF SET #read = :true`. Mark all read: `SET unreadNotifications = :zero, notificationsReadBefore = :now`. Readers clamp the counter at 0 |
| `notificationsReadBefore` | new: ISO instant. Every `NOTIF` with `createdAt ≤` it is displayed as read (O(1) "mark all", no item loop) |
| `entityType` | `if_not_exists(entityType, 'UserCounters')` on every update (003 rule) |

### 2.7 CalendarFilter (new, `USER#<sub>` / `CALFILTER`)

`petIds` (L of S, ≤ 20 `Id26`), `categories` (L of S, ⊆ the 7 categories), `updatedAt`. It is written with `PutItem` (last write wins, CL-14). An unknown or archived `petId` in the filter is ignored on read. No `version`, no TTL. Exported (it is a user preference), and purged with the user partition.

```json
{
  "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "SK": "CALFILTER",
  "entityType": "CalendarFilter",
  "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"],
  "categories": ["medication"],
  "updatedAt": "2026-12-24T10:00:00Z"
}
```

### 2.8 SweepWatermark (`SYS#JOBS` / `notification-sweep`), existing

`lastSlot` (the last fully processed slot), `leaseUntil` (ISO), `leaseOwner` (Lambda request id), `runAt`, `version`.
- **Lease**: `UpdateItem SET leaseUntil = :until, leaseOwner = :me, runAt = :now`, condition `attribute_not_exists(leaseUntil) OR leaseUntil < :now`. `:until` = now + 270 s.
- **Advance**: `SET lastSlot = :slot` with `lastSlot = :old AND leaseOwner = :me`.
- **Release**: `REMOVE leaseUntil` with `leaseOwner = :me`.
- **First run** (item absent): `lastSlot = slotFloor(now) − 1 slot` (no back-fill; global model §15 seeds rule).
- **Test mode** (CL-28) never reads or writes this item.

### 2.9 UserProfile (`USER#<sub>` / `PROFILE`), changed attributes

| Attribute | Writer | Rule |
|---|---|---|
| `notify.overdueFollowUps` | `PUT /v1/me/preferences` (002, schema extended) | optional; absent = `true` |
| `notify.emailReminders = false` | `POST /v1/email/unsubscribe` | read `PROFILE` (SC), then `UpdateItem SET #notify.#er = :false ADD #v :one` with `attribute_exists(#notify) AND #v = :v`; when `notify` is absent: `SET #notify = :defaultsWithFalse` with `attribute_not_exists(#notify) AND #v = :v`. One retry on a version conflict |
| `emailDeliveryStatus = suppressed`, `emailSuppressedAt`, `emailSuppressedReason` | `ses-events` | `UpdateItem … ADD #v :one` with `attribute_exists(PK)` (blind, last writer wins, like the 002 support action) |
| `emailDeliveryStatus = delivering`, `REMOVE emailSuppressedAt, emailSuppressedReason` | email-change verify (002, changed), support clear (002) | blind |

The session guard projection (AP-01) is unchanged. `GET /v1/me/session` adds `emailDeliveryStatus` to its own `PROFILE` read and returns `emailDeliveryIssue = (emailDeliveryStatus === 'suppressed')`.

### 2.10 RateLimitWindow scopes of 004

| Scope (PK `RATE#<scope>#<hash>`) | Limit | Subject |
|---|---|---|
| `reminder-write-sub` | 300 / hour | account (every reminder, occurrence and filter write) |
| `unsubscribe-ip` | 30 / hour | source IP |

### 2.11 AuditEntry

No new action. An unsubscribe writes `account.preferences.changed` (002) with `reason = changed=notify.emailReminders;via=unsubscribe` (ids only).

## 3. Access patterns of 004

Capacity notes are for dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6/5, GSI2 3/3). Transactions cost 2 WCU per item and per started KB. LSI copies use base WCU, GSI copies use the GSI's WCU. `RSER` and `OCC` both have GSI1 keys (ALL projection), so each of their writes also writes GSI1. Each entry write also writes GSI2 (KEYS_ONLY, ≈ 0.3 KB).

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| 004-A | create series | `loadOwnedPet` (AP-08), then `TransactWriteItems` [ConditionCheck `PET#<petId>/META` `ownerId = :sub AND #status = :active`, Put `RSER` `attribute_not_exists(PK)`, Put `OCC#…#000001` `attribute_not_exists(PK)`], then `BatchWriteItem` of ≤ 10 entries | base + LSI1 + GSI1 + GSI2 | M · SC | ≈ 6 base + 2 GSI1 (transaction) + ≤ 10 base + ≤ 10 GSI2 (entries): GSI2 draws on burst (§9 note) |
| AP-16 | series of a pet / active series of a user | `Query PK=PET#<petId>, begins_with(SK, 'RSER#')` / `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'RSER#')` | base / GSI1 | H · EC | ≤ 100 items |
| AP-17 | calendar `[from, to]` | in parallel: (1) `Query GSI1 USER#<sub> BETWEEN 'AGD#P#<from>' AND 'AGD#P#<to>#~'`, (2) same with `AGD#H#`, (3) `Query GSI1 begins_with 'RSER#'` (expansion), (4) `Query GSI1 begins_with 'PET#active#'` (active pets, colours, names). Pet and category filters in memory; items of non-active pets dropped. Pages bounded (≤ 5 per query) | GSI1 | VH · EC | month view ≈ 200 items × 0.6 KB ≈ 120 KB ≈ 15 GSI1 RCU, absorbed by burst at user pace |
| 004-B | get occurrence | `GetItem OCC` (SC) + `GetItem RSER` (SC) (`BatchGetItem` with `ConsistentRead`) | base | H · SC | 2 RCU |
| AP-19 | done / skip | `TransactWriteItems` [Update `OCC` `#state = :pending AND #version = :v` (→ `done`/`skipped`, `GSI1SK` `AGD#H#…`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put next `OCC` `attribute_not_exists(PK)` (absent if the series ends; if an override already holds that seq, a ConditionCheck `attribute_exists(PK) AND #state = :pending` replaces the Put), Update `RSER` `#version = :v` (`currentSeq`, anchor, `state`, `REMOVE GSI1*` when ended), ConditionCheck `META` active], then entry replacement (`BatchWriteItem` delete ≤ 10 + put ≤ 10) | base + LSI1 + GSI1 + GSI2 | M · SC | ≈ 8-10 base + 3 GSI1 + ≤ 20 GSI2 |
| 004-C | snooze / unsnooze | `UpdateItem OCC SET snoozedUntil` (`#state = :pending AND #version = :v AND seq = currentSeq` via the item's `seq`), then entry replacement | base + GSI2 | L · SC | 1-2 base + ≤ 10 GSI2 |
| 004-D | reschedule / edit `this` | materialised: `UpdateItem OCC` (`#version = :v AND #state = :pending`, rewrite `LSI1SK`, `GSI1SK`, `overrides`); projected: `PutItem OCC` `attribute_not_exists(PK)` with the override; entries replaced when it is the current occurrence | base + LSI1 + GSI1 (+ GSI2) | M · SC | 2-4 base + 1 GSI1 (+ ≤ 20 GSI2) |
| 004-E | edit `following` (split) | `TransactWriteItems` [Update old `RSER` (`#version = :v`; `endsBeforeSeq`; `state = ended` + `REMOVE GSI1*` when no pending occurrence remains before the split), Put new `RSER` `attribute_not_exists(PK)`, Put new `OCC#<newSeries>#000001`, Delete the old pending `OCC` at seq ≥ split (when materialised), Delete each old override at seq > split (≤ 50, CL-09)], then entries of both series replaced | base + LSI1 + GSI1 + GSI2 | L · SC | ≤ 55 items; typical 4 items ≈ 8 base + 4 GSI1 |
| 004-F | cancel series | Update `RSER` (`#version = :v`, `state = cancelled`, `REMOVE GSI1PK, GSI1SK`); `Query PK=PET#<petId>, begins_with(SK, 'OCC#<seriesId>#')` `FilterExpression #state = :pending` → `UpdateItem` each (`→ cancelled`, `AGD#H#`); `Query PK=USER#<sub>, begins_with(SK, 'NE#<petId>#<seriesId>#')` → `BatchWriteItem` deletes | base + GSI1 + GSI2 | L · SC | ≤ 3 occurrences + ≤ 10 entries typical |
| 004-G | delete series | `Query PET#<petId> begins_with 'OCC#<seriesId>#'` (all pages) + `RSER` → `BatchWriteItem` deletes (≤ 1,000 items in the request budget, then 202); entries as 004-F | base + LSI1 + GSI1 + GSI2 | L · SC | ≈ 2 WCU per occurrence (LSI + GSI1 copies) |
| 004-H | pet becomes inactive (FR-099 listener) | `Query PET#<petId> begins_with 'RSER#'` `FilterExpression #state = :active` → 004-F per series; then `Query USER#<sub> begins_with 'NE#<petId>#'` → `BatchWriteItem` deletes | base + GSI1 + GSI2 | L · SC | per pet ≤ 20 series |
| AP-20 | sweep | per slot in `(max(lastSlot, now − 24 h), slotFloor(now)]` × shard 0-3: `Query GSI2 GSI2PK=SLOT#<slot>#<shard>` (KEYS_ONLY, paginated). Entries grouped by the `<sub>#` prefix of `GSI2SK`. Watermark lease and advance on `SYS#JOBS` | GSI2 + base | J every 5 min · EC | idle: 4 queries ≈ 2 RCU per run; peak per §7 of the global model |
| 004-I | sender per user group | `GetItem PROFILE` (SC: status, `timeZone`, language, `notify`, `emailDeliveryStatus`); `BatchGetItem` of the entries (SC), their `OCC`, `RSER` and pet `META` (SC); `AdminGetUser` (email, `email_verified`); marker `PutItem`/`UpdateItem`; per entry `UpdateItem` (`#status = :pending` → terminal, `REMOVE GSI2*`); per in-app notification `TransactWriteItems` [Put `NOTIF` `attribute_not_exists(PK)`, Update `COUNTERS ADD 1`]; digest: AP-22 | base + GSI2 | J · SC | per user with 3 entries ≈ 8 RCU + ≈ 12 WCU (+ 3 GSI2) |
| AP-21 | re-plan a user (`timeZone`, `sendTime`) | `Query PK=USER#<sub>, begins_with(SK, 'NE#')` `FilterExpression #status = :pending` (≤ 200), recompute each from `localDate`/`localTime` (§5.3), `UpdateItem` each (`#status = :pending`: `SET sendAtUtc, slot, GSI2PK, GSI2SK, computedWith`) | base + GSI2 | L · SC | ≤ 200 base + 200 GSI2 WCU (burst; R-1) |
| AP-22 | digest | `DIGEST` entry in the AP-20 slot. Content: `Query GSI1 USER#<sub> BETWEEN 'AGD#P#' AND 'AGD#P#<today+7>#~'` (pending up to today + 7, overdue included) + `Query GSI1 begins_with 'RSER#'` for projected occurrences in the window + active pets; next Monday's entry `PutItem` (deterministic SK, `attribute_not_exists(PK)`) | GSI1 + GSI2 | J weekly · EC | ≈ 3-6 GSI1 RCU per user |
| AP-23 | notification centre | `Query PK=USER#<sub>, begins_with(SK, 'NOTIF#'), ScanIndexForward=false, Limit 20` + signed cursor; `read` displayed as `item.read OR createdAt <= COUNTERS.notificationsReadBefore`; unread count: `GetItem COUNTERS` projection `#u, #rb` | base | H · EC | ≤ 2 RCU per page |
| 004-J | mark read | ids (≤ 50): per id the §2.6 transaction; all: one `UpdateItem COUNTERS` | base | M · SC | ≤ 50 × 4 WCU / 1 WCU |
| 004-K | calendar filter | `GetItem USER#<sub>/CALFILTER` / `PutItem` | base | M | 1 |
| AP-24 | suppression state | `GetItem PROFILE` (sender, session) | base | M · SC | 1 |
| 004-L | SES event → user | `Query GSI2 GSI2PK=EMAIL#<emailHmac>` (KEYS_ONLY → `PK = USER#<sub>`), then `UpdateItem PROFILE` (§2.9) | GSI2 + base | L · EC | 1 + 1 |
| 004-M | unsubscribe | `GetItem PROFILE` (SC, `#notify`, `#v`), `UpdateItem` (§2.9) | base | L · SC | 1 + 1 |

No `Scan`, no new index, no capacity change. **Reserved words** (D16): every expression uses `#placeholders` for all attribute names. Unit tests assert this with `expectAllCommandsSafe`, at least for `state`, `status`, `name`, `timeZone`, `read`, `kind`, `channels`, `version` and `count`.

## 4. Transactions and conflicts

- **Sizes**: create 3, done/skip ≤ 4, split ≤ 55 (≤ 50 overrides, CL-09), mark-read 2, `writeNotification` 2. All far below 100.
- **Condition failures** (003 D4) go only through `platform/ddb-errors.ts` (`cancellationReasons`, `conditionFailedItem`). The mapper reads every reason code first:
  - `TransactionConflict`, `ThrottlingError` and `ProvisionedThroughputExceeded`: bounded retry (3 attempts, jittered), then 503. **Never** 404 or 409.
  - `META` ConditionCheck failed: owner mismatch or missing → 404; status not active → 409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`.
  - `RSER` create failed with an item of the same owner → replay (200).
  - `OCC` update failed and the old item has `state ≠ pending` → 409 `VERSION_CONFLICT` with the current occurrence (the double-tap case). A version mismatch while pending → 409 `VERSION_CONFLICT`.
  - Next `OCC` put failed (it already exists): read it. If it is a pending override of that seq, the transaction is rebuilt with the ConditionCheck variant (once).
  - `RSER` update version failed → 409 `VERSION_CONFLICT` with the current series.
- **Idempotency-Key** on `POST /v1/reminders` and `POST /v1/occurrences/{id}/done`. Done: the key is stored on the closed occurrence (`doneKey`). A replay with the same key on a `done` occurrence answers 200 with the same `next` (read back) and `Idempotent-Replay: true`. A different key gets 409.
- **If-Match** `"v<version>"` on every update and delete (missing → 400 `VALIDATION_FAILED`, path `If-Match`), as in 002 and 003.
- **Entry replacement** is not transactional with the occurrence change. It runs right after the commit, through deterministic keys, so a crash between the two leaves stale entries that the sender's re-check skips (`NOT_PENDING`, `SNOOZED`, or a `localDate` that does not match the occurrence) and that TTL removes. The next action rewrites them anyway.

## 5. Planning and sweep details

### 5.1 Entries of an occurrence (`planEntries`, shared, pure)

Inputs: the occurrence (`dueDate`, `dueTime`, `snoozedUntil`), the series (`leadDays`, `channels`), the profile (`timeZone`, `notify.sendTime`) and `now`.

| Lead | Local send date | Local time | Kind |
|---|---|---|---|
| `L<d>` (d in `leadDays`) | `dueDate − d days` | `sendTime`; **`dueTime` when d = 0 and `dueTime` is set** (OQ-4) | `reminder` |
| `F001` | `dueDate + 1 day` | `sendTime` | `followup` |
| `F007` | `dueDate + 7 days` | `sendTime` | `followup` |
| `S001` | `snoozedUntil` | `sendTime` | `snooze` |

Rules:
- An entry whose local send date is before `snoozedUntil` is not planned (CL-07).
- `localToUtc(date, time, zone)` follows the DST rules of CL-18: a gap moves forward, an ambiguous time takes the earlier offset.
- `slot = slotFloor(sendAt)`. An entry is planned only if `slot > slotFloor(now)` (`sendSlot` of `keys.ts` is not used for past instants: a past lead is dropped, not moved forward).
- `channels` = the series channels; the `email` channel is kept even when `notify.emailReminders` is off (checked at send time, D6).

### 5.2 Calendar expansion

`expandSeries` walks `seq` from `currentSeq + 1` (or `anchorSeq`) while the date is ≤ `to`, within the end rule and `endsBeforeSeq`, and stops at 24 months after today (OQ-12) and at 500 items. The month-end and leap rules are those of CL-03: the date is computed from the anchor with Luxon clamping, never chained.

### 5.3 Re-planning without the occurrence

An entry holds `localDate` and, for timed lead 0, `localTime`. A new time zone or send time recomputes `sendAtUtc` and `slot` from those two values alone. Entries whose new slot is in the past are marked `skipped: TOO_LATE` (no instant past notification after a zone change).

### 5.4 Sweep run (mode `run`)

1. Take the lease (§2.8). If it is held, return `{ skipped: 'lease_held' }`. If the lease has been held more than 15 min past its `leaseUntil`, throw (CD-2).
2. `from = max(lastSlot, slotFloor(now − 24 h))`. For each slot in `slotsBetween(from, slotFloor(now))`, oldest first:
   - for each shard, query all pages;
   - for each user group, call the sender (D2, paced by the token bucket);
   - advance `lastSlot` to that slot.
   - Stop when the 240 s budget is spent (the remaining slots are left for the next run).
3. Release the lease. Log `SweepRun`. If `lastSlot < slotFloor(now − 15 min)`, throw `NotificationBacklogError` after the release.

### 5.5 Sender per user group (`sender.ts`)

1. Read the profile. If the user is not `active`, skip every entry (`USER_NOT_ACTIVE`).
2. Read the entries, occurrences, series and pets. Drop the entries that are expired or no longer pending.
3. Apply the per-entry checks of CL-18. The digest content is computed at send time (AP-22).
4. **In-app**: for each deliverable entry with `inapp` in its channels, call `writeNotification`.
5. **Email**: when at least one deliverable entry needs email, check the email-level conditions (`emailReminders`, suppression, a verified email, the allow-list, a configured sender). If one fails, write the marker `skipped` with its reason (no SES call). Otherwise follow the §2.4 marker protocol: render (FR/EN, with the digest section if any), call SES `SendEmail` (headers and tags per CL-19), and mark the marker `sent` with `sesMessageId`. On an SES error, the marker is `failed` and the entries' `attempts` grows by 1. The entries stay pending only while `attempts < 3` and the slot is ≤ 24 h old; after that they are `skipped: SES_ERROR`.
6. Set every processed entry to its terminal status (`REMOVE GSI2*`). For the digest, put the next Monday's entry.

**Test mode** (CL-28) runs steps 1 to 6 for the requested user and slots only. It returns `{ rendered: [{ subject, text, html, headers }] }` instead of calling SES, and records the marker as `skipped: TEST_CAPTURE`.

## 6. TTL

| Entity | TTL | Requirement |
|---|---|---|
| NotificationEntry, pending | `sendAtUtc + 30 d` (stale entries never processed after an outage of more than 24 h) | FR-107, NFR-020 |
| NotificationEntry, terminal | processed + 30 d | NFR-006 |
| SentMarker | `at + 30 d` | NFR-006 |
| Notification | 13 months | entity table, NFR-020 |
| ReminderSeries, ReminderOccurrence, CalendarFilter | none (with the pet or the account) | entity table |

Every reader treats `expiresAt <= now` as absent (`isExpired`).

## 7. Registry (`DATA_REGISTRY`) and GDPR flows

| Entity | location | exported | purge |
|---|---|---|---|
| `ReminderSeries`, `ReminderOccurrence` (existing) | pet-partition | true | `Query PET#<id>` (pet purge `partition` unit, account purge `pets` unit) |
| `NotificationEntry` (existing) | user-partition | false | pet purge `notifications` unit (`NE#<petId>#`); account deletion removes `GSI2*` first (002), then the account purge `user-partition` unit |
| `SentMarker` (existing) | user-partition | false | `Query USER#<sub>` |
| `Notification` (existing) | user-partition | true | `Query USER#<sub>` |
| **`CalendarFilter` (new)** | user-partition | **true** | `Query USER#<sub>` |
| `SweepWatermark` (existing) | global | false | none |

- **Export** (002 worker): series, occurrences (with `skipReason` and `notes`), notifications and the filter are already walked by the registry. 004 adds export fixture tests with 004 items. Entries and markers are not exported (operational state).
- **Account deletion** (002): `cancelUserNotifications` removes the `GSI2*` of every pending `NE#` item. The sender also skips users that are not active (US-011 re-run). The purge deletes everything.
- **Pet purge** (003): the `notifications` unit deletes `NE#<petId>#`, and the `partition` unit deletes `RSER#` and `OCC#` (with their GSI1 and LSI1 copies). 004 adds `pet-purge-worker.test.ts` cases with 004 items.
- **Retention** (NFR-020): entries and markers 30 days, notifications 13 months, reminders with the pet. PITR backups ≤ 35 days (prod).

## 8. Cross-slice contracts

- **005**:
  - creates `kind: 'dose'` course-series and booster reminders through `reminders/series.ts#createSeries`, with the same entries (FR-071, FR-072);
  - adds calendar item kinds `appointment` and `dose`;
  - consumes AP-18 through `reminders/agenda.ts` for the dashboard;
  - implements the FR-093 record save from `recordPrefill` and the "Open record" link for `sourceRecordId`.
- **007**: confirmed reminder proposals call `createSeries` (deterministic `Idempotency-Key` from `importId#proposalId`). It writes `import_ready` / `import_failed` notifications through `writeNotification`.
- **010**: travel deadline reminders through `createSeries` with `sourceTripId`; calendar kinds `trip` and `travel_deadline`; `travel_result_changed` notifications.
- **012 (web push)**: adds `webpush` to `channels` and a marker channel `webpush`, on the same sweep.
- **013 (ICS)**: reads AP-17 and the expansion with a feed token.

## 9. Review (T002, dynamodb-data-modeler)

_Pending T002._ Points to review:
1. Dev capacity of 004-A, AP-19 and AP-21 on GSI2 (3 WCU) and GSI1 (5 WCU), and whether the acceptance pacing (≥ 3 s per create) is enough. Decide whether to move capacity inside the 25/25 budget (for example GSI2 3 → 4 WCU, base 8 → 7) or to accept burst.
2. The `NotificationEntry` key change (D5) and the `S001` lead, against the global model §7 hot-partition analysis.
3. The deterministic time-ordered notification id (§2.5) against the `Id26` pattern and the export worker's existing `exportId` keys.
4. `notificationsReadBefore` semantics with the 13-month TTL.
5. Split (004-E) transaction bounds and the 50-override cap.
6. AP-17 page bounds and worst-case RCU for a month with 200 items. AP-22 per-user cost at the 5x month-12 Monday peak.
7. Write global data model **v1.6**: §4.1 entry SK, §4.1 `CalendarFilter`, §5 examples, §6 AP rows, §7 entry per occurrence × lead, §8 TTL, §17 open point #2 closed (D14).
