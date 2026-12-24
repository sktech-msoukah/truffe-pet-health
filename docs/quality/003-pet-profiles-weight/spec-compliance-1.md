# Spec compliance review, iteration 1: 003-pet-profiles-weight (T039)

- Date: 2026-12-24 · Reviewer: spec-compliance-reviewer (Opus) · Branch `003-pet-profiles-weight` at `3c10a33` (waves 1-4)
- Inputs: `spec.md` (CL-01 to CL-22), `checklists/requirements.md` (CHK001-CHK038), `contracts/openapi.yaml`, `data-model.md` v1.1 (§8 T002 findings F-01 to F-21), `tasks.md`, the registry rule
- Read-only on the code. T035-T037 (contract, Playwright, dev acceptance) are being written in parallel, so requirements whose only remaining evidence is in those tasks are **PENDING**, not missing.

## Verdict

**CHANGES_REQUESTED**: 0 blocker, **2 major**, 6 minor.

The backend, the workers, the registry and the infrastructure match the spec and the reviewed data model. Every T002 finding is applied in the code. Two gaps block approval: (1) on the weight log and the profile page, write controls are not disabled offline (CL-22, FR-039, spec Edge Cases); (2) HEIC decoding and metadata stripping have no test run anywhere, because `gps.heic` does not exist locally and CI never generates it (FR-056, NFR-021, SC-003-003).

## Checks

| Check | Result | Source |
|---|---|---|
| `npm run format` / `lint` / `typecheck` | pass | orchestrator gate after wave 4 (not re-run, per the machine-load rule) |
| `npm test` | pass: shared 354, api 1066, web ≈ 450, infra 695 + 118 | orchestrator gate |
| `cdk synth` dev / prod (cdk-nag) | pass | orchestrator gate |
| Targeted re-run by the reviewer: `services/api` `src/pets`, `src/doc-processor`, `account/{registry,purge-worker,export-worker,jobs}.test.ts` | 18 files, **269 passed, 1 skipped** (the skip is `image.test.ts:143` `describe.skipIf(!existsSync('gps.heic'))`, see M-2) | this review |

## Findings

### Major

- **M-1** `[SEV: major] [FR-039] [CL-22] [FR-059] [FR-054] [FR-055] [FR-056]` Offline: only `PetFormPage` uses `useOfflineAwareSubmit`. The weight form (add and edit), weight delete, the status actions (archive and reactivate), the delete dialog, photo crop and photo removal on `PetProfilePage` stay enabled offline. A write sent offline fails with a network error instead of the 001 explanation → expected: every write control on the pet screens is disabled offline with the 001 message, and forms keep what was typed (spec CL-22 and Edge Cases "Offline: every write control is disabled with the 001 explanation"). T036 will assert this ("offline disables writes and keeps the form") → `apps/web/src/pets/WeightPage.tsx`, `apps/web/src/pets/components/WeightForm.tsx`, `apps/web/src/pets/PetProfilePage.tsx`, `apps/web/src/pets/components/DeletePetDialog.tsx` (no `useOfflineAwareSubmit` or `useNetworkStatus` in any of them). Add component tests: `WeightPage.test.tsx` and `PetProfilePage.test.tsx` with the network status offline → **owner: frontend-developer**
- **M-2** `[SEV: major] [FR-056] [NFR-021] [SC-003-003]` The HEIC path (`heic-decode` → raw RGBA → WebP without metadata) is never tested. `services/api/src/doc-processor/image.test.ts:143` and `test-fixtures/photos/fixtures.test.ts:62` skip when `gps.heic` is absent. The fixture README (`test-fixtures/photos/README.md:16-21`) says those tests "must run in CI", but `.github/workflows/ci.yml` has no step that runs `generate-heic.sh`. So the HEIC decoding and GPS stripping of a format that FR-056 names have no automated evidence, and T037 (us-020, SC-003-003) needs the same fixture for its HEIC upload → expected: the HEIC suite runs on every CI run. Either (a) commit a small synthetic `gps.heic` (fake GPS, under the 600 KB budget, generated once on a runner with `libheif-examples` + `libimage-exiftool-perl`), or (b) add a CI step before the unit tests that installs those packages and runs `generate-heic.sh`. Also make the skip fail in CI, for example `skipIf(!existsSync(heic) && !process.env.CI)` → `services/api/src/doc-processor/image.test.ts:143`, `services/api/test-fixtures/photos/fixtures.test.ts:62`, `.github/workflows/ci.yml` → **owner: test-writer** (fixture and test guard), with **cicd-github-actions-engineer** if option (b) is chosen

