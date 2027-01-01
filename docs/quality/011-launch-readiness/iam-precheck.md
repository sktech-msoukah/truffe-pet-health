# IAM pre-check: 011-launch-readiness (T006)

Date: 2027-01-01 · Executor: aws-iam-security-engineer · Requirements: NFR-013 (NFR-014, CL-05, CL-12, CL-15, CL-29, FU8-04, 004 R-15/R-17)

Inputs read: tasks.md (Global rules, T006, T030, T033), spec.md (CL-05, CL-12, CL-13, CL-15, CL-29), plan.md ("Lambda functions", "Streams and async", "IAM impact", CD-1/CD-2 approved 2027-01-01 in orchestrator-notes.md), data-model.md (§2, §4 filters, §6 AP-89 to AP-94, §8), `iam/*` (19 files), `iam/README.md`, `iam/apply-iam.sh`, `infra/lib/stacks/api-stack.ts` (api-admin, api-identity, api-documents), `infra/lib/constructs/{account,travel,tables,buckets,malware-scan}.ts`, the synthesised dev templates in `infra/cdk.out/` (Api, Workflows), `services/api/src/{admin/ai-config.ts, imports/ai/spend.ts, documents/{delete,links,repository,storage}.ts, contacts/repository.ts, records/health-status.ts, platform/middleware/{session-guard,rate-limit}.ts}`, `packages/shared/src/model/keys.ts`, runbook `platform-foundation.md` §20.4, 004/007/010 IAM notes.

**AWS CLI**: the SSO session is expired, so I made no AWS call. Access Analyzer and `simulate-custom-policy` were **skipped**. Every result below is an offline review of the repo JSON, the CDK code and the existing dev synth. T033 re-checks it against the new synth.

## Verdict

| Item | Result |
|---|---|
| Permissions boundary (dev, prod) | **Unchanged.** Every action of the 2 new roles and of the 4 changed roles is already allowed: `DdbItems` covers `dynamodb:*Item`, `Query`, `DescribeStream`, `GetRecords` and `GetShardIterator` on `table/truffe-pet-health-<env>-*` (which also covers `/index/*` and `/stream/*`). `NoResourceLevel` covers `dynamodb:ListStreams`. `SqsSns` covers `sqs:SendMessage` and `GetQueue*`. `SsmConfig` covers `ssm:GetParameter*`, and `S3Env` covers `s3:DeleteObject`. The boundary needs no KMS for these actions: the main table and the new queue use AWS-owned or SSE-SQS encryption, and `DeleteObjects` needs no key. |
| Boundary size | Measured with the README one-liner (12-digit account id): **6,054 / 6,144 dev (90 left)** and **6,019 prod (125 left)**. The 010 pre-check reported 6,142 because it measured the file before the account id was rendered (22 placeholders × 4 characters = 88). The README figures are correct. Plan "IAM impact" says ≈ 5,950, which is out of date. |
| CFN execution policies (4 parts × 2 envs) | **Unchanged** (§4). `nodeModules` bundling and the font `commandHooks` only change the asset zip, and the roles already cover asset upload and the CFN read of `cdk-tph<env>-assets-*`. |
| GitHub deploy and trust policies | **Unchanged.** 011 adds no stack, bucket, distribution or invoke smoke; the smoke test is HTTP 401 only. |
| Maintainer policies | **One operator change for T033** (§5): the triage statement covers every `*-failed` queue (R-15, R-17, 010 note). Read-only does not change because of the Identity Center size budget. |
| `api-reports` (new) | Design in §1. **F-1 (high, CL-05)**: do not grant GSI1. |
| `metrics-aggregator` (new) | Design in §2. Covered by the boundary. |
| `api-admin` | **CDK change**: add a read-only statement for `METRICS#*` and `AISPEND#*`. FU8-04 is confirmed: the role only ever reads `AISPEND#` (`GetItem`), so T030 removes `AISPEND#*` from the write statement (§3). |
| `api-identity` | **No IAM change.** `mainTable.grant(...UpdateItem...)` has no LeadingKeys condition, so `METRICS#*` is already allowed. T030 asserts this in a test. |
| `api-travel` | **CDK change**: add a new `UpdateItem`-only statement with the leading key `METRICS#*` (§3). |
| `account-jobs` | DynamoDB is covered: GSI2 is reached through `index/*` from `table.grant`, and every item action of the 006 delete path is granted. **F-2 (high, CL-29)**: the role has no `s3:DeleteObject` on the documents bucket (§3). |
| `api-documents`, `doc-processor`, `trip-reevaluator` | Covered, no change (§3). |
| JSON lint | All 19 files parse, use `Version` 2012-10-17 and have unique Sids. |
| `apply-iam.sh` | T006 changes no JSON. T033 changes only the operator JSON, and applying it is an **owner action** (§5). |

