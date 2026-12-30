# Data model: 009-rabies-rules-engine

> Version 1.1 · 2026-12-29 · Author: se-architect (1.0); reviewed by dynamodb-data-modeler in T002 (amendments marked **(T002)**, review in §7). The global data model **v1.12** is written from §1.
> Baseline: `docs/architecture/data-model.md` v1.11 (single table `truffe-pet-health-<env>-main`, `audit` table, LSI1, LSI2, GSI1, GSI2 KEYS_ONLY; rules keys of §4.4 and examples of §5.4 designed in v1.0 but never written). Spec: [spec.md](./spec.md) CL-01 to CL-33. Plan: [plan.md](./plan.md) D1 to D16.

## 1. Delta to the global data model (input for v1.12)

| Area | Change |
|---|---|
| §4.4 `RulesCatalog` | **New entity** `RULES#<packId>` / `CATALOG` (read model: published versions, open draft, used ids, verification overlay, `catalogVersion`). Writer `api-rules` only, always in a transaction with an audit item (§3). Readers: `api-rules`, `api-records`, `api-reminders`, `rules-staleness-job` (EC, cached ≤ 10 s) |
| §4.4 `RulesVersion` | **First writer 009** (`api-rules`). Attributes final (§2.2). **`LSI1SK` is not written** (the "effective at D" lookup reads the catalogue): `lsi1.rulesEffective` deprecated. `status` ∈ `draft`, `published` only (`superseded` is **derived** by selection, never stored). Content stays `contentGz` + `contentSha256` + `contentBytes`. **(T002)** The display id is stored as **`versionId`** (string `2027.2`), because `version` is the table-wide numeric optimistic lock (global §2.1); the v1.0 examples had both under the same name |
| §4.4 `RulesVerificationState` | **Never written** (replaced by `CATALOG.verification`): `keys.rulesVerificationState` deprecated |
| §4.4 `RulesVerification` | **First writer 009** (history of FR-203, permanent) (§2.3). **(T002)** `versionId`, not `version` |
| §4.4 `ReferenceCase` | **Never written** in the MVP: cases are repository fixtures (OQ-9): `keys.referenceCase` deprecated |
| §4.4 `ReferenceCaseRun` | **First writer 009**; `resultsGz` instead of a plain `results` list (§2.4). **(T002)** Written in a 3-item transaction with the `latestRun` update and the audit entry (§3) |
| §5.2 `Pet.rabiesSnapshot` | **Never written**: the rabies status is computed on read (plan D2). Open point 3 closed |
| §4.1 `Notification` | new type `rules_stale` in rules editors' partitions (004 writer `writeNotification`); `link` may start with `/admin/`. **(T002)** The id is the 004 `notificationIdAt(at, dedupeKey)` with a deterministic `at` (§2.5), not an `idFromKey` scope: no `rules-stale` entry in `ID_SCOPES` |
| §3 | **(T002)** LSI1 no longer serves AP-36 (rules); LSI2 serves AP-12 strongly consistent and the 009 rabies reads |
| §6 | AP-12 projection extended (SC); AP-36, AP-37, AP-38 replaced; AP-49 rabies slot filled (**(T002)** one vaccination query, §4); new AP-61 to AP-72 (§4) |
| §9 | draft create (3 items), draft update (2), draft discard (3), **(T002)** run (3), publication (3), verification (≤ 14) transactions over `main` and `audit` (§3); transaction sizes list |
| §11 | rules items are global (not exported, not purged); `rules_stale` notifications are user-partition items (exported with notifications, purged with the account). **(T002)** The `api-admin` allow-list does **not** gain `RULES#*`: 009 adds the separate `api-rules` function |
| §12 | `CATALOG` expected < 10 KB, design bound 50 KB, pruning above 64 KB and hard guard 200 KB (§5); content ≤ 300 KB compressed (unchanged rule); `RUN#` ≤ ≈ 20 KB; hot-partition note rewritten for the 10 s catalogue cache |
| §14 | `trip-reevaluator` (010) gains a filter pattern for `RulesCatalog` MODIFY (FR-204 signal); no change in 009 (no consumer is added here). **(T002)** The "FR-157 rabies snapshot refresh" purpose is removed; 010 must ignore catalogue MODIFY records that are not publications (§7 F-13) |
| §15 | **(T002)** No rules seed script: the first draft is created by the API from the bundled seed |
| §17 | open point 3 closed |

No table, index, stream, TTL attribute or capacity change. No seed item: the first draft is created by `POST /v1/admin/rules/drafts` from the bundled seed.

## 2. Entities

### 2.1 RulesCatalog (`PK = RULES#<packId>`, `SK = CATALOG`)