### Minor (may be deferred as follow-up tasks)

- **m-1** `[SEV: minor] [FR-055] [NFR-034]` The deletion transaction decides the `activePets − 1` from a prior read (`wasActive`) but its condition does not pin the status (`ownerId = :sub AND #status <> :deleting AND #name = :name`). A concurrent archive between the read and the write (the status route already decremented) makes the counter drop twice, which hides a free slot until drift repair → expected: add `#status = :from` (the status read) to the `META` condition, and re-read on a condition failure as the rename case already does → `services/api/src/pets/deletion.ts:84` → owner: backend-developer
- **m-2** `[SEV: minor] [FR-053] [NFR-034] [CL-10]` A `VERSION_CONFLICT` from the status route carries `details: { currentVersion, currentStatus }`. The contract (`openapi.yaml:15`, `:584-591`) and CL-10 require `details.current` = the current resource. The web client (`apps/web/src/api/pets.ts:108-111`) then gets no `current` → expected: `details.current` = the current `PetDetail`, or at least the `pet` resource, as `patchPet` does → `services/api/src/pets/status.ts:101,120` → owner: backend-developer
- **m-3** `[SEV: minor] [FR-055] [CL-12]` `ConfirmByTyping` compares `typed === expected` with no trim and no NFC, and its test asserts that a trailing space does not match (`ui-003.test.tsx:193`). The server accepts after trim + NFC (`confirmNameMatches`). The UI is stricter than the spec: a name typed in decomposed form (some macOS/iOS input methods) or with a trailing space keeps the button disabled → expected: `DeletePetDialog` passes a comparator that uses the shared `confirmNameMatches`, or `ConfirmByTyping` accepts a `matches` prop → `apps/web/src/components/ui/ConfirmByTyping.tsx:36`, `apps/web/src/pets/components/DeletePetDialog.tsx` → owner: frontend-developer
- **m-4** `[SEV: minor] [FR-048] [FR-050]` Refinement scenarios with no component test: "Approximate birth date" shown as "April 2021 (approximate)" (CL-04; `PetProfilePage.tsx:44` implements it), and the "older or unknown model / cannot be determined" and "transitional acceptance ended" texts on the profile (CL-07; covered only by the pure function `passport.test.ts`) → expected: one `PetProfilePage.test.tsx` case for each, in FR and EN, unless T036 asserts them → owner: test-writer
- **m-5** `[SEV: minor] [FR-050] (data-model §2.3)` `passportId` is deterministic (`idFromKey(sub, 'passport', petId)`, `services/api/src/pets/passport.ts:76`, `pets.ts:343`), while data-model §2.3 says "a ULID generated at the first save". The code choice is better (one passport per pet, race-safe), and `Id26` accepts both. Only the document drifts → expected: align data-model §2.3 (and global v1.5) with the code → owner: backend-developer (document edit; or the orchestrator / dynamodb-data-modeler)
- **m-6** `[SEV: minor] [NFR-013]` IAM Access Analyzer was not re-run on the T006 operator delta (SSO token expired, `iam/README.md` changelog rows of 2026-12-23 and 2026-12-24). The policy JSON was validated offline only → expected: run `accessanalyzer validate-policy` on `iam/maintainers/maintainer-operator-policy.json` before `apply-iam.sh --with-maintainer-roles`, and record the result → owner: aws-iam-security-engineer (owner SSO session needed)