## 1. `api-reports` role (new): design for T030

Use `addToRolePolicy` with literal ARNs and the env boundary (`AppFunction`). Never use `table.grant*Data`, because it adds `index/*` and no LeadingKeys.

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| `ReportsRead` | `dynamodb:GetItem`, `BatchGetItem`, `Query` | `table/<env>-main`, `table/<env>-main/index/LSI2`, plus `.../index/LSI1` **only if** T012 reuses `contacts/repository.ts listContactItems` (LSI1 `begins_with CONTACT#`) | `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*, PET#*]` + `Null dynamodb:LeadingKeys = false` |
| `ReportsRate` | `dynamodb:UpdateItem` | `table/<env>-main` only | LeadingKeys `[RATE#*]` + `Null = false` |
| `HmacKey` | `ssm:GetParameter` | `parameter/truffe-pet-health/<env>/api/email-hmac-key` (the root of the rate-limit subject hash). No `cursor-hmac-key`: the route has no cursor | none |

- The session guard reads `GetItem USER#<sub>/PROFILE`, the ownership check reads `PET#<id>/META`, and AP-94 reads `IDENT`, `PASSPORT#`, `REC#` (LSI2) and `PROFILE`. All of these fall under `ReportsRead`.
- `UpdateItem` is granted only on `RATE#`. `PutItem`, `DeleteItem`, `BatchWriteItem` and `ConditionCheckItem` are not granted. The role gets no S3, KMS, Cognito, Bedrock, SES, audit table, GSI1 or GSI2, and no leading key for `IMPORT#*`, `CONFIG#*` or `METRICS#*`.
- **F-1 (high, CL-05 "IAM-enforced")**: GSI1 uses an **ALL** projection (`tables.ts`). Every Import `META` is indexed there with `GSI1PK = USER#<sub>` and `GSI1SK = IMPORT#…` (`keys.ts`). A GSI1 grant with LeadingKeys `USER#*` would therefore return import items and void the "no `IMPORT#*`" guarantee. So: **no GSI1 on `api-reports`**. T012 must not reuse the 005 helper `records/health-status.ts readActiveDoseSeries` (GSI1 `RSER#`). It must read the courses from the pet partition instead (base table or LSI2), and it must take the primary vet from the pet `META` (`primaryVetContactId`), not from `contacts/repository.ts listPetPrimaries` (GSI1).
- T030 adds 2 synth assertions: no statement of the role contains `IMPORT#` or `index/GSI`, and no statement uses `index/*`.

## 2. `metrics-aggregator` role (new): design for T030

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| (CDK `DynamoEventSource` grant) | `dynamodb:DescribeStream`, `GetRecords`, `GetShardIterator`; `dynamodb:ListStreams` | main table stream ARN; `*` for `ListStreams` | none |
| `MetricsWrites` | `dynamodb:UpdateItem`, `GetItem` | `table/<env>-main` only (no index: `MetricAggregate` and `COUNTERS` have no index keys, data-model §7) | LeadingKeys `[METRICS#*, USER#*]` + `Null = false` |
| (CDK `SqsOnFailureDestination` grant) | `sqs:SendMessage`, `GetQueueAttributes`, `GetQueueUrl` | `truffe-pet-health-<env>-metrics-aggregation-failed` only | none |

