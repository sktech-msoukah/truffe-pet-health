# IAM reconciliation: 003-pet-profiles-weight (T033)

Date: 2026-12-24 · Requirements: NFR-013 (also FR-055, FR-056, NFR-012, NFR-029) · Executor: aws-iam-security-engineer

**Verdict: PASS, no policy change.** Every 003 role statement (api-pets, doc-processor, pet-purge-worker, the pet-purge state machine role, account-jobs delta) is inside the env permissions boundary and inside the plan's grant table. The CFN execution policies (4 parts per env) already cover every new resource type, and part 4 already allows the explicit role name `truffe-pet-health-<env>-doc-processor-role` with the boundary condition. The deploy role needs nothing new. Boundary headroom unchanged: **60** (dev) / **95** (prod). No IAM JSON changed in this task, so **`apply-iam.sh` does not need to run before the 003 dev deploy** and there is no re-bootstrap. (The T006 operator-policy delta for maintainer triage is separate: it applies to the maintainer roles only and does not block the deploy.) No CDK change was needed.

## Method (same as 000 T070 and 001 T057)

1. `npm run synth:all` (dev, prod `allowNoDomain`, dev domain mode `example.org` / `Z0000000000000000TEST`): all three passed, cdk-nag clean (no unsuppressed finding). Templates copied per env out of `infra/cdk.out`.
2. Extracted every `AWS::IAM::Role` (name, boundary, trust, managed policies) and `AWS::IAM::Policy` statement of the 003 constructs (`Pets*` in Workflows, `PetsFunction*` in Api, `AccountJobs*`), plus the queue policy, the rule, the EventInvokeConfig, the Lambda permission, the state machine and the log groups.
3. Effective permission = role statement ∩ env boundary, statement by statement. Dev and prod outputs are identical once `dev`/`prod` is normalised.
4. CFN execution policies compared with the handler permissions of the CloudFormation resource schemas (eu-west-1 schema bundle) for `AWS::SQS::Queue`, `AWS::SQS::QueuePolicy`, `AWS::Events::Rule`, `AWS::Lambda::EventInvokeConfig`, `AWS::StepFunctions::StateMachine`, `AWS::Logs::LogGroup`, `AWS::IAM::Role` (explicit `RoleName`).
5. Global checks on all synthesized templates (dev and prod): `dynamodb:Scan` occurrences **0**; no `"*"` or `<service>:*` action in any `AWS::IAM::Policy`; every `AWS::IAM::Role` carries the env boundary; no `AWS::IAM::User` or `AWS::IAM::AccessKey`.
6. Offline validation of `iam/**`: JSON parse, `"Version": "2012-10-17"`, unique Sids, no Allow `"Action": "*"`, rendered sizes, `AWS_ACCOUNT_ID=<real> bash iam/apply-iam.sh --dry-run --with-maintainer-roles` (size check passed, no AWS call). **Access Analyzer skipped**: the SSO session of profile `AdministratorAccess-704031302855` is expired (`Token has expired and refresh failed`). No JSON changed since the T006 offline check; re-run `aws accessanalyzer validate-policy` on the changed T006 file (`maintainers/maintainer-operator-policy.json`) before the next `apply-iam.sh --with-maintainer-roles`.

## Inventory added by 003 (per env)

