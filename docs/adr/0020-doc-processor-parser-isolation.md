# 0020. Doc-processor parser isolation: accept the shared process for the MVP, split the renderer in v1.1

- **Status**: Proposed (aws-iam-security-engineer, 2027-01-01, spec 011 T010). It becomes Accepted when the owner signs the risk acceptance below (plan OA-10). Not a stack deviation: option A adds one Lambda function and no new service.
- **Date**: 2027-01-01
- **Requirements**: NFR-009, NFR-012 (primary); NFR-013, NFR-016, NFR-020 (context)
- **Closes**: 006 security review **M-1** (FU6-04), 007 security review **SEC-007-05** (FU7-10), spec 011 **CL-28**, open question **OQ-14**
- **Related**: ADR-0009 (ClamAV scan gate), ADR-0013 (user-content KMS key), ADR-0016 (one account for dev and prod), ADR-0019 (import chain, account Lambda concurrency limit 10)

## Context

`truffe-pet-health-<env>-doc-processor` is the only function that parses user files after the ClamAV verdict. It handles pet photos (003), vault documents (006) and AI import files (007), plus the photo crop requested by `api-pets` and the import-originals job (`services/api/src/doc-processor/handler.ts:75-149`). The same process runs four parsers on attacker-controlled bytes:

| Parser | Kind | Where |
|---|---|---|
| `pdfjs-dist` 6.x (legacy build, fake worker in the same process) | JavaScript, large attack surface (fonts, CMaps, JBIG2/JPX, Flate) | `doc-processor/pdf.ts:60-97` |
| `@napi-rs/canvas` (Skia) | native addon | `doc-processor/pdf.ts:62, 119-129` |
| `sharp` (libvips, libjpeg-turbo, libpng, libwebp) | native addon | `doc-processor/image.ts:153-160`, `vault-image.ts:46-68` |
| `heic-decode` (libheif in WASM) | WASM | `doc-processor/image.ts:140-151` |

The packages are declared in `services/api/package.json` and deployed as `nodeModules` (`infra/lib/constructs/pets.ts:91`).

### What the same process may do today

| Right | Scope | Evidence |
|---|---|---|
| `dynamodb:GetItem`, `UpdateItem`, `PutItem`, `ConditionCheckItem` | the **whole main table** (every user partition and the shared items) | `infra/lib/constructs/pets.ts:170-179` |
| `dynamodb:Query` | whole main table | `infra/lib/constructs/imports.ts:484` |
| `s3:PutObject` + `s3:PutObjectTagging` with `scan-status=clean` | **every** key under `photos/*`, `vault/*`, `imports/*` | `pets.ts:187-192`, `pets.ts:204-209`, `imports.ts:492-497`; bucket exemption `malware-scan.ts:266-284`, narrowed by `malware-scan.ts:241-246, 288-319` |
| `s3:GetObject` (clean versions only, read gate) and delete on staging | `uploads/*/photos/*`, `uploads/*/docs/*`, `uploads/*/imports/*` | `pets.ts:181-185`, `pets.ts:199-203`, `imports.ts:486-490`; gate `malware-scan.ts:255-264` |
| `s3:GetObject`, `s3:DeleteObject` | every key under `photos/*` and `imports/*` (`imports/` is not read-gated) | `pets.ts:193-197`, `imports.ts:498-502` |
| `s3:DeleteObject` | every key under `vault/*` (versioned bucket, noncurrent versions kept 30 days) | `pets.ts:210` |
| `kms:GenerateDataKey`, `kms:Decrypt` through S3 | the user-content CMK | `pets.ts:211` |
| `lambda:InvokeFunction` | `import-worker` (Bedrock extraction) | `imports.ts:503` |

The role carries the environment permissions boundary (`infra/lib/app-builder.ts:13, 92`), so it can never leave the project's resources. It has outbound internet access: functions are not attached to a VPC (`infra/lib/constructs/app-function.ts` has no `vpc` property). Warm execution environments are reused across invocations of different users.

## Threat

A remote code execution (or a memory-corruption bug turned into one) in any of the four parsers, triggered by a file that ClamAV calls clean. None is known today. The realistic sources are a new advisory in pdfjs (for example, the 2024 font-handling `eval` CVE-2024-4367, which v6 no longer has), libvips/libheif memory bugs, or Skia path rendering bugs.

With the current design, one malicious upload would let the attacker, for the lifetime of the warm container and with the role's temporary credentials (usable from anywhere, because egress is open):

1. **Integrity, across users**: overwrite any user's vault original, page or thumbnail, pet photo, or import rendition with content tagged `scan-status=clean`. This bypasses the ADR-0009 scan gate. Imports written this way are sent to Bedrock and shown to the user (SEC-007-05 / FU7-10).
2. **Integrity of data**: put or update any item of the main table (documents, links, notifications, counters, import items, configuration items).
3. **Confidentiality**: read every pending clean staging upload, every `photos/*` and `imports/*` object, and every file processed later in the same warm container. No read on `vault/*` (`pets.ts:198` comment; no grant exists).
4. **Availability**: delete vault, photo and import objects (recoverable for 30 days from noncurrent versions), and invoke `import-worker` (Bedrock spend is capped by the engineering guard and the monthly cap of ADR-0004 / 008).
5. **Persistence**: stay in the warm environment and observe later invocations until Lambda recycles it.

