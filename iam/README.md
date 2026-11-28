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
| `github-actions/deploy-policy-<env>.json` | `truffe-pet-health-<env>-github-deploy` | deploy role of the env | Assume the env's `cdk-tph<env>-*` roles (eu-west-1: deploy, file/image publishing, lookup; us-east-1: deploy, file publishing), read `/cdk-bootstrap/tph<env>/version`, `DescribeStacks` on `TruffePetHealth-<Env>-*`, sync the env's web bucket, invalidate the env's distribution |
| `cdk/cfn-execution-policy-<env>-{1..4}-*.json` | `truffe-pet-health-<env>-cdk-cfn-execution-<part>` (4 parts, size limit) | CDK CloudFormation execution role of the env (via `cdk bootstrap --cloudformation-execution-policies`) | What CloudFormation may create in that env. Replaces `AdministratorAccess` |
| `cdk/app-permissions-boundary-<env>.json` | `truffe-pet-health-<env>-app-permissions-boundary` | **every** role CDK creates in the env (`PermissionsBoundary.of(app)`) | The most any Lambda, state machine, scheduler or custom-resource role can ever do |
| `maintainers/maintainer-readonly-policy.json` | `truffe-pet-health-maintainer-readonly` | all maintainers | Console read access to both envs (metadata, logs, metrics, alarms, DLQ depth, Step Functions executions, costs), dev main-table items, audit tables (Query only). No KMS decrypt of user content |
| `maintainers/maintainer-operator-policy.json` | `truffe-pet-health-maintainer-operator` | operators (with readonly) | Cognito support (full in dev, sign-out/disable/enable in prod), cache invalidation, alarm muting, DLQ redrive (incl. `av-scan`), SES suppression list, manual `av-definitions-updater` run, Step Functions ops in dev and redrive of failed prod purges, dev main-table fixes, on-demand backups |
| `maintainers/maintainer-admin-policy.json` | `truffe-pet-health-maintainer-admin` | break-glass admins (with readonly) | Full control of `truffe-pet-health-*` resources in both envs, with Denies (see below) |
| `maintainers/mfa-enforcement-policy.json` | `truffe-pet-health-mfa-enforcement` | IAM group of maintainers (IAM-user setup only) | Denies everything until the user signs in with MFA |
| `maintainers/maintainer-role-trust-policy.json` | trust of `truffe-pet-health-maintainer-*` | roles | Principals of the account tagged `Project=truffe-pet-health`, with MFA no older than 12 h |
| `apply-iam.sh` | | | Idempotent apply script (see the apply order) |

### Size limits

A customer managed policy holds at most **6,144 characters, whitespace excluded**. A permissions boundary must be **one** managed policy, so the boundaries are compacted (about 5,950 characters each, rendered) instead of split. Add statements with care. The CFN execution policy is split into 4 parts (all attached by `cdk bootstrap`). `apply-iam.sh` refuses to apply a rendered file over the limit. An IAM Identity Center inline policy may hold 10,240 characters, so "readonly + operator" or "readonly + admin" fit in one merged inline policy.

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
- **Operator**: no prod item writes, no `StartExecution` in prod (only `RedriveExecution` of failed `truffe-pet-health-prod-account-purge` executions), no table/backup/user-pool/stack deletion, no KMS key policy changes, no IAM users or keys.
- **Admin**: no prod table or backup deletion, no PITR change in prod, no Update/Delete/BatchWrite on **any** audit table, no deletion, disabling or key-policy change of prod-tagged keys, no prod bucket deletion or bucket-policy/lifecycle/versioning change, no hosted zone deletion, no domain operations, no IAM users or keys, nothing outside eu-west-1/us-east-1 except global services (IAM read, STS, CloudFront, Route 53, ACM, Budgets, Cost Explorer, Health, Support).

## Security notes and decisions