- `TruffePetHealth-<Env>-Api`: function `truffe-pet-health-<env>-api-pets` + log group + CDK-generated role `TruffePetHealth-<Env>-Api-PetsFunctionServiceRole*`.
- `TruffePetHealth-<Env>-Workflows`:
  - queue `truffe-pet-health-<env>-pets-failed` (SSE-SQS, 14 days) + queue policy (TLS-only deny; `sqs:SendMessage` for `events.amazonaws.com` with `aws:SourceArn` = the rule);
  - function `truffe-pet-health-<env>-doc-processor`, log group `/aws/lambda/truffe-pet-health-<env>-doc-processor`, **role `truffe-pet-health-<env>-doc-processor-role`** (explicit name), `AWS::Lambda::EventInvokeConfig` (2 retries, max age 6 h, on-failure `pets-failed`);
  - rule `truffe-pet-health-<env>-scan-completed-photos` (source `truffe.av`, env, bucket, key wildcard `uploads/*/photos/*`; target doc-processor with DLQ `pets-failed`) + `AWS::Lambda::Permission` for `events.amazonaws.com` with `SourceArn` = the rule;
  - function `truffe-pet-health-<env>-pet-purge-worker` + log group + generated role;
  - state machine `truffe-pet-health-<env>-pet-purge` (Standard, X-Ray, logging ERROR without execution data) + log group `/truffe-pet-health/<env>/states/pet-purge` + generated role (trust `states.amazonaws.com`);
  - account-jobs role: + `states:StartExecution` on `pet-purge`, + `states:DescribeExecution` on `execution:truffe-pet-health-<env>-pet-purge:*`.
- All new roles: boundary `truffe-pet-health-<env>-app-permissions-boundary`; Lambda roles have only `AWSLambdaBasicExecutionRole` attached; the state machine role has no managed policy.

## Role statements against the boundary and the plan

Table, bucket and key ARNs resolve through `Fn::GetStackOutput` to `table/truffe-pet-health-<env>-{main,audit}`, `truffe-pet-health-<env>-documents-<account>`, and the user-content CMK.

