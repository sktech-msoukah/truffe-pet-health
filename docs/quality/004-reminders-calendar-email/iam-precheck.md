# IAM pre-check: 004-reminders-calendar-email (T007)

Date: 2026-12-24 · Requirements: NFR-013 (also NFR-006, NFR-011, OQ-9, D17, D20) · Executor: aws-iam-security-engineer

**Verdict: PASS. No boundary change and no CFN execution policy change.** Every runtime action that plan.md lists for `api-reminders`, `notification-sweep`, `ses-events`, the sweep Scheduler role, and the changed `api-pets`, `api-account`, `api-identity` and `export-worker` grants is inside the env permissions boundary. The 4 CFN execution policy parts already cover every new resource type (checked against the eu-west-1 CloudFormation schema handler permissions). Boundary headroom is unchanged: **60** (dev) / **95** (prod).

Two files changed for the post-deploy smoke (D20) and maintainer operations:
- `iam/github-actions/deploy-policy-dev.json` (dev only)
- `iam/maintainers/maintainer-operator-policy.json`

The owner must run `bash iam/apply-iam.sh --profile <admin> --with-maintainer-roles` before the first 004 dev deploy. The deploy policy delta is needed by the T031 smoke. No re-bootstrap is needed, and the boundary and CFN parts are re-applied with the same content.

## Method

1. Read plan.md (Lambda table, Scheduler, SES, EventBridge, SQS, CloudWatch, IAM impact, D14, D17, D20), data-model.md (transactions, `writeNotification`) and tasks.md T007.
2. Read the current grants in `infra/lib/stacks/api-stack.ts` (`PETS_TABLE_ACTIONS`, api-identity and api-account `mainTable.grant`), `infra/lib/constructs/account.ts` (`MAIN_TABLE_ACTIONS.exportWorker`, `sendMail`, the schedule pattern), `infra/lib/stacks/messaging-stack.ts` and `foundation-stack.ts` (schedule group `truffe-pet-health-<env>-jobs`).
3. Compared each planned statement with the boundary statement by statement. Dev and prod are identical once `dev`/`prod` is normalised. The only prod boundary difference is the absence of `s3:PutBucketPolicy`/`DeleteBucketPolicy`, which 004 does not use.
4. Checked the Service Authorization Reference (SES v2, EventBridge Scheduler) and the CloudFormation schema handlers (`AWS::SES::ConfigurationSetEventDestination`, `AWS::Scheduler::Schedule`, eu-west-1 bundle).
5. Validated the changed files: JSON parse, `"Version": "2012-10-17"`, unique Sids, rendered size, `AWS_ACCOUNT_ID=704031302855 bash iam/apply-iam.sh --dry-run --with-maintainer-roles` (size check passed), and **Access Analyzer `validate-policy`: 0 findings** on both changed files (profile `AdministratorAccess-704031302855`).

## Runtime statements against the boundary and the plan

Table ARNs: `table/truffe-pet-health-<env>-{main,audit}` and `.../index/{GSI1,GSI2,LSI1}`. All of them match `DdbItems` (`table/truffe-pet-health-<env>-*`). `TransactWriteItems` is **not an IAM action**: it is authorised per item as `PutItem`/`UpdateItem`/`DeleteItem`/`ConditionCheckItem`. T028 and T029 must not emit `dynamodb:TransactWriteItems` (it is not a valid action; same comment as `account.ts`).

