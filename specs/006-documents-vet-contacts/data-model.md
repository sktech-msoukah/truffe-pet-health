# Data model deltas: 006-documents-vet-contacts

> Version 1.1 · 2026-12-26 · Author: se-architect (1.0); reviewed and amended by dynamodb-data-modeler in T002 (findings in §10, amendments marked **(T002)**; global data model **v1.9** written from §9).
> Base: global data model v1.8 (`docs/architecture/data-model.md`), `packages/shared/src/model/keys.ts`, 005 data model v1.1 (`specs/005-health-records-dashboard/data-model.md`), 003 data model (photo pipeline, pet purge).
> Scope: F-025 (FR-114 to FR-121), F-035 (FR-174 to FR-176), CL-01 to CL-26 of [spec.md](./spec.md). **No new table, no new index, no new entity type, no capacity, stream or TTL setting change. No change to a global key format** (the v1.8 keys of `Document`, `VetContact`, `PetDocumentLink` and `RecordDocumentLink` are kept; only the LSI1 sort date of a document without a date is specified).

## 1. Summary of changes

| # | Change | Where |
|---|---|---|
| 1 | First writer of **`Document`** (`USER#<sub>/DOC#<docId>`, LSI1 `DOC#<sortDate>#<docId>`): statuses `pending_upload`, `processing`, `available`, `rejected`, `deleting`; TTL while not available (1 day pending/processing, 7 days rejected); `docType` values in snake_case; storage attributes (`s3Key`, `pages`, `pageSizes`, `thumbKey`), `linkCount`; `sortDate = docDate` or the local upload date | §2.1 |
| 2 | First writer of **`PetDocumentLink`** (`PET#<petId>/PDOC#<docId>`), written when the document becomes available or on a pet change | §2.2 |
| 3 | First writer of **`RecordDocumentLink`** (both items in the pet partition), with `HealthRecord.docLinkCount` and `Document.linkCount` counters (≤ 20) | §2.3 |
| 4 | First writer of **`VetContact`** (`USER#<sub>/CONTACT#<contactId>`, LSI1 `CONTACT#<normName>#<contactId>`); `primaryForPetIds` of the v1.8 example **removed** (derived from the pets) | §2.4 |
| 5 | `Pet.primaryVetContactId` gets its writer (`api-contacts`), no `version` bump | §2.5 |
| 6 | `HealthRecord.vetContactId` (vaccination, antiparasitic, medication, visit) and `docLinkCount` | §2.6 |
| 7 | `UserCounters.storageBytesUsed` and `contactsCount` get their writers; `AppConfig.storageQuotaBytes` its reader | §2.7 |
| 8 | Notification type `document_rejected` (004 entity) | §2.8 |
| 9 | New rate-limit scopes | §2.9 |
| 10 | S3 key families `uploads/<sub>/docs/<docId>` and `vault/<sub>/<docId>/…` (architecture §8.3 amended; 007 staging moves to `uploads/<sub>/imports/…`) | §2.10 |
| 11 | Access patterns 006-A to 006-T; AP-25, AP-26, AP-32 refined | §3 |

`keys.ts` deltas (T003):
- `ID_SCOPES` gains `document` (`idFromKey(sub, 'document', <Idempotency-Key>#<index>)`) and `contact` (`idFromKey(sub, 'contact', <Idempotency-Key>)`);
- `documentS3Keys`: `staging(sub, docId)` = `uploads/<sub>/docs/<docId>`, `original(sub, docId)` = `vault/<sub>/<docId>/original`, `page(sub, docId, n)` = `vault/<sub>/<docId>/pages/<n>.webp` (n 1-based, no padding), `thumb(sub, docId)` = `vault/<sub>/<docId>/thumb.webp`, `all(sub, docId, pages)` (every key of a document, for deletes); `parseDocumentStagingKey(key) → { sub, docId } | undefined` (strict: GUID sub, `Id26` docId, nothing after);
- `lsi1.documentByDate(sortDate, docId)` unchanged; a helper `documentSortDate(docDate, createdLocalDate)`;
- **(T002)** new `lsi1.petDocumentByDate(sortDate, docId)` = `{ LSI1SK: 'PDOC#<sortDate>#<docId>' }` (same `dateSeg`/`seg` guards as `documentByDate`) for `PetDocumentLink` (§2.2); a `PREFIX` entry `petDocumentLsi: 'PDOC#'` if the prefixes table is used by the query builder;
- **(T002)** constants `DOCUMENT_MAX_PAGES = 20` (used by `documentS3Keys.all(sub, docId, pages ?? DOCUMENT_MAX_PAGES)` for documents that never became `available`, §2.1 deletes) and `PROCESSING_FAILED_AFTER_MS = 15 * 60_000`, `PROCESSING_TAKEOVER_AFTER_MS = 5 * 60_000` (in `documents/limits.ts`);
- `lsi1.contactByName` keeps `normaliseName`; the name used is `clinicName ?? vetName`;
- `DATA_REGISTRY.Document.files = { bucket: 'documents', keyAttribute: 's3Key', archivePath: (item) => files/Document/<docId>/<sanitised title>.<ext> }` (export only `available` documents: the export worker skips items without `s3Key`);
- no new `ENTITY_TYPES`, no new `DATA_REGISTRY` entry.

## 2. Entities and keys

### 2.1 Document (`USER#<sub>` / `DOC#<docId>`)

