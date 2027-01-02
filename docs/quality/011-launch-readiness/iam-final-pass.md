# IAM final pass of the MVP: 011-launch-readiness (T061)

Date: 2027-01-02 · Executor: aws-iam-security-engineer · Requirements: NFR-013 (NFR-014, ADR-0015, ADR-0016, CL-05, CL-29)

Inputs: `iam-precheck.md` (T006), `iam-reconciliation.md` (T033), `iam/*` (19 JSON, `README.md`, `apply-iam.sh`), `infra/lib/**`, the fresh synth `.tmp/t061/dev` (`-c env=dev`) and `.tmp/t061/prod` (`-c env=prod -c allowNoDomain=true`), `.github/workflows/deploy.yml`, the GitHub repo OIDC and environment settings (read with `gh api`), and read-only AWS calls on **dev and shared** resources only (profile `AdministratorAccess-704031302855`, eu-west-1). I made no AWS write, did not run `apply-iam.sh` (not even `--dry-run`: I rendered the JSON with `sed` into `.tmp/t061/rendered`), and read no `*-prod-*` resource.

AWS calls made: `iam get-account-authorization-details --filter Role` (dev roles), `iam get-policy`/`get-policy-version` (dev and shared managed policies), `iam get-role`/`list-attached-role-policies` (dev deploy role, maintainer roles, `cdk-tphdev-cfn-exec-role`), `ssm get-parameter /cdk-bootstrap/tphdev/version`, `accessanalyzer validate-policy` (19 rendered documents; validation does not touch resources).

## Verdict: PASS (MVP least privilege met; 0 High; 1 Medium drift fixed by OA-1; 1 Low fixed in `iam/`)

| Item | Result |
|---|---|
| Lambda and service roles vs least privilege | **OK.** 45 dev and 42 prod roles synthesised. None has a `*` or `service:*` action, a DynamoDB `Scan` or PartiQL action, an IAM action, or a managed policy other than `AWSLambdaBasicExecutionRole`. §1 |
| Permissions boundary | **OK.** All 45 synthesised dev roles and all 45 **deployed** dev roles carry `truffe-pet-health-dev-app-permissions-boundary`. Every one of the 68 distinct synthesised actions (the same 68 as deployed), plus the 3 `AWSLambdaBasicExecutionRole` log actions, matches an Allow statement of the boundary. §3 |
| Deployed dev vs synth | **No drift.** The 45 deployed dev roles match the fresh synth statement by statement (Sid, action set, resource count, condition keys). The fresh synth IAM equals the T033 synth, and L-1 (`BatchGetItem` on `api-reports`) is already closed |
| `iam/*.json` vs deployed (dev and shared) | Dev boundary, the 4 dev CFN parts, the dev deploy policy, the dev trust policy, readonly, admin, MFA and the maintainer trust policy are **identical** to the deployed default versions. **D-1 (Medium)**: the shared operator policy is stale (§4) |
| `iam/*.json` vs deployed (prod) | Not read (the brief forbids `*-prod-*`). From git history: **D-2 (Medium)**: the prod boundary changed twice after its last apply (v5, 2026-12-24). Prod CFN, deploy and trust JSON are unchanged since that apply. §4 |
| GitHub OIDC trust | **OK.** `aud = sts.amazonaws.com` and exact `sub` (StringEquals) on the immutable subject `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:<env>`, which matches the repo setting (`use_immutable_subject: true`). Prod also pins `actor`, `actor_id` and `ref` (`refs/heads/main`, `refs/tags/v*`). No wildcard on the repo. §5 |
| CDK execution policies | **OK, no change.** The 44 resource types of the synth are the same as at T033, all covered (pre-check §4). The dev `cfn-exec` role (eu-west-1 and us-east-1) has the 4 dev parts attached, bootstrap version 34 in both regions |
| Maintainer policies | **L-5 fixed** (operator `RedriveDestinationQueues` narrowed). Everything else OK (§6) |
| Access Analyzer (19 rendered files) | Only the findings that the README already lists as accepted: `INVALID_ACTION apigateway:TagResource` (CFN part 3, dev and prod), `ALLOW_WITH_UNSUPPORTED_TAG_CONDITION_KEY_FOR_SERVICE` (CFN part 3, admin), and `CONFIRM_AUDIENCE_CLAIM_TYPE` + `SPECIFIC_GITHUB_REPO_AND_BRANCH_RECOMMENDED` on the trust policies (the analyzer does not parse the immutable subject form). 0 new findings; the edited operator policy has none |
| JSON lint and sizes | 19 files parse, `Version` 2012-10-17, unique Sids, no Allow `"Action": "*"`. Rendered sizes are within the limits (largest: operator 5,886, prod CFN part 3 5,872, dev boundary 6,054 of 6,144; readonly + operator merged 10,085 of 10,240) |
| `apply-iam.sh` | Consistent with the JSON (no new file, no new env). **Dev re-apply is not needed**: no dev-env policy changed. The operator change is shared and belongs to OA-1 |