Likelihood is low (no known bug; the input first goes through ClamAV, type sniffing, size and pixel caps). Impact is high (cross-user integrity and confidentiality of health documents). The same model existed in 003 with `sharp` only; 006 added pdfjs and Skia, and 007 added `imports/*` to the write scope.

## Options

### Option A: split the parsers into a renderer with no data rights (recommended for v1.1)

- New function `truffe-pet-health-<env>-doc-renderer` (2,048 MB, 120 s, arm64, the four parser packages as `nodeModules`). Its role has **only** `AWSLambdaBasicExecutionRole` (logs) under the boundary: no S3, no DynamoDB, no KMS, no Lambda invoke. It is not named in the bucket policy, so the existing scan-gate Denies (`malware-scan.ts:266-284`) already refuse it any tag write.
- `doc-processor` becomes the **committer**: 512 MB, no parser packages. For each file it:
  1. checks the item state as today (duplicate, gone, in progress);
  2. signs a presigned **GET** of the exact staging `VersionId` (300 s);
  3. signs one presigned **PUT** per output key of this file only (original, thumbnail, at most 20 pages), with `Content-Type` and `x-amz-tagging: scan-status=clean` in the signed headers, 300 s. The PUT is attributed to the committer role, so the existing `ScanGateDocProcessor*` statements apply unchanged;
  4. invokes the renderer with `{ getUrl, putUrls[], limits }` and receives only metadata (`mime`, page count, page sizes, byte sizes, or a `DocFileError` code);
  5. validates the metadata against the signed key list and commits the DynamoDB transaction as today.
- Concurrency: a synchronous `RequestResponse` invoke holds two concurrent executions per file, which matters under the account limit of 10 shared by dev and prod (ADR-0019, FU6-05). Preferred: an asynchronous hand-off (committer `prepare` → renderer → committer `commit` through a Lambda on-success destination; the renderer role then needs only `lambda:InvokeFunction` on the committer). The quota increase of FU6-05 removes the constraint either way.
- The photo, vault, import and import-originals branches all move to the renderer. The crop branch (`photo.ts:422-489`) parses a source the platform already sanitised; it moves too, for simplicity.
- Optional hardening (A+): attach the renderer to a VPC with no NAT and one S3 gateway endpoint (no charge), which removes the exfiltration channel. Presigned URLs keep working through the gateway endpoint.

