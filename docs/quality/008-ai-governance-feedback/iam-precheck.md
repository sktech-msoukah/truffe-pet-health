# IAM pre-check: 008-ai-governance-feedback (T006)

Date: 2026-12-28 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-014, NFR-017 (FR-194, FR-212)

Inputs read: plan.md "Lambda functions" and "IAM impact", data-model.md §2 to §4, spec.md, architecture §6 and §17 (with the 006 and 007 amendments), `iam/cdk/*`, `iam/maintainers/*`, `iam/README.md`, `infra/lib/stacks/api-stack.ts` (api-admin), `infra/lib/constructs/{imports,malware-scan,buckets,app-function}.ts`, `services/api/src/platform/{rate-limit-deps,secrets}.ts`, `services/api/src/platform/middleware/{staff-guard,session-guard,rate-limit}.ts`, `packages/shared/src/model/keys.ts`.

## Verdict

| Item | Result |
|---|---|
| Permissions boundary (dev, prod) | **Unchanged.** Every action and resource of the new and changed roles is inside the current boundary (section 6). No JSON change, no size impact (dev 121, prod 156 characters left) |
| CFN execution policies (4 parts × 2 envs) | **Unchanged** (section 7) |
| Maintainer policies | **Unchanged** (section 7) |
| GitHub deploy and trust policies | Unchanged (no new stack, bucket or distribution) |
| `apply-iam.sh` for 008 | **Not needed for 008.** One carried-over owner action from 007 remains open (section 8) |
| Access Analyzer `validate-policy` | 0 findings on the draft `api-feedback` policy, the draft `api-admin` main/audit statements, and the repo boundaries (dev, prod) |
| Policy simulation | 50 of 50 cases as expected (section 5), simulated with the repo dev boundary |

## 1. `api-feedback` role (new): design for T025

All statements are role-scoped to exact ARNs. The role carries the env boundary (AppFunction default). Plan "Lambda functions" is followed, with one **hardening** (H-1): a `dynamodb:LeadingKeys` allow-list on the base table. The plan says that no `LeadingKeys` restriction is possible because the role reads both `IMPORT#*` and `USER#*`. A condition can list several patterns, and every base-table access of this role uses one of 3 partitions:

| Access (data-model §3 and §4) | Partition |
|---|---|
| session guard `PROFILE`, feedback put/get/resolve, vault `DOC#` (page resolution), BatchGet of the inbox | `USER#<sub>` |
| report creation: `META` (owner check), `PROP#`, `FILE#` | `IMPORT#<importId>` |
| rate-limit windows (`initRateLimitDeps()`, `UpdateItem ... ADD`) | `RATE#<scope>#<hash>` |

With the allow-list, pet partitions (`PET#*`), `CONFIG#*`, `AISPEND#*`, `DELETION#*` and the other system partitions are denied at the IAM layer. That enforces at the IAM layer the architecture §6 rule "staff never get access to pet data", for the only role whose S3 grant crosses users.

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| `MainItems` | `dynamodb:GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem`, `Query` | `table/truffe-pet-health-<env>-main` (table ARN only, **no** `index/*`) | `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*, IMPORT#*, RATE#*]` + `Null dynamodb:LeadingKeys = false` (same shape as the 002 F-02 `api-admin` statement) |
| `MainGsi2` | `dynamodb:Query` | `table/...-main/index/GSI2` only | none (KEYS_ONLY index, section 9 R-2) |
| `AuditAppend` | `dynamodb:PutItem` | `table/truffe-pet-health-<env>-audit` (table ARN, no index, no `Query`) | none. Covers the standalone `feedback.viewed` / `feedback.page_viewed` puts and the audit item of the resolve `TransactWriteItems` |
| `PageRenditions` | `s3:GetObject` | `documents` bucket `imports/*/pages/*` and `vault/*/pages/*` | none. Covers the presign signer and `HeadObject` (HEAD is authorised as `GetObject`) |
| `KmsViaS3` | `kms:Decrypt` (no `GenerateDataKey`: the role never writes) | the user-content key ARN | `StringEquals kms:ViaService = s3.eu-west-1.amazonaws.com` |
| `Ssm` | `ssm:GetParameter` | `/truffe-pet-health/<env>/api/cursor-hmac-key` (signed inbox cursor), `/truffe-pet-health/<env>/api/email-hmac-key` (the root of the `rate-subject` HMAC used by `initRateLimitDeps()`, `platform/secrets.ts`) | none |
| `StaffGuard` | `cognito-idp:AdminGetUser`, `cognito-idp:AdminListGroupsForUser` | the user pool ARN | none |

