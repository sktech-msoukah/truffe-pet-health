# Data model: 007 AI import and review

Delta on the global data model v1.9 (`docs/architecture/data-model.md`). T002 (dynamodb-data-modeler) reviews this file and folds §9 into the global model as **v1.10**. No new table, index, stream or capacity change: dev keeps the fixed 25/25 provisioned total, prod stays on-demand.

## 1. Summary of changes

| Change | Where |
|---|---|
| Writers for the existing `Import`, `ImportFile`, `ImportPageResult`, `ExtractionProposal` (global §4.3) with the attributes of §2 | 007 |
| New entity type **`ReminderProposal`** `IMPORT#<importId>/RPROP#<reminderProposalId>` | `keys.ts`, registry |
| Writers for `AiQuotaUsage` (`USER#<sub>/QUOTA#<yyyy-mm>`) and `AiSpend` (`AISPEND#<yyyy-mm>/TOTAL`) | 007 (readers in 008) |
| `ConsentRecord` `docType = disc2`; `PROFILE.consents.disc2` | 007 |
| `HealthRecord.origin` additive: `confirmedBy`, `editedFields[]`, `sourcePage?` | 005 schema, 007 writer |
| `Document.origin.importId` (vault documents created from kept originals) | 006 schema additive |
| `MedicationCourse.doseSeries = 'deferred'` until the reminder proposal is accepted | 005 additive |
| S3 key family **`imports/<sub>/<importId>/<fileId>/{original, pages/<n>.webp}`** | buckets |
| `IMPEXP#` GSI2 key (global §4.3) **not written**: no scheduled expiry job; TTL + `isExpired` + S3 lifecycle instead | global §4.3 note |

`packages/shared/src/model/keys.ts` deltas:

```ts
keys.reminderProposal(importId, rpId)      // { PK: `IMPORT#${importId}`, SK: `RPROP#${rpId}` }
keys.importPageResult(importId, fileId, n) // SK `PAGE#${fileId}#${String(n).padStart(3,'0')}` (existing)
keys.extractionProposal(importId, groupId, recordType, proposalId) // existing shape PROP#<petGroup>#<recordType>#<id>
s3Keys.importStaging(sub, importId, fileId)   // `uploads/${sub}/imports/${importId}/${fileId}` (006 D24)
s3Keys.importOriginal(sub, importId, fileId)  // `imports/${sub}/${importId}/${fileId}/original`
s3Keys.importPage(sub, importId, fileId, n)   // `imports/${sub}/${importId}/${fileId}/pages/${n}.webp`
ttl.importDraft = 86_400                      // 1 day (CL-04)
ttl.unconfirmedImport = 30 * 86_400           // existing
ttl.confirmedImportChildren = 30 * 86_400     // after confirmedAt
ENTITY_TYPES += 'ReminderProposal'
```

## 2. Entities and keys

All in `truffe-pet-health-<env>-main`. `version` starts at 1; every update `ADD version 1` with a condition on the expected version where the client sent `If-Match`.

### 2.1 Import (`PK = IMPORT#<importId>`, `SK = META`)

| Attribute | Type | Notes |
|---|---|---|
| `entityType` | `Import` | |
| `ownerId` | sub | ownership check (404 otherwise) |
| `GSI1PK` / `GSI1SK` | `USER#<sub>` / `IMPORT#<createdAt>#<importId>` | AP-27 (list, dashboard, purge) |
| `target` | `{ kind: 'pet', petId } \| { kind: 'new_pet' }` | |
| `status` | `draft \| queued \| processing \| ready_for_review \| partially_completed \| failed \| confirming \| confirmed \| discarded` | |
| `reason?` | `all_files_failed \| too_many_pages \| upload_missing \| processing_timeout` | when `failed` |
| `fileCount`, `filesPending`, `pageCount` | number | `filesPending` decremented by preparation |
| `groups` | list ≤ 10 of `{ groupId, label, identity: { number?, name? }, assignment?: { kind: 'pet', petId } \| { kind: 'new_pet' }, matchedPetId?, mismatch?: { targetNumber, documentNumber, resolution?: 'assign_other' \| 'new_pet' \| 'confirm_correction' } }` | written by the worker, assignments by PATCH |
| `keepOriginals` | boolean | default true |
| `processor`, `modelId`, `configVersion`, `promptVersion` | string | pinned at submit (CL-31) |
| `quotaMonth` | `yyyy-mm` (owner time zone at submit) | `quotaReleased?: true` |
| `createdAt`, `submittedAt?`, `readyAt?`, `confirmedAt?`, `confirmedBy?`, `lastProgressAt` | ISO | |
| `workerRequestId?`, `leaseUntil?`, `continuation?` | | D2, D4 |
| `confirmProgress?` | `{ step, done, total }` | resumable confirm |
| `originalsJob?` | `{ invokedAt, status: 'pending' \| 'done' }` | |
| `expiresAt` | epoch s | draft: created + 1 d; submitted: created + 30 d; confirmed: removed; discarded: now + 1 d |
| `version` | number | |

