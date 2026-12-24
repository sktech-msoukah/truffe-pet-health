# Feature Specification: Pet profiles and weight log

**Feature Branch**: `003-pet-profiles-weight`
**Created**: 2026-12-23
**Status**: Ready for implementation (no blocking product question; owner decision C-1 on the alarm cost and non-blocking questions OQ-1 to OQ-8 in plan.md)
**Input**: Feature map row 3 (`docs/architecture/feature-map.md` v1.1), product definition v1.1 (F-011, F-012, roles matrix, business data entities, A-05, A-07, A-08), architecture v1.1 §5, §8, §9, §12, §16, global data model v1.4 (§4.2, §5.2, §6 AP-07 to AP-10, §9, §11), ADR-0002, ADR-0003, ADR-0009, ADR-0013, ADR-0016, slices 000 to 002 as delivered (`services/api/src/platform/*`, `services/api/src/account/{registry,purge-worker,export-worker,jobs}.ts`, `packages/shared/src/model/keys.ts`, `packages/shared/src/events/scan-completed.ts`, `infra/lib/constructs/malware-scan.ts`, `apps/web/src/*`), orchestrator brief of 2026-12-23 (lessons from 002).

## Scope and traceability notes

- Slice 003 owns **14 FRs** and **4 USs** (feature map, per-slice table): FR-048 to FR-061; US-020 to US-023. They are copied below **verbatim with their original IDs**. No FR or US is renumbered and no new product ID is created. Refinements are clarifications `CL-xx` that cite the FR they detail.
- **Scenarios that depend on later slices** (feature map rule 3):
  - US-022 "Mark as deceased" cites **FR-099** (owned by 004): "her reminders are cancelled" and "hidden from dashboard and calendar". 003 delivers the status change, the "Archived pets" view, the read-only rule and a `onPetStatusChanged` hook (no-op until 004). **004 implements FR-099 on that hook and re-runs the reminders part; 005 re-runs the dashboard part, 004 the calendar part.**
  - US-022 "Delete permanently": "his records, reminders and documents linked only to him are deleted; a document also linked to Max is kept for Max". 003 delivers the `pet-purge` state machine with one unit per later owner (`notifications` generic now, `documents` no-op until 006, `trips` no-op until 010). Records (005) and reminders (004) live in the pet partition, which 003 already empties. **004, 005 and 006 re-run the scenario with their items (006 the "kept for Max" part).**
  - US-020 "Species-specific fields" (FR-058): the French category is in 003; the echinococcus record type and the valence lists are **defined and unit-tested in 003** (`packages/shared/src/pets/species.ts`), consumed and re-run on screen by 005 (feature map rule 3: "US-026's FR-058 part is covered where FR-058 is owned").
  - US-021 "Legacy passport model derived" shows the passport acceptance status (F-031, slice 010). 003 computes it with a provisional pure function on the A-05 parameters (`packages/shared/src/pets/rule-params.ts`); **009/010 replace the source with the published rules version and re-run the scenario.**
  - FR-057 "administrator-configurable": 003 reads `CONFIG#app/CURRENT.maxActivePets` (default 20). There is no FR for an admin limits screen (FR-197 covers the AI limits only), so the change is an operator runbook step in 003 (OQ-3).
- **Carry-overs from 000 to 002** (binding): ownership answers 404 (NFR-010); the ClamAV scan gate and the `ScanCompleted` contract (ADR-0009, 000 data-model §2-§3) with the reserved role name `truffe-pet-health-<env>-doc-processor-role` (000 plan D11); the export and purge registry (`DATA_REGISTRY`, `ENTITY_TYPES`, purge units); session guard, staff guard, error model, rate-limit middleware, cursor module; `useUserFormat()`, `useFormDraft`, `useOfflineAwareSubmit`, `FilePicker` (camera, FR-040); storage inventory and privacy policy (FR-030).
- **Lessons from 002** (binding, plan "Design decisions" D10 to D14): DynamoDB `ConditionalCheckFailedException.Item` and `TransactionCanceledException.CancellationReasons[].Item` come back in **wire format** (unmarshall them); a per-Lambda cache **never caches a deny** (re-read before refusing); no new browser storage (the privacy policy is a versioned legal text); new pages keep the LCP/CLS budgets (lazy routes, reserved space); no `Scan` (denied by the boundary).
- **NFRs verified here** (architecture §16): NFR-012 (photos, co-primary with 000/006/007), NFR-010 (pet routes in the cross-account suite), NFR-021 (location metadata stripped from photos), NFR-034 (deterministic create ids, `If-Match`). Extended here: NFR-001, NFR-002, NFR-009 (file handling), NFR-011 (uploads), NFR-013 (least privilege of the new roles), NFR-014, NFR-020, NFR-022, NFR-023, NFR-024, NFR-029, NFR-031, NFR-032, NFR-035.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-011 Pet profiles**

