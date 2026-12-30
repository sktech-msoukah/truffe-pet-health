# IAM pre-check: 009-rabies-rules-engine (T008)

Date: 2026-12-29 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-014 (FR-168, FR-200 to FR-205, FR-152 to FR-155)

Inputs read: tasks.md T008/T035/T037, plan.md "Lambda functions", "EventBridge Scheduler (CD-1)" and "IAM impact", data-model.md §3 (transactions, IAM line) and §4 (AP-12, AP-61 to AP-72), spec.md CL-16/CL-23/CL-25, `iam/cdk/*`, `iam/maintainers/*`, `iam/github-actions/*`, `iam/README.md`, `iam/apply-iam.sh`, `infra/lib/stacks/api-stack.ts` (api-records, api-reminders, api-admin F-02), `infra/lib/constructs/{reminders,account}.ts` (schedule role patterns), `services/api/src/platform/{secrets,rate-limit-deps}.ts`, `services/api/src/platform/middleware/{staff-guard,session-guard,rate-limit}.ts`, `services/api/src/notifications/write.ts`, `services/api/src/reminders/dashboard.ts`, `docs/quality/008-ai-governance-feedback/iam-precheck.md` (template).

## Verdict

| Item | Result |
|---|---|
| Permissions boundary (dev, prod) | **Changed: one action.** `cognito-idp:ListUsersInGroup` is **not** allowed today (no `Admin*` pattern matches it; the live dev boundary v6, identical to the repo before the change, gives `implicitDeny`). Added to the existing `CognitoAdmin` statement in both files (same `userpool/*` resource and `aws:ResourceTag/Environment = <env>` condition). Sizes: dev 6,023 to **6,054** (90 left), prod 5,988 to **6,019** (125 left) |
| CFN execution policies (4 parts × 2 envs) | **Unchanged** (section 5) |
| Maintainer policies | **Unchanged.** The optional operator `lambda:InvokeFunction` on `*-dev-rules-staleness-job` is **not** added (section 6) |
| GitHub deploy and trust policies | Unchanged (no new stack, bucket or distribution) |
| `api-records` | No IAM change (section 3) |
| `api-reminders` | **CDK grant change needed (not a JSON change)**: its main-table statement lacks `index/LSI2`, which the dashboard rabies slots need (AP-62 runs AP-12 on LSI2). Finding F-3 |
| `apply-iam.sh` | **Needed**: dev before the first 009 dev deploy (`--envs dev`); prod before the first 009 prod deploy (`--envs prod`, owner) |
| Access Analyzer `validate-policy` | 0 findings on: draft `api-rules`, draft `rules-staleness-job`, draft schedule role policy, draft schedule trust policy (`AWS::IAM::AssumeRolePolicyDocument`), rendered boundaries dev and prod (with the change) |
| Policy simulation | **51 / 51** as expected (section 4), with the repo dev boundary (and one row against the live v6 boundary) |

## 1. `api-rules` role (new): design for T035

Role-scoped statements on exact ARNs; env boundary (AppFunction default). Use `addToRolePolicy`, **not** `table.grant*Data` (adds `index/*`, `BatchWriteItem`, `ConditionCheckItem`, no LeadingKeys).

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| `RulesAndRateItems` | `dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query` | `table/truffe-pet-health-<env>-main` (table ARN only, **no** `index/*`) | `ForAllValues:StringLike dynamodb:LeadingKeys = [RULES#*, RATE#*]` + `Null dynamodb:LeadingKeys = false` |
| `UserProfileRead` | `dynamodb:GetItem` | same table ARN | `ForAllValues:StringLike dynamodb:LeadingKeys = [USER#*]` + `Null = false` |
| `AuditAppend` | `dynamodb:PutItem` | `table/truffe-pet-health-<env>-audit` (table ARN, no index, no `Query`) | none |
| `StaffGuard` | `cognito-idp:AdminGetUser`, `cognito-idp:AdminListGroupsForUser` | the user pool ARN | none |
| `RateLimitKey` | `ssm:GetParameter` | `parameter/truffe-pet-health/<env>/api/email-hmac-key` only | none |