## 1. Per-role findings (dev synth; prod is identical after env normalisation, §2)

"Standard" means the CDK X-Ray statement (`xray:PutTraceSegments`, `PutTelemetryRecords` on `*`) plus `AWSLambdaBasicExecutionRole`. LK means a `ForAllValues:StringLike dynamodb:LeadingKeys` condition together with `Null dynamodb:LeadingKeys = false`.

| Role | Grants (beyond standard) | Verdict |
|---|---|---|
| `api-platform` | `GetItem` main (+`index/*`) | OK |
| `signup-replay` | `Put/UpdateItem` main; `AdminGetUser`, `AdminDeleteUser` on the env pool | OK |
| `api-identity` | 5 item actions on main + `index/*`, no LK; audit `PutItem`; 8 Cognito Admin actions on the pool; invoke `signup-replay`; SSM `email-hmac-key`, `messaging/*` | OK, **L-3** (no LK) |
| `api-account` | 6 item actions on main + `index/*`, no LK; audit `PutItem`; Cognito (5); invoke `export-worker`; `StartExecution account-purge`; `s3:GetObject exports/*`; `kms:Decrypt` via S3; SSM | OK, **L-3** |
| `api-admin` | Writes on main with LK `USER#`, `DELETION#`, `RATE#`, `CONFIG#`; `AdminReadOnlyPartitions` (`GetItem`, `Query`) with LK `AISPEND#`, `METRICS#`; audit `PutItem`/`Query` (+ audit GSIs); Cognito group and enable/disable; `StartExecution account-purge`; `ses:DeleteSuppressedDestination` on `*` | OK (FU8-04 closed) |
| `api-pets`, `api-records`, `api-reminders`, `api-contacts`, `api-imports` | Item actions on main + literal indexes, no LK; audit `PutItem`; prefix-scoped S3 (`uploads/*/photos/*`, `photos/*`, `uploads/*/imports/*`, `imports/*`, `vault/*/pages/*`) and `kms` via S3 where needed; invoke `doc-processor`/`import-worker`; SSM HMAC keys | OK, **L-3** |
| `api-documents` | 7 item actions on main + `LSI1`; S3 `PutObject uploads/*/docs/*`, `GetObject vault/*`, `DeleteObject uploads/*/docs/*` and `vault/*`; KMS via S3 | OK, L-3 |
| `api-feedback` | LK-scoped `MainItems`/`MainWrites`; `MainGsi2` `Query` on `index/GSI2` with no LK; audit append; page renditions only; `StaffGuard` | OK, **L-4** |
| `api-rules`, `rules-job`, `rules-staleness-schedule-role` | LK `RULES#`, `RATE#`, `USER#` (read or notification write); `ListUsersInGroup`; the schedule role invokes only `rules-job` | OK |
| `api-travel` | `TravelItems` LK `USER#`, `PET#`, `RATE#` (table, `LSI1`, `LSI2`); `TravelMetrics` `UpdateItem` LK `METRICS#`; `RulesRead` LK `RULES#`; HMAC keys | OK |
| `trip-reevaluator` | `TripItems` LK `USER#`, `PET#`; `RulesRead`; `TripMonthIndex` `Query GSI2`; self-invoke; stream read; `SendMessage` to its failure queue; `ListStreams` on `*` | OK |
| `api-reports` (011) | `ReportsRead` `GetItem`, `Query` LK `USER#`, `PET#` on table + literal `LSI1`, `LSI2` (no GSI, no `IMPORT#`, no `BatchGetItem`); `ReportsRate` `UpdateItem` LK `RATE#`; `email-hmac-key` | OK (F-1 and L-1 closed) |
| `metrics-aggregator` (011) | `MetricsItems` `Get/Put/UpdateItem` LK `METRICS#`; `UserMarkers` `Get/Update/ConditionCheckItem` LK `USER#`; stream read; `ListStreams`; `SendMessage` to `metrics-aggregation-failed` | OK (L-2 accepted) |
| Cognito triggers (6) | `pre-signup` `GetItem`; `pre-auth` `UpdateItem` + audit; `post-auth` `Delete/UpdateItem` + audit + SSM `server-client-id`; `post-confirmation` 4 item actions + audit + messaging SSM + `AdminUserGlobalSignOut`; `custom-message` `Get/UpdateItem`; `pre-token` SSM only | OK, L-3 |
| `av-scanner-role`, `av-updater`, `av-selftest` | Scan queue consume; `GetObject`/tagging on `uploads/*`, `vault/*`; definitions bucket read/write by prefix; self-test limited to `uploads/selftest/*`; `events:PutEvents` on the default bus (the boundary requires a `truffe.*` source) | OK |
| CDK custom resources (auto-delete ×2, bucket notifications, trigger provider, 2 scheduler target roles) | No inline statement, or a single literal resource | OK (the dev-only auto-delete roles are absent in prod) |
| `export-worker` | Item actions on main + `index/*`; audit; `GetObject photos/*`, `vault/*/original`; multipart `PutObject exports/*`; KMS via S3; `AdminGetUser`; messaging SSM; `SendMessage export-failed` | OK, L-3 |
| `account-purge-worker`, `pet-purge-worker` | `BatchWrite/Delete/Get/Query/UpdateItem` on main; audit `PutItem`; `ListBucketVersions` with an `s3:prefix` condition; `DeleteObject(Version)` by prefix; `AdminDeleteUser`, `AdminUserGlobalSignOut` (account) | OK, L-3 |
| `account-jobs` | 5 item actions on main + `index/*`; audit; `AdminGetUser`, `AdminUserGlobalSignOut`; `s3:DeleteObject uploads/*/docs/*` and `vault/*` (F-2 closed); `StartExecution` and `DescribeExecution` on the 2 purge machines | OK, L-3 |
| State machine roles (2) | Invoke their own worker only; CDK log-delivery and X-Ray actions on `*` | OK |
| `doc-processor-role` | Item actions on main; failure queue; S3 get/delete on upload prefixes, tagged `PutObject` (with an `s3:RequestObjectTag` condition) on `imports/*`, `photos/*`, `vault/*`; KMS via S3; invoke `import-worker` | OK, L-3 |
| `import-worker` | Item actions on main + `GSI1`/LSIs; S3 read of `imports/*`, `vault/*/pages/*`; `kms:Decrypt`; self-invoke; Bedrock `InvokeModel` only on 3 `eu.` profiles and their EEA model ARNs (`ArnLike bedrock:InferenceProfileArn`) | OK |
| `notification-sweep` (+ schedule role) | Item actions on main + `GSI1`/`GSI2`; `AdminGetUser`; SSM; the schedule role invokes only the sweep | OK, L-3 |
| `ses-events` | `Query GSI2` (no LK); `UpdateItem` LK `USER#`; SSM; failure queue | OK, L-4 |