- **FR-048** The system MUST allow the owner to create a pet with required name and species (dog, cat or ferret), and optional sex, neutered status, date of birth (exact date, or month and year marked as approximate), breed (free text), coat colour and markings, photo and notes.
- **FR-049** The system MUST allow recording the identification: type (microchip, or tattoo), number, implantation or application date, and location on the body. A microchip number that is not exactly 15 digits MUST trigger a non-blocking warning ("not an ISO 11784/11785 number; check the passport"), and a tattoo MUST be flagged as acceptable for EU travel only if applied before 3 July 2011 and clearly legible (rule parameter, F-032).
- **FR-050** The system MUST allow recording the passport: number, issue date, issuing vet and country, and model. The model MUST be derived from the issue date (before 22/04/2026: legacy model of Regulation 577/2013; on or after: model of Regulation 2026/705) and MAY be overridden by the user ("older or unknown model"); the passport acceptance status (F-031) MUST be shown on the profile.
- **FR-051** For dogs whose owner's home country is France, the system MUST allow setting the French category (none, category 1, category 2), with an information link to the official Service-Public page.
- **FR-052** The system MUST warn the owner, without blocking, when the identification number entered is already used by another of their pets.
- **FR-053** The system MUST allow the owner to view and edit the pet profile and MUST display the last modification date.
- **FR-054** The system MUST allow the owner to set a pet's status to active, deceased or rehomed; a non-active pet MUST be hidden by default from the dashboard and calendar, its future reminders MUST be cancelled, its records MUST become read-only, and the owner MUST be able to reactivate it.
- **FR-055** The system MUST allow the owner to delete a pet permanently after typing the pet's name to confirm; this MUST delete its records, reminders, travel-plan entries and the documents linked only to that pet.
- **FR-056** The system MUST accept a pet photo in JPEG, PNG, HEIC or WebP up to 10 MB, let the user crop it to a square, and remove location metadata before storage.
- **FR-057** The system MUST limit an account to 20 active pets (administrator-configurable) and explain the limit when reached.
- **FR-058** The system MUST apply species-specific fields: the French category only for dogs; the "echinococcus treatment" record type only for dogs; vaccine valence lists per species (F-013).

**F-012 Weight log**

- **FR-059** The system MUST allow the owner to add, edit and delete weight entries: date (not in the future), weight in kg with 0.1 precision between 0.1 and 150, optional note.
- **FR-060** The system MUST show a weight chart over time with ranges 3 months, 1 year and all, plus an accessible table of the same data.
- **FR-061** The system MUST NOT interpret weights (no "healthy", "overweight" or target labels).

Cited but owned elsewhere: **FR-099** (004) "The system MUST automatically cancel future reminders of a pet that becomes deceased or rehomed, or is deleted." **FR-039**, **FR-040** (001) offline behaviour and camera capture apply to the new screens. **FR-062**, **FR-067** (005) consume the FR-058 species map.

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-002** On a mid-range phone over 4G, the dashboard MUST reach Largest Contentful Paint ≤ 2.5 s (p75), Interaction to Next Paint ≤ 200 ms and Cumulative Layout Shift ≤ 0.1; calendar month view with 200 items MUST render in ≤ 1 s. _(003: the pet pages keep the same budgets.)_
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-012** Uploaded files MUST be checked for malware before they are displayed, downloaded or sent to AI processing; infected files MUST be rejected and the user informed.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-029** The system MUST produce structured logs with a correlation identifier per request and per background job, metrics and alerts for: error rate > 1% over 5 minutes, failed or late reminder sending, AI import failure rate > 10% over 1 hour, email bounce rate > 2% or complaint rate > 0.1%, AI spend at 80% of cap, and cost budget thresholds; dashboards MUST be available to operators.
- **NFR-031** Running cost MUST stay ≤ USD 20 per month per environment at month-1 volume and ≤ USD 60 per month for production at month-12 volume (AI included); budget alerts at 50%, 80% and 100%; the default global AI spend cap is USD 10 per month (configurable, FR-149).
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-034** Concurrency: simultaneous actions from several devices MUST never create duplicates or lose updates (FR-093, FR-213, FR-214).
- **NFR-035** Frugality of storage: documents MUST be stored at the minimum cost tier compatible with NFR-001/NFR-002 viewing times, and abandoned uploads MUST be cleaned up automatically (FR-134).