Coverage of the code paths:

| Access | Partition / table | Statement |
|---|---|---|
| session guard `GetItem PROFILE` (002), editor display name for `updatedByName`/`publishedByName`/verification (CL-22) | `USER#<sub>` | `UserProfileRead` |
| catalogue, `VER#`, `VERIFY#`, `RUN#` reads and writes; draft discard `Delete VER#`; `Query begins_with VER#`/`VERIFY#` | `RULES#eu-internal` | `RulesAndRateItems` |
| rate-limit windows (`UpdateItem ... ADD`, `initRateLimitDeps()`) | `RATE#<scope>#<hash>` | `RulesAndRateItems` + `RateLimitKey` (HMAC root) |
| the 5 transactions of data-model §3 (draft create, update, discard, publication, verification) and the run audit | main `Put`/`Update`/`Delete` on `RULES#`; audit `Put` | per-item actions; there is no `dynamodb:TransactWriteItems` IAM action. Data-model §3 uses **no** `ConditionCheck` item, so `ConditionCheckItem` is not granted (if T021 to T023 add one, add `dynamodb:ConditionCheckItem` to `RulesAndRateItems` only, and say so in T037) |
| staff guard live check | Cognito | `StaffGuard` |

Not granted, on purpose: `BatchGetItem`, `BatchWriteItem`, `ConditionCheckItem`, `Scan` (boundary deny anyway), any index, audit `Query`/`UpdateItem`, writes on `USER#*`, `cursor-hmac-key` (no signed cursor in 009), S3, KMS, Bedrock, SES, `ListUsersInGroup`, `lambda:InvokeFunction`. Effect of the split: `PutItem`/`UpdateItem`/`Query` on `USER#*` are `implicitDeny` (simulated), so the role can only read a user's items by key, never write them, and pet partitions (`PET#*`), `CONFIG#*`, `IMPORT#*` are denied: staff never reach pet data through this role (CL-25).

The public route `GET /v1/public/rules` runs in the same function: it needs only `GetItem RULES#` (catalogue + content), already in `RulesAndRateItems`.

CDK sketch (`infra/lib/constructs/rules.ts`):

```ts
export const RULES_API_LEADING_KEYS = ['RULES#*', 'RATE#*'] as const;
export const RULES_API_MAIN_ACTIONS = ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem',
  'dynamodb:DeleteItem', 'dynamodb:Query'] as const;
export const RULES_API_USER_LEADING_KEYS = ['USER#*'] as const;
export const RULES_JOB_RULES_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query'] as const;
export const RULES_JOB_NOTIFICATION_ACTIONS = ['dynamodb:PutItem', 'dynamodb:UpdateItem'] as const;
const leading = (keys: readonly string[]) => ({
  'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
  Null: { 'dynamodb:LeadingKeys': 'false' },
});
// api-rules: RulesAndRateItems  [mainTable.tableArn], leading(RULES_API_LEADING_KEYS)
//            UserProfileRead    ['dynamodb:GetItem'] on [mainTable.tableArn], leading(RULES_API_USER_LEADING_KEYS)
//            AuditAppend        ['dynamodb:PutItem'] on [auditTable.tableArn]
//            StaffGuard         ['cognito-idp:AdminGetUser','cognito-idp:AdminListGroupsForUser'] on [userPool.userPoolArn]
//            RateLimitKey       ['ssm:GetParameter'] on [ssmArn(ssmPath(config,'api','email-hmac-key'))]
// job:       RulesRead          RULES_JOB_RULES_ACTIONS on [mainTable.tableArn], leading(['RULES#*'])
//            NotificationWrite  RULES_JOB_NOTIFICATION_ACTIONS on [mainTable.tableArn], leading(['USER#*'])
//            ListRulesEditors   ['cognito-idp:ListUsersInGroup'] on [userPool.userPoolArn]
```

