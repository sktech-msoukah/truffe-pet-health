# Requirements Checklist: 003-pet-profiles-weight

**Purpose**: one checkbox per requirement in scope, used by spec-compliance-reviewer and qa-acceptance-tester. Tick only with evidence (file path, test name, or run link). "Manual" items need the QA report of T044. Items marked "deferred part" are partly re-verified by a later slice (spec "Scope and traceability notes"); 003 ticks its own part only.
**Created**: 2026-12-23
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md) · [data-model.md](../data-model.md) · [contracts/openapi.yaml](../contracts/openapi.yaml)

## Functional requirements (14)

### F-011 Pet profiles

- [ ] CHK001 FR-048 create with required name and species (dog, cat, ferret), optional sex, neutered, exact or approximate birth date, breed, colour, photo, notes; both missing fields flagged; retried create never duplicates (CL-02, CL-04) (T004, T015, T024; `pets.test.ts`, `PetFormPage.test.tsx`, T037 us-020)
- [ ] CHK002 FR-049 identification type, number, date, location; non-15-digit microchip warning that does not block; tattoo EU status with the 03/07/2011 cut-off and legibility, marked provisional until 009 (CL-05) (T004, T016, T024; `identification.test.ts`, T037 us-020)
- [ ] CHK003 FR-050 passport number, issue date, issuing vet, country; model derived (before 2026-04-22 legacy 577/2013, on or after 2026/705), override "older or unknown model"; acceptance shown on the profile ("accepted until 01/01/2028 (transitional rule)"), provisional until 009/010 (CL-07) (T004, T016, T025; `passport.test.ts`, T037 us-021)
- [ ] CHK004 FR-051 French category (none, category 1, category 2) only for dogs of owners whose home country is France, with the Service-Public link; refused otherwise, hidden for other countries (CL-08) (T015, T024, T041; `pets.test.ts`, `PetFormPage.test.tsx`, T037 us-021)
- [ ] CHK005 FR-052 non-blocking warning naming the other pet(s) with the same normalised number, "correct or continue" (CL-06) (T016, T024; `identification.test.ts`, `PetFormPage.test.tsx`, T037 us-020)
- [ ] CHK006 FR-053 view and edit the profile; last modification date shown in the owner's zone; concurrent edits detected with `If-Match` (409 with current item); another user's pet → 404 (CL-01, CL-10) (T011, T015, T025; `pets.test.ts`, `ownership.test.ts`, T035, T037 us-022)
- [ ] CHK007 FR-054 status active/deceased/rehomed; non-active hidden from the default list ("Archived pets" view), read-only (409 `RESOURCE_READ_ONLY`), reactivation within the limit; `onPetStatusChanged` hook called; deferred part: reminders cancellation (004, FR-099), dashboard (005) and calendar (004) (CL-11) (T019, T023, T025; `status.test.ts`, `weights.test.ts`, T037 us-022)
- [ ] CHK008 FR-055 permanent deletion only after typing the exact name ("rex2" changes nothing); pet hidden at once; `pet-purge` removes the partition, photos, staging uploads and notification entries ≤ 15 min; deferred part: documents linked only to the pet (006), travel-plan entries (010), reminders/records content (004/005 items in the partition) (CL-12) (T019, T020, T030; `deletion.test.ts`, `pet-purge-worker.test.ts`, T037 us-022)
- [ ] CHK009 FR-056 JPEG, PNG, HEIC, WebP up to 10 MB ("maximum 10 MB" above); scanned before processing (infected rejected and deleted); type verified by content; square crop (client crop or centred + "Adjust crop"); all location metadata removed from every stored rendition (CL-13) (T013, T017, T018, T024, T025; `image.test.ts`, `photo.test.ts`, `photo-routes.test.ts`, T037 us-020; manual: phone camera upload)
- [ ] CHK010 FR-057 at most 20 active pets (config `maxActivePets`, default 20, re-read before refusing), archived pets do not count, limit explained in the UI (CL-03) (T011, T015, T019, T023; `app-config.test.ts`, `pets.test.ts`, `status.test.ts`, T037 us-020)
- [ ] CHK011 FR-058 French category only for dogs; species map defines the echinococcus type (dogs only) and the FR-062 valence lists per species; deferred part: record screens (005) (CL-09) (T004, T015, T024; `species.test.ts`, `PetFormPage.test.tsx`)

### F-012 Weight log