- The role writes only with `UpdateItem ADD/SET`. The markers and `collectedFrom` are conditional updates, and a failed condition needs no extra permission. It reads only `GetItem USER#<sub>/COUNTERS` (AP-92). It needs no `PutItem`, `DeleteItem`, `Query` or index access, and no S3, KMS, Cognito, Bedrock, SES or `cloudwatch:PutMetricData` (the Global rules forbid metrics).
- The stream on-failure message uses the **function role**, and it holds batch metadata only (shard and sequence range), no image.
- T030 adds 3 synth assertions: the `AWS::Lambda::EventSourceMapping` `DependsOn` the role's default policy (010 pattern); it has exactly the 2 filters of data-model §4; and the queue has no consumer.
- There are no reserved or provisioned concurrency settings and no alarm.

## 3. Changed roles (current statements in the code and in `infra/cdk.out`)

| Role | Needed by 011 | Current statement | Change (T030) |
|---|---|---|---|
| `api-admin` | AP-43/89/90: `Query METRICS#<m>`, `Query METRICS#ALL`, `GetItem METRICS#META/COLLECTION`; `GetItem AISPEND#<m>/TOTAL` | One statement: `GetItem`, `Query`, `UpdateItem`, `PutItem` on the table with LeadingKeys `USER#*, DELETION#*, RATE#*, CONFIG#*, AISPEND#*` | **FU8-04 confirmed**: the only `AISPEND#` access in `services/api/src/admin/**` is `ai-config.ts readSpend` (`GetCommand`). The writers `recordSpend` and `markThresholds` run only in `import-worker`. (1) Remove `AISPEND#*` from `ADMIN_LEADING_KEYS`. (2) Add a new statement `AdminReadOnlyPartitions`: `dynamodb:GetItem`, `Query` on the table ARN only, with LeadingKeys `[AISPEND#*, METRICS#*]` + `Null = false`. Do **not** add `METRICS#*` to the write statement. `CONFIG#*` stays writable (the AI config PUT). Update the comment in `user-metadata.ts:6`. |
| `api-identity` | `UpdateItem METRICS#<m>` after sign-up (CL-12) | `mainTable.grant(GetItem, PutItem, UpdateItem, DeleteItem, Query)` on the table and `index/*`, **no LeadingKeys** | None. Covered as it stands. Adding LeadingKeys to this older, broad grant is out of scope for 011 (it would be a separate hardening item). |
| `api-travel` | `UpdateItem METRICS#<m>` after a quick check | `TravelItems`: LeadingKeys `USER#*, PET#*, RATE#*` (8 actions); `TravelRules` read-only | Add a new statement `TravelMetrics`: `dynamodb:UpdateItem` on the table ARN only, with LeadingKeys `[METRICS#*]` + `Null = false`. Do **not** add `METRICS#*` to `TRAVEL_API_LEADING_KEYS`, which would allow `Put`, `Delete` and `BatchWrite` on metrics. |
| `account-jobs` | AP-93 `Query GSI2 DOCDELETE`. The 006 delete path: `UpdateItem`/`DeleteItem` on `DOC#`, `PDOC#`, link pairs, `HealthRecord.docLinkCount` and `COUNTERS` (transactions = per-item actions, no `ConditionCheck`); base `Query` of `LINK#DOC#`; S3 `DeleteObjects` of `uploads/<sub>/docs/<id>`, `vault/<sub>/<id>/{original,thumb.webp,pages/n.webp}` | DynamoDB: `Query`, `GetItem`, `UpdateItem`, `PutItem`, `DeleteItem` on the table **and `index/*`** (synth), no LeadingKeys. **No S3 statement at all.** | **F-2 (high)**: add `s3:DeleteObject` on `documentsBucket.arnForObjects('vault/*')` and `arnForObjects('uploads/*/docs/*')`, the same 2 ARNs as `api-documents`. S3 authorises `DeleteObjects` per key as `s3:DeleteObject`. The bucket gets no version id, no `DeleteObjectVersion`, no KMS and no `ListBucket`. The bucket policy (scan gate) does not restrict deletes. If the reconciler also calls `getOwnedDocument` or `loadOwnedPet`, those are `GetItem`, which is already granted. T018 must confirm that the reconciler needs nothing beyond this. |
| `api-documents` | Sets and clears the `DOCDELETE` GSI2 keys in the same `UpdateItem` | Table + LSI1 (7 actions) | None. Writing index key attributes only needs permission on the base table. |
| `doc-processor` | `document_rejected` `NotificationEntry` with the TTL attribute (`USER#` partition) | `PutItem`, `UpdateItem`, … on the table, no LeadingKeys | None |
| `trip-reevaluator` | CL-27c `TripOwnerMismatch` guard (code only) | unchanged | None |

