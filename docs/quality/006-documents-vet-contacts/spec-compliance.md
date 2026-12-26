# 006 spec-compliance review (T031, iteration 1)

- **Branch / HEAD**: `006-documents-vet-contacts` @ `64aba8c` (base `main` `8bb0e7c`), plus the uncommitted e2e work in progress (`tests/e2e/{documents,document-viewer,record-documents,contacts}.spec.ts`, fixtures).
- **Reviewer**: spec-compliance-reviewer, 2026-12-26.
- **Inputs**: `specs/006-documents-vet-contacts/{spec,plan,data-model,tasks}.md`, `contracts/openapi.yaml`, `checklists/requirements.md`, `docs/quality/006-documents-vet-contacts/{orchestrator-notes,iam-precheck,iam-reconciliation}.md`, code and tests of the slice.

## Verdict

**CHANGES_REQUESTED** (no code change in the application is required by this review).

The application code matches the spec, the contract and the data model. Every FR, CL and depth or re-run scenario has an implementation and at least one passing unit, contract or depth test. Two **test deliverables** are still missing, and the rules need zero major findings before approval:

1. **T029 dev acceptance suites do not exist** (`tests/acceptance/documents/*`, `tests/acceptance/contacts/us-058.acceptance.test.ts`). The spec's "Independent Test" of US-042, US-043 and US-058, and SC-006-002, SC-006-005 (stored-object read-back), SC-006-008 (EICAR on dev) and the `X-Amz-Expires=300` / tampered-expiry 403 checks, all depend on them.
2. **T028 e2e is in progress**: the four specs exist (untracked), and the full Playwright run and `e2e-full-run.md` are pending.

When both are delivered and green, and the minor spec text updates below are made, this review can be closed as APPROVED in iteration 2 without a new code review.

## Checks run (targeted only, as the brief asked)

| Check | Result |
|---|---|
| `vitest` packages/shared `src/contacts`, `src/documents` | 5 files, 29 tests passed |
| `vitest` tests `contract/openapi-006.test.ts`, `contract/cross-account-registry.test.ts` | 2 files, 117 tests passed |
| `vitest` services/api `src/documents`, `src/contacts`, `src/doc-processor`, `records/documents-vet`, `pets/pet-purge-worker`, `account/{export,purge}-worker` | 36 files, 559 passed, 1 skipped |
| `npm run typecheck` (all workspaces) | apps, services, packages, infra: no type error reported; the `tests` workspace `tsc --noEmit` was killed by my 400 s timeout (machine busy with the Playwright run), so it is **inconclusive**, and the orchestrator re-runs it in the wave check |
| `npm run lint`, full `npm test`, `cdk synth` | **not run here** (brief: nothing heavy). R-14 reports synth dev/prod/domain pass and cdk-nag clean. The orchestrator's wave run is the reference. |

## Rulings on the orchestrator decisions R-01 to R-14

