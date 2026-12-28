# IAM reconciliation after synth: 008-ai-governance-feedback (T027)

Date: 2026-12-28 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-017 (FR-194, FR-212) · Pre-check: [iam-precheck.md](iam-precheck.md) (T006), item F-8

Inputs: `infra/cdk.out` from `npm run synth` (dev, 2026-12-28 03:15, after T025) and the prod assembly of `npm run synth:prod` (2026-12-28 03:10, after the last infra change at 02:54; the only later source edit is `services/api/src/admin/user-metadata.ts`, application code with no IAM effect). Every `AWS::IAM::Role` and `AWS::IAM::Policy` of the 9 dev and 8 prod stacks was extracted and compared. Code read: `infra/lib/constructs/feedback.ts`, `infra/lib/stacks/api-stack.ts` (`ADMIN_LEADING_KEYS`), `infra/lib/constructs/imports.ts`, `infra/lib/stacks/observability-stack.ts` (diff against the branch base `5989d5d`), `services/api/src/feedback/**`, `services/api/src/platform/{cursor,secrets}.ts`.

## Verdict

**PASS. No IAM gap. No `iam/*.json` change, no README changelog entry, `apply-iam.sh` is not needed for 008.**

| F-8 item | Result |
|---|---|
| (a) `api-feedback` statements equal iam-precheck section 1 | **Equal**, dev and prod: 7 Sids (`MainItems`, `MainGsi2`, `AuditAppend`, `PageRenditions`, `KmsViaS3`, `Ssm`, `StaffGuard`) + the AppFunction X-Ray statement + `AWSLambdaBasicExecutionRole`. S3 resources are exactly `documents/imports/*/pages/*` and `documents/vault/*/pages/*`, action `s3:GetObject` only |
| (b) `api-admin` `LeadingKeys` | `[USER#*, DELETION#*, RATE#*, CONFIG#*, AISPEND#*]` + `Null = false`, table ARN only. The only 008 change. Audit statement unchanged (`PutItem`, `Query` on the audit table and its GSI1/GSI2) |
| (c) Audit-table deny | Boundary `AuditAppendOnly` unchanged (repo files not modified since 007). **No** synthesized role in either env has `UpdateItem`, `DeleteItem` or `BatchWriteItem` on the audit ARN (script over all 38 dev / 35 prod roles). Simulated `explicitDeny` for api-feedback, api-admin, api-imports |
| (d) Boundary on every role | 38 / 38 dev roles carry `truffe-pet-health-dev-app-permissions-boundary`; 35 / 35 prod roles carry `truffe-pet-health-prod-app-permissions-boundary`. The 3 extra dev roles are pre-existing (S3 auto-delete providers of Data and Web, malware-scan self-test) |
| (e) Simulation re-run on synthesized policies | **68 / 68** as expected in dev and **68 / 68** in prod (same decisions; the prod run tests the other-env row against the dev bucket), section 3 |
| (f) Live dev boundary | Still **v5** (updated 2026-12-24). Differs from the repo only in `BedrockEuProfiles` + `BedrockEuModels` (live) versus `BedrockEea` (repo): the open 007 owner action, unchanged by 008 |
| Boundary coverage | Every action and resource of the 4 roles is inside the env boundary (the simulation allowed every expected-allowed row with the boundary applied). Boundary sizes unchanged: dev 6,023, prod 5,988 rendered characters (limit 6,144) |
| CFN execution policies | Cover the 008 resources (section 4). No new resource type in any stack |
| Maintainer, GitHub deploy and trust policies | Unchanged and sufficient (section 4) |
| Scan gate | Documents bucket policy unchanged in both envs: `ScanGateDenyReadUnlessClean` keeps the scanner as its only `aws:PrincipalArn` exemption; `api-feedback` appears in no bucket policy |
| Access Analyzer `validate-policy` | 0 findings on the 8 synthesized role policies (4 roles × 2 envs, rendered with account 704031302855) and on both repo boundaries |

## 1. Synthesized roles (dev; prod identical after env normalisation except where noted)

| Role | 008 IAM delta | Matches T006 |
|---|---|---|
| `api-feedback` (new) | 7 statements of iam-precheck section 1, built with `addToRolePolicy`, no `grant*`; no `index/*` other than `GSI2`; no `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem`, `Scan`; no S3 write, tagging, delete or list; no `kms:GenerateDataKey`; no Bedrock, SES, Lambda invoke, Step Functions | yes |
| `api-admin` | `AISPEND#*` appended to the `LeadingKeys` list; nothing else (no S3, no documents KMS, no Bedrock) | yes |
| `api-imports` | **No IAM delta** (only env `AI_DEFAULTS`, `AI_ALLOWED_MODELS` and the new route `GET /v1/me/import-allowance` on the same function). The existing unconditioned item actions on the main table cover `CONFIG#ai`, `AISPEND#`, `QUOTA#` reads and the `META` pins. Prod lacks the dev-only `imports/extractor-mode` SSM resource (007 design, not a drift) | yes |
| `import-worker` | **No IAM delta** (env only). `GetItem` / `UpdateItem` on the main table cover the config read and the conditional `alert<t>At` marker. Bedrock statements are the 007 narrowing list (3 profiles, 6 EEA regions), unchanged | yes |

