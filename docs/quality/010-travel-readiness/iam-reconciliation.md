# IAM reconciliation: 010-travel-readiness (T032)

Date: 2026-12-31 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-014 (FR-164, FR-046, CD-1)

Inputs: `docs/quality/010-travel-readiness/iam-precheck.md` (T006), commit `2c0c17d` (T030: `infra/lib/constructs/travel.ts`, `infra/lib/stacks/api-stack.ts`), fresh synth of both envs (`npx cdk synth -c env=dev --quiet` and `npx cdk synth -c env=prod -c allowNoDomain=true --quiet`, kept in `.tmp/cdk-010-dev` and `.tmp/cdk-010-prod`, 2026-12-31), `iam/**`, `services/api/src/{travel,reminders/series.ts,pets,platform}`.

**AWS CLI**: `aws sts get-caller-identity --profile AdministratorAccess-704031302855` still fails (`Token has expired and refresh failed`). Access Analyzer `validate-policy` and `iam simulate-custom-policy` were **skipped again**. The simulation in section 5 is an **offline** evaluation of the **synthesised** role policies (CloudFormation intrinsics, including `Fn::GetStackOutput` to the Data stack, resolved from the templates) against the rendered dev boundary, and of the 4 rendered dev CFN parts. No AWS call was made other than the failed `sts` call.

## Verdict

**PASS. No `iam/` JSON change. `apply-iam.sh` does not need to run for 010 (dev or prod).**