Doc note, no finding: T020's task text still says "`complete` (`COUNTERS ADD petsTotal -1` with floor condition)", and T018's says "stale > 120 s". The code correctly follows data-model v1.1 F-04 (the decrement happens in the `META` delete transaction, with no floor) and F-06 (70 s). Spec CL-12 is already aligned. The orchestrator can fix the wording at T046.

## Requirements coverage

Status vocabulary: IMPLEMENTED+TESTED (I+T), IMPLEMENTED-UNTESTED (I-U), PARTIAL, MISSING, DEVIATES, PENDING (code and unit evidence present, the decisive evidence is in T035/T036/T037/T040/T045, which are in progress).

| ID | Code | Tests (names carry the ID) | Status |
|---|---|---|---|
| FR-048 | `api/pets/pets.ts` (create 003-B, deterministic id, CL-04), `shared/api/pets.ts`, `web/pets/PetFormPage.tsx` | `pets.test.ts` (both fields flagged, birth date in the future, replay), `api/pets.test.ts` (29 May dates), `PetFormPage.test.tsx` | I+T |
| FR-049 | `api/pets/identification.ts`, `shared/pets/identification.ts` | shared `identification.test.ts` (98100012345, cut-off 2011-07-03), api `identification.test.ts` (non-ISO still saves), `view.test.ts` | I+T |
| FR-050 | `api/pets/passport.ts`, `shared/pets/passport.ts`, `rule-params.ts`, `PetProfilePage.tsx` | shared `passport.test.ts` (2026-04-21/22, 2028-01-01, override), api `passport.test.ts` (2019-05-10, 2026-06-02), `PetProfilePage.test.tsx` (legacy text) | I+T (m-4 UI texts) |
| FR-051 | `pets.ts` (`isFrenchCategoryApplicable`, owner context read uncached), `view.ts`, `PetFormPage.tsx` | `pets.test.ts` (cat refused, Belgian refused and hidden), `species.test.ts`, `PetFormPage.test.tsx` (FR dog link, BE hidden) | I+T (URL check T041) |
| FR-052 | `identification.ts` (`findDuplicates`, AP-09 + BatchGet, excludes deleting and edited pet) | `identification.test.ts` (names Rex, microchip vs tattoo, check route), `PetFormPage.test.tsx` (continue) | I+T |
| FR-053 | `platform/ownership.ts` (consistent, no cache), `pets.ts` `patchPet` (If-Match, ALL_OLD via `ddb-errors`) | `ownership.test.ts`, `pets.test.ts` (stale If-Match from wire format, other owner 404), `PetProfilePage.test.tsx` (last modified, conflict reload) | I+T (m-2); cross-account suite PENDING T035 |
| FR-054 | `api/pets/status.ts` (003-E, `withFreshLimit`, hook after commit), `loadOwnedPet({ requireActive })`, `PetListPage.tsx` archived view | `status.test.ts`, `weights.test.ts` / `identification.test.ts` / `photo-routes.test.ts` (read-only 409), `PetListPage.test.tsx`, `PetProfilePage.test.tsx` | I+T; deferred → 004 (reminders, calendar), 005 (dashboard) |
| FR-055 | `api/pets/deletion.ts` (003-F, NFC/trim), `pet-purge-worker.ts` (units, F-04), `account/jobs.ts` (PETPURGE reconciler), `infra/lib/constructs/pets.ts` | `deletion.test.ts` ("rex2", "Rex", start failure 202), `pet-purge-worker.test.ts` (each unit, META last, idempotent retry), `jobs.test.ts:362-390`, infra `pets.test.ts:195,262` | I+T (m-1, m-3); deferred → 006 (documents), 010 (trips) |
| FR-056 | `pets/photo-routes.ts` (413, presigned POST without tagging), `doc-processor/{handler,photo,image}.ts`, `PhotoField.tsx`, `ImageCropper` | `photo-routes.test.ts`, `photo.test.ts` (clean, infected, error, unsupported, superseded, archived), `image.test.ts` (JPEG GPS, orientation, PDF renamed, pixel bomb), `api/pets.test.ts` (web: poll 120 s), `ui-003.test.tsx` | **I-U for HEIC** (M-2); the other formats I+T; dev upload PENDING T037 |
| FR-057 | `platform/app-config.ts` (`withFreshLimit`), `pets.ts`, `status.ts`, `PetListPage.tsx` | `app-config.test.ts`, `pets.test.ts` (21st refused, 19 + 3, raised limit), `status.test.ts:94,107`, `PetListPage.test.tsx:71` | I+T |
| FR-058 | `shared/pets/species.ts` (`SPECIES_CAPABILITIES`), `pets.ts` (species change clears the category) | `species.test.ts` (echinococcus dog only, FR-062 valences), `pets.test.ts:314`, `PetFormPage.test.tsx:126` | I+T; record screens → 005 |
| FR-059 | `api/pets/weights.ts` (003-J/K, Auckland today, cap with fresh limit), `WeightForm.tsx` | `weights.test.ts` (0/200/23.45 via schema, future date, Auckland, 1,001st, LSI1 move, delete count), `WeightPage.test.tsx` ("23,4", 23.45) | I+T (M-1 offline) |
| FR-060 | `weights.ts` GET (LSI1, all pages), `WeightChart.tsx`, `WeightTable.tsx`, `weightRange.ts` | `weights.test.ts:134,154`, `WeightPage.test.tsx:108,127` | I+T |
| FR-061 | catalogues `pets.weight.*`, `WeightPage.tsx` | `pets-no-interpretation.test.ts`, `WeightPage.test.tsx:216` | I+T |
| US-020 | as FR-048/049/052/056/057/058 | unit and component tests above; `us-020.acceptance.test.ts`, `pets.spec.ts` | PENDING (T036, T037) |
| US-021 | as FR-050/051 | `us-021.acceptance.test.ts` | PENDING (T036, T037) |
| US-022 | as FR-053/054/055 | `us-022.acceptance.test.ts` | PENDING (T036, T037); deferred parts → 004/005/006 |
| US-023 | as FR-059/060/061 | `us-023.acceptance.test.ts`, `pets-weight.spec.ts` | PENDING (T036, T037) |
| NFR-001 | `api-pets` 512 MB / 10 s, consistent single-item reads | `api-stack.test.ts:385`; latency assertions | PENDING (T037) |
| NFR-002 | lazy pet routes, reserved sizes, `lighthouserc.json` (`/app/pets`, `/app/pets/new`) | `routes.test.tsx`, `ui-003.test.tsx:100,110` | PENDING (T036 CLS, Lighthouse CI on the PR) |
| NFR-009 | sniffing, `limitInputPixels`, presigned POST conditions, router | `image.test.ts`, `photo-routes.test.ts`, `handler.test.ts` (401 on every route) | PENDING (T040 ASVS review) |
| NFR-010 | `loadOwnedPet` on all 19 routes, 404 mapping in every condition path | handler tests "another owner gets 404" (pets, identification, passport, status, deletion, weights, photo) | I+T (unit); cross-account 19 entries PENDING T035 |
| NFR-011 | `PETS_RATE_SCOPES` (20/60/30/120 per hour), route throttle 2/5 | `limits.test.ts`, `photo-routes.test.ts:167,176`, `api-stack.test.ts:371` | I+T |
| NFR-012 | doc-processor only after `clean`, infected/error deleted, EventBridge rule env/bucket/key | `photo.test.ts:79,90`, `handler.test.ts` (foreign env/bucket/key), infra `pets.test.ts:69,303` | I+T; EICAR on dev PENDING T037 |
| NFR-013 | roles of `api-pets`, `doc-processor` (reserved name), `pet-purge-worker`, state machine; operator delta | `api-stack.test.ts:407`, infra `pets.test.ts:39,122,159,262,278`; `iam-reconciliation.md` | I+T (m-6) |
| NFR-014 | audit `pets.pet.deletion.requested` / `pets.pet.deleted`, ids-only logs | `deletion.test.ts:128`, `pet-purge-worker.test.ts:172`, `limits.test.ts` | I+T |
| NFR-020 | registry `PetPhotoUpload` (TTL 1 day, purged), `Pet.files`, F-08 explicit deletes | `keys.test.ts:678`, `registry.test.ts:60`, `purge-worker.test.ts:341`, `export-worker.test.ts:318`, `photo.test.ts:57` | I+T |
| NFR-021 | no metadata kept (`image.ts`), no new browser storage | `image.test.ts:61,70`, `PetFormPage.test.tsx:217`; `storage-inventory.test.ts` and privacy policy unchanged (no diff since `72ce697`) | I+T for JPEG/PNG/WebP; HEIC under M-2 |
| NFR-022 | axe in component tests, keyboard crop, `SegmentedControl`, `ConfirmByTyping` | `ui-003.test.tsx`, axe cases in the 4 page tests | I+T (screen-reader pass T044) |
| NFR-023 | `pets` FR/EN catalogues, `todayInZone`, leap years | `check.test.ts`, `dates.test.ts:14`, `api/pets.test.ts:85-87`, `weights.test.ts:206,213` | I+T |
| NFR-024 | 320 px layouts (T034) | Playwright projects | PENDING (T036) |
| NFR-029 | logs `PhotoProcessed`, `PetPurgeUnit`, `pets-failed` alarm (C-1 option A), dashboard widgets | `observability-stack.test.ts:115,135`, infra `pets.test.ts:110` | I+T |
| NFR-031 | no event source mapping, SQS without a consumer, one alarm | infra `pets.test.ts:98`, `observability-stack.test.ts` | I+T |
| NFR-032 | matrix 003 section (draft written by this review) | n/a | PENDING (T045) |
| NFR-034 | `deterministic-id.ts`, `ddb-errors.ts` (wire format), If-Match on every update and delete, F-10 order | `ddb-errors.test.ts`, `deterministic-id.test.ts`, replay and conflict tests in `pets`/`weights`/`status`/`identification`/`passport` | I+T (m-1, m-2) |
| NFR-035 | staging deleted after processing; 31-day `uploads/` lifecycle (000) | `photo.test.ts:57,79,121` | I+T |
| FR-039 (001 rule, CL-22) | `PetFormPage` only | `PetFormPage.test.tsx:201` | **PARTIAL** (M-1) |