Env: `MAIN_TABLE_NAME`, `AUDIT_TABLE_NAME`, `USER_POOL_ID` (staff guard), `RULES_PACK_ID`.

## 2. `rules-staleness-job` role (new) and the boundary change

| Sid (suggested) | Actions | Resource | Condition |
|---|---|---|---|
| `RulesRead` | `dynamodb:GetItem`, `dynamodb:Query` | main table ARN only | LeadingKeys `[RULES#*]` + `Null = false` |
| `NotificationWrite` | `dynamodb:PutItem`, `dynamodb:UpdateItem` | main table ARN only | LeadingKeys `[USER#*]` + `Null = false` |
| `ListRulesEditors` | `cognito-idp:ListUsersInGroup` | the user pool ARN (exact) | none (the boundary adds `aws:ResourceTag/Environment = <env>`; the dev pool carries `Environment = dev`, checked with `list-tags-for-resource`) |

`writeNotification` (004, `notifications/write.ts`) is one `TransactWriteItems` with a `Put` of `NOTIF` (`attribute_not_exists(PK)`) and an `Update` of `COUNTERS` (conditional on `notificationsReadBefore`): `PutItem` + `UpdateItem` on `USER#<sub>`, no `ConditionCheckItem`, no `GetItem`. No audit, no S3, KMS, SSM, Bedrock, SES, no other Cognito action. Env: `MAIN_TABLE_NAME`, `USER_POOL_ID`, the group name (`rules-editor`), `RULES_PACK_ID`.

**Boundary check.** The `CognitoAdmin` statement held `AdminGetUser`, `AdminUserGlobalSignOut`, `AdminSetUserMFAPreference`, `AdminSetUserPassword`, `Admin*Auth*`, `AdminUpdateUserAttributes`, `Admin*ableUser`, `AdminDeleteUser`, `Admin*Group*`. `ListUsersInGroup` has no `Admin` prefix, so it was denied (simulated `implicitDeny` against the live dev boundary v6). The Service Authorization Reference (fetched 2026-12-29) lists `ListUsersInGroup` with resource `userpool*` and condition key `aws:ResourceTag/${TagKey}`, so it fits the existing statement and its tag condition. **Change applied in the repo** (dev and prod files):

```json
        "cognito-idp:Admin*Group*",
        "cognito-idp:ListUsersInGroup"
```

Explicit action, no wildcard (`List*` would add `ListUsers`, a full-directory read). +31 characters each (dev 90, prod 125 left). Nothing else in the boundary changes.

Residuals (accepted, for T045):
- R-1: `ListUsersInGroup` returns each member's attributes (email included); IAM cannot reduce the response. The code (T024) keeps `sub` only and never logs the response (log-hygiene test). The group is staff only.
- R-2: `NotificationWrite` allows `PutItem`/`UpdateItem` on **any** item of a `USER#*` partition (DynamoDB has no sort-key condition key). Hardening option not taken: `dynamodb:Attributes` allow-lists are brittle with the 004 item shape. The job writes only through `writeNotification`; T045 confirms that no other write path exists in the job module.
- R-3: any boundary-bounded role in the env could now be granted `ListUsersInGroup` by CDK; the roles themselves decide. T037 asserts that only `rules-staleness-job` has it (`api-admin` does not).

## 3. `api-records` and `api-reminders` (changed)

