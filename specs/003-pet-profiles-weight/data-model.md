# Data model deltas: 003-pet-profiles-weight

> Version 1.1 · 2026-12-23 · Author: se-architect; reviewed and amended by dynamodb-data-modeler (T002, findings in §8; amendments marked **(T002)**) · Base: global data model v1.4 (`docs/architecture/data-model.md`), `packages/shared/src/model/keys.ts`.
> Scope: F-011, F-012 (FR-048 to FR-061), CL-01 to CL-22 of [spec.md](./spec.md). **No new table, no new index, no capacity, stream or TTL setting change.**

## 1. Summary of changes

| # | Change | Where |
|---|---|---|
| 1 | First writers of `Pet`, `PetIdentification`, `Passport`, `WeightEntry` (keys unchanged since v1.0) and their attributes fixed | §2.1-§2.4 |
| 2 | **New entity `PetPhotoUpload`** `PET#<petId>/PHOTOUP#<photoId>`, TTL 1 day; registry `pet-partition`, not exported | §2.5, §6 |
| 3 | `Pet` photo attributes: the single `photoKey` of v1.4 becomes a per-photo folder with three renditions; `photoKey` keeps pointing at the exported file (`source.webp`) | §2.1, §3 |
| 4 | **New sparse GSI2 bucket `PETPURGE`** on `Pet` META while `status = deleting` (`gsi2.petPurgePending`) | §2.1, §4 |
| 5 | `UserCounters.activePets` and `petsTotal`: first writers | §2.6 |
| 6 | `AppConfig` (`CONFIG#app/CURRENT`): `maxActivePets`, `maxWeightEntriesPerPet` read by 003 (no seed: code defaults) | §2.7 |
| 7 | `DATA_REGISTRY`: `PetPhotoUpload` entry; `Pet.files` export source | §6 |
| 8 | Rate-limit scopes and audit actions of 003 | §2.8, §2.9 |
| 9 | S3 key formats for photos (documents bucket) | §3 |

`keys.ts` deltas (T003): `ENTITY_TYPES += 'PetPhotoUpload'`; `SK_PREFIX.photoUpload = 'PHOTOUP#'`; `keys.petPhotoUpload(petId, photoId)`; `gsi2.petPurgePending(requestedAtIso, petId)` and `GSI2_PK.petPurge = 'PETPURGE'`; `TTL_SECONDS.petPhotoUpload = 86_400`; `DATA_REGISTRY.PetPhotoUpload`, `DATA_REGISTRY.Pet.files`. S3 key builders live in `packages/shared/src/pets/photo.ts` (`photoKeys`).

## 2. Entities and keys

Shared example ids (global model §5): owner `sub = 5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60`, pet `01JDX5K8Q2N3V4W5X6Y7Z8A9BC`. Fixtures in tests also use the non-RFC GUID `0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d` (002 rule).

### 2.1 Pet (`PET#<petId>` / `META`)

| Attribute | Type | Notes |
|---|---|---|
| `GSI1PK`, `GSI1SK` | S | `USER#<ownerSub>` / `PET#<status>#<petId>` (rewritten on every status change) |
| `GSI2PK`, `GSI2SK` | S | only while `status = deleting`: `PETPURGE` / `<deletionRequestedAt>#<petId>` |
| `ownerId` | S | Cognito sub; checked on every request (CL-01) |
| `status` | S | `active` \| `deceased` \| `rehomed` \| `deleting` |
| `name` | S | 1-60 chars (CL-04) |
| `species` | S | `dog` \| `cat` \| `ferret` |
| `sex`, `neutered` | S, BOOL | optional |
| `birthDate`, `birthDateApproximate` | S, BOOL | `YYYY-MM-DD`, or `YYYY-MM` with `true` |
| `breed`, `colour`, `notes` | S | ≤ 80, ≤ 120, ≤ 2,000 |
| `frenchCategory` | S | `none` \| `cat1` \| `cat2`; only written for dogs of FR owners (CL-08) |
| `photoId`, `photoKey`, `photoRev`, `photoCrop`, `photoWidth`, `photoHeight`, `photoRequestedAt`, `photoUpdatedAt` | S, S, N, M, N, N, S, S | absent without a photo; `photoKey` = `photos/<sub>/<petId>/<photoId>/source.webp`; `photoCrop` = `{ left, top, size }` fractions; `photoRequestedAt` orders concurrent uploads (newest wins), always written with `Date#toISOString()` (fixed millisecond format, so string order = time order). **(T002, F-07)** Photo removal `REMOVE`s every other photo attribute but **keeps** `photoRequestedAt` (`SET photoRequestedAt = :now`), so an older upload still in processing cannot bring the removed photo back |
| `weightCount` | N | maintained with the weight writes (cap, CL-14) |
| `statusChangedAt`, `deletionRequestedAt` | S | ISO UTC |
| `createdAt`, `updatedAt`, `version` | S, S, N | `updatedAt` also moves on identification, passport and photo writes; `version` only on profile and status writes (CL-10) |

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "META", "entityType": "Pet",
  "GSI1PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "GSI1SK": "PET#active#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "status": "active", "name": "Rex", "species": "dog",
  "sex": "male", "neutered": false, "birthDate": "2022-05-14", "birthDateApproximate": false,
  "breed": "Rottweiler", "colour": "noir et feu", "frenchCategory": "cat2", "notes": null,
  "photoId": "01JFA0P6M3Q8R2S4T6V8W0X2Y4", "photoKey": "photos/5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60/01JDX5K8Q2N3V4W5X6Y7Z8A9BC/01JFA0P6M3Q8R2S4T6V8W0X2Y4/source.webp",
  "photoRev": 2, "photoCrop": { "left": 0.12, "top": 0.05, "size": 0.8 }, "photoWidth": 2048, "photoHeight": 1536,
  "photoRequestedAt": "2026-12-23T09:58:10Z", "photoUpdatedAt": "2026-12-23T10:02:41Z",
  "weightCount": 6, "statusChangedAt": null,
  "createdAt": "2026-12-23T09:55:00Z", "updatedAt": "2026-12-23T10:02:41Z", "version": 3 }
