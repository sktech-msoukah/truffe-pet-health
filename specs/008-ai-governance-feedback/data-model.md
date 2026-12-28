# Data model: 008-ai-governance-feedback

> Version 1.0 · 2026-12-28 · Author: se-architect. Reviewed by dynamodb-data-modeler in T002 (amendments marked **(T002)**), who also writes the global data model **v1.11** from §1.
> Baseline: `docs/architecture/data-model.md` v1.10 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY). Spec: [spec.md](./spec.md) CL-01 to CL-30. Plan: [plan.md](./plan.md) D1 to D16.

## 1. Delta to the global data model (input for v1.11)

| Area | Change |
|---|---|
| §4.4 `AiConfig` | **First writer 008** (`api-admin`). Item shape replaced (§2.1): the v1.10 example with `activeProvider`, `models.vertex`, `prices`, `disclosedProcessors` is obsolete (single processor, ADR-0004; prices and allowed models are deploy config, 007 R-10) |
| §4.4 `AiConfigHistory` | SK becomes `HIST#<changedAt>#<version6>` (two saves in the same millisecond cannot collide); writer `api-admin` in the change transaction; TTL 1 year (§2.2) |
| §4.4 `AiSpend` | + `alert80At`, `alert100At` (writer `import-worker`, conditional, §2.3) |
| §4.3 `Import` META | + `limits { maxFiles, maxPages }` (written at create), + `modelSettings { maxOutputTokens, temperature, timeoutSeconds }` (written at submit and at retry from `failed`); `configVersion` = `cfg-v<version>` when `CONFIG#ai` exists (§2.4) |
| §5.1 `Feedback` | **First writer 008** (`api-feedback`). Final attributes (§2.5); `category` values snake_case (`extraction_problem`, not the v1.10 example's `extraction-problem`); `field` and `page` replaced by `importRef`; GSI2 unchanged |
| §5.1 `AiQuotaUsage` | readers: 008 allowance route; 002 metadata and reset use the owner's time-zone month (CL-28) |
| §6 | AP-31, AP-42 refined; AP-02 changed; new AP-57 (allowance), AP-58 (config change), AP-59 (report creation), AP-60 (page access) (§3) |
| §9 | config change transaction (3 items, 2 tables) (§4) |
| §11 | no change: `Feedback` already `user-partition`, exported, purged by `Query USER#<sub>`; `AiConfig*` global, not exported |
| §12 | `Feedback` ≤ ≈ 9 KB; `AiConfig` ≤ ≈ 4 KB; `AiConfigHistory` ≤ ≈ 9 KB (§5) |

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

Never stored: processor, region, allowed models, prices, approval records (deploy config). Readers ignore unknown attributes. Writer: `api-admin` PUT only (whole editable document). Readers: `api-imports` (strongly consistent, never cached), `api-admin` (consistent), `import-worker` (cached 60 s, threshold signal only).

### 2.2 AiConfigHistory (`PK = CONFIG#ai`, `SK = HIST#<changedAt>#<version6>`)

```json
{ "PK": "CONFIG#ai", "SK": "HIST#2026-12-28T10:00:00.000Z#000005", "entityType": "AiConfigHistory",
  "fromVersion": 4, "toVersion": 5,
  "changed": ["activeModelId", "modelSettings", "monthlyImportQuota", "spendCapMicroUsd"],
  "before": { "activeModelId": "eu.amazon.nova-lite-v1:0", "monthlyImportQuota": 20, "spendCapMicroUsd": 200000, "...": "..." },
  "after": { "activeModelId": "eu.amazon.nova-2-lite-v1:0", "monthlyImportQuota": 30, "spendCapMicroUsd": 150000, "...": "..." },
  "by": "<staff sub>", "reason": "Switch to Nova 2 Lite for handwriting (benchmark 2026-12)",
  "auditId": "01JG…", "expiresAt": 1830153600 }
```

`before` and `after` are the editable documents (no personal data). `reason` is staff text (≤ 500), also in the audit entry; never logged. Read: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false, Limit=20` (the newest 20 for the page). TTL `changedAt + 365 d`.

### 2.3 AiSpend markers (`PK = AISPEND#<yyyy-mm>`, `SK = TOTAL`, 007)

Added attributes: `alert80At`, `alert100At` (ISO instants). Writer `import-worker` after its run's `ADD` (`ReturnValues: UPDATED_NEW` gives the total): for each threshold `t` ∈ {80, 100} with `total ≥ cap × t / 100` and `cap > 0`: `UpdateItem SET alert<t>At = :now` with `attribute_not_exists(alert<t>At)`; success → log `AiSpendThresholdCrossed`. A cap raised later does not clear the markers (one signal per month and threshold). Readers: `api-admin` (gauge), `api-imports` (`spentMicroUsd` for the pause, consistent).

### 2.4 Import META pins (`PK = IMPORT#<importId>`, `SK = META`, 007)

| Attribute | Written at | Read by |
|---|---|---|
| `limits { maxFiles, maxPages }` | create (`POST /v1/imports`), from `CONFIG#ai.fileLimits` | create (file count), worker `finalise` (`too_many_pages`; default 30 when absent) |
| `modelSettings { maxOutputTokens, temperature, timeoutSeconds }` | submit, retry from `failed` (re-pinned with the then-current values, like `modelId` in 007) | worker `extract` → extractor options; default 2,000 / 0 / 60 when absent |
| `modelId`, `processor`, `configVersion` (007) | submit, retry from `failed` | worker; FR-198 record |

A retry from `partially_completed` keeps the original pins (007 R-11 semantics: the same run continues). `configVersion` = `cfg-v<CONFIG#ai.version>`, or the 007 deploy hash when the item is absent. META size grows by ≤ 120 bytes.

### 2.5 Feedback (`PK = USER#<sub>`, `SK = FEEDBACK#<feedbackId>`)

General feedback:
```json
{ "PK": "USER#5f0c…5f60", "SK": "FEEDBACK#01JG3K…", "entityType": "Feedback",
  "GSI2PK": "FEEDBACK#open", "GSI2SK": "2026-12-28T09:12:00.000Z#5f0c…5f60#01JG3K…",
  "category": "idea", "text": "Pouvoir exporter le calendrier", "context": { "screen": "/app/calendar" },
  "status": "open", "createdAt": "2026-12-28T09:12:00.000Z", "requestHash": "9f2c…", "version": 1 }
```

Extraction-problem report with page permission:
```json
{ "PK": "USER#5f0c…5f60", "SK": "FEEDBACK#01JG3M…", "entityType": "Feedback",
  "GSI2PK": "FEEDBACK#open", "GSI2SK": "2026-12-28T09:20:00.000Z#5f0c…5f60#01JG3M…",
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
| `feedbackId` | `idFromKey(sub, 'feedback', <Idempotency-Key>)` (`Id26`); `PutItem` with `attribute_not_exists(PK)` + `ReturnValuesOnConditionCheckFailure: ALL_OLD` → same `requestHash` = replay 200, else 409 `idempotency_key_reused` |
| `category` | `bug`, `idea`, `rule_error`, `other`, `extraction_problem` (the last only with `importRef`) |
| `text` | 1-2,000 code points after trim and control-character removal; stored as written |
| `context.screen` | route pattern, optional |
| `importRef` | ids only, resolved by the server (CL-18): `source` `upload` or `vault`; `docId` when `source = vault` |
| `pagePermissionUntil` | only when the user allowed it: `createdAt + 30 d`; removed at resolve |
| `status` | `open` → `resolved` (no other transition) |
| `GSI2PK` / `GSI2SK` | `FEEDBACK#<status>` / `<createdAt>#<sub>#<feedbackId>` (`gsi2.feedback`) |
| `expiresAt` | only when resolved: `resolvedAt + 365 d` |
| `version` | `If-Match` of resolve |

Exported (002 registry `exported: true`) with the projection `{ feedbackId, category, text, context, importRef: { importId, field }, status, createdAt, resolvedAt }`. Purged with the user partition.

## 3. Access patterns

| AP | Pattern | Key / index | Class · consistency · size |
|---|---|---|---|
| AP-02 (changed) | support metadata: `QUOTA#<quotaMonthOf(PROFILE.timeZone)>`, limit through the D2 resolver; quota reset on the same month (CL-28) | base | L · EC (reset: write) · 1 |
| AP-29 (unchanged writers) | quota reserve/release/commit (007) | base | — |
| AP-31 (refined) | config read: `GetItem CONFIG#ai/CURRENT` (consistent in `api-imports` and `api-admin`; cached 60 s in the worker); history: `Query PK=CONFIG#ai, SK begins_with HIST#, ScanIndexForward=false, Limit=20` | base | H (imports) · SC · 1 / ≤ 20 |
| AP-42 (refined) | inbox: `Query GSI2 GSI2PK=FEEDBACK#<status>, ScanIndexForward=false, Limit=50` (+ `ExclusiveStartKey` from the signed cursor) then `BatchGetItem` ≤ 50 base items; category filter in memory, ≤ 3 index pages per request (AP-11 loop); detail: `GetItem USER#<userId>/FEEDBACK#<id>` (SC) | GSI2 / base | L · EC (list) / SC (detail) · ≤ 50 |
| **AP-57** (new) | allowance: `GetItem PROFILE` (timeZone; already read by the session guard), `GetItem QUOTA#<month>`, `GetItem CONFIG#ai/CURRENT`, `GetItem AISPEND#<utc-month>/TOTAL`, all SC | base | H · SC · 3-4 items (≤ 4 RCU) |
| **AP-58** (new) | config change: `TransactWriteItems` (§4) | base + audit | L · SC · 3 items |
| **AP-59** (new) | report creation: `GetItem IMPORT#<id>/META` (SC, `ownerId`), `GetItem IMPORT#<id>/PROP#<proposalId>` (SC), `GetItem IMPORT#<id>/FILE#<fileId>` (SC), then `PutItem FEEDBACK#` | base | L · SC · 3 reads + 1 write |
| **AP-60** (new) | page access: `GetItem FEEDBACK#` (SC), for vault pages `GetItem USER#<sub>/DOC#<docId>` (SC, `available`), S3 `HeadObject`, presign, audit `PutItem` | base + S3 + audit | L · SC · 1-2 reads |
| resolve | `TransactWriteItems` [Update `FEEDBACK#` `SET status, resolvedAt, resolvedBy, GSI2PK, expiresAt REMOVE pagePermissionUntil ADD version` with `version = :v AND #status = :open`, Put audit]; on failure re-read: `resolved` → 200 replay (§4) | base + audit | L · SC · 2 |

No `Scan`. Every attribute name in every expression goes through `ExpressionAttributeNames` (`status`, `category`, `text`, `context`, `field`, `page`, `source`, `version`, `reason` are reserved or risky).

## 4. Transactions

**Config change (AP-58)**, ≤ 3 items, 2 tables:
1. `Put main CONFIG#ai/CURRENT` (new document, `version = v + 1`, `updatedAt`, `updatedBy`), condition `#version = :v` (or `attribute_not_exists(PK)` when `v = 0`), `ReturnValuesOnConditionCheckFailure: ALL_OLD`.
2. `Put main CONFIG#ai/HIST#<changedAt>#<version6>` with `attribute_not_exists(PK)`.
3. `Put audit AUDIT#<day>#<shard>/<ts>#<auditId>` (002 `auditEntry` keys and GSI keys, TTL 1 year) with `attribute_not_exists(PK)`.

Cancellation reason on item 1 `ConditionalCheckFailed` → 409 `VERSION_CONFLICT` with `details.current` (fresh consistent read); `TransactionConflict` → ≤ 3 retries, then 503. Reasons are read only through `platform/ddb-errors.ts`.

**Feedback create**: a single conditional `PutItem` (no transaction).

**Resolve**, 2 items, 2 tables: `TransactWriteItems` [Update `FEEDBACK#` (condition `#version = :v AND #status = :open`), Put audit `feedback.resolved`]. On `ConditionalCheckFailed`, a consistent re-read: `resolved` → 200 replay with the stored item and no audit entry; another version → 409 `VERSION_CONFLICT`.

**Detail read and page URL**: the audit `PutItem` (`feedback.viewed`, `feedback.page_viewed`) is written **before** the response (002 non-best-effort pattern); if it fails the route answers 503 and no data or URL is returned. **(T002: confirm both patterns.)**

## 5. Sizes and capacity

- `AiConfig`: 3 models × ≈ 120 B settings + ≈ 300 B = ≤ 1 KB (≤ 4 KB with 20 models).
- `AiConfigHistory`: 2 documents + reason ≤ 3 KB (≤ 9 KB worst case).
- `Feedback`: text ≤ 2,000 code points ≤ 8 KB in UTF-8 + ≈ 600 B = ≤ 9 KB (write 9 WCU on-demand units in prod; dev fixed capacity absorbs it with SDK retries).
- Dev load of one acceptance run: ≤ 10 config transactions (≤ 30 writes), ≤ 20 feedback writes, ≤ 100 allowance reads over minutes: far below the 25/25 provisioned total.
- GSI2 `FEEDBACK#open` is a single partition key: ≈ 100 items/month, no hot-key risk at the MVP scale (5× month 12 still < 1 write/s).

## 6. Invariants

1. `CONFIG#ai` never names a model outside `ai.allowedModels`, except an `activeModelId` that a later deploy removed (then readers fall back, CL-14).
2. An import is never pinned to a model that is neither approved, nor the current active model, nor the deploy default.
3. `pagePermissionUntil` exists only on `open` items with `category = extraction_problem` and `importRef`.
4. `expiresAt` exists on `Feedback` only when `status = resolved`.
5. Every `CONFIG#ai/CURRENT` version `n > 0` has exactly one `HIST#…#n` item and one audit entry (atomic, §4) for one year.

## 7. Review (T002)

_To be filled by dynamodb-data-modeler: key and SK order in `CONFIG#ai` (`CURRENT` < `HIST#`), the cross-table transaction (IAM: `api-admin` `PutItem` on audit inside `TransactWriteItems`), the resolve audit idempotency (§4), the GSI2 inbox loop bound, sizes, reserved words, the global v1.11 text._
