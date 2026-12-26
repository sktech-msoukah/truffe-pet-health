---
report_type: security-review
feature: 006-documents-vet-contacts
task: T032
generated: 2026-12-26
branch: 006-documents-vet-contacts
head: 64aba8c
agent: security-scanner (opus)
verdict: APPROVED_WITH_FINDINGS
critical_count: 0
high_count: 0
medium_count: 2
low_count: 6
info_count: 6
modifications_made: false
---

# 006 security review (T032)

Requirements: NFR-009, NFR-010, NFR-012, NFR-013, NFR-014, NFR-019, NFR-020, NFR-021, FR-116, FR-118, FR-119, FR-121, FR-174, FR-175.

## Verdict

**APPROVED WITH FINDINGS.** No Critical or High finding. T034 (PR and merge to dev) can go ahead.

- **M-1** is a design risk. The owner should accept it explicitly (or schedule an ADR for slice 011). It does not need a code change before merge.
- **M-2** should be fixed before the first prod release of 006. It is not needed for the dev merge.
- **F-4 decision**: keep the 30-day noncurrent expiry. Do **not** delete by version id on a user delete. Remove `s3:DeleteObjectVersion` on the two 006 prefixes from `pet-purge-worker` (L-1). The reasoning and the alternative are in section 3.

Scope: static review of the 006 code paths, the synthesized IAM and bucket policy (from `iam-reconciliation.md` and the CDK sources), and the shared schemas and web components. I ran `npm audit --omit=dev --json` read-only. I did not run tests, synth or a browser (a full Playwright run was in progress).

## 1. Checklist results

