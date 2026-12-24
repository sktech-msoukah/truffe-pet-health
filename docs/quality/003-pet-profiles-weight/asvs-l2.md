# 003 pet profiles and weight: security review, ASVS 4.0 L2 (T040)

Task T040 [NFR-009] [NFR-010] [NFR-012] [NFR-013]. Reviewer: aws-iam-security-engineer. Date: 2026-12-24.
Branch `003-pet-profiles-weight`, waves 1-4 committed. This was a static review only: no code changes and no AWS calls.
The IAM reconciliation is in `iam-reconciliation.md` and is not repeated here.

Scope: `services/api/src/pets/*`, `services/api/src/doc-processor/*`, `apps/web/src/pets/*`, `apps/web/src/api/pets.ts`,
`infra/lib/constructs/pets.ts`, `infra/lib/constructs/malware-scan.ts` (scan gate), `infra/lib/constructs/buckets.ts`,
`infra/lib/stacks/api-stack.ts` (api-pets), `infra/lib/csp.ts`, `packages/shared/src/pets/photo.ts`,
`packages/shared/src/events/scan-completed.ts`, `services/api/src/platform/{ownership,logger}.ts`.

Note: tasks.md names the output `security-review.md`. The orchestrator asked for `asvs-l2.md`, so this file is the T040 deliverable.

## Verdict

**APPROVED.** There are no Critical, High or Medium findings: 0 Critical, 0 High, 0 Medium, 3 Low and 4 Info. The Low items harden defence in depth. None of them blocks the merge (T042), and they can go in a follow-up fix or wait for slice 004.

## V12 Files and resources

| Req | Requirement | Result | Evidence |
|---|---|---|---|
| 12.1.1 | Large files rejected | PASS | Schema `sizeBytes` int ≥ 1 plus `isPhotoSizeAllowed` (413) `photo-routes.ts:114`. The POST policy has `content-length-range` 1..10 MB `photo-routes.ts:99-102`, so S3 enforces the limit even if a client lies about `sizeBytes` |
| 12.1.2 | Compressed files checked for decompression bombs | PASS | Pixel cap of 50 MP before decoding. Header-only `metadata()` then `limitInputPixels` `image.ts:113-115`. HEIC: `ispe` pre-check plus a post-decode check `image.ts:101-106` (see L-3/I-3) |
| 12.1.3 | Per-user quota, no flood of uploads | PASS | Rate limits of 20/h per account and 60/h per IP `photo-routes.ts:46-49`. One current photo per pet. Staging objects expire after 31 days and noncurrent versions after 1 day (`buckets.ts:84-89`) |
| 12.2.1 | Type checked by content | PASS | `file-type` magic-byte sniffing against an allow-list. The declared type and the filename are never used `image.ts:67-71`, `decode` `image.ts:96-98`. The declared Content-Type is only pinned in the POST policy |
| 12.3.1 | User filename not used by the file system | PASS | Keys are built by the server only (`uploads/<sub>/photos/<petId>/<photoId ULID>`). Every segment is validated `shared/pets/photo.ts:60-84`. The POST policy key is exact (the library adds `{key: Key}` because the key has no `${filename}`) |
| 12.3.2 | Path traversal through file metadata | PASS | Segments are a GUID or a 26-character Crockford id (`checkSub`/`checkId`), so `/` and `..` are impossible. `parseStagingKey` is anchored `shared/pets/photo.ts:91-106` |
| 12.3.3-12.3.6 | RFI / SSRF / command execution / templating through files | N/A | No user-supplied URL or file name reaches a fetch, shell or template |
| 12.4.1 | Stored outside the web root, limited permissions | PASS | Private documents bucket (BPA, BucketOwnerEnforced, TLS 1.2, SSE-KMS CMK) `buckets.ts:157-197`. There is no CloudFront path for user content. Short-lived presigned GETs only `photo-urls.ts:37-42` |
| 12.4.2 | Untrusted files scanned by antivirus | PASS | ClamAV on `uploads/`. The scan gate denies `GetObject[Version]` unless `scan-status=clean`, with only the scanner exempt (doc-processor is **not** exempt) `malware-scan.ts:222-232`. Non-clean verdicts are rejected and deleted `photo.ts:289-295`. See L-1 (version pinning) |
| 12.5.1 | Only allowed file types served | PASS | Only the WebP renditions under `photos/` are served. They are re-encoded by sharp and stored with `ContentType: image/webp` `photo.ts:72-81`. The staging original is never served |
| 12.5.2 | Uploaded files never executed as HTML/JS | PASS | Re-encoded WebP with a server-set content type. CSP `img-src` / `connect-src` are limited to the documents origin `csp.ts:29,31`. See I-1 |
| 12.6.1 | SSRF allow-list | N/A | No server-side fetch of user URLs |
| (task) | Metadata stripped | PASS | Decoded to raw RGBA, then WebP without `withMetadata`/`keepExif`, so EXIF, GPS and ICC are dropped `image.ts:5-9`, `image.ts:150-174`. HEIC goes through raw RGBA |
| (task) | Presigned POST conditions | PASS | Built with `@aws-sdk/s3-presigned-post` `photo-routes.ts:90-104`: an exact `bucket` and `key` (added by the library), `eq $Content-Type`, `content-length-range` 1..10 MB, 600 s expiry. No `tagging`, `acl` or `success_action_*` fields, so any extra form field fails the policy. Tagged PUTs are also denied by the bucket policy `malware-scan.ts:241-251`. SSE-KMS is the bucket default |

