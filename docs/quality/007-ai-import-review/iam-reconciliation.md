# 007 IAM reconciliation after synth (T029)

Date: 2026-12-27 · Branch `007-ai-import-review` · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-017 (also NFR-009, NFR-012)

## Addendum 2026-12-27: SEC-007-01 boundary change (after T029)

The verdict below was true at T029. After the security review (SEC-007-01) **both boundary JSON files changed** (section 9). Summary:
- **007 dev deploy: still nothing to apply.** The CDK `import-worker` role now lists one foundation-model ARN per model and EEA region (`AI_EEA_REGIONS`), which is narrower than the live dev boundary (v5, still `eu-*`). The effective permission is the intersection, so the deploy works with the live boundary as it is.
- **Before the first prod deploy: the owner must run `apply-iam.sh`** so that the live boundaries carry the EEA-only statement `BedrockEea`. Until then the live boundaries still allow `eu-*` foundation models (London, Zurich), and EEA residency rests on the role only.

## Verdict

**NO JSON CHANGE. NOTHING TO APPLY BEFORE THE 007 DEV DEPLOY.**

- Every synthesized role (37 dev, 34 prod) carries its env permissions boundary. Every Allow statement of the new and changed roles was simulated against the rendered boundary, and every one is allowed.
- The `import-worker` Bedrock statements equal the T006 design exactly (iam-precheck.md section 2). The negative cases match the T006 simulation table.
- The bucket policy keeps the clean-only read gate and the tag-forgery guards. The three doc-processor Sids are widened to `imports/*` as designed. Only doc-processor can `PutObject*` on `imports/*`.
- The CFN execution policies (parts 1 to 4), the deploy policies, the trust policies and the maintainer policies need no change. No new resource type, and every new name matches an existing prefix.
- **Live state (read-only, 2026-12-27).** These live policies are identical to the repo: the dev boundary, dev CFN parts 1 to 4 (all four attached to `cdk-tphdev-cfn-exec-role-…`), the dev deploy policy, the dev deploy-role trust, readonly, admin and MFA. The dev bootstrap version is 34.
- **`apply-iam.sh` is NOT required before the next dev deploy.** The deploy after merge will not fail on IAM.
  - The only live difference is `truffe-pet-health-maintainer-operator`: the T006 change (`DevBedrockWindowSwitch`, the `*-*s-failed` fold) has not been applied yet.
  - Applying it is optional and does not block anything: `bash iam/apply-iam.sh --profile <admin> --with-maintainer-roles` (run `--dry-run` first).
  - It is only needed when an operator role, rather than the admin SSO profile, opens the dev Bedrock window or triages `imports-failed`. No re-bootstrap is needed.

## 1. Method

- **Fresh synth from `infra/`**, both exit 0 (the existing `infra/cdk.out` was not used):
  - dev: `npx cdk synth -c env=dev --quiet -o .tmp/cdk-dev`
  - prod: `npx cdk synth -c env=prod -c allowNoDomain=true --quiet -o .tmp/cdk-prod`
- **Extraction script** (session scratchpad):
  - Resolves `Ref`, `Fn::GetAtt`, `Fn::Join`, `Fn::ImportValue` and `Fn::GetStackOutput` across stacks.
  - Replaces the synth dummy account `000000000000` with the real one (704031302855).
  - Output: `.tmp/roles-{dev,prod}.json`, one entry per role (boundary, managed policies, policies, inline policies).
- **Read-only AWS calls only** (profile `AdministratorAccess-704031302855`, eu-west-1, SSO valid):
  - `iam simulate-custom-policy`:
    - 202 dev and 201 prod statement cases (6 roles);
    - the other 31 dev roles as a regression check;
    - 15 negative cases;
    - 11 bucket-policy cases with `--resource-policy`.
  - `accessanalyzer validate-policy`: 23 documents.
  - `iam get-policy` / `get-policy-version` for the 10 non-prod managed policies, `get-role` for the dev deploy role, and `ssm get-parameter` for the dev bootstrap version.
- **Not read:** no `*-prod-*` live policy or resource. The repo prod files are unchanged since 006 T024.
- **Nothing written to AWS.** No model was invoked, and `apply-iam.sh` was not run.

## 2. Roles (dev; prod identical once env names are normalised)