```json
{ "PK": "RULES#eu-internal", "SK": "CATALOG", "entityType": "RulesCatalog",
  "packId": "eu-internal",
  "published": [
    { "versionId": "2026.1", "sortKey": "2026.0001", "effectiveFrom": "2026-04-22",
      "publishedAt": "2027-01-10T09:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas",
      "contentSha256": "9ac0…", "engineMajor": 1, "withFailures": false, "runId": "01JH…" },
    { "versionId": "2027.1", "sortKey": "2027.0001", "effectiveFrom": "2027-06-01",
      "publishedAt": "2027-05-02T08:00:00.000Z", "publishedBy": "<staff sub>", "publishedByName": "Thomas",
      "contentSha256": "41ab…", "engineMajor": 1, "withFailures": true, "runId": "01JJ…" }
  ],
  "draft": { "versionId": "2027.2", "sortKey": "2027.0002", "basedOn": "2027.1", "createdAt": "2027-09-01T10:00:00.000Z", "createdBy": "<staff sub>" },
  "usedVersions": ["2026.1", "2027.1", "2027.2"],
  "verification": {
    "2026.1": { "RULE-RAB-3": { "date": "2027-03-01", "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "at": "2027-03-01T08:12:00.000Z" } }
  },
  "catalogVersion": 7, "updatedAt": "2027-09-01T10:00:00.000Z" }
```

| Attribute | Rule |
|---|---|
| `published` | append-only list in publication order; entries never change; ≤ 200 entries (≈ 300-500 B each). **(T002)** entry key `versionId` (+ `sortKey`, the `VER#` suffix, so readers never recompute it) |
| `draft` | absent when no draft is open; at most one (OQ-10). **(T002)** Writers never store `NULL`: discard and publication `REMOVE` it. Readers treat absent and `NULL` alike; the create condition accepts both (§3) |
| `usedVersions` | every id ever assigned (published or discarded), so ids are never reused (CL-17). List of strings, appended only under the `catalogVersion` condition |
| `verification` | overlay per published version and rule: the **latest** re-verification only (history in `VERIFY#`); only versions that were in force when verified appear. Map keys are display ids (`2026.1`) and rule codes (`RULE-RAB-3`): both contain `.` or `-`, so they are only ever addressed through `ExpressionAttributeNames` placeholders. **(T002)** The first write stores `verification: {}` and `published: []`, so later updates can address `verification.#v` without creating parents |
| `catalogVersion` | starts at 1 at the first write (draft create); +1 on every write; condition of every write |

Absent item = no draft and nothing published (fresh environment): readers return `{ published: [], draft: null }`; the first draft create writes it with `attribute_not_exists(PK)`. Readers ignore unknown attributes. Effective last-verified date of rule `r` in version `v` = max(`content.rules[r].lastVerified.date`, `verification[v][r].date`). `byName` and `publishedByName` are display snapshots (staff display name at the time), back office only: **(T002)** owner and public views (`rules/view.ts`, the public route) never copy `publishedBy*` or `verification.*.by`/`byName` (OQ-13).

### 2.2 RulesVersion (`PK = RULES#<packId>`, `SK = VER#<yyyy.nnnn>`)