## V4 Access control

| Req | Requirement | Result | Evidence |
|---|---|---|---|
| 4.1.1 | Enforced server-side | PASS | Every route calls `loadOwnedPet(sub, petId)`, a strongly consistent read that is never cached `ownership.ts:30-50`. `sub` comes from the JWT authorizer only |
| 4.1.2 | Attributes not user-controllable | PASS | `ownerId` comes from `auth.sub` and is never read from the body. Bodies use `strictObject` |
| 4.1.3 | Least privilege | PASS | Literal ARNs per function `api-stack.ts:757-818` and `pets.ts:154-173`. Details in `iam-reconciliation.md` |
| 4.1.5 | Fail securely, no existence oracle | PASS | A missing pet, another owner's pet and a pet being deleted all return the same 404 `ownership.ts:43-45`. Failed conditions map to 404 through `metaFailure`/`weightConflict` (`identification.ts:105-108`, `weights.ts:302-305`) |
| 4.2.1 | IDOR: `petId` | PASS | The ownership guard runs before any read or write. Write conditions repeat `ownerId = :sub` (`photo-routes.ts:256`, `weights.ts:238,328,395,406`, `photo.ts:137,238,390`) |
| 4.2.1 | IDOR: `photoId` | PASS | Upload status: the key is `PET#<petId>`/photo upload, and the code checks owned pet plus `item.ownerId === sub` and the TTL `photo-routes.ts:159-169`. URLs are only returned for the pet's current `photoId` `photo-routes.ts:170-173`. Crop: `pet.photoId === body.photoId` `photo-routes.ts:219`, re-checked in doc-processor (`ownerId`, `active`, `photoId`, `photoRev` condition) `photo.ts:362-390` |
| 4.2.1 | IDOR: `weightId` | PASS | The key is `PET#<petId>`/`WEIGHT#<weightId>`, so a weightId cannot reach another pet's partition. Update and delete conditions include `ownerId = :sub` `weights.ts:324-328,394-395`. The list queries LSI1 on the owned pet's PK only after the guard `weights.ts:150-152` |
| 4.2.1 | Identification check | PASS | The GSI1 query is on `USER#<sub>`, and the BatchGet result is filtered on `ownerId === sub`, so other users' pets cannot be enumerated `identification.ts:70-96` |
| 4.2.2 | CSRF | PASS | Bearer JWT in a header, no cookie auth |
| (task) | `ScanCompleted` consumer trusts only its own env, bucket and key | PASS | The EventBridge rule filters on source, detail-type, env, the exact bucket name and the key wildcard `pets.ts:176-198`. The handler then re-checks with Zod (bucket-env coherence included), `env === APP_ENV`, `bucket === DOCUMENTS_BUCKET` and the anchored `parseStagingKey` `doc-processor/handler.ts:35-53`. The key's sub must equal the upload item's `ownerId` `photo.ts:279-283`. A forged `clean` event cannot cause an unscanned read because of the read gate. The `photo-crop` branch is unreachable from EventBridge (no top-level `kind` in the envelope) and is strictly validated `handler.ts:11-33` |
| (task) | Reserved role tag-write exemption used only for `scan-status` on `photos/*` | PASS (effective), see L-2 | The identity policy allows `PutObject`/`PutObjectTagging` only on `photos/*`, with `ForAllValues:StringEquals s3:RequestObjectTagKeys = [scan-status]` `pets.ts:161-167`. The code writes `scan-status=clean` on renditions only `photo.ts:70-81`. The role cannot tag `uploads/` or `vault/` because it has no identity allow there. The bucket-policy exemption is broader (`*`) |

