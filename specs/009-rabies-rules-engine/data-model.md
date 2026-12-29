# Data model: 009-rabies-rules-engine

> Version 1.0 · 2026-12-29 · Author: se-architect; to be reviewed by dynamodb-data-modeler in T002 (amendments to be marked **(T002)**, review in §7). The global data model **v1.12** is written from §1.
> Baseline: `docs/architecture/data-model.md` v1.11 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY; rules keys of §4.4 and examples of §5.4 designed in v1.0 but never written). Spec: [spec.md](./spec.md) CL-01 to CL-33. Plan: [plan.md](./plan.md) D1 to D16.

## 1. Delta to the global data model (input for v1.12)

| Area | Change |
|---|---|
| §4.4 `RulesCatalog` | **New entity** `RULES#<packId>` / `CATALOG` (read model: published versions, open draft, used ids, verification overlay, `catalogVersion`). Writer `api-rules` only, always in a transaction with an audit item (§3). Readers: `api-rules`, `api-records`, `api-reminders`, `rules-staleness-job` (EC, cached ≤ 10 s) |
| §4.4 `RulesVersion` | **First writer 009** (`api-rules`). Attributes final (§2.2). **`LSI1SK` is not written** (the "effective at D" lookup reads the catalogue): `lsi1.rulesEffective` deprecated. `status` ∈ `draft`, `published` only (`superseded` is **derived** by selection, never stored). Content stays `contentGz` + `contentSha256` + `contentBytes` |
| §4.4 `RulesVerificationState` | **Never written** (replaced by `CATALOG.verification`): `keys.rulesVerificationState` deprecated |
| §4.4 `RulesVerification` | **First writer 009** (history of FR-203, permanent) (§2.3) |
| §4.4 `ReferenceCase` | **Never written** in the MVP: cases are repository fixtures (OQ-9): `keys.referenceCase` deprecated |
| §4.4 `ReferenceCaseRun` | **First writer 009**; `resultsGz` instead of a plain `results` list (§2.4) |
| §5.2 `Pet.rabiesSnapshot` | **Never written**: the rabies status is computed on read (plan D2). Open point 3 closed |
| §4.1 `Notification` | new type `rules_stale` in rules editors' partitions (004 writer `writeNotification`; deterministic id scope `rules-stale`); `link` may start with `/admin/` |
| §6 | AP-12 projection extended; AP-36, AP-37, AP-38 replaced; AP-49 rabies slot filled; new AP-61 to AP-67 (§4) |
| §9 | draft create (3 items), draft update (2), draft discard (3), publication (3), verification (≤ 14) transactions over `main` and `audit` (§3); transaction sizes list |
| §11 | rules items are global (not exported, not purged); `rules_stale` notifications are user-partition items (exported with notifications, purged with the account) |
| §12 | `CATALOG` ≤ ≈ 50 KB (cap rule §5); content ≤ 300 KB compressed (unchanged rule); `RUN#` ≤ ≈ 20 KB; hot-partition note rewritten for the 10 s catalogue cache |
| §14 | `trip-reevaluator` (010) gains a filter pattern for `RulesCatalog` MODIFY (FR-204 signal); no change in 009 (no consumer is added here) |
| §17 | open point 3 closed |

No table, index, stream, TTL attribute or capacity change. No seed item: the first draft is created by `POST /v1/admin/rules/drafts` from the bundled seed.

## 2. Entities

### 2.1 RulesCatalog (`PK = RULES#<packId>`, `SK = CATALOG`)

```json
{ "PK": "RULES#eu-internal", "SK": "CATALOG", "entityType": "RulesCatalog",
  "packId": "eu-internal",
  "published": [
    { "version": "2026.1", "sortKey": "2026.0001", "effectiveFrom": "2026-04-22",
      "publishedAt": "2027-01-10T09:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas",
      "contentSha256": "9ac0…", "engineMajor": 1, "withFailures": false, "runId": "01JH…" },
    { "version": "2027.1", "sortKey": "2027.0001", "effectiveFrom": "2027-06-01",
      "publishedAt": "2027-05-02T08:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas",
      "contentSha256": "41ab…", "engineMajor": 1, "withFailures": true, "runId": "01JJ…" }
  ],
  "draft": { "version": "2027.2", "basedOn": "2027.1", "createdAt": "2027-09-01T10:00:00.000Z", "createdBy": "<staff sub>" },
  "usedVersions": ["2026.1", "2027.1", "2027.2"],
  "verification": {
    "2026.1": { "RULE-RAB-3": { "date": "2027-03-01", "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "at": "2027-03-01T08:12:00.000Z" } }
  },
  "catalogVersion": 7, "updatedAt": "2027-09-01T10:00:00.000Z" }
```