| ID | Topic | Ruling | Action |
|---|---|---|---|
| R-01 | `matchVetContact` also compares the combined clinic + vet token sets; exact equality wins over subset | **Accepted.** Without it the spec's own example "CLINIQUE DU PARC - Dr Martin" (tokens `parc martin`) is not a subset of the clinic `parc` and would fail. The refinement keeps the three outcomes and "created only after confirmation". Tests: `packages/shared/src/contacts/match.test.ts` (7 cases incl. exact-wins). | se-architect: amend CL-18 ("…token set of the input clinic, vet or both combined equals or is a non-empty subset of a contact's clinic, vet or both combined; exact matches win over subset matches"). |
| R-02 | Issue codes `invalid_id`, `invalid_date`, `no_changes` | **Accepted**: in the contract; `openapi-006` checks both directions. | none |
| R-03 | i18n check namespaces | **Accepted.** | none |
| R-04 | IAM no change; delete without version id leaves a noncurrent copy ≤ 30 days | **Accepted** (matches CL-11 "noncurrent copy for at most 30 days, inside the 35-day limit"). The F-4 split of `DeleteObjectVersion` stays with T032. | aws-iam-security-engineer (T032): decide F-4. |
| R-05 | pdfjs v6 / arm64 canvas bundling | **Accepted**; bundling done (R-14). The arm64 runtime proof is T035. | none here |
| R-06 | Data model T002 amendments | **Accepted and verified**: 38 "(T002)" marks in data-model.md; the code follows them: `PDOC#<sortDate>#<docId>` LSI1 (`keys.ts:1041`), `deleteStep`, conditioned link-pair deletes, commit retry, `?ids=` missing = pending (`apps/web/src/api/documents.test.ts`). | none |
| R-07 | Phone: schema loose, service decides with the home country | **Accepted; the open point is fixed** (`packages/shared/src/api/contacts.ts:74-76` loose check, `services/api/src/contacts/service.ts:81-102` `parsePhone(phone, owner.homeCountry)`). LSI1 consistent read, `details.reason = contact_not_found` on the primary-vet 404: accepted (404 is kept, no leak). | none |
| R-08 | Thumbnails signed at the quarter hour, valid **1,800 s** (spec CL-09 says "15 minutes") | **Accepted with a spec update.** With the signing time rounded down to the quarter hour, a 900 s validity can leave ~0 s, so the browser cache would serve dead URLs. 1,800 s gives ≥ 15 min left at any moment (003 D11 precedent). It applies only to the 256 px list thumbnails. Viewer pages and downloads stay at 300 s (`presign.ts`, `presign.test.ts:108,143`), so FR-121 "short-lived" holds. Other R-08 points (replay first, injected "today", EC `BatchGetItem` on the pet list, `allDocumentKeys`, 503 `retryAfter`) are accepted. | se-architect: CL-09 "list thumbnails: signed at the quarter hour, valid 30 minutes from it (at least 15 minutes left)". |
| R-09 | Export strip list | **Accepted** (`export-worker.test.ts:774`). | none |
| R-10 | `render()` maps `RangeError`/sharp-like messages to `corrupted` | **Accepted** for the spec (a decode failure is `corrupted` per CL-06). Tightening the regex is code quality (T030). | code-reviewer (T030) |
| R-11 | `POST …/complete` takes no `vetContactId`; the stored value is kept | **Accepted with a spec note.** FR-176 "Records and appointments MUST allow selecting a vet contact" is met: the contact is chosen when the appointment is planned (`appointments.ts:142`), it is kept on completion, and the completed visit can be changed through the visit PATCH (`vetContactId` clearable, `update.ts`/`appointments.ts:275`). Known edge: if the owner edits the clinic text in the completion form, `vetContactId` still points to the planned contact. This is minor (the texts are the history, per CL-17). | se-architect: CL-17 note "completion keeps the planned `vetContactId`; change it by editing the visit". Follow-up (minor, backend-developer + frontend-developer, later slice): optional `vetContactId` on `CompleteAppointmentInput` and the picker in the completion form. |
| R-12a | Delete dialog text: "Delete this document?" / "“{title}” will be permanently deleted. Health record entries linked to it keep all their data." / "Delete document" / "Keep document" vs the CL-11 row | **Accepted.** Same meaning and same behaviour (confirmation, focus on the safe button `initialFocusRef={cancelRef}`, tests `DocumentViewerPage.test.tsx:258`). The explicit verbs are better for WCAG 2.4.6. | se-architect: CL-11 to cite the catalogue keys `documents.delete.*` instead of the literal text. |
| R-12b | DISC-1 footer global in `Layout`/`Footer.tsx`, not per screen | **Accepted.** It is a superset of "DISC-1 footer on the document and contact screens" (CL-24): every layout carries it. | se-architect: CL-24 wording. |
| R-12c | Controlled forms + shared Zod (005 pattern), not React Hook Form | **Accepted.** The spec does not require RHF. Validation is the shared Zod schema with `params.code`, the same as 005. | none |
| R-12d | Unlink immediate with 10 s undo; "left early" hint shown up front; appointment picker in `VisitFields`; pet profile and record forms call new routes; `RecordView.vetContactId` loose key | **Accepted.** CL-10 matches. The loose-key note is **fixed** (`records.ts:679` `vetContactId: Id26Schema.optional()`, contract test `openapi-006.test.ts:1083`). | none |
| R-13 | Pet purge resumes `deleting` documents whose `PDOC#` is gone (second consistent Query on `USER#<sub>` `begins_with DOC#` with a filter) | **Accepted.** It is a Query, not a `Scan`, bounded by the owner's vault, no new grant (`iam-reconciliation.md`, pet-purge-worker row). It is written into data-model.md 006-S (c2). Tests: `scenarios/purge.test.ts:108`, `pet-purge-worker.test.ts:504`. | none |
| R-14 | Infra; `BatchWriteItem` on api-documents | **Accepted; fixed**: `DOCUMENTS_TABLE_ACTIONS` no longer lists it, and F-2 (`BatchGetItem` on api-contacts) and F-3 (`DeleteItem` on doc-processor) are applied too (`api-stack.ts:258-276`, `pets.ts:170-179`). | none |

