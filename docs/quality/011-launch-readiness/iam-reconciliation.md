# IAM reconciliation: 011-launch-readiness (T033)

Date: 2027-01-01 · Executor: aws-iam-security-engineer · Requirements: NFR-013 (CL-05, CL-12, CL-29, F-1, F-2, FU8-04, R-15, R-17)

Inputs: `iam-precheck.md` (T006), `orchestrator-notes.md` (T012, T015, T016, T018 and T030 grant notes), `infra/lib/constructs/{reports,metrics,travel,account}.ts`, `infra/lib/stacks/api-stack.ts`, the synthesised templates in `infra/cdk.out/` (dev and prod, generated 2027-01-01 11:35, after the last T030 source change), `services/api/src/{reports,metrics}/**`, `iam/*` (19 files).

**AWS CLI**: no AWS call was made (SSO session expired; the brief forbids applying anything). Access Analyzer and `simulate-custom-policy` were **skipped**. The commands for the owner are in §6.

## Verdict: PASS (least privilege met, 1 JSON change, 0 High/Medium findings)

| Item | Result |
|---|---|
| F-1 (CL-05): `api-reports` has no GSI, no `IMPORT#`, `UpdateItem` only on `RATE#` | **Met** in the synth (§1) |
| F-2 (CL-29): `account-jobs` S3 delete | **Met**: `s3:DeleteObject` on `vault/*` and `uploads/*/docs/*` only |
| FU8-04: `api-admin` `AISPEND#*` read-only | **Met**: removed from the write statement, now in `AdminReadOnlyPartitions` with `METRICS#*` |
| Permissions boundaries (dev, prod) | **No change.** Every synthesised action is inside `DdbItems`, `NoResourceLevel`, `SqsSns`, `SsmConfig`, `S3Env`. Size 6,054 / 6,019 (90 / 125 left) |
| CFN execution policies (4 parts × 2 envs) | **No change.** No new resource type (Lambda, EventSourceMapping, SQS queue + policy, log groups, roles with the boundary are all covered, see pre-check §4) |
| Deploy and trust policies | **No change** |
| Maintainer operator policy | **Changed** (§4): failure-queue triage widened to every `*-failed` queue |
| Dev vs prod synth | Identical for the 5 roles after env normalisation (`Dev`/`dev` ↔ `Prod`/`prod`) |
| Role boundary | `ReportsFunctionServiceRole` and `MetricsAggregatorFunctionServiceRole` carry `truffe-pet-health-<env>-app-permissions-boundary` |
| JSON lint | 19 files parse, `Version` 2012-10-17, unique Sids, no Allow `"*"` action, all within size limits (rendered) |
| `apply-iam.sh --envs dev` | **Not needed** (no boundary, CFN, deploy or trust change) |
| Prod part for OA-1 | The operator policy only (shared by dev and prod): owner runs `apply-iam.sh --with-maintainer-roles` after Access Analyzer |

## 1. `api-reports` (new), synthesised `ReportsFunctionServiceRoleDefaultPolicy`

| Sid | Actions | Resource | Condition | Verdict |
|---|---|---|---|---|
| (CDK tracing) | `xray:PutTelemetryRecords`, `PutTraceSegments` | `*` | none | standard, no resource-level permission |
| `ReportsRead` | `GetItem`, `BatchGetItem`, `Query` | table, `index/LSI1`, `index/LSI2` (literal, no `index/*`) | `ForAllValues:StringLike LeadingKeys [USER#*, PET#*]` + `Null = false` | OK. LSI1 is justified: `reports/data.ts` reuses `contacts/repository.ts listContactItems` (LSI1 `begins_with CONTACT#`), which the pre-check allowed. No `index/GSI*`, no `IMPORT#` |
| `ReportsRate` | `UpdateItem` | table only | LeadingKeys `[RATE#*]` + `Null = false` | OK |
| `HmacKey` | `ssm:GetParameter` | `parameter/truffe-pet-health/<env>/api/email-hmac-key` | none | OK (no cursor key) |