---

## User Scenarios & Testing _(mandatory)_

Scenarios are copied from the product definition with their IDs; scenarios marked _(003 refinement)_ add testable detail from the clarifications below and do not change the meaning.

### US-020 - Create a profile for each pet with its identification (Priority: P1)

As an owner, I want to create a profile for each of my pets with their identification, so that their records and rules are tracked separately. _(FR-048, FR-049, FR-052, FR-056, FR-057, FR-058)_

**Why this priority**: every later slice (reminders, records, documents, imports, travel) is scoped to a pet.

**Independent Test**: sign in on dev, create a dog with a chip and a photo, see it in "My pets"; API acceptance `tests/acceptance/pets/us-020.acceptance.test.ts`.

```gherkin
Scenario: Create a dog [FR-048, FR-049]
  When I create "Rex", species dog, born 2022-05-14, microchip "250269812345678" implanted 2022-07-01
  Then Rex's profile is created with identification "microchip, 250269812345678"

Scenario: Missing required fields [FR-048]
  When I save a pet without name or species
  Then the pet is not created and both fields are flagged

Scenario: Non-ISO chip warning [FR-049]
  When I enter the chip number "98100012345"
  Then I see a warning that it is not a 15-digit ISO number, and I can still save

Scenario: Legacy tattoo [FR-049]
  When I record a tattoo applied on 2012-02-10
  Then the profile flags that a tattoo applied after 03/07/2011 is not accepted for EU travel

Scenario: Duplicate identification number [FR-052]
  Given Rex has chip "250269812345678"
  When I create "Max" with the same chip
  Then I see a warning naming Rex, and I can correct or continue

Scenario: Photo [FR-056]
  When I upload a 4 MB HEIC photo taken with GPS data
  Then I can crop it to a square and the stored photo has no location metadata
  When I upload a 15 MB file
  Then it is rejected with "maximum 10 MB"

Scenario: Pet limit [FR-057]
  Given I have 20 active pets
  When I try to add another
  Then I see the limit explained and the pet is not created

Scenario: Species-specific fields [FR-058]
  Given I create a cat
  Then the French category field and the echinococcus record type are not offered
```

Refinements _(003)_:

```gherkin
Scenario: Approximate birth date [FR-048] (CL-04)
  When I create "Mina", species cat, born "about April 2021"
  Then the profile shows "April 2021 (approximate)"

Scenario: Retried create does not duplicate [FR-048] [NFR-034] (CL-02)
  Given my "Create" request for "Rex" timed out on the network
  When the app retries it with the same Idempotency-Key
  Then exactly one pet "Rex" exists

Scenario: Infected photo [FR-056] [NFR-012] (CL-13)
  When I upload a file that the malware scanner flags
  Then the photo is rejected with "this file failed the security check", nothing is shown, and the file is deleted

Scenario: Disguised file [FR-056] (CL-13)
  When I upload a PDF renamed "photo.jpg"
  Then the photo is rejected with "not a supported image"

Scenario: Crop a HEIC photo the browser cannot preview [FR-056] (CL-13)
  Given my browser cannot display HEIC
  When I upload a HEIC photo
  Then the photo is centre-cropped to a square, and I can adjust the crop on the processed image

Scenario: Limit counts only active pets [FR-057] (CL-03)
  Given I have 19 active pets and 3 archived pets
  When I add a pet
  Then it is created
  When I add another
  Then I see the limit explained

Scenario: Echinococcus type and valences per species [FR-058] (CL-09)
  Then the species map offers "echinococcus treatment" only for dogs
  And the valence lists are the FR-062 lists for dogs, cats and ferrets
```

### US-021 - Record passport details (Priority: P1)

As Claire, I want to record her passport details, so that the app can tell me if the passport is still accepted. _(FR-050, FR-051)_

**Independent Test**: edit a pet's passport on dev and read the derived model and acceptance on the profile; `tests/acceptance/pets/us-021.acceptance.test.ts`.

```gherkin
Scenario: Legacy passport model derived [FR-050]
  When I enter passport "FR-250-1234567" issued on 2019-05-10
  Then the model is set to "legacy model (Reg. 577/2013)" and the profile shows "accepted until 01/01/2028 (transitional rule)"

Scenario: New passport model [FR-050]
  When I enter a passport issued on 2026-06-02
  Then the model is set to "Reg. 2026/705 model"

Scenario: French category for dogs in France [FR-051]
  Given my home country is France
  When Karim edits his Rottweiler
  Then he can choose "category 2" and sees a link to the Service-Public page
  Given the home country is Belgium
  Then the category field is not shown
```

