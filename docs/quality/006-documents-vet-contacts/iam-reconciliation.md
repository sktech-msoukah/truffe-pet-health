# 006 IAM reconciliation after synth (T024)

Date: 2026-12-26 · Branch `006-documents-vet-contacts` · Executor: aws-iam-security-engineer · Requirements: NFR-013 (also NFR-009, NFR-012, NFR-014)

## Verdict

**NO JSON CHANGE. The owner does NOT need to run `apply-iam.sh` for 006**, and no re-bootstrap is needed. Every synthesized 006 grant is inside the deployed dev boundary (v5), and the deployed boundary is identical to the repo. The T006 pre-check verdict stands.

There are **4 CDK-only over-grants** (actions that no code path uses). They are all inside the boundary, so they are low severity. Their removal is recommended to the orchestrator (section 6). Changelog row added to `iam/README.md`, and the size table is re-measured and unchanged.

## 1. Method

- Synth: `infra/cdk.out` from T022 (dev 14:03, prod 13:56). It is fresh: no file under `infra/lib`, `infra/bin`, `services/*/src` or `packages/shared/src` is newer than the dev Api template.
- Extracted every `AWS::IAM::Role`, `AWS::IAM::Policy` and `AWS::S3::BucketPolicy` of the dev and prod templates, then compared dev and prod after normalising the env names.
- Traced the code paths of each role: the SDK commands, the transaction item types (`Put`/`Update`/`Delete`/`ConditionCheck`), `IndexName`, `VersionId`, `Tagging` and the presign fields. Files: `services/api/src/{documents,contacts,doc-processor}/*`, `documents/pet-purge-unit.ts`, `pets/pet-purge-worker.ts`, `platform/*`, `records/repository.ts`, `notifications/write.ts`.
- Rendered all 19 `iam/**/*.json` with account 704031302855 and the fallback zone id, in the session scratchpad, the same way as `apply-iam.sh`. Checked JSON, `Version`, unique Sids and `*`/`*`, then measured the sizes.
- Read-only AWS calls only (profile AdministratorAccess-704031302855, eu-west-1):
  - `accessanalyzer validate-policy` on all 19 files.
  - `iam list-policies` and `get-policy-version` for the drift check, non-prod only.
  - `iam simulate-custom-policy` on the rendered dev boundary.
- No `*-prod-*` resource was read or touched, and nothing was modified in AWS.

## 2. Role inventory (synth)

| | Dev | Prod |
|---|---:|---:|
| `AWS::IAM::Role` | 35 (005: 33) | 32 (005: 30) |
| Roles without the env boundary | 0 | 0 |
| Statements with `*` or `service:*` actions | 0 | 0 |
| `Scan` / PartiQL actions | 0 | 0 |

The +2 are the CDK-named service roles `TruffePetHealth-<Env>-Api-DocumentsFunctionServiceRole…` and `…ContactsFunctionServiceRole…`. Both carry the boundary and `AWSLambdaBasicExecutionRole`. The functions are `truffe-pet-health-<env>-api-documents` and `-api-contacts` (arm64, nodejs22.x), with 30-day log groups. Dev and prod IAM are identical for every 006 role. The only dev-only statement is the existing `CustomS3AutoDeleteObjects` bucket-policy allow.

## 3. Roles against code and boundary

"Used" means that a code path bundled in that function issues the action. `TransactWriteItems` is authorised per item (Put → `PutItem`, Update → `UpdateItem`, Delete → `DeleteItem`, ConditionCheck → `ConditionCheckItem`). A multi-object `DeleteObjects` is authorised per key as `s3:DeleteObject`.

### api-documents (new)

