# Data model deltas: 002-account-privacy-backoffice

**Baseline**: `docs/architecture/data-model.md` (global model v1.3) and `specs/001-identity-access-i18n-pwa/data-model.md`. This file lists **only** what 002 adds, changes or starts writing. **No table, index, capacity, stream or TTL setting changes.** Key builders live in `packages/shared/src/model/keys.ts`; every new entity gets a `DATA_REGISTRY` entry (the build fails otherwise). The global model becomes v1.4 through task T002 (dynamodb-data-modeler), which also reviews this file. Depth of review needed: **light** (new attributes and one lookup bucket on existing indexes, no new index); a deep review is not required.

## 1. Summary of changes

| Change | Kind | Global model section (T002) |
|---|---|---|
| `LegalDocumentVersion` entity, `LEGAL#<type>` keys, AP-04 query | **removed** (ADR-0018: repository manifest) | §4.4, §5.4, §6 AP-04, §9 immutability bullet, §11 registry, §12 item-size row, §17 point 6 (closed) |
| `PendingEmailChange`, `USER#<sub>/EMAILCHANGE`, TTL 24 h | **new entity** | §4.1, §5.1, §8, §11 |
| `UserProfile`: `displayName`, `homeCountry` edits, `notify` written, `consents.disc1`, `status` `disabled`/`deleting`, `exportReady`, `mfaResetAt`, `deletionRequestedAt`, `emailDeliveryStatus` reset; GSI2 removed at deletion; GSI2 rewritten on email change | attributes, writers | §5.1 |
| `UserActivity`: also written at confirmation and consent recovery; `inactivityWarnedAt`, `purgeDueOn`, `noticeAttempts`; `PURGEDUE#<date>` bucket used | first writers, attributes | §4.1, §5.1, §6 AP-06 |
| `DeletionEvidence`: `trigger` values, `pendingSub` + GSI2 `PURGEPENDING` while the purge runs | attributes, sparse index use | §4.4, §5.4, §6 AP-41, §11 step 9 |
| `DataExport`: `status`, `availableUntil`, `downloadedAt`, TTL = `availableUntil` + 1 d | attributes | §5.1, §8 |
| `ConsentRecord`: `source` values `update`, `first-sign-in` (disc1) | values | §5.1 |
| `AiQuotaUsage`: `resetBy`, `resetAt` (support reset) | attributes | §5.1 |
| `JobWatermark`: `inactivity`, `legal-notice#<type>#<seq>`, `reconcile` | values | §5.4 |
| `RateLimitWindow` scopes and `AuditEntry` actions of 002 | values | §5.4 |
| Export file-source descriptor on `RegistryEntry` (`files?`) | type extension | §11 |
| `api-admin` partition allow-list (`dynamodb:LeadingKeys`) | access rule | §11 note, architecture §17 |
| Closes open point 1 (audit retention wording → Privacy Policy, spec CL-12) and point 6 (legal baseline seq 1 → manifest) | | §17 |

## 2. Entities and keys

### 2.1 UserProfile (existing, new attributes and writers)

```json
{ "PK": "USER#0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d", "SK": "PROFILE", "entityType": "UserProfile",
  "GSI2PK": "EMAIL#9b1d0c...e4", "GSI2SK": "PROFILE",
  "status": "active", "tokensValidAfter": "2026-12-22T10:00:00Z", "emailVerified": true,
  "displayName": "Claire", "language": "en", "timeZone": "Europe/Dublin", "homeCountry": "IE",
  "notify": { "emailReminders": true, "sendTime": "07:30", "defaultLeadDays": [7, 0], "weeklyDigest": false, "importReadyEmails": true },
  "emailDeliveryStatus": "delivering",
  "consents": { "terms": { "seq": 1, "at": "2026-12-20T09:00:00.100Z" }, "privacy": { "seq": 1, "at": "2026-12-20T09:00:00.100Z" },
                "disc1": { "seq": 1, "at": "2026-12-22T10:02:00Z" } },
  "exportReady": { "exportId": "01JFA2B3C4D5E6F7G8H9J0K1L2", "availableUntil": "2026-12-29T10:05:00Z" },
  "mfaEnabled": false, "mfaResetAt": null,
  "createdAt": "2026-12-20T09:01:00Z", "updatedAt": "2026-12-22T10:05:00Z", "version": 6 }
```