```
While deleting: `"status": "deleting"`, `"GSI1SK": "PET#deleting#01JDX5…"`, `"GSI2PK": "PETPURGE"`, `"GSI2SK": "2026-12-23T11:00:00Z#01JDX5…"`, `"deletionRequestedAt": "2026-12-23T11:00:00Z"`.

**Deterministic id** (CL-02): `petId = crockfordBase32(sha256("<sub>#pet#<Idempotency-Key>"))[0..26]` (`platform/deterministic-id.ts`); the create transaction puts `META` with `attribute_not_exists(PK)`. A cancellation whose only failed item is `META` with an existing item of the **same owner** is a replay (200 + existing resource).

### 2.2 PetIdentification (`PET#<petId>` / `IDENT`)

| Attribute | Notes |
|---|---|
| `GSI1PK`, `GSI1SK` | `USER#<ownerSub>` / `CHIP#<normalisedNumber>#<petId>` (`gsi1.identificationNumber`); rewritten when the number changes, removed with the item |
| `ownerId`, `type` (`microchip` \| `tattoo`), `number` (as typed), `normalisedNumber`, `date`, `location`, `legible` (tattoo only) | CL-05 |
| `isoCompliant` (BOOL) | stored for 010 (stream filter reads attributes, not code) |
| `createdAt`, `updatedAt`, `version` | own `If-Match` |

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "IDENT", "entityType": "PetIdentification",
  "GSI1PK": "USER#5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "GSI1SK": "CHIP#250269812345678#01JDX5K8Q2N3V4W5X6Y7Z8A9BC",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "type": "microchip", "number": "250 269 812 345 678",
  "normalisedNumber": "250269812345678", "date": "2022-07-01", "location": "left neck", "isoCompliant": true,
  "createdAt": "2026-12-23T09:55:00Z", "updatedAt": "2026-12-23T09:55:00Z", "version": 1 }
```

### 2.3 Passport (`PET#<petId>` / `PASSPORT#<passportId>`)

One item per pet in the MVP (CL-07, OQ-4), `current: true`. `passportId` is a ULID generated at the first save. Attributes: `ownerId`, `number`, `issueDate`, `issuingVet`, `country`, `modelOverride` (`older-unknown` or absent), `current`, `createdAt`, `updatedAt`, `version`. The derived model and the acceptance are **computed at read time** (`passportStatus(passport, today)`), never stored, so 009/010 can change the rule source without a backfill.

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "PASSPORT#01JFA0M2C4E6G8J0K2M4N6P8Q0", "entityType": "Passport",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "number": "FR-250-1234567", "issueDate": "2019-05-10",
  "issuingVet": "Dr Martin", "country": "FR", "current": true,
  "createdAt": "2026-12-23T09:55:00Z", "updatedAt": "2026-12-23T09:55:00Z", "version": 1 }
```

### 2.4 WeightEntry (`PET#<petId>` / `WEIGHT#<weightId>`)

`LSI1SK = WEIGHT#<date>#<weightId>` (`lsi1.weightByDate`). Attributes: `ownerId`, `date`, `kg` (N, one decimal, stored as typed number, e.g. `23.4`), `note`, `createdAt`, `updatedAt`, `version`. `weightId` deterministic from the `Idempotency-Key` (scope `weight#<petId>`). A date change rewrites `LSI1SK` in the same update.

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "WEIGHT#4Q7Z2M9C1K8T3N6V0B5X2R7W1H", "entityType": "WeightEntry",
  "LSI1SK": "WEIGHT#2026-11-20#4Q7Z2M9C1K8T3N6V0B5X2R7W1H",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "date": "2026-11-20", "kg": 23.4, "note": null,
  "createdAt": "2026-12-23T10:10:00Z", "updatedAt": "2026-12-23T10:10:00Z", "version": 1 }