Code-side check of the `api-feedback` grant: the function imports the S3 client only in `feedback/page-access.ts` (`HeadObject`) and `feedback/routes/page.ts` (`GetObject` presign), reads exactly the two SSM keys `api/cursor-hmac-key` (`platform/cursor.ts`, inbox cursor) and `api/email-hmac-key` (`platform/secrets.ts`, rate-limit subject), and touches only `USER#`, `IMPORT#` and `RATE#` partitions plus the GSI2 `FEEDBACK#<status>` query. Nothing in the code needs an action that the role lacks.

## 2. Invariants over all roles (F-4)

`s3:GetObject` on `vault/*` or `imports/*` in the synthesized assembly (dev and prod identical): `api-documents` (`vault/*`, owner path), `account-export-worker` (`vault/*/original`, `photos/*`), `api-imports` and `import-worker` (`imports/*`, `vault/*/pages/*`, 007), `doc-processor`, the AV scanner, and `api-feedback` (`imports/*/pages/*`, `vault/*/pages/*`). The only new entry is `api-feedback`; no staff-facing role other than it reads user content (`api-admin` has no S3 and no documents KMS). No synthesized statement has a wildcard action (`*` or `service:*`).

## 3. Policy simulation (synthesized policies + repo boundary)

`aws iam simulate-custom-policy` (read-only API, no resource is read), with the extracted policy of each role (`--policy-input-list`), the repo env boundary (`--permissions-boundary-policy-input-list`), `aws:RequestedRegion = eu-west-1`, account 704031302855, a placeholder KMS key id and pool id. The simulator does not evaluate the bucket policy (scan gate) or the KMS key policy: these rows are identity-side decisions. The prod run used the prod policies and the repo prod boundary with prod ARN strings (pure policy evaluation, no prod resource touched); its 68 decisions are identical to dev (the other-env row reads the dev bucket from prod). The table shows the dev run (`documents` = `truffe-pet-health-dev-documents-<acct>`, `main`/`audit` = the dev tables).