### 2.2 ImportFile (`SK = FILE#<fileId>`)

| Attribute | Notes |
|---|---|
| `index` (0-9), `source` (`upload` \| `vault`), `docId?` (vault), `label?` (≤ 120, sanitised) |
| `declaredMime`, `declaredSize`, `mime?`, `sizeBytes?`, `sourceSha256?` (uploads after scan) |
| `pages?`, `pageSizes?` (`[[w,h], …]`) |
| `status` (`uploading \| checking \| queued \| processing \| done \| failed`), `reason?` (`malware_detected`, `scan_failed`, `password_protected`, `unsupported_format`, `corrupted`, `empty_file`, `image_too_large`, `too_many_pages`, `upload_missing`, `all_pages_failed`) |
| `stagingVersionId?` (fencing, 006 D25), `preparedAt?` |
| `expiresAt` (same as META; confirmed: confirmedAt + 30 d) |

### 2.3 ImportPageResult (`SK = PAGE#<fileId>#<page3>`)

| Attribute | Notes |
|---|---|
| `fileId`, `page` (1-based) |
| `outcome` (`done \| failed`), `failReason?` (`ai_unavailable`, `ai_timeout`, `ai_invalid_output`), `attempts` |
| `docType`, `section?`, `items` (validated, scrubbed CL-09/CL-10; owner pages: `items = []`, `ownerSectionIgnored = true`) |
| `usage` `{ inputTokens, outputTokens, cacheReadTokens, costMicroUsd }`, `modelId`, `promptVersion`, `extractedAt` |
| `expiresAt` |

Size 5-20 KB (global §12).

### 2.4 ExtractionProposal (`SK = PROP#<groupId>#<recordType>#<proposalId>`)

| Attribute | Notes |
|---|---|
| `groupId`, `recordType` (`identification`, `passport`, `rabies_vaccination`, `vaccination`, `antiparasitic`, `prescription`, `clinical_examination`) |
| `fields` map: `<name> → { value?, status, confidence?, sources: [{ fileId, page, box? }], requiresAck: boolean }` |
| `body?` (the mapped create body, recomputed on edit), `validationIssues?` |
| `duplicateOf?` `{ recordId, category, date }`, `duplicateAction` (`skip \| add \| merge`, default `skip` when `duplicateOf`) |
| `vetMatch?` `{ kind: 'match' \| 'candidates' \| 'none', contactIds[], chosenContactId?, createContact?: boolean, names }` |
| `decision` (`undecided \| accepted \| rejected`), `acknowledged` (string set), `edited` (map name → value), `decidedAt?` |
| results: `createdRecordId?`, `mergedInto?`, `createdPetId?`, `createdContactId?`, `skippedReason?` |
| `version`, `expiresAt` |

Size: 1-3 KB typical, 6 KB cap (validated before put).

### 2.5 ReminderProposal (new, `SK = RPROP#<reminderProposalId>`)

| Attribute | Notes |
|---|---|
| `kind` (`booster \| doses \| recurrence`), `action` (`create \| update`) |
| `petId`, `recordId`, `category`, `title`, `dueDate`, `leadDays[]`, `intervalDays?` / `intervalMonths?` |
| `existing?` `{ seriesId, occurrenceId, title, dueDate, version }` (FR-147) |
| `decision` (`undecided \| accepted \| declined`), `createdSeriesId?`, `decidedAt?`, `version` |
| `expiresAt` = confirmedAt + 30 d |