| Attribute | Rule |
|---|---|
| `published` | append-only list in publication order; entries never change; ≤ 200 entries (≈ 300 B each) |
| `draft` | `null` or absent when no draft is open; at most one (OQ-10) |
| `usedVersions` | every id ever assigned (published or discarded), so ids are never reused (CL-17) |
| `verification` | overlay per published version and rule: the **latest** re-verification only (history in `VERIFY#`); only versions that were in force when verified appear |
| `catalogVersion` | starts at 1 at the first write (draft create); condition of every write |

Absent item = no draft and nothing published (fresh environment): readers return `{ published: [], draft: null }`; the first draft create writes it with `attribute_not_exists(PK)`. Readers ignore unknown attributes. Effective last-verified date of rule `r` in version `v` = max(`content.rules[r].lastVerified.date`, `verification[v][r].date`). `byName` is a display snapshot (staff display name at the time), back office only.

### 2.2 RulesVersion (`PK = RULES#<packId>`, `SK = VER#<yyyy.nnnn>`)

Draft:
```json
{ "PK": "RULES#eu-internal", "SK": "VER#2027.0002", "entityType": "RulesVersion",
  "packId": "eu-internal", "version": "2027.2", "status": "draft", "basedOn": "2027.1",
  "effectiveFrom": "2028-01-01", "engineMajor": 1,
  "contentGz": "<Binary: gzip of the canonical RulesVersionContent JSON>", "contentSha256": "77de…", "contentBytes": 84213,
  "createdAt": "2027-09-01T10:00:00.000Z", "createdBy": "<staff sub>",
  "updatedAt": "2027-09-03T15:00:00.000Z", "updatedBy": "<staff sub>", "updatedByName": "Thomas",
  "latestRun": { "runId": "01JK…", "runAt": "2027-09-03T15:05:00.000Z", "contentSha256": "77de…", "passed": 61, "failed": 2, "differs": 3 },
  "version": 4 }
```

Published (same item after the publication transaction):
```json
{ "…": "…", "status": "published", "publishedAt": "2027-09-04T09:00:00.000Z", "publishedBy": "<staff sub>",
  "publishedByName": "Thomas", "justification": "Malta removed from the list by Impl. Reg. … (cases ech-malta-* expect the old list)",
  "publishedRunId": "01JK…", "version": 5 }
```

| Attribute | Rule |
|---|---|
| `status` | `draft` → `published` only (no other transition, no unpublish). Every `UpdateItem`/`DeleteItem` on this item is conditioned `#status = :draft` (FR-202) |
| `effectiveFrom`, `engineMajor` | copies of the content fields (for the catalogue entry and listing without decompressing) |
| `contentGz` | gzip (level 9) of the **canonical** JSON (keys sorted, no whitespace) of `RulesVersionContentSchema`; ≤ 300 KB compressed (413 above) |
| `contentSha256` | SHA-256 hex of the canonical JSON (uncompressed); verified on every load (plan D4) |
| `latestRun` | summary of the newest run of this draft (written by the run route with `#status = :draft`); publication requires `latestRun.contentSha256 = contentSha256` and `latestRun.runId = :runId` |
| `justification` | only when `withFailures`; staff text 10-1,000 code points; also in the audit entry; never logged; shown to rules editors and admins only |
| `version` | optimistic lock of the draft (`If-Match`); 1 at create |

Size: content 50-150 KB JSON → ≈ 10-25 KB gzipped; item ≈ 12-27 KB.

### 2.3 RulesVerification (`PK = RULES#<packId>`, `SK = VERIFY#<yyyy.nnnn>#<ruleCode>#<verifiedAt>`)

```json
{ "PK": "RULES#eu-internal", "SK": "VERIFY#2026.0001#RULE-RAB-3#2027-03-01T08:12:00.000Z", "entityType": "RulesVerification",
  "packId": "eu-internal", "version": "2026.1", "ruleCode": "RULE-RAB-3", "date": "2027-03-01",
  "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "note": "checked art. 10", "verifiedAt": "2027-03-01T08:12:00.000Z",
  "requestId": "<Idempotency-Key hash>" }
```

