# IAM reconciliation: 001-identity-access-i18n-pwa (T057)

Date: 2026-12-19 · Requirements: NFR-013 (also FR-003, FR-008, FR-009, FR-011, FR-013, FR-015) · Executor: aws-iam-security-engineer

**Verdict: PASS, no policy change.** Every new role statement is inside the env permissions boundary, the CFN execution policies already cover the new resource types and actions, and the maintainer operator policy (attached with readonly) covers the identity acceptance suite on the dev pool. No new CFN part, no re-bootstrap, no `apply-iam.sh` run needed for 001.

## Method (same as 000 T070)

1. `npm run synth:all` (dev, prod `allowNoDomain`, dev domain mode `example.org` / `Z0000000000000000TEST`), templates copied per mode out of `infra/cdk.out`.
2. Extracted every `AWS::IAM::Role` (boundary, trust, managed policies) and every `AWS::IAM::Policy` statement, every `AWS::Lambda::Permission`, and the Cognito pool/client properties.
3. Effective permission = role statement ∩ env boundary (`iam/cdk/app-permissions-boundary-<env>.json`), checked statement by statement.
4. CFN execution policies (4 parts per env) compared with the handler permissions of the CloudFormation resource schemas (`CloudformationSchema.zip`, eu-west-1) for the resource types 001 adds or changes.
5. Every action checked against the programmatic Service Authorization Reference (SAR, 2026-12-19): action exists, resource type, condition keys.
6. Offline validation only (AWS SSO token expired, no AWS call): JSON parse, `Version`, unique Sids, no Allow `*`, rendered sizes, wildcard-vendor grep on `.tmp/iam-rendered`, `apply-iam.sh --dry-run --with-maintainer-roles --with-secrets`. Access Analyzer was **not** re-run; since no JSON changed, the 2026-12-16 results (0 ERROR / 0 SECURITY_WARNING, plus the known `apigateway:TagResource` catalog lag) still apply.

## Inventory added by 001

- `TruffePetHealth-<Env>-Auth`: 5 functions `truffe-pet-health-<env>-cognito-{pre-signup,pre-auth,post-auth,post-confirmation,custom-message}`, 5 log groups `/aws/lambda/truffe-pet-health-<env>-cognito-*`, 5 roles (CFN-generated `TruffePetHealth-<Env>-Auth-*`), 6 `AWS::IAM::Policy` (5 default policies + `TriggersPostConfirmationPoolPolicy`), 5 `AWS::Lambda::Permission` (principal `cognito-idp.amazonaws.com`, `SourceArn` = pool ARN), second client `truffe-pet-health-<env>-server` (`ALLOW_ADMIN_USER_PASSWORD_AUTH`, `ALLOW_REFRESH_TOKEN_AUTH`, no secret); pool updated in place: `UserPoolTier: LITE`, `LambdaConfig` (5 triggers), `EnabledMfas: [SOFTWARE_TOKEN_MFA]`, `EmailSendingAccount: COGNITO_DEFAULT`, tags `Environment`/`Project` present.
- `TruffePetHealth-<Env>-Api`: function `truffe-pet-health-<env>-api-identity` + log group + role, 8 routes and 8 `apigateway.amazonaws.com` permissions; `api-platform` gains `dynamodb:GetItem` on the main table.
- `TruffePetHealth-<Env>-Observability`: alarm `truffe-pet-health-<env>-identity-errors`, dashboard `truffe-pet-health-<env>-platform` updated.
- `TruffePetHealth-<Env>-Messaging`: unchanged resource types (configuration set `truffe-pet-health-<env>-default`, SSM `messaging/configuration-set-name`).
- All roles: boundary `truffe-pet-health-<env>-app-permissions-boundary`, trust `lambda.amazonaws.com`, only `AWSLambdaBasicExecutionRole` attached. No new PassRole target, no new service principal other than `cognito-idp.amazonaws.com` on Lambda permissions.