Other wording differences found (accepted, spec text to align, minor):

- `documents.reason.scan_error` reads "The file could not be checked and was deleted. Upload it again." CL-05 says "The virus check failed, please try again". The meaning is the same and the catalogue is more precise. se-architect: cite the key.
- Contacts empty state "No vets saved" vs CL-15/CL-13 "No vet yet". se-architect: cite the key.

## Traceability matrix (006)

Status: `IMPLEMENTED+TESTED` = code + a passing automated test whose name carries the ID or the behaviour. `e2e pending` = T028 spec written, run pending. `acceptance missing` = T029 not written.

### Functional requirements

| Req ID | Description | Code location | Test(s) | Status |
|---|---|---|---|---|
| FR-114 | Upload JPEG/PNG/HEIC/WebP/PDF, ≤ 10 MB, ≤ 20 pages, ≤ 10 files, pets or account | `packages/shared/src/documents/limits.ts`, `services/api/src/documents/uploads.ts`, `doc-processor/{sniff,pdf,vault-image,vault}.ts`, `apps/web/src/documents/UploadDialog.tsx` | `uploads.test.ts`, `limits.test.ts`, `sniff/pdf/vault-image.test.ts`, `scenarios/lifecycle.test.ts:57`, `UploadDialog.test.tsx:123,136,157,217`; e2e `documents.spec.ts:330,388` | IMPLEMENTED+TESTED (e2e pending, acceptance missing) |
| FR-115 | Title, type (8), date, pets, linked records, notes; editable | `api/documents.ts`, `documents/update.ts`, `DocumentEditForm.tsx`, `DocumentsPage.tsx` | `update.test.ts`, `shared api/documents.test.ts`, `DocumentsPage.test.tsx:45,94`, `DocumentViewerPage.test.tsx:196,240,248`, `openapi-006.test.ts:521` | IMPLEMENTED+TESTED (e2e pending) |
| FR-116 | Viewer (zoom, pages), download original | `documents/presign.ts`, `view.ts`, `DocumentViewerPage.tsx`, `PageImage.tsx` | `presign.test.ts:108`, `DocumentViewerPage.test.tsx:94-161`, `scenarios/lifecycle.test.ts:100`; e2e `document-viewer.spec.ts` | IMPLEMENTED+TESTED (e2e pending, acceptance missing) |
| FR-117 | Link/unlink both ways; record shows documents, document shows records | `documents/links.ts`, `records/view.ts`, `records/delete.ts`, `RecordDocuments.tsx`, `LinkedRecordsList.tsx` | `links.test.ts`, `scenarios/links.test.ts`, `records/documents-vet.test.ts:73-301`, `RecordDetailPage.test.tsx:373-468` | IMPLEMENTED+TESTED (e2e pending) |
| FR-118 | Delete after confirmation; records keep data | `documents/delete.ts`, `DeleteDocumentDialog.tsx` | `delete.test.ts`, `scenarios/delete-resume.test.ts`, `scenarios/lifecycle.test.ts:88`, `DocumentViewerPage.test.tsx:258-295`, `DocumentsPage.test.tsx:143` | IMPLEMENTED+TESTED (e2e pending) |
| FR-119 | Real type by content; reject unsupported/empty/corrupted/password; strip location | `doc-processor/{sniff,pdf,vault-image,vault}.ts` | `sniff.test.ts`, `pdf.test.ts`, `vault-image.test.ts` (no exif/xmp/icc), `scenarios/scan-reaction.test.ts:70,90`, `UploadDialog.test.tsx:145,270` | IMPLEMENTED+TESTED (acceptance missing: docx-as-pdf, password PDF, GPS read-back on dev) |
| FR-120 | Quota 500 MB configurable, usage shown, refusal | `documents/uploads.ts`, `usage.ts`, `platform/app-config.ts`, `doc-processor/vault.ts` commit, `UsageMeter` | `uploads.test.ts`, `usage.test.ts`, `app-config.test.ts`, `scenarios/quota-race.test.ts:71-142`, `UploadDialog.test.tsx:176,192`, `DocumentsPage.test.tsx:73` | IMPLEMENTED+TESTED (acceptance missing: quota scenario on dev) |
| FR-121 | Owner only; short-lived addresses | `documents/handler.ts` (auth, ownership), `presign.ts` (300 s), scan gate | `handler.test.ts`, `presign.test.ts`, `cross-account-registry.test.ts`, `openapi-006.test.ts:1236-1246,1355+`, `buckets-scan-gate.test.ts`, `DocumentViewerPage.test.tsx:307` | IMPLEMENTED+TESTED (acceptance missing: `X-Amz-Expires=300`, tampered 403, user B 404 on dev). Viewers → 014 |
| FR-174 | Contacts CRUD, primary vet per pet, emergency | `contacts/{repository,service,primary-vet,view,handler}.ts`, `contacts/*Page.tsx`, `PrimaryVetCard.tsx` | `contacts/{service,primary-vet,repository,view,handler}.test.ts`, `scenarios/delete-primary.test.ts`, `phone.test.ts`, `ContactFormPage.test.tsx`, `ContactsPage.test.tsx:23`, `PrimaryVetCard.test.tsx:53,69` | IMPLEMENTED+TESTED (e2e pending, acceptance missing) |
| FR-175 | Tap to call / email / maps | `contacts/maps.ts`, `phone.ts`, `TapAction`, `ContactActions.tsx` | `maps.test.ts`, `ContactDetailPage.test.tsx:32`, `PrimaryVetCard.test.tsx:44`, `RecordDetailPage.test.tsx:477`; e2e `contacts.spec.ts:467,505` | IMPLEMENTED+TESTED (e2e pending). Device "phone app opens": **manual**, owner end-of-project list |
| FR-176 | Contact selectable on records and appointments; import matching contract | `records/vet-contact.ts`, `courses.ts`, `appointments.ts`, `VetPick.tsx`, `VetContactPicker.tsx`, `contacts/match.ts`, `createContact` | `records/documents-vet.test.ts:116-236`, `RecordFormPage.test.tsx:536,558`, `VetContactPicker.test.tsx`, `DetailPanel.test.tsx:351`, `match.test.ts`, `openapi-006.test.ts:949,979` | IMPLEMENTED+TESTED (R-11 accepted). "Match from import" scenario → **007** |