- Code check: `reports/data.ts` uses only `GetCommand` and `QueryCommand` (base table, LSI2 via `MAIN_INDEX.LSI2`, LSI1 via `listContactItems`). No GSI1 helper (`readActiveDoseSeries`, `listPetPrimaries`) is imported. F-1 holds in code and in IAM.
- No `PutItem`, `DeleteItem`, `BatchWriteItem`, `ConditionCheckItem`, S3, KMS, Cognito, Bedrock, SES or audit-table access.
- **L-1 (low, optional)**: `dynamodb:BatchGetItem` is granted but unused on the reports path (no `BatchGetCommand` in `reports/**`, `platform/ownership.ts` or the middleware). It is read-only and bound to the same leading keys, so the risk is nil; dropping it would be pure hygiene. Routed to **aws-infrastructure-engineer** as an optional follow-up (`infra/lib/constructs/reports.ts` + its test); not blocking.

## 2. `metrics-aggregator` (new), synthesised `MetricsAggregatorFunctionServiceRoleDefaultPolicy`

| Sid | Actions | Resource | Condition | Verdict |
|---|---|---|---|---|
| (CDK) | `dynamodb:ListStreams`, X-Ray | `*` | none | no resource-level permission |
| `MetricsItems` | `GetItem`, `PutItem`, `UpdateItem` | table only | LeadingKeys `[METRICS#*]` + `Null = false` | OK. `PutItem` is needed: `aggregator.ts writeCollectedFrom` writes `METRICS#META/COLLECTION` with `PutCommand` + `attribute_not_exists(PK)` (the T006 design assumed `UpdateItem` only; T015 chose a conditional Put) |
| `UserMarkers` | `GetItem`, `UpdateItem`, `ConditionCheckItem` | table only | LeadingKeys `[USER#*]` + `Null = false` | OK. `ConditionCheckItem` serves the `mVerifiedAt` transaction in `metrics/markers.ts` (F-03); `TransactWriteItems` is not an IAM action (each item is authorised individually) |
| (CDK `SqsOnFailureDestination`) | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` | `truffe-pet-health-<env>-metrics-aggregation-failed` only | none | OK |
| (CDK `DynamoEventSource`) | `DescribeStream`, `GetRecords`, `GetShardIterator` | main table stream ARN | none | OK |

- No index, no `Query`, no `DeleteItem`, no S3, no `cloudwatch:PutMetricData`.
- The event source mapping `DependsOn` the default policy (010 pattern) and carries the data-model filter patterns.
- The queue uses SSE-SQS (`SqsManagedSseEnabled`), so no KMS grant is needed; 14-day retention; tagged `Project`/`Environment`.
- **L-2 (low, accepted)**: `PutItem` on `METRICS#*` could in theory overwrite any aggregate item, not just `META/COLLECTION`. DynamoDB IAM cannot restrict the sort key, and the partition is aggregate counters without personal data. Accepted; no action.

## 3. Changed roles

| Role | Synth | Verdict |
|---|---|---|
| `api-admin` | Write statement `GetItem`, `PutItem`, `Query`, `UpdateItem` with LeadingKeys `[USER#*, DELETION#*, RATE#*, CONFIG#*]` (no `AISPEND#*`); new `AdminReadOnlyPartitions` `GetItem`, `Query` on the table only, LeadingKeys `[AISPEND#*, METRICS#*]` + `Null = false` | OK (FU8-04 closed; `METRICS#*` not writable) |
| `api-travel` | New `TravelMetrics`: `UpdateItem` on the table only, LeadingKeys `[METRICS#*]`; `TravelItems` unchanged (`USER#*`, `PET#*`, `RATE#*`) | OK |
| `api-identity` | Unchanged broad `mainTable.grant` (no LeadingKeys) covers `UpdateItem METRICS#*` | OK for 011 (older hardening item, out of scope, see pre-check §3) |
| `account-jobs` | New `s3:DeleteObject` on `documents/vault/*` and `documents/uploads/*/docs/*`; DynamoDB unchanged (table + `index/*`, covers GSI2 `DOCDELETE`) | OK. No `DeleteObjectVersion`, no `ListBucket`, no KMS (`DeleteObject` needs no key) |

## 4. iam/*.json change