| Role | 009 accesses | Existing grant | Result |
|---|---|---|---|
| `api-records` | rabies route and health-status slot: `GetItem PET#/META`, `PET#/IDENT`, `Query LSI2` (AP-12), `GetItem RULES#eu-internal/CATALOG` + `VER#` (AP-36, EC) | `RECORDS_TABLE_ACTIONS` on main + `LSI1` + `LSI2` + `GSI1`, **no LeadingKeys condition** | **covered**, nothing new (simulated: `GetItem RULES#eu-internal` allowed, `Query LSI2` allowed, `BatchGetItem PET#` allowed). Env `RULES_PACK_ID` only |
| `api-reminders` | dashboard slots (AP-62): `BatchGetItem` of `IDENT` (covered), **`Query LSI2` per pet (AP-12, via `computeRabiesSlots` of T017)**, `GetItem RULES#` (covered) | `REMINDERS_TABLE_ACTIONS` on main + `GSI1` only, no LeadingKeys | **Not fully covered**: `Query` on `index/LSI2` is `implicitDeny` today (simulated). T035 must add `${mainTable.tableArn}/index/${MAIN_INDEX.LSI2}` to the existing `api-reminders` main-table statement (resource list only; no new action, no `index/*`, still no LSI1). Within the boundary `DdbItems` (`table/truffe-pet-health-<env>-*`), so no JSON change |

Without F-3, every dashboard rabies slot would fail with `AccessDeniedException`, be isolated per pet (CL-11) and show `unknown`; unit tests with the in-memory table would not catch it, only the dev acceptance run.

## 4. Policy simulation

`aws iam simulate-custom-policy` (read-only) with the draft role statements, the **repo** dev boundary after the change (`--permissions-boundary-policy-input-list`), `aws:RequestedRegion = eu-west-1`, account 704031302855, the real dev pool id. Context column = `dynamodb:LeadingKeys` or `aws:ResourceTag/Environment`. The `api-records`/`api-reminders` rows use the statements of `api-stack.ts` as they are today ("current") and with F-3 ("009, + LSI2").