### User stories and scenarios

| Req ID | Scenario | Test(s) | Status |
|---|---|---|---|
| US-042 | Upload; Rejected file; Too large/too many; Quota | unit/depth above; e2e `documents.spec.ts`; acceptance `us-042` | IMPLEMENTED+TESTED at unit/depth; e2e pending; **acceptance missing** |
| US-042 refinements | Each file one doc (CL-03); account-level (`petIds` empty); infected (`scan-reaction.test.ts:53,79`); checking (`DocumentStatus`, polling tests); location removed (`vault-image.test.ts`); HEIC → JPEG (`vault-image.test.ts`); 21 pages (`pdf.test.ts`); empty/corrupted; usage shown; quota race (`quota-race.test.ts:71,88`); archived pet `pet_not_active` (`uploads.test.ts`, `quota-race.test.ts:191`) | as listed | IMPLEMENTED+TESTED |
| US-043 | View/download; Link; Delete; Access control | `DocumentViewerPage.test.tsx`, `links` tests, `delete` tests, cross-account + presign | IMPLEMENTED+TESTED at unit/contract; e2e pending; **acceptance missing** |
| US-043 refinements | Keyboard zoom (`DocumentViewerPage.test.tsx:132`); image viewer (`:153`); link from record; upload and link (auto-link `RecordDocuments.tsx:99`, unit covers the dialog `UploadDialog.test.tsx:257`, the record-level link after availability is covered only by e2e `record-documents.spec.ts:175`); unlink + undo; delete confirmation; delete interrupted; deleting a record keeps the document (`scenarios/links.test.ts:177`); edit details conflict; viewer address expired (`documents.test.ts:140`, e2e `document-viewer.spec.ts:135`); unscanned never served (`DocumentViewerPage.test.tsx:307`, `buckets-scan-gate.test.ts`) | as listed | IMPLEMENTED+TESTED (upload-and-link: e2e pending) |
| US-058 | Add a vet; invalid email; tap to call; match from import | `service.test.ts`, `ContactFormPage.test.tsx:34`, `PrimaryVetCard.test.tsx:44`, `match.test.ts:8-20` | IMPLEMENTED+TESTED (tap: manual device step; match from import → 007) |
| US-058 refinements | Invalid phone "12"; "04 78 00 00 00" → +33…; `javascript:` refused (`ContactFormPage.test.tsx:56`); tap email/maps (`maps.test.ts`); emergency first (`ContactsPage.test.tsx:23`); one primary per pet (`primary-vet.test.ts`); select on visit/appointment (`documents-vet.test.ts`, `DetailPanel.test.tsx:351`); delete a contact (`scenarios/delete-primary.test.ts:56`) | as listed | IMPLEMENTED+TESTED |
| RR US-022 (FR-055) | Pet purge documents unit | `pet-purge-worker.test.ts:213,458-519`, `scenarios/purge.test.ts` | IMPLEMENTED+TESTED |
| RR US-024/028 (FR-062, FR-075) | Record view lists linked documents | `documents-vet.test.ts:81`, `RecordDetailPage.test.tsx:373` | IMPLEMENTED+TESTED |
| RR US-011 (FR-024) | Account purge removes vault | `purge-worker.test.ts:641-697` | IMPLEMENTED+TESTED |
| RR US-010 (FR-020) | Export contains the vault | `export-worker.test.ts:702-795` | IMPLEMENTED+TESTED |