No role has `ses:SendEmail` in this synth, because no SES identity exists (no domain, no `fallbackFromEmail`). When an identity exists, the code grants `ses:SendEmail` only on that identity ARN and on `configuration-set/<name>` (`account.ts`, `identity-triggers.ts`, `imports.ts`, `reminders.ts`, `api-stack.ts`), inside the boundary `Ses` statement.

## 2. Dev vs prod synth

Prod synth (`-c env=prod -c allowNoDomain=true`): **42 roles, all with `truffe-pet-health-prod-app-permissions-boundary`**. Every synthesised action is covered by the repo prod boundary, and no role is flagged (no `*` action, no `Scan`, no extra managed policy). After env normalisation, the IAM equals dev except for the expected differences: no `CustomS3AutoDeleteObjects` roles (Data and Web), no `av-selftest` role (dev-only, README rule 8), and `api-imports` without the dev-only `imports/extractor-mode` SSM grant. 43 resource types (dev 44: prod has no `Custom::S3AutoDeleteObjects`), all covered by the prod CFN parts. Note: the repo prod boundary covers the synth, but the **deployed** prod boundary v5 does not yet include `cognito-idp:ListUsersInGroup` (D-2, §4).

## 3. Wildcard resources and their justification

| Action(s) on `"Resource": "*"` | Roles | Justification |
|---|---|---|
| `xray:PutTraceSegments`, `xray:PutTelemetryRecords` | the 35 Lambda function roles and the 2 state machine roles | No resource-level permission (Service Authorization Reference). Added by CDK `tracing: ACTIVE` |
| `xray:GetSamplingRules`, `GetSamplingTargets`, `logs:*LogDelivery*`, `logs:PutResourcePolicy`, `DescribeResourcePolicies`, `DescribeLogGroups` | the 2 state machine roles | CDK Step Functions logging. Log delivery has no resource-level permission. Bounded by the boundary `NoResourceLevel` |
| `dynamodb:ListStreams` | `trip-reevaluator`, `metrics-aggregator` | No resource-level permission. Added by `DynamoEventSource` |
| `ses:DeleteSuppressedDestination` | `api-admin` | The account-level suppression list has no resource ARN (002 T008) |
| `logs:CreateLogGroup`, `CreateLogStream`, `PutLogEvents` (AWS-managed `AWSLambdaBasicExecutionRole`) | 39 roles | Capped by the boundary `Logs` statement, which allows only `/aws/lambda/truffe-pet-health-<env>-*`, `/aws/lambda/TruffePetHealth-<Env>-*` and `/truffe-pet-health/<env>*` |