Permanent (business entity "Rule … verified by, source checked": permanent). Written only in the verification transaction (§3). `requestId` makes a replay with the same `Idempotency-Key` return the stored result (the transaction is built with a `ClientRequestToken` derived from it; a replay after 10 minutes finds the `VERIFY#` items by `Query begins_with VERIFY#<v>#<code>#` and compares `requestId`).

### 2.4 ReferenceCaseRun (`PK = RULES#<packId>`, `SK = RUN#<yyyy.nnnn>#<runAt>`)

```json
{ "PK": "RULES#eu-internal", "SK": "RUN#2027.0002#2027-09-03T15:05:00.000Z", "entityType": "ReferenceCaseRun",
  "runId": "01JK…", "draftVersion": "2027.2", "contentSha256": "77de…", "engineVersion": "1.0.0",
  "comparedWith": "2027.1", "total": 64, "passed": 61, "failed": 2, "differs": 3,
  "resultsGz": "<Binary: gzip of [{ caseId, status, differs, expected, actual }]>", "by": "<staff sub>" }
```

Permanent for runs of published versions and kept for discarded drafts (small; product entity "Reference case results: permanent"). `resultsGz` ≤ ≈ 20 KB.

### 2.5 Notification `rules_stale` (004 entity, `PK = USER#<editorSub>`, `SK = NOTIF#<notificationId>`)

```json
{ "PK": "USER#7d1e…", "SK": "NOTIF#01JM…", "entityType": "Notification",
  "type": "rules_stale", "titleKey": "notifications.rulesStale.title",
  "params": { "count": 2, "rules": "RULE-ECH-1, RULE-NB-1", "version": "2026.1" },
  "link": "/admin/rules", "read": false, "createdAt": "2027-04-23T04:00:01.000Z", "expiresAt": 1811116801 }
```

`notificationId` = 004 deterministic id from `idFromKey(editorSub, 'rules-stale', '<version>|RULE-ECH-1@2026-10-22|RULE-NB-1@2026-10-22')` (time-ordered prefix per the 004 rule), put with `attribute_not_exists(PK)` together with the `COUNTERS ADD unreadNotifications 1` (004 `writeNotification`). TTL 13 months (004). Params carry rule codes and a version only (no personal data).

### 2.6 Read-only use of pet-partition items (005, 003)

| Item | Attributes read | By |
|---|---|---|
| `PET#<petId>/META` | `ownerId`, `species`, `birthDate` (`{ date }` or `{ month, approximate }`), `status` | rabies facts (CL-04); the dashboard already has them from the pets list |
| `PET#<petId>/IDENT` | `type`, `date` | rabies facts |
| `HealthRecord` (vaccination, `isRabies = true`) via LSI2 | `recordId`, `date`, `validFrom`, `validUntil`, `rabiesClassification` (**(T002)** projection extended from the 005 `recordId, date, validUntil`) | rabies facts |

No write to the pet partition by 009.

## 3. Transactions (all built once, retried with a `ClientRequestToken`, audit item from `buildAuditItem`, 008 rules)

| Name | Items | Conditions | Errors |
|---|---|---|---|
| **Draft create** (AP-63) | 1 Put `VER#<new>` (draft, content, `version 1`); 2 Update or Put `CATALOG` (`SET draft = :d, usedVersions = list_append(…), catalogVersion = catalogVersion + 1`); 3 Put audit `rules.draft_created` | 1 `attribute_not_exists(PK)`; 2 `#catalogVersion = :c AND attribute_not_exists(draft)` (or `attribute_not_exists(PK)` on the first write; a `draft` attribute set to `NULL` counts as absent through `attribute_type(draft, :null)`); 3 `attribute_not_exists(PK)` | 2 failed with a draft → 409 `draft_exists` (old item via `ALL_OLD`); stale `catalogVersion` → re-read and retry ≤ 3, then 503 |
| **Draft update** (AP-64) | 1 Update `VER#` (content, checksum, `effectiveFrom`, `engineMajor`, `updatedAt/By/ByName`, `REMOVE latestRun`, `ADD #version :one`); 2 Put audit `rules.draft_updated` | 1 `#status = :draft AND #version = :v` with `ALL_OLD` | absent → 409 `draft_not_found`; `published` → 409 `version_published`; other version → 409 `VERSION_CONFLICT` with `details.current` |
| **Draft discard** (AP-65) | 1 Delete `VER#`; 2 Update `CATALOG` (`REMOVE draft`, `catalogVersion + 1`); 3 Put audit `rules.draft_discarded` | 1 `#status = :draft AND #version = :v`; 2 `#catalogVersion = :c AND draft.#version = :ver` | as draft update |
| **Run** (AP-66) | not a transaction: Put `RUN#` (`attribute_not_exists`), then Update `VER#` `SET latestRun` (`#status = :draft AND contentSha256 = :sha`), then `writeAudit` `rules.cases_run` before the response | `contentSha256` changed meanwhile → 409 `VERSION_CONFLICT` (the run item stays as history) | |
| **Publication** (AP-67) | 1 Update `VER#` (`SET #status = :published, publishedAt, publishedBy, publishedByName, justification?, publishedRunId`, `ADD #version :one`); 2 Update `CATALOG` (`SET published = list_append(published, :entry), catalogVersion + 1 REMOVE draft`); 3 Put audit `rules.version_published` | 1 `#status = :draft AND #version = :v AND contentSha256 = :sha AND latestRun.runId = :runId`; 2 `#catalogVersion = :c AND draft.#version = :ver` | 1 failed → read `ALL_OLD`: published → 409 `version_published`, other → 409 `VERSION_CONFLICT`/`run_required`; 2 failed → retry ≤ 3 after a fresh read, then 503 |
| **Verification** (AP-68) | 1..n Put `VERIFY#<v>#<code>#<at>` (n ≤ 12); n+1 Update `CATALOG` (`SET verification.#v.#code = :entry` per code; the `#v` map is created on first use with `if_not_exists`); n+2 Put audit `rules.verified` | Puts `attribute_not_exists(PK)`; catalogue `#catalogVersion = :c`; the version must be in force (checked on the read, CL-22) | stale catalogue → retry ≤ 3, then 503 |