```

### 2.5 PetPhotoUpload (new, `PET#<petId>` / `PHOTOUP#<photoId>`)

| Attribute | Notes |
|---|---|
| `ownerId`, `petId`, `photoId` | `photoId` ULID (server-generated) |
| `status` | `pending` → `processing` → `ready` \| `rejected` |
| `reason` | when rejected: `infected`, `scan_error`, `unsupported`, `pet_not_active`, `superseded` |
| `contentType`, `sizeBytes` | declared at presign (CL-13) |
| `crop` | optional `{ left, top, size }` |
| `requestedAt`, `processingStartedAt`, `finishedAt` | ISO UTC |
| `expiresAt` | `requestedAt + 1 day` (TTL; the staging object itself expires after 31 days by lifecycle, or is deleted after processing) |
| `version` | conditional state transitions |

```json
{ "PK": "PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "SK": "PHOTOUP#01JFA0P6M3Q8R2S4T6V8W0X2Y4", "entityType": "PetPhotoUpload",
  "ownerId": "5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60", "petId": "01JDX5K8Q2N3V4W5X6Y7Z8A9BC", "photoId": "01JFA0P6M3Q8R2S4T6V8W0X2Y4",
  "status": "pending", "contentType": "image/heic", "sizeBytes": 4194304, "crop": null,
  "requestedAt": "2026-12-23T09:58:10Z", "expiresAt": 1798106290, "version": 1 }
```

State transitions (all conditional, `doc-processor`): `pending → processing` (`#status = :pending`, or `#status = :processing AND processingStartedAt < :now − 70 s` for a crashed earlier attempt: function timeout 60 s + 10 s, **(T002, F-06)**); `processing → ready|rejected`. A duplicate `ScanCompleted` finds `ready`/`rejected` and is a no-op. A delivery that finds a **fresh** `processing` item (another attempt running) throws a retryable error instead of returning, so the Lambda async retry tries again after the other attempt's timeout. A missing or expired item (`isExpired`) means the request is gone: delete the staging object, write nothing.

### 2.6 UserCounters (`USER#<sub>` / `COUNTERS`, existing)

| Attribute | Writers in 003 |
|---|---|
| `activePets` | create (+1, condition `attribute_not_exists(activePets) OR activePets < :max`), status active → other (−1), other → active (+1 with the same condition), deletion request of an active pet (−1) |
| `petsTotal` | create (+1); pet purge (−1) **in the same `TransactWriteItems` as the final `META` delete** of the `partition` unit: [Delete `META` `attribute_exists(PK) AND #status = :deleting`, Update `COUNTERS` `ADD petsTotal :minusOne`] **(T002, F-04)**. A retried unit finds `META` gone (condition fails, nothing written) and treats it as done, so the counter is never decremented twice. No `> 0` condition (it would make the purge fail on a drifted counter); readers clamp a negative value to 0 |
| `entityType` | `if_not_exists(entityType, 'UserCounters')` on every update (the item may not exist yet) |

### 2.7 AppConfig (`CONFIG#app` / `CURRENT`, existing, read only)

`maxActivePets` (N, default 20), `maxWeightEntriesPerPet` (N, default 1,000). Absent item or attribute = default (`packages/shared/src/pets/limits.ts`). Cached 60 s per container; any refusal based on a cached value re-reads the item uncached first (plan D3). No seed in 003 (global model §15 seeds rule: code defaults suffice); operators change it by the runbook (OQ-3).

### 2.8 RateLimitWindow scopes of 003

| Scope (PK `RATE#<scope>#<hash>`) | Limit | Subject |
|---|---|---|
| `pet-photo-sub` | 20 / hour | account |
| `pet-photo-ip` | 60 / hour | source IP |
| `pet-create-sub` | 30 / hour | account |
| `pet-weight-sub` | 120 / hour | account (add, edit, delete) |

### 2.9 AuditEntry actions of 003

`pets.pet.deletion.requested` (actor = owner, target `pet`/`<petId>`), `pets.pet.deleted` (actor `system`, target `pet`/`<petId>`, correlation = execution name). Identifiers only (CL-20). Merged into `AuditAction` like 002's `AccountAuditAction`.

## 3. S3 objects (documents bucket `truffe-pet-health-<env>-documents-<acct>`)