| Role | Action | Resource | Context | Expected | Decision | |
|---|---|---|---|---|---|---|
| api-feedback | `s3:GetObject` | `documents/imports/sub1/imp1/fil1/pages/1.webp` | - | allowed | allowed | PASS |
| api-feedback | `s3:GetObject` | `documents/vault/sub1/doc1/pages/2.webp` | - | allowed | allowed | PASS |
| api-feedback | `s3:GetObject` | `documents/vault/sub1/doc1/original` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/imports/sub1/imp1/fil1/original` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/uploads/sub1/imports/imp1/f.pdf` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `documents/photos/sub1/p.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObjectVersion` | `documents/vault/sub1/doc1/pages/2.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/imports/sub1/imp1/fil1/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/uploads/sub1/x` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObject` | `documents/vault/sub1/doc1/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:PutObjectTagging` | `documents/vault/sub1/doc1/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:DeleteObject` | `documents/imports/sub1/imp1/fil1/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:ListBucket` | `documents` | - | denied | implicitDeny | PASS |
| api-feedback | `kms:Decrypt` | `user-content key` | ViaService = s3.eu-west-1 | allowed | allowed | PASS |
| api-feedback | `kms:Decrypt` | `user-content key` | - | denied | implicitDeny | PASS |
| api-feedback | `kms:GenerateDataKey` | `user-content key` | ViaService = s3.eu-west-1 | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:GetItem` | `main` | LeadingKeys = USER#sub1 | allowed | allowed | PASS |
| api-feedback | `dynamodb:GetItem` | `main` | LeadingKeys = IMPORT#01J | allowed | allowed | PASS |
| api-feedback | `dynamodb:Query` | `main` | LeadingKeys = IMPORT#01J | allowed | allowed | PASS |
| api-feedback | `dynamodb:UpdateItem` | `main` | LeadingKeys = RATE#feedback-create-sub#h | allowed | allowed | PASS |
| api-feedback | `dynamodb:PutItem` | `main` | LeadingKeys = USER#sub1 | allowed | allowed | PASS |
| api-feedback | `dynamodb:BatchGetItem` | `main` | LeadingKeys = USER#sub1 | allowed | allowed | PASS |
| api-feedback | `dynamodb:GetItem` | `main` | LeadingKeys = PET#01J | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:PutItem` | `main` | LeadingKeys = CONFIG#ai | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:GetItem` | `main` | LeadingKeys = AISPEND#2026-12 | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:GetItem` | `main` | - | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:Query` | `main/index/GSI2` | - | allowed | allowed | PASS |
| api-feedback | `dynamodb:Query` | `main/index/GSI1` | - | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:DeleteItem` | `main` | LeadingKeys = USER#sub1 | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:BatchWriteItem` | `main` | LeadingKeys = USER#sub1 | denied | implicitDeny | PASS |
| api-feedback | `dynamodb:Scan` | `main` | - | denied | explicitDeny | PASS |
| api-feedback | `dynamodb:PutItem` | `audit` | - | allowed | allowed | PASS |
| api-feedback | `dynamodb:UpdateItem` | `audit` | - | denied | explicitDeny | PASS |
| api-feedback | `dynamodb:DeleteItem` | `audit` | - | denied | explicitDeny | PASS |
| api-feedback | `dynamodb:Query` | `audit` | - | denied | implicitDeny | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/api/cursor-hmac-key` | - | allowed | allowed | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/api/email-hmac-key` | - | allowed | allowed | PASS |
| api-feedback | `ssm:GetParameter` | `/truffe-pet-health/dev/imports/extractor-mode` | - | denied | implicitDeny | PASS |
| api-feedback | `cognito-idp:AdminGetUser` | `user pool` | ResourceTag/Environment = dev | allowed | allowed | PASS |
| api-feedback | `cognito-idp:AdminListGroupsForUser` | `user pool` | ResourceTag/Environment = dev | allowed | allowed | PASS |
| api-feedback | `cognito-idp:AdminAddUserToGroup` | `user pool` | ResourceTag/Environment = dev | denied | implicitDeny | PASS |
| api-feedback | `bedrock:InvokeModel` | `inference-profile/eu.amazon.nova-lite-v1:0` | - | denied | implicitDeny | PASS |
| api-feedback | `ses:SendEmail` | `identity/example.com` | - | denied | implicitDeny | PASS |
| api-feedback | `s3:GetObject` | `truffe-pet-health-prod-documents-<acct>/vault/sub1/doc1/pages/1.webp` (other env) | - | denied | explicitDeny (boundary `DenyOtherEnv`) | PASS |
| api-admin | `dynamodb:GetItem` | `main` | LeadingKeys = AISPEND#2026-12 | allowed | allowed | PASS |
| api-admin | `dynamodb:PutItem` | `main` | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| api-admin | `dynamodb:Query` | `main` | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| api-admin | `dynamodb:UpdateItem` | `main` | LeadingKeys = USER#sub1 | allowed | allowed | PASS |
| api-admin | `dynamodb:UpdateItem` | `main` | LeadingKeys = AISPEND#2026-12 | allowed | allowed | PASS |
| api-admin | `dynamodb:GetItem` | `main` | LeadingKeys = PET#01J | denied | implicitDeny | PASS |
| api-admin | `dynamodb:GetItem` | `main` | LeadingKeys = IMPORT#01J | denied | implicitDeny | PASS |
| api-admin | `dynamodb:DeleteItem` | `main` | LeadingKeys = CONFIG#ai | denied | implicitDeny | PASS |
| api-admin | `dynamodb:PutItem` | `audit` | - | allowed | allowed | PASS |
| api-admin | `dynamodb:UpdateItem` | `audit` | - | denied | explicitDeny | PASS |
| api-admin | `dynamodb:DeleteItem` | `audit` | - | denied | explicitDeny | PASS |
| api-admin | `dynamodb:BatchWriteItem` | `audit` | - | denied | explicitDeny | PASS |
| api-admin | `s3:GetObject` | `documents/vault/sub1/doc1/pages/1.webp` | - | denied | implicitDeny | PASS |
| api-admin | `kms:Decrypt` | `user-content key` | ViaService = s3.eu-west-1 | denied | implicitDeny | PASS |
| api-admin | `bedrock:InvokeModel` | `inference-profile/eu.amazon.nova-lite-v1:0` | - | denied | implicitDeny | PASS |
| api-imports | `dynamodb:GetItem` | `main` | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| api-imports | `dynamodb:GetItem` | `main` | LeadingKeys = AISPEND#2026-12 | allowed | allowed | PASS |
| api-imports | `dynamodb:UpdateItem` | `main` | LeadingKeys = IMPORT#01J | allowed | allowed | PASS |
| api-imports | `dynamodb:UpdateItem` | `audit` | - | denied | explicitDeny | PASS |
| api-imports | `dynamodb:PutItem` | `audit` | - | denied | implicitDeny | PASS |
| import-worker | `dynamodb:GetItem` | `main` | LeadingKeys = CONFIG#ai | allowed | allowed | PASS |
| import-worker | `dynamodb:UpdateItem` | `main` | LeadingKeys = AISPEND#2026-12 | allowed | allowed | PASS |
| import-worker | `dynamodb:PutItem` | `audit` | - | denied | implicitDeny | PASS |
| import-worker | `dynamodb:Scan` | `main` | - | denied | explicitDeny | PASS |