Capacity (transactional writes cost 2 WCU per KB): draft create ≈ 2 × 27 (VER) + 2 × ≤ 50 (CATALOG, worst) + 2 × 1 (audit) ≈ 60-160 WCU; draft update ≈ 56; publication ≈ 60-160; verification ≈ 30-130. All are rare staff actions; dev fixed capacity (8 WCU/s on `main`) absorbs them through burst capacity and SDK retries (the 008 precedent of 9 KB items). **(T002 to confirm)** whether the `CATALOG` update expression with nested map paths stays within the 4 KB expression limit for 12 rule codes.

IAM: per item action only (`PutItem`, `UpdateItem`, `DeleteItem` on `main` under LeadingKeys `RULES#*`; `PutItem` on `audit`); no `ConditionCheckItem`; the audit-table Deny of `UpdateItem`/`DeleteItem`/`BatchWriteItem` is untouched.

## 4. Access patterns

| AP | Pattern | Key / index | Class · consistency · size |
|---|---|---|---|
| AP-12 (changed) | rabies vaccinations of a pet: `Query LSI2 PK=PET#<petId>, begins_with(LSI2SK, REC#vaccination#)`, `FilterExpression #isRabies = :true`, projection + `validFrom`, `rabiesClassification` (all pages, ≤ 200 records) | LSI2 | H (NFR-004) · **SC** · ≈ 1-3 RCU typical |
| AP-36 (replaced) | effective version at D: `GetItem RULES#<pack>/CATALOG` (EC, cached ≤ 10 s per container), `selectVersion` in memory, then the content by `sortKey`: `GetItem VER#<sortKey>` (EC, `ProjectionExpression contentGz, contentSha256, #status`), cached by `contentSha256` for the container lifetime (immutable) | base | H (cached) · EC · 1 + (cold) ≈ 4-7 RCU |
| AP-37 (replaced) | reference cases: bundled fixtures (no read); run results of a draft: `Query PK=RULES#<pack>, begins_with(SK, RUN#<sortKey>#), ScanIndexForward=false, Limit=1` (back office only; the draft item carries `latestRun`) | base | L · SC · 1 |
| AP-38 (replaced) | last-verified state: from the `CATALOG` overlay + content (no extra read); per-rule history: `Query begins_with(SK, VERIFY#<sortKey>#<ruleCode>#), ScanIndexForward=false, Limit=20` | base | H (cached) / L · EC · ≤ 20 |
| AP-49 (changed) | health status: + the rabies status for today (AP-61 reads, the vaccination query of AP-49 is reused when its projection holds the AP-12 attributes: **(T002)** decide one query or two) | LSI2 + base | H · SC/EC · + ≈ 1 RCU |
| **AP-61** (new) | rabies status of a pet at D: `GetItem PET#<petId>/META` (SC, owner check), `GetItem PET#<petId>/IDENT` (SC), AP-12, AP-36 | base + LSI2 | H · SC · ≈ 3-5 RCU (+ catalogue cache) |
| **AP-62** (new) | dashboard slots: for each active pet of the dashboard (≤ 20, the pets list already gives `META` attributes), `BatchGetItem` of the `IDENT` items (one call, `UnprocessedKeys` retried) + AP-12 per pet (≤ 5 in parallel) + one AP-36 | base + LSI2 | H · SC (EC acceptable for the dashboard: **(T002)** decide) · ≈ 1.5 RCU per pet |
| **AP-63 to AP-68** | rules writes (§3) | base + audit | L · SC |
| **AP-69** (new) | admin overview: `GetItem CATALOG` (SC) + `GetItem VER#<draft>` (SC, metadata projection without `contentGz`) | base | L · SC · ≈ 1-8 RCU |
| **AP-70** (new) | version view: `GetItem VER#<sortKey>` (SC) + AP-38 history per rule on demand | base | L · SC · ≈ 4-7 RCU |
| **AP-71** (new) | public page: AP-36 for today (cached) + the upcoming entry of the catalogue | base | H (cached, `max-age=300`) · EC · ≈ 0 amortised |
| **AP-72** (new) | staleness job: `GetItem CATALOG` + content (EC); Cognito `ListUsersInGroup`; per member `writeNotification` (2-item transaction) | base + Cognito | J (daily) · EC · 1 + n |

