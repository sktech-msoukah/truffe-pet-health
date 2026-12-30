# IAM reconciliation after synth: 009-rabies-rules-engine (T037)

Date: 2026-12-30 · Executor: aws-iam-security-engineer · Requirements: NFR-013, NFR-014 (FR-153, FR-154, FR-205) · Pre-check: [iam-precheck.md](iam-precheck.md) (T008), item F-6

Inputs: fresh `npx cdk synth -c env=dev` and `npx cdk synth -c env=prod -c allowNoDomain=true` from `infra/` (2026-12-30, after T035; output in the session scratchpad, both "Successfully synthesized", only the 3 expected config warnings: dummy account, no alarm email, no fallback sender). Every `AWS::IAM::Role` and `AWS::IAM::Policy` in the 8 dev and 8 prod stacks was extracted with intrinsics resolved (account 704031302855, eu-west-1). Code read: `infra/lib/constructs/rules.ts`, the `infra/lib/stacks/api-stack.ts` diff (api-records rabies route, api-reminders `RULES_PACK_ID` + `index/LSI2`, stage throttle), the `infra/lib/nag-suppressions.ts` diff (APIG4/COG4 on `GetV1PublicRules`; IAM5 `<RulesJobFunction.Arn>:*`), the `infra/lib/stacks/observability-stack.ts` diff (one Logs Insights widget), `services/api/src/rules/**` (SDK calls), `services/api/src/notifications/write.ts`, `services/api/src/platform/middleware/{staff-guard,session-guard}.ts`, `iam/*`.

## Verdict

**PASS. No IAM gap. No `iam/*.json` change and no `iam/README.md` change for T037. The owner does not need to run `apply-iam.sh` for dev again** (the T008 boundary change is already live as dev v7, applied by the orchestrator on 2026-12-29). **Prod: still open (owner).** Run `bash iam/apply-iam.sh --profile <admin-profile> --envs prod` before the first 009 prod deploy. Without it, `rules-staleness-job` fails closed with `AccessDeniedException` on `ListUsersInGroup` in prod. Nothing else in prod is affected.