Role diff between dev and prod after normalisation:
- Prod `api-imports` has no `imports/extractor-mode` SSM grant. This is correct, because there is no prod parameter and prod forces Bedrock.
- The dev-only auto-delete and self-test roles are present in dev only.

### New: `import-worker` (`TruffePetHealth-<Env>-Workflows-ImportsWorkerFunctionServi…`, CDK-named)

| Statement | Resource | Boundary statement | Simulated |
|---|---|---|---|
| `bedrock:InvokeModel` (`BedrockAllowedProfiles`) | `inference-profile/eu.amazon.nova-lite-v1:0`, `eu.amazon.nova-2-lite-v1:0`, `eu.anthropic.claude-haiku-4-5-20251001-v1:0` (eu-west-1, own account) | `BedrockEuProfiles` | allowed (3) |
| `bedrock:InvokeModel` (`BedrockAllowedModelsViaProfiles`) | `arn:aws:bedrock:eu-*::foundation-model/` + the 3 model ids, `ArnLike bedrock:InferenceProfileArn` = the 3 profiles | `BedrockEuModels` | allowed (3, plus eu-north-1 and eu-south-2 destinations) |
| item actions `Get/BatchGet/Put/Update/BatchWriteItem` + `Query` | `table/…-main`, `index/GSI1`, `index/LSI1`, `index/LSI2` | `DdbItems` | allowed (24) |
| `s3:GetObject` | `imports/*`, `vault/*/pages/*` | `S3Env` | allowed |
| `kms:Decrypt`, ViaService S3 | user-content key | `KmsViaService` | allowed |
| `lambda:InvokeFunction` | `function:truffe-pet-health-<env>-import-worker` (continuation) | `SfnLambda` | allowed |
| `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` | `truffe-pet-health-<env>-imports-failed` (on-failure destination) | `SqsSns` | allowed |
| `xray:PutT*`, AWSLambdaBasicExecutionRole | `*`, log group | `NoResourceLevel`, `Logs` | allowed |

- **Not granted on purpose:** no `PutObject*`, tagging or `DeleteObject`, no SSM, no Cognito or SES, and no `ConditionCheckItem`.
- The code agrees:
  - The extractor mode is resolved and pinned at submit by api-imports (`routes/submit.ts` → `ai/mode.ts`).
  - `notify.ts` calls `AdminGetUser` only when `MESSAGING_FROM_EMAIL_PARAM` and `USER_POOL_ID` are set, and neither is in the worker env (OQ-1).
  - The worker only uses `listContactItems` (Query) from `contacts/repository.ts`.
- `AI_ALLOWED_MODELS` is set from the same config that generates the two statements (R-10).

### New: `api-imports` (`TruffePetHealth-<Env>-Api-ImportsFunctionServiceRole…`, CDK-named)

| Statement | Resource | Boundary | Simulated |
|---|---|---|---|
| `Get/BatchGet/Put/Update/Delete/BatchWrite/ConditionCheckItem` + `Query` | main, `GSI1`, `LSI1`, `LSI2` | `DdbItems` | allowed (32) |
| `s3:PutObject` (presigned POST signer) | `uploads/*/imports/*` only | `S3Env` | allowed |
| `s3:GetObject` | `imports/*`, `vault/*/pages/*` | `S3Env` | allowed |
| `s3:DeleteObject` | `imports/*`, `uploads/*/imports/*` | `S3Env` | allowed |
| `s3:ListBucket` with `StringLike s3:prefix uploads/*/imports/*` (R-06, T002 R-6) | documents bucket | `S3Env` | allowed for `uploads/sub/imports/imp/`; implicitDeny for `vault/` |
| `kms:Decrypt`, `GenerateDataKey`, ViaService S3 | user-content key | `KmsViaService` | allowed |
| `ssm:GetParameter` | `api/cursor-hmac-key`, `api/email-hmac-key`, dev `imports/extractor-mode` | `SsmConfig` | allowed |
| `lambda:InvokeFunction` | `…-import-worker`, `…-doc-processor` | `SfnLambda` | allowed; `truffe-pet-health-prod-import-worker` from dev: **explicitDeny** |

**Not granted:** no `bedrock:` action, `PutObjectTagging` or `ssm:PutParameter` (simulated: implicitDeny).

### Changed: `doc-processor` (`truffe-pet-health-<env>-doc-processor-role`, explicit name)