Prefix wildcards: `index/*` appears on the roles that use `table.grant*` (L-3 below). It gives no extra power for write actions, because index items cannot be written directly. S3 object wildcards are always under a literal prefix (`vault/*`, `uploads/*/docs/*`, …). `ListBucket*` always has an `s3:prefix` condition, except on the AV definitions bucket, which holds no user data. Every Allow in the boundary is bounded by `DenyOtherEnv`, `DenyOtherEnvTags`, `DenyRegions`, `DenyScan`, `AuditAppendOnly` and `NoEscalation` (`iam:*`, `sts:AssumeRole`, `organizations:*`, `secretsmanager:*`).

## 4. Drift between `iam/*.json` and what is deployed

| Policy (deployed default version) | Repo vs deployed | Impact | Fix |
|---|---|---|---|
| `truffe-pet-health-dev-app-permissions-boundary` (v7), `dev-cdk-cfn-execution-{1..4}` (v7, v7, v8, v7), `dev-github-deploy` (v7), role `truffe-pet-health-github-deploy-dev` trust | identical | none | none |
| `truffe-pet-health-maintainer-readonly` (v4), `-admin` (v4), `-mfa-enforcement` (v4), maintainer role trust (×3); attachments: readonly → readonly; operator and admin → readonly + own | identical | none | none |
| **D-1 (Medium, operability)** `truffe-pet-health-maintainer-operator` (v4, 2026-12-24) | The repo adds `DevBedrockWindowSwitch` (007 T006), changes `FailureQueueTriageBothEnvs` (011 T033: every `*-failed` queue, `ChangeMessageVisibility`) and narrows `RedriveDestinationQueues` (this pass, L-5). The deployed `FailureQueueTriageBothEnvs` still covers only `*-pets-failed` and `*-notifications-failed` | Operators get `AccessDenied` on the runbook steps for `export-failed`, `imports-failed`, `trip-reevaluation-failed` and `metrics-aggregation-failed` triage (R-17) and on the dev Bedrock window switch. The deployed `SendMessage` is wider than the repo | OA-1 (`--with-maintainer-roles`) |
| **D-2 (Medium, prod readiness)** `truffe-pet-health-prod-app-permissions-boundary` (v5, 2026-12-24; content not read) | git: `iam/cdk/app-permissions-boundary-prod.json` changed in `4324301` (2026-12-27, SEC-007-01 `BedrockEea`, EEA-only Bedrock) and `696d38d` (2026-12-29, 009 `cognito-idp:ListUsersInGroup`). No other prod JSON changed after the 2026-12-24 apply | Without the re-apply, the prod `rules-job` (`ListRulesEditors`) fails with `AccessDenied` at runtime (the boundary caps it), and the prod boundary keeps the wider pre-SEC-007-01 Bedrock allow. The CloudFormation deploy itself succeeds | OA-1 (`--envs prod`) **before the first prod deploy of 011** |
| Prod CFN parts, `prod-github-deploy`, prod deploy role trust | unchanged in git since the 2026-12-24 apply; content not read | expected none | the owner confirms with the OA-1 diff step below |