| F-6 item / check | Result |
|---|---|
| (a) `api-rules` equals iam-precheck section 1 | **Equal**, dev and prod, compared statement by statement with the T008 draft (order-insensitive): `RulesAndRateItems` (Get/Put/Update/Delete/Query, table ARN only, `ForAllValues:StringLike LeadingKeys [RULES#*, RATE#*]` + `Null = false`), `UserProfileRead` (GetItem, `USER#*` + `Null`), `AuditAppend` (PutItem, audit table ARN), `StaffGuard` (AdminGetUser, AdminListGroupsForUser, pool ARN), `RateLimitKey` (`email-hmac-key` only). Plus the AppFunction X-Ray statement and `AWSLambdaBasicExecutionRole` |
| (a) `rules-staleness-job` equals section 2 | **Equal**: `RulesRead` (GetItem, Query, `RULES#*` + `Null`), `NotificationWrite` (PutItem, UpdateItem, `USER#*` + `Null`), `ListRulesEditors` (`cognito-idp:ListUsersInGroup` on the exact pool ARN). Plus X-Ray and the basic execution policy |
| `api-rules` has no Batch*, Scan or index access | **Confirmed.** No `BatchGetItem`, `BatchWriteItem`, `ConditionCheckItem` or `Scan`, and no `index/` resource. Simulated: BatchGet, BatchWrite, ConditionCheck and Query on LSI1, LSI2 and GSI1 are `ImplicitlyDenied`; Scan is `ExplicitlyDenied` (boundary `DenyScan`). Code check: the `api-rules` bundle (`rules/handler.ts` and its routes) sends only Get, Query and TransactWrite with Put, Update and Delete entries. The `ConditionCheck` hits in `rules/*.ts` are all `ReturnValuesOnConditionCheckFailure`, not ConditionCheck entries. `rabies-facts.ts` (BatchGet and LSI2 Query) is imported only by `records/*` and `reminders/dashboard.ts`, not by `rules/handler.ts` |
| (b) `ListUsersInGroup` only on the job role | **Confirmed**, by a script over all 41 dev and 38 prod roles: the only holder is `TruffePetHealth-<Env>-Api/RulesJobFunctionServiceRole…`. `api-admin`, `api-rules` and `api-feedback` do not have it (simulated `ImplicitlyDenied` for `api-rules`). The job also has no `ListUsers` or `AdminGetUser` |
| Job `TransactWriteItems` authorised by Put/Update on `USER#*` | **Confirmed.** `writeNotification` / `writeNotifications` (004) send one `TransactWriteItems` with `Put NOTIF` (`attribute_not_exists(PK)`) and `Update COUNTERS`, both on `USER#<sub>`, with no ConditionCheck entry. There is no `dynamodb:TransactWriteItems` IAM action: DynamoDB authorises each entry with its item action. Simulated: `PutItem` and `UpdateItem` on `USER#sub` are `Allowed`. `GetItem`, `DeleteItem`, `ConditionCheckItem` and `BatchWriteItem` on `USER#sub`, and `PutItem` on `PET#` and `RULES#`, are denied |
| (c) `api-reminders` has `LSI2` (F-3) | **Yes**: main table + `index/GSI1` + `index/LSI2`, no `LSI1`, no `index/*`. Simulated: Query on LSI2 `Allowed`, Query on LSI1 `ImplicitlyDenied`. `api-records`: no IAM change (env `RULES_PACK_ID` and the new JWT route `GET /v1/pets/{petId}/rabies-status` only) |
| (d) Audit-table deny | Boundary `AuditAppendOnly` unchanged. **No** role in either env has `UpdateItem`, `DeleteItem` or `BatchWriteItem` on the audit ARN (script over all roles). Simulated `ExplicitlyDenied` for `api-rules`, the job and `api-reminders` |
| (e) Boundary on every role | **41 / 41** dev roles carry `truffe-pet-health-dev-app-permissions-boundary` and **38 / 38** prod roles carry `truffe-pet-health-prod-app-permissions-boundary`. That is 008 (38 / 35) plus the 3 new roles in each env. The schedule role is included |
| Schedule role (CD-1) | Name `truffe-pet-health-<env>-rules-staleness-schedule-role`. Trust: `scheduler.amazonaws.com` with `StringEquals aws:SourceAccount = 704031302855` and `aws:SourceArn = …:schedule-group/truffe-pet-health-<env>-jobs`, the same pattern as the 004 `notification-sweep-schedule-role`. Policy: `lambda:InvokeFunction` on the job ARN and `<arn>:*` (the Scheduler target form, IAM5 suppression justified). Simulated: invoke on the job and on `:$LATEST` `Allowed`; on `account-jobs` and `api-rules` `ImplicitlyDenied` |
| `ALLOW_CLOCK_OVERRIDE` | **Absent from every prod template** (grep over the 8 prod stacks: 0 hits). The prod job's env is exactly `MAIN_TABLE_NAME`, `USER_POOL_ID`, `RULES_EDITOR_GROUP`, `RULES_PACK_ID` plus the AppFunction defaults. In dev it is `"true"` on the job only (not on `api-rules`; the other dev hits are the pre-existing Workflows jobs). The config schema refuses `allowClockOverride = true` for prod |
| (f) Live dev boundary v7 | **Not re-read**: the AWS SSO token of `AdministratorAccess-704031302855` had expired. The orchestrator notes record that `apply-iam.sh --envs dev` ran on 2026-12-29 (v7). The repo boundary has not changed since that commit (`git diff 696d38d HEAD -- iam` is empty and the working tree is clean under `iam/`). So live v7 should equal the repo, but this run did not re-check it |
| Dev and prod parity | After env normalisation, the 5 relevant role policies and trusts are identical in dev and prod. Prod simulation decisions are identical to dev |
| Boundary sizes | Unchanged since T008: dev 6,054 and prod 6,019 rendered characters (limit 6,144) |
| CFN execution policies | Cover every 009 resource (section 3). No new resource type in either assembly |
| Deploy, trust and maintainer policies | Unchanged and sufficient (section 4) |
| Access Analyzer `validate-policy` | **Skipped**: SSO token expired. The T008 drafts got 0 findings, and the synthesized statements equal those drafts. Re-run commands are in section 6 |
| Policy simulation | Run **offline** (the AWS simulator needs the expired token) with `@cloud-copilot/iam-simulate` 0.1.173 on the **synthesized** policies plus the **repo** boundary: dev **65 / 65**, prod **65 / 65**; CFN execution dev **29 / 29**, prod **29 / 29**. Every row shared with the T008 AWS `simulate-custom-policy` table gives the same decision, which cross-checks the offline engine |