| Role | Statement (synthesized) | Boundary statement | Plan | Result |
|---|---|---|---|---|
| all 003 Lambda roles | `xray:PutTraceSegments`, `PutTelemetryRecords` on `*`; logs via the managed policy | `NoResourceLevel` (`xray:PutT*`), `Logs` | tracing NFR-029 | in |
| api-pets | main + `index/GSI1` + `index/LSI1` (literal ARNs): `BatchGetItem`, `ConditionCheckItem`, `DeleteItem`, `GetItem`, `PutItem`, `Query`, `UpdateItem` | `DdbItems` (`*Item`, `Query` on `table/truffe-pet-health-<env>-*`) | yes (`TransactWriteItems` is authorised per item, no IAM action) | in |
| api-pets | audit `PutItem` (table only) | `DdbItems`; not hit by `AuditAppendOnly` | yes | in |
| api-pets | `s3:PutObject` on `documents/uploads/*/photos/*` (presigned POST, no tagging field) | `S3Env` | yes | in |
| api-pets | `s3:GetObject`, `s3:DeleteObject` on `documents/photos/*` | `S3Env` | yes | in |
| api-pets | `kms:GenerateDataKey`, `kms:Decrypt` on the CMK, `kms:ViaService = s3.eu-west-1.amazonaws.com` | `KmsViaService` | yes | in |
| api-pets | `lambda:InvokeFunction` on `function:truffe-pet-health-<env>-doc-processor` | `SfnLambda` | yes | in |
| api-pets | `states:StartExecution` on `stateMachine:truffe-pet-health-<env>-pet-purge` | `SfnLambda` | yes | in |
| api-pets | `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/api/cursor-hmac-key` | `SsmConfig` (+ `KmsViaService` ssm for the SecureString) | yes | in |
| api-pets | `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/api/email-hmac-key` (rate-limit subject subkey; added after T043 found the limiter failing open) | `SsmConfig` (+ `KmsViaService` ssm for the SecureString) | yes | in |
| doc-processor | main `GetItem`, `UpdateItem` (table only, no `Query`, no index) | `DdbItems` | narrower than plan (handler uses no transaction: `GetCommand`/`UpdateCommand` only) | in |
| doc-processor | `s3:GetObject`, `s3:GetObjectVersion` (added, CR2-01: the read pins `VersionId`), `DeleteObject`, `DeleteObjectVersion` on `uploads/*/photos/*` | `S3Env` (`s3:GetObject*`, already covers it) | yes (scan gate denies GetObject and GetObjectVersion identically until `scan-status=clean`; KMS decrypt already granted via S3) | in |
| doc-processor | `s3:PutObject`, `s3:PutObjectTagging` on `photos/*` if `ForAllValues:StringEquals s3:RequestObjectTagKeys = [scan-status]` | `S3Env` (`s3:PutObject*`) | yes | in (note 1) |
| doc-processor | `s3:GetObject`, `DeleteObject` on `photos/*` | `S3Env` | yes | in |
| doc-processor | KMS `GenerateDataKey`, `Decrypt` via S3 | `KmsViaService` | yes | in |
| doc-processor | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` on `pets-failed` (generated by the `SqsDestination` on-failure destination) | `SqsSns` (`sqs:SendMessage`, `sqs:GetQueue*`) | implied by "on-failure → pets-failed" | in |
| pet-purge-worker | main `Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` (table only, no index) | `DdbItems` | yes | in |
| pet-purge-worker | audit `PutItem` | `DdbItems` | yes | in |
| pet-purge-worker | `s3:ListBucket`, `s3:ListBucketVersions` on the bucket if `s3:prefix` like `photos/*`, `uploads/*` | `S3Env` (`s3:ListBucket*`) | yes | in |
| pet-purge-worker | `s3:DeleteObject`, `DeleteObjectVersion` on `photos/*`, `uploads/*/photos/*` | `S3Env` | yes | in |
| pet-purge state machine | `lambda:InvokeFunction` on pet-purge-worker and `<arn>:*` | `SfnLambda` (`function:truffe-pet-health-<env>-*`) | yes | in |
| pet-purge state machine | none on `pets-failed` any more (CR2-03: the Catch goes straight to `Fail`; the EventBridge status rule is the single path, its queue policy is unchanged) | n/a | n/a | removed |
| pet-purge state machine | log delivery (`logs:Create/Delete/Get/Update/ListLogDeliver*`, `DescribeLogGroups`, `DescribeResourcePolicies`, `PutResourcePolicy`) and X-Ray (`PutTraceSegments`, `PutTelemetryRecords`, `GetSamplingRules`, `GetSamplingTargets`) on `*` | `NoResourceLevel` (`logs:*LogDeliver*`, `logs:PutResourcePolicy`, `logs:Describe*` listed, `xray:PutT*`, `xray:GetSampling*`) | generated by `StateMachine` (logs + tracing) | in |
| account-jobs (delta) | `states:StartExecution` on `account-purge` and `pet-purge` machines | `SfnLambda` | yes | in |
| account-jobs (delta) | `states:DescribeExecution` on `execution:truffe-pet-health-<env>-pet-purge:*` | `SfnLambda` (`execution:truffe-pet-health-<env>-*`) | yes | in |

No wildcard beyond the plan: the only `*` in resources are the plan's key prefixes (`uploads/*/photos/*`, `photos/*`), the execution ARN suffix `pet-purge:*`, the Lambda version suffix `<arn>:*` generated by `LambdaInvoke`, and `Resource: "*"` for X-Ray and log-delivery actions, which have no resource-level permissions. No `dynamodb:Scan` anywhere (the boundary also denies `Scan`/`PartiQL*`).

Note 1: Access Analyzer reports `ForAllValues` in an Allow as a security warning when the key can be absent (a `PutObject` without tags matches too). Here that is intended: an untagged rendition put is harmless, and with tags the only key allowed is `scan-status`. The bucket's tag-write exemption names this exact role ARN (000 D11); the T040 security review covers it.

## Resource and KMS policies

- Bucket policy (`MalwareScan` scan gate): unchanged. The tag-write exemption already lists `arn:aws:iam::<account>:role/truffe-pet-health-<env>-doc-processor-role`, which the synthesized role name matches exactly.
- KMS key policy `DenyDataKeyUseOutsideEnvRoles`: exempts `role/TruffePetHealth-<Env>-*` and `role/truffe-pet-health-<env>-*`, so both the generated api-pets/pet-purge-worker role names and the explicit doc-processor role name can use the CMK. Unchanged.
- Queue policy of `pets-failed`: `sqs:SendMessage` for `events.amazonaws.com` limited by `aws:SourceArn` = the rule, plus the TLS-only deny. Lambda permission for EventBridge limited by `SourceArn` = the rule.

## cdk-nag suppressions added by 003

| Key | Rule | Synthesized evidence | Assessment |
|---|---|---|---|
| `workflows-pets-failed-queue-no-dlq` | `AwsSolutions-SQS3` on `Pets/PetsFailedQueue` | the queue is the rule target DLQ, the doc-processor on-failure destination and the state machine `Catch` target; no consumer | justified (same pattern as `export-failed` in 002) |
| `workflows-pet-purge-state-machine-logging-error` | `AwsSolutions-SF1` on `Pets/PurgeStateMachine` | `Level: ERROR`, `IncludeExecutionData: false` | justified: input holds the owner sub and the pet id (data minimisation, NFR-014/NFR-020) |
| `workflows-pet-purge-state-machine-role-wildcards` | `AwsSolutions-IAM5[Resource::<PetsPurgeWorkerFunction38D9AC59.Arn>:*]`, `AwsSolutions-IAM5[Resource::*]` on `Pets/PurgeStateMachine/Role/DefaultPolicy` | `<arn>:*` only on `lambda:InvokeFunction`; `*` only on the log-delivery and X-Ray actions; `sqs:SendMessage` on the queue ARN | justified and narrowed to the two exact findings (no blanket IAM5) |

The three 003 Lambda default policies are covered by the existing generic `<stack>-lambda-grant-wildcards` entry (`**/ServiceRole/DefaultPolicy/Resource`, 000). The doc-processor's explicit role keeps the construct id `ServiceRole` on purpose so that entry still applies, and its wildcards are only the plan's key prefixes and X-Ray.

## CFN execution policies and deploy role

| New resource / property | CloudFormation handler permissions (schema) | Covered by | Result |
|---|---|---|---|
| `AWS::SQS::Queue` `truffe-pet-health-<env>-pets-failed` | `sqs:CreateQueue`, `GetQueueUrl`, `GetQueueAttributes`, `SetQueueAttributes`, `ListQueueTags`, `TagQueue`, `UntagQueue`, `DeleteQueue` | part 2 `QueuesTopicsStateMachines` (`sqs:...` on `truffe-pet-health-<env>-*`); `sqs:ListQueues` in `AccountLevelReadsAndLogDelivery` | covered |
| `AWS::SQS::QueuePolicy` | `sqs:SetQueueAttributes` | part 2 | covered |
| `AWS::Events::Rule` with target DLQ and retry policy | `events:PutRule`, `PutTargets`, `RemoveTargets`, `DescribeRule`, `DeleteRule`, `ListTargetsByRule`, `TagResource`, `UntagResource`, `ListTagsForResource` (+ `iam:PassRole` only with a target `RoleArn`, none here) | part 2 `EventRulesAndSchedules` (`rule/truffe-pet-health-<env>-*`) | covered |
| `AWS::Lambda::EventInvokeConfig` | `lambda:Put/Get/Update/DeleteFunctionEventInvokeConfig` | part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*`) | covered |
| `AWS::Lambda::Permission` (events.amazonaws.com) | `lambda:AddPermission`, `RemovePermission` | part 1 | covered |
| `AWS::StepFunctions::StateMachine` (logging + tracing) | `states:Create/Update/Delete/DescribeStateMachine`, `TagResource`, `UntagResource`, `ListTagsForResource`, `iam:PassRole`; log delivery with the caller's credentials | part 2 `QueuesTopicsStateMachines` + `AccountLevelReadsAndLogDelivery` (`logs:*LogDelivery*`, `PutResourcePolicy`, `DescribeResourcePolicies`, `DescribeLogGroups`); part 4 `PassEnvRolesToAppServices` (`states.amazonaws.com`) | covered (same shape as the 002 `account-purge` machine) |
| `AWS::Logs::LogGroup` `/truffe-pet-health/<env>/states/pet-purge`, `/aws/lambda/truffe-pet-health-<env>-{doc-processor,pet-purge-worker,api-pets}` | `logs:CreateLogGroup`, `PutRetentionPolicy`, `TagResource`, `DeleteLogGroup` | part 2 `LogGroupsOfEnv` | covered |
| `AWS::IAM::Role` with `RoleName: truffe-pet-health-<env>-doc-processor-role` | `iam:CreateRole` (with `iam:PermissionsBoundary` = env boundary), `PutRolePolicy`, `AttachRolePolicy` (`AWSLambdaBasicExecutionRole`), `GetRole`, `TagRole`, `DeleteRole`, `PassRole` to `lambda.amazonaws.com` | part 4 `CreateEnvRolesOnlyWithEnvBoundary`, `AttachOnlyLambdaBasicExecution`, `ManageEnvRolesLifecycle`, `PassEnvRolesToAppServices`: all list `role/truffe-pet-health-<env>-*` next to `role/TruffePetHealth-<Env>-*` (dev and prod) | covered, no new pattern needed |
| Alarm `pets-failed`, dashboard widgets | `cloudwatch:PutMetricAlarm`, `PutDashboard`, ... | part 2 `AlarmsAndDashboardsOfEnv` | covered |

