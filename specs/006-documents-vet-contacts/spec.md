# Feature Specification: Documents vault and vet contacts

**Feature Branch**: `006-documents-vet-contacts`
**Created**: 2026-12-26
**Status**: Ready for implementation. There is no blocking product question and no owner cost gate (plan.md "Cost impact": no new KMS key, no GuardDuty, no NAT, nothing provisioned). The non-blocking questions OQ-2 to OQ-16 in plan.md each have a default. No IAM JSON change is expected (plan.md "IAM impact"; T006 confirms), so the owner has nothing to apply with `apply-iam.sh`. SES stays off (OQ-1): 006 sends no email.
**Input**: Feature map row 6 (`docs/architecture/feature-map.md` v1.1, allocation rules 2, 3, 4 and 6); product definition v1.1 (F-025, F-035, the business data entities Document and Vet contact, NFR-012, NFR-021, NFR-035); architecture v1.1 §5, §8.3, §9, §14, §15, §16, §17; global data model v1.8 (§4.1, §4.2, §5.1, §5.2, §6 AP-25, AP-26, AP-32, §9, §11, §12); ADR-0003, ADR-0009, ADR-0012, ADR-0013, ADR-0016. Also slices 000 to 005 as delivered: `services/av-scanner/*`, `services/api/src/doc-processor/*` (003 photo pipeline: the scan-result reaction pattern), `services/api/src/{pets,records,platform,notifications,account}/*`, `infra/lib/constructs/{malware-scan,buckets,pets,app-function,api-routes,account}.ts`, `infra/lib/stacks/{api,data,workflows,foundation}-stack.ts`, `iam/cdk/app-permissions-boundary-*.json`. Finally, the orchestrator brief of 2026-12-26 and the 005 lessons (`docs/quality/005-health-records-dashboard/orchestrator-notes.md` R-01 to R-26).

## Scope and traceability notes

- Slice 006 owns **11 FRs** and **3 USs** (feature map, per-slice table): FR-114 to FR-121, FR-174 to FR-176, and US-042, US-043, US-058. They are copied below **verbatim with their original IDs**. No FR or US is renumbered, and no new product ID is created. Refinements are clarifications `CL-xx` that cite the FR they detail.
- **F-035 moved forward from M5** (allocation rule 2): its FRs are built here so that 007 can match vet names. **FR-176 is split by behaviour, not by ID**: 006 delivers "Records and appointments MUST allow selecting a vet contact" in full, plus the contacts data, the pure matching helper and the create-after-confirmation contract for the AI import part (CL-18). **007 runs the US-058 scenario "Match from import"** on real imports; 006 runs it as a unit test of the helper with the scenario's names.
- **Scan foundation from 000** (allocation rule 6): the ClamAV scanner, the `scan-status` tags, the `ScanCompleted` event and the scan-gate bucket policy exist. 006 delivers only the **documents reaction** (a new rule on `uploads/*/docs/*`, the vault branch of `doc-processor`) and widens the gate's `doc-processor` exemption to `vault/*` (CL-05, plan D3).
- **Scenarios of earlier slices that 006 completes** (rule 3, binding):
  - **FR-062, FR-067, FR-070, FR-075 "linked documents"** (005): the record view's `documents` array, empty since 005, is filled here (CL-10). US-043 "Link" is the acceptance scenario.
  - **FR-075, FR-076 "vet contact"** (005 OQ-4): the record forms get the contact picker; `vetContactId` is accepted on vaccination, antiparasitic, medication (prescriber) and visit records (CL-17).
  - **FR-055 (003) "documents linked only to that pet are deleted with it"**: the `pet-purge` unit `documents`, a no-op since 003, is registered here (CL-12). It is verified by unit and depth tests, not by a dev pet deletion (005 rule: acceptance deletes no pet).
  - **FR-024 (002) account purge and FR-020 (002) export**: the purge already removes `vault/<sub>/` and the `DOC#`/`CONTACT#` items; the export gains the vault originals through the registry `files` descriptor (CL-22).
- **Scenarios that later slices complete** (rule 3):
  - FR-176 "Match from import" → **007** (above).
  - FR-121 "(and, from v1.1, to viewers the owner explicitly allowed)" → **014** (read-only sharing). 006 authorises the owner only; every document route answers 404 to anyone else.
  - FR-081 "link to the source document" of AI records → **007** writes `sourceDocumentId`; 006 provides the document viewer route the link opens.