| Attribute | Writer (002) | Rule |
|---|---|---|
| `displayName`, `timeZone`, `homeCountry`, `notify` | `PUT /v1/me/preferences` | `ConditionExpression version = :expected` (If-Match), `SET …, version = version + 1, updatedAt` (FR-213 style) |
| `language` | same route through `profile.ts#setLanguage` (001) | also writes the Cognito `locale`; same transaction-less order as 001 (Cognito first, then PROFILE) |
| `consents.terms`, `consents.privacy`, `consents.disc1` | `POST /v1/me/acceptances` | in the transaction with the `ConsentRecord` puts; `ADD version :1` (blind, server-driven) |
| `status = disabled` / `active`, `tokensValidAfter` | support disable / enable | blind single-attribute update (001 convention), `ADD version :1` |
| `status = deleting`, `tokensValidAfter`, `deletionRequestedAt`, `REMOVE GSI2PK, GSI2SK` | `startAccountDeletion` | in the deletion transaction, condition `#status <> :deleting` |
| `GSI2PK = EMAIL#<newHmac>` | email-change verify | blind update with `ADD version :1` |
| `exportReady` | export worker (set), download route (remove) | blind update |
| `mfaEnabled = false`, `mfaResetAt` | support MFA reset | blind; `mfaResetAt` removed by 001 `POST /v1/me/mfa/enable` (002 adds the REMOVE to `setMfaEnabled(true)`) |
| `emailDeliveryStatus = delivering` | support suppression clear | blind; the `suppressed` value is written by 004 (`ses-events`) |

Readers treat a missing `notify` as the defaults of spec CL-06, a missing `emailDeliveryStatus` as `delivering`, a missing `consents.disc1` as "not acknowledged".

The session guard projection grows from `status, tokensValidAfter` to `status, tokensValidAfter, consents` (still one `GetItem`, 30-s cache; the item stays ≪ 4 KB, so 0.5 RCU).

### 2.2 UserActivity (existing, new writers and attributes)

```json
{ "PK": "USER#0b5e…0c1d", "SK": "ACTIVITY", "entityType": "UserActivity",
  "GSI2PK": "PURGEDUE#2029-12-31", "GSI2SK": "0b5e…0c1d",
  "lastSignInAt": "2026-11-28T07:55:00Z", "inactivityWarnedAt": "2029-12-01T02:00:05Z", "purgeDueOn": "2029-12-31", "noticeAttempts": 1 }
```

| Writer | Operation |
|---|---|
| post-confirmation trigger (001, changed by 002) and `POST /v1/me/consents` (001, changed) | **unconditional upsert** added to the existing transaction: `Update ACTIVITY SET entityType = :t, lastSignInAt = if_not_exists(lastSignInAt, :now), GSI2PK = if_not_exists(GSI2PK, :inactiveBucket), GSI2SK = if_not_exists(GSI2SK, :sub)` (no condition: post-auth has always written `ACTIVITY` before consent recovery, and may have before a post-confirmation retry; idempotency stays on the `PROFILE` condition; F-01). Transaction size 5 → 6 items (001-C) and 4 → 5 (001-G). The deployed 001 code (`profile.ts#createProfileWithConsents`) writes no `ACTIVITY` yet, which is why 001 consent-recovery acceptance passed |
| post-auth trigger (001, changed by 002) | existing `SET lastSignInAt, GSI2PK = INACTIVE#<month>, GSI2SK` + `REMOVE inactivityWarnedAt, purgeDueOn, noticeAttempts`, `ReturnValues: UPDATED_OLD` (audit `account.inactivity.cancelled` when the old item had `purgeDueOn`), with `ConditionExpression attribute_not_exists(PK) OR attribute_exists(GSI2PK)`: a deleting account's `ACTIVITY` has no `GSI2PK`, so a sign-in before the purge's `identity` unit is a no-op (`ConditionalCheckFailedException` = skip, no audit; F-04) |
| `account-jobs` (warning) | `UpdateItem SET inactivityWarnedAt, purgeDueOn, GSI2PK = PURGEDUE#<purgeDueOn> REMOVE noticeAttempts`, condition `GSI2PK = :inactiveKey` |
| `account-jobs` (undelivered notice) | `UpdateItem ADD noticeAttempts :1`, condition `GSI2PK = :inactiveKey` |
| `startAccountDeletion` | `SET entityType = if_not_exists(entityType, :t) REMOVE GSI2PK, GSI2SK` in the deletion transaction (and condition `GSI2PK = :purgeDueKey` when `trigger = inactivity`; **never** `attribute_exists(PK)` for `user`/`support`, it would cancel the deletion of an account without `ACTIVITY`; F-06) |