**Residual risk with A**: a compromised renderer can write attacker-chosen bytes only to the keys of the file it is processing (the same user's own document, for 300 s), and can read files processed later by the same warm environment. It cannot touch the table, other users' keys, or the KMS key directly.

**Cost and effort**: one more Lambda, **no standing cost**. The parser GB-s only move from one function to the other; the committer adds about 13,000 files × 0.5 GB × 2-3 s ≈ 20,000 GB-s a month at month 12 (≈ USD 0.25 beyond the shared free tier). Work: about **3-5 days** (infra construct and IAM tests, committer/renderer split of `vault.ts`, `imports.ts`, `import-originals.ts`, `photo.ts`, bundle check, scan-gate and IAM assertions that the renderer role has no data statement, dev acceptance rerun of 003/006/007).

### Option B: keep the shared process, with compensating controls (recommended for the MVP launch)

| # | Control | Evidence | Limit |
|---|---|---|---|
| B1 | **ClamAV first**: the parser never reads a byte that is not tagged `clean`; the doc-processor is deliberately not exempt from the read gate | ADR-0009 §6; `malware-scan.ts:255-264` | Signature engine; a new exploit file is not detected |
| B2 | **Type sniffing** from the magic bytes; only JPEG, PNG, WebP, HEIC/HEIF, PDF reach a parser | `doc-processor/sniff.ts:14-30` | None for the accepted types |
| B3 | **Size cap** 10 MB, exact `content-length-range` in the presigned POST | `packages/shared/src/documents/limits.ts:29`; `documents/presign.ts:55`; `imports/routes/create.ts:109` | |
| B4 | **Page cap** 20, checked before any page is rendered | `pdf.ts:21, 94-97`; `limits.ts:32`; `import-originals.ts:103, 224` | |
| B5 | **Pixel caps** 50 MP: HEIC `ispe` read before decode and re-checked after; sharp header check then `limitInputPixels`; pdfjs `maxImageSize` | `image.ts:16, 104-131, 140-160`; `pdf.ts:76` | An understated `ispe` can exhaust the WASM heap of one invocation |
| B6 | **No eval, no scripting, no XFA, no worker fetch, no URL loading**; fonts, CMaps, ICC and wasm from the package directory | `pdf.ts:11-14, 66-78` | |
| B7 | **Time budget** 75 s before each page, then a non-retryable `corrupted`; function timeout 120 s | `vault.ts:206-227`; `imports.ts:89-91, 168-175`; `pets.ts:88-89, 152` | **Gap G-1** below |
| B8 | **Per-prefix writes**: never `uploads/`, so a clean staging object cannot be forged; only the `scan-status` tag key, only value `clean`, no tag delete | `pets.ts:187-192, 204-209`; `imports.ts:492-497`; `malware-scan.ts:241-246, 288-319` | Still every user's key under `photos/`, `vault/`, `imports/` |
| B9 | **Re-encoding and metadata stripping**: images decoded to raw RGBA and re-encoded; PDF pages served as WebP from the canvas; no `withMetadata`/`keepExif` | `image.ts:9, 135-160`; `vault-image.ts:7, 42-68`; `pdf.ts:133-135` | The PDF original is stored unchanged (CL-06), served only as an attachment download |
| B10 | **No network need**: the code calls only S3, DynamoDB and Lambda APIs | `pdf.ts:13`; handler imports | **Not enforced** (gap G-2) |
| B11 | **Strict event validation**: schema, environment, bucket and key family; anything else is ignored | `handler.ts:104-148` | |
| B12 | **Sanitised failures and log hygiene**: SDK errors reduced to name/code/status | `handler.ts:51-73` | |
| B13 | **Patch cadence**: Dependabot security group for the four parsers; runbook SLA "patch within 7 days of an advisory"; the bundle check keeps the native binaries | `.github/dependabot.yml:60-66`; `docs/runbooks/documents.md:419-435`; `.github/workflows/ci.yml:89` | Depends on advisories being published |
| B14 | **Permissions boundary** and project-scoped resources | `app-builder.ts:92` | Does not narrow within the project |
| B15 | **Bounded retries**: 2 async retries then `pets-failed` | `pets.ts:163-167` | |

**Gaps found while writing this ADR** (not fixed here; owners named for the 011 fix wave or v1.1):

- **G-1** (backend-developer, small): the import-originals render loop has no wall-clock budget (`import-originals.ts:218-230`), unlike `vault.ts:220-227` and `imports.ts:168-175`. It is bounded by the 120 s timeout and 2 retries, and its input is an `imports/` original that the imports branch already rendered under budget, so the impact is cost only.
- **G-2** (accepted in B, removed by A+): outbound internet is open, so stolen credentials can be used outside AWS until they expire.
- **G-3** (FU6-05): no reserved concurrency on the doc-processor (006 M-2 step 1) because the account limit is 10 (ADR-0019); throttles are on the dashboard (`observability-stack.ts:454`) but have no alarm.
- **G-4** (inherent to B): the DynamoDB grants cannot use `dynamodb:LeadingKeys`, because one function serves every user.

**Cost and effort**: USD 0, no work beyond G-1.

### Options considered and not retained

- **Recycle the container after a parser error** (006 M-1 alternative): lowers persistence only; does not narrow the credentials. It can be added to A.
- **Third-party conversion service**: a new processor of health documents (NFR-017). Rejected, as in ADR-0009.
- **Container image with seccomp or gVisor**: Lambda does not expose these controls; would need ECS Fargate (stack deviation and standing cost). Rejected.

## Decision (proposed, default of OQ-14)

1. **MVP launch: option B**, with controls B1-B15 as evidenced above, and the owner's signed risk acceptance below.
2. **v1.1: option A** (asynchronous hand-off preferred), with A+ if the VPC adds no measurable cold-start cost. Tracked as **FU6-04 / FU7-10** in `.factory/state.json` until A is merged.
3. **Triggers that bring A forward** (start A at once and patch within 24 h instead of 7 days): an advisory with code execution in one of the four parsers; any evidence of a clean-tagged object that ClamAV did not scan; prod volume above 5,000 documents a month.
4. **FU7-10** (imports branch writes): the `imports/*` clean-write right (`imports.ts:492-497`, `malware-scan.ts:241-246`) is covered by this acceptance and moves to the presigned-PUT model with the other branches in A. Until then, `import-worker` reads only (`imports.ts:441-448`), so a forged import object can at worst mislead one extraction that the user reviews before confirming (FR-137).

## Consequences

- No infrastructure or IAM change for the launch. `iam/` is unchanged: the CDK execution policies already cover `function:truffe-pet-health-<env>-*` and `role/truffe-pet-health-<env>-*` (`iam/cdk/cfn-execution-policy-dev-1-compute-data.json:7-10`, `cfn-execution-policy-dev-4-iam-guards.json:15`), so A needs no change to `iam/*.json`. A+ (VPC, gateway endpoint, security group, Lambda ENIs) does need EC2 statements in the execution policies and the boundary (`ec2:CreateNetworkInterface` family for the function role).
- The ASVS L2 review (T039, CL-23) records V12 (files) and V1 (architecture) as "accepted residual, ADR-0020" until A is merged.
- Under A, the bucket policy and the committer role stay as they are; the renderer role is added to the IAM assertions (no S3, DynamoDB, KMS statement). `iam/README.md` gets a changelog line in the same PR.

## Owner sign-off (OA-10)

I have read the threat and the residual risks above.

- [ ] I accept option B (shared process with compensating controls) for the MVP launch, and option A is scheduled for v1.1.
- [ ] I do not accept option B: option A must be delivered before the public launch.

Name: ______________________ Date: ______________________
