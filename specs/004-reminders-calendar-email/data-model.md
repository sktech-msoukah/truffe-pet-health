# Data model deltas: 004-reminders-calendar-email

> Version 1.2 · 2026-12-24 · Author: se-architect; reviewed and amended by dynamodb-data-modeler in T002 (findings in §9; amendments marked **(T002)**) and in T038 after the code review (decisions in §10; amendments marked **(T038)**). Global data model updated to **v1.6** (v1.2 adds attributes only, see §10.6).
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
| 10 | **(T002)** Review amendments: entry `outcomes`, `retrySlot` and the planned-`slot` guard; email retry by re-queue; marker `failed` only on an SES error answer; deterministic `at` for notification ids; counter consistency with `notificationsReadBefore`; reminder notifications carry `petId` and are deleted by the pet purge; `doneKey`; capacity columns recomputed. No key format change | §2-§7, §9 |
| 11 | **(T038)** Code-review decisions: `ReminderSeries.materialisedSeqs` (NS, exact override set, replaces the COUNT cap); `NotificationEntry.groupFailures` and the generalised `retrySlot` (a failing or unknown group is moved aside, the watermark never waits for one user); new skip reasons `SENDER_ERROR`, `SES_UNKNOWN`; the sender never delivers an entry queued in a future slot; late entries of a consumed marker are deferred, not lost. No key format change, no index, no capacity change | §10 |

`keys.ts` deltas (T003):
- `keys.notificationEntry(sub, occ, lead)` (no channel) and `keys.digestEntry(sub, mondayDate)`;
- `NotificationLead` gains `'SNOOZE'` and `leadSeg('SNOOZE') = 'S001'`, with `parseLeadSeg` as the inverse;
- `ENTITY_TYPES += 'CalendarFilter'` and `keys.calendarFilter(sub)` (`SK = CALFILTER`);
- `notificationIdAt(atIso, dedupeKey)`, which must pass the `Id26` pattern;
- `TTL_SECONDS.pendingEntry = 30 * 86_400`, counted from `sendAtUtc`;
- `DATA_REGISTRY.CalendarFilter`.

`keys.sentMarker(sub, slot, channel)` stays as it is. `keys.test.ts` covers every builder, including an `S001` round trip, a deterministic **series** id whose first character is above `7` (it must pass `Id26`, never a strict ULID check), and `notificationIdAt`: 26 characters, passes `Id26`, its first 10 characters decode to `atIso`, the same inputs give the same id, and a later `atIso` sorts after an earlier one. **(T002, F-03)** (A notification id always starts with a ULID time, so its first character is `0`-`7`; v1.0 put the "above 7" case on the wrong id.)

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
| `materialisedSeqs` | NS | **(T038, §10.1)** the seqs of the stored `OCC` items of this series with `currentSeq < seq < endsBeforeSeq` (overrides, any state). Absent when empty. Maintained in the same transaction as every write that changes that set; the calendar and the digest exclude them from the projection; `size()` is the CL-09 cap. Internal: stripped from the export |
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
| `doneKey` | S | **(T002, F-12)** set by "done": `base64url(sha256(sub + '#' + Idempotency-Key))[0..22]` (fixed size, the raw client key is never stored). A replay compares it (§4) |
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
| `reason` | S | when skipped: `NO_SENDER`, `NOT_ALLOW_LISTED`, `SUPPRESSED`, `EMAIL_DISABLED`, `FOLLOWUPS_DISABLED`, `NOT_PENDING`, `SNOOZED`, `PET_NOT_ACTIVE`, `USER_NOT_ACTIVE`, `EMAIL_UNVERIFIED`, `TOO_LATE`, `empty` (digest), `SES_ERROR`, `TEST_CAPTURE` (dev), **(T038)** `SENDER_ERROR` (the group kept failing, §10.2) and `SES_UNKNOWN` (the email outcome stayed unknown, never resent, §10.2) |
| `channels` | SS | `inapp` and/or `email` (from the series at planning time). Digest: `email` |
| `petId`, `occurrenceId` | S | `occurrenceId = <petId>.<seriesId>.<seq6>` |
| `localDate`, `localTime` | S | the local send date. `localTime` is set only for lead 0 on a timed item (the due time, OQ-4); otherwise the profile `sendTime` applies. Re-planning needs only the entry (§5.3) |
| `sendAtUtc`, `slot` | S | computed instant and its 5-min slot. **(T002, F-05)** `slot` is the **planned** slot: it names the email marker (`SENT#<slot>#email`) and the in-app dedupe key, and it is the guard of every sender write (§5.5). After an SES failure the entry is re-queued in a later slot through `GSI2PK` only; `slot` does not change |
| `retrySlot` | S | **(T002, F-05)** only while an email retry is queued: the slot in `GSI2PK` (≠ `slot`). **(T038)** also set while the entry is moved aside after a group failure or an unknown email outcome (§10.2). Invariant: the slot of `GSI2PK` is always `retrySlot ?? slot` |
| `groupFailures` | N | **(T038, §10.2)** how many times the sweep moved this entry aside because its user group threw. ≤ 3, then `skipped: SENDER_ERROR` |
| `outcomes` | M | **(T002, F-07)** per-channel result, for example `{ inapp: 'sent', email: 'skipped:NO_SENDER' }`. `status` is the entry's overall state (`sent` when at least one channel delivered). A retry run skips the channels already in `outcomes` |
| `computedWith` | M | `{ timeZone, sendTime }` used for `sendAtUtc` (the sender skips and re-plans an entry whose `computedWith` no longer matches the profile, R-1) |
| `attempts` | N | email send attempts (≤ 3, CL-18) |
| `sentAt` | S | when processed |
| `expiresAt` | N | pending: `sendAtUtc + 30 d` (**(T002)** recomputed whenever `sendAtUtc` changes, AP-21); terminal: processed + 30 d (TTL, NFR-006 debugging) |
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
  "expiresAt": 1798099200,
  "createdAt": "2026-11-20T10:00:00Z",
  "version": 1
}
```

(The shard value `2` in the example is illustrative; `slotShard(sub)` gives the real one. **(T002)** `expiresAt` corrected to `sendAtUtc + 30 d` = 2026-12-24T08:00:00Z; v1.0 had 7 days more.)

After processing: `status = sent | skipped`, `reason`, `outcomes`, `sentAt`, `REMOVE GSI2PK, GSI2SK, retrySlot`, `expiresAt = sentAt + 30 d`.

Key safety (T002): `NE#DIGEST#` cannot collide with a pet prefix `NE#<petId>#`. A `petId` has 26 Crockford characters, and `DIGEST` contains `I`, which is not in the Crockford alphabet. Lead segments sort as `F001 < F007 < L000 … L060 < S001`; no reader depends on that order.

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
  "expiresAt": 1798099241
}
```

Transitions:
- `PutItem` `state = sending` with `attribute_not_exists(PK)`.
- `sending → sent | skipped | failed`: unconditional update by the same run. **(T002, F-06)** `failed` only when SES **answered** with an error (throttling, 4xx, 5xx response). A timeout, a network error or any unknown outcome after the call leaves `sending`: the email may have been accepted, so it is never retried (the 15-minute rule below raises the alarm).
- `failed → sending`: `#state = :failed AND attempts < :three` (a later run, slot ≤ 24 h old).
- A `sending` marker older than 15 minutes is never taken over. The run logs `StuckSending` and ends with an error (CD-2 alarm). **(T038, §10.2)** The age is measured from `updatedAt ?? at` (a retry `failed → sending` restarts the clock, CR-04). A `sending` marker no longer holds the slot: the entries are moved aside until the marker is 15 minutes old, then finalised `skipped: SES_UNKNOWN` (the marker stays `sending` as evidence until its TTL).
- **(T002, F-06)** A marker in `sent` or `skipped` whose entries are still pending (a run crashed after SES and before the entry updates): the sender **finalises** the entries listed in `entrySks` (terminal status, `REMOVE GSI2*`) without calling SES.

**(T002, F-05) How a failed email is retried.** The sweep never queries a slot again once `lastSlot` has passed it, so an entry left pending in its original slot would never be read. On `failed`, the sender therefore re-queues each entry of the group: `SET attempts = attempts + 1, retrySlot = :r, GSI2PK = SLOT#<r>#<shard>, GSI2SK = <sub>#<SK>` with `#status = :pending AND #slot = :slot`, where `r = nextSlotAfter(now + 5 min × 2^(attempts − 1))` (about 10, then 15 minutes later). The run that reads the retry slot groups the entries by `(user, entry.slot)`, so a retried entry uses the marker of its **planned** slot (`failed → sending`) and is never merged with entries of another slot. After the third failure, or when `slot` is more than 24 h old, the entries become `skipped: SES_ERROR`. This keeps CL-18 ("retried at most 3 times within 24 h") without re-reading old slots.

### 2.5 Notification (`USER#<sub>` / `NOTIF#<notificationId>`), existing entity

`notificationId = ulidTime(at) + crockford(sha256(dedupeKey))[0..16]`: 26 Crockford characters, `Id26`. `at` is the slot instant for reminder notifications and the event time otherwise. `dedupeKey` is `<entrySK>#<slot>` for reminders, `export#<exportId>` for exports and `security#<action>#<eventId>` for security events. The SK therefore sorts by time (newest first with `ScanIndexForward=false`), and a retry rewrites the same key, which `attribute_not_exists(PK)` makes a no-op. The 002 export worker keeps its `exportId` (a ULID, already time-ordered) through `writeNotification` with `dedupeKey = export#<exportId>`.