### 2.6 AiQuotaUsage (`PK = USER#<sub>`, `SK = QUOTA#<yyyy-mm>`)

`importsCounted` (reserve/release), `importsCommitted`, `pages`, `updatedAt`, `expiresAt` = end of month + 400 days. Exported: no (counter). Purged with the user partition.

### 2.7 AiSpend (`PK = AISPEND#<yyyy-mm>`, `SK = TOTAL`)

`spentMicroUsd`, `pages`, `byModel` map (`ADD byModel.#m :c`), `updatedAt`, `expiresAt` = month end + 400 days. Not user data (aggregate).

### 2.8 Item examples

```json
{ "PK": "IMPORT#01JH8Z3K6Q2W9V7R5T4N3M2P1A", "SK": "META", "entityType": "Import",
  "ownerId": "3f1c…", "GSI1PK": "USER#3f1c…", "GSI1SK": "IMPORT#2026-12-26T09:12:03.120Z#01JH8Z3K6Q2W9V7R5T4N3M2P1A",
  "target": { "kind": "pet", "petId": "01JF…" }, "status": "ready_for_review",
  "fileCount": 5, "filesPending": 0, "pageCount": 6,
  "groups": [ { "groupId": "g1", "label": "Pet 1 (chip …678)", "identity": { "number": "250269800000678" },
                "assignment": { "kind": "pet", "petId": "01JF…" }, "matchedPetId": "01JF…" } ],
  "keepOriginals": true, "processor": "fake", "modelId": "eu.amazon.nova-lite-v1:0",
  "configVersion": "c9a1e2", "promptVersion": "p1", "quotaMonth": "2026-12",
  "createdAt": "2026-12-26T09:12:03.120Z", "submittedAt": "2026-12-26T09:12:40.004Z",
  "readyAt": "2026-12-26T09:13:31.880Z", "lastProgressAt": "2026-12-26T09:13:31.880Z",
  "expiresAt": 1801646323, "version": 4 }

{ "PK": "IMPORT#01JH8Z…", "SK": "PROP#g1#rabies_vaccination#01JH90…", "entityType": "ExtractionProposal",
  "groupId": "g1", "recordType": "rabies_vaccination",
  "fields": {
    "product": { "value": "Rabisin", "status": "found", "confidence": "high", "sources": [ { "fileId": "01JH8Z…", "page": 1, "box": [0.112, 0.403, 0.388, 0.441] } ], "requiresAck": false },
    "batch":   { "status": "not_readable", "sources": [ { "fileId": "01JH8Z…", "page": 1 } ], "requiresAck": true },
    "date":    { "value": "2026-03-01", "status": "found", "confidence": "high", "sources": [ … ], "requiresAck": false },
    "validUntil": { "value": "2027-02-28", "status": "found", "confidence": "medium", "sources": [ … ], "requiresAck": false } },
  "duplicateOf": { "recordId": "01JG…", "category": "vaccination", "date": "2026-03-01" }, "duplicateAction": "skip",
  "decision": "undecided", "acknowledged": [], "edited": {}, "version": 1, "expiresAt": 1801646323 }
```

## 3. Access patterns (007-A …)

