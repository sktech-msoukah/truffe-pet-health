# Data model deltas: 006-documents-vet-contacts

> Version 1.0 · 2026-12-26 · Author: se-architect. To be reviewed and amended by dynamodb-data-modeler in T002 (findings in §10, amendments marked **(T002)**), who then writes the global data model **v1.9** (`docs/architecture/data-model.md`, delta in §9).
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
| `sortDate` | S | `docDate`, else the owner's local date at creation (stored so the LSI1 key can be rebuilt) |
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
| `processingStartedAt` | S | takeover after 5 min (003 pattern) |
| `deleteStep` | S | while `deleting`: `links` \| `pets` \| `objects` \| `item` (resume point, D9) |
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
| `available` → `deleting` | `api-documents` delete (006-N) | `#version = :v` |
| `deleting` → (deleted) | `api-documents` delete, pet purge, account purge | `#status = :deleting` |

**Item examples**:

```json
{ "PK": "USER#5f0c...5f60", "SK": "DOC#3H4J5K6M7N8P9Q0R1S2T3V4W5X", "entityType": "Document",
  "LSI1SK": "DOC#2026-03-14#3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "ownerId": "5f0c...5f60", "docId": "3H4J5K6M7N8P9Q0R1S2T3V4W5X",
  "title": "Attestation d'assurance", "docType": "insurance_certificate", "docDate": "2026-03-14", "sortDate": "2026-03-14",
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
  "sortDate": "2026-12-26", "petIds": [], "status": "rejected", "reason": "unsupported_format",
  "declaredMime": "application/pdf", "declaredSize": 18211, "linkCount": 0,
  "expiresAt": 1798876800, "createdAt": "…", "updatedAt": "…", "version": 3 }
```

**Size**: ≈ 1-2 KB typical, ≤ ≈ 10 KB worst case (notes 2,000 × 4 bytes + title + 20 page sizes). Every write also writes the LSI1 copy (projection ALL) from base WCU.

### 2.2 PetDocumentLink (`PET#<petId>` / `PDOC#<docId>`)

`ownerId`, `docId`, denormalised `title`, `docType`, `docDate?`, `sortDate`, `mime`, `pages`, `thumbKey` (the pet list needs no `GetItem` per document). Rewritten with the document's metadata (same transaction as the `PATCH`, ≤ 10 pets). Written only for `available` documents; deleted when the pet is removed from `petIds`, on document delete, and by the pet purge `partition` unit.

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "PDOC#3H4J5K6M7N8P9Q0R1S2T3V4W5X", "entityType": "PetDocumentLink",
  "ownerId": "5f0c...5f60", "docId": "3H4J5K6M7N8P9Q0R1S2T3V4W5X", "title": "Attestation d'assurance",
  "docType": "insurance_certificate", "docDate": "2026-03-14", "sortDate": "2026-03-14", "mime": "image/jpeg", "pages": 1,
  "thumbKey": "vault/5f0c...5f60/3H4J5K6M7N8P9Q0R1S2T3V4W5X/thumb.webp" }
```

The pet list (006-C) sorts in memory by `sortDate` desc (≤ a few hundred items per pet; no LSI on `PDOC#`).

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

### 2.6 HealthRecord (005 entity), 006 attributes

- `vetContactId` (S, optional) on `vaccination`, `antiparasitic`, `medication`, `visit`; part of the create and patch fields; not in `searchText` (the texts `vetName`, `clinic`, `prescriber` already are).
- `docLinkCount` (N, optional): number of linked documents (≤ 20), maintained by the link transactions **without** `SET version` (no FR-213 conflict).
- Record delete (005-B) gains a first step: delete every `LINK#REC#<recordId>#…` pair and decrement each document's `linkCount` (006-R), then the 005 steps.

### 2.7 UserCounters and AppConfig