## App-role statements against the boundaries

Table ARNs resolve through `Fn::GetStackOutput` to `table/truffe-pet-health-<env>-{main,audit}` (+ `/index/*`); the pool ARN to the env pool (tag `Environment=<env>`).

| Role | Statement (role) | Boundary statement | Result |
|---|---|---|---|
| all 6 new | `xray:PutTraceSegments`, `PutTelemetryRecords` on `*` | `NoResourceLevel` (`xray:PutT*`) | in |
| all 6 new | logs via `AWSLambdaBasicExecutionRole` | `Logs` (`/aws/lambda/truffe-pet-health-<env>-*`) | in |
| cognito-pre-signup | main `GetItem`; SSM `GetParameter` `api/email-hmac-key` | `DdbItems`; `SsmConfig` + `KmsViaService` (ssm) for the SecureString | in |
| cognito-pre-auth | main `UpdateItem`; audit `PutItem`; SSM `GetParameter` | `DdbItems` (audit `PutItem` not in `AuditAppendOnly`); `SsmConfig` | in |
| cognito-post-auth | main `UpdateItem`, `DeleteItem`; audit `PutItem`; SSM `GetParameter` | `DdbItems`; `SsmConfig` | in |
| cognito-post-confirmation | main `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `TransactWriteItems`; audit `PutItem`; SSM `GetParameter`, `GetParameters` (`messaging/*`); `ses:SendEmail` on identity + configuration set (domain mode only) | `DdbItems`; `SsmConfig`; `Ses` (`identity/*`, `configuration-set/truffe-pet-health-<env>-*`) | in (see note 1) |
| cognito-post-confirmation (separate `iam.Policy`) | `cognito-idp:AdminUserGlobalSignOut` on the env pool | `CognitoAdmin` (tag `Environment=<env>`) | in |
| cognito-custom-message | main `GetItem`, `UpdateItem`; SSM `GetParameter` | `DdbItems`; `SsmConfig` | in |
| api-identity | main `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`; audit `PutItem`; Cognito `AdminGetUser`, `AdminDeleteUser`, `AdminUpdateUserAttributes`, `AdminUserGlobalSignOut`, `AdminSetUserMFAPreference`, `AdminInitiateAuth`, `AdminRespondToAuthChallenge` on the env pool; SSM `GetParameter`, `GetParameters`; `ses:SendEmail` (domain mode only) | `DdbItems`; `CognitoAdmin` (explicit names + `Admin*Auth*` from T007); `SsmConfig`; `Ses` | in |
| api-platform | + main `GetItem` | `DdbItems` | in |

Unauthenticated / token-authorised Cognito calls of the app (`SignUp`, `ResendConfirmationCode`, `ChangePassword`, `RevokeToken`, `AssociateSoftwareToken`, `VerifySoftwareToken`, `SetUserMFAPreference`) are not IAM-authorised (T007 finding), so nothing is needed for them.

Notes:
1. **`dynamodb:TransactWriteItems` is not an IAM action** (absent from the SAR; DynamoDB authorises each transaction item as `PutItem`/`UpdateItem`/`DeleteItem`/`ConditionCheckItem`). The 001-C transaction (`services/api/src/identity/profile.ts`) uses only `Put` and `Delete` items, both granted, so it works. The stray action is harmless at deploy (IAM accepts it) but Access Analyzer would flag it on the role policy. **Recommendation for the owner of `infra/lib/constructs/identity-triggers.ts` (aws-infrastructure-engineer)**: remove `'dynamodb:TransactWriteItems'` from `MAIN_TABLE_ACTIONS['post-confirmation']`; add `dynamodb:ConditionCheckItem` only if a `ConditionCheck` item is ever added (the boundary `dynamodb:*Item` already allows it).
2. Dev and prod (`allowNoDomain`) have no SES email identity, so no `ses:SendEmail` grant is synthesised there (best-effort mailer, D9); in domain mode the grant is scoped to the identity ARN and the env configuration set, both inside `Ses`.
3. `messaging/from-email` does not exist without a domain; `GetParameters` then returns it in `InvalidParameters` (no AccessDenied). Application concern only.
4. `KmsViaService` (ssm) covers the SecureString decrypt with `aws/ssm`; the cross-env Denies (`DenyOtherEnv`, `DenyOtherEnvTags`) do not match any env resource above.

## CFN execution policies against the new resource types

| Resource / change | Handler permissions (schema) actually exercised | CFN statement | Result |
|---|---|---|---|
| `AWS::Lambda::Function` ×6 (+ `GetStackOutput` env vars) | `lambda:CreateFunction`, `GetFunction`, `TagResource`, ..., `iam:PassRole` to lambda, `s3:GetObject*` on assets | part 1 `LambdaEnvFunctions`, `ReadEnvCdkAssets`; part 4 `PassEnvRolesToAppServices`, `ResolveEnvStackOutputs` | covered |
| `AWS::Lambda::Permission` ×5 (principal `cognito-idp.amazonaws.com`) | `lambda:AddPermission`, `GetPolicy`, `RemovePermission` on `function:truffe-pet-health-<env>-cognito-*` | part 1 `LambdaEnvFunctions` (`lambda:*`, no principal condition) | covered |
| `AWS::Cognito::UserPool` update (`LambdaConfig`, `UserPoolTier: LITE`, MFA) | `cognito-idp:UpdateUserPool`, `SetUserPoolMfaConfig`, `GetUserPoolMfaConfig`, `DescribeUserPool`, `ListTagsForResource`, `TagResource`, `UntagResource`, `AddCustomAttributes` | part 3 `CognitoManageEnvPool` (`cognito-idp:*` on `userpool/*`, `aws:ResourceTag/Environment=<env>`; the pool carries the tag) | covered |
| `AWS::Cognito::UserPoolClient` (server) | `cognito-idp:CreateUserPoolClient`, `DescribeUserPoolClient`, `UpdateUserPoolClient`, `DeleteUserPoolClient` | part 3 `CognitoManageEnvPool` | covered |
| conditional handler permissions | `iam:PassRole` (SMS role), `kms:*` (custom sender KMS key), `iam:PutRolePolicy` (client analytics role), `secretsmanager:*` (client secret) | not exercised: no `SmsConfiguration`, no custom sender, no analytics, `GenerateSecret: false` | n/a (would fail closed) |
| `CognitoNoUserDataFromCfn` Deny (`cognito-idp:Admin*`, `ListUsers*`) | none of the pool/client handlers calls an `Admin*` action | part 3 | no conflict |
| `AWS::IAM::Policy` ×6 incl. the separate post-confirmation policy | `iam:PutRolePolicy`, `GetRolePolicy`, `DeleteRolePolicy` on `role/TruffePetHealth-<Env>-*` | part 4 `CreateEnvRolesOnlyWithEnvBoundary` (`iam:PermissionsBoundary` = env boundary; every role has it) + `ManageEnvRolesLifecycle` | covered |
| `AWS::IAM::Role` ×6 | `iam:CreateRole`, `PutRolePermissionsBoundary`, `AttachRolePolicy` (`AWSLambdaBasicExecutionRole` only), `TagRole`, ... | part 4 | covered |
| `AWS::Logs::LogGroup` ×6 | `logs:CreateLogGroup`, `PutRetentionPolicy`, `TagResource`, `DescribeLogGroups`, data-protection reads | part 2 `LogGroupsOfEnv`, `AccountLevelReadsAndLogDelivery` | covered |
| `AWS::CloudWatch::Alarm` `identity-errors`, `AWS::CloudWatch::Dashboard` update | `cloudwatch:PutMetricAlarm`, `DescribeAlarms`, `TagResource`, `UntagResource`, `ListTagsForResource`, `PutDashboard`, `GetDashboard` | part 2 `AlarmsAndDashboardsOfEnv` | covered |
| `AWS::ApiGatewayV2::Route`/`Integration` ×8, `AWS::Lambda::Permission` (apigateway) | `apigateway:POST/PATCH/DELETE/GET` under `/apis/*` | part 3 `HttpApiManageEnvApi` (open risk from 000 on child-resource tag evaluation, unchanged; 000 deployed routes with it) | covered |

Prod part 4 `NeverDestroyProdData` denies `cognito-idp:DeleteUserPool` only; a client replacement (`DeleteUserPoolClient`) stays possible. No new resource type needs Secrets Manager, KMS or a new service principal, so the CFN parts are unchanged and **no part 5** is created.

## Maintainer policies (acceptance suite T054, runbook)

`tests/acceptance/identity/helpers.ts` runs with maintainer credentials and calls, on the dev pool and dev main table: `AdminConfirmSignUp`, `AdminGetUser`, `AdminDeleteUser`, `dynamodb:Query` (`PK = USER#<sub>`), `dynamodb:DeleteItem`; the other Cognito calls (`SignUp`, `ConfirmSignUp`, `InitiateAuth`, `AssociateSoftwareToken`, `VerifySoftwareToken`, `SetUserMFAPreference`) are public or token-authorised.

| Call | Policy / statement | Result |
|---|---|---|
| `AdminConfirmSignUp`, `AdminDeleteUser` | operator `CognitoFullUserOpsDevOnly` (tags `Project` + `Environment=dev`) | allowed on dev only |
| `AdminGetUser` | operator `CognitoSupportBothEnvs` | allowed |
| `Query` dev main | readonly (`GetItem`/`BatchGetItem`/`Query`/`Scan` on `table/truffe-pet-health-dev-main*`) | allowed |
| `DeleteItem` dev main | operator `DevMainTableDataFixes` (prod writes denied by `NoProdStartsOrProdItemWrites`) | allowed on dev only |

So the suite runs with the **readonly + operator** permission set (the helper header already says so); the admin role is not needed. No maintainer change.

## Sizes (rendered, whitespace excluded, 12-digit account, fallback zone id)

Unchanged since T007: boundaries 6,015 / 5,980 of 6,144 (129 / 164 left); CFN dev parts 3,027 / 4,287 / 5,381 / 4,793; prod parts 3,039 / 4,304 / 5,872 (272 left) / 4,988; deploy 1,972 / 1,811; maintainers readonly 4,237, operator 4,198, admin 4,035, MFA 898; trust 443 / 666 / 371 of 2,048. Table in `iam/README.md` "Size limits".

## Validation results

- JSON parse, `Version 2012-10-17`, unique Sids, no Allow `"Action": "*"`: pass (19 files).
- `AWS_ACCOUNT_ID=123456789012 bash iam/apply-iam.sh --dry-run --with-maintainer-roles --with-secrets`: exit 0, size check passed.
- Wildcard service-vendor grep on `.tmp/iam-rendered`: no match.
- Access Analyzer: not re-run (no credentials; no JSON changed since the 2026-12-16 run).
- Tests: `tests/contract/workflows.test.ts` 66/66 pass (reads the IAM trust policies), `infra/test/invariants.test.ts` 84/84 pass.
- Domain mode: `ses:SendEmail` of `api-identity` and `cognito-post-confirmation` is on `identity/<Messaging DomainIdentity output>` and `configuration-set/truffe-pet-health-dev-default` (inside `Ses`); the pool uses `EmailSendingAccount: DEVELOPER` with `SourceArn identity/dev.example.org`, unchanged from 000 (service-linked role `email.cognito-idp.amazonaws.com` already allowed by part 4).

## Apply impact

None for 001: no JSON changed, so neither `apply-iam.sh` nor `cdk bootstrap` must be re-run. The T007 boundary change (`Admin*Auth*`) still has to be applied once with `apply-iam.sh` before the 001 dev deploy if it has not been already.