**(T002, F-03) Rules for a deterministic id:**
- `at` must come from persisted or event data, **never from the clock at write time**, otherwise a retried write gets another time prefix and duplicates the notification. Reminder: `at = entry.slot` (the planned slot, not the run's slot). Export: `at = DataExport.readyAt` (written once by the conditional `pending → ready` transition and re-read on retry). Security events: the instant captured once by the request that also builds `eventId`.
- In the `writeNotification` transaction, a `ConditionalCheckFailed` on the `NOTIF` put means "already written": success, and the counter is not touched (the first commit already counted it).
- Legacy items: 002 wrote `NOTIF#<exportId>` with `type: 'export-ready'` (dev only; prod has no users). Readers accept them as they are (their id is a ULID, so they sort correctly) and map `export-ready` to the CL-17 type `export_ready`. No migration. A 002 export retried across the deploy could write one extra notification: accepted (dev only).
- **(T002, F-14)** Reminder notifications also carry a top-level `petId` (the pet purge deletes them, §7).
- **(T002, F-09)** The sender writes the in-app notifications of one user group in **one** `TransactWriteItems` (≤ 99 `NOTIF` puts + one `COUNTERS ADD unreadNotifications :n`), through `writeNotifications(sub, inputs[])`. If it is cancelled because one `NOTIF` already exists (a retried group), it falls back to one `writeNotification` per entry. That is `2n + 2` WCU instead of `4n`.

| Attribute | Notes |
|---|---|
| `type` | CL-17 list |
| `channel` | `inapp` |
| `read` | BOOL (**reserved: `#read`**) |
| `titleKey`, `params` | i18n key + values: ids, `dueDate`, `lead`, and the `petName` and `title` snapshot (the user's own data, shown in-app and exported) |
| `link` | in-app path, for example `/app/calendar?occurrence=<occurrenceId>` |
| `petId` | **(T002, F-14)** reminder types only: the pet, for the pet purge |
| `createdAt`, `expiresAt` | TTL 13 months (`TTL_SECONDS.notification`) |

```json
{
  "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60",
  "SK": "NOTIF#01M8693800Q3V8X1B6N9R2T5W7",
  "entityType": "Notification",
  "type": "reminder",
  "channel": "inapp",
  "read": false,
  "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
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
  "expiresAt": 1829721641
}
```

(T002) Example corrected: `01M8693800` is the ULID time of the slot 2026-11-24T08:00:00Z (v1.0 decoded to 2024), and `expiresAt` = `createdAt` + 396 days.

### 2.6 UserCounters (`USER#<sub>` / `COUNTERS`), existing

| Attribute | Writers in 004 |
|---|---|
| `unreadNotifications` | `writeNotification`: `ADD 1` in the same transaction as the `NOTIF` put. Mark one read: `ADD -1` in a transaction with the `NOTIF` update (`#read = :false`) and the condition `attribute_not_exists(notificationsReadBefore) OR notificationsReadBefore < :createdAt`. If only the counter condition fails, the item is already counted as read: the handler then does a plain `UpdateItem NOTIF SET #read = :true`. Mark all read: `SET unreadNotifications = :zero, notificationsReadBefore = :now`. Readers clamp the counter at 0 |
| `notificationsReadBefore` | new: ISO instant. Every `NOTIF` with `createdAt ≤` it is displayed as read (O(1) "mark all", no item loop) |
| `entityType` | `if_not_exists(entityType, 'UserCounters')` on every update (003 rule) |

**(T002, F-04) Counter and `notificationsReadBefore` consistency:**
- **Write vs "mark all"**: `writeNotification`'s `COUNTERS` update gets the condition `attribute_not_exists(notificationsReadBefore) OR notificationsReadBefore < :createdAt` with `ReturnValuesOnConditionCheckFailure: ALL_OLD`. If only that condition fails (a "mark all" committed with a later instant than this notification's `createdAt`), the helper retries once with `createdAt = max(now, notificationsReadBefore + 1 ms)`. `createdAt` is not part of the key (the id uses `at`), so the retry keeps the same id. Without this, the new notification would be shown as read while the counter counts it.
- **Clock skew** between Lambdas (milliseconds, NTP) can still let a notification written just before a "mark all" stay unread while the counter is 0. Accepted; the next "mark all" or the self-heal below fixes it.
- **TTL**: a notification left unread for 13 months is deleted by TTL without decrementing the counter, so for users who never open the centre the counter grows past what the list shows. **Self-heal** (no index, no job): when `GET /v1/notifications` serves a page with no `nextCursor` (it has seen the whole list), it computes the unread count of that list and, if it differs from the counter, writes `SET unreadNotifications = :actual` with `unreadNotifications = :seen`. "Mark all read" also resets it.
- `notificationsReadBefore` itself has no TTL and needs none: it is one instant, and expired notifications are absent for readers (`isExpired`) whatever their read state.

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
- **Advance**: `SET lastSlot = :slot, runAt = :now ADD #v :one` with `lastSlot = :old AND leaseOwner = :me` (**(T002)** first advance after the seed: `attribute_not_exists(lastSlot) AND leaseOwner = :me`). One write per slot.
- **Release**: `REMOVE leaseUntil` with `leaseOwner = :me`.
- **First run** (item absent): `lastSlot = slotFloor(now) − 1 slot` (no back-fill; global model §15 seeds rule). **(T038, CR-03)** The seed is persisted by the lease update (`SET …, lastSlot = if_not_exists(lastSlot, :seed)`), so `advance` always uses `lastSlot = :old AND leaseOwner = :me` and the `attribute_not_exists(lastSlot)` branch goes.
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

Capacity notes are for dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6/5, GSI2 3/3). Transactions cost 2 WCU per item and per started KB. LSI copies use base WCU, GSI copies use the GSI's WCU. `RSER` and `OCC` both have GSI1 keys (ALL projection), so each of their writes also writes GSI1. Each entry write also writes GSI2 (KEYS_ONLY, ≈ 0.3 KB). **(T002, F-01)** Further rules used below: a `ConditionCheck` in a transaction is charged like a write (2 WCU per started KB); an update that **changes** an index key costs 2 index writes (delete + put); an update of any attribute of an item that carries GSI1 keys rewrites its GSI1 copy (projection ALL) and its LSI1 copy. Item sizes: `META` 1-3 KB (up to ≈ 8 KB with long notes), `RSER` ≈ 1 KB, `OCC` ≈ 0.8 KB, entry ≈ 0.7 KB, `NOTIF` ≈ 0.6 KB, `COUNTERS` < 1 KB. Index copies are assumed to be standard (non-transactional) writes; the acceptance run records `ReturnConsumedCapacity: INDEXES` on create and done to confirm (003 rule). Dev burst: up to 300 s of unused capacity per table and index (GSI2 ≈ 900 WCU, GSI1 ≈ 1,500, base ≈ 2,400 when idle), not guaranteed.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| 004-A | create series | `loadOwnedPet` (AP-08), then `TransactWriteItems` [ConditionCheck `PET#<petId>/META` `ownerId = :sub AND #status = :active`, Put `RSER` `attribute_not_exists(PK)`, Put `OCC#…#000001` `attribute_not_exists(PK)`], then `BatchWriteItem` of ≤ 9 entries (≤ 7 leads + `F001` + `F007`; past leads dropped) | base + LSI1 + GSI1 + GSI2 | M · SC | **(T002)** transaction ≈ 7-13 base (ConditionCheck `META` 2-6, `RSER` 2, `OCC` 2 + LSI1 1) + 2 GSI1; entries ≤ 9 base + ≤ 9 GSI2. Total ≈ 16-22 base, 2 GSI1, 9 GSI2: one create uses ≈ 2-3 s of base and 3 s of GSI2 capacity, so sustained creates are bounded at ≈ 1 per 3 s by GSI2 (burst absorbs a series of ≈ 100) |
| AP-16 | series of a pet / active series of a user | `Query PK=PET#<petId>, begins_with(SK, 'RSER#')` / `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'RSER#')` | base / GSI1 | H · EC | ≤ 100 items |
| AP-17 | calendar `[from, to]` | in parallel: (1) `Query GSI1 USER#<sub> BETWEEN 'AGD#P#<from>' AND 'AGD#P#<to>#~'`, (2) same with `AGD#H#`, (3) `Query GSI1 begins_with 'RSER#'` (expansion), (4) `Query GSI1 begins_with 'PET#active#'` (active pets, colours, names). Pet and category filters in memory; items of non-active pets dropped. Pages bounded (≤ 5 per query) | GSI1 | VH · EC | **(T002, F-10)** typical month (2 pets, 6 series): (1)+(2) ≈ 20 items, (3) ≈ 6 series, (4) 2 pets ≈ 30 KB ≈ 4 GSI1 RCU. 200 materialised items × 0.8 KB + 100 series × 1 KB + 20 pets × 2 KB ≈ 300 KB ≈ 38 GSI1 RCU (6 s of dev GSI1 read capacity, burst). Worst case with 2,000-character notes on every item (GSI1 projects ALL, so notes are read too) ≈ 2 MB ≈ 250 RCU in 2-3 pages, within the 5-page bound. Accepted: user-paced, prod on-demand |
| 004-B | get occurrence | `GetItem OCC` (SC) + `GetItem RSER` (SC) (`BatchGetItem` with `ConsistentRead`) | base | H · SC | 2 RCU |
| AP-19 | done / skip | `TransactWriteItems` [Update `OCC` `#state = :pending AND #version = :v` (→ `done`/`skipped`, `GSI1SK` `AGD#H#…`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put next `OCC` `attribute_not_exists(PK)` (absent if the series ends; if an override already holds that seq, a ConditionCheck `attribute_exists(PK) AND #state = :pending` replaces the Put), Update `RSER` `#version = :v` (`currentSeq`, anchor, `state`, `REMOVE GSI1*` when ended), ConditionCheck `META` active], then entry replacement (`BatchWriteItem` delete of the **pending** entries of the closed occurrence (`Query begins_with NE#<petId>#<seriesId>#<seq6>#`, filter pending; terminal ones stay for their TTL) + put ≤ 9 for the next one) | base + LSI1 + GSI1 + GSI2 | M · SC | **(T002)** transaction ≈ 10-16 base (`META` check 2-6, `OCC` update 2 + LSI1 1, next `OCC` 2 + LSI1 1, `RSER` 2-4) + 4 GSI1 (the `OCC` key change `AGD#P` → `AGD#H` is a delete + put, next `OCC` 1, `RSER` 1) + entries ≤ 18 base and ≤ 18 GSI2 (typically 2-3 deletes + ≤ 9 puts) |
| 004-C | snooze / unsnooze | **(T002, F-13)** the handler checks `seq = RSER.currentSeq` on the 004-B strongly consistent read; then `UpdateItem OCC SET snoozedUntil` with `#state = :pending AND #version = :v` (the item has no `currentSeq`; a pending occurrence stays current until it is closed, so the state condition makes the check race-free), then entry replacement (`S001` overwrites the previous wake-up: same SK) | base + LSI1 + GSI1 + GSI2 | L · SC | 2 base (+ LSI1) + 1 GSI1 + ≤ 20 GSI2 |
| 004-D | reschedule / edit `this` | materialised: `UpdateItem OCC` (`#version = :v AND #state = :pending`, rewrite `LSI1SK`, `GSI1SK`, `overrides`); projected: `PutItem OCC` `attribute_not_exists(PK)` with the override; entries replaced when it is the current occurrence | base + LSI1 + GSI1 (+ GSI2) | M · SC | 2-4 base + 1 GSI1 (+ ≤ 20 GSI2) |
| 004-E | edit `following` (split) | `TransactWriteItems` [Update old `RSER` (`#version = :v`; `endsBeforeSeq`; `state = ended` + `REMOVE GSI1*` when no pending occurrence remains before the split), Put new `RSER` `attribute_not_exists(PK)`, Put new `OCC#<newSeries>#000001`, Delete the old pending `OCC` at seq ≥ split (when materialised), Delete each old override at seq > split (≤ 50, CL-09), **(T002)** ConditionCheck `META` active], then entries of both series replaced | base + LSI1 + GSI1 + GSI2 | L · SC | ≤ 55 items. Typical 5 items ≈ 10-14 base + 4 GSI1. **(T002, F-11)** worst case (50 overrides) ≈ 110 base + 50 LSI1 + ≈ 55 GSI1 in one request: ≈ 20 s of base and 11 s of GSI1 capacity, so it needs burst in dev (a throttled transaction fails as a whole and is retried by the bounded retry, then 503). Accepted: L frequency, prod on-demand |
| 004-F | cancel series | Update `RSER` (`#version = :v`, `state = cancelled`, `REMOVE GSI1PK, GSI1SK`); **(T002, F-13)** `Query PK=PET#<petId>, SK BETWEEN 'OCC#<seriesId>#<currentSeq6>' AND 'OCC#<seriesId>#999999'` `FilterExpression #state = :pending` (pending items are the current one and later overrides only, so history is not read) → `UpdateItem` each (`#state = :pending`, `→ cancelled`, `AGD#H#`); `Query PK=USER#<sub>, begins_with(SK, 'NE#<petId>#<seriesId>#')` → `BatchWriteItem` deletes. The `RSER` update commits first (version check); a crash leaves the rest, and a retried cancel on a `cancelled` series re-runs the occurrence and entry steps before answering 200 (idempotent). The sender also checks the series state (§5.5) | base + GSI1 + GSI2 | L · SC | ≤ 3 occurrences + ≤ 10 entries typical |
| 004-G | delete series | `Query PET#<petId> begins_with 'OCC#<seriesId>#'` (all pages) + `RSER` → `BatchWriteItem` deletes (≤ 1,000 items in the request budget, then 202); entries as 004-F; **(T002)** `RSER` is deleted **last**, so a retried `DELETE` still finds the series | base + LSI1 + GSI1 + GSI2 | L · SC | ≈ 2 base (item + LSI1) + 1 GSI1 per occurrence. **(T002, F-11)** in dev the 10 s request handles ≈ 40 occurrences at 8 WCU/s (≈ 600 with full burst) before answering 202; reminder series have few occurrences (one per completion), dose series (005) are the large ones |
| 004-H | pet becomes inactive (FR-099 listener) | `Query PET#<petId> begins_with 'RSER#'` `FilterExpression #state = :active` → 004-F per series; then `Query USER#<sub> begins_with 'NE#<petId>#'` → `BatchWriteItem` deletes | base + GSI1 + GSI2 | L · SC | per pet ≤ 20 series |
| AP-20 | sweep | per slot in `(max(lastSlot, now − 24 h), slotFloor(now)]` × shard 0-3: `Query GSI2 GSI2PK=SLOT#<slot>#<shard>` (KEYS_ONLY, paginated). Entries grouped by the `<sub>#` prefix of `GSI2SK`. Watermark lease and advance on `SYS#JOBS` | GSI2 + base | J every 5 min · EC | idle: 4 queries ≈ 2 RCU per run. **(T002, F-05)** catch-up after a long dev outage: 288 slots × 4 shards ≈ 1,150 queries ≈ 580 GSI2 RCU against 3 RCU/s, so a 24 h catch-up spans 2-4 runs (bounded by the 240 s budget; the watermark advances per slot). Peak: §9 F-05 |
| 004-I | sender per user group | `GetItem PROFILE` (SC: status, `timeZone`, language, `notify`, `emailDeliveryStatus`); `BatchGetItem` of the entries (SC), their `OCC`, `RSER` and pet `META` (SC); `AdminGetUser` (email, `email_verified`); marker `PutItem`/`UpdateItem`; per entry `UpdateItem` (`#status = :pending` → terminal, `REMOVE GSI2*`); in-app: one grouped `TransactWriteItems` [≤ 99 Put `NOTIF` `attribute_not_exists(PK)`, Update `COUNTERS ADD :n`] (§2.5, T002 F-09); every entry write is conditioned on `#status = :pending AND #slot = :slot` (T002 F-08); digest: AP-22 | base + GSI2 | J · SC | **(T002)** per user with 3 entries: ≈ 13 RCU (`PROFILE` 1, entries 3, `OCC` 3, `RSER` 3, `META` ≤ 3, all SC) + ≈ 13 base WCU (marker 2, entries 3, grouped notifications 8) + 3 GSI2 |
| AP-21 | re-plan a user (`timeZone`, `sendTime`) | `Query PK=USER#<sub>, begins_with(SK, 'NE#')` `FilterExpression #status = :pending` (≤ 200), recompute each from `localDate`/`localTime` (§5.3), `UpdateItem` each (`#status = :pending`: `SET sendAtUtc, slot, GSI2PK, GSI2SK, computedWith, expiresAt`), **(T002)** nearest new send time first, within the 5-s budget (the rest is re-planned lazily, §5.3) | base + GSI2 | L · SC | **(T002, F-02)** ≤ 200 base + **≤ 400 GSI2** WCU (each update moves the GSI2 key: delete + put). A typical user (15-30 pending entries) needs 30-60 GSI2 WCU: 10-20 s of dev GSI2 capacity without burst, instant with burst. 200 entries exceed the 5-s budget in dev unless burst is available (R-1) |
| AP-22 | digest | `DIGEST` entry in the AP-20 slot. Content: `Query GSI1 USER#<sub> BETWEEN 'AGD#P#' AND 'AGD#P#<today+7>#~'` (pending up to today + 7, overdue included) + `Query GSI1 begins_with 'RSER#'` for projected occurrences in the window + active pets; next Monday's entry `PutItem` (deterministic SK, `attribute_not_exists(PK)`) | GSI1 + GSI2 | J weekly · EC | ≈ 3-6 GSI1 RCU per user |
| AP-23 | notification centre | `Query PK=USER#<sub>, begins_with(SK, 'NOTIF#'), ScanIndexForward=false, Limit 20` + signed cursor; `read` displayed as `item.read OR createdAt <= COUNTERS.notificationsReadBefore`; unread count: `GetItem COUNTERS` projection `#u, #rb` | base | H · EC | ≤ 2 RCU per page |
| 004-J | mark read | ids (≤ 50): per id the §2.6 transaction; all: one `UpdateItem COUNTERS` | base | M · SC | ≤ 50 × 4 WCU / 1 WCU. **(T002)** optional optimisation for T018: read `COUNTERS` and the ids first, then one transaction [≤ 50 Update `NOTIF` `#read = :false`, Update `COUNTERS ADD -n`] (≈ 2n + 2 WCU), falling back to per-id transactions when it is cancelled |
| 004-K | calendar filter | `GetItem USER#<sub>/CALFILTER` / `PutItem` | base | M | 1 |
| AP-24 | suppression state | `GetItem PROFILE` (sender, session) | base | M · SC | 1 |
| 004-L | SES event → user | `Query GSI2 GSI2PK=EMAIL#<emailHmac>` (KEYS_ONLY → `PK = USER#<sub>`), then `UpdateItem PROFILE` (§2.9) | GSI2 + base | L · EC | 1 + 1 |
| 004-M | unsubscribe | `GetItem PROFILE` (SC, `#notify`, `#v`), `UpdateItem` (§2.9) | base | L · SC | 1 + 1 |

No `Scan`, no new index, no capacity change. **Reserved words** (D16): every expression uses `#placeholders` for all attribute names. Unit tests assert this with `expectAllCommandsSafe`, at least for `state`, `status`, `name`, `timeZone`, `read`, `kind`, `channels`, `version` and `count`, and **(T002)** also `at`, `type`, `slot`, `reason` and `link` (T010 checks each against the official list).

## 4. Transactions and conflicts

- **Sizes**: create 3, done/skip ≤ 4, split ≤ 55 (≤ 50 overrides + 4 + the `META` check, CL-09), mark-read 2, `writeNotification` 2, grouped sender notifications ≤ 100 (≤ 99 puts + `COUNTERS`). All within 100 items and 4 MB.
- **(T002, F-11) Override cap**: the 50-override bound of CL-09 is enforced when an override is **created** (edit `this`, reschedule or skip of a projected occurrence): `Query PK=PET#<petId>, SK BETWEEN 'OCC#<seriesId>#<currentSeq + 1, 6 digits>' AND 'OCC#<seriesId>#999999'`, `Select: COUNT`; ≥ 50 → issue `too_many_overrides`. The split then always fits in one transaction. **(T038, §10.1, CR-08)** Superseded: the cap is the condition `attribute_not_exists(materialisedSeqs) OR size(materialisedSeqs) < :cap` on the series `Update` inside the materialise transaction, so it is exact under concurrency and the COUNT query is removed.
- **Condition failures** (003 D4) go only through `platform/ddb-errors.ts` (`cancellationReasons`, `conditionFailedItem`). The mapper reads every reason code first:
  - `TransactionConflict`, `ThrottlingError` and `ProvisionedThroughputExceeded`: bounded retry (3 attempts, jittered), then 503. **Never** 404 or 409.
  - `META` ConditionCheck failed: owner mismatch or missing → 404; status not active → 409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`.
  - `RSER` create failed with an item of the same owner → replay (200). **(T002)** This reason wins over every other one (like the 003 F-10 rule): a replay after the pet was archived still answers 200 with the existing series.
  - `OCC` update failed and the old item has `state ≠ pending` → 409 `VERSION_CONFLICT` with the current occurrence (the double-tap case). A version mismatch while pending → 409 `VERSION_CONFLICT`.
  - Next `OCC` put failed (it already exists): read it. If it is a pending override of that seq, the transaction is rebuilt with the ConditionCheck variant (once).
  - `RSER` update version failed → 409 `VERSION_CONFLICT` with the current series.
- **Idempotency-Key** on `POST /v1/reminders` and `POST /v1/occurrences/{id}/done`. Done: the key is stored on the closed occurrence (`doneKey`). A replay with the same key on a `done` occurrence answers 200 with the same `next` (read back) and `Idempotent-Replay: true`. A different key gets 409. (T002) `doneKey` is the hashed form of §2.2, compared in constant time.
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

**(T002, F-02) Lazy re-plan** (entries the AP-21 request budget did not reach, R-1): the sender finds them in their old slot with a `computedWith` that no longer matches the profile. It recomputes the slot: if the new slot is in the future, it moves the entry there (`#status = :pending AND #slot = :slot`); if the new slot is in the past but within 24 h (the send time moved earlier), it delivers the entry in this run, like an FR-107 catch-up; otherwise `skipped: TOO_LATE`. Because AP-21 handles the nearest send times first, the lazy path only sees far-future entries in practice.

### 5.4 Sweep run (mode `run`)

1. Take the lease (§2.8). If it is held, return `{ skipped: 'lease_held' }`, **(T002)** after the backlog check of step 3 on the same item (`ReturnValuesOnConditionCheckFailure: ALL_OLD` gives `lastSlot`): a sweep that keeps failing inside its lease still alarms. (v1.0 said "held more than 15 min past its `leaseUntil`", which cannot happen: a lease past `leaseUntil` is free, and the lease lasts 270 s.)
2. `from = max(lastSlot, slotFloor(now − 24 h))`. For each slot in `slotsBetween(from, slotFloor(now))`, oldest first:
   - for each shard, query all pages; **(T002, F-05)** GSI2 returns a shard sorted by `<sub>#`, but a page boundary can split one user's entries: the sweep keeps the last group of a page open and merges it with the start of the next page before calling the sender (FR-102: one email per user and slot);
   - for each user group, call the sender (D2, paced by the token bucket). **(T002, F-09)** groups without email (in-app only, no sender, skipped) still go through a second bucket (`SWEEP_GROUPS_PER_SECOND`, dev 1, prod 20), so the 09:00 slot never sends a write burst beyond what dev capacity and the prod on-demand maximum (1,000 WRU/s) allow;
   - advance `lastSlot` to that slot.
   - Stop when the 240 s budget is spent (the remaining slots are left for the next run). **(T002)** Stopping in the middle of a slot is safe: `lastSlot` stays on the previous slot, the processed entries have lost their `GSI2*` (a stale eventually consistent read of them is dropped by the sender's SC re-read), and their markers exist.
3. Release the lease. Log `SweepRun`. If `lastSlot < slotFloor(now − 15 min)`, throw `NotificationBacklogError` after the release.

**(T038, §10.2, CR-02)** A slot is no longer held by one user: a group that throws is moved aside (`groupFailures`, re-queue 10 minutes later, `SENDER_ERROR` after 3), and a group whose email outcome is unknown is moved aside by the sender until its marker is 15 minutes old. The slot is held only when the circuit breaker opens (3 consecutive failing groups: a systemic outage) or when moving a group aside fails.

### 5.5 Sender per user group (`sender.ts`)

1. Read the profile. If the user is not `active`, skip every entry (`USER_NOT_ACTIVE`).
2. Read the entries, occurrences, series and pets. Drop the entries that are expired or no longer pending. **(T038, §10.3, CR-05)** Leave untouched (no write) the entries whose queue slot `retrySlot ?? slot` is after `slotFloor(now)`: they were moved to a future slot after the sweep's eventually consistent read and are delivered there. **(T002)** Sub-group the entries by their planned `slot` (a retried entry keeps its own, §2.4). Entries whose series is not `active` are skipped `NOT_PENDING` (a cancel that crashed before its occurrence step, 004-F).
3. Apply the per-entry checks of CL-18. The digest content is computed at send time (AP-22).
4. **In-app**: for each deliverable entry with `inapp` in its channels, call `writeNotification`.
5. **Email**: when at least one deliverable entry needs email, check the email-level conditions (`emailReminders`, suppression, a verified email, the allow-list, a configured sender). If one fails, write the marker `skipped` with its reason (no SES call). Otherwise follow the §2.4 marker protocol: render (FR/EN, with the digest section if any), call SES `SendEmail` (headers and tags per CL-19), and mark the marker `sent` with `sesMessageId`. On an SES error, the marker is `failed` and the entries' `attempts` grows by 1. The entries stay pending only while `attempts < 3` and the slot is ≤ 24 h old; after that they are `skipped: SES_ERROR`.
6. Set every processed entry to its terminal status (`REMOVE GSI2*`). For the digest, put the next Monday's entry.

**(T002, F-08) Guard on every sender write to an entry**: `#status = :pending AND #slot = :slot` (the `slot` read in step 2). `replaceEntries` and AP-21 overwrite entries with deterministic keys, so without this guard a sender that read the old plan could mark the **new** plan of the same occurrence × lead as sent, and it would never be delivered. A failed guard means the entry was re-planned between the step-2 read and the write: the sender leaves it, and the new plan is delivered at its own slot. The in-app notification of the old plan may already exist (step 4 runs before step 6); accepted, because the race window is the few seconds of one group.

**(T002, F-07) Retry runs** skip the channels already recorded in `outcomes` (the in-app notification exists; a repeated `writeNotification` would be a no-op anyway).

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
| `Notification` (existing) | user-partition | true | `Query USER#<sub>`; **(T002, F-14)** pet purge: reminder notifications of the pet (`petId`) |
| **`CalendarFilter` (new)** | user-partition | **true** | `Query USER#<sub>` |
| `SweepWatermark` (existing) | global | false | none |

- **Export** (002 worker): series, occurrences (with `skipReason` and `notes`), notifications and the filter are already walked by the registry. 004 adds export fixture tests with 004 items. Entries and markers are not exported (operational state).
- **Account deletion** (002): `cancelUserNotifications` removes the `GSI2*` of every pending `NE#` item. The sender also skips users that are not active (US-011 re-run). The purge deletes everything.
- **Pet purge** (003): the `notifications` unit deletes `NE#<petId>#`, and the `partition` unit deletes `RSER#` and `OCC#` (with their GSI1 and LSI1 copies). 004 adds `pet-purge-worker.test.ts` cases with 004 items.
- **(T002, F-14) Reminder notifications of a deleted pet**: a reminder `Notification` holds the pet name and the reminder title (snapshot), and its key does not contain the `petId`, so the v1.0 units left it for up to 13 months, and the export kept it, after FR-055 "delete its reminders". The `notifications` unit also runs `Query PK=USER#<sub>, begins_with(SK, 'NOTIF#')` with `FilterExpression #petId = :petId` (paginated, a few hundred items at most, once per pet deletion) and deletes the hits in `TransactWriteItems` of ≤ 25 deletes + one `COUNTERS ADD unreadNotifications -<k>`, where `k` counts the hits shown as unread (`read = false` and `createdAt > notificationsReadBefore`); readers clamp at 0. This changes `pet-purge-worker.ts` (003 code): owner task T011 or T019 (the orchestrator assigns it). Archiving a pet (FR-099) keeps its notifications.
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

**Verdict: CHANGES, applied in this document (marked (T002)) and in the global model v1.6.** There is no blocking design issue. There is no new table, index, capacity, stream or TTL setting, no `Scan` and no PartiQL. Every read is a `GetItem`, `BatchGetItem` or `Query` on a documented key, and every transaction is ≤ 100 items. Two findings were correctness bugs in the v1.0 text (F-05 failed-email retries could never run, F-08 a re-planned entry could be marked sent without being delivered), and one was a GDPR coverage gap (F-14). **No `keys.ts` key format changes**, so T003 stands as written; only the wording of one `keys.test.ts` case changes (F-03). One owner proposal (P-1, optional) is at the end.

Reviewed against: global model v1.5 (§3, §4, §6, §7, §11, §13), 003 data model §4 and review F-02/F-10/F-12, 002 registry (`DATA_REGISTRY`, `walkRegistry`, `cancelUserNotifications`), `packages/shared/src/model/keys.ts` (slots, shards, `sendSlot`, `TTL_SECONDS`), `infra/lib/stacks/data-stack.ts` (dev 11/8 base, 6/5 GSI1, 3/3 GSI2), spec CL-03 to CL-28 and plan D2 to D7.

### 9.1 Findings

| # | Area | Finding | Severity | Resolution |
|---|---|---|---|---|
| F-01 | capacity method | v1.0 ignored three costs: a `ConditionCheck` in a transaction is charged as a write, a changed index key is a delete + put on the index, and every attribute update of an item with GSI1 keys rewrites its GSI1 copy (and LSI1 copy) | medium | rules stated in the §3 preamble, columns recomputed |
| F-02 | AP-21 re-plan | each update moves the GSI2 key, so it costs **2** GSI2 writes: ≤ 400 GSI2 WCU for 200 entries, not 200. At 3 WCU/s that is 130 s without burst, far beyond the 5-s budget. The lazy path then had a gap: an entry whose send time moved **earlier** was found at its old (later) slot and skipped `TOO_LATE`, so a notification was lost | medium | AP-21 handles the nearest send times first and sets `expiresAt`; lazy re-plan delivers within 24 h instead of skipping (§5.3). Typical users (15-30 entries) fit with burst. P-1 is the capacity alternative |
| F-03 | notification id | (a) `keys.test.ts` asked for a notification id "whose first character is above 7": impossible with a ULID-time prefix (first character `0`-`7` until year 10889). The case belongs to the deterministic series id. (b) The id is deterministic only if `at` is: for exports and security events v1.0 said "the event time", which a retried writer could take from the clock. (c) The example SK decoded to 2024 | medium | §1 test wording; §2.5 rules (`at` = `entry.slot`, `DataExport.readyAt`, the instant captured with `eventId`); a `NOTIF` condition failure is success; example fixed. `Id26` check: 26 Crockford characters, OK; 80 hash bits make collisions negligible. Existing 002 items `NOTIF#<exportId>` (`export-ready`) are readable as they are |
| F-04 | `notificationsReadBefore` | (a) a notification committed just after a "mark all" whose instant is later than its `createdAt` was shown as read while the counter counted it; (b) TTL deletes unread notifications after 13 months without decrementing, so the counter grows past the list for users who never open the centre | medium | (a) `COUNTERS` condition `readBefore < :createdAt` + one retry with a later `createdAt` (not a key attribute); (b) self-heal on a complete list page + "mark all" reset (§2.6). No job, no index. Skew of a few ms accepted |
| F-05 | sweep retries and grouping | (a) **Bug**: a `failed` email left its entries pending in their original slot, but the sweep never re-reads a slot behind `lastSlot`, so the "≤ 3 retries within 24 h" of CL-18 could never run. (b) A GSI2 page boundary can split one user's entries into two groups, so two emails. (c) Catch-up after a 24 h dev outage is ≈ 1,150 queries ≈ 580 GSI2 RCU against 3 RCU/s | high (a), medium (b), low (c) | (a) re-queue to a later slot through `GSI2PK` only, keeping `slot`, with the planned slot's marker (§2.4); (b) the open last group is merged with the next page (§5.4); (c) bounded by the 240 s budget, 2-4 runs |
| F-06 | marker state | `failed` must mean that SES **answered** with an error. A timeout after the call may have sent the email, and a retry would break NFR-006. A crash after SES and before the entry updates left `sent` markers with pending entries, and nothing finalised them | high | `failed` only on an SES error response, else the marker stays `sending` (alarm, never resent); finalise from `entrySks` (§2.4) |
| F-07 | entry outcome | one `status` for two channels could not record "in-app delivered, email skipped" (FR-102 evidence, NFR-006 debugging), and a retry would redo the in-app write | low | `outcomes` map (§2.3), retries skip delivered channels |
| F-08 | entry overwrite race | `replaceEntries` and AP-21 rewrite deterministic keys. The v1.0 sender update (`#status = :pending`) could mark the **new** plan as sent, and it would never be delivered | high | every sender write is guarded by `#status = :pending AND #slot = :slot` (§5.5) |
| F-09 | sender write cost and pacing | per-entry notification transactions cost 4 WCU each; groups without email were not paced at all (dev 8 base WCU, prod maximum 1,000 WRU/s) | low | grouped `writeNotifications` (2n + 2 WCU), `SWEEP_GROUPS_PER_SECOND` (dev 1, prod 20) (§2.5, §5.4) |
| F-10 | AP-17 calendar | v1.0's "200 items × 0.6 KB" omitted the series and pets queries and GSI1's ALL projection of notes | low | recomputed: typical ≈ 4 GSI1 RCU, 200 items ≈ 38, worst case with notes ≈ 250 in 2-3 pages (≤ 5-page bound holds). Accepted. A `ProjectionExpression` does not reduce RCU; a slimmer GSI1 projection is impossible without a new index (not proposed) |
| F-11 | split, delete | split worst case (50 overrides) ≈ 110 base + 55 GSI1 WCU in one transaction: needs burst in dev. Nothing enforced the 50-override cap at override creation, so a split could exceed it. `DELETE` of a large series handles ≈ 40 occurrences per request in dev without burst | medium | `META` ConditionCheck added (55 items); the cap is enforced at override creation with a `COUNT` query (§4); `RSER` deleted last; capacity documented |
| F-12 | done replay | `doneKey` was used (§4) but not in the attribute table | low | added, hashed (§2.2) |
| F-13 | 004-C, 004-F | 004-C had a condition on `currentSeq`, which the `OCC` item does not hold. 004-F read the whole occurrence history to find the pending ones and could leave pending occurrences of a cancelled series after a crash | low | 004-C: SC read check + state condition (race-free); 004-F: `BETWEEN currentSeq…999999`, idempotent re-run, and the sender checks the series state |
| F-14 | purge and export coverage | reminder `Notification` items keep the pet name and the reminder title, and their key has no `petId`. v1.0 kept them for 13 months, and exported them, after a pet deletion (FR-055 "delete its reminders") | medium (GDPR) | top-level `petId` on reminder notifications; the pet purge `notifications` unit deletes them with a counter adjustment (§7). Needs a change in `pet-purge-worker.ts` (003 code), see 9.4 |
| F-15 | hot partitions | see 9.2: no hot partition at month 12 or at 5x; the 4 shards are more than enough | ok | none |
| F-16 | item sizes, TTL, registry | every 004 item is ≤ 10 KB (`RSER`/`OCC` with 2,000-character notes in 4-byte characters ≈ 9 KB; `SentMarker.entrySks` ≈ 80 bytes per entry, ≤ 8 KB for 100 entries). TTLs: entries pending `sendAtUtc + 30 d` (now also on re-plan) / terminal + 30 d, markers + 30 d, notifications 396 d, none on series, occurrences or filter. Registry: `CalendarFilter` new (user-partition, exported, purged with `USER#`); `NotificationEntry` and `SentMarker` not exported; the export walk covers `RSER`/`OCC` through the pet partitions (found through `PET#` GSI1 items, so ended series without GSI1 keys are included); account deletion `cancelUserNotifications` works unchanged with the new SK (prefix `NE#`). TTL values of the three examples were wrong and are corrected | ok | examples fixed |

LSI and GSI use: LSI1 (`OCC#<dueDate>#…`) is maintained on every occurrence write (+1 base WCU) but no 004 route reads it. It serves 005 AP-15 (doses by date in a pet), so it is kept. LSI2 is not used by 004. GSI1 serves AP-16, AP-17 and AP-22, GSI2 the slots (AP-20) and the `EMAIL#` lookup of `ses-events` (004-L, the first reader of that key). No access pattern needs a new index.

### 9.2 Sweep peak and hot partitions

Month 12 (2,000 MAU, ≈ 1,000 emails in the 09:00 Paris slot), prod on-demand:
- **Slot read**: ≈ 1,500 entries (≈ 1.5 per user) in `SLOT#<08:00>#0..3`, ≈ 375 keys per shard × ≈ 0.35 KB ≈ 130 KB: one page per shard, ≈ 16 RRU each, ≈ 66 RRU per run.
- **Sender**: 1,000 groups at 10 emails/s ≈ 100 s. Per group ≈ 13 RRU + 13 WRU base + 1.5 GSI2, so ≈ 130 RRU/s and ≈ 130 WRU/s spread over 1,000 different user partitions, plus ≈ 15 WRU/s on GSI2 (≈ 4 per shard partition). The partition limits are 3,000 RCU and 1,000 WCU per second. The prod guard is 1,000 WRU/s per table and index. No hot partition.
- **5x (NFR-008)**: ≈ 7,500 entries, ≈ 1,875 per shard ≈ 650 KB (still one page). 5,000 groups ≈ 500 s, so the slot spans 2-3 runs (R-4, watermark per slot, safe mid-slot stop). The per-second rates do not grow, because sending is paced. Monday digest: ≈ 3-6 GSI1 RRU per digest user on that user's own GSI1 partition, ≈ 60 RRU/s at 10 groups/s.
- **Cost** (eu-west-1 on-demand list prices to verify): ≈ 13,000 WRU + 14,000 RRU per peak slot ≈ USD 0.01. Plan's USD 0.30-0.60 per month at month 12 holds.
- **Dev** (8 base / 3 GSI2 WCU): the same peak would need ≈ 13,000 base WCU, about 27 minutes of dev capacity. Dev has ≈ 20 users (≈ 260 base WCU per busy slot, absorbed by burst at 1 group/s), so dev must never be load-tested at prod volume. Acceptance suites stay at a few users and pace creates at **≥ 3 s** (GSI2-bound, F-01: 9 entries per create at 3 WCU/s), which is at the limit and works because burst refills between suites. **≥ 4 s** is safer if the acceptance run shows throttling.
- **Watermark** `SYS#JOBS`: one write per slot and one lease write per run, trivial.

### 9.3 Proposal for the owner (cost or capacity decision, not applied)

| # | Proposal | Cost | Recommendation |
|---|---|---|---|
| **P-1** | Re-allocate the dev provisioned **write** capacity within the 25 free units: audit base/GSI1/GSI2 W 3/3/3 → **2/2/2**, main base W 8 → **10**, main GSI2 W 3 → **4** (GSI1 stays 5; total 25; read capacity unchanged). This gives +25 % on base and +33 % on GSI2 for 004-A, AP-19 and AP-21, and lowers the audit table to about 2 entries/s sustained (with burst above). It is a `data-stack.ts` + `infra/config/dev.ts` change, applied in place without data movement | USD 0 (still inside the always-free 25 WCU). Throughput decreases are limited per day by DynamoDB, which is irrelevant here | **Not now.** Keep 8/5/3 and burst, and decide after the T043 dev acceptance run. Apply P-1 if `ThrottledRequests` or `WriteThrottleEvents` appear on the main table or GSI2 during the suites. No new index is proposed |

### 9.4 Notes for the orchestrator (not owner decisions)

- **Spec CL-17** says "mark all" is "bounded to the newest 500" with per-item transactions and the counter set to 0 at the end. This document and T018 use the O(1) `notificationsReadBefore`. se-architect should align CL-17 (non-blocking).
- **CL-18** "the next sweep runs retry it" is now implemented by the re-queue of F-05. The wording stays valid.
- **Legacy type** `export-ready` (002 items, dev only) vs CL-17 `export_ready`: T005 and T014 readers must map it.
- **F-14** changes `services/api/src/pets/pet-purge-worker.ts` (+ its test) and the reminder notification writer (`petId`). It needs a task owner (backend-developer, with T011/T014 or T019).
- **T003** (`keys.ts`): no key change. `retrySlot` and `outcomes` are attributes. Only the `keys.test.ts` case wording changes (§1).

### 9.5 Global model v1.6

Written in `docs/architecture/data-model.md`: §4.1 entry SK (D5) and `CalendarFilter`, `Notification` id; §5 examples (entries, digest, marker, notification, counters, filter, series, watermark), 004 `PROFILE` writers and rate-limit scopes; §3 GSI2 `EMAIL#` reader; §6 AP-16 to AP-24 rows; §7 rewritten for one entry per occurrence × lead, the in-process sender (CD-1 A), retries and the peak numbers; §8 TTL; §9 transaction sizes; §11 pet-purge notification coverage; §12 item sizes; §17 open point #2 closed (D14).

## 10. Review (T038, dynamodb-data-modeler)

Input: `docs/quality/004-reminders-calendar-email/code-review.md` (CR-01, CR-02, CR-04, CR-05, CR-08, CR-09, CR-10) and the code of `reminders/{calendar,occurrences,series}.ts`, `notifications/{sweep,sender,materialise,digest}.ts`. **No key format change, no new index, no capacity, stream or TTL setting change, no `Scan`.** Two new attributes (`ReminderSeries.materialisedSeqs`, `NotificationEntry.groupFailures`), one widened attribute (`retrySlot`) and two new skip reasons (`SENDER_ERROR`, `SES_UNKNOWN`).

### 10.1 CR-01 and CR-08: `materialisedSeqs` on the series (option a)

**Decision: option (a).** The series carries the exact set of its stored overrides. Option (b), one `Query` per series, is rejected:
- it costs one request per active series on **every** calendar read (VH frequency): about 6 queries and 3 RCU for a typical user, and 50 RCU or more per view at 100 series, against dev's 11 base RCU;
- the digest (AP-22) would need the same queries;
- the cap would stay a soft COUNT.

With (a), both readers use the series items they already read, and the cap becomes exact.

**Invariant.** `materialisedSeqs` = { `seq` | the item `OCC#<seriesId>#<seq6>` exists and `currentSeq < seq` and (`endsBeforeSeq` is absent or `seq < endsBeforeSeq`) }, whatever the item's `state`. The attribute is absent when the set is empty (DynamoDB has no empty sets, and a `DELETE` that empties a set removes the attribute).

This corrects the review's wording ("removed when the occurrence closes"). A skipped override after `currentSeq` is still stored and must still hide its projected twin, so closing it changes nothing. A seq leaves the set only in two cases: `currentSeq` moves past it, or its item is deleted.

**Writers.** All in existing transactions or updates. `#ms` = `materialisedSeqs`. The DocumentClient marshals a JS `Set<number>` to `NS` and returns `NS` as a `Set<number>` (read it with `asArray`).

| Writer | Today | v1.2 |
|---|---|---|
| `materialise()` (skip, edit `this` and reschedule of a **projected** occurrence) | `ConditionCheck RSER` `#version = :v AND #state = :active` | `Update RSER` · `UpdateExpression: 'ADD #ms :seq'` · `ConditionExpression: '#version = :v AND #state = :active AND (attribute_not_exists(#ms) OR size(#ms) < :cap)'` · names `#version`, `#state`, `#ms` · values `:v` = `ctx.series.version`, `:active`, `:seq` = `new Set([ref.seq])`, `:cap` = `OVERRIDE_CAP` (50) · `ReturnValuesOnConditionCheckFailure: ALL_OLD`. **No `version` bump and no `updatedAt`**, so the `If-Match` (the series version) of the other projected occurrences still holds. The transaction order stays [Put `OCC`, Update `RSER`, `META` check] |
| `materialise()` failure mapping | reason 1 → 404 / 409 | reason 1 (`RSER`): `item.ownerId ≠ sub` → 404. `item.version = :v AND item.state = 'active'` (so only the size failed) → 400 `VALIDATION_FAILED` `too_many_overrides`, as today. Otherwise → 409 `VERSION_CONFLICT` with the series view |
| `assertOverrideCapacity()` | SC `COUNT` query before the transaction | **deleted** (replaced by the size condition) |
| `closeCurrent()` series update, `candidate ≠ null` | `SET currentSeq = :cs, …` | append ` DELETE #ms :passed`, where `:passed` = `new Set([seq, seq + 1, …, candidate.seq])` (every integer from the closed seq to the new `currentSeq`, inclusive; ≤ 52 values). It is recomputed on every loop turn, because `candidate` moves when the next seq already holds a closed item. It needs no read: it removes every seq that `currentSeq` passes, including one that a concurrent `materialise` added between our read and our commit (that `materialise` does not bump the version) |
| `closeCurrent()` series update, `candidate = null` (ended) | `REMOVE currentSeq, GSI1PK, GSI1SK` | `REMOVE currentSeq, GSI1PK, GSI1SK, #ms`. Do not also `DELETE #ms`: one path cannot appear in two clauses |
| `splitSeries()` old series update | `#version = :v AND ownerId = :sub` | let `S = asArray<number>(ctx.series.materialisedSeqs)` and `n = S.length`. **Condition:** add `AND size(#ms) = :n` when `n > 0`, or `AND attribute_not_exists(#ms)` when `n = 0`. This closes a race that the version check cannot see: a concurrent `materialise` at a seq ≥ split would have left a pending override orphaned. A failure maps to the existing 409. **Update:** `oldEnds` → add `#ms` to `REMOVE`; otherwise `DELETE #ms :gone` with `:gone` = `new Set(S.filter(s => s >= seq))`, and the clause is omitted when that set is empty. The new series starts without the attribute |
| No change | | `createSeries` (absent); cancel (a cancelled series is never projected, so the set is left as it is); delete (`RSER` is deleted last); pet purge; skip of a pending override (the item stays); edit of a stored override (the seq does not change) |

**Readers.**
- `calendar.ts`: `materialisedSeqs: new Set([...(storedSeqs.get(seriesId) ?? []), ...asArray<number>(series.materialisedSeqs)])`. Keep `storedSeqs`, which covers the GSI1 lag of the series copy.
- `digest.ts` has **the same bug (new finding DM-1)**. `expandSeries` is called without `materialisedSeqs`, so the digest repeats a rescheduled override at its original date. It also lists as "upcoming" a projected occurrence that the user skipped from the calendar (`skipped`, which `seen` does not hold). Pass `materialisedSeqs: new Set(asArray<number>(s.materialisedSeqs))`.
- Export: add `'materialisedSeqs'` to `EXPORT_STRIPPED_ATTRIBUTES` (`packages/shared/src/account/export-archive.ts`). It is internal state, like `version`.

**Capacity.**

| Operation | Effect |
|---|---|
| `materialise` | `ConditionCheck RSER` (2 WCU) becomes `Update RSER` (2 base WCU in the transaction, plus **1 GSI1 WCU**, because `RSER` carries GSI1 keys and the projection is ALL). The SC `COUNT` query is removed (≥ 1 RCU, up to ≈ 10 RCU for 50 overrides). Net: +1 GSI1 WCU and −1 to −10 base RCU per override creation (M frequency) |
| `closeCurrent`, split | no new item. `RSER` grows by ≤ 50 numbers (≈ 0.2 KB). A series close to 1 KB (long notes) can cross into 2 KB, which adds 2 base WCU and 1 GSI1 WCU to its transactional writes. Accepted |
| AP-17, AP-22 | no new request. ≤ 0.2 KB more per series on GSI1 reads that already happen: 0 RCU typical, ≈ 3 RCU worst case (100 series) |

**Migration: none.** There is no prod data. Dev series that got overrides before the deploy have no set: their ghosts stay until `currentSeq` passes those overrides or the series is deleted, and their cap counts from zero. Dev data is test data, so there is no backfill. To clean a dev series by hand, delete it and create it again.

**DynamoDB semantics to confirm in the T043 acceptance run** (the unit tests mock the SDK):
- a `DELETE` of absent elements, or on an absent attribute, is a no-op;
- a `DELETE` that empties the set removes the attribute;
- `size()` on an absent attribute is false, hence the `attribute_not_exists OR size` form.

The UpdateExpression guide confirms the clause grammar (`SET`, `REMOVE`, `ADD` and `DELETE` in one expression, each once, and no path in two clauses).

### 10.2 CR-02 (and CR-04, CR-10): the watermark never waits for one user

**Decision.** The sweep no longer holds a slot because of one user group. There are two cases:
- **A**: a group that throws is moved aside by the sweep, with a failure counter.
- **B**: a group whose email outcome is unknown is moved aside by the sender until its marker is 15 minutes old, and is then finalised without ever being resent.

The slot is held only for systemic failures (the circuit breaker, or a failed park).

`GroupResult.status = 'in_flight'` and `SlotState.held` are removed.

**A. A group throws (sweep).** `walkPartition.flush` catches the error and calls `parkFailedGroup(sub, sks, readPk, now)`. This is a new export of `sender.ts`; the sender owns every entry write. `readPk` is the partition just read (`SLOT#<slot>#<shard>`).

For each SK:

1. Re-queue:
   - `UpdateItem USER#<sub> / <sk>`
   - `SET GSI2PK = :g2pk, GSI2SK = :g2sk, retrySlot = :r ADD groupFailures :one`
   - Condition: `#status = :pending AND GSI2PK = :readPk AND #slot >= :oldest AND (attribute_not_exists(groupFailures) OR groupFailures < :lastTry)`
   - Values:
     - `:r` = `nextSlotAfter(now + 10 min)`, and `:g2pk`/`:g2sk` = `gsi2.slot(:r, sub, sk)`;
     - `:oldest` = `slotFloor(now − 24 h)` (CL-18 window on the planned slot);
     - `:lastTry` = `MAX_GROUP_FAILURES − 1` = 2.
   - `ReturnValuesOnConditionCheckFailure: ALL_OLD`.
2. On `ConditionalCheckFailed`, read `old` with `conditionFailedItem`:
   - If `old` is absent, `old.status ≠ 'pending'`, or `old.GSI2PK ≠ :readPk`, **leave it**. It was finalised, re-planned or moved meanwhile (F-08).
   - Otherwise (third failure, planned slot more than 24 h old, or a malformed entry without `slot`), **finalise it**:
     - `SET #status = :st, #outcomes = :o, sentAt = :now, expiresAt = :ttl[, #reason = :r] REMOVE GSI2PK, GSI2SK, retrySlot ADD groupFailures :one`
     - Condition: `#status = :pending AND GSI2PK = :readPk`.
     - `:o` = `old.outcomes`, plus `'skipped:SENDER_ERROR'` for each channel of `old.channels` that has no outcome yet.
     - `:st` = `sent` if one outcome is `sent`, else `skipped` with `#reason = SENDER_ERROR` (the `finalise` rule of §2.3).
     - A condition failure here means "leave it".

The guard is the GSI2 key, not the planned slot. The sweep holds keys only (GSI2 is KEYS_ONLY), and "still queued in the partition I read" is exactly the property that matters. An entry re-planned into the same slot legitimately belongs to the failing group.

**Constants:**
- `MAX_GROUP_FAILURES = 3`, aligned with the 3 email attempts of CL-18;
- `GROUP_RETRY_DELAY_MS = 10 min`, fixed;
- the three tries span about 20-30 minutes.

**Retry run.** Slot `:r` reads the parked entries with the user's other entries. The sender still groups by planned slot (`eff`), so they keep their own marker and in-app dedupe key (F-05):
- a repeated `writeNotifications` is a no-op (deterministic ids);
- the marker protocol decides about the email (case B if it was left `sending`).

**Circuit breaker.**
- `consecutiveFailures` is kept per run and reset by every group that returns.
- When a failure brings it to `SWEEP_BREAKER_FAILURES = 3`, that group is **not** parked, `state.halted = true`, and the run stops without advancing the slot, as in v1.1. A dependency outage (dev throttling, Cognito, SSM) then does not burn the three tries of every user and turn a whole slot into `SENDER_ERROR`. The first two groups of the streak have used one try each.
- If `parkFailedGroup` itself throws, the run also halts.

**Errors and alarm (CD-2).** The run throws `SweepGroupError` after the release when one of these happened:
- the breaker opened;
- a park failed;
- at least one entry was finalised `SENDER_ERROR`.

A parked group that will be retried logs `SweepGroupFailed` (`errorName` only) and the metric `SweepGroupParked`, and does not fail the run. The metric `SenderErrorSkipped` counts the terminal entries.

**B. Unknown email outcome (sender, nothing thrown).** This covers every place that sets `in_flight` today (`sender.ts:905, 915, 981, 1002, 1018, 1031`):
- `deliver()` returned `answered = false`;
- the existing marker is `sending`;
- the marker put failed but the read found nothing;
- `retryMarker` lost the race.

They all go through one helper, `settleUnknown(ctx, slot, emailList, marker?)`. Let `touched` = `Date.parse(marker.updatedAt ?? marker.at)`, or `now` when this run has just called SES or the marker is unknown. **(CR-04)** `readMarker` projects `updatedAt`.
- If `now − touched > STUCK_SENDING_MS` (15 min), the group is **stuck**:
  - there is no SES call;
  - each entry is finalised with `email: 'skipped:SES_UNKNOWN'`: status `sent` if its in-app was delivered, else `skipped` with reason `SES_UNKNOWN` **(CR-10)**;
  - the marker stays `sending` as evidence until its TTL;
  - the run logs `StuckSending` (slot) and the metric `StuckSending`, and sets `result.stuck = true`;
  - the sweep advances and throws `StuckSendingError` at the end of the run.
- Otherwise the group is **moved aside**:
  - `SET retrySlot = :r, GSI2PK = :g2pk, GSI2SK = :g2sk, #outcomes = :o`, with the F-08 guard `#status = :pending AND #slot = :slot`;
  - `:r` = `nextSlotAfter(max(now, touched + 15 min))`;
  - `:o` carries the in-app `sent` of step 4, so the retry does not redo it;
  - `attempts` and `groupFailures` do not change;
  - `result.parked += n`.

  The loop is bounded: slot `:r` is read after the 15-minute mark. There the marker is either resolved (`sent` or `skipped` → finalised from `entrySks`, F-06; `failed` → the normal retry) or still `sending`, which is the stuck case and is terminal.

**Never resend.** Only two transitions lead to an SES call: a new marker (`attribute_not_exists`) and `failed → sending`. Neither applies to a `sending` marker. **Narrow the unknown window** (same change): in `processSlot`, call `readAccount`, `signUnsubscribeToken` and `renderReminderEmail` **before** `putMarker('sending')` or `retryMarker`. A throw there (Cognito, SSM) then leaves no `sending` marker, and the retry can still send. Only `sendPace()` runs between the marker write and `deliver()`.

**How StuckSending relates.** StuckSending is now the terminal step of case B, not a slot hold. It alarms once per stuck group, the entries record `SES_UNKNOWN` (NFR-006 debugging), and the marker keeps the evidence.

**Invariants kept:**
- **F-05**: an email retry re-queues through GSI2 and keeps `slot`. A park uses the same mechanism, and a later SES failure overwrites `retrySlot`.
- **F-06**: `failed` only when SES answered, an unknown outcome is never resent, and the run finalises from `entrySks`.
- **F-08**: every park write is guarded, by status + GSI2 key in case A and by status + planned slot in case B.
- **FR-102**: one email per user and planned slot.
- Mid-slot budget stop: unchanged.
- §2.3 invariant: the slot of `GSI2PK` is `retrySlot ?? slot`.

**Capacity.**
- A parked entry costs 1 base WCU and 2 GSI2 WCU (key change).
- A terminal entry costs 1 base WCU and 1 GSI2 WCU (index delete).
- A failing group of 3 entries costs about 3 base and 6 GSI2 WCU per try. This is negligible, and the breaker also protects dev's 3 GSI2 WCU.

**Test mode:** no parking. A throw fails the test call, as today.

### 10.3 CR-05: no delivery before the queue slot; late entries are deferred, not lost

**Rule 1 (future queue slot).**
- The entry `BatchGet` also projects `retrySlot`.
- After the expiry and `pending` filters, an entry with `(retrySlot ?? slot) > slotFloor(now)` is dropped from the group with **no write** (`result.deferred += 1`). It is still pending in its future partition and will be delivered there.
- The rule applies before the lazy re-plan, and `now` comes from `deps.now()`, so test mode's `asOf` is respected.
- A stale entry in an old slot passes the rule (its slot is in the past).

**Rule 2 (marker already `sent` or `skipped`, entries not in its `entrySks`)** in `handleExisting`. After rule 1, these entries come only from three sources: the lazy catch-up (`eff` = an earlier slot whose email already went), a test-mode marker on a real slot (CR-09), or a residual race. v1.1 settled them `NOT_PENDING` and lost their email. Now:
1. If `skipReason` (an email-level condition computed in this run) is set → `skipped:<skipReason>`. The condition is about the user and holds now.
2. Else, if `slotToDate(e.slot) < now − 24 h` → `skipped:TOO_LATE`.
3. Else **defer** (`deferEntry`):
   - `SET #slot = :next, sendAtUtc = :nextIso, GSI2PK = :g2pk, GSI2SK = :g2sk, computedWith = :cw, #outcomes = :o REMOVE retrySlot`, with the F-08 guard on the old slot;
   - `:next` = `nextSlotAfter(now)`, and `:cw` = the current profile.
   - This is a re-plan, not a retry: the entry gets the next slot's marker and joins the user's other entries of that slot in one email (FR-102).
   - `:o` keeps the in-app `sent` of step 4. The in-app dedupe key changes with the slot, so `outcomes` must be persisted in this same write, otherwise the in-app notification would be written twice.
   - `:cw` stops the lazy re-plan from pulling the entry back to the consumed slot.
   - `expiresAt` is unchanged.
   - Bounded: the next slot's marker cannot exist yet, because rule 1 forbids early delivery and the catch-up targets past slots only. Otherwise rule 2 applies again, and the 24-h branch ends it.

The `own` entries (listed in `entrySks`) are unchanged: they are finalised from the marker (F-06).

### 10.4 CR-09 and CR-10

| ID | Decision | Reason |
|---|---|---|
| CR-09 | **Accept**, plus a runbook line | Dev only: `ALLOW_CLOCK_OVERRIDE`, and an infra test asserts it is absent in prod. Test mode processes the user's **real** entries and finalises them `TEST_CAPTURE` by design (CL-28), so a later real run that finds a `TEST_CAPTURE` marker finalises only entries that test mode had already claimed (`entrySks`). After §10.3 rule 2, the entries it does not list are deferred, not lost. A distinct SK `SENT#<slot>#email-test` would add a key variant with no prod benefit. Runbook: "test mode consumes the selected slot's entries for that user; create a new reminder to test again" |
| CR-10 | **Fix now** (folded into §10.2 B) | The move-aside design needs a terminal state to bound its loop, and the entry state then matches reality for NFR-006 debugging. No extra cost |
| CR-04 | Fix now (folded into §10.2 B) | Measuring from `updatedAt ?? at` prevents an early alarm after a retry, which would now also finalise the entries too early |
| CR-03 | Fix now as the review says (§2.8 amended) | Independent of the rest and compatible with it |

### 10.5 Change list (backend-developer, one pass)

| File | Changes |
|---|---|
| `services/api/src/reminders/occurrences.ts` | Delete `assertOverrideCapacity` and its call. `materialise`: the `RSER` `ConditionCheck` becomes the §10.1 `Update` and gets the new failure mapping. `closeCurrent`: `DELETE #ms :passed`, or `#ms` in `REMOVE` when the series ends (recomputed on each loop turn, `#ms` in the names). `splitSeries`: size condition plus `DELETE #ms :gone` or `REMOVE #ms` |
| `services/api/src/reminders/calendar.ts` | Union of `series.materialisedSeqs` into `materialisedSeqs` (`asArray`) |
| `services/api/src/notifications/digest.ts` | Pass `materialisedSeqs` to `expandSeries` (DM-1) |
| `packages/shared/src/account/export-archive.ts` | Add `'materialisedSeqs'` to `EXPORT_STRIPPED_ATTRIBUTES` |
| `services/api/src/notifications/sender.ts` | Constants `MAX_GROUP_FAILURES = 3` and `GROUP_RETRY_DELAY_MS = 600_000`. Remove `'in_flight'` from `GroupResult` and add `parked` and `deferred`. Project `retrySlot` and apply rule 1. `readMarker` projects `updatedAt`. New `settleUnknown` (stuck → `SES_UNKNOWN`, else park with the guard), which replaces the 6 `in_flight` sites. `handleExisting` applies rule 2 with the new `deferEntry`. `processSlot` reads the account and renders before the marker write. New export `parkFailedGroup(sub, sks, readPk, now)` (§10.2 A, two-step, `ALL_OLD` through `platform/ddb-errors.ts`). Update the header comment |
| `services/api/src/notifications/sweep.ts` | Replace `SlotState.held` with `halted`, and add `parkedGroups` and `senderErrors`. `flush` catch: park, or halt (breaker 3, or a failed park). Reset `consecutiveFailures` on success. Add `parkGroup` to `SweepDeps` (injectable, default `parkFailedGroup`). The slot loop breaks only on `halted`. End-of-run throw order: `SweepGroupError` (halted, failed park or `SENDER_ERROR`), then `StuckSendingError`, then `NotificationBacklogError`. CR-03 lease seed. Update the header comment |
| `services/api/src/notifications/sweep-handler.ts` | Wire `parkGroup` |
| `services/api/src/reminders/series.ts`, `notifications/materialise.ts` | No change (a re-planned entry `Put` resets `groupFailures`, which is what we want; `replanUser` already removes `retrySlot`) |
| Runbook (004) | CR-09 line, and the new metrics `SweepGroupParked` and `SenderErrorSkipped` |

**Regression tests required** (every new command through `expectAllCommandsSafe`):
- **calendar.test.ts:**
  - a projected seq 3 is rescheduled from February to April: reading February shows no seq 3, and reading April shows it once (materialised);
  - a projected occurrence that was rescheduled and then skipped is not projected again.
- **digest.test.ts:** a rescheduled projected override is not listed at its original date, and a skipped projected occurrence is not listed.
- **occurrences.test.ts:**
  - `materialise` sends `Update RSER` with `ADD #ms :seq` (`Set([seq])`), the version, state and size condition, and no `#version` in the `UpdateExpression`;
  - after one materialisation, a second projected occurrence acts with the old `If-Match` and succeeds;
  - a size failure (`ALL_OLD` version equal) gives 400 `too_many_overrides`, and a version failure gives 409;
  - `closeCurrent` sends `DELETE #ms` with `{seq..newCurrentSeq}`, including the loop case that skips a closed override;
  - an ended series gets `REMOVE … #ms`;
  - the split sends `DELETE` of the seqs ≥ split, its size condition, and maps a size-condition failure to 409.
- **export-worker.test.ts:** `materialisedSeqs` is not in `data.json`.
- **sweep.test.ts:**
  - a throwing group of user A in slot N: user B's groups in N and N+1 are processed, `lastSlot` reaches N+1, A's entries get `ADD groupFailures` and `GSI2PK` = the slot ≥ now + 10 min, and the run does not throw;
  - the third failure gives `skipped:SENDER_ERROR` (`REMOVE GSI2*`), and the run advances, then throws `SweepGroupError`;
  - a planned slot more than 24 h old is terminal on the first failure;
  - park guard: an entry whose `GSI2PK` changed is left untouched;
  - 3 consecutive failing groups: the run halts, the slot is not advanced, and the third group is not parked;
  - `parkGroup` throws: the run halts;
  - replace the existing "in_flight holds the slot" tests.
- **sender.test.ts / sender-idempotency.test.ts:**
  - unknown SES outcome: the marker stays `sending`, the entries are re-queued to `nextSlotAfter(touched + 15 min)` with `outcomes.inapp = 'sent'`, and `parked` > 0;
  - at that slot with the marker still `sending`: no `deliver()`, `SES_UNKNOWN` (status `sent` when in-app was delivered), the `StuckSending` metric, and the marker unchanged;
  - `deliver()` is called at most once per marker across unknown → park → stuck;
  - the marker turned `sent` meanwhile: finalised from `entrySks` with no SES call;
  - a `retryMarker` 10 min after `at` is not stuck before `updatedAt + 15 min` (CR-04);
  - a render, SSM or Cognito throw before the marker leaves no marker (the retry sends);
  - rule 1: an entry with `slot` or `retrySlot` after the current slot gets no write, no marker and no notification;
  - rule 2: a `sent` marker with an unlisted entry defers it to the next slot with `#slot`, `computedWith` and `outcomes` (the next run sends it in its own email and writes no second in-app notification); with a `skipReason` → that reason; older than 24 h → `TOO_LATE`.

### 10.6 Notes for the orchestrator

- **DM-1** (new, minor, fixed in §10.1): the digest had the same ghost problem as the calendar.
- **DM-2** (new, to verify, outside T038): `export-worker.ts` writes `JSON.stringify(archive)`, and the DocumentClient returns `SS`/`NS` attributes (`RSER.channels`, `OCC.overrides`) as JS `Set`s, which `JSON.stringify` writes as `{}`. The GDPR export would then lose those values. I found no `Set` case in `export-worker.test.ts`. Suggested fix: convert `Set` to a sorted array in `stripInternal`, plus a test (backend-developer).
- The global model (`docs/architecture/data-model.md` v1.6) needs a one-line sync for the two attributes and the two reasons (se-architect, non-blocking).
- No stack deviation and no owner decision is needed. P-1 (§9.3) is unchanged.