## 1. Synthesized roles (dev; prod identical after env normalisation)

| Role | 009 IAM delta | Matches T008 |
|---|---|---|
| `api-rules` (new, CDK-named `TruffePetHealth-<Env>-Api-RulesFunctionServiceRole…`) | 5 Sids of section 1, built with `addToRolePolicy`, no `grant*`. 1,293 characters | yes |
| `rules-staleness-job` (new, `…RulesJobFunctionServiceRole…`) | 3 Sids of section 2. 889 characters | yes |
| `truffe-pet-health-<env>-rules-staleness-schedule-role` (new) | Invoke on the job only. Trust as section 5. One cosmetic difference from the draft: `aws:SourceArn` is under `StringEquals` instead of `ArnEquals`. For an exact ARN with no wildcard the two give the same result, and 004 `notification-sweep-schedule-role` uses the same form | yes (equivalent) |
| `api-records` | **No IAM delta** (statement unchanged: main + GSI1 + LSI1 + LSI2, no LeadingKeys; it already reaches `RULES#eu-internal`) | yes |
| `api-reminders` | `index/LSI2` added to the main-table statement (F-3); nothing else | yes |

Lambda permissions: all 9 `AWS::Lambda::Permission` of `api-rules` have principal `apigateway.amazonaws.com` and a `SourceArn`. Routes: `GET /v1/public/rules` has `AuthorizationType NONE` (by spec, US-055; it gets the stage throttle 5 / 10 and the APIG4/COG4 suppression). The 8 admin routes and `GET /v1/pets/{petId}/rabies-status` use `JWT`, in dev and in prod.

No synthesized statement has a wildcard action (`*` or `service:*`).

## 2. Policy simulation (synthesized policies + repo boundary)

Engine: `@cloud-copilot/iam-simulate` 0.1.173, offline, with the extracted identity policy of each role and the repo env boundary as the permissions boundary. Context: `aws:RequestedRegion = eu-west-1`, plus `dynamodb:LeadingKeys` or `aws:ResourceTag/Environment` where shown. This replaces `aws iam simulate-custom-policy` because the SSO token had expired. The table shows the dev run. The prod run (prod ARNs, repo prod boundary, the other-env rows pointing at dev) gave the same 65 decisions.