**Coverage: 26/36** in-scope requirements (14 FR + 4 US + 18 NFR) are IMPLEMENTED+TESTED, 9 are PENDING (US-020..023, NFR-001, 002, 009, 024, 032), and 1 is IMPLEMENTED-UNTESTED (FR-056, HEIC). None is MISSING and none DEVIATES.

## Acceptance scenarios (Gherkin) to tests

| Scenario | Unit / component evidence | Status |
|---|---|---|
| US-020 Create a dog; Missing fields; Non-ISO chip; Legacy tattoo; Duplicate; Pet limit; Species fields | `pets.test.ts`, `identification.test.ts` (shared + api), `PetFormPage.test.tsx`, `species.test.ts` | covered; dev run PENDING T037 |
| US-020 Photo (4 MB HEIC with GPS; 15 MB rejected) | 15 MB: `photo-routes.test.ts:137`, `PetFormPage.test.tsx:190`; HEIC: none | HEIC gap (M-2) |
| US-020 Approximate birth date (CL-04) | schema and mapper (`view.test.ts:41`); UI text untested | m-4 |
| US-020 Retried create; Infected; Disguised file; HEIC crop fallback; 19 + 3 archived; echinococcus/valences | `pets.test.ts:217,193`, `photo.test.ts:79,97`, `image.test.ts:29`, `species.test.ts` | covered (HEIC crop fallback UI PENDING T036) |
| US-021 Legacy derived; New model; French category FR/BE; Override; Transition over; Category refused | api and shared `passport.test.ts`, `pets.test.ts:147,158,321`, `PetFormPage.test.tsx` | covered (UI texts m-4) |
| US-022 Edit; Wrong confirmation; Another user's pet; Two devices; Archived read-only; Reactivation limit; Disappears at once | `pets.test.ts`, `deletion.test.ts`, `status.test.ts`, `PetProfilePage.test.tsx:142,163,188` | covered (reactivation-limit UI and 15-minute purge PENDING T036/T037) |
| US-022 Mark as deceased (reminders, dashboard, calendar); Delete permanently (documents kept for Max) | hook no-op `status.test.ts:170`; `documents` unit no-op `pet-purge-worker.test.ts:79` | 003 part covered; deferred → 004/005/006 |
| US-023 Add; Invalid; Chart and table; Decimal comma; Too many decimals; Auckland; Edit and delete | `weights.test.ts`, `WeightPage.test.tsx` | covered; dev run PENDING T037 |
| Edge cases (deleting = 404, photo after archive/delete, newest request wins, scan error, 120 s poll, identification removed, microchip vs tattoo, FR→BE kept, dog→cat cleared, 2 per date and 1,001st, 29 Feb, account purge during pet purge, start failure reconciled, raised limit, offline) | all except offline have a test (`pets.test.ts:270`, `photo.test.ts:128,139,90`, web `api/pets.test.ts:73`, `identification.test.ts:105,196`, `view.test.ts:22`, `pets.test.ts:314`, `weights.test.ts:239`, `api/pets.test.ts:85`, `purge-worker.test.ts:341`, `deletion.test.ts:95`, `jobs.test.ts:362`, `pets.test.ts:202`) | offline: M-1 |

