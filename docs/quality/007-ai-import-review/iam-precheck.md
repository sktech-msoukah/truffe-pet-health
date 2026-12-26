# 007 IAM pre-check, Bedrock narrowing and price check (T006)

Date: 2026-12-26 · Branch `007-ai-import-review` · Executor: aws-iam-security-engineer · Requirements: NFR-009, NFR-013, NFR-017, NFR-031

## Verdict

**SMALL MAINTAINER CHANGE, NO APP-POLICY CHANGE.**

- The permissions boundaries (dev, prod) do not change. Headroom stays 60 (dev) and 95 (prod) characters. The CFN execution policies (parts 1 to 4), the deploy policies, the trust policies and the read-only maintainer policy do not change either.
- `iam/maintainers/maintainer-operator-policy.json` changes, with a changelog entry in `iam/README.md`:
  - It gains `ssm:PutParameter` on the dev `extractor-mode` parameter only.
  - `imports-failed` is added to the failure-queue triage.
- **Owner action:** re-run `iam/apply-iam.sh --with-maintainer-roles`. Only the operator policy changes, and no re-bootstrap is needed. Do this before an operator (not the admin SSO profile) opens the dev Bedrock window or triages `imports-failed`. It does not block building or deploying 007.
- The narrowed Bedrock statements for `import-worker` are CDK-only (section 2). T027 must synthesise them exactly as written there.
- All three `eu.` profiles route only to EU regions, so no model has to leave `ai.allowedModels`.
- The prices were verified with the AWS Price List API (section 7). They match the plan inputs.

## 1. Method

- **Read:**
  - tasks.md (Global rules, T006, T027, T029)
  - plan.md: "AWS Architecture Impact", "IAM impact", "Cost impact", D7, D17
  - `iam/cdk/*`, `iam/maintainers/*`, `iam/README.md`
  - `infra/lib/constructs/{malware-scan,buckets,pets,reminders,account}.ts`
  - docs/quality/006-documents-vet-contacts/iam-precheck.md (the baseline)
- **Rendered** the boundaries, the operator policy, the read-only policy and a draft `import-worker` Bedrock policy with the real account id (704031302855), in the session scratchpad.
- **Read-only AWS calls only** (profile `AdministratorAccess-704031302855`, eu-west-1; Price List from us-east-1):
  - `bedrock get-inference-profile` (3 calls) and `bedrock get-foundation-model` (3 calls)
  - `pricing get-products` for `AmazonBedrock` and `AmazonBedrockFoundationModels`, with `regionCode = eu-west-1`
  - `iam simulate-custom-policy`: 64 Bedrock cases, 32 boundary cases and 12 operator cases
  - `accessanalyzer validate-policy`: 5 files
- No model was invoked, no IAM resource was changed, no `*-prod-*` resource was read, and `apply-iam.sh` was not run.

## 2. `import-worker` Bedrock statements (exact design for T027)

`import-worker` is the only role with any `bedrock:` action. T027 generates both statements from `ai.allowedModels`, so a change to the config regenerates the policy (NFR-027). The JSON below is rendered for the shared account. T027 must use `Stack.of(this).account` and `config.region`, not a literal.

```json
[
  {
    "Sid": "BedrockAllowedProfiles",
    "Effect": "Allow",
    "Action": "bedrock:InvokeModel",
    "Resource": [
      "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.amazon.nova-lite-v1:0",
      "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.amazon.nova-2-lite-v1:0",
      "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.anthropic.claude-haiku-4-5-20251001-v1:0"
    ]
  },
  {
    "Sid": "BedrockAllowedModelsViaProfiles",
    "Effect": "Allow",
    "Action": "bedrock:InvokeModel",
    "Resource": [
      "arn:aws:bedrock:eu-*::foundation-model/amazon.nova-lite-v1:0",
      "arn:aws:bedrock:eu-*::foundation-model/amazon.nova-2-lite-v1:0",
      "arn:aws:bedrock:eu-*::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0"
    ],
    "Condition": {
      "ArnLike": {
        "bedrock:InferenceProfileArn": [
          "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.amazon.nova-lite-v1:0",
          "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.amazon.nova-2-lite-v1:0",
          "arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.anthropic.claude-haiku-4-5-20251001-v1:0"
        ]
      }
    }
  }
]
```