### Clarifications CL-01 to CL-26

| CL | Evidence | Status |
|---|---|---|
| CL-01 ownership, ids | user-partition keys (`keys.ts:676-680`), `loadOwnedPet` on pet routes, `idFromKey`, replay tests (`handler.test.ts` `Idempotent-Replay`), cross-account | IMPLEMENTED+TESTED |
| CL-02 limits | `limits.ts`, `limits.test.ts`, `UploadDialog.test.tsx:123-157` | IMPLEMENTED+TESTED |
| CL-03 metadata | `api/documents.ts`, `update.test.ts`, `openapi-006.test.ts:521` | IMPLEMENTED+TESTED |
| CL-04 upload flow, statuses, polling | `presign.ts` (exact size, 600 s, no tagging), `uploads.ts`, `api/documents.test.ts:53-91`, `scan-reaction.test.ts:117-150` | IMPLEMENTED+TESTED |
| CL-05 scan reaction | `vault.ts`, `scan-reaction.test.ts:53-90`, `buckets-scan-gate.test.ts:127-146` (widened to `vault/*`) | IMPLEMENTED+TESTED (text: see wording note) |
| CL-06 validation | `sniff/pdf/vault-image` tests | IMPLEMENTED+TESTED |
| CL-07 renditions, viewer, download name | `lifecycle.test.ts:100`, `filename.test.ts`, `presign.test.ts:108`, viewer tests | IMPLEMENTED+TESTED |
| CL-08 quota | `quota-race.test.ts`, `usage.test.ts`, `app-config.test.ts` | IMPLEMENTED+TESTED |
| CL-09 short-lived addresses | `presign.test.ts`; thumbnails 1,800 s (R-08) | DEVIATES, accepted (spec update) |
| CL-10 record links | `links.test.ts`, `scenarios/links.test.ts`, `documents-vet.test.ts` | IMPLEMENTED+TESTED |
| CL-11 delete | `delete.test.ts`, `delete-resume.test.ts`, dialog tests | IMPLEMENTED+TESTED (wording R-12a accepted) |
| CL-12 pets and lifecycle | `update.test.ts` (pet removal unlinks), `quota-race.test.ts:169-191`, purge tests | IMPLEMENTED+TESTED |
| CL-13 lists | `list.test.ts`, `DocumentsPage.test.tsx`, `PetDocuments.test.tsx` | IMPLEMENTED+TESTED |
| CL-14 contact fields | `api/contacts.test.ts`, `phone.test.ts`, `ContactFormPage.test.tsx`, 100 limit `:146` | IMPLEMENTED+TESTED |
| CL-15 primary vet, emergency | `primary-vet.test.ts`, `ContactsPage.test.tsx:23` | IMPLEMENTED+TESTED |
| CL-16 tap actions | `maps.test.ts`, `ContactActions.test.tsx` | IMPLEMENTED+TESTED |
| CL-17 vet contact on records | `documents-vet.test.ts:116-236`, `RecordFormPage.test.tsx:536` | IMPLEMENTED+TESTED (R-11 note) |
| CL-18 matching contract | `match.test.ts` | DEVIATES (R-01 refinement), accepted (spec update) |
| CL-19 delete a contact | `scenarios/delete-primary.test.ts`, `ContactDetailPage.test.tsx:56` | IMPLEMENTED+TESTED |
| CL-20 rate limits, route throttle | `documents/handler.test.ts:180-300`, `contacts/handler.test.ts`, `api-stack.test.ts:903-906` | IMPLEMENTED+TESTED |
| CL-21 privacy, logs | `documents/log-hygiene.test.ts:131`, `contacts/log-hygiene.test.ts` | IMPLEMENTED+TESTED (storage inventory unchanged: confirm in T028 full run) |
| CL-22 registry, export, purge | export/purge tests | IMPLEMENTED+TESTED |
| CL-23 cross-account | `tests/acceptance/cross-account/registry.ts`, `cross-account-registry.test.ts`, `openapi-006.test.ts:1355+` | IMPLEMENTED+TESTED (dev run in T035) |
| CL-24 web structure | lazy routes `routes.test.tsx`, nav e2e `documents.spec.ts:638`; footer global (R-12b); Lighthouse `/app/documents` (T023) | IMPLEMENTED+TESTED (e2e pending) |
| CL-25 clocks, fixtures | injected clocks (`documents/clock.ts`), `tests/fixtures/documents/*` + README, EICAR helper only | IMPLEMENTED+TESTED |
| CL-26 concurrency | `VERSION_CONFLICT` tests, `ConflictDialog` tests | IMPLEMENTED+TESTED |

