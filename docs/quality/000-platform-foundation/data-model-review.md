# Data model review: tables construct (T027)

> Feature: 000-platform-foundation · Task: T027 [PLT-06] [PFR-006] · Reviewer: dynamodb-data-modeler · Iteration 1 · 2026-11-29
> Reviewed: `infra/lib/constructs/tables.ts`, `infra/lib/stacks/data-stack.ts`, `infra/config/{dev,prod,schema}.ts`, `infra/test/stacks/data-stack.test.ts`, `infra/test/tables.test.ts`
> Against: `docs/architecture/data-model.md` v1.1 §2, §3, §13, §15 · `specs/000-platform-foundation/data-model.md` §1 · `packages/shared/src/model/keys.ts`
> Synth evidence: `CDK_DOCKER=false npm run synth -w infra` and `npm run synth:prod -w infra` (both succeed), templates `infra/cdk.out/TruffePetHealth-Dev-Data.template.json` and `infra/cdk.out/TruffePetHealth-Prod-Data.template.json` (logical ids `TablesMainBB1D2EBD`, `TablesAuditCEFF9E0F`)
> Tests: `vitest run test/tables.test.ts test/stacks/data-stack.test.ts`: 2 files, 19 tests passed

## Verdict: APPROVED

The construct, the stack wiring and both synthesised templates match the data model exactly (keys, attribute types, 2 LSIs, 4 GSIs, projections, TTL, stream, per-env capacity, PITR, deletion protection, removal policy, names, outputs and SSM parameters). There is no Application Auto Scaling resource in any template. The findings below are documentation-only and non-blocking. None of them needs an infra change.

## Checklist

Legend: OK = code, template and spec agree.

### Construct choice and names

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 1 | Classic `aws-dynamodb.Table` in both envs, no `TableV2` | global §15 (l.729), feature §1 (l.7) | `tables.ts:13`, `tables.ts:101`, `tables.ts:131` | OK |
| 2 | Attribute and index names come from `keys.ts` (no duplicated strings) | feature §1 | `tables.ts:7` imports `ATTR`, `MAIN_INDEX`, `AUDIT_INDEX`; `keys.ts:16-50` | OK |
| 3 | Table names `truffe-pet-health-<env>-main` / `-audit` via the naming helper | global §2.1/§2.2, standards §3 | `tables.ts:23`, `tables.ts:73`, `naming.ts:50-53`; template `TableName` = `truffe-pet-health-dev-main`, `-dev-audit`, `-prod-main`, `-prod-audit`; test `data-stack.test.ts:66-73` | OK |
| 4 | Exactly 2 tables | global §1.1 | `data-stack.test.ts:67-68`; both templates hold 2 `AWS::DynamoDB::Table` | OK |
| 5 | Mandatory tags | standards §3 | templates: `Project`, `Environment`, `ManagedBy=cdk`, `Repository` on both tables | OK |

