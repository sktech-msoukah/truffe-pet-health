# Data model: 008-ai-governance-feedback

> Version 1.1 · 2026-12-28 · Author: se-architect; reviewed by dynamodb-data-modeler in T002 (amendments marked **(T002)**, review in §7). The global data model **v1.11** is written from §1.
> Baseline: `docs/architecture/data-model.md` v1.10 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY). Spec: [spec.md](./spec.md) CL-01 to CL-30. Plan: [plan.md](./plan.md) D1 to D16.

## 1. Delta to the global data model (input for v1.11)

| Area | Change |
|---|---|
| §4.4 `AiConfig` | **First writer 008** (`api-admin`). Item shape replaced (§2.1): the v1.10 example with `activeProvider`, `models.vertex`, `prices`, `disclosedProcessors` is obsolete (single processor, ADR-0004; prices and allowed models are deploy config, 007 R-10) |
| §4.4 `AiConfigHistory` | SK becomes `HIST#<changedAt>#<version6>` (two saves in the same millisecond cannot collide); writer `api-admin` in the change transaction; TTL 1 year (§2.2) |
| §4.4 `AiSpend` | + `alert80At`, `alert100At` (writer `import-worker`, conditional, §2.3) |
| §4.3 `Import` META | + `limits { maxFiles, maxPages }` (written at create), + `modelSettings { maxOutputTokens, temperature, timeoutSeconds }` (written at submit and at retry from `failed`); `configVersion` = `cfg-v<version>` when `CONFIG#ai` exists (§2.4) |
| §4.1, §5.1 `Feedback` | **First writer 008** (`api-feedback`). Final attributes (§2.5); `category` values snake_case (`extraction_problem`, not the v1.10 example's `extraction-problem`); `field` and `page` replaced by `importRef`. **(T002)** `GSI2SK` gains the category: `<createdAt>#<category>#<sub>#<feedbackId>` (index unchanged; no item was ever written, no migration), so the inbox filters by category on the KEYS_ONLY keys before any base read (§3 AP-42) |
| §5.1 `AiQuotaUsage` | readers: 008 allowance route; 002 metadata and reset use the owner's time-zone month (CL-28) |
| §6 | AP-31, AP-42 refined; AP-02 changed; new AP-57 (allowance), AP-58 (config change), AP-59 (report creation), AP-60 (page access) (§3) |
| §8 | `Feedback` TTL `resolvedAt + 365 d`; `AiConfigHistory` TTL `changedAt + 365 d` (unchanged durations, anchors stated) |
| §9 | config change transaction (3 items, 2 tables) and resolve transaction (2 items, 2 tables) (§4); **(T002)** first cross-table transactions with an audit item: shared audit item builder, `ClientRequestToken` |
| §11 | no change: `Feedback` already `user-partition`, exported, purged by `Query USER#<sub>`; `AiConfig*` global, not exported |
| §12 | `Feedback` ≤ ≈ 9 KB; `AiConfig` ≤ ≈ 4 KB; `AiConfigHistory` ≤ ≈ 9 KB (§5); **(T002)** `CONFIG#ai` is no longer "cached 60 s" everywhere: `api-imports` and `api-admin` read it strongly consistent on every request |

No table, index, stream, TTL attribute or capacity change. No seed: an absent `CONFIG#ai/CURRENT` reads as the deploy defaults with `version 0`.

## 2. Entities

### 2.1 AiConfig (`PK = CONFIG#ai`, `SK = CURRENT`)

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

| Attribute | Type | Rule |
|---|---|---|
| `activeModelId` | S | one of `ai.allowedModels[].modelId`; switching **to** it needs an approval record (CL-10) |
| `modelSettings` | M | keys ⊆ allowed model ids; values within CL-12 bounds; absent key = defaults |
| `monthlyImportQuota` | N | 1-1,000 |
| `spendCapMicroUsd` | N | 0 to `ai.spendCapMaxMicroUsd`, multiple of 10,000 (USD 0.01) |
| `fileLimits` | M | `maxFiles` 1-10, `maxPages` 1-30 |
| `version` | N | starts at 1 on the first save; condition of every write |
| `updatedAt`, `updatedBy` | S | instant, staff `sub` |

Never stored: processor, region, allowed models, prices, approval records (deploy config). Readers ignore unknown attributes. Writer: `api-admin` PUT only (whole editable document). Readers: `api-imports` (strongly consistent, never cached), `api-admin` (consistent), `import-worker` (cached 60 s, threshold signal only). **(T002)** `temperature` is stored as the validated decimal (`Math.round(t × 10) / 10`), never as a computed float, so a re-save of the same document is `no_changes`.

### 2.2 AiConfigHistory (`PK = CONFIG#ai`, `SK = HIST#<changedAt>#<version6>`)

```json
{ "PK": "CONFIG#ai", "SK": "HIST#2026-12-28T10:00:00.000Z#000005", "entityType": "AiConfigHistory",
  "fromVersion": 4, "toVersion": 5,
  "changed": ["activeModelId", "modelSettings", "monthlyImportQuota", "spendCapUsd"],
  "before": { "activeModelId": "eu.amazon.nova-lite-v1:0", "monthlyImportQuota": 20, "spendCapMicroUsd": 200000, "...": "..." },
  "after": { "activeModelId": "eu.amazon.nova-2-lite-v1:0", "monthlyImportQuota": 30, "spendCapMicroUsd": 150000, "...": "..." },
  "by": "<staff sub>", "reason": "Switch to Nova 2 Lite for handwriting (benchmark 2026-12)",
  "auditId": "01JG…", "expiresAt": 1830153600 }
```

`before` and `after` are the stored editable documents (no personal data; `before` is the deploy-default document when `fromVersion = 0`). **(T002)** `changed` holds the **contract** field names of `AiConfigHistoryEntry.changed` (`activeModelId`, `modelSettings`, `monthlyImportQuota`, `spendCapUsd`, `fileLimits`), not the storage names (`spendCapMicroUsd`), so the view maps it 1:1. `reason` is staff text (3-500), also in the audit entry; never logged. `changedAt` is the transaction instant and is also the audit entry `ts` (same `now`), and `auditId` points at that entry. Read: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false, Limit=20` **(T002: eventually consistent)**, expired items dropped (`isExpired`). TTL `changedAt + 365 d`.

Key order: `CURRENT` (0x43) sorts before `HIST#` (0x48), so `begins_with HIST#` never returns `CURRENT`; `changedAt` is `toISOString()` (fixed 24 characters), so byte order is time order, and the 6-digit version breaks a same-millisecond tie (only one of two such saves can pass the version condition anyway).

### 2.3 AiSpend markers (`PK = AISPEND#<yyyy-mm>`, `SK = TOTAL`, 007)

Added attributes: `alert80At`, `alert100At` (ISO instants). Writer `import-worker` after its run's `ADD`: for each threshold `t` ∈ {80, 100} with `total ≥ cap × t / 100` and `cap > 0`: `UpdateItem SET alert<t>At = :now` with `attribute_not_exists(alert<t>At)`; success → log `AiSpendThresholdCrossed`; `ConditionalCheckFailed` → silent. **(T002)** The spend `ADD` uses `ReturnValues: ALL_NEW` (not `UPDATED_NEW`): the returned item gives the total **and** the existing markers, so a marker already set is never re-attempted (a failed conditional write still consumes 1 WCU, and after the month crosses 80 % every later run would pay it). Return values cost no capacity; the item is ≤ 0.4 KB. A cap raised later does not clear the markers (one signal per month and threshold). Readers: `api-admin` (gauge, `threshold80At`/`threshold100At` of the view), `api-imports` (`spentMicroUsd` for the pause, consistent). Neither reads the per-model `usd:<modelId>` pairs (open point 11 of v1.10: no 008 reader needs them).

### 2.4 Import META pins (`PK = IMPORT#<importId>`, `SK = META`, 007)

| Attribute | Written at | Read by |
|---|---|---|
| `limits { maxFiles, maxPages }` | create (`POST /v1/imports`), from `CONFIG#ai.fileLimits` | create (file count), worker `finalise` (`too_many_pages`; default 30 when absent) |
| `modelSettings { maxOutputTokens, temperature, timeoutSeconds }` | submit, retry from `failed` (re-pinned with the then-current values, like `modelId` in 007) | worker `extract` → extractor options; default 2,000 / 0 / 60 when absent |
| `modelId`, `processor`, `configVersion` (007) | submit, retry from `failed` | worker; FR-198 record |

A retry from `partially_completed` keeps the original pins (007 R-11 semantics: the same run continues). `configVersion` = `cfg-v<CONFIG#ai.version>`, or the 007 deploy hash when the item is absent. META size grows by ≤ 120 bytes (also in its GSI1 copy). The pins are written inside the existing 007 create and submit transactions (no new item, no new write).

### 2.5 Feedback (`PK = USER#<sub>`, `SK = FEEDBACK#<feedbackId>`)

General feedback:
```json
{ "PK": "USER#5f0c…5f60", "SK": "FEEDBACK#01JG3K…", "entityType": "Feedback",
  "GSI2PK": "FEEDBACK#open", "GSI2SK": "2026-12-28T09:12:00.000Z#idea#5f0c…5f60#01JG3K…",
  "category": "idea", "text": "Pouvoir exporter le calendrier", "context": { "screen": "/app/calendar" },
  "status": "open", "createdAt": "2026-12-28T09:12:00.000Z", "requestHash": "9f2c…", "version": 1 }
```

Extraction-problem report with page permission:
```json
{ "PK": "USER#5f0c…5f60", "SK": "FEEDBACK#01JG3M…", "entityType": "Feedback",
  "GSI2PK": "FEEDBACK#open", "GSI2SK": "2026-12-28T09:20:00.000Z#extraction_problem#5f0c…5f60#01JG3M…",
  "category": "extraction_problem", "text": "Le numéro de lot est A123B, pas A1238",
  "importRef": { "importId": "01JG2…", "proposalId": "01JG2P…", "field": "batch",
                 "fileId": "01JG2F…", "page": 2, "source": "upload" },
  "pagePermissionUntil": "2027-01-27T09:20:00.000Z",
  "status": "open", "createdAt": "2026-12-28T09:20:00.000Z", "requestHash": "41ab…", "version": 1 }
```

After resolve:
```json
{ "…": "…", "GSI2PK": "FEEDBACK#resolved", "status": "resolved",
  "resolvedAt": "2027-01-03T14:00:00.000Z", "resolvedBy": "<staff sub>",
  "expiresAt": 1830528000, "version": 2 }
```

| Attribute | Rule |
|---|---|
| `feedbackId` | `idFromKey(sub, 'feedback', <Idempotency-Key>)` (`Id26`; **(T002)** the scope `feedback` must be added to `ID_SCOPES` in `keys.ts`); `PutItem` with `attribute_not_exists(PK)` + `ReturnValuesOnConditionCheckFailure: ALL_OLD` → same `requestHash` = replay 200, else 409 `idempotency_key_reused` |
| `category` | `bug`, `idea`, `rule_error`, `other`, `extraction_problem` (the last only with `importRef`); immutable |
| `text` | 1-2,000 code points after trim and control-character removal; stored as written |
| `context.screen` | route pattern, optional |
| `importRef` | ids only, resolved by the server (CL-18): `source` `upload` or `vault`; `docId` when `source = vault` |
| `pagePermissionUntil` | only when the user allowed it: `createdAt + 30 d`; removed at resolve; the page route requires `pagePermissionUntil > now` (strict) |
| `status` | `open` → `resolved` (no other transition) |
| `GSI2PK` / `GSI2SK` | `FEEDBACK#<status>` / **(T002)** `<createdAt>#<category>#<sub>#<feedbackId>` (`gsi2.feedback(status, createdAt, category, sub, feedbackId)`); only `GSI2PK` moves at resolve |
| `expiresAt` | only when resolved: `resolvedAt + 365 d` |
| `version` | `If-Match` of resolve; 1 at create, 2 after resolve |
| `requestHash` | SHA-256 of the canonical create body (replay check); not exported, not shown |

Exported (002 registry `exported: true`) with the projection `{ feedbackId, category, text, context, importRef: { importId, field }, status, createdAt, resolvedAt }`. Purged with the user partition.

## 3. Access patterns

| AP | Pattern | Key / index | Class · consistency · size |
|---|---|---|---|
| AP-02 (changed) | support metadata: `QUOTA#<quotaMonthOf(PROFILE.timeZone)>`, limit through the D2 resolver (`CONFIG#ai` consistent, no 60 s cache); quota reset on the same month (CL-28) | base | L · EC (reset: write) · 1 |
| AP-29 (unchanged writers) | quota reserve/release/commit (007) | base | — |
| AP-31 (refined) | config read: `GetItem CONFIG#ai/CURRENT` (consistent in `api-imports` and `api-admin`; cached 60 s in the worker); history: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false, Limit=20`, **(T002) EC**: history is display only; the PUT response prepends the `HIST#` item it has just written instead of re-reading it | base | H (imports) · SC · 1 / ≤ 20 (history ≈ 7 RCU typical, ≤ 23 worst) |
| AP-42 (refined, **T002**) | inbox: `Query GSI2 GSI2PK=FEEDBACK#<status>, ScanIndexForward=false` (+ `ExclusiveStartKey` from the signed cursor). Without a category: `Limit = limit` (≤ 50), then one `BatchGetItem` of those keys. With a category (always for a rules editor alone): `Limit = 100`, the category segment of `GSI2SK` is matched **in memory on the keys**, ≤ 3 index calls per request, stop at `limit` matches, then one `BatchGetItem` of the matches only (≤ 50 keys, `UnprocessedKeys` retried). Cursor = the keys of the last returned match when cut inside an index page, else `LastEvaluatedKey` (AP-11 rule). Base items are re-checked: absent (purged) or `isExpired` → dropped; `status` ≠ the requested status (GSI2 lag after a resolve) → dropped. Detail: `GetItem USER#<userId>/FEEDBACK#<id>` (SC) | GSI2 / base | L · EC (list) / SC (detail) · ≤ 50 returned, ≤ 300 keys examined (≤ 9 GSI2 RCU + ≤ 25 base RCU) |
| **AP-57** (new) | allowance: **(T002)** `GetItem PROFILE` through `readOwnerContext(sub)` (SC; the session guard does **not** project `timeZone`), then in parallel `GetItem QUOTA#<month>`, `GetItem CONFIG#ai/CURRENT`, `GetItem AISPEND#<utc-month>/TOTAL`, all SC: 4 reads in 2 round trips | base | H · SC · 4 items (4 RCU) |
| **AP-58** (new) | config change: `TransactWriteItems` (§4) | base + audit | L · SC · 3 items |
| **AP-59** (new) | report creation: `GetItem IMPORT#<id>/META` (SC, `ownerId`, status), **(T002)** `Query PK=IMPORT#<id>, SK begins_with PROP#` (SC, all pages; the 007 `queryProposals` + `proposalIdOf`), because the proposal SK is `PROP#<groupId>#<recordType>#<proposalId>` and the body carries only `proposalId` (a `GetItem PROP#<proposalId>` would never match), then `GetItem IMPORT#<id>/FILE#<fileId>` (SC, `source`, `docId`), then `PutItem FEEDBACK#` | base | L · SC · 2 reads + 1 query (≈ 3-10 RCU typical, ≤ 300 for 200 proposals of 6 KB, the same cost as one 007 autosave) + 1 write |
| **AP-60** (new) | page access: `GetItem FEEDBACK#` (SC); upload source: S3 `HeadObject imports/<sub>/<importId>/<fileId>/pages/<n>.webp`; if absent, **(T002)** `GetItem USER#<sub>/DOC#<idFromKey(sub, 'document', 'imp-<importId>-<fileId>')>` (SC) directly (the deterministic originals document exists only when the import was confirmed with `keepOriginals`, so no `META` read is needed), `available` → `HeadObject vault/<sub>/<docId>/pages/<n>.webp`; vault source: `GetItem USER#<sub>/DOC#<docId>` (SC, `available`) + `HeadObject`; then presign (local), then audit `PutItem` | base + S3 + audit | L · SC · 1-2 reads |
| resolve | `TransactWriteItems` [Update `FEEDBACK#` `SET #status, resolvedAt, resolvedBy, GSI2PK, expiresAt REMOVE pagePermissionUntil ADD #version :one` with `#version = :v AND #status = :open`, **(T002)** `ReturnValuesOnConditionCheckFailure: ALL_OLD`; Put audit] (§4) | base + audit | L · SC · 2 |

No `Scan`. **(T002)** Every attribute name in every expression goes through `ExpressionAttributeNames` (project rule, enforced by `expectAllCommandsSafe`). DynamoDB reserved words among the 008 names: `status`, `text`, `source`, `before`, `after`, `by` (and `limit`, `total`, `current` if ever used as names). Not reserved but aliased anyway: `category`, `context`, `field`, `page`, `version`, `reason`, `limits`, `changed`, `temperature`; `usd:<modelId>` and `pages:<modelId>` contain `:` and `.` and can only be used through a placeholder (007).

## 4. Transactions

**Config change (AP-58)**, 3 items, 2 tables:
1. `Put main CONFIG#ai/CURRENT` (new document, `version = v + 1`, `updatedAt`, `updatedBy`), condition `#version = :v` (or `attribute_not_exists(PK)` when `v = 0`), `ReturnValuesOnConditionCheckFailure: ALL_OLD`.
2. `Put main CONFIG#ai/HIST#<changedAt>#<version6>` with `attribute_not_exists(PK)`.
3. `Put audit AUDIT#<day>#<shard>/<ts>#<auditId>` (002 `auditEntry` keys and GSI keys, TTL 1 year) with `attribute_not_exists(PK)`.

Cancellation reason on item 1 `ConditionalCheckFailed` → 409 `VERSION_CONFLICT` with `details.current` (a fresh consistent `AiConfigView`); `TransactionConflict` → ≤ 3 retries, then 503. Reasons are read only through `platform/ddb-errors.ts`.

**(T002)** Rules for both cross-table transactions (they are the first in the code base that carry an audit item):
- **One audit item builder.** `platform/audit.ts` today builds and puts the item inside `writeAudit`. Split it into an exported pure `buildAuditItem(input, { now, newId })` (same validation, keys, GSI keys, TTL) used by `writeAudit` and by the transactions as `{ Put: { TableName: AUDIT_TABLE_NAME, Item, ConditionExpression: 'attribute_not_exists(PK)' } }`. `details` stays `Record<string, string>`: `changed` is comma-joined, versions are decimal strings.
- **Build once, retry the same request.** The items (with `changedAt`, `auditId`) are built once and every retry sends the identical request with a `ClientRequestToken` (≤ 36 characters, for example the first 32 hex characters of `sha256(staffSub | fromVersion | bodyHash)`): a retry after a lost response within 10 minutes returns success instead of a false 409 against the admin's own save.
- **IAM.** A transaction is authorised per item action: `api-admin` needs `PutItem` on `main` (`CONFIG#*` already in `ADMIN_LEADING_KEYS`) and `PutItem` on `audit` (statement 2, already granted); no `ConditionCheckItem` is used, so none is granted. `api-feedback` needs `UpdateItem` on `main` and `PutItem` on `audit`. The audit-table Deny of `UpdateItem`/`DeleteItem`/`BatchWriteItem` is untouched.
- **Capacity.** Transactional writes cost 2 WCU per KB. Config change ≈ 2 (`CURRENT` 1 KB) + 6 (`HIST#` 2.5 KB) on `main` and ≈ 2 + 2 × 2 GSI on `audit`; worst (20 models) ≈ 8 + 18 on `main`. Resolve ≈ 2-18 (item 1-9 KB) + the GSI2 key move on `main`. Above the dev 8 WCU/s, absorbed by burst capacity (staff actions, rare).

**Feedback create**: a single conditional `PutItem` (no transaction).

**Resolve**, 2 items, 2 tables: `TransactWriteItems` [Update `FEEDBACK#` (condition `#version = :v AND #status = :open`, **(T002)** `ReturnValuesOnConditionCheckFailure: ALL_OLD`), Put audit `feedback.resolved`]. On `ConditionalCheckFailed` the old item comes with the cancellation reason (no re-read): absent → 404; `resolved` → 200 replay with that item and **no** audit entry (the audit item is only ever written by the transaction that resolves, so exactly once); `open` with another version → 409 `VERSION_CONFLICT`. A missing item fails the condition too (`#status` absent), so no separate `attribute_exists` is needed.

**Detail read and page URL** **(T002: confirmed)**: the audit `PutItem` (`feedback.viewed`, `feedback.page_viewed`) is written **after** the item, role, category and permission checks and **before** the response, with `writeAudit` without `bestEffort` (the 002 `getUser` pattern, `admin/users.ts`). Only a returned item or an issued URL is audited (refusals and list reads are not). If the audit write fails, no data or URL leaves the handler. Note: `writeAudit` throws `AuditWriteError`, which the platform maps to **500** `INTERNAL_ERROR` (not an `AppError`); to answer the **503** of the contract, the 008 routes catch `AuditWriteError` and throw `ServiceUnavailableError`. The presigned URL is built locally and dropped on that failure; it is never logged.

## 5. Sizes and capacity

- `AiConfig`: 3 models × ≈ 120 B settings + ≈ 300 B = ≤ 1 KB (≤ 4 KB with 20 models).
- `AiConfigHistory`: 2 documents + reason ≈ 2.5 KB typical (≤ 9 KB worst case).
- `Feedback`: text ≤ 2,000 code points ≤ 8 KB in UTF-8 + ≈ 600 B = ≤ 9 KB (write 9 WCU on-demand units in prod; dev fixed capacity absorbs it with SDK retries); GSI2 KEYS_ONLY copy ≈ 0.25 KB (1 WCU).
- **(T002)** Inbox page: GSI2 keys ≈ 0.22 KB each (100 keys ≈ 3 RCU EC), base items 0.5 RCU each EC up to 4 KB: default page of 20 ≈ 1 + 10 RCU; filtered worst case ≤ 9 GSI2 RCU + ≤ 25 base RCU. Staff only; dev burst capacity absorbs it.
- **(T002)** Allowance: 4 SC reads ≈ 4 RCU per wizard open; `CONFIG#ai` SC reads at create/submit/retry: ≤ 3 per import. Month 12 ≈ 3,000 opens + 2,000 imports ≈ 15,000-20,000 RCU a month on one item: < 0.01 RCU/s average, far below the 3,000 RCU/s partition limit, so no cache is needed for capacity (SC-008-002 forbids one anyway).
- Dev load of one acceptance run: ≤ 10 config transactions (≤ 30 writes), ≤ 20 feedback writes, ≤ 100 allowance reads over minutes: far below the 25/25 provisioned total.
- GSI2 `FEEDBACK#open` is a single partition key: ≈ 100 items/month, no hot-key risk at the MVP scale (5× month 12 still < 1 write/s). Open items have no TTL (OQ-4): the bucket grows by the unresolved backlog only, read newest first with a cursor.

## 6. Invariants

1. `CONFIG#ai` never names a model outside `ai.allowedModels`, except an `activeModelId` that a later deploy removed (then readers fall back, CL-14).
2. An import is never pinned to a model that is neither approved, nor the current active model, nor the deploy default.
3. `pagePermissionUntil` exists only on `open` items with `category = extraction_problem` and `importRef`.
4. `expiresAt` exists on `Feedback` only when `status = resolved`.
5. Every `CONFIG#ai/CURRENT` version `n > 0` has exactly one `HIST#…#n` item and one audit entry (atomic, §4) for one year.
6. **(T002)** `GSI2PK = FEEDBACK#<status>` and the category segment of `GSI2SK` equals `category` on every `Feedback` item (category immutable; only `GSI2PK` moves, at resolve).
7. **(T002)** Exactly one `feedback.resolved` audit entry per resolved item (written only by the transaction that changes `open` → `resolved`).
8. **(T002)** `alert80At` / `alert100At` are set at most once per `AISPEND#<month>` item and never removed.
9. **(T002)** Single writers: `CONFIG#ai/*` only `api-admin` PUT; `AISPEND#` markers only `import-worker`; `Feedback` only `api-feedback` (create, resolve) and the 002 purge (delete).

## 7. Review (T002)

Reviewed by dynamodb-data-modeler on 2026-12-28 against spec.md (CL-01 to CL-30), plan.md (D1 to D16), contracts/openapi.yaml 0.8.0 and the code on the branch (`keys.ts`, `platform/audit.ts`, `platform/errors.ts`, `imports/repository.ts`, `platform/owner-context.ts`, `api-stack.ts`).

| # | Item | Verdict | Action |
|---|---|---|---|
| R-01 | `CONFIG#ai` keys and order (`CURRENT` < `HIST#`, fixed-width ISO, `version6` tie-break) | OK (§2.2) | T003 has already changed `keys.aiConfigHistory(changedAt, version)` |
| R-02 | Config change transaction (3 items, 2 tables) | OK with amendments: shared `buildAuditItem`, items built once + `ClientRequestToken`, `changed` in contract names, audit `details` as strings (§2.2, §4) | T010 (`ai-config/write.ts`, `platform/audit.ts`), T016 (view mapping) |
| R-03 | IAM of the cross-table transactions | OK: per-item actions only, no `ConditionCheckItem`, audit Deny intact (§4) | T006 / T027 confirm; no change expected |
| R-04 | Resolve transaction and audit idempotency | OK with amendment: `ALL_OLD` on the Update instead of a re-read; exactly one audit entry (§4, invariant 7) | T015 (`routes/resolve.ts`) |
| R-05 | Audit-before-response of the detail and page reads | Confirmed (002 `getUser` pattern). **Gap**: `AuditWriteError` maps to 500, the contract says 503 (§4) | T015 maps `AuditWriteError` to `ServiceUnavailableError` |
| R-06 | Allowance reads (AP-57) | Amended: the session guard does not project `timeZone`; 4 SC reads (PROFILE through `readOwnerContext`, then 3 in parallel), 4 RCU | T011 (no code change beyond the text; plan "≤ 3 GetItems" reads as "3 + the owner context") |
| R-07 | Report reads (AP-59) | **Defect fixed**: a `GetItem PROP#<proposalId>` can never hit (SK is `PROP#<groupId>#<recordType>#<proposalId>`); use the 007 `queryProposals` + `proposalIdOf` (SC) | T014 (`feedback/import-ref.ts`) |
| R-08 | Page resolution (AP-60) | Simplified: the vault fallback reads the deterministic `DOC#` directly (no `META` read); same result as CL-21 | T015 (`feedback/page-access.ts`) |
| R-09 | Inbox GSI2 query + `BatchGetItem` + category loop bound (AP-42) | **Amended**: category added to `GSI2SK` (no index change, no item yet), key-level filter, `Limit 100` × ≤ 3 calls, `BatchGetItem` of matches only, status re-check against GSI2 lag, expired and purged items dropped | T003 (`gsi2.feedback` signature, `ID_SCOPES.feedback`), T014 (`repository.ts`), T015 (`routes/list.ts`) |
| R-10 | `AISPEND` threshold markers | Amended: `ReturnValues: ALL_NEW` on the `ADD` so a set marker is never re-attempted (§2.3) | T012 (`imports/ai/spend.ts`) |
| R-11 | Import `META` pins | OK: inside the existing 007 transactions, ≤ 120 B, GSI1 copy included (§2.4) | none |
| R-12 | `Feedback` sizes, TTL, export projection, purge | OK: ≤ 9 KB, TTL `resolvedAt + 365 d`, `requestHash` not exported, purged with `USER#<sub>` | none |
| R-13 | Reserved words | Corrected list (§3): reserved `status`, `text`, `source`, `before`, `after`, `by`; everything aliased | all DynamoDB code (T010-T016) |
| R-14 | Invariants | 5 kept, 4 added (§6) | T028 depth tests may assert 6-8 |
| R-15 | History read cost | History Query EC; PUT response prepends its own `HIST#` item (AP-31) | T016 |

Rejected options: a `ConditionCheck` on `AISPEND#` inside the submit transaction (would make the pause atomic but adds a conflict point with the worker's `ADD`; the spec accepts a read-based pause and the engineering guard bounds the overshoot); per-category GSI2 buckets `FEEDBACK#<status>#<category>` (an unfiltered inbox would merge 5 queries); a 60 s cache of `CONFIG#ai` in `api-imports` (forbidden by SC-008-002, and not needed for capacity, §5).

Global data model: **v1.11** written from §1 and this review.