| Attribute | Type | Rule |
|---|---|---|
| `PK`, `SK` | S | `keys.document(sub, docId)` |
| `LSI1SK` | S | `lsi1.documentByDate(sortDate, docId)` = `DOC#<sortDate>#<docId>`; rewritten when `docDate` changes |
| `entityType` | S | `Document` |
| `ownerId` | S | `sub` (redundant with the partition, checked by conditions) |
| `docId` | S | `Id26`, deterministic (CL-01) |
| `title` | S | 1-120 |
| `docType` | S | `eu_passport` \| `vaccination_record` \| `prescription` \| `invoice` \| `lab_result` \| `insurance_certificate` \| `official_proof` \| `other` (v1.8 example `eu-passport` → snake_case) |
| `docDate` | S | optional `YYYY-MM-DD` |
| `sortDate` | S | `docDate`, else `createdLocalDate` (stored so the LSI1 key can be rebuilt) |
| `createdLocalDate` | S | **(T002)** `YYYY-MM-DD`, the owner's local date at creation (`PROFILE.timeZone`, default `Europe/Paris`), never changed. Needed because a `PATCH` that **clears** `docDate` must restore `sortDate = createdLocalDate`; without it the creation date is lost once `docDate` was set. 006-A reads `timeZone` (session-guard projection extended, or `GetItem PROFILE` EC projection `timeZone`) |
| `petIds` | L of S | 0-10 (empty: account-level) |
| `notes` | S | ≤ 2,000, optional |
| `status` | S | `pending_upload` \| `processing` \| `available` \| `rejected` \| `deleting` |
| `reason` | S | when `rejected`: `infected`, `scan_error`, `unsupported_format`, `empty_file`, `corrupted`, `password_protected`, `too_many_pages`, `image_too_large`, `quota_exceeded`, `pet_unavailable` (`processing_failed` is derived, never stored) |
| `declaredMime`, `declaredSize` | S, N | from the upload request (presigned POST pins them) |
| `mime` | S | stored type after validation (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`; HEIC becomes `image/jpeg`) |
| `sizeBytes` | N | stored original size (the quota unit) |
| `pages` | N | 1-20 (images: 1) |
| `pageSizes` | L of L of N | `[[w, h], …]` of the page renditions (CLS) |
| `s3Key` | S | `vault/<sub>/<docId>/original` once available (the export `files` attribute) |
| `thumbKey` | S | `vault/<sub>/<docId>/thumb.webp` |
| `stagingVersionId` | S | version of the staging object (from `ScanCompleted.versionId`), for the permanent delete |
| `linkCount` | N | record links (≤ 20) |
| `processingStartedAt` | S | takeover after 150 s (003 pattern, **T002 review fix**: above the 120 s function timeout, below the second async retry); it is also the **attempt fence**: the commit 006-G and the reject 006-H carry `processingStartedAt = :mine`, so an attempt that was taken over can never write; `processing_failed` is derived as `#status = processing AND processingStartedAt < now − 15 min` |
| `rejectedAt` | S | **(T002)** ISO instant of the rejection; the `at` of the `document_rejected` notification id (`notificationIdAt(rejectedAt, 'document#<docId>#rejected')`, 004 rule "`at` from persisted data"), so a processor retry that finds the document already `rejected` re-issues the same notification idempotently |
| `deleteStep` | S | while `deleting`: `links` \| `objects` \| `item` (resume point, D9). **(T002)** the `pets` step is merged into step 1 (the `PDOC#` deletes are in the transaction that sets `deleting`, so the pet list never shows a document being deleted as available) |
| `importId` | S | 007 only (document created from an import), never written by 006 |
| `expiresAt` | N | TTL: `pending_upload`/`processing` → created + 1 day; `rejected` → rejected + 7 days; **removed** when `available`; absent while `deleting` |
| `createdAt`, `updatedAt` | S | ISO instants |
| `version` | N | starts at 1, `+1` on every metadata change and status transition (FR-213 applies to the metadata edit) |

**Status transitions** (single writer per arrow):

| From → to | Writer | Condition |
|---|---|---|
| (none) → `pending_upload` | `api-documents` upload (006-A) | `attribute_not_exists(PK)` (a replay returns the stored item) |
| `pending_upload` → `processing` | `doc-processor` (006-F) | `#status = :pending OR (#status = :processing AND processingStartedAt < :stale)` |
| `processing` → `available` | `doc-processor` commit transaction (006-G) | `#status = :processing` + quota condition on `COUNTERS` + pet checks |
| `processing` → `rejected` | `doc-processor` (006-H) | `#status = :processing` |
| `available` → `deleting` | `api-documents` delete (006-N), pet purge unit (006-S, single-pet documents) | `#version = :v AND #status = :available` **(T002: status added)** |
| `deleting` → (deleted) | `api-documents` delete, pet purge, account purge | `#status = :deleting` |
| `pending_upload` \| `rejected` → (deleted) | `api-documents` delete (contract: "deleted at once") **(T002)** | `#version = :v AND #status IN (:pending, :rejected)`; one `DeleteItem` (no usage, no `PDOC#`, no link), then best-effort S3 deletes of the staging key and `documentS3Keys.all(sub, docId, DOCUMENT_MAX_PAGES)` (leftovers of a `quota_exceeded`/`pet_unavailable` clean-up) |
| `processing` → (deleted) | `api-documents` delete, **only when derived `processing_failed`** (older than 15 min) **(T002)** | `#version = :v AND #status = :processing AND processingStartedAt < :failedBefore`; same as the row above. A fresh `processing` document answers 409 `RESOURCE_READ_ONLY { reason: 'document_not_available' }` (contract wording to align, see §10 F-11) |

**(T002)** Every reader (006-B, 006-C, 006-D, 006-E, 006-J) applies `isExpired` to `Document` (`pending_upload`, `processing`, `rejected` carry `expiresAt`): an expired item is absent (global §8 rule).

**Item examples**:

```json
{ "PK": "USER#5f0c...5f60", "SK": "DOC#3H4J5K6M7N8P9Q0R1S2T3V4W5X", "entityType": "Document",
  "LSI1SK": "DOC#2026-03-14#3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "ownerId": "5f0c...5f60", "docId": "3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "title": "Attestation d'assurance", "docType": "insurance_certificate", "docDate": "2026-03-14", "sortDate": "2026-03-14",
  "createdLocalDate": "2026-12-26",
  "petIds": ["01JDX5K8Q2N3V4W5X6Y7Z8A9BC"], "status": "available",
  "declaredMime": "image/heic", "declaredSize": 2483120, "mime": "image/jpeg", "sizeBytes": 1893442,
  "pages": 1, "pageSizes": [[1536, 2048]],
  "s3Key": "vault/5f0c...5f60/3H4J5K6M7N8P9Q0R1S2T3V4W5X/original",
  "thumbKey": "vault/5f0c...5f60/3H4J5K6M7N8P9Q0R1S2T3V4W5X/thumb.webp",
  "stagingVersionId": "3sL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY", "linkCount": 1,
  "createdAt": "2026-12-26T09:00:00.000Z", "updatedAt": "2026-12-26T09:00:41.000Z", "version": 3 }
```
```json
{ "PK": "USER#5f0c...5f60", "SK": "DOC#9Z8Y7X6W5V4T3S2R1Q0P9N8M7K", "entityType": "Document",
  "LSI1SK": "DOC#2026-12-26#9Z8Y7X6W5V4T3S2R1Q0P9N8M7K",
  "ownerId": "5f0c...5f60", "docId": "9Z8Y7X6W5V4T3S2R1Q0P9N8M7K", "title": "permis", "docType": "official_proof",
  "sortDate": "2026-12-26", "createdLocalDate": "2026-12-26", "petIds": [], "status": "rejected", "reason": "unsupported_format",
  "rejectedAt": "2026-12-26T09:00:40.000Z",
  "declaredMime": "application/pdf", "declaredSize": 18211, "linkCount": 0,
  "expiresAt": 1798876800, "createdAt": "…", "updatedAt": "…", "version": 3 }
```

**Size**: ≈ 1-2 KB typical, ≤ ≈ 10 KB worst case (notes 2,000 × 4 bytes + title + 20 page sizes). Every write also writes the LSI1 copy (projection ALL) from base WCU.

### 2.2 PetDocumentLink (`PET#<petId>` / `PDOC#<docId>`)

`ownerId`, `docId`, denormalised `title`, `docType`, `docDate?`, `sortDate`, `mime`, `pages`, `thumbKey` (the pet list needs no `GetItem` per document). Rewritten with the document's metadata (same transaction as the `PATCH`, ≤ 10 pets). Written only for `available` documents; deleted when the pet is removed from `petIds`, on document delete (step 1, **(T002)**), and by the pet purge `partition` unit.

**(T002)** `LSI1SK = lsi1.petDocumentByDate(sortDate, docId)` = `PDOC#<sortDate>#<docId>`, written on every `PDOC#` put and rewritten in the same update when `sortDate` changes. No new index: LSI1 already exists on the table and the pet partition's LSI1 prefixes (`WEIGHT#`, `REC#`, `OCC#`) do not collide. It replaces the in-memory sort of 006-C (full read of every `PDOC#` on each page and on each pet profile view) by a bounded `Query` with the standard cursor, in the same order as the vault list (006-B). Cost: one extra LSI1 copy per `PDOC#` write (≈ 1 WCU, items < 1 KB).

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "PDOC#3H4J5K6M7N8P9Q0R1S2T3V4W5X", "entityType": "PetDocumentLink",
  "LSI1SK": "PDOC#2026-03-14#3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "ownerId": "5f0c...5f60", "docId": "3H4J5K6M7N8P9Q0R1S2T3V4W5X", "title": "Attestation d'assurance",
  "docType": "insurance_certificate", "docDate": "2026-03-14", "sortDate": "2026-03-14", "mime": "image/jpeg", "pages": 1,
  "thumbKey": "vault/5f0c...5f60/3H4J5K6M7N8P9Q0R1S2T3V4W5X/thumb.webp" }
```

~~The pet list (006-C) sorts in memory by `sortDate` desc (≤ a few hundred items per pet; no LSI on `PDOC#`).~~ **(T002)** The pet list (006-C) queries LSI1 (above).

### 2.3 RecordDocumentLink (`PET#<petId>` / `LINK#REC#<recordId>#DOC#<docId>` and `LINK#DOC#<docId>#REC#<recordId>`)

Both items carry `ownerId`, `recordId`, `docId`, `linkedAt`; `page` (v1.8 example) is **not written** by 006 (reserved for 007: the page of a multi-page document that a proposal came from). Written and deleted in pairs inside one transaction with the counters (D8).

```json
{ "PK": "PET#01JDX5...", "SK": "LINK#REC#7K2M3N4P5Q6R7S8T9V0W1X2Y3Z#DOC#3H4J5K6M7N8P9Q0R1S2T3V4W5X", "entityType": "RecordDocumentLink",
  "ownerId": "5f0c...5f60", "recordId": "7K2M3N4P5Q6R7S8T9V0W1X2Y3Z", "docId": "3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "linkedAt": "2026-12-26T09:05:00.000Z" }
```

### 2.4 VetContact (`USER#<sub>` / `CONTACT#<contactId>`)

| Attribute | Type | Rule |
|---|---|---|
| `LSI1SK` | S | `lsi1.contactByName(clinicName ?? vetName, contactId)`; rewritten when the names change |
| `contactId` | S | `Id26`, deterministic (CL-01) |
| `clinicName`, `vetName` | S | ≤ 120, at least one |
| `phone` | S | as typed, ≤ 30 |
| `phoneE164` | S | normalised (`libphonenumber-js`), for `tel:` |
| `email` | S | ≤ 254 |
| `address` | S | ≤ 300, line breaks kept |
| `website` | S | `http(s)` URL ≤ 300 |
| `notes` | S | ≤ 2,000 |
| `emergency` | BOOL | default false |
| `ownerId`, `createdAt`, `updatedAt`, `version` | | as usual |