New in 007:
- `dynamodb:Query`.
- `Get/GetVersion/Delete/DeleteObjectVersion` on `uploads/*/imports/*`.
- `PutObject` + `PutObjectTagging` on `imports/*`, with `ForAllValues:StringEquals s3:RequestObjectTagKeys = scan-status`, in the same statement as `photos/*` and `vault/*`.
- `GetObject` + `DeleteObject` on `imports/*`.
- `lambda:InvokeFunction` on `import-worker`.

All of these were simulated allowed (38 cases). The on-failure destination stays `pets-failed`, as R-22 accepted.

### Changed: `account-purge-worker`

`imports/*` was added to the `ListBucketVersions` prefix condition and to the `DeleteObject`/`DeleteObjectVersion` resources. Simulated allowed (31 cases).

The 2 Cognito cases need the `aws:ResourceTag/Environment=dev` context, which the batch harness does not pass. With that context the result is allowed, so this is a harness artefact and not a policy gap.

### Unchanged but in scope

- `api-reminders`: GSI1 was already granted. It covers the `IMPORT#` dashboard query. 23 cases allowed.
- `pet-purge-worker`: 18 cases allowed.

### All roles

- No `*` action, no `Scan` or PartiQL.
- No role other than `import-worker` has a `bedrock:` action.
- No role other than doc-processor has `PutObject*` on `imports/*`.
- Largest inline policy: 2,378 characters (prod `import-worker`), far below the 10,240 role inline limit.
- All four `AWS::Lambda::EventInvokeConfig` with a destination reference functions that depend on their role's DefaultPolicy, so the destination permission exists before Lambda validates it.

## 3. Negative simulations on the synthesized `import-worker` policy + dev boundary

| Case | Result |
|---|---|
| Profile `global.anthropic.claude-haiku-4-5…`, `us.amazon.nova-lite-v1:0` | explicitDeny (`DenyBedrockNonEu`) |
| Profiles `eu.amazon.nova-pro-v1:0`, `eu.mistral.pixtral-large-2502-v1:0` | implicitDeny (role) |
| Direct `foundation-model/amazon.nova-lite-v1:0` (no profile context) | explicitDeny (`DenyBedrockDirect`) |
| Haiku foundation model in us-east-1 through `global.` | explicitDeny |
| Nova Lite foundation model in us-east-1 through an `eu.` profile | explicitDeny |
| Nova Pro foundation model through `eu.amazon.nova-pro-v1:0` | implicitDeny |
| `InvokeModelWithResponseStream`, `GetFoundationModel` | implicitDeny |
| `PutObject`, `PutObjectTagging`, `DeleteObject` on `imports/*` | implicitDeny |
| `GetObject` on `uploads/*/imports/*` and `vault/<sub>/<doc>/original` | implicitDeny |
| `ssm:PutParameter` / `GetParameter` on `extractor-mode` | implicitDeny |
| `dynamodb:Scan` | explicitDeny (`DenyScan`) |

## 4. Bucket policy (documents bucket, dev; prod identical without the dev auto-delete statement)

**Sids:** `ScanGateDenyReadUnlessClean`, `ScanGateDenyObjectTagWrites`, `ScanGateDenyPutObjectWithTags` (unchanged), and `ScanGateDocProcessorTagOnlyUnderPhotos`, `…TagMustBeClean`, `…NoTagDelete` (resources widened to `photos/*`, `vault/*`, `imports/*`).

The read gate stays on `uploads/*` and `vault/*` (`SCANNED_PREFIXES` unchanged).

Simulated with the synthesized resource policy, `aws:SecureTransport=true`:

| # | Principal, action, key | Expected | Result |
|---|---|---|---|
| 1 | doc-processor `PutObject` `imports/…`, tag `scan-status=clean` | allow | allowed |
| 2 | doc-processor `PutObject` `imports/…`, no tag | deny | explicitDeny (`TagMustBeClean`) |
| 3 | doc-processor `PutObject` `imports/…`, tag `pending` | deny | explicitDeny |
| 4 | doc-processor `PutObjectTagging`/tagged `PutObject` on `uploads/*/imports/…` | deny | explicitDeny (`TagOnlyUnderPhotos`) |
| 5 | doc-processor `DeleteObjectTagging` `imports/…` | deny | explicitDeny (`NoTagDelete`) |
| 6 | api-imports tagged `PutObject` `uploads/*/imports/…` (forgery) | deny | explicitDeny (`DenyPutObjectWithTags`) |
| 7 | api-imports untagged `PutObject` `uploads/*/imports/…` (browser upload) | allow | allowed |
| 8 | api-imports `PutObjectTagging` `imports/…` | deny | explicitDeny (`DenyObjectTagWrites`) |
| 9 | doc-processor `GetObject` staging `uploads/*/imports/…`, tag `pending` / `clean` | deny / allow | explicitDeny / allowed |
| 10 | import-worker `GetObject` `vault/*/pages/…` (clean) and `imports/…` | allow | allowed |
| 11 | import-worker `GetObject` `vault/*/pages/…` untagged | deny | explicitDeny (read gate) |

Two points from T006 section 6 still hold:
- `imports/` is not gated on read, and only doc-processor can write there, always tagged `clean`.
- The `scan-completed-imports` rule matches `uploads/*/imports/*` only, so there is no loop.

## 5. CloudFormation execution policies, deploy and trust policies, maintainers

| New resource (dev and prod) | Covered by |
|---|---|
| Functions `truffe-pet-health-<env>-api-imports` (15 s, 1,024 MB), `…-import-worker` (900 s, 512 MB), no reserved concurrency; `AWS::Lambda::EventInvokeConfig` on import-worker (retry 2, 6 h, `imports-failed`); 15 `AWS::Lambda::Permission` (14 routes + rule) | part 1 `LambdaEnvFunctions` |
| Log groups `/aws/lambda/truffe-pet-health-<env>-{api-imports,import-worker}` (30 d) | part 2 `LogGroupsOfEnv` |
| Queue `truffe-pet-health-<env>-imports-failed` + queue policy (`events.amazonaws.com`, `aws:SourceArn` = the rule) | part 2 `QueuesTopicsStateMachines` |
| Rule `truffe-pet-health-<env>-scan-completed-imports` (target retry 2 / 1 h, DLQ `imports-failed`) | part 2 `EventRulesAndSchedules` |
| Dev SSM parameter `/truffe-pet-health/dev/imports/extractor-mode` (String `fake`, tagged) | part 2 `SsmEnvParameters` |
| Dashboard widget | part 2 `AlarmsAndDashboardsOfEnv` |
| 14 routes + 1 integration | part 3 (`apigateway` on the env API) |
| 2 CDK-named roles + DefaultPolicies, changed doc-processor/purge policies, bucket policy | part 4 (`role/TruffePetHealth-<Env>-*` with the boundary condition, PassRole to lambda) and part 1 `S3EnvBucketsControlPlane` |

- **Resource types:** no new type. All 37 types of the dev synth existed in 006.
- **KMS key policy:** `DenyDataKeyUseOutsideEnvRoles` allows `TruffePetHealth-<Env>-*` and `truffe-pet-health-<env>-*`, and both new CDK role names match.
- **Deploy workflow:** `.github/workflows/deploy.yml` is unchanged in 007, so `deploy-policy-{dev,prod}.json` need no new action. The trust policies are unchanged.
- **Maintainers:**
  - Operator: already updated in T006, with no further change.
  - Readonly and admin: unchanged.
  - `apply-iam.sh`: unchanged. There is no new file, env or SecureString (`extractor-mode` is a CFN-managed String).

## 6. Validation

**Sizes:** re-measured on the rendered files (12-digit account, zone `NO-ZONE-CONFIGURED-YET`). They are all unchanged since T006:
- Boundaries: 6,084 / 6,144 (dev, **60** left) and 6,049 / 6,144 (prod, **95** left).
- Operator: 5,874 (270 left).
- CFN prod part 3: 5,872 (272 left).
- Identity Center merged policies: readonly + operator = 10,073 / 10,240; readonly + admin = 8,234.
- JSON: all 19 files have `Version` `2012-10-17` and unique Sids.

**Access Analyzer `validate-policy`:**