| Key | Writer | Tags | Lifetime |
|---|---|---|---|
| `uploads/<sub>/photos/<petId>/<photoId>` | browser (presigned POST signed by `api-pets`) | `scan-status`, `scan-engine`, `scan-db` by the scanner | deleted by `doc-processor` after processing; else lifecycle 31 days |
| `photos/<sub>/<petId>/<photoId>/source.webp` | `doc-processor` | `scan-status=clean` | until replaced/removed (noncurrent versions 30 days) |
| `photos/<sub>/<petId>/<photoId>/display-<rev>.webp` (640×640) | `doc-processor` | `scan-status=clean` | previous `rev` deleted after a crop change |
| `photos/<sub>/<petId>/<photoId>/thumb-<rev>.webp` (192×192) | `doc-processor` | `scan-status=clean` | idem |

Builders in `packages/shared/src/pets/photo.ts`: `photoKeys.staging(sub, petId, photoId)`, `photoKeys.source(...)`, `photoKeys.display(..., rev)`, `photoKeys.thumb(..., rev)`, `photoKeys.petPrefixes(sub, petId)` (both prefixes, for the pet purge). Every segment goes through `seg()`; `sub` is validated as a GUID and the ids with the `Id26` pattern `^[0-9A-HJKMNP-TV-Z]{26}$` (deterministic petIds are not ULIDs, T002 F-11) before any key is built. The `ScanCompleted` consumer parses the key with the same module (`parseStagingKey`) and rejects anything else.

Global model v1.4 showed `photos/<sub>/<petId>/<photoId>.webp`; v1.5 (T002) records the folder form above. Architecture §8.3 is updated by T008.

**(T002, F-08) Replaced and removed photos**: the folder of the previous `photoId` holds **current** objects, which the `photos/` noncurrent-version lifecycle does not touch. So: when `doc-processor` switches `META` to a new photo (`ReturnValues: UPDATED_OLD` gives the old `photoId`/`photoRev`), it then deletes the old folder's `source.webp`, `display-<rev>.webp`, `thumb-<rev>.webp`; a crop change deletes the previous `display`/`thumb` rev; `DELETE /v1/pets/{petId}/photo` deletes the three objects after the `META` update. Each `DeleteObject` leaves a delete marker and a noncurrent version that the 30-day lifecycle expires (NFR-020 "≤ 30 days after replacement"). A deletion that fails is logged with ids only and left to the account or pet purge (both delete every version under the pet prefix).

## 4. Access patterns of 003