| Role | Action | Resource | Context | Expected | Decision | |
|---|---|---|---|---|---|---|
| api-rules | `dynamodb:UpdateItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-rules | `dynamodb:GetItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-rules | `dynamodb:PutItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-rules | `dynamodb:DeleteItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-rules | `dynamodb:Query` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-rules | `dynamodb:UpdateItem` | `main` | LeadingKeys=RATE#rules-admin-write-sub#h | allowed | Allowed | PASS |
| api-rules | `dynamodb:GetItem` | `main` | LeadingKeys=USER#sub | allowed | Allowed | PASS |
| api-rules | `dynamodb:PutItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:UpdateItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:Query` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:GetItem` | `main` | LeadingKeys=PET#01J | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:GetItem` | `main` | LeadingKeys=CONFIG#ai | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:GetItem` | `main` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:Query` | `main/index/LSI1` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:Query` | `main/index/LSI2` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:Query` | `main/index/GSI1` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:BatchGetItem` | `main` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:BatchWriteItem` | `main` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:ConditionCheckItem` | `main` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:Scan` | `main` | - | denied | ExplicitlyDenied (boundary `DenyScan`) | PASS |
| api-rules | `dynamodb:PutItem` | `audit` | - | allowed | Allowed | PASS |
| api-rules | `dynamodb:UpdateItem` | `audit` | - | denied | ExplicitlyDenied (boundary `AuditAppendOnly`) | PASS |
| api-rules | `dynamodb:DeleteItem` | `audit` | - | denied | ExplicitlyDenied | PASS |
| api-rules | `dynamodb:Query` | `audit` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `cognito-idp:AdminGetUser` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | allowed | Allowed | PASS |
| api-rules | `cognito-idp:AdminListGroupsForUser` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | allowed | Allowed | PASS |
| api-rules | `cognito-idp:ListUsersInGroup` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | denied | ImplicitlyDenied | PASS |
| api-rules | `ssm:GetParameter` | `parameter/truffe-pet-health/dev/api/email-hmac-key` | - | allowed | Allowed | PASS |
| api-rules | `ssm:GetParameter` | `parameter/truffe-pet-health/dev/api/cursor-hmac-key` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `s3:GetObject` | `truffe-pet-health-dev-documents-<acct>/vault/x` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `bedrock:InvokeModel` | `inference-profile/eu.amazon.nova-lite-v1:0` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `ses:SendEmail` | `identity/example.com` | - | denied | ImplicitlyDenied | PASS |
| api-rules | `dynamodb:GetItem` | `table/truffe-pet-health-prod-main` (other env) | LeadingKeys=RULES#eu-internal | denied | ExplicitlyDenied (boundary `DenyOtherEnv`) | PASS |
| job | `cognito-idp:ListUsersInGroup` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | allowed | Allowed | PASS |
| job | `cognito-idp:ListUsersInGroup` | `userpool/eu-west-1_eyRtHfpoO` | Environment=prod (other env tag) | denied | ExplicitlyDenied | PASS |
| job | `cognito-idp:ListUsers` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | denied | ImplicitlyDenied | PASS |
| job | `cognito-idp:AdminGetUser` | `userpool/eu-west-1_eyRtHfpoO` | Environment=dev | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:GetItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| job | `dynamodb:Query` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| job | `dynamodb:UpdateItem` | `main` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:PutItem` | `main` | LeadingKeys=RULES#eu-internal | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:PutItem` | `main` | LeadingKeys=USER#sub | allowed | Allowed | PASS |
| job | `dynamodb:UpdateItem` | `main` | LeadingKeys=USER#sub | allowed | Allowed | PASS |
| job | `dynamodb:GetItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:DeleteItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:ConditionCheckItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:BatchWriteItem` | `main` | LeadingKeys=USER#sub | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:PutItem` | `main` | LeadingKeys=PET#01J | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:Query` | `main/index/GSI1` | - | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:Scan` | `main` | - | denied | ExplicitlyDenied | PASS |
| job | `dynamodb:PutItem` | `audit` | - | denied | ImplicitlyDenied | PASS |
| job | `dynamodb:UpdateItem` | `audit` | - | denied | ExplicitlyDenied | PASS |
| job | `ssm:GetParameter` | `parameter/truffe-pet-health/dev/api/email-hmac-key` | - | denied | ImplicitlyDenied | PASS |
| schedule role | `lambda:InvokeFunction` | `function:truffe-pet-health-dev-rules-staleness-job` | - | allowed | Allowed | PASS |
| schedule role | `lambda:InvokeFunction` | `function:truffe-pet-health-dev-rules-staleness-job:$LATEST` | - | allowed | Allowed | PASS |
| schedule role | `lambda:InvokeFunction` | `function:truffe-pet-health-dev-account-jobs` | - | denied | ImplicitlyDenied | PASS |
| schedule role | `lambda:InvokeFunction` | `function:truffe-pet-health-dev-api-rules` | - | denied | ImplicitlyDenied | PASS |
| api-records | `dynamodb:GetItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-records | `dynamodb:Query` | `main/index/LSI2` | LeadingKeys=PET#01J | allowed | Allowed | PASS |
| api-records | `dynamodb:BatchGetItem` | `main` | LeadingKeys=PET#01J | allowed | Allowed | PASS |
| api-reminders | `dynamodb:GetItem` | `main` | LeadingKeys=RULES#eu-internal | allowed | Allowed | PASS |
| api-reminders | `dynamodb:BatchGetItem` | `main` | LeadingKeys=PET#01J | allowed | Allowed | PASS |
| api-reminders | `dynamodb:Query` | `main/index/LSI2` | LeadingKeys=PET#01J | allowed | Allowed | PASS |
| api-reminders | `dynamodb:Query` | `main/index/LSI1` | LeadingKeys=PET#01J | denied | ImplicitlyDenied | PASS |
| api-reminders | `dynamodb:UpdateItem` | `audit` | - | denied | ExplicitlyDenied | PASS |

Result: **dev 65 / 65, prod 65 / 65** (24 allowed, 8 explicit denies from the boundary `DenyScan` / `AuditAppendOnly` / `DenyOtherEnv`, 33 implicit denies). Every boundary-bounded allow above also proves boundary coverage: each action and resource the 5 roles use falls inside the env boundary.

## 3. CFN execution policies (4 parts per env)

Offline simulation of the 4 repo parts together, as the `cdk-tph<env>-cfn-exec-role`: **dev 29 / 29, prod 29 / 29**, with the same decisions in both envs.

| 009 resource (dev names) | Action(s) simulated | Decision | Covered by |
|---|---|---|---|
| `AWS::Scheduler::Schedule` `schedule/truffe-pet-health-dev-jobs/truffe-pet-health-dev-rules-staleness` | Create, Update, Delete, GetSchedule | Allowed (the prod schedule ARN is denied from dev) | part 2, `schedule/*/truffe-pet-health-dev-*` |
| Schedule role `truffe-pet-health-dev-rules-staleness-schedule-role` and its inline policy | CreateRole, PutRolePolicy, DeleteRolePolicy with the dev boundary; DeleteRole, TagRole | Allowed. Without the boundary, or with the prod boundary: denied | part 4, `CreateEnvRolesOnlyWithEnvBoundary`, `ManageEnvRolesLifecycle` |
| `iam:PassRole` of the schedule role at schedule creation | PassRole, `PassedToService = scheduler.amazonaws.com` | Allowed (to `ec2` implicit deny; the prod role explicit deny `DenyOtherEnvResources`) | part 4, `PassEnvRolesToAppServices` |
| CDK-named roles `TruffePetHealth-Dev-Api-Rules…ServiceRole…` | CreateRole, PutRolePolicy, AttachRolePolicy (`AWSLambdaBasicExecutionRole` only), PassRole to Lambda | Allowed | part 4 |
| Boundary removal | `iam:DeleteRolePermissionsBoundary` | ExplicitlyDenied | part 4, `ProtectBoundariesAndBootstrapPolicies` |
| `truffe-pet-health-dev-api-rules`, `-rules-staleness-job` and their API Gateway permissions | CreateFunction, UpdateFunctionConfiguration, AddPermission | Allowed | part 1, `function:truffe-pet-health-dev-*` |
| `/aws/lambda/truffe-pet-health-dev-{api-rules,rules-staleness-job}` (30 days) | CreateLogGroup, PutRetentionPolicy | Allowed | part 2, `LogGroupsOfEnv` |
| Logs Insights widget on `truffe-pet-health-dev-platform` | `cloudwatch:PutDashboard` | Allowed | part 2 |
| 10 routes, 2 integrations, stage `RouteSettings` (public route throttle) | (static match: the simulator has no API Gateway resource types) | covered | part 3, `apigateway:*` verbs on `/apis/*` (same as the earlier throttled and public routes) |

Resource types: the Rules construct creates only functions, log groups, roles, policies, routes, integrations, permissions and one schedule (also asserted by `infra/test/rules.test.ts`). `AWS::Scheduler::Schedule` already existed (004). There is no new alarm (dev Observability still has 6), metric filter, state machine, queue, event source mapping, table, index, bucket or key. Dev and prod list the same types, except the dev-only `Custom::S3AutoDeleteObjects`, which is pre-existing.

## 4. Deploy, trust and maintainer policies

- **GitHub deploy and trust**: same 8 stacks per env, all under `stack/TruffePetHealth-<Env>-*`. Same web bucket and distribution. No change.
- **Maintainers**: rules items live in `main`. The read-only and operator dev item reads and the prod item-read deny apply unchanged. The new log groups are under `/aws/lambda/truffe-pet-health-*`, already readable. The optional operator `lambda:InvokeFunction` on `*-dev-rules-staleness-job` is still **not** added (T008 section 6 reasons; the readonly + operator Identity Center merged budget is 167 characters).
- **Static checks on all 19 `iam/*.json`**: valid JSON, `"Version": "2012-10-17"`, unique Sids, no Allow `"Action": "*"` on `"Resource": "*"`. Rendered sizes are unchanged (boundaries 6,054 / 6,019).

## 5. Observations (no change required)

| Id | To | Observation |
|---|---|---|
| O-1 (residuals carried) | T045 | R-1 (`ListUsersInGroup` returns member attributes, the code keeps `sub` only: `listGroupSubs` reads only the `sub` attribute and does not log the response), R-2 (`NotificationWrite` covers any item of a `USER#*` partition; the job writes only through `writeNotification(s)`) and R-3 (only the job holds `ListUsersInGroup`, now asserted by `infra/test/rules.test.ts` and confirmed on the synthesized assembly) are unchanged by the implementation |
| O-2 (low) | T045 | The public `GET /v1/public/rules` runs in `api-rules`, which also holds the staff write grants. IAM cannot separate them inside one function; the route needs only `GetItem RULES#`. The isolation is the router plus the staff guard. This was accepted at plan level (one function). Note it in the security review |
| O-3 (cosmetic) | none | Schedule role trust uses `StringEquals` for `aws:SourceArn` (draft: `ArnEquals`). Equivalent for an exact ARN, and consistent with 004 |

## 6. Owner actions

1. **Dev: none.** The boundary v7 (`ListUsersInGroup`) is already applied; T037 changes no file.
2. **Prod (owner only, open since T008):** `bash iam/apply-iam.sh --profile <admin-profile> --envs prod` before the first 009 prod deploy. List it in the T047 PR body.
3. **Optional re-validation once the SSO session is renewed** (`aws sso login --profile AdministratorAccess-704031302855`; read-only). The rendered policies are in the session scratchpad `iam009/` folder (`dev-api-rules.json`, `dev-rules-staleness-job.json`, `dev-schedule-role.json`, `dev-schedule-role-trust.json`, and the same set for prod):

```bash
P="--profile AdministratorAccess-704031302855 --region eu-west-1"
aws iam get-policy --policy-arn arn:aws:iam::704031302855:policy/truffe-pet-health-dev-app-permissions-boundary $P --query Policy.DefaultVersionId   # expect v7
for f in dev-api-rules dev-rules-staleness-job dev-schedule-role prod-api-rules prod-rules-staleness-job prod-schedule-role; do
  aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY --policy-document "file://$f.json" $P --query 'findings[].[findingType,issueCode]'
done
aws accessanalyzer validate-policy --policy-type RESOURCE_POLICY --validate-policy-resource-type AWS::IAM::AssumeRolePolicyDocument \
  --policy-document file://dev-schedule-role-trust.json $P --query 'findings[].[findingType,issueCode]'
```

## 7. Validation evidence

- `npx cdk synth -c env=dev` and `npx cdk synth -c env=prod -c allowNoDomain=true` (from `infra/`, output directed to the scratchpad so `infra/cdk.out` is untouched) both succeeded.
- Role extraction: 41 dev / 38 prod roles, 0 without a boundary, 0 with the wrong env boundary, 0 audit writes, 0 wildcard actions, 1 `ListUsersInGroup` holder per env.
- Statement-level comparison with the T008 drafts: `api-rules`, `rules-staleness-job` and the schedule role policy are equal. `api-reminders` main-table statement equals the T008 "009, + LSI2" draft (its SSM statement is pre-existing).
- Offline simulation: identity + boundary dev 65 / 65 and prod 65 / 65; CFN execution dev 29 / 29 and prod 29 / 29.
- **Not run:** AWS Access Analyzer `validate-policy`, AWS `simulate-custom-policy` and the live v7 read-back. The `AdministratorAccess-704031302855` SSO token had expired ("Token has expired and refresh failed"). No AWS call succeeded, nothing was applied, and no `*-prod-*` resource was read or changed.
- Nothing is left running. The two synth commands and the bounded wait loops have all exited.