Draft:
```json
{ "PK": "RULES#eu-internal", "SK": "VER#2027.0002", "entityType": "RulesVersion",
  "packId": "eu-internal", "versionId": "2027.2", "status": "draft", "basedOn": "2027.1",
  "effectiveFrom": "2028-01-01", "engineMajor": 1,
  "contentGz": "<Binary: gzip of the canonical RulesVersionContent JSON>", "contentSha256": "77de…", "contentBytes": 84213,
  "createdAt": "2027-09-01T10:00:00.000Z", "createdBy": "<staff sub>",
  "updatedAt": "2027-09-03T15:00:00.000Z", "updatedBy": "<staff sub>", "updatedByName": "Thomas",
  "latestRun": { "runId": "01JK…", "runAt": "2027-09-03T15:05:00.000Z", "contentSha256": "77de…", "engineVersion": "1.0.0", "total": 64, "passed": 61, "failed": 2, "differs": 3 },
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
| `versionId` | **(T002)** display id (`2027.2`, no leading zeros after the dot); the `SK` suffix is `rulesVersionSortKey(versionId)`. Routes compare the item's `versionId` with the path value and answer 404 on a mismatch, so a non-canonical path such as `2027.02` (same sort key) never resolves |
| `status` | `draft` → `published` only (no other transition, no unpublish). Every `UpdateItem`/`DeleteItem` on this item is conditioned `#status = :draft` (FR-202) |
| `effectiveFrom`, `engineMajor` | copies of the content fields (for the catalogue entry and listing without decompressing) |
| `contentGz` | gzip (level 9) of the **canonical** JSON (keys sorted, no whitespace) of `RulesVersionContentSchema`; ≤ 300 KB compressed (413 above) |
| `contentSha256` | SHA-256 hex of the canonical JSON (uncompressed); verified on every load (plan D4) |
| `latestRun` | summary of the newest run of this draft (written by the run transaction with `#status = :draft AND contentSha256 = :sha`); a run does **not** bump `version` (the editor's `If-Match` stays valid). Publication requires `latestRun.runId = :runId` (condition) and `latestRun.contentSha256 = contentSha256`. **(T002)** `latestRun.engineVersion` is stored and the publish handler refuses with 409 `run_required` when it differs from the deployed `ENGINE_VERSION` (the cases must have run on the engine that will evaluate the version) |
| `justification` | only when `withFailures`; staff text 10-1,000 code points; also in the audit entry; never logged; shown to rules editors and admins only |
| `version` | optimistic lock of the draft (`If-Match`); 1 at create; +1 on update and publication |

Size: content 50-150 KB JSON → ≈ 10-25 KB gzipped; item ≈ 12-27 KB. The item has no LSI or GSI key, so no index write amplification.

### 2.3 RulesVerification (`PK = RULES#<packId>`, `SK = VERIFY#<yyyy.nnnn>#<ruleCode>#<verifiedAt>`)

```json
{ "PK": "RULES#eu-internal", "SK": "VERIFY#2026.0001#RULE-RAB-3#2027-03-01T08:12:00.000Z", "entityType": "RulesVerification",
  "packId": "eu-internal", "versionId": "2026.1", "ruleCode": "RULE-RAB-3", "date": "2027-03-01",
  "by": "<staff sub>", "byName": "Thomas", "source": "EUR-Lex 2026/133", "note": "checked art. 10", "verifiedAt": "2027-03-01T08:12:00.000Z",
  "requestId": "<sha256(sub + Idempotency-Key), hex>" }
```

Permanent (business entity "Rule … verified by, source checked": permanent). Written only in the verification transaction (§3); all items of one request share one `verifiedAt` (`toISOString()`, fixed width, so the SK sorts by time). **(T002)** Replay of the same `Idempotency-Key` (CL-22): before building the transaction the handler runs `Query begins_with(SK, VERIFY#<sortKey>#<firstRuleCode>#), ScanIndexForward=false, Limit=1` (SC) and returns the stored result when `requestId` matches; the same check runs again on the stale-catalogue retry path, so two concurrent identical requests write once (the loser fails on `catalogVersion`, re-reads and finds the `requestId`). The `ClientRequestToken` covers only the retries of one built request (008 rule) and is derived from the built request (≤ 36 characters, §3), never from the `Idempotency-Key` alone: a later request with the same key but new timestamps would otherwise fail with `IdempotentParameterMismatchException`.

### 2.4 ReferenceCaseRun (`PK = RULES#<packId>`, `SK = RUN#<yyyy.nnnn>#<runAt>#<runId>`)

```json
{ "PK": "RULES#eu-internal", "SK": "RUN#2027.0002#2027-09-03T15:05:00.000Z#01JK…", "entityType": "ReferenceCaseRun",
  "packId": "eu-internal", "runId": "01JK…", "draftVersion": "2027.2", "contentSha256": "77de…", "engineVersion": "1.0.0",
  "comparedWith": "2027.1", "total": 64, "passed": 61, "failed": 2, "differs": 3,
  "resultsGz": "<Binary: gzip of [{ caseId, status, differs, expected, actual }]>", "by": "<staff sub>", "runAt": "2027-09-03T15:05:00.000Z" }
```

Permanent for runs of published versions and kept for discarded drafts (small; product entity "Reference case results: permanent"). `resultsGz` ≤ ≈ 20 KB. **(T002)** Stored only when the run transaction commits (§3): a run on content that changed meanwhile stores nothing and answers 409.

### 2.5 Notification `rules_stale` (004 entity, `PK = USER#<editorSub>`, `SK = NOTIF#<notificationId>`)

```json
{ "PK": "USER#7d1e…", "SK": "NOTIF#01JM…", "entityType": "Notification",
  "type": "rules_stale", "channel": "inapp", "titleKey": "notifications.rulesStale.title",
  "params": { "count": 2, "rules": "RULE-ECH-1, RULE-NB-1", "version": "2026.1" },
  "link": "/admin/rules", "read": false, "createdAt": "2027-04-23T04:00:01.000Z", "expiresAt": 1811116801 }
```

**(T002)** Written through the 004 `writeNotification({ sub, type: 'rules_stale', at, dedupeKey, titleKey, params, link })`, which computes `notificationId = notificationIdAt(at, dedupeKey)` and puts it with `attribute_not_exists(PK)` together with `COUNTERS ADD unreadNotifications 1`. `dedupeKey = rules-stale#<packId>#<versionId>#<code>@<date>|<code>@<date>…` (codes sorted, `missing` for a rule without a date). `at` must not be the clock (the 004 rule, otherwise every daily run writes a new id): `at` = 00:00 Europe/Paris, as a UTC instant, of the latest **due day** in the stale set, where a rule's due day = effective last-verified date + 6 calendar months (missing date: the version's `publishedAt` day). The same stale set therefore always gives the same id (OQ-8), and a new stale rule gives a new, recent id that sorts first in the centre. TTL 13 months (004). Params carry rule codes and a version only (no personal data).

### 2.6 Read-only use of pet-partition items (005, 003)

| Item | Attributes read | By |
|---|---|---|
| `PET#<petId>/META` | `ownerId`, `species`, `birthDate` (`{ date }` or `{ month, approximate }`), `status` | rabies facts (CL-04); the dashboard already has them from the GSI1 pets list (EC copy, §4 AP-62). **(T002)** On the rabies-status and health-status routes the owner check read (`loadOwnedPet`) must be SC and include `birthDate` |
| `PET#<petId>/IDENT` | `type`, `date` | rabies facts |
| `HealthRecord` (vaccination, `isRabies = true`) via LSI2 | `recordId`, `date`, `validFrom`, `validUntil`, `rabiesClassification` (**(T002)** projection extended from the 005 `recordId, date, validUntil`); **(T002)** + `isRabies` when the AP-49 query is shared (§4) | rabies facts |

No write to the pet partition by 009.

