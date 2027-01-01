# IAM pre-check: 010-travel-readiness (T006)

Date: 2026-12-31 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-014 (FR-164, FR-046, CD-1)

Inputs read: tasks.md (Global rules, T006, T030, T032), plan.md ("Lambda functions", CD-1 to CD-4, "Streams and async", "IAM impact"), data-model.md (§2.3, §3 transactions, §4 AP-33 to AP-35 and AP-73 to AP-88, §5, §7), `iam/cdk/*`, `iam/maintainers/*`, `iam/github-actions/*`, `iam/README.md`, `iam/apply-iam.sh`, `infra/lib/stacks/api-stack.ts` (api-reminders), `infra/lib/constructs/{reminders,pets,imports,tables,rules}.ts`, `services/api/src/reminders/series.ts` (`createSeries`, `cancelSeries`, `findOwnedSeries`, `ownerPetIds`), `services/api/src/notifications/{write,materialise}.ts`, `services/api/src/platform/{rate-limit-deps,app-config}.ts`.

**AWS CLI**: the SSO session of `AdministratorAccess-704031302855` is expired (`Token has expired and refresh failed`). Access Analyzer `validate-policy` and `iam simulate-custom-policy` were **skipped**. The simulation in section 6 is an **offline** evaluation of the repo JSON (dev boundary, dev CFN parts 1 to 4) and of the drafted role policies, with an evaluator that handles Allow/Deny, NotAction/NotResource, `StringLike`/`StringEquals`/`StringNotEquals`/`ArnLike`/`Null`/`ForAllValues:*`. T032 re-runs `simulate-custom-policy` on the synthesised roles when a session is available.

## Verdict

| Item | Result |
|---|---|
| Permissions boundary (dev, prod) | **Unchanged.** Every action of the two new roles is already inside `DdbItems` (table ARN prefix `table/truffe-pet-health-<env>-*` covers `/index/*` and `/stream/*`), `NoResourceLevel` (`dynamodb:ListStreams`), `SfnLambda` (`lambda:InvokeFunction` on `function:truffe-pet-health-<env>-*`), `SqsSns` (`sqs:SendMessage`, `GetQueue*`), `SsmConfig`. The main table uses AWS-owned encryption and the failure queue SSE-SQS: no KMS. Headroom is **2** characters dev (6,142 / 6,144) and **37** prod (6,107): any future boundary addition needs a compaction first |
| CFN execution policies (4 parts × 2 envs) | **Unchanged** (section 4). Dev and prod parts 1 and 2 are identical after env normalisation |
| GitHub deploy and trust policies | **Unchanged** (no new stack, bucket, distribution or smoke invoke; the travel smoke is HTTP 401 only) |
| Maintainer policies | **Unchanged.** Optional operator `sqs:ReceiveMessage` on `*-dev-trip-reevaluation-failed` **not added** (section 5) |
| `api-reminders` | **CDK grant change needed (not a JSON change)**: no `index/LSI1` today (finding F-1) |
| `notification-sweep` | Covered (no change) |
| `pet-purge-worker` | Covered **if** the `trips` unit uses only base-table `Query`/`GetItem`/`UpdateItem`/`DeleteItem`/`BatchWriteItem` (and no `ConditionCheck`). The public 004 `cancelSeries` would need `BatchGetItem` and GSI1 (finding F-3) |
| `api-travel` design vs plan | Plan list misses `dynamodb:BatchWriteItem` (finding F-2) |
| `apply-iam.sh` | **Not needed for 010** (no JSON changed). T032 confirms after synth |
| Size check | All 19 files parse, `Version` 2012-10-17, sizes unchanged and under limits (largest: dev boundary 6,142; operator 5,970) |
| Access Analyzer | **Skipped** (SSO expired). No JSON changed, so the last recorded result (009 T008, 0 new findings) still applies to the files; the drafted role policies are validated by T032 |
| Simulation | **38 / 38** as expected (offline, section 6) |

## 1. `api-travel` role (new): design for T030