### NFRs

| NFR | Evidence | Status |
|---|---|---|
| NFR-001 | design (single-partition reads, EC BatchGet); timings are T029/T035 | PENDING (acceptance missing) |
| NFR-007 | bucket versioning and lifecycle unchanged (infra tests) | IMPLEMENTED+TESTED |
| NFR-009 | content sniffing, pdfjs hardening, no inline PDF, attachment downloads, existing CMK | IMPLEMENTED+TESTED (T032 review pending) |
| NFR-010 | ownership in every handler, cross-account registry, contract 404 check | IMPLEMENTED+TESTED (dev run T035) |
| NFR-011 | rate scopes + route throttle | IMPLEMENTED+TESTED |
| NFR-012 | scan reaction, scan gate widened only for clean writes, no address before `available` | IMPLEMENTED+TESTED (EICAR on dev: acceptance missing) |
| NFR-013 | IAM no JSON change (iam-precheck, iam-reconciliation), F-1..F-3 applied, F-4 → T032 | IMPLEMENTED (verified by review) |
| NFR-014 | log-hygiene tests | IMPLEMENTED+TESTED |
| NFR-017 | eu-west-1, existing CMK | IMPLEMENTED (verified by review) |
| NFR-019 / NFR-020 | edit routes, export, purges, noncurrent ≤ 30 days | IMPLEMENTED+TESTED |
| NFR-021 | metadata stripping tests, no new storage, no third-party script | IMPLEMENTED+TESTED |
| NFR-022 / NFR-024 | axe in component tests, 44 px, keyboard zoom, T025 visual pass at 320 px | IMPLEMENTED+TESTED (e2e axe pending) |
| NFR-023 | catalogues FR/EN, `i18n/check.test.ts` | IMPLEMENTED+TESTED |
| NFR-032 | contract test complete; **acceptance per story missing** | PARTIAL |
| NFR-034 | idempotent uploads, conditional commits, version checks, link races | IMPLEMENTED+TESTED |
| NFR-035 | staging deleted after processing, TTL, lifecycle | IMPLEMENTED+TESTED |

