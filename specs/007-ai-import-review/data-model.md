# Data model: 007 AI import and review

Delta on the global data model v1.9 (`docs/architecture/data-model.md`). T002 (dynamodb-data-modeler) reviews this file and folds §9 into the global model as **v1.10**. No new table, index, stream or capacity change: dev keeps the fixed 25/25 provisioned total, prod stays on-demand.

> **Reviewed by T002 (2026-12-26), v1.1 of this file.** Amendments are inline and marked **(T002)**; the review and the reasons are in §10, and the items other tasks must apply are in §10.9. Global data model **v1.10** is written.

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
| **(T002)** `gsi2.importExpiry` kept in `keys.ts` but marked `@deprecated` (unused, like `gsi2.appointmentDue`); no 007 code imports it | `keys.ts` (T003) |
| **(T002)** `AiSpend.byModel` map replaced by flat per-model attributes (§2.7: `ADD` on a path inside a map that does not exist yet fails) | 007 writer |
| **(T002)** Invariant **"no child outlives its `META`"**: every `FILE#`/`PAGE#`/`PROP#`/`RPROP#` expires at or before its `META` (a `META` without TTL outlives everything), so the account purge always reaches every child through GSI1 (§6) | 007 |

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

**(T002) Which writes bump `META.version`**: only changes the client can see as a new state: submit, PATCH (groups, resolutions, `keepOriginals`), accept-remaining, discard, retry, the confirm transitions, and the worker's **finalise** (status change). The system bookkeeping writes do **not** bump it: preparation (`filesPending`, `pageCount`), the trigger (`triggeredAt`), the worker claim, lease, progress (`lastProgressAt`, `continuation`), `confirmProgress` and `originalsJob`. Otherwise a `PATCH keepOriginals` or a discard sent while files are being prepared would get a 409 on almost every try. `PROP#.version` is bumped by every proposal patch, by the worker's duplicate refresh and by the confirm claim (§4).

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
| `groups` | list ≤ 10 of `{ groupId, label, identity: { number?, name? }, assignment?: { kind: 'pet', petId } \| { kind: 'new_pet' }, matchedPetId?, mismatch?: { targetNumber, documentNumber, resolution?: 'assign_other' \| 'new_pet' \| 'confirm_correction' } }` | written by the worker, assignments by PATCH. **(T002)** ≤ 11 entries (10 identity groups + the "Unassigned pages" group `gu`, CL-14); `label` is **not stored**: it is derived at read from the group's position and `identity` ("Pet 1 (chip …678)", "Pet 1 (Rex)", "Unassigned pages") so META stays small (it is copied to GSI1, projection ALL); `identity.name` ≤ 120 characters, `identity.number` the 003 normalised form |
| `keepOriginals` | boolean | default true |
| `processor`, `modelId`, `configVersion`, `promptVersion` | string | pinned at submit (CL-31) |
| `quotaMonth` | `yyyy-mm` (owner time zone at submit) | `quotaReleased?: true`. **(T002)** `quotaMonth` is the month of the **current** reservation: a retry re-reserves on the retry month and rewrites it (§4) |
| **(T002)** `quotaCommitted?` | `true` | set by the first successful finalise with `ADD importsCommitted 1`; a later finalise (after a retry of a `partially_completed` import) adds only the new pages (§4) |
| **(T002)** `requestHash` | hex | SHA-256 of the canonical create body (`target`, files' `mime`/`sizeBytes`/`label`, `vaultDocIds`); a create replay with another body answers 409 `{ reason: 'idempotency_key_reused' }` (the 006 `documents/uploads.ts` rule, §4) |
| **(T002)** `triggeredAt?` | ISO | the one-shot worker trigger (D1, §4); removed by retry |
| `createdAt`, `submittedAt?`, `readyAt?`, `confirmedAt?`, `confirmedBy?`, `lastProgressAt` | ISO | |
| `workerRequestId?`, `leaseUntil?`, `continuation?` | | D2, D4. **(T002)** `continuation` = number of the latest continuation invoked (0-3, absent = 0); the claim condition uses it (§4); removed by retry |
| `confirmProgress?` | `{ step, done, total }` | resumable confirm |
| `originalsJob?` | `{ invokedAt, status: 'pending' \| 'done' }` | |
| **(T002)** `discardStep?` | `children` \| `done` | resumable discard (§4) |
| `expiresAt` | epoch s | draft: created + 1 d; submitted: created + 30 d; confirmed: removed; discarded: now + 1 d **(T002) set only after the children are deleted** (§4, §6) |
| `version` | number | **(T002)** see the bump rule above |

**(T002) Size**: ≈ 1.2-2 KB with 1-2 groups; worst ≈ 10-12 KB (11 groups with 120-character four-byte names, the mismatch blocks, every optional attribute). Each `META` write also rewrites its GSI1 copy, so system writes are kept few (one progress update per page batch, not per page).

### 2.2 ImportFile (`SK = FILE#<fileId>`)

| Attribute | Notes |
|---|---|
| `index` (0-9), `source` (`upload` \| `vault`), `docId?` (vault), `label?` (≤ 120, sanitised) |
| `declaredMime`, `declaredSize`, `mime?`, `sizeBytes?`, `sourceSha256?` (uploads after scan) |
| `pages?`, `pageSizes?` (`[[w,h], …]`) |
| `status` (`uploading \| checking \| queued \| processing \| done \| failed`), `reason?` (`malware_detected`, `scan_failed`, `password_protected`, `unsupported_format`, `corrupted`, `empty_file`, `image_too_large`, `too_many_pages`, `upload_missing`, `all_pages_failed`) |
| `stagingVersionId?` (fencing, 006 D25), `preparedAt?` |
| `expiresAt` (same as META; confirmed: confirmedAt + 30 d) |

**(T002)** `expiresAt` follows `META` exactly: created + 1 d while the import is a draft, rewritten to created + 30 d **by the submit transaction** (§4), confirmedAt + 30 d at confirm (≤ 10 small items, so the originals job and its retries always find them). Size ≈ 0.5-1 KB (`label` ≤ 120 characters, ≤ 20 `pageSizes`).

### 2.3 ImportPageResult (`SK = PAGE#<fileId>#<page3>`)

| Attribute | Notes |
|---|---|
| `fileId`, `page` (1-based) |
| `outcome` (`done \| failed`), `failReason?` (`ai_unavailable`, `ai_timeout`, `ai_invalid_output`), `attempts` |
| `docType`, `section?`, `items` (validated, scrubbed CL-09/CL-10; owner pages: `items = []`, `ownerSectionIgnored = true`) |
| `usage` `{ inputTokens, outputTokens, cacheReadTokens, costMicroUsd }`, `modelId`, `promptVersion`, `extractedAt` |
| `expiresAt` |

Size 5-20 KB (global §12).

**(T002)** 20 KB is typical-high, not a bound: 12 items × up to 10 fields × (120 characters of a 3-byte script + status, confidence, box) reach ≈ 50 KB, and `dosageText` can be 500 characters. Guard: the worker computes the marshalled size before the put and fails the page `ai_invalid_output` above **64 KB** (never reached by Latin-script pages; it keeps a single page write ≤ 64 WCU). Typical 3-8 KB. Written with a plain `PutItem` (not in a transaction: half the WCU), overwritten only by a re-extraction of the same page (retry of a `failed` page). `expiresAt` = the import's `createdAt + 30 d` and **not rewritten at confirm** (§6).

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
| **(T002)** `confirmState?` (`writing` \| `done`), set by the confirm claim (§4); results above are written with `confirmState = done` |

Size: 1-3 KB typical, 6 KB cap (validated before put).

**(T002) Amendments to keep the cap reachable**:
- `body` is **not stored**: it is a pure function of `fields` + `edited` + `duplicateAction` + `vetMatch` (`mapping.ts`), recomputed on read, on accept and at confirm. Storing it would double the item for no read saving.
- `sources` ≤ **5 per field** (the merge keeps the highest-confidence sources first, then the lowest file index and page); `validationIssues` ≤ 20.
- `acknowledged` is a **list** of field names (DynamoDB type `L`, deduplicated in code), not a string set: a string set cannot be empty, and the item is created with no acknowledgement.
- `edited` keys and `acknowledged` entries are validated against the field names of the record type before they are used in an expression (they are always passed through `ExpressionAttributeNames`).
- At most **200 proposals per import** (AP-28): the aggregation stops adding proposals at 200 and marks the import `partially_completed` with the remaining pages `ai_invalid_output` (never reached in practice: 30 pages × 12 items, merged).
- Worst case for the review read (007-D): 200 × 6 KB = 1.2 MB → the repository loops on `LastEvaluatedKey` (2 pages); typical 20-60 × 2 KB = 40-120 KB.

### 2.5 ReminderProposal (new, `SK = RPROP#<reminderProposalId>`)

| Attribute | Notes |
|---|---|
| `kind` (`booster \| doses \| recurrence`), `action` (`create \| update`) |
| `petId`, `recordId`, `category`, `title`, `dueDate`, `leadDays[]`, `intervalDays?` / `intervalMonths?` |
| `existing?` `{ seriesId, occurrenceId, title, dueDate, version }` (FR-147) |
| `decision` (`undecided \| accepted \| declined`), `createdSeriesId?`, `decidedAt?`, `version` |
| `expiresAt` = confirmedAt + 30 d |

**(T002)** Written in the confirm's last step by `BatchWriteItem` before `META → confirmed` (no transaction needed, §4). ≤ 1 per created record (≤ 200), ≈ 0.5-1 KB each. `existing.title` ≤ 120 characters. Never exported.

### 2.6 AiQuotaUsage (`PK = USER#<sub>`, `SK = QUOTA#<yyyy-mm>`)

`importsCounted` (reserve/release), `importsCommitted`, `pages`, `updatedAt`, `expiresAt` = end of month + 400 days. Exported: no (counter). Purged with the user partition.

**(T002)** Every writer sets `expiresAt = if_not_exists(expiresAt, :monthEndPlus400d)` and `updatedAt` in the same `UpdateItem` (the first write of a month creates the item). Release: `ADD importsCounted :minusOne` **without a condition**: it runs inside the status transaction, and a failing `QUOTA` condition would cancel the status change too. After a support reset (`SET importsCounted = 0`, AP-45b) a later release can leave −1; every reader clamps at 0 and the reserve condition `importsCounted < :limit` stays correct. ≈ 150 bytes.

### 2.7 AiSpend (`PK = AISPEND#<yyyy-mm>`, `SK = TOTAL`)

`spentMicroUsd`, `pages`, `byModel` map (`ADD byModel.#m :c`), `updatedAt`, `expiresAt` = month end + 400 days. Not user data (aggregate).

**(T002) Amended: no `byModel` map.** `ADD byModel.#m :c` fails with a `ValidationException` when `byModel` does not exist yet (the first run of a month), and `SET byModel = if_not_exists(...)` cannot be combined with an `ADD` on a child path in the same expression (overlapping paths). Per-model totals are **flat top-level attributes**: `ADD spentMicroUsd :c, pages :n, #mUsd :c, #mPages :n SET updatedAt = :now, expiresAt = if_not_exists(expiresAt, :e)` with `#mUsd = 'usd:<modelId>'` and `#mPages = 'pages:<modelId>'` (names always aliased; `<modelId>` comes from the pinned `META.modelId`, one of `ai.allowedModels`, so ≤ 5 pairs). 008 reads them by the `usd:` / `pages:` prefixes. One write per worker **run** (D18), with the run's totals; the fake extractor adds 0 and still writes nothing when the run made no real call (skip the update when `pagesBilled = 0`). ≈ 200-400 bytes.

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
  "expiresAt": 1800868323, "version": 4 }