Deploy role (`github-actions/deploy-policy-<env>.json`): unchanged. It only assumes the CDK bootstrap roles, reads the bootstrap version and stack outputs, syncs the web bucket and invalidates the distribution; CloudFormation creates the 003 resources with the execution role. The deploy uses `CAPABILITY_NAMED_IAM` automatically (`cdk deploy`) for the explicit role name.

## Size table (rendered, 12-digit account, fallback zone id), re-measured 2026-12-24

All files unchanged from the 2026-12-20/2026-12-23 values in `iam/README.md`: boundary dev 6,084 (**60** left), boundary prod 6,049 (**95** left), CFN dev 3,027 / 4,287 / 5,381 / 4,793, CFN prod 3,039 / 4,304 / 5,872 / 4,988, deploy 1,972 / 1,811, trust 443 / 666, maintainer readonly 4,237, operator 4,961.

## Findings and follow-ups (none blocking)

1. Access Analyzer not run (SSO expired). Run before the next `apply-iam.sh --with-maintainer-roles`:
   `export MSYS_NO_PATHCONV=1; for f in .tmp/iam-rendered/maintainers/maintainer-operator-policy.json; do aws accessanalyzer validate-policy --profile <admin> --region eu-west-1 --policy-type IDENTITY_POLICY --policy-document file://$f; done`
   Expect the known `ForAllValues` warning only on the CDK-side doc-processor statement (not in `iam/`).
2. Not IAM, for the code review (T038): the doc-processor `EventInvokeConfig` uses `MaximumEventAgeInSeconds` 21,600 (6 h); the plan fixes 1 h only for the EventBridge target (`maxEventAge: 1 h`, which the rule has). The async config's age is not stated in the plan; flagging it so the owner confirms 6 h is intended for the crop path.

## Owner actions

- **None required before the 003 dev deploy**: no boundary, CFN execution or deploy policy change, no re-bootstrap.
- Optional, independent of the deploy: apply the T006 maintainer operator delta (`bash iam/apply-iam.sh --profile <admin> --with-maintainer-roles`) after the Access Analyzer run above, so maintainers can triage `pets-failed` and redrive `pet-purge`.
