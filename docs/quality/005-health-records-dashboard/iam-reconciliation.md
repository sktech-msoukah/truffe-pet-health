# IAM reconciliation after synth: 005-health-records-dashboard (T027)

Date: 2026-12-25 · Requirement: NFR-013 (also NFR-009, NFR-014, R-1, R-9, A11) · Executor: aws-iam-security-engineer · Input: T025 (infra), T007 (iam-precheck.md)

**Verdict: NO CHANGE.** No IAM JSON file changes. The synthesized `api-records` role carries the env boundary, and all its statements sit inside the boundary. The CFN execution policies (parts 1 to 4), the GitHub deploy policies and the maintainer policies already cover every 005 resource. **The owner does not need to re-run `iam/apply-iam.sh` before the 005 dev deploy**, and no re-bootstrap is needed. Boundary headroom is unchanged: **60** characters (dev) and **95** (prod).

Only `iam/README.md` changed: the size-table date note and the changelog row.

## Method

1. Synth. **Dev**: a fresh `cdk synth -c env=dev --quiet -o <scratch>/out-dev` from the current tree (2026-12-25 17:28, exit 0), written outside the shared `infra/cdk.out`. **Prod**: two fresh `-c env=prod -c allowNoDomain=true` runs were stopped by their time bounds (280 s, then 540 s, `Subprocess exited with error 143` while bundling about 28 functions on this machine). No process was left running. Instead I used the prod templates in `infra/cdk.out` (2026-12-25 17:11, they already contain the T025 `api-records` grant with GSI1). After normalising `prod` to `dev`, their IAM content (every role and statement) is **identical** to the fresh dev synth, except for the known dev-only roles (AV self-test, the two S3 auto-delete providers). So the prod IAM matches the current source.
2. Dumped every `AWS::IAM::Role` (boundary, managed policies, name, trust) and every `AWS::IAM::Policy` statement (sorted actions, resources with the stack outputs normalised), then diffed them against the 004 baseline synth from 2026-12-24.
3. Inspected the `api-records` bundle (`index.mjs` + source map) for the indexes queried, the AWS SDK clients imported, the SSM parameter names and the DynamoDB commands.
4. Matched each statement against the env boundary, CFN parts 1 to 4 and the maintainer policies. Checked the DynamoDB action names against the Service Authorization Reference (local copy of `dynamodb.json`).
5. Ran the local validation on all 19 files: JSON parses, `"Version": "2012-10-17"`, unique Sids, no Allow of `"Action": "*"`, and rendered size (account `123456789012`, fallback zone id).

## Synthesized IAM delta (dev and prod)

Diff against the 004 baseline: the only additions are the `api-records` role and its default policy. Every other role and statement is identical. That includes `api-reminders`, which only gains the `GET /v1/dashboard` route, and `notification-sweep`, which now runs the dose chain. Dev has 33 roles (32 + 1) and prod has 30 (29 + 1). **Every role carries its env boundary**. Nowhere in the synth is there a `*` action, `dynamodb:Scan`, PartiQL or `dynamodb:TransactWriteItems`.