Refinements _(003)_:

```gherkin
Scenario: Override the derived model [FR-050] (CL-07)
  Given a passport issued on 2019-05-10
  When I choose "older or unknown model"
  Then the model shows "older or unknown model" and the acceptance shows "cannot be determined, ask your vet"

Scenario: Transitional period over [FR-050] (CL-07)
  Given a legacy-model passport and today is 2028-01-02 in my time zone
  Then the profile shows that the transitional acceptance has ended

Scenario: Category refused for a cat or outside France [FR-051] [FR-058] (CL-08)
  When a request sets a French category on a cat, or on a dog of an owner whose home country is Belgium
  Then it is refused and nothing changes
```

### US-022 - Edit, archive or delete a pet (Priority: P1)

As an owner, I want to edit, archive or delete a pet, so that my list reflects reality. _(FR-053, FR-054, FR-055, FR-099)_

**Independent Test**: on dev, edit, archive, reactivate and delete a pet; check the purge removed its items and photos; `tests/acceptance/pets/us-022.acceptance.test.ts`.

```gherkin
Scenario: Edit [FR-053]
  When I change Rex's breed and save
  Then the profile shows the new breed and today's modification date

Scenario: Mark as deceased [FR-054, FR-099]
  Given Mina has 3 future reminders
  When I mark Mina as deceased
  Then her reminders are cancelled, she is hidden from dashboard and calendar, her records are read-only
  And I can still open her history from "Archived pets" and reactivate her

Scenario: Delete permanently [FR-055]
  When I delete Rex and type "Rex" to confirm
  Then Rex, his records, reminders and documents linked only to him are deleted
  And a document also linked to Max is kept for Max

Scenario: Wrong confirmation [FR-055]
  When I type "rex2"
  Then nothing is deleted

Scenario: Another user's pet [FR-053]
  Given Rex belongs to Claire
  When Marc requests Rex's profile by its address
  Then Marc gets "not found"
```

003 runs: "Edit", "Wrong confirmation", "Another user's pet" in full; "Mark as deceased" for status, hidden from the pet list, read-only (weights, profile), "Archived pets" and reactivation (reminders part in 004, dashboard part in 005, calendar part in 004); "Delete permanently" for the pet, its identification, passport, weights, photos and every item of its partition (reminders and records are in that partition, so they are covered once 004/005 write them; the documents part in 006).

Refinements _(003)_:

```gherkin
Scenario: Two devices edit the same pet [FR-053] [NFR-034] (CL-10)
  Given I opened Rex's profile on my phone and on my laptop
  When I save a change on the laptop, then save another change on the phone
  Then the phone shows that the profile changed and offers to reload it, and nothing is overwritten

Scenario: Archived pet is read-only [FR-054] (CL-11)
  Given Mina is deceased
  When a request adds a weight entry or edits her profile
  Then it is refused as read-only, and the "Reactivate" action is offered

Scenario: Reactivation respects the limit [FR-054] [FR-057] (CL-03)
  Given I have 20 active pets and Mina is archived
  When I reactivate Mina
  Then I see the limit explained and Mina stays archived

Scenario: Deleted pet disappears at once [FR-055] (CL-12)
  When I confirm the deletion of Rex
  Then Rex is gone from every list immediately, and his profile address answers "not found"
  And within 15 minutes no item and no photo of Rex remains
```

### US-023 - Log the pet's weight and see its evolution (Priority: P2)

As an owner, I want to log my pet's weight and see its evolution, so that I can show it to the vet. _(FR-059, FR-060, FR-061)_

**Independent Test**: add, edit and delete entries on dev, switch ranges, read the table with a screen reader; `tests/acceptance/pets/us-023.acceptance.test.ts`, `tests/e2e/pets-weight.spec.ts`.

```gherkin
Scenario: Add weight [FR-059]
  When I add 23.4 kg for Rex on 2026-11-20
  Then it appears in the weight log and chart

Scenario: Invalid values [FR-059]
  When I enter 0 kg, 200 kg or a date in the future
  Then the entry is rejected with a clear message

Scenario: Chart and table [FR-060, FR-061]
  Given 6 entries over a year
  When I choose "1 year"
  Then I see the chart and an equivalent table, with no health interpretation label
```