Result: **dev 68 / 68, prod 68 / 68** as expected (26 allowed, 9 explicit denies from the boundary `DenyScan` / `AuditAppendOnly` / `DenyOtherEnv`, 33 implicit denies). The 50 rows of iam-precheck section 5 are all included (now on the synthesized policies instead of the draft), plus 18 new rows: `GetObjectVersion`, `ListBucket`, `AISPEND#` and `IMPORT#` Query for api-feedback, api-admin S3 / KMS / Bedrock denies and `AISPEND#` update, and the api-imports / import-worker rows of iam-precheck section 3.

## 4. CFN execution, maintainer and GitHub policies

| 008 resource (dev name) | Covered by |
|---|---|
| `AWS::Lambda::Function` `truffe-pet-health-dev-api-feedback` and its 5 `AWS::Lambda::Permission` | part 1, `function:truffe-pet-health-dev-*` |
| `AWS::IAM::Role` / `AWS::IAM::Policy` `TruffePetHealth-Dev-Api-FeedbackFunctionServiceRole…` | part 4, `role/TruffePetHealth-Dev-*`, `iam:CreateRole`/`PutRolePolicy` conditioned on the dev boundary; `iam:PassRole` on the same prefix |
| `AWS::Logs::LogGroup` `/aws/lambda/truffe-pet-health-dev-api-feedback` (30 days) | part 2, `log-group:/aws/lambda/truffe-pet-health-dev-*` |
| 5 `AWS::ApiGatewayV2::Route` + 1 `Integration` (feedback) and 1 route on api-imports | part 3, `apigateway:*` verbs on `/apis/*` |
| Dashboard Logs Insights widget (Observability) | part 2, `cloudwatch:PutDashboard` on `dashboard/truffe-pet-health-dev-*` (existing dashboard) |

The full list of resource types in the dev assembly is the 007 list (no new type: no alarm, metric filter, schedule, state machine or event source mapping in 008). Prod files mirror dev with the `prod` prefixes. Maintainers: the read-only and admin log statements already cover `/aws/lambda/truffe-pet-health-*`; feedback, config and spend items live in `main`, so the existing dev-only item reads and the prod deny apply unchanged. GitHub deploy and trust: same stacks, bucket and distribution, nothing new.

## 5. Observations (no change required)

| Id | To | Observation |
|---|---|---|
| O-1 (low, accepted) | T035 (security review) | `ADMIN_LEADING_KEYS` grants all four item actions (`GetItem`, `PutItem`, `Query`, `UpdateItem`) on `AISPEND#*`, while `api-admin` only reads the month total (simulated: `UpdateItem AISPEND#2026-12` allowed). A compromised `api-admin` could rewrite the spend total and so lift the pause; it can already rewrite `CONFIG#ai` (including the cap) through the same statement, so the blast radius does not grow. Splitting the statement (read-only on `AISPEND#*`) is possible later; it is not needed for 008 |
| O-2 (residuals carried) | T035, T038 | R-1 (page GET not bindable to one feedback's sub by IAM), R-2 (unconditioned KEYS_ONLY GSI2 query) and R-3 (`LeadingKeys` per item in `TransactWriteItems`, live proof in T038) of iam-precheck section 9 are unchanged by the implementation |

## 6. Owner actions

1. **For 008: none.** No `iam/*.json` change, so `apply-iam.sh` is not needed for this slice.
2. **Carried over from 007 (open, not caused by 008):** the live dev boundary is still v5 with the pre-SEC-007-01 Bedrock statements. Run `bash iam/apply-iam.sh --profile <admin-profile>` before the first prod deploy (it also creates or updates the prod boundary from the repo file). Not blocking for dev.

## 7. Validation evidence

- `npm run synth` (dev) succeeded (3 expected config warnings: dummy account, no alarm email, no fallback sender). The prod assembly of `npm run synth:prod` was taken before the dev synth (not re-run: no infra source changed after it).
- Access Analyzer `validate-policy` (IDENTITY_POLICY, eu-west-1): 0 findings on dev/prod `api-feedback`, `api-admin`, `api-imports`, `import-worker` and on both repo boundaries.
- `aws iam get-policy` / `get-policy-version` on `truffe-pet-health-dev-app-permissions-boundary`: default v5; Sid diff against the repo file limited to the Bedrock statements.
- No AWS write, no Bedrock call, no prod resource read. Working files (extracted roles, resolved policies, simulation script) stayed in the session scratchpad.