| Synthesized | Used by | Boundary | Status |
|---|---|---|---|
| `GetItem` | repository, `app-config`, `ownership`, `owner-context`, `records/repository` (`readRecordOwnerContext`, `getOwnedRecordItem`) | `DdbItems` | ok |
| `BatchGetItem` | `repository.ts` (`BatchGetCommand` of DOC#, list 006-C) | `DdbItems` | ok |
| `Query` (table + `index/LSI1`) | repository (LSI1, pet list), links, delete | `DdbItems` | ok (no LSI2/GSI1 query; none granted) |
| `PutItem` | transactions in `uploads.ts`, `links.ts`, `update.ts` (PDOC#) | `DdbItems` | ok |
| `UpdateItem` | transactions, `rate-limit` middleware | `DdbItems` | ok |
| `DeleteItem` | `delete.ts` (`DeleteCommand` + transaction Delete), links, update | `DdbItems` | ok |
| `ConditionCheckItem` | `uploads.ts`, `links.ts`, `update.ts` transactions | `DdbItems` | ok |
| **`BatchWriteItem`** | **none**: the only `BatchWriteCommand` is `platform/partition-purge.ts`, imported only by `pet-purge-unit.ts` / `pet-purge-worker.ts` (not by `documents/handler.ts`) | `DdbItems` | **over-grant (F-1)** |
| `s3:PutObject` `uploads/*/docs/*` | `presign.ts` `createPresignedPost` (exact key, `content-length-range` = size, `eq $Content-Type`, 600 s) | `S3Env` | ok |
| `s3:GetObject` `vault/*` | `getSignedUrl` view/download | `S3Env` | ok |
| `s3:DeleteObject` `vault/*` + `uploads/*/docs/*` | `storage.ts` `DeleteObjectsCommand`, no `VersionId` | `S3Env` | ok; `DeleteObjectVersion` correctly absent |
| KMS `Decrypt`, `GenerateDataKey`, `kms:ViaService = s3.eu-west-1` | presigned POST/GET under SSE-KMS | `KmsViaService` | ok |
| SSM `GetParameter` `api/cursor-hmac-key`, `api/email-hmac-key` | `platform/cursor.ts`, rate-limit deps | `SsmConfig` | ok |
| X-Ray | tracing | `NoResourceLevel` | ok |

Absent, as asserted by the design: `PutObjectTagging`, `HeadObject`/`ListBucket`, `GetObject` on `uploads/`, SES, Cognito.

### api-contacts (new)

| Synthesized | Used by | Status |
|---|---|---|
| `GetItem`, `Query` (table + `LSI1` + `GSI1`) | `repository.ts` (LSI1 contact list, GSI1 pets of a primary vet) | ok |
| `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` | `TransactWriteCommand` items in `repository.ts`, `service.ts`, `primary-vet.ts` (Put, Update ×5, Delete, ConditionCheck), plus the rate-limit `UpdateItem` | ok |
| **`BatchGetItem`** | **none** (no `BatchGetCommand` in `contacts/` or its imports) | **over-grant (F-2)** |
| SSM `api/email-hmac-key` | rate-limit deps | ok; no cursor key (no signed cursor) |
| No S3, no KMS | | ok (asserted) |

### doc-processor (changed, `truffe-pet-health-<env>-doc-processor-role`)

| Synthesized | Used by | Status |
|---|---|---|
| `GetItem`, `UpdateItem` | `photo.ts`, `vault.ts`, `app-config` (uncached `CONFIG#app`) | ok |
| `PutItem` | `vault.ts` commit (PDOC#), `notifications/write.ts` (NOTIF#) | ok |
| `ConditionCheckItem` | `vault.ts` commit (pet `META`) | ok |
| **`DeleteItem`** | **none**: `vault.ts`, `photo.ts` and `notifications/write.ts` issue no Delete item or `DeleteCommand` (dropped pets are an Update `#petIds = :remaining`) | **over-grant (F-3)** |
| `s3:GetObject`, `GetObjectVersion`, `DeleteObject`, `DeleteObjectVersion` on `uploads/*/docs/*` (+ `uploads/*/photos/*`) | `readStaging`/`deleteStaging` with `VersionId` from the event | ok |
| `s3:PutObject`, `PutObjectTagging` on `photos/*` + `vault/*`, `ForAllValues:StringEquals s3:RequestObjectTagKeys = [scan-status]` | `putVault`: a single `PutObjectCommand` with `Tagging: scan-status=clean`, no `lib-storage`, no `CopyObject` | ok |
| `s3:DeleteObject` `vault/*` | `deleteObjectsBestEffort` clean-up of partial writes | ok; no `GetObject` on vault (not needed) |
| KMS via S3; SQS `pets-failed` on-failure | unchanged | ok |

### pet-purge-worker (changed)

| Synthesized | Used by | Status |
|---|---|---|
| Table `Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` (table ARN, no index) | `pet-purge-unit.ts` (Query PDOC# and `DOC#` second pass on the main table, transactions of Update/Delete only) → `delete.ts` `resumeDeletion` → `links.ts` `unlinkAllForDocument`/`removeLinkPair` (Delete/Update only); `partition-purge` `BatchWriteCommand` | ok. No `ConditionCheckItem` or `PutItem` is needed: the only `ConditionCheck` item in `links.ts` is in `linkDocument`, which the purge path never calls. R-13 needs no new grant. |
| `s3:DeleteObject` on `vault/*`, `uploads/*/docs/*` | `deleteObjects` without `VersionId` | ok |
| **`s3:DeleteObjectVersion`** on `vault/*`, `uploads/*/docs/*` | **none** today (merged into the existing `photos/*` statement, where `deleteS3Prefix` needs it) | **over-grant (F-4), pending T032** |
| `ListBucket`/`ListBucketVersions` with `s3:prefix` `photos/*`, `uploads/*` | existing `deleteS3Prefix` on photo prefixes; the documents unit lists nothing under `vault/` (deterministic keys) | ok |

### api-records, api-pets (unchanged)

`RECORDS_TABLE_ACTIONS` covers 006-R and 006-T (`Query LINK#REC#`, `BatchGetItem` DOC#, `GetItem` CONTACT#, transactions with Delete link pairs and Update DOC#/REC#). So does `PETS_TABLE_ACTIONS` (`GetItem` CONTACT#). api-records still has **no S3 and no KMS** statement. The account purge worker already covered `vault/*` before 006.

### Boundary simulation (rendered dev boundary, `simulate-custom-policy`)

`s3:PutObject`, `PutObjectTagging` and `DeleteObject` on `vault/…` are allowed. So are `GetObject`, `GetObjectVersion`, `DeleteObject` and `DeleteObjectVersion` on `uploads/…/docs/…`, and `BatchGetItem`, `ConditionCheckItem`, `PutItem`, `DeleteItem` and `Query` on `table/truffe-pet-health-dev-main` and `index/GSI1`. `kms:GenerateDataKey` and `Decrypt` are allowed with `kms:ViaService = s3.eu-west-1.amazonaws.com`. `dynamodb:Scan` is **explicitDeny**.

## 4. Documents bucket policy (synth)

| Sid | Synthesized | Check |
|---|---|---|
| TLS (2 statements) | Deny without `aws:SecureTransport` / `TlsVersion < 1.2` | unchanged |
| `ScanGateDenyReadUnlessClean` | Deny `GetObject`, `GetObjectVersion` on `uploads/*`, `vault/*` unless `s3:ExistingObjectTag/scan-status = clean`; only `av-scanner-role` exempt | **unchanged.** The doc-processor reads staging only after the scanner tags it clean. The presigned vault GETs work because every vault object is tagged clean when it is written. |
| `ScanGateDenyObjectTagWrites` | Deny `Put/Delete Object(Version)Tagging` on `/*`, exempt scanner + doc-processor | **unchanged** (tag-forgery guard) |
| `ScanGateDenyPutObjectWithTags` | Deny `PutObject` with any `s3:RequestObjectTagKeys` on `/*`, exempt scanner + doc-processor | **unchanged.** The browser POST signed by api-documents cannot carry tags. The POST policy holds only `content-length-range` and `Content-Type`, so S3 would also refuse an extra `tagging` field as not covered by the policy (double guard). |
| `ScanGateDocProcessorTagOnlyUnderPhotos` | Deny doc-processor tag writes and `PutObject` on `NotResource [photos/*, vault/*]` | **widened as designed.** The doc-processor still cannot write or tag anything under `uploads/`, so it cannot forge a clean staging object. |
| `ScanGateDocProcessorTagMustBeClean` | Deny doc-processor `PutObject`/`PutObjectTagging`/`PutObjectVersionTagging` on `[photos/*, vault/*]` unless `s3:RequestObjectTag/scan-status = clean` | **widened as designed.** An untagged vault put is denied (`StringNotEquals` matches an absent key), and the code always tags. |
| `ScanGateDocProcessorNoTagDelete` | Deny doc-processor tag deletes on `[photos/*, vault/*]` | **widened as designed** |

Note: the Sid name `…TagOnlyUnderPhotos` now also covers `vault/*`. It was kept on purpose because tests reference it (cosmetic only).

Event rule `truffe-pet-health-<env>-scan-completed-documents` matches `key wildcard uploads/*/docs/*` and the env bucket only. It does not overlap with the photos rule, and vault keys never match it, so there is no processing loop.

## 5. CFN execution, deploy and maintainer policies

- **CFN parts 1 to 4**: no new resource type in either env. They cover the 2 functions and their permissions (`function:truffe-pet-health-<env>-*`), the doc-processor at 2,048 MB / 120 s / 1,024 MB ephemeral storage, the event invoke config (part 1), the log groups `/aws/lambda/truffe-pet-health-<env>-api-{documents,contacts}`, the rule and its DLQ target, and the dashboard (part 2). They also cover the routes and integrations (part 3), and the CDK-named roles `role/TruffePetHealth-<Env>-*`, which can only be created with the boundary condition (part 4). The bucket-policy update falls under part 1 `S3EnvBucketsControlPlane`.
- **Deploy policies**: no change.
- **Maintainers**: read-only `ProjectLambdaDetails` (`function:truffe-pet-health-*`) and `ProjectLogsBothEnvs` (`/aws/lambda/truffe-pet-health-*`) already match the new names. `NoUserContentDecryptForMaintainers` still blocks reading document content in the console (ADR-0013). The operator quota path of T029 is unchanged (see the pre-check, section 7).

## 6. Findings and CDK fixes recommended (orchestrator; no infra edit made here)

All four are CDK-only and inside the boundary, so none needs `apply-iam.sh`. Each fix also needs its test assertion updated.

| ID | Severity | Role | Fix |
|---|---|---|---|
| F-1 | Low | api-documents | Remove `'dynamodb:BatchWriteItem'` from `DOCUMENTS_TABLE_ACTIONS` (`infra/lib/stacks/api-stack.ts` l. 259-268). The test at `infra/test/stacks/api-stack.test.ts:951` uses the constant, so it follows automatically. Add a `not.toContain('dynamodb:BatchWriteItem')` assertion. This confirms T010 and R-14: unused. |
| F-2 | Low | api-contacts | Remove `'dynamodb:BatchGetItem'` from `CONTACTS_TABLE_ACTIONS` (`api-stack.ts` l. 271+; the test at l. 995 follows). R-07 lists no BatchGet. |
| F-3 | Low | doc-processor | Remove `'dynamodb:DeleteItem'` from the doc-processor table grant (`infra/lib/constructs/pets.ts` l. 176) and from `infra/test/constructs/pets.test.ts` l. 207. The T006 pre-check listed it from the design, but T011's commit and `writeNotification` are Put/Update/ConditionCheck only (R-10). |
| F-4 | Low, deferred to T032 | pet-purge-worker | `pets.ts` l. 299-305 grants `DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*` together with the photo prefixes. If T032 keeps "delete without version id; noncurrent versions expire in 30 days", split the statement so the two 006 prefixes get `s3:DeleteObject` only, and update `pets.test.ts` l. 255-290. If T032 decides on version-id deletes (in api-documents and the purge), keep it **and** add `DeleteObjectVersion` to api-documents, which the boundary already allows. |

Confirmed as used (no action): `ConditionCheckItem` on api-documents, api-contacts and doc-processor, and `BatchGetItem` on api-documents and api-records.

Informational, for T032:
- `vault/*` and `uploads/*/docs/*` are wildcard across users in every role, so isolation between users relies on server-chosen keys (`documentS3Keys`). This is the same model as photos. T032 can confirm that no key is built from client input.
- The doc-processor bundle is about 92 MB (R-14). This is not an IAM issue, but CFN part 1 places no limit on it.

## 7. Validation

| File (rendered) | Size / limit | Left | JSON, Version, Sids | Access Analyzer |
|---|---|---:|---|---|
| `cdk/app-permissions-boundary-dev.json` | 6,084 / 6,144 | 60 | ok | no findings |
| `cdk/app-permissions-boundary-prod.json` | 6,049 / 6,144 | 95 | ok | no findings |
| `cdk/cfn-execution-policy-dev-1-compute-data.json` | 3,027 | 3,117 | ok | no findings |
| `cdk/cfn-execution-policy-dev-2-async-observability.json` | 4,287 | 1,857 | ok | no findings |
| `cdk/cfn-execution-policy-dev-3-edge-identity.json` | 5,381 | 763 | ok | known ERROR `INVALID_ACTION` (`apigateway:TagResource`, accepted 2026-12-16) + accepted SUGGESTION |
| `cdk/cfn-execution-policy-dev-4-iam-guards.json` | 4,793 | 1,351 | ok | no findings |
| `cdk/cfn-execution-policy-prod-1-compute-data.json` | 3,039 | 3,105 | ok | no findings |
| `cdk/cfn-execution-policy-prod-2-async-observability.json` | 4,304 | 1,840 | ok | no findings |
| `cdk/cfn-execution-policy-prod-3-edge-identity.json` | 5,872 | 272 | ok | same known ERROR + SUGGESTION |
| `cdk/cfn-execution-policy-prod-4-iam-guards.json` | 4,988 | 1,156 | ok | no findings |
| `github-actions/deploy-policy-dev.json` | 2,468 | 3,676 | ok | no findings |
| `github-actions/deploy-policy-prod.json` | 1,811 | 4,333 | ok | no findings |
| `github-actions/trust-policy-dev.json` | 443 / 2,048 | 1,605 | ok | accepted SUGGESTION `CONFIRM_AUDIENCE_CLAIM_TYPE` + WARNING `SPECIFIC_GITHUB_REPO_AND_BRANCH_RECOMMENDED` (environment-scoped `sub`) |
| `github-actions/trust-policy-prod.json` | 666 / 2,048 | 1,382 | ok | same |
| `maintainers/maintainer-readonly-policy.json` | 4,237 | 1,907 | ok | no findings |
| `maintainers/maintainer-operator-policy.json` | 5,775 | 369 | ok | no findings |
| `maintainers/maintainer-admin-policy.json` | 4,035 | 2,109 | ok | accepted SUGGESTION (tag condition key) |
| `maintainers/mfa-enforcement-policy.json` | 898 | 5,246 | ok | no findings |
| `maintainers/maintainer-role-trust-policy.json` | 371 / 2,048 | 1,677 | ok | no findings (as AssumeRolePolicyDocument) |

**Drift check**: the live default versions of the 10 non-prod managed policies are **identical** to the rendered repo files. These are the dev boundary v5, dev CFN parts 1-4 (v5/v5/v6/v5), dev GitHub deploy v5, and the maintainer readonly, operator and admin policies plus MFA enforcement (all v4).

## 8. Owner action

**None for 006.** Do not run `apply-iam.sh`, because nothing changed in `iam/*.json`. Do not re-bootstrap. The F-1 to F-4 fixes are CDK-only and deploy with the normal pipeline.
