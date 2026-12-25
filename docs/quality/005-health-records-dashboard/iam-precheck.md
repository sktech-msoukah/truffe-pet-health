# IAM pre-check: 005-health-records-dashboard (T007)

Date: 2026-12-25 · Requirements: NFR-013 (also NFR-009, NFR-014, D1, D11, D15) · Executor: aws-iam-security-engineer

**Verdict: NO CHANGE.** No IAM JSON file changes. The env permissions boundaries, the 4 CFN execution policy parts, the GitHub deploy policies and the maintainer policies already cover the new `api-records` function, its routes and integrations, the dose chain in `notification-sweep` and the dashboard route in `api-reminders`. Boundary headroom is unchanged: **60** (dev) / **95** (prod) characters. The owner has nothing to apply before the 005 dev deploy, and no re-bootstrap is needed.

One note for T025 (an infra identity grant, not an IAM JSON change): see "Finding for T025" below.

## Method

1. Read tasks.md (Global rules, T007), plan.md (AWS Architecture Impact, Lambda table, IAM impact, D1, D5, D8, D11, D15), data-model.md (005-A to 005-N, 005-J dose chain step, AP-18 dashboard) and iam/README.md (size table, changelog up to 004 T032).
2. Read the current infra: `infra/lib/constructs/reminders.ts` (sweep grant), `infra/lib/constructs/tables.ts` (main table indexes LSI1, LSI2, GSI1, GSI2), `infra/lib/naming.ts` (`ssmPath` = `/truffe-pet-health/<env>/...`, functions `truffe-pet-health-<env>-<name>`), and `services/api/src/reminders/series.ts` (index use of the 004 internal API that `records/linked-series.ts` will call).
3. Compared each planned statement with the boundary, statement by statement. Dev and prod are identical once `dev`/`prod` is normalised.
4. Validated all files as they stand: JSON parse, `"Version": "2012-10-17"`, unique Sids, rendered size (12-digit account, fallback zone id), and Access Analyzer `validate-policy` (profile `AdministratorAccess-704031302855`, eu-west-1) on both boundaries, CFN parts 1 and 3 (dev, prod), and the read-only and operator policies.

## Runtime statements against the boundary

Table ARNs: `table/truffe-pet-health-<env>-main` and `table/truffe-pet-health-<env>-main/index/{LSI1,LSI2,GSI1}`. In IAM ARN matching, `*` also matches `/`, so `DdbItems` (`table/truffe-pet-health-<env>-*`) covers `index/LSI2`, as it already covers `index/LSI1`, `GSI1` and `GSI2` (003 T006, 004 T007). `TransactWriteItems` is not an IAM action. It is authorised per item as `PutItem`, `UpdateItem`, `DeleteItem` or `ConditionCheckItem`, so T025 must not emit `dynamodb:TransactWriteItems`.

| Role | Statement (planned) | Boundary statement | Result |
|---|---|---|---|
| api-records (new) | main + `index/LSI1` + `index/LSI2`: `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` | `DdbItems` (`dynamodb:*Item`, `dynamodb:Query`) | in |
| api-records | no `Scan`, no PartiQL | `DenyScan` would deny it anyway | in |
| api-records | `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/api/cursor-hmac-key` and `.../api/email-hmac-key` (SecureStrings, aws/ssm key) | `SsmConfig` (`ssm:GetParameter*` on `parameter/truffe-pet-health/<env>*`) + `KmsViaService` (ssm) | in |
| api-records | log group `/aws/lambda/truffe-pet-health-<env>-api-records` (`AWSLambdaBasicExecutionRole`) | `Logs` | in |
| api-records | active tracing: `xray:PutTraceSegments`, `xray:PutTelemetryRecords` on `*` | `NoResourceLevel` (`xray:PutT*`) | in |
| api-records | no audit write planned. If one is added later, `PutItem` on `-audit` stays allowed, `AuditAppendOnly` denies only Update/Delete/BatchWrite | `DdbItems` | in |
| notification-sweep (dose chain, 005-J) | `TransactWriteItems` [Update `RSER`, Delete `OCC k`, Put `OCC next`] then `PutItem` of the next entry, all on the base table. No `ConditionCheck` in 005-J or 005-L | 004 grant: `Get/BatchGet/Put/Update/Delete/BatchWriteItem` + `Query` on main + GSI1/GSI2. `DeleteItem` is present (confirmed in `reminders.ts`) | in, **no new action** |
| api-reminders (dashboard, AP-18) | 4 `Query` on `index/GSI1` (`PET#active#`, `AGD#P#`, `AGD#H#<today>`, `RSER#`), base-table reads | 004 grant (main + GSI1 + LSI1, item actions incl. `ConditionCheckItem`) | in, **no new action** |
| api-reminders (dose marks 005-H/I, re-seed 005-L, appointments 005-E/F/G) | `ConditionCheck META` + `Put`/`Update`/`Delete` on the base table | 004 grant | in, **no new action** |

No S3, KMS (besides aws/ssm via SSM), SES, Cognito, SQS, Step Functions or EventBridge action is planned for `api-records`. SES stays disabled (OQ-1).