## 3. Transactions (all built once, retried with a `ClientRequestToken`, audit item from `buildAuditItem`, 008 rules)

**(T002)** Common rules: (1) every attribute name goes through a placeholder (`#status`, `#version`, `#cv` = `catalogVersion`, `#draft`, `#vid` = `versionId`, `#pub` = `published`, `#ver` = `verification`, `#sha` = `contentSha256`, `#latestRun`, `#runId`, map keys `#v` = `<versionId>`, `#o<n>` = pruned version ids); (2) `ReturnValuesOnConditionCheckFailure: ALL_OLD` on every main-table item, cancellation reasons read only through `platform/ddb-errors.ts`, by item index; (3) the `ClientRequestToken` is a digest of the built request (for example the first 36 hex characters of SHA-256 over the serialised items; the API limit is 36 characters), so a rebuilt request after a stale-catalogue re-read gets a new token; (4) the transaction instant and `auditId` are fixed when the request is built; (5) `TransactionConflict`, throttling and capacity reasons are retried (bounded) and never mapped to 404/409.

| Name | Items | Conditions | Errors |
|---|---|---|---|
| **Draft create** (AP-63) | 1 Put `VER#<new>` (draft, content, `version 1`); 2 first write: Put `CATALOG` (`published: []`, `draft`, `usedVersions: [id]`, `verification: {}`, `catalogVersion 1`); otherwise Update `CATALOG` `SET #draft = :draft, #used = list_append(#used, :ids), #cv = #cv + :one, #ua = :now`; 3 Put audit `rules.draft_created` | 1 `attribute_not_exists(PK)`; 2 Put: `attribute_not_exists(PK)`; Update: `#cv = :cv AND (attribute_not_exists(#draft) OR attribute_type(#draft, :nullType))` with **`:nullType = 'NULL'`** (the type name string, not a null value) **(T002)**; 3 `attribute_not_exists(PK)` | 2 failed and `ALL_OLD.draft` present → 409 `draft_exists` (`version` = `ALL_OLD.draft.versionId`); otherwise (stale `catalogVersion`, or the catalogue appeared since the read) → re-read SC, rebuild (new id, new token), retry ≤ 3, then 503; 1 failed → invariant breach (an id outside `usedVersions`): 503 and log `RulesInvariantBroken` |
| **Draft update** (AP-64) | 1 Update `VER#` `SET #gz = :gz, #sha = :sha, #bytes = :bytes, #ef = :ef, #em = :em, #ua = :now, #ub = :sub, #ubn = :name REMOVE #latestRun ADD #version :one`; 2 Put audit `rules.draft_updated` | 1 `#status = :draft AND #version = :v` (`ALL_OLD`) | no old item → 409 `draft_not_found`; `published` → 409 `version_published`; other version → 409 `VERSION_CONFLICT` with `details.current` |
| **Draft discard** (AP-65) | 1 Delete `VER#`; 2 Update `CATALOG` `REMOVE #draft SET #cv = #cv + :one, #ua = :now`; 3 Put audit `rules.draft_discarded` | 1 `#status = :draft AND #version = :v`; 2 `#cv = :cv AND #draft.#vid = :id` | 1 as draft update; only 2 → re-read, retry ≤ 3, then 503 |
| **Run** (AP-66) **(T002: now a transaction)** | 1 Put `RUN#<sortKey>#<runAt>#<runId>`; 2 Update `VER#` `SET #latestRun = :run` (no `version` bump); 3 Put audit `rules.cases_run` | 1 `attribute_not_exists(PK)`; 2 `#status = :draft AND #sha = :sha` (`ALL_OLD`); 3 `attribute_not_exists(PK)` | 2: no old item → 409 `draft_not_found`, `published` → 409 `version_published`, checksum changed → 409 `VERSION_CONFLICT` (nothing stored); 1 cannot collide (the run id is part of the key) |
| **Publication** (AP-67) | 1 Update `VER#` `SET #status = :published, #pa = :now, #pb = :sub, #pbn = :name, #prid = :runId [, #just = :just] ADD #version :one`; 2 Update `CATALOG` `SET #pub = list_append(if_not_exists(#pub, :empty), :entry), #cv = #cv + :one, #ua = :now REMOVE #draft [, #ver.#o1 …]` (pruning, §5); 3 Put audit `rules.version_published` | 1 `#status = :draft AND #version = :v AND #sha = :sha AND #latestRun.#runId = :runId`; 2 `#cv = :cv AND #draft.#vid = :id` | 1 failed → read `ALL_OLD`: absent → 409 `draft_not_found`, published → 409 `version_published`, other `version` → 409 `VERSION_CONFLICT`, other run → 409 `run_required`; 2 failed → retry ≤ 3 after a fresh read, then 503 |
| **Verification** (AP-68) | 1..n Put `VERIFY#<sortKey>#<code>#<verifiedAt>` (n ≤ 12, one shared `verifiedAt`); n+1 Update `CATALOG` **(T002)** `SET #ver.#v = :overlay, #cv = #cv + :one, #ua = :now [REMOVE #ver.#o1 …]`, where `:overlay` = the overlay of that version from the read merged with the new entries (one document path); n+2 Put audit `rules.verified` | Puts `attribute_not_exists(PK)`; catalogue `#cv = :cv` (it pins the read, so the merge and the "in force today" check of CL-22 stay valid); audit `attribute_not_exists(PK)` | stale catalogue → requestId check (§2.3), re-read, retry ≤ 3, then 503 |