### Main table `truffe-pet-health-<env>-main`

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 6 | `PK` (S) HASH / `SK` (S) RANGE | global §2.1, §15 l.732; feature §1.1 l.13 | `tables.ts:74-75`; template `KeySchema`; test `data-stack.test.ts:77`, `tables.test.ts:61` | OK |
| 7 | Attribute types: all key attributes `S` (8 definitions: PK, SK, LSI1SK, LSI2SK, GSI1PK, GSI1SK, GSI2PK, GSI2SK) | global §2.1 | `tables.ts:74-75,107,112,117-118,124-125`; template `AttributeDefinitions` (8, all `S`); tests `data-stack.test.ts:114-128`, `tables.test.ts:95-106` | OK |
| 8 | Non-key attributes (`entityType`, `version`) not declared | global §2.1 | template has no definition for them | OK |
| 9 | LSI1: `PK` + `LSI1SK`, projection ALL | global §3, §15 l.733; feature l.14 | `tables.ts:105-109`; template `LocalSecondaryIndexes[0]`; tests `data-stack.test.ts:78-89`, `tables.test.ts:62-73` | OK |
| 10 | LSI2: `PK` + `LSI2SK`, projection ALL | global §3, §15 l.733; feature l.15 | `tables.ts:110-114`; template `LocalSecondaryIndexes[1]` | OK |
| 11 | LSIs present at creation, in both envs (cannot be added later) | global §3, §16 | `tables.ts:99-114` (same construct for both envs); prod template has both LSIs; tests `data-stack.test.ts:151-157`, `tables.test.ts:89-93` (dev/prod index parity) | OK |
| 12 | GSI1: `GSI1PK`/`GSI1SK`, projection ALL | global §3, §15 l.735; feature l.16 | `tables.ts:115-121`; template `GlobalSecondaryIndexes[0]`; test `data-stack.test.ts:95-106` | OK |
| 13 | GSI2: `GSI2PK`/`GSI2SK`, projection KEYS_ONLY | global §3, §15 l.736; feature l.17 | `tables.ts:122-128`; template `GlobalSecondaryIndexes[1]` `KEYS_ONLY` | OK |
| 14 | TTL `expiresAt` (epoch seconds) enabled | global §2.1, §15 l.737; feature l.18 | `tables.ts:76` (`ATTR.TTL` = `keys.ts:25`); template `TimeToLiveSpecification {AttributeName: expiresAt, Enabled: true}`; tests `data-stack.test.ts:107-110`, `tables.test.ts:83-86` | OK |
| 15 | Stream `NEW_AND_OLD_IMAGES`, no consumer in 000 | global §2.1, §14, §15 l.738; feature l.19 | `tables.ts:103`; template `StreamSpecification`; test `data-stack.test.ts:111-113`; no event source mapping in the Data template | OK |
| 16 | Encryption: AWS owned key (no `SSESpecification`) | global §2.1; feature l.20 | `tables.ts:70-82` (no `encryption` prop); template has no `SSESpecification`; test `data-stack.test.ts:159-163` | OK |

### Audit table `truffe-pet-health-<env>-audit`

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 17 | `PK` (S) / `SK` (S) | global §2.2, §15 l.746; feature l.26 | `tables.ts:131` via `commonProps` `tables.ts:74-75`; template `KeySchema` | OK |
| 18 | Attribute types: 6 definitions, all `S` | global §2.2 | template `AttributeDefinitions` (PK, SK, GSI1PK, GSI1SK, GSI2PK, GSI2SK); test `tables.test.ts:95-106` | OK |
| 19 | GSI1 by actor (`GSI1PK`/`GSI1SK`, ALL), index name from `AUDIT_INDEX.BY_ACTOR` | global §3, §15 l.747; feature l.27 | `tables.ts:132-138`; `keys.ts:47`; template; test `data-stack.test.ts:144-147` | OK |
| 20 | GSI2 by target (`GSI2PK`/`GSI2SK`, ALL), `AUDIT_INDEX.BY_TARGET` | global §3, §15 l.747; feature l.28 | `tables.ts:139-145`; `keys.ts:49`; template | OK |
| 21 | No LSI | global §3 | `tables.ts:131-145`; test `data-stack.test.ts:138` | OK |
| 22 | TTL `expiresAt`, no stream | global §2.2, §15 l.748; feature l.29-30 | `tables.ts:76`, no `stream` prop on `tables.ts:131`; template has no `StreamSpecification`; test `data-stack.test.ts:139-143` | OK |

