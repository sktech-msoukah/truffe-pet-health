---
report_type: security-review
feature: 007-ai-import-review
task: T039
generated: 2026-12-27
branch: 007-ai-import-review
head: 3da1d39
agent: aws-iam-security-engineer (opus)
verdict: APPROVED
critical_count: 0
high_count: 0
medium_count: 1
low_count: 5
info_count: 5
modifications_made: false
---

# 007 security review (T039)

Requirements: NFR-009, NFR-010, NFR-012, NFR-013, NFR-014, NFR-016, NFR-017, NFR-021.

## Verdict

**APPROVED, with findings.** There is no Critical or High finding, so T041 (PR, merge, dev deploy) can go ahead.

- **SEC-007-01 (Medium): RESOLVED IN CODE on 2026-12-27.** The CDK role and both boundary files now list the 6 EEA regions explicitly (see the status under the finding, section 4). **What is left: the owner runs `apply-iam.sh` before the first prod deploy.** The original finding was: EU residency of Bedrock currently depends on how AWS composes the three `eu.` inference profiles, not on our own IAM. The IAM pattern `eu-*` also matches eu-west-2 (London) and eu-central-2 (Zurich), which are outside the EEA. Fix it before the **first prod deploy**. It does not block the dev merge, because every destination of the 3 allowed profiles is in the EEA today (checked live, section 3).
- The other findings are Low or Info hardening items or carry-overs. They can be scheduled as follow-ups.

**Scope and method.**
- Static review of `git diff origin/main...HEAD`: `infra/lib/constructs/imports.ts`, the `malware-scan.ts`/`buckets.ts`/`api-stack.ts` deltas, `services/api/src/imports/**`, `services/api/src/doc-processor/{imports,import-originals,handler}.ts`, `packages/shared/src/imports/extraction.ts`, `apps/web/src/features/imports`, `tools/imports/*`, `tools/ai-benchmark/run.ts`, `iam/**`.
- The synthesized IAM in `infra/cdk.out` (2026-12-27 13:13).
- The inputs `iam-reconciliation.md`, `grants-needed.md`, `orchestrator-notes.md` (R-01 to R-25) and `docs/runbooks/imports.md`.
- Read-only AWS calls against dev only (profile `AdministratorAccess-704031302855`, eu-west-1). Bedrock was never invoked, nothing was written to AWS, and no `*-prod-*` resource was read.
- No code, IAM or test file was changed. I did not run tests or synth (T029 already ran a fresh synth).

## 1. Checklist results