Refinements _(003)_:

```gherkin
Scenario: Decimal comma [FR-059] (CL-14)
  Given the interface is in French
  When I type "23,4"
  Then 23.4 kg is saved and shown as "23,4 kg"

Scenario: Too many decimals [FR-059] (CL-14)
  When I enter 23.45 kg
  Then the entry is rejected with "one decimal at most"

Scenario: Future date in my time zone [FR-059] (CL-14)
  Given my time zone is Pacific/Auckland and it is already 2026-11-21 there
  When I add an entry dated 2026-11-21
  Then it is accepted

Scenario: Edit and delete [FR-059] (CL-14)
  When I change an entry to 23.6 kg and later delete it
  Then the chart and the table reflect each change
```

### Edge Cases

- A pet in `deleting` state, a pet of another user and a missing pet all answer **404 `NOT_FOUND`** on every pet route (CL-01, NFR-010).
- Photo uploaded, then the pet is deleted or archived before processing ends: the processor discards the photo and deletes what it wrote (CL-13).
- Two photo uploads in a row for the same pet: the most recently **requested** one wins, whichever finishes first (CL-13).
- The scanner reports `error` (for example a decompression bomb, `Heuristics.Limits.Exceeded*`): the photo is rejected with "could not be checked, try again" (CL-13).
- The scan takes longer than the client wait (cold scanner): after 120 s the client stops polling and says "the photo is still being processed; it will appear on the profile" (no unbounded wait).
- The identification is removed: the duplicate lookup entry disappears with it (CL-06).
- Same number entered as microchip on one pet and tattoo on another: still a duplicate warning (the normalised number is compared, not the type).
- Owner changes the home country from France to Belgium: the French category is hidden but kept; it reappears if France is chosen again (CL-08).
- Species changed from dog to cat: the French category is cleared (CL-08, CL-09).
- Weight entries: two entries on the same date are allowed; the 1,001st entry of a pet is refused (CL-14, OQ-5).
- Date of birth 29 February: valid in leap years only; "not in the future" uses the owner's time zone (NFR-023).
- An account deletion (002) starts while a pet purge runs: both are idempotent; the account purge finds the pet through GSI1 (`PET#deleting#…`) and finishes it.
- Pet deletion started but the state machine could not be started: the pet stays hidden (`deleting`) and the daily reconciler (002 `account-jobs`) restarts the purge (CL-12).
- The account's active-pet limit is raised by the administrator while a Lambda container holds the old value: the create path re-reads the limit before refusing (CL-03, "never cache a deny").
- Offline: every write control is disabled with the 001 explanation, and the forms keep what was typed (FR-039, 001).