## Contract conformance

- Router: `services/api/src/pets/handler.ts` has exactly the 19 operations of `contracts/openapi.yaml`. `handler.test.ts:41` parses the contract and compares, and `:73` checks 401 on every route. `api-stack.test.ts:344` checks that every route is on the JWT authorizer, and `:371` checks the upload throttle.
- Zod mirrors (`packages/shared/src/api/pets.ts`): `Id26` `^[0-9A-HJKMNP-TV-Z]{26}$` (F-11), `IdempotencyKey` 8-64, `PetDetail`/`PetSummary`/`PetPage`/`WeightList` shapes spot-checked against the contract. `ErrorCode` holds `LIMIT_REACHED`, `RESOURCE_READ_ONLY`, `PAYLOAD_TOO_LARGE`, `SERVICE_UNAVAILABLE`. The complete schema-by-schema comparison is **PENDING T035** (`tests/contract/openapi-003.test.ts`, in progress).
- Status codes: create 201 / replay 200 + `Idempotent-Replay`, deletion 202, photo 413 `{ maxBytes }`, read-only 409 `{ reason: 'pet_not_active' }`, limit 409 `{ limit, max }`, conflicts 409 `details.current` (except the status route, m-2), retryable cancellations 503.
- The web client uses the shared schemas and maps the 409 codes (`apps/web/src/api/pets.ts`, `api/pets.test.ts:43`).