| Area | Result | Evidence |
|---|---|---|
| **Prompt injection: fixed prompt** (NFR-016) | **Pass** | `ai/prompt.ts`: `SYSTEM_PROMPT` is a constant with a content-as-data rule (rule 1) and an owner-data exclusion (rule 2). `USER_INSTRUCTION = 'Extract this page.'` No label, pet name, owner field or user text is ever put into the prompt. In `bedrock.ts` `buildRequest` (l.106-137), the image is the only variable input. |
| **Forced tool, bounded output** | **Pass** | `bedrock.ts`: one tool, `extract_page`, schema generated from the Zod source. `toolChoice` is `{tool}` or `{any}` with a single tool. `temperature 0`, `maxTokens 2000`, 60 s abort. `max_tokens` is treated as invalid output. Only the `toolUse.input` of that tool is read: text blocks are ignored, never stored, never logged (l.191-198). |
| **Schema caps and allow-list** | **Pass (see SEC-007-03)** | `packages/shared/src/imports/extraction.ts`: `strictObject` on every level, `docType`/`section`/`kind`/`status`/`confidence` from closed enums, at most 12 items per page, values up to 120 characters (500 for `dosageText`), allow-list `^[\p{L}\p{M}\p{N} .,:;/\-'()+°%#&]*$`. No `<>"=@` and no newline outside `dosageText`. `sanitiseExtraction` (l.299-328) drops unknown kinds and fields and sets out-of-policy values to `not_readable`. The final `safeParse` returns `undefined`, which becomes `ai_invalid_output`. |
| **No free text rendered** | **Pass** | `apps/web/src/features/imports` has no `dangerouslySetInnerHTML`, `innerHTML`, `href=`, `window.open`, `iframe`, `object` or `embed`. Values are rendered as React text in typed fields. No model "explanation" or advice field exists. Nothing extracted is mapped to record `notes` (grep of `proposal-body.ts`, `confirm/records.ts`, `review-model.ts`). |
| **Model allow-list in code** | **Pass** | `bedrock.ts` l.140-144: the model id must start with `eu.` and be in `AI_ALLOWED_MODELS`, otherwise the call fails as `fatal` with `ModelNotAllowed`. `AI_ALLOWED_MODELS` and the IAM statements come from the same `config.ai.allowedModels` (`imports.ts` l.131, l.150; R-10). |
| **EU-only Bedrock: role** (NFR-017) | **Pass (see SEC-007-01)** | Synth `ImportsWorkerFunctionServiceRoleDefaultPolicy`: `BedrockAllowedProfiles` covers the 3 exact `eu.` profiles in eu-west-1 (own account). `BedrockAllowedModelsViaProfiles` covers `arn:aws:bedrock:eu-*::foundation-model/<3 ids>` with `ArnLike bedrock:InferenceProfileArn` = those 3 profiles. No streaming or management action. `import-worker` is the only role with a `bedrock:` action, and `api-imports` has none. |
| **EU-only Bedrock: boundary** | **Pass** | `iam/cdk/app-permissions-boundary-dev.json` l.227-262: `BedrockEuProfiles`, `BedrockEuModels`, `DenyBedrockNonEu`, `DenyBedrockDirect`. These are identical live (T029). The T006/T029 simulations of `global.`/`us.` profiles and direct calls give explicitDeny. |
| **Inference profile destinations** | **Pass** | Live `get-inference-profile` (section 3): all destinations are EEA regions (eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1, eu-south-2). None of the 21 `eu.` system profiles in the account routes to eu-west-2, eu-central-2, `il-` or `me-` today. |
| **Model invocation logging off** | **Pass (SEC-007-11)** | Live `aws bedrock get-model-invocation-logging-configuration` (eu-west-1) returns empty output with rc 0, so no `loggingConfig` is set and logging is off. The boundary gives implicitDeny on `bedrock:PutModelInvocationLoggingConfiguration` (simulated). |
| **Owner-data exclusion end to end** (NFR-021) | **Pass (see SEC-007-04)** | (1) The prompt tells the model not to extract owner data. (2) The schema has no owner or person field other than the vet and the clinic (CL-10). (3) The allow-list has no `@`, so an email address is set to `not_readable`. (4) The worker stores no items for `section = owner` (`ownerSectionIgnored`) and clears email- or phone-like values before `PAGE#` (`worker/extract.ts` l.121-135). (5) The aggregation does the same again (`aggregate/scrub.ts`). (6) Raw model output is never stored or logged. (7) Page images are metadata-free WebP re-encodes (sharp). The owner's personal data on the page images stays in `imports/` for at most 30 days (`imports-expire` lifecycle rule) and is shown only to the owner. Residual: a misread owner name in `vetName` (SEC-007-07 note). |
| **Prod refuses `fake`** | **Pass (see SEC-007-02)** | `ai/mode.ts` l.36-37: in prod, `amazon-bedrock` is pinned without any SSM read. `ai/registry.ts` `getExtractor` throws for `fake` in prod, and the worker then fails the import (`worker/handler.ts` l.176-188). The config schema refuses a prod `extractorModeParameter` (`infra/config/schema.ts` l.213-219). `APP_ENV` is set and reserved by `AppFunction`. |
| **SSM window parameter: writers** | **Pass** | Only these principals can write `/truffe-pet-health/dev/imports/extractor-mode`: (a) the dev CFN execution role (`SsmEnvParameters`, with a constant template value `fake`, so a deploy never opens a window); (b) the maintainer operator role (`DevBedrockWindowSwitch`, PutParameter on exactly this ARN; not yet live, SEC-007-08); (c) maintainer admin (`ssm:*` on `parameter/truffe-pet-health/*`); (d) the SSO account administrator. No runtime role can write it: the boundary allows only `ssm:GetParameter*`, and `ssm:PutParameter` simulated on the dev boundary gives **implicitDeny**. The deploy role has only `ssm:GetParameter(s)`. `parseExtractorMode` accepts only `bedrock-until:<ISO>` in the future and at most 2 h ahead. Anything else means `fake`. |
| **SSM window parameter: prod** | **Pass** | There is no prod parameter (schema guard plus CDK test `imports.test.ts` l.642). Prod `api-imports` has no `extractor-mode` grant and no `EXTRACTOR_MODE_PARAMETER`. Dev live: `describe-parameters` on `/truffe-pet-health/dev/imports` returns `[]`, because 007 is not deployed yet. |
| **File handling, ASVS L2 V12** (imports branch) | **Pass** | See section 2. |
| **Widened S3 write prefixes** | **Pass (SEC-007-05)** | `DOC_PROCESSOR_WRITE_PREFIXES` gains `imports/` (`malware-scan.ts` l.241-246). doc-processor is the only principal with `PutObject*` on `imports/*` (role l.442-447, bucket `ScanGateDocProcessor*` requires `scan-status=clean` and forbids tag deletes). `api-imports` has `PutObject` only on `uploads/*/imports/*` and cannot tag (bucket `ScanGateDenyPutObjectWithTags` / `DenyObjectTagWrites`). `import-worker` has no write at all. The read gate still covers `uploads/*` and `vault/*`, and `imports/*` is not gated on read by design. |
| **Presigned POST** | **Pass** | `routes/create.ts` l.80-103: exact server-built key `uploads/<sub>/imports/<importId>/<fileId>` (`s3Keys.importStaging` validates sub and both `Id26`s). `content-length-range [size,size]` with size ≤ `maxFileBytes`. `eq $Content-Type` from the declared-MIME allow-list. 600 s. No `tagging`, `acl`, SSE or `x-amz-meta-*` field. A replay re-issues forms only for files still `uploading`. The fence on the staging `VersionId` (006 D25) covers re-posts within 600 s. |
| **Presigned GET** | **Pass** | `routes/pages.ts`: 300 s (`viewUrlSeconds`), `Cache-Control: no-store`, never logged. Only for statuses `ready_for_review`, `partially_completed`, `confirming` and `confirmed`. The key is built from the caller's `sub` plus `fileId` (upload) or the stored `docId` (vault source, ownership checked at create through `batchGetDocuments(sub, …)`). At most 20 pages. Objects are WebP written by doc-processor with `ContentType: image/webp`. The PDF `original` is never signed by an import route. |
| **Access control on the 14 routes** (NFR-010) | **Pass** | Synth: 14 `imports` routes, all `AuthorizationType: JWT` (no public route). Every route goes through `loadImportDetail` or `getOwnedImport` (`META.ownerId === sub`, strongly consistent; missing, foreign, expired or discarded give 404). Sub-resources are only addressed inside the import partition. Client-supplied ids are checked: target and assigned pets through `loadOwnedPet` (`create.ts` l.191, `patch.ts` l.231, `confirm/pets.ts` l.186/319); vault docs in the caller's partition; contact choice must be in the stored `contactIds` (`proposal.ts` l.83-86); records and occurrences checked with `ownerId === sub` (`reminder-proposals.ts` l.132/205/233). Internal invokes are validated: worker `WorkerEventSchema` (Id26), with `sub` taken from `META.ownerId`; originals `OriginalsInvokeSchema` (guid sub plus Id26), then `getImportDetail(sub, importId)`. The cross-account registry covers all 14 routes plus the 2 foreign-id create cases plus list and dashboard isolation (`tests/acceptance/cross-account/registry.ts` l.521-606, l.724). |
| **Log hygiene** (NFR-014) | **Pass** | Every new `logger.*` call (routes, confirm, worker, notify, trigger, doc-processor imports and originals) logs only ids, statuses, counts, page numbers, tokens, durations and `errorName`. `ExtractorError` keeps the provider error *name* only, and the worker rethrows a neutral `import worker failed`. Tracer `captureResponse: false` (`middleware/index.ts` l.92). Tests `imports/log-hygiene.test.ts` and `imports/log-hygiene-pipeline.test.ts` (preparation, worker, review, confirm, originals and failure paths) close R-16. |
| **Least privilege: new roles (CDK)** | **Pass** | `import-worker`: item actions plus `Query` on main/GSI1/LSI1/LSI2; `GetObject` on `imports/*` and `vault/*/pages/*`; `kms:Decrypt` via S3; `InvokeFunction` on itself; SQS destination; 2 Bedrock statements; no Cognito, SES or SSM while no sender exists (OQ-1). `api-imports`: no `bedrock:`, no tagging, `ListBucket` only with `s3:prefix uploads/*/imports/*` (an absent prefix is denied). `doc-processor` additions match `iam-reconciliation.md` §2. All roles carry the env boundary, and there is no `*` action, `Scan` or PartiQL. |
| **Least privilege: `iam/*.json`** | **Pass** | The only JSON delta is the operator policy (`DevBedrockWindowSwitch`, the fold to `*-*s-failed`). Boundaries, CFN parts 1 to 4, deploy and trust policies are unchanged. |
| **Test isolation from Bedrock** | **Pass** | `tests/guards/no-bedrock-in-tests.test.ts` fails on any test file importing the Bedrock SDK unmocked. No workflow sets `RUN_BEDROCK` (R-23). |