### Capacity per env

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 23 | dev: PROVISIONED, fixed capacity | global §13 l.684-696, §15 l.740; feature l.38 | `tables.ts:40-50`; `dev.ts:19-32`; template `ProvisionedThroughput`, no `BillingMode` (CFN default PROVISIONED) | OK |
| 24 | dev main base R 11 / W 8 (shared by LSIs) | global §13 l.688; feature l.39 | `dev.ts:23`; template main `ProvisionedThroughput {11, 8}`; LSIs carry no throughput; test `data-stack.test.ts:174-177` | OK |
| 25 | dev main GSI1 R 6 / W 5, GSI2 R 3 / W 3 | global §13; feature l.40-41 | `dev.ts:24-25`; template GSI `{6,5}`, `{3,3}`; test `data-stack.test.ts:178-181` | OK |
| 26 | dev audit base R 2 / W 3, GSI1 R 1 / W 3, GSI2 R 2 / W 3 | global §13, §15 l.749; feature l.42-44 | `dev.ts:28-30`; template `{2,3}`, `{1,3}`, `{2,3}`; test `data-stack.test.ts:182-189` | OK |
| 27 | dev total exactly 25 RCU / 25 WCU (free tier, shared account) | global §13 l.694; feature l.45; NFR-031 | summed from the dev template = 25 / 25; guard `schema.ts:67-90` (rejects > 25); tests `data-stack.test.ts:196-211`, `tables.test.ts:108-130` | OK |
| 28 | dev: no auto scaling (0 scalable targets, 0 alarms) | global §13 decision, §15 l.740 | `tables.ts:88` (no `autoScale*` call); no `AWS::ApplicationAutoScaling::*` in any `cdk.out/*.template.json`; no `AWS::CloudWatch::Alarm` in the Data templates; test `data-stack.test.ts:213-221` | OK |
| 29 | prod: PAY_PER_REQUEST, main max R 2000 / W 1000 on the table and each GSI | global §13 l.703, §15 l.742; feature l.39-41 | `tables.ts:52-61`; `prod.ts:50,71`; template `BillingMode: PAY_PER_REQUEST`, `OnDemandThroughput {2000,1000}` on the table and both GSIs; test `data-stack.test.ts:236-252` | OK |
| 30 | prod: audit max R 500 / W 500 on the table and each GSI | global §15 l.750; feature l.42-44 | `prod.ts:51,72`; template `OnDemandThroughput {500,500}` ×3 | OK (see F1 for the §13 wording) |
| 31 | prod: no provisioned throughput, no auto scaling | global §13 | template has no `ProvisionedThroughput`; test `tables.test.ts:132-147` | OK |
| 32 | Contributor Insights off by default | global §13 l.706 | no `ContributorInsightsSpecification` in either template | OK |

### Protection and removal

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 33 | dev: PITR off, deletion protection off, DESTROY | global §15 l.741; feature l.46-48 | `tables.ts:64-68,77-79`; `dev.ts:15-17`; template `PointInTimeRecoveryEnabled: false`, `DeletionProtectionEnabled: false`, `DeletionPolicy`/`UpdateReplacePolicy` `Delete`; test `data-stack.test.ts:223-232` | OK |
| 34 | dev PITR-off nag finding acknowledged, dev only | standards §5, plan D19 | `nag-suppressions.ts:143-154` (`AwsSolutions-DDB3`, `when: { envs: ['dev'] }`); comment `tables.ts:147` | OK |
| 35 | prod: PITR on, `recoveryPeriodInDays: 35`, both tables | global §13 l.704, §15 l.742/750; feature l.46 | `prod.ts:65`; `schema.ts:97-100` (1..35); template `{PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays: 35}` ×2; test `data-stack.test.ts:254-264` | OK |
| 36 | prod: deletion protection on, RETAIN, both tables | global §13 l.704; feature l.47-48; standards §5 | `prod.ts:64,66`; template `DeletionProtectionEnabled: true`, `DeletionPolicy`/`UpdateReplacePolicy` `Retain` ×2 | OK |