No `Scan`. Every attribute name in every expression goes through `ExpressionAttributeNames` (project rule, `expectAllCommandsSafe`). DynamoDB reserved words among the 009 names include `status`, `source`, `date`, `by`, `count` and `name` (T002 confirms the full list against the AWS reserved-word list); `version`, `draft`, `published`, `verification`, `note`, `results` and the rule-code map keys (`RULE-RAB-3` contains `-`, so it can only be used through a placeholder) are aliased anyway.

## 5. Sizes and limits

- `CATALOG`: ≈ 1 KB + 300 B per published version + ≈ 200 B per verified rule per version. 50 versions with 12 re-verified rules each ≈ 136 KB worst; expected (2-4 versions/year, MVP) < 10 KB. **Cap rule**: the verification overlay keeps entries only for versions not superseded for more than 24 months; T002 to confirm or propose a split (`CATALOG#VERIFY#<v>`) if the projection exceeds 100 KB.
- `VER#`: ≤ 300 KB compressed content (413 above) + ≈ 1 KB metadata.
- `RUN#`: ≈ 64 cases × ≈ 250 B ≈ 16 KB raw, ≈ 4 KB gzipped.
- Rabies reads per evaluation: META 0.5 + IDENT 0.5 (SC 1 each) + LSI2 ≈ 1-3 RCU SC: ≤ 5 RCU; dashboard with 2 pets ≈ 6 RCU SC; dev burst absorbs dashboard bursts (5 users at once ≈ 30 RCU).
- Hot partition: `RULES#eu-internal` is read by every evaluation; with the 10 s catalogue cache and the per-container content cache, uncached reads are ≤ 1 per 10 s per warm container plus cold starts: at 10× month-12 scale, < 5 reads/s on the partition (limit 3,000 RCU/s).

## 6. Invariants

1. A `RulesVersion` with `status = published` is never updated or deleted (every write path is conditioned on `draft`; SC-009-003).
2. `CATALOG.published[*]` entries are append-only and each matches a `VER#` item with `status = published` and the same `contentSha256`.
3. At most one draft per pack, and `CATALOG.draft.version` names it.
4. A version id appears at most once in `usedVersions` and is never reassigned.
5. A published version has a run whose `contentSha256` equals its content checksum, and `withFailures = (run.failed > 0)`; `justification` exists iff `withFailures`.
6. Every published version's content has `lastVerified` on every rule (CL-21).
7. Every write to `RULES#*` has exactly one audit entry (in the same transaction, or before the response for runs).
8. No rabies status, snapshot or rules-derived value is written to a pet or user partition (except `rules_stale` notifications).
9. Single writers: `RULES#*` only `api-rules`; `rules_stale` notifications only `rules-staleness-job`.

## 7. Review (T002)

To be filled by dynamodb-data-modeler: keys and order (`CATALOG` sorts before `RUN#`, `VER#`, `VERIFY#`; `begins_with VER#` does not match `VERIFY#` because of the `#` after `VER`: confirm), catalogue update expressions and size cap, AP-12 projection and AP-49 reuse, AP-62 consistency choice, transaction capacity on dev, reserved words, invariants, open point 3 closure, deprecations in `keys.ts`.