## 4. CFN execution policies (dev and prod)

| Need | Statement | Result |
|---|---|---|
| 2 `AWS::Lambda::Function`, code from the asset bucket (pdfkit `node_modules` and fonts inside the zip) | part 1 `lambda:*` on `function:truffe-pet-health-<env>-*` / `TruffePetHealth-<Env>-*`; part 1 read of `cdk-tph<env>-assets-*` | allowed, no change |
| `AWS::Lambda::EventSourceMapping` with `FilterCriteria`, `DestinationConfig` | part 1 `LambdaEventSourceMappingCreate` (`ArnLike lambda:FunctionArn`) + `LambdaEventSourceMappingManage` | allowed. The first stream mapping was already deployed in 010. |
| `AWS::SQS::Queue` + `QueuePolicy` (`enforceSSL`) for `metrics-aggregation-failed` | part 2 `sqs:*Queue*` on `truffe-pet-health-<env>-*` | allowed |
| 2 log groups (30 days), route, integration, `AWS::Lambda::Permission` | part 2 `LogGroupsOfEnv`, part 3 HTTP API, part 1 Lambda | allowed |
| 2 roles + inline policies with the boundary | part 4 (`iam:CreateRole`/`PutRolePolicy` with the `iam:PermissionsBoundary` condition) | allowed |
| Logs Insights widgets on the existing dashboard | part 2 `AlarmsAndDashboardsOfEnv` (`cloudwatch:PutDashboard`) | allowed |

The CFN execution policies need no new permission for `nodeModules` bundling. The bundling happens locally or in CI, and the asset is published by the `cdk-tph<env>-file-publishing` role, which the deploy policy already allows.

## 5. Maintainer policies: triage statement (for T033)

Queues today: `pets-failed`, `imports-failed`, `notifications-failed`, `export-failed`, `trip-reevaluation-failed` and, new in 011, `metrics-aggregation-failed`. The operator's `FailureQueueTriageBothEnvs` (`Receive`, `Delete`, `GetQueueAttributes` on `truffe-pet-health-*-*s-failed`) matches only the first 3. Runbook §20.4 already tells operators to run `receive-message` on `export-failed` (R-17), but the policy does not allow it.

**Proposed edit (operator only):**
```json
{"Sid":"FailureQueueTriageBothEnvs","Effect":"Allow",
 "Action":["sqs:ReceiveMessage","sqs:ChangeMessageVisibility","sqs:DeleteMessage"],
 "Resource":"arn:aws:sqs:eu-west-1:<AWS_ACCOUNT_ID>:truffe-pet-health-*-*-failed"}
```
- The statement matches all 6 queues in both envs, and no other queue (the DLQs end in `-dlq`). `GetQueueAttributes` is dropped because read-only (always attached with operator) already grants it on `*`. `ChangeMessageVisibility` is added as the plan asks.
- Sizes: operator 5,874 → **5,878** / 6,144. Merged readonly + operator inline = 10,073 → **10,077** / 10,240.
- **Read-only peek is not added**: a dev-only `ReceiveMessage`/`ChangeMessageVisibility` statement costs 188 characters, which would push the merged inline policy to 10,265 (over 10,240). Admin already has `sqs:*` on `truffe-pet-health-*`. If the owner wants read-only triage, about 30 characters must first be compacted elsewhere.
- A separate dev statement and prod statement would cost about 200 characters and would not fit either. The single statement keeps the current both-envs model. The prod queues hold ids only (`sub`, `exportId`, `petId`, or shard metadata), the same class of data as the prod `pets-failed` access that already exists.
- Runbook §20.4 mentions `aws sqs purge-queue`, but `sqs:PurgeQueue` is not granted. T033 either changes the runbook to `delete-message` only (preferred) or adds `sqs:PurgeQueue` (+18 characters, still fits).
- **Apply**: maintainer policies are account-wide, not per env, so `--envs dev` does not scope them. When the orchestrator applies dev, it must **not** pass `--with-maintainer-roles`. The operator update is part of the owner's **OA-1** (`apply-iam.sh --with-maintainer-roles`, after Access Analyzer).