**(T002) Why the verification update writes one map path.** The 1.0 text set `verification.#v.#code = :entry` per code and created `#v` "with `if_not_exists`". That fails in two ways: setting a nested path whose parent map is missing is a `ValidationException` ("document path provided in the update expression is invalid"), and `SET #ver.#v = if_not_exists(#ver.#v, :empty), #ver.#v.#c1 = :e1` puts two overlapping paths in one expression (also a `ValidationException`). Writing the merged map of the version under the `catalogVersion` condition has neither problem. Expression length: ≈ 80-120 bytes, plus ≈ 12 bytes per pruned version; the per-code form would also have fitted (≈ 25 bytes per code, ≈ 0.3 KB for 12 codes, far below the 4 KB expression limit), so the limit is not the constraint.

**Capacity** (transactional writes cost 2 WCU per KB per item, an update costs the larger of the old and new item size; `RULES#` items have no LSI or GSI key, so no index copies): draft create ≈ 2 × 27 (VER) + 2 × 2-10 (CATALOG, typical) + 2 × 1 (audit table) ≈ 60-80 WCU on `main`; draft update ≈ 56; discard ≈ 60-75; run ≈ 2 × (≤ 5 + 27) ≈ 66 (worst with a 20 KB `resultsGz` ≈ 96); publication ≈ 60-80 typical, ≈ 160 with a 50 KB catalogue; verification ≈ 2 × 12 × 1 + 2 × 2-10 ≈ 30-45 typical, ≈ 125 with a 50 KB catalogue. **(T002) Confirmed**: all are rare staff actions (rate limits 60 writes and 30 runs per hour per editor); dev fixed capacity (8 WCU/s on `main`, up to 2,400 WCU of burst credit) absorbs them through burst capacity and SDK retries (the 008 precedent). The theoretical worst, a 300 KB compressed draft, costs ≈ 600 WCU per transaction and needs ≈ 75 s of unused dev capacity: acceptable for a staff action (503 then retry); prod is on-demand. Audit items also write the audit GSI1 and GSI2 (≈ 1 WCU each, 3 WCU provisioned per index in dev).

IAM: per item action only (`PutItem`, `UpdateItem`, `DeleteItem` on `main` under LeadingKeys `RULES#*`; `PutItem` on `audit`); no `ConditionCheckItem`; the audit-table Deny of `UpdateItem`/`DeleteItem`/`BatchWriteItem` is untouched. `DeleteItem` is used by the draft discard only.

## 4. Access patterns

| AP | Pattern | Key / index | Class · consistency · size |
|---|---|---|---|
| AP-12 (changed) | rabies vaccinations of a pet: `Query LSI2 PK=PET#<petId>, begins_with(LSI2SK, REC#vaccination#)`, `FilterExpression #isRabies = :true`, projection + `validFrom`, `rabiesClassification` (all pages, ≤ 200 records). The filter does not lower the read cost (charged on every vaccination item read) | LSI2 | H (NFR-004) · **SC** · ≈ 1-3 RCU typical |
| AP-36 (replaced) | effective version at D: `GetItem RULES#<pack>/CATALOG` (EC, cached ≤ 10 s per container, refreshed lazily on access, no timer), `selectVersion` in memory, then the content by `sortKey`: `GetItem VER#<sortKey>` (EC, `ProjectionExpression contentGz, contentSha256, versionId`), cached by `contentSha256` for the container lifetime (immutable). **(T002)** The loader checks the checksum against the catalogue entry, **not** `status`: an EC read just after a publication can still return the pre-publication image (`status = draft`, same content). On a checksum mismatch it retries once with `ConsistentRead`, then `RulesContentInvalid` (fail safe) | base | H (cached) · EC · 1 + (cold) ≈ 4 RCU (≈ 7 on the SC retry) |
| AP-37 (replaced) | reference cases: bundled fixtures (no read); run results of a draft: `Query PK=RULES#<pack>, begins_with(SK, RUN#<sortKey>#), ScanIndexForward=false, Limit=1` (back office only; the draft item carries `latestRun`) | base | L · SC · 1 |
| AP-38 (replaced) | last-verified state: from the `CATALOG` overlay + content (no extra read); per-rule history: `Query begins_with(SK, VERIFY#<sortKey>#<ruleCode>#), ScanIndexForward=false, Limit=20`. **(T002)** SC in the back office (shown right after a verification); the trailing `#` keeps `RULE-NAT-1` from matching `RULE-NAT-10` | base | H (cached) / L · SC (history) · ≤ 20 |
| AP-49 (changed) | health status: + the rabies status for today. **(T002) Decision: one query.** The existing AP-49 vaccination query (`begins_with REC#vaccination#`, all pages, already `ConsistentRead` in the 005 code) adds `validFrom`, `rabiesClassification` and `isRabies` to its projection; the rabies facts keep the items with `isRabies = true` in memory. A second AP-12 query would read the same items again (same RCU) and could see a different snapshot. + `GetItem IDENT` (SC) + the cached catalogue; `META` comes from the route's owner check | LSI2 + base | H · SC · + ≈ 1 RCU |
| **AP-61** (new) | rabies status of a pet at D: `GetItem PET#<petId>/META` (SC, owner check), `GetItem PET#<petId>/IDENT` (SC), AP-12, AP-36 (the two `GetItem` and the query in parallel after the owner check, or all three in parallel with the owner check applied before the response) | base + LSI2 | H · SC · ≈ 3-5 RCU (+ catalogue cache) |
| **AP-62** (new) | dashboard slots: for each active pet of the dashboard (≤ 20, the pets list already gives `META` attributes), `BatchGetItem` of the `IDENT` items (one call, `ConsistentRead: true`, `UnprocessedKeys` retried) + AP-12 per pet (≤ 5 in parallel) + one AP-36. **(T002) Decision: SC** for `IDENT` and AP-12 (FR-157 "visible in the next request" after an identification or record change; the extra cost is ≈ 1 RCU per pet, ≈ USD 0.01/month at month 12 on-demand); the `META` attributes come from the 005 GSI1 pets list (EC, < 1 s lag), accepted for the dashboard only. Rejected: reading identifications through GSI1 `CHIP#` (EC, and an `IDENT` without a number has no GSI1 copy) | base + LSI2 | H · SC · ≈ 1.5-2 RCU per pet |
| **AP-63 to AP-68** | rules writes (§3) | base + audit | L · SC |
| **AP-69** (new) | admin overview: `GetItem CATALOG` (SC) + `GetItem VER#<draft>` (SC, metadata projection without `contentGz`; the read is still charged on the full item size) | base | L · SC · ≈ 1-8 RCU |
| **AP-70** (new) | version view: `GetItem VER#<sortKey>` (SC) + AP-38 history per rule on demand | base | L · SC · ≈ 4-7 RCU |
| **AP-71** (new) | public page: AP-36 for today (cached) + the upcoming entry of the catalogue | base | H (cached, `max-age=300`) · EC · ≈ 0 amortised |
| **AP-72** (new) | staleness job: `GetItem CATALOG` + content (EC); Cognito `ListUsersInGroup`; per member `writeNotification` (2-item transaction) | base + Cognito | J (daily) · EC · 1 + n |