| Item | Synthesized value | Boundary statement | Result |
|---|---|---|---|
| Role | `RecordsFunctionServiceRole` with a CDK-generated physical name `TruffePetHealth-<Env>-Api-RecordsFunctionServiceRole...` (T025 passes no `roleName`; the T025 report's "named role" is inaccurate, and both prefixes are covered anyway). Trust: `lambda.amazonaws.com` | `PermissionsBoundary` = `truffe-pet-health-<env>-app-permissions-boundary` | in |
| Managed policy | `service-role/AWSLambdaBasicExecutionRole` | `Logs` (log group `/aws/lambda/truffe-pet-health-<env>-api-records`) | in |
| DynamoDB | `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `Query`, `ConditionCheckItem` on the main table ARN plus literal `/index/GSI1`, `/index/LSI1`, `/index/LSI2` | `DdbItems`: `dynamodb:*Item` matches `BatchGetItem`, `BatchWriteItem`, `ConditionCheckItem`, `DeleteItem`, `GetItem`, `PutItem` and `UpdateItem` (all 7 `*Item` actions in the SAR). `dynamodb:Query` is explicit. `table/truffe-pet-health-<env>-*` matches the `/index/*` ARNs | in |
| SSM | `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/api/cursor-hmac-key` and `.../api/email-hmac-key` | `SsmConfig` + `KmsViaService` (ssm, aws/ssm key of the SecureStrings) | in |
| X-Ray | `xray:PutTraceSegments`, `xray:PutTelemetryRecords` on `*` | `NoResourceLevel` (`xray:PutT*`) | in |
| Audit table | none (`AUDIT_TABLE_NAME` is not in the function env) | n/a | in |

`TransactWriteItems` is not an IAM action. The SAR lists none, and the transact items are authorised per item as `Put`/`Update`/`Delete`/`ConditionCheckItem`, all of which are granted. `BatchWriteItem` (the reused 004 `deleteSeries` loop) and `BatchGetItem` are covered by `dynamodb:*Item`, as the T025 hand-off asked.

### Grant against the code paths (bundle check)

- The bundled modules outside `records/` are `pets/common`, `platform/*` (ddb, ownership, cursor, secrets, rate-limit-deps, middleware), `reminders/{occurrences,doses,series,view}` and `notifications/materialise`. The bundle does not contain `notifications/sender`, SES, S3, EventBridge, Step Functions or SQS code.
- Indexes queried in the bundle: `GSI1` (`reminders/series.ts` `ownerPetIds`, `records/health-status.ts`; 2 call sites after tree shaking), `LSI1` (`reminders/doses.ts`), `LSI2` (2: `records/repository.ts`, `records/health-status.ts`), and the timeline plan index (`LSI1` or `LSI2` only). This set matches the grant exactly: GSI1 is present as R-1, R-9 and A11 required, and no GSI2 is needed.
- External SDK imports: `client-dynamodb`, `lib-dynamodb`, `util-dynamodb`, `client-ssm` (the two HMAC keys), and `client-cognito-identity-provider`. The Cognito client is pulled in by `platform/middleware/staff-guard.ts` through `middleware/index.ts`, and it runs only when `withPlatform` gets the `staff` option. The records handler does not set that option, and `USER_POOL_ID` is not in the function env, so no Cognito call is reachable. Same pattern as the other API functions. No grant is needed.
- Commands: `BatchGetCommand`, `BatchWriteCommand` and `TransactWriteCommand` are present. No `ScanCommand` and no `ExecuteStatementCommand`.

## CFN execution policies (parts 1 to 4)

Resource-type delta in the dev synth against the 004 baseline: `AWS::Lambda::Function` +1, `AWS::Lambda::Permission` +11, `AWS::ApiGatewayV2::Route` +11, `AWS::ApiGatewayV2::Integration` +1, `AWS::Logs::LogGroup` +1, `AWS::IAM::Role` +1, `AWS::IAM::Policy` +1. No new resource type and no new alarm. The observability change only alters the dashboard body.

| Resource | Part and statement | Result |
|---|---|---|
| `truffe-pet-health-<env>-api-records` function and its 11 `apigateway.amazonaws.com` permissions | part 1 `LambdaEnvFunctions` | covered |
| Log group `/aws/lambda/truffe-pet-health-<env>-api-records` (30 days), dashboard `truffe-pet-health-<env>-platform` body | part 2 `LogGroupsOfEnv`, dashboards of the env | covered |
| 11 routes + 1 integration on the env-tagged HTTP API | part 3 `HttpApiManageEnvApi` | covered |
| Role `TruffePetHealth-<Env>-Api-RecordsFunctionServiceRole...` + default policy + `AWSLambdaBasicExecutionRole` | part 4 `CreateEnvRolesOnlyWithEnvBoundary` (`role/TruffePetHealth-<Env>-*`, boundary condition), `AttachOnlyLambdaBasicExecution`, `ManageEnvRolesLifecycle`, `PassEnvRolesToAppServices` (lambda) | covered |
| `Fn::GetStackOutput` references to the Data stack table ARN (already used by the 004 roles) | part 4 `ResolveEnvStackOutputs` | covered |

No part 5. Part 3 prod still has 272 characters left and is untouched.

## GitHub deploy policies and maintainers

- **Deploy policies**: no change. This diff touches no workflow. The 005 smoke calls are unauthenticated HTTPS and need no IAM.
- **Read-only**: `function:truffe-pet-health-*`, `/aws/lambda/truffe-pet-health-*` and `table/truffe-pet-health-dev-main*` (which includes `index/LSI2`) match the new resources.
- **Operator**: no new operational action. Records have no queue, schedule or state machine, and the dose chain runs in the sweep, which `InvokeMaintenanceFunctions` and `PauseResumeNotificationSweep` already cover.
- **Admin**: project prefix and tag scoping already match.

## Validation

- Local checks: all 19 files pass (JSON, Version, unique Sids, no Allow `*`).
- Rendered sizes, re-measured on 2026-12-25, are all unchanged and equal to the iam/README.md table: boundary dev 6,084 / 6,144 (**60 left**), boundary prod 6,049 / 6,144 (**95 left**), CFN part 3 dev 5,381 (763 left), CFN part 3 prod 5,872 (**272 left**), operator 5,775 (369 left), read-only 4,237 (1,907 left). Readonly + operator rendered separately add up to 10,012 characters, against the 10,240 Identity Center inline limit (unchanged by 005).
- Access Analyzer `validate-policy`: **skipped**. The SSO token of profile `AdministratorAccess-704031302855` has expired (`Token has expired and refresh failed`). No JSON file changed since the 005 T007 run (same day), which gave 0 findings beyond the accepted ones (`apigateway:TagResource` INVALID_ACTION on part 3 and the tag-condition suggestion). Re-run it after `aws sso login --profile AdministratorAccess-704031302855` if the owner wants a fresh confirmation. Nothing depends on it.

## For the owner

- Nothing to apply for 005: no `apply-iam.sh` run, no re-bootstrap.
- Unrelated to 005: the 004 security-review row (S-3, operator DLQ redrive narrowed) asks for `apply-iam.sh --with-maintainer-roles`. If that has not been applied yet, it is still pending, but it does not block the 005 deploy (the deploy uses the CFN execution role and the GitHub deploy role).

## For T035 (security review)

- Least privilege of `api-records`: the item actions are the full 004 reminders set. `ConditionCheckItem` and `BatchWriteItem` are justified by the transact writes and the reused `deleteSeries` loop. The grant is table + 3 literal indexes (no `index/*`, no GSI2). No audit, S3, SES or Cognito.

## Correction (2026-12-26, security review S-1)

The statement above that `notification-sweep` IAM was identical to 004 was wrong for the new dose-chain path. 004 needed no `dynamodb:ConditionCheckItem` in the sweep, but 005 added `advanceDoseChain` -> `moveChain` -> `checkPendingOcc` (`services/api/src/reminders/doses.ts`), a `TransactWriteItems` `ConditionCheck` run by the sweep's sender. The sweep role now has `dynamodb:ConditionCheckItem` on the main table and its indexes (`infra/lib/constructs/reminders.ts`). CDK grant only: it is inside the boundary `DdbItems` (`dynamodb:*Item`), so there is no JSON change and no `apply-iam.sh` run.