---

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| CL    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Cites                                       |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| CL-01 | **Ownership**: every pet-scoped route reads `PET#<petId>/META` (no cache, strongly consistent on writes) and answers 404 `NOT_FOUND` when the item is missing, `ownerId ≠ sub` or `status = deleting`. Child resources (weights, photo uploads) are addressed under the pet path, so the pet check covers them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-053, NFR-010                             |
| CL-02 | **No duplicate creates**: `POST /v1/pets` and `POST /v1/pets/{petId}/weights` require an `Idempotency-Key` header (8-64 chars `[A-Za-z0-9_-]`). The id is deterministic: first 26 Crockford base32 characters of `sha256("<sub>#<scope>#<key>")`, written with `attribute_not_exists(PK)`. A replay returns the existing resource with 200 and `Idempotent-Replay: true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-048, FR-059, NFR-034                     |
| CL-03 | **Active-pet limit**: counts pets with `status = active` only (`COUNTERS.activePets`). Create and reactivation run in one transaction with `activePets < :max`. `max` = `CONFIG#app/CURRENT.maxActivePets`, default 20, cached 60 s; on a refusal the handler **re-reads the config uncached** and retries once if the fresh limit is higher (never cache a deny). Refusal: 409 `LIMIT_REACHED` `{ limit: 'active_pets', max }`; the UI explains the limit and suggests archiving or deleting a pet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | FR-057, FR-054                              |
| CL-04 | **Profile fields**: name 1-60 characters (trimmed, no control characters), species `dog` \| `cat` \| `ferret`; sex `male` \| `female` \| `unknown`; neutered `true` \| `false` \| absent; birth date exact `YYYY-MM-DD` or approximate `YYYY-MM` (`birthDateApproximate: true`), not after today in the owner's time zone; breed ≤ 80; colour and markings ≤ 120; notes ≤ 2,000. Missing name and species are both flagged (Zod issues on both paths).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | FR-048                                      |
| CL-05 | **Identification**: one per pet, type `microchip` \| `tattoo`, number 1-32 characters, normalised (upper case, spaces, dots, dashes removed, `normaliseIdNumber`), date ≤ today, body location ≤ 80, tattoo `legible: boolean`. Microchip warning `identification_not_iso` when the normalised number is not `^[0-9]{15}$`. Tattoo EU status: `accepted` if date < 2011-07-03 and `legible = true`; `accepted_if_legible` if date < 2011-07-03 and not confirmed legible; `not_accepted` if date ≥ 2011-07-03; `date_needed` if no date. Cut-off from `rule-params.ts` (A-05, provisional until 009). Warnings never block a save.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | FR-049                                      |
| CL-06 | **Duplicate numbers**: compared on the normalised number across the owner's pets (any status except `deleting`, the edited pet excluded) through GSI1 `CHIP#<number>#`. `POST /v1/pets/identification-check` (number in the body, never in a URL) returns `{ normalised, isoCompliant, duplicates: [{ petId, name }] }`; the form calls it on blur and before submit; save responses repeat the warnings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-052                                      |
| CL-07 | **Passport**: at most one passport per pet in the MVP (OQ-4). Fields: number ≤ 40, issue date ≤ today, issuing vet ≤ 120, country ISO 3166-1 alpha-2, `modelOverride: 'older-unknown'` or absent. Derived model: issue date < 2026-04-22 → `legacy-577-2013`, ≥ → `reg-2026-705`, no date → `unknown`; override wins. Acceptance shown on the profile: `legacy-577-2013` → `accepted_transitional` with `until: 2028-01-01` while today < 2028-01-01, then `transition_ended`; `reg-2026-705` → `accepted`; `older-unknown` or `unknown` → `undetermined`. Pure function `passportStatus(passport, today)` in `packages/shared/src/pets/passport.ts`, parameters from `rule-params.ts`, labelled provisional until 009/010 (OQ-1, OQ-2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | FR-050                                      |
| CL-08 | **French category**: offered, accepted and returned only when `species = dog` **and** the owner's `PROFILE.homeCountry = FR` (read uncached). Otherwise a write that sets it is refused (400 `VALIDATION_FAILED`, issue `not_applicable` on `frenchCategory`) and reads omit it (the stored value is kept and shown again when both conditions hold). A species change away from dog removes it. The link is the constant `SERVICE_PUBLIC_DOG_CATEGORY_URL` (URL verified by technical-writer, T040).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-051, FR-058                              |
| CL-09 | **Species map**: `SPECIES_CAPABILITIES` in `packages/shared/src/pets/species.ts`: `frenchCategory` (dog only), `antiparasiticTypes` (`internal`, `external`, `combined` for all; `echinococcus` for dogs only, FR-067), `vaccineValences` (the FR-062 lists for dogs, cats, ferrets). 003 tests the map and uses `frenchCategory`; 005 uses the rest. Species stays editable in 003; 005 adds the refusal once records exist.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | FR-058                                      |
| CL-10 | **Edit and last modification**: profile, identification and passport each carry their own `version`; updates need `If-Match: "v<version>"` (missing → 400; stale → 409 `VERSION_CONFLICT` with the current item, unmarshalled from wire format). Every write to the profile, identification, passport or photo sets `Pet.updatedAt` (in the same transaction, without changing `Pet.version` for sub-resources), shown as "Last modified on <date>" in the owner's zone and language.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-053, NFR-034                             |
| CL-11 | **Status**: `active`, `deceased`, `rehomed` (`POST /v1/pets/{petId}/status`, `If-Match`). A non-active pet is listed under "Archived pets", excluded from the default list (and from dashboard and calendar in 004/005, which read `PET#active#`), and is **read-only**: profile, identification, passport, photo and weights answer 409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`; view, status change and deletion stay allowed. `onPetStatusChanged({ sub, petId, from, to })` is called after the change (004 registers the FR-099 cancellation). `statusChangedAt` is stored. Reactivation does not restore cancelled reminders (004 detail).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | FR-054, FR-099                              |
| CL-12 | **Deletion**: `POST /v1/pets/{petId}/deletion { confirmName }`; the name must match the stored name after trim and Unicode NFC, case-sensitive; mismatch → 400 `VALIDATION_FAILED` issue `confirm_name_mismatch`, nothing changes. Success → 202: one transaction sets `status = deleting` (GSI1 `PET#deleting#…`, GSI2 `PETPURGE`), decrements `activePets` if it was active; then `StartExecution` of `truffe-pet-health-<env>-pet-purge` (name = petId, one retry). Purge units in order: `notifications` (user-partition `NE#<petId>#`), `documents` (no-op until 006), `trips` (no-op until 010), `s3` (all versions under `photos/<sub>/<petId>/` and `uploads/<sub>/photos/<petId>/`), `partition` (every item of `PET#<petId>`; `META` last, deleted in the same transaction as `COUNTERS.petsTotal − 1`, so a retry never decrements twice, data-model F-04), `complete` (audit). A pet left in `PETPURGE` for more than 1 hour without a running execution is restarted by the daily reconciler. Audit `pets.pet.deletion.requested` and `pets.pet.deleted` (ids only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR-055, FR-099, NFR-014                     |
| CL-13 | **Photo pipeline**: `POST /v1/pets/{petId}/photo/uploads { contentType, sizeBytes, crop? }` checks the type (`image/jpeg`, `image/png`, `image/heic`, `image/heif`, `image/webp`) and `sizeBytes ≤ 10,485,760` (else 413 `PAYLOAD_TOO_LARGE` `{ maxBytes }`, shown "maximum 10 MB"), writes a `PetPhotoUpload` item (TTL 1 day) and returns a presigned POST (exact key `uploads/<sub>/photos/<petId>/<photoId>`, `content-length-range 1..10485760`, pinned `Content-Type`, 10-minute expiry, no `tagging` field). The ClamAV scanner tags the object and emits `ScanCompleted`. The `doc-processor` reacts (env, bucket and key prefix filtered): `infected` → object deleted, upload `rejected/infected`; `error` → object deleted, `rejected/scan_error`; `clean` → magic bytes must match an allowed image type (else `rejected/unsupported`), decode (HEIC through `heic-decode`), auto-orient, crop to a square (client rectangle `{ left, top, size }` as fractions of the oriented image, or centred), strip **all** metadata (EXIF, XMP, IPTC, GPS), re-encode WebP: `source` (uncropped, longest edge ≤ 2,048 px), `display` 640×640, `thumb` 192×192, each written with `scan-status=clean`; then the staging object is deleted and `Pet` META gets the photo attributes if the pet is still active and the upload is the most recent requested one (else the renditions are deleted). Crop adjustment: `PUT /v1/pets/{petId}/photo/crop` re-renders `display`/`thumb` from `source` (synchronous invoke of the processor). Removal: `DELETE /v1/pets/{petId}/photo`. Photos are read only through presigned GET URLs (valid 30 minutes from a signing time rounded down to the quarter hour, so a URL stays stable and cacheable within the quarter and always has at least 15 minutes left; `Cache-Control: private, max-age=900`; code-review-1 CR-10). | FR-056, NFR-012, NFR-021, NFR-009           |
| CL-14 | **Weight entries**: date `YYYY-MM-DD` ≤ today in the owner's time zone; `kg` 0.1-150 with at most one decimal (rejects 0, 200, 23.45); the client accepts `,` or `.` as decimal separator per locale; note ≤ 500; several entries per date allowed; at most `maxWeightEntriesPerPet` (default 1,000, `CONFIG#app`) entries per pet (409 `LIMIT_REACHED` `{ limit: 'weight_entries', max }`, OQ-5); edit and delete need `If-Match`. Read-only when the pet is not active (CL-11).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR-059                                      |
| CL-15 | **Chart and table**: ranges `3m` (today minus 3 calendar months), `1y` (minus 12 months), `all`; the client sends `from`/`to` dates. The chart is an SVG line with dated points on a time-proportional axis, `role="img"` with a text summary (count, first and last date, minimum and maximum); the table under it lists the same entries (date, kg, note, newest first) with a caption; one entry shows a single point; no entry shows an empty state with the "Add weight" action.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-060, NFR-022                             |
| CL-16 | **No interpretation**: no status label, colour coding, target band, ideal weight, trend arrow or percentage change. A catalogue test asserts that the `pets.weight.*` keys contain none of the words healthy/overweight/underweight/ideal/target/obese and their French equivalents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | FR-061                                      |
| CL-17 | **Rate limits**: photo uploads 20 per hour per account and 60 per hour per source IP; pet creation 30 per hour per account; weight writes 120 per hour per account; route throttle on the photo upload route (rate 2, burst 5). 429 `RATE_LIMITED` with `retry-after`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | NFR-011                                     |
| CL-18 | **No new browser storage**: drafts reuse `useFormDraft` (`truffe.draft.*`, already in the inventory and the privacy policy, never the photo file); no Cache API, IndexedDB or localStorage key; the service worker does not cache API or S3 responses. The privacy policy and the storage inventory are unchanged (no re-acceptance).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-030 (002), NFR-021                       |
| CL-19 | **Web performance**: the pet pages are lazy route chunks; every image has `width`/`height` (square) and a same-size placeholder; lists and the chart reserve their space while loading; no web font or layout change on load. Lighthouse CI adds `/app/pets` and `/app/pets/new` with the existing LCP ≤ 2.5 s, CLS ≤ 0.1, TBT ≤ 200 ms budgets; Playwright measures CLS ≤ 0.1 on the mocked pet list, profile and weight pages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | NFR-002                                     |
| CL-20 | **Logs and audit**: logs carry ids and counts only, never pet names, notes, breeds, identification or passport numbers, photo metadata or crop data. Audit entries (ids only): `pets.pet.deletion.requested`, `pets.pet.deleted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | NFR-014, NFR-029                            |
| CL-21 | **Registry**: new entity `PetPhotoUpload` (pet partition, not exported, purged with the pet partition); `Pet` declares its export file source (`photoKey` = the sanitised `source` rendition, archive path `files/Pet/<petId>/photo.webp`); the export skips pets in `deleting`; the account purge needs no change (its `pets` unit empties `PET#` partitions found through GSI1, its `s3` unit already deletes `photos/<sub>/` and `uploads/<sub>/`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | FR-055, FR-020 (002), FR-024 (002), NFR-020 |
| CL-22 | **Offline and camera** (001 rules on the new screens): writes disabled offline with the 001 explanation, forms keep their content; the photo control offers "Take a photo" and "Choose a file" on mobile (`FilePicker`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | FR-039, FR-040                              |

### Functional requirements of this slice

FR-048 to FR-061 as copied above, with CL-01 to CL-22. No other FR is implemented. FR-099 is prepared (hook) and implemented by 004.

### Key Entities _(details in data-model.md)_

- **Pet** (`PET#<petId>/META`): owner, status, profile fields, French category, photo attributes, weight count, version.
- **PetIdentification** (`PET#<petId>/IDENT`, GSI1 `CHIP#<number>#<petId>`): type, number, date, location, legible.
- **Passport** (`PET#<petId>/PASSPORT#<passportId>`): number, issue date, issuing vet, country, model override.
- **WeightEntry** (`PET#<petId>/WEIGHT#<weightId>`, LSI1 by date): date, kg, note.
- **PetPhotoUpload** (new, `PET#<petId>/PHOTOUP#<photoId>`, TTL 1 day): pending photo upload and its processing state.
- **UserCounters** (`USER#<sub>/COUNTERS`): `activePets`, `petsTotal`.
- **AppConfig** (`CONFIG#app/CURRENT`): `maxActivePets`, `maxWeightEntriesPerPet` (read only in 003).

---

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-003-001**: every scenario of US-020 to US-023 run by 003 (see "003 runs") passes as an automated acceptance test on dev, in French and English where text is asserted (NFR-032).
- **SC-003-002**: the cross-account suite covers all 19 pet routes; user B gets 404 on every one (NFR-010).
- **SC-003-003**: a HEIC and a JPEG photo with GPS EXIF uploaded on dev end up as WebP renditions with no EXIF/XMP/GPS block, verified by reading the stored objects in the acceptance test (FR-056, NFR-021); an EICAR file uploaded as a photo is rejected and deleted (NFR-012).
- **SC-003-004**: a photo is visible on the profile ≤ 60 s after upload with a warm scanner on dev (cold scanner ≤ 120 s).
- **SC-003-005**: a deleted pet with 200 weight entries and a photo leaves no item in `PET#<petId>` and no object under its prefixes ≤ 15 minutes after confirmation on dev.
- **SC-003-006**: pet routes meet p95 ≤ 400 ms (reads) / ≤ 800 ms (writes) warm on dev per-request assertions (NFR-001).
- **SC-003-007**: Lighthouse CI budgets pass on the new URLs and Playwright CLS ≤ 0.1 on the pet pages (NFR-002); axe reports no violation on any 003 screen in both languages at 320 px and desktop (NFR-022).
- **SC-003-008**: the extra running cost stays within plan.md "Cost impact" (≈ USD 0.01-0.15 per env per month) (NFR-031).