## 2. ASVS 4.0 L2 V12 on the imports branch

| ASVS | Result | Evidence |
|---|---|---|
| V12.1.1 size limits | Pass | `ImportCreateFileSchema` caps the size at `maxFileBytes` (006 limit). The POST policy pins the exact length. Limits: at most 10 files, 20 pages per PDF, 30 pages per import (worker, R-12). |
| V12.1.2 decompression and pixel bombs | Pass | 006 `pdf.ts` (pdfjs 6.x, no XFA, scripting or network; 50 MP; 20 pages checked before rendering) and `vault-image.ts` (`limitInputPixels` 50 MP, HEIC `ispe` check). **New**: the render wall-clock budget `IMPORT_RENDER_BUDGET_MS = 75 s` is checked before each page (`doc-processor/imports.ts` l.90, l.175), which addresses 006 M-2 for imports. |
| V12.1.3 per-user quota | Pass | 20 imports per month (prod), the create route throttle (rate 2 / burst 5), per-subject and per-IP create limits, write and confirm limits (`rate-limits.ts`). |
| V12.2.1 type by content | Pass | `sniffDocument` (magic bytes) decides between PDF and image. The declared MIME is only the POST condition. |
| V12.3.1 to V12.3.3 no user path, no traversal | Pass | Every key comes from `s3Keys.*` with a validated sub and `Id26`. `parseImportStagingKey` is strict (CL-05). The label is never used in a key and has control characters removed (`create.ts` l.71-77). |
| V12.4.1 stored outside web root | Pass | Private SSE-KMS bucket, access only through short-lived presigned URLs. |
| V12.4.2 malware scan before use | Pass | Non-clean verdicts never read the object (`imports.ts` l.304-305). A clean verdict is read by `VersionId`, and an untagged or pending version stays unreadable (read gate), so the path fails closed. Nothing reaches the extractor unless it was prepared after a clean verdict (NFR-012). |
| V12.5.1 / V12.5.2 serving | Pass | Only WebP renditions are signed (server-set content type). No HTML or SVG can enter the prefix. |
| V12.6.1 SSRF | Pass | No user URL is fetched anywhere. Bedrock receives bytes, not a URL. |