{ "PK": "IMPORT#01JH8Z…", "SK": "PROP#g1#rabies_vaccination#01JH90…", "entityType": "ExtractionProposal",
  "groupId": "g1", "recordType": "rabies_vaccination",
  "fields": {
    "product": { "value": "Rabisin", "status": "found", "confidence": "high", "sources": [ { "fileId": "01JH8Z…", "page": 1, "box": [0.112, 0.403, 0.388, 0.441] } ], "requiresAck": false },
    "batch":   { "status": "not_readable", "sources": [ { "fileId": "01JH8Z…", "page": 1 } ], "requiresAck": true },
    "date":    { "value": "2026-03-01", "status": "found", "confidence": "high", "sources": [ … ], "requiresAck": false },
    "validUntil": { "value": "2027-02-28", "status": "found", "confidence": "medium", "sources": [ … ], "requiresAck": false } },
  "duplicateOf": { "recordId": "01JG…", "category": "vaccination", "date": "2026-03-01" }, "duplicateAction": "skip",
  "decision": "undecided", "acknowledged": [], "edited": {}, "version": 1, "expiresAt": 1800868323 }
```

(T002) The `META` example above shows no `groups[].label` in storage once T013 applies §2.1 (the label is derived at read); the API view still returns `label`. Additional examples:

```json
{ "PK": "IMPORT#01JH8Z…", "SK": "RPROP#01JH95…", "entityType": "ReminderProposal",
  "kind": "booster", "action": "create", "petId": "01JF…", "recordId": "01JH9A…", "category": "vaccination",
  "title": "Rabies booster", "dueDate": "2027-02-28", "leadDays": [60, 30, 7],
  "decision": "undecided", "version": 1, "expiresAt": 1800871200 }

