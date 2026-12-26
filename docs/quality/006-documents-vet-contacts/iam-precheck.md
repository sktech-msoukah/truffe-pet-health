# 006 IAM pre-check (T006)

Date: 2026-12-26 · Branch `006-documents-vet-contacts` · Executor: aws-iam-security-engineer · Requirements: NFR-009, NFR-013 (also NFR-012, NFR-014, NFR-017)

## Verdict

**NO CHANGE.** No `iam/*.json` file and no `iam/README.md` changelog entry is needed before code. **The owner does not need to run `apply-iam.sh` for 006** (T024 confirms after synth). The rest of the design is CDK-only: role grants and the bucket-policy scan gate in `infra/`. T022 must add them exactly as listed in sections 3 and 9.

## 1. Method

- Read: tasks.md (Global rules, T006, T022, T024), plan.md ("AWS Architecture Impact", "IAM impact", D1, D3, D9, D20, D21), data-model.md §3 (006-A to 006-T), `iam/cdk/*`, `iam/maintainers/*`, `iam/README.md`, `infra/lib/constructs/{buckets,malware-scan,app-function,pets}.ts`, `infra/lib/stacks/{api,foundation}-stack.ts`.
- Rendered the files with the real account id (704031302855) and the fallback zone id into the session scratchpad (the same sed rendering as `apply-iam.sh`).
- Checked JSON, `Version` and unique Sids, and measured sizes (characters without whitespace).
- Ran Access Analyzer `validate-policy` (IDENTITY_POLICY) on both boundaries, the operator and read-only policies and the 4 dev CFN parts.
- Ran `iam simulate-custom-policy` on the rendered dev boundary for every 006 action and resource class.
- Compared the live default versions of the dev boundary, operator and read-only policies with the repo files.
- Read the live tags of the dev user-content key and the SSE setting of the dev main table.
- Every AWS call was read-only, and no `*-prod-*` resource was read or touched.

## 2. Permissions boundary (dev 60 / prod 95 characters left, unchanged)

| Role (006 delta) | Needed | Boundary statement | Simulated (dev) |
|---|---|---|---|
| `api-documents` (new) | `Get/BatchGet/Put/Update/Delete/BatchWrite/ConditionCheckItem`, `Query` on the main table + `index/LSI1` | `DdbItems` (`dynamodb:*Item`, `Query` on `table/truffe-pet-health-<env>-*`; the trailing `*` also matches `/index/*`) | all allowed; `Query` on `index/LSI1` allowed |
| | S3 `PutObject` on `uploads/*/docs/*` (the presigned POST is authorised as `PutObject` of the signer role; signing is local, no extra action) | `S3Env` `s3:PutObject*` | allowed |
| | S3 `GetObject` on `vault/*` (presigned GETs, incl. `response-content-disposition`: no extra action), `DeleteObject` (+ `DeleteObjectVersion` if versioned deletes are used) on `vault/*` and `uploads/*/docs/*`; `DeleteObjects` (multi-object) is authorised per key as `s3:DeleteObject` | `S3Env` | allowed |
| | KMS `GenerateDataKey` (POST upload, SSE-KMS default) and `Decrypt` (GET) with `kms:ViaService = s3.eu-west-1.amazonaws.com` | `KmsViaService` | allowed with the s3 ViaService, `implicitDeny` without it |
| | SSM `GetParameter` `api/cursor-hmac-key`, `api/email-hmac-key` | `SsmConfig` (`parameter/truffe-pet-health/<env>*`) | allowed |
| `api-contacts` (new) | same DynamoDB set on the table + `index/LSI1` + `index/GSI1`; SSM `api/email-hmac-key` | `DdbItems`, `SsmConfig` | allowed (`index/GSI1` Query allowed) |
| `doc-processor` (changed) | + `PutItem`, `DeleteItem`, `ConditionCheckItem` (006-G commit, 006-H `writeNotification`) | `DdbItems` | allowed |
| | + `GetObject`, `GetObjectVersion`, `DeleteObject`, `DeleteObjectVersion` on `uploads/*/docs/*` | `S3Env` | allowed |
| | + `PutObject`, `PutObjectTagging` on `vault/*` (tag key `scan-status` only), `DeleteObject` on `vault/*` | `S3Env` (`s3:PutObject*` matches `PutObjectTagging`) | allowed |
| | KMS via S3 (unchanged) | `KmsViaService` | allowed |
| `pet-purge-worker` (changed) | + `DeleteObject`, `DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*`; table actions of 006-S (Query, GetItem, UpdateItem, DeleteItem, BatchWriteItem) | `S3Env`, `DdbItems` | allowed |
| all | `Scan` stays forbidden | `DenyScan` | `explicitDeny` |