- **Prod OIDC gate** (ADR-0015). AWS STS supports these GitHub claims as trust-policy condition keys: `actor`, `actor_id`, `repository`, `repository_id`, `repository_owner_id`, `workflow`, `job_workflow_ref`, `ref`, `environment`, `enterprise_id` (IAM user guide, "Available keys for OIDC federation", GitHub tab; usable only in trust policies). **`event_name` is not supported**, so the trust policy cannot require `workflow_dispatch`: the workflow guard (`github.event_name == 'workflow_dispatch'`) stays the only check on the event, and `ref` limits prod tokens to `main` and `v*` tags. `actor_id` pins the immutable user id. **Residual risk**: IAM cannot read `triggering_actor`, so a collaborator with write access who re-runs a prod run started by the owner could get a prod token; the workflow guard on `github.triggering_actor` covers it, and the risk is nil while the owner is the only collaborator. Adding a second prod deployer is a trust-policy change.
- **Bedrock** (ADR-0004, NFR-017): the boundary allows `bedrock:InvokeModel` only on `arn:aws:bedrock:eu-west-1:<acct>:inference-profile/eu.*` and on `arn:aws:bedrock:eu-*::foundation-model/*` with `bedrock:InferenceProfileArn` like that profile ARN (the AWS-documented pattern for cross-region inference). Explicit Denies block any other profile or model ARN (`global.`, `us.`, `apac.`, application profiles, direct model calls, region-less global model ARNs) and any foundation model reached without an `eu.` profile. The region guard of the boundary exempts `bedrock:InvokeModel*`, because the EU profile routes requests to other EU regions.
- **Malware scan** (ADR-0009): the boundary allows `s3:GetObjectTagging`/`s3:PutObjectTagging`; the documents **bucket policy** (CDK) restricts tag writes to the scanner and `doc-processor` roles and gates reads on `scan-status=clean`. The CFN policy allows the container-image Lambda: `ecr:BatchGetImage`, `GetDownloadUrlForLayer`, `GetRepositoryPolicy`, `SetRepositoryPolicy` on `cdk-tph<env>-container-assets-<acct>-eu-west-1` only.
- **Cross-env guards**: each boundary and each CFN policy denies every action on the other env's ARN patterns (`*truffe-pet-health-<other>-*`, `*truffe-pet-health/<other>*`, `*TruffePetHealth-<Other>-*`, `*cdk-tph<other>-*`) and on resources tagged `Environment=<other>`. The CFN policies also deny any change to the project's IAM policies, deploy roles and maintainer roles, IAM users/keys, OIDC/SAML providers, and the hosted zone itself.
- **Route 53**: record changes only in `<HOSTED_ZONE_ID>`, with `route53:ChangeResourceRecordSetsNormalizedRecordNames`. dev: `dev.<domain>` and `*.dev.<domain>`. prod: `app.`, `api.`, `bounce.`, `_dmarc.`, `*._domainkey.` and the ACM validation names `_*.app.` / `_*.api.`, with an explicit Deny on any dev name. The apex is never writable. Tighten the patterns to the exact domain once it is known.
- **Unverified ABAC points** (they fail closed with `AccessDenied` at deploy time, never open): HTTP API child resources (routes, integrations, stages) are scoped with `aws:ResourceTag/Environment` (the API's tag), API creation with `aws:RequestTag`; CloudFront `CreateDistributionWithTags` with `aws:RequestTag`; Cognito `CreateUserPool` and ACM `RequestCertificate` with `aws:RequestTag`. If the first dev deploy fails on one of them, note the exact action from the CloudFormation event and relax only that statement (for example remove the condition for `apigateway:*` on `/apis/*`), with a changelog entry.
- **Accepted trade-offs**: CloudFront OAC, cache and response-headers policies and functions cannot be tagged, so both envs' CFN roles may manage any of them. SES `SendEmail` is allowed on any identity of the account (the domain is not known yet); the configuration set is env-scoped. The operator's DLQ redrive needs `sqs:SendMessage` on the destination queues of both envs. Account-wide items (OIDC provider, Bedrock/SES/Lambda quotas, SES reputation, the hosted zone, CloudTrail) are shared (ADR-0016).
- **No Secrets Manager**: app secrets are SSM SecureStrings under `/truffe-pet-health/<env>/` (NFR-013); the boundary denies `secretsmanager:*`.

## Validation

Local checks (done for every change): all JSON parses, `"Version": "2012-10-17"`, unique `Sid`s per file, no Allow of `"Action": "*"` (Allow statements on `"Resource": "*"` only for actions that have no resource-level permissions, or with a condition), rendered size ≤ 6,144 characters.

With credentials, run Access Analyzer on the rendered files (identity policies) and on the trust policies:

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
```

Expected informational findings: wildcard service segments in the cross-env Deny ARNs (`arn:aws:*:*:*:*...`), and `PASS_ROLE_WITH_STAR_IN_RESOURCE` does not apply (PassRole is prefix-scoped).

## Keeping dev and prod in sync

The prod files are the dev files with the env tokens swapped, plus these prod-only differences:
- boundary: no `s3:PutBucketPolicy` / `s3:DeleteBucketPolicy`;
- CFN part 3: prod DNS names + `Route53DenyDevNames`, API domain `api.*`, SES identity `identity/*` + `DenyDevDomainAndIdentities`;
- CFN part 4: `NeverDestroyProdData` (no table, backup, user pool or bucket deletion, no key disable or deletion).

Check after an edit: `diff <(sed -e 's/prod/dev/g; s/Prod/Dev/g' cdk/cfn-execution-policy-prod-1-compute-data.json) cdk/cfn-execution-policy-dev-1-compute-data.json` should show only the intentional differences.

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