## 6. Offline expectations (T033 verifies them with `simulate-custom-policy` on the synthesised roles)

| # | Principal | Action | Resource / context | Expected |
|---|---|---|---|---|
| 1 | api-reports | `dynamodb:Query` | `main`, LeadingKeys `IMPORT#…` | implicitDeny (identity) |
| 2 | api-reports | `dynamodb:Query` | `main/index/GSI1`, LeadingKeys `USER#…` | implicitDeny (identity, F-1) |
| 3 | api-reports | `dynamodb:Query` | `main/index/LSI2`, LeadingKeys `PET#…` | allowed |
| 4 | api-reports | `dynamodb:UpdateItem` | `main`, LeadingKeys `RATE#…` | allowed |
| 5 | api-reports | `dynamodb:UpdateItem` / `PutItem` | `main`, LeadingKeys `PET#…` | implicitDeny |
| 6 | api-reports | `s3:GetObject` | documents `vault/*` | implicitDeny |
| 7 | metrics-aggregator | `dynamodb:UpdateItem` | `main`, LeadingKeys `METRICS#2027-01` | allowed |
| 8 | metrics-aggregator | `dynamodb:PutItem` | `main`, LeadingKeys `METRICS#…` | implicitDeny |
| 9 | metrics-aggregator | `dynamodb:GetRecords` | `main/stream/…` | allowed |
| 10 | metrics-aggregator | `sqs:SendMessage` | `…-dev-metrics-aggregation-failed` | allowed |
| 11 | metrics-aggregator | `sqs:SendMessage` | `…-prod-metrics-aggregation-failed` | explicitDeny (boundary `DenyOtherEnv`) |
| 12 | api-admin | `dynamodb:Query` | `main`, LeadingKeys `METRICS#2027-01` | allowed |
| 13 | api-admin | `dynamodb:UpdateItem` | `main`, LeadingKeys `AISPEND#…` / `METRICS#…` | implicitDeny (after FU8-04) |
| 14 | api-travel | `dynamodb:UpdateItem` | `main`, LeadingKeys `METRICS#…` | allowed |
| 15 | api-travel | `dynamodb:DeleteItem` | `main`, LeadingKeys `METRICS#…` | implicitDeny |
| 16 | account-jobs | `dynamodb:Query` | `main/index/GSI2` | allowed (today) |
| 17 | account-jobs | `s3:DeleteObject` | documents `vault/<sub>/<id>/original` | implicitDeny today → allowed after F-2 |
| 18 | any new role | `dynamodb:Scan` | `main` | explicitDeny (boundary) |
| 19 | operator (after §5) | `sqs:ReceiveMessage` | `…-dev-export-failed`, `…-dev-metrics-aggregation-failed` | allowed |
| 20 | operator (after §5) | `sqs:ReceiveMessage` | `…-dev-av-scan-queue` | implicitDeny |

## 7. Actions for the next tasks

- **T030 (CDK)**: build §1 and §2 with a CDK test for each statement; change `api-admin` (new read-only statement, `AISPEND#*` removed from the write statement) and add `TravelMetrics` to `api-travel`; add `s3:DeleteObject` to `account-jobs` (F-2); add the assertions "no `IMPORT#`, no `index/GSI*`, no `index/*` on `api-reports`" and "mapping DependsOn the policy".
- **T012 (code)**: avoid every GSI1 helper (F-1). If you reuse `listContactItems`, tell T030 to grant LSI1.
- **T018 (code)**: the reconciler's 006 delete path needs only the actions listed in §3. Report anything else under "Grants needed".
- **T033**: apply the §5 operator edit and update the README (size table, changelog, the operator description in "Files"); compare the new synth with this file; state that the orchestrator's dev apply needs **no** `apply-iam.sh` run unless the boundary or CFN changed (none expected), and that the operator change is OA-1 (owner, `--with-maintainer-roles`); fix the README size note (the 010 figure of 6,142 was measured before rendering); give the owner the Access Analyzer commands.