| ID | Pattern | Operation | Index | Notes |
|---|---|---|---|---|
| 007-A | List my imports, newest first | `Query GSI1PK = USER#<sub>, begins_with(GSI1SK, 'IMPORT#')`, `ScanIndexForward false`, limit 20 + signed cursor | GSI1 | AP-27; expired items filtered (`isExpired`) |
| 007-B | Pending imports for the dashboard | same query, limit 20, filter statuses in memory, keep 5 | GSI1 | CL-29 |
| 007-C | Import detail (META + FILE#) | `Query PK = IMPORT#<id>, SK BETWEEN 'FILE#' AND 'META'`, consistent | table | SK order is `FILE# < META < PAGE# < PROP# < RPROP#` |
| 007-D | Review data (META, FILE#, PROP#) | two consistent Queries: 007-C and `begins_with(SK,'PROP#')` | table | ≤ 1 MB |
| 007-E | Worker: pages to extract | `Query begins_with(SK,'PAGE#')` (checkpoints) + FILE# list | table | |
| 007-F | Proposal autosave | `UpdateItem PROP#…` with `version = :v` | table | FR-144 |
| 007-G | Pet match by number | `Query GSI1PK = USER#<sub>, begins_with(GSI1SK, 'CHIP#<normalised>#')` | GSI1 | AP-09 (003) |
| 007-H | Duplicate candidates | `Query PK = PET#<petId>, begins_with(LSI2SK, 'REC#<category>#<date>')` | LSI2 | AP-14 (005) |
| 007-I | Vet contacts for matching | `Query PK = USER#<sub>, begins_with(SK,'CONTACT#')` (≤ 100) | table | 006 |
| 007-J | Equivalent reminder (FR-147) | `Query PK = PET#<petId>, begins_with(LSI1SK, 'OCC#<pending>#…')` window ±7 d via the 004 helper `findPendingOccurrences(petId, category, from, to)` | LSI1 | 004 AP |
| 007-K | Quota reserve / release | `TransactWrite` META + `USER#<sub>/QUOTA#<m>` | table | D22 |
| 007-L | Spend add / guard read | `UpdateItem AISPEND#<m>/TOTAL ADD`, `GetItem` (eventual, cached 60 s) | table | |
| 007-M | Reminder proposals | `Query begins_with(SK,'RPROP#')` | table | |
| 007-N | Purge (account) | existing: GSI1 `IMPORT#` → `Query PK = IMPORT#<id>` → batch delete, META last | GSI1, table | global §11 |
| 007-O | DISC-2 check | `GetItem USER#<sub>/PROFILE` consistent (projection `consents.disc2`) | table | |

## 4. Transactions and conflicts

- **Create**: `TransactWrite` META (`attribute_not_exists(PK)`) + up to 10 FILE# puts (11 items). Replay: META exists with the same `ownerId` and same idempotency hash → 200 replay.
- **Submit**: D22 (META `status = draft` → `queued`, QUOTA reserve with `importsCounted < :limit`). Returned `ALL_NEW`-equivalent: a follow-up `GetItem` consistent reads `filesPending` (a transaction returns no values), then the trigger rule of D1 is applied with a conditional `UpdateItem SET triggeredAt` (`attribute_not_exists(triggeredAt) AND status = queued AND filesPending = 0`) so exactly one writer invokes the worker.
- **Preparation**: `TransactWrite` FILE# update (fenced on `status = checking` and `stagingVersionId`) + META `ADD filesPending -1, pageCount :n` (condition `status IN (draft, queued)`; a discarded/expired import fails the condition → outcome `gone`, staging and outputs deleted). Then the same `triggeredAt` conditional update.
- **Worker claim**: D2. **Finalise**: `TransactWrite` META status + QUOTA (`ADD importsCommitted 1, pages :n` or `ADD importsCounted -1` with `quotaReleased` set), condition `status = processing AND workerRequestId = :rid`.
- **Proposals write**: `BatchWriteItem` (25 per call, unprocessed retry with backoff, max 8 tries). Proposals are recomputed only by the worker; group assignment re-runs duplicates and writes changed proposals one by one with their `version`.
- **Discard**: META `status → discarded` (condition `status NOT IN (confirming, confirmed)` + `version`), then delete children (`BatchWriteItem`) and S3 objects (deterministic keys from FILE#).
- **Confirm**: global §9 algorithm, adapted: (1) `UpdateItem META status → confirming` (condition status in ready/partial and `version`) or resume when `confirming`; (2) per proposal: target writes through 003/005/006 services (each idempotent by deterministic id) then `UpdateItem PROP# SET createdRecordId …` (condition `attribute_not_exists(createdRecordId)`); (3) `TransactWrite` META `confirmed` + RPROP# puts (≤ 24 per transaction, chunks), then children `expiresAt` updates (batch, best effort, retried by the originals job).
- **Record ids** at confirm: `createRecord` with `idempotencyKey = 'imp-' + importId + '-' + proposalId` (`recordId = idFromKey(sub, 'record', key)` in 005), so two confirms converge (FR-214).
- **Conflicts**: `VERSION_CONFLICT` on PROP#/META patches returns the current view; confirm vs. patch: patches are refused 409 `RESOURCE_READ_ONLY { reason: 'import_confirming' }` once `confirming`.

## 5. Processing details

- **Page renditions**: WebP q85, longest edge 1,568 px (no upscaling), sRGB, no metadata. Vault sources use the existing 006 page renditions.
- **Box normalisation**: `[x0, y0, x1, y1]` in [0, 1] relative to the rendition sent to the model, 3 decimals.
- **Normalised identification number**: 003 `normalisedNumber` (digits only for ISO 11784 chips, uppercase alnum for tattoos).
- **Product / batch normalisation** for duplicates: NFKD, remove diacritics, uppercase, strip spaces and `-./`.

## 6. TTL

| Item | `expiresAt` |
|---|---|
| META draft | createdAt + 1 d |
| META submitted (any non-terminal or failed) | createdAt + 30 d |
| META confirmed | removed (history) |
| META discarded | now + 1 d |
| FILE#, PAGE#, PROP# before confirm | createdAt + 30 d |
| FILE#, PAGE#, PROP#, RPROP# after confirm | confirmedAt + 30 d |
| QUOTA#, AISPEND# | month end + 400 d |

Every read path applies `isExpired(item, now)` (TTL deletion lags up to 48 h).

S3: `uploads/` 31-day lifecycle (existing), `imports/` 30-day lifecycle (new), deletions on preparation, discard and the originals job.

## 7. Registry (`DATA_REGISTRY`)

| Entity | exported | purge |
|---|---|---|
| Import | yes (metadata projection: importId, status, createdAt, submittedAt, confirmedAt, target, processor, modelId, pageCount, fileCount, keepOriginals) | GSI1 `IMPORT#` → Query `IMPORT#<id>`, META last; S3 `uploads/<sub>/` + **`imports/<sub>/`** |
| ImportFile, ImportPageResult, ExtractionProposal | no | with the import partition |
| **ReminderProposal** | no | with the import partition |
| AiQuotaUsage | no | user partition |
| AiSpend | n/a (aggregate) | not purged (no personal data) |

## 8. Cross-slice contracts

- 003: `createPet(sub, body, { idempotencyKey })`, `updateIdentification(sub, petId, patch, { expectedVersion })`, `upsertPassport(...)`, `normalisedNumber`.
- 004: `writeNotification`, `findPendingOccurrences`, series create/edit helpers, `notify.defaultLeadDays`.
- 005: `createRecord({ sub, petId, idempotencyKey, body, now }, extensions)`, `RecordCreateExtensions.deferDoseSeries` (new, default false), `createCourseDoseSeries(sub, petId, courseId, { idempotencyKey })` (exposed), `OriginSchema` additive.
- 006: `matchVetContact`, `createContact(..., { idempotencyKey })`, vault pipeline functions (`renderVaultDocument`, `commitAvailableDocument`), link pair writer with `page`, `scanRejectionKind`.

## 9. Global data model v1.10 (for T002)

T002 adds to `docs/architecture/data-model.md`:

> Changes in 1.10 (T002, slice 007, 2026-12-26): `ReminderProposal` entity (`IMPORT#<id>/RPROP#<id>`); Import attributes finalised (§2.1 of the 007 data model); `IMPEXP#` GSI2 key dropped (no expiry job: TTL + `isExpired` + `imports/` lifecycle); AiQuotaUsage and AiSpend writers in 007; confirm algorithm (§9) uses `createRecord` keys `imp-<importId>-<proposalId>` (replaces the base32(sha256) record id rule); new S3 key family `imports/<sub>/<importId>/<fileId>/…` with a 30-day lifecycle; purge prefix list gains `imports/<sub>/`; access patterns 007-A to 007-O.

## 10. Review (T002)

_To be filled by dynamodb-data-modeler: key review, hot-partition check for `AISPEND#<month>` (≤ 1 write per worker run; prod month 12 ≈ 2,000 writes a month, fine), dev write burst check (§4 batching vs. 8 WCU), item size check (PROP# 6 KB cap, META with 10 groups ≤ 8 KB), confirm transaction sizes, and the decision on the `IMPEXP#` drop._
