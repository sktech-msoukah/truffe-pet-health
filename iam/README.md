# IAM for Truffe

Every IAM permission this project needs lives in this folder as **JSON**, so you can review, version and apply it.
**One AWS account hosts both envs** (ADR-0016). Isolation comes from the env prefixes in every ARN, per-env CDK bootstrap qualifiers (`tphdev` / `tphprod`), per-env permissions boundaries, CFN execution policies and deploy roles, plus explicit Denies on the other env's names and `Environment` tag.

- Primary region: **`eu-west-1`** (Ireland). All data lives there.
- `us-east-1`: only the `TruffePetHealth-<Env>-EdgeCert` stack (ACM certificate for CloudFront), plus the CDK bootstrap that it needs.
- Repository: `sktech-msoukah/truffe-pet-health` (owner id `188326385`, repo id `1475496393`).

## Placeholders

Only two placeholders remain. `apply-iam.sh` replaces them. Replace them by hand if you paste a policy into the console.

| Placeholder | Value | Where to find it |
|---|---|---|
| `<AWS_ACCOUNT_ID>` | the 12-digit id of the shared account | `aws sts get-caller-identity --query Account --output text` |
| `<HOSTED_ZONE_ID>` | id of the Route 53 public hosted zone of the domain (for example `Z0123456789ABCDEFGHIJ`) | `aws route53 list-hosted-zones-by-name --dns-name <domain> --query 'HostedZones[0].Id' --output text` (remove the `/hostedzone/` prefix). Until the domain exists, run the script without `--hosted-zone-id`: the policies then allow no record changes (ADR-0014 fallback) |

Everything else is concrete: `eu-west-1`, `us-east-1`, `truffe-pet-health-<env>-*`, `TruffePetHealth-<Env>-*`, `/truffe-pet-health/<env>/*`, `cdk-tph<env>-*`.

## Files

| File | Becomes | Attached to | Purpose |
|---|---|---|---|
| `github-actions/trust-policy-dev.json` | trust of role `truffe-pet-health-github-deploy-dev` | role | Only jobs of this repo running in the GitHub environment `dev` (immutable OIDC subject) |
| `github-actions/trust-policy-prod.json` | trust of role `truffe-pet-health-github-deploy-prod` | role | Same for `prod`, **plus** `actor = sktech-msoukah`, `actor_id = 188326385` and `ref` in `refs/heads/main` or `refs/tags/v*` (ADR-0015) |
| `github-actions/deploy-policy-<env>.json` | `truffe-pet-health-<env>-github-deploy` | deploy role of the env | Assume the env's `cdk-tph<env>-*` roles (eu-west-1: deploy, file/image publishing, lookup; us-east-1: deploy, file publishing), read `/cdk-bootstrap/tph<env>/version`, `DescribeStacks` on `TruffePetHealth-<Env>-*`, sync the env's web bucket (`s3 sync --delete` + `s3 cp`: List, Put, Delete), invalidate the env's distribution and wait for it; **dev only**: invoke `truffe-pet-health-dev-av-selftest` after each deploy |
| `cdk/cfn-execution-policy-<env>-{1..4}-*.json` | `truffe-pet-health-<env>-cdk-cfn-execution-<part>` (4 parts, size limit) | CDK CloudFormation execution role of the env (via `cdk bootstrap --cloudformation-execution-policies`) | What CloudFormation may create in that env. Replaces `AdministratorAccess` |
| `cdk/app-permissions-boundary-<env>.json` | `truffe-pet-health-<env>-app-permissions-boundary` | **every** role CDK creates in the env (`PermissionsBoundary.of(app)`) | The most any Lambda, state machine, scheduler or custom-resource role can ever do |
| `maintainers/maintainer-readonly-policy.json` | `truffe-pet-health-maintainer-readonly` | all maintainers | Console read access to both envs (metadata, logs, metrics, alarms, DLQ depth, Step Functions executions, costs), dev main-table items, audit tables (Query only). No KMS decrypt of user content |
| `maintainers/maintainer-operator-policy.json` | `truffe-pet-health-maintainer-operator` | operators (with readonly) | Cognito support (full in dev, sign-out/disable/enable in prod), cache invalidation, alarm muting, DLQ redrive (incl. `av-scan`), SES suppression list, manual `av-definitions-updater` run, manual dev `account-jobs` run (clock override), Cognito group membership in both envs (first staff admin bootstrap), Step Functions ops in dev and redrive of failed prod purges (`account-purge`, `pet-purge`), `pets-failed` triage, dev main-table fixes, prod `CONFIG#app` limit updates (OQ-3 runbook), on-demand backups |
| `maintainers/maintainer-admin-policy.json` | `truffe-pet-health-maintainer-admin` | break-glass admins (with readonly) | Full control of `truffe-pet-health-*` resources in both envs, with Denies (see below) |
| `maintainers/mfa-enforcement-policy.json` | `truffe-pet-health-mfa-enforcement` | IAM group of maintainers (IAM-user setup only) | Denies everything until the user signs in with MFA |
| `maintainers/maintainer-role-trust-policy.json` | trust of `truffe-pet-health-maintainer-*` | roles | Principals of the account tagged `Project=truffe-pet-health`, with MFA no older than 12 h |
| `apply-iam.sh` | | | Idempotent apply script (see the apply order) |

### Size limits

A customer managed policy holds at most **6,144 characters, whitespace excluded**; a role trust policy at most **2,048** (default quota). A permissions boundary must be **one** managed policy, so the boundaries are compacted (about 6,000 characters each, rendered) instead of split. Add statements with care. The CFN execution policy is split into 4 parts (all attached by `cdk bootstrap`). `apply-iam.sh` refuses to apply a rendered file over the limit. An IAM Identity Center inline policy may hold 10,240 characters, so "readonly + operator" or "readonly + admin" fit in one merged inline policy.

Remaining budget (CF-3), rendered with a 12-digit account id and the 22-character fallback zone id `NO-ZONE-CONFIGURED-YET` (a real zone id is 21 characters or less, and part 3 holds 2 zone references), measured on 2026-12-02 (T070); the boundaries and CFN part 4 re-measured on 2026-12-16 (Access Analyzer fixes); boundaries and CFN part 3 re-measured on 2026-12-19 (001 T007); all files re-measured on 2026-12-19 (001 T057, unchanged); all files re-measured on 2026-12-20 (001 T081, only the boundaries changed, offline with the real account id):