Rules:

- `Converse` is authorised by `bedrock:InvokeModel`. The role has no `InvokeModelWithResponseStream` (no `ConverseStream`), no management action (`Get*`, `List*`, `PutUseCaseForModelAccess`) and no `aws-marketplace:*`.
- The `eu-*` region wildcard in the foundation-model ARNs is safe. The boundary only allows `eu-*` foundation models through an `eu.` profile of eu-west-1, and section 3 shows that every destination of the three profiles is in the EU.
- The condition accepts any of the three profiles for any of the three models. This does not widen access: a profile routes only to its own model.
- **The CDK test asserts** that the resources and condition values equal these 6 ARNs, that no other role has a `bedrock:` action, and that the `import-worker` role carries the env boundary.
- **KMS key policy:** `DenyDataKeyUseOutsideEnvRoles` requires role names matching `TruffePetHealth-<Env>-*` or `truffe-pet-health-<env>-*`. The CDK default role names of `api-imports` and `import-worker` in the Api/Workflows stacks satisfy this. If T027 gives either role an explicit name, the name must keep one of these prefixes.

## 3. Destination regions of the three profiles (`bedrock get-inference-profile`, eu-west-1, 2026-12-26)

| Profile id | Status | Destination regions (foundation-model ARNs) | All EU |
|---|---|---|---|
| `eu.amazon.nova-lite-v1:0` | ACTIVE, SYSTEM_DEFINED | eu-west-3, eu-west-1, eu-central-1, eu-north-1 | yes |
| `eu.amazon.nova-2-lite-v1:0` | ACTIVE, SYSTEM_DEFINED | eu-north-1, eu-west-3, eu-south-1, eu-south-2, eu-west-1, eu-central-1 | yes |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` | ACTIVE, SYSTEM_DEFINED | eu-north-1, eu-west-3, eu-south-1, eu-south-2, eu-west-1, eu-central-1 | yes |

No model needs to be removed from `ai.allowedModels`.

**Foundation-model lifecycle** (`bedrock get-foundation-model`, eu-west-1):

| Model | Lifecycle status | Start of life | Inference types | Input modalities |
|---|---|---|---|---|
| `amazon.nova-lite-v1:0` | **ACTIVE** (no legacy or end-of-life date returned) | 2024-12-03 | INFERENCE_PROFILE | text, image, video |
| `amazon.nova-2-lite-v1:0` | ACTIVE | 2025-12-02 | INFERENCE_PROFILE | text, image, video |
| `anthropic.claude-haiku-4-5-20251001-v1:0` | ACTIVE | 2025-10-15 | INFERENCE_PROFILE | text, image |

All three accept images and are reachable only through an inference profile, which matches the `DenyBedrockDirect` design.

## 4. Policy simulation (boundary + drafted role policy, dev and prod boundaries, 32 cases each)

All 64 results match the expected decision.

| Case | Expected | dev | prod | Decided by |
|---|---|---|---|---|
| `InvokeModel` on profile `eu.amazon.nova-lite-v1:0` | allow | allowed | allowed | role + `BedrockEuProfiles` |
| `InvokeModel` on profile `eu.amazon.nova-2-lite-v1:0` | allow | allowed | allowed | idem |
| `InvokeModel` on profile `eu.anthropic.claude-haiku-4-5-20251001-v1:0` | allow | allowed | allowed | idem |
| Nova Lite foundation model in eu-west-1/eu-west-3/eu-central-1/eu-north-1, through its `eu.` profile (4 cases) | allow | allowed | allowed | role + `BedrockEuModels` |
| Nova 2 Lite and Haiku 4.5 foundation models in each of their 6 EU regions, through their `eu.` profile (12 cases) | allow | allowed | allowed | idem |
| Profile `global.anthropic.claude-haiku-4-5-20251001-v1:0` | deny | **explicitDeny** | **explicitDeny** | boundary `DenyBedrockNonEu` |
| Haiku foundation model in us-east-1 / eu-west-1 through the `global.` profile | deny | **explicitDeny** | **explicitDeny** | `DenyBedrockNonEu` / `DenyBedrockDirect` |
| Profile `us.amazon.nova-lite-v1:0` (us-east-1 ARN, and the same id under eu-west-1) | deny | **explicitDeny** | **explicitDeny** | `DenyBedrockNonEu` |
| Nova Lite foundation model in us-east-1 through `us.` | deny | **explicitDeny** | **explicitDeny** | `DenyBedrockNonEu`, `DenyBedrockDirect` |
| Direct `foundation-model/amazon.nova-lite-v1:0` (eu-west-1, no profile) | deny | **explicitDeny** | **explicitDeny** | `DenyBedrockDirect` |
| Profile `eu.mistral.pixtral-large-2502-v1:0` and its foundation model through it | deny | implicitDeny | implicitDeny | role (not in `ai.allowedModels`); the boundary would allow it |
| Another `eu.` profile (`eu.amazon.nova-pro-v1:0`) | deny | implicitDeny | implicitDeny | role |
| Nova Lite foundation model in us-east-1 with an `eu.` profile context | deny | **explicitDeny** | **explicitDeny** | `DenyBedrockNonEu` |
| `InvokeModelWithResponseStream` on an allowed profile | deny | implicitDeny | implicitDeny | role |
| `bedrock:GetFoundationModel` (management) | deny | implicitDeny | implicitDeny | role and boundary |

The boundary statements `BedrockEuProfiles`, `BedrockEuModels`, `DenyBedrockNonEu` and `DenyBedrockDirect` still allow exactly the `eu.` profiles of eu-west-1 and EU foundation models through them. They deny `global.`, `us.` and direct calls. `DenyRegions` exempts `bedrock:InvokeModel*`, so routing to eu-west-3, eu-central-1, eu-north-1, eu-south-1 and eu-south-2 works.

## 5. Other 007 grants against the boundary (no change, dev boundary simulated, prod identical except env names)

The identity policy was `Allow *:*`, so the decision below is the boundary's.

| Grant (plan "Lambda functions") | Role(s) | Boundary statement | Simulated |
|---|---|---|---|
| `s3:PutObject` on `uploads/<sub>/imports/…` (presigned POST signer) | api-imports | `S3Env` | allowed |
| `s3:PutObject`, `s3:PutObjectTagging` on `imports/…` | doc-processor | `S3Env` (`s3:PutObject*`) | allowed |
| `s3:GetObject` on `imports/…`, `vault/<sub>/<doc>/pages/…`, `uploads/<sub>/imports/…`; `s3:GetObjectVersion` on `uploads/…/imports/…` | api-imports, import-worker, doc-processor | `S3Env` | allowed |
| `s3:DeleteObject`, `s3:DeleteObjectVersion` on `imports/…` and `uploads/…/imports/…` | api-imports, doc-processor, purge-worker | `S3Env` | allowed |
| `s3:ListBucket` (purge prefix `imports/<sub>/`) | purge-worker | `S3Env` (`s3:ListBucket*`) | allowed |
| `lambda:InvokeFunction` on `truffe-pet-health-dev-import-worker`, `…-doc-processor` | api-imports, doc-processor, import-worker (self) | `SfnLambda` | allowed; `truffe-pet-health-prod-import-worker` from the dev boundary: **explicitDeny** (`DenyOtherEnv`) |
| `ssm:GetParameter` on `/truffe-pet-health/dev/imports/extractor-mode` | api-imports, import-worker | `SsmConfig` | allowed; prod path from dev: **explicitDeny** |
| `ssm:PutParameter` on the same parameter | none | none | **implicitDeny**: no app role can open its own Bedrock window |
| `sqs:SendMessage` on `truffe-pet-health-dev-imports-failed` (Lambda on-failure destination; the rule DLQ uses the queue policy) | import-worker, doc-processor | `SqsSns` | allowed; prod queue from dev: **explicitDeny** |
| `dynamodb:ConditionCheckItem`, `PutItem`, `UpdateItem`, `BatchWriteItem` on `table/…-dev-main`; `TransactWriteItems` (no IAM action: authorised per item) | api-imports, import-worker, doc-processor | `DdbItems` (`dynamodb:*Item`) | allowed |
| `dynamodb:Query` on the table, `index/GSI1`, `index/LSI2` | api-imports, import-worker | `DdbItems` | allowed |
| `dynamodb:Scan` | any | `DenyScan` | **explicitDeny** |
| `kms:Decrypt`, `kms:GenerateDataKey` with `kms:ViaService = s3.eu-west-1.amazonaws.com` | S3 users | `KmsViaService` | allowed; without ViaService: implicitDeny |
| `s3:PutObject` on the prod documents bucket from dev | any | `DenyOtherEnv` | **explicitDeny** |

**Budget:** no boundary statement changes, so no compaction is needed (60/95 characters left).

## 6. Scan gate (`DOC_PROCESSOR_WRITE_PREFIXES += imports/`): NFR-012 review

T027 makes one change in `infra/lib/constructs/malware-scan.ts`: `DOC_PROCESSOR_WRITE_PREFIXES = [photos/, vault/, imports/]`. This widens the three doc-processor statements and keeps their Sids:

- `…TagOnlyUnderPhotos`: `NotResource` gains `imports/*`.
- `…TagMustBeClean`: `Resource` gains `imports/*`.
- `…NoTagDelete`: `Resource` gains `imports/*`.

`SCANNED_PREFIXES` (the read gate and the scanner notification: `uploads/`, `vault/`) and the tag-forgery guards (`ScanGateDenyObjectTagWrites`, `ScanGateDenyPutObjectWithTags`) are unchanged.

This does not weaken NFR-012:

1. The doc-processor still cannot tag or tagged-put under `uploads/`, so it cannot forge a clean staging object. Its writes under `imports/` must carry `scan-status=clean` (an absent tag also matches `StringNotEquals`, so an untagged put is denied), and it cannot delete tags there.
2. `imports/` holds only outputs that the doc-processor derived from staging bytes it read **after** a clean verdict, through the read gate on `uploads/*`. This is the same trust model as `photos/` since 003.
3. `imports/` is not in the read gate. That is correct, because nothing outside the doc-processor writes there. **Condition for T027 (CDK test, D21):** no role other than `doc-processor` has `s3:PutObject*` on `imports/*`. `api-imports` gets `PutObject` only on `uploads/*/imports/*`, and `import-worker` gets no `PutObject` or tagging at all. The presigned POST must not contain a `tagging`, `acl` or SSE key-id field (006 rule 5).
4. The scanner gets no notification on `imports/`, and the `scan-completed-imports` rule matches `uploads/*/imports/*` only, so there is no processing loop.
5. Every doc-processor `PutObject` under `imports/` is a single `PutObjectCommand` with `Tagging: 'scan-status=clean'`. It never uses `lib-storage` `Upload`. A `CopyObject` uses `TaggingDirective: 'REPLACE'` (006 rules 1 to 3).

Optional hardening, not required by NFR-012: a bucket-policy Deny of `s3:PutObject` on `imports/*` for every `aws:PrincipalArn` except the doc-processor role. The CDK test in point 3 gives the same guarantee at build time.

## 7. Bedrock on-demand prices, eu-west-1 (AWS Price List API, verified 2026-12-26)

Sources:

- `aws pricing get-products --region us-east-1 --filters regionCode=eu-west-1`, service `AmazonBedrock` for Nova.
- Service `AmazonBedrockFoundationModels` for Claude, "Amazon Bedrock Edition", Marketplace usage types.

USD per **1M tokens**, standard on-demand tier. The "Regional"/`EU-` usage types are the in-region and `eu.` geo-profile prices.

| Profile id | Input | Output | Cache read | Cache write | Plan input | Matches |
|---|---:|---:|---:|---:|---|---|
| `eu.amazon.nova-lite-v1:0` (Price List "Nova Lite", `EU-NovaLite-*`) | **0.069** | **0.276** | 0.01725 | not listed | 0.069 / 0.276 / n/a | **yes** |
| `eu.amazon.nova-2-lite-v1:0` ("Nova 2.0 Lite", `EU-Nova2.0Lite-*`) | **0.374** | **3.157** | 0.0935 | 0.00 | 0.374 / 3.157 / 0.093 | **yes** |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` ("Claude Haiku 4.5 (Amazon Bedrock Edition)", `EU-MP:EU_*TokenCount-Units`, "Regional") | **1.10** | **5.50** | 0.11 | **1.375** (5 min) / 2.20 (1 h) | 1.10 / 5.50 / 0.11 | **yes** (cache write was not in the plan) |

For reference only (not allowed, EU residency): `global.` prices are lower (Haiku 1.00 / 5.00, Nova 2 Lite 0.34 / 2.87). Batch and flex tiers are about 50 % lower but are not used: this is synchronous Converse.

**Values for T027 (`infra/config/shared.ts`, `ai.allowedModels[]`) and T010 (`ai/pricing.ts`).** USD per 1M tokens equals micro-USD per 1 token, so per-1K values are 1,000 times that:

| Model | input µUSD/1K | output µUSD/1K | cache read µUSD/1K | cache write µUSD/1K |
|---|---:|---:|---:|---:|
| Nova Lite | 69 | 276 | 17.25 | 0 (not used) |
| Nova 2 Lite | 374 | 3,157 | 93.5 | 0 |
| Claude Haiku 4.5 | 1,100 | 5,500 | 110 | 1,375 |

The cache-read prices are not integers per 1K, and the Claude cache write is extra. **Recommendation:** store prices as integer **micro-USD per 1M tokens**, for example `priceMicroUsdPer1MInput: 69_000`, and compute the cost of a call as `ceil(Σ tokens × price / 1e6)` micro-USD. Count the Claude `cacheWriteInputTokens` usage at the cache-write price. This changes the plan's field name `priceMicroUsdPer1kInput/Output`. The orchestrator decides, and T010 and T027 must agree.

**Per page with these prices** (≈ 2,000 system + tool tokens, ≈ 300 instruction tokens, the image, ≈ 500 output tokens):

| Model | Uncached | System prompt cached | Dev guard USD 0.25 lasts |
|---|---:|---:|---|
| Nova Lite (default, CD-1) | ≈ USD 0.00048 | n/a | ≈ 520 pages |
| Nova 2 Lite | ≈ USD 0.0035 | ≈ USD 0.0029 | ≈ 72-87 pages |
| Claude Haiku 4.5 | ≈ USD 0.0078 | ≈ USD 0.0059 (+ USD 0.0028 cache write per 5-min window) | ≈ 32-43 pages |

A T043 run of 12 pages on each of the three models costs ≈ USD 0.11. The dev guard of USD 0.25/month (CD-3) therefore allows two full three-model runs per month. A third run is stopped by the guard, which is the intended behaviour.

## 8. CloudFormation execution policies (parts 1 to 4): no change

| 007 resource | Covered by |
|---|---|
| `api-imports`, `import-worker` functions, `AWS::Lambda::EventInvokeConfig` (`PutFunctionEventInvokeConfig`, on-failure destination), `AWS::Lambda::Permission` (API GW, EventBridge) | part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*` / `TruffePetHealth-<Env>-*`) |
| Documents bucket lifecycle rule `imports-expire` and bucket policy update | part 1 `S3EnvBucketsControlPlane` (`s3:PutLifecycleConfiguration`, `s3:PutBucket*`) |
| Queue `truffe-pet-health-<env>-imports-failed` + `AWS::SQS::QueuePolicy` (`SetQueueAttributes`) | part 2 (`sqs:CreateQueue`, `DeleteQueue`, `SetQueueAttributes`, `TagQueue` on `truffe-pet-health-<env>-*`) |
| Rule `truffe-pet-health-<env>-scan-completed-imports` + target with retry and DLQ | part 2 `events:PutRule`/`PutTargets` on `rule/truffe-pet-health-<env>-*` |
| SSM parameter `/truffe-pet-health/dev/imports/extractor-mode` (dev only; tags) | part 2 `ssm:PutParameter`, `AddTagsToResource` on `parameter/truffe-pet-health/dev/*` |
| Log groups `/aws/lambda/truffe-pet-health-<env>-{api-imports,import-worker}`, Logs Insights widget on the existing dashboard | part 2 (log groups, dashboards of env) |
| 14 routes, create-route throttle | part 3 `apigateway:*` on `/apis/*` |
| 2 new service roles + inline policies, changed doc-processor and purge-worker policies | part 4 (roles only with the env boundary, PassRole to lambda/events) |

Bedrock needs no CloudFormation resource.

## 9. Maintainers

**Operator (changed, `iam/maintainers/maintainer-operator-policy.json`):**

- **New statement `DevBedrockWindowSwitch`:** `ssm:PutParameter` on exactly `arn:aws:ssm:eu-west-1:<acct>:parameter/truffe-pet-health/dev/imports/extractor-mode`.
  - `ssm:GetParameter` was already granted by `ReadNonSecretConfig` (`parameter/truffe-pet-health/*`).
  - No prod parameter exists (prod forces `amazon-bedrock`), and none is granted.
  - Overwriting a String parameter needs no KMS and no tagging action.
  - The CloudFormation template value `fake` stays unchanged, so a deploy does not reset an open window, and the window closes by itself at `bedrock-until`.
- **`FailureQueueTriageBothEnvs`** (`sqs:ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes`): the resource changes from two explicit ARNs to `arn:aws:sqs:eu-west-1:<acct>:truffe-pet-health-*-*s-failed`.
  - It matches `pets-failed`, `notifications-failed` and the new `imports-failed` in both envs.
  - It does **not** match `export-failed`, which stays excluded as before (simulated: implicitDeny), or `*-dlq`.
  - The fold keeps the Identity Center merged inline policy within its limit.
  - `imports-failed` gets no move task: it is a Lambda on-failure destination and a rule DLQ, not an SQS redrive DLQ.
  - `GetQueueAttributes` is also in read-only.
- **Simulated (rendered operator policy):**
  - Allowed: PutParameter on the dev `extractor-mode`; GetParameter on it; Receive on dev and prod `imports-failed`; Delete on prod `imports-failed`; Receive on `pets-failed` and `notifications-failed`.
  - implicitDeny: PutParameter on the prod `extractor-mode` and on `dev/api/cursor-hmac-key`; DeleteParameter; Receive on `export-failed`; `StartMessageMoveTask` on `imports-failed`.
- **Not added on purpose:** `lambda:InvokeFunction` on `import-worker`. A manual re-invoke in prod would start Bedrock spend outside the user flow. Redrive goes through the user-facing `POST /v1/imports/{id}/retry` (FR-133) or the admin profile, as documented in the runbook (T040).

**Read-only: unchanged.** `NoUserContentDecryptForMaintainers` still denies `kms:Decrypt`, `ReEncrypt*` and `GenerateDataKey*` on project keys, and there is no `s3:GetObject` on the documents bucket, so `imports/` objects stay unreadable. It keeps only the Bedrock metadata reads (`ListFoundationModels`, `GetFoundationModel*`, `ListInferenceProfiles`, `GetInferenceProfile`).

**Admin: unchanged.** `ssm:*` on `parameter/truffe-pet-health/*` and `sqs:*` on `truffe-pet-health-*` already cover the window scripts and the queue.

## 10. Validation

| File (rendered, 12-digit account) | Size / limit | Left | JSON, Version, unique Sids | Access Analyzer (IDENTITY_POLICY) |
|---|---|---|---|---|
| `cdk/app-permissions-boundary-dev.json` | 6,084 / 6,144 | 60 | ok (unchanged) | no findings |
| `cdk/app-permissions-boundary-prod.json` | 6,049 / 6,144 | 95 | ok (unchanged) | no findings |
| `maintainers/maintainer-operator-policy.json` | **5,874** / 6,144 (was 5,775) | 270 | ok, 21 Sids | **no findings** |
| `maintainers/maintainer-readonly-policy.json` | 4,237 / 6,144 | 1,907 | ok (unchanged) | no findings |
| Identity Center merged readonly + operator (one `Statement` array) | 10,073 / 10,240 | 167 | n/a | n/a |
| Draft `import-worker` Bedrock policy (section 2) | n/a (CDK inline) | n/a | ok | **no findings** |

`apply-iam.sh` needs no change: no new file and no new env. It was not run.

## 11. Grants T027 must add (CDK only, each asserted by a test, D21)

- **`import-worker`:**
  - The two Bedrock statements of section 2.
  - DynamoDB item actions + `Query` on `main`, `index/GSI1`, `index/LSI2`.
  - S3 `GetObject` on `imports/*` and `vault/*/pages/*`, and KMS `Decrypt` via S3.
  - SSM `GetParameter` on `…/<env>/imports/extractor-mode` (dev; the parameter is absent in prod).
  - `lambda:InvokeFunction` on its own ARN.
  - `sqs:SendMessage` on `imports-failed` (the on-failure destination).
  - No `PutObject` and no tagging.
- **`api-imports`:**
  - DynamoDB item actions incl. `ConditionCheckItem` + `Query` on `main`, `GSI1`, `LSI1`, `LSI2`.
  - S3 `PutObject` on `uploads/*/imports/*` only.
  - S3 `GetObject` on `imports/*` and `vault/*`.
  - S3 `DeleteObject` + `DeleteObjectVersion` on `imports/*` and `uploads/*/imports/*`.
  - KMS `GenerateDataKey`/`Decrypt` via S3.
  - SSM `api/cursor-hmac-key`, `api/email-hmac-key` and `imports/extractor-mode` (dev).
  - `lambda:InvokeFunction` on `import-worker` and `doc-processor`.
  - No Bedrock.
- **`doc-processor`:**
  - S3 `GetObject`, `GetObjectVersion`, `DeleteObject`, `DeleteObjectVersion` on `uploads/*/imports/*`.
  - S3 `PutObject`, `PutObjectTagging` (tag key `scan-status`), `GetObject`, `DeleteObject` on `imports/*`.
  - `lambda:InvokeFunction` on `import-worker`.
  - `sqs:SendMessage` on `imports-failed` (originals-invoke destination).
- **`purge-worker`:** prefix `imports/<sub>/` added to the existing `ListBucket` prefix condition and `DeleteObject*` statements.
- **Bucket policy:** `DOC_PROCESSOR_WRITE_PREFIXES += imports/`; `SCANNED_PREFIXES` unchanged.
- **Queue policy:** `events.amazonaws.com` with `aws:SourceArn` = the `scan-completed-imports` rule.

## 12. Owner actions

1. **Run `AWS_PROFILE=<admin> bash iam/apply-iam.sh --with-maintainer-roles`.** Only the operator policy changes, and no re-bootstrap is needed. Run `--dry-run` first and Access Analyzer on the rendered operator file (README "Validation"). This is needed only for operator use of the dev Bedrock window and `imports-failed` triage. With the admin SSO profile, nothing is needed.
2. **Only if Claude Haiku 4.5 is ever activated:**
   - Submit the Anthropic first-time-use form once per account (console model catalog, or `PutUseCaseForModelAccess`).
   - Let Bedrock create the Marketplace subscription on a first invocation by a principal with `aws-marketplace:Subscribe` (for example the admin profile in the console playground; this costs one small call). The app role deliberately has no `aws-marketplace:*` permission.
   - The Nova models need neither step.
3. **Confirm Bedrock model invocation logging stays off** in eu-west-1 (runbook check, NFR-017/CL-32). This was not read here; it is outside the allowed calls.
4. **Decide the price-unit field** (section 7, micro-USD per 1M tokens recommended) before T010 and T027 code it.