{ "PK": "USER#3f1c…", "SK": "QUOTA#2026-12", "entityType": "AiQuotaUsage",
  "importsCounted": 3, "importsCommitted": 2, "pages": 14,
  "updatedAt": "2026-12-26T09:13:31.880Z", "expiresAt": 1833321600 }

{ "PK": "AISPEND#2026-12", "SK": "TOTAL", "entityType": "AiSpend",
  "spentMicroUsd": 18450, "pages": 41,
  "usd:eu.amazon.nova-lite-v1:0": 18450, "pages:eu.amazon.nova-lite-v1:0": 41,
  "updatedAt": "2026-12-26T09:13:31.880Z", "expiresAt": 1833321600 }
```

## 3. Access patterns (007-A …)

| ID | Pattern | Operation | Index | Notes |
|---|---|---|---|---|
| 007-A | List my imports, newest first | `Query GSI1PK = USER#<sub>, begins_with(GSI1SK, 'IMPORT#')`, `ScanIndexForward false`, limit 20 + signed cursor | GSI1 | AP-27; expired items filtered (`isExpired`) |
| 007-B | Pending imports for the dashboard | same query, limit 20, filter statuses in memory, keep 5 | GSI1 | CL-29 |
| 007-C | Import detail (META + FILE#) | `Query PK = IMPORT#<id>, SK BETWEEN 'FILE#' AND 'META'`, consistent | table | SK order is `FILE# < META < PAGE# < PROP# < RPROP#` |
| 007-D | Review data (META, FILE#, PROP#) | two consistent Queries: 007-C and `begins_with(SK,'PROP#')` | table | ≤ 1 MB. **(T002)** the `PROP#` query loops on `LastEvaluatedKey` (≤ 200 × 6 KB = 1.2 MB worst, 2 pages); never one Query over `FILE#`..`PROP#~` (it would read every `PAGE#`, up to 30 × 20 KB). Typical ≈ 10-30 SC RCU |
| 007-E | Worker: pages to extract | `Query begins_with(SK,'PAGE#')` (checkpoints) + FILE# list | table | **(T002)** `ProjectionExpression` `SK, outcome, attempts` on the checkpoint query does not lower the RCU (charged on item size): read it once per run, not per batch; ≈ 30 × 5 KB = 150 KB = 38 SC RCU worst per run |
| 007-F | Proposal autosave | `UpdateItem PROP#…` with `version = :v` | table | FR-144 |
| 007-G | Pet match by number | `Query GSI1PK = USER#<sub>, begins_with(GSI1SK, 'CHIP#<normalised>#')` | GSI1 | AP-09 (003) |
| 007-H | Duplicate candidates | `Query PK = PET#<petId>, begins_with(LSI2SK, 'REC#<category>#<date>')` | LSI2 | AP-14 (005) |
| 007-I | Vet contacts for matching | `Query PK = USER#<sub>, begins_with(SK,'CONTACT#')` (≤ 100) | table | 006 |
| 007-J | Equivalent reminder (FR-147) | `Query PK = PET#<petId>, begins_with(LSI1SK, 'OCC#<pending>#…')` window ±7 d via the 004 helper `findPendingOccurrences(petId, category, from, to)` | LSI1 | 004 AP. **(T002) corrected key condition**: `LSI1SK` of an occurrence is `OCC#<dueLocal>#<seriesId>#<seq6>` (no state segment), so the query is `LSI1SK BETWEEN 'OCC#<date − 7 d>' AND 'OCC#<date + 7 d>~'` with `FilterExpression #state = :pending`, then the series' `category` from a `BatchGetItem` of the `RSER#` hits (≤ 20) or the pet's `RSER#` list; materialised occurrences only, plus the projected next occurrence of each active series of that category (`expandSeries`), as the helper already does. SC allowed (LSI) |
| 007-K | Quota reserve / release | `TransactWrite` META + `USER#<sub>/QUOTA#<m>` | table | D22 |
| 007-L | Spend add / guard read | `UpdateItem AISPEND#<m>/TOTAL ADD`, `GetItem` (eventual, cached 60 s) | table | |
| 007-M | Reminder proposals | `Query begins_with(SK,'RPROP#')` | table | |
| 007-N | Purge (account) | existing: GSI1 `IMPORT#` → `Query PK = IMPORT#<id>` → batch delete, META last | GSI1, table | global §11 |
| 007-O | DISC-2 check | `GetItem USER#<sub>/PROFILE` consistent (projection `consents.disc2`) | table | |
| **007-P (T002)** | Submit: missing uploads | one `ListObjectsV2` with `Prefix = uploads/<sub>/imports/<importId>/` (≤ 10 keys, S3 not DynamoDB; `HeadObject` cannot be used: the clean-only read gate denies `s3:GetObject` on unscanned `uploads/*` objects, so a present but unscanned file would look missing), compared with the `FILE#` items still `uploading`, then the submit transaction (§4) | S3 + table | closes the "never uploaded" hole (§10.4) |
| **007-Q (T002)** | Trigger | `UpdateItem META SET triggeredAt` with `attribute_not_exists(triggeredAt) AND #status = :queued AND filesPending = :zero` | table | D1; no prior `GetItem` |
| **007-R (T002)** | Worker claim, progress, post-batch check | claim `UpdateItem` (§4); after each batch of child writes `GetItem META` SC (projection `#status, workerRequestId, continuation`) | table | D2, D4; 1 RCU per batch |
| **007-S (T002)** | Stale proposals after a re-run | `Query begins_with(SK,'PROP#')` projection `SK`, delete the keys not in the new set (`BatchWriteItem`) | table | §4 |
| **007-T (T002)** | Discard | `UpdateItem META` → `discarded`, `Query PK = IMPORT#<id>` (SC, all pages) → `BatchWriteItem` deletes (META excluded), S3 deletes, `UpdateItem META SET expiresAt, discardStep = done` | table + S3 | §4 |
| **007-U (T002)** | Confirm claim and results | per proposal `UpdateItem PROP# SET confirmState = writing` (`#version = :v AND #decision = :d`), then the target write, then `SET createdRecordId …, confirmState = done` | table | §4 |
| **007-V (T002)** | Reminder proposal decision | `UpdateItem RPROP#` (`#version = :v AND #decision = :undecided`), series write through 004/005 with deterministic ids | table | CL-28 |
| **007-W (T002)** | Page URLs, originals job | `GetItem FILE#` SC (page URLs, one file); `Query begins_with(SK,'FILE#')` SC (originals job) | table | D14, D19 |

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

### 4.1 Amended operations (T002)

These replace the bullets above where they differ. Item counts are per call; WCU are dev provisioned units (transactional writes cost 2 WCU per KB per item; every `META` write also rewrites its GSI1 copy).

1. **Create (T002)**. `importId = idFromKey(sub, 'import', key)`. `TransactWriteItems` [Put `META` (`attribute_not_exists(PK)`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put ≤ 10 `FILE#` (`attribute_not_exists(PK)`)] = **≤ 11 items** (no pet `ConditionCheck`: nothing outside the import partition is written before confirm, and the target is re-checked at submit and confirm). Cancellation on `META` (read through `ddb-errors.ts`): same `ownerId`, same `requestHash` and not `isExpired` → 200 replay (`Idempotent-Replay: true`, presigned POSTs re-signed for files still `uploading`); same owner and another hash, **or an expired `META` not yet removed by TTL** → 409 `{ reason: 'idempotency_key_reused' }` (the client makes a new key); another owner cannot happen (the id is derived from the `sub`) and answers 404. Cost ≈ 24 base + 2-4 GSI1 WCU.
2. **Submit (T002)**. Before the transaction, one `ListObjectsV2` on `uploads/<sub>/imports/<importId>/` (007-P; needs `s3:ListBucket` with an `s3:prefix` condition, see §10.9) tells which upload `FILE#` still `uploading` has no object. Then `TransactWriteItems` [Update `META` (`#status = :draft AND #version = :v` → `queued`, `submittedAt`, pins, `quotaMonth`, `expiresAt = createdAt + 30 d`, `ADD filesPending :minusMissing`, `ADD #version :one`), Update `QUOTA#<month>` (`ADD importsCounted :one SET expiresAt = if_not_exists(…)`, `attribute_not_exists(importsCounted) OR importsCounted < :limit`), Update each `FILE#` (`SET expiresAt = createdAt + 30 d`; files whose object is missing also `#status = :failed, reason = upload_missing`, condition `#status = :uploading`)] = **≤ 12 items**. A file whose object exists but whose scan event has not arrived stays `uploading` and is decremented by preparation as before. If every file is missing → the same transaction ends the import `failed: upload_missing` with no quota reservation. Then the trigger (step 4). Replay (Idempotency-Key, Powertools) returns the stored response. Cost ≈ 26-30 base + 2-4 GSI1 WCU.
3. **Preparation (T002)**: unchanged (`TransactWriteItems` [Update `FILE#` fenced, Update `META` `ADD filesPending :minusOne, pageCount :n`, condition `#status IN (:draft, :queued)`], 2 items, **no `version` bump**), then step 4. A file that fails preparation also decrements `filesPending` (same transaction, `pageCount` unchanged), otherwise the import never triggers.
4. **Trigger (T002, D1)**: each writer that may have made `filesPending = 0` (submit, every preparation) runs `UpdateItem META SET triggeredAt = :now` with `attribute_not_exists(triggeredAt) AND #status = :queued AND filesPending = :zero` **directly** (no `GetItem` first: the condition is evaluated on the committed item, so the later of the two committed writers always passes and the earlier one fails harmlessly). Success → `InvokeCommand` `Event`; `ConditionalCheckFailedException` → no-op. A failed invoke (throttle) is retried by the SDK; if it still fails the handler logs `ImportTriggerFailed` and the import goes stale (D20) and is recoverable by retry. Exactly one successful trigger per queued phase; retry `REMOVE triggeredAt` and re-triggers itself.
5. **Worker claim (T002, D2 + D4)**: `UpdateItem META SET #status = :processing, workerRequestId = :rid, leaseUntil = :now + 16 min, lastProgressAt = :now, continuation = :c` with `(#status = :queued OR (#status = :processing AND (leaseUntil < :now OR workerRequestId = :rid))) AND (attribute_not_exists(continuation) OR continuation <= :c)` (`:c` = the run's continuation number, 0 for the first run). The second clause stops a late Lambda retry of an **older** run (continuation `c` lower than the stored one) from claiming next to its own continuation; the continuation run writes `continuation = n + 1` in the same update that releases the lease (`leaseUntil = :now`) **before** it invokes itself. No `version` bump. A failed claim ends the run quietly (D2).
6. **Child writes and the discard race (T002)**: `PAGE#` items are plain `PutItem`s (3 in flight, D3), proposals `BatchWriteItem` (step 8). **After each batch of child writes** the worker reads `META` (`GetItem` SC, ≈ 1 RCU) and stops when `#status ≠ processing` or `workerRequestId ≠ :rid`; when the status is `discarded` it first deletes the children it wrote in that batch. With the discard order of step 10 (tombstone first, then a consistent query of the children), every child is deleted by one of the two: a child written before the discard's query is found by it; a child written after it is seen by the worker's re-read (written before the read, read after the tombstone). Progress: one `UpdateItem META SET lastProgressAt` per page batch (`workerRequestId = :rid`), no `version` bump.
7. **Finalise (T002, D22)**: `TransactWriteItems` [Update `META` (status, `readyAt`, `groups`, `ADD #version :one`, `REMOVE leaseUntil`; condition `#status = :processing AND workerRequestId = :rid`), Update `QUOTA#<META.quotaMonth>`] = 2 items:
   - `ready_for_review` / `partially_completed`, first time (`quotaCommitted` absent): `QUOTA ADD importsCommitted :one, pages :n`, `META SET quotaCommitted = :true` (+ condition `attribute_not_exists(quotaCommitted)`);
   - same, after a retry (`quotaCommitted` present): `QUOTA ADD pages :nNew` only;
   - `failed`, reservation held (`quotaReleased` absent and the import was not committed): `QUOTA ADD importsCounted :minusOne` (no condition on `QUOTA`, §2.6), `META SET quotaReleased = :true` (+ `attribute_not_exists(quotaReleased)`);
   - `failed` after a committed run cannot happen (the done pages keep the import `partially_completed`).
   A Lambda retry of the same run after a committed finalise fails the `#status = :processing` condition: idempotent. Cost ≈ 8-14 base + 3-12 GSI1 WCU.
8. **Proposals write (T002)**: `BatchWriteItem` 25 puts per call, **sequential** calls (no parallel batches), `UnprocessedItems` retried with exponential backoff (base 100 ms, factor 2, cap 5 s, full jitter, max 8 tries ≈ 20 s); still unprocessed → the run throws (Lambda async retry, same `rid`; every put is a deterministic overwrite, so a re-run converges). Before writing, a re-run (retry of a `partially_completed` import, or a Lambda retry) lists the existing `PROP#` keys (007-S) and deletes those not in the new set, because merged proposals take the id of their first source and a newly extracted page can change it. Group assignment (PATCH): the duplicate refresh of a group's proposals is one `UpdateItem` per changed proposal (`SET duplicateOf, duplicateAction, vetMatch ADD #version :one`, condition `#version = :v AND #decision = :undecided`); a proposal already decided is reset to `undecided` with its `duplicateAction` recomputed only when its `duplicateOf` changed (the user sees it in the review list); a version conflict re-reads once.
9. **Retry (T002, CL-26)**: from `failed` (stored, or derived and stored in the same call): `TransactWriteItems` [Update `META` (`#status = :failed AND #version = :v` → `queued`, `REMOVE quotaReleased, triggeredAt, continuation, reason, workerRequestId, leaseUntil`, `quotaMonth = :currentMonth`, `ADD #version :one`), Update `QUOTA#<currentMonth>` reserve under the limit] = 2 items, then the `PAGE#` resets (`UpdateItem` per failed page `SET attempts = :zero`, ≤ 30) and step 4. From `partially_completed` with no decision yet: same `META` update **without** a `QUOTA` write (the reservation and the commit are still held: re-reserving would count the import twice), then the same resets and trigger.
10. **Discard (T002, CL-25)**, resumable: (a) `TransactWriteItems` [Update `META` (`#status = :readStatus AND #version = :v` → `discarded`, `discardStep = children`, `ADD #version :one`; `expiresAt` **unchanged**), + Update `QUOTA#<META.quotaMonth>` `ADD importsCounted :minusOne` and `META SET quotaReleased` only when the read status is `queued` or `processing` (stored, not derived) and `quotaReleased` is absent]: AI work that reached `ready_for_review`/`partially_completed` keeps its count (CL-25, OQ-6), `draft` holds none, `failed` already released it. (b) `Query PK = IMPORT#<id>` (SC, all pages, projection `SK, fileId, #source`), `BatchWriteItem` deletes of every child (step 8 retry rule), S3 deletes of the upload files' deterministic keys (staging versions, `original`, `pages/<n>.webp` from `FILE#.pages`). (c) `UpdateItem META SET expiresAt = :now + 1 d, discardStep = done` (`#status = :discarded`). A repeated `DELETE` on a `discarded` import with `discardStep = children` resumes from (b) without `If-Match` and answers 204. Until (c), the tombstone keeps `createdAt + 30 d`, so it never expires before a child (§6).
11. **Confirm (T002, CL-23, D12)**, replaces the global §9 "chunks of 25" algorithm for imports:
    1. `UpdateItem META` (`#status IN (:ready, :partial) AND #version = :v` → `confirming`, `confirmProgress`, `ADD #version :one`), or resume when already `confirming` (no `If-Match` needed for a resume by the owner).
    2. Read every `PROP#` (SC, all pages) and run the CL-20 validation again.
    3. **Order (T002 change)**: new pets (`createPet`, key `imp-<importId>-<groupId>`) → identification and passport updates → **vet contacts** (`createContact`, key `imp-<importId>-vet-<sha8>`) → records (`createRecord`, key `imp-<importId>-<proposalId>`, `deferDoseSeries` for courses) → merges (005 update, `#version` re-read, retried once). Contacts move **before** records (CL-23 lists them after) so a record can be written with the `vetContactId` of a contact the same confirm creates; a contact skipped by the 100 limit leaves the record with the texts only.
    4. **Per proposal claim**: before its target write, `UpdateItem PROP# SET confirmState = :writing ADD #version :one` with `#version = :readVersion AND #decision = :readDecision` (skipped when `confirmState` is already `writing`/`done`: resume). A proposal patch that slipped in after step 2 fails the claim → re-read that proposal and use the new data; a patch arriving after the claim fails its own `#version` condition and the API answers 409 `RESOURCE_READ_ONLY { reason: 'import_confirming' }` (the handler maps a version failure while `META` is `confirming`). This closes the race between a late autosave and the confirm without making every autosave a transaction.
    5. After the target write: `UpdateItem PROP# SET createdRecordId | mergedInto | createdPetId | createdContactId | skippedReason, confirmState = :done` (`confirmState = :writing`). `confirmProgress` on `META` every ≈ 10 proposals and at the 7-s budget (then 202).
    6. Reminder proposals: derived from the saved records (re-read, D13), `BatchWriteItem` of the `RPROP#` puts (deterministic ids `Id26(sha256(importId#proposalId#kind))`, `expiresAt = confirmedAt + 30 d`; overwrites are safe because nobody can decide an `RPROP#` before `confirmed`).
    7. `TransactWriteItems` [Update `META` (`#status = :confirming` → `confirmed`, `confirmedAt`, `confirmedBy`, `REMOVE expiresAt, confirmProgress`, `ADD #version :one`), Update ≤ 10 `FILE#` `SET expiresAt = confirmedAt + 30 d`] = **≤ 11 items**. `PAGE#` and `PROP#` keep `createdAt + 30 d` (§6). Then the originals job is invoked (`originalsJob`).
    Every 003/005/006 service call keeps its own transactions (≤ 6 items each, global §9); no transaction of the import partition exceeds 12 items.
12. **Reserved words (T002)**: every attribute of every expression is aliased, including the map keys of `fields`, `edited` and `groups[n]` paths (`#fields.#f.#value`). Names in this model that DynamoDB reserves or that clash include, among others, `status`, `source`, `index`, `name`, `value`, `date`, `count`, `section`, `action`, `size`; the global rule (alias everything, `expectAllCommandsSafe`) covers the rest (`items`, `groups`, `kind`, `target`, `decision`, `pages`, `label`, `body`, `outcome`, `usage`, `attempts`, `continuation`).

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

**(T002) Amended table** (replaces the one above):

| Item | `expiresAt` | Written by |
|---|---|---|
| META draft | createdAt + 1 d | create |
| META submitted (queued … failed, confirming) | createdAt + 30 d | submit |
| META confirmed | removed (history, OQ-11) | confirm step 7 |
| META discarded | createdAt + 30 d until the children are gone, then now + 1 d | discard (c) |
| FILE# | same as META (draft 1 d, then createdAt + 30 d); confirmedAt + 30 d at confirm | create, submit, confirm step 7 |
| PAGE#, PROP# | createdAt + 30 d, **not rewritten at confirm** | worker |
| RPROP# | confirmedAt + 30 d | confirm step 6 |
| QUOTA#, AISPEND# | month end + 400 d (`if_not_exists`) | first write of the month |

Why `PAGE#` and `PROP#` are not extended at confirm: the rewrite would cost their full size again (≈ 30 × 5-20 KB + up to 200 × 2-6 KB ≈ 0.3-1.8 k WCU in dev for nothing), FR-134 only bounds unconfirmed data, and nothing reads them after `confirmed` except the confirmed import's history view, which falls back to `META` and the created records once they are gone. Their earlier expiry is a privacy gain (architecture §10 "confirmed + 30 d" becomes an upper bound; T008/T046 note). `FILE#` is extended because the originals job and its retries read it.

**(T002) Invariant**: no child expires after its `META` (draft children 1 d = META; submitted children ≤ createdAt + 30 d = META; confirmed META has no TTL; the discard tombstone keeps createdAt + 30 d until its children are deleted). An orphan child would be invisible to the GSI1-driven account purge and export.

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

**(T002) Done**: written as v1.10 with the amendments of this review (flat `AiSpend` per-model attributes, `PAGE#`/`PROP#` not extended at confirm, the child-expiry invariant, access patterns 007-P to 007-W, transaction sizes).

## 10. Review (T002)

Reviewer: dynamodb-data-modeler, 2026-12-26. Verdict: **approved with amendments** (all marked **(T002)** above). No new table, index, stream, TTL setting or capacity change; no `Scan`; no stack deviation.

### 10.1 Keys and sort order

- `PK = IMPORT#<importId>` keeps the write-heavy pipeline out of the user and pet partitions, and the ownership check stays one consistent `GetItem META` (CL-01). Ids are `Id26` (`idFromKey` / `Id26(sha256(…))`): validate with the Crockford pattern, never as ULIDs (global §4).
- Sort order checked byte-wise: `FILE#` (`F` 0x46) < `META` (`M` 0x4D) < `PAGE#` (`P`,`A`) < `PROP#` (`P`,`R`) < `RPROP#` (`R` 0x52). 007-C `SK BETWEEN 'FILE#' AND 'META'` is inclusive and returns exactly the files plus `META`; `begins_with` on `PAGE#`, `PROP#` and `RPROP#` never overlap (`PROP#` does not start with `PAGE#`, and `RPROP#` starts with `R`).
- `PAGE#<fileId>#<page3>`: 3 digits suffice (≤ 20 pages per PDF, ≤ 30 per import). `PROP#<groupId>#<recordType>#<proposalId>`: the review order "group, then type" comes from the key; "then date" is in memory.
- `ReminderProposal` under the import partition is right: it lives and expires with the import, is purged with it and needs no index.
- `QUOTA#<yyyy-mm>` in the user partition: purged with the user; month from the owner's zone at submit, reused for releases (the release of a December reservation in January hits December). Retry re-reserves on the retry month and rewrites `quotaMonth` (§4.1 step 9).

### 10.2 Item sizes (400 KB limit and WCU)

| Item | Typical | Worst | Guard |
|---|---|---|---|
| `META` | 1.2-2 KB | 10-12 KB (11 groups, four-byte names) | `label` derived, not stored; `identity.name` ≤ 120; ≤ 11 groups. The "≤ 8 KB with 10 groups" estimate holds for Latin names only |
| `FILE#` | 0.5-1 KB | ≈ 1.5 KB | label ≤ 120, ≤ 20 `pageSizes` |
| `PAGE#` | 3-8 KB | ≈ 50 KB (3-byte scripts) | **64 KB** marshalled-size check before the put → page `ai_invalid_output` |
| `PROP#` | 1-3 KB | 6 KB cap | `body` not stored, ≤ 5 sources per field, ≤ 20 issues; > 6 KB → sources trimmed to 1, then the proposal is dropped with a page `ai_invalid_output` (never seen with the CL-09 caps) |
| `RPROP#` | 0.5-1 KB | ≈ 1.5 KB | title ≤ 120 |
| `QUOTA#`, `AISPEND#` | ≈ 0.2 KB | ≈ 0.4 KB | ≤ 5 model pairs |

The review read (007-D) is ≤ 1.2 MB worst (paginated), ≈ 40-120 KB typical. Nothing is near 400 KB.

### 10.3 Transactions (limit 100 items, 4 MB)

Create ≤ 11, submit ≤ 12 (META + QUOTA + ≤ 10 FILE#), preparation 2, finalise 2, retry 2 (+ ≤ 30 single updates), discard 1-2, confirm transition 1, confirmed + FILE# ≤ 11. The 003/005/006 services called by confirm keep their own sizes (global §9, ≤ 22). The global §9 v1.9 "confirm chunks of 25 items" algorithm is not used by 007 and is replaced in v1.10.

### 10.4 Trigger, claim, lease, continuation (D1, D2, D4)

- **D1 trigger**: correct with the amendment. The direct conditional `UpdateItem` makes the follow-up `GetItem` unnecessary (one fewer read, no read-then-write gap). With submit and preparation both trying it after their own commit, the later commit always sees `filesPending = 0` and exactly one `triggeredAt` write wins.
- **Hole found**: a file that is never uploaded keeps `filesPending > 0`, so no writer ever reaches 0 and "failed: upload_missing at the first worker run" (CL-04) would never happen; the import would only show the derived `processing_timeout` after 20 minutes. The amendment lists the staging objects at submit (one `ListObjectsV2`, 007-P) and fails missing files in the submit transaction. Residual case: an object uploaded but never scanned (scanner outage) still ends in the derived timeout, which CL-26 accepts. **Spec impact**: CL-04 "(then `failed: upload_missing` at the first worker run)" → "at submit"; the browser submits only after its POSTs finished (it already knows which failed).
- **D2 claim**: correct for duplicate invokes (the second sees a valid lease and another `rid`). The lease 16 min > the Lambda timeout (≤ 15 min) is right.
- **D4 continuation race found**: the continuation releases the lease and invokes a new run; an asynchronous Lambda retry of the *old* run (it crashed after the invoke) would then pass `leaseUntil < :now` and process in parallel (double Bedrock spend). Fixed by the `continuation <= :c` clause (§4.1 step 5).
- **Discard vs. an in-flight worker**: without the post-batch re-read, `PAGE#`/`PROP#` items written just after the discard's child query would be orphans with health data that the purge cannot find. Fixed by §4.1 steps 6 and 10 (write-then-read on both sides).

### 10.5 Quota (D22) and idempotency

- Reserve and release are in the same transaction as the status change, so the count follows the state.
- `quotaReleased` makes the release idempotent; `quotaCommitted` (new) makes the commit idempotent across a retry of a `partially_completed` import.
- **Double count found**: CL-26 says retry "re-reserves the quota" for both `failed` and `partially_completed`. A `partially_completed` import still holds its reservation (never released), so re-reserving counts it twice. Amended: only a retry from `failed` (released) re-reserves. **Spec impact**: CL-26 wording.
- **Discard**: CL-25 (keep the count once AI work reached review) is implemented by releasing only from stored `queued`/`processing` (§4.1 step 10). A derived `processing_timeout` that the user never retries or discards keeps its reservation until the month ends: accepted (support reset AP-45b; 008 shows the remaining count).

### 10.6 Dev write burst (base 8 WCU/s, GSI1 5 WCU/s, burst bucket ≤ 300 s of unused units)

One 30-page, 10-file import, dev provisioned units:

| Step | Base WCU typical | Base WCU worst | GSI1 WCU |
|---|---|---|---|
| Create (11-item transaction) | 24 | 28 | 2-4 |
| Submit (≤ 12-item transaction) + trigger | 28 | 32 | 4-6 |
| Preparation × 10 (2-item transactions) | 60 | 70 | 20-40 |
| Claim, 10 progress updates, finalise | 30 | 60 | 25-60 |
| `PAGE#` × 30 (plain puts) | 150 | 600 (≤ 20 KB) | 0 |
| `PROP#` (BatchWrite) | 60 × 2 KB = 120 | 200 × 6 KB = 1,200 | 0 |
| `AISPEND#` | 1 | 1 | 0 |
| **Total** | **≈ 410** | **≈ 2,000** | **≈ 50-110** |

Typical: ≈ 51 s of the full base rate, spread over 1-3 minutes with real Bedrock (≈ 2-7 WCU/s on average); with the fake extractor the `PAGE#` and `PROP#` writes arrive within a few seconds and are absorbed by the burst bucket (8 × 300 = 2,400 units when the table was idle). Worst case uses most of the bucket and then throttles: the SDK's standard retries (worker client `maxAttempts` 10) and the `UnprocessedItems` loop of §4.1 step 8 absorb it, and the checkpoints make a crash-and-retry safe. GSI1 (5 WCU/s) takes the `META` copies only, which is why system `META` writes are limited to one per page batch. Two parallel e2e/acceptance imports are fine; dev must not be load-tested at prod volume (global §7 rule). Confirm of 20 records ≈ 20 × 16 (005 create, AP-13) + 40 small `PROP#` updates ≈ 400 base WCU; 60 records ≈ 1,200 → burst, then the 7-s budget and the 202 resume handle any throttling. Prod (on-demand) cost of a typical import ≈ 410 WRU + ≈ 100 RRU ≈ USD 0.0006.

### 10.7 Confirm order, chunking, deterministic ids

- `recordId = idFromKey(sub, 'record', 'imp-<importId>-<proposalId>')` (checked against `services/api/src/records/create.test.ts`: `RECORD_ID = idFromKey(SUB, 'record', KEY)`), pet `imp-<importId>-<groupId>`, contact `imp-<importId>-vet-<sha8>`, document `imp-<importId>-<fileId>`, reminder proposal `Id26(sha256(importId#proposalId#kind))`: two confirms and every resume converge (FR-214). The 005 linked series ids derive from the same key, so the booster and dose series are also deterministic.
- **Order issue found**: CL-23 creates contacts after records, so a record could not carry the `vetContactId` of a contact created by the same confirm. Amended order: pets → identification/passport → contacts → records → merges (§4.1 step 11.3). **Spec impact**: CL-23.
- **Late autosave race found**: a `PATCH proposal` that read `META = ready_for_review` can land after confirm has read the proposals; the record would be written with the old value while the user saw "Saved". Fixed by the per-proposal claim (§4.1 step 11.4), cheaper than a `ConditionCheck` on `META` in every autosave.
- RPROP#: a transaction with `META` is not needed (nobody can decide an `RPROP#` before `confirmed`); `BatchWriteItem` then the `META` transaction. No chunk ever approaches 100 items.

### 10.8 TTL, `AISPEND#` hot key, `IMPEXP#` drop, reserved words

- **TTL**: amended table §6; invariant "no child outlives its `META`" (it was broken by FILE# at 30 d under a 1-day draft `META`, and by a discard tombstone of 1 day over children still being deleted). Every reader keeps `isExpired`.
- **`AISPEND#<month>`**: one `UpdateItem` per worker run (≤ 4 runs per import with continuations). Prod month 12 (≈ 2,000 imports a month) ≈ 2,000-8,000 writes a month, peaks < 1 WCU/s, far below the 1,000 WCU/s partition limit; the guard read is eventual and cached 60 s (AP-29 refined). The `byModel` nested `ADD` would fail on the first run of each month: replaced by flat attributes (§2.7).
- **`IMPEXP#` drop: agreed.** The daily expiry job had two jobs: delete items (TTL does it, free) and delete S3 objects (`imports/` 30-day and `uploads/` 31-day lifecycle rules do it). Readers hide expired imports with `isExpired`. Dropping it saves a GSI2 write per import and a scheduled function, and the owner's cost rules forbid the schedule anyway. `gsi2.importExpiry` stays in `keys.ts` as `@deprecated` (unused), AP-30 is rewritten in v1.10.
- **Reserved words**: §4.1 step 12. Map keys coming from the field catalogue (`fields.<name>`, `edited.<name>`) are validated against the record type's field list and always aliased.

### 10.9 For other tasks

| # | Change | Owner |
|---|---|---|
| R-1 | `keys.ts`: mark `gsi2.importExpiry` `@deprecated` (keep the test); `ttl.importDraft` applies to `META` **and** `FILE#` of a draft; no `ttl` constant for "confirmed PAGE#/PROP#" (they keep `unconfirmedImport`); `ttl.confirmedImportChildren` is used by `FILE#` and `RPROP#` only | T003 |
| R-2 | Shared import schemas: no stored `body` on proposals (computed in the view); `acknowledged` an array; `sources` ≤ 5; `groups[].label` in the view only | T004 (view), T013 (storage) |
| R-3 | Repository: §4.1 steps 1-12 (create replay/`requestHash`, submit with `ListObjectsV2` + `FILE#` updates, direct trigger, claim with `continuation`, post-batch re-read, finalise flags, stale `PROP#` delete, sequential BatchWrite with the retry budget, resumable discard, confirm claim, `version` bump rule, `PAGE#` 64 KB guard) | T013 (T017 worker, T018 routes, T019 confirm) |
| R-4 | `AiSpend` flat per-model attributes `usd:<modelId>` / `pages:<modelId>`, skip the write when no page was billed | T013 / T017; 008 reader |
| R-5 | Confirm order contacts before records; per-proposal claim; RPROP# BatchWrite; confirmed transaction with ≤ 10 `FILE#` | T019, T020 |
| R-6 | Grant: `api-imports` needs `s3:ListBucket` on the documents bucket with `Condition StringLike s3:prefix = uploads/*/imports/*` (for the submit check; not `s3:GetObject`: the clean-only read gate denies reads of unscanned `uploads/*` objects). Asserted by a CDK test (D21) and in the boundary | T027, T029 |
| R-7 | Spec wording: CL-04 (`upload_missing` at submit), CL-23 (contacts before records), CL-26 (no re-reservation from `partially_completed`) | orchestrator / se-architect |
| R-8 | Architecture §10: confirmed children "+ 30 d" becomes "FILE# and RPROP# confirmed + 30 d; PAGE#/PROP# keep created + 30 d" | T046 (as-built) |
| R-9 | Depth tests (T031): trigger exactly once under both orders, older-run retry refused after a continuation, discard during a page batch leaves no child, retry from `partially_completed` does not change `importsCounted`, late autosave vs confirm, first `AISPEND#` write of a month | T031 |
| R-10 | Global §17 open points 7 and 8 (006 `DOCDELETE` reconciler, `document_rejected` title retention) are **not** closed by 007: no 007 write touches them. v1.10 keeps them open for 011 and adds points 9-11 (stale reservation, confirmed `PAGE#`/`PROP#` expiry, flat spend attributes). The T002 task line asked to close 7-8; that would be wrong, so it was not done | orchestrator |