## 5. GitHub OIDC and environments

- Repo OIDC customisation (`gh api .../actions/oidc/customization/sub`): `use_default: true`, `use_immutable_subject: true`, prefix `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393`. Repo id 1475496393 and owner id 188326385 match the trust policies and the README.
- Environments: `dev` deploys from the `main` branch only. `prod` deploys from the `main` branch or `v*` tags. The variables `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` and `CDK_QUALIFIER` are set per env and match the role names and qualifiers. The only collaborator is `sktech-msoukah` (admin).
- `deploy.yml`: `id-token: write` only on the jobs that use an environment. The prod path has 3 guards: it fails unless `event_name == workflow_dispatch` and `github.actor` is the owner, the trust policy pins `actor`/`actor_id` and `ref`, and the environment branch policy applies.
- **I-1 (Low, optional owner hardening)**: the `prod` environment has no required reviewer, only the branch policy. For a public repo, adding the owner as a required reviewer (self-review allowed) adds a manual approval before the OIDC token can be issued. It also covers a future collaborator re-running an owner's run: on a re-run the `actor` claim stays the original actor. It is optional today, because the owner is the only collaborator.

## 6. Maintainer console policies

- **Read-only**: discovery on `*` (Describe/List/Get only), project-scoped Lambda, log, Step Functions and audit reads, dev-only main table reads (including `Scan`; dev holds no real users, accepted since 000). `NoUserContentDecryptForMaintainers` denies KMS decrypt on project keys, and `DenyOutsideProjectRegion` keeps the global-service exceptions. OK.
- **Operator**: Cognito support (the destructive user operations are dev-only), cache invalidation, alarm muting, DLQ redrive, failure-queue triage, dev Step Functions ops and prod purge redrive, a dev-only Bedrock switch, SES suppression, on-demand backups, and prod item writes limited to `CONFIG#app` through `NoProdItemUpdatesButAppConfig`. Explicit Deny on `iam:*User*`, `iam:CreateAccessKey`, table, backup and key destruction.
  - **L-5 (Low, fixed)**: `RedriveDestinationQueues` allowed `sqs:SendMessage` on every project queue of both envs (`truffe-pet-health-*`), including the prod failure queues and the prod `av-scan` queue. Only `av-scan` has a redrive policy (`av-scan-dlq`, `maxReceiveCount` 3), so it is the only valid move-task destination, and no runbook uses `send-message`. The resource is now `arn:aws:sqs:eu-west-1:<AWS_ACCOUNT_ID>:truffe-pet-health-*-av-scan`, which matches the dev and prod `av-scan` queues, not `av-scan-dlq` and not the `*-failed` queues. The prior exposure was a forged message on a queue: the failure queues have no consumer, and the scanner always rescans the real object, so the risk was low.
- **Admin (break-glass)**: service wildcards only on project ARN prefixes or the `aws:ResourceTag/Project` condition. `GuardRails` denies `iam:*User*`, access keys, login profiles, `organizations:*` and `account:*`. Prod tables, keys (including `kms:Decrypt`) and bucket policies are protected, and the audit tables are immutable. OK.
- **MFA and role trust**: the account root principal with `aws:MultiFactorAuthPresent`, `MultiFactorAuthAge < 12 h` and `aws:PrincipalTag/Project`. The MFA policy denies everything but MFA setup when no MFA is present. OK.