## Finding for T025 (infra identity grant, not an IAM JSON change)

The plan's grant for `api-records` lists the table, `index/LSI1` and `index/LSI2` only. `records/linked-series.ts` reuses the 004 internal API in `services/api/src/reminders/series.ts`. There, `findOwnedSeries` (called by `cancelSeries` and `deleteSeries`) runs `ownerPetIds`, which is a `Query` on **`index/GSI1`** (`USER#<sub>`, `PET#`). `queryActiveSeriesOfUser` (`RSER#`) is also on GSI1. `createSeries` itself does not query an index.

If record delete (`reminders=cancel`), stop, complete, cancel or the course edits call `cancelSeries`, `deleteSeries` or `findOwnedSeries`, then **T025 must add `dynamodb:Query` on `index/GSI1`** to the `api-records` grant. Otherwise the call fails at runtime with `AccessDenied`, and the unit tests (mocked client) will not catch it. `cancelSeriesForPet` and `listOccurrenceItems` use only the base table. The boundary covers GSI1 either way, so no boundary change. T027 will check the synthesized grant against the code paths.

## CFN execution policies

| New resource (CloudFormation type) | Part and statement | Result |
|---|---|---|
| `AWS::Lambda::Function` `truffe-pet-health-<env>-api-records` (arm64, tracing, env vars) | part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*`) | covered |
| `AWS::Lambda::Permission` per route, principal `apigateway.amazonaws.com` | part 1 `LambdaEnvFunctions` | covered |
| `AWS::IAM::Role` + `AWS::IAM::Policy` of the function (CFN-generated name `TruffePetHealth-<Env>-Api-...`), env boundary, `AWSLambdaBasicExecutionRole` | part 4 `CreateEnvRolesOnlyWithEnvBoundary`, `AttachOnlyLambdaBasicExecution`, `ManageEnvRolesLifecycle`, `PassEnvRolesToAppServices` (lambda) | covered |
| `AWS::Logs::LogGroup` `/aws/lambda/truffe-pet-health-<env>-api-records` (30 d) | part 2 `LogGroupsOfEnv` | covered |
| 11 `AWS::ApiGatewayV2::Route` + `AWS::ApiGatewayV2::Integration` on the existing env-tagged HTTP API | part 3 `HttpApiManageEnvApi` (`apigateway:GET/POST/PUT/PATCH/DELETE` on `/apis/*`, `aws:ResourceTag/Environment = <env>`). The same statement deployed the 003 and 004 routes on dev | covered |
| Dashboard widgets on the existing `truffe-pet-health-<env>-platform` dashboard (no new alarm) | part 2 (dashboards of env) | covered |

No new resource type and no part 5. Part 3 prod (272 characters left) is untouched.

## GitHub deploy policies

No change. The new smoke calls (`GET /v1/dashboard` and `GET /v1/pets/<any>/records` without a token, expecting 401) are plain HTTPS and need no IAM. `check-bundles` (T026) works on the local `cdk.out`. Prod is unchanged.

## Maintainer policies

| Policy | Coverage of the 005 resources | Result |
|---|---|---|
| read-only | `ProjectLambdaDetails` (`function:truffe-pet-health-*`), `ProjectLogsBothEnvs` (`/aws/lambda/truffe-pet-health-*`), `DevMainTableItems` (`table/truffe-pet-health-dev-main*`, includes `index/LSI2` for record triage on dev) | no change |
| operator | No new operational action. Records have no queue, schedule or state machine. Dev data fixes go through `DevMainTableDataFixes`. The sweep (dose chain) is already in `InvokeMaintenanceFunctions` and `PauseResumeNotificationSweep` | no change |
| admin | Project-scoped by ARN prefix and tag. Nothing new | no change |

## Validation

- JSON parse, `"Version": "2012-10-17"`, unique Sids: all 19 files pass.
- Rendered sizes (account 704031302855, fallback zone id) match the iam/README.md table exactly (re-measured 2026-12-25, unchanged): boundary dev 6,084 / 6,144 (**60 left**), boundary prod 6,049 / 6,144 (**95 left**), CFN part 1 dev 3,027 (3,117 left), part 3 dev 5,381 (763 left), part 3 prod 5,872 (272 left), operator 5,775 (369 left), read-only 4,237 (1,907 left).
- Access Analyzer `validate-policy` (IDENTITY_POLICY): both boundaries, CFN part 1 (dev, prod), read-only and operator have **0 findings**. CFN part 3 (dev, prod) shows only the accepted findings from iam/README.md: `ERROR INVALID_ACTION` (`apigateway:TagResource`, `ApiTagOnCreate`) and `SUGGESTION ALLOW_WITH_UNSUPPORTED_TAG_CONDITION_KEY_FOR_SERVICE`.

## For T027 (after synth)

- Check that the synthesized `api-records` role carries the env boundary and that its grant matches the code paths, including GSI1 if the finding above applies. Check also that no `dynamodb:TransactWriteItems`, `Scan` or `*` action is emitted.
- Re-measure the size table and add the changelog row to iam/README.md ("re-measured, unchanged" if nothing moves).