| Policy | Rendered | Limit | Left |
|---|---:|---:|---:|
| `cdk/app-permissions-boundary-dev.json` | 6,084 | 6,144 | **60** |
| `cdk/app-permissions-boundary-prod.json` | 6,049 | 6,144 | **95** |
| `cdk/cfn-execution-policy-dev-1-compute-data.json` | 3,027 | 6,144 | 3,117 |
| `cdk/cfn-execution-policy-dev-2-async-observability.json` | 4,287 | 6,144 | 1,857 |
| `cdk/cfn-execution-policy-dev-3-edge-identity.json` | 5,381 | 6,144 | 763 |
| `cdk/cfn-execution-policy-dev-4-iam-guards.json` | 4,793 | 6,144 | 1,351 |
| `cdk/cfn-execution-policy-prod-1-compute-data.json` | 3,039 | 6,144 | 3,105 |
| `cdk/cfn-execution-policy-prod-2-async-observability.json` | 4,304 | 6,144 | 1,840 |
| `cdk/cfn-execution-policy-prod-3-edge-identity.json` | 5,872 | 6,144 | **272** |
| `cdk/cfn-execution-policy-prod-4-iam-guards.json` | 4,988 | 6,144 | 1,156 |
| `github-actions/deploy-policy-dev.json` | 1,972 | 6,144 | 4,172 |
| `github-actions/deploy-policy-prod.json` | 1,811 | 6,144 | 4,333 |
| `github-actions/trust-policy-dev.json` | 443 | 2,048 | 1,605 |
| `github-actions/trust-policy-prod.json` | 666 | 2,048 | 1,382 |
| `maintainers/maintainer-readonly-policy.json` | 4,237 | 6,144 | 1,907 |
| `maintainers/maintainer-operator-policy.json` | 4,961 | 6,144 | 1,183 |
| `maintainers/maintainer-admin-policy.json` | 4,035 | 6,144 | 2,109 |
| `maintainers/mfa-enforcement-policy.json` | 898 | 6,144 | 5,246 |
| `maintainers/maintainer-role-trust-policy.json` | 371 | 2,048 | 1,677 |

New prod edge/identity permissions (part 3 is the tightest CFN part) go to part 2 or 4 when they are not CloudFront, Cognito, ACM, Route 53 or SES specific. Recompute with the one-liner in "Validation".

## What the infra code must respect (the policies rely on it)

The policies scope by name and tag, so the CDK code (feature 000 and later) must:

1. Name resources explicitly with `truffe-pet-health-<env>-<name>`: Lambda functions, tables (`-main`, `-audit`), queues (**DLQs end with `-dlq`**, for example `truffe-pet-health-dev-av-scan-dlq`), topics, state machines (`-import-pipeline`, `-account-purge`), EventBridge rules, Scheduler schedules and groups, alarms, dashboards, budgets (`truffe-pet-health-prod-account` for the account budget), the SES configuration set `truffe-pet-health-<env>-default`, KMS alias `alias/truffe-pet-health-<env>-user-content`, buckets `truffe-pet-health-<env>-<name>-<account>`, log groups `/aws/lambda/truffe-pet-health-<env>-*` or `/truffe-pet-health/<env>/*` (API access logs, Step Functions logs). Names generated by CloudFormation start with the stack name `TruffePetHealth-<Env>-` and are also covered for roles, functions, rules, schedules, alarms and log groups.
2. Tag everything with `Project=truffe-pet-health` and `Environment=<env>` (`Tags.of(app)`): the user pool, the KMS key, the HTTP API, the CloudFront distribution and the ACM certificates are scoped by these tags (create with `aws:RequestTag`, manage with `aws:ResourceTag`).
3. Set `PermissionsBoundary.of(app).apply(ManagedPolicy.fromManagedPolicyName(..., 'truffe-pet-health-<env>-app-permissions-boundary'))` and `DefaultStackSynthesizer({ qualifier: 'tph<env>' })`.
4. Use `grant*` methods, inline policies only (no `iam.ManagedPolicy`, no `iam.User`, no access keys). The only managed policy the CFN role may attach is `service-role/AWSLambdaBasicExecutionRole`.
5. Publish custom metrics under the namespace `Truffe/<env>/...` (for example `Truffe/dev/AV`), and EventBridge events with a source starting with `truffe.` (for example `truffe.av`). **The default event bus is shared by dev and prod**: every rule pattern must filter on the env (for example `detail.bucket` = the env's documents bucket), or prod rules would react to dev events.
6. Not use DynamoDB `Scan` or PartiQL (denied by the boundary), and write the audit table with `PutItem` only (Update/Delete/BatchWrite are denied).
7. Call Bedrock only with `eu.` inference-profile ids, from eu-west-1, with `Converse` (non-streaming, authorised as `bedrock:InvokeModel`). Add `bedrock:InvokeModelWithResponseStream` to the two Allow statements of the boundary only if a spec adopts `ConverseStream`.
8. Prod has no `autoDeleteObjects` (the prod boundary has no bucket-policy write actions, which also protects the scan-gate bucket policy).
9. Keep `@aws-cdk/core:defaultCrossStackReferences: weak` in `infra/cdk.json`: cross-stack and cross-region references render as `Fn::GetStackOutput`, which the CFN execution role resolves with `cloudformation:DescribeStacks` on `TruffePetHealth-<Env>-*` (part 4, `ResolveEnvStackOutputs`). The SSM `/cdk/exports/*` permissions of CDK's strong cross-region references were **removed** on 2026-12-02: switching back to strong references needs them re-added to the boundary and to CFN part 2 first.

## Apply order (once for the shared account, then after every JSON change)

Prerequisites: AWS CLI v2 with an **admin** profile (for this bootstrap only), Node 22, `openssl`, and the `gh` CLI signed in. Do not change the repo's OIDC subject customisation: the trust policies match GitHub's default **immutable** subject (`use_default: true`, `use_immutable_subject: true`).

```bash
# 0. (optional) preview without AWS calls
AWS_ACCOUNT_ID=<AWS_ACCOUNT_ID> bash iam/apply-iam.sh --dry-run --with-maintainer-roles --with-secrets

# 1 + 2. OIDC provider, per-env permissions boundaries, CFN execution policies (4 parts), deploy policies and
#        deploy roles; SSM SecureStrings /truffe-pet-health/<env>/api/{cursor,email}-hmac-key; maintainer roles
bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --with-secrets \
  [--hosted-zone-id <HOSTED_ZONE_ID>]

# 3. CDK bootstrap: one per env AND per region (the script prints these with your account id)
for ENV in dev prod; do
  POLS="arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-$ENV-cdk-cfn-execution-1-compute-data"
  POLS="$POLS,arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-$ENV-cdk-cfn-execution-2-async-observability"
  POLS="$POLS,arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-$ENV-cdk-cfn-execution-3-edge-identity"
  POLS="$POLS,arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-$ENV-cdk-cfn-execution-4-iam-guards"
  for REGION in eu-west-1 us-east-1; do
    npx cdk bootstrap aws://<AWS_ACCOUNT_ID>/$REGION --profile <admin-profile> \
      --qualifier tph$ENV --toolkit-stack-name CDKToolkit-tph$ENV \
      --cloudformation-execution-policies "$POLS"
  done
done

# 4. GitHub environment variables (environments dev and prod must exist)
for ENV in dev prod; do
  gh variable set AWS_DEPLOY_ROLE_ARN --env $ENV --repo sktech-msoukah/truffe-pet-health \
    --body arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-github-deploy-$ENV
  gh variable set AWS_REGION    --env $ENV --repo sktech-msoukah/truffe-pet-health --body eu-west-1
  gh variable set CDK_QUALIFIER --env $ENV --repo sktech-msoukah/truffe-pet-health --body tph$ENV
done

# 5. Maintainer access: see the next section
```

Then push to `main`: **dev** deploys. Prod deploys only through `workflow_dispatch` of `deploy.yml` with `environment=prod`, started by `sktech-msoukah` on `main` or a `v*` tag.

**When the domain arrives** (ADR-0014): re-run step 1 with `--hosted-zone-id <HOSTED_ZONE_ID>`. That updates the CFN policies in place (no re-bootstrap needed).

**`CDK_QUALIFIER`**: the deploy workflow passes it to CDK (`-c qualifier=$CDK_QUALIFIER` or an env var read by `infra/config`), so `cdk deploy` uses the `cdk-tph<env>-*` roles. It must equal `cdkQualifier` in `infra/config/<env>.ts`.

## Maintainer access to the AWS Console

**Recommended: IAM Identity Center** (SSO, no IAM users, MFA enforced in the Identity Center settings):

```bash
# create the customer managed policies first (step 1 with --with-maintainer-roles), then:
SSO_ARN=$(aws sso-admin list-instances --query 'Instances[0].InstanceArn' --output text)
for LVL in ReadOnly Operator Admin; do
  PS=$(aws sso-admin create-permission-set --instance-arn "$SSO_ARN" --name "truffe-pet-health-$LVL" \
        --session-duration PT4H --query 'PermissionSet.PermissionSetArn' --output text)
  aws sso-admin attach-customer-managed-policy-reference-to-permission-set --instance-arn "$SSO_ARN" \
    --permission-set-arn "$PS" --customer-managed-policy-reference Name=truffe-pet-health-maintainer-readonly
  lvl=$(echo "$LVL" | tr '[:upper:]' '[:lower:]')
  [ "$LVL" != ReadOnly ] && aws sso-admin attach-customer-managed-policy-reference-to-permission-set \
    --instance-arn "$SSO_ARN" --permission-set-arn "$PS" \
    --customer-managed-policy-reference Name=truffe-pet-health-maintainer-$lvl
done
# then assign groups to the account (aws sso-admin create-account-assignment ...) and provision the permission sets
```

**Alternative: IAM users + roles**: put the users in a group with `truffe-pet-health-mfa-enforcement`, tag them `Project=truffe-pet-health`, and let them switch role to `truffe-pet-health-maintainer-readonly|operator|admin`:

```bash
aws iam create-group --group-name truffe-pet-health-maintainers
aws iam attach-group-policy --group-name truffe-pet-health-maintainers \
  --policy-arn arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-mfa-enforcement
aws iam tag-user --user-name <user> --tags Key=Project,Value=truffe-pet-health
# the group also needs sts:AssumeRole on arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-maintainer-*
```

What each level can **not** do:
- **Read-only**: no item reads on prod main tables (the support team uses the back office), no `Scan` on audit tables, no SQS message reads, no Cognito user listing, and **no `kms:Decrypt`/`GenerateDataKey` on any project-tagged key** (this Deny is in the read-only policy, so it applies to operators and admins too: staff never read documents, ADR-0013).
- **Operator**: no prod item writes except `UpdateItem` on the `CONFIG#app` partition of the prod main table (limits runbook, OQ-3), no `StartExecution` in prod (only `RedriveExecution` of failed `truffe-pet-health-prod-account-purge` and `truffe-pet-health-prod-pet-purge` executions), no table/backup/user-pool/stack deletion, no KMS key policy changes, no IAM users or keys.
- **Admin**: no prod table or backup deletion, no PITR change in prod, no Update/Delete/BatchWrite on **any** audit table, no deletion, disabling or key-policy change of prod-tagged keys, no prod bucket deletion or bucket-policy/lifecycle/versioning change, no hosted zone deletion, no domain operations, no IAM users or keys, nothing outside eu-west-1/us-east-1 except global services (IAM read, STS, CloudFront, Route 53, ACM, Budgets, Cost Explorer, Health, Support).

## Security notes and decisions

- **Prod OIDC gate** (ADR-0015). AWS STS supports these GitHub claims as trust-policy condition keys: `actor`, `actor_id`, `repository`, `repository_id`, `repository_owner_id`, `workflow`, `job_workflow_ref`, `ref`, `environment`, `enterprise_id` (IAM user guide, "Available keys for OIDC federation", GitHub tab; usable only in trust policies). **`event_name` is not supported**, so the trust policy cannot require `workflow_dispatch`: the workflow guard (`github.event_name == 'workflow_dispatch'`) stays the only check on the event, and `ref` limits prod tokens to `main` and `v*` tags. `actor_id` pins the immutable user id. **Residual risk**: IAM cannot read `triggering_actor`, so a collaborator with write access who re-runs a prod run started by the owner could get a prod token; the workflow guard on `github.triggering_actor` covers it, and the risk is nil while the owner is the only collaborator. Adding a second prod deployer is a trust-policy change.
- **Bedrock** (ADR-0004, NFR-017): the boundary allows `bedrock:InvokeModel` only on `arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.*` and on `arn:aws:bedrock:eu-*::foundation-model/*` with `ArnLike bedrock:InferenceProfileArn` = that profile ARN (the AWS-documented pattern for cross-region inference; `bedrock:InferenceProfileArn` is an ARN-typed key, so Access Analyzer requires the `Arn*` operators). Explicit Denies block any other profile or model ARN (`DenyBedrockNonEu`: `global.`, `us.`, `apac.`, application profiles, region-less global model ARNs) and any foundation model reached without an `eu.` profile (`DenyBedrockDirect`, `ArnNotLike`: a negated operator also matches when the key is absent, so a direct model call with no profile is denied). The region guard of the boundary exempts `bedrock:InvokeModel*`, because the EU profile routes requests to other EU regions.
- **Malware scan** (ADR-0009): the boundary allows `s3:GetObjectTagging`/`s3:PutObjectTagging`; the documents **bucket policy** (CDK) restricts tag writes to the scanner and `doc-processor` roles and gates reads on `scan-status=clean`. The CFN policy allows the container-image Lambda: `ecr:BatchGetImage`, `GetDownloadUrlForLayer`, `GetRepositoryPolicy`, `SetRepositoryPolicy` on `cdk-tph<env>-container-assets-<acct>-eu-west-1` only.
- **Cross-env guards**: IAM rejects a wildcard in the service (vendor) segment of a resource ARN (`CreatePolicy`: "Resource vendor must be fully qualified and cannot contain regexes"; Access Analyzer does **not** report it), so the guards list one ARN pattern per service (region and account `*`).
  - **Boundary** `DenyOtherEnv`: the other env's S3 buckets (`truffe-pet-health-<other>-*`, `cdk-tph<other>-*`), DynamoDB tables, SQS queues, SNS topics, Lambda functions (`truffe-pet-health-<other>-*`, `TruffePetHealth-<Other>-*`) and SSM parameters (`/truffe-pet-health/<other>*`). It is defense in depth: every boundary Allow is already scoped to the env's names or tag, or to resources that are not per env (default event bus with source `truffe.*`, SES identities, Bedrock, account-level actions, the `Truffe/<env>/*` metric namespace), so the boundary grants nothing on the other env. The Deny is kept for the services whose resource policies (bucket, queue, topic, function, table policies) could grant a role session directly, and for SSM SecureStrings (app secrets). Other services (logs, Step Functions, EventBridge, SES configuration sets) rely on the Allow scoping plus `DenyOtherEnvTags` (`aws:ResourceTag/Environment=<other>` on every action); the boundary has no room left for them (size budget).
  - **CFN part 4** `DenyOtherEnvResources`: the same plus every service the CFN policies name by env: Step Functions, CloudWatch Logs (`*truffe-pet-health-<other>-*`, `/truffe-pet-health/<other>/*`, `*TruffePetHealth-<Other>-*`), EventBridge rules and buses, Scheduler, CloudWatch alarms and dashboards, CloudFormation stacks, IAM roles, KMS aliases, the ECR container-assets repository, Budgets and SES configuration sets; `DenyOtherEnvTaggedResources` covers the tagged resources.
  - The CFN policies also deny any change to the project's IAM policies, deploy roles and maintainer roles, IAM users/keys, OIDC/SAML providers, and the hosted zone itself.
- **Route 53**: record changes only in `<HOSTED_ZONE_ID>`, with `route53:ChangeResourceRecordSetsNormalizedRecordNames`. dev: `dev.<domain>` and `*.dev.<domain>`. prod: `app.`, `api.`, `bounce.`, `_dmarc.`, `*._domainkey.` and the ACM validation names `_*.app.` / `_*.api.`, with an explicit Deny on any dev name. The apex is never writable. Tighten the patterns to the exact domain once it is known.
- **Conditions checked against the Service Authorization Reference** (programmatic SAR JSON, 2026-12-02): `cognito-idp:CreateUserPool` supports `aws:RequestTag/*` (no resource type, so `Resource: "*"`); `acm:RequestCertificate` supports `aws:RequestTag/*` and `acm:AddTagsToCertificate` both request and resource tags; `cloudfront:CreateDistributionWithTags` is **not** an IAM action (the API authorises `cloudfront:CreateDistribution` + `cloudfront:TagResource`), and `CreateDistribution`, `CreateFunction`, `CreateOriginAccessControl` and `CreateResponseHeadersPolicy` have **no resource type**, so they must be allowed on `"*"` (the former ARN-scoped grants could never match); `logs:PutResourcePolicy`, `DeleteResourcePolicy` and `DescribeResourcePolicies` have no resource type (account-level, max 10 resource policies per region, shared by dev and prod); Budgets actions are `budgets:ModifyBudget`/`ViewBudget`/`TagResource`/`UntagResource`/`ListTagsForResource` on `budget/<name>`; `apigateway:TagResource`/`UntagResource` do not exist (HTTP API tags are `apigateway:POST`/`DELETE` on `/tags/*`).
- **Still unverifiable without a deploy** (they fail closed with `AccessDenied`, never open). If the first deploy fails on one of them, copy the exact action and resource from the CloudFormation event and relax **only** the statement named here, with a changelog entry (the full procedure is the AccessDenied section of `docs/runbooks/platform-foundation.md`, T077):

  | Point | Statement (file) | Relaxation if denied |
  |---|---|---|
  | HTTP API child resources (routes, integrations, authorizer, stage, tag removal) evaluated with the API's `aws:ResourceTag/Environment` | `HttpApiManageEnvApi` (CFN part 3) | drop its `Condition` for the denied verb only, or split `/apis/*/routes*`, `/apis/*/integrations*`, `/tags/*` into an unconditioned statement |
  | `CreateDistribution` also listing `cloudfront:CreateConnectionGroup` / `GetVpcOrigin` in the SAR operation map (only used by connection groups and VPC origins) | `CloudFrontCreateTaggedDistribution` (CFN part 3) | add the denied action to that statement (`Resource: "*"`, keep the `aws:RequestTag` condition) |
  | Budgets also mapping to the legacy `aws-portal:ModifyBilling`/`ViewBilling` (retired for accounts on fine-grained billing actions) | `BudgetsOfEnv` (CFN part 3) | add the denied `aws-portal:*Billing` action with `Resource: "*"` in a new statement, only if the account still uses the legacy billing actions |
  | `Fn::GetStackOutput` from Web (eu-west-1) to EdgeCert (us-east-1) with the stack's execution role | `ResolveEnvStackOutputs` (CFN part 4) | none expected: the statement already covers both regions; if CloudFormation still fails, check that `CDKToolkit-tph<env>` exists in us-east-1 and that the EdgeCert stack deployed first |
  | EventBridge to CloudWatch Logs delivery with `aws:SourceArn` | `AWS::Logs::ResourcePolicy` in the Workflows stack (CDK, not IAM JSON) | if `FailedInvocations` > 0 on `truffe-pet-health-<env>-scan-completed-log`, drop `aws:SourceArn` from `logs:CreateLogStream` first |
- **Accepted trade-offs**: CloudFront OAC, cache and response-headers policies and functions cannot be tagged, so both envs' CFN roles may manage any of them; their `Create*` actions and `CreateDistribution` have no resource type, so they are allowed on `"*"` (distribution creation and `TagResource` still require `aws:RequestTag/Environment=<env>`, and the other env's tagged distributions stay denied by `DenyOtherEnvTaggedResources`). `POST /domainnames` (API Gateway custom domain creation) cannot be scoped by name, so a dev template could create the prod API host name (deploy-time conflict, not an escalation). SES `SendEmail` is allowed on any identity of the account (the domain is not known yet); the configuration set is env-scoped. The operator's DLQ redrive needs `sqs:SendMessage` on the destination queues of both envs. Account-wide items (OIDC provider, Bedrock/SES/Lambda quotas, SES reputation, the hosted zone, CloudTrail) are shared (ADR-0016).
- **No Secrets Manager**: app secrets are SSM SecureStrings under `/truffe-pet-health/<env>/` (NFR-013); the boundary denies `secretsmanager:*`.