| Area | Result | Evidence |
|---|---|---|
| Presigned POST conditions | **Pass** | `documents/presign.ts` `createUploadPost`: key `documentS3Keys.staging(sub, docId)` built on the server (`docId = idFromKey(sub, …, Idempotency-Key#i)`, regex-validated `docSub`/`docId26`). `content-length-range` [size, size]. `eq $Content-Type` from the `DOCUMENT_DECLARED_MIMES` allowlist. 600 s expiry. No `tagging`, `acl`, SSE or `Content-Disposition` field. The SDK adds the `{bucket}` and exact `{key}` conditions. S3 refuses any extra form field that the policy does not cover, so a client cannot add `tagging` or `x-amz-meta-*`. `ScanGateDenyPutObjectWithTags` is a second guard. |
| POST reuse within 600 s | **Pass** | A second POST creates a new staging version, and that version is scanned on its own. The processor reads `VersionId` from the event, and the read gate checks the tag of the version it reads. An available or rejected document makes later versions go through `duplicate()`, which deletes that staging version. A forged "clean" `ScanCompleted` event fails closed, because the untagged version stays unreadable. |
| Scan gate | **Pass** | `malware-scan.ts` `scanGateStatements`. The read gate (`uploads/*`, `vault/*`, scanner-only exemption) is unchanged. So are the tag-forgery guards (tag writes and tagged puts, exempting scanner + doc-processor). The doc-processor exemption is widened only to `[photos/*, vault/*]`: `NotResource` deny, `RequestObjectTag/scan-status = clean` required, no tag delete. The doc-processor still cannot write or tag under `uploads/`, so it cannot forge a clean staging object. Every vault put is one `PutObjectCommand` with `Tagging: scan-status=clean` (`vault.ts` `putVault`). There is no `lib-storage` and no `CopyObject`. |
| S3 keys from client input | **Pass** | Every key comes from `documentS3Keys.*` with `sub` from the JWT, a server-generated `docId` or a path `docId` validated as `Id26` and read in the caller's partition, and `pages` from the stored item. The export `archivePath` uses the sanitised title, and `export-worker.ts` rejects `..` and anything that does not start with `files/`. See I-3 for one hardening suggestion. |
| Type by content | **Pass** | `sniff.ts` uses `file-type` on the first 4,100 bytes. The allowlist is JPEG, PNG, WebP, HEIC/HEIF and PDF. The declared type is never trusted. |
| PDF hardening | **Pass** | `pdf.ts`: `pdfjs-dist` **6.5.438**, so CVE-2024-4367 (fixed in 4.2.67) does not apply. v6 has no `eval` path at all. `enableXfa: false`, no scripting (a viewer-only feature that is not used), no worker thread, `useWorkerFetch: false`, bytes only (no URL, no network), `maxImageSize` 50 MP (pdfjs default -1 = unlimited), 20-page cap checked before rendering, canvas bounded to 1,600 px longest edge whatever the page box. Password → `password_protected`, parse error → `corrupted`. |
| Pixel and decompression bombs | **Pass with residual (M-2)** | Images: sharp header read, then `limitInputPixels` 50 MP. HEIC: `ispe` pre-check, then a re-check after decode. libheif runs as WASM (`libheif-js` 1.23.7), so an understated `ispe` can at most exhaust the WASM heap of that one invocation. PDF content streams (Flate) and vector-heavy pages have no time or memory budget, apart from the 120 s timeout and 2,048 MB of memory. See M-2. |
| Metadata stripping | **Pass** | `vault-image.ts` and `image.ts` decode to raw RGBA, then re-encode. `withMetadata` and `keepExif` are never called, so EXIF, GPS, XMP and ICC are dropped (sRGB conversion before raw). HEIC becomes JPEG. PDF renditions come from a canvas PNG re-encoded to WebP and carry no metadata. The PDF original is stored unchanged, by design (CL-06, architecture §9.4). See I-1. |
| GET headers | **Pass** | Download: `ResponseContentDisposition: attachment; filename*=UTF-8''…` (RFC 5987; control characters, quotes, `/`, `\` removed; at most 100 characters) and `ResponseContentType` = the stored type that was sniffed on the server. Both are inside the signature, so they cannot be stripped. Viewer pages and thumbnails are WebP written by the processor (`ContentType: image/webp`). No route can sign the PDF `original` without `attachment`. Staging content types come from the allowlist. No HTML or SVG can enter the bucket. |
| URL lifetimes | **Pass (L-6)** | POST 600 s, view and download 300 s. Thumbnails are signed at the quarter hour with 1,800 s validity, so 15 to 30 minutes remain. The spec says 15 minutes (R-08 deviation). |
| Log hygiene | **Pass with L-3** | Every `logger.*` call in `documents/`, `contacts/` and `doc-processor/vault.ts` logs ids, counts, sizes, outcomes and durations only. Contacts log no names, phones or emails. Errors that escape the doc-processor are logged by the Lambda runtime with the raw SDK message (L-3). |
| Rate limits | **Pass** | Upload: 30/h per account and 60/h per IP, plus a route throttle (rate 2, burst 5). Document writes: 300/h. Contact writes: 120/h. Reads use the stage throttle, and signing is local and cheap. |
| Idempotency | **Pass** | `idFromKey` gives deterministic ids. The replay check runs first, `Put attribute_not_exists(PK)` has a same-owner replay fallback, and link PUT and unlink DELETE are idempotent. Quota commits are conditional. |
| Contact link schemes | **Pass (L-2)** | Website: `http:`/`https:` with a host, checked on the server (`WebsiteSchema` `new URL`) and again in the web app (`SAFE_WEB`), so `javascript:` is refused twice. `TapAction` allowlists `tel: mailto: geo: maps: http: https:` and renders anything else as text. `tel:` uses the `phoneE164` that the server derived with libphonenumber. Maps queries go through `encodeURIComponent`. The web fallback opens with `noopener noreferrer`. `mailto:` is not encoded (L-2). |
| XSS (titles, notes, contacts) | **Pass** | There is no `dangerouslySetInnerHTML`, `innerHTML`, `iframe`, `embed` or `object` in `apps/web/src`. User text is rendered through React and `UserText`. Titles and notes are trimmed and have no control characters (shared Zod). The CSP is unchanged: `img-src` and `connect-src` add only the documents origin. |
| Cross-account | **Pass** | Documents and contacts live in `USER#<sub>`. Pet-scoped routes call `loadOwnedPet` (list `?petId`, links, update), and every client `petId` and `recordId` gets a `ConditionCheck ownerId = :sub`. `vetContactId` is looked up in the caller's partition (`records/vet-contact.ts`, 400 `contact_not_found`). The cross-account registry covers the 16 routes (13 with a foreign id, 3 self-only list checks) plus the foreign-id branches of `primary-vet` and the link PUT. |
| GDPR export and purge | **Pass** | Export: `Document.files` covers available originals only. `stagingVersionId`, `s3Key` and `thumbKey` are stripped (R-09). `VetContact` and the link items are exported. Account purge deletes **every version and delete marker** under `vault/<sub>/`, `uploads/<sub>/` and `photos/` (`purge-worker.ts`). Pet purge: unit `documents` plus the R-13 second pass. |
| IAM least privilege | **Pass (L-5)** | See `iam-reconciliation.md`: no wildcard actions and no `Scan`. Every role carries the boundary. api-records and api-contacts have no S3 or KMS grant. api-documents has no `PutObjectTagging`, `HeadObject` or `ListBucket`. The over-grants F-1 to F-3 remain (L-5), and F-4 is decided in section 3. |

## 2. Findings

### Medium

**M-1: the untrusted-file parser holds the privileged "write clean" right** (NFR-009, NFR-012) → **se-architect** (ADR), **cicd-github-actions-engineer** (patch cadence)

- **Where**: `doc-processor` (`truffe-pet-health-<env>-doc-processor-role`), `infra/lib/constructs/malware-scan.ts` (widened exemption), `infra/lib/constructs/pets.ts` (role grants).
- **Issue**: the same process runs four native or complex parsers on attacker-controlled bytes: `pdfjs-dist`, `@napi-rs/canvas` (Skia, native), `sharp`/libvips (native) and `heic-decode` (libheif in WASM). The same process also holds rights across all users:
  - `PutObject` + `PutObjectTagging` with `scan-status=clean` on **every** `vault/*` and `photos/*` key;
  - `GetObject` on every clean `uploads/*/docs/*`;
  - table-wide `UpdateItem`, `PutItem` and `ConditionCheckItem`.

  Warm Lambda environments are reused across invocations from different users.
- **Impact**: an RCE in any of these parsers (none is known today) would let one malicious upload replace other users' vault files with content tagged clean, which bypasses the scan gate. It would also let the attacker alter other users' `DOC#`, `PDOC#` and `NOTIF#` items and read other users' pending clean uploads. The attacker could stay in the warm container. The same model existed in 003 with sharp only. 006 adds pdfjs and Skia, which widens the attack surface.
- **Fix** (not blocking):
  1. Now: Dependabot security updates on `services/api` with these four packages grouped, and `check-bundles` failing on a known-vulnerable pinned version. Add a runbook line in T033: "patch within 7 days of an advisory".
  2. Slice 011 ADR: split rendering into a separate function with **no IAM data rights**. It would receive a presigned GET of the staging version and return renditions through presigned PUTs with tags fixed by the caller, or a payload. The privileged committer keeps the S3 and DynamoDB writes. Alternatively, process one invocation per environment by recycling the container on any parser error.
- **Owner decision needed**: accept for v1.0 (recommended), or schedule the split.

**M-2: no concurrency cap and no work budget on the doc-processor** (NFR-009, NFR-023, ADR-0016) → **aws-infrastructure-engineer**, **backend-developer**

- **Where**: `infra/lib/constructs/pets.ts` (doc-processor: 2,048 MB, 120 s, `retryAttempts: 2`, no `reservedConcurrentExecutions`; nothing in `infra/lib` reserves concurrency), and `doc-processor/vault.ts` `render()`, which has no time budget.
- **Issue**: a crafted PDF can be within the limits (≤ 10 MB, ≤ 20 pages, ≤ 50 MP images) and still be expensive: a Flate bomb in content streams, millions of path operators, or Type3 font recursion. It runs until the 120 s timeout or an OOM, and Lambda then retries it twice. One account can request 300 documents an hour (30 requests × 10 files). Rate limits are per account and per IP only. About 300 × 3 × 120 s × 2 GB is roughly 216,000 GB-s per hour per abusive account. dev and prod share **one account** (ADR-0016) and its regional concurrency pool, so a flood on dev could throttle prod APIs.
- **Fix before the prod release**:
  1. **aws-infrastructure-engineer**: set `reservedConcurrentExecutions` on the doc-processor, for example 10 in dev and 20 in prod, after checking the account concurrency quota (unreserved capacity must stay ≥ 100). Async invocations that are throttled are queued and retried for up to `maxEventAge` 6 h, so nothing is lost. Add an alarm on `Throttles`.
  2. **backend-developer**: add a wall-clock budget in `render()`: check `Date.now() - startedAt` before each page, and stop at about 75 s. Reject with a **non-retryable** outcome (`corrupted`, or a new `processing_failed` stored reason). That turns one expensive file into one bounded attempt instead of three timeouts. Unit test it with an injected clock.

### Low

**L-1: F-4, remove `DeleteObjectVersion` on the 006 prefixes from `pet-purge-worker`** (NFR-013, NFR-020) → **aws-infrastructure-engineer**

- Decided in section 3: keep "delete without version id, noncurrent versions expire in 30 days".
- Split the statement in `infra/lib/constructs/pets.ts` (about lines 299-305):

  ```ts
  allow(purgeFn, ['s3:DeleteObject', 's3:DeleteObjectVersion'], [
    documents.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`),
    documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/photos/*`),
  ]);
  // 006 documents unit: plain deletes; noncurrent versions expire by lifecycle (T032 F-4).
  allow(purgeFn, ['s3:DeleteObject'], [
    documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`),
    documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`),
  ]);
  ```

- Update `infra/test/constructs/pets.test.ts` (about lines 255-290) to assert that `vault/*` and `uploads/*/docs/*` carry `s3:DeleteObject` and **not** `s3:DeleteObjectVersion`. Keep the api-documents assertion "no `DeleteObjectVersion`".
- The doc-processor's `DeleteObjectVersion` on `uploads/*/docs/*` stays: CL-05 requires the permanent delete of the infected staging version.
- CDK-only. No `apply-iam.sh`.

**L-2: `mailto:` built from the unencoded email** (FR-175) → **backend-developer** (shared schema) + **frontend-developer**

- `ContactActions.tsx` uses `` href={`mailto:${email}`} ``. The `EMAIL` regex in `packages/shared/src/api/contacts.ts` allows `?`, `&`, `#` and `%`. For example, `a@b.com?subject=x&body=y` passes, so the owner's own mail client opens pre-filled with injected headers.
- Impact is low: it is the owner's own data, and the scheme is still `mailto:`.
- Fix: exclude `?&#%` from the `EMAIL` character classes (issue `invalid_email`), and build the href as `mailto:${encodeURI(email)}`. Add a unit test for the `?subject=` case.

**L-3: raw SDK error messages reach the doc-processor logs** (NFR-014, CL-21) → **backend-developer**

- `doc-processor/handler.ts` (and the 003 pattern in `pet-purge-worker.ts`) lets infrastructure errors escape to the Lambda runtime. The runtime logs `errorMessage`. An S3 `AccessDenied` message contains the object ARN: `uploads/<sub>/docs/<docId>` or `vault/<sub>/…`. These are pseudonymous ids rather than content, but CL-21 says "never S3 keys". The on-failure SQS message also carries the error message.
- Fix: in the handler, wrap `processDocumentScanned` (and `processScanned`). Log with `sanitizeError` (name, `$metadata.httpStatusCode`, AWS error `Code`, no message), then rethrow `new Error('DocumentProcessingFailed:' + code)`. Extend the T-log-hygiene test with a thrown `AccessDenied` carrying an ARN.

**L-4: loose error classification in `render()`** (FR-119) → **backend-developer**

- `vault.ts` maps any error whose message matches `/sharp|Input|VipsJpeg|webp|image/i` to `corrupted`. That rule is permanent and not retried.
- An infrastructure fault such as ENOMEM or "Cannot allocate memory for image" can therefore permanently reject a valid file. A file fault that does not match the regex is retried three times (see M-2).
- Fix: wrap each sharp call of an accepted file in its own `try/catch` that throws `DocFileError('corrupted')`, and remove the regex (R-10 already flagged it).

**L-5: CDK over-grants F-1 to F-3 still present** (NFR-013) → **aws-infrastructure-engineer**

- Apply `iam-reconciliation.md` section 6 as written:
  - F-1: `BatchWriteItem` on api-documents;
  - F-2: `BatchGetItem` on api-contacts;
  - F-3: `DeleteItem` on doc-processor.
- Add `not.toContain` assertions for each.

**L-6: thumbnail URLs live up to 30 minutes, while CL-09 says 15** (FR-121) → **se-architect** (spec text)

- The R-08 deviation is reasonable: browser caching, and at least 15 minutes left at any time. But CL-09 and the contract text still say 15 minutes.
- Either amend CL-09 to "signed at the quarter hour, valid 30 minutes from the rounded time (15 to 30 minutes left)", or use 900 s plus a refetch at the boundary.
- Risk is small: only thumbnails (256 px), and only for an address that leaked.

### Info

- **I-1: the PDF original keeps its embedded content.** The original PDF is stored unchanged (CL-06). It keeps document metadata, XMP, the EXIF/GPS of embedded JPEGs, JavaScript and attachments. It is served only to its owner, as `attachment`, and opens in the owner's own reader, so this is accepted for v1.0. **se-architect**: slice 014 (viewer grants FR-181 to FR-186) must decide whether shared viewers get the original or only the renditions. Renditions-only is recommended.
- **I-2: `npm audit --omit=dev`** finds 5 moderate and 0 high/critical. All 5 are in `archiver` → `archiver-utils`/`zip-stream` → `glob` (GHSA-3g3m-2fjr-6pw4) / `minimatch` (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). That chain is the 002 export worker, not 006. It is not exploitable because no glob pattern comes from users. **None of the 006 dependencies has an advisory**: `pdfjs-dist` 6.5.438, `@napi-rs/canvas` 1.2.1, `heic-decode` 2.1.0 / `libheif-js` 1.23.7, `sharp` ^0.35.6, `file-type` ^22.4.0, `@aws-sdk/s3-presigned-post` 3.1197.0, `libphonenumber-js` ^1.13.19. Leave this to the `/health-deps` workflow. Do not run `audit fix --omit=dev` (it prunes devDependencies).
- **I-3: export key trust.** `export-worker.ts` `fileRefs` trusts the item's `s3Key`, which only the server writes. As defence in depth, assert `key.startsWith(\`vault/${sub}/\`)` (or `photos/` for 003). **backend-developer**, optional.
- **I-4: titles in notifications.** `document_rejected` notifications keep the document title for 13 months (open point 8, privacy). Consider `params.title` → `docId` only, with the title resolved at read time while the document exists. Product decision.
- **I-5: credentials in website URLs.** `website` accepts `https://user:pass@host`. This is harmless, because it is the owner's own data opened in a new tab with `noreferrer`. Optionally refuse `u.username || u.password` in `WebsiteSchema`.
- **I-6: residual window after a user delete.** After `DELETE /v1/documents/{docId}`, noncurrent versions stay for 30 days plus up to about 2 days of lifecycle lag. No application role can read them: api-documents has `GetObject` only on current versions, nobody holds `GetObjectVersion` on `vault/*`, and maintainers are denied `kms:Decrypt` on the user-content key (ADR-0013). Only a break-glass admin who removes that Deny could restore one. This matches the NFR-020 backup model.

## 3. Decision on F-4: version-id deletes or the 30-day noncurrent expiry

**Recommendation: keep the 30-day noncurrent expiry for user document deletes and pet-purge document deletes. Do not grant `DeleteObjectVersion` or `ListBucketVersions` on `vault/*` to `api-documents`.** Apply L-1.

Reasons:

1. **It is the specified and required behaviour.** CL-11 says: "S3 versioning keeps a noncurrent copy for at most 30 days (lifecycle), inside the 35-day erasure limit (NFR-020)". NFR-020 and FR-024 model backups that "expire within 35 days". A noncurrent version is that backup.
2. **The noncurrent copy is not reachable through the product** (I-6). No app role holds `GetObjectVersion` on `vault/*`, the KMS key policy and the maintainer Deny block decryption in the console, and versions are not listed anywhere. "Permanently deleted" in the dialog (`documents.delete.body`) is true for the user: the document can never come back in the app, and it leaves the backups within the legal limit.
3. **Security trade-off: the noncurrent version is the only protection against a compromised or buggy internet-facing role.** `api-documents` is reachable from the internet and holds `DeleteObject` on **every** user's `vault/*` (the key is wildcard across users, and isolation relies on server-built keys). Today a bug or compromise in that role can only add delete markers, and the data can be recovered for 30 days. Granting it `DeleteObjectVersion`, plus the `ListBucketVersions` needed to find the version ids, would turn the same fault into **irreversible, cross-user destruction**. The same reasoning applies to the pet-purge worker for documents. That is why L-1 removes the unused right.
4. **Simplicity and robustness.** Version-id deletes need a listing (`ListObjectVersions` on `vault/<sub>/<docId>/` and the staging key), or storing every `VersionId` returned by the doc-processor's puts. They also need delete-marker handling and retries on partial results, inside the 20 s budget of the 006-N delete. All of that adds failure modes to a flow that must resume reliably.
5. **What stays permanent, as it should**: the CL-05 infected and error path (the doc-processor deletes the staging **version**), the processor's own staging clean-up (by `VersionId`), and the **account purge** (`purge-worker.ts` deletes every version and delete marker, FR-024 "permanently").

**Follow-ups of this decision** (no code beyond L-1):

- **technical-writer** (T033 runbook and the privacy notice): state that "Deleted documents are removed immediately from the app. Encrypted backup copies, unreadable by the app and by staff, expire within 30 days." Check that the Privacy Policy section on erasure says the same (NFR-019, NFR-020).
- **se-architect**: add one sentence to plan D9: "user and pet-purge document deletes are without `VersionId` by decision T032 F-4; the only version-id deletes are the processor's staging clean-up and the account purge".

**If the owner nevertheless wants immediate version erasure** (alternative, not recommended):

- `api-documents` and `pet-purge-worker` would get `s3:ListBucketVersions` with `StringLike s3:prefix = ["vault/*", "uploads/*"]` and `s3:DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*`. The boundary `S3Env` already allows `s3:ListBucket*` and `s3:DeleteObjectVersion`, so this would be CDK-only, with no `apply-iam.sh`.
- `storage.ts` would gain `deleteAllVersions(prefixes)`: paginated `ListObjectVersions`, then `DeleteObjects` with `{ Key, VersionId }` for versions **and** delete markers, throwing on any `Errors` entry. It would replace `deleteObjects` in `delete.ts` step 3 and in `pet-purge-unit.ts`.
- Tests: the delete step asserts that every `VersionId` is sent. The IAM tests flip the "no `DeleteObjectVersion`" assertion.
- Accepted cost: point 3 above.

## 4. Positive controls worth keeping

- Server-chosen, regex-validated keys everywhere. The presigned POST is pinned exactly (key, size, type). A forged scan event fails closed thanks to the per-version tag gate.
- The processor reads and deletes staging by event `VersionId`. Its commit is conditional on `ownerId` and `processing`, and it re-reads before any vault clean-up, so a duplicate never deletes an available document.
- Renditions are re-encoded from raw RGBA, so no metadata can survive. PDFs are never shown inline from S3, and downloads are `attachment` with RFC 5987 names.
- The link schemes are allowlisted twice (Zod on the server, `TapAction`/`SAFE_WEB` on the client). `tel:` comes from the server-side E.164 value.
- Ownership is checked on every route and every client-supplied `petId`, `recordId` and `contactId`, and the cross-account registry covers all 16 routes.
- Account purge deletes every version. The export strips internal keys and the version id.
- The EICAR test file is built only in memory (`eicarBytes()`). This review never writes the full string.

## 5. Routing summary

| ID | Severity | Owner agent | Before |
|---|---|---|---|
| M-1 | Medium | se-architect (ADR for slice 011), cicd-github-actions-engineer (Dependabot group, `check-bundles`) | owner decision; not blocking |
| M-2 | Medium | aws-infrastructure-engineer (reserved concurrency + throttle alarm), backend-developer (render budget) | prod release of 006 |
| L-1 | Low | aws-infrastructure-engineer | fix batch (with L-5) |
| L-2 | Low | backend-developer (shared `EMAIL`), frontend-developer (`mailto` href) | fix batch |
| L-3 | Low | backend-developer | fix batch |
| L-4 | Low | backend-developer | fix batch |
| L-5 | Low | aws-infrastructure-engineer | fix batch |
| L-6 | Low | se-architect | spec touch-up |
| I-1 to I-6 | Info | se-architect / backend-developer / technical-writer / product | backlog |

No file other than this report was created or modified. No AWS call was made.