```json
{ "PK": "USER#5f0c...5f60", "SK": "CONTACT#01JDY1A2B3C4D5E6F7G8H9J0K1", "entityType": "VetContact",
  "LSI1SK": "CONTACT#clinique du parc#01JDY1A2B3C4D5E6F7G8H9J0K1",
  "ownerId": "5f0c...5f60", "contactId": "01JDY1A2B3C4D5E6F7G8H9J0K1",
  "clinicName": "Clinique du Parc", "vetName": "Dr Martin", "phone": "+33 4 78 00 00 00", "phoneE164": "+33478000000",
  "email": "accueil@clinique-du-parc.example", "address": "12 avenue du Parc\n69006 Lyon", "emergency": false,
  "createdAt": "2026-12-26T10:00:00.000Z", "updatedAt": "2026-12-26T10:00:00.000Z", "version": 1 }
```

No `primaryForPetIds` attribute (derived from `Pet.primaryVetContactId`, D10). Size ≤ ≈ 3 KB typical, ≤ ≈ 12 KB worst case.

### 2.5 Pet (`PET#<petId>` / `META`), 006 attribute

`primaryVetContactId` (S, optional): written by `api-contacts` with `UpdateItem SET primaryVetContactId = :cid, updatedAt = :now` (condition `ownerId = :sub AND #status = :active`) or `REMOVE primaryVetContactId` (condition `ownerId = :sub AND primaryVetContactId = :cid`, any status, so clearing also works on archived pets). **No `version` change** (the 003 pet edit form keeps its lock; D10). Every `META` write also writes the GSI1 copy (projection ALL).

**(T002)** A **set** always runs in a transaction that holds the contact: 006-P and 006-Q patch contain the `CONTACT#` write; the primary-vet route uses `TransactWriteItems` [ConditionCheck `CONTACT#` `attribute_exists(PK)`, Update `META`] (2 items) instead of `GetItem CONTACT#` + `UpdateItem`, so a contact deleted in between cannot be set. The contact delete finds the pets through GSI1 (eventually consistent), so a set committed less than a second before a delete can still leave a dangling id: **readers treat a `primaryVetContactId` whose contact is missing as "no primary vet"** (pet view, contact view, 011 summary), and the next set or clear repairs it. Create and patch responses compute `primaryForPetIds` from the written pet set, not from a GSI1 re-read (read-after-write).

### 2.6 HealthRecord (005 entity), 006 attributes

- `vetContactId` (S, optional) on `vaccination`, `antiparasitic`, `medication`, `visit`; part of the create and patch fields; not in `searchText` (the texts `vetName`, `clinic`, `prescriber` already are).
- `docLinkCount` (N, optional): number of linked documents (≤ 20), maintained by the link transactions **without** `SET version` (no FR-213 conflict).
- Record delete (005-B) gains a first step: delete every `LINK#REC#<recordId>#…` pair and decrement each document's `linkCount` (006-R), then the 005 steps.
- **(T002)** 006-R also decrements `REC#.docLinkCount` in each link transaction, and the final 005 `DeleteItem REC` adds `AND (attribute_not_exists(docLinkCount) OR docLinkCount <= :zero)` to its `#version = :v` condition. A link written between step 0 and the final delete (linking does not bump the record `version`, D8) then fails the delete instead of leaving an orphan link pair and an inflated `Document.linkCount`; on that failure the handler re-runs step 0 once and retries (a version mismatch still answers 409). `docLinkCount` is never returned in the record view.

### 2.7 UserCounters and AppConfig

- `COUNTERS.storageBytesUsed` (N): sum of `sizeBytes` of the caller's `available` and `deleting` documents. Writers: 006-G (ADD at availability, conditional), 006-N/006-S (ADD −size at delete and purge). `if_not_exists` on first write. **(T002)** Every `COUNTERS` update of 006 also sets `entityType = if_not_exists(entityType, :t)` (003 rule: the item may not exist yet). The commit condition's `attribute_not_exists(storageBytesUsed)` branch does not compare the size with the quota, so the processor refuses `quota_exceeded` **in code** when `sizeBytes > quota` before the transaction. On a quota condition failure the processor re-reads `CONFIG#app` uncached and retries once if the quota is higher than the cached value (global rule "never cache a deny").
- **(T002)** `COUNTERS.documents` (N): number of `available` and `deleting` documents. It already has a reader (002 support metadata, `services/api/src/admin/user-metadata.ts` `counts.documents`) but no writer: `ADD :one` in the 006-G availability transaction and `ADD :minusOne` in the final delete transaction (006-N step 4, 006-S), on the same `COUNTERS` update as `storageBytesUsed` (no extra item, exact by construction).
- `COUNTERS.contactsCount` (N): number of contacts (≤ 100). Writers: contact create (ADD 1, condition `attribute_not_exists(contactsCount) OR contactsCount < :max`), contact delete (ADD −1).
- `CONFIG#app/CURRENT.storageQuotaBytes` (N): default `524288000` when the item or attribute is absent (`packages/shared/src/documents/limits.ts`); read by `platform/app-config.ts` (cached 60 s, re-read uncached before a refusal). No seed in 006 (operators change it through the runbook).

### 2.8 Notification (004 entity), 006 type

`type: 'document_rejected'`, `titleKey: 'notifications.document.rejected'`, `params: { docId, title, reason }`, `link: /app/documents/<docId>`, no `petId` (account-level, purged with the account; a pet purge leaves it, harmless: it names a document, not a pet). Written by `doc-processor` through `writeNotification` (dedupe key `document#<docId>#rejected`, so a retried processor writes it once). 13-month TTL of 004.

### 2.9 RateLimitWindow scopes of 006

| Scope | Subject | Limit | Routes |
|---|---|---|---|
| `documents-upload-sub` | `sub` (HMAC, `api/email-hmac-key`) | 30 per hour | `POST /v1/documents/uploads` |
| `documents-upload-ip` | source address (/24 IPv4, /64 IPv6, HMAC) | 60 per hour | `POST /v1/documents/uploads` |
| `documents-write-sub` | `sub` | 300 per hour | document patch, delete, link, unlink |
| `contacts-write-sub` | `sub` | 120 per hour | contact create, patch, delete, primary vet |

### 2.10 S3 key families (documents bucket)

| Key | Writer | Tag | Lifecycle |
|---|---|---|---|
| `uploads/<sub>/docs/<docId>` | the browser (presigned POST of `api-documents`) | `scan-status` by the scanner | expire 31 days (existing `uploads-expire`), noncurrent 1 day; deleted by the processor after processing (its version, permanently) |
| `vault/<sub>/<docId>/original` | `doc-processor` | `scan-status=clean` at put | Standard-IA after 30 days (existing `vault-to-standard-ia`, objects ≥ 128 KB); noncurrent 30 days |
| `vault/<sub>/<docId>/pages/<n>.webp` | `doc-processor` | `scan-status=clean` | as above (mostly < 128 KB: stays Standard) |
| `vault/<sub>/<docId>/thumb.webp` | `doc-processor` | `scan-status=clean` | as above |

The 000 notification on `vault/` sends these objects to the scanner, which skips them (already tagged). 007 import staging moves to `uploads/<sub>/imports/<importId>/<fileId>` (architecture §8.3 amended by T008), so the three `ScanCompleted` rules (`uploads/*/photos/*`, `uploads/*/docs/*`, `uploads/*/imports/*`) are disjoint.

## 3. Access patterns of 006