Role statements on exact ARNs with `addToRolePolicy`; env boundary (AppFunction default). Do **not** use `table.grantReadWriteData` (adds `index/*`, no LeadingKeys).

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| `TravelItems` | `dynamodb:GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, **`BatchWriteItem`**, `ConditionCheckItem` | `table/<env>-main`, `table/<env>-main/index/LSI1`, `.../index/LSI2` (literal ARNs, never `index/*`) | `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*, PET#*, RULES#*, RATE#*]` + `Null dynamodb:LeadingKeys = false` |
| `HmacKeys` | `ssm:GetParameter` | `parameter/truffe-pet-health/<env>/api/cursor-hmac-key`, `.../api/email-hmac-key` | none |

- `TransactWriteItems` has no IAM action: it is authorised through the per-item actions; the 004 `createSeries` transaction has a `ConditionCheck` on `PET#<id>` (hence `ConditionCheckItem`).
- `RULES#*` is needed for the 009 catalogue reads; the code only reads it (IAM cannot split read and write per prefix without a second statement; accepted as in 009 `api-rules`). Optional tightening for T030: a separate read-only statement for `RULES#*` (`GetItem`, `BatchGetItem`, `Query`) and remove `RULES#*` from `TravelItems`.
- `RATE#*`: the rate limiter is `UpdateItem RATE#<scope>#<hash>`; its subject hash uses the `email-hmac-key` root.
- No `GSI1`, `GSI2`, `Scan`, audit table, S3, KMS, Cognito, Bedrock, SES, `lambda:InvokeFunction` (the stream does the re-evaluation; `api-travel` never invokes `trip-reevaluator`).
- 010 reads no `CONFIG#app` item (no `CONFIG#*` LeadingKey).

## 2. `trip-reevaluator` role (new): design for T030

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| (CDK `DynamoEventSource` grant) | `dynamodb:DescribeStream`, `GetRecords`, `GetShardIterator`; `dynamodb:ListStreams` | main table stream ARN; `*` for `ListStreams` | none |
| `TripItems` | `dynamodb:GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem` | `table/<env>-main`, `.../index/LSI2` | `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*, PET#*, RULES#*]` + `Null = false` |
| `TripMonthIndex` | `dynamodb:Query` only | `table/<env>-main/index/GSI2` (KEYS_ONLY) | none (same pattern as `notification-sweep` and `ses-events`; the `TRIPMONTH#` restriction is a code invariant, not an IAM condition: `dynamodb:LeadingKeys` semantics on a GSI query are not relied on) |
| `SelfInvoke` | `lambda:InvokeFunction` | literal `arn:aws:lambda:<region>:<account>:function:truffe-pet-health-<env>-trip-reevaluator` (formatArn from the name, no token, the 007 `import-worker` pattern) | none |
| (CDK destination grants) | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` | `truffe-pet-health-<env>-trip-reevaluation-failed` only | none |

- Not needed: `ConditionCheckItem` (data-model §3 "Store evaluation" is Update/Put/Delete with conditions), `BatchWriteItem` (the oldest `RES#` is deleted inside the transaction), `RATE#*`, SSM (no cursor HMAC: the fan-out cursor is an internal event payload). If the implementation uses `writeEntries` for `NE#TRIPCHG#` instead of a transaction `Put`, add `BatchWriteItem` (same LeadingKeys statement).
- Both on-failure paths (stream mapping `SqsOnFailureDestination` and `configureAsyncInvoke` `SqsDestination`) use the **function role**, so `sqs:SendMessage` must be on the reevaluator role (CDK does it). Stream on-failure messages carry batch metadata only (shard, sequence range), the async ones the fan-out event (`versionId`, cursor): no health data.
- T030 synth assertion: the `AWS::Lambda::EventSourceMapping` must `DependsOn` the role's default policy (otherwise the first create can fail the role check with `InvalidParameterValueException`). CDK normally adds it; assert it.
- No Cognito, S3, KMS, Bedrock, SES, audit, reserved concurrency.

## 3. Changed roles (current statements in the code)

| Role | Needed by 010 | Current statement | Result |
|---|---|---|---|
| `api-reminders` (`infra/lib/stacks/api-stack.ts`, `REMINDERS_TABLE_ACTIONS`) | AP-84 dashboard and AP-85 calendar: `Query LSI1 PK=USER#<sub>, LSI1SK BETWEEN TRIP#…` | table, `index/GSI1`, `index/LSI2`; the comment says "No GSI2, no LSI1" | **F-1 (high, blocks FR-046 and the calendar layer): missing `index/LSI1`.** T030 adds `${tableArn}/index/${MAIN_INDEX.LSI1}` to the existing statement, updates the comment and the CDK test. Inside the boundary (`DdbItems`) |
| `notification-sweep` (`constructs/reminders.ts`) | AP-86 `GetItem USER#<sub>/TRIP#<id>`; `trip_change` entries through the existing 004 sender | `GetItem` … `ConditionCheckItem` on table + GSI1 + GSI2, no LeadingKeys | **Covered** |
| `pet-purge-worker` (`constructs/pets.ts`) | AP-87: `Query PET#<id>` `TRIPREF#` (base), purge step `UpdateItem`/`DeleteItem` on `USER#…/TRIP#…` + `COUNTERS` (transaction, conditions only on the written items), `Query TRIP#<id>#RES#` + `BatchWriteItem`, 004 cancel | `Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` on the **table ARN only**, no LeadingKeys | **Covered for the purge unit itself** (no LeadingKeys on this role, so `USER#*` and `PET#*` both pass). **F-3** for the cancel step |

**F-2 (medium, `api-travel`)**: plan "Lambda functions" omits `dynamodb:BatchWriteItem`, but `api-travel` calls the 004 `createSeries` (its `writeEntries` → `batchWrite`) and the 004 cancel path (`cancelEntries` → `batchWrite`). Without it AP-81 and the trip delete fail with `AccessDeniedException`. Included in section 1.

**F-3 (medium, `api-travel` and `pet-purge-worker`)**: the public 004 `cancelSeries(sub, seriesId)` resolves the series through `findOwnedSeries` → `ownerPetIds` (`Query` **GSI1**) + `BatchGetItem`, then `loadOwnedPet` (fails once the pet `META` is purged). Neither role should get GSI1 (plan: `api-travel` "no GSI1/GSI2"; purge worker "no index is read"). Recommendation for T015/T019/T020 (code, not IAM): cancel trip series through an internal helper that takes the known `petId` + `seriesId` (from the trip's `petIds` and the series `sourceTripId`), i.e. `getSeriesItem` (`GetItem PET#<id>/RSER#<id>`) + the existing `runCancel` steps (`UpdateItem`, base `Query OCC#`, `cancelEntries` = base `Query NE#` + `BatchWriteItem`). With that helper, both roles stay as designed. If the public helper is kept instead, T030 must add `BatchGetItem` (table) and `Query` on `index/GSI1` to the affected role and T032 records it.

## 4. CFN execution policies (dev and prod)

| Action (task list) | Statement | Result |
|---|---|---|
| `lambda:CreateEventSourceMapping` | part 1 `LambdaEventSourceMappingCreate` (`Resource: *`, `ArnLike lambda:FunctionArn` = `function:truffe-pet-health-<env>-*` / `TruffePetHealth-<Env>-*`) | allowed (dev fn), denied for the other env's fn |
| `lambda:UpdateEventSourceMapping`, `DeleteEventSourceMapping`, `GetEventSourceMapping` (+ `TagResource`, `ListTags`) | part 1 `LambdaEventSourceMappingManage` (`event-source-mapping:*`) | allowed |
| `lambda:ListEventSourceMappings` | part 2 `AccountLevelReadsAndLogDelivery` | allowed |
| `lambda:PutFunctionEventInvokeConfig`, `UpdateFunctionEventInvokeConfig`, `DeleteFunctionEventInvokeConfig` | part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*`, which matches the `:$LATEST` qualifier) | allowed; prod fn from the dev role: explicitDeny (part 4 `DenyOtherEnvResources`). Already exercised by 004 `ses-events` and 007 `import-worker` |
| SQS `CreateQueue`, `DeleteQueue`, `Get/SetQueueAttributes` (SSE-SQS, retention, the `enforceSSL` queue policy), `GetQueueUrl`, `TagQueue`, `UntagQueue`, `ListQueueTags` | part 2 `QueuesTopicsStateMachines` (`sqs:…:truffe-pet-health-<env>-*`) | allowed for `truffe-pet-health-<env>-trip-reevaluation-failed` |
| Functions, log groups (30 days), routes, roles | part 1 `LambdaEnvFunctions`, part 2 `LogGroupsOfEnv`, part 3 API Gateway, part 4 roles `TruffePetHealth-<Env>-*` with the env boundary | allowed (same patterns as 007/009) |

Not verifiable offline (fails closed, never open): Lambda checks the **function role** (not the CFN role) for the stream and the destination at `CreateEventSourceMapping`; the CFN role needs no `dynamodb:*Stream*` action. If the first dev deploy fails here, the fix is the role/DependsOn order (section 2), not the CFN policy.

## 5. Deploy and maintainer policies; operator decision

- Deploy policies (dev, prod) and trust policies: unchanged.
- Read-only: already covers the new resources (`lambda:Get*`/`GetEventSourceMapping` on `function:truffe-pet-health-*` and `event-source-mapping:*`, `sqs:GetQueueAttributes`/`ListQueues`, `dynamodb:ListStreams`/`Describe*`): the failure queue depth is visible in the console.
- **Operator `sqs:ReceiveMessage` on `*-dev-trip-reevaluation-failed`: not added.** Reasons: (1) the existing `FailureQueueTriageBothEnvs` pattern `truffe-pet-health-*-*s-failed` does not match `trip-reevaluation-failed`, and widening it to `*-failed` would also match `export-failed`, which is excluded on purpose (007 T006); (2) an explicit ARN costs ≈ 75 characters of the 167-character Identity Center merged readonly + operator budget (009 T008) for no operational need: the messages hold only shard/sequence metadata or a fan-out cursor, and the depth is visible to read-only; (3) the maintainer policies are account-wide, so the change could not be applied "dev only". Re-evaluate with CD-3 (alarms) at go-live (011); the admin break-glass role already has `sqs:*` on project queues for a one-off inspection.

## 6. Simulation table (offline, dev; prod is identical after env normalisation)

Identity = drafted role policy (sections 1, 2) or the current statement copied from `infra/lib` (section 3); boundary = `iam/cdk/app-permissions-boundary-dev.json`; context `aws:RequestedRegion = eu-west-1`. CFN rows = the 4 dev CFN parts, no boundary.

| # | Principal | Action | Resource | Context | Expected | Result |
|---|---|---|---|---|---|---|
| 1 | trip-reevaluator | `dynamodb:Query` | `main/index/GSI2` | LeadingKeys `TRIPMONTH#2027-01` | allowed | allowed |
| 2 | api-travel | `dynamodb:Query` | `main/index/GSI2` | LeadingKeys `TRIPMONTH#2027-01` | denied | implicitDeny (identity) |
| 3 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-dev-api-travel` | - | denied | implicitDeny (identity) |
| 4 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-prod-trip-reevaluator` | - | denied | explicitDeny (boundary) |
| 5 | trip-reevaluator | `dynamodb:Scan` | `main` | - | denied | explicitDeny (boundary) |
| 6 | api-travel | `dynamodb:Scan` | `main` | - | denied | explicitDeny (boundary) |
| 7 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-dev-trip-reevaluator` (self) | - | allowed | allowed |
| 8 | trip-reevaluator | `dynamodb:GetRecords` | `main/stream/…` | - | allowed | allowed |
| 9 | trip-reevaluator | `dynamodb:ListStreams` | `*` | - | allowed | allowed |
| 10 | trip-reevaluator | `sqs:SendMessage` | `…-dev-trip-reevaluation-failed` | - | allowed | allowed |
| 11 | trip-reevaluator | `sqs:SendMessage` | `…-dev-notifications-failed` | - | denied | implicitDeny (identity) |
| 12 | trip-reevaluator | `dynamodb:UpdateItem` | `main` | LeadingKeys `USER#…` | allowed | allowed |
| 13 | trip-reevaluator | `dynamodb:PutItem` | `main` | LeadingKeys `RATE#…` | denied | implicitDeny (identity) |
| 14 | api-travel | `dynamodb:Query` | `main/index/LSI1` | LeadingKeys `USER#…` | allowed | allowed |
| 15 | api-travel | `dynamodb:BatchWriteItem` | `main` | LeadingKeys `PET#…`, `USER#…` | allowed | allowed |
| 16 | api-travel | `dynamodb:PutItem` | `main` | LeadingKeys `CONFIG#app` | denied | implicitDeny (identity) |
| 17 | api-travel | `dynamodb:Query` | `main/index/GSI1` | LeadingKeys `USER#…` | denied | implicitDeny (identity) |
| 18 | api-travel | `ssm:GetParameter` | `/truffe-pet-health/dev/api/cursor-hmac-key` | - | allowed | allowed |
| 19 | api-travel | `lambda:InvokeFunction` | `function:…-dev-trip-reevaluator` | - | denied | implicitDeny (identity) |
| 20 | api-reminders (current) | `dynamodb:Query` | `main/index/LSI1` | LeadingKeys `USER#…` | denied (F-1 gap) | implicitDeny (identity) |
| 21 | notification-sweep (current) | `dynamodb:GetItem` | `main` | LeadingKeys `USER#…` | allowed | allowed |
| 22 | pet-purge-worker (current) | `dynamodb:Query` | `main` | LeadingKeys `PET#…` | allowed | allowed |
| 23 | pet-purge-worker (current) | `dynamodb:UpdateItem` | `main` | LeadingKeys `USER#…` | allowed | allowed |
| 24 | pet-purge-worker (current) | `dynamodb:BatchGetItem` | `main` | LeadingKeys `PET#…` | denied (F-3 if public cancel) | implicitDeny (identity) |
| 25 | pet-purge-worker (current) | `dynamodb:Query` | `main/index/GSI1` | LeadingKeys `USER#…` | denied (F-3 if public cancel) | implicitDeny (identity) |
| 26 | cfn-exec dev | `lambda:CreateEventSourceMapping` | `*` | FunctionArn `…-dev-trip-reevaluator` | allowed | allowed |
| 27-29 | cfn-exec dev | `lambda:Update/Delete/GetEventSourceMapping` | `event-source-mapping:…` | - | allowed | allowed |
| 30-32 | cfn-exec dev | `lambda:Put/Update/DeleteFunctionEventInvokeConfig` | `function:…-dev-trip-reevaluator:$LATEST` | - | allowed | allowed |
| 33-36 | cfn-exec dev | `sqs:CreateQueue`, `SetQueueAttributes`, `DeleteQueue`, `TagQueue` | `…-dev-trip-reevaluation-failed` | - | allowed | allowed |
| 37 | cfn-exec dev | `lambda:CreateEventSourceMapping` | `*` | FunctionArn `…-prod-trip-reevaluator` | denied | implicitDeny (identity) |
| 38 | cfn-exec dev | `lambda:PutFunctionEventInvokeConfig` | `function:…-prod-trip-reevaluator:$LATEST` | - | denied | explicitDeny (identity) |

Rows 1, 2, 3 and 5/6 are the four cases required by T006. LeadingKeys rows are evaluated on the identity condition; real enforcement on index queries is checked again by T032.

## 7. Actions for the next tasks

- **T030 (CDK)**: implement sections 1 and 2 with CDK tests per statement; add `index/LSI1` to `api-reminders` (F-1); `BatchWriteItem` on `api-travel` (F-2); assert the mapping `DependsOn` the reevaluator default policy; assert no `index/*`, no `Scan`, no reserved concurrency.
- **T015/T019/T020 (code)**: use an internal cancel helper keyed by `petId` + `seriesId` (F-3), or tell T030 which role needs GSI1 + `BatchGetItem`.
- **T032**: compare the synthesised roles with this file; run Access Analyzer and `simulate-custom-policy` (skipped here, SSO expired).
- **JSON / apply**: no `iam/*.json` change and no `iam/README.md` changelog entry in T006, so nothing to apply. If T032 changes a file, the orchestrator applies **dev only** (`bash iam/apply-iam.sh --profile <admin-profile> --envs dev`); prod is owner-run at the end of the project.