## 7. Findings

| ID | Severity | Status | Where | Action |
|---|---|---|---|---|
| D-1 | Medium (operability) | open, **OA-1** | deployed shared operator policy v4 | `apply-iam.sh --with-maintainer-roles` |
| D-2 | Medium (prod readiness) | open, **OA-1** | deployed prod boundary v5 | `apply-iam.sh --envs prod` before the first 011 prod deploy |
| L-5 | Low | **fixed** in `iam/maintainers/maintainer-operator-policy.json` | operator `RedriveDestinationQueues` | applied by OA-1 (same step as D-1) |
| L-3 | Low (accepted, post-MVP hardening) | accepted | roles built with `table.grant*` (identity, account, pets, records, reminders, contacts, imports, documents, doc-processor, export and purge workers, account-jobs, sweep, Cognito triggers) | No `dynamodb:LeadingKeys` condition. Tenant isolation on these routes relies on the code (ownership checks, `USER#<sub>` keys from the JWT). The boundary caps them to the env tables, `Scan` and PartiQL are denied, and the audit table is append-only. Backlog: add LK conditions role by role, as was done for travel, reports, metrics, admin and rules |
| L-4 | Low (accepted) | accepted | `api-feedback` `MainGsi2`, `ses-events` `Query GSI2` | No LK. GSI2 is `KEYS_ONLY`, so a query returns keys only. Possible hardening: LK `FEEDBACK#*` and `EMAIL#*` |
| L-2 | Low (accepted, T033) | accepted | `metrics-aggregator` `PutItem` on `METRICS#*` | The sort key cannot be restricted by IAM, and these are aggregate counters without personal data |
| L-1 | Low (T033) | **closed** | `api-reports` | `BatchGetItem` no longer granted |
| R-1 | Low docs (T033) | **closed** | runbooks | No `purge-queue` left in `docs/runbooks/` |
| I-1 | Low (optional) | owner choice | GitHub `prod` environment | Add the owner as a required reviewer |
| AA | Info | accepted (README "Validation") | CFN part 3, admin, trust policies | Analyzer catalog and parser limits, unchanged |

## 8. `iam/` changes in this pass

- `iam/maintainers/maintainer-operator-policy.json`: `RedriveDestinationQueues` resource `…:truffe-pet-health-*` → `…:truffe-pet-health-*-av-scan`. Validated: JSON, Version, unique Sids, Access Analyzer (no findings), 5,886 / 6,144, merged readonly + operator 10,085 / 10,240.
- `iam/README.md`: operator size row (5,886, 258 left), the size re-measure note, and a changelog row dated 2027-01-02.
- `iam/apply-iam.sh`: no change (no new file, no new env).

**Dev re-apply (`apply-iam.sh --envs dev`)**: **not needed.** The deployed dev boundary, CFN parts, deploy and trust policies are identical to the repo. The only change is the shared operator policy, which is applied with `--with-maintainer-roles` in OA-1. Do not add that flag to any orchestrator dev run.

## 9. OA-1: exact owner steps (shared account, prod and maintainer policies)

Run from the repo root in Git Bash, with the admin SSO profile. Each step is read-only or a dry run until step 4.