- **Manual step deferred to the owner's end-of-project list** (memory "manual tests deferred"): US-058 "Tap to call" on a real phone ("the phone app opens"). Automated tests assert the `tel:` link, its number and its 44 px target; the device step is listed in the QA report, not blocking.
- **No ENVIRONMENT-BLOCKED scenario**: 006 sends no email (OQ-1 unaffected).
- **Carry-overs from 000 to 005** (binding): ownership answers 404 (NFR-010). `loadOwnedPet` is never cached and is strongly consistent. Read-only pets answer 409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`. Deterministic ids come from `Idempotency-Key` through `idFromKey`. Ids are `Id26`, never a strict ULID check. Condition-failure items are read only through `platform/ddb-errors.ts`. Never cache a deny (limits re-read uncached before a refusal). No `Scan`. No new browser storage. Lazy routes. The error model is `{ code, message, details? }`, with `params.code` wire codes on every refine. Other carry-overs: the signed cursor, the export and purge registry, the pet purge units, `writeNotification`, `AppFunction`, `EnvScopedRule`, `useUserFormat()`, `useFormDraft`, `useOfflineAwareSubmit`, `ConflictDialog`, `Disc1Footer`, `PetAvatar`, the EICAR helper `eicarBytes()` of `tests/acceptance/pets/helpers.ts` (the full test string never appears in the repository).
- **Lessons from 004 and 005** (binding, plan D17 to D24): explicit registration in `sideEffects:false` bundles (no bare side-effect imports, `check-bundles` markers); Lambda handlers take one argument (or `(event, context)`); injected clocks; every change to the shared shell, session or fixtures runs the **full** Playwright suite locally before the PR; lazy widgets reserve their space (CLS ≤ 0.1); grid layouts use `minmax(0, 1fr)` at 320 px; new fields on shared response schemas are **optional** or the e2e fixtures are updated in the same task; acceptance suites reuse users and pets and delete no pet; `expectAllCommandsSafe` on every new repository test; every foreign-id route goes into the cross-account registry; every grant a code path needs is asserted by a CDK test (005 R-1, R-9, R-24: mocked unit tests never catch an `AccessDenied`).
- **NFRs verified here** (architecture §16): NFR-012 (documents part, with 000 and 007), NFR-035 (primary, with 007), NFR-021 (metadata stripping of vault images, with 001, 007, 011), NFR-009 (file-handling controls, with 000, 001, 011), NFR-011 (uploads, with 001, 002, 007, 008). Extended here: NFR-001, NFR-007, NFR-010, NFR-013, NFR-014, NFR-017, NFR-019, NFR-020, NFR-022, NFR-023, NFR-024, NFR-032, NFR-034.

### Functional requirements in scope (copied from `docs/product/02-product-definition.md`)

**F-025 Document vault**

- **FR-114** The system MUST allow the owner to upload documents in JPEG, PNG, HEIC, WebP or PDF format, up to 10 MB each and 20 pages per PDF, up to 10 files per upload action, attached to one or more pets or to the account.
- **FR-115** The system MUST store for each document: title, type (EU pet passport, vaccination record, prescription, invoice, lab result, insurance certificate, permit or official proof, other), document date, pets, linked records and notes.
- **FR-116** The system MUST allow viewing documents in the app (images with zoom, PDF page viewer) and downloading the original.
- **FR-117** The system MUST allow linking and unlinking documents and records; a record MUST show its linked documents and a document its linked records.
- **FR-118** The system MUST allow deleting a document after confirmation; linked records MUST keep their data and lose only the link.
- **FR-119** The system MUST verify that each file's real content matches an accepted format, reject unsupported, empty, corrupted or password-protected files with a specific message, and remove location metadata from stored images.
- **FR-120** The system MUST enforce a storage quota per account (default 500 MB, administrator-configurable), show the usage, and refuse uploads beyond it.
- **FR-121** Documents MUST be accessible only to their owner (and, from v1.1, to viewers the owner explicitly allowed); download addresses MUST be short-lived.

**F-035 Vet contacts**

- **FR-174** The system MUST allow the owner to manage vet contacts (clinic name, vet name, phone, email, address, website, notes), mark a primary vet per pet and flag emergency clinics.
- **FR-175** On mobile, the system MUST offer tap-to-call, tap-to-email and "open in maps" for a contact.
- **FR-176** Records and appointments MUST allow selecting a vet contact; vet or clinic names confirmed during an AI import MUST be matched to existing contacts or proposed as new contacts, created only after confirmation.

Cited but owned elsewhere: **FR-055** (003, pet deletion), **FR-056** (003, photo metadata), **FR-020**, **FR-024** (002, export and account purge), **FR-062**, **FR-067**, **FR-070**, **FR-075**, **FR-076**, **FR-082** (005, records), **FR-129** (007, owner data never extracted), **FR-134** (007, abandoned upload clean-up), **FR-039** (001, offline behaviour of the new screens).

### NFRs in scope (copied)

- **NFR-001** Server response time for interactive operations MUST be ≤ 400 ms p95 for reads and ≤ 800 ms p95 for writes at the month-12 load (NFR-008), measured at the service edge, excluding cold first requests after inactivity which MUST stay ≤ 2 s p99.
- **NFR-007** Recovery point objective ≤ 24 h (target ≤ 5 min for records) and recovery time objective ≤ 8 h; documents MUST be stored with high durability; a restore test MUST be performed before public launch and every 6 months.
- **NFR-009** The application MUST meet OWASP ASVS 4.0 Level 2 for authentication, session management, access control, input validation and file handling; all traffic MUST use TLS 1.2 or later with HSTS; all data and documents MUST be encrypted at rest; a strict content security policy MUST be applied.
- **NFR-010** Every operation MUST be authorised server-side against resource ownership or grants; automated tests MUST demonstrate that no user can read or modify another user's resources (zero cross-account access), and such attempts MUST return "not found".
- **NFR-011** Rate limits MUST protect sign-up, sign-in, password reset, verification resend, uploads, imports, exports and feedback per account and per network origin; automated sign-up abuse MUST be mitigated without third-party tracking.
- **NFR-012** Uploaded files MUST be checked for malware before they are displayed, downloaded or sent to AI processing; infected files MUST be rejected and the user informed.
- **NFR-013** No secret or third-party service credential (including AI processor credentials) MUST ever reach the client; staff MUST use MFA; every component MUST have least-privilege access; production data MUST NOT be used in non-production environments.
- **NFR-014** Security events (sign-in success/failure, MFA, password and email changes, exports, deletions, staff actions, configuration changes) MUST be logged and kept 1 year; logs MUST NOT contain health-record content, document content, passwords or tokens.
- **NFR-017** All personal data, documents, backups, logs and AI processing MUST stay in the EU/EEA (France preferred); no transfer outside the EEA; AI processing MUST use only the single EU-hosted AI processor, in an EU region; every processor MUST be bound by a data processing agreement and MUST NOT use the data for training or product improvement.
- **NFR-019** Data subject rights MUST be honoured: access and portability through export (FR-020, legal limit 1 month, target 24 h), erasure (FR-023, ≤ 30 days), rectification by in-app editing, and a privacy contact address in the Privacy Policy answered within 1 month.
- **NFR-020** Retention MUST follow the "Business data entities" table; application logs MUST be kept 30 days; deleted data MUST disappear from backups within 35 days.
- **NFR-021** Privacy by default: no third-party trackers, analytics, advertising or social plugins; product metrics MUST be computed server-side from aggregated data; owner personal data MUST NOT be extracted from documents (FR-129); location metadata MUST be stripped from images (FR-056, FR-119).
- **NFR-022** The application, emails and PDFs MUST conform to WCAG 2.1 level AA: full keyboard operation (including calendar rescheduling and import review), screen-reader labels, contrast ≥ 4.5:1, touch targets ≥ 44×44 px, no information by colour alone, respect for reduced-motion preferences, visible focus; an accessibility audit MUST pass before launch.
- **NFR-023** i18n: all user-facing strings MUST be externalised, French and English complete at every release (automated check), and a third language MUST be addable without changing application logic; all date-time computations MUST be time-zone and daylight-saving safe and leap-year correct.
- **NFR-024** Supported clients: the last 2 major versions of Chrome, Edge, Firefox, Safari (macOS and iOS/iPadOS 16.4+) and Samsung Internet; Android 10+; screen widths from 320 px.
- **NFR-032** Every FR MUST be traced to at least one automated acceptance test where technically feasible (manual test otherwise), and a traceability matrix F → FR → US → test MUST be kept up to date at each release.
- **NFR-034** Concurrency: simultaneous actions from several devices MUST never create duplicates or lose updates (FR-093, FR-213, FR-214).
- **NFR-035** Frugality of storage: documents MUST be stored at the minimum cost tier compatible with NFR-001/NFR-002 viewing times, and abandoned uploads MUST be cleaned up automatically (FR-134).

---

## User Scenarios & Testing _(mandatory)_

Scenarios are copied from the product definition with their IDs. Scenarios marked _(006 refinement)_ add testable detail from the clarifications below and do not change the meaning. Dates are relative to the real today on dev and come from an injected clock in unit and e2e tests (CL-25).

### US-042 - All my dog's papers in one place (Priority: P1)

As Karim, I want to store all his dog's papers in one place, so that he can find a proof in seconds. _(FR-114, FR-115, FR-119, FR-120)_

**Why this priority**: the vault is the document source of the AI import (007) and the proof store of travel (010).

**Independent Test**: on dev, the reused acceptance user and dog "Rex" upload small fixture files through `POST /v1/documents/uploads` and the presigned POST, wait for the scan and the processing (poll ≤ 3 min), then read them back. Suites: `tests/acceptance/documents/us-042.acceptance.test.ts`, `tests/e2e/documents.spec.ts`.

```gherkin
Scenario: Upload [FR-114, FR-115]
  When I upload 3 photos of the insurance certificate and the permit, type "permit or official proof", for Brutus
  Then they appear in Brutus's documents with their type and date