`iam/maintainers/maintainer-operator-policy.json`, statement `FailureQueueTriageBothEnvs`:

| | Before | After |
|---|---|---|
| Actions | `sqs:ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes` | `sqs:ReceiveMessage`, `ChangeMessageVisibility`, `DeleteMessage` |
| Resource | `…:truffe-pet-health-*-*s-failed` (3 queues per env) | `…:truffe-pet-health-*-*-failed` |

- Matches exactly the 6 synthesised failure queues per env: `pets`, `imports`, `notifications`, `export`, `trip-reevaluation`, `metrics-aggregation`. It does not match `av-scan` or `av-scan-dlq` (checked against every `QueueName` in `infra/cdk.out`).
- `GetQueueAttributes` dropped: read-only (always attached with operator) grants it on `*`.
- `sqs:PurgeQueue` **not** added (a purge drops unhandled prod messages). **Runbook follow-up**: `docs/runbooks/platform-foundation.md` §20.4 (line ~1045) still says `aws sqs purge-queue`; change it to `delete-message` only. Routed to **technical-writer** (outside `iam/`).
- Sizes: operator 5,874 → 5,878 / 6,144; readonly + operator merged (Identity Center inline) 10,073 → 10,077 / 10,240.
- `iam/README.md`: Files row (operator description), size table and remeasure note, changelog row 2027-01-01.
- `apply-iam.sh`: no change (no new file, no new env).

## 5. Apply

- **Dev (orchestrator)**: `apply-iam.sh --envs dev` is **not needed**. Nothing the CDK deploy depends on changed. If it is ever run, it must not include `--with-maintainer-roles`.
- **OA-1 (owner, prod and shared)**: after Access Analyzer (§6), `AWS_ACCOUNT_ID=<id> bash iam/apply-iam.sh --with-maintainer-roles` (dry-run first) to publish the new operator policy version; if maintainers use Identity Center permission sets, re-provision the set that embeds readonly + operator (inline 10,077 characters).

## 6. Access Analyzer commands for the owner

```bash
AWS_ACCOUNT_ID=<AWS_ACCOUNT_ID> bash iam/apply-iam.sh --dry-run --hosted-zone-id <HOSTED_ZONE_ID>   # renders .tmp/iam-rendered, no AWS call
aws accessanalyzer validate-policy --region eu-west-1 --policy-type IDENTITY_POLICY \
  --policy-document "file://$(cygpath -m .tmp/iam-rendered/maintainers/maintainer-operator-policy.json)" \
  --query 'findings[].[findingType,issueCode,findingDetails]' --output table
# full sweep (all files, trust policies as RESOURCE_POLICY): see iam/README.md "Validation"
```

Target: 0 `ERROR`, 0 `SECURITY_WARNING` (the accepted findings listed in the README stay as they are).

Optional spot checks on the deployed dev roles after the merge (pre-check §6, rows 1 to 20), for example:

```bash
ROLE=$(aws iam list-roles --query "Roles[?contains(RoleName,'ReportsFunctionServiceRole')&&contains(RoleName,'Dev')].Arn" --output text)
aws iam simulate-principal-policy --policy-source-arn "$ROLE" --action-names dynamodb:Query \
  --resource-arns "arn:aws:dynamodb:eu-west-1:<AWS_ACCOUNT_ID>:table/truffe-pet-health-dev-main/index/GSI1" \
  --context-entries "ContextKeyName=dynamodb:LeadingKeys,ContextKeyValues=USER#x,ContextKeyType=stringList" \
  --query 'EvaluationResults[].EvalDecision'   # expected implicitDeny (F-1)
```

## 7. Findings routed

| ID | Severity | Owner | Action |
|---|---|---|---|
| L-1 | Low (optional) | aws-infrastructure-engineer | Drop unused `dynamodb:BatchGetItem` from `ReportsRead` (+ CDK test) |
| L-2 | Low | none | Accepted: `PutItem` on `METRICS#*` cannot be narrowed by sort key |
| R-1 | Low (docs) | technical-writer | Runbook §20.4: replace `purge-queue` with `delete-message` |
| OA-1 | owner | owner | Apply the operator policy with `--with-maintainer-roles` after Access Analyzer |