## Data model (v1.1, T002 findings)

| Finding | Applied | Evidence |
|---|---|---|
| F-01 AP-10 page loop bounded | yes | `weights.ts` `MAX_QUERY_PAGES = 10` |
| F-02 GSI1 amplification | design note | n/a |
| F-03 `ConsistentRead` on ownership | yes | `ownership.ts` default `true` |
| F-04 `petsTotal − 1` in the `META` delete transaction, no floor | yes | `pet-purge-worker.ts` `deleteMetaWithCounter`; tests `:116,146` |
| F-05 archived list read fully, sorted, no name in the cursor | yes | `pets.ts` `listPets`; `pets.test.ts:368` |
| F-06 takeover after 70 s, a fresh `processing` throws | yes | `PHOTO_TIMING.processingTakeoverSeconds = 70`; `photo.test.ts:110,115` |
| F-07 removal keeps `photoRequestedAt`, ISO format | yes | `photo-routes.test.ts:301` |
| F-08 explicit deletes of the previous folder or rev | yes | `photo.test.ts:57,152`, `photo-routes.test.ts:301` |
| F-09 plain `UpdateItem` for profile edit | yes | `pets.ts` `patchPet` |
| F-10 cancellation order, retryable reasons → 503 | yes | `common.ts` `transact`, `weights.ts`; `pets.test.ts:217,230`, `weights.test.ts:224,290` |
| F-11 `Id26`, not ULID | yes | `photo.test.ts:43` (id starting with `Z`) |
| F-14 `account-jobs` `GetItem PET#*`, GSI2 query | yes | infra `pets.test.ts:278`, `jobs.test.ts:362` |
| F-16 registry | yes | see below |
| F-19 stream note for 010/011 | n/a in 003 | data-model §7 |

