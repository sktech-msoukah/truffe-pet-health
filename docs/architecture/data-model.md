# Global data model: Truffe

> Version 1.14 · 2027-01-01 · Author: dynamodb-data-modeler · Status: baseline for slice 000 and every later slice
> Changes in 1.14 (T003, slice 011, from `specs/011-launch-readiness/data-model.md` v1.1 and its review §9, findings F-01 to F-14): first writers of **`MetricAggregate`** in three key families `METRICS#<yyyy-mm>` (monthly and cohort counters), `METRICS#ALL` (stocks `verifiedUsers#_`, `pets#<species>`, `firstPetUsers#_`, `usersWithTrip#_`) and `METRICS#META/COLLECTION` (`collectedFrom`), writers `metrics-aggregator` (stream) and direct `ADD`s in `api-identity`/`api-travel` (§4.4, §5.4); `UserCounters` metric markers `mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth` (conditional, never recreate a purged partition) (§4.1, §5.1); **`SummaryJob` never written** (synchronous PDF, 011 CL-01; reserved) and **`MonthlyActive` never written** (no writer in any slice; MAU derived from `UserActivity.lastSignInAt` month changes) (§4.1, §5.1, §8); `Document` sparse GSI2 **`DOCDELETE`** while `deleting` (user delete and pet purge unit), daily reconciler in `account-jobs` (§3, §4.1, §6); `document_rejected` notifications TTL 30 days (§8); AP-89 to AP-94 (§6); registry notes (§11); `metrics-aggregator` built with **4 patterns** and code allow-lists, exact JSON (§14); open points 7 and 8 closed, 12 moved to the record of processing (T052), 13 added (§17). No table, index, capacity, stream setting or TTL setting change.
> Changes in 1.13 (T002, slice 010, from `specs/010-travel-readiness/data-model.md` v1.1 §1 and its review §9): first writers of **`TravelPlan`** (`api-travel`; `trip-reevaluator` writes `latest`, `pet-purge-worker` removes pets; `entryLocal` split into `entryDate` + `entryTime`, `saved` dropped, `latest` summary with `resultHash` and `petOverall`, `defaultReminder`, `requestHash`), **`CheckResult`** (`rules` summary, per pet `items[]` with the checklist shape, snake_case statuses, `resultHash`, `trigger`; last 10 per plan) and **`PetTripLink`** (`lastDay`, no `entryAtUtc`) (§4.1, §4.2, §5.1, §5.2); `UserCounters.tripCount` ≤ 100 (§5.1); `NotificationEntry` kind `trip_change` with key **`NE#TRIPCHG#<tripId>#<notificationId>`** and the 004 attributes the re-plan and the sender need, `Notification` type `trip_result_changed` (§4.1, §5.1); `ReminderSeries.kind` `trip` and `trip_deadline`, `sourceTripId` written (§4.2, §5.2); `HealthRecord` echinococcus `timeZone` input stored in the existing `zone` attribute (§5.2); AP-33 to AP-35 refined (**AP-35 reads 37 `TRIPMONTH#` buckets**, `TRIP_FANOUT_MONTHS = TRIP_HORIZON_MONTHS + 12`, because `lastDay` may be entry + 365 days), AP-73 to AP-88 added (§6); five travel transactions (create ≤ 23, update ≤ 34, delete ≤ 23, evaluation store ≤ 10 with a `PROFILE` ConditionCheck, purge step 2 / ≤ 13) (§9); pet purge unit `trips` (§11); travel item sizes (§12); `trip-reevaluator` built with 4 patterns and code allow-lists (§14); open point 4 closed (§17). No table, index, capacity, stream or TTL setting change.
> Changes in 1.12 (T002, slice 009, from `specs/009-rabies-rules-engine/data-model.md` v1.1 §1 and its review §7): new **`RulesCatalog`** read model `RULES#<packId>/CATALOG` (published versions, open draft, used ids, verification overlay, `catalogVersion`; single writer `api-rules`) (§4.4, §5.4); first writers of `RulesVersion` (display id stored as **`versionId`**, `version` stays the numeric lock; `status` `draft`/`published` only, superseded derived; **no `LSI1SK`**: `lsi1.rulesEffective` deprecated, LSI1 no longer serves rules), `RulesVerification` and `ReferenceCaseRun` (`resultsGz`); `RulesVerificationState` and `ReferenceCase` never written (deprecated) (§3, §4.4, §5.4); `Pet.rabiesSnapshot` **never written**, the rabies status is computed on read (§5.2, open point 3 closed, §17); `Notification` type `rules_stale` with a deterministic `at` (§4.1); AP-12 extended and SC, AP-36 to AP-38 replaced, AP-49 shares its vaccination query with the rabies facts, AP-61 to AP-72 added (§6); six 009 transactions over `main` and `audit` (draft create 3, update 2, discard 3, run 3, publication 3, verification ≤ 14) (§9); `api-admin` allow-list unchanged (§11); item sizes, catalogue cap rule and the 10 s catalogue cache (§12); `trip-reevaluator` note (§14); no rules seed (§15). No table, index, capacity, stream or TTL setting change.
> Changes in 1.11 (T002, slice 008, from `specs/008-ai-governance-feedback/data-model.md` v1.1 §1 and its review §7): first writers of `AiConfig` (`api-admin`; the v1.10 example with `activeProvider`, `models.vertex`, `prices`, `disclosedProcessors` replaced: the item holds only `activeModelId`, `modelSettings`, `monthlyImportQuota`, `spendCapMicroUsd`, `fileLimits`, `version`; processor, region, allowed models, prices and approvals stay deploy config) and `AiConfigHistory` (SK **`HIST#<changedAt>#<version6>`**, `changed` in contract names, TTL 1 year) (§4.4, §5.4); `AiSpend` markers `alert80At`/`alert100At` (§4.4, §5.4); `Import` `META` pins `limits` and `modelSettings`, `configVersion = cfg-v<n>` (§4.3); first writer of `Feedback` (`api-feedback`; `category` snake_case, `importRef` replaces `field`/`page`, **`GSI2SK = <createdAt>#<category>#<sub>#<feedbackId>`** so the inbox filters by category on the KEYS_ONLY keys) (§3, §4.1, §5.1); AP-02, AP-31, AP-42 refined, AP-57 to AP-60 added (§6); the first **cross-table transactions with an audit item** (config change 3 items, resolve 2 items), the shared audit item builder and `ClientRequestToken` (§9); `CONFIG#ai` read strongly consistent on every `api-imports`/`api-admin` request, item sizes (§12); TTL anchors (§8); open points 9 and 11 closed (§17). No table, index, capacity, stream or TTL setting change.
> Changes in 1.10 (T002, slice 007, from `specs/007-ai-import-review/data-model.md` v1.1 §1, §4.1 and its review §10): first writers of `Import`, `ImportFile`, `ImportPageResult`, `ExtractionProposal` with their final attributes (`META`: `target`, statuses, `groups` ≤ 11 with the label derived at read, pins `processor`/`modelId`/`configVersion`/`promptVersion`, `quotaMonth`, `quotaReleased`, `quotaCommitted`, `requestHash`, `triggeredAt`, `workerRequestId`/`leaseUntil`/`continuation`, `confirmProgress`, `originalsJob`, `discardStep`; `version` bumped only by client-visible changes) (§4.3, §5.3); new **`ReminderProposal`** (`IMPORT#<id>/RPROP#<id>`, not exported) (§4.3, §5.3, §11); the **`IMPEXP#` GSI2 key is dropped** (never written: TTL + `isExpired` + the `imports/` and `uploads/` S3 lifecycles replace the expiry job; `gsi2.importExpiry` deprecated) (§3, §4.3, §6 AP-30, §12); `AiQuotaUsage` and `AiSpend` writers (007; readers 008), `AiSpend` per-model totals as **flat attributes** `usd:<modelId>` / `pages:<modelId>` written once per worker run (§5.4, §6 AP-29, §12); AP-27 to AP-31 refined and the 007 table 007-A to 007-W referenced (§6); import TTL rules and the **"no child outlives its `META`"** invariant, `PAGE#`/`PROP#` not extended at confirm (§8); the import confirmation algorithm replaced (deterministic `createRecord` keys `imp-<importId>-<proposalId>` instead of the base32(sha256) record id rule, contacts before records, per-proposal claim, no 25-item chunks) and the 007 transaction sizes (§9); S3 purge prefix `imports/<sub>/` (staging `uploads/<sub>/imports/…` already under `uploads/<sub>/`) (§11); import item sizes (§12). New S3 key family `imports/<sub>/<importId>/<fileId>/{original,pages/<n>.webp}` with a 30-day lifecycle (architecture §8.3). No table, index, capacity, stream or TTL setting change.
> Changes in 1.9 (T002, slice 006, from `specs/006-documents-vet-contacts/data-model.md` v1.1 §1 and its review §10): first writers of `Document` (statuses `pending_upload`, `processing`, `available`, `rejected`, `deleting`; `docType` snake_case; `sortDate` = `docDate ?? createdLocalDate`; `createdLocalDate`, `rejectedAt`, storage attributes `s3Key`, `pages`, `pageSizes`, `thumbKey`, `stagingVersionId`, `linkCount`, `deleteStep`; `renditionPrefix` dropped), `PetDocumentLink` (denormalised display fields and a new **LSI1 sort key `PDOC#<sortDate>#<docId>`**, no new index), `RecordDocumentLink` (pair, `page` written by 007 only), `VetContact` (`phoneE164`; `primaryForPetIds` **removed**, derived from the pets; LSI1 name `clinicName ?? vetName`) (§3, §4.1, §4.2, §5.1, §5.2); `Pet.primaryVetContactId` writer `api-contacts` without a `version` bump, `HealthRecord.vetContactId` and `docLinkCount` (§5.2); `UserCounters.storageBytesUsed` (committed at availability) and `contactsCount` writers, `AppConfig.storageQuotaBytes` reader (§5.1, §9); `Document` TTL 1 day while `pending_upload`/`processing`, 7 days once `rejected` (§4.1, §8); AP-25, AP-26, AP-32 refined, AP-53 to AP-56 added (§6); conditional link-pair deletes, the record-delete `docLinkCount` guard and the 006 transaction sizes (§9); pet purge unit `documents` (§11); `Document` ≤ ≈ 10 KB, `VetContact` ≤ ≈ 12 KB (§12). S3 key families `uploads/<sub>/docs/<docId>` and `vault/<sub>/<docId>/{original,pages/<n>.webp,thumb.webp}` are in architecture §8.3 (007 import staging moves to `uploads/<sub>/imports/<importId>/<fileId>`). No table, index, capacity, stream or TTL setting change.
> Changes in 1.8 (T002, slice 005, from `specs/005-health-records-dashboard/data-model.md` v1.1 §1 and its review §10): first writer of `HealthRecord` (per-category attributes, `searchText` bound: unique normalised tokens ≤ 3,000 code points, medication `date = start`, `reminderSeriesId`/`doseSeriesId`; `classificationOverride` removed, the computed rabies classification is derived at read time) (§5.2, §12); the GSI2 bucket `APPT#<date>` is **never written** (FR-077 reads the appointment series' pending occurrence through GSI1 `AGD#P#`; `gsi2.appointmentDue` deprecated, unused) (§3, §4.2, §12); `ReminderSeries.kind` gains the record-managed `dose` and `appointment` (`managedBy = 'record'`, `doseSchedule`, `courseStart`, `courseEnd`, `dosageText`; dose `currentSeq` = next dose by time, the dose chain) and `ReminderOccurrence.completedAt` (§4.2, §5.2); dose entries `L000` with strictly increasing send slots (§6 AP-50); AP-11 to AP-18 refined (timeline internal filter loop, health status, dashboard 4 GSI1 queries, doses list SC), AP-49 to AP-52 added (§6); 005 transaction sizes and the series-version rule for course edits (§9); `HealthRecord` worst-case size ≈ 24 KB (§12). `api-records` reads GSI1 (health status). No table, index, capacity, stream or TTL setting change.
> Changes in 1.7 (slice 004, `specs/004-reminders-calendar-email/data-model.md` v1.2 §10): `ReminderSeries.materialisedSeqs` (NS), `NotificationEntry.groupFailures` and `retrySlot` widened to any move aside, skip reasons `SENDER_ERROR` and `SES_UNKNOWN` (§5.1, §5.2, §7).
> Changes in 1.6 (T002, slice 004, from `specs/004-reminders-calendar-email/data-model.md` §1 and its review §9): `NotificationEntry` is one item per occurrence × lead with a `channels` attribute, SK `NE#<petId>#<seriesId>#<seq6>#<lead>` and digest `NE#DIGEST#<monday>` (no channel segment; no entry existed before 004, no migration), new lead `S001` (snooze), attributes `outcomes`, `retrySlot`, `computedWith`, `localDate`/`localTime`, pending TTL `sendAtUtc + 30 d` (§4.1, §5.1, §7, §8); `Notification` id is deterministic and time-ordered (`ulidTime(at)` + 16 hash characters, `Id26`), single writer `writeNotification(s)`, reminder notifications carry `petId` (§4.1, §5.1, §9); new `CalendarFilter` (`USER#<sub>/CALFILTER`, exported; §4.1, §5.1, §11); `UserCounters.notificationsReadBefore` (§5.1); `SweepWatermark` lease (§5.4); `ReminderSeries` anchor attributes `anchorDate`, `anchorSeq`, `currentSeq`, `endsBeforeSeq` replace `firstDue`/`nextSeq` (§5.2); `PROFILE` 004 writers (`emailDeliveryStatus = suppressed`, `emailSuppressedAt`, `emailSuppressedReason`, `notify.overdueFollowUps`) (§5.1); 004 rate-limit scopes (§5.4); AP-16 to AP-24 refined (§6); §7 rewritten for the in-process sender (CD-1 A, no `email-send` queue), email retries through re-queued slots and the month-12 peak; pet purge deletes the pet's reminder notifications (§11); open point 2 closed (D14: `AdminGetUser` at send time, no email copy). No table, index, capacity, stream or TTL setting change.
> Changes in 1.5 (T002, slice 003, from `specs/003-pet-profiles-weight/data-model.md` §1 and its review §8): new `PetPhotoUpload` (`PET#<petId>/PHOTOUP#<photoId>`, TTL 1 day; §4.2, §5.2, §8, §11); `Pet` photo attributes and the per-photo folder keys `photos/<sub>/<petId>/<photoId>/{source,display-<rev>,thumb-<rev>}.webp` (§5.2, §11); `Pet` attributes and writers of 003, `PetIdentification.normalisedNumber`, `Passport` model now derived at read time (not stored) (§5.2); sparse GSI2 bucket `PETPURGE` on `Pet` META while `status = deleting` (§3, §4.2, §6, §12); `UserCounters.activePets`/`petsTotal` writers (§5.1); `CONFIG#app` limits `maxActivePets`, `maxWeightEntriesPerPet` (§5.4); 003 rate-limit scopes and audit actions (§5.4); AP-07/07b/08/09/10 refined, AP-48 pet writes (§6); transaction sizes (§9); §11 "Pet deletion" is now the `pet-purge` workflow; note on `Pet` MODIFY stream volume for 010/011 (§14). No table, index, capacity, stream or TTL setting change.
> Changes in 1.4 (T002, slice 002, from `specs/002-account-privacy-backoffice/data-model.md` §1; ADR-0018): `LegalDocumentVersion` entity, `LEGAL#<type>` keys and the AP-04 query **removed** (legal versions are the repository manifest `packages/shared/src/legal/manifest.ts`; §4.4, §5.4, §6, §9, §11, §12, §15); new `PendingEmailChange` (`USER#<sub>/EMAILCHANGE`, TTL 24 h; §4.1, §5.1, §8, §11); `UserProfile` 002 attributes and writers, `UserActivity` first writers and inactivity attributes, `DataExport` lifecycle attributes and TTL, `AiQuotaUsage` support reset, `ConsentRecord` sources `update`/`first-sign-in` (§5.1); `DeletionEvidence` `pendingSub` + sparse GSI2 `PURGEPENDING` while the purge runs (§3, §4.4, §5.4, §6 AP-41, §11 step 9); 002 `JobWatermark` names, rate-limit scopes and audit actions, `AuditTargetType` `export`/`deletion`/`legal` (§5.4); AP-02 now resolves the email through Cognito (§6); `RegistryEntry.files` and the `api-admin` `LeadingKeys` allow-list (§11); open points 1 and 6 closed (§17). No table, index, capacity, stream or TTL setting change.
> Changes in 1.2 (T002, slice 001, from `specs/001-identity-access-i18n-pwa/data-model.md` §1): new `PendingSignUp` lookup (§4.4, §5.4, §8, §11); unknown-user `SignInLockout` key `LOCKOUT#<emailHmac>` and the `lockedUntil` attribute (§4.1, §4.4, §5.1, §5.4, §6 AP-05, §8, §11); `ConsentDocType` gains `age15` (§4.1, §5.1); first writers of `UserProfile` and `UserActivity` (§5.1); 001 rate-limit scopes and audit actions, `AuditTargetType` `email` (§5.4); legal baseline sequence 1 contract with 002 (§17). No table, index, capacity, stream or TTL setting change.
> Changes in 1.1 (T017, slice 000): §15 uses the classic `Table` construct only, open point 5 closed (fixed provisioned dev capacity, 0 auto-scaling alarms), seeds moved to the owning slices (000 plan D14), §2 pointer to the 000 data model for scan tags and `ScanCompleted`.
> Inputs: `architecture.md` (§8 to §13), ADR-0002, ADR-0003, ADR-0006, ADR-0007, `02-product-definition.md` (Business data entities, Roles & permissions, NFRs), `feature-map.md`.
> Code: `packages/shared/src/model/keys.ts` holds every key format and entity type name in this document. **When this document and `keys.ts` disagree, fix both in the same PR.**
> Scope: all MVP slices (000 to 011), forward compatible with v1.1 (F-022 push, F-023 ICS, F-037 sharing) and v2-mobile (F-045).

---

## 1. Principles

1. **Two tables** (ADR-0002): `truffe-pet-health-<env>-main` (single table, every application entity) and `truffe-pet-health-<env>-audit` (append-only). No other table without an ADR.
2. **Three partition families** carry all personal data:
   - `USER#<sub>`: everything user-level (profile, consents, documents, contacts, trips, notification entries, notifications, jobs, feedback).
   - `PET#<petId>`: everything about one pet (profile, identification, passport, weights, records, reminders, links, v1.1 grants). The ownership check stays **one GetItem** on `PET#<petId>/META` (`ownerId`). Read-only sharing (v1.1) needs no re-keying.
   - `IMPORT#<importId>`: one AI import with its files, page results and proposals (write-heavy during the pipeline, short-lived).
3. **Every user-owned item is reachable from the user**: either in `USER#<sub>`, or in a partition found through GSI1 (`PET#`, `IMPORT#`, `GRANT#`), or a lookup whose pointer sits in `USER#<sub>` (section 11).
4. **No `Scan` anywhere** (request paths, jobs, purge). Jobs use sparse GSI2 buckets.
5. **Few indexes**: 2 LSIs (free capacity-wise, they share the table throughput) and 2 GSIs on the main table; 2 GSIs on the audit table. Each is justified in section 3.
6. **Stable ids in primary keys, mutable sort orders in indexes**: a record whose date changes keeps its key; only `LSI1SK`/`LSI2SK` change.
7. Every item carries `entityType` (stream filters, registry checks), and every mutable item carries `version` (optimistic locking, `If-Match`), `createdAt`, `updatedAt`.

## 2. Tables

### 2.1 `truffe-pet-health-<env>-main`

| Attribute | Type | Role |
|---|---|---|
| `PK` | S | partition key |
| `SK` | S | sort key |
| `LSI1SK` | S | LSI1 sort key (by date / by name inside a partition) |
| `LSI2SK` | S | LSI2 sort key (health records by category + date) |
| `GSI1PK`, `GSI1SK` | S | GSI1 (owner collection) |
| `GSI2PK`, `GSI2SK` | S | GSI2 (sparse lookups and work queues) |
| `expiresAt` | N | TTL, epoch **seconds** |
| `entityType` | S | entity name from `ENTITY_TYPES` (not a key) |
| `version` | N | optimistic lock counter (not a key) |

Streams: `NEW_AND_OLD_IMAGES`. Encryption: AWS owned key (default; ADR-0013 keeps the CMK for S3 user content only; switching the table to the CMK is a one-line change if the owner wants it, at about $0.03 per 10k requests through KMS).

### 2.2 `truffe-pet-health-<env>-audit`

| Attribute | Type | Role |
|---|---|---|
| `PK` | S | `AUDIT#<yyyy-mm-dd>#<shard>` (shard 0..`AUDIT_SHARDS-1`, 1 shard in the MVP) |
| `SK` | S | `<tsIso>#<auditId>` |
| `GSI1PK`, `GSI1SK` | S | `ACTOR#<actorId>` / `<tsIso>#<auditId>` |
| `GSI2PK`, `GSI2SK` | S | `TARGET#<targetType>#<targetId>` / `<tsIso>#<auditId>` |
| `expiresAt` | N | TTL = ts + 365 days |

No stream. App roles: `PutItem` with `attribute_not_exists(PK)` and `Query` only. Explicit Deny on `UpdateItem`, `DeleteItem`, `BatchWriteItem` (architecture §17). TTL deletions are done by the service and are not affected by the Deny.

### 2.3 Non-table data contracts

The S3 malware-scan object tags (`scan-status`, `scan-engine`, `scan-db`), the scanned prefixes and the `ScanCompleted` EventBridge event are not DynamoDB items. They are documented in [`specs/000-platform-foundation/data-model.md`](../../specs/000-platform-foundation/data-model.md) §2 and §3 (contract for slices 003, 006 and 007). They add no entity type to `DATA_REGISTRY`.

## 3. Indexes and why each exists

| Index | Table | Keys | Projection | Used by | Why it is needed |
|---|---|---|---|---|---|
| **LSI1** | main | `PK` + `LSI1SK` | ALL | records timeline (AP-11), weights by date (AP-10), occurrences by due date in a pet (AP-15; (1.8) dose list of a course, SC), documents by date (AP-25; (1.9) the vault list `DOC#<sortDate>#<docId>` in the user partition, 006-B, **and** a pet's documents `PDOC#<sortDate>#<docId>` in the pet partition, 006-C), contacts by normalised name (AP-32; (1.9) list and import matching, 006-O), trips by last day (AP-33). (1.12) No rules use: AP-36 reads the `RulesCatalog` item, `RulesVersion` carries no `LSI1SK` | the base `SK` holds a stable id, so date or name order needs a second sort key **in the same partition**. An LSI gives it with strongly consistent reads and **no extra provisioned capacity** (important for the 25-unit free tier). Must be created with the table (slice 000) |
| **LSI2** | main | `PK` + `LSI2SK` | ALL | records by category then date (AP-12 rabies status ((1.12) strongly consistent, 009 rabies facts for AP-61 and the dashboard slots AP-62) and (1.8) timeline with one category, AP-14 duplicate detection, FR-066 status per valence, (1.8) health status AP-49) | the rabies path is hot (NFR-004) and needs `category + date` order. Only `HealthRecord` items carry it |
| **GSI1** "owner collection" | main | `GSI1PK = USER#<sub>`, `GSI1SK` | ALL | pets of an owner (AP-07), identification numbers (AP-09), active reminder series (AP-16), agenda of pending and past occurrences (AP-17, AP-18 dashboard; (1.8) dose chain current doses), (1.8) active series of one pet for the health status (AP-49, `begins_with RSER#<petId>#`), imports of a user (AP-27), v1.1 grants received (AP-47), purge and export enumeration (AP-45, 002 export walk), (1.9) pets naming a contact as primary vet (`begins_with PET#`, `primaryVetContactId` of the `META` copies: contact list and delete, AP-56) | these items live in `PET#` / `IMPORT#` partitions but must be listed **across pets of a user**. One overloaded GSI covers all of them. ALL projection because the dashboard and calendar render directly from it |
| **GSI2** "sparse lookups and work queues" | main | `GSI2PK`, `GSI2SK` | KEYS_ONLY | sweep slots (AP-20, AP-22), email lookup key (read by 004 `ses-events` to map an SES bounce or complaint to a user, and kept for uniqueness checks; since 002 the support search resolves emails through Cognito, AP-02), inactivity and purge-due buckets (AP-06), legal notice campaign (002), pending purges `PURGEPENDING` (AP-41 reconciler), pending pet purges `PETPURGE` (003, AP-48 reconciler), (1.14) documents stuck in `deleting` `DOCDELETE` (011, AP-93 reconciler), trips by month (AP-35), feedback inbox (AP-42; (1.11) the category is a `GSI2SK` segment, so a category filter needs no base read). (1.8) No `APPT#` bucket: FR-077 uses GSI1 `AGD#P#`. (1.10) No `IMPEXP#` bucket: unconfirmed imports expire by TTL and S3 lifecycle (AP-30) | global (cross-user) queries for jobs and staff. Every entry is **sparse** (the attribute exists only while the item is in the queue or lookup). KEYS_ONLY keeps the hot sweep writes small; consumers re-read the base item (they must re-check state anyway, ADR-0006) |
| **GSI1** "by actor" | audit | `ACTOR#<actorId>` / ts | ALL | AP-44 by actor | FR-194 filter |
| **GSI2** "by target" | audit | `TARGET#<type>#<id>` / ts | ALL | AP-44 by target | FR-194 filter. "By action" is a `FilterExpression` on a day or actor/target query, with the API bounding a day range to 31 days (no third GSI) |

Rejected: a separate GSI per job (more capacity units in dev, more write amplification); a GSI for records by date (LSI1 does it for free); an index for text search (FR-080 searches at most a few hundred records per pet in memory).

**LSI consequence**: with LSIs, an item collection (all items with the same `PK`, including LSI copies) is limited to **10 GB**. The largest collections are a pet partition (records, weights, dose history: about 1-3 MB after years) and a user partition (notifications for 13 months, documents metadata: about 1-2 MB). The idempotency partition per function (`IDEMP#<fn>`) is bounded by its 24 h TTL. No collection gets near 10 GB.

## 4. Key schema per entity

Notation: `<sub>` Cognito sub (UUID); other ids are ULIDs unless stated. **Deterministic ids** (`petId` and `weightId` from an `Idempotency-Key`, 003 CL-02; (1.6) reminder `seriesId`, 004 CL-02; import-confirmation `recordId`, §9) are 26 Crockford base32 characters but **not ULIDs** (any first character): validate them with `^[0-9A-HJKMNP-TV-Z]{26}$`, never with a strict ULID check (003 review F-11). `keys.ts` builder in the last column.

### 4.1 User partition `PK = USER#<sub>`

| Entity (`entityType`) | SK | LSI1SK | GSI1 | GSI2 | TTL | keys.ts |
|---|---|---|---|---|---|---|
| UserProfile (account + preferences + status) | `PROFILE` | | | `EMAIL#<emailHmac>` / `PROFILE` | | `keys.userProfile`, `gsi2.email` |
| UserCounters ((1.14) + metric markers `m*`, single writer `metrics-aggregator`, §5.1) | `COUNTERS` | | | | | `keys.userCounters` |
| UserActivity (last sign-in, inactivity) | `ACTIVITY` | | | `INACTIVE#<yyyy-mm>` / `<sub>` then `PURGEDUE#<yyyy-mm-dd>` / `<sub>` | | `keys.userActivity`, `gsi2.inactive`, `gsi2.purgeDue` |
| SignInLockout (known user; unknown-user variant in §4.4) | `LOCKOUT` | | | | 24 h | `keys.signInLockout` |
| PendingEmailChange (002) | `EMAILCHANGE` | | | | 24 h | `keys.pendingEmailChange` |
| LegalNoticeMarker (002, one per user and material legal campaign; no TTL, kept as notice evidence, FR-029) | `LEGALNOTICE#<type>#<seq4>` | | | | none | `keys.legalNotice(sub, type, seq)` (written by `account/jobs.ts`) |
| ConsentRecord (`docType`: `terms`, `privacy`, `disc1`, `disc2`, `age15`) | `CONSENT#<docType>#<acceptedAtIso>` | | | | | `keys.consentRecord` |
| Document (vault; (1.9) first writer 006) | `DOC#<docId>` | `DOC#<sortDate>#<docId>` ((1.9) `sortDate = docDate ?? createdLocalDate`) | | (1.14) while `status = deleting`: `DOCDELETE` / `<deleteRequestedAt>#<sub>#<docId>` (`deleteRequestedAt` = instant of the transition, no attribute of its own) | 1 day while `pending_upload` or `processing`; 7 days once `rejected`; none when `available` or `deleting` | `keys.document`, `lsi1.documentByDate`, `documentSortDate`, (1.14) `gsi2.docDelete(deleteRequestedAt, sub, docId)` |
| VetContact ((1.9) first writer 006) | `CONTACT#<contactId>` | `CONTACT#<normaliseName(clinicName ?? vetName)>#<contactId>` | | | | `keys.vetContact`, `lsi1.contactByName` |
| TravelPlan ((1.13) first writer 010 `api-travel`; `tripId = idFromKey(sub, 'trip', <Idempotency-Key>)`, `Id26`; `lastDay = returnDate ?? entryDate`, every key rewritten with it) | `TRIP#<tripId>` | `TRIP#<lastDay>#<tripId>` | | `TRIPMONTH#<yyyy-mm of lastDay>` / `<entryAtUtc>#<sub>#<tripId>` | | `keys.travelPlan`, `lsi1.tripByLastDay`, `gsi2.tripMonth` |
| CheckResult (last 10 per plan; (1.13) first writer 010, `evaluatedAt` with milliseconds) | `TRIP#<tripId>#RES#<evaluatedAtIso>` | | | | | `keys.checkResult` |
| NotificationEntry (1.6: one per occurrence × lead, `channels` attribute) | `NE#<petId>#<seriesId>#<seq6>#<lead>` (lead `L000`-`L060`, `F001`, `F007`, `S001`), digest `NE#DIGEST#<monday>`, (1.13) trip change email `NE#TRIPCHG#<tripId>#<notificationId>` (kind `trip_change`, 010) | | | pending only: `SLOT#<utcSlot>#<shard>` / `<sub>#<SK>` (a retried email points to its retry slot) | pending: `sendAtUtc` + 30 d; processed: + 30 d | `keys.notificationEntry`, `keys.digestEntry`, (1.13) `keys.tripChangeEntry`, `gsi2.slot` |
| SentMarker (dedupe user × planned slot × channel; 004 writes `email` only) | `SENT#<utcSlot>#<channel>` | | | | 30 days | `keys.sentMarker` |
| Notification (in-app centre; (1.13) type `trip_result_changed`, written by the 010 re-evaluator and fan-out inside the evaluation store transaction, id `notificationIdAt(evaluatedAt, 'trip#<tripId>#<resultHash>')`, params codes only; (1.12) type `rules_stale` for rules editors, written by `rules-staleness-job` with `dedupeKey = rules-stale#<packId>#<versionId>#<code>@<date>\|…` and a deterministic `at` = 00:00 Europe/Paris of the latest due day of the stale set, `link = /admin/rules`; 009 data model §2.5) | `NOTIF#<notificationId>` (1.6: `ulidTime(at)` + 16 Crockford characters of `sha256(dedupeKey)`, `Id26`; 002 items `NOTIF#<exportId>` stay valid) | | | | 13 months | `keys.notification`, `notificationIdAt` |
| CalendarFilter (004, last write wins) | `CALFILTER` | | | | none | `keys.calendarFilter` |
| AiQuotaUsage ((1.10) writer 007: reserve, release, commit; (1.11) readers 008 allowance (SC) and 002 support metadata/reset, both on the owner's time-zone month `quotaMonthOf(timeZone)`) | `QUOTA#<yyyy-mm>` | | | | (1.10) month end + 400 d (`if_not_exists`) | `keys.aiQuotaUsage` |
| MonthlyActive (MAU marker; (1.14) **never written**: no slice has a writer, 011 derives MAU from `UserActivity`; reserved) | `ACTIVE#<yyyy-mm>` | | | | 13 months | `keys.monthlyActive` |
| DataExport | `EXPORT#<exportId>` | | | | `pending`: requested + 8 d; `ready`: `availableUntil` + 1 d | `keys.dataExport` |
| ExportGate (1 per 24 h) | `EXPORTGATE` | | | | 25 h | `keys.exportGate` |
| SummaryJob (PDF; (1.14) **unused**: 011 renders the PDF synchronously and stores nothing (011 CL-01); reserved, AP-40 unused) | `SUMMARY#<jobId>` | | | | 1 day | `keys.summaryJob` |
| Feedback ((1.11) first writer 008 `api-feedback`; `feedbackId = idFromKey(sub, 'feedback', <Idempotency-Key>)`) | `FEEDBACK#<feedbackId>` | | | `FEEDBACK#<status>` / (1.11) `<createdAt>#<category>#<sub>#<feedbackId>` (only `GSI2PK` moves, at resolve) | `resolvedAt` + 365 days; none while `open` | `keys.feedback`, `gsi2.feedback(status, createdAt, category, sub, feedbackId)` |
| CalendarFeed (v1.1) | `ICS#<feedId>` | | | | | `keys.calendarFeed` |
| PushDevice (v1.1, v2) | `DEVICE#<deviceId>` | | | | 90 days after last delivery | `keys.pushDevice` |

### 4.2 Pet partition `PK = PET#<petId>`

| Entity | SK | LSI1SK | LSI2SK | GSI1 (`GSI1PK = USER#<ownerSub>`) | GSI2 | keys.ts |
|---|---|---|---|---|---|---|
| Pet | `META` | | | `PET#<status>#<petId>` | while `status = deleting` (003): `PETPURGE` / `<deletionRequestedAt>#<petId>` | `keys.pet`, `gsi1.pet`, `gsi2.petPurgePending` |
| PetIdentification | `IDENT` | | | `CHIP#<normalisedNumber>#<petId>` (when a number exists) | | `keys.petIdentification`, `gsi1.identificationNumber` |
| Passport | `PASSPORT#<passportId>` | | | | | `keys.passport` |
| WeightEntry | `WEIGHT#<weightId>` | `WEIGHT#<date>#<weightId>` | | | | `keys.weightEntry`, `lsi1.weightByDate` |
| PetPhotoUpload (003, TTL 1 day) | `PHOTOUP#<photoId>` | | | | | `keys.petPhotoUpload` |
| HealthRecord (all subtypes) | `REC#<recordId>` | `REC#<recordDate>#<recordId>` | `REC#<category>#<recordDate>#<recordId>` | | (1.8) none (`APPT#<date>` never written; `gsi2.appointmentDue` deprecated) | `keys.healthRecord`, `lsi1.recordByDate`, `lsi2.recordByCategory` |
| ReminderSeries (`kind`: `reminder`; (1.8) record-managed `dose` and `appointment`, `managedBy = 'record'`; (1.13) `trip` and `trip_deadline` with `sourceTripId`, user-editable, no `managedBy`) | `RSER#<seriesId>` | | | active series only: `RSER#<petId>#<seriesId>` | | `keys.reminderSeries`, `gsi1.activeSeries` |
| ReminderOccurrence | `OCC#<seriesId>#<seq6>` | `OCC#<dueLocal>#<seriesId>#<seq6>` | | `AGD#P#<dueDate>#<HH:MM or --:-->#<petId>#<seriesId>#<seq6>` (pending) / `AGD#H#...` (done, skipped, cancelled) | | `keys.reminderOccurrence`, `lsi1.occurrenceByDue`, `gsi1.agenda` |
| PetDocumentLink ((1.9) available documents only) | `PDOC#<docId>` | (1.9) `PDOC#<sortDate>#<docId>` | | | | `keys.petDocumentLink`, `lsi1.petDocumentByDate` |
| RecordDocumentLink (2 items) | `LINK#REC#<recordId>#DOC#<docId>` and `LINK#DOC#<docId>#REC#<recordId>` | | | | | `keys.recordDocumentLinks` |
| PetTripLink ((1.13) first writer 010, one per pet of the trip, moved when `lastDay` changes) | `TRIPREF#<lastDay>#<tripId>` | | | | | `keys.petTripLink` |
| ShareGrant (v1.1) | `GRANT#<viewerSub>` | | | `GSI1PK = USER#<viewerSub>`, `GRANT#<petId>` | | `keys.shareGrant`, `gsi1.grantReceived` |

### 4.3 Import partition `PK = IMPORT#<importId>`

(1.10) Sort order `FILE# < META < PAGE# < PROP# < RPROP#` (byte order), so `SK BETWEEN 'FILE#' AND 'META'` reads the files and `META` in one query. Ids are `Id26`, derived (CL-01 of spec 007): `importId = idFromKey(sub, 'import', <Idempotency-Key>)`, `fileId = idFromKey(sub, 'import-file', '<importId>#<index>')`, `proposalId` and `reminderProposalId` = `Id26` of a SHA-256. Attributes and operations: `specs/007-ai-import-review/data-model.md` §2 and §4.1.

| Entity | SK | GSI1 | GSI2 | TTL | keys.ts |
|---|---|---|---|---|---|
| Import | `META` | `USER#<sub>` / `IMPORT#<createdAt>#<importId>` | (1.10) none (`IMPEXP#` dropped; `gsi2.importExpiry` deprecated, unused) | draft: created + 1 d; submitted: created + 30 d; confirmed: removed (metadata kept with the account); discarded: created + 30 d until the children are deleted, then now + 1 d | `keys.import`, `gsi1.import` |
| ImportFile | `FILE#<fileId>` | | | same as `META` (draft 1 d, then created + 30 d); confirmed: confirmed + 30 d | `keys.importFile` |
| ImportPageResult | `PAGE#<fileId>#<page3>` | | | created + 30 d (1.10: not extended at confirm) | `keys.importPageResult` |
| ExtractionProposal | `PROP#<groupId>#<recordType>#<proposalId>` | | | created + 30 d (1.10: not extended at confirm) | `keys.extractionProposal` |
| ReminderProposal (1.10) | `RPROP#<reminderProposalId>` | | | confirmed + 30 d | `keys.reminderProposal` |

(1.10) **Invariant**: no child (`FILE#`, `PAGE#`, `PROP#`, `RPROP#`) expires after its `META`, so the GSI1-driven purge and export always reach it (007 data model §6).

(1.11, slice 008, `specs/008-ai-governance-feedback/data-model.md` §2.4) `META` pins, written inside the existing 007 transactions (no new item or write): `limits { maxFiles, maxPages }` at create (from `CONFIG#ai.fileLimits`; read by create and by the worker's `finalise`, default 30 pages when absent); `modelSettings { maxOutputTokens, temperature, timeoutSeconds }` at submit and at retry from `failed` (read by the worker's `extract`, defaults 2,000 / 0 / 60 when absent); `modelId` = the effective model (`CONFIG#ai.activeModelId` when still in `ai.allowedModels`, else `ai.defaultModelId`); `configVersion = cfg-v<CONFIG#ai.version>` (the 007 deploy hash while `CONFIG#ai` is absent). A retry from `partially_completed` keeps the original pins. `META` grows by ≤ 120 bytes (and its GSI1 copy). The pins are not exported (007 Import projection) and not shown to the user (NFR-027). A proposal is addressed by `proposalId` only through `Query begins_with PROP#` + the last SK segment (`proposalIdOf`): its SK starts with `<groupId>#<recordType>`, so no route can `GetItem` it by id (008 AP-59).

### 4.4 Global, staff-managed and lookup partitions

(1.12, slice 009; attributes, transactions and review in `specs/009-rabies-rules-engine/data-model.md` §2, §3 and §7) Sort order in `RULES#<packId>`: `CATALOG` < `RUN#` < `VER#` < `VERIFY#` (byte order; `begins_with VER#` never matches `VERIFY#`, and every prefix query ends with `#` after its variable segment). Single writer `api-rules`, every write in a transaction with its audit entry; no `RULES#` item carries an LSI or GSI key. The display id is stored as `versionId` (`2027.2`); `version` is the numeric optimistic lock of a draft (global §2.1).

| Entity | PK | SK | Other keys | TTL | keys.ts |
|---|---|---|---|---|---|
| RulesCatalog ((1.12) read model: `published[]`, `draft`, `usedVersions`, `verification` overlay, `catalogVersion`; first write = first draft create) | `RULES#<packId>` | `CATALOG` | | | `keys.rulesCatalog` |
| RulesVersion ((1.12) first writer 009; `status` `draft` → `published` only, every update and delete conditioned `#status = :draft`) | `RULES#<packId>` | `VER#<yyyy.nnnn>` (`rulesVersionSortKey(versionId)`) | (1.12) none: `LSI1SK` is not written (`lsi1.rulesEffective` deprecated, never written) | | `keys.rulesVersion` |
| RulesVerificationState | `RULES#<packId>` | `VERIFYSTATE#<yyyy.nnnn>` | (1.12) **never written** (replaced by `CATALOG.verification`) | | `keys.rulesVerificationState` (deprecated) |
| RulesVerification ((1.12) first writer 009, permanent history of FR-203) | `RULES#<packId>` | `VERIFY#<yyyy.nnnn>#<ruleCode>#<verifiedAt>` | | | `keys.rulesVerification` |
| ReferenceCase | `RULES#<packId>` | `CASE#<caseId>` | (1.12) **never written** in the MVP (cases are repository fixtures, 009 OQ-9) | | `keys.referenceCase` (deprecated) |
| ReferenceCaseRun ((1.12) first writer 009, in the run transaction) | `RULES#<packId>` | `RUN#<yyyy.nnnn>#<runAt>#<runId>` | | | `keys.referenceCaseRun` |
| AiConfig ((1.11) first writer 008 `api-admin` PUT, single writer; absent = deploy defaults, `version 0`; no seed) | `CONFIG#ai` | `CURRENT` | | | `keys.aiConfig` |
| AiConfigHistory ((1.11) written in the config change transaction, §9) | `CONFIG#ai` | (1.11) `HIST#<changedAt>#<version6>` (`changedAt` = `toISOString()`; `CURRENT` sorts before `HIST#`) | | `changedAt` + 365 days | `keys.aiConfigHistory(changedAt, version)` |
| AppConfig (limits: pets, storage, files, quotas) | `CONFIG#app` | `CURRENT` | | | `keys.appConfig` |
| AiSpend ((1.10) writer 007 `import-worker`, one `ADD` per run; (1.11) + conditional markers `alert80At`/`alert100At` by the same worker; readers 008 `api-imports` pause (SC) and `api-admin` gauge) | `AISPEND#<yyyy-mm>` (UTC month) | `TOTAL` | | (1.10) month end + 400 d | `keys.aiSpend` |
| MetricAggregate ((1.14) first writers 011: `metrics-aggregator` stream consumer, direct `ADD` in `api-identity` (sign-ups) and `api-travel` (quick checks); reader `api-admin`; counts only, names and dimensions from `packages/shared/src/metrics/catalogue.ts`) | `METRICS#<yyyy-mm>` (UTC event month, or cohort/due month for goal counters) | `<metric>#<dimension>` (`_` when none) | | | `keys.metricAggregate`, (1.14) `keys.metric(month, name, dim)` |
| MetricAggregate stock (1.14) | `METRICS#ALL` | `<stock>#<dimension>`: `verifiedUsers#_`, `pets#<species>`, `firstPetUsers#_`, `usersWithTrip#_` | | | `keys.metricStock(name, dim)` |
| MetricAggregate collection marker (1.14) | `METRICS#META` | `COLLECTION` (`collectedFrom`, set once with `attribute_not_exists`) | | | `keys.metricsCollection()` |
| SweepWatermark / JobWatermark | `SYS#JOBS` | `notification-sweep` / `<jobName>` | | | `keys.sweepWatermark`, `keys.jobWatermark` |
| RateLimitWindow | `RATE#<scope>#<subjectHash>` | `W#<windowStartEpoch10>` | | window end + 1 h | `keys.rateLimitWindow` |
| PendingSignUp (001) | `SIGNUP#<emailHmac>` | `SIGNUP` | | 7 days (refreshed on resend), deleted at confirmation | `keys.pendingSignUp` |
| SignInLockout, unknown user (001) | `LOCKOUT#<emailHmac>` | `LOCKOUT` | | 24 h after the last attempt | `keys.unknownSignInLockout` |
| DeletionEvidence | `DELETION#<hmac(sub)>` | `EVIDENCE` | GSI2 while the purge runs (002): `PURGEPENDING` / `<requestedAt>#<hmac>` | 3 years | `keys.deletionEvidence`, `gsi2.purgePending` |
| IdempotencyRecord (Powertools) | `IDEMP#<functionName>` | `<idempotency hash>` | | 24 h (`expiresAt`) | `pk.idempotency` |
| CalendarFeedLookup (v1.1) | `ICS#<tokenHash>` | `FEED` | | | `keys.calendarFeedLookup` |
| ShareInvite (v1.1) | `INVITE#<tokenHash>` | `INVITE` | | invite expiry | `keys.shareInvite` |
| AuditEntry (audit table) | `AUDIT#<day>#<shard>` | `<ts>#<auditId>` | GSI1 actor, GSI2 target | 1 year | `keys.auditEntry`, `auditIndexKeys` |

`<emailHmac>` is always the same value: hex HMAC-SHA-256 of the normalised email with the HKDF label `email-lookup` (the `EMAIL#` GSI2 suffix of `UserProfile`). The `SIGNUP#` and `LOCKOUT#` lookups hold no email address, no password and no code.

Countries (product entity) are part of the rules version content (country list, IANA zones, covered flag); their names are i18n catalogue entries. They have no item of their own.

## 5. Item examples (JSON, DynamoDB document form)

Shared example ids: owner `sub = 5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60`, pet `01JDX5K8Q2N3V4W5X6Y7Z8A9BC` (Truffe the dog), series `01JDX6A0R3MS7Z2C1B4E5F6G7H`. Timestamps are UTC.

### 5.1 User partition

```json
{ "PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "SK": "PROFILE", "entityType": "UserProfile",
  "GSI2PK": "EMAIL#9b1d0c...e4 (hex HMAC-SHA256 of the normalised email)", "GSI2SK": "PROFILE",
  "status": "active", "tokensValidAfter": "2026-11-20T10:00:00Z", "emailVerified": true,
  "displayName": "Claire", "language": "fr", "timeZone": "Europe/Paris", "homeCountry": "FR",
  "notify": { "emailReminders": true, "sendTime": "09:00", "defaultLeadDays": [7, 0], "weeklyDigest": false,
              "importReadyEmails": true, "overdueFollowUps": true },
  "emailDeliveryStatus": "delivering", "emailSuppressedAt": null, "emailSuppressedReason": null,
  "consents": { "terms": { "seq": 3, "at": "2026-11-20T10:01:00Z" }, "privacy": { "seq": 2, "at": "2026-11-20T10:01:00Z" },
                "disc1": { "seq": 1, "at": "2026-11-20T10:02:00Z" }, "disc2": { "seq": 1, "processor": "bedrock-eu", "at": "2026-11-21T08:00:00Z" } },
  "exportReady": { "exportId": "01JFA2B3C4D5E6F7G8H9J0K1L2", "availableUntil": "2026-12-29T10:05:00Z" },
  "mfaEnabled": false, "mfaResetAt": null, "deletionRequestedAt": null,
  "createdAt": "2026-11-20T09:58:00Z", "updatedAt": "2026-11-21T08:00:00Z", "version": 4 }
```
`status` ∈ `active`, `disabled` (support), `deleting` (002). `emailDeliveryStatus` ∈ `delivering` (default when absent), `suppressed` (004).
The email itself is **not** stored in the table (Cognito is the source). (1.6) The 004 sender reads it with `AdminGetUser` once per user group at send time (plan D14, open point 2 closed); there is no cached `email` attribute. Only the HMAC lookup key is stored.

**First writer (001)**: the post-confirmation trigger (`PostConfirmation_ConfirmSignUp`) creates `PROFILE` with `ConditionExpression: attribute_not_exists(PK)` (a retried invocation is a no-op) in one `TransactWriteItems` with the consent records and the deletion of the `PendingSignUp` item (AP-05b below, 5 items). It writes `status: active`, `emailVerified: true`, `language`, `timeZone` (default `Europe/Paris`), `homeCountry: FR`, `consents.terms` / `consents.privacy` (`{ seq, at }`), `tokensValidAfter` (= confirmation instant), `mfaEnabled: false`, `GSI2PK`/`GSI2SK`, `createdAt`, `updatedAt`, `version: 1`. 001 later updates `tokensValidAfter` (sign-out-all, password reset), `mfaEnabled` (a UI cache; staff gates read Cognito) and `language` (kept in sync with the Cognito `locale` attribute through `services/api/src/identity/profile.ts#setLanguage`). These updates are server-driven, single-attribute and last-writer-wins: `ConditionExpression attribute_exists(PK)`, `ADD version :1`, `SET updatedAt`, with no `If-Match`. The version still increments so that 002 `If-Match` writers detect the change. `notify` is not written by 001: readers treat a missing `notify` as the FR-017 defaults, and 002/004 write it lazily. `age15` is recorded only as a `ConsentRecord`, never in `PROFILE.consents`.

**Writers added by 002** (details in `specs/002-account-privacy-backoffice/data-model.md` §2.1):

| Attributes | Writer | Rule |
|---|---|---|
| `displayName`, `timeZone`, `homeCountry`, `notify` | `PUT /v1/me/preferences` | `If-Match`: `ConditionExpression version = :expected`, `SET …, version = version + 1, updatedAt` (FR-213) |
| `language` | same route through `profile.ts#setLanguage` (001) | Cognito `locale` first, then `PROFILE` |
| `consents.terms`, `consents.privacy`, `consents.disc1` | `POST /v1/me/acceptances` | `TransactWriteItems` with the `ConsentRecord` puts (≤ 4 items); `ADD version :1` |
| `status = disabled` / `active`, `tokensValidAfter` | support disable / enable | blind single-attribute update, `ADD version :1` |
| `status = deleting`, `tokensValidAfter`, `deletionRequestedAt`, `REMOVE GSI2PK, GSI2SK` | `startAccountDeletion` | deletion transaction, condition `#status <> :deleting` |
| `GSI2PK = EMAIL#<newHmac>` | email-change verify | blind, `ADD version :1` |
| `exportReady` | export worker (set), download route (remove) | blind |
| `mfaEnabled = false`, `mfaResetAt` | support MFA reset | blind; `mfaResetAt` removed by `POST /v1/me/mfa/enable` |
| `emailDeliveryStatus = delivering` | support suppression clear | blind; `suppressed` is written by 004 (`ses-events`) |

**Writers added by 004** (details in `specs/004-reminders-calendar-email/data-model.md` §2.9):

| Attributes | Writer | Rule |
|---|---|---|
| `notify.overdueFollowUps` | `PUT /v1/me/preferences` (002 schema extended) | optional, absent = `true` |
| `notify.emailReminders = false` | `POST /v1/email/unsubscribe` (public, HMAC token) | `#v = :v` condition on the read version, one retry |
| `emailDeliveryStatus = suppressed`, `emailSuppressedAt`, `emailSuppressedReason` | `ses-events` (bounce or complaint, user found through GSI2 `EMAIL#`) | blind, `attribute_exists(PK)`, `ADD version :1` |
| `emailDeliveryStatus = delivering`, `REMOVE emailSuppressedAt, emailSuppressedReason` | email-change verify (002, changed), support clear (002) | blind |

A change of `timeZone`, `notify.sendTime` or `notify.weeklyDigest` re-plans the user's pending entries (AP-21) through the 002 `onNotifyPreferencesChanged` hook. `emailReminders`, `overdueFollowUps` and the suppression are read at send time.

Readers treat a missing `notify` as the spec 002 CL-06 defaults, a missing `emailDeliveryStatus` as `delivering`, a missing `consents.disc1` as "not acknowledged". The session guard (AP-01) projects `status, tokensValidAfter, consents`.

```json
{ "PK": "USER#5f0c...5f60", "SK": "COUNTERS", "entityType": "UserCounters",
  "activePets": 2, "petsTotal": 2, "documents": 12, "imports": 3,
  "storageBytesUsed": 48213990, "contactsCount": 4, "tripCount": 2, "unreadNotifications": 1, "notificationsReadBefore": "2026-11-27T19:00:00.000Z",
  "updatedAt": "2026-11-28T08:00:00Z" }
```
(1.14) With the 011 metric markers (single writer `metrics-aggregator`; internal operational metadata, not exported, purged with the partition):
```json
{ "PK": "USER#5f0c...5f60", "SK": "COUNTERS", "entityType": "UserCounters", "activePets": 1, "petsTotal": 1,
  "mVerifiedAt": "2027-01-12T09:00:04.120Z", "mFirstPetAt": "2027-01-13T18:22:10Z", "mRetained30At": "2027-02-14T07:40:00Z",
  "mImportMonth": "2027-02" }
```
**Markers added by 011** (1.14, 011 data model §2.2, F-03): `SET #et = if_not_exists(#et, :t), <marker> = :v` with: `mVerifiedAt` (= `PROFILE.createdAt`, on the `UserProfile` INSERT) `attribute_not_exists(mVerifiedAt)` in a `TransactWriteItems` with a `ConditionCheck attribute_exists(PK)` on `PROFILE` (no `COUNTERS` is ever created for a purged user); every other marker `attribute_exists(mVerifiedAt) AND attribute_not_exists(<marker>)` (`mImportMonth`: `… AND (attribute_not_exists(mImportMonth) OR mImportMonth <> :m)`), so users verified before `collectedFrom` are never evaluated and a late stream record cannot recreate a purged item. A conditional failure means "already counted" (not an error). Every other writer of `COUNTERS` is an `UpdateItem` on its own attributes (checked in 011 review R-1: no `PutItem`, no condition on `m*`).
**Writers added by 010** (1.13): `tripCount` `ADD 1` in the trip create transaction (`attribute_not_exists(tripCount) OR tripCount < :max`, 100; else 409 `LIMIT_REACHED { limit: 'trips' }`), `ADD -1` in the trip delete transaction and in the `trips` purge unit's last-pet step (readers clamp at 0); `unreadNotifications` `ADD 1` in the evaluation store transaction that writes a `trip_result_changed` notification (004 read-before condition and its one retry). Every 010 update sets `entityType = if_not_exists(entityType, :t)`.
**Writers added by 006** (1.9): `storageBytesUsed` = sum of `sizeBytes` of the `available` and `deleting` documents: `ADD :size` only in the `doc-processor` availability transaction with `attribute_not_exists(storageBytesUsed) OR storageBytesUsed <= :quotaMinusSize` (a file larger than the quota is refused in code first), `ADD -:size` only in the transaction that deletes a `deleting` `DOC#` (user delete, pet purge unit); the fast refusal at the upload request reads it (SC) without writing. `contactsCount` `ADD 1` in the contact create transaction (`attribute_not_exists(contactsCount) OR contactsCount < :max`, 100), `ADD -1` in the contact delete transaction. Every 006 update sets `entityType = if_not_exists(entityType, :t)`. `documents` (read by the 002 support metadata, `admin/user-metadata.ts`) = number of `available` and `deleting` documents: `ADD 1` in the same availability transaction and `ADD -1` in the same final delete transaction as `storageBytesUsed` (exact by construction; readers clamp at 0). Quota: `CONFIG#app/CURRENT.storageQuotaBytes` (absent = 524,288,000), cached 60 s, re-read uncached before any refusal.
**Writers added by 004** (FR-100): `unreadNotifications` `ADD :n` in the `writeNotification(s)` transaction with the `NOTIF` puts (condition `attribute_not_exists(notificationsReadBefore) OR notificationsReadBefore < :createdAt`, one retry with a later `createdAt`); mark one read `ADD -1` in a transaction with the `NOTIF` update; "mark all read" `SET unreadNotifications = :zero, notificationsReadBefore = :now` (O(1): every `NOTIF` with `createdAt ≤ notificationsReadBefore` is shown as read); self-heal `SET unreadNotifications = :actual` when the centre has read the whole list (TTL removes unread notifications without a decrement); the pet purge `ADD -k` for the deleted unread reminder notifications. Readers clamp at 0.
**Writers added by 003** (FR-057, D15): `activePets` +1 on create and on reactivation (condition `attribute_not_exists(activePets) OR activePets < :max`, in the same transaction as the `META` write), −1 when an active pet is archived or its deletion is requested; `petsTotal` +1 on create, −1 in the pet purge's final transaction with the `META` delete (idempotent on retry, no `> 0` condition; readers clamp at 0). Every update sets `entityType = if_not_exists(entityType, :t)` (the item may not exist yet).
```json
{ "PK": "USER#5f0c...5f60", "SK": "ACTIVITY", "entityType": "UserActivity",
  "GSI2PK": "INACTIVE#2026-11", "GSI2SK": "5f0c...5f60",
  "lastSignInAt": "2026-11-28T07:55:00Z", "inactivityWarnedAt": null, "purgeDueOn": null, "noticeAttempts": null }
```
**First writer (001)**: the post-auth trigger, `UpdateItem USER#<sub>/ACTIVITY SET lastSignInAt = :now, GSI2PK = INACTIVE#<yyyy-mm of now>, GSI2SK = <sub>` (upsert, no condition). 002 adds the inactivity warning and purge cancellation (FR-215) on the same item.

**Writers added by 002** (FR-215, spec 002 CL-13):

| Writer | Operation |
|---|---|
| post-confirmation trigger and `POST /v1/me/consents` (001, changed) | `Put ACTIVITY { entityType, lastSignInAt: <confirmation instant>, GSI2PK: INACTIVE#<yyyy-mm>, GSI2SK: <sub> }` in the existing transaction: sizes 5 → 6 and 4 → 5 items. **Must be an unconditional upsert** (`SET entityType, lastSignInAt = if_not_exists(…), GSI2PK/GSI2SK = if_not_exists(…)`), not a `Put` with `attribute_not_exists(PK)`: post-auth has already created `ACTIVITY` before consent recovery runs (review F-01) |
| post-auth trigger (changed) | existing `SET` + `REMOVE inactivityWarnedAt, purgeDueOn, noticeAttempts`, `ReturnValues: UPDATED_OLD` (audit `account.inactivity.cancelled` when `purgeDueOn` existed) |
| `account-jobs` warning | `SET inactivityWarnedAt, purgeDueOn, GSI2PK = PURGEDUE#<purgeDueOn> REMOVE noticeAttempts`, condition `GSI2PK = :inactiveKey` (a concurrent sign-in wins) |
| `account-jobs` undelivered notice | `ADD noticeAttempts :1`, condition `GSI2PK = :inactiveKey` |
| `startAccountDeletion` | `REMOVE GSI2PK, GSI2SK` in the deletion transaction (condition `GSI2PK = :purgeDueKey` when `trigger = inactivity`) |

Dev accounts created before 002 that never signed in again have no `ACTIVITY` item (synthetic data, no backfill; prod has no user yet).
```json
{ "PK": "USER#5f0c...5f60", "SK": "EMAILCHANGE", "entityType": "PendingEmailChange",
  "newEmailHmac": "4c7d...", "newEmailMasked": "c***@example.com", "requestedAt": "2026-12-22T10:10:00Z", "expiresAt": 1798020600 }
```
`PendingEmailChange` (002, FR-018): one pending change at a time (every step-1 request overwrites it, like Cognito), deleted on successful verification, TTL 24 h (Cognito attribute-verification code validity); expired items are absent (`isExpired`). `newEmailHmac` is the `email-lookup` HMAC of the normalised new address; `newEmailMasked` is the first character + `***@` + domain. Not exported; purged with `USER#<sub>`. On verify: `UpdateItem PROFILE SET GSI2PK = EMAIL#<newEmailHmac>` then `DeleteItem EMAILCHANGE`.
```json
{ "PK": "USER#5f0c...5f60", "SK": "LOCKOUT", "entityType": "SignInLockout",
  "failedAttempts": 5, "lastAttemptAt": "2026-11-28T07:54:10Z", "lockedUntil": "2026-11-28T08:09:10Z", "expiresAt": 1796457250 }
```
`lockedUntil` (001) is set when `failedAttempts` reaches 5; the 5th attempt still goes to Cognito, the 6th within 15 minutes is denied (US-003). Writer: pre-auth trigger; reset: the post-auth trigger **deletes** the item. Update logic (no read-modify-write race): (1) `lockedUntil > now` → deny `TOO_MANY_ATTEMPTS`, no write; (2) `lockedUntil <= now` → `SET failedAttempts = 1, lastAttemptAt, expiresAt REMOVE lockedUntil`; (3) else `ADD failedAttempts :1 SET lastAttemptAt, expiresAt` (`UPDATED_NEW`), and when the result is ≥ 5 a second `UpdateItem SET lockedUntil = now + 15 min` with `failedAttempts >= :five AND attribute_not_exists(lockedUntil)`. The unknown-user variant (`LOCKOUT#<emailHmac>`, §5.4) uses the same logic and is never reset (TTL only).
```json
{ "PK": "USER#5f0c...5f60", "SK": "CONSENT#terms#2026-11-20T10:01:00Z", "entityType": "ConsentRecord",
  "docType": "terms", "seq": 3, "versionLabel": "3", "lang": "fr", "source": "sign-up", "acceptedAt": "2026-11-20T10:01:00Z" }
```
```json
{ "PK": "USER#5f0c...5f60", "SK": "CONSENT#age15#2026-12-20T09:00:00.100Z", "entityType": "ConsentRecord",
  "docType": "age15", "seq": 1, "versionLabel": "1", "lang": "fr", "source": "sign-up", "acceptedAt": "2026-12-20T09:00:00.100Z" }
```
At sign-up (001) three records are written (`terms`, `privacy`, `age15`), all with `source: "sign-up"` and the **original** `acceptedAt` of the `PendingSignUp` item (FR-003). `age15` is exported like the other consent records. 002 adds `source: "update"` (new material `terms`/`privacy` version accepted at the FR-029 gate) and `source: "first-sign-in"` (`disc1` acknowledgement), written by `POST /v1/me/acceptances` with `versionLabel` from the legal manifest (ADR-0018) and `lang` = account language.
```json
{ "PK": "USER#5f0c...5f60", "SK": "DOC#01JDY0Q4ZB7K2M3N4P5Q6R7S8T", "entityType": "Document",
  "LSI1SK": "DOC#2026-03-14#01JDY0Q4ZB7K2M3N4P5Q6R7S8T",
  "ownerId": "5f0c...5f60", "docId": "01JDY0Q4ZB7K2M3N4P5Q6R7S8T",
  "title": "Passeport européen", "docType": "eu_passport", "docDate": "2026-03-14", "sortDate": "2026-03-14",
  "createdLocalDate": "2026-11-21", "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"],
  "status": "available", "declaredMime": "application/pdf", "declaredSize": 2483120,
  "mime": "application/pdf", "sizeBytes": 2483120, "pages": 6,
  "pageSizes": [[1131, 1600], [1131, 1600], [1131, 1600], [1131, 1600], [1131, 1600], [1131, 1600]],
  "s3Key": "vault/5f0c...5f60/01JDY0Q4ZB7K2M3N4P5Q6R7S8T/original",
  "thumbKey": "vault/5f0c...5f60/01JDY0Q4ZB7K2M3N4P5Q6R7S8T/thumb.webp",
  "stagingVersionId": "3sL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY", "linkCount": 1,
  "importId": "01JDXZ9C2D3E4F5G6H7J8K9M0N",
  "createdAt": "2026-11-21T08:10:00Z", "updatedAt": "2026-11-21T08:12:00Z", "version": 3 }
```
(1.9, slice 006; details in `specs/006-documents-vet-contacts/data-model.md` §2.1) `docType` ∈ `eu_passport`, `vaccination_record`, `prescription`, `invoice`, `lab_result`, `insurance_certificate`, `official_proof`, `other` (snake_case; the v1.8 example `eu-passport` was never written). `status` ∈ `pending_upload` → `processing` → `available` | `rejected` (`reason`, `rejectedAt`), `available` → `deleting` (`deleteStep` `links` \| `objects` \| `item`) → deleted; `pending_upload`, `rejected` and a `processing` item older than 15 minutes (shown `rejected: processing_failed`, derived, never stored) are deleted at once. Every transition is conditional on the status (single writer per arrow: `api-documents` or `doc-processor`). `sortDate = docDate ?? createdLocalDate` (the owner's local date at creation, kept so that clearing `docDate` restores the order). `sizeBytes` is the stored original after sanitising (the quota unit), `pageSizes` the `[width, height]` of the page renditions (CLS). `renditionPrefix` of the earlier example is dropped: every key derives from `documentS3Keys` in `keys.ts`. `importId` is written by 007 only. `notes` ≤ 2,000, `title` 1-120. `version` +1 on every metadata change and status transition, and when a link attaches a new pet (AP-55).
```json
{ "PK": "USER#5f0c...5f60", "SK": "CONTACT#01JDY1A2B3C4D5E6F7G8H9J0K1", "entityType": "VetContact",
  "LSI1SK": "CONTACT#clinique veterinaire des lilas#01JDY1A2B3C4D5E6F7G8H9J0K1",
  "ownerId": "5f0c...5f60", "contactId": "01JDY1A2B3C4D5E6F7G8H9J0K1",
  "clinicName": "Clinique Vétérinaire des Lilas", "vetName": "Dr Martin", "phone": "01 23 45 67 89", "phoneE164": "+33123456789",
  "email": "accueil@vet-lilas.example", "address": "12 rue des Lilas\n75019 Paris",
  "emergency": false,
  "createdAt": "2026-11-21T09:00:00Z", "updatedAt": "2026-11-21T09:00:00Z", "version": 1 }
```
(1.9, slice 006) `primaryForPetIds` is **not stored** (it was in the v1.8 example): the contact view derives it from `Pet.primaryVetContactId` (GSI1 `PET#` copies; write responses compute it from the write). `clinicName`/`vetName` ≤ 120 (at least one; the LSI1 name is `clinicName ?? vetName`), `phone` as typed ≤ 30 and `phoneE164` (`libphonenumber-js`), `email` ≤ 254, `address` ≤ 300, `website` (`http(s)`) ≤ 300, `notes` ≤ 2,000, `emergency`. Absent attributes are omitted, not `null`. ≤ 100 contacts per account (`COUNTERS.contactsCount`). `contactId = idFromKey(sub, 'contact', <Idempotency-Key>)`.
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
  "requestHash": "5d2a…(64 hex)",
  "createdAt": "2026-11-25T18:00:00.000Z", "updatedAt": "2026-11-28T08:00:00.000Z", "version": 3 }
```
(1.13, slice 010; attributes, writers and review in `specs/010-travel-readiness/data-model.md` §2.1 and §9) The v1.0 example (`entryLocal`, `saved`, `action-needed`) was never written. `name` 1-80 code points, never logged; `petIds` 1-10, the user's order (the first active pet anchors the default reminder); `origin` in `COUNTRY_CODES`, `destination` in `COUNTRY_CODES` ∪ {`GB-NIR`}; `entryTime` null when not required (`12:00` used for the evaluation); `entryZone` = `countryZones[destination]` of the version used at the last write (shared `COUNTRY_ZONES` default for a not-covered destination); `entryAtUtc` ISO `…Z`. `latest` summarises the newest `RES#` (dashboard, calendar, sender, hash comparison). `defaultReminder` is written in the create transaction (deterministic `seriesId`), `{ …, deleted: true }` once the trip view sees the series gone (never recreated), removed by the `trips` purge unit when its pet is purged. `requestHash` (create only, not exported) separates a create replay (200) from a reused key (409 `idempotency_key_reused`). `version` +1 on every write (owner edit, evaluation store, purge unit). Readers derive "past" as `lastDay < today` in the **owner's** zone. Every write rewrites `LSI1SK`, `GSI2PK`, `GSI2SK` from `lastDay`, `entryAtUtc`, owner and id; the LSI1 copy (projection ALL) is written on every update, the GSI2 KEYS_ONLY copy only when a key attribute changes.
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
(1.13, slice 010) The v1.0 example (`rule`, `explanationKey`, `legalBasis`, `action-needed`) was never written. Statuses are the engine's snake case. `trigger` ∈ `create`, `update`, `view`, `pet_change`, `rules_published` (`daily` reserved). `rules` is the 009 `rulesUsed` summary; legal-basis texts are not stored (re-read from the immutable version in the caller's language). No pet name, no pet value beyond the item params. `resultHash` = SHA-256 of the canonical JSON of everything except `evaluatedAt` and `trigger`. A result is stored only when the hash differs from `latest.resultHash`; the writer keeps the newest 10 (keys read SC, every key beyond the newest 9 deleted in the same transaction). Quick-check results are never stored. Immutable once written (no `version`).
```json
{ "PK": "USER#5f0c...5f60", "SK": "NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001#L030", "entityType": "NotificationEntry",
  "GSI2PK": "SLOT#2027-03-11T08:00#0", "GSI2SK": "5f0c...5f60#NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001#L030",
  "kind": "reminder", "status": "pending", "channels": ["email", "inapp"],
  "occurrenceId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC.01JDX6A0R3MS7Z2C1B4E5F6G7H.000001", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "localDate": "2027-03-11", "sendAtUtc": "2027-03-11T08:00:00Z", "slot": "2027-03-11T08:00",
  "computedWith": { "timeZone": "Europe/Paris", "sendTime": "09:00" }, "attempts": 0,
  "expiresAt": 1807344000, "createdAt": "2026-11-21T08:21:00Z", "version": 1 }
```
(1.6) One entry per occurrence × lead (spec 004 plan D5): the channels are an attribute, and the preferences (`emailReminders`, follow-ups, suppression) are checked at send time. `localDate` (and `localTime` for lead 0 on a timed occurrence) lets AP-21 re-plan without reading the occurrence. `slot` is the **planned** slot: it names the email marker and the in-app dedupe key and guards every sender write (`#status = :pending AND #slot = :slot`). (1.7) After a failed user group or an SES error, the entry is re-queued in a later slot through `GSI2PK` and `retrySlot` (`groupFailures` counts the group failures, ≤ 3; `attempts` ≤ 3 for SES errors; within 24 h of `slot`). Three group failures give `skipped` with reason `SENDER_ERROR`; an email outcome still unknown after 15 min gives `SES_UNKNOWN` and is never resent (004 data-model §10.2-§10.3). After processing: `status = sent | skipped`, `reason`, `outcomes` (per channel, for example `{ "inapp": "sent", "email": "skipped:NO_SENDER" }`), `sentAt`, `GSI2PK`/`GSI2SK`/`retrySlot` removed, `expiresAt = sentAt + 30 d`. Pending `expiresAt` = `sendAtUtc + 30 d`, recomputed on re-plan.
```json
{ "PK": "USER#5f0c...5f60", "SK": "NE#DIGEST#2026-11-30", "entityType": "NotificationEntry",
  "GSI2PK": "SLOT#2026-11-30T08:00#0", "GSI2SK": "5f0c...5f60#NE#DIGEST#2026-11-30",
  "kind": "digest", "status": "pending", "channels": ["email"], "localDate": "2026-11-30",
  "sendAtUtc": "2026-11-30T08:00:00Z", "slot": "2026-11-30T08:00", "computedWith": { "timeZone": "Europe/Paris", "sendTime": "09:00" },
  "expiresAt": 1798617600, "version": 1 }
```
```json
{ "PK": "USER#5f0c...5f60", "SK": "NE#TRIPCHG#01JDZ2B3C4D5E6F7G8H9J0K1L2#01M86938000P7Q2R4S6T8V0W2X", "entityType": "NotificationEntry",
  "GSI2PK": "SLOT#2026-11-28T08:05#2", "GSI2SK": "5f0c...5f60#NE#TRIPCHG#01JDZ2B3C4D5E6F7G8H9J0K1L2#01M86938000P7Q2R4S6T8V0W2X",
  "kind": "trip_change", "status": "pending", "channels": ["email"], "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2",
  "localDate": "2026-11-28", "localTime": "09:05", "sendAtUtc": "2026-11-28T08:05:00Z", "slot": "2026-11-28T08:05",
  "computedWith": { "timeZone": "Europe/Paris", "sendTime": "09:00" }, "attempts": 0,
  "params": { "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2", "destination": "IE", "from": "pass", "to": "action_needed",
              "reasonItem": "echinococcus", "reasonKey": "missing" },
  "expiresAt": 1797408300, "createdAt": "2026-11-28T08:00:00.000Z", "version": 1 }
```
(1.13, slice 010, CL-16) The email copy of a `trip_result_changed` notification, put in the same evaluation store transaction when `notify.emailReminders` is on, at the next 5-minute slot. The last SK segment is the `notificationId` of that notification (a hash prefix would repeat when a result flips back within the 30-day TTL and cancel the store). `channels` is a **String Set** (`email` only, as every entry). It carries `localDate`, `localTime` and `computedWith` because the 004 re-plan (AP-21) and the sender's lazy re-plan read them on every pending `NE#` item; it has no `occurrenceId` and no `petId`, so the pet purge (`NE#<petId>#`), the pet-status listener and the digest prefix never match it. The sender handles `kind = trip_change` before the occurrence checks (email only, template `trip_change`; `TRIP_GONE` when the trip was deleted; with SES off `skipped: NO_SENDER`). Account deletion strips its `GSI2PK`/`GSI2SK` like every pending entry.
```json
{ "PK": "USER#5f0c...5f60", "SK": "SENT#2027-03-11T08:00#email", "entityType": "SentMarker",
  "state": "sent", "entrySks": ["NE#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001#L030"], "includesDigest": false,
  "attempts": 1, "sesMessageId": "0102018f...", "at": "2027-03-11T08:01:12Z", "expiresAt": 1807344072 }
```
`state`: `sending` (put with `attribute_not_exists(PK)`) → `sent` | `skipped` | `failed`. `failed` only when SES answered with an error; a timeout or unknown outcome leaves `sending`, which is never resent (alarm after 15 min). `failed → sending` with `attempts < 3` by the run that reads the re-queued entries. A `sent`/`skipped` marker with pending entries (crash after the send) makes the sender finalise the `entrySks` without calling SES.
```json
{ "PK": "USER#5f0c...5f60", "SK": "NOTIF#01M8693800Q3V8X1B6N9R2T5W7", "entityType": "Notification",
  "type": "reminder", "channel": "inapp", "read": false, "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "titleKey": "notifications.reminder.lead",
  "params": { "occurrenceId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC.Z7Q2M9C1K8T3N6V0B5X2R7W1HA.000001", "dueDate": "2026-12-01", "leadDays": 7,
              "petName": "Rex", "title": "Vermifuge" },
  "link": "/app/calendar?occurrence=01JDX5K8Q2N3V4W5X6Y7Z8A9BC.Z7Q2M9C1K8T3N6V0B5X2R7W1HA.000001",
  "createdAt": "2026-11-24T08:00:41Z", "expiresAt": 1829721641 }
```
(1.6) `notificationId = ulidTime(at) + crockford(sha256(dedupeKey))[0..16]` (`notificationIdAt` in `keys.ts`). `at` always comes from persisted or event data (reminders: the entry's planned slot; exports: `DataExport.readyAt`; security events: the instant captured with the event id), so a retry rewrites the same key and the `attribute_not_exists(PK)` put is a no-op. `dedupeKey`: `<entrySK>#<slot>`, `export#<exportId>`, `security#<action>#<eventId>`. Newest first with `ScanIndexForward=false`. Every writer goes through `notifications/write.ts` (`writeNotification`, or `writeNotifications` for a sender group: ≤ 99 puts + one `COUNTERS ADD :n`). `type` values: spec 004 CL-17 (`export_ready`, …); the 002 items `NOTIF#<exportId>` with `type: "export-ready"` are read as `export_ready` (dev only, no migration). `petId` is set on reminder types only (pet purge, §11).
```json
{ "PK": "USER#5f0c...5f60", "SK": "CALFILTER", "entityType": "CalendarFilter",
  "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"], "categories": ["medication"], "updatedAt": "2026-12-24T10:00:00Z" }
```
`CalendarFilter` (004, FR-085, spec CL-14): ≤ 20 `petIds`, categories among the 7; `PutItem` (last write wins, no `version`), no TTL; unknown or archived pets are ignored on read. Exported (a user preference), purged with `USER#<sub>`.
```json
{ "PK": "USER#5f0c...5f60", "SK": "QUOTA#2026-11", "entityType": "AiQuotaUsage",
  "importsCounted": 3, "importsCommitted": 2, "pages": 9, "resetBy": null, "resetAt": null, "expiresAt": 1829000000 }
```
Support reset (002, CL-18): `UpdateItem USER#<sub>/QUOTA#<month> SET importsCounted = :zero, resetBy = :staffSub, resetAt = :now, entityType = if_not_exists(entityType, :t), expiresAt = if_not_exists(expiresAt, :ttl13m)` (upsert). 007 keeps `importsCommitted` and its own condition. (1.10) 007 writers: reserve at submit and retry-from-failed (`ADD importsCounted :one`, `attribute_not_exists(importsCounted) OR importsCounted < :limit`), release on failure and on discard of a `queued`/`processing` import (`ADD importsCounted :minusOne`, **no condition**: it runs in the status transaction; readers clamp at 0 after a support reset), commit at the first ready (`ADD importsCommitted :one, pages :n`); each sets `expiresAt = if_not_exists(expiresAt, <month end + 400 d>)` and `updatedAt`. Idempotency flags `quotaReleased` / `quotaCommitted` live on the import `META` (007 data model §4.1 steps 7, 9, 10).
```json
{ "PK": "USER#5f0c...5f60", "SK": "ACTIVE#2026-11", "entityType": "MonthlyActive", "firstSeenAt": "2026-11-01T07:10:00Z", "expiresAt": 1828400000 }
```
(1.14) **Not written** (reserved shape): no slice writes `ACTIVE#`. The 011 aggregator counts `mau#_` from `UserActivity` records whose `lastSignInAt` UTC month changed (INSERT, or MODIFY across a month boundary): once per user and month.
```json
{ "PK": "USER#5f0c...5f60", "SK": "EXPORT#01JFA2B3C4D5E6F7G8H9J0K1L2", "entityType": "DataExport",
  "status": "ready", "requestedAt": "2026-12-22T10:00:00Z", "readyAt": "2026-12-22T10:05:00Z",
  "availableUntil": "2026-12-29T10:05:00Z", "s3Key": "exports/5f0c...5f60/01JFA2B3C4D5E6F7G8H9J0K1L2.zip",
  "sizeBytes": 51234567, "downloadedAt": null, "failureCode": null, "expiresAt": 1798625100, "version": 3 }
```
`status`: `pending` → `ready` | `failed` | `cancelled`, each transition conditional on `#status = :pending` (002). TTL: `pending` = `requestedAt` + 8 d; `ready` = `availableUntil` + 1 d; the S3 `exports/` 7-day lifecycle stays the hard limit on the object. Readers return 410 after `availableUntil`. The export worker also writes one `Notification` (`type: "export-ready"`) and `PROFILE.exportReady`. The daily reconciler marks `pending` exports older than 24 h `failed` and deletes `EXPORTGATE` (a failed request does not consume the daily export).
```json
{ "PK": "USER#5f0c...5f60", "SK": "EXPORTGATE", "entityType": "ExportGate", "lastRequestedAt": "2026-11-28T08:00:00Z", "expiresAt": 1794733200 }
```
```json
{ "PK": "USER#5f0c...5f60", "SK": "SUMMARY#01JE0D...", "entityType": "SummaryJob",
  "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "status": "ready", "language": "en",
  "sections": ["identification", "vaccinations", "allergies"], "includeOwner": false,
  "s3Key": "summaries/5f0c...5f60/01JE0D....pdf", "expiresAt": 1794902400 }
```
(1.14) **Not written** (reserved shape): 011 returns the PDF in the response and stores no item and no `summaries/` object (011 CL-01, ADR-0003 amendment).
```json
{ "PK": "USER#5f0c...5f60", "SK": "FEEDBACK#01JG3M...", "entityType": "Feedback",
  "GSI2PK": "FEEDBACK#open", "GSI2SK": "2026-12-28T09:20:00.000Z#extraction_problem#5f0c...5f60#01JG3M...",
  "category": "extraction_problem", "text": "Le numéro de lot est A123B, pas A1238",
  "importRef": { "importId": "01JG2...", "proposalId": "01JG2P...", "field": "batch",
                 "fileId": "01JG2F...", "page": 2, "source": "upload" },
  "pagePermissionUntil": "2027-01-27T09:20:00.000Z",
  "status": "open", "createdAt": "2026-12-28T09:20:00.000Z", "requestHash": "41ab...", "version": 1 }
```
(1.11, slice 008; details in `specs/008-ai-governance-feedback/data-model.md` §2.5) The v1.10 example (`extraction-problem`, `importId`/`field`/`page` attributes, GSI2SK without category) was never written. `category` ∈ `bug`, `idea`, `rule_error`, `other`, `extraction_problem` (snake_case, immutable; `extraction_problem` only with `importRef`). `text` 1-2,000 code points after trim and control-character removal, stored as written, never logged. `context.screen` = route pattern (optional). `importRef` holds ids only, chosen by the server from the proposal field's source (`source` `upload` | `vault`, `docId` for vault sources). `pagePermissionUntil = createdAt + 30 d` only when the user ticked the permission; the page route requires `#status = open AND pagePermissionUntil > now`. Create: `PutItem` `attribute_not_exists(PK)` with `ReturnValuesOnConditionCheckFailure: ALL_OLD` (same `requestHash` → replay 200, else 409 `idempotency_key_reused`). On resolve (2-item transaction with the audit entry, §9): `SET #status = resolved, resolvedAt, resolvedBy, GSI2PK = FEEDBACK#resolved, expiresAt = resolvedAt + 365 d REMOVE pagePermissionUntil ADD #version :one` (`#version = :v AND #status = :open`); no reopen. Export projection `{ feedbackId, category, text, context, importRef: { importId, field }, status, createdAt, resolvedAt }` (`requestHash` and the permission dates are not exported). Purged with `USER#<sub>`, open or resolved.
```json
{ "PK": "USER#5f0c...5f60", "SK": "ICS#01JF...", "entityType": "CalendarFeed",
  "tokenHash": "c2f1...", "petIds": ["*"], "createdAt": "2027-03-01T10:00:00Z", "revokedAt": null }
```
```json
{ "PK": "USER#5f0c...5f60", "SK": "DEVICE#01JF...", "entityType": "PushDevice",
  "platform": "web", "label": "Pixel 8 · Chrome", "endpointRef": "<encrypted subscription or SNS endpoint ARN>",
  "createdAt": "2027-03-01T10:00:00Z", "lastDeliveryAt": "2027-03-02T08:00:00Z", "expiresAt": 1780387200 }
```

### 5.2 Pet partition

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "META", "entityType": "Pet",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "PET#active#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "ownerId": "5f0c...5f60", "status": "active", "name": "Truffe", "species": "dog", "sex": "female", "neutered": true,
  "birthDate": "2021-04", "birthDateApproximate": true, "breed": "Lagotto Romagnolo", "colour": "brun",
  "frenchCategory": "none",
  "photoId": "01JFA0P6M3Q8R2S4T6V8W0X2Y4", "photoKey": "photos/5f0c...5f60/01JDX5K8Q2N3V4W5X6Y7Z8A9BC/01JFA0P6M3Q8R2S4T6V8W0X2Y4/source.webp",
  "photoRev": 2, "photoCrop": { "left": 0.12, "top": 0.05, "size": 0.8 }, "photoWidth": 2048, "photoHeight": 1536,
  "photoRequestedAt": "2026-11-28T07:58:10.000Z", "photoUpdatedAt": "2026-11-28T08:00:00.000Z", "weightCount": 6,
  "statusChangedAt": null, "deletionRequestedAt": null,
  "primaryVetContactId": "01JDY1A2B3C4D5E6F7G8H9J0K1", "notes": null,
  "createdAt": "2026-11-20T10:05:00Z", "updatedAt": "2026-11-28T08:00:00Z", "version": 6 }
```
**003 attributes and writers** (details in `specs/003-pet-profiles-weight/data-model.md` §2): `status` ∈ `active`, `deceased`, `rehomed`, `deleting`; `GSI1SK` rewritten on every status change; `GSI2PK = PETPURGE`, `GSI2SK = <deletionRequestedAt>#<petId>` only while `deleting`. `version` moves on profile and status writes only; identification, passport and photo writes `SET updatedAt` on `META` in the same request (CL-10). `weightCount` is maintained in the weight add/delete transactions (cap `maxWeightEntriesPerPet`). `photo*` attributes are written by `doc-processor` with the condition `ownerId = :sub AND #status = :active AND (attribute_not_exists(photoRequestedAt) OR photoRequestedAt <= :thisRequestedAt)` (newest request wins; ISO strings always from `toISOString()`); photo removal `REMOVE`s them except `photoRequestedAt`, which it sets to now. `photoKey` points at the uncropped sanitised `source` rendition (the exported file). (1.12) `rabiesSnapshot` is **never written** (009 plan D2). (1.9) `primaryVetContactId` is written by `api-contacts` only (slice 006): set with `UpdateItem SET primaryVetContactId, updatedAt` conditioned `ownerId = :sub AND #status = :active`, always in a transaction that holds the contact (contact create/patch, or [ConditionCheck `CONTACT#` `attribute_exists(PK)`, Update `META`] for `PUT /v1/pets/{petId}/primary-vet`); cleared with `REMOVE` conditioned `primaryVetContactId = :cid` (any status). **No `version` bump** (the 003 pet form keeps its lock). Readers treat an id whose contact is missing as "no primary vet" (a delete racing a set through the eventually consistent GSI1 look-up can leave one). Every `META` write also writes the GSI1 copy (projection ALL): see the dev capacity notes of the 003 data model §4.
(1.12) The rabies status is computed on every read by the 009 rules service from `META`, `IDENT`, the rabies vaccinations (AP-12) and the cached rules catalogue (AP-36), so nothing is stored on the pet and nothing goes stale with time, rules publications or record changes (open point 3 closed). No 009 write touches the pet partition.
```json
{ "PK": "PET#01JDX5...", "SK": "IDENT", "entityType": "PetIdentification",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "CHIP#250269812345678#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "ownerId": "5f0c...5f60", "type": "microchip", "number": "250 269 812 345 678", "normalisedNumber": "250269812345678",
  "date": "2021-06-01", "location": "left neck", "isoCompliant": true,
  "createdAt": "2026-11-20T10:06:00Z", "updatedAt": "2026-11-20T10:06:00Z", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "PASSPORT#01JDX7...", "entityType": "Passport",
  "ownerId": "5f0c...5f60", "number": "FR-2502698-01234", "issueDate": "2021-06-01", "issuingVet": "Dr Martin", "country": "FR",
  "modelOverride": null, "current": true, "createdAt": "2026-11-20T10:06:00Z", "updatedAt": "2026-11-20T10:06:00Z", "version": 1 }
```
(1.5) The passport model and acceptance are **derived at read time** (`passportStatus(passport, today)` in `packages/shared/src/pets/passport.ts`) and never stored, so 009/010 can change the rule source without a backfill; `modelOverride` (`older-unknown` or absent) is the only stored model input. One passport per pet in the MVP (`current: true`).
```json
{ "PK": "PET#01JDX5...", "SK": "WEIGHT#01JDY5...", "entityType": "WeightEntry",
  "LSI1SK": "WEIGHT#2026-11-15#01JDY5...", "ownerId": "5f0c...5f60", "date": "2026-11-15", "kg": 14.2, "note": null,
  "createdAt": "2026-11-28T08:00:00Z", "updatedAt": "2026-11-28T08:00:00Z", "version": 1 }
```
`kg` 0.1-150 with one decimal; note ≤ 500 chars; `weightId` deterministic from the `Idempotency-Key` (scope `weight#<petId>`); a date change rewrites `LSI1SK` in the same update.
```json
{ "PK": "PET#01JDX5...", "SK": "PHOTOUP#01JFA0P6M3Q8R2S4T6V8W0X2Y4", "entityType": "PetPhotoUpload",
  "ownerId": "5f0c...5f60", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "photoId": "01JFA0P6M3Q8R2S4T6V8W0X2Y4",
  "status": "pending", "contentType": "image/heic", "sizeBytes": 4194304, "crop": null,
  "requestedAt": "2026-12-23T09:58:10.000Z", "expiresAt": 1798106290, "version": 1 }
```
`PetPhotoUpload` (003, FR-056): one per photo upload request, written by `api-pets` (`attribute_not_exists(PK)`) after the active-pet check; `status` `pending` → `processing` → `ready` | `rejected` (`reason`: `infected`, `scan_error`, `unsupported`, `pet_not_active`, `superseded`), every transition conditional (`doc-processor`; a `processing` item older than 70 s may be taken over). TTL `requestedAt` + 1 day. Not exported (transient processing state); purged with the pet partition.
HealthRecord, one item per record, subtype attributes depend on `category` ((1.8) first writer: slice 005, `api-records`; full catalogue in `specs/005-health-records-dashboard/data-model.md` §2.1). Common: `ownerId`, `petId`, `recordId` (deterministic `idFromKey(sub, 'record', <Idempotency-Key>)`, `Id26`; import records per §9), `category` (immutable), `date`, `notes?`, `vetName?`, `clinic?`, (1.9, 006) `vetContactId?` (vaccination, antiparasitic, medication, visit; checked in the caller's partition at write, resolved at read, may dangle after a contact delete; not in `searchText`) and `docLinkCount?` (linked documents ≤ 20, maintained by the link transactions **without** a `version` bump; the record delete's final `DeleteItem` is conditioned on it being 0, §9), `searchText`, `origin` (`manual` | `ai-import`), `reminderSeriesId?`, `doseSeriesId?` (medication), `createdAt`, `updatedAt`, `version`. `searchText` = unique `normaliseSearch` tokens (NFKD, marks stripped, lower case) of the searchable fields, first-seen order, ≤ 3,000 code points. `rabiesClassification` is the owner's value only; the computed classification, statuses per valence, course status and dose display states are derived at read time and never stored. The examples below show the 005 (`manual`) and 007 (`ai-import`) forms:
```json
{ "PK": "PET#01JDX5...", "SK": "REC#01JDY6...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2024-04-11#01JDY6...", "LSI2SK": "REC#vaccination#2024-04-11#01JDY6...",
  "ownerId": "5f0c...5f60", "category": "vaccination", "date": "2024-04-11",
  "valences": ["rabies"], "isRabies": true, "product": "Rabisin", "manufacturer": "Boehringer Ingelheim", "batch": "L123456",
  "validFrom": "2024-05-02", "validUntil": "2027-04-10", "rabiesClassification": "booster",
  "vetContactId": "01JDY1A2B3C4D5E6F7G8H9J0K1", "searchText": "rabisin boehringer ingelheim l123456", "reminderSeriesId": "Q8R2S4T6V8W0X2Y4Z6A8B0C2D4",
  "origin": "ai-import", "importId": "01JDXZ9C2D3E4F5G6H7J8K9M0N", "proposalId": "p-3",
  "confirmedBy": "5f0c...5f60", "confirmedAt": "2026-11-21T08:20:00Z", "editedFields": ["batch"],
  "createdAt": "2026-11-21T08:20:00Z", "updatedAt": "2026-11-21T08:20:00Z", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#01JE10...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2027-07-02#01JE10...", "LSI2SK": "REC#antiparasitic#2027-07-02#01JE10...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "01JE10...", "category": "antiparasitic", "date": "2027-07-02",
  "time": "10:30", "zone": "Europe/Paris", "type": "echinococcus", "product": "Milbemax", "administeredBy": "vet",
  "vetName": "Dr Martin", "clinic": "Clinique des Lilas", "searchText": "milbemax dr martin clinique des lilas",
  "origin": "manual", "createdAt": "…", "updatedAt": "…", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#01JE11...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-11-28#01JE11...", "LSI2SK": "REC#medication#2026-11-28#01JE11...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "01JE11...", "category": "medication", "date": "2026-11-28",
  "medication": "Amoxicilline", "dosageText": "1 comprimé 2 fois par jour", "route": "oral",
  "schedule": { "kind": "times", "times": ["08:00", "20:00"] }, "start": "2026-11-28",
  "end": { "type": "days", "count": 8 }, "lastDay": "2026-12-05", "prescriber": "Dr Martin", "doseEmails": false,
  "searchText": "amoxicilline 1 comprime 2 fois par jour dr martin", "origin": "manual", "doseSeriesId": "01JE12...",
  "createdAt": "…", "updatedAt": "…", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "REC#01JE13...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2026-12-10#01JE13...", "LSI2SK": "REC#visit#2026-12-10#01JE13...",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "recordId": "01JE13...", "category": "visit", "status": "planned",
  "date": "2026-12-10", "time": "17:30", "zone": "Europe/Paris", "visitType": "check_up", "reason": "Bilan annuel",
  "clinic": "Clinique du Parc", "searchText": "bilan annuel clinique du parc", "origin": "manual", "reminderSeriesId": "01JE14...",
  "createdAt": "…", "updatedAt": "…", "version": 1 }
```
(1.13, slice 010) `zone` (IANA, set by 005 to the owner's zone at save on every record with a `time`, removed with the time) is the instant zone of the record. For echinococcus treatments the 005 API accepts an optional `timeZone` (`invalid_zone`) that is **stored as `zone`** (no second attribute); without it the 005 rule applies. Read by the travel facts loader (AP-74); a date-only treatment is read in the owner's profile zone. The LSI2 copy carries it.
(1.8) No `GSI2PK`/`GSI2SK`: the appointment is a `ReminderSeries` with `kind = 'appointment'` (one occurrence); a past planned appointment is its pending `AGD#P#` occurrence with a past date (FR-077). `complete` sets `status = completed`, `completedFromAppointment = true`, closes the occurrence `done` and ends the series; `cancel` sets `status = cancelled` and cancels the series (AP-51).
```json
{ "PK": "PET#01JDX5...", "SK": "REC#01JE15...", "entityType": "HealthRecord",
  "LSI1SK": "REC#2023-05-01#01JE15...", "LSI2SK": "REC#condition#2023-05-01#01JE15...",
  "ownerId": "5f0c...5f60", "category": "condition", "date": "2023-05-01", "name": "Allergie au poulet", "conditionType": "allergy",
  "since": "2023-05", "status": "active", "searchText": "allergie au poulet", "origin": "manual", "version": 1 }
```
```json
{ "PK": "PET#01JDX5...", "SK": "RSER#01JDX6A0R3MS7Z2C1B4E5F6G7H", "entityType": "ReminderSeries",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "RSER#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#01JDX6A0R3MS7Z2C1B4E5F6G7H",
  "ownerId": "5f0c...5f60", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "kind": "reminder", "title": "Rappel rage", "category": "vaccination",
  "anchorDate": "2027-04-10", "anchorSeq": 1, "dueTime": null,
  "recurrence": { "type": "every", "every": 3, "unit": "year", "ends": { "type": "never" } },
  "repeatFrom": "completion", "leadDays": [60, 30, 7, 0], "channels": ["email", "inapp"],
  "sourceRecordId": "01JDY6...", "sourceTripId": null, "currentSeq": 1, "state": "active", "splitFrom": null,
  "createdAt": "2026-11-21T08:21:00Z", "updatedAt": "2026-11-21T08:21:00Z", "version": 1 }
```
Ended or cancelled series: `state` changes, `GSI1PK`/`GSI1SK` removed (sparse). (1.6, slice 004) `anchorDate`/`anchorSeq` replace `firstDue`: occurrence `seq` falls on `anchorDate + (seq − anchorSeq) × interval`, computed from the anchor with Luxon clamping (spec 004 CL-03), and `repeatFrom = completion` moves the anchor to `completedOn`. `currentSeq` (the pending occurrence, absent when ended) replaces `nextSeq`. A "this and following" split sets `endsBeforeSeq` on the old series and creates a new one (`splitFrom`). `cancelReason`, `notes` (≤ 2,000) and `kind` (`reminder`; (1.8) `dose`, `appointment`) complete the item. (1.7) `materialisedSeqs` (NS, optional) is the exact set of stored override seqs after `currentSeq`; it is absent when empty (004 data-model §10.1). Series ids are deterministic (`idFromKey(sub, 'reminder', <Idempotency-Key>)`, not ULIDs: `Id26`).
(1.13, slice 010) Trip series: `kind = 'trip'` (default reminder: `PK = PET#<first active pet>`, id `idFromKey(sub, 'reminder', 'trip#<tripId>#default#<entryDate>')`, `leadDays [30, 7]` filtered to future send dates) and `kind = 'trip_deadline'` (confirmed deadline proposals: `PK = PET#<pet of the item>`, id `idFromKey(sub, 'reminder', 'trip#<tripId>#<proposalId>')`), both `category = travel`, `recurrence none`, `sourceTripId = tripId`, created through 004 `createSeries`, editable and deletable by the 004 routes (no `managedBy`; `version > 1` = changed by the user); pending ones are cancelled on trip delete. Reminder notifications of a `trip` series carry `params.readiness` (`TRIP.latest.overall` at send time, AP-86).
(1.8, slice 005) Record-managed series, `managedBy = 'record'`, `sourceRecordId` required; the reminder routes answer 409 `managed_by_record` on edit, split, snooze, cancel and delete. **Dose** series of a medication course:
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
Dose `seq` k is the k-th slot of `doseSchedule` from `courseStart` (`doseSlot`, wall clock in the owner's zone); `currentSeq` is the **next dose by time** (first dose whose send slot is after the current 5-minute slot), not the lowest pending seq. Only that dose is stored `pending` (one `L000` entry, no follow-ups); past unrecorded doses are projected, never stored; marked doses are stored `done`/`skipped`. `expandSeries` is never called on a dose series (`expandDoses` instead), `materialisedSeqs`, `snoozedUntil` and `overrides` are never set. `courseEnd` is the last local day (absent for `ongoing`; `stoppedOn` after a stop). `title` and `dosageText` are snapshots rewritten with the record. `version` moves on every chain step; course edits therefore condition the series on `sourceRecordId` (+ `currentSeq = :k`), never on its `version` (§9). **Appointment** series: `kind = 'appointment'`, `category = appointment`, `recurrence = none`, one occurrence (`seq` 1) at the appointment `dueDate`/`dueTime`, leads only (default `[1]`), no follow-ups; ends on `complete` (`ended`) or `cancel` (`cancelled`).
```json
{ "PK": "PET#01JDX5...", "SK": "OCC#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001", "entityType": "ReminderOccurrence",
  "LSI1SK": "OCC#2027-04-10#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "AGD#P#2027-04-10#--:--#01JDX5K8Q2N3V4W5X6Y7Z8A9BC#01JDX6A0R3MS7Z2C1B4E5F6G7H#000001",
  "ownerId": "5f0c...5f60", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "seriesId": "01JDX6A0R3MS7Z2C1B4E5F6G7H", "seq": 1,
  "title": "Rappel rage", "category": "vaccination", "dueDate": "2027-04-10", "dueTime": null,
  "state": "pending", "snoozedUntil": null, "completedOn": null, "skipReason": null, "version": 1 }
```
(1.8) Dose occurrence once marked (`completedAt` = marking instant, "given at 08:14"; no `overrides`, no `snoozedUntil`; a skip may carry `skipReason`, never logged):
```json
{ "PK": "PET#01JDX5...", "SK": "OCC#7G8H...#000003", "entityType": "ReminderOccurrence",
  "LSI1SK": "OCC#2026-11-29#7G8H...#000003",
  "GSI1PK": "USER#5f0c...5f60", "GSI1SK": "AGD#H#2026-11-29#08:00#01JDX5...#7G8H...#000003",
  "ownerId": "5f0c...5f60", "petId": "01JDX5...", "seriesId": "7G8H...", "seq": 3, "title": "Amoxicilline", "category": "medication",
  "dueDate": "2026-11-29", "dueTime": "08:00", "state": "done", "completedOn": "2026-11-29", "completedAt": "2026-11-29T07:14:09.000Z",
  "doneKey": "…", "closedAt": "2026-11-29T07:14:09.000Z", "version": 2 }
```
(1.6) Only the **current** occurrence (lowest pending `seq`; (1.8) for doses: the next dose by time), closed occurrences and overrides (≤ 50 per series, `overrides` lists the changed fields) are stored; later ones are projected on read by `expandSeries` and materialised on demand with `attribute_not_exists(PK)`. `doneKey` (hashed `Idempotency-Key` of "done"), `closedAt`, `cancelReason` (`user`, `pet_inactive`, `series_cancelled`) and `notes` (override only) are set when relevant. `state` is a reserved word: always `#state`.
```json
{ "PK": "PET#01JDX5...", "SK": "PDOC#01JDY0Q4ZB7K2M3N4P5Q6R7S8T", "entityType": "PetDocumentLink",
  "LSI1SK": "PDOC#2026-03-14#01JDY0Q4ZB7K2M3N4P5Q6R7S8T",
  "ownerId": "5f0c...5f60", "docId": "01JDY0Q4ZB7K2M3N4P5Q6R7S8T", "title": "Passeport européen", "docType": "eu_passport",
  "docDate": "2026-03-14", "sortDate": "2026-03-14", "mime": "application/pdf", "pages": 6,
  "thumbKey": "vault/5f0c...5f60/01JDY0Q4ZB7K2M3N4P5Q6R7S8T/thumb.webp" }
```
(1.9, slice 006) One per pet of an **available** document (written by the availability commit, a pet change or a link that attaches the pet; deleted in the transaction that marks the document `deleting`, on pet removal, and with the pet partition). It denormalises the list fields (`title`, `docType`, `docDate`, `sortDate`, `mime`, `pages`, `thumbKey`), rewritten in the same transaction as a document `PATCH`, so the pet's list (`Query LSI1 begins_with PDOC#`, newest first) reads no `DOC#`.
```json
{ "PK": "PET#01JDX5...", "SK": "LINK#REC#01JDY6...#DOC#01JDY0Q4ZB7K2M3N4P5Q6R7S8T", "entityType": "RecordDocumentLink",
  "ownerId": "5f0c...5f60", "recordId": "01JDY6...", "docId": "01JDY0Q4ZB7K2M3N4P5Q6R7S8T", "linkedAt": "2026-12-26T09:05:00.000Z" }
```
(The mirror item `LINK#DOC#01JDY0...#REC#01JDY6...` carries the same attributes.) (1.9) Written and deleted in pairs in one transaction with `HealthRecord.docLinkCount` and `Document.linkCount` (≤ 20 each); every pair delete is conditioned `attribute_exists(PK)` on the `LINK#REC#` item (§9). `page` (the page of a multi-page document a record came from) is written by 007 only.
```json
{ "PK": "PET#01JDX5...", "SK": "TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2", "entityType": "PetTripLink",
  "ownerId": "5f0c...5f60", "tripId": "01JDZ2B3C4D5E6F7G8H9J0K1L2", "lastDay": "2027-01-05", "createdAt": "2026-11-25T18:00:00.000Z" }
```
(1.13, slice 010) One per pet of a trip, written, moved (delete + put when `lastDay` changes; equal keys are left alone) and deleted in the trip transactions, each with a ConditionCheck that the pet is the owner's and not `deleting`. `entryAtUtc` (v1.0 example) is not stored. Not exported; purged with the pet partition and by the `trips` purge unit. Read by AP-34 (stream re-evaluation) and AP-87.
```json
{ "PK": "PET#01JDX5...", "SK": "GRANT#8a7b6c5d-...", "entityType": "ShareGrant",
  "GSI1PK": "USER#8a7b6c5d-...", "GSI1SK": "GRANT#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "ownerId": "5f0c...5f60", "viewerId": "8a7b6c5d-...", "role": "viewer", "status": "active", "includeDocuments": false,
  "remindersOptIn": false, "endsOn": "2027-09-01", "inviteTokenHash": "e1a9...", "version": 1 }
```

### 5.3 Import partition

(1.10) Final shapes of slice 007 (spec 007 data model §2). `groups[].label` is derived at read and not stored; proposals do not store the mapped `body`; `acknowledged` is a list.

```json
{ "PK": "IMPORT#01JH8Z3K6Q2W9V7R5T4N3M2P1A", "SK": "META", "entityType": "Import",
  "ownerId": "3f1c...9a20", "GSI1PK": "USER#3f1c...9a20", "GSI1SK": "IMPORT#2026-12-26T09:12:03.120Z#01JH8Z3K6Q2W9V7R5T4N3M2P1A",
  "target": { "kind": "pet", "petId": "01JF2B7Q8R9S0T1V2W3X4Y5Z6A" }, "status": "ready_for_review",
  "fileCount": 5, "filesPending": 0, "pageCount": 6,
  "groups": [ { "groupId": "g1", "identity": { "number": "250269800000678" },
                "assignment": { "kind": "pet", "petId": "01JF2B7Q8R9S0T1V2W3X4Y5Z6A" }, "matchedPetId": "01JF2B7Q8R9S0T1V2W3X4Y5Z6A" } ],
  "keepOriginals": true, "processor": "fake", "modelId": "eu.amazon.nova-lite-v1:0",
  "configVersion": "c9a1e2", "promptVersion": "p1", "quotaMonth": "2026-12", "quotaCommitted": true,
  "requestHash": "5b1e...c07d", "triggeredAt": "2026-12-26T09:12:41.200Z",
  "createdAt": "2026-12-26T09:12:03.120Z", "submittedAt": "2026-12-26T09:12:40.004Z",
  "readyAt": "2026-12-26T09:13:31.880Z", "lastProgressAt": "2026-12-26T09:13:31.880Z",
  "workerRequestId": "6f0d2c1e-...", "continuation": 0,
  "expiresAt": 1800868323, "version": 3 }
```
On confirm: `status = confirmed`, `confirmedAt`, `confirmedBy`, `expiresAt` removed (metadata kept with the account, OQ-11 of spec 007), `FILE#` items get `expiresAt = confirmedAt + 30 d`; `PAGE#` and `PROP#` keep `createdAt + 30 d`. No GSI2 key at any time.
```json
{ "PK": "IMPORT#01JH8Z3K...", "SK": "FILE#01JH8Z4A...", "entityType": "ImportFile",
  "index": 0, "source": "upload", "label": "Passport scan", "declaredMime": "application/pdf", "declaredSize": 2483120,
  "mime": "application/pdf", "sizeBytes": 2483120, "sourceSha256": "9c4f...e1a2", "pages": 6,
  "pageSizes": [[1110, 1568], [1110, 1568]], "status": "done", "stagingVersionId": "3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY",
  "preparedAt": "2026-12-26T09:12:55.400Z", "expiresAt": 1800868323 }
```
```json
{ "PK": "IMPORT#01JH8Z3K...", "SK": "PAGE#01JH8Z4A...#002", "entityType": "ImportPageResult",
  "fileId": "01JH8Z4A...", "page": 2, "outcome": "done", "attempts": 1,
  "docType": "eu_passport_legacy", "section": "rabies_vaccination",
  "items": [ { "kind": "rabies_vaccination", "validUntil": { "status": "found", "value": "10/04/2027", "confidence": "high", "box": [0.41, 0.33, 0.58, 0.36] } } ],
  "usage": { "inputTokens": 3120, "outputTokens": 640, "cacheReadTokens": 0, "costMicroUsd": 455 },
  "modelId": "eu.amazon.nova-lite-v1:0", "promptVersion": "p1", "extractedAt": "2026-12-26T09:13:10.020Z", "expiresAt": 1800868323 }
```
```json
{ "PK": "IMPORT#01JH8Z3K...", "SK": "PROP#g1#rabies_vaccination#01JH90...", "entityType": "ExtractionProposal",
  "groupId": "g1", "recordType": "rabies_vaccination",
  "fields": { "product": { "value": "Rabisin", "status": "found", "confidence": "high", "sources": [ { "fileId": "01JH8Z4A...", "page": 2, "box": [0.1, 0.3, 0.3, 0.33] } ], "requiresAck": false },
              "batch": { "status": "not_readable", "sources": [ { "fileId": "01JH8Z4A...", "page": 2 } ], "requiresAck": true } },
  "duplicateOf": null, "duplicateAction": "skip", "decision": "accepted", "acknowledged": ["batch"], "edited": { "batch": "L123456" },
  "confirmState": "done", "createdRecordId": "7KQ2...", "version": 5, "expiresAt": 1800868323 }
```
```json
{ "PK": "IMPORT#01JH8Z3K...", "SK": "RPROP#01JH95...", "entityType": "ReminderProposal",
  "kind": "booster", "action": "create", "petId": "01JF2B7Q8R9S0T1V2W3X4Y5Z6A", "recordId": "7KQ2...", "category": "vaccination",
  "title": "Rabies booster", "dueDate": "2027-04-10", "leadDays": [60, 30, 7],
  "decision": "undecided", "version": 1, "expiresAt": 1800871200 }
```
(1.10) `AiQuotaUsage` and `AiSpend` examples are in the 007 data model §2.8 (`AISPEND#<month>/TOTAL` with `spentMicroUsd`, `pages` and the flat `usd:<modelId>` / `pages:<modelId>` pairs; no nested `byModel` map, because `ADD` on a path inside a missing map fails).

### 5.4 Global and staff partitions

Legal document versions are **not** table items (ADR-0018, v1.4): they live in `packages/shared/src/legal/manifest.ts` (`docType`, `seq`, `versionLabel`, `material`, `effectiveAt`, per-language file path and SHA-256). `requiredSeq(type)` = highest material `seq` with `effectiveAt <= now`, compared with `UserProfile.consents.<type>.seq` by the FR-029 gate.
```json
{ "PK": "RULES#eu-internal", "SK": "CATALOG", "entityType": "RulesCatalog", "packId": "eu-internal",
  "published": [
    { "versionId": "2026.1", "sortKey": "2026.0001", "effectiveFrom": "2026-04-22",
      "publishedAt": "2027-01-10T09:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas",
      "contentSha256": "9ac0...", "engineMajor": 1, "withFailures": false, "runId": "01JH..." }
  ],
  "draft": { "versionId": "2027.1", "sortKey": "2027.0001", "basedOn": "2026.1", "createdAt": "2027-03-01T10:00:00.000Z", "createdBy": "<staff sub>" },
  "usedVersions": ["2026.1", "2027.1"],
  "verification": { "2026.1": { "RULE-RAB-3": { "date": "2027-03-01", "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "at": "2027-03-01T08:12:00.000Z" } } },
  "catalogVersion": 4, "updatedAt": "2027-03-01T10:00:00.000Z" }
```
(1.12) The catalogue is the only rules read on the evaluation path: `GetItem` EC, cached ≤ 10 s per container (refreshed lazily), `selectVersion` in memory (009 CL-08). `draft` is absent when no draft is open (writers `REMOVE` it; readers treat `NULL` as absent). `usedVersions` keeps every id ever assigned. `verification[<versionId>][<ruleCode>]` holds the latest re-verification only; effective last-verified date = max(content `lastVerified.date`, overlay `date`). The first write stores `published: []` and `verification: {}`. Names (`publishedByName`, `byName`) are back office only. Absent item = nothing published, no draft.
```json
{ "PK": "RULES#eu-internal", "SK": "VER#2026.0001", "entityType": "RulesVersion",
  "packId": "eu-internal", "versionId": "2026.1", "status": "published", "effectiveFrom": "2026-04-22", "engineMajor": 1,
  "contentGz": "<Binary: gzip of the canonical RulesVersionContent JSON>", "contentSha256": "9ac0...", "contentBytes": 81234,
  "createdAt": "2027-01-02T10:00:00.000Z", "createdBy": "<staff sub>",
  "updatedAt": "2027-01-08T15:00:00.000Z", "updatedBy": "<staff sub>", "updatedByName": "Thomas",
  "latestRun": { "runId": "01JH...", "runAt": "2027-01-08T15:05:00.000Z", "contentSha256": "9ac0...", "engineVersion": "1.0.0", "total": 64, "passed": 64, "failed": 0, "differs": 0 },
  "publishedAt": "2027-01-10T09:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas", "publishedRunId": "01JH...", "version": 3 }
```
(1.12) No `LSI1SK` on any version. `versionId` is the display id; `version` is the numeric lock (`If-Match`). Publication is one transaction (§9): `UpdateItem VER#` conditioned `#status = :draft AND #version = :v AND #sha = :sha AND #latestRun.#runId = :runId`, the catalogue append, the audit entry. Every update and delete requires `#status = :draft`, so published content is immutable (FR-202). `contentSha256` is the SHA-256 of the canonical (sorted-key) JSON and is checked on every load; content ≤ 300 KB compressed. `justification` exists only on versions published with failing reference cases.
```json
{ "PK": "RULES#eu-internal", "SK": "VERIFY#2026.0001#RULE-RAB-3#2027-03-01T08:12:00.000Z", "entityType": "RulesVerification",
  "packId": "eu-internal", "versionId": "2026.1", "ruleCode": "RULE-RAB-3", "date": "2027-03-01",
  "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "note": "checked art. 10",
  "verifiedAt": "2027-03-01T08:12:00.000Z", "requestId": "<sha256(sub + Idempotency-Key)>" }
```
```json
{ "PK": "RULES#eu-internal", "SK": "RUN#2027.0001#2027-03-02T10:00:00.000Z#01JM…", "entityType": "ReferenceCaseRun",
  "packId": "eu-internal", "runId": "01JJ...", "draftVersion": "2027.1", "contentSha256": "41ab...", "engineVersion": "1.0.0",
  "comparedWith": "2026.1", "total": 64, "passed": 63, "failed": 1, "differs": 2,
  "resultsGz": "<Binary: gzip of [{ caseId, status, differs, expected, actual }]>", "by": "<staff sub>", "runAt": "2027-03-02T10:00:00.000Z" }
```
(1.12) `VERIFY#` items are permanent and share one `verifiedAt` per request; a replay of the same `Idempotency-Key` is found by `requestId`. `RUN#` items are written in the run transaction only (nothing is stored when the draft changed meanwhile), `resultsGz` ≤ ≈ 20 KB. The v1.0 `VERIFYSTATE#` and `CASE#` examples are obsolete and were never written.
```json
{ "PK": "CONFIG#ai", "SK": "CURRENT", "entityType": "AiConfig",
  "activeModelId": "eu.amazon.nova-2-lite-v1:0",
  "modelSettings": {
    "eu.amazon.nova-lite-v1:0": { "maxOutputTokens": 2000, "temperature": 0, "timeoutSeconds": 60 },
    "eu.amazon.nova-2-lite-v1:0": { "maxOutputTokens": 3000, "temperature": 0, "timeoutSeconds": 60 }
  },
  "monthlyImportQuota": 30, "spendCapMicroUsd": 150000,
  "fileLimits": { "maxFiles": 10, "maxPages": 30 },
  "version": 5, "updatedAt": "2026-12-28T10:00:00.000Z", "updatedBy": "<staff sub>" }
```
(1.11, slice 008; details in `specs/008-ai-governance-feedback/data-model.md` §2.1) The v1.10 example (`activeProvider`, `models.vertex`, `prices`, `spendCapUsd`, `maxBytes`, `disclosedProcessors`) is obsolete and was never written: one processor (ADR-0004), and the processor, region, allowed models, prices and approval (benchmark) records are deploy config, the IAM source (007 R-10, 008 CL-10). Bounds (008 CL-12): `monthlyImportQuota` 1-1,000; `spendCapMicroUsd` 0 to `ai.spendCapMaxMicroUsd` in steps of 10,000 (USD 0.01; wire unit USD); `fileLimits.maxFiles` 1-10, `maxPages` 1-30 (FR-123); per allowed model `maxOutputTokens` 500-4,000, `temperature` 0-1 step 0.1 (stored as the validated decimal), `timeoutSeconds` 15-60; `modelSettings` keys ⊆ allowed model ids. Absent item = deploy defaults with `version 0` (the first PUT with `If-Match: "v0"` creates it, `attribute_not_exists(PK)`); absent attribute = its default; unknown attributes ignored. One resolver (`services/api/src/ai-config/read.ts`): **strongly consistent and never cached** in `api-imports` and `api-admin`, cached 60 s in `import-worker` (threshold signal only; the worker otherwise uses the `META` pins).
```json
{ "PK": "CONFIG#ai", "SK": "HIST#2026-12-28T10:00:00.000Z#000005", "entityType": "AiConfigHistory",
  "fromVersion": 4, "toVersion": 5,
  "changed": ["activeModelId", "modelSettings", "monthlyImportQuota", "spendCapUsd"],
  "before": { "activeModelId": "eu.amazon.nova-lite-v1:0", "monthlyImportQuota": 20, "spendCapMicroUsd": 200000, "...": "..." },
  "after": { "activeModelId": "eu.amazon.nova-2-lite-v1:0", "monthlyImportQuota": 30, "spendCapMicroUsd": 150000, "...": "..." },
  "by": "<staff sub>", "reason": "Switch to Nova 2 Lite for handwriting (benchmark 2026-12)",
  "auditId": "01JG...", "expiresAt": 1830153600 }
```
(1.11) `changed` uses the contract names of `AiConfigHistoryEntry` (`spendCapUsd`, not `spendCapMicroUsd`); `before`/`after` are the stored documents (`before` = the deploy-default document when `fromVersion = 0`); `reason` (3-500, staff text) is also in the audit entry and never logged; `changedAt` is the audit `ts` and `auditId` points at the entry. Read: `Query begins_with HIST#, ScanIndexForward=false, Limit=20`, EC, expired items dropped.
```json
{ "PK": "CONFIG#app", "SK": "CURRENT", "entityType": "AppConfig",
  "maxActivePets": 20, "maxWeightEntriesPerPet": 1000, "storageQuotaBytes": 524288000, "announcement": null, "version": 1 }
```
(1.5) 003 reads `maxActivePets` (default 20) and `maxWeightEntriesPerPet` (default 1,000); an absent item or attribute means the default of `packages/shared/src/pets/limits.ts`. Cached 60 s per container, and **re-read uncached before any refusal** (never cache a deny). No seed in 003; operators change it by the runbook (003 OQ-3).
```json
{ "PK": "AISPEND#2026-11", "SK": "TOTAL", "entityType": "AiSpend", "spentMicroUsd": 412345, "pages": 812,
  "usd:eu.amazon.nova-lite-v1:0": 412345, "pages:eu.amazon.nova-lite-v1:0": 812,
  "updatedAt": "2026-11-28T08:00:00Z", "expiresAt": 1830643200 }
```
(1.10) Writer `import-worker`, once per run: `ADD spentMicroUsd :c, pages :n, #mUsd :c, #mPages :n SET updatedAt = :now, expiresAt = if_not_exists(expiresAt, :e)` with `#mUsd = usd:<modelId>`, `#mPages = pages:<modelId>` (flat attributes: an `ADD` on `byModel.<id>` fails while the map does not exist). Skipped when the run billed no page (fake extractor). Not user data, not purged.
(1.11, slice 008) Threshold markers `alert80At`, `alert100At` (ISO instants): the spend `ADD` returns `ALL_NEW` (total and markers; return values cost no capacity), then for each threshold `t` ∈ {80, 100} not yet marked with `cap > 0` and `spentMicroUsd ≥ cap × t / 100`: `UpdateItem SET alert<t>At = :now` with `attribute_not_exists(alert<t>At)`; success → log `AiSpendThresholdCrossed { month, threshold, capMicroUsd, spentMicroUsd }`; a failure is logged and never fails the run. Set at most once per month and threshold, never cleared (a raised cap does not re-arm). `cap` = `CONFIG#ai.spendCapMicroUsd` (worker cache 60 s) or the deploy default `ai.spendCapDefaultMicroUsd`. The pause (`spentMicroUsd ≥ cap`, 008 CL-04) is read SC by `api-imports`; no 008 reader uses the per-model pairs.
```json
{ "PK": "METRICS#2026-11", "SK": "signups#_", "entityType": "MetricAggregate", "value": 187, "updatedAt": "2026-11-28T08:00:00Z" }
```
(1.14) 011 families (011 data model §2.1, §3, §3.1): monthly counters, histogram buckets and cohort/due-month goal counters in `METRICS#<yyyy-mm>`, stocks in `METRICS#ALL`, the collection start in `METRICS#META`:
```json
{ "PK": "METRICS#2027-02", "SK": "importSeconds#le90", "entityType": "MetricAggregate", "value": 17, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#2027-02", "SK": "g1Activated#2027-02", "entityType": "MetricAggregate", "value": 12, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#ALL", "SK": "pets#dog", "entityType": "MetricAggregate", "value": 233, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#ALL", "SK": "firstPetUsers#_", "entityType": "MetricAggregate", "value": 180, "updatedAt": "2027-02-14T09:12:00Z" }
{ "PK": "METRICS#META", "SK": "COLLECTION", "entityType": "MetricAggregate", "collectedFrom": "2027-01-10T10:02:11Z", "updatedAt": "2027-01-10T10:02:11Z" }
```
Writes: `UpdateItem ADD #v :d SET #u = :now, #et = if_not_exists(#et, :t)` per `(PK, SK)` per batch (no condition; a retried batch may count twice, tolerated, D6); `COLLECTION` with `attribute_not_exists(PK)`. Stock decrements (`verifiedUsers`, `pets`) only for items with `createdAt ≥ collectedFrom` (dev guard; prod starts before the first user). **No key or attribute holds an id, email, name or text.** Goal definitions and targets (G1 0.6, G2 0.4, G3 0.85, G4 0.7, G5 0.2, G6 0.3, G7 = 0, G8 0.98): 011 data model §3.1.
```json
{ "PK": "SYS#JOBS", "SK": "notification-sweep", "entityType": "SweepWatermark", "lastSlot": "2026-11-28T08:55",
  "leaseUntil": "2026-11-28T08:59:34Z", "leaseOwner": "<Lambda request id>", "runAt": "2026-11-28T08:55:04Z", "version": 105120 }
```
(1.6, slice 004) Lease: `SET leaseUntil = now + 270 s, leaseOwner, runAt` with `attribute_not_exists(leaseUntil) OR leaseUntil < :now`; advance per fully processed slot: `SET lastSlot ADD version` with `lastSlot = :old AND leaseOwner = :me` (`attribute_not_exists(lastSlot)` on the first advance); release: `REMOVE leaseUntil` with `leaseOwner = :me`. First run (item absent): `lastSlot = slotFloor(now) − 1 slot`, no back-fill. The dev test mode never touches the item.
`JobWatermark` names added by 002 (`account-jobs`): `inactivity` (`lastBucketDone` yyyy-mm, `runAt`), `legal-notice#<docType>#<seq4>` (`startedAt`, `bucket`, `lastKey` = GSI2 `LastEvaluatedKey`, `sent`, `skipped`, `completedAt`; `lastKey` holds a pseudonymous `sub` and is removed at completion), `reconcile` (`runAt`, counts). Global items, not exported, not purged.
```json
{ "PK": "RATE#signup-ip#3f9a...", "SK": "W#1795334400", "entityType": "RateLimitWindow", "count": 3, "expiresAt": 1795341600 }
```
Rate-limit scopes of 001 (fixed windows, ADR-0012; subjects hashed with the `rate-subject` HKDF subkey):

| Scope | Subject | Window | Limit | Route / trigger |
|---|---|---|---|---|
| `signup-ip` | IP prefix hash | 3,600 s | 10 | `POST /v1/auth/sign-up` |
| `signup-email` | email HMAC | 3,600 s | 3 | `POST /v1/auth/sign-up` |
| `resend-ip` | IP prefix hash | 3,600 s | 20 | `POST /v1/auth/resend-code` |
| `resend-email` | email HMAC | 3,600 s | 5 | `POST /v1/auth/resend-code` (FR-004) |
| `resend-user` | sub hash | 3,600 s | 5 | custom-message trigger, `CustomMessage_ResendCode` (FR-004 hard cap) |
| `password-sub` | sub hash | 900 s | 5 | `POST /v1/me/password` |
| `mfa-disable-sub` | sub hash | 900 s | 5 | `POST /v1/me/mfa/disable` |
| `signout-all-sub` | sub hash | 3,600 s | 10 | `POST /v1/me/sign-out-all` |

Rate-limit scopes of 002:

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

Rate-limit scopes of 003 (`PETS_RATE_SCOPES` in `packages/shared/src/pets/limits.ts`):

| Scope | Subject | Window | Limit | Route |
|---|---|---|---|---|
| `pet-photo-sub` | sub hash | 3,600 s | 20 | `POST /v1/pets/{petId}/photo/uploads` |
| `pet-photo-ip` | IP prefix hash | 3,600 s | 60 | same |
| `pet-create-sub` | sub hash | 3,600 s | 30 | `POST /v1/pets` |
| `pet-weight-sub` | sub hash | 3,600 s | 120 | weight add, edit and delete |

Rate-limit scopes of 004 (`REMINDER_RATE_SCOPES` in `packages/shared/src/reminders/limits.ts`):

| Scope | Subject | Window | Limit | Route |
|---|---|---|---|---|
| `reminder-write-sub` | sub hash | 3,600 s | 300 | every reminder, occurrence and calendar filter write |
| `unsubscribe-ip` | IP prefix hash | 3,600 s | 30 | `POST /v1/email/unsubscribe` (public) |

004 adds no audit action: an unsubscribe writes `account.preferences.changed` (002) with `reason = changed=notify.emailReminders;via=unsubscribe`.

```json
{ "PK": "SIGNUP#9b1d0c...e4", "SK": "SIGNUP", "entityType": "PendingSignUp",
  "nonce": "q3Jk1xQd0m8b2VYz9a1cRw", "nonceIssuedAt": "2026-12-20T09:00:00.120Z",
  "language": "fr", "timeZone": "Europe/Paris",
  "consents": { "terms": { "seq": 1, "versionLabel": "1", "lang": "fr" },
                "privacy": { "seq": 1, "versionLabel": "1", "lang": "fr" },
                "age15": { "seq": 1 } },
  "acceptedAt": "2026-12-20T09:00:00.100Z", "sourceIpHash": "1d2e...", "expiresAt": 1798362000 }
```
`PendingSignUp` (001, FR-003, CL-01): consents captured by `POST /v1/auth/sign-up` before the Cognito account exists, and the proof for the pre-sign-up trigger that the request came through the API. `nonce` is 128-bit random base64url, compared in constant time; the trigger accepts `nonceIssuedAt` ≤ 5 min old. `sourceIpHash` is the `rate-subject` HMAC of the /24 (IPv4) or /64 (IPv6) prefix. `PutItem` may overwrite (a new sign-up attempt replaces the nonce); `POST /v1/auth/resend-code` refreshes `expiresAt`; confirmation deletes it.
```json
{ "PK": "LOCKOUT#77ab...", "SK": "LOCKOUT", "entityType": "SignInLockout",
  "failedAttempts": 2, "lastAttemptAt": "2026-12-20T09:11:00Z", "expiresAt": 1797844260 }
```
Unknown-user lockout (001, FR-008): written by the pre-auth trigger when Cognito reports `userNotFound = true`, so an unknown address is throttled exactly like a known one (no account enumeration). Same attributes and logic as the known-user item (§5.1), never reset, TTL 24 h after the last attempt.
```json
{ "PK": "DELETION#b71c...", "SK": "EVIDENCE", "entityType": "DeletionEvidence",
  "requestedAt": "2026-11-28T08:00:00Z", "completedAt": "2026-11-28T08:06:00Z", "trigger": "user", "expiresAt": 1890000000 }
```
Lifecycle (002, FR-027, spec CL-10/CL-12): **requested** = `PutItem` (`attribute_not_exists(PK)`, in the deletion transaction) with `requestedAt`, `trigger` (`user` | `support` | `inactivity`), `deletionId` (ULID, also the execution name), `pendingSub`, `GSI2PK = PURGEPENDING`, `GSI2SK = <requestedAt>#<hmac>`, `expiresAt = requestedAt + 3 y`; **completed** = `SET completedAt REMOVE pendingSub, deletionId, GSI2PK, GSI2SK`, leaving only the four attributes above. `hmac` uses the HKDF label `deletion-evidence` of `api/email-hmac-key`.
```json
{ "PK": "IDEMP#truffe-pet-health-prod-api-reminders", "SK": "truffe-pet-health-prod-api-reminders#a3c9...", "status": "COMPLETED",
  "data": "<serialised response>", "expiresAt": 1794826800 }
```
```json
{ "PK": "ICS#c2f1...", "SK": "FEED", "entityType": "CalendarFeedLookup", "ownerId": "5f0c...5f60", "feedId": "01JF...", "petIds": ["*"] }
```
```json
{ "PK": "INVITE#e1a9...", "SK": "INVITE", "entityType": "ShareInvite",
  "ownerId": "5f0c...5f60", "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"], "inviteeEmailHmac": "77ab...", "expiresAt": 1798000000 }
```
Audit table:
```json
{ "PK": "AUDIT#2026-11-28#0", "SK": "2026-11-28T08:10:00.123Z#01JE0F...", "entityType": "AuditEntry",
  "GSI1PK": "ACTOR#<staff sub>", "GSI1SK": "2026-11-28T08:10:00.123Z#01JE0F...",
  "GSI2PK": "TARGET#user#5f0c...5f60", "GSI2SK": "2026-11-28T08:10:00.123Z#01JE0F...",
  "action": "support.account.disable", "actorRoles": ["support"], "reason": "user request by email",
  "correlationId": "c-91f2...", "sourceIpHash": "1d2e...", "expiresAt": 1826000000 }
```
Audit entries hold identifiers only (subs, ids, hashed IPs), never emails, health content or tokens (NFR-014).

Audit actions of 001 (constants in `packages/shared/src/identity/audit-actions.ts`). `AuditTargetType` gains `email`, whose id is the `emailHmac` (hashed subject, used before an account exists or for unknown users); the actor `unknown:<emailHmac>` gives `GSI1PK = ACTOR#unknown:<emailHmac>`.

| Action | Actor | Target | Writer |
|---|---|---|---|
| `auth.signup.requested` | `anon` + `sourceIpHash` | `email:<emailHmac>` | api-identity |
| `auth.signup.existing` | `anon` | `email:<emailHmac>` | api-identity (FR-005 path) |
| `auth.email.verified` | `<sub>` | `user:<sub>` | post-confirmation |
| `auth.signin.attempt` | `<sub>` or `unknown:<emailHmac>` | same | pre-auth |
| `auth.signin.locked` | same | same | pre-auth |
| `auth.signin.success` | `<sub>` | `user:<sub>` | post-auth |
| `auth.password.reset` | `<sub>` | `user:<sub>` | post-confirmation (forgot password) |
| `auth.password.changed` | `<sub>` | `user:<sub>` | api-identity |
| `auth.signout.all` | `<sub>` | `user:<sub>` | api-identity |
| `auth.mfa.enabled` / `auth.mfa.disabled` | `<sub>` | `user:<sub>` | api-identity |
| `auth.mfa.disable.failed` | `<sub>` | `user:<sub>` | api-identity |
| `account.language.changed` | `<sub>` | `user:<sub>` | api-identity |

Audit actions of 002 (spec CL-22, constants in `packages/shared/src/account/audit-actions.ts`, merged into the 001 union): `account.preferences.changed`, `account.email.change.requested`, `account.email.change.conflict`, `account.email.changed`, `account.export.requested`, `account.export.ready`, `account.export.failed`, `account.export.downloaded`, `account.deletion.requested`, `account.deletion.completed`, `account.inactivity.warned`, `account.inactivity.cancelled`, `account.legal.accepted`, `account.legal.notice.sent` (one per campaign page, counts only), `support.user.searched`, `support.user.viewed`, `support.account.disabled`, `support.account.enabled`, `support.verification.resent`, `support.quota.reset`, `support.suppression.cleared`, `support.mfa.reset`, `support.account.deletion`, `admin.role.granted`, `admin.role.removed`, `admin.audit.viewed` (26). `AuditTargetType` gains `export` (`<exportId>`), `deletion` (`<hmac>`, completion) and `legal` (`<docType>#<seq>`, campaign). Staff entries carry `actorRoles` and `reason`.

Audit actions of 003 (`packages/shared/src/pets/audit-actions.ts`, merged into `AuditAction`): `pets.pet.deletion.requested` (actor = owner, target `pet:<petId>`, `api-pets`) and `pets.pet.deleted` (actor `system`, target `pet:<petId>`, correlation = execution name, `pet-purge-worker`). Identifiers only.

(1.11) Audit actions of 008 (`packages/shared/src/governance/audit-actions.ts`, merged into `AuditAction`): `ai_config.updated` (actor admin, target `config:ai`, details `changed` (comma-joined contract names), `fromVersion`, `toVersion`, `activeModelId`, `reason` = the staff reason; written **inside** the config change transaction, `api-admin`), `feedback.viewed`, `feedback.page_viewed` (actor staff, target `feedback:<userId>/<feedbackId>`, details `category`, never the text; written before the response, `api-feedback`), `feedback.resolved` (same target, written inside the resolve transaction). Rate-limit scopes of 008: `feedback-create-sub` (sub hash, 3,600 s, 10), `feedback-create-ip` (IP prefix hash, 3,600 s, 30) on `POST /v1/feedback`; `admin-ai-config-sub` (staff sub hash, 3,600 s, 30) on `PUT /v1/admin/ai-config`.

Failed sign-ins are derived, not written: an `auth.signin.attempt` with no `auth.signin.success` within 5 minutes for the same actor (Logs Insights, 002 audit viewer).

## 6. Access patterns to operations

Consistency: **EC** eventual, **SC** strongly consistent (only on the base table or an LSI). "Freq" at month-12 volume (2,000 MAU): VH = on most requests, H = per screen view, M = per user action, L = rare or staff, J = job.

| AP | Operation and key condition | Index | Freq · consistency · items |
|---|---|---|---|
| AP-01 | `GetItem PK=USER#<sub>, SK=PROFILE` (cached 30 s in the Lambda); session guard projection `status, tokensValidAfter, consents` (002) | base | VH · EC · 1 |
| AP-02 | (changed in 002) support search: `AdminGetUser(Username = email)` (Cognito, exact match), then `GetItem PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#<month>`, `CONFIG#ai` (cached 60 s). The GSI2 `EMAIL#<hmac>` key is kept for uniqueness checks and future use, not read by the search. (1.11, 008 CL-28) the quota month is `quotaMonthOf(PROFILE.timeZone)` (the 007 counter's month, not the UTC month) and the limit comes from the 008 resolver (`CONFIG#ai` consistent, no 60 s cache, deploy default when absent); the support quota reset (AP-45b) updates that same `QUOTA#<month>` | base | L · EC · 0-1 |
| AP-03 | list: `Query PK=USER#<sub>, SK begins_with CONSENT#`; latest per type: `Query ... begins_with CONSENT#<type>#, ScanIndexForward=false, Limit=1`. Hot gate reads `PROFILE.consents` (AP-01) instead | base | M · SC · ≤ 20 |
| AP-04 | (replaced in 002, ADR-0018) current legal version and `requiredSeq`: in-memory lookup in the bundled manifest (`services/api/src/identity/legal-versions.ts`), no table read | none | H · n/a · 0 RCU |
| AP-05 | `UpdateItem PK=RATE#<scope>#<hash>, SK=W#<windowStart> ADD count :1 SET expiresAt` (ReturnValues UPDATED_NEW, compare with limit); lockout (001): conditional `UpdateItem USER#<sub>/LOCKOUT` or `LOCKOUT#<emailHmac>/LOCKOUT` (§5.1 logic, 1-2 WCU), reset with `DeleteItem USER#<sub>/LOCKOUT` by the post-auth trigger | base | M · n/a · 1 |
| AP-05b | (001) sign-up: `PutItem SIGNUP#<emailHmac>/SIGNUP` (overwrite allowed); pre-sign-up check: `GetItem SIGNUP#<emailHmac>/SIGNUP` (ConsistentRead); confirmation: `GetItem SIGNUP#…` then `TransactWriteItems` [Put `PROFILE` `attribute_not_exists(PK)`, Put 3 `CONSENT#`, Delete `SIGNUP#`] (5 items, once per user); post-auth: `UpdateItem USER#<sub>/ACTIVITY` (AP-06 bucket) | base + GSI2 | M · SC on the check · 1 / 5 |
| AP-06 | job: `Query GSI2 GSI2PK=INACTIVE#<month>` for months ≤ now−36 (from the `inactivity` watermark); then `Query GSI2 GSI2PK=PURGEDUE#<date>` for dates ≤ today (see review finding F-05 on the look-back); then `GetItem ACTIVITY`/`PROFILE` (KEYS_ONLY index, state re-checked) | GSI2 | J daily · EC · bucket size |
| AP-06b | (002) legal notice campaign: `Query GSI2 GSI2PK=INACTIVE#<month>` for the last 37 months, paged, cursor in the `legal-notice#…` watermark, `GetItem PROFILE` per key | GSI2 + base | J rare · EC · ≤ 2,000 users per run (dev pacing ≤ 3 RCU/s) |
| AP-06c | (002) preferences, acceptances, email change: `GetItem PROFILE` (+ `GetItem EMAILCHANGE`); `UpdateItem PROFILE … version = :v`; `TransactWriteItems` [≤ 3 `CONSENT#` puts, Update `PROFILE`]; `PutItem EMAILCHANGE`; verify: `UpdateItem PROFILE SET GSI2PK` + `DeleteItem EMAILCHANGE` | base + GSI2 | M · SC on writes · 1-4 |
| AP-07 | `Query GSI1 GSI1PK=USER#<sub>, GSI1SK begins_with PET#active#` (all pets: `begins_with PET#`). Count for the limit: `COUNTERS.activePets`. (003) archived view AP-07b: `begins_with PET#deceased#` and `PET#rehomed#`, all pages, sorted by name in memory, signed cursor `{ after: <petId>, off: <n> }` (no name in the cursor) | GSI1 | VH · EC · ≤ 20 (archived: L, all archived pets) |
| AP-08 | `GetItem PK=PET#<petId>, SK=META` **ConsistentRead** (1.5: on every route, 003 review F-03), then check `ownerId` (v1.1: else `GetItem PET#<petId>/GRANT#<sub>`); mismatch, missing or `status = deleting` → 404; never cached (`platform/ownership.ts#loadOwnedPet`) | base | VH · SC · 1 |
| AP-09 | `Query GSI1 GSI1PK=USER#<sub>, GSI1SK begins_with CHIP#<normalisedNumber>#`, then `BatchGetItem` of the hits' `META` (names, status) for the warning | GSI1 + base | M · EC · 0-2 |
| AP-10 | `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN WEIGHT#<from> AND WEIGHT#<to>#~` (all pages, bounded) | LSI1 | H · EC · ≤ 1,000 (cap `maxWeightEntriesPerPet`; worst case ≈ 31-100 RCU, burst) |
| AP-11 | (1.8, 005) timeline, several or no category: `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN REC#<from> AND REC#<to>#~, ScanIndexForward=false` (newest first), page `limit` 50 (max 100), signed cursor bound to pet, filters (normalised `q`) and caller. Filters: `FilterExpression #category IN (:c1, …)` for a subset, `AND contains(#searchText, :wN)` per normalised word of `q` (values bound, plain text). With a filter: DynamoDB `Limit` 100, ≤ 2 calls (≤ 200 evaluated items) per request, stop at `limit` matches, cursor from the last returned match's keys when cut inside a page. `ProjectionExpression` = list fields | LSI1 | H · EC · ≤ 50 returned, ≤ 200 evaluated (≈ 6-13 RCU without filter, ≤ 25-50 with) |
| AP-12 | `Query LSI2 PK=PET#<petId>, LSI2SK begins_with REC#vaccination#` (+ `FilterExpression isRabies = true` for rabies status), date order; (1.12, 009) rabies facts: all pages (≤ 200), **`ConsistentRead`**, projection `recordId, date, validFrom, validUntil, rabiesClassification` (the filter does not lower the read cost); (1.8, 005) timeline with one category: `LSI2SK BETWEEN REC#<category>#<from> AND REC#<category>#<to>#~`, `ScanIndexForward=false`, text filter and internal loop as AP-11 | LSI2 | H (NFR-004) · (1.12) SC for the rabies facts, EC for the timeline · ≤ 30 (timeline ≤ 50 per page) |
| AP-13 | `GetItem PET#<petId>/REC#<recordId>` (SC, `ownerId` checked). (1.8, 005) **create** (005-A): `loadOwnedPet` then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active`, Put `REC` `attribute_not_exists(PK)` with `ReturnValuesOnConditionCheckFailure: ALL_OLD` (same owner → replay, that reason wins)], then the linked series (AP-16 create for booster, recurrence, appointment; AP-50 for a course), ids from the same `Idempotency-Key`. **Update**: `UpdateItem … ConditionExpression #version = :v AND ownerId = :sub` (`SET #version = #version + :one, updatedAt`, `LSI1SK`/`LSI2SK` when `date` changes, `searchText` when a text changes; `ReturnValues ALL_NEW`, failure `ALL_OLD` → 409 with current); course edits touching the series: `TransactWriteItems` [Update `REC`, Update `RSER` (`title`, `dosageText`, `channels`, `courseEnd`; condition `sourceRecordId = :rid`, + `currentSeq = :k` when the current dose is deleted or replaced)]. **Stop** (005-D): [Update `REC` (`stoppedOn`, `stopReason`, `#version = :v`), Update `RSER` (`courseEnd = :stoppedOn`, ended when the current dose is after it; `sourceRecordId = :rid AND currentSeq = :k`), Delete current `OCC` (`#state = :pending`) when after `stoppedOn`]. **Delete** (005-B): linked series first (user-managed: cancel, or `REMOVE sourceRecordId` for `keep`; record-managed: deleted with occurrences and entries, bounded loop, 202 `deleting`), then `DeleteItem REC` `#version = :v` **last** | base + LSI1 + LSI2 (+ GSI1) | M · SC · 1 (create ≈ 16 base WCU in dev; + series, see AP-16 / AP-50) |
| AP-14 | `Query LSI2 PK=PET#<petId>, LSI2SK begins_with REC#<category>#<date>#`, compare product/batch in memory | LSI2 | M (import aggregate) · EC · 0-3 |
| AP-15 | (1.8, 005) doses of a course in `[from, to]` (≤ 92 days): `GetItem REC` + `GetItem RSER` (SC); stored doses: `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN OCC#<from> AND OCC#<to>~` with `FilterExpression seriesId = :doseSeriesId`, **`ConsistentRead: true`** (re-read right after a mark); other doses projected by `expandDoses`, stored seqs replace projected ones | base + LSI1 | M · SC · ≤ 92 × 12 projected, stored ≤ a few hundred (≈ 2-10 RCU) |
| AP-16 | by pet: `Query PK=PET#<petId>, SK begins_with RSER#`; by user (active): `Query GSI1 GSI1PK=USER#<sub>, GSI1SK begins_with RSER#`. (1.6) create (004-A): `loadOwnedPet` then `TransactWriteItems` [ConditionCheck `META` owner + active, Put `RSER` `attribute_not_exists(PK)` (deterministic id: a failure with the same owner is a replay, and that reason wins), Put `OCC#…#000001`], then `BatchWriteItem` ≤ 9 entries; cancel / delete / split / pet inactive: spec 004 data model §3 (004-E to 004-H) | base / GSI1 | H · EC · ≤ 100 (create: M · SC, ≈ 16-22 base + 2 GSI1 + ≤ 9 GSI2 WCU) |
| AP-17 | in parallel: (1) `Query GSI1 USER#<sub>, GSI1SK BETWEEN AGD#P#<from> AND AGD#P#<to>#~`, (2) same with `AGD#H#` (past done/skipped/cancelled), (3) `Query GSI1 begins_with RSER#` (expand series in [from, to] on read, skipping seqs already materialised, ≤ 24 months ahead, ≤ 500 items), (4) `Query GSI1 begins_with PET#active#` (names, colours; items of other pets dropped), (5, slice 010) `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<from> AND TRIP#~` (trips whose last day is on or after `from`; keep those with entry ≤ `to`). (1.8, 005) kinds `appointment` and `dose`: for each active dose series, `expandDoses` over `[from, to]` skipping the seqs returned by (1)/(2) (dose items never move, so the in-range check is exact); optional `recordId`, `dosageText`. Pet and category filters in memory (filter stored in `CALFILTER`); range ≤ 92 days; ≤ 5 pages per query | GSI1 + LSI1 | VH · EC · ≤ 200 per month view (≈ 4 GSI1 RCU typical, ≈ 38 for 200 items, more with long notes because GSI1 projects ALL) |
| AP-18 | (1.8, 005) dashboard `GET /v1/dashboard` (`api-reminders`), 4 parallel GSI1 queries, EC, ≤ 5 pages each: (1) `begins_with PET#active#`; (2) `GSI1SK BETWEEN AGD#P# AND AGD#P#<today+30>#~` (every pending item: overdue, today, next 30 days; current doses; past planned appointments for FR-077); (3) `BETWEEN AGD#H#<today> AND AGD#H#<today>#~` (closed items **due** today, subtracted from today's dose expansion); (4) `begins_with RSER#` (active series: `expandSeries` to today + 30 skipping stored seqs, `expandDoses` for today and the per-week counts). Composition in memory (spec 005 data model §5.3): `needsAttention`, `pets[].next` (≤ 3, courses collapsed), `upcoming` by ISO week in the owner's zone; items of non-active pets dropped | GSI1 | VH · EC · ≤ 150 pending, ≤ 100 series (≥ 2 RCU, typical ≈ 2.5-4, heavy user ≈ 120) |
| AP-19 | (1.6) `BatchGetItem` `OCC` + `RSER` (ConsistentRead; id decoded from `<petId>.<seriesId>.<seq6>`), then done/skip: `TransactWrite` [Update OCC (`#state = :pending AND #version = :v` → done/skipped, `GSI1SK` to `AGD#H#…`, `doneKey`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put next OCC (`attribute_not_exists(PK)`, deterministic seq; ConditionCheck instead when an override already holds it), Update RSER (`currentSeq`, anchor, `state`, `#version = :v`), ConditionCheck `META` active], then the **pending** entries of the closed occurrence are deleted and ≤ 9 entries of the next one are put. Snooze: `UpdateItem OCC SET snoozedUntil` (`#state = :pending AND #version = :v`; current checked on the SC read) + entries before `snoozedUntil` cancelled + one `S001` wake-up entry. Reschedule / edit `this`: `UpdateItem OCC` (rewrites `LSI1SK`, `GSI1SK`, `overrides`) or a materialising `PutItem`. Idempotency-Key on create and done | base | M · SC · ≤ 4 + entries (done ≈ 10-16 base + 4 GSI1 + ≤ 18 GSI2 WCU) |
| AP-20 | (1.6) per slot in `(max(lastSlot, now − 24 h), slotFloor(now)]`, oldest first, and per shard 0..3: `Query GSI2 GSI2PK=SLOT#<slot>#<shard>` (KEYS_ONLY, all pages; a user group split by a page boundary is merged with the next page). Groups by the `<sub>#` prefix are handed **in-process** to the sender (CD-1 A, no queue), which re-reads the entries, `PROFILE`, occurrences, series and pets with `ConsistentRead` and sub-groups by the entries' planned `slot` | GSI2 + base | J every 5 min · EC · idle 4 queries ≈ 2 RCU; peak §7 |
| AP-21 | (1.6) re-plan on `timeZone`/`sendTime` change: `Query PK=USER#<sub>, SK begins_with NE#`, `FilterExpression #status = :pending` (≤ 200), nearest send time first, `UpdateItem` each (`#status = :pending`: `SET sendAtUtc, slot, GSI2PK, GSI2SK, computedWith, expiresAt`; a new slot in the past → `skipped: TOO_LATE`), within a 5-s budget; the rest is re-planned lazily by the sender (`computedWith` mismatch). One pet: `begins_with NE#<petId>#`; one occurrence: `begins_with NE#<petId>#<seriesId>#<seq6>#` (replace = delete pending + put; cancel = delete) | base + GSI2 | M · SC · ≤ 200 (each update = 1 base + 2 GSI2 WCU: key moved) |
| AP-22 | digest entries are `NE#DIGEST#<monday>` items in the same AP-20 slot query; content at send time: `Query GSI1 USER#<sub> BETWEEN AGD#P# AND AGD#P#<today+7>#~` + `begins_with RSER#` (projection) + active pets; empty → `skipped: empty`; after processing, next Monday's entry `PutItem` `attribute_not_exists(PK)` | GSI2 + GSI1 | J weekly · EC · ≈ 3-6 GSI1 RCU per user |
| AP-23 | `Query PK=USER#<sub>, SK begins_with NOTIF#, ScanIndexForward=false, Limit 20` (max 50) + signed cursor; shown as read when `read = true` or `createdAt ≤ COUNTERS.notificationsReadBefore`; unread count: `GetItem COUNTERS` (`unreadNotifications`, clamped ≥ 0); mark read: TransactWrite (Update NOTIF `#read = :false` → true, Update COUNTERS `ADD -1` with `notificationsReadBefore < :createdAt`, else a plain NOTIF update); mark all: one `UpdateItem COUNTERS SET unreadNotifications = 0, notificationsReadBefore = :now` | base | H · EC · ≤ 20 per page |
| AP-24 | `GetItem USER#<sub>/PROFILE` (`emailDeliveryStatus`; `emailSuppressedAt`, `emailSuppressedReason` for support) by the sender and the session route (`emailDeliveryIssue`); writer `ses-events`: `Query GSI2 GSI2PK=EMAIL#<emailHmac>` → `UpdateItem PROFILE`; the account-level SES suppression list is the second guard | base + GSI2 | M · SC · 1 |
| AP-25 | user: `Query LSI1 PK=USER#<sub>, LSI1SK begins_with DOC#, ScanIndexForward=false`; pet: `Query PK=PET#<petId>, SK begins_with PDOC#` (title and date denormalised); get: `GetItem USER#<sub>/DOC#<docId>`; usage: `COUNTERS.storageBytesUsed`. (1.9, 006-B/C/D/E/I/J) vault list: LSI1 `begins_with DOC#`, `Limit` ≤ 100 (default 50), signed cursor, `FilterExpression #docType IN (…)` with the AP-11 internal loop (≤ 2 calls); pet list: `loadOwnedPet` (SC) then **`Query LSI1 PK=PET#<petId>, LSI1SK begins_with PDOC#, ScanIndexForward=false`** (same order and cursor); upload polling: `BatchGetItem` ≤ 10 `DOC#` (EC; 0.5 RCU per item); view: `GetItem DOC#` (SC) + linked records (AP-26); view and download addresses: `GetItem DOC#` (SC, `available` only) then local presigning; usage: `GetItem COUNTERS` (EC) + `CONFIG#app` (cached). Every read treats an expired `DOC#` as absent | LSI1 / base | H · EC (SC for single-document reads) · ≤ 50 per page (≈ 7-13 RCU) |
| AP-26 | record → docs: `Query PK=PET#<petId>, SK begins_with LINK#REC#<recordId>#`; doc → records: for each `petId` in `Document.petIds`, `Query PK=PET#<petId>, SK begins_with LINK#DOC#<docId>#` (1.9, 006-E/006-T: skipped when `linkCount`/`docLinkCount` is 0 or absent; then `BatchGetItem` ≤ 20 `REC#` (005 title fields) or `DOC#` (projection `docId, #title, docType, docDate, #status, #pages`), and `GetItem CONTACT#` when the record has `vetContactId`; the 005 timeline list is unchanged). Writes: AP-55 | base | M · SC · ≤ 20 (record view +1-3 RCU) |
| AP-27 | import: `Query PK=IMPORT#<id>` (META, FILE#, PAGE#, PROP#; or `SK = META` + `begins_with FILE#` for the status poll); list: `Query GSI1 USER#<sub>, GSI1SK begins_with IMPORT#, ScanIndexForward=false`, pending-review first in memory. (1.10, 007-A/B/C) status poll = `Query PK=IMPORT#<id>, SK BETWEEN FILE# AND META` (SC, ≤ 11 items, ≈ 2-4 RCU; derived `processing_timeout`, D20); list = GSI1 `begins_with IMPORT#`, `Limit` 20, signed cursor, `isExpired` filtered; dashboard `pendingImports` = the same query (≤ 20 items, EC ≈ 2-5 GSI1 RCU), statuses `ready_for_review`/`partially_completed`/`confirming` kept in memory, ≤ 5. Never one Query over the whole partition on a request path (it would read every `PAGE#`) | base / GSI1 | H (poll every 3-10 s) · SC on poll · ≤ 50 |
| AP-28 | `Query PK=IMPORT#<id>, SK begins_with PROP#` (sorted by pet group then record type) or `begins_with PROP#<group>#<type>#`; decision: `UpdateItem PROP ... version = :v` (1.10, 007-D/F: all pages of `LastEvaluatedKey`, ≤ 200 proposals × ≤ 6 KB; autosave `UpdateItem PROP#` `#version = :v`, refused while `META` is `confirming` through the confirm's per-proposal claim, 007 data model §4.1 step 11) | base | M · SC · ≤ 200 |
| AP-29 | user: `UpdateItem USER#<sub>/QUOTA#<month> ADD importsCounted :1 ConditionExpression attribute_not_exists(importsCounted) OR importsCounted < :limit`; release `ADD -1` on failure; global: `GetItem AISPEND#<month>/TOTAL`, `UpdateItem ... ADD spentMicroUsd :cost, pages :1` per page. (1.10, 007-K/L) the quota updates are inside `TransactWriteItems` with the `META` status change (submit, finalise, retry, discard; 2-12 items), flags `quotaReleased`/`quotaCommitted` on `META`; the spend `ADD` is **once per worker run** with the run's totals and the flat per-model attributes (§5.4); the guard read is EC, cached 60 s | base | M · SC · 1 (spend: J per run · EC · 1) |
| AP-30 | (1.10, replaced) unconfirmed import expiry: TTL `expiresAt` on every item (draft 1 d, submitted 30 d; children never after their `META`, §8), `isExpired` on every read, S3 lifecycle `uploads/` (31 d) and `imports/` (30 d, new in 007). **No daily job and no `IMPEXP#` GSI2 bucket** (007 data model §10.8). Discard (007-T) deletes the children and objects at once | TTL | none (0 RCU/WCU) |
| AP-31 | `GetItem CONFIG#ai/CURRENT` (cached 60 s); history: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false`. (1.10) 007 does not read `CONFIG#ai`: the processor, model and spend guard come from the deploy config and the dev SSM window, pinned on `META` at submit (spec 007 CL-31); 008 adds the item and its readers. (1.11, 008) `GetItem CONFIG#ai/CURRENT` **strongly consistent, never cached** in `api-imports` (allowance, create, submit, retry: a saved change applies to the very next request, SC-008-002) and `api-admin` (page, PUT, support metadata); cached 60 s only in `import-worker` (threshold signal). History: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false, Limit=20`, EC (display only; the PUT response prepends the `HIST#` item it wrote), expired items dropped. Write: AP-58 | base | H (imports) · SC · 1 / ≤ 20 (history ≈ 7 RCU typical, ≤ 23 worst) |
| AP-32 | list: `Query PK=USER#<sub>, SK begins_with CONTACT#`; by name: `Query LSI1 PK=USER#<sub>, LSI1SK begins_with CONTACT#<normalisedName>` (fuzzy matching in memory over the list for FR-176). (1.9, 006-O) list = `Query LSI1 begins_with CONTACT#` (all pages, ≤ 100), emergency first then `clinicName ?? vetName` with an accent-insensitive collator in memory; `primaryForPetIds` from `Query GSI1 USER#<sub> begins_with PET#` (full `META` copies: ≈ 0.5 GSI1 RCU for 2 pets, ≈ 5 for 20); get: `GetItem CONTACT#` (SC). Import matching (007, `matchVetContact`) runs in memory over the same list. Writes: AP-56 | LSI1 + GSI1 | H · EC · ≤ 100 (≈ 2-10 RCU) |
| AP-33 | (1.13, 010) list `GET /v1/travel-plans`: upcoming (`lastDay ≥ today`, owner's zone) `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, all pages (≤ 100 trips, account cap), sorted by `entryAtUtc` in memory, page 20 with a signed cursor (offset + `lastDay` floor); past `LSI1SK BETWEEN TRIP#0000 AND TRIP#<yesterday>#~`, `ScanIndexForward=false`, `Limit 20`, cursor = `LastEvaluatedKey` (signed). The range never reaches the other user-partition LSI1 families (`DOC#`, `CONTACT#`) | LSI1 | H · EC · ≤ 100 (≈ 1-5 RCU typical, ≈ 25-40 worst) |
| AP-34 | (1.13, 010) upcoming trips of a pet (stream re-evaluation): `Query PK=PET#<petId>, SK BETWEEN TRIPREF#<UTC date − 1 day> AND TRIPREF#~` (safe floor for every IANA zone; past trips dropped after the trip read), all pages, then `GetItem USER#<ownerId>/TRIP#<tripId>` (SC) per link | base | J (stream) · SC · ≤ 100 links (typically 1-3) |
| AP-35 | (1.13, 010) all upcoming trips (publication fan-out): for each month from the current one to + `TRIP_FANOUT_MONTHS` (= `TRIP_HORIZON_MONTHS` + 12: the bucket is the month of `lastDay`, which may be entry + 365 days; 37 buckets plus one margin bucket each side, CR-05: month -1 to +37 from the `anchorMonth` fixed at the chain start, CR-02, 39 queries): `Query GSI2 GSI2PK=TRIPMONTH#<yyyy-mm>`, pages of 100 keys, `BatchGetItem` of the base trips (EC: the store's version condition and its SC re-read protect correctness), past ones skipped; the self-invoked run carries `{ versionId, monthIndex, lastEvaluatedKey }` (no SQS) | GSI2 + base | J on publication · EC · all upcoming trips (≈ 0.5 RCU per empty bucket) |
| AP-36 | (replaced in 1.12, 009) effective version at D: `GetItem RULES#<pack>/CATALOG` (EC, cached ≤ 10 s per container, lazy refresh), `selectVersion` in memory (009 CL-08: greatest `(effectiveFrom, publishedAt)` ≤ D, else the current version as `current_fallback`), then `GetItem VER#<sortKey>` (EC, projection `contentGz, contentSha256, versionId`) cached by `contentSha256` for the container lifetime. The loader checks the checksum against the catalogue entry, not `status` (an EC read just after a publication may return the draft image); one SC retry on mismatch, then `RulesContentInvalid` (fail safe). Version list: from the catalogue (no query) | base | H (cached) · EC · 1 + (cold) ≈ 4 RCU |
| AP-37 | (replaced in 1.12, 009) reference cases are bundled fixtures (no read); latest run of a draft: `Query PK=RULES#<pack>, begins_with(SK, RUN#<sortKey>#), ScanIndexForward=false, Limit=1` (back office; the draft carries `latestRun`); store: the run transaction (§9) | base | L · SC · 1 |
| AP-38 | (replaced in 1.12, 009) last-verified state: `CATALOG.verification` + content (no extra read); per-rule history: `Query begins_with(SK, VERIFY#<sortKey>#<ruleCode>#), ScanIndexForward=false, Limit=20` (SC, back office); idempotent replay check: same query with `Limit=1` | base | H (cached) / L · SC (history) · ≤ 20 |
| AP-39 | gate: `PutItem USER#<sub>/EXPORTGATE ConditionExpression attribute_not_exists(PK) OR lastRequestedAt < :now-24h` (failure → 429 with retry time); list: `Query PK=USER#<sub>, SK begins_with EXPORT#, ScanIndexForward=false, Limit 7` (expired filtered by `expiresAt`/`availableUntil`); transitions `UpdateItem EXPORT#<id> … #status = :pending`. Export walk (002): `Query PK=USER#<sub>` (SC, all pages) + `Query GSI1 GSI1PK=USER#<sub>` (all pages) + `Query PK=PET#<id>` / `IMPORT#<id>` per hit, `exported: true` entities only, worker paced at ≤ 5 RCU/s in dev | base + GSI1 | L · SC · ≤ 7 |
| AP-40 | (1.14) **unused** (synchronous PDF, AP-94). Was: `Query PK=USER#<sub>, SK begins_with SUMMARY#`; poll: `GetItem USER#<sub>/SUMMARY#<id>` | base | — |
| AP-41 | `GetItem DELETION#<hmac(sub)>/EVIDENCE`; deletion start (002): `TransactWriteItems` [Update `PROFILE` (`#status <> :deleting`), Update `ACTIVITY` (`REMOVE GSI2PK, GSI2SK`), Put `DELETION#…` (`attribute_not_exists(PK)`)], then `Query begins_with EXPORT#` / `NE#` with per-item updates; reconciler: `Query GSI2 GSI2PK=PURGEPENDING, GSI2SK < <now−1h>` then `GetItem`; stuck exports (002, no `Scan`): `Query GSI2 GSI2PK=EXPORTPENDING, GSI2SK < <now−24h>` then conditional `UpdateItem` (key removed when the export leaves `pending`) | base / GSI2 | L · SC · 1 / 3 / tiny partition |
| AP-42 | (1.11, 008 `api-feedback`, staff only) inbox: `Query GSI2 GSI2PK=FEEDBACK#<open\|resolved>, ScanIndexForward=false` (+ `ExclusiveStartKey` from the signed cursor). No category: `Limit = limit` (default 20, ≤ 50), then one `BatchGetItem` of those keys. With a category (always `rule_error` for a caller whose only staff role is rules editor): `Limit = 100`, the category segment of `GSI2SK` matched in memory on the KEYS_ONLY keys, ≤ 3 index calls per request, stop at `limit` matches, then one `BatchGetItem` of the matches only (`UnprocessedKeys` retried). Cursor = the keys of the last returned match when cut inside an index page, else `LastEvaluatedKey` (AP-11 rule). Base items re-checked: absent (purged), `isExpired` or `status` ≠ the requested one (GSI2 lag after a resolve) → dropped. Detail: `GetItem USER#<userId>/FEEDBACK#<id>` (SC), then the audit `PutItem` `feedback.viewed` before the response. Resolve: §9. By user (export and purge only): `Query PK=USER#<sub>, SK begins_with FEEDBACK#` | GSI2 / base | L · EC (list) / SC (detail) · ≤ 50 returned, ≤ 300 keys examined (≤ 9 GSI2 RCU + ≤ 25 base RCU; default page ≈ 11 RCU) |
| AP-43 | `Query PK=METRICS#<month>` (all metrics of the month), or `GetItem METRICS#<month>/<metric>#<dim>` | base | L · EC · ≤ 200 |
| AP-44 | (viewer implemented in 002, spec CL-21, admin only, ≤ 100 items per page) by day: `Query audit PK=AUDIT#<day>#<shard>, ScanIndexForward=false` for each shard; by actor: `Query GSI1 GSI1PK=ACTOR#<id>, GSI1SK BETWEEN <from> AND <to>`; by target: `Query GSI2 GSI2PK=TARGET#<type>#<id>`; by action: `FilterExpression action = :a` on the day query (API caps the range at 31 days) | audit | L · EC · paginated |
| AP-45 | see section 11: `Query GSI1 GSI1PK=USER#<sub>` (pets, imports, grants received), then `Query PK=PET#<id>` per pet, `Query PK=IMPORT#<id>` per import, `Query PK=USER#<sub>`, then BatchWrite deletes | GSI1 + base | J · SC on base | 
| AP-45b | (002) support actions: single `UpdateItem` on `PROFILE` or `QUOTA#<month>` | base | L · n/a · 1 |
| AP-46 | Powertools Idempotency `DynamoDBPersistenceLayer({ tableName, keyAttr: 'PK', sortKeyAttr: 'SK', staticPkValue: 'IDEMP#<functionName>', expiryAttr: 'expiresAt' })`; the idempotency key hashes the caller `sub` + `Idempotency-Key` header + route | base | M · SC · 1 |
| AP-48 | (003) pet writes, all `TransactWriteItems` ≤ 4 items or `UpdateItem`, conditions `ownerId = :sub AND #status = :active` (+ `version = :v` with `If-Match`): create [Put `META` `attribute_not_exists(PK)`, Put `IDENT`, Put `PASSPORT#`, Update `COUNTERS`]; identification/passport [Put/Update the item, Update `META SET updatedAt`]; status [Update `META`, Update `COUNTERS`]; deletion request [Update `META` → `deleting` + `PETPURGE`, Update `COUNTERS`] then `StartExecution pet-purge`; photo [`PutItem PHOTOUP#`, `UpdateItem META SET photo…`]; weights [Put/Delete `WEIGHT#`, Update `META ADD weightCount`]. Pet purge reconciler: `Query GSI2 GSI2PK=PETPURGE, GSI2SK < <now−1h>` then `GetItem META`. Full table: 003 data model §4 | base + GSI1 + GSI2 | M · SC · 1-4 |
| AP-47 | (v1.1) grants by pet: `Query PK=PET#<petId>, SK begins_with GRANT#`; by viewer: `Query GSI1 GSI1PK=USER#<viewerSub>, GSI1SK begins_with GRANT#`; ICS token: `GetItem ICS#<sha256(token)>/FEED`; invite: `GetItem INVITE#<sha256(token)>/INVITE`; push devices: `Query PK=USER#<sub>, SK begins_with DEVICE#` | base / GSI1 | M · EC |
| AP-49 | (1.8, 005) health status `GET /v1/pets/{petId}/health-status`, in parallel: `Query LSI2 begins_with REC#vaccination#` (all pages, ≤ 200), `Query LSI2 begins_with REC#condition#` with `FilterExpression #status = :active`, `Query LSI2 LSI2SK BETWEEN REC#medication#<today − 365 d> AND REC#medication#~` (medication `date = start`, bounded courses ≤ 365 days), `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, RSER#<petId>#)` (active series of the pet: next dose of each course, and `ongoing` courses older than the window, whose `REC` is then read with `BatchGetItem`, ≤ 20). Vaccination status, active conditions and active courses derived in memory. (1.12, 009) The vaccination query is `ConsistentRead` (as built in 005; v1.11 said EC) and also feeds the rabies facts: its projection adds `validFrom`, `rabiesClassification` and `isRabies`, and the rabies status keeps `isRabies = true` in memory (one query, one snapshot); + `GetItem IDENT` (SC) + the cached catalogue (AP-36); `META` comes from the owner check (`loadOwnedPet`, SC, with `birthDate`) | LSI2 + GSI1 + base | H · SC (LSI2 and base), EC (GSI1) · ≈ 4-11 RCU typical, ≈ 16-26 for 10 years of history |
| AP-50 | (1.8, 005) dose series and chain (`reminders/doses.ts`). **Create** (005-K): `TransactWriteItems` [ConditionCheck `META` active, Put `RSER kind = dose` `attribute_not_exists(PK)` (id `idFromKey(sub, 'dose', <key>)`), Put current `OCC` (first dose after the current slot; none → series `ended`)], then one `L000` entry. **Chain step** (005-J, sender hook after the in-app outcome of dose k is stored; not on `NOT_PENDING`, pet or user not active): `GetItem RSER` (SC) then `TransactWriteItems` [Update `RSER SET currentSeq = :next ADD #version :one` (`currentSeq = :k AND #state = :active`) or `SET #state = :ended REMOVE currentSeq, GSI1PK, GSI1SK` past `courseEnd`, Delete `OCC k` (`#state = :pending`), Put `OCC next` (`attribute_not_exists(PK)`)], then `PutItem` entry (`attribute_not_exists(PK)`). `next` = first seq whose `doseSendSlot` (strictly increasing by seq, DST-safe) is after `slotFloor(now)`, with the same `now` as the materialiser's drop check; a lost condition is a no-op. **Mark current dose** (005-I): AP-19 done/skip with `next` chosen the same way. **Re-seed** (005-L): same as a chain step with `:k = currentSeq` when the current dose is before now; re-activation of an `ended` series when `end` is extended (`#state = :ended AND sourceRecordId = :rid`) | base + LSI1 + GSI1 + GSI2 | J per dose (≤ 12 per course and day) / M · SC · 3 items (≈ 7-9 base + 3 GSI1 + 1 GSI2 WCU per step; ≈ 13 WRU on demand) |
| AP-51 | (1.8, 005) appointments (`records/appointments.ts`). **Complete** (005-E): `TransactWriteItems` [Update `REC` (`#status = :planned AND #version = :v` → `completed`, fields, `completedFromAppointment`, LSI keys if the date changed), Update `OCC#…#000001` (`#state = :pending` → `done`, `AGD#H#`), Update `RSER` (`#state = :ended REMOVE GSI1PK, GSI1SK, currentSeq`)], then the pending entries are cancelled. **Cancel** (005-F): same shape → `cancelled`. **Reschedule** (005-G, PATCH date/time of a planned visit): [Update `REC` (`#version = :v`, date, time, LSI keys), Update `RSER` (`anchorDate`, `dueTime`), Update `OCC#…#000001` (`dueDate`, `dueTime`, `LSI1SK`, `GSI1SK`; `#state = :pending`)], then entries re-planned. Not planned → 409 `appointment_not_planned` | base + LSI1 + LSI2 + GSI1 (+ GSI2 for entries) | L · SC · 3 items (≈ 16-24 base + 2 GSI1 WCU) |
| AP-52 | (1.8, 005) mark a **past** dose (seq < `currentSeq`, projected; 005-H) through `POST /v1/occurrences/{id}/done` or `/skip`: `GetItem RSER` (SC: `currentSeq`, `doseSchedule`, `courseEnd`, `state`), `doseSlot` must exist and be on or before today (later day → 409 `dose_in_future`; today after the current dose → `dose_not_current`), then `TransactWriteItems` [ConditionCheck `META` active, Put `OCC#<sid>#<seq6>` (`done`/`skipped`, `completedOn`, `completedAt`, `doneKey`, `AGD#H#`, `attribute_not_exists(PK)`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`)]: same `doneKey` → replay, another key → 409 `VERSION_CONFLICT` with the stored dose. A current-dose mark lost because the chain or a course edit moved the series re-reads once and re-dispatches | base + LSI1 + GSI1 | M · SC · 2 items (≈ 4 base + 1 GSI1 WCU) |
| AP-53 | (1.9, 006) document upload and processing (`documents/uploads.ts`, `doc-processor/vault.ts`). **Request** (006-A, ≤ 10 files): `GetItem COUNTERS` (SC, fast quota refusal `used + Σ declared > quota` → 409 `LIMIT_REACHED storage_quota`), `CONFIG#app` (cached, re-read uncached before refusing), `PROFILE.timeZone` (`createdLocalDate`), `loadOwnedPet` per distinct pet, then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active` per distinct pet, Put `DOC#` `pending_upload` (TTL 1 day, `attribute_not_exists(PK)`, `ALL_OLD`: same owner → replay) per file], ≤ 20 items; presigned POSTs computed locally. **Start** (006-F): `GetItem DOC#` (SC), `UpdateItem SET #status = :processing, processingStartedAt` (`#status = :pending OR (#status = :processing AND processingStartedAt < :now−5min)`). **Commit** (006-G): after the vault puts, `TransactWriteItems` [Update `DOC#` → `available` (`#status = :processing`; storage attributes; `REMOVE expiresAt`), Update `COUNTERS` `ADD storageBytesUsed :size, documents :one` (`attribute_not_exists(storageBytesUsed) OR storageBytesUsed <= :quotaMinusSize`), per pet ConditionCheck `META` (`ownerId = :sub AND #status <> :deleting`) + Put `PDOC#` (with `LSI1SK`)], ≤ 22 items, ≤ 6 attempts on `TransactionConflict`; a failed commit re-reads `DOC#` before any clean-up (`available` → duplicate, keep the vault). **Reject** (006-H): `UpdateItem` → `rejected`, `reason`, `rejectedAt`, `expiresAt = now + 7 d` (`#status = :processing`), then `writeNotification` (`document_rejected`, id from `rejectedAt`) | base + LSI1 | M (request) / J (processor) · SC · request ≈ 16-80 WCU (worst ≈ 520, burst), commit ≈ 18-90 WCU |
| AP-54 | (1.9, 006) document delete and pet purge (`documents/delete.ts`, `documents/pet-purge-unit.ts`). **Delete** (006-N, resumable): (1) `TransactWriteItems` [Update `DOC#` → `deleting`, `deleteStep = links`, `REMOVE expiresAt` (`#version = :v AND #status = :available`), Delete `PDOC#` per pet]; (2) per pet `Query LINK#DOC#<docId>#` → per link [Delete pair (`attribute_exists(PK)`), Update `REC#` `ADD docLinkCount -1` (`attribute_exists(PK)`)]; (3) S3 deletes of `documentS3Keys.all` + staging; (4) [Delete `DOC#` (`#status = :deleting`), Update `COUNTERS` `ADD storageBytesUsed -:size, documents -1`]. `deleteStep` is the resume point; a retry on `deleting` needs no `If-Match`; ≈ 20 s budget then 503. `pending_upload`, `rejected` and `processing_failed` documents: one `DeleteItem` + best-effort S3. **Pet purge unit `documents`** (006-S): `Query PET#<petId> begins_with PDOC#` (continuation token) → `GetItem DOC#` (SC): only this pet → mark `deleting` (`#version = :v`), S3, final transaction (links and `PDOC#` left to the `partition` unit); shared → [Update `DOC#` `SET #petIds = :remaining ADD linkCount :minusN, #version :one` (`#version = :v`), Delete `PDOC#`]; already `deleting` → resume step | base + LSI1 + LSI2 | L / J · SC · ≈ 10 + 16-22 per link WCU |
| AP-55 | (1.9, 006) record links (`documents/links.ts`; 005 record delete). **Link** (006-L): `loadOwnedPet` (SC), `GetItem DOC#` (SC), then `TransactWriteItems` [ConditionCheck `META` active, Update `REC#` `ADD docLinkCount :one` (`attribute_exists(PK) AND ownerId = :sub AND (attribute_not_exists(docLinkCount) OR docLinkCount < :max)`), Update `DOC#` `ADD linkCount :one` (`#status = :available`, `linkCount < :max`; pet new: `NOT contains(#petIds, :petId) AND size(#petIds) < :maxPets`, `SET #petIds = list_append(…)`, `ADD #version :one`; pet attached: `contains(#petIds, :petId)`), Put `PDOC#` (pet new), Put both link items (`attribute_not_exists(PK)`)], ≤ 6 items; a failed link put = 200 replay, whatever the other reasons. **Unlink** (006-M): [Delete `LINK#REC#` (`attribute_exists(PK)`), Delete `LINK#DOC#`, Update `REC#` −1, Update `DOC#` −1] (cancelled on the first delete = 204). **Record delete** (006-R, 005-B step 0): `Query LINK#REC#<recordId>#` (SC) → per link [Delete pair (conditional), Update `DOC#` `ADD linkCount -1`, Update `REC#` `ADD docLinkCount -1`]; the final 005 `DeleteItem REC` adds `attribute_not_exists(docLinkCount) OR docLinkCount <= :zero`. A link never bumps the record `version` | base + LSI1 + LSI2 | M · SC · ≈ 30 WCU per link (2 KB record: the `REC#` update writes 3 copies) |
| AP-56 | (1.9, 006) contacts and primary vet (`contacts/service.ts`, `contacts/primary-vet.ts`). **Create** (006-P): `TransactWriteItems` [Put `CONTACT#` (`attribute_not_exists(PK)`, id from `Idempotency-Key`), Update `COUNTERS ADD contactsCount :one` (`< 100`), per primary pet Update `META` `SET primaryVetContactId` (`ownerId = :sub AND #status = :active`)], ≤ 22 items. **Patch** (006-Q): [Update `CONTACT#` (`#version = :v`, `LSI1SK` when the names change), pet sets and clears (clears conditioned `primaryVetContactId = :cid`)], ≤ 41 items. **Delete**: `Query GSI1 begins_with PET#` (pets naming it, EC) → clears → [Delete `CONTACT#` (`#version = :v`), Update `COUNTERS ADD contactsCount -1`]. **Primary vet route**: `loadOwnedPet` then [ConditionCheck `CONTACT#` `attribute_exists(PK)`, Update `META`] or a conditional `REMOVE`. No pet `version` bump | base + LSI1 + GSI1 | L · SC · ≈ 8 + 4 per pet base WCU, 2-4 GSI1 WCU per pet |
| AP-57 | (1.11, 008 CL-01, `api-imports`) import allowance `GET /v1/me/import-allowance`: `GetItem PROFILE` through `readOwnerContext` (SC; the session guard does not project `timeZone`), then in parallel `GetItem USER#<sub>/QUOTA#<quotaMonthOf(timeZone)>`, `GetItem CONFIG#ai/CURRENT`, `GetItem AISPEND#<UTC month>/TOTAL`, all SC (2 round trips). The same 3 reads gate `POST /v1/imports` (fast refusal), submit and retry before their 007 transactions (the conditional quota `ADD` stays the only authoritative quota check; the pause is read-based, bounded by the engineering guard). No manual-entry route reads `CONFIG#ai` or `AISPEND#` (CL-03) | base | H · SC · 4 items (4 RCU) |
| AP-58 | (1.11, 008 CL-11, `api-admin`) config change `PUT /v1/admin/ai-config`: `TransactWriteItems` [Put `CONFIG#ai/CURRENT` (`#version = :v`, or `attribute_not_exists(PK)` when `v = 0`; `ALL_OLD`), Put `CONFIG#ai/HIST#<changedAt>#<version6>` (`attribute_not_exists(PK)`), Put audit `ai_config.updated` (`attribute_not_exists(PK)`)] with a `ClientRequestToken`; version failure → 409 `VERSION_CONFLICT` with a fresh consistent view; `TransactionConflict` ≤ 3 retries then 503 (§9) | base + audit | L · SC · 3 items (≈ 8 main + ≈ 6 audit WCU typical) |
| AP-59 | (1.11, 008 CL-18, `api-feedback`) extraction-problem report `POST /v1/feedback`: `GetItem IMPORT#<id>/META` (SC; `ownerId` else 404, status with proposals else 409 `import_not_ready`), `Query PK=IMPORT#<id>, SK begins_with PROP#` (SC, all pages; the proposal is found by the last SK segment, §4.3), `GetItem IMPORT#<id>/FILE#<fileId>` of the field's first source (SC; `source`, `docId`), then `PutItem USER#<sub>/FEEDBACK#<id>` (`attribute_not_exists(PK)`, `ALL_OLD`). General feedback: the `PutItem` only. Rate scopes before any read | base | L · SC · ≈ 3-10 RCU typical (≤ 300 with 200 proposals of 6 KB), 1-9 + 1 GSI2 WCU |
| AP-60 | (1.11, 008 CL-21, `api-feedback`, support role only) permitted page `GET /v1/admin/feedback/{userId}/{feedbackId}/page`: `GetItem USER#<userId>/FEEDBACK#<id>` (SC) and the pure decision (`#status = open AND pagePermissionUntil > now`); upload source: S3 `HeadObject imports/<sub>/<importId>/<fileId>/pages/<n>.webp`, if absent `GetItem USER#<sub>/DOC#<idFromKey(sub, 'document', 'imp-<importId>-<fileId>')>` (SC; exists only for a confirmed import with kept originals) and, when `available`, `HeadObject vault/<sub>/<docId>/pages/<n>.webp`; vault source: `GetItem DOC#<docId>` (SC, `available`) + `HeadObject`; presign 60 s locally, then the audit `PutItem` `feedback.page_viewed` **before** the response (a failure → 503, no URL). Nothing is copied | base + S3 + audit | L · SC · 1-2 RCU, 1-2 S3 HEAD, 1 audit write |
| AP-61 | (1.12, 009 CL-10, `api-records`) rabies status `GET /v1/pets/{petId}/rabies-status?date=`: `GetItem PET#<petId>/META` (SC, owner check, AP-08), `GetItem PET#<petId>/IDENT` (SC), AP-12 (SC), AP-36; the engine evaluates in memory; nothing is written | base + LSI2 | H (NFR-004) · SC · ≈ 3-5 RCU (+ catalogue cache) |
| AP-62 | (1.12, 009 CL-11, `api-reminders`) dashboard rabies slots for today: for the active pets of the AP-18 list (≤ 20; `META` attributes from that GSI1 read, EC accepted), one `BatchGetItem` of the `IDENT` items (`ConsistentRead`, `UnprocessedKeys` retried), AP-12 per pet (SC, ≤ 5 in parallel), one AP-36; a failing pet gets `unknown` (`rules_unavailable`) and never fails the response | base + LSI2 | H · SC · ≈ 1.5-2 RCU per pet |
| AP-63 | (1.12, 009 CL-17, `api-rules`) draft create: `GetItem CATALOG` (SC), then the 3-item transaction of §9 | base + audit | L · SC · ≈ 60-80 WCU |
| AP-64 | (1.12, 009 CL-18) draft update (`If-Match`): the 2-item transaction of §9 | base + audit | L · SC · ≈ 56 WCU |
| AP-65 | (1.12, 009 CL-17) draft discard (`If-Match`): `GetItem CATALOG` (SC), then the 3-item transaction of §9 | base + audit | L · SC · ≈ 60-75 WCU |
| AP-66 | (1.12, 009 CL-20) reference-case run: `GetItem VER#<draft>` (SC) + the compared version (AP-36 cache), runner in memory, then the 3-item run transaction of §9 | base + audit | L · SC · ≈ 66-96 WCU |
| AP-67 | (1.12, 009 CL-21) publication (`If-Match`): `GetItem CATALOG` + `GetItem VER#<draft>` (SC), the gates in memory (run checksum and engine version, `engineMajor`, `lastVerified`, justification), then the 3-item transaction of §9 | base + audit | L · SC · ≈ 60-160 WCU |
| AP-68 | (1.12, 009 CL-22) mark verified (`Idempotency-Key`): replay check (AP-38 `Limit=1`), `GetItem CATALOG` (SC, version in force today), `GetItem USER#<sub>/PROFILE` (display name), then the ≤ 14-item transaction of §9 | base + audit | L · SC · ≈ 30-125 WCU |
| AP-69 | (1.12, 009 CL-16) admin overview: `GetItem CATALOG` (SC) + `GetItem VER#<draft>` (SC, metadata projection; charged on the full item) | base | L · SC · ≈ 1-8 RCU |
| AP-70 | (1.12, 009 CL-16) version view: `GetItem VER#<sortKey>` (SC; 404 unless `versionId` equals the path value) + AP-38 history on demand | base | L · SC · ≈ 4-7 RCU |
| AP-71 | (1.12, 009 CL-15, public) "Rules and sources": AP-36 for today (cached) + the upcoming catalogue entry; never a draft, never names | base | H (cached, `max-age=300`) · EC · ≈ 0 amortised |
| AP-72 | (1.12, 009 CL-23, `rules-staleness-job`, daily) `GetItem CATALOG` + content (EC), Cognito `ListUsersInGroup rules-editor`, one 004 `writeNotification` per member (2-item transaction, idempotent on `(at, dedupeKey)`) | base + Cognito | J · EC · 1 + n |

| AP-73 | (1.13, 010 CL-03) coverage for a date `GET /v1/travel/coverage?date=`: AP-36 (catalogue cached ≤ 10 s, content cached by checksum) | base | H (cached, `max-age=300`) · EC · ≈ 0 amortised |
| AP-74 | (1.13, 010 CL-08) travel facts of ≤ 10 pets: `BatchGetItem` `PET#<id>/META` + `PET#<id>/IDENT` (SC; owner and not `deleting`, else `pet_unavailable`); per pet, 5 at a time: passport (003 helper `begins_with PASSPORT#`), rabies vaccinations (AP-12, SC), echinococcus treatments `Query LSI2 LSI2SK BETWEEN REC#antiparasitic#<entryDate − ceil(maxHours/24) − 2 d> AND REC#antiparasitic#<entryDate>#~`, `FilterExpression #type = :echinococcus` (SC; record `zone`, else the profile zone) | base + LSI2 | H · SC · ≈ 4-8 RCU per pet |
| AP-75 | (1.13) create trip `POST /v1/travel-plans`: AP-74, evaluate, the create transaction (§9), then 004 `createSeries` for the default reminder | base + LSI1 + GSI2 | M · SC · ≤ 23 items (≈ 16 base WCU for 1 pet, ≈ 150 for 10) |
| AP-76 | (1.13) get trip: `GetItem USER#<sub>/TRIP#<id>` (SC); upcoming → AP-74 + evaluate + store (§9) only when the hash changed, no notification; past → `latest` + AP-79 `Limit 1` | base | H · SC · 1 + facts |
| AP-77 | (1.13) update trip (`If-Match`): `GetItem` (SC) + AP-74 + result keys (`Query SK begins_with TRIP#<id>#RES#`, SC, `ProjectionExpression SK`) + the update transaction (§9), then the default reminder moved (004) | base + LSI1 + GSI2 | M · SC · ≤ 34 items |
| AP-78 | (1.13) delete trip (`If-Match`): `GetItem` (SC) + result keys (SC) + the delete transaction (§9) + 004 cancel of the pending trip series | base | L · SC · ≤ 23 items |
| AP-79 | (1.13) results history: `Query PK=USER#<sub>, SK begins_with TRIP#<id>#RES#, ScanIndexForward=false, Limit 10`; `before` cursor: `SK BETWEEN TRIP#<id>#RES# AND TRIP#<id>#RES#<before>`, `Limit 11`, the `before` item dropped (a bare `SK <` would run into other items of the partition) | base | M · EC · ≤ 10 (≈ 5 RCU typical, ≤ 100 worst) |
| AP-80 | (1.13) deadline proposals with their `created` flag: latest `RES#` (AP-79 `Limit 1`) + `BatchGetItem PET#<petId>/RSER#<seriesId>` per proposal (≤ 20, SC) | base | M · SC · ≤ 20 |
| AP-81 | (1.13) create deadline reminders: 004 `createSeries` per confirmed proposal (own transaction, idempotent by key) | base + GSI1 | M · — · ≤ 20 series |
| AP-82 | (1.13) stream batch (pet data change): code allow-lists (§14), group by `petId`, AP-34 per pet, AP-74 + evaluate + store per distinct trip | base | J · SC · per record |
| AP-83 | (1.13) fan-out run (publication): wait for the catalogue to show `versionId` (≤ 3 EC reads 5 s apart), AP-35 chunk, AP-74 + evaluate + store per trip, self-invoke with the cursor after 100 trips or 240 s | GSI2 + base | J · — · ≤ 100 trips per run |
| AP-84 | (1.13) dashboard trips (FR-046): `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#<today> AND TRIP#~`, ≤ 50, sorted by `entryAtUtc`, first 3 + total, from `latest` (no evaluation) | LSI1 | VH · EC · ≤ 50 (≈ 0.5-5 RCU) |
| AP-85 | (1.13) calendar trips layer: AP-17 query (5), `LSI1SK BETWEEN TRIP#<from> AND TRIP#~`, `entryDate ≤ to` in memory, ≤ 50 | LSI1 | VH · EC · ≤ 50 |
| AP-86 | (1.13) sender readiness for a `trip` series: `GetItem USER#<sub>/TRIP#<sourceTripId>` (projection `#latest.#overall`); also the `trip_change` entry check (trip gone → `TRIP_GONE`) | base | J · EC · 1 per send |
| AP-87 | (1.13) pet purge `trips` unit: `Query PK=PET#<petId>, SK begins_with TRIPREF#` (SC; re-queried from the start each iteration, processed links are gone) → `GetItem TRIP#` (SC) → the purge step (§9) | base | J · SC · per link 2 items, last pet ≤ 13 |
| AP-88 | (1.13) account purge and export: unchanged (002): the user partition walk covers `TRIP#…` and `RES#…`, pet partitions cover `TRIPREF#`; export through `DATA_REGISTRY` (`TravelPlan`, `CheckResult` exported, `PetTripLink` not) | base | J · SC · — |
| AP-89 | (1.14) metrics stocks: `Query PK=METRICS#ALL` (with AP-43 for the current and previous month, AP-90, `GetItem AISPEND#<m>/TOTAL` and the config read: ≤ 6 reads per `GET /v1/admin/metrics`) | base | L · EC · ≤ 50 |
| AP-90 | (1.14) collection start: `GetItem METRICS#META/COLLECTION` (`api-admin`; the aggregator reads it once per container) | base | L · EC · 1 |
| AP-91 | (1.14) aggregator counters: `UpdateItem ADD METRICS#<m or ALL>/<name>#<dim>`, one per key per batch, ≤ 10 in parallel | base | M · — · ≈ 20-50 k writes a month at month 12 |
| AP-92 | (1.14) aggregator markers: conditional `UpdateItem USER#<sub>/COUNTERS` (`mVerifiedAt`: 2-item transaction with a `PROFILE` `ConditionCheck`); `GetItem COUNTERS` (projection `mVerifiedAt, mRetained30At`) on each `UserActivity` record with a changed `lastSignInAt` | base | M · EC · 1 |
| AP-93 | (1.14) stuck document deletes (`account-jobs`, daily): `Query GSI2 GSI2PK=DOCDELETE, GSI2SK < <now − 1 h>`, `Limit 100`, one page; per hit `GetItem DOC#` (SC), skip unless `deleting`, resume the 006 delete at `deleteStep` | GSI2, base | L · EC / SC · ≤ 100 |
| AP-94 | (1.14) health summary PDF (`api-reports`): `GetItem PET#/META`, `IDENT`, `Query PET#/begins_with PASSPORT#`, `Query LSI2 REC#<category>#` per selected category (date range for antiparasitics and visits), `GetItem USER#/PROFILE` (zone), `Query USER# begins_with CONTACT#` (primary vet + `emergency`). Never an `IMPORT#` partition (IAM leading keys); nothing written except `RATE#` | base, LSI2 | L · **SC** · ≤ 7 queries, ≤ 1,500 items |

There is no `Scan` in this table. The only operations that read more than one partition per request are AP-17 (4 queries in parallel, 5 with 010), (1.8) AP-18 (dashboard: 4 GSI1 queries in parallel), AP-49 (health status: 3 LSI2 queries in the pet partition and 1 GSI1 query in the user's GSI1 partition), AP-20 (4 shards per slot, then the sender's `BatchGetItem` across the user's pet partitions) and AP-35 (one query per month; (1.13) 37 months), and they are bounded. The full 004 operation table (004-A to 004-M) with dev capacity is in `specs/004-reminders-calendar-email/data-model.md` §3. (1.8) The full 005 operation table (005-A to 005-N) with dev capacity and its review are in `specs/005-health-records-dashboard/data-model.md` §3 and §10. (1.9) The full 006 operation table (006-A to 006-T) with dev capacity and its review are in `specs/006-documents-vet-contacts/data-model.md` §3 and §10; 006-E and 006-O are the only 006 reads that touch more than one partition (≤ 10 pet partitions for the links; the user partition plus its GSI1 partition), both bounded. (1.10) The full 007 operation table (007-A to 007-W) with the amended transactions, the dev write burst of a 30-page import (≈ 410 base WCU typical, ≈ 2,000 worst, absorbed by burst capacity and SDK retries) and its review are in `specs/007-ai-import-review/data-model.md` §3, §4.1 and §10; the worker reads more than one partition only for the pet match (AP-09), duplicates (AP-14), contacts (AP-32) and equivalent reminders (LSI1 `OCC#` window of the pet), all bounded. (1.11) The 008 operations and their review are in `specs/008-ai-governance-feedback/data-model.md` §3, §4 and §7; the only 008 reads across partitions are AP-57 (the user's `PROFILE` and `QUOTA#`, plus the two global items `CONFIG#ai` and `AISPEND#`), AP-59 (the caller's import partition) and AP-42 (one GSI2 bucket, then ≤ 50 user partitions through `BatchGetItem`), all bounded. (1.12) The 009 operations and their review are in `specs/009-rabies-rules-engine/data-model.md` §3, §4 and §7; the 009 reads across partitions are AP-61 and AP-49 (one pet partition plus the cached `RULES#` partition), AP-62 (≤ 20 pet partitions: one `BatchGetItem` and ≤ 20 LSI2 queries, 5 at a time), AP-68 (the editor's `PROFILE`) and AP-72 (one user partition per rules editor), all bounded. (1.13) The 010 operations and their review are in `specs/010-travel-readiness/data-model.md` §3, §4 and §9; the 010 reads across partitions are AP-74 (≤ 10 pet partitions, 5 at a time), AP-34 (the pet partition, then the owner's trips), AP-35/AP-83 (37 GSI2 buckets, then `BatchGetItem` across users), AP-80 (≤ 20 series in ≤ 10 pet partitions) and AP-86 (one trip per send), all bounded.

## 7. Due-notification index (AP-20 to AP-22, ADR-0006)

(1.6) Implemented by slice 004. Details and the review in `specs/004-reminders-calendar-email/data-model.md` §2.3-§2.5, §5 and §9.

**Writing entries** (`services/api/src/notifications/materialise.ts`, called by `reminders/*`):
- One `NotificationEntry` per **current** occurrence × lead: leads `L<d>` (`leadDays`), the overdue follow-ups `F001` and `F007` (FR-098, checked against `overdueFollowUps` at send time), and the snooze wake-up `S001`. At most 10 entries per occurrence (≤ 7 leads + 2 follow-ups + 1 wake-up). Plus one `DIGEST` entry per opted-in user. Channels are an attribute (`inapp` always, `email` from the series), and `email` is kept even when `notify.emailReminders` is off: preferences, suppression and user and pet status are checked at send time (plan D6). `webpush` (012) and `native` (v2) become extra channels on the same entry, with no new scheduler.
- The SK is deterministic (`keys.notificationEntry`), so re-materialising is an idempotent `PutItem`.
- `sendAtUtc` is computed with Luxon from the local send date (due date − lead, + 1 or + 7 for follow-ups, `snoozedUntil` for `S001`), the user's `sendTime` (or the due time for lead 0 on timed items) and IANA zone (nonexistent times move forward, ambiguous times take the earlier offset). Then `GSI2PK = SLOT#<slotFloor(sendAt)>#<slotShard(sub)>`. An entry whose slot is not after the current slot is **dropped**, not moved forward, so a slot the sweep has passed never receives a new entry.
- Entries are written in the same request that changes the occurrence, after its transaction. Replacement deletes only the **pending** entries of the old plan; processed entries stay for their 30-day TTL. The sender re-checks everything, so a stale entry can never send a wrong email.

**Sweep and sender** (`notification-sweep`, EventBridge Scheduler every 5 min, CD-1 A: the sender runs in the same Lambda; there is no `email-send` queue):
1. Lease on `SYS#JOBS/notification-sweep` (§5.4), so runs never overlap.
2. For each slot in `slotsBetween(max(lastSlot, now − 24 h), slotFloor(now))` and each shard `0..SLOT_SHARDS-1`: `Query GSI2 GSI2PK=SLOT#<slot>#<shard>` (all pages; a user group split by a page boundary is merged). Each user group goes to the sender, paced by the SES token bucket (dev 1/s, prod 10/s) and, for groups without email, by `SWEEP_GROUPS_PER_SECOND` (dev 1, prod 20).
3. Sender per group: `GetItem PROFILE`, `BatchGetItem` of the entries, occurrences, series and pets (all SC), `AdminGetUser` for the email (no copy in the table, open point 2 closed). Checks per entry: occurrence pending and current, not snoozed past the slot, series and pet active, user active, entry not expired. In-app: one grouped `writeNotifications` transaction. Email: `PutItem USER#<sub>/SENT#<slot>#email` with `attribute_not_exists(PK)` and `state = sending`; if it exists in `sending`, `sent` or `skipped`, no send (NFR-006; a `sending` marker older than 15 min raises the CD-2 alarm, never a resend; a `sent`/`skipped` marker with pending entries is finalised). Send through SES, then the marker becomes `sent`. Degraded modes (no sender, not on the dev allow-list, suppressed, unverified) give `skipped` with a reason and no retry.
4. Every entry write is `#status = :pending AND #slot = :slot` (a re-planned entry is left alone): `SET status, reason, outcomes, sentAt, expiresAt REMOVE GSI2PK, GSI2SK`.
5. **Retries**: on an SES error response the marker is `failed` and each entry is re-queued (`attempts + 1`, `retrySlot`, `GSI2PK` of a later slot) while `attempts < 3` and `slot` is ≤ 24 h old, else `skipped: SES_ERROR`. (1.7) A user group that throws is moved aside the same way (`groupFailures + 1`, `retrySlot`); after 3 failures its entries are `skipped: SENDER_ERROR`. An unknown email outcome is finalised `SES_UNKNOWN` (status `sent` if the in-app was delivered), never resent. The retry run uses the marker of the entry's planned slot (`failed → sending`). Old slots are never re-queried.
6. The watermark advances after each fully processed slot (`lastSlot = :old`); a run that hits its 240 s budget stops mid-slot safely. Entries older than 24 h are never queried again; they stay visible in-app and in the calendar (FR-107). A run that ends with `lastSlot < slotFloor(now − 15 min)` fails with `NotificationBacklogError` (CD-2 alarm).

**Hot-partition analysis (1.6, month-12 volumes of NFR-008)**: the 09:00 Europe/Paris slot (`SLOT#…T08:00` in winter, `T07:00` in summer) concentrates most entries. At month 12 (≈ 1,000 emails) it holds ≈ 1,500 entries, ≈ 375 per shard × ≈ 0.35 KB ≈ 130 KB: one page per shard, ≈ 66 RRU per run. The sender then works for ≈ 100 s at 10 emails/s, at ≈ 130 RRU/s and ≈ 130 WRU/s spread over the users' own partitions, and ≈ 15 WRU/s on GSI2 (≈ 4 per shard partition). At 5x (≈ 7,500 entries, ≈ 650 KB per shard, still one page), the slot takes 2-3 runs at the same per-second rates, because sending is paced. All of this is far under the per-partition limits (3,000 RCU, 1,000 WCU) and under the prod on-demand maximum of 1,000 WRU/s. The 4 shards are more than needed today and keep headroom for 10x growth and parallel pages. **Dev** (base 8, GSI2 3 WCU) carries ≈ 20 users (≈ 260 base WCU per busy slot, absorbed by burst) and must not be load-tested at prod volume. **Changing `SLOT_SHARDS`** later: the sweep must query `max(old, new)` shards for 24 h after the change; the materialiser uses the new value at once.

## 8. TTL (`expiresAt`, epoch seconds)

| Entity | TTL | Requirement |
|---|---|---|
| RateLimitWindow | window end + 1 h | NFR-011 |
| SignInLockout (both variants) | 24 h after the last attempt | FR-008 |
| PendingSignUp | 7 days, refreshed by resend; deleted at confirmation | FR-003 |
| PendingEmailChange (002) | 24 h; deleted on verification | FR-018 |
| LegalNoticeMarker (002) | none: kept for the life of the account as proof the notice was sent; deleted with the user partition on purge; not exported | FR-029 |
| IdempotencyRecord | 24 h | NFR-034 |
| ExportGate | 25 h | FR-022 |
| DataExport | `pending`: requested + 8 d; `ready`: `availableUntil` + 1 d (S3 `exports/` lifecycle 7 d is the hard limit on the file) | FR-021 |
| SummaryJob | 1 day (S3 `summaries/` 1 d). (1.14) Not written (011 CL-01) | FR-177 |
| Import, ImportFile, ImportPageResult, ExtractionProposal (unconfirmed) | created + 30 days; (1.10) `META` and `FILE#` of a **draft**: created + 1 day (rewritten to created + 30 d by submit); discard tombstone: created + 30 d until its children are deleted, then now + 1 day | FR-134, spec 007 CL-04, CL-25 |
| ImportFile, ImportPageResult, ExtractionProposal (confirmed) | confirmed + 30 days (decisions aggregated into metrics before). (1.10) Only `ImportFile` is extended to confirmed + 30 d; `ImportPageResult` and `ExtractionProposal` keep created + 30 d (an extension would rewrite up to ≈ 1.8k WCU for nothing; earlier deletion is a privacy gain); `Import` `META` loses its TTL (history) | FR-134, architecture §10 |
| ReminderProposal (1.10) | confirmed + 30 days | spec 007 CL-28 |
| (1.10) **Invariant** | no `IMPORT#` child expires after its `META`, so GSI1 enumeration (purge, export) reaches every child | §11 |
| Document (status `pending_upload`) | 1 day, removed when the file becomes available | FR-114 |
| Document (1.9: `processing`; `rejected`) | `processing` keeps the 1-day TTL of the upload request; `rejected`: `rejectedAt` + 7 days; none when `available` or `deleting` (a `deleting` document is finished by a retry or a purge, never by TTL, so `storageBytesUsed` is always released in a transaction). An expired `pending_upload` leaves its staging object to the `uploads/` lifecycle (31 d) and the processor treats a late file as `gone` | FR-114, FR-119, OQ-6 (spec 006) |
| PetDocumentLink, RecordDocumentLink, VetContact (1.9) | none (with the document, the pet or the account) | entity table |
| PetPhotoUpload (003) | `requestedAt` + 1 day (the staging object is deleted after processing, else S3 `uploads/` lifecycle 31 d) | FR-056, NFR-035 |
| NotificationEntry, pending (1.6) | `sendAtUtc` + 30 days (recomputed on re-plan; an entry never processed after an outage longer than 24 h expires) | FR-107, NFR-020 |
| NotificationEntry, processed | 30 days after processing | NFR-006 debugging |
| SentMarker | 30 days | NFR-006 |
| Notification | 13 months (396 days); (1.14) `type = document_rejected`: **30 days** (`TTL_SECONDS.notificationDocumentRejected`) for items created from 011 on, written by both `doc-processor` branches (`vault.ts`, `import-originals.ts`); existing items keep their TTL (011 CL-30, closes open point 8) | NFR-020 |
| CalendarFilter (004), ReminderSeries, ReminderOccurrence | none (with the account or the pet) | entity table |
| AiQuotaUsage, MonthlyActive ((1.14) `MonthlyActive` never written) | 13 months; (1.10) `AiQuotaUsage` and `AiSpend`: month end + 400 days (`if_not_exists`, set by the first write of the month) | entity table |
| Feedback | 12 months after resolution: (1.11) `expiresAt = resolvedAt + 365 d`, set by the resolve transaction; none while `open` (008 OQ-4: purged with the account) | FR-212 |
| AiConfigHistory | 1 year: (1.11) `changedAt + 365 d` | FR-198 |
| AuditEntry (audit table) | 1 year | FR-194, NFR-014 |
| DeletionEvidence | 3 years | FR-027 |
| ShareGrant (v1.1) | end or revocation + 30 days | entity table |
| ShareInvite (v1.1) | invite expiry | F-037 |
| PushDevice (v1.1) | 90 days after the last delivery (refreshed on delivery) | entity table |

TTL deletion is asynchronous (usually within a few days, no guarantee). **Every reader treats `expiresAt <= now` as absent** (`isExpired` in `keys.ts`), and expired items are never served (exports, imports, grants, invites). TTL deletions appear in the stream with `userIdentity.principalId = dynamodb.amazonaws.com`; the stream consumers ignore them unless stated.

## 9. Versioning, optimistic locking, idempotency and transactions

- **Version attribute**: every mutable item starts at `version = 1`. Updates use `ConditionExpression: version = :expected` and `SET version = version + 1, updatedAt = :now`. The API exposes `version` (or an ETag `"v<version>"`) and requires `If-Match`; a `ConditionalCheckFailedException` becomes **409 `VERSION_CONFLICT`** with the current item (read with `ReturnValuesOnConditionCheckFailure: ALL_OLD`) (FR-213, NFR-034).
- **Cancellation reasons** (003 D4 and review F-10): condition-failure items are read only through `services/api/src/platform/ddb-errors.ts` (wire format unmarshalled). `TransactionConflict`, `ThrottlingError` and capacity reasons are retried (bounded) and never mapped to 404/409.
- **State transitions** add the state to the condition (`state = :pending AND version = :v`) so two devices cannot both complete an occurrence (FR-093).
- **Immutability**: published rules versions (`#status = :draft` required on every update and delete; (1.12) the catalogue's `published` list is append-only), audit entries (IAM). Legal document versions are repository content (ADR-0018): SHA-256 and append-only unit tests on the manifest, no table item.
- **Deterministic ids**: next occurrence `seq + 1` with `attribute_not_exists(PK)`; notification entries; (1.6) reminder series `idFromKey(sub, 'reminder', <Idempotency-Key>)` and split series `idFromKey(sub, 'split', '<seriesId>#<seq>')`; notifications `ulidTime(at) + sha256(dedupeKey)` with `at` taken from persisted or event data (§5.1); (1.10, replaces the base32(sha256) rule) records created at import confirmation through the 005 `createRecord` with the internal key `imp-<importId>-<proposalId>` (`recordId = idFromKey(sub, 'record', key)`, linked series ids from the same key), new pets `imp-<importId>-<groupId>` (003 `createPet`), contacts `imp-<importId>-vet-<sha8(normalised names)>` (006 `createContact`), kept originals `docId = idFromKey(sub, 'document', 'imp-<importId>-<fileId>')`, reminder proposals `Id26(sha256(importId#proposalId#kind))` (FR-214).
- **Import confirmation** ((1.10) rewritten for slice 007; the v1.9 "TransactWrite chunks of 25 record puts" algorithm is not used): each target write goes through its owning service (003, 005, 006), which keeps its own transactions and idempotency, and the import partition records progress. (1) `UpdateItem META` `#status IN (ready_for_review, partially_completed) AND #version = :v` → `confirming` (a second device gets 409 with the current state); a call on `confirming` resumes. (2) Re-read every `PROP#` (SC, all pages) and validate again. (3) In order: new pets → identification and passport updates → vet contacts → records (`deferDoseSeries` for courses) → merges (005 update with a re-read `version`, retried once); contacts come before records so a record carries the `vetContactId` of a contact created by the same confirm. (4) Per proposal: **claim** `UpdateItem PROP# SET confirmState = writing ADD #version :one` (`#version = :read AND #decision = :read`; a late autosave either lands before the claim and is used, or fails its own version condition and gets 409 `RESOURCE_READ_ONLY import_confirming`), the target write (deterministic id, replay-safe), then `SET createdRecordId | mergedInto | createdPetId | createdContactId | skippedReason, confirmState = done`. (5) `RPROP#` items from the saved records, `BatchWriteItem` (deterministic ids). (6) `TransactWriteItems` [Update `META` → `confirmed`, `confirmedAt`, `confirmedBy`, `REMOVE expiresAt`; Update ≤ 10 `FILE#` `expiresAt = confirmedAt + 30 d`] (≤ 11 items), then the originals job. A request stops after ≈ 7 s of work and answers 202 with `confirmProgress`; the client re-posts. A crash leaves `confirming` and the same user resumes idempotently.
- (1.10, 007) **Import pipeline writes** (007 data model §4.1): create `TransactWriteItems` [Put `META`, ≤ 10 Put `FILE#`] (≤ 11, replay by `requestHash`); submit [Update `META` draft → queued, Update `QUOTA#` reserve, ≤ 10 Update `FILE#`] (≤ 12); preparation [Update `FILE#` fenced, Update `META ADD filesPending -1`] (2); the **trigger** is one conditional `UpdateItem META SET triggeredAt` (`attribute_not_exists(triggeredAt) AND #status = :queued AND filesPending = :zero`) by each writer, so exactly one invokes the worker; worker claim `UpdateItem` with a lease and the `continuation <= :c` clause (an older run's Lambda retry cannot claim next to its continuation); `PAGE#` plain puts and proposal `BatchWriteItem`s followed by a consistent `META` re-read per batch (a discard in between deletes or is seen by the worker: no orphan child); finalise [Update `META`, Update `QUOTA#`] (2) with `quotaCommitted`/`quotaReleased`; retry (2; no re-reservation from `partially_completed`); discard resumable (tombstone, children, then the 1-day TTL). `META.version` is bumped only by client-visible changes (submit, PATCH, accept-remaining, discard, retry, confirm transitions, finalise), never by preparation, trigger, claim, lease or progress writes.
- **Counters with limits** use one attribute per limit because condition expressions cannot add attributes together: `COUNTERS.activePets < :maxActivePets` (FR-057, in a TransactWrite with the pet put or reactivation), `Pet.weightCount < :maxWeightEntriesPerPet` (003, with the weight put), `QUOTA#<month>.importsCounted < :limit` (reserved at submit, released on failure; `importsCommitted` for display; (1.10) the release has no condition because it shares the status transaction, readers clamp at 0), `COUNTERS.storageBytesUsed <= :quota - :size` checked at presign (fast refusal) and **committed atomically** when the document becomes available (the processor refuses the document if the commit condition fails). This replaces a leak-prone reservation (abandoned uploads never consume quota).
- (1.9, 006) **Link pairs and their counters**: `RecordDocumentLink` pairs are written and deleted in the same transaction as `HealthRecord.docLinkCount` and `Document.linkCount` (≤ 20 each, conditions `attribute_not_exists(x) OR x < :max`). **Every pair delete is conditioned `attribute_exists(PK)` on the `LINK#REC#` item**, so two writers removing the same link (unlink vs pet removal, document delete vs record delete) never decrement twice; the loser re-queries. Link writes never bump the record `version` (no false FR-213 conflict), so the 005 record delete conditions its final `DeleteItem REC` on `docLinkCount` being 0 or absent and re-runs its link clean-up once on that failure. A link that attaches a new pet to a document bumps the **document** `version` (its `petIds` changed). A document `PATCH` that removes pets conditions `DOC#` on the `linkCount` it read with the links.
- (1.9, 006) **Storage quota and counts**: `COUNTERS.storageBytesUsed` and `COUNTERS.documents` move only in the availability transaction (`+`, conditioned on `#status = :processing` and the quota) and in the transaction that deletes a `deleting` `DOC#` (`−`), so each document counts exactly once (plan R-5; the runbook recount sums `sizeBytes` of the `available` and `deleting` `DOC#` items). `contactsCount` moves only in the contact put and delete transactions. `Pet.primaryVetContactId` writes do not bump the pet `version`.
- (1.9, 006) **Processor idempotency**: one attempt at a time per document (status conditions, 5-minute takeover); vault keys are deterministic, so a failed availability commit re-reads `DOC#` before any clean-up and never deletes the files of a document that a duplicate event already made `available`.
- **Transaction sizes** (limit 100 items, 4 MB): create pet 1-4 (003: `META`, `IDENT`, `PASSPORT#`, `COUNTERS`), pet identification/passport write 2, pet status change 1-2, pet deletion request 1-2, weight add/delete 2, pet purge final step 2 (`META` delete + `COUNTERS`), occurrence done/skip 3, record + booster reminder ≤ 5, (1.13, 010) trip create ≤ 23, trip update ≤ 34, trip delete ≤ 23, evaluation store ≤ 10, trips purge step 2 (≤ 13 for the last pet), document link 2-3, (1.12, 009) rules draft create 3, draft update 2, draft discard 3, run 3, publication 3 (superseded is derived, never written), verification ≤ 14 (all over `main` and `audit`), (1.10, 007) import create ≤ 11, submit ≤ 12, preparation 2, finalise 2, retry 2, discard 1-2, confirmed + `FILE#` ≤ 11 (the services called by confirm keep their own sizes), sign-up confirmation 6 (001, + `ACTIVITY` in 002), consent recovery 5 (001, + `ACTIVITY` in 002), acceptances ≤ 4 (002), deletion start 3 (002), (1.6, 004) reminder create 3, done/skip ≤ 4, split ≤ 55 (≤ 50 overrides, enforced when an override is created), mark one read 2, `writeNotification` 2, grouped sender notifications ≤ 100 (≤ 99 puts + `COUNTERS`), pet purge notification deletes ≤ 26, (1.8, 005) record create 2, course edit with its series 2, course stop 3, appointment complete / cancel / reschedule 3, past-dose mark 2, dose chain step 3, dose series create 3, dose series re-activation 2, (1.9, 006) document upload request ≤ 20 (≤ 10 pet checks + ≤ 10 puts), availability commit ≤ 22, link ≤ 6, unlink 4, document metadata patch ≤ 81 (≤ 10 `PDOC#`, ≤ 10 pet checks, ≤ 20 links × 3), document delete step 1 ≤ 11 and per-link 2, final delete 2, record-delete link clean-up 3 per link, contact create ≤ 22, contact patch ≤ 41, contact delete 2, primary vet 2, (1.11, 008) AI config change 3 (2 tables), feedback resolve 2 (2 tables). Nothing exceeds the limit.
- (1.11, 008) **Cross-table transactions with an audit item** (the first in the code base; details in `specs/008-ai-governance-feedback/data-model.md` §4): **config change** (AP-58) 3 items over `main` and `audit` [Put `CONFIG#ai/CURRENT` with the version condition, Put `HIST#<changedAt>#<version6>`, Put the `ai_config.updated` entry], and **feedback resolve** 2 items [Update `FEEDBACK#` (`#version = :v AND #status = :open`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put `feedback.resolved`]. Rules: (1) the audit item comes from one exported builder in `platform/audit.ts` (`buildAuditItem`, the same validation, keys, GSI keys and TTL as `writeAudit`) and is put with `attribute_not_exists(PK)`; `details` values are strings; (2) the items, with their instant and `auditId`, are built once and every retry sends the identical request with a `ClientRequestToken` (a retry after a lost response returns success, not a false conflict); (3) authorisation is per item action (`PutItem`/`UpdateItem` on each table), no `ConditionCheckItem`, the audit-table Deny of `UpdateItem`/`DeleteItem`/`BatchWriteItem` is untouched; (4) on the resolve cancellation the old item decides: absent → 404, `resolved` → 200 replay with **no** second audit entry, other version → 409. The audit entry of a staff **read** (`feedback.viewed`, `feedback.page_viewed`, like 002 `support.user.viewed`) is a plain `writeAudit` without `bestEffort` **before** the response; the 008 routes map `AuditWriteError` (500 by default) to 503 `SERVICE_UNAVAILABLE` and return no data or URL. Feedback create is one conditional `PutItem` (no transaction).
- (1.12, 009) **Rules transactions** (details and exact expressions in `specs/009-rabies-rules-engine/data-model.md` §3): every write to `RULES#*` is one `TransactWriteItems` with its audit item (008 rules: `buildAuditItem`, built once, `ClientRequestToken`, cancellation reasons through `ddb-errors.ts`), conditioned on `RulesVersion` `#status = :draft` (+ `#version = :v` for `If-Match` writes) and on `CATALOG.catalogVersion` (re-read and retry ≤ 3, then 503). **Draft create** [Put `VER#` `attribute_not_exists(PK)`, Put or Update `CATALOG` (`attribute_not_exists(#draft) OR attribute_type(#draft, :nullType)` with `:nullType = 'NULL'`), audit]; **draft update** [Update `VER#` (`REMOVE latestRun`, `ADD #version :one`), audit]; **discard** [Delete `VER#`, Update `CATALOG` `REMOVE #draft` (`#draft.#vid = :id`), audit]; **run** [Put `RUN#`, Update `VER#` `SET latestRun` (`#sha = :sha`, no `version` bump), audit]; **publication** [Update `VER#` → `published` (`#latestRun.#runId = :runId`, `#sha = :sha`), Update `CATALOG` `SET #pub = list_append(if_not_exists(#pub, :empty), :entry) REMOVE #draft`, audit]; **verification** [≤ 12 Put `VERIFY#`, Update `CATALOG` `SET #ver.#v = :overlay` (one merged map path: a nested `SET` under a missing map, or next to an `if_not_exists` of its parent, is a `ValidationException`), audit]. The `ClientRequestToken` is a digest of the built request (≤ 36 characters), so a rebuilt request gets a new token; `Idempotency-Key` replays of a verification are found by `requestId`. Capacity: 30-160 WCU per staff action (2 WCU per KB, no index copies), absorbed by dev burst credit.
- (1.13, 010) **Travel transactions** (details in `specs/010-travel-readiness/data-model.md` §3 and §9; `write.ts`): every one with a `ClientRequestToken` (digest of the built request) and cancellation reasons through `ddb-errors.ts`. **Create** [Put `TRIP#` (`attribute_not_exists(PK)`, `ALL_OLD`: same `requestHash` → 200 replay, else 409 `idempotency_key_reused`), Put `TRIPREF#` × n, Put first `RES#`, Update `COUNTERS ADD tripCount :one` (`< :max`), ConditionCheck `META` × n (`ownerId = :sub AND #status <> :deleting`)]. **Update** [Update `TRIP#` (`#version = :v AND #lastDay >= :today`; past → 409 `trip_past`), per pet delete old / put new `TRIPREF#` only when the key changes (one item may appear once per transaction), Put `RES#` if the hash changed, Delete the results beyond the newest 9 (keys read SC), ConditionCheck `META` of added pets]. **Delete** [Delete `TRIP#` (`#version = :v`), Delete `TRIPREF#` × n, Delete `RES#` × ≤ 10, Update `COUNTERS ADD tripCount :minusOne`], then 004 cancel. **Evaluation store** [Update `TRIP#` (`#version = :v AND (attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)`), Put `RES#`, Delete old `RES#` (0-3), Put `NOTIF#`? (`attribute_not_exists(PK)`), Update `COUNTERS`? (004 read-before rule, one retry with a later `createdAt`), Put `NE#TRIPCHG#…`?, ConditionCheck `PROFILE #status = :active` (a store racing the account purge, which deletes `NE#`/`NOTIF#` before `TRIP#`, is cancelled)]; a `TRIP#` failure re-reads (SC): absent or same hash → done, else one retry. **Purge step** [Update `TRIP#` (`#version = :v AND contains(#petIds, :petId)`, `REMOVE #latest.#po.#pid`), Delete `TRIPREF#`] or, last pet, [Delete `TRIP#`, Delete `TRIPREF#`, Update `COUNTERS`, Delete every `RES#`]. `version` +1 on every `TRIP#` write; `CheckResult` is immutable.
- (1.8, 005) **Record-managed series and `version`**: the dose chain bumps `ReminderSeries.version` on every step, so a course edit or stop puts the user's optimistic lock on the **record** (`#version = :v`) and conditions the series on `sourceRecordId = :rid` (+ `currentSeq = :k` when it deletes or replaces the current dose), never on the series `version`; a cancellation on the series or occurrence only is re-read and retried once. The 004 done/skip keeps `#version = :v` on the series: a failure there re-reads once and re-dispatches (current-dose or past-dose path), then answers 409.

## 10. Pagination cursors

- Every list route takes `limit` (default 20, max 100) and returns `nextCursor` when DynamoDB returns `LastEvaluatedKey`.
- `cursor = base64url(JSON { v: 1, q: <query fingerprint>, k: LastEvaluatedKey }) + "." + base64url(HMAC-SHA256(key, payload))`. The HMAC key is an SSM SecureString `/truffe-pet-health/<env>/api/cursor-hmac-key` read at cold start (Powertools Parameters, 5 min cache).
- On input, the API verifies the signature and that `q` matches the current route, caller and filters, **and** that the decoded key's `PK` (or `GSI1PK`) equals the partition it is about to query. A tampered or foreign cursor returns 400 `INVALID_CURSOR` (NFR-010).
- Cursors are not stable across key format changes (`v` field). Clients restart from the first page on 400.
- Signing lives in `services/api/src/platform/cursor.ts` (uses `node:crypto`), not in `packages/shared` (the web client never decodes cursors).

## 11. GDPR purge (AP-45) and export registry

`DATA_REGISTRY` in `keys.ts` is typed `Record<EntityType, RegistryEntry>`: adding an entity type without a registry entry fails the build. `services/api/src/account/registry.ts` builds the export and purge steps on it, and the spec-compliance review of each slice checks it.

**How the purge finds every item of a user** (Step Functions `account-purge`, started after `status = deleting`, `tokensValidAfter = now`, `AdminDeleteUser`):

1. **Stop new writes**: the deletion handler has set `PROFILE.status = deleting`; every write route checks it (middleware, AP-01) and the sender skips non-active users.
2. **Enumerate through GSI1**: `Query GSI1 GSI1PK=USER#<sub>` (all pages, all prefixes). Collect `PET#*` → petIds, `IMPORT#*` → importIds, `GRANT#*` → grants received (v1.1). All other GSI1 items (`CHIP#`, `RSER#`, `AGD#`) are copies of items in those pet partitions.
3. **Each pet** (Map state): `Query PK=PET#<petId>` (paginated, ConsistentRead), notify and delete `GRANT#*` viewers (FR-026), `BatchWriteItem` deletes in 25s, **`META` last** so a retried run still finds the pet through GSI1.
4. **Each import**: `Query PK=IMPORT#<importId>`, delete, `META` last. (1.10) This covers `FILE#`, `PAGE#`, `PROP#` and `RPROP#` (`ReminderProposal`, not exported) and discard tombstones; the child-expiry invariant (§8) guarantees no child survives without its `META`.
5. **Grants received** (v1.1): `DeleteItem PET#<otherPet>/GRANT#<sub>`.
6. **Lookups owned by the user**: for each `CalendarFeed` item, `DeleteItem ICS#<tokenHash>/FEED`; for each pending `ShareGrant.inviteTokenHash`, `DeleteItem INVITE#<hash>/INVITE`.
7. **User partition**: `Query PK=USER#<sub>` (all items: counters, activity, consents, documents, contacts, trips and results, entries, markers, notifications, calendar filter (004), quotas, MAU markers, jobs, feedback, devices), delete, **`PROFILE` last**.
8. **S3**: list and delete `vault/<sub>/`, `uploads/<sub>/` ((1.10) includes the import staging `uploads/<sub>/imports/…`), (1.10) **`imports/<sub>/`** (processed import outputs `<importId>/<fileId>/{original,pages/<n>.webp}`), `photos/<sub>/`, `exports/<sub>/`, `summaries/<sub>/` (including noncurrent versions where versioning is on).
9. **Evidence**: `UpdateItem DELETION#<hmac(sub)>/EVIDENCE SET completedAt REMOVE pendingSub, deletionId, GSI2PK, GSI2SK` (leaves `requestedAt`, `completedAt`, `trigger`, `expiresAt`; FR-027). Evidence still in `PURGEPENDING` after 1 hour with a failed or absent execution is restarted by the daily reconciler (AP-41).

**Dev capacity (002)**: deletes consume base WCU for the item **and** each LSI copy (LSI1/LSI2 share the base 8 WCU), plus GSI1 WCU (5) for GSI1 items; a GSI that throttles also throttles the base write. A 500-item fixture account costs roughly 700-1,000 base WCU, so 1.5-2 minutes at 8 WCU/s without burst, about 60 s with burst. The purge task uses `BatchWriteItem` with an `UnprocessedItems` exponential-backoff loop and returns a continuation token after about 45 s of work (Step Functions loops), so no task depends on burst capacity.

**`RegistryEntry.files`** (002): optional `{ bucket: 'documents' | 'exports'; keyAttribute: string; archivePath: (item) => string }` used by the export worker to copy S3 files into the archive. 002 declares none with data; 003 declares `Pet.files = { bucket: 'documents', keyAttribute: 'photoKey', archivePath: files/Pet/<petId>/photo.webp }` (1.5; `photoKey` is stripped from the exported JSON and a pet without `photoKey` has no file) and 006 (`Document.s3Key`) adds its own; the worker's IAM read grant on those prefixes is created by 002.

**`api-admin` partition allow-list** (002, plan D10): IAM `ForAllValues:StringLike dynamodb:LeadingKeys` = `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `AISPEND#*` (008) on the main table (pet and import partitions unreachable, FR-191). `SYS#*` is deliberately not listed: no `api-admin` code reads `SYS#JOBS` (008 DM-8; add it with the first reader). The user partition still holds `DOC#`/`CONTACT#`/`TRIP#` metadata: the admin code reads only `PROFILE`, `COUNTERS`, `ACTIVITY`, `QUOTA#<month>` and writes `PROFILE`, `QUOTA#<month>` (+ the deletion transaction), asserted by unit tests; `api-admin` has no documents-bucket or KMS grant. Later slices add their partitions to the list when `api-admin` reads them (011 `METRICS#*`). (1.12) 009 does **not** add `RULES#*`: the rules are served by the separate `api-rules` function with its own LeadingKeys statements (`RULES#*`, `RATE#*`; `GetItem` only on `USER#*`), and `rules-staleness-job` writes `USER#*` notifications only.

Not deleted by the purge, by design:
- `PendingSignUp` (TTL 7 days, deleted at confirmation, so it never coexists with an account for long) and the unknown-user `SignInLockout` `LOCKOUT#<emailHmac>` (TTL 24 h): hashed lookups that are not enumerated by the purge, like `RATE#`. Their `DATA_REGISTRY` entries: `PendingSignUp` is `location: 'lookup'`; `SignInLockout` has one entry for both variants (the registry is keyed by entity type), the known-user item being purged with `USER#<sub>`.
- `RateLimitWindow` (hashed subjects, TTL ≤ 25 h) and `IdempotencyRecord` (TTL 24 h; may hold a response payload, gone well within the 30-day SLA).
- `DeletionEvidence` (3 years, FR-027) and `AuditEntry` (1 year, FR-194 and NFR-014, identifiers only). The audit table keeping the `sub` of a deleted user for up to 1 year is a legitimate-interest retention (NFR-018) that the record of processing must state. **Confirmed in slice 002** (spec CL-12): the Privacy Policy states the ≤ 1-year audit retention under legitimate interest; final legal wording is OQ-6.
- `PendingEmailChange` is in the user partition and purged with it (registry `location: 'user-partition'`, `exported: false`).
- `LegalNoticeMarker` (`USER#<sub>/LEGALNOTICE#<type>#<seq>`) is in the user partition and purged with it; it is not exported (system metadata).
- `MetricAggregate` (no personal data). (1.14) `DATA_REGISTRY.MetricAggregate` stays `{ location: 'global', exported: false, purge: 'none (no personal data)' }`; the three key families (`METRICS#<m>`, `METRICS#ALL`, `METRICS#META`) hold counts, closed dimensions and one instant only (invariant, 011 data model §8).
- (1.14) `UserCounters` metric markers (`mVerifiedAt`, `mFirstPetAt`, `mFirstTripAt`, `mRetained30At`, `mImportMonth`): in the user partition, purged with it, not exported (operational metadata, listed in the record of processing, 011 T052). The aggregator never recreates a purged `COUNTERS` item (conditions, §5.1).
- (1.14) `SummaryJob` (reserved, never written) and `MonthlyActive` (reserved, never written) keep their registry entries (user partition, purged with it) so a later writer is covered.
- (1.12) Rules items (`RulesCatalog`, `RulesVersion`, `RulesVerification`, `ReferenceCaseRun`): global, not exported, not purged. They keep staff subs and display-name snapshots (`publishedByName`, `updatedByName`, `byName`) permanently for regulatory traceability (open point 12). `rules_stale` notifications are ordinary user-partition `Notification` items (exported with the notifications, purged with the account, TTL 13 months).
- PITR backups age out within 35 days (FR-024, NFR-020).

**Pet deletion** (FR-055, 1.5: implemented by slice 003 as the Step Functions workflow `truffe-pet-health-<env>-pet-purge` with `pet-purge-worker`, spec 003 CL-12, plan D9):
1. `POST /v1/pets/{petId}/deletion` (typed name confirmed): one transaction sets `META.status = deleting` (`GSI1SK = PET#deleting#<petId>`, `GSI2PK = PETPURGE`, `GSI2SK = <deletionRequestedAt>#<petId>`) and decrements `COUNTERS.activePets` if the pet was active. The pet is hidden at once (404 on every pet route, skipped by the export). Then `StartExecution` (name = petId).
2. Units in order, each looping on a continuation token (≤ 200 iterations, execution timeout 1 h): `notifications` (`Query USER#<sub> begins_with NE#<petId>#` + BatchWrite deletes; (1.6, 004 review F-14) also the pet's reminder `Notification` items, which hold the pet name and reminder title: `Query USER#<sub> begins_with NOTIF#` with `FilterExpression #petId = :petId`, deleted in transactions of ≤ 25 deletes + `COUNTERS ADD unreadNotifications -<unread hits>`), `documents` ((1.9) slice 006, `registerDocumentPurgeUnit()` through `registerPetPurgeUnit`: for each `PDOC#` of the pet, re-read `DOC#` (SC); a document attached only to this pet is marked `deleting` (version condition), its S3 objects deleted, then [Delete `DOC#`, `COUNTERS ADD storageBytesUsed -size, documents -1`]; its links and `PDOC#` are left to `partition`; a shared document loses the pet (`SET petIds`, `ADD linkCount -n`, `version` +1, Delete `PDOC#`); a document already `deleting` is finished from its `deleteStep`; documents still `pending_upload`/`processing` have no `PDOC#` and are rejected `pet_unavailable` by the processor), `trips` ((1.13) slice 010, `registerTripsPurgeUnit()` through `registerPetPurgeUnit`: for each `TRIPREF#` of the pet (re-queried from the start each iteration), `GetItem TRIP#` (SC); trip gone → delete the link; other pets left → [Update `TRIP#` without the pet (`REMOVE` its `latest.petOverall` entry and `defaultReminder` when anchored on it), Delete `TRIPREF#`]; last pet → [Delete `TRIP#`, Delete `TRIPREF#`, `COUNTERS ADD tripCount -1`, Delete every `RES#`] in one transaction; no 004 cancel: the pet's series are in its own partition, deleted by `partition`), `s3` (every version under `photos/<sub>/<petId>/` and `uploads/<sub>/photos/<petId>/`), `partition` (`Query PET#<petId>` SC, BatchWrite deletes of every item including `PHOTOUP#`, then `TransactWriteItems` [Delete `META` `#status = :deleting`, Update `COUNTERS ADD petsTotal -1`], so a retry never decrements twice), `complete` (audit `pets.pet.deleted`).
3. Failures: `Catch` → message to SQS `pets-failed` (ids only) → `Fail`. The daily `account-jobs` reconciler restarts pets still in `PETPURGE` after 1 hour without a running execution (`<petId>-r<n>`).
4. The account purge needs no change: its pet unit finds `deleting` pets through GSI1 like any other.

**Export** (FR-020) walks the same enumeration with `exported: true` entities only.

## 12. Limits and hot partitions

**Item size (400 KB)**:
| Item | Expected | Guard |
|---|---|---|
| (1.12) RulesCatalog | expected < 10 KB (≈ 1 KB + 300-500 B per published version + ≈ 250 B per verified rule per version); design bound 50 KB | above 64 KB the writer removes, in the same update, the overlay of the oldest versions superseded for more than 24 months (history stays in `VERIFY#`); above 200 KB the write is refused (503, `RulesCatalogTooLarge`; split `CATALOG#VERIFY#<sortKey>` as the runbook path) |
| (1.12) RulesVerification | ≈ 0.4 KB (≤ ≈ 1.5 KB with a 200-character source and a 500-character note) | source 3-200, note ≤ 500 (Zod) |
| RulesVersion | 50-150 KB JSON (FR/EN texts, national notes for ~30 countries) | stored gzipped in `contentGz` (≈ 10-25 KB). Publication refuses compressed content above 300 KB; beyond that, split into `VER#<v>#PART#<nn>` items (not expected before v1.1 pack extensions) |
| ReferenceCaseRun | 40-300 cases × ≈ 300 bytes; (1.12) stored gzipped in `resultsGz`, ≈ 4 KB for 64 cases | (1.12) guard ≤ 20 KB gzipped; above that, store the details in `RUN#<v>#<ts>#<nn>` chunks |
| ImportPageResult | 5-20 KB; (1.10) typical 3-8 KB, ≈ 50 KB worst with 3-byte scripts | field count and string length capped by the extraction schema (NFR-016); (1.10) marshalled size checked before the put, > 64 KB → page `ai_invalid_output` |
| CheckResult | (1.13) ≈ 3 KB for 1 pet, ≈ 30-40 KB for 10 pets × 8 items | marshalled size checked before the put; > 100 KB → `params` of `pass` items dropped and `CheckResultTrimmed` logged (never expected) |
| (1.13) TravelPlan, PetTripLink | ≈ 1-3 KB (name ≤ 80 four-byte characters, 10 pet ids, `latest` with 10 `petOverall`), LSI1 copy on every write; link ≈ 0.2 KB | Zod limits; ≤ 100 trips per account (`COUNTERS.tripCount`) |
| Import META | ≤ 10 files inline; (1.10) no files inline (they are `FILE#` items): ≈ 1.2-2 KB typical, ≈ 10-12 KB worst with 11 groups of 120-character four-byte names; every write also rewrites its GSI1 copy | `groups` ≤ 11, label derived at read, `identity.name` ≤ 120 |
| (1.10) ImportFile, ReminderProposal | ≈ 0.5-1.5 KB | label and title ≤ 120 |
| (1.10) ExtractionProposal | 1-3 KB typical, **6 KB cap** | mapped `body` not stored, ≤ 5 sources per field, ≤ 200 proposals per import (review read ≤ 1.2 MB, paginated) |
| (1.10) AiQuotaUsage, AiSpend | ≤ 0.4 KB; (1.11) + 2 marker instants ≈ 70 bytes | ≤ 5 model attribute pairs |
| (1.11) AiConfig | ≤ 1 KB with 3 models, ≤ ≈ 4 KB with 20 | `modelSettings` ≤ 20 keys (allowed models) |
| (1.11) AiConfigHistory | ≈ 2.5 KB typical, ≤ ≈ 9 KB (two 4 KB documents + reason) | reason ≤ 500; TTL 1 year |
| (1.11) Feedback | ≈ 0.6-1.5 KB typical, ≤ ≈ 9 KB (2,000 four-byte code points of text + ≈ 600 B); GSI2 KEYS_ONLY copy ≈ 0.25 KB | text ≤ 2,000 code points (Zod and handler) |
| (1.11) Import META pins | + ≤ 120 bytes (`limits`, `modelSettings`) | fixed shape |
| Pet, Document | ≤ 4 KB (Pet `META` ≤ ≈ 8 KB with 2,000 4-byte characters of notes); (1.9) `Document` ≈ 1-2 KB typical, ≤ ≈ 10 KB worst (notes 2,000 four-byte characters, title, 20 `pageSizes`), every write also writes the LSI1 copy | notes ≤ 2,000 chars, title ≤ 120, pages ≤ 20 (Zod, processor) |
| VetContact (1.9) | ≈ 1-3 KB typical, ≤ ≈ 12 KB worst (notes 2,000 and address 300 four-byte characters), plus the LSI1 copy | CL-14 maxima of spec 006 (Zod) |
| PetDocumentLink, RecordDocumentLink (1.9) | < 1 KB (title ≤ 120); `PDOC#` also has an LSI1 copy | fine |
| HealthRecord (1.8) | ≤ 2 KB typical, ≤ 4 KB with 1,000 Latin characters of notes; worst ≈ 24 KB (notes 2,000 and dosage 500 four-byte characters, `searchText` ≤ 3,000 code points); each write also writes the LSI1 and LSI2 copies | text maxima of spec 005 CL-02 (Zod); `searchText` unique tokens, ≤ 3,000 code points |
| WeightEntry, PetPhotoUpload (003) | ≤ 1 KB | note ≤ 500 chars |
| ReminderSeries, ReminderOccurrence (004) | ≈ 1 KB, ≤ ≈ 9 KB with 2,000-character notes (copied to GSI1, projection ALL) | notes ≤ 2,000 chars (Zod) |
| NotificationEntry, Notification, CalendarFilter (004) | ≤ 1 KB | title ≤ 120, ≤ 20 pet ids |
| SentMarker (004) | ≈ 80 bytes per grouped entry, ≤ 8 KB for 100 entries | entries per user and slot are bounded by active series |

**Hot partitions**:
- **Rules catalogue** (`RULES#eu-internal`): every rabies status and travel check needs the effective version. (1.12) The `CATALOG` item is cached ≤ 10 s per container (lazy refresh on access, no timer; 009 CL-14, so a publication applies to every evaluation within ≤ 10 s), and published content is immutable, so each container keeps decoded versions in memory for its lifetime, keyed by `contentSha256`. Uncached reads happen at cold starts and at most once per 10 s per warm container: at 10x scale (≈ 30 warm containers over `api-records`, `api-reminders`, `api-rules`) < 5 reads/s, ≤ 25 RCU/s with a 50 KB catalogue, against the 3,000 RCU/s partition limit. Public "Rules and sources" requests use the same cache plus `max-age=300`. Writes are staff actions (a few per month).
- **Config** (`CONFIG#ai`, `CONFIG#app`): cached 60 s, same reasoning. (1.11) Exception: `CONFIG#ai/CURRENT` is read **strongly consistent and uncached** by `api-imports` (allowance, create, submit, retry) and `api-admin` (008 SC-008-002): ≤ 4 reads per import flow, ≈ 15,000-20,000 RCU a month at month 12 on one ≤ 4 KB item, far below 3,000 RCU/s per partition; only `import-worker` caches it (60 s). Writes are staff saves (a few a month).
- (1.11) **Feedback inbox** (`FEEDBACK#open`, `FEEDBACK#resolved` GSI2 buckets): ≈ 100 writes a month, read by staff only; the category filter runs on the keys, so a filtered page costs ≤ 9 GSI2 RCU + ≤ 25 base RCU (dev burst capacity).
- **Sweep slots**: section 7.
- **AiSpend** (`AISPEND#<month>`): one `ADD` per extracted page, peak about 100 pages/min (50 concurrent imports): about 2 WCU/s. (1.10) 007 writes **once per worker run** (≤ 4 runs per import with continuations): at month 12 (≈ 2,000 imports a month) ≈ 2,000-8,000 writes a month, peaks < 1 WCU/s, against 1,000 WCU/s per partition; the guard read is EC and cached 60 s.
- (1.10) **Import partitions** (`IMPORT#<id>`): one writer at a time (claim and lease); a 30-page import writes ≈ 410 base WCU typical (≈ 2,000 worst) over 1-3 minutes, far below the per-partition limit. In dev it is absorbed by burst capacity (8 × 300 s) and SDK retries; the worker writes sequential batches and limits `META` writes (GSI1 5 WCU) to one per page batch.
- **MetricAggregate** (`METRICS#<month>`): the stream aggregator sums each batch in memory and writes one `ADD` per metric per batch, so writes stay low (≤ a few per second). (1.14) `METRICS#ALL` (stocks) and the current month partition take at most ≈ 30-50 `ADD`s per 60 s batch (parallelization 1), far below one partition's 1,000 WCU/s; no sharding.
- **Idempotency** (`IDEMP#<fn>`): one partition per function (Powertools static PK). Idempotent POSTs are user actions (≤ about 5/s at 10x), against 1,000 WCU/s.
- **Rate limits**: an abusive IP hammers one item, which is throttled by API Gateway route throttles first. One partition per subject keeps it isolated.
- **GSI2 job buckets** (`INACTIVE#<month>`, `PURGEDUE#<date>`, `PURGEPENDING`, `PETPURGE` (003, pets being deleted, minutes each), `EXPORTPENDING`, `TRIPMONTH#<month>`, `FEEDBACK#open`; (1.10) `IMPEXP#<date>` is never written (dropped, AP-30); (1.8) `APPT#<date>` is never written, FR-077 uses GSI1 `AGD#P#`): written at user-action rates, read by daily jobs. The biggest is `TRIPMONTH#2027-07` (summer) with a few thousand keys at 10x, read once per publication ((1.13) 37 buckets per fan-out, pages of 100 keys).
- **GSI1** partitions are per user and small. (1.8) The dose chain adds ≤ 3 GSI1 writes per dose step in the owner's partition (≤ 12 steps per course and day).

## 13. Capacity plan

### dev (provisioned, inside the always-free 25 RCU + 25 WCU per account)

| Resource | RCU | WCU |
|---|---|---|
| main (base, shared by LSI1 and LSI2) | 11 | 8 |
| main GSI1 | 6 | 5 |
| main GSI2 | 3 | 3 |
| audit (base) | 2 | 3 |
| audit GSI1 | 1 | 3 |
| audit GSI2 | 2 | 3 |
| **Total** | **25** | **25** |

Audit GSIs get the same WCU as the audit base table because every audit entry writes both GSIs.

**Decision (ADR-0002 orchestrator note, 000 plan D9): fixed provisioned capacity in dev, without auto scaling: 0 scalable targets, 0 auto-scaling alarms.** The free tier covers 25 units whatever the utilisation, so auto scaling saves nothing below the caps. It would also cost money: Application Auto Scaling target tracking creates CloudWatch alarms for each scalable target (DynamoDB uses 4 alarms per target), well beyond the 10 free alarms. This refines the standards' "capped auto scaling" default and is not a stack deviation. Bursts (purge, seeding, import confirmation) use DynamoDB burst capacity (up to 300 s of unused capacity) and SDK retries with backoff. Dev and prod share one account (ADR-0016): prod stays on-demand, so these 25 units are the whole provisioned budget of the account.

### prod (on-demand)

- On-demand (ADR-0002): spiky traffic (09:00 sweep, import confirmations, purge batches), unknown volume at launch, a few dollars at month-12 volume.
- **Maximum throughput guard**: set on-demand `maxReadRequestUnits = 2000` / `maxWriteRequestUnits = 1000` on the main table and each of its GSIs, and `500` / `500` on the audit table and each of its GSIs (see §15 and `infra/config/prod.ts`). These are runaway-cost guards, roughly 10x the expected peak, not performance limits.
- PITR on with `recoveryPeriodInDays = 35`, deletion protection on, `RemovalPolicy.RETAIN` on both tables.
- Revisit after 3 months of steady prod traffic (switch to provisioned with auto scaling if it saves more than $5/month, ADR-0002).
- Contributor Insights: off by default. Turn it on temporarily on the main table if throttling appears.

## 14. Streams

Main table stream `NEW_AND_OLD_IMAGES`, **2 consumers maximum** (ADR-0003). Both use Lambda event filtering, `bisectBatchOnFunctionError`, a DLQ (SQS on-failure destination), `maxRetryAttempts 5`, and `reportBatchItemFailures`.

| Consumer | Slice | Filter (OR of patterns) | Purpose |
|---|---|---|---|
| `trip-reevaluator` | 010 | (1) `eventName` INSERT/MODIFY, `NewImage.entityType` in [`PetIdentification`, `Passport`, `Pet`]; (2) INSERT/MODIFY, `NewImage.entityType = HealthRecord`, `NewImage.category` in [`vaccination`, `antiparasitic`]; (3) REMOVE, `OldImage.entityType` in [`PetIdentification`, `Passport`, `HealthRecord`], with no `userIdentity` (user deletes only); (4) (1.13) MODIFY, `NewImage.entityType = RulesCatalog` (FR-204 publication signal) | AP-82 re-evaluation and AP-83 fan-out ((1.12) no rabies snapshot exists to refresh). (1.13) Built in 010 behind `travel.reevaluator.enabled`; this mapping is the first consumer |
| `metrics-aggregator` | 011 | (1.14) (1) INSERT, `NewImage.entityType` in [`Pet`, `DataExport`, `DeletionEvidence`, `HealthRecord`]; (2) INSERT/MODIFY, `NewImage.entityType` in [`UserProfile`, `UserActivity`, `Import`, `ExtractionProposal`, `TravelPlan`, `ReminderOccurrence`, `SentMarker`]; (3) MODIFY, `NewImage.entityType = NotificationEntry` and `NewImage.status = sent`; (4) REMOVE, `OldImage.entityType` in [`UserProfile`, `Pet`, `ReminderOccurrence`], with no `userIdentity` (TTL removals excluded) | FR-206 counters and goal markers (no PII written). Built in 011 behind `metrics.aggregator.enabled`; batch 100, window 60 s, parallelization 1, on-failure SQS `metrics-aggregation-failed` (no consumer) |

Exact filter JSON for the 000 skeleton (the consumers are added by their slices):
```json
{ "Filters": [
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"PetIdentification\",\"Passport\",\"Pet\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"HealthRecord\"]},\"category\":{\"S\":[\"vaccination\",\"antiparasitic\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"REMOVE\"],\"userIdentity\":{\"principalId\":[{\"exists\":false}]},\"dynamodb\":{\"OldImage\":{\"entityType\":{\"S\":[\"PetIdentification\",\"Passport\",\"HealthRecord\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"RulesCatalog\"]}}}}" }
] }
```
(1.13) The fourth pattern is added by 010. `userIdentity` `exists: false` is checked: Lambda event filtering supports `{ "exists": false }` on leaf fields (EventBridge syntax), `principalId` is a leaf, and CDK 2.279 renders it with `FilterRule.notExists()`; the handler also skips `userIdentity.type = Service` records in code. **Code allow-lists** (010): `Pet` MODIFY only when `species`, `birthDate`, `birthDateApproximate`, `status` or `frenchCategory` differ between the images; `HealthRecord` only for `type = echinococcus` antiparasitics and vaccinations, and on MODIFY only when a fact field differs (`date`, `time`, `zone`, `type`, `valences`, `isRabies`, `validFrom`, `validUntil`, `rabiesClassification`, `administeredBy`), so 006 `docLinkCount` and 005 text edits cost nothing; `RulesCatalog` only when `published` grew. A trip whose pet is missing or `deleting` is not stored (the `trips` purge unit updates it). The re-evaluator's own writes (`TRIP#`, `RES#`, `NOTIF#`, `NE#`) match no pattern, so there is no loop.

(1.14) Exact filter JSON of `metrics-aggregator` (011, second and last consumer: ADR-0003's maximum of 2 is reached; a third consumer needs an ADR, e.g. one dispatcher fanning out). Pattern lengths 124, 186, 115 and 162 characters (limit 4,096 each); 4 of the 5 filters allowed per event source mapping:
```json
{ "Filters": [
  { "Pattern": "{\"eventName\":[\"INSERT\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"Pet\",\"DataExport\",\"DeletionEvidence\",\"HealthRecord\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"INSERT\",\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"UserActivity\",\"Import\",\"ExtractionProposal\",\"TravelPlan\",\"ReminderOccurrence\",\"SentMarker\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"MODIFY\"],\"dynamodb\":{\"NewImage\":{\"entityType\":{\"S\":[\"NotificationEntry\"]},\"status\":{\"S\":[\"sent\"]}}}}" },
  { "Pattern": "{\"eventName\":[\"REMOVE\"],\"userIdentity\":{\"principalId\":[{\"exists\":false}]},\"dynamodb\":{\"OldImage\":{\"entityType\":{\"S\":[\"UserProfile\",\"Pet\",\"ReminderOccurrence\"]}}}}" }
] }
```
Splitting by event name keeps the frequent `Pet` MODIFY (weights, photos), `HealthRecord` MODIFY and pending `NotificationEntry` re-plans out of the function. **Code allow-lists** (011 data model §3, §4): `NotificationEntry` only `pending` → `sent` and `kind = reminder` (per channel `outcomes.<ch> = sent`); `SentMarker` only `state` → `sent` (`emailsSent`, one per email); `Import` only `submittedAt` appearing, first `readyAt`, `→ failed`, `→ confirmed`; `ExtractionProposal` only `confirmState → done` with `decision = accepted` and no `skippedReason`; `TravelPlan` MODIFY only when `version` grew and a user field differs (not a pure `petIds` shrink by the purge unit, not the re-evaluator's `latest`); `UserActivity` only when `lastSignInAt` changed (MAU on a month change; retention marker); `UserProfile` MODIFY only when `emailSuppressedAt` changed; `ReminderOccurrence` per the G4 rules (closed INSERTs count, due-month moves). The handler skips `userIdentity.type = Service` in code. The aggregator's own writes (`METRICS#`, `COUNTERS`) match no pattern: no loop.

(1.12) Every `RulesCatalog` write (draft create and discard, verification, publication) is a MODIFY record, and filters cannot compare images: `trip-reevaluator` (010) acts only when `published` grew (old versus new list length). With that pattern it has 4 filters (default Lambda quota: 5 per event source mapping). 009 adds no consumer and no pattern.

(1.5) Since 003, `Pet` `META` is modified by every weight add/delete (`weightCount`) and photo write, so `Pet` MODIFY records are frequent. Event filters cannot compare old and new images: `trip-reevaluator` (010) ignores a `Pet` MODIFY that changes only `weightCount`, `photo*` or `updatedAt` (code check), and `metrics-aggregator` (011) counts pets from INSERT records only.

## 15. Infrastructure definition for slice 000 (aws-infrastructure-engineer)

Use the classic CDK `aws-dynamodb.Table` construct in both envs (000 plan D9, ADR-0002 orchestrator note). It supports LSIs, GSIs with per-index capacity, on-demand `maxReadRequestUnits`/`maxWriteRequestUnits`, `pointInTimeRecoverySpecification` with a recovery period, and deletion protection. `TableV2` is not used: in provisioned mode it only accepts auto scaled write capacity, which would add scalable targets and alarms.

**Table `truffe-pet-health-<env>-main`**
- `partitionKey: { name: 'PK', type: STRING }`, `sortKey: { name: 'SK', type: STRING }`
- `localSecondaryIndexes`: `LSI1` (sortKey `LSI1SK` STRING, projection ALL), `LSI2` (sortKey `LSI2SK` STRING, projection ALL). **Must exist at creation; cannot be added later.**
- `globalSecondaryIndexes`:
  - `GSI1`: pk `GSI1PK` STRING, sk `GSI1SK` STRING, projection ALL
  - `GSI2`: pk `GSI2PK` STRING, sk `GSI2SK` STRING, projection KEYS_ONLY
- `timeToLiveAttribute: 'expiresAt'`
- `stream: StreamViewType.NEW_AND_OLD_IMAGES` (classic `Table` prop; `dynamoStream` is the `TableV2` name)
- encryption: AWS owned (default)
- dev: `billingMode: PROVISIONED` with fixed `readCapacity`/`writeCapacity`: base R 11 / W 8, GSI1 R 6 / W 5, GSI2 R 3 / W 3 (LSIs use the base capacity). No `autoScaleReadCapacity`/`autoScaleWriteCapacity`: 0 scalable targets, 0 auto-scaling alarms.
- dev: `pointInTimeRecoverySpecification` off, `deletionProtection: false`, `removalPolicy: DESTROY`
- prod: `billingMode: PAY_PER_REQUEST` with `maxReadRequestUnits: 2000`, `maxWriteRequestUnits: 1000` on the table and the same maxima on each GSI; `pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true, recoveryPeriodInDays: 35 }`, `deletionProtection: true`, `removalPolicy: RETAIN`
- Outputs / SSM (both tables, see `specs/000-platform-foundation/data-model.md` §1.4): outputs `MainTableName`, `MainTableArn`, `MainTableStreamArn`, `AuditTableName`; SSM String parameters `/truffe-pet-health/<env>/data/main-table-name`, `main-table-arn`, `main-table-stream-arn`, `audit-table-name`

**Table `truffe-pet-health-<env>-audit`**
- `PK` STRING, `SK` STRING
- `GSI1`: `GSI1PK`/`GSI1SK` STRING, projection ALL; `GSI2`: `GSI2PK`/`GSI2SK` STRING, projection ALL
- `timeToLiveAttribute: 'expiresAt'`, no stream
- dev: provisioned, fixed, no auto scaling: base R 2 / W 3, GSI1 R 1 / W 3, GSI2 R 2 / W 3
- prod: `PAY_PER_REQUEST` with `maxReadRequestUnits: 500`, `maxWriteRequestUnits: 500` on the table and each GSI, PITR 35 days, deletion protection, RETAIN

**Other**
- SSM SecureString `/truffe-pet-health/<env>/api/cursor-hmac-key` (32 random bytes, created once by `iam/apply-iam.sh` or a runbook step, because CloudFormation cannot create SecureStrings) and `/truffe-pet-health/<env>/api/email-hmac-key` (for the `EMAIL#` lookup and `DELETION#` pseudonymised ids).
- IAM (for aws-iam-security-engineer): API and worker roles get `dynamodb:GetItem, BatchGetItem, Query, PutItem, UpdateItem, DeleteItem, BatchWriteItem, TransactWriteItems, TransactGetItems, ConditionCheckItem` on the main table and `table/.../index/*`. **No `Scan`** in any app role, and an explicit Deny of `dynamodb:Scan` in the boundary for `table/truffe-pet-health-*`. Audit: `PutItem` + `Query` only, Deny `UpdateItem/DeleteItem/BatchWriteItem`. Stream consumers: `dynamodb:DescribeStream, GetRecords, GetShardIterator, ListStreams` on the stream ARN (CDK grants).
- Seeds: **slice 000 writes no item** (000 plan D14). Each seed belongs to the slice that defines its schema: `CONFIG#app/CURRENT` to 003/006/008 (each adds its own fields), `CONFIG#ai/CURRENT` to 008 ((1.11) no seed after all: an absent item reads as the deploy defaults with `version 0`, and the first admin PUT creates it), `SYS#JOBS/notification-sweep` to 004 (the sweep initialises its watermark itself when the item is absent), no legal document item (002 ships the legal manifest as repository content, ADR-0018), and (1.12) no rules seed: 009 bundles the initial content `2026.1` and the reference cases in the code, and the first draft (with the `CATALOG` item) is created by `POST /v1/admin/rules/drafts`. Seeds run from a slice seed script, never from CloudFormation.

## 16. Migration, backfill and forward compatibility

- **Greenfield**: nothing to migrate at 000. Every later key change follows this procedure: write both formats, backfill with a one-off Step Functions job that iterates the relevant partitions through GSI1 per user (never a Scan on a request path; a maintenance backfill may use a parallel Scan only with an ADR note), switch readers, then stop writing the old format.
- **New GSIs** can be added later (online backfill; in dev they need capacity from the 25-unit budget, so drop or shrink something first). **New LSIs cannot**: LSI1 and LSI2 are created now and are generic on purpose.
- **v1.1 F-037 sharing**: `ShareGrant` in the pet partition + `GSI1 GRANT#` for the viewer's "Shared with me", `ShareInvite` lookup, viewer reminder opt-in = entries in the viewer's own user partition (same index), max 10 viewers checked with `COUNTERS`-style `activeGrants` on `Pet` META. No re-keying.
- **v1.1 F-023 ICS**: `CalendarFeed` + `CalendarFeedLookup` (hash only; the raw token is shown once). Revocation deletes the lookup at once (FR-112).
- **v1.1 F-022 / v2 F-045 push**: `PushDevice` items + `webpush`/`native` channel entries in the same slot index.
- **Later F-038 co-owner**: `ShareGrant.role = co-owner`. **F-039 emergency sheet**: `SHEET#<tokenHash>` lookup, same pattern as ICS. **F-040 stock**: attributes on the medication `HealthRecord` + an occurrence-done hook.
- **Rules pack extension (016)**: new `RULES#<packId>` partitions, same keys (one `CATALOG` per pack).
- **Seq width**: occurrence `seq` has 6 digits (999,999 occurrences per series; a dose series at 6 doses a day lasts 450 years).

## 17. Open points for the next slices

| # | Point | Slice |
|---|---|---|
| 1 | ~~Audit entries keep the `sub` of deleted users for 1 year: confirm the legitimate-interest wording in the record of processing~~ **Closed (002, v1.4)**: stated in the Privacy Policy (spec CL-12); final legal wording tracked as OQ-6 | 002 |
| 2 | ~~Whether the email-sender caches the email on `PROFILE` (then sync on FR-018 email change) or calls `AdminGetUser` per message~~ **Closed (004, v1.6, plan D14)**: `AdminGetUser` once per user group at send time (≤ 1,000 calls at the month-12 peak, within Cognito's `UserRead` quota); no email copy in the table | 004 |
| 3 | ~~`Pet.rabiesSnapshot` denormalisation for the dashboard (recommended) or per-pet LSI2 queries on read~~ **Closed (009, v1.12, plan D2)**: no snapshot; the status is computed on read (per-pet LSI2 query + `IDENT` read, ≤ 20 pets on the dashboard, AP-61, AP-62) | 009 |
| 4 | ~~Travel plan horizon cap (`TRIP_HORIZON_MONTHS = 24`), enforced by validation~~ **Closed (010, v1.13)**: entry ≤ today + `TRIP_HORIZON_MONTHS` (24) and stay ≤ 365 days, enforced by validation (CL-02, 400 `out_of_range`); the fan-out reads `TRIP_HORIZON_MONTHS` + 12 months of `TRIPMONTH#` buckets (AP-35) | 010 |
| 5 | ~~Dev capacity: fixed provisioned or capped auto scaling~~ **Closed (000, v1.1)**: fixed provisioned, no auto scaling, 0 auto-scaling alarms (ADR-0002 orchestrator note, 000 plan D9) | 000 |
| 6 | ~~Legal baseline (001 → 002): accounts created by 001 record Terms and Privacy **sequence 1** (D11); 002 must publish its first versions as seq 1~~ **Closed (002, v1.4, ADR-0018)**: `terms` seq 1 and `privacy` seq 1 are the first entries of the repository manifest (FR and EN share the seq); the final wording is a later seq (011) | 002 |
| 7 | ~~(1.9) A document stuck in `deleting` (S3 failure, user never retries) has no reconciler (006 D9); a daily `account-jobs` pass would need a sparse GSI2 bucket (`DOCDELETE`) on `Document` while `deleting` (006 review F-17). (1.10) Not affected by 007 (no 007 write touches `Document` deletion)~~ **Closed (011, v1.14, CL-29)**: sparse GSI2 `DOCDELETE` set by every transition to `deleting` (user delete, pet purge unit), daily `account-jobs` pass AP-93 (≤ 100 per run, resumes the 006 delete) | 011 |
| 8 | ~~(1.9) `document_rejected` notifications keep the document title for 13 months after the document is gone (7-day TTL or delete): privacy wording, or a shorter TTL for this notification type (006 review F-18). (1.10) Not affected by 007 (the 007 notifications `import_*` carry no title, file name or value)~~ **Closed (011, v1.14, CL-30)**: `document_rejected` notifications created from 011 on expire after 30 days (both `doc-processor` writers); older items keep 13 months | 011 |
| 9 | (1.10) A queued or processing import that goes stale (derived `processing_timeout`) and is never retried or discarded keeps its `importsCounted` reservation until the month ends (no job may persist the derived state: owner cost rules). Accepted; 008 can show it or offer support reset (AP-45b). **Closed (008, v1.11)**: the allowance (AP-57) counts the reservation in `used`, and the 002 support reset now hits the owner's time-zone month (AP-02, CL-28); no job added | 008 |
| 10 | (1.10) `ImportPageResult` and `ExtractionProposal` of a confirmed import expire created + 30 d (not confirmed + 30 d): the confirmed import's history view must fall back to `META` and the created records once they are gone; architecture §10 to note it (as-built) | 007 T046 |
| 11 | (1.10) `AiSpend` per-model attributes are flat (`usd:<modelId>`, `pages:<modelId>`): 008 reads them by prefix; a model rename in the allow-list starts a new pair. **Closed (008, v1.11)**: no 008 reader needs them (the gauge and the pause use `spentMicroUsd`); a per-model view is left to 011 metrics if wanted | 008 |
| 12 | (1.12) Rules items keep staff subs and display-name snapshots permanently (`publishedByName`, `updatedByName`, `byName`), after the staff account is deleted too; they are never shown to owners or the public (009 OQ-13). The record of processing must state this regulatory-traceability retention (legitimate interest). (1.14) **Moved** to the record of processing (011 T052, owner sign-off OA-11); no data-model change | owner (011 T052) |
| 13 | (1.14) G4 counts dose occurrences with the other reminders (the occurrence carries no series kind). Excluding doses needs a `kind` copy on `ReminderOccurrence` (005 writer change) and a G4 redefinition: owner decision after launch data | v1.1 |