- [ ] CHK012 FR-059 add, edit, delete; date not in the future in the owner's zone; 0.1-150 kg with one decimal (0, 200, 23.45 rejected); optional note; locale decimal input; read-only for archived pets (CL-14) (T022, T026; `weights.test.ts`, `WeightPage.test.tsx`, T037 us-023)
- [ ] CHK013 FR-060 chart with ranges 3 months, 1 year, all, and an equivalent accessible table (caption, headers, same entries) (CL-15) (T022, T026; `WeightPage.test.tsx`, T036, T037 us-023)
- [ ] CHK014 FR-061 no interpretation: no healthy/overweight/target labels, colour coding or trend arrows; catalogue test (CL-16) (T005, T026; `pets-no-interpretation.test.ts`, `WeightPage.test.tsx`)

## User stories (4)

- [ ] CHK015 US-020 all scenarios of spec "US-020" incl. refinements pass on dev (T037 `us-020.acceptance.test.ts`, T036, T044)
- [ ] CHK016 US-021 all scenarios incl. refinements pass on dev (T037 `us-021.acceptance.test.ts`, T036, T044)
- [ ] CHK017 US-022 the "003 runs" parts pass on dev; deferred parts listed for 004/005/006 (T037 `us-022.acceptance.test.ts`, T036, T044)
- [ ] CHK018 US-023 all scenarios incl. refinements pass on dev (T037 `us-023.acceptance.test.ts`, T036, T044)

## Non-functional requirements (003 parts, 18)

- [ ] CHK019 NFR-001 pet routes p95 ≤ 400 ms reads / ≤ 800 ms writes warm (T037 latency assertions)
- [ ] CHK020 NFR-002 lazy pet chunks; Lighthouse CI budgets on `/app/pets`, `/app/pets/new`; CLS ≤ 0.1 on list, profile, weight pages (T014, T032, T036)
- [ ] CHK021 NFR-009 file handling (ASVS V12) and access control (V4) review approved (T040)
- [ ] CHK022 NFR-010 cross-account suite covers the 19 routes, all 404 on dev (T035, T043)
- [ ] CHK023 NFR-011 photo uploads 20/h per account and 60/h per IP, pet creation and weight rate limits, upload route throttle (T017, T022, T029; handler tests, `api-stack.test.ts`)
- [ ] CHK024 NFR-012 photos processed only after a `clean` scan; infected and error results rejected and deleted, user informed (T018, T030; `photo.test.ts`, T037 EICAR)
- [ ] CHK025 NFR-013 least privilege of `api-pets`, `doc-processor`, `pet-purge-worker` and the state machine role; boundary unchanged or updated with the size table (T006, T033, T040)
- [ ] CHK026 NFR-014 pet deletion audited (requested, completed), ids only; no names or numbers in logs (T019, T020; tests, T040)
- [ ] CHK027 NFR-020 registry: `PetPhotoUpload` (TTL 1 day, purged), `Pet.files`; staging ≤ 31 days; replaced photo versions ≤ 30 days (T003, T021; `keys.test.ts`, `registry.test.ts`, `purge-worker.test.ts`)
- [ ] CHK028 NFR-021 no GPS/EXIF in stored photos; no new browser storage, privacy policy unchanged (T013, T018; `image.test.ts`, T037, `storage-inventory.test.ts` unchanged)
- [ ] CHK029 NFR-022 axe clean on every 003 screen; keyboard crop, chart table alternative, typed-name confirm, 44 px targets (T007, T023-T026, T034, T036; manual screen reader pass T044)
- [ ] CHK030 NFR-023 FR/EN complete (`i18n:check`); time-zone-safe "today" and leap years (T005, T004, T022; `check.test.ts`, `weights.test.ts`)
- [ ] CHK031 NFR-024 320 px layouts and the Playwright browser projects (T034, T036)
- [ ] CHK032 NFR-029 structured logs with correlation ids for routes and workers; failure queue and alarm per C-1; dashboard widgets (T018, T020, T030, T031)
- [ ] CHK033 NFR-031 extra cost within plan.md "Cost impact"; no event source mapping or always-on resource (T030, T031; plan)
- [ ] CHK034 NFR-032 traceability matrix 003 section (T045)
- [ ] CHK035 NFR-034 deterministic create ids (replay safe), `If-Match` on every update/delete, wire-format conflict items unmarshalled (T010, T011, T015, T016, T022; tests)
- [ ] CHK036 NFR-035 photo staging objects deleted after processing; abandoned ones expire with the `uploads/` lifecycle (T018; `photo.test.ts`, T037)

## Registry and cross-slice contracts

- [ ] CHK037 every new entity type is in `ENTITY_TYPES` and `DATA_REGISTRY` and is covered by the account purge units and the export plan tests (`PetPhotoUpload`; `Pet.files`) (T003, T021)
- [ ] CHK038 extension points exist and are tested as no-ops: `onPetStatusChanged` (004), `pet-purge` units `documents` (006) and `trips` (010), `loadOwnedPet({ requireActive })` (005), `SPECIES_CAPABILITIES` (005), `rule-params.ts` (009/010) (T004, T011, T019, T020)