## 3. Live read-only evidence (dev account, eu-west-1, 2026-12-27)

```
$ aws bedrock get-model-invocation-logging-configuration ...      -> (empty), rc=0  => logging OFF
$ aws bedrock get-inference-profile eu.amazon.nova-lite-v1:0      -> ACTIVE: eu-west-3, eu-west-1, eu-central-1, eu-north-1
$ aws bedrock get-inference-profile eu.amazon.nova-2-lite-v1:0    -> ACTIVE: eu-north-1, eu-west-3, eu-south-1, eu-south-2, eu-west-1, eu-central-1
$ aws bedrock get-inference-profile eu.anthropic.claude-haiku-4-5-20251001-v1:0
                                                                  -> ACTIVE: eu-north-1, eu-west-3, eu-south-1, eu-south-2, eu-west-1, eu-central-1
$ aws bedrock list-inference-profiles (eu.*, 21 profiles)         -> none routes to eu-west-2 / eu-central-2 / il- / me-
$ aws ssm describe-parameters (BeginsWith /truffe-pet-health/dev/imports) -> []   (007 not deployed yet)
$ aws lambda list-functions (dev, import|doc-proc)                -> only truffe-pet-health-dev-doc-processor
$ aws iam get-policy truffe-pet-health-maintainer-operator        -> v4 (2026-12-24); no DevBedrockWindowSwitch,
                                                                     FailureQueueTriageBothEnvs = pets-failed + notifications-failed
$ iam simulate-custom-policy (Allow * + rendered dev boundary as permissions boundary):
    ssm:PutParameter on .../dev/imports/extractor-mode                           implicitDeny
    bedrock:PutModelInvocationLoggingConfiguration                               implicitDeny
    bedrock:InvokeModel arn:aws:bedrock:eu-central-2::foundation-model/amazon.nova-lite-v1:0
      with bedrock:InferenceProfileArn = eu.amazon.nova-lite-v1:0 profile         allowed   <- SEC-007-01
```