Scenario: Rejected file [FR-119]
  When I upload a .docx file renamed .pdf, or a password-protected PDF
  Then it is rejected with a message explaining why

Scenario: Too large / too many [FR-114]
  When I upload an 11 MB file or 11 files at once
  Then the upload is refused with the applicable limit

Scenario: Quota [FR-120]
  Given I use 498 MB of 500 MB
  When I upload a 5 MB file
  Then it is refused and my usage is shown
```

"Quota" on dev: the suite sets the acceptance user's `COUNTERS.storageBytesUsed` to `quota − 2 MB` for the duration of the scenario and restores the saved value afterwards (plan D20); the refusal happens at the upload request, so no file is stored.

Refinements _(006)_:

```gherkin
Scenario: Each file is one document [FR-114] [FR-115] (CL-03, OQ-3)
  When I upload 3 files in one action with shared type, date and pet
  Then 3 documents are created, each titled after its file name until I rename it

Scenario: Account-level document [FR-114] (CL-03)
  When I upload my pet insurance contract without choosing a pet
  Then it appears in "All documents" and in no pet's documents

Scenario: Infected file [FR-119] [NFR-012] (CL-05)
  When I upload the EICAR test file
  Then it is rejected with "This file contains a virus and was deleted"
  And I get an in-app notification, and the file can never be viewed or downloaded

Scenario: Scan or processing still running [FR-114] (CL-04)
  When the virus check takes longer than usual
  Then the document shows "Checking the file" and becomes viewable only once it is clean

Scenario: Location removed from photos [FR-119] [NFR-021] (CL-06)
  When I upload a JPEG photo that carries GPS coordinates
  Then the stored image and every rendition carry no location or other EXIF metadata

Scenario: HEIC photo [FR-114] (CL-06, OQ-2)
  When I upload an iPhone HEIC photo
  Then it is accepted, shown in the viewer and downloaded as a JPEG

Scenario: More than 20 pages [FR-114] [FR-119] (CL-06)
  When I upload a 21-page PDF
  Then it is rejected with "This PDF has more than 20 pages"

Scenario: Empty or corrupted file [FR-119] (CL-02, CL-06)
  When I upload an empty file, or a truncated JPEG
  Then it is refused ("empty file") at the request, or rejected after the check ("damaged file")

Scenario: Usage shown [FR-120] (CL-08)
  When I open my documents
  Then I see "<used> of 500 MB used" as text and as a bar

Scenario: Two uploads racing the quota [FR-120] [NFR-034] (CL-08)
  Given 8 MB remain
  When two devices each upload a 5 MB file at the same time
  Then one document becomes available and the other is rejected "storage full", and the usage never exceeds the quota

Scenario: Upload to an archived pet refused [FR-114] (CL-12)
  Given my cat is marked "deceased"
  When I choose her as the pet of a new upload
  Then the request is refused with reason "pet_not_active", and her existing documents stay viewable
```

### US-043 - View, link and delete documents (Priority: P1)

As an owner, I want to view, link and delete documents, so that every record has its proof. _(FR-116, FR-117, FR-118, FR-121)_

**Independent Test**: on dev, with documents of US-042 and a vaccination record of 005 on "Rex". Suites: `tests/acceptance/documents/us-043.acceptance.test.ts`, `tests/e2e/document-viewer.spec.ts`, `tests/e2e/record-documents.spec.ts`; cross-account `tests/acceptance/cross-account/registry.ts`.

```gherkin
Scenario: View and download [FR-116]
  When I open a 3-page PDF
  Then I can page through and zoom, and download the original

Scenario: Link [FR-117]
  When I link the vaccination-booklet photo to the 2026-03-01 vaccination
  Then each shows the other

Scenario: Delete [FR-118]
  When I delete the photo and confirm
  Then the vaccination record keeps its data and shows no linked document

Scenario: Access control [FR-121]
  When another user opens the download address of my document
  Then access is refused
  Given a download address older than its validity period
  Then it no longer works
```

"Access control" on dev: the "download address" the app exposes is `GET /v1/documents/{docId}/download`, which answers 404 to user B (cross-account suite). The presigned URL it returns is valid **5 minutes** (`X-Amz-Expires=300`, asserted); a tampered expiry answers 403 from S3 (asserted); the real expiry is asserted by a unit test with an injected signing clock and by an opt-in slow acceptance step (`RUN_SLOW=1`, waits 5 min 10 s; plan D20).

Refinements _(006)_:

```gherkin
Scenario: Zoom with the keyboard [FR-116] [NFR-022] (CL-07)
  Given the viewer is open
  When I press "+" or choose "Zoom in"
  Then the page grows by one step (100, 150, 200, 300 %) and stays scrollable, and "Reset" returns to 100 %

Scenario: Image viewer [FR-116] (CL-07)
  When I open a photo document
  Then it is shown at screen size with the same zoom controls, and "Download original" gives the stored file

Scenario: Link from the record [FR-117] (CL-10)
  Given a vaccination record
  When I choose "Link a document" and pick a document of my vault
  Then the record lists it, and the document lists the record with its date and title

Scenario: Upload and link from the record [FR-117] (CL-10)
  When I choose "Upload and link" on the record and upload a photo
  Then once the photo is available it is linked to the record and attached to the record's pet

Scenario: Unlink [FR-117] (CL-10)
  When I unlink the document from the record
  Then neither shows the other, and the document stays in my vault

Scenario: Delete confirmation [FR-118] (CL-11)
  When I choose "Delete" and then "Cancel" in the confirmation
  Then nothing is deleted
  When I confirm
  Then the document disappears from every list, the records it was linked to keep all their fields, and my usage decreases

Scenario: Delete interrupted [FR-118] (CL-11)
  Given the deletion was interrupted by a network error
  Then the document shows "Deletion in progress" with "Try again", and trying again finishes it

Scenario: Deleting a record keeps the document [FR-117] [FR-082] (CL-10)
  When I delete a vaccination record that has a linked document
  Then the document stays in my vault and no longer lists that record

Scenario: Edit details [FR-115] [FR-213] (CL-03, CL-26)
  When I change the title and type of a document on two devices
  Then the second save shows the conflict dialog with "Reload" and "Overwrite"

Scenario: Viewer address expired [FR-121] (CL-09)
  Given the viewer has been open for more than 5 minutes
  When I turn to the next page
  Then the page loads (the app fetched fresh short-lived addresses) and no long-lived address is ever stored

Scenario: Unscanned file never served [FR-121] [NFR-012] (CL-09)
  When anyone requests a document that is not yet "available"
  Then no address is issued (409 "not available yet"), and S3 itself refuses unscanned objects (scan gate)
```

### US-058 - Vets' details linked to records (Priority: P2)

As Claire, I want my vets' details stored and linked to records, so that anyone can call the right clinic. _(FR-174, FR-175, FR-176)_

**Independent Test**: on dev, the reused acceptance user creates contacts, sets the primary vet of "Rex", selects a contact on a 005 visit record. Suites: `tests/acceptance/contacts/us-058.acceptance.test.ts`, `tests/e2e/contacts.spec.ts`; unit `packages/shared/src/contacts/{phone,match,maps}.test.ts`.

```gherkin
Scenario: Add a vet [FR-174]
  When I add "Clinique du Parc", phone "+33 4 78 00 00 00", primary vet for Rex
  Then it appears on Rex's profile as primary vet