**Coverage**: 11/11 FRs IMPLEMENTED+TESTED at unit/contract/depth level (0 MISSING). 2 CL rows DEVIATES (accepted). US-level: acceptance layer missing for all 3 stories, e2e pending. NFR-001 pending, NFR-032 partial.

## Contract conformance

`tests/contract/openapi-006.test.ts` (passes) compares every component schema with the Zod schemas both ways, checks the query parameters, the issue codes, reasons, limits and rate scopes, the 003/005 additions (`vetContactId`, `RecordDocumentSummary`, `RecordView.vetContact`, `PetView.primaryVetContactId`, `document_rejected`), and the 16 routes against the two routers and the API stack (all authenticated, 404 documented, `If-Match`/`Idempotency-Key`, success statuses). The web clients use the shared schemas (`apps/web/src/api/{documents,contacts}.ts`). **Conformant.**

## Data model conformance

The keys match data-model.md (`USER#/DOC#`, `CONTACT#`, `PET#/PDOC#`, link pairs `LINK#REC#…#DOC#…` and the mirror, LSI1 `DOC#<sortDate>#<docId>`, `PDOC#<sortDate>#<docId>`, `CONTACT#<normalisedName>#<id>`). The (T002) amendments are applied and the R-13 fix is documented in 006-S (c2). There is no `Scan` in any non-test source of `services/api/src`. Reserved words go through `expectAllCommandsSafe` in the repository and handler tests. **Conformant.**

## Standards and IAM

- JWT authorizer on all 16 routes, with no public route (contract and API-stack tests). Ownership is checked in the handlers (user partition plus `loadOwnedPet`).
- No secrets in code. SES stays off. There is no new fixed-cost resource (R-14: no alarm, metric or KMS key).
- IAM: `iam-precheck.md` and `iam-reconciliation.md` conclude **no JSON change, and the owner does not need to run `apply-iam.sh`**. The CDK over-grants F-1 to F-3 are removed, and F-4 is deferred to T032. CI/CD is unchanged (OIDC only).