## V8 Data protection

| Req | Requirement | Result | Evidence |
|---|---|---|---|
| 8.1.1 | Sensitive data not cached server-side | PASS | API responses use `no-store` (platform). Photo GETs use `private, max-age=900` (browser only) `photo-urls.ts:16` |
| 8.2.2 | Browser storage holds no sensitive data | PASS, see I-4 | Pet form drafts in `sessionStorage` (changed fields only), cleared on success and unmount `useFormDraft.ts:2-3`. Nothing goes in `localStorage` (test `PetFormPage.test.tsx:224`) |
| 8.3.1 | Sensitive data in the body or headers, not the URL | PASS | Identification numbers travel in POST/PUT bodies (identification-check is a POST). URLs carry ids only |
| 8.3.4 / 7.1.1 | Logs without PII | PASS, see L-3 | Pet and photo logs carry ids, outcomes, counts and error names only (`photo-routes.ts:209,280`, `photo.ts:91-93,206-212`, `deletion.ts:48-53`, `pet-purge-worker.ts:231-237`, `hooks.ts:33-40`, `weights.ts:252,344,414`). The request event is never logged, and `redactPii` masks `body`/`ip`/`email`/… `logger.ts:31-66` |
| 8.3.7 | Encrypted at rest | PASS | Documents use the SSE-KMS CMK (Bucket Key). Use is restricted to `kms:ViaService s3` `pets.ts:173`, `api-stack.ts:791-797`. `pets-failed` uses SSE-SQS with TLS enforced `pets.ts:123-128` |
| 8.3.8 | Deletion | PASS | Pet purge state machine (S3 prefixes, all versions) `pets.ts:230-242`. Uploads: lifecycle of 31 days plus 1 day noncurrent |

## Other chapters touched

| Req | Result | Evidence |
|---|---|---|
| V5.1.3/5.1.4 input validation, structured | PASS | Shared Zod schemas (`strictObject`) for path, query and body. `CropSchema` bounds 0..1, and `cropRect` clamps again `image.ts:131-147` |
| V11.1.4 anti-automation | PASS | Per-sub and per-IP limits on photo upload, create and weight. Throttled API Gateway route |
| V13.1.3 / 13.2.1 API | PASS | Unknown method returns 405 and unknown path 404 through the router. `If-Match` is required on updates (`common.ts:25-34`) |
| V1.4 / V14 config | PASS | One reserved role name per sensitive function. Async failure goes to the `pets-failed` DLQ. Step Functions logs at ERROR level without execution data `pets.ts:336-340` |

## Findings