| Role | Action | Resource | Context | Expected | Decision | |
|---|---|---|---|---|---|---|
| api-rules | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-rules | `dynamodb:PutItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-rules | `dynamodb:DeleteItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-rules | `dynamodb:Query` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-rules | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-main | RATE#rules#h | allowed | allowed | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | USER#sub | allowed | allowed | PASS |
| api-rules | `dynamodb:PutItem` | table/truffe-pet-health-dev-main | USER#sub | denied | implicitDeny | PASS |
| api-rules | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-main | USER#sub | denied | implicitDeny | PASS |
| api-rules | `dynamodb:Query` | table/truffe-pet-health-dev-main | USER#sub | denied | implicitDeny | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | PET#01J | denied | implicitDeny | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | CONFIG#ai | denied | implicitDeny | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | (no leading key) | denied | implicitDeny | PASS |
| api-rules | `dynamodb:Query` | table/truffe-pet-health-dev-main/index/LSI1 | RULES#eu-internal | denied | implicitDeny | PASS |
| api-rules | `dynamodb:Scan` | table/truffe-pet-health-dev-main | - | denied | explicitDeny (boundary `DenyScan`) | PASS |
| api-rules | `dynamodb:PutItem` | table/truffe-pet-health-dev-audit | - | allowed | allowed | PASS |
| api-rules | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-audit | - | denied | explicitDeny (boundary `AuditAppendOnly`) | PASS |
| api-rules | `dynamodb:DeleteItem` | table/truffe-pet-health-dev-audit | - | denied | explicitDeny | PASS |
| api-rules | `dynamodb:Query` | table/truffe-pet-health-dev-audit | - | denied | implicitDeny | PASS |
| api-rules | `cognito-idp:AdminGetUser` | userpool/eu-west-1_eyRtHfpoO | dev | allowed | allowed | PASS |
| api-rules | `cognito-idp:AdminListGroupsForUser` | userpool/eu-west-1_eyRtHfpoO | dev | allowed | allowed | PASS |
| api-rules | `cognito-idp:ListUsersInGroup` | userpool/eu-west-1_eyRtHfpoO | dev | denied | implicitDeny | PASS |
| api-rules | `ssm:GetParameter` | parameter/truffe-pet-health/dev/api/email-hmac-key | - | allowed | allowed | PASS |
| api-rules | `ssm:GetParameter` | parameter/truffe-pet-health/dev/api/cursor-hmac-key | - | denied | implicitDeny | PASS |
| api-rules | `s3:GetObject` | truffe-pet-health-dev-documents-704031302855/vault/x | - | denied | implicitDeny | PASS |
| api-rules | `bedrock:InvokeModel` | inference-profile/eu.amazon.nova-lite-v1:0 | - | denied | implicitDeny | PASS |
| api-rules | `ses:SendEmail` | identity/example.com | - | denied | implicitDeny | PASS |
| api-rules | `dynamodb:GetItem` | table/truffe-pet-health-prod-main | RULES#eu-internal | denied | explicitDeny (boundary `DenyOtherEnv`) | PASS |
| job | `cognito-idp:ListUsersInGroup` | userpool/eu-west-1_eyRtHfpoO | dev | allowed | allowed | PASS |
| job (live v6 boundary) | `cognito-idp:ListUsersInGroup` | userpool/eu-west-1_eyRtHfpoO | dev | denied | implicitDeny | PASS |
| job | `cognito-idp:AdminGetUser` | userpool/eu-west-1_eyRtHfpoO | dev | denied | implicitDeny | PASS |
| job | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| job | `dynamodb:Query` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| job | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | denied | implicitDeny | PASS |
| job | `dynamodb:PutItem` | table/truffe-pet-health-dev-main | USER#sub | allowed | allowed | PASS |
| job | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-main | USER#sub | allowed | allowed | PASS |
| job | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | USER#sub | denied | implicitDeny | PASS |
| job | `dynamodb:DeleteItem` | table/truffe-pet-health-dev-main | USER#sub | denied | implicitDeny | PASS |
| job | `dynamodb:PutItem` | table/truffe-pet-health-dev-main | PET#01J | denied | implicitDeny | PASS |
| job | `dynamodb:PutItem` | table/truffe-pet-health-dev-audit | - | denied | implicitDeny | PASS |
| job | `dynamodb:UpdateItem` | table/truffe-pet-health-dev-audit | - | denied | explicitDeny (boundary `AuditAppendOnly`) | PASS |
| schedule role | `lambda:InvokeFunction` | function:truffe-pet-health-dev-rules-staleness-job | - | allowed | allowed | PASS |
| schedule role | `lambda:InvokeFunction` | function:truffe-pet-health-dev-account-jobs | - | denied | implicitDeny | PASS |
| api-records (unchanged) | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-records (unchanged) | `dynamodb:Query` | table/truffe-pet-health-dev-main/index/LSI2 | PET#01J | allowed | allowed | PASS |
| api-records (unchanged) | `dynamodb:BatchGetItem` | table/truffe-pet-health-dev-main | PET#01J | allowed | allowed | PASS |
| api-reminders (current) | `dynamodb:GetItem` | table/truffe-pet-health-dev-main | RULES#eu-internal | allowed | allowed | PASS |
| api-reminders (current) | `dynamodb:BatchGetItem` | table/truffe-pet-health-dev-main | PET#01J | allowed | allowed | PASS |
| api-reminders (current) | `dynamodb:Query` | table/truffe-pet-health-dev-main/index/LSI2 | PET#01J | denied (shows the gap) | implicitDeny | PASS |
| api-reminders (009, + LSI2) | `dynamodb:Query` | table/truffe-pet-health-dev-main/index/LSI2 | PET#01J | allowed | allowed | PASS |
| api-reminders (009, + LSI2) | `dynamodb:Query` | table/truffe-pet-health-dev-main/index/LSI1 | PET#01J | denied | implicitDeny | PASS |

Result: **51 / 51** as expected. Required by the task: `UpdateItem` on `RULES#eu-internal` allowed; `GetItem` on `PET#…` and `PutItem` on `USER#…` denied for `api-rules`; `UpdateItem` on audit denied (boundary `AuditAppendOnly`, explicit) for both new roles.