| Role | Statement (planned) | Boundary statement | Plan | Result |
|---|---|---|---|---|
| all 3 new Lambda roles | `xray:PutTraceSegments`, `PutTelemetryRecords` on `*` (sweep `PASS_THROUGH` still emits); logs via `AWSLambdaBasicExecutionRole`, log groups `/aws/lambda/truffe-pet-health-<env>-{api-reminders,notification-sweep,ses-events}` | `NoResourceLevel`, `Logs` | yes | in |
| api-reminders | main + `index/GSI1` + `index/LSI1`: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` (transactions per item) | `DdbItems` (`dynamodb:*Item`, `Query`) | yes | in |
| api-reminders | audit `PutItem` | `DdbItems`; not hit by `AuditAppendOnly` | yes | in |
| api-reminders | `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/api/cursor-hmac-key` | `SsmConfig` + `KmsViaService` (ssm, aws/ssm SecureString) | yes | in |
| api-reminders | `ssm:GetParameter` on `.../api/email-hmac-key` (**003 lesson**: rate-limit subject hash; unsubscribe token HKDF subkey) | `SsmConfig` + `KmsViaService` | yes (D17) | in |
| notification-sweep | main + `index/GSI1` + `index/GSI2`: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` (+ `ConditionCheckItem` if the sender's marker transaction uses one; see note 1) | `DdbItems` | yes | in |
| notification-sweep | `ses:SendEmail` on the env identity ARN **and** `configuration-set/truffe-pet-health-<env>-default` (**003 lesson**), only when an identity exists (same `sendMail` pattern as 002) | `Ses` (`ses:SendEmail`, `SendRawEmail` on `identity/*` + `configuration-set/truffe-pet-health-<env>-*`); the other env's tagged identity is denied by `DenyOtherEnvTags` | yes | in (note 2) |
| notification-sweep | `cognito-idp:AdminGetUser` on the env user pool ARN (**OQ-9 / D14**, send-time address lookup) | `CognitoAdmin` (`userpool/*`, `aws:ResourceTag/Environment = <env>`; the pool carries the app tags, the same grant already works for `export-worker`) | yes | in |
| notification-sweep | `ssm:GetParameters` on `.../messaging/from-email`, `.../messaging/configuration-set-name` | `SsmConfig` (`ssm:GetParameter*`) | yes | in |
| notification-sweep | `ssm:GetParameter` on `.../api/email-hmac-key` (**003 lesson**: unsubscribe token) | `SsmConfig` + `KmsViaService` | yes (D17) | in |
| ses-events | `Query` on `index/GSI2` (`EMAIL#`), `UpdateItem` on the main table (`USER#*` `PROFILE`) | `DdbItems` | yes | in |
| ses-events | `ssm:GetParameter` on `.../api/email-hmac-key` (**003 lesson**: email HMAC for the GSI2 lookup) | `SsmConfig` + `KmsViaService` | yes (D17) | in |
| ses-events | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` on `truffe-pet-health-<env>-notifications-failed` (generated by the `SqsDestination` on-failure destination; SSE-SQS, no KMS) | `SqsSns` | implied by "on-failure → notifications-failed" | in |
| sweep schedule role (trust `scheduler.amazonaws.com`) | `lambda:InvokeFunction` on `function:truffe-pet-health-<env>-notification-sweep` (+ `<arn>:*` generated by `LambdaInvoke`) | `SfnLambda` (`function:truffe-pet-health-<env>-*`) | yes | in (note 3) |
| api-pets (changed) | + `dynamodb:BatchWriteItem` (FR-099 listener, `NE#` cleanup); `Query` on `index/GSI1` and the per-item transaction actions are already in `PETS_TABLE_ACTIONS` | `DdbItems` | **confirmed: T028 adds `BatchWriteItem`** to `PETS_TABLE_ACTIONS` | in |
| api-account (changed) | + `dynamodb:BatchWriteItem` (re-plan on time-zone, send-time and digest changes); `Query` already granted (`mainTable.grant` covers the table and `index/*`) | `DdbItems` | **confirmed: T028 adds `BatchWriteItem`** | in |
| api-identity (changed) | `writeNotification` = transaction Put `NOTIF#` + Update `COUNTERS`: `PutItem`/`UpdateItem` already granted | `DdbItems` | **no grant change** (only add `ConditionCheckItem` if `writeNotification` uses a ConditionCheck, note 1) | in |
| export-worker (changed) | `writeNotification` (Put + Update): `PutItem`/`UpdateItem` already in `MAIN_TABLE_ACTIONS.exportWorker` | `DdbItems` | **no grant change** (same note 1) | in |
| api-identity, api-account, api-pets, export-worker | `api/email-hmac-key`: api-identity and api-pets already have it (001/003); api-account has it for email change; `writeNotification` ids use plain SHA-256 (no key), so export-worker needs none | `SsmConfig` | D17 generic test (T028) asserts it for every entry that imports rate-limit or secrets | in |

Note 1: data-model §258 describes `writeNotification` as `PutItem NOTIF` (`attribute_not_exists(PK)`) plus `UpdateItem COUNTERS` (`ADD`). Neither needs `ConditionCheckItem`. If T011 or T019 add a ConditionCheck item to a transaction run by a function that lacks it, the transaction fails closed with `AccessDenied`. The T032 reconciliation re-checks this on the synth.

Note 2: SES has **no configuration-set condition key** (SES v2 keys: `ses:ApiVersion`, `FeedbackAddress`, `FromAddress`, `FromDisplayName`, `MultiRegionEndpointId`, `Recipients`, `TenantName`). The "configuration-set condition" from 003 is applied as a resource: `configuration-set` is an optional resource type of `SendEmail`, and IAM authorises it when the call names the set. The grant must therefore list **both** the identity ARN and the configuration-set ARN, as in `sendMail` (002). A `Raw` MIME fallback (R-3) still calls the v2 `SendEmail` (the `ses:SendEmail` action), so it needs no extra action.

Note 3: For the operator pause and resume (below), T029 must create the schedule role **explicitly** with `roleName: truffe-pet-health-<env>-notification-sweep-schedule-role` (55 characters for prod), trust `scheduler.amazonaws.com` with `aws:SourceAccount` = the account (and preferably `aws:SourceArn` = the `truffe-pet-health-<env>-jobs` schedule-group ARN pattern), and pass it as `new LambdaInvoke(fn, { role, retryAttempts: 0 })`. CFN part 4 already allows the name (`role/truffe-pet-health-<env>-*` with the boundary condition, `PassRole` to `scheduler.amazonaws.com`). The boundary property override in `app-builder.ts` applies to it like every other role. With the default CDK singleton `SchedulerRoleForTarget-*`, the deploy still works, but the operator `PassRole` statement would not match.

No `dynamodb:Scan` is planned. The boundary denies `Scan` and `PartiQL*` in any case.

## CFN execution policies

| New resource / property | CloudFormation handler permissions (schema, eu-west-1) | Covered by | Result |
|---|---|---|---|
| `AWS::SES::ConfigurationSetEventDestination` on `truffe-pet-health-<env>-default` (EventBridge default bus, BOUNCE and COMPLAINT) | create: `ses:CreateConfigurationSetEventDestination`, `GetConfigurationSetEventDestinations`, `DescribeConfigurationSet`, `iam:PassRole`; update: `UpdateConfigurationSetEventDestination`, `Get...`, `iam:PassRole`; delete: `DeleteConfigurationSetEventDestination` | part 3 `SesEnvIdentityAndConfigSet` (`ses:*ConfigurationSet*` on `configuration-set/truffe-pet-health-<env>-*`; matches the v2 and v1 actions). `iam:PassRole` (SAR: dependent action with `iam:PassedToService = ses.amazonaws.com`) is only used for a Firehose role; the EventBridge destination passes none | covered (if CloudFormation ever calls PassRole without a role, it fails closed; T032 confirms on the first dev deploy) |
| `AWS::Scheduler::Schedule` `truffe-pet-health-<env>-notification-sweep` in group `truffe-pet-health-<env>-jobs` | `scheduler:CreateSchedule`, `GetSchedule`, `UpdateSchedule`, `DeleteSchedule`, `iam:PassRole` | part 2 `EventRulesAndSchedules` (`schedule/*/truffe-pet-health-<env>-*`); part 4 `PassEnvRolesToAppServices` (`scheduler.amazonaws.com`) | covered |
| `AWS::IAM::Role` `truffe-pet-health-<env>-notification-sweep-schedule-role` + inline policy | `iam:CreateRole` (boundary condition), `PutRolePolicy`, `GetRole`, `TagRole`, `DeleteRole` | part 4 `CreateEnvRolesOnlyWithEnvBoundary`, `ManageEnvRolesLifecycle` | covered (also covered with the generated `TruffePetHealth-<Env>-Workflows-*` name) |
| `AWS::Events::Rule` `truffe-pet-health-<env>-ses-events` (default bus, target with DLQ and retry policy) | `events:PutRule`, `PutTargets`, `RemoveTargets`, `DescribeRule`, `DeleteRule`, `ListTargetsByRule`, tags | part 2 `EventRulesAndSchedules` (`rule/truffe-pet-health-<env>-*`) | covered |
| `AWS::SQS::Queue` `truffe-pet-health-<env>-notifications-failed` (SSE-SQS, 14 d) + `AWS::SQS::QueuePolicy` (events.amazonaws.com `SendMessage` with `aws:SourceArn`, TLS deny) | `sqs:CreateQueue`, `Get/SetQueueAttributes`, `GetQueueUrl`, `TagQueue`, `ListQueueTags`, `DeleteQueue` | part 2 `QueuesTopicsStateMachines`; `sqs:ListQueues` in `AccountLevelReadsAndLogDelivery` | covered |
| 3 `AWS::Lambda::Function` + `AWS::Lambda::EventInvokeConfig` (ses-events: 2 retries, 6 h, on-failure queue) + `AWS::Lambda::Permission` (events.amazonaws.com) | `lambda:*` on the functions | part 1 `LambdaEnvFunctions` | covered |
| `AWS::Logs::LogGroup` `/aws/lambda/truffe-pet-health-<env>-{api-reminders,notification-sweep,ses-events}` | `logs:CreateLogGroup`, `PutRetentionPolicy`, `TagResource`, `DeleteLogGroup` | part 2 `LogGroupsOfEnv` | covered |
| 18 HTTP API routes + integration + route throttle (`POST /v1/email/unsubscribe`) | `apigateway:*` on `/apis/*` (env tag) | part 3 `HttpApiManageEnvApi` | covered |
| CD-2 alarm + dashboard widgets | `cloudwatch:PutMetricAlarm`, `PutDashboard`, ... | part 2 `AlarmsAndDashboardsOfEnv` (`alarm:truffe-pet-health-<env>-*` or `TruffePetHealth-<Env>-*`) | covered if T030 uses an explicit `truffe-pet-health-<env>-*` name or the generated one |

The SES event destination creates nothing that needs an extra role: SES publishes to the default bus without a resource policy or role. **No SES enablement** (no identity, sandbox or sending change) is in scope (OQ-1).

## Deploy role and maintainer policies (drafted here, re-checked in T032)

| File | Sid | Change | Why |
|---|---|---|---|
| `github-actions/deploy-policy-dev.json` | `InvokeDevNotificationSmoke` (new) | `lambda:InvokeFunction` on `function:truffe-pet-health-dev-notification-sweep` and `function:truffe-pet-health-dev-ses-events` | D20 smoke steps 1 (sweep `probe`) and 2 (synthetic unknown-address bounce → `ignored`) |
| `github-actions/deploy-policy-dev.json` | `ReadDevNotificationSweepSchedule` (new) | `scheduler:GetSchedule` on `schedule/truffe-pet-health-dev-jobs/truffe-pet-health-dev-notification-sweep` | D20 smoke step 3 (schedule `ENABLED`). **Not listed in the plan**: without it, step 3 fails with `AccessDenied` |
| `github-actions/deploy-policy-prod.json` | none | unchanged | no prod invoke (plan) |
| `maintainers/maintainer-operator-policy.json` | `InvokeMaintenanceFunctions` | + `function:truffe-pet-health-*-notification-sweep` | manual catch-up in an incident (the sweep is idempotent) |
| `maintainers/maintainer-operator-policy.json` | `DeadLetterQueueRedriveBothEnvs` | + `truffe-pet-health-*-notifications-failed` (`ReceiveMessage`, `DeleteMessage`, move tasks) | triage of failed `ses-events`; `GetQueueAttributes` comes from read-only (always attached to the operator role) |
| `maintainers/maintainer-operator-policy.json` | `PauseResumeNotificationSweep` (new) | `scheduler:GetSchedule`, `UpdateSchedule` on `schedule/truffe-pet-health-*-jobs/truffe-pet-health-*-notification-sweep` | pause or resume during an incident |
| `maintainers/maintainer-operator-policy.json` | `PassNotificationSweepScheduleRole` (new) | `iam:PassRole` on `role/truffe-pet-health-*-notification-sweep-schedule-role`, `iam:PassedToService = scheduler.amazonaws.com` | SAR: `UpdateSchedule` requires `iam:PassRole` (the full target with `RoleArn` is resent). **Not in the plan**; depends on note 3 |
| `maintainers/maintainer-readonly-policy.json` | none | unchanged: `scheduler:Get*`/`List*`, `ses:GetConfigurationSet*` (includes `GetConfigurationSetEventDestinations`), `sqs:GetQueueAttributes` are already present | plan read-only additions are already covered |

Residual risk (accepted, dev only): the deploy role can invoke `ses-events` with an arbitrary payload, so a forged bounce could suppress emails for a dev user. Production has no such grant. An operator `UpdateSchedule` creates drift that the next deploy reverts.

## Size table (rendered, 12-digit account)

| Policy | Before | After | Limit | Left |
|---|---:|---:|---:|---:|
| `cdk/app-permissions-boundary-dev.json` | 6,084 | 6,084 | 6,144 | **60** |
| `cdk/app-permissions-boundary-prod.json` | 6,049 | 6,049 | 6,144 | **95** |
| `github-actions/deploy-policy-dev.json` | 1,972 | 2,468 | 6,144 | 3,676 |
| `maintainers/maintainer-operator-policy.json` | 4,961 | 5,633 | 6,144 | 511 |

Readonly + operator merged in an Identity Center inline policy: 4,237 + 5,633 = 9,870 of 10,240. Every other file is unchanged.

## Hand-offs

- **T028**: add `dynamodb:BatchWriteItem` to `PETS_TABLE_ACTIONS` (api-pets) and to the api-account main-table grant. No change for api-identity. Do not emit `dynamodb:TransactWriteItems`. `api-reminders` gets both SSM keys.
- **T029**: create the explicit schedule role (note 3). The sweep SES grant lists the identity ARN and the configuration-set ARN, and only when the identity exists. `ses-events` gets `api/email-hmac-key`. The rule and the queue use the `truffe-pet-health-<env>-*` names from the plan.
- **T030**: name the alarm `truffe-pet-health-<env>-...` (or keep it generated).
- **T031**: the smoke uses the unqualified function names (the deploy policy has no `:$LATEST` or alias ARN) and `aws scheduler get-schedule --group-name truffe-pet-health-dev-jobs --name truffe-pet-health-dev-notification-sweep`.
- **T032**: re-run this table on the synth, in particular the `ConditionCheckItem` of note 1 and the schedule role name.

## Owner actions

- Before the first 004 dev deploy, with an admin profile: `bash iam/apply-iam.sh --profile <admin> --with-maintainer-roles`. This updates `truffe-pet-health-dev-github-deploy` (smoke) and `truffe-pet-health-maintainer-operator`. The boundaries and CFN parts are re-applied unchanged. No `cdk bootstrap` re-run.
- Access Analyzer was already run (0 findings on both changed files), so no further validation step is needed.