```bash
export MSYS_NO_PATHCONV=1
PROFILE=AdministratorAccess-704031302855; ACCOUNT=704031302855
aws sso login --profile $PROFILE

# 1. Render (no AWS writes) and check the size limits
AWS_ACCOUNT_ID=$ACCOUNT bash iam/apply-iam.sh --dry-run --envs prod --with-maintainer-roles
#    (add --hosted-zone-id <HOSTED_ZONE_ID> only once the domain exists; otherwise keep the fallback zone id)

# 2. Access Analyzer on every rendered file: expect only the accepted findings of iam/README.md "Validation"
for f in $(find .tmp/iam-rendered -name '*.json' ! -name '*trust-policy*'); do
  echo "== $f"; aws accessanalyzer validate-policy --profile $PROFILE --region eu-west-1 --policy-type IDENTITY_POLICY \
    --policy-document "file://$(cygpath -m "$f")" --query 'findings[].[findingType,issueCode]' --output text
done
for f in .tmp/iam-rendered/github-actions/trust-policy-*.json; do
  echo "== $f"; aws accessanalyzer validate-policy --profile $PROFILE --region eu-west-1 --policy-type RESOURCE_POLICY \
    --validate-policy-resource-type AWS::IAM::AssumeRolePolicyDocument \
    --policy-document "file://$(cygpath -m "$f")" --query 'findings[].[findingType,issueCode]' --output text
done

# 3. (optional) See the prod drift before applying: a diff of each deployed default version against the rendered file
for p in app-permissions-boundary:cdk/app-permissions-boundary-prod \
         cdk-cfn-execution-1-compute-data:cdk/cfn-execution-policy-prod-1-compute-data \
         cdk-cfn-execution-2-async-observability:cdk/cfn-execution-policy-prod-2-async-observability \
         cdk-cfn-execution-3-edge-identity:cdk/cfn-execution-policy-prod-3-edge-identity \
         cdk-cfn-execution-4-iam-guards:cdk/cfn-execution-policy-prod-4-iam-guards \
         github-deploy:github-actions/deploy-policy-prod; do
  arn=arn:aws:iam::$ACCOUNT:policy/truffe-pet-health-prod-${p%%:*}
  v=$(aws iam get-policy --profile $PROFILE --policy-arn $arn --query Policy.DefaultVersionId --output text)
  aws iam get-policy-version --profile $PROFILE --policy-arn $arn --version-id $v --query PolicyVersion.Document \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const a=JSON.stringify(JSON.parse(s));const b=JSON.stringify(JSON.parse(require('fs').readFileSync('.tmp/iam-rendered/${p#*:}.json','utf8')));console.log(a===b?'same   ':'DIFFERS','${p%%:*}')})"
done
#    Expected: only app-permissions-boundary DIFFERS (D-2). The comparison is textual, so a key-order-only
#    difference also prints DIFFERS: inspect it before going further.

# 4. Apply prod policies + deploy role, and the shared maintainer policies and roles (D-1, D-2, L-5)
bash iam/apply-iam.sh --profile $PROFILE --envs prod --with-maintainer-roles
#    Do NOT add --with-secrets unless the prod SecureStrings are missing (the script never overwrites them).

# 5. Verify
for n in prod-app-permissions-boundary maintainer-operator; do
  aws iam get-policy --profile $PROFILE --policy-arn arn:aws:iam::$ACCOUNT:policy/truffe-pet-health-$n \
    --query 'Policy.[PolicyName,DefaultVersionId,UpdateDate]' --output text
done
```

- If maintainers sign in through **IAM Identity Center**, re-provision the permission set that embeds readonly + operator inline (10,085 of the 10,240 characters), or the one that references the customer managed policies, after step 4 (`iam/README.md` "Maintainer access").
- The prod CDK bootstrap (`CDKToolkit-tphprod`, eu-west-1 and us-east-1) needs no re-run if it already exists, because no CFN part is added or renamed. The prod managed policies exist since 2026-12-24, which suggests it was done; if `aws cloudformation describe-stacks --stack-name CDKToolkit-tphprod` fails, run the bootstrap commands that the script prints.
- **Runbook follow-up (technical-writer)**: `docs/runbooks/prod-launch.md` §2.1 says to use `--with-maintainer-roles` "only if the 011 T033 note says the maintainer policies changed". They did change (T033 and T061, D-1), so the flag is **required** in OA-1. Also state that the bootstrap is needed only when `CDKToolkit-tphprod` is missing.
- Then the first prod deploy of 011 (`workflow_dispatch`, `environment=prod`, by the owner) can run. After it, an optional spot check: `aws iam simulate-principal-policy` on the prod `RulesJobFunctionServiceRole` for `cognito-idp:ListUsersInGroup` should return `allowed`.
- Optional (I-1): `gh api -X PUT repos/sktech-msoukah/truffe-pet-health/environments/prod -F 'reviewers[][type]=User' -F 'reviewers[][id]=188326385' -F prevent_self_review=false -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'` (the PUT replaces the protection settings, so the branch-policy flags are repeated. The existing `main` and `v*` rules are separate objects and are kept. Check in Settings → Environments afterwards).