## 5. Scheduler execution role (CD-1) and CFN execution policies

Recommended design (the 004 `notification-sweep` pattern, an explicit role rather than the CDK singleton, so T037 and T045 review one role per target):

- Role name `truffe-pet-health-<env>-rules-staleness-schedule-role` (52 characters in prod, under 64).
- Trust: `scheduler.amazonaws.com`, `StringEquals aws:SourceAccount = <account>`, `ArnEquals aws:SourceArn = arn:aws:scheduler:eu-west-1:<account>:schedule-group/truffe-pet-health-<env>-jobs` (confused-deputy guard on the schedule **group** ARN, as in `reminders.ts`). Access Analyzer: 0 findings.
- Policy: `lambda:InvokeFunction` on `function:truffe-pet-health-<env>-rules-staleness-job` (and `:*` if `LambdaInvoke` grants the qualified form). Simulated: allowed on the job, denied on `account-jobs`.
- Boundary: attached by the `PermissionsBoundary.of(app)` aspect and the property override (`infra/lib/app-builder.ts`); the boundary `SfnLambda` statement allows invoke on `function:truffe-pet-health-<env>-*`.
- Schedule: `truffe-pet-health-<env>-rules-staleness` in group `truffe-pet-health-<env>-jobs`, retry 2, `cron(0 6 * * ? *)` Europe/Paris; created only when `rules.stalenessSchedule.enabled`.

CFN execution coverage (no change):

| Resource | Policy statement |
|---|---|
| `AWS::Scheduler::Schedule` `schedule/truffe-pet-health-<env>-jobs/truffe-pet-health-<env>-rules-staleness` | part 2 `scheduler:CreateSchedule/UpdateSchedule/DeleteSchedule/GetSchedule/TagResource` on `schedule/*/truffe-pet-health-<env>-*` |
| Schedule role create + inline policy | part 4 `CreateEnvRolesOnlyWithEnvBoundary` on `role/truffe-pet-health-<env>-*` and `role/TruffePetHealth-<Env>-*` with `iam:PermissionsBoundary` = env boundary |
| `iam:PassRole` of the schedule role at schedule creation | part 4 `PassEnvRolesToAppServices` (same role prefixes, `iam:PassedToService` includes `scheduler.amazonaws.com`) |
| 2 functions `truffe-pet-health-<env>-api-rules`, `-rules-staleness-job` (41 dev / 42 prod characters) + their CDK-named roles | part 1 `lambda:*` on `function:truffe-pet-health-<env>-*`; part 4 role statements |
| 30-day log groups `/aws/lambda/truffe-pet-health-<env>-{api-rules,rules-staleness-job}` | part 2 logs on `/aws/lambda/truffe-pet-health-<env>-*` |
| 10 routes, integrations, the public route without authorizer and its route throttle (stage `RouteSettings`) | part 3 `apigateway:*` on `/apis/*` (same as the earlier throttled and public routes) |
| Lambda permission for API Gateway | part 1 `lambda:*` on the function |
| Logs Insights widget on the existing operator dashboard | part 2 `cloudwatch:PutDashboard` on `dashboard/truffe-pet-health-<env>-*` |

No new resource type (no alarm, metric filter, state machine, queue, ESM, table, index, bucket, key). The deploy policies (assume the bootstrap roles, `DescribeStacks` on `stack/TruffePetHealth-<Env>-*`, web bucket sync, invalidation) are unaffected.

## 6. Maintainer policies

**Unchanged.** Rules items live in `main`; read-only and operator maintainers read dev items only (prod item reads stay denied); audit entries hold ids only. Optional operator `lambda:InvokeFunction` on `truffe-pet-health-dev-rules-staleness-job`: **not added**. Reasons: no operational need (the job is daily and idempotent, CD-2 is OFF, the back office shows the 6- and 12-month lists whatever the job, CL-16); the dev acceptance suite (T042) invokes the job with the orchestrator's admin profile, not a maintainer role; the readonly + operator merged Identity Center inline policy has 167 characters left. If wanted later, append the ARN to the existing `InvokeMaintenanceFunctions` statement (dev only) and re-apply with `--with-maintainer-roles`.

