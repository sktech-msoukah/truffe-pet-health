# Data model deltas: 003-pet-profiles-weight

> Version 1.0 · 2026-12-23 · Author: se-architect (to be reviewed by dynamodb-data-modeler, T001) · Base: global data model v1.4 (`docs/architecture/data-model.md`), `packages/shared/src/model/keys.ts`.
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

`keys.ts` deltas (T002): `ENTITY_TYPES += 'PetPhotoUpload'`; `SK_PREFIX.photoUpload = 'PHOTOUP#'`; `keys.petPhotoUpload(petId, photoId)`; `gsi2.petPurgePending(requestedAtIso, petId)` and `GSI2_PK.petPurge = 'PETPURGE'`; `TTL_SECONDS.petPhotoUpload = 86_400`; `DATA_REGISTRY.PetPhotoUpload`, `DATA_REGISTRY.Pet.files`. S3 key builders live in `packages/shared/src/pets/photo.ts` (`photoKeys`).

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
| `photoId`, `photoKey`, `photoRev`, `photoCrop`, `photoWidth`, `photoHeight`, `photoRequestedAt`, `photoUpdatedAt` | S, S, N, M, N, N, S, S | absent without a photo; `photoKey` = `photos/<sub>/<petId>/<photoId>/source.webp`; `photoCrop` = `{ left, top, size }` fractions; `photoRequestedAt` orders concurrent uploads (newest wins) |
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

State transitions (all conditional, `doc-processor`): `pending → processing` (`#status = :pending`, or `#status = :processing AND processingStartedAt < :now − 120 s` for a crashed earlier attempt); `processing → ready|rejected`. A duplicate `ScanCompleted` finds `ready`/`rejected` and is a no-op.

### 2.6 UserCounters (`USER#<sub>` / `COUNTERS`, existing)

| Attribute | Writers in 003 |
|---|---|
| `activePets` | create (+1, condition `attribute_not_exists(activePets) OR activePets < :max`), status active → other (−1), other → active (+1 with the same condition), deletion request of an active pet (−1) |
| `petsTotal` | create (+1), pet-purge `complete` (−1, floor 0 by condition `petsTotal > :zero`) |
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

Builders in `packages/shared/src/pets/photo.ts`: `photoKeys.staging(sub, petId, photoId)`, `photoKeys.source(...)`, `photoKeys.display(..., rev)`, `photoKeys.thumb(..., rev)`, `photoKeys.petPrefixes(sub, petId)` (both prefixes, for the pet purge). Every segment goes through `seg()`; `sub` is validated as a GUID and the ids as ULIDs before any key is built. The `ScanCompleted` consumer parses the key with the same module (`parseStagingKey`) and rejects anything else.

Global model v1.4 showed `photos/<sub>/<petId>/<photoId>.webp`; v1.5 (T001) records the folder form above. Architecture §8.3 is updated by T007.

## 4. Access patterns of 003

Capacity notes are for dev's fixed provisioned capacity (main base 11 RCU / 8 WCU shared with LSI1/LSI2, GSI1 6/5, GSI2 3/3). Transactions cost 2 WCU per item (≤ 1 KB) on the base table; LSI copies consume base WCU; GSI copies consume the GSI's WCU.