## Validation

Local checks (done for every change): all JSON parses, `"Version": "2012-10-17"`, unique `Sid`s per file, no Allow of `"Action": "*"` (Allow statements on `"Resource": "*"` only for actions that have no resource-level permissions, or with a condition), rendered size ≤ 6,144 characters (2,048 for trust policies). Since T070 the actions are also checked against the programmatic Service Authorization Reference (`https://servicereference.us-east-1.amazonaws.com/v1/<service>/<service>.json`): every action pattern must match a real action, and an action without a resource type must sit in a statement on `"*"`.

```bash
# rendered size per file (12-digit account, fallback zone id)
for f in $(find iam -name '*.json'); do
  printf '%6d %s\n' "$(sed -e 's/<AWS_ACCOUNT_ID>/123456789012/g' -e 's/<HOSTED_ZONE_ID>/NO-ZONE-CONFIGURED-YET/g' "$f" | tr -d '[:space:]' | wc -c)" "$f"
done
```

**Every policy is validated with Access Analyzer before apply** (since 2026-12-16): run the commands below after any change and before `apply-iam.sh`; the target is 0 `ERROR` and 0 `SECURITY_WARNING`. Access Analyzer does not check the IAM rule that a resource ARN's service segment must be literal, so also run the grep below (it must print nothing). Run Access Analyzer on the rendered files (identity policies) and on the trust policies:

```bash
AWS_ACCOUNT_ID=<AWS_ACCOUNT_ID> bash iam/apply-iam.sh --dry-run --hosted-zone-id <HOSTED_ZONE_ID>   # renders .tmp/iam-rendered
for f in $(find .tmp/iam-rendered -name '*.json' ! -name '*trust-policy*'); do
  echo "== $f"; aws accessanalyzer validate-policy --region eu-west-1 --policy-type IDENTITY_POLICY \
    --policy-document "file://$f" --query 'findings[].[findingType,issueCode,findingDetails]' --output table
done
for f in .tmp/iam-rendered/github-actions/trust-policy-*.json .tmp/iam-rendered/maintainers/maintainer-role-trust-policy.json; do
  echo "== $f"; aws accessanalyzer validate-policy --region eu-west-1 --policy-type RESOURCE_POLICY \
    --validate-policy-resource-type AWS::IAM::AssumeRolePolicyDocument \
    --policy-document "file://$f" --query 'findings[].[findingType,issueCode]' --output table
done
grep -rnE '"arn:aws[a-z-]*:[^:"]*[*?]' .tmp/iam-rendered   # wildcard service segment: CreatePolicy would reject it
```

On Git Bash (Windows), pass `file://$(cygpath -m "$f")` to `aws.exe`.

Accepted non-blocking findings (2026-12-16 run, account 704031302855):
- `SUGGESTION ALLOW_WITH_UNSUPPORTED_TAG_CONDITION_KEY_FOR_SERVICE` on CFN part 3 (`cognito-idp:ListUsers*` under `aws:ResourceTag/Environment`: never granted; the synthesised stacks do not use it, and if a CloudFormation handler ever needs it, the deploy fails closed with `AccessDenied`) and on the admin policy (`acm`, `cloudfront`, `cognito-idp`, `kms` actions under `aws:ResourceTag/Project`: those actions are simply not granted by that statement; fail closed).
- Trust policies: `SUGGESTION CONFIRM_AUDIENCE_CLAIM_TYPE` and `WARNING SPECIFIC_GITHUB_REPO_AND_BRANCH_RECOMMENDED`. The `sub` is an exact `StringEquals` on the immutable form `repo:<owner>@<owner_id>/<repo>@<repo_id>:environment:<env>` (no wildcard); the analyzer does not parse that form. Prod also pins `ref`, `actor` and `actor_id`.
- `PASS_ROLE_WITH_STAR_IN_RESOURCE` does not apply (PassRole is prefix-scoped).

## Keeping dev and prod in sync

The prod files are the dev files with the env tokens swapped, plus these prod-only differences:
- boundary: no `s3:PutBucketPolicy` / `s3:DeleteBucketPolicy`;
- CFN part 3: prod DNS names + `Route53DenyDevNames`, API domain `api.*`, SES identity `identity/*` + `DenyDevDomainAndIdentities`;
- CFN part 4: `NeverDestroyProdData` (no table, backup, user pool or bucket deletion, no key disable or deletion);
- deploy policy: dev only has `InvokeDevAvSelftest` (the AV self-test exists only in dev).

Check after an edit: `diff <(sed -e 's/prod/dev/g; s/Prod/Dev/g' cdk/cfn-execution-policy-prod-1-compute-data.json) cdk/cfn-execution-policy-dev-1-compute-data.json` should show only the intentional differences.

### One-time ECR lifecycle policy (runbook §16.1)

The ECR lifecycle policy on the CDK bootstrap repositories `cdk-tph{dev,prod}-container-assets-<account>-eu-west-1` is applied once per environment with the account ADMIN profile (it needs `ecr:PutLifecyclePolicy` and `ecr:GetLifecyclePolicy`). The deploy role and the maintainer roles do not apply it. No policy JSON in this folder changes.

## Changelog of permission changes