## 7. Owner actions

1. **Dev (orchestrator)**: `bash iam/apply-iam.sh --profile AdministratorAccess-704031302855 --envs dev` before the first 009 dev deploy (only the boundary policy gets a new version; the other dev policies are unchanged). Without it the deploy succeeds but `rules-staleness-job` fails closed with `AccessDeniedException` on `ListUsersInGroup` (the T042 staleness step would fail). Then read back: `aws iam get-policy --policy-arn arn:aws:iam::704031302855:policy/truffe-pet-health-dev-app-permissions-boundary --query Policy.DefaultVersionId` should return **v7**.
2. **Prod (owner only)**: `bash iam/apply-iam.sh --profile <admin-profile> --envs prod` before the first 009 prod deploy. Not done here; no `*-prod-*` resource was read or changed.

## 8. Findings routed

| Id | To | Finding / instruction |
|---|---|---|
| F-1 | T035 (aws-infrastructure-engineer) | `api-rules`: exactly the 5 statements of section 1 via `addToRolePolicy`; export the constants; CDK tests: the two LeadingKeys statements (lists, `Null = false`, table ARN only), audit `PutItem` only on the audit table ARN, Cognito 2 actions on the pool ARN, SSM `email-hmac-key` only; negative assertions: no `index/`, no `s3:`, `kms:`, `bedrock:`, `ses:`, `ListUsersInGroup`, `BatchWriteItem`, `ConditionCheckItem` |
| F-2 | T035 | `rules-staleness-job`: the 3 statements of section 2; schedule with an explicit role per section 5 (name, trust with `aws:SourceAccount` + schedule-group `aws:SourceArn`, invoke on the job only); zero schedule and zero schedule role when the flag is false |
| F-3 | T035 | **`api-reminders` main-table statement += `index/LSI2`** (resource only). Update the existing `api-stack.test.ts` assertion of the `api-reminders` resources. Without it the dashboard rabies slots are always `unknown` on AWS |
| F-4 | T021 to T024 (backend) | Stay inside the grants: `api-rules` never writes `USER#*`, never uses an index, no `ConditionCheck` in the transactions (or ask for `ConditionCheckItem` explicitly); the job keeps `sub` only from `ListUsersInGroup` and never logs the response |
| F-5 | MAIN | Run `apply-iam.sh --envs dev` (section 7) before the 009 dev deploy; flag the prod boundary apply in the PR body |
| F-6 | T037 | After synth: (a) both new roles equal sections 1 and 2; (b) only `rules-staleness-job` has `ListUsersInGroup`; (c) `api-reminders` has `LSI2`; (d) boundary `AuditAppendOnly` present and no role has `UpdateItem`/`DeleteItem` on audit; (e) every new role, including the schedule role, carries the boundary; (f) the live dev boundary is v7 and equals the repo |

## 9. Validation evidence

- Access Analyzer `validate-policy` (eu-west-1): `api-rules` draft 0, `rules-staleness-job` draft 0, schedule role policy 0, schedule trust (`AWS::IAM::AssumeRolePolicyDocument`) 0, `app-permissions-boundary-dev.json` rendered 0, `app-permissions-boundary-prod.json` rendered (local file) 0.
- JSON checks: both boundaries parse, `"Version": "2012-10-17"`, unique `Sid`s; rendered sizes dev 6,054 / prod 6,019 of 6,144.
- Live dev boundary read back: default **v6** (2026-12-29), identical to the repo file before the change (so the 007 carried-over Bedrock item is closed for dev).
- `cognito-idp list-tags-for-resource` on the dev pool: `Environment = dev`.
- No AWS write, no Bedrock call, no prod resource read; nothing applied.