Existing dev accounts created before 002 that never signed in again have no `ACTIVITY` item: dev data is synthetic, no backfill (prod has no user yet). Recorded as accepted.

### 2.3 PendingEmailChange (new)

| Attribute | Value |
|---|---|
| `PK` / `SK` | `USER#<sub>` / `EMAILCHANGE` |
| `entityType` | `PendingEmailChange` |
| `newEmailHmac` | `email-lookup` HMAC of the normalised new address |
| `newEmailMasked` | first character + `***@` + domain (for example `c***@example.com`), shown in settings |
| `requestedAt` | ISO instant |
| `expiresAt` | requestedAt + 24 h (Cognito attribute-verification code validity) |

Key builder `keys.pendingEmailChange(sub)`. Registry `{ location: 'user-partition', exported: false, purge: 'Query USER#<sub>' }`. Overwritten by every step-1 request (one pending change at a time, like Cognito). Deleted on successful verification; expired items are treated as absent (`isExpired`).

```json
{ "PK": "USER#0b5e…0c1d", "SK": "EMAILCHANGE", "entityType": "PendingEmailChange",
  "newEmailHmac": "4c7d…", "newEmailMasked": "c***@example.com", "requestedAt": "2026-12-22T10:10:00Z", "expiresAt": 1798020600 }
```

### 2.4 ConsentRecord (existing, new sources)

`POST /v1/me/acceptances` writes, per accepted item: `SK = CONSENT#<docType>#<acceptedAtIso>`, `seq`, `versionLabel` (from the manifest), `lang` (account language), `source` = `update` (terms, privacy) or `first-sign-in` (disc1). Exported (registry unchanged).

```json
{ "PK": "USER#0b5e…0c1d", "SK": "CONSENT#disc1#2026-12-22T10:02:00Z", "entityType": "ConsentRecord",
  "docType": "disc1", "seq": 1, "versionLabel": "1", "lang": "en", "source": "first-sign-in", "acceptedAt": "2026-12-22T10:02:00Z" }
```

### 2.5 DataExport and ExportGate (existing keys, attributes fixed)

```json
{ "PK": "USER#0b5e…0c1d", "SK": "EXPORT#01JFA2B3C4D5E6F7G8H9J0K1L2", "entityType": "DataExport",
  "status": "ready", "requestedAt": "2026-12-22T10:00:00Z", "readyAt": "2026-12-22T10:05:00Z",
  "availableUntil": "2026-12-29T10:05:00Z", "s3Key": "exports/0b5e…0c1d/01JFA2B3C4D5E6F7G8H9J0K1L2.zip",
  "sizeBytes": 18234, "downloadedAt": null, "failureCode": null, "expiresAt": 1798625100, "version": 3 }
```
While `pending` the item carries the sparse GSI2 key `GSI2PK = EXPORTPENDING`, `GSI2SK = <requestedAt>#<exportId>` (`keys.gsi2.exportPending`), written with the item and `REMOVE`d in the same conditional update that leaves `pending` (worker ready/cancelled, invoke failure, deletion cancel, reconciler). The example above (`ready`) therefore has no GSI2 attributes.