| Date | Feature | Change | Why |
|---|---|---|---|
| 2026-11-28 | scaffold | Baseline policies | Factory template |
| 2026-11-28 | architecture (phase 4) | **Region eu-west-3 → eu-west-1** everywhere (us-east-1 kept for EdgeCert) | Owner decision |
| 2026-11-28 | architecture (phase 4) | Split every app-facing policy **per env** (`dev`/`prod`): boundary `truffe-pet-health-<env>-app-permissions-boundary`, CFN execution policy in 4 parts per env, deploy policy per env; Denies on the other env's names and `Environment` tag | ADR-0016 (one shared account) |
| 2026-11-28 | architecture (phase 4) | CDK qualifiers `tphdev`/`tphprod` replace `hnb659fds` in the deploy policies (deploy, file/image publishing, lookup roles; bootstrap version parameter `/cdk-bootstrap/tph<env>/version`); new GitHub variable `CDK_QUALIFIER` | ADR-0016, ADR-0009 (image publishing) |
| 2026-11-28 | architecture (phase 4) | Trust policies match the **immutable** OIDC subject `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:<env>`; prod adds `actor`, `actor_id` and `ref` (main or `v*` tags). `event_name` not supported by AWS: left to the workflow guard | ADR-0015, repo OIDC settings |
| 2026-11-28 | architecture (phase 4) | Boundary: Bedrock `InvokeModel` on `eu.` profiles in eu-west-1 + EU foundation models through them, Denies for everything else; S3 object tagging; `events:PutEvents` (source `truffe.*`); `cloudwatch:PutMetricData` (namespace `Truffe/<env>/*`); SES send; Cognito `AdminUserGlobalSignOut`, `AdminSetUserMFAPreference`, `AdminListUserAuthEvents`; Step Functions Start/Describe/Stop; CDK cross-region export parameters; explicit **Deny of `dynamodb:Scan`/PartiQL** on all project tables and of Update/Delete/BatchWrite on the audit table. Removed Secrets Manager, Lambda-wide SES, Cognito tables without env tag | ADR-0004, ADR-0009, ADR-0013, data-model §15, architecture §17 |
| 2026-11-28 | architecture (phase 4) | CFN execution: ECR pull on the env's CDK container-assets repo; KMS CMK create/manage by tag; Scheduler schedules; Step Functions; SES v2 identities and configuration sets; Route 53 on `<HOSTED_ZONE_ID>` with per-env record names; ACM in eu-west-1 and us-east-1; API Gateway HTTP API + custom domain; CloudFront distributions by tag; Budgets; service-linked roles for API Gateway, Cognito email, SES; roles only with the env's boundary; attach only `AWSLambdaBasicExecutionRole`. Removed GuardDuty, WAF, application auto scaling, Secrets Manager | ADR-0009, ADR-0012, ADR-0013, ADR-0014, data-model §13 |
| 2026-11-28 | architecture (phase 4) | Maintainers made env-aware: read-only on both envs (+ Step Functions executions, DLQ attributes, scanner alarms, audit tables Query only, Bedrock model metadata), operator full on dev and support-level on prod (purge redrive, DLQ redrive, SES suppression, AV updater run), admin break-glass with Denies on prod tables, all audit items, prod keys and buckets, hosted zone; KMS decrypt of project keys denied to all maintainer levels | ADR-0013, ADR-0016 |
| 2026-11-28 | architecture (phase 4) | `apply-iam.sh`: per-env policies and roles, size check, `--hosted-zone-id`, `--with-secrets` (SecureStrings `api/cursor-hmac-key`, `api/email-hmac-key` per env), `--dry-run`, prints per-env bootstrap commands for eu-west-1 and us-east-1 and the `gh variable set` commands | ADR-0016, data-model §15 |
| 2026-12-02 | 000 (T070 reconciliation) | **CFN part 3**: `cloudfront:CreateDistribution` (+ `TagResource`) moved to `Resource: "*"` (still `aws:RequestTag/Environment`); new `CloudFrontCreateUntaggableConfig` (`CreateOriginAccessControl`, `CreateResponseHeadersPolicy`, `CreateFunction` on `"*"`); `cloudfront:ListTagsForResource` added to `CloudFrontUntaggableConfig`; removed the non-existent actions `cloudfront:CreateDistributionWithTags`, `apigateway:TagResource`, `apigateway:UntagResource` | SAR: these `Create*` actions have no resource type, so the ARN-scoped grants never matched (the Web stack could not have been created); invalid actions fail Access Analyzer; the Function read handler lists tags |
| 2026-12-02 | 000 (T070 reconciliation) | **CFN part 4**: `ResolveEnvStackOutputs` = `cloudformation:DescribeStacks` on `stack/TruffePetHealth-<Env>-*/*` (both regions) | Weak cross-stack references (`Fn::GetStackOutput`, including Web eu-west-1 → EdgeCert us-east-1) are resolved with the consuming stack's execution role |
| 2026-12-02 | 000 (T070 reconciliation) | **CFN part 2**: `logs:DeleteResourcePolicy` and `logs:DescribeIndexPolicies` (account-level), `logs:*DataProtectionPolicy` (adds `Get`) on env log groups, `sns:GetDataProtectionPolicy` on env topics; removed `parameter/cdk/exports/TruffePetHealth-<Env>-*` | `AWS::Logs::ResourcePolicy` update/delete (Workflows events-to-logs policy) and the LogGroup/Topic read handlers; no strong cross-region references any more |
| 2026-12-02 | 000 (T070 reconciliation) | **CFN part 1**: `s3:DeleteBucket*` (was `DeleteBucket` + `DeleteBucketPolicy`), `s3:TagResource`, `s3:UntagResource` on env buckets (prod `NeverDestroyProdData` still denies `s3:DeleteBucket`) | `AWS::S3::Bucket` create/update handlers (tags via `TagResource`, removal of lifecycle/CORS/encryption/website config on update) |
| 2026-12-02 | 000 (T070 reconciliation) | **Boundaries**: removed `CdkExports` (SSM `/cdk/exports/*`); budget now 325 (dev) / 356 (prod) characters | Unused under `defaultCrossStackReferences: weak`; every app-role statement of the 4 synthesised modes (scanner, updater, self-test, API platform, scheduler, trigger, bucket-notification and auto-delete providers) is inside the boundary unchanged |
| 2026-12-02 | 000 (T070 reconciliation) | **Deploy policies**: dev adds `InvokeDevAvSelftest` (`lambda:InvokeFunction` on `function:truffe-pet-health-dev-av-selftest`, not in prod); both drop `s3:GetObject` on the web bucket objects | deploy.yml (T071) runs the AV self-test after each dev deploy; `s3 sync`/`s3 cp` uploads need only List/Put/Delete. Image publishing (`cdk-tph<env>-image-publishing-role`, eu-west-1) was already assumable |
| 2026-12-02 | 000 (T070 reconciliation) | No change: trust policies, maintainer policies (names checked against the synthesised `av-scan-dlq`, `av-definitions-updater`, alarm and log-group names), `apply-iam.sh` (no new file) | Reviewed; KMS key-policy Deny (PFR-008) and scan-gate bucket policy (PFR-011) checked against ADR-0013/ADR-0009 |
| 2026-12-16 | 000 (first apply) | **Boundaries**: `DenyOtherEnv` lists explicit per-service ARNs (S3 env and `cdk-tph<other>-*` buckets, DynamoDB, SQS, SNS, Lambda, SSM) instead of `arn:aws:*:*:*:*...`; `Events` uses `ForAllValues:StringLike` on `events:source` plus `Null events:source = false`; `BedrockEuModels` uses `ArnLike` and `DenyBedrockDirect` uses `ArnNotLike` on `bedrock:InferenceProfileArn`; `DenyScan` and `AuditAppendOnly` use account `*` (broader Deny); removed `cognito-idp:ListUsers*` from `CognitoAdmin` (never effective: `ListUsers` does not support `aws:ResourceTag`, and no app code calls it). **CFN part 4**: `DenyOtherEnvResources` lists explicit per-service ARNs (25 patterns) instead of the 4 wildcard-vendor ARNs | IAM `CreatePolicy` rejected the boundary (MalformedPolicyDocument: resource vendor must be fully qualified; part 4 had the same pattern and would have failed next); Access Analyzer `MISSING_QUALIFIER` (multi-valued `events:source`) and `STRING_LIKE_OPERATOR_WITH_ARN_CONDITION_KEYS`. All rendered policies now validate with 0 ERROR / 0 SECURITY_WARNING |
| 2026-12-16 | 000 (first dev deploy) | **CFN part 3** (dev, prod): new `ApiTagOnCreate` statement, `apigateway:TagResource` on `/apis*` and `/domainnames*` with `aws:RequestTag/Environment = <env>`. API Gateway now authorises tagging on create (stage creation was denied). Access Analyzer still reports this action as `INVALID_ACTION` (its catalog lags); IAM accepts it and API Gateway requires it. |
| 2026-12-19 | 001 (T007) | **Boundaries** (dev, prod), `CognitoAdmin`: `cognito-idp:AdminListUserAuthEvents` replaced by `cognito-idp:Admin*Auth*` (matches `AdminInitiateAuth`, `AdminRespondToAuthChallenge`, `AdminListUserAuthEvents`, `AdminUpdateAuthEventFeedback`, `AdminGetUserAuthFactors`; still on `userpool/*` with `aws:ResourceTag/Environment = <env>`); 12 characters saved per boundary. Nothing added for `SignUp`, `ResendConfirmationCode`, `ChangePassword`, `RevokeToken`: the Cognito developer guide ("List of API operations grouped by authorization model") states that IAM policies apply **only** to IAM-authorized management and user operations; these four are public or token-authorized (access token, refresh token), and the Service Authorization Reference lists them with no resource type, so a boundary cannot restrict them even when the Lambda SDK signs the call with SigV4. **CFN execution policies**: no change. Cognito trigger wiring (`lambda:AddPermission`/`RemovePermission` for `cognito-idp.amazonaws.com` on `truffe-pet-health-<env>-cognito-*`) is already covered by part 1 `LambdaEnvFunctions` (`lambda:*` on `function:truffe-pet-health-<env>-*`), and `UpdateUserPool` (Lite tier, `LambdaConfig`) and the new server client by part 3 `cognito-idp:*` on `userpool/*`; no part 5, `apply-iam.sh` unchanged. Size table: CFN part 3 re-measured (the 2026-12-16 `ApiTagOnCreate` statement had not been counted) | plan.md 001 "IAM impact" (server-side sign-in with `AdminInitiateAuth`/`AdminRespondToAuthChallenge`, D7/D8), FR-015, NFR-013 |
| 2026-12-19 | 001 (T057 reconciliation) | **No policy change.** Synthesised dev, prod (`allowNoDomain`) and dev domain mode: the 5 `cognito-*` trigger roles, `api-identity`, `api-platform` (`dynamodb:GetItem` on the main table) and the separate `TriggersPostConfirmationPoolPolicy` (`cognito-idp:AdminUserGlobalSignOut` on the env pool) are all inside the env boundary (`DdbItems`, `Logs`, `NoResourceLevel`, `SsmConfig` + `KmsViaService`, `Ses`, `CognitoAdmin`); every role carries the env boundary. CFN execution policies already cover the new resources (CloudFormation resource schemas, eu-west-1): `AWS::Lambda::Permission` for `cognito-idp.amazonaws.com` (part 1 `LambdaEnvFunctions`), `AWS::Cognito::UserPool` update with `LambdaConfig` + `UserPoolTier: LITE` and the second `AWS::Cognito::UserPoolClient` (part 3 `CognitoManageEnvPool`; no SMS role, KMS sender or client secret, so the conditional `iam:PassRole`/`kms:*`/`secretsmanager:*` handler permissions are not exercised), `AWS::IAM::Policy` (part 4 `CreateEnvRolesOnlyWithEnvBoundary` + `ManageEnvRolesLifecycle`), the `identity-errors` alarm and the dashboard (part 2). The maintainer **operator** policy (with readonly) covers the identity acceptance suite on the dev pool. Sizes unchanged; no part 5, no re-bootstrap. Report: `docs/quality/001-identity-access-i18n-pwa/iam-reconciliation.md` | T057, NFR-013 |
| 2026-12-20 | 001 (T081, wave 5b A3) | **Boundaries** (dev, prod), `CognitoAdmin`: added the explicit action `cognito-idp:AdminSetUserPassword` (still on `userpool/*` with `aws:ResourceTag/Environment = <env>`); +35 characters, budget now **94** (dev) / **129** (prod). The `cognito-idp:AdminSetUser*` fold was rejected: it would also grant `AdminSetUserSettings` (legacy per-user MFA options), which is not needed, and the budget allows the exact action. `AssociateSoftwareToken`, `VerifySoftwareToken` and `RevokeToken` are token-authorised (server-client access/refresh token, not IAM), so no statement; `ChangePassword` is no longer called. **Pre-token trigger role** (`cognito-pre-token`): `ssm:GetParameter` on `parameter/truffe-pet-health/<env>/auth/server-client-id` is already inside `SsmConfig` (`ssm:GetParameter*` on `parameter/truffe-pet-health/<env>*`, a String parameter, no KMS) and its log group inside `Logs`; no change. **CFN execution policies**: no change. The new `AWS::SSM::Parameter` `/truffe-pet-health/<env>/auth/*` is covered by part 2 `SsmEnvParameters` (`Put/Delete/Get/AddTags/RemoveTags/ListTags` on `parameter/truffe-pet-health/<env>/*`); `UserPoolTier: ESSENTIALS` and `LambdaConfig.PreTokenGenerationConfig` (V2_0) by part 3 `CognitoManageEnvPool` (`cognito-idp:*` on the env-tagged pool); `lambda:AddPermission` for `cognito-idp.amazonaws.com` on the new `truffe-pet-health-<env>-cognito-pre-token` function by part 1 `LambdaEnvFunctions`; the new role by part 4 (boundary-conditioned `CreateRole`/`PutRolePolicy`, `AttachRolePolicy` of `AWSLambdaBasicExecutionRole`). No part 5, `apply-iam.sh` unchanged, no re-bootstrap. Validated offline (SSO token expired): JSON, Version, unique Sids, wildcard-vendor grep, `apply-iam.sh --dry-run` size check; **Access Analyzer to re-run before apply** | plan.md 001 "IAM impact, update 2026-12-20" (F-2 / N1, T076), FR-012, NFR-013 |
| 2026-12-20 | 001 (T090, D19 async replay) | **No JSON and no CFN change.** New role of `identity-signup-replay` (per env, inside the boundary): `cognito-idp:AdminGetUser` and `AdminDeleteUser` on the env pool, `dynamodb:PutItem` and `UpdateItem` on the main table. `api-identity`: `cognito-idp:AdminDeleteUser` **removed** (the role keeps `AdminGetUser`, the Admin auth/MFA actions and the pool scope), `lambda:InvokeFunction` on the replay function only (`grantInvoke`, identity policy). The boundaries already allowed all of it (`CognitoAdmin`, `DdbItems`, `SfnLambda`): unchanged, budgets unchanged. CFN part 1 `lambda:*` on `function:truffe-pet-health-<env>-*` covers `PutFunctionEventInvokeConfig` (0 retries, 60 s, no destination). Checked on the synthesised dev template | D19, CL-03 amendment, plan 001 IAM impact |
| 2026-12-02 | 000 (CR-10) | One-time ECR lifecycle policy on `cdk-tph{dev,prod}-container-assets-<account>-eu-west-1` (runbook §16.1), applied with the account ADMIN profile (`ecr:PutLifecyclePolicy`, `ecr:GetLifecyclePolicy`) | Not by the deploy role or the maintainer roles; no policy JSON change |
| 2026-12-22 | 002 (T008) | **Boundaries** (dev, prod), `NoResourceLevel`: added `ses:DeleteSuppressedDestination` (FR-192, `api-admin` clears a user's address from the account-level SES suppression list). The Service Authorization Reference (programmatic SAR, 2026-12-22) lists one optional resource type, `tenant` (`arn:aws:ses:<region>:<acct>:tenant/<name>/<id>`, SES multi-tenant feature); the account-level suppression list has no ARN and the project uses no SES tenant, so `Resource: "*"` is the only grant that matches; +34 characters, budget now **60** (dev) / **95** (prod). Everything else the 5 new functions, the `account-purge` state machine and the Scheduler role need is already inside the boundary (checked per plan table): `CognitoAdmin` (`AdminDeleteUser`, `Admin*Group*`, `Admin*ableUser`, `AdminSetUserMFAPreference`, `AdminUpdateUserAttributes`, `AdminGetUser`, `AdminUserGlobalSignOut`), `SfnLambda` (`states:StartExecution`/`DescribeExecution` on `truffe-pet-health-<env>-*`, `lambda:InvokeFunction` for the SFN and Scheduler roles), `SqsSns` (`sqs:SendMessage` for the `export-failed` on-failure destination; SSE-KMS via `KmsViaService` sqs), `NoResourceLevel` (SFN log delivery, X-Ray), `Logs` (`/truffe-pet-health/<env>/states/account-purge`), `DdbItems`, `S3Env`, `Ses`, `SsmConfig`. **CFN execution policies**: no change; part 4 `PassEnvRolesToAppServices` already allows `iam:PassRole` to `states.amazonaws.com` and `scheduler.amazonaws.com` on `TruffePetHealth-<Env>-*`/`truffe-pet-health-<env>-*`; part 2 covers the state machine (`QueuesTopicsStateMachines`, log delivery in `AccountLevelReadsAndLogDelivery`), the schedule (`EventRulesAndSchedules`, `schedule/*/<env prefix>`), the queue and the log group (`LogGroupsOfEnv`); part 1 the Lambda event-invoke config. **Operator**: `AdminAddUserToGroup`/`AdminRemoveUserFromGroup` moved from `CognitoFullUserOpsDevOnly` to `CognitoSupportBothEnvs` (first staff admin bootstrap and recovery on the prod pool; `AdminListGroupsForUser` was already there); `TriggerAvDefinitionsUpdater` renamed `InvokeMaintenanceFunctions` and extended to `function:truffe-pet-health-dev-account-jobs` (dev clock override). Purge ops unchanged: dev `StartExecution`/`RedriveExecution` already in `StepFunctionsOpsDev`, prod `RedriveExecution` in `RedriveFailedProdPurges`, Describe/List in read-only; prod `StartExecution` stays denied (`NoProdStartsOrProdItemWrites`: a manual start would bypass `startAccountDeletion`). **Read-only**: no change (`StepFunctionsExecutionsBothEnvs` already covers `states:Describe*`/`List*` on the env state machines and executions). Validated: JSON, Version, unique Sids, wildcard-vendor grep, `apply-iam.sh --dry-run`, `tests/contract/workflows.test.ts`, Access Analyzer 0 findings on the changed files (account 704031302855). Re-apply with `apply-iam.sh` before the T041 deploy; no re-bootstrap | plan.md 002 "IAM impact", FR-192, FR-190, NFR-013 |
| 2026-12-23 | 003 (T006) | **Boundaries** (dev, prod): no change; budget stays **60** (dev) / **95** (prod). Checked per plan Lambda table against the Service Authorization Reference: `DdbItems` `dynamodb:*Item` + `Query` on `table/truffe-pet-health-<env>-*` (also matches `index/GSI1`, `index/LSI1`; `TransactWriteItems` is not an IAM action, it is authorised per item as `PutItem`/`UpdateItem`/`DeleteItem`/`ConditionCheckItem`); `S3Env` `s3:PutObject*` (incl. `PutObjectTagging`), `s3:GetObject*`, `s3:DeleteObject`, `s3:DeleteObjectVersion`, `s3:ListBucket*` (incl. `ListBucketVersions`); `KmsViaService` (s3); `SfnLambda` (`api-pets` crop invoke of `doc-processor`, `states:StartExecution`/`DescribeExecution` on `pet-purge` for `api-pets` and `account-jobs`, SFN role `lambda:InvokeFunction`); `SqsSns` `sqs:SendMessage` on `pets-failed` (SFN `Catch` and `doc-processor` on-failure destination, SSE-SQS so no KMS); `NoResourceLevel` (SFN log delivery, X-Ray); `Logs` (`/truffe-pet-health/<env>/states/pet-purge`). **CFN execution policies**: no change. Part 4 role patterns `role/truffe-pet-health-<env>-*` already match `truffe-pet-health-<env>-doc-processor-role` with the boundary condition, and `PassEnvRolesToAppServices` covers lambda/states/events; part 2 covers the `pet-purge` state machine, the `scan-completed-photos` rule, the `pets-failed` queue (+ queue policy via `SetQueueAttributes`), the log group and the alarm; part 1 `lambda:*` covers the event-invoke config and the EventBridge `AddPermission`. **Operator**: `DeadLetterQueueRedriveBothEnvs` extended to `truffe-pet-health-*-pets-failed` (`ReceiveMessage`/`DeleteMessage` triage; `GetQueueAttributes` is in read-only); `RedriveFailedProdPurges` extended to `execution:truffe-pet-health-prod-pet-purge:*`; new `ProdAppConfigLimits` (`dynamodb:UpdateItem` on `table/truffe-pet-health-prod-main` with `ForAllValues:StringEquals dynamodb:LeadingKeys = CONFIG#app` + `Null false`); `dynamodb:UpdateItem` moved out of `NoProdStartsOrProdItemWrites` into the new `NoProdItemUpdatesButAppConfig` Deny (`ForAnyValue:StringNotEquals dynamodb:LeadingKeys CONFIG#app` on `table/truffe-pet-health-prod-*`). Dev start/redrive/describe/list on `pet-purge` and dev `CONFIG#app` were already covered (`StepFunctionsOpsDev`, `DevMainTableDataFixes`, read-only). Prod `StartExecution` on `pet-purge` stays denied (same reason as 002: a manual start bypasses the API deletion flow and the `PETPURGE` reconciler). Operator 4,283 -> 4,961 characters. **Read-only**: no change (`StepFunctionsExecutionsBothEnvs`, `ProjectLogsBothEnvs`, SQS discovery cover the new resources). Validated: JSON, Version, unique Sids, `apply-iam.sh --dry-run --with-maintainer-roles`; **Access Analyzer to re-run before apply** (SSO token expired). Re-apply with `apply-iam.sh --with-maintainer-roles` (operator policy only); no re-bootstrap | plan.md 003 "IAM impact", FR-055, FR-056, FR-057, NFR-013 |