## Tasks

`[ ]` in tasks.md: T024 (its deliverable `iam-reconciliation.md` exists and F-1..F-3 are applied, so only the checkbox is missing), T028 (in progress), T029 (**not started: no file**), and T030 to T038 (later by design). No task was silently skipped apart from T029.

## Findings

- `[SEV: major] [US-042][US-043][US-058][NFR-032][SC-006-002/005/008]` The dev acceptance suites of T029 are missing → write `tests/acceptance/documents/{helpers,us-042,us-043}.acceptance.test.ts` and `tests/acceptance/contacts/us-058.acceptance.test.ts` as tasks.md T029 describes (reused users and pets, no pet deletion, `eicarBytes()`, `X-Amz-Expires=300`, tampered expiry 403, quota set/restore, `RUN_SLOW=1` expiry, timings) → `tests/acceptance/` (absent) → **owner: test-writer**
- `[SEV: major] [US-042][US-043][US-058][NFR-022][CHK-GATE-E2E]` The T028 e2e specs are not yet committed or run, and the full Playwright run is not recorded (shell nav and fixture changes, rule D17) → finish the run, write `docs/quality/006-documents-vet-contacts/e2e-full-run.md` → `tests/e2e/*.spec.ts` → **owner: test-writer**
- `[SEV: minor] [FR-116]` The e2e zoom tests are tagged `[FR-118]` instead of `[FR-116]` (`tests/e2e/document-viewer.spec.ts:195,228,260`) → retag → **owner: test-writer**
- `[SEV: minor] [FR-117] (CL-10)` The auto-link after "Upload and link" (`apps/web/src/records/components/RecordDocuments.tsx:99`) has no unit test at record level. Only e2e `record-documents.spec.ts:175` covers it → add a `RecordDetailPage.test.tsx` case (PUT sent once the document is available, nothing when rejected) → **owner: test-writer** (haiku)
- `[SEV: minor] [FR-176] (R-11)` Completing an appointment keeps the planned `vetContactId` even when the clinic text is changed in the completion form → follow-up task for a later slice: optional `vetContactId` on `CompleteAppointmentInput` plus the picker in the completion form → `packages/shared/src/api/records.ts:559`, `services/api/src/records/appointments.ts:463` → **owner: backend-developer, frontend-developer** (deferred, log as follow-up)
- `[SEV: minor] [CL-09][CL-11][CL-17][CL-18][CL-24][CL-05]` Spec text to align with the accepted decisions R-01, R-08, R-11, R-12a/b and the catalogue wording (`scan_error`, contacts empty state) → spec.md CL rows → **owner: se-architect** (orchestrator may apply)
- `[SEV: minor] [NFR-013]` The T024 checkbox is not ticked although its deliverable exists and its fixes are applied → `specs/006-documents-vet-contacts/tasks.md:103` → **owner: orchestrator (MAIN)**
- `[SEV: info] [NFR-013]` F-4 (`DeleteObjectVersion` on the 006 prefixes in pet-purge-worker) is decided in T032 → **owner: aws-iam-security-engineer**
- `[SEV: info] [NFR-032]` The global `docs/quality/traceability-matrix.md` gets the 006 section in T037 (technical-writer). This review's matrix above is its source.

## Return

```
VERDICT: CHANGES_REQUESTED
ITERATION: 1
COVERAGE: 11/11 FR IMPLEMENTED+TESTED (unit/contract/depth); US acceptance layer missing (3/3), e2e pending
CHECKS: typecheck (no error in apps/services/packages/infra; tests workspace timed out, inconclusive), lint (not run), tests (targeted 006 suites pass: 705 tests), synth (not run; R-14 reports pass)
```