No `Scan`, `ScanCommand`, `ExecuteStatement` or PartiQL appears in `services/api/src`. Every read is a `GetItem`, `BatchGetItem` or `Query` on a documented key. Drift: m-5 (`passportId`).

## Registry rule (CHK037)

| Entity | `ENTITY_TYPES` | `DATA_REGISTRY` | Pet purge | Account purge | Export | Tests |
|---|---|---|---|---|---|---|
| `PetPhotoUpload` (new) | `keys.ts:105` | `keys.ts:1014` (pet-partition, not exported, `Query PET#<id>`) | `partition` unit deletes every item of `PET#<petId>`, `META` last | `pets` unit (no change) | excluded | `keys.test.ts:678`, `registry.test.ts:60`, `purge-worker.test.ts:341` (PHOTOUP# deleted, META last), `export-worker.test.ts:335,359` (not exported), `pet-purge-worker.test.ts:116` |
| `Pet.files` (new source) | n/a | `keys.ts:1005` (`documents`, `photoKey`, `files/Pet/<petId>/photo.webp`) | `s3` unit: both prefixes, all versions | `s3` unit (no change) | copied, `photoKey` stripped, deleting pets skipped | `registry.test.ts:60`, `export-worker.test.ts:318`, `pet-purge-worker.test.ts:94` |

**Compliant.** Extension points (CHK038): `onPetStatusChanged` no-op (`status.test.ts:170`), `documents`/`trips` no-op units (`pet-purge-worker.test.ts:79`), `loadOwnedPet({ requireActive })` (`ownership.test.ts`), `SPECIES_CAPABILITIES` (`species.test.ts`), `rule-params.ts` `provisional` (shared tests).

## Tasks

T001-T034 are `[X]` and their artifacts exist. T035-T040 are in progress (wave 5) and T041-T046 are not started (wave 6). No task was skipped silently.

## Standards

- Authorizer on all 19 routes (`api-stack.test.ts:344`). Ownership on every pet route through `loadOwnedPet`, with conditions repeated inside the transactions. No route uses `allowPendingAcceptances` (`handler.test.ts:47`).
- No secrets in code. Logs carry ids, statuses and counts only (checked every `logger.*` call in `pets/` and `doc-processor/`).
- IAM: the operator delta and changelog are in place; the boundaries and CFN policies are unchanged (T033 report). Access Analyzer is still to run (m-6).
- CI/CD: OIDC only (`configure-aws-credentials` with `role-to-assume`, no access keys). Lighthouse URLs added.

## Return

```
VERDICT: CHANGES_REQUESTED
ITERATION: 1
COVERAGE: 26/36 requirements IMPLEMENTED+TESTED (9 PENDING on T035-T037/T040/T045, 1 IMPLEMENTED-UNTESTED: FR-056 HEIC)
CHECKS: typecheck pass, lint pass, tests pass (1 HEIC suite skipped), synth pass
FINDINGS_BY_OWNER:
  backend-developer: [m-1 deletion status pin, m-2 status conflict details.current, m-5 passportId doc drift]
  frontend-developer: [M-1 offline writes on WeightPage/PetProfilePage, m-3 ConfirmByTyping trim+NFC]
  aws-infrastructure-engineer: []
  aws-iam-security-engineer: [m-6 Access Analyzer on the operator delta]
  test-writer: [M-2 HEIC fixture + CI run (with cicd-github-actions-engineer if generated in CI), m-4 profile text tests]
REPORT: docs/quality/003-pet-profiles-weight/spec-compliance-1.md
```