| Item | Result |
|---|---|
| `api-travel` (new) | Matches T006 section 1, with the optional tightening applied (`RULES#*` in a separate read-only `RulesRead` statement). Inside the boundary |
| `trip-reevaluator` (new) | Matches T006 section 2 plus three widenings, all inside the boundary (section 2): `BatchWriteItem` and `ConditionCheckItem` (needed by the code), `index/LSI1` (**no call site, F-4 low**: removable CDK over-grant) |
| `api-reminders` | F-1 closed: `index/LSI1` added to the existing statement (no `index/*`) |
| `pet-purge-worker`, `notification-sweep` | Unchanged and still sufficient (purge unit code re-checked: base-table `Query`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` only) |
| F-3 (GSI1 on `api-travel`) | **Closed in code, no grant needed.** No 004 path called by `api-travel` (or `trip-reevaluator`) issues a GSI1 query or uses `findOwnedSeries` (section 3) |
| Permissions boundary (dev, prod) | Unchanged. **Headroom correction**: 90 characters dev, 125 prod on the rendered policy (section 4); T006's "2 characters" was measured before rendering |
| CFN execution policies (4 parts × 2 envs) | Unchanged; all new resource types covered (section 5, table B) |
| Deploy, trust, maintainer policies | Unchanged (no new stack, bucket, distribution; operator decision of T006 section 5 stands) |
| Every role has the env boundary | Yes (43 roles dev, 40 prod; `infra/test/invariants.test.ts`). The 5 roles above are identical between dev and prod after env normalisation |
| Size check | All 19 files parse, `Version` 2012-10-17, unique Sids, under limits (section 4). IAM tests: `infra` vitest `travel`, `invariants`, `app-builder`, `ssm-grants`, `constructs/app-function`: 5 files, 177 / 177 passed |
| Simulation (offline) | **42 / 42** role cases and **23 / 23** CFN cases as expected (section 5) |
| Access Analyzer / `simulate-custom-policy` | **Skipped** (SSO expired). No JSON changed, so the last recorded Access Analyzer result (009 T008, 0 new findings) still applies to the files. The synthesised role policies are CDK-managed inline policies (not in `iam/`); re-run `simulate-custom-policy` on them when a session is available (commands in section 6) |

## 1. Synthesised statements (dev; prod identical after env normalisation)

### `api-travel` (`truffe-pet-health-<env>-api-travel`, CDK-named role `TruffePetHealth-<Env>-Api-TravelFunction…`, boundary `truffe-pet-health-<env>-app-permissions-boundary`)

| Sid | Actions | Resources | Condition | T006 |
|---|---|---|---|---|
| (CDK tracing) | `xray:PutTelemetryRecords`, `PutTraceSegments` | `*` | none | as every function |
| `TravelItems` | `GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem` | `table/<env>-main`, `…/index/LSI1`, `…/index/LSI2` (literal) | `ForAllValues:StringLike dynamodb:LeadingKeys` = `USER#*`, `PET#*`, `RATE#*`; `Null dynamodb:LeadingKeys = false` | = section 1 (F-2 `BatchWriteItem` included); `RULES#*` moved out (tightening) |
| `RulesRead` | `GetItem`, `BatchGetItem`, `Query` | `table/<env>-main` | LeadingKeys `RULES#*` + Null guard | optional tightening of section 1, applied |
| `HmacKeys` | `ssm:GetParameter` | `parameter/truffe-pet-health/<env>/api/cursor-hmac-key`, `…/email-hmac-key` | none | = |

No GSI1, GSI2, `Scan`, audit table, S3, KMS, Cognito, Bedrock, SES or `lambda:InvokeFunction`.

### `trip-reevaluator` (`truffe-pet-health-<env>-trip-reevaluator`, CDK-named role, env boundary)

| Sid | Actions | Resources | Condition | T006 |
|---|---|---|---|---|
| (CDK) | `dynamodb:ListStreams`, `xray:Put*` | `*` | none | = |
| `TripItems` | the same 8 item actions as `TravelItems` | table, `index/LSI1`, `index/LSI2` | LeadingKeys `USER#*`, `PET#*` + Null guard | **wider** than section 2 (see section 2 below) |
| `RulesRead` | `GetItem`, `BatchGetItem`, `Query` | table | LeadingKeys `RULES#*` + Null guard | tightening (T006 had `RULES#*` in `TripItems`, writable) |
| `TripMonthIndex` | `dynamodb:Query` | `table/<env>-main/index/GSI2` | none | = |
| `SelfInvoke` | `lambda:InvokeFunction` | literal `function:truffe-pet-health-<env>-trip-reevaluator` | none | = |
| (CDK destinations) | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` | `truffe-pet-health-<env>-trip-reevaluation-failed` | none | = |
| (CDK `DynamoEventSource`) | `dynamodb:DescribeStream`, `GetRecords`, `GetShardIterator` | the main table stream ARN | none | = |

The `AWS::Lambda::EventSourceMapping` has `DependsOn: TravelReevaluatorFunctionServiceRoleDefaultPolicy…` and `DestinationConfig.OnFailure` = the failure queue (T006 section 2 assertion met). One `AWS::Lambda::EventInvokeConfig` (on-failure = the same queue).

### `api-reminders`

The existing item statement now lists `table`, `index/GSI1`, `index/LSI1`, `index/LSI2` (literal ARNs). F-1 closed. Audit `PutItem` and `HmacKeys` unchanged.

### Unchanged roles

`pet-purge-worker` (`Query`, `GetItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem` on the table ARN only) and `notification-sweep` are byte-identical to the T006 copy. `services/api/src/travel/purge-unit.ts` uses `QueryCommand`, `BatchWriteCommand`, `GetCommand` (`getTrip`) and `transact` with `Update`/`Delete` items only (no `ConditionCheck`, no `BatchGet`, no index), so the role is sufficient.

Pre-existing roles with `index/*` (001/002 `platform`, `identity`, `account`, `signup-replay`, the Cognito triggers, the account workflows) are unchanged by 010 and out of scope here.

## 2. Differences from T006 (all accepted)

| # | Role | Difference | Why it is needed | Inside the boundary |
|---|---|---|---|---|
| D-1 | `api-travel`, `trip-reevaluator` | `RULES#*` in a read-only statement | T006 optional tightening | yes (narrower) |
| D-2 | `trip-reevaluator` | `+ ConditionCheckItem` | the store transaction checks `USER#<sub>/PROFILE.status = active` (data-model §8 invariant 4) | `DdbItems` |
| D-3 | `trip-reevaluator` | `+ BatchWriteItem` | `storeEvaluation` (`travel/write.ts:691`) calls `deleteResultKeys` (`write.ts:287`, line 796): best-effort `BatchWriteItem` delete of `RES#` keys that did not fit in the transaction (F-10 drift heal), on `USER#<sub>` | `DdbItems` |
| D-4 | `trip-reevaluator` | `+ index/LSI1` | **no call site found** (finding F-4 below) | `DdbItems` (`table/truffe-pet-health-<env>-*` covers `/index/*`) |

None of these needs a JSON change. Each is asserted by `infra/test/travel.test.ts`.

**F-4 (low, least privilege, CDK only)**: `trip-reevaluator` gets `index/LSI1` (`REEVALUATOR_INDEXES`, `infra/lib/constructs/travel.ts:94`), but nothing it runs queries LSI1. Its import closure (41 files) reaches LSI1 only in `travel/repository.ts` (`queryUpcomingTrips`, `queryPastTrips`, called only by `travel/routes/list.ts`, i.e. `api-travel`) and `reminders/doses.ts:1614` (`listDoses`, called only by `records/*`). The reevaluator uses `getTrip` (base `GetItem`), `getLatestResult`, the LSI2 fact readers (`travel/facts.ts:212`, `rules/rabies-facts.ts:97`) and GSI2 (`travel/fanout.ts:152`). Impact: read of `USER#`/`PET#` LSI1 projections the role could already read on the base table (same LeadingKeys), so no new data is exposed and the boundary is unaffected. Recommendation: drop `MAIN_INDEX.LSI1` from `REEVALUATOR_INDEXES` (and its assertion in `infra/test/travel.test.ts`) in a follow-up or in the T039/T041 fix loop; not blocking, no JSON change either way.

## 3. F-3: GSI1 is not used by any 004 path that `api-travel` calls

Method: the static import closure of `services/api/src/travel/handler.ts` (59 files) and `travel/reevaluator.ts` (41 files), then every `IndexName` in those files.

| File in the closure with a GSI1 query | Function | Called by `api-travel` / `trip-reevaluator`? |
|---|---|---|
| `reminders/series.ts:244` | `ownerPetIds` (used by `findOwnedSeries`, `listSeries`) | **No.** Travel imports only `createSeries`, `getSeriesItem`, `cancelSeriesByKey` (`travel/reminders.ts:24-30`) and `cancelTripSeries` (`travel/routes/delete.ts:13`); none of them calls `ownerPetIds` or `findOwnedSeries` |
| `reminders/series.ts:552` | `queryActiveSeriesOfUser` (`listSeries`) | No |
| `pets/identification.ts:76` | `findDuplicates` | No: the closure reaches the file only for `metaFailure` (through `pets/passport.ts`) |
| `imports/repository.ts:481` | `listImports` | No: `travel/routes/create.ts:13` imports only `canonicalRequestHash` (pure) |

Paths checked statement by statement:

- `createSeries` (`series.ts:387`): `loadOwnedPet` (`GetItem PET#/META`), `readPlanningProfile` (`GetItem USER#/PROFILE`), `getSeriesItem` (`GetItem`), `transact` (`ConditionCheck PET#/META`, two `Put` on `PET#`), `writeEntries` (`BatchWriteItem` on `USER#`); replay adds `listOccurrenceItems` (base `Query PET#`, `OCC#`) and `syncOccurrenceEntries`. Base table only.
- `cancelSeriesByKey` (`series.ts:825`): `getSeriesItem` + `runCancel` = `UpdateItem` (series, `REMOVE GSI1PK, GSI1SK` is an attribute update, not an index read), base `Query PET#` `OCC#` + `UpdateItem` per occurrence, `cancelEntries` (base `Query` + `BatchWriteItem`).
- `cancelTripSeries` (`series.ts:842`): `querySeriesOfPet` (`series.ts:526`, base `Query PET#` `RSER#`, no `IndexName`) + `runCancel`.
- `travel/reminders.ts`: `BatchGetCommand` on `PET#/RSER#` keys (line 426, AP-80, `BatchGetItem` with `PET#` leading keys, granted); no `IndexName`.
- `travel/routes/deadline-reminders.ts`: `loadOwnedPets` (`travel/facts.ts`: `BatchGetItem` and `Query` on the base table and LSI2 only) and `createDeadlineReminders` (→ `createSeries`).
- `travel/routes/delete.ts`: `cancelTripSeries` only.

Result: **no finding.** `api-travel` correctly has no GSI1 grant and needs none (simulation row 11 confirms GSI1 is denied, so a regression would fail closed with `AccessDeniedException`, visible in the acceptance suites).

Minor (documentation only, not IAM): the header comment of `services/api/src/travel/reminders.ts` (lines 3 and 215) still says "cancelled with the 004 `cancelSeries`", while the code calls `cancelSeriesByKey` (line 283). Suggest the owner of T019 updates the comment so that nobody "fixes" the code back to the public `cancelSeries` (which would need GSI1 + `BatchGetItem`).

## 4. Boundary headroom and size check

The managed-policy limit (6,144 characters, whitespace excluded) applies to the policy **as stored**, i.e. after `apply-iam.sh` replaces `<AWS_ACCOUNT_ID>` (16 characters) with the 12-digit account. Each boundary has 22 placeholders, so the rendered policy is 88 characters shorter than the template.

| File | Template (no whitespace) | Rendered (12-digit account) | Limit | Headroom |
|---|---|---|---|---|
| `iam/cdk/app-permissions-boundary-dev.json` | 6,142 | **6,054** | 6,144 | **90** |
| `iam/cdk/app-permissions-boundary-prod.json` | 6,107 | **6,019** | 6,144 | **125** |
| `iam/maintainers/maintainer-operator-policy.json` | | 5,874 | 6,144 | 270 |
| `iam/cdk/cfn-execution-policy-prod-3-edge-identity.json` | | 5,872 | 6,144 | 272 |

T006 (and earlier changelog entries) reported the template length; `apply-iam.sh` (section "[1] Render + size check") measures the rendered length, which is what IAM enforces. 010 adds nothing to the boundary, so the headroom is unchanged; the "compaction first" warning of T006 is relaxed to "compaction needed beyond ~90 characters (dev)".

`AWS_ACCOUNT_ID=123456789012 bash iam/apply-iam.sh --dry-run --envs dev` rendered all 19 files without a `TOO BIG` line or an unresolved placeholder. Every file parses, has `"Version": "2012-10-17"` and unique Sids. `git status iam/`: clean.

## 5. Simulation (offline, dev; the same 42 role cases on the prod synth with the prod boundary: 42 / 42)

Identity = the **synthesised** inline policies of `.tmp/cdk-010-dev` (all statements attached to the function role, intrinsics resolved, account `000000000000` as in the synth); boundary = `iam/cdk/app-permissions-boundary-dev.json` rendered with the same account; context `aws:RequestedRegion = eu-west-1`. LK = `dynamodb:LeadingKeys`.

### A. Roles (42 / 42)

| # | Principal | Action | Resource | Context | Expected | Result |
|---|---|---|---|---|---|---|
| 1 | api-travel | `dynamodb:Query` | `main/index/LSI1` | LK `USER#` | allowed | allowed |
| 2 | api-travel | `dynamodb:Query` | `main/index/LSI2` | LK `PET#` | allowed | allowed |
| 3 | api-travel | `dynamodb:BatchWriteItem` | `main` | LK `PET#`, `USER#` (F-2) | allowed | allowed |
| 4 | api-travel | `dynamodb:ConditionCheckItem` | `main` | LK `PET#` (createSeries) | allowed | allowed |
| 5 | api-travel | `dynamodb:UpdateItem` | `main` | LK `RATE#` | allowed | allowed |
| 6 | api-travel | `dynamodb:BatchGetItem` | `main` | LK `RULES#` | allowed | allowed |
| 7 | api-travel | `dynamodb:GetItem` | `main` | LK `PET#` (cancelSeriesByKey) | allowed | allowed |
| 8 | api-travel | `dynamodb:PutItem` | `main` | LK `RULES#` | denied | implicitDeny (identity) |
| 9 | api-travel | `dynamodb:PutItem` | `main` | LK `CONFIG#app` | denied | implicitDeny (identity) |
| 10 | api-travel | `dynamodb:Query` | `main` | no LK (Null guard) | denied | implicitDeny (identity) |
| 11 | api-travel | `dynamodb:Query` | `main/index/GSI1` | LK `USER#` (F-3) | denied | implicitDeny (identity) |
| 12 | api-travel | `dynamodb:Query` | `main/index/GSI2` | LK `TRIPMONTH#` | denied | implicitDeny (identity) |
| 13 | api-travel | `dynamodb:Scan` | `main` | LK `USER#` | denied | explicitDeny (boundary) |
| 14 | api-travel | `ssm:GetParameter` | `/truffe-pet-health/dev/api/cursor-hmac-key` | - | allowed | allowed |
| 15 | api-travel | `ssm:GetParameter` | `/truffe-pet-health/dev/api/email-hmac-key` | - | allowed | allowed |
| 16 | api-travel | `ssm:GetParameter` | `/truffe-pet-health/prod/api/cursor-hmac-key` | - | denied | explicitDeny (boundary) |
| 17 | api-travel | `lambda:InvokeFunction` | `function:…-dev-trip-reevaluator` | - | denied | implicitDeny (identity) |
| 18 | trip-reevaluator | `dynamodb:Query` | `main/index/GSI2` | LK `TRIPMONTH#` | allowed | allowed |
| 19 | trip-reevaluator | `dynamodb:Query` | `main/index/GSI1` | LK `USER#` | denied | implicitDeny (identity) |
| 20 | trip-reevaluator | `dynamodb:UpdateItem` | `main` | LK `USER#` | allowed | allowed |
| 21 | trip-reevaluator | `dynamodb:ConditionCheckItem` | `main` | LK `USER#` (D-2) | allowed | allowed |
| 22 | trip-reevaluator | `dynamodb:Query` | `main/index/LSI1` | LK `USER#` (D-4, as synthesised; F-4) | allowed | allowed |
| 23 | trip-reevaluator | `dynamodb:PutItem` | `main` | LK `RATE#` | denied | implicitDeny (identity) |
| 24 | trip-reevaluator | `dynamodb:PutItem` | `main` | LK `RULES#` | denied | implicitDeny (identity) |
| 25 | trip-reevaluator | `dynamodb:GetItem` | `main` | LK `RULES#` | allowed | allowed |
| 26 | trip-reevaluator | `dynamodb:Scan` | `main` | LK `USER#` | denied | explicitDeny (boundary) |
| 27 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-dev-trip-reevaluator` (self) | - | allowed | allowed |
| 28 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-dev-api-travel` | - | denied | implicitDeny (identity) |
| 29 | trip-reevaluator | `lambda:InvokeFunction` | `function:…-prod-trip-reevaluator` | - | denied | explicitDeny (boundary) |
| 30 | trip-reevaluator | `dynamodb:GetRecords` | `main/stream/…` | - | allowed | allowed |
| 31 | trip-reevaluator | `dynamodb:ListStreams` | `*` | - | allowed | allowed |
| 32 | trip-reevaluator | `sqs:SendMessage` | `…-dev-trip-reevaluation-failed` | - | allowed | allowed |
| 33 | trip-reevaluator | `sqs:SendMessage` | `…-dev-notifications-failed` | - | denied | implicitDeny (identity) |
| 34 | trip-reevaluator | `ssm:GetParameter` | `/truffe-pet-health/dev/api/cursor-hmac-key` | - | denied | implicitDeny (identity) |
| 35 | api-reminders | `dynamodb:Query` | `main/index/LSI1` | LK `USER#` (F-1) | allowed | allowed |
| 36 | api-reminders | `dynamodb:Query` | `main/index/GSI2` | LK `USER#` | denied | implicitDeny (identity) |
| 37 | pet-purge-worker | `dynamodb:Query` | `main` | LK `PET#` (`TRIPREF#`) | allowed | allowed |
| 38 | pet-purge-worker | `dynamodb:UpdateItem` | `main` | LK `USER#` (trip `petIds`) | allowed | allowed |
| 39 | pet-purge-worker | `dynamodb:DeleteItem` | `main` | LK `USER#` (last pet) | allowed | allowed |
| 40 | pet-purge-worker | `dynamodb:BatchWriteItem` | `main` | LK `USER#` (`RES#` leftovers) | allowed | allowed |
| 41 | pet-purge-worker | `dynamodb:Query` | `main/index/GSI1` | LK `USER#` | denied | implicitDeny (identity) |
| 42 | notification-sweep | `dynamodb:GetItem` | `main` | LK `USER#` (AP-86) | allowed | allowed |

### B. CFN execution role, dev parts 1 to 4 (23 / 23)

New resource types in the Api stack from the `Travel` construct: 2 `AWS::Lambda::Function`, 2 `AWS::IAM::Role` (CDK-named `TruffePetHealth-Dev-Api-Travel…`), 2 `AWS::IAM::Policy`, 2 `AWS::Logs::LogGroup` (`/aws/lambda/truffe-pet-health-dev-{api-travel,trip-reevaluator}`), 1 `AWS::SQS::Queue` (`truffe-pet-health-dev-trip-reevaluation-failed`), 1 `AWS::SQS::QueuePolicy`, 1 `AWS::Lambda::EventInvokeConfig`, 1 `AWS::Lambda::EventSourceMapping`; plus 9 routes, integrations and `AWS::Lambda::Permission` on the existing HTTP API. All are types already deployed by 004, 007 and 009.

| # | Action | Resource / context | Expected | Result |
|---|---|---|---|---|
| 1 | `lambda:CreateEventSourceMapping` | `*`, FunctionArn `…-dev-trip-reevaluator` | allowed | allowed |
| 2 | `lambda:CreateEventSourceMapping` | `*`, FunctionArn `…-prod-trip-reevaluator` | denied | implicitDeny |
| 3-6 | `lambda:Update/Delete/GetEventSourceMapping`, `TagResource` | `event-source-mapping:…` | allowed | allowed |
| 7-9 | `lambda:Put/Update/DeleteFunctionEventInvokeConfig` | `function:…-dev-trip-reevaluator:$LATEST` | allowed | allowed |
| 10 | `lambda:PutFunctionEventInvokeConfig` | `function:…-prod-trip-reevaluator:$LATEST` | denied | explicitDeny |
| 11-15 | `sqs:CreateQueue`, `SetQueueAttributes`, `GetQueueAttributes`, `DeleteQueue`, `TagQueue` | `…-dev-trip-reevaluation-failed` | allowed | allowed |
| 16 | `sqs:CreateQueue` | `…-prod-trip-reevaluation-failed` | denied | explicitDeny |
| 17 | `lambda:CreateFunction` | `function:…-dev-trip-reevaluator` | allowed | allowed |
| 18 | `lambda:AddPermission` | `function:…-dev-api-travel` | allowed | allowed |
| 19 | `logs:CreateLogGroup` | `log-group:/aws/lambda/truffe-pet-health-dev-trip-reevaluator` | allowed | allowed |
| 20 | `iam:CreateRole` | `role/TruffePetHealth-Dev-Api-TravelReevaluator…`, with the dev boundary | allowed | allowed |
| 21 | `iam:CreateRole` | same role, no boundary | denied | implicitDeny |
| 22 | `iam:PutRolePolicy` | same role, with the dev boundary | allowed | allowed |
| 23 | `iam:PassRole` | same role, `PassedToService lambda.amazonaws.com` | allowed | allowed |

Not verifiable offline (fails closed): Lambda checks the **function role** for the stream and destination at `CreateEventSourceMapping`; the explicit `DependsOn` on the default policy orders it. LeadingKeys enforcement on index queries is AWS-side; the conditions are identical to the 009 `api-rules` pattern already deployed.

## 6. To run when the SSO session is valid (dev only, read-only)

```bash
aws sso login --profile AdministratorAccess-704031302855
AWS_ACCOUNT_ID=704031302855 bash iam/apply-iam.sh --dry-run --envs dev     # render only, no change
for f in .tmp/iam-rendered/cdk/*dev*.json; do
  aws accessanalyzer validate-policy --profile AdministratorAccess-704031302855 --region eu-west-1 \
    --policy-type IDENTITY_POLICY --policy-document "file://$f" --query 'findings[].[findingType,issueCode]' --output table
done
# synthesised role policy (example: api-travel), with the dev boundary
aws iam simulate-custom-policy --profile AdministratorAccess-704031302855 \
  --policy-input-list file://.tmp/api-travel-policy.json \
  --permissions-boundary-policy-input-list file://.tmp/iam-rendered/cdk/app-permissions-boundary-dev.json \
  --action-names dynamodb:Query --resource-arns arn:aws:dynamodb:eu-west-1:704031302855:table/truffe-pet-health-dev-main/index/GSI1 \
  --context-entries ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=USER#u1,ContextKeyType=stringList
```

Expected: 0 `ERROR`, 0 `SECURITY_WARNING`; the GSI1 query `implicitDeny`.

## 7. Outcome for the next tasks

- **JSON**: no `iam/*.json` change. `iam/README.md`: one changelog line (2026-12-31, 010) recording "no JSON change", the new grants and the corrected boundary headroom (90 dev / 125 prod, rendered), as in the 006/007 reconciliations.
- **`apply-iam.sh`**: **not needed** for dev or prod. T043's PR body should say "no apply-iam".
- **T041 (security review)**: re-run Access Analyzer / `simulate-custom-policy` if the session is back (section 6); confirm D-2 and D-3; check that F-4 is fixed or accepted.
- **F-4 fix (optional, aws-infrastructure-engineer)**: remove `MAIN_INDEX.LSI1` from `REEVALUATOR_INDEXES` and update the assertion; no JSON, no apply.
- **T019 owner (optional)**: fix the stale `cancelSeries` comment in `services/api/src/travel/reminders.ts` (section 3).