Scenario: Invalid phone or email [FR-174]
  When I enter the email "clinique@"
  Then it is rejected

Scenario: Tap to call [FR-175]
  Given I am on a phone
  When I tap the phone number
  Then the phone app opens with the number

Scenario: Match from import [FR-176]
  Given an import reads the stamp "Clinique du Parc"
  Then it is matched to my existing contact
  Given it reads an unknown clinic
  Then a new contact is proposed and created only if I confirm
```

"Tap to call": automated tests assert `href="tel:+33478000000"` on a 44 px target at 320 px (e2e, mobile viewport); "the phone app opens" is the owner's manual device step (end-of-project list). "Match from import" runs in **007**; 006 runs `matchVetContact` unit tests with "Clinique du Parc" (match), "CLINIQUE DU PARC - Dr Martin" (match), and "Clinique des Lilas" (no match → proposal) (CL-18).

Refinements _(006)_:

```gherkin
Scenario: Invalid phone [FR-174] (CL-14)
  When I enter the phone "12"
  Then it is rejected with "This phone number is not valid"

Scenario: Number without country code [FR-174] (CL-14, OQ-9)
  Given my home country is France
  When I enter "04 78 00 00 00"
  Then it is accepted and dialled as "+33 4 78 00 00 00"

Scenario: Unsafe website [FR-174] (CL-14)
  When I enter the website "javascript:alert(1)"
  Then it is rejected; only http and https addresses are accepted

Scenario: Tap to email and open in maps [FR-175] (CL-16)
  When I tap the email or "Open in maps"
  Then my mail app opens with the address, or my maps app (or the map web page on a computer) opens with the clinic address

Scenario: Emergency clinic [FR-174] (CL-15)
  When I flag "Urgences Vétérinaires 24/7" as an emergency clinic
  Then it is listed first with an "Emergency" badge (icon and text)

Scenario: One primary vet per pet [FR-174] (CL-15)
  Given "Clinique du Parc" is Rex's primary vet
  When I mark "Cabinet des Lilas" as Rex's primary vet
  Then Rex's profile shows "Cabinet des Lilas" and "Clinique du Parc" is no longer his primary vet

Scenario: Select a contact on a visit [FR-176] (CL-17)
  When I record a visit and choose "Clinique du Parc" in the vet field
  Then the visit shows the clinic with its phone action, and the vet and clinic names are filled in

Scenario: Select a contact on an appointment [FR-176] [FR-076] (CL-17)
  When I plan an appointment with "Clinique du Parc"
  Then the appointment and its calendar item show the clinic

Scenario: Delete a contact [FR-174] (CL-19)
  Given "Clinique du Parc" is Rex's primary vet and is selected on a visit
  When I delete it and confirm
  Then Rex has no primary vet, and the visit keeps "Clinique du Parc" as text without the contact actions
```

### Re-run scenarios of earlier slices

```gherkin
Scenario: (US-022, 003) Delete a pet removes its own documents [FR-055]
  Given Rex has a document linked only to him and a document shared with Mina
  When Rex's deletion is purged
  Then the first document and its files are deleted, the second stays with Mina only, and my usage decreases by the first one's size
  (unit and depth test of the pet-purge "documents" unit; no dev pet deletion)

Scenario: (US-024/US-028, 005) A record shows its linked documents [FR-062] [FR-075]
  Given a vaccination with a linked document
  Then the record view lists the document with its title, type and date, and opens it in the viewer

Scenario: (US-011, 002) Account deletion removes the vault [FR-024]
  Given documents and contacts
  When the account purge runs
  Then the DOC#, CONTACT# items and every object under vault/<sub>/ and uploads/<sub>/ are gone
  (unit test of the purge worker with 006 fixtures)

Scenario: (US-010, 002) Export contains the vault [FR-020]
  When I export my data
  Then the archive holds each available document's original under files/Document/<docId>/ and the contacts
  (unit test of the export worker with 006 fixtures)