`pet-purge-worker` needs neither `ConditionCheckItem` nor `PutItem` for the `documents` unit. 006-S and the 006-N steps 2 to 5 that it reuses are `Query`, `GetItem`, `BatchWriteItem` (Delete `PDOC#`) and `TransactWriteItems` made only of Update and Delete items. Each item is authorised as `UpdateItem` or `DeleteItem`, and a `ConditionExpression` on an Update or Delete item needs no `ConditionCheckItem`. The current grant (`Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` on the table ARN, no index) is enough. If T013 adds a `ConditionCheck` element (for example on `META`), it must list `dynamodb:ConditionCheckItem` under "Grants needed". The boundary already allows it.

The prod boundary differs from dev only by env names and by the absence of `s3:PutBucketPolicy`/`DeleteBucketPolicy` in `S3Env`. No runtime role uses those (the bucket policy is managed by CloudFormation), so prod is covered in the same way.

## 3. Scan gate (bucket policy, D3): design review

The current L-2 statements (`infra/lib/constructs/malware-scan.ts` `scanGateStatements`) narrow the doc-processor exemption to `photos/*`. The D3 widening is safe if T022 changes exactly these three resource lists and nothing else:

| Sid (keep the ids, tests reference them) | Today | 006 |
|---|---|---|
| `ScanGateDocProcessorTagOnlyUnderPhotos` (Deny tag writes + `PutObject` for doc-processor) | `NotResource: photos/*` | `NotResource: [photos/*, vault/*]` |
| `ScanGateDocProcessorTagMustBeClean` (Deny `PutObject`/`PutObjectTagging`/`PutObjectVersionTagging` unless `s3:RequestObjectTag/scan-status = clean`) | `Resource: photos/*` | `Resource: [photos/*, vault/*]` |
| `ScanGateDocProcessorNoTagDelete` (Deny tag deletes) | `Resource: photos/*` | `Resource: [photos/*, vault/*]` |
| `ScanGateDenyReadUnlessClean` | `uploads/*`, `vault/*` (scanner exempt) | **unchanged** |
| `ScanGateDenyObjectTagWrites`, `ScanGateDenyPutObjectWithTags` (tag-forgery guard) | all objects, scanner + doc-processor exempt | **unchanged** |

Consequences the code must respect (T011 and T022 assert them):

1. **Every `PutObject` under `vault/` must carry `Tagging: scan-status=clean`.** This applies to `original`, `pages/<n>.webp` and `thumb.webp`. `StringNotEquals` also matches when the tag key is absent, so an untagged vault put is denied. Without the tag, the read gate would also block the presigned GETs.
2. **Do not use `@aws-sdk/lib-storage` `Upload` for vault writes.** Its multipart path sets tags with a separate call after completion, and the untagged create is denied. Files are at most 10 MB, so use a single `PutObjectCommand`.
3. **If T011 copies the PDF original with `CopyObject` instead of re-uploading it**, it must use `TaggingDirective: 'REPLACE'` with `Tagging: 'scan-status=clean'`. With `COPY`, the request carries no tag, so `…TagMustBeClean` denies it, and `s3:GetObjectTagging` on the source would also be required. The role then also needs `s3:GetObject` (+ `GetObjectVersion` when `CopySource` has a `versionId`) on the staging key, which it already has, and `PutObject` + `PutObjectTagging` on the vault key. The boundary covers all of these.
4. The doc-processor still cannot tag or tagged-put under `uploads/` (the `NotResource` excludes only `photos/*` and `vault/*`), so it cannot forge a clean staging object. `PutObject` without tags under `uploads/` is denied to it as before. It never writes staging.
5. `api-documents` must not include a `tagging` field in the presigned POST policy, or `ScanGateDenyPutObjectWithTags` denies the upload. It also must not include an `acl` field (Object Ownership is enforced) or an SSE key-id field (the bucket default SSE-KMS applies).
6. The infected path deletes the staging object (and its version) without reading it. `DeleteObject`/`DeleteObjectVersion` are not gated.
7. With the S3 notification on `vault/` kept, the scanner sees every vault put (R-3, it skips objects already tagged). No rule matches vault keys: `scan-completed-documents` uses `uploads/*/docs/*` and `scan-completed-photos` uses `uploads/*/photos/*`, which do not overlap. So no processing loop is possible.

## 4. KMS key policy

**No change.** `DenyDataKeyUseOutsideEnvRoles` (Decrypt, GenerateDataKey*, ReEncrypt*) denies only principals whose `aws:PrincipalArn` is not `role/TruffePetHealth-<Env>-*` or `role/truffe-pet-health-<env>-*`:

- The CDK-named service roles of `api-documents` and `api-contacts` start with the stack name `TruffePetHealth-<Env>-Api…`, and `doc-processor` uses `truffe-pet-health-<env>-doc-processor-role`. So all of them match.
- For browser presigned POST and GET requests, S3 calls KMS as the signer role, so the same rule applies.
- The rest of the key policy delegates to IAM (account root), and the roles get explicit `kms:ViaService = s3` grants.
- `api-contacts` gets no KMS grant at all.

## 5. `api-records` (006-R, 006-T and `vetContactId`)

**No new action.** `RECORDS_TABLE_ACTIONS` is the 004 set: `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `Query`, `ConditionCheckItem`. It applies to the table and `index/LSI1`, `LSI2`, `GSI1`. That covers:

- 006-R: `Query LINK#REC#`, then transactions with Delete pair + Update `DOC#`.
- 006-T: `Query`, `BatchGetItem DOC#`, `GetItem CONTACT#`.
- The `vetContactId` ownership check, whether it uses `GetItem` or a `ConditionCheck` in the write transaction.

It keeps **no S3 and no KMS** (D1). T022 asserts that absence.

## 6. CloudFormation execution policies (parts 1 to 4)

**No change.**

| Resource | Covered by |
|---|---|
| 2 new `AWS::Lambda::Function`, their `AWS::Lambda::Permission` (API Gateway, EventBridge), the changed doc-processor memory/timeout/ephemeral storage/`EventInvokeConfig` | part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*` / `TruffePetHealth-<Env>-*`) |
| Log groups `/aws/lambda/truffe-pet-health-<env>-api-{documents,contacts}` | part 2 `LogGroupsOfEnv` |
| Rule `truffe-pet-health-<env>-scan-completed-documents` + target with DLQ `pets-failed` (queue policy update via `SetQueueAttributes`) | part 2 `EventRulesAndSchedules`, `QueuesTopicsStateMachines` |
| Dashboard widgets (existing dashboard) | part 2 `AlarmsAndDashboardsOfEnv` |
| Bucket policy update (documents bucket) | part 1 `S3EnvBucketsControlPlane` (`s3:PutBucket*` on `truffe-pet-health-<env>-*-<acct>`) |
| 16 routes, integrations, route throttle (stage `RouteSettings`) | part 3 `HttpApiManageEnvApi` (`apigateway:*` verbs on `/apis/*`) |
| 2 new service roles + inline policies, changed doc-processor and pet-purge-worker policies | part 4 `CreateEnvRolesOnlyWithEnvBoundary`, `ManageEnvRolesLifecycle`, `PassEnvRolesToAppServices` (lambda, events) |

The deploy role (dev) needs no change: the new smoke test calls the routes without a token and expects 401.

## 7. Maintainers

- **Operator, quota scenario (D20, R-7): allowed.** `DevMainTableDataFixes` grants `dynamodb:UpdateItem` on `table/truffe-pet-health-dev-main`, and read-only `DevMainTableItems` grants `GetItem` to save the current value first. The main table uses AWS-owned encryption (live `SSEDescription` is empty), so the KMS Deny below does not apply. **T029 runs the real quota scenario, with no `[FALLBACK]`.** It must run with an operator or admin session, or the owner's admin SSO profile, and must restore the saved value.
- **Read-only, no decrypt: confirmed.** `NoUserContentDecryptForMaintainers` denies `kms:Decrypt`, `ReEncrypt*` and `GenerateDataKey*` on any key tagged `Project=truffe-pet-health`. The live dev user-content key carries that tag. Read-only also has no `s3:GetObject` on the documents bucket. The Deny lives in the read-only policy, which is attached to every level, so operators and admins cannot read documents in the console either (ADR-0013).

## 8. Validation

| File (rendered) | Size / limit | Left | JSON, Version, unique Sids | Access Analyzer |
|---|---|---|---|---|
| `app-permissions-boundary-dev.json` | 6,084 / 6,144 | 60 | ok | no findings |
| `app-permissions-boundary-prod.json` | 6,049 / 6,144 | 95 | ok | no findings |
| `maintainer-operator-policy.json` | 5,775 / 6,144 | 369 | ok | no findings |
| `maintainer-readonly-policy.json` | 4,237 / 6,144 | 1,907 | ok | no findings |
| `cfn-execution-policy-dev-1-compute-data.json` | 3,027 | 3,117 | ok | no findings |
| `cfn-execution-policy-dev-2-async-observability.json` | 4,287 | 1,857 | ok | no findings |
| `cfn-execution-policy-dev-3-edge-identity.json` | 5,381 | 763 | ok | 1 ERROR `INVALID_ACTION` (`apigateway:TagResource`, known and accepted 2026-12-16) + 1 SUGGESTION (accepted) |
| `cfn-execution-policy-dev-4-iam-guards.json` | 4,793 | 1,351 | ok | no findings |

Drift check: the live default versions of `truffe-pet-health-dev-app-permissions-boundary`, `truffe-pet-health-maintainer-operator` and `truffe-pet-health-maintainer-readonly` are identical to the repo files.

## 9. Grants T022 must add (CDK only, each asserted by a test, D21)

**`api-documents`** (new role):
- DynamoDB: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` on the main table ARN and `index/LSI1` only. No `LSI2` or `GSI1` (no query uses them; index maintenance on writes needs no index grant).
- S3 documents bucket:
  - `s3:PutObject` on `uploads/*/docs/*`, with no `PutObjectTagging`.
  - `s3:GetObject` on `vault/*`.
  - `s3:DeleteObject`, `s3:DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*`. Add `DeleteObjectVersion` only if T010 deletes by version id; otherwise assert that it is absent.
  - No `GetObject` on `uploads/`. If T010 does a `HeadObject` on staging, it must say so: HeadObject needs `s3:GetObject`, and the read gate blocks it until the object is clean.
  - No `ListBucket`.
- KMS user-content key: `kms:GenerateDataKey`, `kms:Decrypt` with `StringEquals kms:ViaService = s3.eu-west-1.amazonaws.com`.
- SSM `ssm:GetParameter` on `api/cursor-hmac-key` and `api/email-hmac-key` (`expectSsmRead`).
- No SES, Cognito, `PutObjectTagging` or `Scan`.

**`api-contacts`** (new role):
- DynamoDB: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` on the table, `index/LSI1` and `index/GSI1`.
- SSM `api/email-hmac-key`. Add `api/cursor-hmac-key` only if T016 adds a signed cursor (006-O lists every page, so none is planned).
- **No S3 and no KMS** statement (asserted).

**`doc-processor`** (`truffe-pet-health-<env>-doc-processor-role`, additions):
- DynamoDB: `PutItem`, `DeleteItem`, `ConditionCheckItem` on the table ARN, next to the existing `GetItem`, `UpdateItem`. Add `BatchGetItem` only if T011 re-reads the pets of 006-G with a batch; the plan expects `GetItem`. No index.
- S3 staging: `s3:GetObject`, `s3:GetObjectVersion`, `s3:DeleteObject`, `s3:DeleteObjectVersion` on `uploads/*/docs/*`.
- S3 vault:
  - `s3:PutObject`, `s3:PutObjectTagging` on `vault/*` with `ForAllValues:StringEquals s3:RequestObjectTagKeys = ["scan-status"]` (the same pattern as `photos/*`).
  - `s3:DeleteObject` on `vault/*` (clean-up of partial writes).
  - Add `s3:GetObject` on `vault/*` only if T011 reads or heads vault objects (for example an idempotency check).
- KMS: unchanged.
- Bucket policy: the three `ScanGateDocProcessor*` statements widened as in section 3.

**`pet-purge-worker`** (additions): `s3:DeleteObject`, `s3:DeleteObjectVersion` on `vault/*` and `uploads/*/docs/*`. Table actions are unchanged, with no listing on `vault/` (deterministic keys). If T013 needs a `ConditionCheck` or a `Put`, it must list it under "Grants needed".

**`api-records`, `api-pets`, `export-worker`, `purge-worker`**: unchanged. Assert that `api-records` has no S3 or KMS statement.

**Tests T022 should add** (on top of the per-role tests):
- Every `vault/*` put in the doc-processor code path carries the `scan-status=clean` tag (unit test of T011 on the `PutObjectCommand` input).
- The presigned POST fields contain no `tagging`, `acl` or SSE key-id field (unit test of T010).
- The scan-gate tests assert the two-entry `NotResource` and the two-entry `Resource` lists, and that the read gate and the forgery guard are unchanged.

## 10. Notes for T024 and T032 (no IAM action)

- The documents bucket is versioned: `DeleteObject` without a version id leaves a noncurrent version for 30 days (existing lifecycle). T032 should confirm this is acceptable for user deletion (D9 and NFR-035 wording), or T010/T013 should delete by version id. In that case `DeleteObjectVersion` stays in the grants above.
- T024 re-measures the sizes and adds a "re-measured, unchanged" changelog row in `iam/README.md`. T006 itself wrote no changelog row, because no permission changed.