| ID | Sev | ASVS | Location | Finding | Recommendation | Owner |
|---|---|---|---|---|---|---|
| L-1 | Low | 12.4.2 | `services/api/src/doc-processor/photo.ts:200-204` (`readObject`), `handler.ts:54` | The staging object is read and deleted without the `VersionId` of the scanned version (`detail.versionId` is validated but dropped). A second POST to the same key within the 600 s policy validity creates a newer version. The read gate stops any unscanned read (untagged versions return AccessDenied), but the attempt then fails, is retried and lands in `pets-failed`, and the earlier event may process the later version. | Pass `detail.versionId` into `processScanned`, then `GetObject`/`DeleteObject` with `VersionId`. Alternatively, ignore events whose version is not the latest. | backend-developer |
| L-2 | Low | 4.1.3, 1.4.4 | `infra/lib/constructs/malware-scan.ts:233-251` | The bucket-policy exemption of `doc-processor-role` from `ScanGateDenyObjectTagWrites` and `ScanGateDenyPutObjectWithTags` covers `objects/*`, including `uploads/` and `vault/`, for any tag key and value. Today only the identity policy (`pets.ts:161-167`) limits it to `photos/*` and `scan-status`. A future identity grant (for example on `vault/` in slice 004) would silently let this role forge `scan-status=clean` on scanned prefixes. | Split each Deny into two statements: the scanner stays exempt on `*`, and doc-processor is exempt only on `photos/*`. Also add `StringEquals s3:RequestObjectTag/scan-status = clean` to the identity statement `pets.ts:162-167`. Add a test asserting doc-processor is denied tag writes on `uploads/*`. | aws-infrastructure-engineer (with aws-iam-security-engineer) |
| L-3 | Low | 7.1.1, 8.3.4 | `services/api/src/platform/logger.ts:31-66` | The PII redaction list has no pet-domain keys: `name`, `confirmName`, `number`, `identificationNumber`, `microchip`, `passportNumber`, `notes`. No current log statement leaks them (verified). The list is only the safety net, and it does not cover the data that 003 adds. | Add those keys (normalised) to `PII_LOG_KEYS`, plus a test. | backend-developer |
| I-1 | Info | 12.5.2 | `services/api/src/pets/photo-urls.ts:37-42` | Presigned GETs do not pin `ResponseContentType`. S3 serves the stored `image/webp` without `X-Content-Type-Options`. This is harmless because the content is re-encoded WebP written only by doc-processor. | Optional: add `ResponseContentType: 'image/webp'` (it does not change the cacheability of the URL). | backend-developer |
| I-2 | Info | 4.1.3 | `iam/cdk/app-permissions-boundary-*.json` (Sid `Events`), `handler.ts:35-54` | A principal in the account that has a `events:PutEvents` identity grant for `truffe.*` (today only the scanner) could forge an `infected` ScanCompleted and reject a pending upload. This is denial of service only. A forged `clean` is neutralised by the read gate. | None now. Keep the PutEvents identity grants limited to the scanner. | aws-iam-security-engineer |
| I-3 | Info | 12.1.2 | `services/api/src/doc-processor/image.ts:74-87,101-106` | The HEIC pre-check scans the raw bytes for `ispe`. A crafted file could understate its dimensions and pass the pre-check, and the post-decode check fires only after the allocation. The impact is bounded: 10 MB input, 1,536 MB / 60 s Lambda, 20 uploads/h per account, and it only affects the attacker's own upload. | Optional: rely on the libheif security limits, or reject when the HEIC primary-item `ispe` cannot be parsed structurally. | backend-developer |
| I-4 | Info | 8.2.2 | `apps/web/src/pets/PetFormPage.tsx:250-258` | The pet form draft in `sessionStorage` can hold an identification number until the form is submitted or left (survives a reload). This is the platform pattern from 002 and is tab-scoped. | Optional: mark the identification number as `sensitive` in `useFormDraft`, and confirm sign-out clears `sessionStorage`. | frontend-developer |

## Requirements traced

- NFR-009 (V12/V4): PASS. NFR-010 (ownership 404, IDOR): PASS. NFR-012 (scan before use): PASS, with L-1 to harden. NFR-013 (least privilege): PASS, with L-2 to harden. NFR-014 (audit and logs without PII): PASS, with L-3 to harden.