Capacity notes are for dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1/LSI2, GSI1 6/5, GSI2 3/3). Transactions cost 2 WCU per item and per started KB on the base table (an update is sized on the larger of the old and new item); LSI copies consume base WCU; GSI copies consume the GSI's WCU. **(T002, F-02)** `Pet` `META` carries GSI1 keys and GSI1 projects ALL, so **every** `META` write (profile, status, `updatedAt` touch, photo attributes, `weightCount`) also writes GSI1 (1-3 WCU for a 1-3 KB item). Index costs below assume index copies are standard writes; the acceptance run records `ReturnConsumedCapacity: INDEXES` on create and weight add to confirm.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| AP-07 | list active pets | `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'PET#active#')` (≤ 20 items) | GSI1 | H · EC | ≈ 2-4 GSI1 RCU |
| AP-07b | list archived pets | **(T002, F-05)** two queries `begins_with 'PET#deceased#'` and `'PET#rehomed#'`, **all pages** (GSI1 order is petId order, and deterministic petIds are random, so a name order needs every item), sorted in memory by (NFC lower-case name, petId), page of `limit`; signed cursor (002 `cursor.ts`, `q` = route + view + caller) whose `k` is `{ after: <petId>, off: <n> }` (resume after `after` if still archived, else at `off`); **no name in the cursor** (CL-20: query strings reach access logs). The 002 "decoded `PK`/`GSI1PK` equals the partition" check does not apply to this `k`; the handler checks the `q` fingerprint instead | GSI1 | L · EC | 50 archived pets × 1.5 KB ≈ 75 KB ≈ 10 GSI1 RCU per page view |
| AP-08 | ownership (every pet route) | `GetItem PET#<petId>/META` **`ConsistentRead: true` on every route** (T002, F-03: an EC read right after create or reactivation can answer a spurious 404, a deny that outlives its cause), mismatch / missing / `deleting` → 404; **never cached** | base | VH · SC | 1 RCU (≤ 4 KB) |
| 003-A | pet detail | in parallel: `GetItem META`, `GetItem IDENT`, `Query begins_with(SK, 'PASSPORT#') Limit 1`, `GetItem USER#<sub>/PROFILE` projection `timeZone, homeCountry` | base | H · EC | ≈ 2 RCU |
| 003-B | create pet | `TransactWriteItems` [Put `META` `attribute_not_exists(PK)`, Put `IDENT` (opt.), Put `PASSPORT#` (opt.), Update `COUNTERS` (`activePets`, `petsTotal`, limit condition)] | base + GSI1 | M · SC | ≤ 8 base WCU + 2 GSI1 WCU |
| AP-09 | duplicate identification | `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'CHIP#<normalised>#')`, then `BatchGetItem` META of the hits (names, status) | GSI1 + base | M · EC | ≤ 1 GSI1 RCU + ≤ 1 RCU |
| 003-C | edit profile | `UpdateItem META` (`SET …, version = version + 1, updatedAt`, `REMOVE frenchCategory` when the species is no longer `dog`, all in one expression), condition `version = :v AND #status = :active AND ownerId = :sub`, `ReturnValuesOnConditionCheckFailure: ALL_OLD`. **(T002, F-09)** a one-item transaction adds nothing and doubles the cost | base + GSI1 | M · SC | 1-3 base + 1-3 GSI1 WCU |
| 003-D | identification / passport write | `TransactWriteItems` [Put or Update `IDENT` / `PASSPORT#` (`attribute_not_exists(PK)` on create, `version = :v` on update), Update `META` `SET updatedAt` with `#status = :active AND ownerId = :sub`] | base + GSI1 | M · SC | 4-8 base WCU + 2-4 GSI1 WCU (`IDENT` and `META` both on GSI1) |
| 003-E | status change | `TransactWriteItems` [Update `META` (`status`, `GSI1SK`, `statusChangedAt`, `version = :v`), Update `COUNTERS` `activePets ± 1` (reactivation: limit condition)] | base + GSI1 | L · SC | 4-8 base + 1-3 GSI1 |
| 003-F | deletion request | `TransactWriteItems` [Update `META` (`status = deleting`, `GSI1SK`, `GSI2PK/SK`, condition `ownerId = :sub AND #status <> :deleting AND #name = :name`), Update `COUNTERS` `activePets − 1` when it was active] then `StartExecution` | base + GSI1 + GSI2 | L · SC | 4-8 base + 1-3 GSI1 + 1 GSI2 |
| 003-G | photo upload request | `PutItem PHOTOUP#<photoId>` (`attribute_not_exists(PK)`), after the AP-08 active check | base | L | 1 WCU |
| 003-H | photo processed | `UpdateItem PHOTOUP#` (state transitions, §2.5); `UpdateItem META SET photo… , updatedAt` condition `ownerId = :sub AND #status = :active AND (attribute_not_exists(photoRequestedAt) OR photoRequestedAt <= :thisRequestedAt)` | base + GSI1 | L · SC | 3-5 base + 1-3 GSI1 WCU |
| 003-I | crop change / photo removal | `UpdateItem META SET photoCrop, photoRev = photoRev + 1` condition `photoId = :id AND #status = :active` / `REMOVE photo…` (keeping `photoRequestedAt`, §2.1) | base + GSI1 | L | 1-3 base + 1-3 GSI1 WCU |
| AP-10 | weights in a range | `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'WEIGHT#<from>' AND 'WEIGHT#<to>#~'` (all pages, page loop bounded at 10 pages; ≤ 1,000 items by cap) | LSI1 | H · EC | typical 50 entries ≈ 1 RCU; worst case 1,000 entries without notes ≈ 250 KB ≈ 31 RCU, with 500-char notes ≈ 800 KB ≈ 100 RCU in 1 page (T002, F-01: absorbed by burst, one such read per user action; the UI's default range is not "all") |
| 003-J | add weight | `TransactWriteItems` [Put `WEIGHT#` `attribute_not_exists(PK)`, Update `META` `ADD weightCount 1` condition `#status = :active AND ownerId = :sub AND (attribute_not_exists(weightCount) OR weightCount < :max)`] | base (+ LSI1 copy) + GSI1 (`META` copy) | M · SC | ≈ 5-9 base WCU + 1-3 GSI1 WCU |
| 003-K | edit / delete weight | `UpdateItem WEIGHT#` (`version = :v`, recompute `LSI1SK`) after the AP-08 active check / `TransactWriteItems` [Delete `WEIGHT#` `version = :v`, Update `META` `ADD weightCount -1`] | base (+ LSI1) + GSI1 on delete | M · SC | 2-9 base WCU (+ 1-3 GSI1 on delete) |
| 003-L | pet purge | units (CL-12): `Query USER#<sub> begins_with 'NE#<petId>#'` + BatchWrite deletes; S3 `ListObjectVersions` + `DeleteObjects` on both prefixes; `Query PET#<petId>` (SC, `Limit 25`, skipping `META`) + `BatchWriteItem` deletes, then `TransactWriteItems` [Delete `META`, Update `COUNTERS ADD petsTotal -1`] (§2.6) | base + GSI1 + GSI2 | L · J | 200 weights ≈ 400 base WCU (+ LSI1) → ≈ 50 s at 8 WCU/s with backoff |
| 003-M | pet purge reconciler | `Query GSI2 GSI2PK=PETPURGE, GSI2SK < '<now − 1 h>'` (KEYS_ONLY), `GetItem META`, `DescribeExecution`/`StartExecution` | GSI2 | J daily | tiny bucket |

No `Scan`, no new index, no capacity change. The `PETPURGE` bucket holds only pets being deleted (minutes each).

## 5. Transactions and conflicts

- Sizes: create ≤ 4 items, identification/passport 2, status 2, deletion 2, weight add/delete 2. Far below 100.
- **Condition failures** (plan D4): handlers read `CancellationReasons[i].Item` and `ConditionalCheckFailedException.Item` with `ReturnValuesOnConditionCheckFailure: ALL_OLD` through `platform/ddb-errors.ts`, which **unmarshalls the wire format**. Mapping:
  - `META` failed and the old item has another owner, is missing or is `deleting` → 404;
  - `META` failed on `version` → 409 `VERSION_CONFLICT` with the current resource;
  - `META` failed on `#status = :active` → 409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`;
  - `COUNTERS` failed → re-read `CONFIG#app` uncached; if the fresh `maxActivePets` > the cached one, retry once; else 409 `LIMIT_REACHED` `{ limit: 'active_pets', max }`;
  - `META` `weightCount` failed → same rule with `maxWeightEntriesPerPet`;
  - create `META` `attribute_not_exists(PK)` failed with the same owner → idempotent replay (200).
  - **(T002, F-10) order and non-condition reasons**: the mapper reads every `CancellationReasons[i].Code`. Any `TransactionConflict`, `ThrottlingError` or `ProvisionedThroughputExceeded` reason means "retry" (bounded: 3 attempts, jittered backoff, then 503 `SERVICE_UNAVAILABLE`), **never** 404/409. Among `ConditionalCheckFailed` reasons, `META` is evaluated first: on create, a failed `META` whose old item has the same owner and `status <> deleting` is a replay even if `COUNTERS` also failed (a replay at the limit must not answer `LIMIT_REACHED`); same owner and `deleting` → 404. On weight add, a failed `WEIGHT#` put with an existing item is a replay before any `META` reason is read.
- `If-Match` is `"v<version>"`; missing on an update → 400 `VALIDATION_FAILED` (path `If-Match`), as in 002.

## 6. Registry (`DATA_REGISTRY`) and GDPR flows

| Entity | location | exported | purge | files |
|---|---|---|---|---|
| `Pet` (existing) | pet-partition | true | `GSI1 PET# -> Query PET#<id>, delete META last` | **new** `{ bucket: 'documents', keyAttribute: 'photoKey', archivePath: (item) => 'files/Pet/<petId>/photo.webp' }` |
| `PetIdentification`, `Passport`, `WeightEntry` (existing) | pet-partition | true | `Query PET#<id>` | none |
| **`PetPhotoUpload` (new)** | pet-partition | **false** (transient processing state) | `Query PET#<id>` (TTL 1 day otherwise) | none |

- **Export** (002 worker): walks `PET#` partitions found through GSI1; 003 makes it skip pets whose `META.status = deleting` (the user asked for their deletion) and copies `photoKey` into the archive (the export role already reads `photos/*`). `entities.Pet` items keep `photoId`, `photoCrop`, sizes; `photoKey` is stripped from the JSON (like `s3Key`) and replaced by the file reference in `files[]`.
- **Account purge** (002): no code change. `pets` unit: `Query GSI1 begins_with PET#` finds every pet whatever its status (including `deleting`), empties the partition (`PHOTOUP#` items included), `META` last; `s3` unit already deletes every version under `photos/<sub>/` and `uploads/<sub>/`. 003 adds unit tests with 003 fixture items (`PetPhotoUpload`, photo objects) to `purge-worker.test.ts` and to the registry test.
- **Pet purge** (FR-055, global model §11 "Pet deletion"): `pet-purge` state machine, units in §4 AP 003-L and spec CL-12. `NotificationEntry` (`NE#<petId>#`) deletion is implemented now (generic, no items before 004). `PDOC#` documents (006) and `TRIPREF#` trips (010) are separate units that are no-ops returning `done` in 003 and are asserted as such.
- **Retention** (NFR-020): pet data lives with the pet or the account; `PetPhotoUpload` 1 day; staging objects ≤ 31 days; replaced photo versions ≤ 30 days after replacement; PITR backups ≤ 35 days (prod).

## 7. Cross-slice contracts

- **004**: register `onPetStatusChanged` (cancel future occurrences and `NE#` entries, FR-099) and add the `NE#` writer; the pet purge `notifications` unit already deletes `NE#<petId>#`. Dashboard/calendar read `PET#active#` only.
- **005**: use `loadOwnedPet(sub, petId, { requireActive: true })` on every record write (FR-054 read-only); use `SPECIES_CAPABILITIES` (FR-058: echinococcus, valences); refuse a species change once records exist (CL-09).
- **006**: implement the `documents` unit of `pet-purge` (delete documents linked only to this pet, unlink the others) and add its document branch to `doc-processor`; register `Document.files`.
- **009/010**: replace `rule-params.ts` with the published rules version; re-run US-021 with reference cases; `trip-reevaluator` stream filters already list `Pet`, `PetIdentification`, `Passport` (global model §14). The `isoCompliant` attribute stays on `IDENT` for them.
- **010**: implement the `trips` unit of `pet-purge` (remove the pet from trips, `TRIPREF#` is in the partition). The `trip-reevaluator` ignores `Pet` MODIFY records that change only `weightCount`, `photo*` or `updatedAt` (T002, F-19).
- **011**: `metrics-aggregator` counts pets from `Pet` INSERT records only (every weight and photo write modifies `META`, F-19).

## 8. Review (T002, dynamodb-data-modeler, 2026-12-23)

**Verdict: APPROVED with amendments.** No blocking design issue: no new table, index, capacity, stream or TTL setting; every 003 read is `GetItem`/`BatchGetItem`/`Query` on a documented key; no `Scan`/PartiQL; transactions ≤ 4 items. The amendments below are applied in this document (marked **(T002)**) and in global model **v1.5**. **No `keys.ts` change** results from the review, so T003 stands as written. One item (F-11) must be respected by the T004 executor.

| # | Area | Finding | Severity | Resolution |
|---|---|---|---|---|
| F-01 | AP-10 worst case | 1,000 entries ≈ 250 KB ≈ 31 RCU (EC) without notes, up to ≈ 800 KB ≈ 100 RCU with 500-char notes (1 page, under the 1 MB page limit). Base read capacity is 11 RCU/s; one such read draws on burst (≤ 300 s of unused capacity ≈ 3,300 RCU) | low | accepted; page loop bounded at 10 pages; the UI default range is not "all" (§4) |
| F-02 | GSI1 write amplification | `META` has GSI1 keys and GSI1 projects ALL, so every `META` write also writes GSI1: weight add/delete (`weightCount`), photo writes, `updatedAt` touches of identification/passport writes. The v1.0 capacity column omitted it | medium (dev capacity) | capacity column corrected (§4). GSI1 has 5 WCU/s: ≈ 2-4 `META` writes per second before GSI1 throttles (which throttles the base write too). Fine for dev use; seed and acceptance scripts pace writes at ≤ 1 per second. Moving `weightCount` to its own non-indexed item would avoid it but adds an entity type; not worth it at 003 volumes |
| F-03 | AP-08 consistency | an EC `GetItem META` right after create or reactivation can miss the new state and answer 404: a deny that outlives its cause (plan D3 spirit) | medium | `ConsistentRead: true` on every ownership read (1 RCU instead of 0.5) |
| F-04 | `petsTotal` decrement | a separate `complete` unit `ADD petsTotal -1` is not idempotent: a Step Functions `Retry` after a Lambda timeout that had already written decrements twice; the `> 0` condition would make a drifted counter fail the whole purge | medium | decrement moved into the final `TransactWriteItems` [Delete `META` `attribute_exists(PK) AND #status = :deleting`, Update `COUNTERS`] of the `partition` unit; a retry finds `META` gone and is a no-op; no `> 0` condition, readers clamp at 0 (§2.6). `complete` keeps only the audit entry. Spec CL-12 still lists `petsTotal − 1` under `complete`: the orchestrator aligns its wording |
| F-05 | AP-07b archived list | GSI1 order is `PET#<status>#<petId>` and deterministic petIds are random, so "merged by name with `Limit 20` + `LastEvaluatedKey` cursor" cannot produce name-ordered pages | medium (contract behaviour) | read both prefixes fully, sort in memory, cursor `k = { after: <petId>, off: <n> }` signed with the `q` fingerprint; no name in the cursor (CL-20) (§4). Archived pets are few (L frequency); ≈ 10 GSI1 RCU for 50 archived pets |
| F-06 | `PetPhotoUpload` stale `processing` | the 120 s threshold is about when Lambda's first async retry arrives after a 60 s timeout (≈ 60 s + 1 min), so the retry can see a non-stale item and stop: the photo stays in `processing` past the client's 120 s poll | low | threshold = timeout + 10 s (70 s); a fresh `processing` item makes the delivery throw so Lambda retries; missing/expired item → delete staging, no write (§2.5) |
| F-07 | concurrent upload vs removal | `REMOVE photo…` also removed `photoRequestedAt`, so an older upload finishing after a removal satisfies `attribute_not_exists(photoRequestedAt)` and brings a removed photo back. String comparison of `photoRequestedAt` needs one fixed format | low | removal keeps `photoRequestedAt = :now`; always `toISOString()` (§2.1) |
| F-08 | replaced photo retention (NFR-020) | the previous photo's folder holds **current** objects: the `photos/` noncurrent-version lifecycle never touches them, so "replaced photos gone ≤ 30 days" would not hold | medium (NFR-020) | explicit deletes of the previous folder / previous rev after the `META` switch, crop change and removal; delete markers then age out in 30 days (§3) |
| F-09 | 003-C | a single-item `TransactWriteItems` doubles the WCU and adds nothing over `UpdateItem` (SET and REMOVE fit in one expression) | low | plain `UpdateItem` (§4) |
| F-10 | cancellation mapping | the D4 mapping only covered `ConditionalCheckFailed`. `TransactionConflict` (two creates of the same user race on `COUNTERS`), `ThrottlingError` and capacity reasons must not become 404/409; a create replay at the limit fails both `META` and `COUNTERS` and must still be a replay | medium | mapping order and retry rule added (§5) |
| F-11 | id validation | `petId` and `weightId` are deterministic Crockford base32 (CL-02), **not ULIDs**: about 3 in 4 start with `8`-`Z`, which a strict ULID check (first char `0`-`7`, or `ulid`'s decoder) rejects. Only `photoId`, `passportId` and other server ULIDs are true ULIDs | **must-fix in T004** | `photoKeys` builders, `parseStagingKey` and every route/path schema validate pet and weight ids with the contract's `Id26` pattern `^[0-9A-HJKMNP-TV-Z]{26}$` (§3 updated); tests include a deterministic id starting with `Z` |
| F-12 | create at 8 base WCU | 4 items ≤ 1 KB = 8 base WCU (the whole per-second base budget) + 2 GSI1; with a 2-3 KB `META` (long notes) ≈ 12-14 base + 3-4 GSI1. A single create draws on burst; sustained creates ≈ 1 per 1-2 s per table | low | accepted (user-paced, `pet-create-sub` 30/h); SDK retries bounded (F-10) |
| F-13 | weight add at 8 base WCU | ≈ 5-9 base + 1-3 GSI1 WCU each (`META` size dominates), ≈ 1 add per second sustained | low | accepted (`pet-weight-sub` 120/h); no bulk weight import in 003 |
| F-14 | `PETPURGE` bucket | sparse, KEYS_ONLY (gives `PK` → petId), removed by the `META` delete, holds only pets in `deleting` (minutes); reconciler `GetItem META` for the owner. The `account-jobs` role must be able to `GetItem` `PET#*` items (no `LeadingKeys` restriction like `api-admin`'s) | info | for T006/T033 (IAM) |
| F-15 | `PetPhotoUpload` TTL | 1 day ≫ client poll 120 s and EventBridge `maxEventAge` 1 h + retries; example `expiresAt` 1798106290 = `requestedAt` + 86,400 (checked) | ok | none |
| F-16 | registry | `PetPhotoUpload` `pet-partition`, not exported, purged with the pet partition (pet and account purge); `Pet.files` with `photoKey` (absent `photoKey` → no file); export skips `deleting` pets. Consistent with CL-21 and global §11 | ok | none |
| F-17 | S3 keys | builders go through `seg()`; pet purge prefixes end with `/`; the EventBridge wildcard `uploads/*/photos/*` also matches deeper keys (`*` crosses `/`), so `parseStagingKey` remains the real filter (rejects anything but `uploads/<sub>/photos/<petId>/<photoId>`) | info | none (already designed) |
| F-18 | key collisions | `PHOTOUP#` does not overlap `PASSPORT#`, `PDOC#` or any `begins_with` of the pet partition; `WEIGHT#` LSI1 range bounds (`#~`) are correct; GSI1 `CHIP#` prefix also used for tattoos (same normalisation) | ok | none |
| F-19 | streams (future slices) | `Pet` `MODIFY` events now happen on every weight and photo write. Event filters cannot compare old and new images | info | 010 `trip-reevaluator` ignores `Pet` MODIFY where only `weightCount`, `photo*`, `updatedAt` changed (code check); 011 `metrics-aggregator` counts `Pet` INSERT only (§7) |
| F-20 | item size | `META` ≤ ≈ 8 KB worst case (2,000-char notes in 4-byte characters), far under 400 KB; WCU scale with it (F-12, F-13) | ok | none |
| F-21 | hot partitions | all 003 keys are per user or per pet; `COUNTERS` serialises one user's concurrent creates (F-10); `RATE#` scopes per subject | ok | none |