No `Scan`. Every attribute name in every expression goes through `ExpressionAttributeNames` (project rule, `expectAllCommandsSafe`). **(T002) Reserved-word check** against the AWS list: the 009 attribute names that are DynamoDB reserved words are `status`, `source`, `date`, `by`, `at`, `count`, `name`, `type`, `total`, `read` and `rules` (the last two only as notification attribute and param names); not reserved but aliased anyway: `version`, `versionId`, `draft`, `published`, `verification`, `note`, `results`, `passed`, `failed`, `differs`, `catalogVersion`, `usedVersions`, `latestRun`, `runId`, `isRabies`, `validFrom`, `validUntil`, `rabiesClassification`. Map keys `2026.1` (contains `.`, which would otherwise be read as a nested path) and `RULE-RAB-3` (contains `-`) can only be addressed through placeholders.

## 5. Sizes and limits

- `CATALOG`: ≈ 1 KB + 300-500 B per published version + ≈ 250 B per verified rule per version (≤ ≈ 1 KB with a 200-character four-byte source). Expected (2-4 versions/year, MVP) < 10 KB; design bound 50 KB. **(T002) Cap rule confirmed with a size trigger**: a writer that would store more than 64 KB (marshalled size) removes, in the same update, the overlay entries of the oldest versions superseded for more than 24 months (`REMOVE #ver.#o<n>`; the history stays in `VERIFY#`, and a past-date evaluation on such a version falls back to the content's `lastVerified` dates); above 200 KB after pruning the write is refused (503, log `RulesCatalogTooLarge`; runbook: split the overlay into `CATALOG#VERIFY#<sortKey>` items, a reader change). No split in the MVP: `published` alone stays below 100 KB for 200 versions.
- `VER#`: ≤ 300 KB compressed content (413 above) + ≈ 1 KB metadata.
- `RUN#`: ≈ 64 cases × ≈ 250 B ≈ 16 KB raw, ≈ 4 KB gzipped; guard ≤ 20 KB gzipped (the 1.11 chunk rule `RUN#<v>#<ts>#<nn>` stays the fallback).
- Rabies reads per evaluation: META 0.5 + IDENT 0.5 (SC 1 each) + LSI2 ≈ 1-3 RCU SC: ≤ 5 RCU; dashboard with 2 pets ≈ 4-6 RCU SC; dev burst absorbs dashboard bursts (5 users at once ≈ 30 RCU against 11 RCU/s and 3,300 RCU of burst credit).
- Hot partition: `RULES#eu-internal` is read by every evaluation; with the 10 s catalogue cache and the per-container content cache, uncached reads are ≤ 1 per 10 s per warm container plus cold starts: at 10× month-12 scale (≈ 30 warm containers over 3 functions), < 5 reads/s on the partition, ≤ 25 RCU/s with a 50 KB catalogue (limit 3,000 RCU/s).

## 6. Invariants

1. A `RulesVersion` with `status = published` is never updated or deleted (every write path is conditioned on `draft`; SC-009-003).
2. `CATALOG.published[*]` entries are append-only and each matches a `VER#` item with `status = published` and the same `contentSha256`.
3. At most one draft per pack, and `CATALOG.draft.versionId` names it. **(T002)** Conversely, every `VER#` item with `status = draft` is the one named by `CATALOG.draft` (create, discard and publication change both in one transaction).
4. A version id appears at most once in `usedVersions` and is never reassigned.
5. A published version has a run whose `contentSha256` equals its content checksum, and `withFailures = (run.failed > 0)`; `justification` exists iff `withFailures`. **(T002)** That run was made by the engine version deployed at publication (`latestRun.engineVersion = ENGINE_VERSION`, handler check).
6. Every published version's content has `lastVerified` on every rule (CL-21).
7. Every write to `RULES#*` has exactly one audit entry in the same transaction. **(T002)** Runs included (the run is now a transaction).
8. No rabies status, snapshot or rules-derived value is written to a pet or user partition (except `rules_stale` notifications).
9. Single writers: `RULES#*` only `api-rules`; `rules_stale` notifications only `rules-staleness-job`.
10. **(T002)** `catalogVersion` grows by exactly 1 per catalogue write; every catalogue write is conditioned on the value read (or on `attribute_not_exists(PK)` for the first one).
11. **(T002)** No `RULES#` item carries `LSI1SK`, `LSI2SK`, `GSI1*` or `GSI2*` keys.

## 7. Review (T002)

Reviewed by dynamodb-data-modeler on 2026-12-29 against spec CL-04 to CL-33, plan D2 to D16, global model v1.11, the 004 notification writer, the 005 health-status and rabies queries, the 008 audit-transaction rules and `packages/shared/src/model/keys.ts`. Verdict: **approved with the amendments marked (T002)**. No table, index, stream, TTL setting or capacity change is needed.

| # | Topic | Finding | Resolution |
|---|---|---|---|
| F-01 | Keys and order | Byte order in `RULES#<pack>`: `CATALOG` (`C` 0x43) < `RUN#` (`R` 0x52) < `VER#` < `VERIFY#` (`V` 0x56; after `VER`, `#` 0x23 sorts before `I` 0x49). `begins_with(SK, 'VER#')` never matches `VERIFY#…` (4th character `#` vs `I`), and `begins_with(SK, 'VERIFY#')` would not match the deprecated `VERIFYSTATE#` either. Every prefix query ends with `#` after the variable segment (`RUN#<sortKey>#`, `VERIFY#<sortKey>#<code>#`), so `2026.0001` never matches `2026.00010` and `RULE-NAT-1` never matches `RULE-NAT-10`. `rulesVersionSortKey` pads to 4 digits, so `VER#` order is version order | **Confirmed** |
| F-02 | Attribute name collision | The 1.0 `RulesVersion` example (and the v1.11 §5.4 example) used `version` for both the display id (`"2027.2"`) and the numeric lock (`4`): one attribute cannot hold both, and the table convention reserves `version` for the lock (global §2.1) | **Amended**: display id stored as `versionId` on `VER#`, `VERIFY#` and in the catalogue entries (`published[]`, `draft`); the wire contract keeps `version` |
| F-03 | Verification overlay update | Nested `SET verification.#v.#code` fails when `verification.#v` does not exist, and creating it with `if_not_exists` in the same expression overlaps paths (both `ValidationException`). The 4 KB expression limit is not at risk (≈ 0.3 KB for 12 codes) | **Amended** (§3): one path `SET #ver.#v = :overlay` (merged map, pinned by `catalogVersion`); the first catalogue write stores `verification: {}` and `published: []`; publication uses `list_append(if_not_exists(#pub, :empty), :entry)` |
| F-04 | `draft` null vs absent | `attribute_type(draft, :null)` works only when `:null` is the **string** `'NULL'`; passing a JavaScript `null` (marshalled as a NULL value) is rejected with a `ValidationException`, because the second operand must be a type name | **Amended**: writers never store `NULL` (`REMOVE #draft`); the create condition keeps `attribute_not_exists(#draft) OR attribute_type(#draft, :nullType)` with `:nullType = 'NULL'` for robustness |
| F-05 | Run atomicity | The 1.0 run (Put `RUN#`, then Update `VER#`, then `writeAudit`) leaves a `RUN#` without an audit entry when the checksum condition fails or the Lambda stops between steps, which breaks invariant 7 | **Amended**: a 3-item transaction [Put `RUN#`, Update `VER#` `latestRun`, Put audit `rules.cases_run`], ≈ 66 WCU; nothing is stored on 409. CL-26's "before the response for the run" is still met (stronger) |
| F-06 | Run and engine version | A run made before an engine deployment could gate the publication of content evaluated by another engine | **Amended**: `latestRun.engineVersion` stored; the publish handler answers 409 `run_required` on a mismatch (no new error code). Only the **latest** run is publishable (`latestRun.runId = :runId`): a stale tab with an older run id gets `run_required` and runs again |
| F-07 | `ClientRequestToken` and replays | The token is valid for 10 minutes and must come with identical parameters; a token derived from the `Idempotency-Key` alone fails with `IdempotentParameterMismatchException` on a replay that rebuilt timestamps. Token length is limited to 36 characters | **Amended** (§2.3, §3): token = digest of the built request (≤ 36 characters), new token on every rebuild; cross-request replays found through `requestId` (SC `Query … Limit=1` before the write and on the retry path) |
| F-08 | Transactions and `ALL_OLD` | 6 transactions (draft create 3, update 2, discard 3, run 3, publication 3, verification ≤ 14 items) over `main` and `audit`; each touches an item at most once, far below 100 items and 4 MB. `ALL_OLD` returns the old `VER#` item with `contentGz` (≤ 300 KB) inside the cancellation reason: acceptable (rare path, no extra capacity charge) | **Confirmed**, exact expressions in §3 |
| F-09 | Capacity on dev | Transactional writes at 2 WCU per KB: 30-160 WCU per staff action, ≈ 600 WCU theoretical worst for a 300 KB draft; no LSI/GSI copies on `RULES#` items. Fits dev burst credit (2,400 WCU on `main`) with the CL-27 rate limits | **Confirmed** (§3) |
| F-10 | AP-12 projection and AP-49 | The 005 `listRabiesVaccinations` projects `recordId, date, validUntil`; the 005 AP-49 vaccination query projects `recordId, date, valences, otherLabel, validUntil` and is already `ConsistentRead` (v1.11 §6 said EC: as-built correction) | **Decided**: AP-12 + `validFrom`, `rabiesClassification` (SC); AP-49 shares one query with + `validFrom`, `rabiesClassification`, `isRabies` |
| F-11 | AP-61/AP-62 consistency | CL-04 asks for SC pet data; the dashboard's `META` comes from GSI1 (EC only) | **Decided**: SC for `IDENT` (`BatchGetItem` `ConsistentRead`) and AP-12 on the dashboard; GSI1 `META` accepted for the dashboard; SC everywhere on the pet-profile and health-status routes |
| F-12 | Content read after publication | An EC `GetItem VER#` right after a publication can return the draft image; a loader that checks `status = published` would mark valid content invalid | **Amended** (AP-36): check the checksum only, SC retry once on mismatch |
| F-13 | Stream signal for 010 | Every catalogue write (draft create/discard, verification, publication) is a `RulesCatalog` MODIFY; event filters cannot compare old and new images. `trip-reevaluator` will have 4 filter patterns (default Lambda quota 5 per event source mapping) | **Note for 010**: one pattern `MODIFY` + `NewImage.entityType = RulesCatalog`; the code acts only when `published` grew (old vs new length) |
| F-14 | Reserved words | Checked against the AWS list (§4) | **Confirmed**, list in §4 |
| F-15 | Catalogue size | Expected < 10 KB; worst cases come from long four-byte sources in the overlay | **Confirmed** cap rule with a 64 KB trigger and a 200 KB guard (§5); split deferred |
| F-16 | Invariants | 1-9 hold with the §3 conditions; added 10 (`catalogVersion`) and 11 (no index keys); invariant 3 extended (no orphan draft), 5 (engine version), 7 (runs) | **Amended** (§6) |
| F-17 | Notification id | The 1.0 text used `idFromKey(editorSub, 'rules-stale', …)`, but the 004 writer derives the id from `(at, dedupeKey)` and needs a deterministic `at`; a clock `at` would write a new notification every day | **Amended** (§2.5): deterministic `at` (latest due day of the stale set) and `dedupeKey`; no `ID_SCOPES` entry |
| F-18 | Open point 3 | Closed: no `rabiesSnapshot`; the global §5.2 example and notes lose the attribute; §14 loses the "rabies snapshot refresh" purpose | **Closed** in v1.12 |
| F-19 | Deprecations in `keys.ts` | `keys.rulesVerificationState`, `keys.referenceCase`, `lsi1.rulesEffective`, `SK_PREFIX.referenceCase` are never written; the `RulesVerificationState` and `ReferenceCase` entity types must stay while `DATA_REGISTRY` is typed `Record<EntityType, …>` | **For T005**: keep them with `@deprecated` comments ("never written, data model 1.12") like `gsi2.appointmentDue`; add `RulesCatalog` to `ENTITY_TYPES`, its `DATA_REGISTRY` entry `{ location: 'global', exported: false, purge: 'none (staff identifiers, audit-grade)' }` and `keys.rulesCatalog(packId)` = `{ PK: RULES#<packId>, SK: 'CATALOG' }`; no `rules-stale` ID scope |
| F-20 | Version ids in paths | The path pattern `^[0-9]{4}\.[0-9]{1,4}$` accepts `2026.01`, whose sort key equals that of `2026.1` | **Amended** (§2.2): routes answer 404 unless the item's `versionId` equals the path value (no contract change) |
| F-21 | Staff names in global items | `publishedByName`, `updatedByName`, `byName` and staff subs stay in permanent global items after a staff account is deleted (like the audit table's actor ids, which are kept 1 year only) | **Open point** for the record of processing (owner; names are already hidden from owners and the public, OQ-13): legitimate interest for regulatory traceability; no purge step in 009 |
| F-22 | `api-admin` allow-list | Global §11 said "later slices add their partitions to the list (009 `RULES#*`)", but 009 serves the rules from the new `api-rules` function | **Amended** in v1.12 §11: `api-admin` gains nothing; `api-rules` carries its own LeadingKeys statements (T008) |