## 4. Findings

### Medium

**SEC-007-01: the EEA guarantee for Bedrock depends on AWS's profile composition, because `eu-*` also matches non-EEA regions** (NFR-017). Owner agents: **aws-infrastructure-engineer** (CDK) and **aws-iam-security-engineer** (boundary, next IAM pass).

- **Evidence:**
  - `infra/lib/constructs/imports.ts` l.152-160 builds `arn:aws:bedrock:eu-*::foundation-model/<id>`.
  - The boundary does the same: `iam/cdk/app-permissions-boundary-{dev,prod}.json` `BedrockEuModels` l.236 and the `DenyBedrockNonEu` `NotResource` l.249.
  - `eu-*` matches **eu-west-2 (London, UK)** and **eu-central-2 (Zurich, CH)**, which are not EEA. The simulation in section 3 allows eu-central-2.
  - So if AWS adds such a region as a destination of an existing `eu.` profile, requests would be routed there silently with no deploy on our side.
  - NFR-017 says "no transfer outside the EEA". Today every destination is EEA (section 3), so there is no exposure now.
- **Fix:**
  1. Add `ai.destinationRegions` to `infra/config/shared.ts` (eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1, eu-south-2), validated by the schema to be EEA regions only.
  2. Generate one foundation-model ARN per region and model in `bedrockStatements` (18 ARNs, about 1.5 KB, well within the role inline limit).
  3. Add a CDK test that asserts no `eu-*` wildcard remains and that the list covers the 3 profiles' current destinations.
  4. A destination that is not listed then fails closed (AccessDenied, mapped to `fatal`, page `ai_unavailable`) instead of leaving the EEA.
  5. Add a runbook step: run `get-inference-profile` before activating a model and compare the result with the list.
  6. Optional boundary step, when headroom allows (dev has only 60 characters left): add `arn:aws:bedrock:eu-west-2::*` and `arn:aws:bedrock:eu-central-2::*` as an explicit Deny.