| # | Operation | Key condition / write | Index | Freq · consistency | Capacity (dev) |
|---|---|---|---|---|---|
| AP-07 | list active pets | `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'PET#active#')` (≤ 20 items) | GSI1 | H · EC | ≈ 2-4 GSI1 RCU |
| AP-07b | list archived pets | two queries `begins_with 'PET#deceased#'`, `'PET#rehomed#'`, merged by name, `Limit 20` + signed cursor (002 `cursor.ts`, `q` = route + view) | GSI1 | L · EC | ≤ 4 GSI1 RCU per page |
| AP-08 | ownership (every pet route) | `GetItem PET#<petId>/META` (SC on writes, EC on reads), mismatch / missing / `deleting` → 404; **never cached** | base | VH | 0.5-1 RCU |
| 003-A | pet detail | in parallel: `GetItem META`, `GetItem IDENT`, `Query begins_with(SK, 'PASSPORT#') Limit 1`, `GetItem USER#<sub>/PROFILE` projection `timeZone, homeCountry` | base | H · EC | ≈ 2 RCU |
| 003-B | create pet | `TransactWriteItems` [Put `META` `attribute_not_exists(PK)`, Put `IDENT` (opt.), Put `PASSPORT#` (opt.), Update `COUNTERS` (`activePets`, `petsTotal`, limit condition)] | base + GSI1 | M · SC | ≤ 8 base WCU + 2 GSI1 WCU |
| AP-09 | duplicate identification | `Query GSI1 GSI1PK=USER#<sub>, begins_with(GSI1SK, 'CHIP#<normalised>#')`, then `BatchGetItem` META of the hits (names, status) | GSI1 + base | M · EC | ≤ 1 GSI1 RCU + ≤ 1 RCU |
| 003-C | edit profile | `TransactWriteItems` [Update `META` `version = :v AND #status = :active AND ownerId = :sub`] (single item; transaction only when `frenchCategory` removal and species change go together, otherwise `UpdateItem`) | base | M · SC | 1-2 WCU |
| 003-D | identification / passport write | `TransactWriteItems` [Put or Update `IDENT` / `PASSPORT#` (`attribute_not_exists(PK)` on create, `version = :v` on update), Update `META` `SET updatedAt` with `#status = :active AND ownerId = :sub`] | base + GSI1 | M · SC | 4 base WCU + 1 GSI1 WCU |
| 003-E | status change | `TransactWriteItems` [Update `META` (`status`, `GSI1SK`, `statusChangedAt`, `version = :v`), Update `COUNTERS` `activePets ± 1` (reactivation: limit condition)] | base + GSI1 | L · SC | 4 base + 1 GSI1 |
| 003-F | deletion request | `TransactWriteItems` [Update `META` (`status = deleting`, `GSI1SK`, `GSI2PK/SK`, condition `ownerId = :sub AND #status <> :deleting AND #name = :name`), Update `COUNTERS` `activePets − 1` when it was active] then `StartExecution` | base + GSI1 + GSI2 | L · SC | 4 base + 1 GSI1 + 1 GSI2 |
| 003-G | photo upload request | `PutItem PHOTOUP#<photoId>` (`attribute_not_exists(PK)`), after the AP-08 active check | base | L | 1 WCU |
| 003-H | photo processed | `UpdateItem PHOTOUP#` (state transitions, §2.5); `UpdateItem META SET photo… , updatedAt` condition `ownerId = :sub AND #status = :active AND (attribute_not_exists(photoRequestedAt) OR photoRequestedAt <= :thisRequestedAt)` | base | L · SC | 3-4 WCU |
| 003-I | crop change / photo removal | `UpdateItem META SET photoCrop, photoRev = photoRev + 1` condition `photoId = :id AND #status = :active` / `REMOVE photo…` | base | L | 1 WCU |
| AP-10 | weights in a range | `Query LSI1 PK=PET#<petId>, LSI1SK BETWEEN 'WEIGHT#<from>' AND 'WEIGHT#<to>#~'` (all pages; ≤ 1,000 items by cap) | LSI1 | H · EC | typical 50 entries ≈ 1 RCU; worst case 1,000 entries ≈ 250 KB ≈ 31 RCU (burst) |
| 003-J | add weight | `TransactWriteItems` [Put `WEIGHT#` `attribute_not_exists(PK)`, Update `META` `ADD weightCount 1` condition `#status = :active AND ownerId = :sub AND (attribute_not_exists(weightCount) OR weightCount < :max)`] | base (+ LSI1 copy) | M · SC | ≈ 6 base WCU |
| 003-K | edit / delete weight | `UpdateItem WEIGHT#` (`version = :v`, recompute `LSI1SK`) after the AP-08 active check / `TransactWriteItems` [Delete `WEIGHT#` `version = :v`, Update `META` `ADD weightCount -1`] | base (+ LSI1) | M · SC | 2-6 WCU |
| 003-L | pet purge | units (CL-12): `Query USER#<sub> begins_with 'NE#<petId>#'` + BatchWrite deletes; S3 `ListObjectVersions` + `DeleteObjects` on both prefixes; `Query PET#<petId>` (SC, `Limit 25`) + `BatchWriteItem` deletes, `META` last; `UpdateItem COUNTERS ADD petsTotal -1` | base + GSI1 + GSI2 | L · J | 200 weights ≈ 400 base WCU (+ LSI1) → ≈ 50 s at 8 WCU/s with backoff |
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
- **010**: implement the `trips` unit of `pet-purge` (remove the pet from trips, `TRIPREF#` is in the partition).

## 8. Review (T001)

To be filled by dynamodb-data-modeler: findings on keys, transactions, conditions, dev capacity (create and weight transactions at 8 base WCU, worst-case AP-10 read), the `PETPURGE` bucket and the registry; global model v1.5 written.