### Outputs and SSM parameters

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 37 | CfnOutputs `MainTableName`, `MainTableArn`, `MainTableStreamArn`, `AuditTableName` | feature §1.4 l.54-57; global §15 l.743 | `data-stack.ts:43-68,110-112`; both templates `Outputs` (Ref / GetAtt Arn / GetAtt StreamArn / Ref) | OK |
| 38 | SSM String parameters `/truffe-pet-health/<env>/data/{main-table-name, main-table-arn, main-table-stream-arn, audit-table-name}` | feature §1.4; global §15 l.743 | `data-stack.ts:113-117` via `ssmPath` (`naming.ts:80-88`); template `AWS::SSM::Parameter` ×4 for the tables, `Type: String`, values bound to the table logical ids; tests `data-stack.test.ts:267-310` | OK |
| 39 | Stream ARN always defined | feature §1.1 | `tables.ts:151-155` getter throws if absent; template output uses `Fn::GetAtt StreamArn` | OK |
| 40 | SecureStrings (`cursor-hmac-key`, `email-hmac-key`) not created by CloudFormation | global §15 "Other"; feature §1.4 l.59 | no SecureString in the Data template; test `data-stack.test.ts:305-310` | OK |

### Scope checks

| # | Item | Expected (spec) | Evidence | Result |
|---|---|---|---|---|
| 41 | No seed item written by 000 | global §15 "Seeds", plan D14 | no `Custom::*` / `AwsCustomResource` in the Data template; `tables.ts` writes nothing | OK |
| 42 | No new entity type, `DATA_REGISTRY` unchanged | feature §1.5 | `keys.ts` not modified by T021 | OK |

## Findings

No blocking finding. All four items are documentation fixes; the code is already right.

| ID | Severity | Finding | Evidence | Change required | Owner |
|---|---|---|---|---|---|
| F1 | Low (doc) | Global §13 (prod) says to set `maxReadRequestUnits = 2000` / `maxWriteRequestUnits = 1000` "on each table and each GSI", but §15 and the feature data model set 500 / 500 on the audit table. The code follows §15 (500 / 500), which is the intended value. | `docs/architecture/data-model.md:703` vs `:750`; `specs/000-platform-foundation/data-model.md:42-44`; `prod.ts:51` | Reword §13 l.703 to "2000 / 1000 on the main table and its GSIs, 500 / 500 on the audit table and its GSIs" | dynamodb-data-modeler |
| F2 | Info (doc) | Global §15 uses `dynamoStream: StreamViewType.NEW_AND_OLD_IMAGES`, which is the `TableV2` prop name. The classic `Table` uses `stream`, which the code does. | `docs/architecture/data-model.md:738`; `tables.ts:103` | Replace `dynamoStream` with `stream` in §15 | dynamodb-data-modeler |
| F3 | Info (doc) | Global §15 "Outputs / SSM" lists only the main-table parameters. The feature data model §1.4 (and the code) also export `AuditTableName` / `/data/audit-table-name` and `/data/main-table-arn`. | `docs/architecture/data-model.md:743`; `specs/000-platform-foundation/data-model.md:54-57`; `data-stack.ts:50-67` | Align §15 with feature §1.4 (4 outputs, 4 parameters) | dynamodb-data-modeler |
| F4 | Info (doc) | The feature data model header still says the global model is v1.0, but it is v1.1 since T017. | `specs/000-platform-foundation/data-model.md:3`; `docs/architecture/data-model.md:3` | Change "v1.0" to "v1.1" | se-architect (owner of the feature spec artifacts) |

Test coverage note (no change required): the two test files cover every checklist row, including dev/prod index parity, attribute types, the exact capacity sum and the absence of auto scaling in every stack. The dev billing mode check accepts `undefined` or `PROVISIONED` (`data-stack.test.ts:171-173`). This is correct, because CDK omits the default `BillingMode`, and the exact `ProvisionedThroughput` checks make it unambiguous.

## Infra changes needed

None.

## Resolution (orchestrator, 2026-11-29)

F1-F4 were fixed in the docs (docs/architecture/data-model.md §13/§15, specs/000-platform-foundation/data-model.md header). No code change was needed.