- **When:** before the first prod deploy. Not needed for the dev merge.
- **Status (2026-12-27): resolved in code. The live apply by the owner is still open.**
  - **CDK** (aws-infrastructure-engineer):
    - `AI_EEA_REGIONS` in `infra/config/shared.ts` holds eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1 and eu-south-2. It is the config field `ai.eeaRegions`, which the schema restricts to EEA regions: no wildcard, no duplicate, not empty.
    - `infra/lib/constructs/imports.ts` builds one foundation-model ARN per model and region. No `eu-*` remains.
    - `infra/test/imports.test.ts` checks both points.
  - **Boundary** (aws-iam-security-engineer), in `iam/cdk/app-permissions-boundary-{dev,prod}.json`:
    - `BedrockEuProfiles` and `BedrockEuModels` are merged into `BedrockEea`. It allows the eu-west-1 `eu.*` profile and `arn:aws:bedrock:<r>::*` for the same 6 regions only. eu-west-2 and eu-central-2 are now an implicit deny.
    - This takes fix step 6 further: an allowlist instead of a Deny on 2 regions, so a future non-EEA `eu-*` region is refused as well.
    - The Allow-side `ArnLike` condition was redundant with `DenyBedrockDirect` and was removed to stay within the size limit.
    - Sizes: dev 6,023 / 6,144 and prod 5,988 / 6,144. Access Analyzer: no findings.
    - 28 simulated cases: see `iam-reconciliation.md` section 9.
  - **Runbook:** `docs/runbooks/imports.md` 6.3 step 1 runs `get-inference-profile` and compares the result with `ai.eeaRegions` (fix step 5).
  - **Remaining action (owner):** run `apply-iam.sh` before the first prod deploy, so that the live boundaries carry `BedrockEea`.
    - Until then the live dev boundary (v5) still allows `eu-*`, and residency rests on the CDK role alone. That is enough for dev.
    - The 007 dev deploy does not need the apply: the role is narrower than the live boundary, so nothing is denied.

### Low

**SEC-007-02: the prod refusal of `fake` reads `ENV_NAME` before the reserved `APP_ENV`.** Owner agent: **backend-developer**.

- **Evidence:**
  - `services/api/src/imports/ai/mode.ts` l.36 and `ai/registry.ts` l.12-14 use `ENV_NAME ?? APP_ENV`.
  - `APP_ENV` is set by `AppFunction` and is in `RESERVED_ENV_VARS` (`infra/lib/constructs/app-function.ts` l.83-90). `ENV_NAME` is not reserved.
  - So a future `environment: { ENV_NAME: … }` on either function would override the guard and let prod pin `fake`, or skip the forced Bedrock path.
  - R-22 says "ENV_NAME … the code does not use them", but the code does read it first. Today it is unset, so `APP_ENV` decides, and behaviour is correct.
- **Fix:** read `APP_ENV` only in both modules, or add `ENV_NAME` to `RESERVED_ENV_VARS`. Keep the existing tests and add one where `ENV_NAME=dev` and `APP_ENV=prod` still refuses `fake`.

**SEC-007-03: the value allow-list admits URLs.** Owner agent: **backend-developer**. NFR-016.

- **Evidence:**
  - `packages/shared/src/imports/extraction.ts` l.55-56 allows `: / .`, so a page (or an injected instruction) can put `https://evil.example/x` or `www…` into any 120-character field.
  - Such a value is rendered as plain text only: there is no `href` in `features/imports`, and the user reviews every field.
- **Fix:** in `isAllowedValue`/`cleanField`, set any value matching `/:\/\/|\bwww\./i` to `not_readable`. No CL-09 field legitimately holds a URL.
- **Test:** add a case to the `prompt-injection` fixture expectations and a unit case.

**SEC-007-04: the personal-data scrub is implemented twice.** Owner agent: **backend-developer**. NFR-021.

- **Evidence:** `services/api/src/imports/worker/extract.ts` l.100-135 (what `PAGE#` stores) copies the `EMAIL`/`PHONE_*` regexes and `NUMERIC_FIELDS` of `aggregate/scrub.ts` l.4-16. If one copy is changed, a phone or email value could be stored on `PAGE#` while the aggregation still clears it, or the other way round.
- **Fix:** `extract.ts` should import `looksPersonal` and `scrubField` from `aggregate/scrub.ts`. Add one test that both paths clear the `owner-strings.ts` fixtures.

**SEC-007-05: 006 M-1 is widened.** Owner agent: **se-architect** (ADR scheduled with 006 M-1, slice 011).

- **Evidence:**
  - The untrusted-file parser `doc-processor` already held the "write clean" right on `photos/*` and `vault/*` (006 M-1).
  - It now also holds it on `imports/*` (`malware-scan.ts` l.241-246, `imports.ts` l.442-447).
  - Objects under `imports/*` are not read-gated, and they are sent to Bedrock and shown to the user.
  - A parser RCE (sharp, libheif, pdfjs) would therefore also let an attacker plant objects in `imports/` that skip the scan. The trust boundary is the same as in 006, so this is not a new class of risk.