```

### Edge Cases

- A document, a contact or a link of another user, a `docId` that is not the caller's, a record of another pet, a pet in `deleting`, or a missing item: **404 `NOT_FOUND`** on every route (CL-01, NFR-010).
- A presigned POST used after its 10-minute expiry, with another size than declared, another `Content-Type`, or with extra form fields (tags, ACL): refused by S3; the document stays `pending_upload` and expires after 1 day (CL-04).
- The S3 object arrives after the `pending_upload` item expired: `doc-processor` deletes the staging object and writes nothing (outcome `gone`) (CL-04).
- The same `ScanCompleted` event delivered twice, or two processor attempts at once: one result; a `processing` item younger than 5 minutes makes the second attempt fail and retry later (003 pattern) (CL-04). (updated after review, 2026-12-26), code-review MAJOR-1: the takeover window is about 150 s instead of 5 minutes, and every processor write is fenced by `processingStartedAt` (plan D25).
- The processor fails three times (async retries): the document is shown `rejected: processing_failed` once it has been `processing` for more than 15 minutes (derived at read time, nothing stored), and it expires after 1 day (CL-04).
- Scan `error` (not infected): rejected `scan_error` with "The virus check failed, please try again"; never served (CL-05).
- A PDF with an owner password only (opens without a password): accepted (OQ-15). A PDF that needs a password to open: rejected `password_protected` (CL-06).
- A file whose content is an accepted format other than the declared one (a PNG named `.jpg`): accepted as its real format (CL-06).
- A pet chosen at upload is deleted before the document becomes available: that pet is dropped; if it was the only pet, the document is rejected `pet_unavailable` and its files deleted (CL-12).
- The quota is lowered by an operator below a user's usage: existing documents stay; new uploads are refused until the usage is below the quota (CL-08).
- Linking a document already linked to that record: no-op 200 (idempotent PUT). Unlinking a link that does not exist (on the caller's own record): 204 (CL-10).
- A record already has 20 linked documents, or a document 20 linked records: 409 `LIMIT_REACHED` `{ limit: 'links_per_record' | 'links_per_document' }` (CL-10).
- Removing a pet from a document's pets unlinks that pet's records from it in the same request (the UI warns with the count) (CL-12).
- A contact selected on a record is deleted: the record keeps its vet and clinic text; its view has no `vetContact` (CL-19).
- `vetContactId` of another user or of a deleted contact on a record create or patch: 400 issue `contact_not_found` (no existence leak beyond the caller's own data) (CL-17).
- Offline: every write control (upload, link, delete, contact edit) is disabled with the 001 explanation; lists show the last loaded data from the TanStack Query memory cache only (FR-039, CL-21).
- Very long title, notes or address, control characters, emoji, right-to-left text: limits of CL-03 and CL-14; text rendered as text (no HTML), file names in `Content-Disposition` encoded per RFC 5987 (CL-07).

---

## Requirements _(mandatory)_

### Clarifications and refinements (no new product IDs; each cites the FR it details)

| CL | Detail | Cites |
|---|---|---|
| CL-01 | **Ownership and ids.** Documents and contacts live in the caller's user partition (`USER#<sub>/DOC#<docId>`, `USER#<sub>/CONTACT#<contactId>`): an item exists for the caller only if it is in their partition, so another user's id is simply "not found" (404). Pet-scoped routes (`/v1/pets/{petId}/records/{recordId}/documents/{docId}`, `/v1/pets/{petId}/primary-vet`, `GET /v1/documents?petId=`) call `loadOwnedPet(sub, petId, { consistent: true })` (404 for missing, another owner, `deleting`); writes require an active pet (409 `RESOURCE_READ_ONLY` `{ reason: 'pet_not_active' }`), reads of an archived pet's documents stay allowed. Every `petIds` entry and every `recordId` sent by the client is checked against the caller's data in the same transaction (ConditionCheck). Ids: `docId = idFromKey(sub, 'document', <Idempotency-Key>#<index>)`, `contactId = idFromKey(sub, 'contact', <Idempotency-Key>)` (`Id26`); a replay answers 200 + `Idempotent-Replay: true` with the stored items. | FR-121, NFR-010, NFR-034 |
| CL-02 | **Accepted files and limits** (`packages/shared/src/documents/limits.ts`). Declared types: `image/jpeg`, `image/png`, `image/webp`, `image/heic`, `image/heif`, `application/pdf` (the client infers HEIC/HEIF from the extension when the browser gives no type). Per file: 1 to 10,485,760 bytes (`empty_file`, `file_too_large` with `params.max`); per upload action: 1 to 10 files (`too_many_files` with `params.max`); PDF: ≤ 20 pages (checked after the scan, CL-06); image: ≤ 50 megapixels (`image_too_large`). The client checks the same limits before any request and shows the applicable limit ("Maximum 10 MB per file", "Maximum 10 files at once"); the server re-checks every limit. | FR-114, FR-119 |
| CL-03 | **Document metadata** (FR-115). `title` 1-120 (trimmed, no control characters; the client proposes the file name without extension), `docType` one of `eu_passport`, `vaccination_record`, `prescription`, `invoice`, `lab_result`, `insurance_certificate`, `official_proof` ("permit or official proof"), `other` (required), `docDate` (optional `YYYY-MM-DD`, from 1980-01-01 to today in the owner's zone, issue `date_in_future`), `petIds` (0-10 unique pets of the caller; **empty = account-level document**), `notes` ≤ 2,000. "Linked records" are the links of CL-10 (not a stored field). **Each file of an upload action is one document** (OQ-3); the upload form applies the shared type, date, pets and notes to every file and lets the owner edit each title. Editable later through `PATCH /v1/documents/{docId}` with `If-Match` (title, type, date, pets, notes; CL-12 for pets). | FR-115, FR-114 |
| CL-04 | **Upload flow and statuses.** (1) `POST /v1/documents/uploads` with `Idempotency-Key` and the manifest `{ files: [{ mime, sizeBytes, title, docType, docDate?, petIds, notes? }] }` checks the limits (CL-02), the pets (active, owned), the rate limits (CL-20) and the quota (CL-08, fast refusal), then writes one `Document` per file in `pending_upload` (TTL 1 day) and answers one **presigned POST** per document: exact key `uploads/<sub>/docs/<docId>` (server generated), `Content-Type` pinned to the declared type, `content-length-range` pinned to **exactly** the declared size, 10-minute expiry, no tagging or ACL field. (2) The browser posts each file to S3 (per-file progress). (3) The scanner tags it and emits `ScanCompleted` (000). (4) The env rule `scan-completed-documents` (key wildcard `uploads/*/docs/*`) invokes `doc-processor`, which moves the document `pending_upload → processing → available` or `rejected` (CL-05, CL-06, CL-08). **Statuses**: `pending_upload` ("Uploading" / "Checking the file"), `processing` ("Checking the file"), `available`, `rejected` (with `reason`, kept 7 days then removed, OQ-6), `deleting` (CL-11). A `processing` document older than 15 minutes is **shown** `rejected: processing_failed` (derived at read time). The client polls `GET /v1/documents?ids=<≤ 10 ids>` every 2 s, then every 5 s after 30 s, and stops after 3 minutes with "Still checking: the document will appear in your vault when ready". Takeover of a `processing` item after 5 minutes (003 `startProcessing` pattern). | FR-114, NFR-012, NFR-035 |
| CL-05 | **Scan reaction** (NFR-012). `infected`: the staging object version is deleted permanently (`DeleteObject` with its `VersionId`), the document becomes `rejected` `{ reason: 'infected' }`, and an in-app notification `document_rejected` (`titleKey notifications.document.rejected`, params `{ docId, title, reason }`) is written through `writeNotification`. `error`: same with `scan_error` ("please try again"; text key `documents.reason.scan_error`, "The file could not be checked and was deleted. Upload it again.") (updated after review, 2026-12-26). **Encrypted files** (updated after dev run, 2026-12-26, R-17): ClamAV cannot scan inside an encrypted file and reports it `infected` with a `Heuristics.Encrypted.*` signature (000 PFR-009, `AlertEncrypted yes`, unchanged). The vault branch reads `detail.signature`: `Heuristics.Encrypted.PDF` → `password_protected` (CL-06 c text); any other `Heuristics.Encrypted.*` → `unsupported_format`; every other `infected` → `infected`. Same permanent staging delete and notification; the staging object stays tagged `infected` and is never read. No address is ever issued for a document that is not `available` (409 `RESOURCE_READ_ONLY` `{ reason: 'document_not_available' }`), and the 000 scan gate denies `GetObject` on unscanned `uploads/*`/`vault/*` objects for every app role. The gate's `doc-processor` exemption (tag writes, tagged puts) is **widened from `photos/*` to `photos/*` and `vault/*`**, still only with `scan-status=clean` and never a tag delete (plan D3). The doc-processor writes every vault object (original and renditions) with `scan-status=clean`, so the scanner skips them. No email is sent (OQ-12). | FR-119, NFR-012 |
| CL-06 | **Validation and sanitising** (FR-119, `doc-processor`, after a clean scan). (a) Real type by magic bytes (`file-type`); not one of JPEG, PNG, WebP, HEIC/HEIF, PDF → `unsupported_format` ("This file type is not accepted: use JPEG, PNG, HEIC, WebP or PDF") — the `.docx` renamed `.pdf` case; an accepted real type different from the declared one is accepted as the real type. (b) Size 0 → `empty_file`. (c) **PDF**: opened with `pdfjs-dist` (scripting and `eval` disabled); a password needed to open → `password_protected` ("This PDF is password-protected: remove the password and upload it again"); a parse error → `corrupted` ("This file is damaged and cannot be read"); more than 20 pages → `too_many_pages`. An owner-only password (opens without a password) is accepted (OQ-15). (updated after dev run, 2026-12-26, R-17) On the deployed path a PDF that needs a password never reaches this step: the scanner flags it and CL-05 maps it to `password_protected` with the same text; ClamAV decrypts owner-only PDFs with the empty user password, so they scan `clean` and are accepted here. The `pdf.ts` check stays as defence in depth. The **original PDF is stored unchanged** (architecture §9.4; its renditions carry no metadata). (d) **Images**: decoded (HEIC through `heic-decode`, then `sharp`), auto-oriented, **re-encoded without any metadata** (EXIF, GPS, XMP, ICC dropped): JPEG → JPEG, PNG → PNG, WebP → WebP, **HEIC/HEIF → JPEG** (browsers other than Safari cannot show HEIC; OQ-2); the sanitised file **is** the stored original. Decode failure → `corrupted`; more than 50 MP → `image_too_large`. Reason texts in the `documents` catalogue (FR and EN). | FR-119, FR-114, NFR-021 |
| CL-07 | **Renditions and viewer** (FR-116). The processor writes, under `vault/<sub>/<docId>/`: `original` (the stored file), `pages/<n>.webp` (one per page: PDF pages rendered at a longest edge of 1,600 px; an image's display copy at a longest edge of 2,048 px) and `thumb.webp` (page 1, 256 px longest edge); it stores `pages` and `pageSizes` (`[width, height]` per page) so the viewer reserves each page's space (CLS). **Viewer** (`/app/documents/:docId`): page images from `GET /v1/documents/{docId}/view` (presigned GETs, CL-09), page navigation ("Page 2 of 3", previous/next buttons, `PageUp`/`PageDown`), **zoom** by discrete steps 100, 150, 200, 300 % (buttons and the `+`, `-`, `0` keys; CSS classes, no inline style; the page stays scrollable in both directions; native pinch zoom is not blocked), alternative text "Page 2 of 3 of <title>". **Download original**: `GET /v1/documents/{docId}/download` gives a presigned GET with `Content-Disposition: attachment; filename*=UTF-8''<title>.<ext>` (title sanitised: control characters, quotes, `/` and `\` removed, ≤ 100 characters; extension from the stored type) and the stored `Content-Type`; PDFs are **never** displayed inline from S3 (no browser PDF engine on user content). | FR-116, NFR-022, NFR-009 |
| CL-08 | **Storage quota** (FR-120). Quota = `CONFIG#app.storageQuotaBytes` (default **524,288,000** bytes = 500 MB, `packages/shared/src/documents/limits.ts`), cached 60 s, **re-read uncached before any refusal**; changed by an operator through the runbook (no back-office screen in 006, OQ-5). **Usage** = `COUNTERS.storageBytesUsed` = the sum of the stored originals (`sizeBytes` after sanitising) of the documents that are `available` or `deleting`; renditions, pet photos and staging objects do not count (OQ-4). **Fast refusal** at the upload request: `used + Σ declared sizes > quota` → 409 `LIMIT_REACHED` `{ limit: 'storage_quota', usedBytes, quotaBytes, requestedBytes }` and the UI shows "Storage full: 498 MB of 500 MB used" with the bar. **Commit** when the document becomes available: `ADD storageBytesUsed :size` with the condition `storageBytesUsed ≤ :quota − :size` in the same transaction as the status change; a failed commit rejects the document `quota_exceeded` ("Storage full") and deletes its files (abandoned uploads never consume quota). **Release** on delete (CL-11) and on purge. `GET /v1/documents/usage` answers `{ usedBytes, quotaBytes }`; the vault page and the upload dialog show it as text **and** a meter (never colour alone). A quota lowered below a user's usage keeps the documents and refuses new uploads. | FR-120, NFR-034 |
| CL-09 | **Access and short-lived addresses** (FR-121). Every document route requires the JWT authorizer, the session guard and ownership (CL-01); nothing is public and no CloudFront path serves user content. Addresses: download and viewer page URLs are presigned GETs valid **5 minutes** (`X-Amz-Expires=300`); list thumbnails signed at the quarter hour (signing time rounded down) with a validity of 1,800 s, so at least 15 minutes are left at any moment (003 D11, so the browser can cache them). (updated after review, 2026-12-26), R-08: this applies to the 256 px list thumbnails only; viewer and download URLs stay at 300 s. URLs are fetched on demand, held only in the TanStack Query memory cache (`staleTime` 4 minutes, refetched on page change or `403` from S3), never logged, never stored in browser storage, never put in the page URL. Only `available` documents get addresses (CL-05). v1.1 viewers (FR-181 to FR-186) will be authorised through grants in 014; 006 has no grant path. | FR-121, NFR-009, NFR-010 |
| CL-10 | **Record links** (FR-117). `PUT /v1/pets/{petId}/records/{recordId}/documents/{docId}` links (idempotent, 200 with the link; requires an `available` document, an existing record of that pet and an active pet) and `DELETE` on the same path unlinks (204, also when no link existed). Linking a document to a record of a pet it is not attached to **adds that pet** to the document's pets (≤ 10, `too_many_pets`). Limits: ≤ 20 documents per record, ≤ 20 records per document (409 `LIMIT_REACHED` `links_per_record` / `links_per_document`). The **record view** `documents` lists `{ docId, title, docType, docDate?, status, pages }` (newest link first; no thumbnail, so `api-records` keeps no S3 or KMS grant); the **document view** lists `linkedRecords: [{ petId, recordId, category, date, title }]` (title rendered like the 005 timeline, R-4/R-8). Record UI: "Documents" section with "Link a document" (picker of `available` documents, filter by this pet first) and "Upload and link" (upload flow of CL-04; the page links each upload once it is `available`; if the page is left before, the document stays unlinked in the vault and a hint says so). Unlink asks no confirmation (reversible) and is undoable for 10 s. **Deleting a record** (005 `DELETE …/records/{recordId}`) also deletes its links (both items) and decrements the documents' link counts; the documents stay. Writing a link does not change the record's `version` (no false FR-213 conflict). | FR-117, FR-082, FR-062, FR-067, FR-070, FR-075 |
| CL-11 | **Delete a document** (FR-118). The viewer and the list offer "Delete" with a confirmation dialog ("Delete '<title>'? Records linked to it keep their data."; "Delete" / "Cancel", focus on "Cancel"). `DELETE /v1/documents/{docId}` with `If-Match`: (1) the document becomes `deleting` (condition on the version; hidden from lists except as "Deletion in progress"), (2) every link is removed (both items, record link counts decremented), every `PDOC#` item is removed, (3) its S3 objects are deleted (`original`, `pages/1..n`, `thumb`, staging), (4) one transaction deletes the item and releases `sizeBytes` from the usage. A retry of `DELETE` on a `deleting` document resumes at the step it stopped and needs no `If-Match`; the UI shows "Deletion in progress" with "Try again". The pet and account purges finish `deleting` documents too. S3 versioning keeps a noncurrent copy for at most 30 days (lifecycle), inside the 35-day erasure limit (NFR-020). Linked records keep every field (FR-118). (updated after review, 2026-12-26), R-12a and R-04: the dialog texts are the catalogue keys `documents.delete.*` (title `documents.delete.title` "Delete this document?", body `documents.delete.body`, confirm `documents.delete.confirm` "Delete document", cancel `documents.delete.cancel` "Keep document"), with focus on the safe button. The user delete issues no version id, so the noncurrent copy relies on the 30-day expiry (security review F-4/L-1); the dialog's "permanently deleted" holds for the user. | FR-118, NFR-020 |
| CL-12 | **Pets of a document and pet lifecycle.** Uploads and `PATCH petIds` accept only **active** pets of the caller (`pet_not_active`); a document keeps archived pets it already had. Removing a pet from `petIds` also removes that pet's record links to the document in the same request (the UI warns: "This also unlinks 2 records of Rex"). Each pet attachment is a `PetDocumentLink` (`PET#<petId>/PDOC#<docId>`, written when the document becomes `available` or on a pet change), read by the pet's documents list. **Archived pets**: their documents stay viewable and downloadable; no upload, link or pet change on them. **Pet deletion** (003 `pet-purge`, unit `documents`, registered by 006 through `registerDocumentPurgeUnit()`): a document attached only to that pet is deleted with its files and its size released; a document shared with other pets loses that pet (and the pet's links); a `pending_upload`/`processing` document naming that pet is rejected `pet_unavailable` by the processor. | FR-114, FR-055, FR-054 |
| CL-13 | **Vault lists.** `GET /v1/documents` (all documents, newest `docDate` first, then upload date; LSI1 `DOC#<sortDate>#<docId>`, `sortDate = docDate` or the local upload date), filters `docType` (comma list) and `petId` (then the pet's `PDOC#` items, ownership checked), `limit` 1-100 (default 50), signed cursor; `ids=<1-10 ids>` returns exactly those documents (upload polling). Items: `{ docId, title, docType, docDate?, petIds, status, reason?, mime, sizeBytes, pages?, thumbUrl?, createdAt, updatedAt, version }`. Shown: "All documents" page (`/app/documents`: usage meter, type chips, pet filter, "Upload"), and on the pet profile a "Documents" section (latest 5 + "See all" → `/app/documents?petId=…`). Empty states: "No document yet" + "Upload a document"; no match: "No document matches these filters" + "Clear filters". Rejected documents show their reason with "Upload again". | FR-114, FR-115, FR-116 |
| CL-14 | **Contact fields and validation** (FR-174, `packages/shared/src/contacts/*`). `clinicName` ≤ 120, `vetName` ≤ 120 (**at least one** required: issue `name_required`), `phone` ≤ 30 (parsed with `libphonenumber-js` using the owner's home country as default region; refused unless it is a **possible** number: `invalid_phone`; stored as typed plus `phoneE164` for dialling; OQ-9), `email` ≤ 254 (Zod email: `"clinique@"` → `invalid_email`), `address` ≤ 300 (multi-line text), `website` ≤ 300 (`http:` or `https:` URL only: `invalid_url`), `notes` ≤ 2,000, `emergency` (boolean, default false). Texts trimmed, no control characters except line breaks in `address` and `notes`. At most **100 contacts** per account (409 `LIMIT_REACHED` `{ limit: 'contacts' }`, OQ-10). Editable with `If-Match` (FR-213 conflict dialog reused). | FR-174 |
| CL-15 | **Primary vet and emergency clinics** (FR-174). The primary vet is stored on the pet (`Pet.primaryVetContactId`, one per pet). It is set from the contact form ("Primary vet for: [pets]", a set of active pets) or from the pet profile ("Primary vet" card → `PUT /v1/pets/{petId}/primary-vet { contactId | null }`). Setting a new primary vet replaces the previous one for that pet. The contact view lists `primaryForPetIds` (derived from the pets, not stored on the contact). The pet profile shows the primary vet card (clinic, vet, phone, email, maps actions) or "No primary vet" + "Choose a vet". **Emergency** contacts are listed first in the contacts page and in pickers, with an "Emergency" badge (icon + text); then by `clinicName` (or `vetName`), accent-insensitive. Changing the primary vet does not change the pet's `version`. (updated after review, 2026-12-26): the contacts page empty state is the catalogue key `contacts.empty.title` "No vets saved", with `contacts.empty.body` "Add your clinic to call it in one tap from the health record." and the call to action `contacts.empty.cta` "Add a vet". | FR-174 |
| CL-16 | **Tap actions** (FR-175). Each contact (list, detail, pet profile card, record view) offers: "Call" → `tel:<phoneE164>`, "Email" → `mailto:<email>`, "Open in maps" → iOS/iPadOS `maps://?q=<address>`, Android `geo:0,0?q=<address>`, other platforms `https://www.openstreetmap.org/search?query=<address>` (URL-encoded, new tab, `rel="noopener noreferrer"`; the address leaves the app only when the user taps; OQ-8). Actions appear on every screen size (FR-175 says "on mobile"; they are harmless elsewhere) as 44 × 44 px targets with visible labels and the value as text. No map is embedded and no third-party script is loaded (CSP unchanged). | FR-175, NFR-021, NFR-022 |
| CL-17 | **Vet contact on records** (FR-176, first half). Create and patch schemas of `vaccination`, `antiparasitic`, `medication` (as prescriber) and `visit` (completed and planned, so appointments too) accept `vetContactId` (patch: nullable to clear; strict schemas of 005 relaxed for this key only). The server checks the contact exists in the caller's partition (`contact_not_found`). The forms offer a **contact picker** ("Choose a vet", emergency first, "Add a vet" inline) that also **fills the free texts** (`vetName`, `clinic`; `prescriber` for a course) which stay editable and are the record's history (so the echinococcus "vet name and clinic required" rule of 005 is met by the picker). The record view adds `vetContact?: { contactId, clinicName?, vetName?, phoneE164?, emergency }` resolved at read time (one `BatchGetItem`), with the CL-16 actions; a deleted contact gives no `vetContact` and the texts remain. Appointments' calendar detail shows the clinic name from the record summary. (updated after review, 2026-12-26), R-11: the vet contact is chosen when the appointment is planned, kept on completion, and changeable through the visit PATCH (`vetContactId` clearable). The completion request carries no `vetContactId`; a picker on the completion form is a follow-up. Known edge: editing the clinic text in the completion form leaves `vetContactId` pointing to the planned contact. | FR-176, FR-075, FR-076 |
| CL-18 | **Import matching contract** (FR-176, second half, consumed by 007). Pure `matchVetContact(input: { clinicName?, vetName? }, contacts) → { kind: 'match', contactId } \| { kind: 'candidates', contactIds } \| { kind: 'none' }` in `packages/shared/src/contacts/match.ts`: names normalised (`normaliseName`: NFKD, accents removed, lower case, punctuation collapsed) and stripped of generic words (`clinique`, `clinic`, `cabinet`, `centre`, `center`, `veterinaire`, `veterinary`, `vet`, `dr`, `docteur`, `doctor`, `du`, `de`, `des`, `la`, `le`, `les`, `the`); **match** when the remaining token set of the input clinic (or vet) name equals that of exactly one contact's clinic (or vet) name, or is a non-empty subset of exactly one; **candidates** when several contacts qualify; **none** otherwise. 007 shows "matched to <contact>" or proposes a new contact and calls the 006 service `createContact(sub, input, { idempotencyKey })` (exported from `services/api/src/contacts/service.ts`) **only after the owner confirms**. 006 creates no contact automatically. (updated after review, 2026-12-26), R-01: `matchVetContact` also compares the input's clinic + vet tokens combined with each contact's clinic + vet tokens (for example "CLINIQUE DU PARC - Dr Martin" against clinic "Clinique du Parc" and vet "Dr Martin"). Exact token-set equality wins over a subset match. | FR-176 |
| CL-19 | **Delete a contact.** Confirmation dialog ("Records keep the vet name as text"). `DELETE /v1/contacts/{contactId}` with `If-Match`: clears `primaryVetContactId` on every pet of the caller that names it (condition on the value), then deletes the contact and decrements `COUNTERS.contactsCount`. Records keep `vetContactId` (dangling) and their texts; their view shows no `vetContact` (CL-17). | FR-174 |
| CL-20 | **Rate limits** (ADR-0012, NFR-011). New scopes: `documents-upload-sub` 30 upload requests per hour per account and `documents-upload-ip` 60 per hour per source address (`POST /v1/documents/uploads`, each up to 10 files), `documents-write-sub` 300 per hour (patch, delete, link, unlink), `contacts-write-sub` 120 per hour (create, patch, delete, primary vet). Route throttle on `POST /v1/documents/uploads`: rate 2, burst 5 (like the 003 photo route). Reads use the stage throttle. 429 `RATE_LIMITED` with `retry-after`. | NFR-011 |
| CL-21 | **Privacy, storage and logs.** No new browser storage (`storage-inventory.test.ts` unchanged): drafts through `useFormDraft` (memory), filters in the URL (`?petId=…&types=…`), presigned URLs in memory only, no API response or S3 object cached by the service worker. Logs carry ids, statuses, outcome codes, sizes, page counts and durations only: **never** titles, notes, file names, document content, S3 keys, presigned URLs, contact names, phones, emails, addresses or websites (NFR-014). A logger test feeds a document and a contact through every handler and the processor and asserts none of their texts or keys reaches the log output. Files stay in eu-west-1 (NFR-017), encrypted with the env's existing user-content CMK (ADR-0013). | NFR-014, NFR-017, NFR-021, FR-030 |
| CL-22 | **Registry, export and purge.** No new entity type (`Document`, `VetContact`, `PetDocumentLink`, `RecordDocumentLink` exist in `keys.ts` since 000). `Document` gains `files = { bucket: 'documents', keyAttribute: 's3Key', archivePath: files/Document/<docId>/<sanitised title>.<ext> }` (export of available originals; renditions not exported); `VetContact`, `PetDocumentLink`, `RecordDocumentLink` exported as items. Account purge: unchanged code (user partition + `vault/<sub>/` and `uploads/<sub>/` prefixes); tests with 006 fixtures. Pet purge: unit `documents` (CL-12). | FR-020, FR-024, FR-055, NFR-019, NFR-020 |
| CL-23 | **Cross-account.** The cross-account registry gains every 006 route (16) plus the `vetContactId` and `documents` branches of the 005 record routes: user B gets 404 on user A's documents, views, downloads, links, contacts and primary vet, and a record create or patch by B naming A's contact answers 400 `contact_not_found`. | NFR-010 |
| CL-24 | **Web structure and performance.** Lazy route chunks: `documents` (`/app/documents`, `/app/documents/:docId`), `contacts` (`/app/contacts`, `/app/contacts/new`, `/app/contacts/:contactId`, `/app/contacts/:contactId/edit`); `libphonenumber-js` loads only in the contacts chunk and the record-form chunk. Shell navigation gains "Documents" and "Vets" (shell change: full Playwright suite before the PR, D17). Upload dialog, viewer and lists reserve their final sizes (thumbnails with fixed aspect boxes, pages from `pageSizes`). Lighthouse CI adds `/app/documents` (mocked). Grids `minmax(0, 1fr)`, 320 px. DISC-1 footer on the document and contact screens. (updated after review, 2026-12-26), R-12b: the DISC-1 footer is global in the app `Layout` and covers every screen, including 006. | NFR-002, NFR-022, NFR-024 |
| CL-25 | **Test clocks and fixtures.** Unit and e2e tests inject `now` (handlers take one argument; module setters). Fixture files are tiny and generated at test time where possible (`pdf-lib` for 1-, 3-, 20- and 21-page PDFs; `sharp` for a JPEG with GPS EXIF, a truncated JPEG, a HEIC sample committed once ≤ 50 KB); the password-protected PDF and the HEIC sample are committed binary fixtures under `tests/fixtures/documents/` with a README stating how they were produced. The EICAR file is built in memory by the existing `eicarBytes()` helper only (the `eicar-repo-scan` test stays green). | NFR-032 |
| CL-26 | **Concurrency** (NFR-034). `Document` and `VetContact` carry `version` (ETag `"v<version>"`); `PATCH` and `DELETE` require `If-Match`; a stale version answers 409 `VERSION_CONFLICT` with `details.current` (read through `ddb-errors.ts`); the 005 `ConflictDialog` is reused. Upload replays with the same `Idempotency-Key` give the same `docId`s; link PUTs and unlink DELETEs are idempotent; quota commits are conditional (CL-08). | NFR-034, FR-213 |

### Functional requirements of this slice

FR-114 to FR-121 and FR-174 to FR-176 as copied above, with CL-01 to CL-26. FR-176's AI-import matching is delivered as the CL-18 contract and run by 007.

### Key Entities _(details in data-model.md)_

- **Document** (`USER#<sub>/DOC#<docId>`, LSI1 by sort date): metadata, status, reason, storage keys, sizes, pages, link count, `version`; TTL while `pending_upload`, `processing` or `rejected`.
- **PetDocumentLink** (`PET#<petId>/PDOC#<docId>`): the document's attachment to a pet (title, type, date denormalised for the pet list).
- **RecordDocumentLink** (`PET#<petId>/LINK#REC#<recordId>#DOC#<docId>` and its mirror `LINK#DOC#<docId>#REC#<recordId>`).
- **VetContact** (`USER#<sub>/CONTACT#<contactId>`, LSI1 by normalised name).
- **Pet** (003 entity): `primaryVetContactId` gets its writer. **HealthRecord** (005 entity): `vetContactId`, `docLinkCount`. **UserCounters**: `storageBytesUsed` and `contactsCount` get their writers. **AppConfig**: `storageQuotaBytes` gets its reader.

---

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-006-001**: every scenario of US-042, US-043 and US-058 run in 006 (US-058 "Match from import" as the CL-18 unit test; "Tap to call" device step manual), every refinement and every re-run passes in dev acceptance, in e2e on the mocked network, or in the named unit and depth tests.
- **SC-006-002**: on dev, a 1 MB JPEG and a 3-page PDF become `available` within 90 s of the S3 upload when the scanner is warm, and within 3 minutes cold (acceptance timings recorded).
- **SC-006-003**: `GET /v1/documents`, `GET /v1/documents/{docId}`, `/view`, `/download` and `GET /v1/contacts` answer in ≤ 400 ms p95 warm on dev; `POST /v1/documents/uploads` with 10 files ≤ 800 ms p95 (NFR-001).
- **SC-006-004**: zero cross-account access on the 16 new routes and the 005 record branches (cross-account suite).
- **SC-006-005**: no stored image (original or rendition) carries EXIF or GPS metadata (unit test with a GPS-tagged JPEG and a HEIC; acceptance reads back the stored original's metadata through the download URL).
- **SC-006-006**: the usage never exceeds the quota under concurrent uploads (depth test), and equals the sum of the available originals after any sequence of uploads, deletions and purges (depth test).
- **SC-006-007**: no log line of the slice contains a title, a note, a file name, an S3 key, a presigned URL or contact data (logger test, CL-21).
- **SC-006-008**: the infected test file is rejected, its staging object version is gone, and a `document_rejected` notification exists (acceptance with `eicarBytes()`).