- `COUNTERS.storageBytesUsed` (N): sum of `sizeBytes` of the caller's `available` and `deleting` documents. Writers: 006-G (ADD at availability, conditional), 006-N/006-S (ADD −size at delete and purge). `if_not_exists` on first write.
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
| 006-A | upload request (≤ 10 files) | `GetItem COUNTERS` (SC, usage), `GetItem CONFIG#app` (cached), `loadOwnedPet` per distinct pet (SC); then `TransactWriteItems` [ConditionCheck `META` `ownerId = :sub AND #status = :active` per distinct pet (≤ 10), Put `DOC#` `attribute_not_exists(PK)` per file (≤ 10)] with `ReturnValuesOnConditionCheckFailure: ALL_OLD` (a failed `DOC#` put with the same owner = replay); presigned POSTs computed locally | base + LSI1 | M · SC | typical 1-3 files, 1 pet: ≈ 4 + 3 × 2 × 2 × 1.5 ≈ 22 WCU; worst 10 files × 2 KB + 10 pets ≈ 120 WCU (burst) |
| 006-B | vault list (all) | `Query LSI1 PK=USER#<sub>, begins_with(LSI1SK, 'DOC#')`, `ScanIndexForward=false`, `Limit`, signed cursor; `FilterExpression #docType IN (…)` when filtered (internal loop ≤ 2 calls like 005 A9) | LSI1 | H · EC | ≤ 50 items × 1-2 KB ≈ 7-13 RCU |
| 006-C | pet's documents | `loadOwnedPet` (SC) + `Query PK=PET#<petId>, begins_with(SK, 'PDOC#')` (all pages, ≤ a few hundred), sort by `sortDate` in memory, page in memory with a signed offset cursor | base | H · EC | ≈ 1-4 RCU typical |
| 006-D | batch status (upload polling) | `BatchGetItem` `USER#<sub>/DOC#<id>` × ≤ 10 (EC) | base | VH during uploads · EC | ≈ 1-3 RCU per poll |
| 006-E | get document + linked records | `GetItem DOC#` (SC); for each `petId`: `Query PK=PET#<petId>, begins_with(SK, 'LINK#DOC#<docId>#')` (≤ 20 total), then `BatchGetItem REC#` (≤ 20, projection of the timeline title fields) | base | H · SC (doc) / EC (records) | ≈ 1 + 1-3 + 1-5 RCU |
| 006-F | processor start | `GetItem DOC#` (SC) → `UpdateItem DOC#` `SET #status = :processing, processingStartedAt` with the CL-04 condition (`ReturnValuesOnConditionCheckFailure: ALL_OLD`) | base + LSI1 | J per document · SC | ≈ 4-6 WCU |
| 006-G | processor commit (available) | after the S3 writes: `TransactWriteItems` [Update `DOC#` (`#status = :processing` → `available`, storage attributes, `REMOVE expiresAt`), Update `COUNTERS` `ADD storageBytesUsed :size` (`attribute_not_exists(storageBytesUsed) OR storageBytesUsed <= :quotaMinusSize`), per pet: ConditionCheck `META` (`ownerId = :sub AND #status <> :deleting`) + Put `PDOC#`]; on a pet check failure: re-read, drop the failing pets, retry once (or reject `pet_unavailable` when none is left and the document had pets); on the `COUNTERS` failure: reject `quota_exceeded` | base + LSI1 + GSI1 (none: `META` only checked) | J · SC | 1 pet ≈ (2 × 2 × 2) + 4 + 4 + 2 ≈ 18 WCU |
| 006-H | processor reject | `UpdateItem DOC#` (`#status = :processing` → `rejected`, `reason`, `expiresAt = now + 7 d`), then `writeNotification` (Put `NOTIF#`, Update `COUNTERS ADD unreadNotifications`; 004 pattern) | base + LSI1 | J · SC | ≈ 4 + 4 WCU |
| 006-I | usage | `GetItem COUNTERS` (EC, projection `storageBytesUsed`) + `CONFIG#app` (cached) | base | H · EC | 0.5 RCU |
| 006-J | view and download URLs | `GetItem DOC#` (SC, status `available`), presign locally | base | H · SC | 1 RCU |
| 006-K | patch metadata | `UpdateItem DOC#` (`#version = :v AND #status = :available`, `SET …`, `LSI1SK` when `docDate` changes, `ADD #version :one`, `ReturnValues ALL_NEW`, `ALL_OLD` on failure); with pet or display-field changes: `TransactWriteItems` [Update `DOC#`, Put/Delete/Update `PDOC#` per pet (≤ 10), per removed pet: Delete link pairs (from `Query LINK#DOC#<docId>#` before the transaction) + Update `REC#` `ADD docLinkCount -1`, ConditionCheck `META` active for added pets]; ≤ 100 items (≤ 10 pets, ≤ 20 links × 3) | base + LSI1 | L · SC | ≈ 6-40 WCU |
| 006-L | link | `loadOwnedPet` (SC); `TransactWriteItems` [ConditionCheck `META` (`ownerId = :sub AND #status = :active`), Update `REC#` `ADD docLinkCount :one` (`attribute_exists(PK) AND ownerId = :sub AND (attribute_not_exists(docLinkCount) OR docLinkCount < :max)`), Update `DOC#` `ADD linkCount :one` (+ `SET petIds = list_append(petIds, :pet)` when new) (`#status = :available AND (attribute_not_exists(linkCount) OR linkCount < :max)` + `NOT contains(petIds, :petId)` branch), Put `PDOC#` when the pet is new (`attribute_not_exists`), Put `LINK#REC#…` and Put `LINK#DOC#…` (`attribute_not_exists(PK)`)]; a cancellation on the two link puts only = already linked → 200 | base + LSI1 + LSI2 (REC copies) | M · SC | ≈ 4 + 3 × 2 × 2 + 4 + 2 + 2 + 2 ≈ 26 WCU (the `REC#` update writes 3 copies: base, LSI1, LSI2) |
| 006-M | unlink | `TransactWriteItems` [Delete `LINK#REC#…` (`attribute_exists(PK)`), Delete `LINK#DOC#…`, Update `REC#` `ADD docLinkCount -1` (`attribute_exists(PK)`), Update `DOC#` `ADD linkCount -1`]; a cancellation on the first delete = no link → 204 | base + LSI1 + LSI2 | M · SC | ≈ 20 WCU |
| 006-N | delete document (resumable, D9) | (1) `UpdateItem DOC#` → `deleting`, `deleteStep = links`, `REMOVE expiresAt` (`#version = :v`); (2) per pet: `Query LINK#DOC#<docId>#` → per link `TransactWriteItems` [Delete pair, Update `REC#` `ADD docLinkCount -1` (`attribute_exists(PK)`)]; `SET deleteStep = pets`; (3) `BatchWriteItem` Delete `PDOC#` per pet; `SET deleteStep = objects`; (4) S3 `DeleteObjects` (all keys of `documentS3Keys.all`, staging included); `SET deleteStep = item`; (5) `TransactWriteItems` [Delete `DOC#` (`#status = :deleting`), Update `COUNTERS ADD storageBytesUsed -:size`] | base + LSI1 + LSI2 | L · SC | ≈ 10 + 20 per link WCU |
| 006-O | contacts list | `Query LSI1 PK=USER#<sub>, begins_with(LSI1SK, 'CONTACT#')` (all pages, ≤ 100 items); emergency first in memory; `primaryForPetIds` from `Query GSI1 begins_with PET#` (projection `petId, primaryVetContactId, #status`) | LSI1 + GSI1 | H · EC | ≈ 2-10 + 0.5-1 GSI1 RCU |
| 006-P | contact create | `TransactWriteItems` [Put `CONTACT#` (`attribute_not_exists(PK)`), Update `COUNTERS ADD contactsCount :one` (`< :max`), per primary pet (≤ 20): Update `META` `SET primaryVetContactId` (`ownerId = :sub AND #status = :active`)] | base + LSI1 + GSI1 | L · SC | ≈ 8 + 6 per pet WCU, ≤ 1 GSI1 WCU per pet |
| 006-Q | contact patch / delete / primary vet | patch: `TransactWriteItems` [Update `CONTACT#` (`#version = :v`), pet set/clear as 006-P, clears conditioned on `primaryVetContactId = :cid`]; delete: `Query GSI1 begins_with PET#` (pets naming it) → clears → `TransactWriteItems` [Delete `CONTACT#` (`#version = :v`), Update `COUNTERS ADD contactsCount -1`]; primary vet route: `loadOwnedPet`, `GetItem CONTACT#` (SC), `UpdateItem META` | base + LSI1 + GSI1 | L · SC | ≈ 6-30 WCU |
| 006-R | record delete link clean-up (005-B step 0) | `Query PK=PET#<petId>, begins_with(SK, 'LINK#REC#<recordId>#')` (SC) → per link `TransactWriteItems` [Delete pair, Update `DOC#` `ADD linkCount -1` (`attribute_exists(PK)`)] | base + LSI1 | L · SC | ≈ 10 WCU per link |
| 006-S | pet purge unit `documents` | `Query PK=PET#<petId>, begins_with(SK, 'PDOC#')` (continuation token) → per document `GetItem DOC#` (SC): only this pet → delete flow of 006-N steps 2 to 5 (links of this pet are deleted by the later `partition` unit, but `linkCount` is irrelevant once the document is gone); shared → `TransactWriteItems` [Update `DOC#` `SET petIds = :remaining`, `ADD linkCount -:n` (n = this pet's links of the document, from `Query LINK#DOC#<docId>#`), Delete `PDOC#`] | base + LSI1 | J · SC | bounded per invocation (≈ 45 s budget, 003) |
| 006-T | record view documents and contact (005 AP-13 refined) | `Query PK=PET#<petId>, begins_with(SK, 'LINK#REC#<recordId>#')` (EC, ≤ 20) + `BatchGetItem` `DOC#` (≤ 20, projection `docId, title, docType, docDate, #status, pages`) + `GetItem CONTACT#` when `vetContactId` | base | H · EC | ≈ 1-3 RCU extra per record view; the timeline list (005 AP-11/12) is **unchanged** (no document read per item) |

AP-25 (global) is refined by 006-B/006-C/006-I, AP-26 by 006-E/006-L/006-M/006-T, AP-32 by 006-O/006-P/006-Q.

No `Scan`, no new index, no capacity change. **Reserved words** (plan D19): every expression uses `#placeholders`; unit tests call `expectAllCommandsSafe` and cover at least `status`, `reason`, `title`, `name`, `type`, `size`, `pages`, `version`, `count`, `email`, `phone`, `address`, `notes`.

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
- **Idempotency-Key** on `POST /v1/documents/uploads` (doc ids `#0` … `#9`) and `POST /v1/contacts`. **If-Match** `"v<version>"` on document and contact `PATCH` and `DELETE` (a `DELETE` on a document already `deleting` does not need it). `PUT /v1/pets/{petId}/primary-vet` is idempotent (last write wins).
- **Processor**: one attempt at a time per document (CL-04 takeover); S3 writes happen before the commit transaction; a failed commit deletes the vault objects it wrote (best effort; leftovers are removed by the delete flow when the user retries the upload or by the account purge, and never count toward the quota).

## 5. Processing details (`doc-processor/vault.ts`)

1. Parse the key with `parseDocumentStagingKey`; foreign key, env or bucket → ignored (003 filters).
2. `GetItem DOC#` (SC): missing, another owner or expired → delete the staging version, outcome `gone`.
3. Start (006-F); a fresh `processing` held by another attempt → throw (async retry).
4. `infected` / `error` → delete the staging version, reject (006-H) `infected` / `scan_error`, notify.
5. Read the staging object (`GetObject` with `VersionId`; the scan gate requires `scan-status=clean`).
6. `sniff` (magic bytes) → `unsupported_format` / `empty_file`.
7. PDF: `pdf.open` (password → `password_protected`, parse error → `corrupted`), `numPages > 20` → `too_many_pages`; render each page (longest edge 1,600 px) to WebP q80; original = the input bytes. Image: decode (HEIC → raw), `> 50 MP` → `image_too_large`, decode error → `corrupted`; sanitised original (same format, HEIC → JPEG q90, no metadata, oriented), page 1 = WebP longest edge 2,048 px. Thumbnail = page 1 at 256 px.
8. Put `original`, `pages/<n>.webp`, `thumb.webp` with `Tagging: scan-status=clean`, `ContentType` set; then commit (006-G); on `quota_exceeded` / `pet_unavailable` delete the written objects and reject.
9. Delete the staging version (permanent). Log `DocumentProcessed { outcome, pages, sizeBytes, durationMs }`.

Outcomes: `available`, `infected`, `scan_error`, `unsupported_format`, `empty_file`, `corrupted`, `password_protected`, `too_many_pages`, `image_too_large`, `quota_exceeded`, `pet_unavailable`, `gone`, `duplicate`.

## 6. TTL

`Document` uses the table's existing `expiresAt` TTL attribute: 1 day while `pending_upload` or `processing`, 7 days once `rejected`, none when `available` or `deleting`. A TTL deletion of a pending item leaves the staging object to the 31-day `uploads/` lifecycle (and the processor deletes it as `gone` if it arrives later). No TTL on `PDOC#`, `LINK#…`, `CONTACT#`.

## 7. Registry (`DATA_REGISTRY`) and GDPR flows

- No new entity type. `Document`: export as items **plus** the original files (`files` descriptor, §1; only items with `s3Key`); renditions are derived and not exported. `VetContact`, `PetDocumentLink`, `RecordDocumentLink`: exported as items (the export drops `LSI*`, `GSI*`, `stagingVersionId`, `deleteStep`, `processingStartedAt`).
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

## 10. Review (T002, dynamodb-data-modeler)

_To be filled by T002: verdict, dev capacity of 006-A with 10 files and of 006-G, the link transaction (006-L) against the `REC#` LSI copies, the pet list (006-C) without an index, the delete resume, the purge unit's interaction with the `partition` unit, the counters' drift risks (plan R-5), reserved words, and the amendments with their owner tasks._