- **Fix:** none required now. Track it in the 006 M-1 ADR (split the parser from the clean-writer). Keep the dependency patch cadence.

**SEC-007-06: the benchmark harness does not pin the Bedrock region.** Owner agent: **backend-developer**.

- **Evidence:**
  - `tools/ai-benchmark/run.ts` builds `new BedrockExtractor({ allowedModels })`, which creates `new BedrockRuntimeClient({})` (`ai/bedrock.ts` l.147) with no region. The region comes from the caller's profile or `AWS_REGION`.
  - The harness runs with the owner's credentials, which are **not** under the app permissions boundary.
  - Its `aws ssm get-parameter` window check (`run.ts` l.255-273) passes `--region` but not `--profile`.
  - Calling an `eu.` profile from a non-EU source region fails (it does not exist there), so the call fails closed today. The only safeguard is the `eu.` prefix check in code.
- **Fix:**
  1. Pass `client: new BedrockRuntimeClient({ region: 'eu-west-1' })` from the harness (`BENCHMARK_REGION`).
  2. Optionally add a `--profile` passthrough for the SSM check.
  3. Add a test asserting the region.

### Info

| Id | Finding | Action |
|---|---|---|
| SEC-007-07 | Dev Bedrock window exposure. An import pinned `amazon-bedrock` keeps using Bedrock on retry after the window closes. This is by design (plan.md D17, l.189). Dev self-sign-up is open (`auth-stack.ts` l.138), so any dev account that submits during a window (at most 2 h) reaches Bedrock. Cost is bounded by the dev spend guard (USD 0.25 per month). Residual NFR-021 risk: a misread owner name in `vetName`/`prescriber` cannot be caught by the scrub. T043 should assert this on the `owner-page` fixture. | Accept. Keep windows short (runbook) and use only fictitious documents in dev. |
| SEC-007-08 | The live `truffe-pet-health-maintainer-operator` is still at v4. `DevBedrockWindowSwitch` and the `imports-failed` triage pattern are not applied. This is the same as T029 R-1. | Optional owner action (below). Not needed for the dev deploy, because the admin SSO profile opens the window. |
| SEC-007-09 | The operator queue pattern `truffe-pet-health-*-*s-failed` will also match any future queue whose name ends in `s-failed`. | Accept. Check the pattern in the IAM changelog whenever a queue is added. |
| SEC-007-10 | The Sid `ScanGateDocProcessorTagOnlyUnderPhotos` now covers `photos/`, `vault/` and `imports/` (T029 R-2). Behaviour is correct. | Cosmetic rename at a later cleanup (CDK plus scan-gate tests). No IAM file impact. |
| SEC-007-11 | Model invocation logging is off (verified). There is no preventive control: the account administrator can turn it on, and there is no Organizations SCP. | Detective check only: runbook `imports.md` §7. Add it to the pre-prod checklist (T046 or release). |

Carry-overs that were already accepted and are not re-opened: R-3/R-22 (originals invoke failures go to `pets-failed`), R-20/FU7-06 (no automatic sweep of a pending originals job), and the item-level DynamoDB access without `LeadingKeys` (same pattern as 001 to 006; ownership is enforced in code and by the cross-account tests).

## 5. Owner actions

1. **Before the 007 dev deploy: nothing.** No `apply-iam.sh` run and no re-bootstrap (same as T029).
2. **Optional, any time** (only needed if an operator role, not the admin SSO profile, opens the dev Bedrock window or triages `imports-failed`):
   `bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --dry-run`, then the same command without `--dry-run`.
3. **Before the first prod deploy:**
   - SEC-007-01 is fixed in code (CDK and boundaries). **Run `AWS_PROFILE=<admin> bash iam/apply-iam.sh --profile <admin> --dry-run`**, then the same command without `--dry-run`, to apply the EEA-only boundaries (`BedrockEea`). Optionally add `--with-maintainer-roles`.
   - Confirm that `get-model-invocation-logging-configuration` is still empty in eu-west-1.
   - Confirm the prod spend guard (USD 10 per month) and the quota (20 per month) (R-22).
