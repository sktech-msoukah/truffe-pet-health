# IAM reconciliation: 002-account-privacy-backoffice (T055)

Date: 2026-12-22 · Requirements: NFR-013, NFR-014, NFR-009, FR-194 · Executor: aws-iam-security-engineer

**Verdict: PASS, no policy change.** Every role added by 002 carries the env permissions boundary, every statement is inside it, `cognito-idp:AdminDeleteUser` sits only on `purge-worker` (and the 001 `identity-signup-replay`), the `api-admin` main-table statement has the `dynamodb:LeadingKeys` allow-list plus the `Null` guard on the table ARN only, and the CFN execution policies already cover every new resource type. No JSON in `iam/` changed, so no `apply-iam.sh` run, no re-bootstrap and no README changelog entry are needed for 002. Three Info items and one Low item are listed at the end (none blocks the PR).

## Method

1. `npm run synth:all` once (dev, prod `allowNoDomain`, dev domain mode). Templates copied out of `infra/cdk.out` per mode.
2. Every `AWS::IAM::Role` (boundary, trust principal, managed policies) and every `AWS::IAM::Policy` statement extracted; effective permission = role statement ∩ `iam/cdk/app-permissions-boundary-<env>.json`.
3. Each statement compared with the SDK commands the function's bundle actually sends (`services/api/src/account/*`, `admin/*`, and the shared modules they import: `platform/*`, `identity/reauth.ts`, `identity/cognito.ts`, `identity/mail/mailer.ts`).
4. CFN execution policies (4 parts per env) compared with the resource types and names in the templates.
5. Rendered sizes measured with the real account id (`704031302855`), whitespace removed.

## Roles (dev; prod is identical with `-prod-` names)

24 roles in dev and 21 in prod (dev adds 2 S3 auto-delete providers and the malware self-test), **all with `PermissionsBoundary` = `truffe-pet-health-<env>-app-permissions-boundary`** (0 without in either env). In prod, `AdminDeleteUser` appears only on `SignupReplay` and `AccountPurgeWorker`, no statement holds `dynamodb:Scan`, and no template carries `ALLOW_CLOCK_OVERRIDE`. New in 002:

| Role | Trust | Statements (beyond `AWSLambdaBasicExecutionRole` and X-Ray) | Used by the code |
|---|---|---|---|
| `api-account` | lambda | main table + `index/*`: Get/Put/Update/Delete/Query; audit: PutItem; Cognito pool: AdminGetUser, AdminInitiateAuth, AdminRespondToAuthChallenge, AdminUpdateUserAttributes, AdminUserGlobalSignOut; `lambda:InvokeFunction` export-worker; `states:StartExecution`/`DescribeExecution` on the purge machine ARN; `s3:GetObject` exports `exports/*`; `kms:Decrypt` user-content CMK; SSM cursor + email HMAC keys; mailer SSM + SES | yes, all (DescribeExecution: see I-1) |
| `api-admin` | lambda | main table ARN **only**: Get/Query/Update/Put **if** `ForAllValues:StringLike dynamodb:LeadingKeys` ∈ `USER#*`, `DELETION#*`, `RATE#*`, `CONFIG#*`, `SYS#*` **and** `Null dynamodb:LeadingKeys = false`; audit table + GSI1 + GSI2: PutItem, Query (separate, unconditioned, F-02); Cognito pool: AdminGetUser, AdminListGroupsForUser, AdminAdd/RemoveUserToGroup, AdminDisable/EnableUser, AdminSetUserMFAPreference, AdminUserGlobalSignOut; `states:StartExecution`/`DescribeExecution` purge machine; `ses:DeleteSuppressedDestination` on `*` (no resource level); SSM HMAC keys; mailer | yes; every main-table key the admin paths touch (`USER#`, `DELETION#`, `RATE#`, `CONFIG#ai`) is in the allow-list; no index of the main table is needed (search is exact-email `AdminGetUser`). **No S3, no KMS, no AdminDeleteUser** |
| `export-worker` | lambda | main + `index/*` Get/Put/Update/Query (GSI1 used); audit PutItem; documents `photos/*`, `vault/*/original` GetObject; exports `exports/*` Put/AbortMultipart/ListParts; KMS Decrypt/GenerateDataKey **with `kms:ViaService` s3**; AdminGetUser; mailer; SQS `export-failed` Send (on-failure destination) | yes |
| `purge-worker` | lambda | main + `index/*` Query/Get/Update/Delete/BatchWrite; audit PutItem; **AdminDeleteUser**, AdminUserGlobalSignOut; SSM email HMAC (pseudo id); ListBucket/ListBucketVersions with `s3:prefix` condition; DeleteObject/DeleteObjectVersion on the 5 user prefixes | yes (ListBucket: see I-3) |
| `account-jobs` | lambda | main + `index/*` Query/Get/Update/Put/Delete (GSI2 used); audit PutItem; AdminGetUser, AdminUserGlobalSignOut; SSM email HMAC; `states:StartExecution` on the machine; `states:DescribeExecution` on `execution:<machine>:*`; mailer | yes |
| `account-purge` state machine | states | `lambda:InvokeFunction` purge-worker (+ versions); X-Ray; log delivery (CDK defaults) | yes |
| Scheduler (`account-jobs-daily`) | scheduler | `lambda:InvokeFunction` account-jobs (+ versions) | yes |