`status`: `pending` → `ready` | `failed` | `cancelled`. Transitions are conditional on the current status (`#status = :pending`). TTL: `pending` items get `requestedAt + 8 d`; `ready` items `availableUntil + 1 d` (S3 lifecycle `exports/` 7 days stays the hard limit on the object). Readers check `availableUntil` (410 after it) and `isExpired`.

`ExportGate` (`USER#<sub>/EXPORTGATE`, `lastRequestedAt`, TTL 25 h) is unchanged; the daily reconciler deletes it when it marks a `pending` export `failed` (the failed request does not consume the user's daily export).

### 2.6 Notification (existing, first writer)

The export worker writes one `Notification` item (`type: "export-ready"`, `channel: "inapp"`, `titleKey: "notif.export.ready"`, `params: { exportId }`, `link: "/app/settings/privacy?export=<id>"`, TTL 13 months), so 004's centre lists it. 002 does not read it.

### 2.7 DeletionEvidence (existing, attributes and index use)

| Phase | Item |
|---|---|
| requested | `{ PK: DELETION#<hmac(sub)>, SK: EVIDENCE, requestedAt, trigger, deletionId, pendingSub: <sub>, GSI2PK: PURGEPENDING, GSI2SK: <requestedAt>#<hmac>, expiresAt: requestedAt + 3 y }` (`attribute_not_exists(PK)`) |
| completed | `SET completedAt REMOVE pendingSub, deletionId, GSI2PK, GSI2SK` |

`hmac` uses the HKDF subkey label `deletion-evidence` of the existing `api/email-hmac-key` (no new secret). `trigger` ∈ `user`, `support`, `inactivity`. `deletionId` = ULID (also the execution name). After completion the item holds only `requestedAt`, `completedAt`, `trigger`, `expiresAt` (FR-027). A user who deletes, signs up again (new `sub`) and deletes again gets a different `hmac`, so no collision.

### 2.8 AiQuotaUsage (existing, support reset)

`UpdateItem USER#<sub>/QUOTA#<yyyy-mm> SET entityType = :t, importsCounted = :zero, resetBy = :staffSub, resetAt = :now, expiresAt = if_not_exists(expiresAt, :ttl13Months)` (upsert; `entityType` always written for registry checks and stream filters; F-08). 007 keeps `importsCommitted` and its own condition.

### 2.9 JobWatermark (existing entity, new names)

| SK (`PK = SYS#JOBS`) | Content |
|---|---|
| `inactivity` | `lastBucketDone` (yyyy-mm, `INACTIVE#` warnings), `purgeDueLastDateDone` (yyyy-mm-dd, `PURGEDUE#` deletions; advanced only past a fully processed date; absent = start at today; F-03), `runAt` |
| `legal-notice#terms#0002` (example) | `startedAt`, `bucket` (yyyy-mm currently walked), `lastKey` (GSI2 `LastEvaluatedKey`), `sent`, `skipped`, `completedAt` |
| `reconcile` | `runAt`, counts |

No personal data (`lastKey` holds a `sub`; the item is global and not exported; purge does not touch it; a `sub` in a cursor is a pseudonymous id kept only until the campaign completes, then the attribute is removed).

### 2.10 Removed: LegalDocumentVersion

Removed from `ENTITY_TYPES`, `DATA_REGISTRY`, `keys.ts` (`keys.legalDocumentVersion`, `pk.legal`) and the global model. `LegalDocType` stays as a type exported from `packages/shared/src/legal/manifest.ts` (`terms`, `privacy`, `ai-disclaimer`, `legal-notice`, `accessibility`, `disc1`). Nothing was ever written (001 only read, with the baseline fallback).

### 2.11 Registry extension (export file sources)

`RegistryEntry` gains an optional `files?: { bucket: 'documents' | 'exports'; keyAttribute: string; archivePath: (item) => string }` used by the export worker. 002 declares none with data; 003 (`Pet.photoKey`, `photos/`) and 006 (`Document.s3Key`, `vault/<sub>/<docId>/original`) add theirs. The worker's IAM read grant on those prefixes is created by 002 (plan "IAM impact") so 003/006 need no IAM change.

### 2.12 RateLimitWindow scopes of 002

| Scope | Subject | Window | Limit | Route |
|---|---|---|---|---|
| `email-change-sub` | sub hash | 3,600 s | 5 | `POST /v1/me/email-change` |
| `email-verify-sub` | sub hash | 900 s | 5 | `POST /v1/me/email-change/verify` |
| `deletion-sub` | sub hash | 900 s | 5 | `POST /v1/me/deletion` |
| `acceptances-sub` | sub hash | 900 s | 10 | `POST /v1/me/acceptances` |
| `preferences-sub` | sub hash | 900 s | 30 | `PUT /v1/me/preferences` |
| `admin-search-sub` | staff sub hash | 3,600 s | 60 | `POST /v1/admin/users/search` |
| `admin-write-sub` | staff sub hash | 3,600 s | 60 | every admin `POST`/`PUT` |
| `admin-read-sub` | staff sub hash | 3,600 s | 600 | admin `GET` routes |

### 2.13 AuditEntry actions of 002

The 26 actions of spec CL-22. Target types used: `user:<sub>`, `email:<hmac>` (search, email change conflict), `export:<exportId>`, `deletion:<hmac>` (completion), `legal:<docType>#<seq>` (campaign). `AuditTargetType` gains `export`, `deletion`, `legal`. Staff entries carry `actorRoles` and `reason`.

### 2.14 LegalNoticeMarker (new, written by `account-jobs`)

`{ PK: USER#<sub>, SK: LEGALNOTICE#<type>#<seq>, entityType: "LegalNoticeMarker", sentAt }`, for example `LEGALNOTICE#terms#0002`. One item of about 100 bytes per user per material legal campaign.

- **Purpose**: (1) idempotency of the legal campaign: a conditional put (`attribute_not_exists(PK)`) runs before the email, so a user who moves bucket by signing in, or a retry after a crash, is never mailed twice; (2) proof that the FR-029 notice was sent. The marker is released (deleted) when the send is `failed` or `skipped`, so the user is picked up again on a later run.
- **No TTL, on purpose**: the marker is kept for the life of the account as evidence of the notice. It is deleted with the user partition on purge (registry `location: 'user-partition'`) and is **not exported** (`exported: false`, system metadata). Storage is negligible. Decision recorded in `docs/quality/002-account-privacy-backoffice/data-model-review.md` (Arbitration).
- **Access**: single-item put and delete by key only; no query pattern, no index.

## 3. Access patterns of 002

Consistency: EC eventual, SC strong. Capacity notes are for dev's fixed provisioned capacity (main 8 WCU / 11 RCU base, GSI1 5/6, GSI2 3/3; audit 3 WCU with 3-WCU GSIs).

| # | Operation | Key condition | Index | Notes |
|---|---|---|---|---|
| AP-01 (ext.) | session guard + gate | `GetItem USER#<sub>/PROFILE` projection `status, tokensValidAfter, consents` (30-s cache) | base | 0.5 RCU per cold cache |
| AP-04 (replaced) | current legal versions, `requiredSeq` | in-memory manifest | none | 0 RCU |
| 002-A | preferences read / write | `GetItem PROFILE` (+ `GetItem EMAILCHANGE`) / `UpdateItem PROFILE … ConditionExpression version = :v` | base | 1 WCU (+ GSI2 none: GSI2 attributes unchanged) |
| 002-B | acceptances | `TransactWriteItems` [Put ≤ 3 `CONSENT#`, Update `PROFILE`] | base | ≤ 8 WCU, once per version |
| 002-C | email change request / verify | `PutItem EMAILCHANGE`; `GetItem EMAILCHANGE` + `UpdateItem PROFILE SET GSI2PK` + `DeleteItem EMAILCHANGE` | base + GSI2 | GSI2 write on verify (1 WCU) |
| AP-39 | export gate + job | `PutItem EXPORTGATE` conditional; `PutItem EXPORT#`; list `Query PK=USER#<sub>, begins_with(SK, 'EXPORT#'), ScanIndexForward=false, Limit 7`; `UpdateItem EXPORT# … #status = :pending` | base | SC on the gate |
| 002-D | export walk | `Query PK=USER#<sub>` (all pages, SC), `Query GSI1 GSI1PK=USER#<sub>` (all pages), `Query PK=PET#<id>` / `IMPORT#<id>` per hit | base + GSI1 | dev: a large fixture account (500 items) ≈ 63 RCU on eventual pages, ≈ 125 RCU for the SC user-partition walk (F-09), spread by pagination; the worker paces itself at ≤ 5 RCU/s and retries throttles |
| 002-E | deletion start | `TransactWriteItems` [Update `PROFILE` (condition), Update `ACTIVITY`, Put `DELETION#…`] + `Query begins_with EXPORT#` / `NE#` + per-item updates | base + GSI2 | ≈ 6-10 WCU, once per account |
| AP-45 | purge | §11 of the global model (`identity` unit first, then GSI1 enumeration, per-partition `Query` + `BatchWriteItem` deletes, `META`/`PROFILE` last) | base + GSI1 | dev 8 WCU: ~500 items ≈ 700-1,000 base WCU once LSI1/LSI2 copies and GSI1 back-pressure are counted, ≈ 1.5-2 min without burst (F-07; tests and acceptance polls sized on ≥ 3 min); `BatchWriteItem` `UnprocessedItems` loop with exponential backoff; the task returns a continuation token after ~45 s of work |
| AP-41b | stuck-export reconciler (no `Scan`, boundary `DenyScan`) | `Query GSI2 GSI2PK=EXPORTPENDING, GSI2SK < <now-24h>` (KEYS_ONLY gives PK/SK), then conditional `UpdateItem` `#status = :pending` | GSI2 | tiny partition (in-progress exports only; the 24 h gate caps it at one per user) |
| AP-41 (ext.) | evidence + reconciler | `PutItem DELETION#…` conditional; reconciler `Query GSI2 GSI2PK=PURGEPENDING, GSI2SK < <now-1h>` then `GetItem` | GSI2 | tiny partition (pending purges only) |
| AP-06 | inactivity | `Query GSI2 GSI2PK=INACTIVE#<month>` for months ≤ now−36 (watermark); `Query GSI2 GSI2PK=PURGEDUE#<date>` for every date from the `purgeDueLastDateDone` watermark + 1 to today (F-03; normally one query, N after an N-day outage); then `GetItem ACTIVITY`/`PROFILE` (KEYS_ONLY index) | GSI2 | J daily |
| 002-F | legal campaign | `Query GSI2 GSI2PK=INACTIVE#<month>` for the last 37 months, then `PURGEDUE#<date>` for today … today + 30 (≤ 31 buckets, F-05) (paged, cursor in the watermark), `GetItem PROFILE` per key | GSI2 + base | rare; ≤ 2,000 users per run; dev reads ≤ 3 RCU/s pacing |
| AP-02 (changed) | support search | `AdminGetUser(Username = email)` (Cognito, exact), then `GetItem PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#<month>`, `CONFIG#ai` (cached 60 s) | base | the GSI2 `EMAIL#` key is kept for uniqueness checks and future use, not read by the search |
| 002-G | support actions | single `UpdateItem` on `PROFILE` / `QUOTA#<month>` | base | 1 WCU |
| AP-44 | audit viewer | audit table per CL-21 (day partitions, GSI1 actor, GSI2 target, `FilterExpression action`) | audit | admin only, paginated, ≤ 100 items per page |
| 001-E | audit writes | `PutItem AUDIT#<day>#0` | audit + 2 GSIs | 1 WCU per entry on each of three separately provisioned pools (base 3, GSI1 3, GSI2 3), so ≈ 3 entries/s sustained on dev (F-10); the legal campaign still writes one entry per page (not per email) |

No `Scan`, no new index, no capacity change. Peak dev write load is the purge of a large fixture account, absorbed by burst capacity and backoff.

**`api-admin` partition allow-list** (IAM `ForAllValues:StringLike dynamodb:LeadingKeys` + `Null: { dynamodb:LeadingKeys: false }`, on the main-table ARN only, no `index/*`): `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `SYS#*`. The audit table is in a separate statement without the condition (F-02). No `IDEMP#*`: 002 admin routes do not use Powertools idempotency; later slices extend the list (`AISPEND#*`, `RULES#*`, `METRICS#*`, `IDEMP#*` if adopted). The user partition holds `DOC#`/`CONTACT#`/`TRIP#` metadata; the admin code reads only `PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#<month>` and writes `PROFILE`, `QUOTA#<month>` (code review + unit tests assert the exact keys; `api-admin` has no documents-bucket or KMS grant).

## 4. Export archive contract (`ExportArchiveSchema`, `packages/shared/src/account/export-archive.ts`)

```json
{ "schemaVersion": 1, "generatedAt": "2026-12-22T10:05:00Z", "language": "en",
  "account": { "userId": "0b5e…0c1d", "email": "claire@example.com", "createdAt": "…", "status": "active", "mfaEnabled": false },
  "preferences": { "displayName": "Claire", "language": "en", "timeZone": "Europe/Dublin", "homeCountry": "IE", "notify": { "…": "…" } },
  "consents": [ { "docType": "terms", "seq": 1, "versionLabel": "1", "lang": "fr", "source": "sign-up", "acceptedAt": "…" } ],
  "entities": { "Pet": [], "HealthRecord": [], "WeightEntry": [], "ReminderSeries": [], "ReminderOccurrence": [], "TravelPlan": [], "CheckResult": [], "VetContact": [], "Import": [], "Document": [], "Notification": [ { "…": "…" } ] },
  "files": [ { "entityType": "Document", "id": "…", "path": "files/Document/<id>/passport.pdf", "sizeBytes": 0, "sha256": "…" } ] }
```
`entities` lists every `exported: true` entity type of the registry (empty arrays included), with internal attributes removed (`PK`, `SK`, `GSI*`, `LSI*`, `entityType`, `version`, `expiresAt`, `s3Key`). New slices add their types to the registry; the schema accepts any registered type name.

## 5. Cross-slice contracts

- **003, 006**: register file sources (`files` descriptor) and their exported entities; the export and purge need no other change. 006 re-runs the US-010 "12 documents" scenario.
- **004**: implement `onNotifyPreferencesChanged(sub)` (re-materialise entries, AP-21) and `cancelUserNotifications` is already generic; re-run US-011 "No more emails" and the US-008 sending-time scenario; `ses-events` writes `PROFILE.emailDeliveryStatus = suppressed`, which support clears (CL-18).
- **007**: quota enforcement reads `QUOTA#<month>.importsCounted` (support reset sets it to 0).
- **008, 009, 011**: back-office sections plug into the 002 shell and the `staffGuard({ roles })` middleware (`admin` for AI config, `rules-editor`/`admin` for rules, every staff role for metrics read).
- **014**: implement the purge `grants` unit and re-run US-011 "Shares revoked".
- **Legal versions**: new versions are manifest entries (ADR-0018); the final launch wording is a new `seq` in 011.

## 6. Review (T002, light)

Global model v1.4 written. Findings (1 High, 3 Medium, 4 Low, 4 Info) in [`docs/quality/002-account-privacy-backoffice/data-model-review.md`](../../docs/quality/002-account-privacy-backoffice/data-model-review.md), arbitrated by se-architect on 2026-12-22 and folded into this file, spec.md, plan.md and tasks.md: F-01 (§2.2 `if_not_exists` upsert, T018), F-02 (§3 allow-list, T042/T055), F-03 (§2.9/AP-06 watermark, T029), F-04 (§2.2 post-auth condition + purge `identity` first, T018/T028), F-05 (002-F, T029), F-06 (§2.2, T014), F-07 (AP-45, T028/T041/T053), F-08 (§2.8, T033), F-09/F-10 (wording, §3), F-12 (fixed). F-11 not adopted (reason in the review file).