| Document | Findings |
|---|---|
| 2 boundaries, CFN parts 1, 2, 4 (dev, prod), 2 deploy policies, operator, readonly, MFA, maintainer trust | none |
| CFN part 3 (dev, prod) | known `ERROR INVALID_ACTION` `apigateway:TagResource` (`ApiTagOnCreate`, accepted since 2026-12-16), `SUGGESTION ALLOW_WITH_UNSUPPORTED_TAG_CONDITION_KEY_FOR_SERVICE` |
| GitHub trust dev, prod | accepted `SUGGESTION CONFIRM_AUDIENCE_CLAIM_TYPE`, `WARNING SPECIFIC_GITHUB_REPO_AND_BRANCH_RECOMMENDED` (environment-scoped `sub`) |
| Admin | accepted 3 `SUGGESTION ALLOW_WITH_UNSUPPORTED_TAG_CONDITION_KEY_FOR_SERVICE` |
| Synthesized `import-worker`, `api-imports`, `doc-processor` policies (IDENTITY_POLICY) | none |
| Synthesized bucket-policy Sid statements (RESOURCE_POLICY, `AWS::S3::Bucket`) | none |

**Live comparison (non-prod only):**

| Live policy | Result |
|---|---|
| `truffe-pet-health-dev-app-permissions-boundary` v5 | identical |
| `truffe-pet-health-dev-cdk-cfn-execution-{1,2,4}` v5, `-3` v6 | identical, all 4 attached to the dev CFN execution role |
| `truffe-pet-health-dev-github-deploy` v5 and role `truffe-pet-health-github-deploy-dev` trust | identical |
| `truffe-pet-health-maintainer-{readonly,admin}` v4, `truffe-pet-health-mfa-enforcement` v4 | identical |
| `truffe-pet-health-maintainer-operator` v4 | **differs**: `FailureQueueTriageBothEnvs` still has the 2 explicit ARNs, and `DevBedrockWindowSwitch` is absent (T006 change not applied) |

## 7. Findings

| Id | Severity | Finding | Action |
|---|---|---|---|
| R-1 | Info | The live operator policy is behind the repo (T006). Without it, an operator role cannot open the dev Bedrock window or read `imports-failed`. The admin SSO profile is not affected. | Optional owner action: `apply-iam.sh --with-maintainer-roles`. It does not block the deploy. |
| R-2 | Low | The Sid `ScanGateDocProcessorTagOnlyUnderPhotos` now covers `photos/`, `vault/` and `imports/`, so its name is misleading. Behaviour is correct. | Cosmetic. A rename means changing the CDK and the tests that assert the Sid. Left for T039 or a later cleanup, with no IAM file impact. |
| R-3 | Info | doc-processor async failures from the originals invoke (api-imports) land in `pets-failed`, not `imports-failed` (R-22). | Already covered: the operator triage pattern `*-*s-failed` matches both. ADR-0019 amendment in T040/T046. |
| R-4 | Info | `import-worker` has no Cognito, SES or SSM messaging grant. The email path is unreachable while no sender is configured (OQ-1): `USER_POOL_ID` and `MESSAGING_FROM_EMAIL_PARAM` are absent. | Enabling SES later needs `cognito-idp:AdminGetUser`, `ses:SendEmail` and `ssm:GetParameters` on the worker. All of them are inside the boundary (`CognitoAdmin`, `Ses`, `SsmConfig`), so that is a CDK-only change. |
| R-5 | Info | The prod spend guard (USD 10/month) and the prod quota (20/month) are config defaults (R-22). | Owner confirmation before the first prod deploy. No IAM impact. |

No High or Medium finding.

## 8. Owner actions

1. **Before the 007 dev deploy: nothing.** No `apply-iam.sh` run and no re-bootstrap.
2. **Optional, any time:**
   - Command: `AWS_PROFILE=<admin> bash iam/apply-iam.sh --profile <admin> --with-maintainer-roles --dry-run`, then the same command without `--dry-run`.
   - Effect: it applies the T006 operator change. It also re-upserts the unchanged env policies, which is harmless.
   - When: only needed before an operator role uses the dev Bedrock window or triages `imports-failed`.
3. **Before any prod deploy:** nothing new for IAM. The repo prod files are unchanged since 006, and their live versions were not read, by rule.

## 9. SEC-007-01: EEA-only Bedrock in the boundaries (2026-12-27)