Capacity notes use dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6/5, GSI2 3/3). A user-partition `DOC#` or `CONTACT#` write costs its size in base WCU **twice** (base + LSI1 copy, projection ALL); `META` writes also write GSI1; a transaction doubles each item's cost; a `ConditionCheck` costs like a transactional write of the checked item.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| 006-A | upload request (≤ 10 files) | `GetItem COUNTERS` (SC, usage), `GetItem CONFIG#app` (cached), `loadOwnedPet` per distinct pet (SC); then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active` per distinct pet (≤ 10), Put `DOC#` `attribute_not_exists(PK)` per file (≤ 10)] with `ReturnValuesOnConditionCheckFailure: ALL_OLD` (a failed `DOC#` put with the same owner = replay); presigned POSTs computed locally | base + LSI1 | M · SC | typical 1-3 files, 1 pet: ≈ 4 + 3 × 2 × 2 × 1.5 ≈ 22 WCU; worst 10 files × 2 KB + 10 pets ≈ 120 WCU (burst). **(T002)** checked: 10 files × 1 KB, 10 pets × 2 KB ≈ 40 + 40 = **80 WCU**; true worst (notes 2,000 × 4 bytes ≈ 9 KB per item, `META` 8 KB) ≈ 360 + 160 = **520 WCU**, one request inside the 2,400 WCU burst bucket (8 WCU × 300 s); pre-reads ≤ 10 × 2 + 1 RCU SC |
| 006-B | vault list (all) | `Query LSI1 PK=USER#<sub>, begins_with(LSI1SK, 'DOC#')`, `ScanIndexForward=false`, `Limit`, signed cursor; `FilterExpression #docType IN (…)` when filtered (internal loop ≤ 2 calls like 005 A9) | LSI1 | H · EC | ≤ 50 items × 1-2 KB ≈ 7-13 RCU |
| 006-C | pet's documents | **(T002)** `loadOwnedPet` (SC) + `Query LSI1 PK=PET#<petId>, begins_with(LSI1SK, 'PDOC#')`, `ScanIndexForward=false`, `Limit`, signed cursor (bound to the pet); `docType` filter as 006-B (internal loop ≤ 2 calls); the pet profile's "latest 5" is `Limit 5`. ~~all pages, sort in memory, signed offset cursor~~ | LSI1 | H · EC | ≈ 0.5-4 RCU per page whatever the pet's document count |
| 006-D | batch status (upload polling) | `BatchGetItem` `USER#<sub>/DOC#<id>` × ≤ 10 (EC) | base | VH during uploads · EC | ≈ 1-3 RCU per poll. **(T002)** `BatchGetItem` rounds **each item** up to 4 KB: 10 ids = 5 RCU EC per poll (≈ 2.5 RCU/s at the 2-s rhythm, then 1 RCU/s). An id absent from the answer just after the upload request (EC) is treated by the client as still `pending_upload` until its 3-minute stop (T014) |
| 006-E | get document + linked records | `GetItem DOC#` (SC); for each `petId`: `Query PK=PET#<petId>, begins_with(SK, 'LINK#DOC#<docId>#')` (≤ 20 total), then `BatchGetItem REC#` (≤ 20, projection of the timeline title fields) | base | H · SC (doc) / EC (records) | ≈ 1 + 1-3 + 1-5 RCU |
| 006-F | processor start | `GetItem DOC#` (SC) → `UpdateItem DOC#` `SET #status = :processing, processingStartedAt` with the CL-04 condition (`ReturnValuesOnConditionCheckFailure: ALL_OLD`) | base + LSI1 | J per document · SC | ≈ 4-6 WCU |
| 006-G | processor commit (available) | after the S3 writes: `TransactWriteItems` [Update `DOC#` (`#status = :processing` → `available`, storage attributes, `REMOVE expiresAt`), Update `COUNTERS` `ADD storageBytesUsed :size` (`attribute_not_exists(storageBytesUsed) OR storageBytesUsed <= :quotaMinusSize`), per pet: ConditionCheck `META` (`ownerId = :sub AND #status <> :deleting`) + Put `PDOC#`]; on a pet check failure: re-read, drop the failing pets, retry once (or reject `pet_unavailable` when none is left and the document had pets); on the `COUNTERS` failure: reject `quota_exceeded` | base + LSI1 + GSI1 (none: `META` only checked) | J · SC | 1 pet ≈ (2 × 2 × 2) + 4 + 4 + 2 ≈ 18 WCU. **(T002)** with the `PDOC#` LSI1 copy: 1 pet ≈ 8 + 2 + 4 + 4 = 18, 10 pets ≈ 90, worst ≈ 240 WCU; a 10-file upload (start + commit + reject-free) ≈ 300 WCU over ≈ 1 min, under the 8 WCU/s base rate on average. When the pet checks drop pets, the `DOC#` update also `SET #petIds = :remaining` |
| 006-H | processor reject | `UpdateItem DOC#` (`#status = :processing` → `rejected`, `reason`, `expiresAt = now + 7 d`), then `writeNotification` (Put `NOTIF#`, Update `COUNTERS ADD unreadNotifications`; 004 pattern) | base + LSI1 | J · SC | ≈ 4 + 4 WCU |
| 006-I | usage | `GetItem COUNTERS` (EC, projection `storageBytesUsed`) + `CONFIG#app` (cached) | base | H · EC | 0.5 RCU |
| 006-J | view and download URLs | `GetItem DOC#` (SC, status `available`), presign locally | base | H · SC | 1 RCU |
| 006-K | patch metadata | `UpdateItem DOC#` (`#version = :v AND #status = :available`, `SET …`, `LSI1SK` when `docDate` changes, `ADD #version :one`, `ReturnValues ALL_NEW`, `ALL_OLD` on failure); with pet or display-field changes: `TransactWriteItems` [Update `DOC#`, Put/Delete/Update `PDOC#` per pet (≤ 10), per removed pet: Delete link pairs (from `Query LINK#DOC#<docId>#` before the transaction) + Update `REC#` `ADD docLinkCount -1`, ConditionCheck `META` active for added pets]; ≤ 100 items (≤ 10 pets, ≤ 20 links × 3) | base + LSI1 | L · SC | ≈ 6-40 WCU. **(T002)** with removed pets: the single `DOC#` update carries `ADD linkCount :minusN` and adds `AND (attribute_not_exists(linkCount) OR linkCount = :readLinkCount)` to its condition (a link written after the `LINK#DOC#` query cancels the transaction → 409 `VERSION_CONFLICT` with current, the client retries); every pair delete is conditioned (§4); `PDOC#` puts and updates carry `LSI1SK`. Worst count 1 + 10 + 60 + 10 = 81 items; worst cost with 20 links to 2 KB records ≈ 330 WCU (24 KB records: ≈ 2,900 WCU, above the dev burst bucket, see §10 F-04) |
| 006-L | link | `loadOwnedPet` (SC); `TransactWriteItems` [ConditionCheck `META` (`ownerId = :sub AND #status = :active`), Update `REC#` `ADD docLinkCount :one` (`attribute_exists(PK) AND ownerId = :sub AND (attribute_not_exists(docLinkCount) OR docLinkCount < :max)`), Update `DOC#` `ADD linkCount :one` (+ `SET petIds = list_append(petIds, :pet)` when new) (`#status = :available AND (attribute_not_exists(linkCount) OR linkCount < :max)` + `NOT contains(petIds, :petId)` branch), Put `PDOC#` when the pet is new (`attribute_not_exists`), Put `LINK#REC#…` and Put `LINK#DOC#…` (`attribute_not_exists(PK)`)]; a cancellation on the two link puts only = already linked → 200 | base + LSI1 + LSI2 (REC copies) | M · SC | ≈ 4 + 3 × 2 × 2 + 4 + 2 + 2 + 2 ≈ 26 WCU (the `REC#` update writes 3 copies: base, LSI1, LSI2). **(T002)** checked ≈ 30 WCU typical (2 KB record), ≈ 170 WCU with a 24 KB record. Conditions made exact: pet new → `NOT contains(#petIds, :petId) AND size(#petIds) < :maxPets` + `ADD #version :one` (a `petIds` change is a metadata change: a stale `PATCH` must get 409); pet already attached → `contains(#petIds, :petId)` (no version change). `ReturnValuesOnConditionCheckFailure: ALL_OLD` on `META`, `REC#`, `DOC#` and the `LINK#REC#` put. **Failure precedence**: `META` → 404 / 409 `pet_not_active`; `REC#` missing or other owner → 404; `DOC#` missing → 404, not `available` → 409 `RESOURCE_READ_ONLY`; **`LINK#REC#` put failed → 200 replay, whatever the counter reasons** (an existing link may be the 20th); `petIds` branch lost (another writer attached or removed the pet) → re-read once and retry; then counters → 409 `LIMIT_REACHED` (`links_per_record`, `links_per_document`) or 400 `too_many_pets` |
| 006-M | unlink | `TransactWriteItems` [Delete `LINK#REC#…` (`attribute_exists(PK)`), Delete `LINK#DOC#…`, Update `REC#` `ADD docLinkCount -1` (`attribute_exists(PK)`), Update `DOC#` `ADD linkCount -1`]; a cancellation on the first delete = no link → 204 | base + LSI1 + LSI2 | M · SC | ≈ 20 WCU. **(T002)** `DOC#` update conditioned `attribute_exists(PK)`; a cancellation only on `REC#` or `DOC#` (orphan pair, the other side was deleted) → retry once without that item (the pair is still deleted) |
| 006-N | delete document (resumable, D9) | (1) `UpdateItem DOC#` → `deleting`, `deleteStep = links`, `REMOVE expiresAt` (`#version = :v`); (2) per pet: `Query LINK#DOC#<docId>#` → per link `TransactWriteItems` [Delete pair, Update `REC#` `ADD docLinkCount -1` (`attribute_exists(PK)`)]; `SET deleteStep = pets`; (3) `BatchWriteItem` Delete `PDOC#` per pet; `SET deleteStep = objects`; (4) S3 `DeleteObjects` (all keys of `documentS3Keys.all`, staging included); `SET deleteStep = item`; (5) `TransactWriteItems` [Delete `DOC#` (`#status = :deleting`), Update `COUNTERS ADD storageBytesUsed -:size`] | base + LSI1 + LSI2 | L · SC | ≈ 10 + 20 per link WCU. **(T002)** step order changed: (1) `TransactWriteItems` [Update `DOC#` → `deleting`, `deleteStep = links`, `REMOVE expiresAt` (`#version = :v AND #status = :available`), Delete `PDOC#` per pet (≤ 10)]; (2) links (pair deletes conditioned `attribute_exists(PK)` on `LINK#REC#`, §4); `SET deleteStep = objects`; (3) S3 (keys from the stored `pages`); `SET deleteStep = item`; (4) final transaction. The handler stops starting new steps after ≈ 20 s and answers 503 `SERVICE_UNAVAILABLE` with `retry-after: 2` (contract response); the retry (no `If-Match` needed on `deleting`) resumes. Typical 20 links ≈ 320 + 48 + 10 ≈ 380 WCU, in burst |
| 006-O | contacts list | `Query LSI1 PK=USER#<sub>, begins_with(LSI1SK, 'CONTACT#')` (all pages, ≤ 100 items); emergency first in memory; `primaryForPetIds` from `Query GSI1 begins_with PET#` (projection `petId, primaryVetContactId, #status`) | LSI1 + GSI1 | H · EC | ≈ 2-10 + 0.5-1 GSI1 RCU. **(T002)** a `ProjectionExpression` does not reduce read units: the GSI1 copies are full `META` items (ALL), ≈ 0.5 GSI1 RCU for 2 pets, ≈ 5 for 20 pets (GSI1 has 6 RCU/s in dev). The in-memory sort uses `Intl.Collator(locale, { sensitivity: 'base' })` on `clinicName ?? vetName`, not the LSI1 key (`normaliseName` maps non-Latin names to `_`) |
| 006-P | contact create | `TransactWriteItems` [Put `CONTACT#` (`attribute_not_exists(PK)`), Update `COUNTERS ADD contactsCount :one` (`< :max`), per primary pet (≤ 20): Update `META` `SET primaryVetContactId` (`ownerId = :sub AND #status = :active`)] | base + LSI1 + GSI1 | L · SC | ≈ 8 + 6 per pet WCU, ≤ 1 GSI1 WCU per pet. **(T002)** corrected: each `META` update rewrites the full GSI1 copy, ≈ 2-4 GSI1 WCU per pet (2 KB `META`, transactional); 20 pets ≈ 40-80 GSI1 WCU, inside the GSI1 burst bucket (5 × 300 s) |
| 006-Q | contact patch / delete / primary vet | patch: `TransactWriteItems` [Update `CONTACT#` (`#version = :v`), pet set/clear as 006-P, clears conditioned on `primaryVetContactId = :cid`]; delete: `Query GSI1 begins_with PET#` (pets naming it) → clears → `TransactWriteItems` [Delete `CONTACT#` (`#version = :v`), Update `COUNTERS ADD contactsCount -1`]; primary vet route: `loadOwnedPet`, `GetItem CONTACT#` (SC), `UpdateItem META` **(T002: `TransactWriteItems` [ConditionCheck `CONTACT#` `attribute_exists(PK)`, Update `META`], §2.5)** | base + LSI1 + GSI1 | L · SC | ≈ 6-30 WCU |
| 006-R | record delete link clean-up (005-B step 0) | `Query PK=PET#<petId>, begins_with(SK, 'LINK#REC#<recordId>#')` (SC) → per link `TransactWriteItems` [Delete pair, Update `DOC#` `ADD linkCount -1` (`attribute_exists(PK)`)] **(T002: + Update `REC#` `ADD docLinkCount -1`, pair delete conditioned `attribute_exists(PK)`; a cancellation only on `DOC#` (document gone) → retry without it; final 005 delete conditioned on `docLinkCount`, §2.6)** | base + LSI1 (+ LSI2 **(T002)**) | L · SC | ≈ 10 WCU per link **(T002: ≈ 22 typical)** |
| 006-S | pet purge unit `documents` | `Query PK=PET#<petId>, begins_with(SK, 'PDOC#')` (continuation token) → per document `GetItem DOC#` (SC): only this pet → delete flow of 006-N steps 2 to 5 (links of this pet are deleted by the later `partition` unit, but `linkCount` is irrelevant once the document is gone); shared → `TransactWriteItems` [Update `DOC#` `SET petIds = :remaining`, `ADD linkCount -:n` (n = this pet's links of the document, from `Query LINK#DOC#<docId>#`), Delete `PDOC#`] **(T002, made exact)**: (a) **only this pet**: `UpdateItem DOC#` → `deleting`, `deleteStep = objects`, `REMOVE expiresAt` (`#version = :v AND #status = :available`), then 006-N steps 3 and 4 (S3, then [Delete `DOC#` `#status = :deleting`, `COUNTERS ADD -size`]); links and `PDOC#` are left to the `partition` unit (they are in the purged partition, so no `REC#` decrement is wasted); (b) **shared**: `#version = :v` from the read, `ADD #version :one`, `SET #petIds = :remaining, updatedAt`, `ADD linkCount :minusN`, Delete `PDOC#`; a lost condition re-reads and retries; (c) **already `deleting`** (user delete in progress): resume 006-N from `deleteStep` (the purge finishes it, CL-11); (c2) **(fix R-13)** a user delete removes the `PDOC#` in its step 1, so a `deleting` document interrupted afterwards is not reachable from the pet partition: after the `PDOC#` pass the unit runs a second `Query PK=USER#<sub>, begins_with(SK, 'DOC#')` on the **main table** (no index, strongly consistent, `Limit` 10, paginated, never `Scan`; bounded by the owner's document count) with `FilterExpression #status = :deleting AND contains(#petIds, :pet)`, and resumes each hit through the same `resumeDeletion` path as (c); the unit cursor carries a phase marker (`{ phase: 'deleting', key }`; the legacy bare key means the `PDOC#` pass), so a resumed invocation continues in the right pass; no new grant (the worker already has `Query` on the table) and no new index; (d) `pending_upload`/`processing` documents have no `PDOC#` and are rejected `pet_unavailable` by the processor; `rejected` documents keep the pet id until their 7-day TTL | base + LSI1 | J · SC | bounded per invocation (≈ 45 s budget, 003) |
| 006-T | record view documents and contact (005 AP-13 refined) | `Query PK=PET#<petId>, begins_with(SK, 'LINK#REC#<recordId>#')` (EC, ≤ 20) + `BatchGetItem` `DOC#` (≤ 20, projection `docId, title, docType, docDate, #status, pages`) + `GetItem CONTACT#` when `vetContactId` | base | H · EC | ≈ 1-3 RCU extra per record view; the timeline list (005 AP-11/12) is **unchanged** (no document read per item) |

AP-25 (global) is refined by 006-B/006-C/006-I, AP-26 by 006-E/006-L/006-M/006-T, AP-32 by 006-O/006-P/006-Q.

No `Scan`, no new index, no capacity change. **Reserved words** (plan D19): every expression uses `#placeholders`; unit tests call `expectAllCommandsSafe` and cover at least `status`, `reason`, `title`, `name`, `type`, `size`, `pages`, `version`, `count`, `email`, `phone`, `address`, `notes`. **(T002)** this includes the `ProjectionExpression` of `BatchGetItem` (`RequestItems[table].ProjectionExpression` with its own `ExpressionAttributeNames`: 006-T projects `title`, `pages`, `status`) and of the GSI1 query of 006-O; condition functions take placeholders too (`size(#petIds)`, `contains(#petIds, :petId)`, `list_append(#petIds, :pet)`); `size` is a function name here, never an attribute. Reads skip the link queries when the counter is 0 or absent (`Document.linkCount` for 006-E, `HealthRecord.docLinkCount` for 006-T).

## 4. Transactions and conflicts

- **Sizes**: upload request ≤ 20 (10 pet checks + 10 puts), commit ≤ 22 (doc, counters, 10 × (check + PDOC)), link ≤ 6, unlink 4, metadata patch ≤ 100 (bounded by 10 pets and 20 links), delete steps ≤ 3 per call, contact create ≤ 22, contact patch ≤ 41, record-delete link clean-up 3 per link. All within 100 items and 4 MB.
- **Condition failures** go only through `platform/ddb-errors.ts` (003 D4):
  - `META` check failed → re-read: missing, another owner or `deleting` → 404 (request) or the pet is dropped (processor); not active → 409 `pet_not_active`.
  - `DOC#` put failed with an item of the same owner → **replay** (200, `Idempotent-Replay: true`, presigned POSTs re-issued only for documents still `pending_upload`).
  - `DOC#` update with a version mismatch → 409 `VERSION_CONFLICT` with `details.current` (document view of `ALL_OLD`).
  - `DOC#` not `available` for view, download, link, patch → 409 `RESOURCE_READ_ONLY` `{ reason: 'document_not_available' }` (`deleting` → `{ reason: 'document_deleting' }`).
  - `COUNTERS` quota condition failed → upload: 409 `LIMIT_REACHED` `storage_quota`; commit: reject `quota_exceeded`.
  - Link counters at their maximum → 409 `LIMIT_REACHED` `links_per_record` / `links_per_document`; `contactsCount` → `contacts`.
  - Link puts failed (already exist) → 200 replay; unlink first delete failed → 204.
  - Contact `primaryVetContactId = :cid` clear failed → already cleared or replaced: ignored.
  - `TransactionConflict`, throttling and capacity reasons: bounded retry (3, jittered), then 503. Never 404 or 409.
  - **(T002)** **Pair deletes are conditional everywhere** (006-K, 006-M, 006-N step 2, 006-R): `attribute_exists(PK)` on the `LINK#REC#…` item. Two writers removing the same link (unlink against a pet removal, a document delete against a record delete) then never decrement a counter twice: the loser's transaction is cancelled, it re-queries and continues. An orphan pair (its `REC#` or `DOC#` already gone) is deleted without the missing item's update.
  - **(T002)** `doc-processor` commit (006-G): `TransactionConflict` is expected when up to 10 commits of one upload hit the same `COUNTERS` item; the processor retries the commit up to **6** times (jittered, 50 ms base, 1 s cap) before throwing (a throw waits for the 150 s takeover: Lambda's async retries run about 1 and 3 minutes after a fast failure, the first finds a fresh `processing` item and throws `DocumentInProgressError`, the second takes over; every write of an attempt is fenced on its `processingStartedAt`, and the function timeout (120 s) plus the 75 s render budget keep a live attempt below the takeover delay).
- **Idempotency-Key** on `POST /v1/documents/uploads` (doc ids `#0` … `#9`) and `POST /v1/contacts`. **If-Match** `"v<version>"` on document and contact `PATCH` and `DELETE` (a `DELETE` on a document already `deleting` does not need it). `PUT /v1/pets/{petId}/primary-vet` is idempotent (last write wins).
- **Processor**: one attempt at a time per document (CL-04 takeover); S3 writes happen before the commit transaction; a failed commit first runs the fenced reject (006-H) and only then deletes the vault objects it wrote (best effort, and never while another attempt or `available` owns the document; leftovers are removed by the delete flow when the user retries the upload or by the account purge, and never count toward the quota).
- **(T002)** **A failed commit re-reads `DOC#` (SC) before any clean-up.** `available` → outcome `duplicate` (a duplicate `ScanCompleted` delivery or a taken-over attempt committed first, with the same deterministic vault keys): **delete nothing in `vault/`**, only the staging version. Missing, `deleting` or `rejected` → delete the written vault objects. Without this rule a duplicate event would delete the files of an available document.
- **(T002)** **`gone` outcome** (item missing, expired or `deleting` at step 2 or 3 of §5): besides the staging version, best-effort delete of `documentS3Keys.all(sub, docId, DOCUMENT_MAX_PAGES)` without `VersionId` (an earlier attempt may have crashed after its vault writes; the bucket's noncurrent-version lifecycle removes the data within 30 days). The same key list is used by the delete of a never-available document (§2.1).

## 5. Processing details (`doc-processor/vault.ts`)

1. Parse the key with `parseDocumentStagingKey`; foreign key, env or bucket → ignored (003 filters).
2. `GetItem DOC#` (SC): missing, another owner or expired → delete the staging version, outcome `gone`.
3. Start (006-F); a fresh `processing` held by another attempt → throw (async retry). **(T002)** Already `available` → `duplicate` (staging delete only); already `rejected` → re-issue the notification with `rejectedAt` (idempotent) and delete the staging version, outcome `duplicate`.
4. `infected` / `error` → delete the staging version, reject (006-H) `infected` / `scan_error`, notify. **(T002)** 006-H writes `rejectedAt` and the notification id uses it. (updated after dev run, 2026-12-26, R-17, plan D26) An `infected` detail whose `signature` starts with `Heuristics.Encrypted.PDF` is rejected `password_protected`, any other `Heuristics.Encrypted.*` `unsupported_format` (helper `scanRejectionKind`); the staging object is never read. The `DocumentProcessed` log carries the stored reason only (never the signature with the key).
5. Read the staging object (`GetObject` with `VersionId`; the scan gate requires `scan-status=clean`).
6. `sniff` (magic bytes) → `unsupported_format` / `empty_file`.
7. PDF: `pdf.open` (password → `password_protected`, parse error → `corrupted`), `numPages > 20` → `too_many_pages`; render each page (longest edge 1,600 px) to WebP q80; original = the input bytes. Image: decode (HEIC → raw), `> 50 MP` → `image_too_large`, decode error → `corrupted`; sanitised original (same format, HEIC → JPEG q90, no metadata, oriented), page 1 = WebP longest edge 2,048 px. Thumbnail = page 1 at 256 px.
8. Put `original`, `pages/<n>.webp`, `thumb.webp` with `Tagging: scan-status=clean`, `ContentType` set; then commit (006-G); on `quota_exceeded` / `pet_unavailable` delete the written objects and reject. **(T002)** `sizeBytes > quota` is refused before the puts (no transaction); a status failure follows the re-read rule of §4.
9. Delete the staging version (permanent). Log `DocumentProcessed { outcome, pages, sizeBytes, durationMs }`.

Outcomes: `available`, `infected`, `scan_error`, `unsupported_format`, `empty_file`, `corrupted`, `password_protected`, `too_many_pages`, `image_too_large`, `quota_exceeded`, `pet_unavailable`, `gone`, `duplicate`.

## 6. TTL

`Document` uses the table's existing `expiresAt` TTL attribute: 1 day while `pending_upload` or `processing`, 7 days once `rejected`, none when `available` or `deleting`. A TTL deletion of a pending item leaves the staging object to the 31-day `uploads/` lifecycle (and the processor deletes it as `gone` if it arrives later). No TTL on `PDOC#`, `LINK#…`, `CONTACT#`.

## 7. Registry (`DATA_REGISTRY`) and GDPR flows

- No new entity type. `Document`: export as items **plus** the original files (`files` descriptor, §1; only items with `s3Key`); renditions are derived and not exported. `VetContact`, `PetDocumentLink`, `RecordDocumentLink`: exported as items (the export drops `LSI*`, `GSI*`, `stagingVersionId`, `deleteStep`, `processingStartedAt`, `thumbKey` (orchestrator, internal vault key like `s3Key`)).
- Account deletion: unchanged code (user partition delete includes `DOC#`, `CONTACT#`; the `s3` unit deletes every version under `vault/<sub>/` and `uploads/<sub>/`; the pet units delete `PDOC#`, `LINK#`). T017 adds tests with 006 fixtures.
- Pet deletion: unit `documents` (006-S) before `partition`; T017 adds tests.
- Rectification (NFR-019): every document metadata field and every contact field is editable.

## 8. Cross-slice contracts

| Slice | Contract |
|---|---|
| 007 AI import | reads vault documents chosen as import input (`vaultDocIds`, architecture §10) through `vault/<sub>/<docId>/original` (clean, validated) and may reuse `pages/<n>.webp` only for display (its own AI renditions follow §10); creates documents with `importId` set; sets `sourceDocumentId` and link `page` on records it writes; calls `matchVetContact` and `createContact` (CL-18); stages its uploads under `uploads/<sub>/imports/<importId>/<fileId>` |
| 009 / 010 | read `Document.docType = official_proof` / `eu_passport` as proof candidates (no 006 change) |
| 011 summary PDF | reads `Pet.primaryVetContactId` + `VetContact` for the summary header; lists linked documents by title |
| 014 sharing | authorises viewers through `ShareGrant`; the document routes gain a grant path (FR-121 "from v1.1") |
| 015 category proof tracker | reads documents of type `official_proof` |

## 9. Global data model v1.9 (for T002)

Changes to apply to `docs/architecture/data-model.md`:
- header: "Changes in 1.9 (T002, slice 006)" listing the items below;
- §3: LSI1 "Used by" refined for documents (006-B) and contacts (006-O); GSI1 "Used by" gains the contacts' pet look-up (006-O, 006-Q);
- §4.1: `Document` TTL column "1 day while `pending_upload` or `processing`; 7 days once `rejected`"; `VetContact` LSI1 name `clinicName ?? vetName`;
- §5.1: the `Document` example per §2.1 (`docType` snake_case, `sortDate`, storage attributes, `linkCount`); the `VetContact` example without `primaryForPetIds`, with `phoneE164`; `COUNTERS` example with `contactsCount`;
- §5.2: `Pet.primaryVetContactId` writer (`api-contacts`, no version bump); `HealthRecord` `vetContactId`, `docLinkCount`; `RecordDocumentLink` without `page` (007 only); `PetDocumentLink` denormalised fields;
- §6: AP-25, AP-26, AP-32 refined; AP-53 (upload and processing: 006-A, 006-F, 006-G, 006-H), AP-54 (document delete and purge: 006-N, 006-S), AP-55 (links: 006-L, 006-M, 006-R), AP-56 (contacts and primary vet: 006-P, 006-Q) added;
- §9: 006 transaction sizes (§4), counter rules (`storageBytesUsed` commit at availability, `contactsCount`, link counters without record version bump);
- §11: pet purge `documents` unit behaviour (006-S);
- §12: `Document` ≤ ≈ 10 KB, `VetContact` ≤ ≈ 12 KB worst case;
- architecture §8.3 cross-reference: S3 key families of §2.10 (T008 amends architecture.md).
- **(T002)** also: §3 LSI1 "Used by" gains the pet's documents (006-C, `PDOC#<sortDate>#<docId>`); §4.2 `PetDocumentLink` LSI1SK column; §5.1 `Document` `createdLocalDate`, `rejectedAt`; §8 `Document` TTL row; §9 conditional pair deletes and the record-delete `docLinkCount` guard.

Written in `docs/architecture/data-model.md` v1.9 on 2026-12-26 (T002).

## 10. Review (T002, dynamodb-data-modeler)

**Verdict: APPROVED WITH AMENDMENTS (T002).** DynamoDB stays the right tool: every 006 access pattern is a `GetItem`, a `Query` on a single partition (base, LSI1, or the user's GSI1 partition), a `BatchGetItem` of ≤ 20 known keys, or a transaction of ≤ 100 items. No `Scan`, no new table, no new index, no new entity type, no capacity, stream or TTL setting change, no change of an existing key format. The only key addition is an LSI1 sort key on `PetDocumentLink` (F-03). No ADR or deviation is needed.

Assumptions of the capacity figures (dev, fixed provisioned, global §13): main base 11 RCU / 8 WCU shared with LSI1 and LSI2, GSI1 6 / 5; burst bucket ≈ 300 s of unused capacity (≈ 2,400 base WCU, 1,500 GSI1 WCU). Conservative convention of §3: a transactional write costs 2 WCU per KB **per copy** (base, each LSI copy), a `ConditionCheck` 2 WCU per KB of the checked item, `BatchGetItem` rounds each item to 4 KB.

### 10.1 Findings

| # | Topic | Finding | Severity | Amendment (owner) |
|---|---|---|---|---|
| F-01 | 006-A, 10 files / 10 pets | ≈ 80 WCU with realistic items, ≈ 520 WCU in the true worst case (2,000 four-byte characters of notes on each of 10 items, 8 KB `META`). One request fits in the burst bucket; the 30 per hour rate limit and the route throttle (rate 2, burst 5) keep repeated worst cases away. The pre-reads (`loadOwnedPet` × ≤ 10, SC) add ≤ 21 RCU; they are needed only to tell 404 from 409, so T010 may skip them and map the `ConditionCheck` failures through `ALL_OLD` (optional) | OK | capacity cell corrected (doc) |
| F-02 | 006-G commit | ≈ 18 WCU for 1 pet, ≈ 90 for 10 pets. Four gaps: (a) the `attribute_not_exists(storageBytesUsed)` branch skips the size-versus-quota test, so a quota lowered below one file's size would still let a first file in; (b) `COUNTERS` may not exist (no `entityType`); (c) up to 10 parallel commits of one upload conflict on `COUNTERS` (`TransactionConflict`), and 3 retries are too few; (d) a failed commit deleting its vault objects unconditionally would **destroy an available document** when the failure comes from a duplicate event that committed first | **High** (d), Medium (a-c) | in-code `sizeBytes > quota` refusal, uncached re-read before refusing, `entityType = if_not_exists`, 6 commit attempts, re-read before clean-up, `duplicate` outcome keeps the vault (§2.7, §4, §5) (T011) |
| F-03 | 006-C pet list without an index | Correct but costly as written: every page and every pet profile view ("latest 5") reads every `PDOC#` of the pet and pages with a hand-made offset cursor. An LSI1 sort key on `PetDocumentLink` (`PDOC#<sortDate>#<docId>`) gives a bounded `Query`, the standard cursor and the 006-B order for ≈ 1 extra WCU per `PDOC#` write. LSI1 exists already and its pet-partition prefixes do not collide | Medium | `lsi1.petDocumentByDate` (T003); `PDOC#` writes carry and rewrite `LSI1SK`, 006-C queries LSI1 (T010) |
| F-04 | 006-L and every link counter update vs the `REC#` LSI copies | An update of `REC#.docLinkCount` rewrites the whole record three times (base, LSI1, LSI2, projection ALL): ≈ 12 WCU for a 2 KB record in a transaction, ≈ 144 WCU for the 24 KB worst-case record. Link, unlink and per-link clean-ups stay within burst for realistic records (≈ 30 WCU per link, ≈ 380 WCU for a 20-link document delete). A `PATCH` removing a pet with 20 links to 24 KB records would need ≈ 2,900 WCU in **one** transaction, more than the dev burst bucket (it would throttle until the retries give up, 503); prod (on demand) is not affected. Accepted for dev: 24 KB records with 20 links each are synthetic. A separate counter item without LSI keys would remove the amplification but adds an entity type; not worth it now | Low (dev only) | none; T027 must not build such a fixture on dev |
| F-05 | 006-L conditions | (a) The "already linked" test must win over the counter reasons (the existing link can be the 20th, so the counter condition fails too); (b) the `petIds` branch needs exact conditions (`NOT contains … AND size(#petIds) < :maxPets` vs `contains`); (c) attaching a pet is a metadata change: without a `version` bump a stale `PATCH petIds` would drop the pet while its `PDOC#` and link stay | **High** (c), Medium (a, b) | precedence list, exact branches, `ADD #version` only when a pet is attached (§3 006-L) (T010) |
| F-06 | Counter drift (plan R-5) | `storageBytesUsed`: exact (single `+` in 006-G conditioned on `processing`, single `−` in the transaction that deletes `DOC#` conditioned on `deleting`; account purge deletes `COUNTERS` itself; available and deleting items have no TTL). `contactsCount`: exact (create and delete in the transaction of the item write; a replay cancels the whole transaction). **Link counters were not exact**: two writers deleting the same pair (unlink vs pet removal, document delete vs record delete) each decremented, and a link written between the 005 record delete's step 0 and its final delete left an orphan pair counted in `Document.linkCount` | **High** | conditional pair deletes (§4); 006-R also decrements `REC#`; the final 005 delete is conditioned on `docLinkCount` (§2.6) (T010, T013). The runbook recount (Query `DOC#` + sum) stays the R-5 safety net; T033 adds the same recount for `linkCount` (Query `LINK#DOC#<docId>#` per pet) |
| F-07 | 006-K pet removal vs concurrent link | The pair list comes from a query before the transaction; a link written in between on a removed pet's record would survive with the pet gone from `petIds` | Medium | `linkCount = :readLinkCount` in the `DOC#` condition of a removal (§3 006-K) (T010) |
| F-08 | Delete resume (006-N, D9) | Resumable and idempotent: step 1 is conditioned on the version (now also on `available`), the final transaction on `deleting`, so `sizeBytes` is released once. Two gaps: (a) between step 1 and the old step 3 the pet list still showed the document as available (`PDOC#` has no status); (b) an API request has ≈ 30 s and 20 links × 2 KB is ≈ 1.5 s, but throttling in dev can stretch it | Medium | `PDOC#` deletes move into the step-1 transaction (`deleteStep` `links` \| `objects` \| `item`); stop after ≈ 20 s with 503 + `retry-after` (§3 006-N) (T010) |
| F-09 | Purge unit 006-S vs `partition` | Order `notifications → documents → trips → s3 → partition` is right: `documents` runs while `PDOC#` and links still exist. As written, "006-N steps 2 to 5" skipped the `deleting` mark (the resume point and the guard against concurrent user edits) and decremented `REC#` counters of records about to be purged. A shared document's update had no condition | Medium | exact single-pet / shared / already-deleting rules (§3 006-S) (T010) |
| F-10 | `sortDate` without `docDate` | `sortDate = docDate ?? local upload date`, but the upload date was not stored: clearing `docDate` in a `PATCH` could not restore it. The local date also needs the owner's `timeZone`, which the 006-A reads did not include | Medium | `createdLocalDate` attribute, `timeZone` read in 006-A (§2.1) (T003 helper signature already takes it; T010) |
| F-11 | Deletable statuses | The contract deletes `pending_upload` and `rejected` documents at once, but the transition table only allowed `available → deleting`. A `processing` document whose processor died stays `processing` (shown `processing_failed`) for up to 1 day; the user should be able to remove it | Medium | transitions added (§2.1): `pending_upload`/`rejected` direct delete; `processing` only when derived `processing_failed`, else 409. **Contract text (T004 / openapi) should say the same** (orchestrator to align) |
| F-12 | Rejection notification idempotency | 006-H (reject) and `writeNotification` are two writes; a crash in between, then a retry that finds `rejected`, wrote no notification, and the 004 rule needs the id's `at` from persisted data | Medium | `rejectedAt` attribute; a retry on `rejected` re-issues the notification (§2.1, §5) (T011) |
| F-13 | `processing_failed` derivation | Sound: derived from `processingStartedAt` (reset by a takeover), never stored, so a late successful retry simply shows `available`. Readers must also apply `isExpired` (pending, processing and rejected carry `expiresAt`) | OK | `isExpired` on every `Document` read (§2.1) (T010) |
| F-14 | Contacts and primary vet | The set path could race a contact delete (dangling id); the contact view's `primaryForPetIds` came from an eventually consistent GSI1 re-read right after the write; 006-P GSI1 cost was under-estimated (≈ 2-4 GSI1 WCU per pet, not ≤ 1) | Medium | set inside a transaction with the contact; readers tolerate a dangling id; responses computed from the write (§2.5) (T012); capacity cells corrected |
| F-15 | Reserved words | The D19 list is complete for attribute names. Also cover `BatchGetItem` `ProjectionExpression` (006-T: `title`, `pages`, `status`), the 006-O GSI1 projection and the function arguments (`size(#petIds)`, `contains(#petIds, :p)`) | Low | §3 note; `expectAllCommandsSafe` must inspect `RequestItems[*].ProjectionExpression` (T010, T013 tests) |
| F-16 | 006-D polling | `BatchGetItem` rounds per item: 5 RCU per 10-id poll (not 1-3). Fine for dev (≈ 2.5 RCU/s while polling). EC may miss an item right after the upload request | Low | the client treats a missing id as still pending (T014) |
| F-17 | Erasure of a stuck `deleting` document | A document whose delete fails at the S3 step stays `deleting` (no TTL, no reconciler, D9) until the user retries or a purge runs. The UI offers "Try again"; NFR-020 is met as long as the user retries. A daily reconciler would need a sparse GSI2 bucket (`DOCDELETE`), not justified in 006 | Low | none now; open point for 011 (operations) |
| F-18 | Privacy of rejected-document notifications | A `document_rejected` notification keeps the document **title** for 13 months (004 TTL), after the document itself is gone (7-day TTL or user delete). Same class as 004 F-14 (pet names in notifications) | Low | none in the data model; flagged to the orchestrator (privacy wording or a shorter TTL for this type) |
| F-19 | Tie order inside one day | Documents with the same `sortDate` are ordered by `docId` (deterministic hash ids, not time ordered), not by upload time. CL-13 "then upload date" is read as "no `docDate` → upload date". Accepted; changing the key would change a v1.8 key format | Low | none |
| F-21 | `COUNTERS.documents` | The 002 support metadata reads `COUNTERS.documents` (`admin/user-metadata.ts`), but 006 had no writer: support would always see 0 documents | Medium | `ADD ±1` next to `storageBytesUsed` in the availability and final-delete transactions (§2.7) (T010, T011) |
| F-20 | Item sizes, collections, hot keys | `Document` ≤ ≈ 10 KB, `VetContact` ≤ ≈ 12 KB, `PDOC#` < 1 KB: far from 400 KB. The user partition gains ≤ a few MB of `DOC#`/`CONTACT#` items with their LSI1 copies: far from the 10 GB collection limit. `COUNTERS` is the only shared item per user (parallel commits, F-02c). No hot partition | OK | none |

### 10.2 Amendments by owner task (apply before Wave 2 code depends on them)

| Task | Amendments |
|---|---|
| **T003** (`keys.ts`, `documents/limits.ts`) | `lsi1.petDocumentByDate(sortDate, docId)` → `PDOC#<sortDate>#<docId>`; `DOCUMENT_MAX_PAGES = 20`, `PROCESSING_FAILED_AFTER_MS`, `PROCESSING_TAKEOVER_AFTER_MS`; `documentSortDate(docDate, createdLocalDate)` (already planned) |
| **T010** (documents domain) | `createdLocalDate` (+ `timeZone` read in 006-A); `PDOC#` `LSI1SK` on every put/update and 006-C on LSI1; 006-L exact conditions, version bump on pet attach, failure precedence; conditional pair deletes; 006-K `linkCount` guard; 006-N new step order (PDOC deletes in step 1), 20-s budget → 503; direct delete of `pending_upload`/`rejected`/`processing_failed`; 006-S rules (a)-(d); `isExpired` on reads; skip link queries when counters are 0; `entityType = if_not_exists` on `COUNTERS`; `COUNTERS.documents ADD -1` in the final delete transaction |
| **T011** (doc-processor vault) | in-code `sizeBytes > quota`; uncached `CONFIG#app` re-read before `quota_exceeded`; 6 commit attempts on conflicts; re-read `DOC#` before any clean-up, `duplicate` keeps the vault; `gone` deletes `documentS3Keys.all(…, DOCUMENT_MAX_PAGES)`; `rejectedAt` and idempotent re-notification; `SET #petIds = :remaining` when pets are dropped; `COUNTERS.documents ADD 1` with `storageBytesUsed` |
| **T012** (contacts) | primary-vet route as a 2-item transaction with `ConditionCheck CONTACT#`; `primaryForPetIds` in write responses computed from the write; dangling `primaryVetContactId` read as none; `Intl.Collator` sort |
| **T013** (records integration) | 006-R per link: pair delete (conditional) + `DOC#` −1 + `REC#` −1; final 005 `DeleteItem REC` conditioned on `docLinkCount`, re-run step 0 once on that failure; pet view treats a dangling `primaryVetContactId` as none |
| **T014** (web data layer) | an id missing from `?ids=` is still pending |
| **T004 / contract** | DELETE document: `processing` deletable only when shown `processing_failed`, else 409 `document_not_available` (F-11) |
| **T006 / T022 / T024** (grants) | `api-records` now writes `DOC#` (user partition) in 006-R transactions (`TransactWriteItems`, `UpdateItem`, `DeleteItem` on the main table) and reads it with `BatchGetItem` (006-T); `api-contacts` needs `ConditionCheckItem`; `api-documents` queries LSI1 in pet partitions (006-C). No new index or prefix beyond T006's list; T022 checks that the documents bucket expires noncurrent versions and expired delete markers (the `gone` and never-available deletes create delete markers) |

### 10.3 Migration and backfill

None. `Document`, `VetContact`, `PetDocumentLink` and `RecordDocumentLink` have no writer before 006 (dev holds none; prod has no user). `Pet.primaryVetContactId` and `HealthRecord.vetContactId`/`docLinkCount` are optional and absent on existing items (absent = none / 0). The v1.8 examples (`eu-passport`, `primaryForPetIds`, link `page`) were documentation only.
