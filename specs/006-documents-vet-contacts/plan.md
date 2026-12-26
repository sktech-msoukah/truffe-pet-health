# Implementation Plan: Documents vault and vet contacts

**Branch**: `006-documents-vet-contacts` | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/006-documents-vet-contacts/spec.md`, architecture v1.1 (§5, §8.3, §9, §14, §15, §16, §17), global data model v1.8, ADR-0003, ADR-0009, ADR-0012, ADR-0013, ADR-0016, slices 000 to 005 as delivered, `iam/README.md` (size table of 2026-12-25), the 005 quality reports and orchestrator notes (R-01 to R-26).

> ## Owner decisions
>
> **No owner cost gate for 006.** The slice adds two HTTP Lambda functions (`api-documents`, `api-contacts`), 16 HTTP API routes, one EventBridge rule, new items in the existing main table and new objects in the existing documents bucket, all pay per use. It **reuses** the existing user-content KMS key (ADR-0013, already in the baseline at USD 1 per env per month), the existing ClamAV scanner and queue, the existing `doc-processor` function and its `pets-failed` failure queue, and the existing bucket lifecycle (Standard-IA after 30 days, uploads expiry 31 days). It creates **no** KMS key, GuardDuty, NAT gateway, VPC endpoint, WAF, alarm, custom metric, queue, schedule, state machine, table, index or provisioned capacity. Estimated extra cost: **≈ USD 0.01-0.02 per month for dev**, ≈ USD 0.03-0.05 for prod month 1, ≈ USD 0.40-0.75 for prod month 12 (table below). The free tier is expired; only the always-free offers count, shared by dev and prod (ADR-0016).
>
> **No IAM JSON change expected** (section "IAM impact"; T006 confirms before code, T024 after synth). The owner does not need to run `apply-iam.sh` for 006 unless T006 or T024 finds a gap.
>
> **Acceptance cost (informational)**: the 006 suites delete **no pet** (0 Step Functions executions from 006). Each run uploads ≈ 15 small files (≈ 3 MB in total; ≈ 60 scanner invocations including the skips of the processor's own vault objects, inside the Lambda always-free tier).
>
> **Not a 006 decision: SES (OQ-1).** 006 sends no email.

## Summary

Owners upload documents (JPEG, PNG, HEIC, WebP, PDF; 10 MB, 20 pages, 10 files per action) to a private vault, for one or more pets or for the account. Each file is checked by the 000 ClamAV scanner, then validated by its real content, sanitised (images re-encoded without metadata, HEIC to JPEG) and rendered into page images for the in-app viewer (zoom, page navigation); the original can be downloaded through a 5-minute address. A per-account quota (500 MB by default) is committed atomically when a document becomes available. Documents and health records are linked both ways; deleting either keeps the other. Vet contacts (clinic, vet, phone, email, address, website, notes, emergency flag) are managed in their own screens, a primary vet is set per pet, contacts give tap-to-call, tap-to-email and open-in-maps actions, and records and appointments can select a contact. A pure name-matching helper and a create-after-confirmation service are delivered for the AI import of 007.

New runtime pieces: `api-documents` (10 routes), `api-contacts` (6 routes), the vault branch of `doc-processor` and the rule `scan-completed-documents`, the pet-purge unit `documents`. Changed code: `api-records` (contact picker, documents in the view, link removal on record delete), `api-pets` (primary vet in the view), the scan-gate bucket policy (doc-processor exemption widened to `vault/*`), the registry (`Document.files`).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js 22, ESM (unchanged).
**Primary dependencies (new, to be installed by the orchestrator, versions pinned after a Context7 check)**:
- `services/api`: `pdfjs-dist` (legacy Node build; PDF open, password detection, page count, page rendering; `isEvalSupported: false`, no scripting; a version with the CVE-2024-4367 fix or later) and `@napi-rs/canvas` (canvas for pdf.js, prebuilt `linux-arm64-gnu` binary, no system dependency). Both are bundled like `sharp` (003): `nodeModules` of `doc-processor`, installed for `--os=linux --cpu=arm64`. `heic-decode` (WebAssembly libheif; the prebuilt `sharp` binaries do not decode HEVC-based HEIC) (new); `file-type` is already a dependency (003). T009 confirms the HEIC path in Context7. `@aws-sdk/s3-presigned-post` and `@aws-sdk/s3-request-presigner` are already used by 003.
- `packages/shared`: `libphonenumber-js` (metadata `min`; phone parsing and E.164, CL-14). Loaded on the web only in the contacts and record-form chunks.
- dev only (`tests`, `services/api` tests): `pdf-lib` (test-time PDF fixtures, CL-25).
No form, viewer, zoom or upload library on the web: the design system, native `<input type="file">`, `XMLHttpRequest` upload progress, CSS-class zoom steps and TanStack Query cover it. Executors check every API in Context7 first (constitution III).
**Storage**: DynamoDB main table, existing keys and indexes only: user partition `DOC#` (LSI1 `DOC#<sortDate>#<docId>`), `CONTACT#` (LSI1 `CONTACT#<normName>#<contactId>`), `COUNTERS`; pet partition `PDOC#`, `LINK#REC#…`/`LINK#DOC#…`, `META`, `REC#`. No new table, index, capacity, stream or TTL setting. S3 documents bucket: new key families `uploads/<sub>/docs/<docId>` (staging) and `vault/<sub>/<docId>/{original,pages/<n>.webp,thumb.webp}`. See [data-model.md](./data-model.md).
**Testing**: Vitest per workspace (+ `aws-sdk-client-mock`, injected clocks, `expectAllCommandsSafe` on every repository and handler test), CDK assertions (grants, rule, bucket policy), Playwright (mocked network, axe, 320 px, mobile viewport for tap links, FR and EN), Lighthouse CI, opt-in dev acceptance (`RUN_ACCEPTANCE=1`, real S3 + scanner; `RUN_SLOW=1` for the 5-minute expiry wait).
**Target Platform**: AWS eu-west-1; browsers per NFR-024.
**Performance goals**: list, view, download, contacts ≤ 400 ms p95 warm; upload request ≤ 800 ms p95 (NFR-001). Processing of a 3-page PDF ≤ 15 s warm (render 1,600 px pages). Viewer CLS ≤ 0.1.
**Constraints**:
- Dev DynamoDB stays inside the 25/25 provisioned free tier (no capacity change).
- Boundary headroom is 60 (dev) / 95 (prod) characters: **no boundary change is planned** (T006 confirms).
- No `Scan`. No new browser storage. CSP unchanged (the documents bucket origin is already in `img-src` and `connect-src`, `infra/lib/csp.ts`). No inline style attributes.
- Every wait has a timeout (upload polling ≤ 3 min, acceptance polls ≤ 3 min per document, GSI reads ≤ 10 s). Acceptance deletes no pet.
- The full EICAR string never appears in the repository (`eicarBytes()` helper only).
- Never touch `*-prod-*` resources.

**Scale/scope**: 2 new Lambda functions per env, 16 routes, 1 rule, changes to `doc-processor`, `api-records`, `api-pets`, the bucket policy, about 8 web routes and 25 components.

### AWS Architecture Impact (factory default stack, see the `aws-stack-standards` skill)

**Requirements covered**: FR-114 to FR-121, FR-174 to FR-176 (FR-176 import matching as the CL-18 contract); US-042, US-043, US-058 (+ re-runs of US-022, US-024/US-028, US-010, US-011); NFR-001, 007, 009, 010, 011, 012, 013, 014, 017, 019, 020, 021, 022, 023, 024, 032, 034, 035.

**API Gateway (HTTP API)** `truffe-pet-health-<env>-api`, JWT authorizer unchanged. Routes of [contracts/openapi.yaml](./contracts/openapi.yaml), all on the JWT authorizer, none public:

| Route | Lambda |
|---|---|
| `GET /v1/documents` | `api-documents` |
| `POST /v1/documents/uploads` (route throttle rate 2 / burst 5) | `api-documents` |
| `GET /v1/documents/usage` | `api-documents` |
| `GET` / `PATCH` / `DELETE /v1/documents/{docId}` | `api-documents` |
| `GET /v1/documents/{docId}/view` | `api-documents` |
| `GET /v1/documents/{docId}/download` | `api-documents` |
| `PUT` / `DELETE /v1/pets/{petId}/records/{recordId}/documents/{docId}` | `api-documents` |
| `GET` / `POST /v1/contacts` | `api-contacts` |
| `GET` / `PATCH` / `DELETE /v1/contacts/{contactId}` | `api-contacts` |
| `PUT /v1/pets/{petId}/primary-vet` | `api-contacts` |

Changed 005/003 contracts (additive): record create/patch of `vaccination`, `antiparasitic`, `medication`, `visit` accept optional `vetContactId` (patch: nullable); `RecordView.documents` items become `RecordDocumentSummary` (fields optional except `docId`, so 005 fixtures with `[]` stay valid); `RecordView.vetContact` optional; `PetView.primaryVetContactId` optional; notification type `document_rejected` (the type enum is open since 004).

**Lambda** (all through `AppFunction`: Node 22, arm64, explicit log group 30 d, boundary, active tracing like the other API functions):

| Function | Stack | Memory / timeout | Trigger | Grants (least privilege) |
|---|---|---|---|---|
| `truffe-pet-health-<env>-api-documents` (new) | Api | 512 MB / 10 s | HTTP API | main: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` on the table and `index/LSI1`; S3 documents: `PutObject` on `uploads/*/docs/*` (presigned POST signer), `GetObject` on `vault/*` (presigned GETs), `DeleteObject` on `vault/*` and `uploads/*/docs/*`; KMS user-content key `GenerateDataKey`, `Decrypt` with `kms:ViaService = s3.eu-west-1.amazonaws.com`; SSM `GetParameter` on `api/cursor-hmac-key` and `api/email-hmac-key`. No SES, no Cognito, no `PutObjectTagging` |
| `truffe-pet-health-<env>-api-contacts` (new) | Api | 512 MB / 10 s | HTTP API | main: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` on the table, `index/LSI1` (contacts by name), `index/GSI1` (pets of the owner, primary-vet clean-up); SSM `api/email-hmac-key`. No S3, KMS, SES, Cognito |
| `doc-processor` (003, changed) | Workflows | **2,048 MB / 120 s** (was 1,536 / 60), ephemeral 1,024 MB | EventBridge `scan-completed-photos` (003) + **`scan-completed-documents`** (new), sync crop invoke (003) | + main `PutItem`, `DeleteItem`, `ConditionCheckItem` (table; documents commit transaction, notifications); + S3 `GetObject`, `GetObjectVersion`, `DeleteObject`, `DeleteObjectVersion` on `uploads/*/docs/*`; `PutObject`, `PutObjectTagging` (tag key `scan-status` only) and `DeleteObject` on `vault/*`; KMS unchanged (already `GenerateDataKey` + `Decrypt` via S3) |
| `pet-purge-worker` (003, changed) | Workflows | unchanged | unchanged | + S3 `DeleteObject`, `DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*` (deterministic keys, no listing); main table actions unchanged (already `Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`; T006 checks `ConditionCheckItem`/`PutItem` needs of the unit) |
| `api-records` (005, changed code) | Api | unchanged | unchanged | unchanged expected: `BatchGetItem` (documents, contacts), `Query` on the table (`LINK#REC#`), `DeleteItem`, `UpdateItem` are in the 005 grant (T006 confirms against the 005 action list) |
| `api-pets` (003, changed code) | Api | unchanged | unchanged | unchanged (reads `primaryVetContactId` from `META`) |
| `export-worker`, `purge-worker` (002) | Workflows | unchanged | unchanged | unchanged (already `GetObject` on `vault/*/original`, prefix purge of `vault/<sub>/`, `uploads/<sub>/`) |

**EventBridge**: new env rule `truffe-pet-health-<env>-scan-completed-documents` (`EnvScopedRule`, pattern `source truffe.av`, `detail-type ScanCompleted`, `detail.env`, `detail.bucket` = the env's documents bucket, `detail.key` wildcard `uploads/*/docs/*`), target `doc-processor` (retry 2 / 1 h, DLQ `pets-failed`). Rules are free; scanner events are already published for every upload.

**S3** documents bucket (Data stack): no new bucket, no lifecycle change (uploads expire after 31 days, vault Standard-IA after 30 days for objects ≥ 128 KB, noncurrent versions 30 days, abort multipart 1 day already exist). **Bucket policy**: the doc-processor narrowing statements of 000 L-2 (`ScanGateDocProcessorTagOnlyUnderPhotos`, `…TagMustBeClean`, `…NoTagDelete`) are widened from `photos/*` to `photos/*` **and** `vault/*` (D3); the read gate and the tag-forgery guard are unchanged. The S3 notification for `vault/` stays (defence in depth; the scanner skips the already-tagged vault objects, R-3).

**DynamoDB**: no table, index or capacity change. First writers of `Document`, `PetDocumentLink`, `RecordDocumentLink`, `VetContact`, `UserCounters.storageBytesUsed`/`contactsCount`, `Pet.primaryVetContactId`; `HealthRecord` gains `vetContactId`, `docLinkCount`. Dev capacity per action in data-model §4.

**CloudWatch**: no new alarm, no new custom metric (EMF) name. Free widgets on the existing dashboard: `api-documents` and `api-contacts` p95 latency and errors, a Logs Insights widget on `DocumentProcessed { outcome }`. Structured log outcomes: `DocumentUploadRequested { files, bytes }`, `DocumentProcessed { outcome, pages, sizeBytes, durationMs }`, `DocumentDeleted { step }`, `ContactWritten { op, outcome }`: ids and counts only.

**KMS**: no new key and no key-policy change. The existing `DenyDataKeyUseOutsideEnvRoles` statement already admits every role of the env by prefix (`TruffePetHealth-<Env>-*`, `truffe-pet-health-<env>-*`), and the key delegates to IAM; the new and changed roles get explicit `kms:ViaService = s3` statements (feature map: "KMS grants").

**Cognito, SES, SQS, Step Functions, Scheduler**: no change.

**IAM impact** (owner: aws-iam-security-engineer, T006 before, T024 after synth):
- **Boundary**: no change expected. `S3Env` (`s3:GetObject*`, `s3:PutObject*`, `s3:DeleteObject`, `s3:DeleteObjectVersion` on `truffe-pet-health-<env>-*`), `KmsViaService` (s3), `DdbItems` (table and indexes of the env), `SsmConfig`, `Logs`, `NoResourceLevel` (X-Ray) cover `api-documents`, `api-contacts` and the new `doc-processor` and `pet-purge-worker` statements. T006 confirms `s3:PutObjectTagging` is matched by `s3:PutObject*` and that no new action is needed for `@aws-sdk/s3-presigned-post` (signing is local; the upload itself is authorised as `PutObject` of the signer role).
- **CFN execution policies**: no change expected. Part 1 `LambdaEnvFunctions` covers the two functions, their permissions and the changed `doc-processor` configuration; part 2 covers the new EventBridge rule and its target; the bucket policy update is `s3:PutBucketPolicy` on the env's documents bucket (already used by 000); HTTP API routes and integrations are covered by the 000-005 API statements. T006 checks each against the part that holds it.
- **Deploy role (dev)**: no change (the new smoke test calls the routes without a token and expects 401).
- **Maintainer policies**: no change expected. Read-only already covers `/aws/lambda/truffe-pet-health-<env>-*` and has **no** `kms:Decrypt` on the user-content keys, so documents stay unreadable in the console (staff "Never" rule, ADR-0013). The dev acceptance quota scenario needs `dynamodb:UpdateItem` on the dev main table for the operator session ("dev data fixes"); T006 confirms it is in the operator policy, else T029 falls back to unit + mocked e2e for that scenario (no policy change for a test convenience).
- **Bucket policy** (resource policy, CDK, Data stack): widened doc-processor exemption (D3) reviewed by T006 (design) and T024 (synthesised template), with the scan-gate tests of 000 (T041 of 000) extended.
- Size table and changelog in `iam/README.md` (T024, even when nothing changes: "re-measured, unchanged").

**CI/CD impact**:
- `infra/scripts/check-bundles.mjs`: `REQUIRED_MARKERS` gains `'-api-documents': ['documents.hooks-registered']`, `'-api-contacts': ['contacts.hooks-registered']`, `'-pet-purge-worker': ['documents.pet-purge-unit']`; the bundle import list includes the two new functions (T023).
- `doc-processor` bundling: `nodeModules: ['sharp', 'pdfjs-dist', '@napi-rs/canvas']`, arm64 binaries; the CI synth job must produce the arm64 `@napi-rs/canvas` binary like sharp (T022 and T023 check it in `cdk.out`).
- `lighthouserc.json` adds `/app/documents` (mocked).
- `tests/smoke/documents.smoke.test.ts`: `GET /v1/documents` and `GET /v1/contacts` without a token → 401.
- The new acceptance suites run in the existing acceptance step.

**Stack deviations**: none. Architecture §5 lists `api-documents`, `api-contacts`, `scan-result` and `doc-processor` for these contexts; 006 merges `scan-result` into `doc-processor`'s vault branch (D2, recorded as an amendment note in T008, not a stack deviation).

## Cost impact (owner constraint)

Prices: eu-west-1 list prices, 2026-12, to verify. Volumes per NFR-008: dev ≈ 20 users, a few hundred MB; prod month 1 ≈ 200 MAU, ≈ 300 documents (≈ 0.6 GB); prod month 12 ≈ 2,000 MAU, 50 GB of documents (NFR-008), ≈ 2,000 new documents per month (≈ 4 objects each with renditions), ≈ 300 contacts created per month.

| Item added by 006 | Always-free / pricing | dev | prod month 1 | prod month 12 |
|---|---|---|---|---|
| Lambda `api-documents`, `api-contacts` (≈ 100-200 ms × 512 MB) | 1 M requests + 400,000 GB-s/month always free, shared; then USD 0.20/M and USD 0.0000133/GB-s (arm64) | 0 | 0 | 0 |
| Lambda `doc-processor` vault work (≈ 5-20 s × 2 GB per document) | same | 0 | 0 | 0 (≈ 40-80 k GB-s; if the shared 400 k GB-s is exceeded together with the scanner: ≤ USD 1.10, see "Future cost triggers") |
| Scanner invocations: real scans of uploads (already budgeted in architecture §14) + quick skips of the processor's own vault objects (≈ 4 per document) | same | 0 | 0 | 0 (≈ 2-3 k GB-s) |
| API Gateway HTTP API (vault, viewer, contacts) | USD 1.11/M, no always-free | ≈ 0.005 | ≈ 0.01 | ≈ 0.05-0.10 |
| DynamoDB (documents, links, contacts, counters) | dev inside 25/25 provisioned; prod on-demand (USD 0.705/M writes, 0.1415/M reads, to verify) | 0 | < 0.01 | ≈ 0.02-0.05 |
| S3 storage: originals (already in the architecture §14 line "50 GB, Standard to IA") + **renditions** (≈ +20-30 %, WebP, mostly < 128 KB so they stay in Standard) | Standard USD 0.023/GB-month, Standard-IA 0.0125 | < 0.01 | ≈ 0.01-0.02 | ≈ 0.25-0.35 |
| S3 requests: POST/PUT ≈ 6 per document (USD 0.005/1,000), GET (USD 0.0004/1,000), lifecycle transitions to IA (USD 0.01/1,000), IA retrieval (USD 0.01/GB) | | < 0.01 | < 0.01 | ≈ 0.07-0.10 |
| KMS requests on the existing key (S3 Bucket Keys on) | USD 0.03/10,000 requests | < 0.01 | < 0.01 | ≈ 0.01 |
| EventBridge custom events (`ScanCompleted`, already emitted per upload) | USD 1.00/M | 0 | 0 | ≈ 0.01 |
| CloudWatch Logs (2 new log groups, 30 d) | 5 GB ingestion free per account, then USD 0.57/GB | < 0.01 | < 0.01 | ≈ 0.01-0.02 |
| X-Ray (active tracing per request, like the other API functions) | 100,000 traces/month free, then USD 5/M | 0 | 0 | ≈ 0.01 |
| **Total added** | | **≈ USD 0.01-0.02** | **≈ USD 0.03-0.05** | **≈ USD 0.40-0.75** |

**OWNER COST GATES: none.** Items considered and avoided: a second KMS CMK for documents (≈ USD 1/month per env): **not created**, the existing user-content key is reused; GuardDuty Malware Protection: **not used** (ClamAV of 000); a NAT gateway or VPC endpoints: **not needed** (Lambdas outside a VPC); a dedicated `documents-failed` queue or a DLQ alarm: **not created** (reuse `pets-failed`, no consumer, no alarm; failures are visible as `processing_failed` documents and in the logs); CloudWatch custom metrics: **none** (log-based widgets).

NFR-031 still holds (architecture §14 with 004 and 005: dev ≈ USD 2.5-3.5, prod month 12 ≈ USD 19-28, against USD 20 and 60). **Future cost triggers** (no decision now): (1) at month-12 volume the scanner (≈ 160 k GB-s) + other functions (≈ 100-200 k) + the PDF rendering of 006 (≈ 40-80 k) may pass the shared 400 k GB-s Lambda allowance: ≤ USD 1.10/month in prod, to watch in the cost report of 011; (2) storage beyond the 50 GB of NFR-008 grows linearly (≈ USD 0.015/GB-month blended).

### Design decisions recorded for 006

| # | Decision | Rationale |
|---|---|---|
| D1 | **Two HTTP Lambdas**, `api-documents` (10 routes) and `api-contacts` (6 routes), per architecture §5 (one role per context), with `@middy/http-router` and the `route()` options of 002 to 005. The record-link routes live under `/v1/pets/{petId}/records/{recordId}/documents/{docId}` but in `api-documents` (the documents context owns links and holds the S3/KMS grants; `api-records` stays without S3 or KMS). | least privilege: only `api-documents` signs S3 URLs; `api-contacts` has no S3 or KMS at all |
| D2 | **`scan-result` merged into `doc-processor`** (vault branch `doc-processor/vault.ts`), dispatched by key family like the photo branch: one function reacts to `ScanCompleted`, rejects infected or errored files, validates, sanitises, renders and commits. | one worker, one reserved role (`doc-processor-role`) already named in the scan gate; no extra function, rule target or failure queue |
| D3 | **Staging then vault** (003 photo pattern): the browser uploads to `uploads/<sub>/docs/<docId>`; the processor writes `vault/<sub>/<docId>/{original,pages/<n>.webp,thumb.webp}` with `scan-status=clean` from the scanned staging object, then deletes the staging version. The scan gate's doc-processor exemption is widened from `photos/*` to `photos/*` + `vault/*`, still clean-only and without tag deletes. No app role other than `doc-processor` may put objects under `vault/` (only `doc-processor` has the grant). | the vault only ever holds scanned, validated, sanitised files; abandoned uploads expire with the existing `uploads/` lifecycle (NFR-035, FR-134); the export and purge code of 002 already target `vault/<sub>/<docId>/original` |
| D4 | **Server-side page renditions** (`pdfjs-dist` + `@napi-rs/canvas` → `sharp` WebP) instead of a PDF engine in the browser. | no PDF.js worker or user-content parsing in the browser (CSP and CVE surface), the same pipeline 007 needs for its page images, CLS-safe page sizes, smaller downloads on 4G |
| D5 | **Exact-size presigned POST**: `content-length-range` pinned to the declared size, `Content-Type` pinned, exact key, 10-minute expiry, no tag or ACL fields. | the fast quota refusal is accurate; a client cannot upload more than it declared; tags cannot be forged (scan gate) |
| D6 | **Quota committed at availability** (global model §9 "Counters with limits"): fast refusal at the request, atomic `ADD storageBytesUsed` with `≤ quota − size` in the availability transaction, rejection `quota_exceeded` on failure. | no reservation leak from abandoned uploads; two racing uploads never exceed the quota |
| D7 | **Derived, not stored**: `processing_failed` (a `processing` item older than 15 minutes), `primaryForPetIds` on a contact (from the pets), `linkedRecords` of a document (from the link items), `vetContact` on a record (resolved at read). | 005 D6 principle; nothing to reconcile, no background job |
| D8 | **Links are pet-partition pairs** (`LINK#REC#…#DOC#…` + mirror) with counters `HealthRecord.docLinkCount` and `Document.linkCount` (≤ 20 each) updated in the same transaction; a link write never bumps the record's `version`. Linking auto-attaches the record's pet to the document. | AP-26 of the global model; bounded fan-out; no false FR-213 conflicts; the pet's documents list stays consistent with its records |
| D9 | **Delete with a `deleting` state** and resumable steps (links → `PDOC#` → S3 objects → item + usage) on retry; purges finish `deleting` documents. | an S3 or network failure never leaves orphan files without an item (erasure, NFR-020) and needs no reconciler job |
| D10 | **Primary vet on the pet** (`Pet.primaryVetContactId`), written by `api-contacts` with `ownerId = :sub AND #status = :active` and **without** a pet `version` bump; the contact view derives `primaryForPetIds`. `VetContact.primaryForPetIds` of the v1.8 example is dropped. | one source of truth, one per pet by construction; no conflict with the 003 pet edit form |
| D11 | **Vet contact on records**: `vetContactId` plus the free texts filled by the picker; the record view resolves the contact at read. A deleted contact leaves the texts. | the record history never depends on a mutable contact; echinococcus rules of 005 keep working on the texts |
| D12 | **Pure matching helper** `matchVetContact` and an exported `createContact` service for 007; no automatic contact creation in 006. | FR-176 "created only after confirmation"; 007 can test against stable rules |
| D13 | **Phone numbers** through `libphonenumber-js` (possible-number check, default region = the owner's home country, E.164 for `tel:`), in `packages/shared` (web and API use the same rule). | library-first (constitution III); avoids a hand-written, country-blind regex |
| D14 | **Maps link by platform** (`maps://`, `geo:`, OpenStreetMap web) opened only on tap; no embedded map, no third-party script. | NFR-021 (no third-party plugin), CSP unchanged |
| D15 | **Viewer zoom by discrete CSS classes** (100/150/200/300 %) with keyboard shortcuts; native pinch zoom not blocked. | no inline styles (CSP), no zoom library, WCAG keyboard operation |
| D16 | **Short-lived addresses** (5 min) fetched on demand and kept in memory only; thumbnails 1,800 s with quarter-hour rounded signing (at least 15 min left, cacheable) (updated after review, 2026-12-26), R-08. | FR-121; 003 D11 precedent |
| D17 | **Explicit registration** in `sideEffects: false` bundles: `documents/handler.ts` calls `registerDocumentHooks()` and `initRateLimitDeps()`; `contacts/handler.ts` calls `registerContactHooks()` and `initRateLimitDeps()`; `pets/pet-purge-worker.ts` calls `registerDocumentPurgeUnit()` (the 003 `registerPetPurgeUnit` API). `check-bundles` asserts a marker per registration. | 004/005 lesson (bare side-effect imports were tree-shaken) |
| D18 | **Handlers take one argument** (or `(event, context)`); clocks injected through module setters (presign clock included). | 004 lesson |
| D19 | **Reserved words**: `expectAllCommandsSafe(ddbMock)` in every 006 repository, handler and processor test. 006 attribute names that are or may be reserved: `status`, `reason`, `title`, `pages`, `size`, `name`, `type`, `version`, `count`, `ownerId` (by convention), `email`, `phone`, `address`, `notes`, `emergency`. Every expression uses `#placeholders`. | 003-005 lesson |
| D20 | **Acceptance data reuse**: the 005 main user and its pets "Rex"/"Mina" (found or created by fixed name, never deleted), user B for cross-account; documents and contacts created per run and deleted at the end of each suite; quota scenario by setting and restoring `COUNTERS.storageBytesUsed` through the operator session (T006 confirms the permission); the 5-minute expiry wait only with `RUN_SLOW=1`. | Cognito sign-up caps, no Step Functions executions, short runs |
| D21 | **Every grant a code path needs is asserted by a CDK test** (`api-documents`, `api-contacts`, `doc-processor`, `pet-purge-worker`, `api-records` read paths), and T024 reconciles the synthesized roles against the code paths listed in data-model §3. | 005 R-1/R-9/R-24: mocked unit tests never catch `AccessDenied` |
| D22 | **New response fields on 003/005 schemas are optional** (`RecordView.vetContact`, `PetView.primaryVetContactId`, `RecordDocumentSummary` fields except `docId`); the shared e2e fixtures get default handlers for `/v1/documents*` and `/v1/contacts*` in the same task that adds the client calls (T014). | 004 lesson "required new fields break older fixtures" |
| D23 | **Shell change** (nav "Documents", "Vets") runs the **full** Playwright suite locally before the PR (T028). | 004 lesson |
| D24 | **Staging key family `uploads/<sub>/docs/<docId>`**; architecture §8.3 is amended so that 007 uses `uploads/<sub>/imports/<importId>/<fileId>` (its rule must not match `docs/` or `photos/`). | three disjoint key families, three disjoint `ScanCompleted` rules |
| D25 | **Processing takeover about 150 s, writes fenced by `processingStartedAt`** (updated after review, 2026-12-26), code-review MAJOR-1 (replaces the 5-minute takeover of the edge cases). A second processor attempt takes over a `processing` item only once it is older than about 150 s. Every processor write is conditioned on the `processingStartedAt` the attempt wrote, so a superseded attempt cannot commit or delete. Implemented by another agent (doc-processor vault branch). | a stalled attempt is retried sooner, and two attempts never both commit the same document |
| D26 | **Encrypted files classified by the consumer** (updated after dev run, 2026-12-26, R-17). The scanner keeps `AlertEncrypted yes` and publishes `status: infected` with `signature: Heuristics.Encrypted.*` (000 PFR-009, contract unchanged). The shared helper `scanRejectionKind` (`packages/shared/src/events/scan-completed.ts`) classifies it; the vault branch maps `Heuristics.Encrypted.PDF` → `password_protected`, other `Heuristics.Encrypted.*` → `unsupported_format`, other `infected` → `infected`. The scanner emits no scan metric for encrypted verdicts (no new custom metric without owner approval; FU6-10), so the informational infected alarm stays meaningful. No CDK, IAM, rule or tag-guard change. | FR-119 becomes reachable on the deployed path without opening the scan gate; photos (003) unchanged, imports (007) reuse the helper |

## Constitution Check

_GATE: must pass before Phase 0 research. Re-checked after Phase 1 design._

- [x] Every FR/US/NFR in spec.md is mapped to tasks and tests (Principle IX): tasks.md "Traceability" maps 11 FRs, 3 USs, 4 re-run scenarios and 19 NFRs.
- [x] Default AWS serverless stack (Principle X): HTTP API, Lambda, DynamoDB, S3, EventBridge, CDK. No deviation. Merging `scan-result` into `doc-processor` refines architecture §5 (amendment note, T008).
- [x] OIDC-only delivery; `iam/` JSON updated for every new permission (Principle XI): T006 (pre-check) and T024 (post-synth reconciliation, size table, changelog). No new boundary or CFN permission is expected.
- [x] Authorizer + in-handler authorization on every route; Zod at boundaries: 16 routes on the JWT authorizer, session guard, user-partition scoping, `loadOwnedPet` on pet-scoped routes; strict schemas in `packages/shared/src/api/{documents,contacts}.ts`.
- [x] No `Scan`; keys match data-model.md: GetItem, BatchGetItem, Query (base, LSI1, GSI1), TransactWrite and BatchWrite only.
- [x] Types/schemas in `packages/shared` (Principle II); strict TypeScript (Principle V).
- [x] Pay-per-use, no idle fixed cost, Budgets per env (Principle X): ≈ USD 0.01-0.75 per env per month; no new fixed-cost resource (existing KMS key reused).
- [x] Naming `truffe-pet-health-<env>-<name>` and mandatory tags: `api-documents`, `api-contacts`, `scan-completed-documents` and their log groups follow the 000 helpers.
- [x] Accessibility (Principle XIV): keyboard viewer and zoom, focus-trapped dialogs (delete, conflict, upload), status and emergency badges with icon + text, usage as text + meter, 44 px tap actions, 320 px layouts, axe in component tests and Playwright, DISC-1.
- [x] Prod only by owner dispatch: unchanged.
- [x] Security baseline not weakened: no public route, no new secret, presigned URLs ≤ 5 min (thumbnails 1,800 s from the quarter hour, D16), scan gate kept and only widened for the clean-tag writer, no document or contact data in logs, PDFs never rendered by the browser from user content.

Post-design re-check: PASS (no violation, Complexity Tracking empty).

## Project Structure

### Documentation (this feature)

```text
specs/006-documents-vet-contacts/
├── spec.md
├── plan.md                    # this file
├── data-model.md
├── contracts/openapi.yaml
├── tasks.md
└── checklists/requirements.md
```

### Source Code (repository root; new files marked +, changed files marked ~)

```text
packages/shared/src/
├── model/keys.ts                          ~ ID_SCOPES document/contact, documentS3Keys (staging, original, page, thumb), parseDocumentStagingKey, sortDate rule, DATA_REGISTRY Document.files
├── documents/limits.ts                    + accepted types, sizes, counts, pages, pixels, storageQuotaBytes default (CONFIG#app), link limits, rate scopes
├── documents/doc-types.ts                 + DOCUMENT_TYPES (FR-115) and label keys
├── documents/reasons.ts                   + rejection reasons and their catalogue keys
├── documents/filename.ts                  + download file name sanitiser (RFC 5987)
├── contacts/limits.ts                     + text maxima, 100 contacts, rate scopes
├── contacts/phone.ts                      + parsePhone (libphonenumber-js), toE164 (FR-174)
├── contacts/maps.ts                       + mapsHref(address, platform) (FR-175)
├── contacts/match.ts                      + matchVetContact (FR-176, CL-18)
├── api/documents.ts                       + Zod mirrors (upload request/response, list, view, patch, links, usage, viewer URLs)
├── api/contacts.ts                        + Zod mirrors (create, patch, view, list, primary vet)
├── api/records.ts                         ~ vetContactId on 4 categories, RecordDocumentSummary, vetContact view (optional)
├── api/pets.ts                            ~ PetView.primaryVetContactId (optional)
├── api/notifications.ts                   ~ known type document_rejected
└── i18n/{fr,en}/{documents,contacts}.json + namespaces; ~ records.json, notifications.json, errors.json, common.json

services/api/src/
├── documents/handler.ts                   + router (10 routes), registerDocumentHooks(), initRateLimitDeps()
├── documents/repository.ts                + Document, PDOC, link items; keys, LSI1, versions, ddb-errors mapping
├── documents/uploads.ts                   + POST /uploads: limits, pets, quota fast refusal, pending items, presigned POSTs (D5)
├── documents/presign.ts                   + presigned POST/GET builders with injected clock (5 min; thumbnails 1,800 s from the quarter hour)
├── documents/list.ts                      + vault list, pet list, ids batch, signed cursor, thumbnails
├── documents/view.ts                      + metadata view, linkedRecords, derived processing_failed
├── documents/update.ts                    + PATCH (title, type, date, pets with unlink, notes)
├── documents/links.ts                     + link/unlink (D8), unlinkAllForRecord (used by api-records), unlinkAllForDocument
├── documents/delete.ts                    + resumable delete (D9)
├── documents/usage.ts                     + usage read, quota from app-config
├── documents/pet-purge-unit.ts            + registerDocumentPurgeUnit() (FR-055)
├── documents/rate-limits.ts               + documents-upload-sub/-ip, documents-write-sub
├── doc-processor/handler.ts               ~ dispatch photo vs vault key family
├── doc-processor/vault.ts                 + scan reaction, state machine, commit transaction, rejection + notification
├── doc-processor/sniff.ts                 + real type detection (file-type)
├── doc-processor/pdf.ts                   + pdf.js open, password/corrupt detection, page count, page render
├── doc-processor/vault-image.ts           + sanitise by format, HEIC → JPEG, display/thumb renditions (reuses image.ts)
├── contacts/handler.ts                    + router (6 routes), registerContactHooks(), initRateLimitDeps()
├── contacts/repository.ts                 + VetContact, COUNTERS.contactsCount, LSI1 name key
├── contacts/service.ts                    + create (exported for 007), patch, delete, list, get
├── contacts/primary-vet.ts                + set/clear Pet.primaryVetContactId (D10)
├── contacts/view.ts                       + view with primaryForPetIds, phoneE164
├── contacts/rate-limits.ts                + contacts-write-sub
├── records/create.ts, update.ts           ~ vetContactId check (contact_not_found)
├── records/view.ts                        ~ documents (AP-26 + BatchGet DOC), vetContact resolution
├── records/delete.ts                      ~ unlinkAllForRecord before the record delete
├── pets/view.ts                           ~ primaryVetContactId
├── pets/pet-purge-worker.ts               ~ registerDocumentPurgeUnit() at load
└── platform/app-config.ts                 ~ storageQuotaBytes

apps/web/src/
├── api/{documents,contacts}.ts            + TanStack Query hooks (If-Match, Idempotency-Key, 409 handling, polling with timeout)
├── documents/routes.ts                    + lazy routes
├── documents/DocumentsPage.tsx            + vault list, filters, usage meter, empty states
├── documents/UploadDialog.tsx             + file picking, client checks, shared metadata, per-file titles, XHR progress, polling
├── documents/DocumentViewerPage.tsx       + pages, zoom, page navigation, download, metadata edit, linked records, delete
├── documents/components/*                 + DocumentCard, DocumentStatus, PageImage, ZoomControls, DeleteDocumentDialog, LinkedRecordsList, DocumentPicker
├── contacts/routes.ts                     + lazy routes
├── contacts/ContactsPage.tsx              + list (emergency first), empty state
├── contacts/ContactFormPage.tsx           + fields, validation, primary-for pets, emergency
├── contacts/ContactDetailPage.tsx         + tap actions, primary-for pets, delete
├── contacts/components/*                  + ContactActions (tel/mailto/maps), ContactCard, VetContactPicker, EmergencyBadge
├── records/RecordDetailPage.tsx           ~ Documents section (link, upload and link, unlink), vet contact card
├── records/forms/*                        ~ VetContactPicker in vaccination, antiparasitic, medication, visit, appointment fields
├── pets/PetProfilePage.tsx                ~ Documents section, Primary vet card
├── app/routes.tsx, app/Layout.tsx         ~ nav "Documents", "Vets"
├── components/ui/{UsageMeter,FilePicker,ProgressList,TapAction}.tsx + design system (props only)
└── styles/{documents,contacts}.css        + page styles (tokens, minmax(0, 1fr) grids, zoom step classes)

infra/
├── lib/stacks/api-stack.ts                ~ api-documents + api-contacts, 16 routes, upload route throttle, grants
├── lib/constructs/pets.ts                 ~ doc-processor sizing, nodeModules, grants; scan-completed-documents rule; pet-purge-worker grants
├── lib/constructs/malware-scan.ts         ~ doc-processor exemption widened to vault/* (scanGateStatements)
├── lib/stacks/observability-stack.ts      ~ widgets (no alarm)
├── scripts/check-bundles.mjs              ~ markers and bundle list
└── test/**                                ~ assertions: routes, grants per role, rule pattern, bucket policy, no S3/KMS on api-contacts

iam/README.md                              ~ changelog + size table re-measured (no policy change expected)
lighthouserc.json                          ~ /app/documents
tests/
├── fixtures/documents/                    + password-protected.pdf, sample.heic, README.md
├── contract/openapi-006.test.ts           + Zod <-> OpenAPI, routers <-> contract
├── acceptance/cross-account/registry.ts   ~ + 16 routes and the 005 record branches
├── acceptance/documents/*.acceptance.test.ts + US-042, US-043, helpers (upload, poll, cleanup)
├── acceptance/contacts/us-058.acceptance.test.ts + US-058
├── smoke/documents.smoke.test.ts          + 401 without token
└── e2e/{documents,document-viewer,record-documents,contacts}.spec.ts + mocked UI flows, axe, 320 px; ~ fixtures (default handlers)
docs/architecture/{architecture,data-model}.md ~ §5, §8.3, §9, §17 amendments; global data model v1.9 (T002)
docs/runbooks/documents.md                 + quota change, stuck processing, rejection reasons, resume a deletion, scanner skip load
```

### Configuration (`infra/config`)

No new `EnvConfig` key. `api-documents` gets `MAIN_TABLE_NAME`, `DOCUMENTS_BUCKET`, `APP_ENV`, `CURSOR_HMAC_KEY_PARAM`, `EMAIL_HMAC_KEY_PARAM`, `POWERTOOLS_*`; `api-contacts` gets `MAIN_TABLE_NAME`, `APP_ENV`, `EMAIL_HMAC_KEY_PARAM`, `POWERTOOLS_*`. Constants in code: presigned POST 10 min, GET 5 min, thumbnails 1,800 s from the quarter hour, upload polling 3 min, `processing` takeover about 150 s with fenced writes (D25) (updated after review, 2026-12-26), `processing_failed` display after 15 min, rejected TTL 7 days, pending TTL 1 day, page render 1,600 px, image display 2,048 px, thumbnail 256 px, WebP quality 80, list page 50 (max 100), 20 links per record and per document, 10 pets per document, 100 contacts.

### Stack outputs

`DocumentsApiFunctionName`, `ContactsApiFunctionName` (Api) for the runbook and the acceptance helpers.

## Changes to slices 000 to 005 (all additive, recorded for the reviewers)

| Area | Change | Why |
|---|---|---|
| `malware-scan.ts` scan gate | doc-processor exemption `photos/*` → `photos/*` + `vault/*` (clean tag only, no tag delete) | D3 |
| `pets.ts` (doc-processor) | 2,048 MB / 120 s, `pdfjs-dist` + `@napi-rs/canvas` bundled, documents grants, rule `scan-completed-documents` | D2, D4 |
| `pets.ts` (pet-purge-worker) | S3 delete on `vault/*`, `uploads/*/docs/*` | CL-12 |
| `doc-processor/handler.ts` | key-family dispatch | D2 |
| `pet-purge-worker.ts` | `registerDocumentPurgeUnit()` | D17, FR-055 |
| `records/*` | `vetContactId`, `documents` filled, `vetContact` view, link removal on delete | CL-10, CL-17 |
| `pets/view.ts`, `api/pets.ts` | `primaryVetContactId` | CL-15 |
| `keys.ts`, registry | id scopes, S3 key builders, `Document.files` | CL-22, D24 |
| `platform/app-config.ts` | `storageQuotaBytes` | CL-08 |
| `apps/web` shell | nav "Documents", "Vets" | CL-24, D23 |
| `apps/web` records and pets | documents section, contact picker, primary vet card | CL-10, CL-15, CL-17 |
| `tests/e2e/fixtures` | default handlers for the new routes | D22 |

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R-1 | `pdfjs-dist` + `@napi-rs/canvas` on Lambda arm64 (native binary, fonts, memory) | T009 proves rendering with the arm64 binary in the bundle (`check-bundles` loads the module), standard fonts and CMaps bundled; memory 2,048 MB; fallback: render with a lower longest edge (1,200 px) or a page cap per invocation; the decision is recorded in T009's result |
| R-2 | A malicious PDF exploits the renderer | `isEvalSupported: false`, scripting disabled, files are scanned first, the processor role can only read staging and write `vault/*`; pinned version with the CVE-2024-4367 fix; timeout 120 s; no browser-side PDF parsing (D4) |
| R-3 | The processor's own vault writes (≈ 4 objects per document) reach the scanner queue as quick skips, and on dev (max concurrency 2) can delay the next real scan by seconds | the scanner skips tagged objects before loading definitions; measured in the dev run (T035); if it matters, a later change can drop the `vault/` notification (all vault objects are written clean by the processor only) through an ADR-0009 amendment |
| R-4 | Scanner cold start (20-40 s) makes the upload feel stuck | explicit "Checking the file" state, polling up to 3 minutes, then "will appear when ready"; SC-006-002 measures it |
| R-5 | Quota counter drift (crash between S3 and the item, purge paths) | single writer per transition with conditional transactions; delete releases in the same transaction as the item delete; depth test SC-006-006; runbook recount procedure (Query `DOC#` + sum) |
| R-6 | The shell change (two nav entries) breaks older e2e specs | default fixture handlers (T014), full Playwright run before the PR (T028) |
| R-7 | The acceptance quota scenario needs a direct counter write on dev | operator "dev data fixes" permission confirmed in T006; fallback to unit + mocked e2e without any IAM change |
| R-8 | `libphonenumber-js` adds weight to the web bundle | metadata `min`, loaded only in the contacts and record-form chunks; Lighthouse budget |

## Complexity Tracking

Empty: no constitution violation.

## Open questions for the owner (also in the return message)

**Owner gate (existing, not decided by 006)**

- **OQ-1**: SES sender. Not used by 006.

**Cost decisions**: none (top of this file and "Cost impact").

**Non-blocking product questions (defaults applied, change later without re-design)**

- **OQ-2**: HEIC/HEIF photos are stored and downloaded as JPEG after sanitising (browsers other than Safari cannot show HEIC). Alternative: keep a HEIC copy (would bypass metadata stripping or need an encoder).
- **OQ-3**: each file of an upload action becomes one document; shared type, date, pets and notes are applied to all, titles are per file. Alternative: combine several images into one multi-page document.
- **OQ-4**: the quota counts the stored originals only (renditions, pet photos and pending uploads do not count).
- **OQ-5**: the quota is changed by an operator through the runbook (`CONFIG#app.storageQuotaBytes`), like the 003 limits; no back-office screen in 006.
- **OQ-6**: rejected documents stay visible with their reason for 7 days, then disappear.
- **OQ-7**: the document date is optional and cannot be in the future; without it, documents sort by upload date.
- **OQ-8**: "Open in maps" opens Apple Maps on iOS, the default maps app on Android (`geo:`), and OpenStreetMap on computers.
- **OQ-9**: phone numbers are accepted when they are "possible" numbers (lenient), with the home country as the default region; numbers are dialled in international format.
- **OQ-10**: limits: 100 contacts per account, 10 pets per document, 20 linked documents per record and 20 linked records per document.
- **OQ-11**: download and viewer addresses are valid 5 minutes; list thumbnails 1,800 s, signed at the quarter hour (D16) (updated after review, 2026-12-26).
- **OQ-12**: a rejected or infected document gives an in-app notification only (no email).
- **OQ-13**: deleting a contact keeps the vet and clinic names on records as text; the pets lose that primary vet.
- **OQ-14**: medication courses can pick a contact as prescriber (in addition to vaccinations, antiparasitics, visits and appointments).
- **OQ-15**: a PDF that opens without a password (owner password only) is accepted; only PDFs that need a password to open are rejected.
- **OQ-16**: document deletions are not written to the audit table (NFR-014's "deletions" are account deletions, as in 002 and 005); they are logged with ids only.

**Blocking product questions**: none.