**Change (dev and prod boundaries).** `BedrockEuProfiles` and `BedrockEuModels` are merged into one Allow, `BedrockEea`:
- Action `bedrock:InvokeModel`.
- Resource: `arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.*`, plus `arn:aws:bedrock:<r>::*` for each of the 6 EEA regions (`eu-west-1`, `eu-west-3`, `eu-central-1`, `eu-north-1`, `eu-south-1`, `eu-south-2`). This is the same list as `AI_EEA_REGIONS` in `infra/config/shared.ts`. An account-less Bedrock ARN is a foundation model.
- No `eu-*` wildcard. Models in `eu-west-2` (London) and `eu-central-2` (Zurich) are now an implicit deny.
- The Allow-side `ArnLike bedrock:InferenceProfileArn` condition is dropped. It duplicated `DenyBedrockDirect` (`ArnNotLike` on the same key, which also denies when the key is absent), so the decision is the same. Dropping it pays for the region list.
- `DenyBedrockNonEu`, `DenyBedrockDirect` and `DenyRegions` are unchanged.

**Why not an explicit Deny on eu-west-2 and eu-central-2.** An allowlist also refuses any future `eu-*` region outside the EEA. A separate Deny statement (about 125 characters) together with the region list did not fit the size budget.

**Sizes (rendered, 12-digit account, whitespace excluded):**

| Boundary | Before | After | Left |
|---|---:|---:|---:|
| dev | 6,084 | 6,023 | 121 |
| prod | 6,049 | 5,988 | 156 |

The variants that were measured and rejected:
- Keep the condition, full `foundation-model/*` form: dev 6,337 (over the limit).
- Keep the condition, short form: dev 6,235 (over the limit).
- Merge, full form: dev 6,125 (19 left, too tight).

**Validation.** `aws accessanalyzer validate-policy` (IDENTITY_POLICY) on both rendered boundaries returned no findings. The JSON is valid, `Version` is `2012-10-17` and the Sids are unique.

**Simulation.** `iam simulate-custom-policy` was run with the Bedrock, region and escalation statements of the rendered boundary as the permissions boundary, and an identity policy that allows `bedrock:InvokeModel` on `*`. That isolates the boundary. The full boundary is over the 2,000-character simulator input limit. Results were the same for dev and prod (14 cases each):

| Case | Decision |
|---|---|
| Profile `eu.amazon.nova-lite-v1:0` (eu-west-1) | allowed |
| Profiles `global.anthropic.claude-haiku-4-5…`, `us.amazon.nova-lite-v1:0` | explicitDeny (`DenyBedrockNonEu`) |
| Nova Lite foundation model via the `eu.` profile in eu-west-1, eu-west-3, eu-central-1, eu-north-1, eu-south-1, eu-south-2 | allowed (6) |
| The same via the `eu.` profile in **eu-west-2**, **eu-central-2** | **implicitDeny** (before: allowed) |
| The same in us-east-1 via the `eu.` profile | explicitDeny |
| eu-west-3 model with no profile, or via a `global.` profile | explicitDeny (`DenyBedrockDirect`) |

**Live destinations (read-only, `aws bedrock get-inference-profile`, eu-west-1, 2026-12-27).** Every destination is in `AI_EEA_REGIONS`:
- `eu.amazon.nova-lite-v1:0`: eu-central-1, eu-north-1, eu-west-1, eu-west-3.
- `eu.amazon.nova-2-lite-v1:0` and `eu.anthropic.claude-haiku-4-5-20251001-v1:0`: eu-central-1, eu-north-1, eu-south-1, eu-south-2, eu-west-1, eu-west-3.

**Role against boundary.** The synthesized `import-worker` statements are:
- the 3 exact `eu.` profiles in eu-west-1;
- `arn:aws:bedrock:<r>::foundation-model/<id>` for each model and EEA region, with `ArnLike bedrock:InferenceProfileArn`.

They are a subset of `BedrockEea`, and also of the live boundary v5 (`eu-*`). No other role has a `bedrock:` action.

**Owner action (new).**
1. When: before the **first prod deploy**. It is not needed for the 007 dev deploy.
2. Run: `AWS_PROFILE=<admin> bash iam/apply-iam.sh --profile <admin> --dry-run`, then the same command without `--dry-run`. Add `--with-maintainer-roles` to apply the pending T006 operator change in the same run (R-1).
3. Effect: a new default version of `truffe-pet-health-{dev,prod}-app-permissions-boundary`. No re-bootstrap and no redeploy are needed, because the boundary applies to the roles at once.
4. Check: `aws iam get-policy-version` on the new default version shows `BedrockEea`, and `eu-*::foundation-model` is gone.