Not granted, on purpose: `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem`, `Scan`, any index other than GSI2, audit `Query`, `s3:PutObject*`, `s3:*Tagging`, `s3:DeleteObject`, `s3:ListBucket`, `kms:GenerateDataKey`, Bedrock, SES, `lambda:InvokeFunction`, `states:*`, any other Cognito action. `TransactWriteItems` and `BatchGetItem` have no IAM action of their own beyond the per-item actions: the resolve transaction needs `UpdateItem` on main (`USER#` key, so it passes `LeadingKeys`) and `PutItem` on audit.

The rendered statements (dev, account id resolved) are 1,625 characters minified. That is a role inline policy, so it does not count against the boundary limit.

CDK sketch (T025, `infra/lib/constructs/feedback.ts`). Use `addToRolePolicy`, not `table.grantReadWriteData`, because the generic grants add `index/*`, `DeleteItem`, `BatchWriteItem` and `ConditionCheckItem`:

```ts
export const FEEDBACK_LEADING_KEYS = ['USER#*', 'IMPORT#*', 'RATE#*'] as const;
export const FEEDBACK_MAIN_ACTIONS = ['dynamodb:GetItem', 'dynamodb:BatchGetItem', 'dynamodb:PutItem',
  'dynamodb:UpdateItem', 'dynamodb:Query'] as const;
// MainItems: resources [mainTable.tableArn], conditions { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...FEEDBACK_LEADING_KEYS] }, Null: { 'dynamodb:LeadingKeys': 'false' } }
// MainGsi2:  ['dynamodb:Query'] on `${mainTable.tableArn}/index/${MAIN_INDEX.GSI2}`
// AuditAppend: ['dynamodb:PutItem'] on [auditTable.tableArn]
// PageRenditions: ['s3:GetObject'] on documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*/pages/*`), documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*/pages/*`)
// KmsViaS3: ['kms:Decrypt'] on [userContentKey.keyArn], { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } }
// Ssm: ['ssm:GetParameter'] on ssmArn(api/cursor-hmac-key), ssmArn(api/email-hmac-key)
// StaffGuard: ['cognito-idp:AdminGetUser', 'cognito-idp:AdminListGroupsForUser'] on [userPool.userPoolArn]
```

The page keys are `imports/<sub>/<importId>/<fileId>/pages/<n>.webp` and `vault/<sub>/<docId>/pages/<n>.webp` (`packages/shared/src/model/keys.ts`, lines 208 and 239). Ids are Id26, so no original key (`.../original`) can contain a `/pages/` segment, and the two wildcard patterns cannot match an original.

## 2. `api-admin` (changed)

| Change | Check |
|---|---|
| `ADMIN_LEADING_KEYS` = `['USER#*', 'DELETION#*', 'RATE#*', 'CONFIG#*', 'AISPEND#*']` | `AISPEND#<yyyy-mm>/TOTAL` `GetItem` for the gauge: allowed only after the change (simulated). `CONFIG#ai/CURRENT` and `HIST#` `Put`, and the history `Query`, are already covered by `CONFIG#*`. The support quota reset (`USER#<sub>/QUOTA#<month>`, CL-28) is already covered by `USER#*`. `IMPORT#*` and `PET#*` stay denied |
| Config transaction (data-model §4, AP-58): `Put` main `CONFIG#ai/CURRENT` + `Put` main `CONFIG#ai/HIST#…` + `Put` audit | No new IAM action: the 2 main items need `PutItem` with leading key `CONFIG#ai` (already in the F-02 statement); the audit item needs `PutItem` on the audit table ARN (already in the F-02 statement 2). There is no `dynamodb:TransactWriteItems` IAM action. The CDK change in T025 is **only** the `AISPEND#*` entry. Do not add a table-level `grant*` call: it would add unconditioned actions that bypass F-02 |
| Audit immutability | The boundary `AuditAppendOnly` Deny (`UpdateItem`, `DeleteItem`, `BatchWriteItem` on `table/truffe-pet-health-<env>-audit*`) is unchanged; `api-admin` has no `UpdateItem` on audit; simulated `explicitDeny` |
| Env `AI_ALLOWED_MODELS`, `AI_DEFAULTS` | No IAM effect. The admin role gets **no** Bedrock (approval flags are data, not permissions) |
| Documents KMS key | Still **not** granted to `api-admin` (architecture §6); the FR-212 path lives only in `api-feedback` |

## 3. `api-imports` and `import-worker` (changed): nothing new

| Role | 008 accesses | Existing grant that covers them |
|---|---|---|
| `api-imports` | `GetItem CONFIG#ai/CURRENT` (consistent), `GetItem AISPEND#<utc-month>/TOTAL` (consistent), `GetItem QUOTA#`, `PROFILE` (AP-57); `META` pins on create, submit and retry (`PutItem`/`UpdateItem`); `GET /v1/me/import-allowance` | `API_IMPORTS_TABLE_ACTIONS` on the main table ARN without a `LeadingKeys` condition (`GetItem`, `PutItem`, `UpdateItem`, ...). The new route reuses the function; no S3 or KMS change |
| `import-worker` | `GetItem CONFIG#ai/CURRENT` (60 s cache); `UpdateItem AISPEND#…/TOTAL ADD` (007), then `UpdateItem SET alert<t>At` with `attribute_not_exists` (conditional marker) | `IMPORT_WORKER_TABLE_ACTIONS` (`GetItem`, `UpdateItem`) on the main table ARN, no condition. A conditional update needs no extra action; a failed condition is a `ConditionalCheckFailedException`, not an access error |
| both | `modelSettings` → Bedrock `inferenceConfig` (`maxTokens`, `temperature`) | Same `bedrock:InvokeModel` call, same resources; no new action (no streaming). The narrowing list stays the 007 `allowedModels` (plan "Bedrock") |

## 4. FR-212 exception and scan gate (review against architecture §6)

| §6 condition | How 008 meets it | Layer |
|---|---|---|
| Only `api-feedback` | Only role with `s3:GetObject` on page renditions that does not serve the page owner. `api-admin` keeps no S3 and no documents KMS | IAM (T025 test: no other staff-facing role gains `GetObject` on `vault/*` or `imports/*`) |
| GET only, `pages/` renditions only | `PageRenditions` covers 2 patterns; originals, `uploads/*` and `photos/*` are denied (simulated); no `PutObject`/tagging/delete | IAM |
| 60 s | `getSignedUrl(..., { expiresIn: 60 })`; a presigned URL cannot outlive the Lambda session credentials, which last longer than 60 s, so the 60 s value is the real bound | code (T015 test asserts `X-Amz-Expires=60`) |
| Support role only | Staff guard per route with the allow-list `['support']` on `GET /v1/admin/feedback/{id}/page`; live Cognito check (`AdminGetUser` + `AdminListGroupsForUser`) | code + live Cognito (IAM cannot tell callers apart: one role per function) |
| Permission valid | `page-access.ts`: `status = open`, `pagePermissionUntil > now`, `category = extraction_problem` with `importRef` | code |
| Audited before the response | `PutItem feedback.page_viewed` on audit, then the URL; on failure 503 and no URL | code; IAM grants audit `PutItem` only |
| Scan gate unchanged | The documents bucket policy still denies `GetObject`/`GetObjectVersion` on `uploads/*` and `vault/*` unless `scan-status = clean` (scanner exempt only). `api-feedback` is **not** added to any exemption. Vault pages are written clean by `doc-processor` (006 D3); `imports/*` is not a scanned prefix and is written clean by `doc-processor` only (007). A presigned GET is evaluated at request time as the `api-feedback` role, so the gate applies to it | bucket policy (no change; T027 checks that synth adds no `aws:PrincipalArn` exemption) |

Accepted residual: IAM cannot scope `vault/*/pages/*` or `imports/*/pages/*` to the sub of one feedback item. The per-request control is the code decision (owner of the feedback = `<sub>` segment of the key, built only by `keys.ts` from stored ids, never from request input) plus the audit entry. T035 must review this path.

## 5. Policy simulation

`aws iam simulate-custom-policy` (read-only), with the draft role statements (`--policy-input-list`), the **repo** dev boundary (`--permissions-boundary-policy-input-list`), `aws:RequestedRegion = eu-west-1`, account 704031302855, a placeholder KMS key id and pool id. The simulator does **not** evaluate the bucket policy (scan gate) or the KMS key policy, so those rows show identity-side decisions only. The live dev boundary (v5) differs from the repo only in the Bedrock statements (section 8), so the non-Bedrock rows are the same against the live boundary.

| Role | Action | Resource | Context | Expected | Decision | |
|---|---|---|---|---|---|---|
| api-feedback | `s3:GetObject` | `documents/imports/<sub>/<i>/<f>/pages/1.webp` | - | allowed | allowed | PASS |
| api-feedback | `s3:GetObject` | `documents/vault/<sub>/<d>/pages/2.webp` | - | allowed | allowed | PASS |
| api-feedback | `s3:GetObject` | `documents/vault/<sub>/<d>/original` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/imports/<sub>/<i>/<f>/original` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/uploads/<sub>/imports/<i>/f.pdf` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/photos/<sub>/p.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/imports/.../pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/uploads/<sub>/x` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/vault/<sub>/<d>/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObjectTagging` | `documents/vault/<sub>/<d>/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:DeleteObject` | `documents/imports/.../pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `kms:Decrypt` | user-content key | ViaService = s3.eu-west-1 | allowed | allowed | PASS |
| api-feedback | `kms:Decrypt` | user-content key | (no ViaService) | denied | implicitDeny | PASS |
| api-feedback | `kms:GenerateDataKey` | user-content key | ViaService = s3.eu-west-1 | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:GetItem` | main | LeadingKeys = USER#sub | allowed | allowed | PASS |
| api-feedback | `dynamodb:GetItem` | main | LeadingKeys = IMPORT#01J | allowed | allowed | PASS |
| api-feedback | `dynamodb:UpdateItem` | main | LeadingKeys = RATE#feedback-sub#h | allowed | allowed | PASS |
| api-feedback | `dynamodb:PutItem` | main | LeadingKeys = USER#sub | allowed | allowed | PASS |
| api-feedback | `dynamodb:BatchGetItem` | main | LeadingKeys = USER#sub | allowed | allowed | PASS |
| api-feedback | `dynamodb:GetItem` | main | LeadingKeys = PET#01J | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:PutItem` | main | LeadingKeys = CONFIG#ai | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:GetItem` | main | (no leading key) | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:Query` | main/index/GSI2 | - | allowed | allowed | PASS |
| api-feedback | `dynamodb:Query` | main/index/GSI1 | - | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:DeleteItem` | main | LeadingKeys = USER#sub | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:Scan` | main | - | denied | explicitDeny (boundary `DenyScan`) | PASS |
| api-feedback | `dynamodb:PutItem` | audit | - | allowed | allowed | PASS |
| api-feedback | `dynamodb:UpdateItem` | audit | - | denied | explicitDeny (boundary `AuditAppendOnly`) | PASS |
| api-feedback | `dynamodb:DeleteItem` | audit | - | denied | explicitDeny | PASS |
| api-feedback | `dynamodb:Query` | audit | - | denied | implicitDeny | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/api/cursor-hmac-key` | - | allowed | allowed | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/api/email-hmac-key` | - | allowed | allowed | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/imports/extractor-mode` | - | denied | implicitDeny | PASS |
| api-feedback | `cognito-idp:AdminGetUser` | user pool | ResourceTag/Environment = dev | allowed | allowed | PASS |
| api-feedback | `cognito-idp:AdminListGroupsForUser` | user pool | ResourceTag/Environment = dev | allowed | allowed | PASS |
| api-feedback | `cognito-idp:AdminAddUserToGroup` | user pool | ResourceTag/Environment = dev | denied | implicitDeny | PASS |
| api-feedback | `bedrock:InvokeModel` | `inference-profile/eu.amazon.nova-lite-v1:0` | - | denied | implicitDeny | PASS |
| api-feedback | `ses:SendEmail` | `identity/example.com` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `truffe-pet-health-prod-documents-<acct>/vault/.../pages/1.webp` | - | denied | explicitDeny (boundary `DenyOtherEnv`) | PASS |
| api-admin (008) | `dynamodb:GetItem` | main | LeadingKeys = AISPEND#2026-12 | allowed | allowed | PASS |
| api-admin (008) | `dynamodb:PutItem` | main | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| api-admin (008) | `dynamodb:Query` | main | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| api-admin (008) | `dynamodb:UpdateItem` | main | LeadingKeys = USER#sub | allowed | allowed | PASS |
| api-admin (008) | `dynamodb:GetItem` | main | LeadingKeys = PET#01J | denied | implicitDeny | PASS |
| api-admin (008) | `dynamodb:GetItem` | main | LeadingKeys = IMPORT#01J | denied | implicitDeny | PASS |
| api-admin (008) | `dynamodb:DeleteItem` | main | LeadingKeys = CONFIG#ai | denied | implicitDeny | PASS |
| api-admin (008) | `dynamodb:PutItem` | audit | - | allowed | allowed | PASS |
| api-admin (008) | `dynamodb:UpdateItem` | audit | - | denied | explicitDeny | PASS |
| api-admin (008) | `dynamodb:DeleteItem` | audit | - | denied | explicitDeny | PASS |
| api-admin (008) | `dynamodb:BatchWriteItem` | audit | - | denied | explicitDeny | PASS |

Result: **50 / 50** as expected.

## 6. Boundary coverage (why it is unchanged)

| Role action | Boundary statement |
|---|---|
| DynamoDB `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem` (`*Item`), `Query` on `table/truffe-pet-health-<env>-*` (main, audit, index ARNs) | `DdbItems` |
| `s3:GetObject` on the documents bucket | `S3Env` (`s3:GetObject*` on `truffe-pet-health-<env>-*`) |
| `kms:Decrypt` via S3 | `KmsViaService` |
| `ssm:GetParameter` on `/truffe-pet-health/<env>/api/*` | `SsmConfig` |
| `cognito-idp:AdminGetUser`, `AdminListGroupsForUser` | `CognitoAdmin` (`AdminGetUser`, `Admin*Group*`; pool tagged `Environment = <env>`) |
| Logs, X-Ray (AppFunction defaults; log group `/aws/lambda/truffe-pet-health-<env>-api-feedback`) | `Logs`, `NoResourceLevel` |

Sizes stay unchanged: dev 6,023 / 6,144 (121 left), prod 5,988 / 6,144 (156 left). No compaction is needed.

## 7. CFN execution and maintainer policies

- **CFN execution (unchanged)**: the new function `truffe-pet-health-<env>-api-feedback` (34 characters) and its role (CDK name prefixed `TruffePetHealth-<Env>-`) fall under `lambda:*` on `function:truffe-pet-health-<env>-*` (part 1) and under the boundary-conditioned `iam:CreateRole`/`PutRolePolicy` (part 4). The 30-day log group `/aws/lambda/truffe-pet-health-<env>-api-feedback` is covered by part 2. The HTTP API routes and integrations are covered by `apigateway:*` on `/apis/*` (part 3), and the Lambda permission for API Gateway by `lambda:*` on the function. The Logs Insights widget on the existing dashboard is covered by `cloudwatch:PutDashboard` on `dashboard/truffe-pet-health-<env>-*` (part 2). The plan adds no new resource type (no alarm, metric filter, schedule, state machine or ESM).
- **Maintainers (unchanged)**: feedback, config and spend items live in `main`. The read-only and operator maintainers can read dev items only; prod item reads are denied (`DevMainTableItems` is dev only). Audit `Query` on both envs is unchanged; audit entries hold ids and the config `reason`, never the feedback text. `NoUserContentDecryptForMaintainers` keeps page renditions unreadable for maintainers.

## 8. Owner actions

1. **For 008: none.** No `iam/*.json` file changes, so `apply-iam.sh` is not needed for this slice.
2. **Carried over from 007 (still open, not caused by 008):** the live dev boundary `truffe-pet-health-dev-app-permissions-boundary` is at **v5**, which still holds the pre-SEC-007-01 statements `BedrockEuProfiles` + `BedrockEuModels` (`eu-*::foundation-model/*`). The repo file holds the merged `BedrockEea` with the 6 EEA regions (README changelog, 2026-12-27). As recorded in 007, the owner must run `bash iam/apply-iam.sh --profile <admin-profile>` **before the first prod deploy**. It is not blocking for dev (the CDK `import-worker` role is narrower than the live boundary). The prod boundary was not read (no `*-prod-*` access in this task).

## 9. Findings routed

| Id | To | Finding / instruction |
|---|---|---|
| F-1 (H-1) | T025 (aws-infrastructure-engineer) | Build the `api-feedback` main-table statement with `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*, IMPORT#*, RATE#*]` + `Null = false`, table ARN only (section 1). Export `FEEDBACK_LEADING_KEYS` and assert it in `infra/test/feedback.test.ts`. If a backend task adds an access to another partition, extend the list explicitly (never drop the condition). The plan text "no LeadingKeys restriction possible" is superseded |
| F-2 | T025 | Use `addToRolePolicy` with the exact actions; **no** `table.grant*Data`, `bucket.grantRead` or `key.grantDecrypt` (they add `index/*`, `DeleteItem`/`BatchWriteItem`, `GetObjectVersion`/`List*`, bucket-wide resources or `kms:DescribeKey` without `ViaService`). CDK tests: the 7 statements above exactly; no `s3:PutObject*`, `*Tagging`, `DeleteObject`, `ListBucket`; no `bedrock:*`, `ses:*`; audit statement = `PutItem` only on the table ARN; Query on `index/GSI2` only |
| F-3 | T025 | `api-admin`: only `ADMIN_LEADING_KEYS` += `'AISPEND#*'`; no new grant call for the transaction (section 2). Extend the existing `api-stack.test.ts` assertion of the F-02 statement and keep the "audit: PutItem + Query only" assertion |
| F-4 | T025 | Invariant test: no role except the 007 ones and `api-feedback` gains `s3:GetObject` on `vault/*` or `imports/*`; the documents bucket policy gains no new `aws:PrincipalArn` exemption (scan gate unchanged) |
| F-5 | T015 (backend) and T025 | Without `s3:ListBucket` (on purpose), `HeadObject` on a **missing** key returns **403**, not 404. A vault page that is not `scan-status = clean` also returns 403 (scan gate). `page-access` must map both 403 and 404 from `HeadObject` to `page_unavailable` (and never to 500). Do not add `ListBucket` to fix this |
| F-6 | T015 | Presign with `expiresIn: 60` and build the key only through `keys.ts` from stored ids (`importRef.importId/fileId/page` or `docId`, the feedback owner's `<sub>`), never from the request. The URL is never logged (log-hygiene test) |
| F-7 | T026 (cicd) | No IAM change for CI or smoke; the deploy role needs nothing new (same stacks, bucket and distribution) |
| F-8 | T027 (IAM reconciliation) | After synth: (a) the `api-feedback` statements equal section 1 (including S3 resources `imports/*/pages/*` and `vault/*/pages/*` exactly); (b) the `api-admin` `LeadingKeys` list equals section 2; (c) the boundary `AuditAppendOnly` deny is still present and no app role has `UpdateItem`/`DeleteItem`/`BatchWriteItem` on the audit ARN; (d) every new role carries the boundary; (e) re-run this simulation table against the synthesized policies; (f) re-check the live dev boundary version (still v5 unless the owner applied) |
| R-1 (residual, T035) | security review | IAM cannot bind a page GET to the sub of one feedback item (section 4); the control is the code decision plus the audit entry before the URL. The same role serves user-facing `POST /v1/feedback`: its S3 read grant is reachable only through the `page.ts` route behind the support-only staff guard. T035 should confirm that no other route module of `api-feedback` imports the S3 client or the presigner |
| R-2 (residual, accepted) | T035 | `Query` on `index/GSI2` is unconditioned. GSI2 is KEYS_ONLY and shared with other sparse work queues, so the role could read **keys** (ids, `GSI2PK/SK`) of other GSI2 entries, never their attributes: `BatchGetItem` of their base items stays bound by `LeadingKeys`. The code queries only `FEEDBACK#open` and `FEEDBACK#resolved` |
| R-3 (verify in T038) | dev acceptance | The resolve and config transactions rely on DynamoDB evaluating `LeadingKeys` per item inside `TransactWriteItems` (the 002 `api-admin` writes already use the same model). The dev acceptance runs of T032/T038 (`us-072` resolve, `ai-governance` config switch) are the live proof; an `AccessDeniedException` there is a T027 item, not a reason to drop the condition |

## 10. Validation evidence

- Access Analyzer `validate-policy` (IDENTITY_POLICY, eu-west-1): `api-feedback` draft: 0 findings. `api-admin` 008 main + audit statements: 0. `iam/cdk/app-permissions-boundary-dev.json` (rendered): 0. `iam/cdk/app-permissions-boundary-prod.json` (rendered, local file only): 0.
- `aws iam get-policy` / `get-policy-version` on the dev boundary: default version v5, which differs from the repo only in the Bedrock statements (section 8).
- Size check: the boundaries are not modified (dev 6,023, prod 5,988 rendered characters).
- No AWS write, no Bedrock call, no prod resource read.

## 11. Post-synth reconciliation (T027)

Done 2026-12-28: see [iam-reconciliation.md](iam-reconciliation.md). F-8 (a) to (f) all pass on the synthesized dev and prod assemblies; no `iam/*.json` change; `apply-iam.sh` not needed for 008.