Checks:

- **AdminDeleteUser**: only `purge-worker` (002) and `identity-signup-replay` (001 D19). `api-account` and `api-admin` do not have it.
- **No Scan / PartiQL** anywhere; the boundary denies both on `table/truffe-pet-health-*`.
- **Audit append-only**: every role has at most PutItem (+ Query for `api-admin`) on the audit table; the boundary denies Update/Delete/BatchWrite on `table/truffe-pet-health-<env>-audit*`.
- **TransactWriteItems**: no transaction uses a `ConditionCheck` item, so no `dynamodb:ConditionCheckItem` is needed; per-item actions cover the transactions.
- **Boundary coverage**: every action above matches a boundary Allow (`DdbItems`, `CognitoAdmin`, `SfnLambda`, `S3Env`, `KmsViaService`, `SqsSns`, `SsmConfig`, `Ses`, `NoResourceLevel`). `api-account`'s unconditioned `kms:Decrypt` is capped by `KmsViaService` (S3 only on that key path).
- **Clock override**: `ALLOW_CLOCK_OVERRIDE=true` is set on `account-jobs` in dev only; the prod config schema rejects `allowClockOverride: true`, the env var is absent from the prod template, and the handler refuses `asOf` unless the variable is exactly `true`.

## CFN execution policy coverage (part ↔ resource type)

| Resource type (002) | Name in template | Covered by |
|---|---|---|
| `AWS::StepFunctions::StateMachine` | `truffe-pet-health-<env>-account-purge` | part 2 `QueuesTopicsStateMachines` (`stateMachine:truffe-pet-health-<env>-*`) + log delivery in `AccountLevelReadsAndLogDelivery` |
| `AWS::Scheduler::Schedule` | `truffe-pet-health-<env>-jobs/…-account-jobs-daily` | part 2 `EventRulesAndSchedules` (`schedule/*/truffe-pet-health-<env>-*`) |
| `AWS::SQS::Queue` + `QueuePolicy` | `truffe-pet-health-<env>-export-failed` | part 2 (`sqs:*Queue*`, `SetQueueAttributes`) |
| `AWS::Lambda::EventInvokeConfig` | export-worker | part 1 `LambdaEnvFunctions` (`lambda:*` on env functions) |
| `AWS::CloudWatch::Alarm` | `truffe-pet-health-<env>-account-errors` | part 2 `AlarmsAndDashboardsOfEnv` |
| `AWS::Logs::LogGroup` | `/truffe-pet-health/<env>/states/account-purge` | part 2 log groups `/truffe-pet-health/<env>/*` |
| `iam:PassRole` (states, scheduler roles) | `TruffePetHealth-<Env>-Workflows-*` | part 4 `PassEnvRolesToAppServices` (`PassedToService` lambda, states, scheduler, events) |

## Sizes (rendered, real account id, whitespace removed)

| Policy | Chars | Left of 6,144 |
|---|---|---|
| boundary dev | 6,084 | **60** (unchanged by 002) |
| boundary prod | 6,049 | 95 |
| CFN dev parts 1-4 | 3,027 / 4,287 / 5,369 / 4,793 | ≥ 775 |
| CFN prod parts 1-4 | 3,039 / 4,304 / 5,860 / 4,988 | ≥ 284 (part 3) |

The dev boundary has almost no headroom: the next feature that needs a new service must first compact it (for example merge `CfInvalidate` into a tag-conditioned statement or drop the `TruffePetHealth-Dev-*` log-group/function name forms once every function has an explicit name).

## Items (none blocks the PR)

| ID | Severity | Finding | Owner |
|---|---|---|---|
| I-1 | Info | `api-account` and `api-admin` have `states:DescribeExecution` on the **state machine** ARN: the action's resource is an execution ARN, so the grant is ineffective, and neither function calls it (only `account-jobs` does). Remove it from both. | aws-infrastructure-engineer |
| I-2 | Info | `api-account` `kms:Decrypt` has no `kms:ViaService` condition (export-worker has one). The boundary caps it to S3/SSM/DynamoDB/SQS use; add the `viaS3` condition for symmetry. | aws-infrastructure-engineer |
| I-3 | Info | `purge-worker` `s3:ListBucket` is unused (`ListObjectVersions` needs only `s3:ListBucketVersions`). | aws-infrastructure-engineer |
| I-4 | Low | `api-account` can read any `exports/*` object; the per-user scope relies on the DynamoDB key `USER#<sub>/EXPORT#<id>` holding `s3Key`. Add a code check that `s3Key` starts with `exports/<sub>/` before presigning (defence in depth, see ASVS V8 in `asvs-l2.md`). | backend-developer |
