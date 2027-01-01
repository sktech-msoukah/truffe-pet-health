# Runbook: platform foundation (feature 000)

Requirements: PFR-025, PFR-023, PFR-024, NFR-005, NFR-030 (ADR-0014, ADR-0015, ADR-0016). Executor: technical-writer (T076; T077 adds the AccessDenied section).

This runbook takes the **owner** from an empty AWS account to a working dev stage, then to a prod deploy. One AWS account hosts both envs (ADR-0016). Primary region: **`eu-west-1`**. `us-east-1` is used only for the `TruffePetHealth-<Env>-EdgeCert` stack and its CDK bootstrap.

IAM policy details (what each file allows, size budget, maintainer access, Access Analyzer) live in [`iam/README.md`](../../iam/README.md). This runbook gives the command sequence and links there instead of repeating it.

## Contents

1. [Conventions](#1-conventions)
2. [Prerequisites](#2-prerequisites)
3. [Account checks before the first deploy](#3-account-checks-before-the-first-deploy)
4. [Apply the IAM baseline](#4-apply-the-iam-baseline-apply-iamsh)
5. [Bootstrap CDK](#5-bootstrap-cdk-per-qualifier-and-per-region)
6. [GitHub environments, variables and branch protection](#6-github-environments-variables-and-branch-protection)
7. [Configuration before the first deploy](#7-configuration-before-the-first-deploy)
8. [First dev deploy](#8-first-dev-deploy)
9. [Verify the OIDC subject](#9-verify-the-oidc-subject-against-the-trust-policies)
10. [Post-deploy checks (dev)](#10-post-deploy-checks-dev)
11. [Manual account steps (SES, Bedrock, cost tags)](#11-manual-account-steps)
12. [Add the domain (name and hosted zone id)](#12-add-the-domain-name-and-hosted-zone-id)
13. [Items that cannot be verified before the first deploy](#13-items-that-cannot-be-verified-before-the-first-deploy)
14. [Prod deploy procedure](#14-prod-deploy-procedure)
15. [Rollback](#15-rollback)
16. [Monthly `cdk gc`](#16-monthly-cdk-gc)
17. [AV definitions troubleshooting](#17-av-definitions-troubleshooting)
18. [First deploy fails with AccessDenied](#18-first-deploy-fails-with-accessdenied)
19. [Identity (feature 001)](#19-identity-feature-001)
20. [Account, privacy and back office (002)](#20-account-privacy-and-back-office-002)

## 1. Conventions

| Item | Value |
|---|---|
| Repository | `sktech-msoukah/truffe-pet-health` |
| Account id | `<AWS_ACCOUNT_ID>` (12 digits) |
| Admin profile | `<admin-profile>` (used for the one-time bootstrap only) |
| Domain placeholders | `<DOMAIN>` (for example `example.org`), `<HOSTED_ZONE_ID>` (for example `Z0123456789ABCDEFGHIJ`) |
| Qualifiers / toolkit stacks | `tphdev` / `CDKToolkit-tphdev`, `tphprod` / `CDKToolkit-tphprod` |
| Stacks | `TruffePetHealth-<Env>-{EdgeCert (us-east-1 only, domain mode), Foundation, Web, Data, Messaging, Auth, Workflows, Api, Observability}` |
| Deploy roles | `arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-github-deploy-<env>` |

Run the commands from the repository root in a Bash shell, unless a section says otherwise. Replace every `<placeholder>`.

## 2. Prerequisites

- AWS CLI v2, Node 22 or later, `openssl`, `git`, and the GitHub CLI `gh` signed in as the repository owner (`gh auth login`).
- An AWS profile with **administrator** rights on the account, for the bootstrap only.
- `npm ci` done at the repository root (provides `npx cdk`).
- The GitHub repository exists, and its OIDC subject customisation is left at the default (immutable subject). The trust policies match it (see section 9).

**Verify**

```bash
aws sts get-caller-identity --profile <admin-profile> --query Account --output text   # prints <AWS_ACCOUNT_ID>
gh auth status
node --version                                                                         # v22.x or later
gh api repos/sktech-msoukah/truffe-pet-health/actions/oidc/customization/sub          # expected: use_default true
```

## 3. Account checks before the first deploy

### 3.1 Lambda concurrency quota

New accounts have an account concurrency quota of 10. The platform uses **no reserved concurrency** (the scanner is limited by the SQS event source `maxConcurrency`: dev 2, prod 5). Check the quota, and request an increase before launch.

```bash
aws lambda get-account-settings --region eu-west-1 --profile <admin-profile> \
  --query 'AccountLimit.[ConcurrentExecutions,UnreservedConcurrentExecutions]' --output text
```

If the value is 10, request an increase in Service Quotas (Lambda, "Concurrent executions") before prod launch. Dev can deploy with 10.

**Verify**: the command prints two numbers. 10 is acceptable for dev, not for prod launch.

### 3.2 CloudWatch Logs resource-policy quota

The Workflows stack creates an `AWS::Logs::ResourcePolicy` (EventBridge to Logs). CloudWatch Logs allows **10 resource policies per region per account**, shared by dev and prod.

```bash
aws logs describe-resource-policies --region eu-west-1 --profile <admin-profile> \
  --query 'length(resourcePolicies)'
```

**Verify**: the number is well below 10 (dev and prod each add one). If the account is near 10, delete unused policies before the deploy.

## 4. Apply the IAM baseline (`apply-iam.sh`)

The script is idempotent. It creates the GitHub OIDC provider, per-env permissions boundaries, the 4-part CFN execution policies, the deploy policies and deploy roles, the maintainer policies and roles, and the SSM SecureStrings `/truffe-pet-health/<env>/api/{cursor,email}-hmac-key`. Policy contents: see [`iam/README.md`](../../iam/README.md) "Files".

1. Preview (no AWS calls):

   ```bash
   AWS_ACCOUNT_ID=<AWS_ACCOUNT_ID> bash iam/apply-iam.sh --dry-run --with-maintainer-roles --with-secrets
   ```

2. **Without a domain** (dev with the fallback of ADR-0014, no Route 53 record changes allowed):

   ```bash
   bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --with-secrets
   ```

3. **With the domain** (see section 12 for how to find the zone id; this updates the CFN policies in place, no re-bootstrap):

   ```bash
   bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --with-secrets \
     --hosted-zone-id <HOSTED_ZONE_ID>
   ```

Re-run the script (same options) after **every** change to `iam/**/*.json`. The script prints the bootstrap and `gh variable set` commands for your account id at the end. To limit a run to one environment, add `--envs "dev"` (or `--envs "prod"`); `bash iam/apply-iam.sh --help` shows the option as `--envs "dev prod"`.

**Verify**

```bash
for ENV in dev prod; do
  aws iam get-role --role-name truffe-pet-health-github-deploy-$ENV --profile <admin-profile> --query 'Role.Arn' --output text
  aws iam get-policy --policy-arn arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-$ENV-app-permissions-boundary \
    --profile <admin-profile> --query 'Policy.PolicyName' --output text
done
aws ssm get-parameter --name /truffe-pet-health/dev/api/cursor-hmac-key --profile <admin-profile> --region eu-west-1 \
  --query 'Parameter.Type' --output text    # SecureString (the value is not printed)
```

Optional: validate the rendered policies with Access Analyzer (commands in `iam/README.md` "Validation").

## 5. Bootstrap CDK (per qualifier and per region)

One bootstrap per env **and** per region: `tphdev` and `tphprod`, each in `eu-west-1` and `us-east-1` (4 toolkit stacks `CDKToolkit-tph<env>`). The CloudFormation execution role gets the 4 project policies instead of `AdministratorAccess`.

```bash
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
```

The `us-east-1` bootstrap is needed even before the domain exists (the deploy policy lists the us-east-1 roles, and `Fn::GetStackOutput` between regions needs `CDKToolkit-tph<env>` there, see section 13).

**Verify**

```bash
for ENV in dev prod; do for REGION in eu-west-1 us-east-1; do
  aws cloudformation describe-stacks --stack-name CDKToolkit-tph$ENV --region $REGION --profile <admin-profile> \
    --query 'Stacks[0].StackStatus' --output text      # CREATE_COMPLETE or UPDATE_COMPLETE
  aws ssm get-parameter --name /cdk-bootstrap/tph$ENV/version --region $REGION --profile <admin-profile> \
    --query 'Parameter.Value' --output text
done; done
```

## 6. GitHub environments, variables and branch protection

### 6.1 Environments and variables

The GitHub environments `dev` and `prod` must exist (they put `environment:<env>` in the OIDC subject). Create them, then set the three variables per environment:

```bash
for ENV in dev prod; do
  gh api --method PUT repos/sktech-msoukah/truffe-pet-health/environments/$ENV
  gh variable set AWS_DEPLOY_ROLE_ARN --env $ENV --repo sktech-msoukah/truffe-pet-health \
    --body arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-github-deploy-$ENV
  gh variable set AWS_REGION    --env $ENV --repo sktech-msoukah/truffe-pet-health --body eu-west-1
  gh variable set CDK_QUALIFIER --env $ENV --repo sktech-msoukah/truffe-pet-health --body tph$ENV
done
```

`CDK_QUALIFIER` must equal `cdkQualifier` in `infra/config/<env>.ts` (`tphdev`, `tphprod`), or the synth fails. Until the three variables exist, `deploy.yml` skips the deploy with a notice (the "Guard (AWS bootstrapped?)" step).

**Verify**

```bash
for ENV in dev prod; do gh variable list --env $ENV --repo sktech-msoukah/truffe-pet-health; done
```

Expected: `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `CDK_QUALIFIER` in both environments.

### 6.2 Branch protection on `main`

On the free plan the environment protection rules are not enforced (ADR-0015), but branch protection works on a private repository only with a paid plan. If your plan supports it, require these status checks (names come from `ci.yml`): `quality`, `av-scanner-image`, `e2e (chromium)`, `e2e (firefox)`, `e2e (webkit)`, `e2e (mobile-320)`.

Repository settings, Branches, rule for `main`: "Require status checks to pass before merging", add the six checks, "Require a pull request before merging". Console path is the reliable way; do not guess the API payload.

**Verify**: open a test pull request, and check that all six checks run and that the merge button waits for them. `av-scanner-image` is path-filtered and reports success without building when the scanner did not change. If the plan does not enforce rules, record the exception in the PR description.

## 7. Configuration before the first deploy

The deploy workflow passes **only** `-c env`, `-c qualifier`, `-c appVersion`, `-c dockerCache`. Anything else (alarm email, fallback sender, domain, DMARC address) must be **committed in `infra/config/`** before the deploy. Context overrides exist for local runs (`-c alarmEmail=`, `-c fallbackFromEmail=`, `-c domainName=`, `-c hostedZoneId=`, `-c account=`).

| Setting | File | Effect | Notes |
|---|---|---|---|
| `alarmEmail` | `infra/config/dev.ts`, `infra/config/prod.ts` | Email subscription on the SNS topic `truffe-pet-health-<env>-alarms` (alarms and budget notifications) | Optional, but without it nobody is notified |
| `fallbackFromEmail` | `infra/config/dev.ts` (and prod without a domain) | SES email-address identity used to send app emails when no domain is configured (ADR-0014 §6) | Without a domain **and** without this value, no SES identity exists and the app cannot send email (synth warns) |
| `domain: { name, hostedZoneId }` | `infra/config/shared.ts` | Domain mode (section 12) | Prod synth fails without it unless `-c allowNoDomain=true` |
| `dmarcReportAddress` | `infra/config/shared.ts` | `rua` tag of the DMARC record (domain mode) | Use a mailbox you read (section 11.2) |
| `emailAllowList` | `infra/config/dev.ts` | Dev recipient allow-list checked by the email sender (ADR-0014 §7) | Dev must never email real people |

Example edit (dev):

```ts
// infra/config/dev.ts
alarmEmail: 'owner@example.org',
fallbackFromEmail: 'no-reply@example.org',   // must be an address you can open (see 10.2)
emailAllowList: ['owner@example.org'],
```

**Verify** (offline, no AWS credentials)

```bash
npm run synth           # dev, no domain
npm run synth:prod -w infra      # prod with allowNoDomain=true
npm run synth:domain -w infra    # dev in domain mode with test values
```

Each exits 0. Commit the config change through a pull request.

## 8. First dev deploy

Merge the feature to `main` (this triggers `deploy.yml` for **dev**), or start it manually:

```bash
gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health -f environment=dev
gh run list --workflow deploy.yml --repo sktech-msoukah/truffe-pet-health --limit 3
gh run watch --repo sktech-msoukah/truffe-pet-health
```

Job order: `resolve` → `guard-prod` (passes immediately for dev) → `test` and `oidc-claims` → `deploy`. The `deploy` job runs `cdk deploy --all -c env=dev -c qualifier=$CDK_QUALIFIER -c appVersion=$GITHUB_SHA -c dockerCache=gha`, writes `config.json` from the stack outputs, syncs the web build to S3, invalidates CloudFront, runs the **AV self-test (dev only)**, then the **smoke tests**.

The first run builds the ~1 GB arm64 ClamAV image under QEMU, so it is slow (the job timeout is 90 minutes).

If the run fails with `AccessDenied` in CloudFormation or a role assumption error, go to section 18 (AccessDenied) or section 9 (OIDC subject).

**Verify**

```bash
for S in Foundation Web Data Messaging Auth Workflows Api Observability; do
  printf '%s ' $S
  aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-$S --region eu-west-1 --profile <admin-profile> \
    --query 'Stacks[0].StackStatus' --output text
done
```

Every stack is `CREATE_COMPLETE` (or `UPDATE_COMPLETE`). Domain mode also has `TruffePetHealth-Dev-EdgeCert` in `us-east-1`.

## 9. Verify the OIDC subject against the trust policies

The `oidc-claims` job decodes the GitHub OIDC token (payload only, the raw token is masked), prints the claims, and compares `sub` with `iam/github-actions/trust-policy-<env>.json`. A mismatch is a **warning**, not a failure, and the role assumption in `deploy` fails until it is corrected.

1. Read the output of the job `oidc-claims` of the run (step "Read the OIDC claims", and the run summary tables "OIDC claims (dev)" and "OIDC sub vs ..."):

   ```bash
   gh run view <RUN_ID> --repo sktech-msoukah/truffe-pet-health --log --job <OIDC_CLAIMS_JOB_ID> | grep -E "^.*(sub|actor|actor_id|ref|environment|repository_id|repository_owner_id) = "
   ```

2. Compare with the trust policies:

   ```bash
   jq '.Statement[].Condition' iam/github-actions/trust-policy-dev.json
   jq '.Statement[].Condition' iam/github-actions/trust-policy-prod.json
   ```

Expected immutable subject (the repository was created after the immutable-subject change, ids from `iam/README.md`):

| Env | `sub` expected | Extra conditions |
|---|---|---|
| dev | `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:dev` | `aud = sts.amazonaws.com` |
| prod | `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:prod` | `actor = sktech-msoukah`, `actor_id = 188326385`, `ref` in `refs/heads/main` or `refs/tags/v*` |

If the observed `sub` differs (for example the non-immutable form `repo:sktech-msoukah/truffe-pet-health:environment:dev`), fix the `sub` value in the trust policy JSON, re-run `apply-iam.sh` (section 4), re-run the deploy, and add a changelog line in `iam/README.md`. Do not customise the repository's OIDC subject template (ADR-0015 §3 describes it as a possible option; `iam/README.md` documents the decision to keep the default immutable subject).

The `ref`, `actor` and `actor_id` claims of the prod trust policy are checked the same way by running the `oidc-claims` job of a prod dispatch (section 14, step 3).

**Verify**: the job summary says `match: true` and no `::warning::OIDC sub ... does not match` annotation appears.

## 10. Post-deploy checks (dev)

### 10.1 Stack outputs

```bash
aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-Web --region eu-west-1 --profile <admin-profile> \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output text      # WebBucketName, DistributionId, DistributionDomainName, WebUrl
aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-Api --region eu-west-1 --profile <admin-profile> \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output text      # ApiUrl, ApiExecuteUrl
```

### 10.2 Confirm the alarm email subscription and the SES fallback identity

1. If `alarmEmail` is configured, SNS sends a "AWS Notification - Subscription Confirmation" email. Click **Confirm subscription**. Until you do, no alarm or budget notification is delivered.

   ```bash
   TOPIC=$(aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-Foundation --region eu-west-1 \
     --profile <admin-profile> --query "Stacks[0].Outputs[?OutputKey=='AlarmTopicArn'].OutputValue" --output text)
   aws sns list-subscriptions-by-topic --topic-arn "$TOPIC" --region eu-west-1 --profile <admin-profile> \
     --query 'Subscriptions[].[Endpoint,SubscriptionArn]' --output text
   ```

   **Verify**: `SubscriptionArn` is an ARN, not `PendingConfirmation`.

2. Fallback mode (no domain): SES sends a verification email to `fallbackFromEmail`. Click the link. In sandbox mode SES delivers only to verified addresses, so verify each test recipient too.

   ```bash
   aws sesv2 get-email-identity --email-identity <fallbackFromEmail> --region eu-west-1 --profile <admin-profile> \
     --query 'VerifiedForSendingStatus'
   ```

   **Verify**: `true`.

### 10.3 AV self-test (dev)

`deploy.yml` invokes `truffe-pet-health-dev-av-selftest` after each dev deploy and reports in the run summary ("AV self-test: <status>"):

| Status | Meaning | Action |
|---|---|---|
| `PASS` | the scan gate works end to end | none |
| `PENDING_DEFINITIONS` | no virus definitions published yet. The step **warns**, the deploy stays green | wait for the first updater run or run it (section 17), then re-run the self-test below |
| any other | a check failed. The step fails the deploy | read the failed check names in the summary and the function logs |

Re-run it by hand:

```bash
aws lambda invoke --function-name truffe-pet-health-dev-av-selftest --invocation-type RequestResponse \
  --cli-binary-format raw-in-base64-out --payload '{}' --cli-read-timeout 330 --region eu-west-1 \
  --profile <admin-profile> selftest-report.json
jq '{status, checks}' selftest-report.json
```

**Verify**: `status` is `PASS` once definitions exist.

### 10.4 Expected `DefinitionsAgeHours` alarm after the first deploy

The updater runs once after deploy (asynchronous trigger) and every 6 hours. Until the first **successful** update publishes the metric, the `DefinitionsAgeHours` alarm (above 48 h, or missing data breaching) is in `ALARM`. This is expected. It clears after the first successful update.

```bash
aws cloudwatch describe-alarms --alarm-name-prefix truffe-pet-health-dev- --region eu-west-1 --profile <admin-profile> \
  --query 'MetricAlarms[].[AlarmName,StateValue]' --output table
```

**Verify**: 7 alarms (6 AV + `truffe-pet-health-dev-api-5xx-rate`). After the first successful update all AV alarms leave `ALARM` (an `INSUFFICIENT_DATA` on low-traffic alarms is normal). If the age alarm stays in `ALARM` after a few hours, go to section 17.

### 10.5 Smoke tests

`deploy.yml` runs them against `ApiUrl` (fallback `ApiExecuteUrl`) and `WebUrl`. To run them by hand against dev:

```bash
export SMOKE_API_URL=<ApiUrl>        # for example https://<id>.execute-api.eu-west-1.amazonaws.com
export SMOKE_WEB_URL=<WebUrl>        # for example https://<id>.cloudfront.net
export AWS_REGION=eu-west-1
npm run test:smoke -w tests
```

**Verify**: the suite exits 0. It checks `GET /v1/health`, `GET /v1/platform/whoami` without a token (expects 401), the web shell pages with the security headers, `/config.json` (it must match the URLs) and the HTTP to HTTPS redirect.

The deployed-dev acceptance suite (opt-in) is the next step after the first deploy (task T082):

```bash
export RUN_ACCEPTANCE=1 AV_SELFTEST_FUNCTION_NAME=truffe-pet-health-dev-av-selftest
npm run test:acceptance -w tests
```

## 11. Manual account steps

These cannot be done by CDK or by the pipeline. They apply to the whole account (dev and prod share it).

### 11.1 Bedrock model access in eu-west-1

The AI import (feature 007) calls Bedrock with `Converse` through **`eu.` inference profiles only**, from `eu-west-1` (ADR-0004). The IAM boundary allows nothing else. Foundation 000 does not call Bedrock, so this can wait until 007, but do it before that feature is deployed.

1. In the console, region **Europe (Ireland)**, Amazon Bedrock, "Model access" (or the model catalogue), enable access to the models chosen in the ADR-0004 configuration (default family: a lite-class model; the exact pinned `eu.` id comes from `infra/config/<env>.ts` when feature 007 adds it). Some vendors need a one-time use-case form.
2. Check the `eu.` inference profiles visible to the account:

   ```bash
   aws bedrock list-inference-profiles --region eu-west-1 --profile <admin-profile> \
     --query "inferenceProfileSummaries[?starts_with(inferenceProfileId, 'eu.')].[inferenceProfileId,status]" --output table
   ```

**Verify**: the pinned `eu.` profile id appears with status `ACTIVE`. Do not use `global.`, `us.` or `apac.` profiles: they are denied by the boundary.

### 11.2 SES production access and DMARC mailbox

SES starts in the **sandbox** (verified recipients only, low quota). Production access is **account-wide in eu-west-1** and also applies to dev, which is why dev keeps the application-level `emailAllowList` (section 7).

1. Prerequisite: the domain identity is verified (domain mode, section 12). Request production access in the SES console (Account dashboard, "Request production access"), region **eu-west-1**. Describe: transactional emails (verification codes, security notices, vaccine reminders), opt-out handling, bounce and complaint handling through the configuration set `truffe-pet-health-<env>-default`.
2. Check the status:

   ```bash
   aws sesv2 get-account --region eu-west-1 --profile <admin-profile> \
     --query '{production:ProductionAccessEnabled,sending:SendingEnabled,quota:SendQuota}'
   ```

3. **DMARC report mailbox**: set `dmarcReportAddress` in `infra/config/shared.ts` to a mailbox you read, then redeploy. Policy is `quarantine`; the plan is `reject` after 4 clean weeks of reports (the value is the constant `DMARC_POLICY` in `infra/lib/stacks/messaging-stack.ts`).

   ```bash
   aws route53 list-resource-record-sets --hosted-zone-id <HOSTED_ZONE_ID> --profile <admin-profile> \
     --query "ResourceRecordSets[?Name=='_dmarc.<DOMAIN>.'].ResourceRecords[].Value" --output text
   ```

**Verify**: `production: true` after AWS approval, and the `_dmarc` TXT value contains `p=quarantine` and `rua=mailto:<your address>` (domain mode, prod names; dev uses `_dmarc.dev.<DOMAIN>`).

### 11.3 Activate the cost-allocation tags

The per-env budgets filter on the `Environment` tag and the stacks carry `Project`. A tag is usable by Budgets and Cost Explorer only after it is **activated** in Billing (and appears there up to 24 hours after the first tagged resource).

1. Billing and Cost Management, "Cost allocation tags", tab "User-defined cost allocation tags": select **`Project`** and **`Environment`**, then "Activate". This requires a billing-capable identity (root or an admin with billing access), and the tags show up only after resources carrying them exist (after the first deploy).
2. Check from the CLI (needs Cost Explorer enabled):

   ```bash
   aws ce list-cost-allocation-tags --status Active --region us-east-1 --profile <admin-profile> \
     --query "CostAllocationTags[?TagKey=='Project' || TagKey=='Environment'].[TagKey,Status]" --output table
   ```

**Verify**: both keys show `Active`. Without `Environment` active, the per-env budgets (dev 20 USD, prod 60 USD) match nothing.

## 12. Add the domain (name and hosted zone id)

The name and the zone id are provided before the first prod deploy (ADR-0014). Dev can deploy without them using the fallback.

1. Find the zone id (remove the `/hostedzone/` prefix):

   ```bash
   aws route53 list-hosted-zones-by-name --dns-name <DOMAIN> --profile <admin-profile> \
     --query 'HostedZones[0].Id' --output text
   ```

2. Edit `infra/config/shared.ts`:

   ```ts
   domain: { name: '<DOMAIN>', hostedZoneId: '<HOSTED_ZONE_ID>' },
   dmarcReportAddress: 'dmarc@<DOMAIN>',   // optional, a mailbox you read
   ```

   Names derived by CDK: web `app.<DOMAIN>` (prod) / `dev.<DOMAIN>`, API `api.<DOMAIN>` / `api.dev.<DOMAIN>`, mail domain `<DOMAIN>` / `dev.<DOMAIN>`, MAIL FROM `bounce.<mail domain>`. The apex is never written by CDK.

3. Let the policies write the records, then check offline:

   ```bash
   bash iam/apply-iam.sh --profile <admin-profile> --hosted-zone-id <HOSTED_ZONE_ID>
   npm run synth:domain -w infra && npm run synth:prod -w infra
   ```

4. Commit through a pull request, merge, and let `main` deploy dev (the EdgeCert stack in `us-east-1` now appears, then the certificates validate by DNS).

**Verify**

```bash
aws acm list-certificates --region us-east-1 --profile <admin-profile> \
  --query "CertificateSummaryList[?DomainName=='dev.<DOMAIN>'].[DomainName,Status]" --output text   # ISSUED
curl -sI https://dev.<DOMAIN>/ | head -n 1                                                          # HTTP/2 200
```

SES DKIM and MAIL FROM verification is asynchronous (see 13.4).

## 13. Items that cannot be verified before the first deploy

Each fails closed (an error or a missing delivery, never an open permission). Check them in this order during and after the first dev deploy, and record the result in `docs/quality/000-platform-foundation/first-dev-deploy.md` (T082).

| # | Unverified item | Where it shows | Check | If it fails |
|---|---|---|---|---|
| 13.1 | Buildx `type=gha` cache under the CDK CLI (`-c dockerCache=gha`) | the `CDK deploy` step builds the ClamAV image | the step log shows the image asset built, with cache import/export lines or at least no cache error | the cache is an optimisation: if the build fails on the cache, remove `-c dockerCache=gha` from `deploy.yml` and redeploy (workflow change through a PR; tell the cicd engineer) |
| 13.2 | arm64 ClamAV image built under QEMU (never built locally) | CI job `av-scanner-image` (first path-filtered run) and the deploy | `av-scanner-image` is green, then `npm run test:image -w services/av-scanner` passed in it | open the failing build output. Base image (apt, root), glibc and the runtime interface client are the suspects (plan wave 4 handoff). Route the fix to the backend owner |
| 13.3 | `Fn::GetStackOutput` cross-region (Web in eu-west-1 reads the EdgeCert certificate from us-east-1) | `TruffePetHealth-Dev-Web` create, domain mode only | the Web stack reaches `CREATE_COMPLETE` | check `CDKToolkit-tphdev` exists in `us-east-1` (section 5) and that `TruffePetHealth-Dev-EdgeCert` deployed first. The execution role statement is `ResolveEnvStackOutputs` (CFN part 4). The AccessDenied procedure is section 18 |
| 13.4 | Cognito with an SES identity not yet verified (DKIM is asynchronous) | `TruffePetHealth-Dev-Auth` create, domain mode on the first deploy | the Auth stack reaches `CREATE_COMPLETE` | if Cognito rejects the identity, wait for DKIM (`aws sesv2 get-email-identity --email-identity dev.<DOMAIN> --query 'DkimAttributes.Status'` returns `SUCCESS`) and run the deploy again |
| 13.5 | `budgets.amazonaws.com` publishing to the alarm topic through the weak cross-stack reference | the Observability stack creates the budgets, and a budget notification must reach the topic | the Observability stack is `CREATE_COMPLETE`. A budget notification email arrives once a threshold is crossed (the confirmed subscription of 10.2) | review the SNS topic policy (`aws sns get-topic-attributes --topic-arn "$TOPIC" --query Attributes.Policy`): it must allow `budgets.amazonaws.com` with `aws:SourceAccount`. Also check the cost-allocation tags (11.3) |
| 13.6 | EventBridge to CloudWatch Logs delivery with `aws:SourceArn` (`AWS::Logs::ResourcePolicy` of the Workflows stack) | metric `FailedInvocations` of the rule `truffe-pet-health-<env>-scan-completed-log` | see the command below | if `FailedInvocations` is above 0, drop `aws:SourceArn` from the `logs:CreateLogStream` statement of the resource policy in the Workflows stack first (CDK change, not IAM JSON) |

Command for 13.6, after a scan has produced an event (the self-test does):

```bash
aws cloudwatch get-metric-statistics --namespace AWS/Events --metric-name FailedInvocations \
  --dimensions Name=RuleName,Value=truffe-pet-health-dev-scan-completed-log \
  --start-time "$(date -u -d '-1 hour' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 3600 --statistics Sum \
  --region eu-west-1 --profile <admin-profile>
```

The IAM-side open points (API Gateway child resources, CloudFront `CreateConnectionGroup`/`GetVpcOrigin`, legacy Budgets `aws-portal:*`) are in the bulleted item "Still unverifiable without a deploy" of `iam/README.md` and in section 18.

## 14. Prod deploy procedure

Prod deploys **only** through a manual `workflow_dispatch`, started by the owner `sktech-msoukah`, on `main` or a `v*` tag (ADR-0015). Pushing a tag does **not** deploy; tags only mark releases. The check is repeated in two places: the `guard-prod` job (before any credential) and the prod role's trust policy (`actor`, `actor_id`, `ref`).

Preconditions (do them once):

- Sections 4 to 6 done for `prod` (policies, `tphprod` bootstraps in both regions, the three GitHub variables).
- A domain is configured (section 12), or you deploy a **non-public smoke stack** knowingly: without a domain the prod synth fails unless `-c allowNoDomain=true`, and `deploy.yml` does not pass that flag. Prod launch needs the domain.
- `alarmEmail` set in `infra/config/prod.ts` (section 7).
- Dev is healthy: the last dev deploy is green and the AV self-test is `PASS`.
- SES production access requested (11.2) and the cost-allocation tags active (11.3).
- You are signed in with `gh` as `sktech-msoukah` and nobody else re-runs the workflow (`triggering_actor` must be the owner).

Steps:

1. (Recommended) Create the release tag on the commit to deploy, so the deployed commit is the tagged one:

   ```bash
   git switch main && git pull --ff-only
   git tag v<X.Y.Z> && git push origin v<X.Y.Z>        # marks the release, deploys nothing
   ```

2. Dispatch prod on the tag (or on `main`):

   ```bash
   gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health --ref v<X.Y.Z> -f environment=prod
   gh run watch --repo sktech-msoukah/truffe-pet-health
   ```

3. Read the `oidc-claims` job: the `sub` must be `repo:sktech-msoukah@188326385/truffe-pet-health@1475496393:environment:prod`, `actor = sktech-msoukah`, `actor_id = 188326385`, `ref = refs/tags/v<X.Y.Z>` (or `refs/heads/main`).

4. Prod runs the same steps as dev except the AV self-test (the self-test function exists only in dev). The smoke tests run against `ApiUrl` and `WebUrl`.

**Verify**

```bash
for S in Foundation Web Data Messaging Auth Workflows Api Observability; do
  printf '%s ' $S
  aws cloudformation describe-stacks --stack-name TruffePetHealth-Prod-$S --region eu-west-1 --profile <admin-profile> \
    --query 'Stacks[0].StackStatus' --output text
done
SMOKE_API_URL=https://api.<DOMAIN> SMOKE_WEB_URL=https://app.<DOMAIN> AWS_REGION=eu-west-1 npm run test:smoke -w tests
```

A refused run shows `Prod deploy refused: ...` in `guard-prod` (wrong actor, not a dispatch, or a ref other than `main` or `v*`). A run that passes the guard but fails at "Configure AWS credentials" with `Not authorized to perform sts:AssumeRoleWithWebIdentity` is a trust policy mismatch: go to section 9.

## 15. Rollback

Prod data resources use `RETAIN` and the main table has point-in-time recovery (35 days), so a failed or bad release never deletes data stores. Dev resources are `DESTROY` and have no PITR.

**Roll back the application (code, infra, web build)**: redeploy a previous known-good commit with the same procedure. There is no separate rollback job.

```bash
git log --oneline -n 10 main                               # pick the previous good commit or tag
gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health --ref v<PREVIOUS_TAG> -f environment=prod
```

The deploy publishes that commit's web build, writes its `config.json` and invalidates CloudFront.

**A stack that fails during update** rolls back automatically to the previous state (`UPDATE_ROLLBACK_COMPLETE`). Read the cause, fix forward or redeploy the previous commit:

```bash
aws cloudformation describe-stack-events --stack-name TruffePetHealth-Prod-<Stack> --region eu-west-1 --profile <admin-profile> \
  --query "StackEvents[?ResourceStatus=='UPDATE_FAILED' || ResourceStatus=='CREATE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output table
```

**A stack stuck in `ROLLBACK_COMPLETE` after a failed first create** cannot be updated: delete it, then deploy again. Dev only; for prod ask first, because retained resources (tables, buckets, user pool, keys) block a re-create under the same names.

```bash
aws cloudformation delete-stack --stack-name TruffePetHealth-Dev-<Stack> --region eu-west-1 --profile <admin-profile>
aws cloudformation wait stack-delete-complete --stack-name TruffePetHealth-Dev-<Stack> --region eu-west-1 --profile <admin-profile>
```

**Recover prod data** (for example after a bad migration): restore the main table to a point in time inside the 35-day window into a **new** table name, then switch over under a reviewed change. Never restore over the live table.

```bash
aws dynamodb describe-continuous-backups --table-name truffe-pet-health-prod-main --region eu-west-1 --profile <admin-profile> \
  --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription'
aws dynamodb restore-table-to-point-in-time --source-table-name truffe-pet-health-prod-main \
  --target-table-name truffe-pet-health-prod-main-restore-<YYYYMMDD> --restore-date-time <ISO-8601-UTC> \
  --region eu-west-1 --profile <admin-profile>
```

Admin and operator maintainer policies cannot change PITR or delete prod tables or backups (the Files table and the section "Maintainer access to the AWS Console" of `iam/README.md`, which list what each level can and cannot do); use the break-glass flow deliberately.

**Verify**: the stack status is `UPDATE_COMPLETE`, the smoke tests of section 14 pass, and `describe-continuous-backups` shows `PointInTimeRecoveryStatus: ENABLED` with `RecoveryPeriodInDays: 35`.

## 16. Monthly `cdk gc`

Each deploy adds a ClamAV image and file assets to the bootstrap repositories (`cdk-tph<env>-container-assets-<account>-eu-west-1`, about 400 to 500 MB per image, 0.10 USD per GB-month). Clean them monthly, per env and per bootstrapped region, with a buffer so that a rollback to a recent commit still works. Check the options first (`npx cdk gc --help`), then **preview** before deleting:

```bash
cd infra
npx cdk gc aws://<AWS_ACCOUNT_ID>/eu-west-1 --toolkit-stack-name CDKToolkit-tphdev \
  --action print --created-buffer-days 30 -c env=dev
# when the preview looks right (the default --confirm prompts before deleting):
npx cdk gc aws://<AWS_ACCOUNT_ID>/eu-west-1 --toolkit-stack-name CDKToolkit-tphdev \
  --action full --rollback-buffer-days 30 --created-buffer-days 30 -c env=dev
```

Repeat with `CDKToolkit-tphprod` and `-c env=prod` (add `-c allowNoDomain=true` only while there is no domain). `cdk gc` needs credentials with access to the bootstrap resources: use `<admin-profile>`.

### 16.1 One-time ECR lifecycle policy (keep the last 5 images)

The CDK bootstrap repositories belong to the bootstrap, not to the app stacks, and have no lifecycle policy. Add one once per env, right after the bootstrap, so that ClamAV images (about 1 GB each) cannot pile up between two `cdk gc` runs (CR-10, NFR-031). It needs `ecr:PutLifecyclePolicy` (admin profile only; the deploy roles do not have it). Re-apply it if the bootstrap stack is ever re-created.

```bash
cat > "$TMPDIR/ecr-lifecycle.json" <<'JSON'
{"rules":[{"rulePriority":1,"description":"Keep the last 5 images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":5},"action":{"type":"expire"}}]}
JSON
aws ecr put-lifecycle-policy \
  --repository-name cdk-tphdev-container-assets-<AWS_ACCOUNT_ID>-eu-west-1 \
  --lifecycle-policy-text "file://$TMPDIR/ecr-lifecycle.json" \
  --region eu-west-1 \
  --profile <admin-profile>
# repeat with cdk-tphprod-container-assets-<AWS_ACCOUNT_ID>-eu-west-1
```

Keep at least 5 so that a rollback to a recent commit still finds its image.

**Verify**: the ECR repository shrinks.

```bash
aws ecr describe-images --repository-name cdk-tphdev-container-assets-<AWS_ACCOUNT_ID>-eu-west-1 \
  --region eu-west-1 --profile <admin-profile> --query 'length(imageDetails)'
```

## 17. AV definitions troubleshooting

Components: updater `truffe-pet-health-<env>-av-definitions-updater` (same image as the scanner, `freshclam`, every 6 hours by the Scheduler schedule `truffe-pet-health-<env>-av-definitions-update`, and once after each deploy), definitions bucket `truffe-pet-health-<env>-av-definitions-<AWS_ACCOUNT_ID>` (`db/*` and `manifest.json`), metric `DefinitionsAgeHours` in namespace `Truffe/<env>/AV`.

Without definitions the scanner **never tags** objects as clean, so uploads stay blocked by the scan gate (fail closed).

| Symptom | Check | Fix |
|---|---|---|
| Self-test `PENDING_DEFINITIONS`, or age alarm in `ALARM` after the first deploy | `aws s3 ls s3://truffe-pet-health-dev-av-definitions-<AWS_ACCOUNT_ID>/ --profile <admin-profile>` shows no `manifest.json` | run the updater now (below) |
| Updater errors alarm, or the updater log shows a timeout | logs of the updater (below). The timeout is 300 s, freshclam budget 240 s | run it again; sustained failures usually mean the ClamAV mirrors are unreachable or rate-limiting (wait and retry, mirrors throttle repeated downloads) |
| `DefinitionsAgeHours` above 48 | the schedule is enabled, the updater runs | check the schedule and the last invocations (below) |
| Object stays untagged | the `av-scan` queue and its DLQ `truffe-pet-health-<env>-av-scan-dlq`: depth, oldest age | after fixing the cause, redrive the DLQ (operator policy allows it) |

Commands:

```bash
# run the updater manually (operator policy allows it)
aws lambda invoke --function-name truffe-pet-health-dev-av-definitions-updater --invocation-type RequestResponse \
  --cli-read-timeout 330 --region eu-west-1 --profile <admin-profile> updater-out.json && cat updater-out.json

# logs
aws logs tail /aws/lambda/truffe-pet-health-dev-av-definitions-updater --since 1h --region eu-west-1 --profile <admin-profile>

# manifest and schedule
aws s3 cp s3://truffe-pet-health-dev-av-definitions-<AWS_ACCOUNT_ID>/manifest.json - --profile <admin-profile>
aws scheduler get-schedule --name truffe-pet-health-dev-av-definitions-update --region eu-west-1 \
  --profile <admin-profile> --query '{state:State,expr:ScheduleExpression}'

# scan queue and DLQ depth
aws sqs get-queue-attributes --region eu-west-1 --profile <admin-profile> --attribute-names ApproximateNumberOfMessages \
  --queue-url "$(aws sqs get-queue-url --queue-name truffe-pet-health-dev-av-scan-dlq --region eu-west-1 --profile <admin-profile> --query QueueUrl --output text)"
```

**Verify**: `manifest.json` exists and is recent, the `DefinitionsAgeHours` alarm is `OK`, and the self-test returns `PASS` (10.3). If the Scheduler schedule was created in a group, add `--group-name <group>` to `get-schedule`.

## 18. First deploy fails with AccessDenied

A CloudFormation stack fails with `AccessDenied` (`is not authorized to perform: <service>:<Action> on resource: <ARN>`). Fix it with the smallest change: one statement, one action, no bootstrap. Known risks and their exact relaxation are in the bulleted item "Still unverifiable without a deploy" of the "Security notes and decisions" section of [`iam/README.md`](../../iam/README.md). Check that item first.

### 18.1 Find the failing action and resource

```bash
STACK=TruffePetHealth-Dev-<Stack>      # Foundation, Web, Data, Messaging, Auth, Workflows, Api, Observability
aws cloudformation describe-stack-events --stack-name $STACK --region eu-west-1 --profile <admin-profile> \
  --query "StackEvents[?ResourceStatus=='CREATE_FAILED' || ResourceStatus=='UPDATE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output table
```

`TruffePetHealth-Dev-EdgeCert` is in `us-east-1`: add `--region us-east-1`. Copy the action (`service:Action`), the resource ARN and the `LogicalResourceId`. If the message says "with an explicit deny", a `Deny` statement is responsible (see 18.2).

If the event text is not enough, read CloudTrail (last 90 days):

```bash
aws cloudtrail lookup-events --region eu-west-1 --profile <admin-profile> \
  --lookup-attributes AttributeKey=EventName,AttributeValue=<ApiEventName> --max-results 20 \
  --query "Events[].CloudTrailEvent" --output json \
  | jq -r '.[] | fromjson | select(.errorCode=="AccessDenied") | [.eventTime,.userIdentity.arn,.eventName,.errorMessage] | @tsv'
```

`<ApiEventName>` is the API call without the prefix, for example `CreateUserPool`.

**Verify**: you have one action, one resource ARN and the calling role (the CloudFormation execution role is named `cdk-tph<env>-cfn-exec-role-<AWS_ACCOUNT_ID>-eu-west-1`; a `sts:AssumeRole` denial on `cdk-tph<env>-deploy-role-*` or `cdk-tph<env>-file-publishing-role-*` is a deploy-policy issue, `github-actions/deploy-policy-dev.json`, not CFN).

### 18.2 Map the denial to one policy statement

```bash
grep -n "<service>:" iam/cdk/cfn-execution-policy-dev-*.json       # which part and Sid lists the action
```

| What you see | Meaning | Action |
|---|---|---|
| The action is in no part | Allow gap | Add it to the statement of the same resource family, or follow the table in 18.3 |
| The action is in a Sid, and the denied resource or tag condition does not match | Condition gap | Relax that Sid only (18.3) |
| The denial names a `Deny` Sid (`DenyOtherEnvResources`, `DenyOtherEnvTaggedResources`, `DenyOutsideProjectRegions`, `NoIamUsersKeysOrCdkRoleChanges`, `ProtectBoundariesAndBootstrapPolicies`, `DenyZoneDeletionAndApexChanges`) | Intended guard | **Do not relax.** The template or the config is wrong (wrong env, region or name). Fix the CDK code, or ask `aws-iam-security-engineer` |
| The failing call is from an app role (Lambda, Scheduler, Step Functions) at deploy or run time | Permissions boundary, not CFN | `cdk/app-permissions-boundary-<env>.json`. Route to `aws-iam-security-engineer` |

To confirm which statement decides, simulate the call (optional):

```bash
aws iam simulate-principal-policy --profile <admin-profile> \
  --policy-source-arn arn:aws:iam::<AWS_ACCOUNT_ID>:role/cdk-tphdev-cfn-exec-role-<AWS_ACCOUNT_ID>-eu-west-1 \
  --action-names <service:Action> --resource-arns "<resource ARN from the event>" \
  --query 'EvaluationResults[0].[EvalDecision,MatchedStatements[].SourcePolicyId]' --output text
```

Condition keys (`aws:RequestTag`, `aws:ResourceTag`) are not evaluated by this simulation without context, so use it as a hint only.

### 18.3 Relax only that statement

Edit the one Sid in the **dev** file (`iam/cdk/cfn-execution-policy-dev-<part>-*.json`). Keep the resource scope (`truffe-pet-health-dev-*`, `TruffePetHealth-Dev-*`). Remove only the failing condition key, or add only the denied action. Use `"Resource": "*"` only for an action with no resource type (`iam/README.md` "Validation").

| Denied action or symptom | Sid (file) | Change |
|---|---|---|
| API Gateway child action (route, integration, authorizer, stage, tag removal) | `HttpApiManageEnvApi` (part 3) | Drop its `Condition` for the denied verb, or move `/apis/*/routes*`, `/apis/*/integrations*`, `/tags/*` into an unconditioned statement |
| `cloudfront:CreateConnectionGroup` or `cloudfront:GetVpcOrigin` | `CloudFrontCreateTaggedDistribution` (part 3) | Add the action, `Resource: "*"`, keep the `aws:RequestTag/Environment` condition |
| `aws-portal:ModifyBilling` or `aws-portal:ViewBilling` | `BudgetsOfEnv` (part 3) | Add a statement with that action and `Resource: "*"`, only if the account uses legacy billing actions |
| `cloudformation:DescribeStacks` on `TruffePetHealth-Dev-*` (`Fn::GetStackOutput`) | `ResolveEnvStackOutputs` (part 4) | None expected. Check that `CDKToolkit-tphdev` exists in `us-east-1` and that EdgeCert deployed first |
| `cognito-idp:CreateUserPool` denied by the tag condition | `CognitoCreateEnvPool` (part 3) | Remove only the failing `aws:RequestTag/*` key, keep `Resource` |
| `acm:RequestCertificate` or `acm:AddTagsToCertificate` denied by the tag condition | `AcmRequestEnvCertificate` (part 3) | Remove only the failing `aws:RequestTag/*` key, keep `Resource` |
| `kms:CreateKey` denied by the tag condition | `KmsCreateEnvKey` (part 1) | Remove only the failing `aws:RequestTag/*` key, keep `Resource` |
| `logs:CreateLogStream` on the EventBridge delivery (`FailedInvocations` > 0) | Not IAM: `AWS::Logs::ResourcePolicy` in the Workflows stack (CDK) | Drop `aws:SourceArn` from that statement in the CDK code, through a pull request (runbook section 13.6) |

Then check the JSON and the size:

```bash
jq empty iam/cdk/cfn-execution-policy-dev-<part>-<name>.json && echo OK
sed -e 's/<AWS_ACCOUNT_ID>/123456789012/g' -e 's/<HOSTED_ZONE_ID>/NO-ZONE-CONFIGURED-YET/g' \
  iam/cdk/cfn-execution-policy-dev-<part>-<name>.json | tr -d '[:space:]' | wc -c     # must be <= 6144
```

**Verify**: `OK`, and the size is at most 6144.

### 18.4 Re-apply the IAM baseline and redeploy

Re-run the apply script with the same options as section 4 (no bootstrap):

```bash
bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --with-secrets [--hosted-zone-id <HOSTED_ZONE_ID>]
```

If the failed stack is still `ROLLBACK_IN_PROGRESS`, wait for it. If it is `ROLLBACK_COMPLETE` (a first create failed), delete it first (section 15, dev only):

```bash
aws cloudformation wait stack-rollback-complete --stack-name $STACK --region eu-west-1 --profile <admin-profile>
# only if the status is ROLLBACK_COMPLETE:
aws cloudformation delete-stack --stack-name $STACK --region eu-west-1 --profile <admin-profile>
aws cloudformation wait stack-delete-complete --stack-name $STACK --region eu-west-1 --profile <admin-profile>
```

Redeploy dev:

```bash
gh workflow run deploy.yml --repo sktech-msoukah/truffe-pet-health -f environment=dev
gh run watch --repo sktech-msoukah/truffe-pet-health
```

**Verify**: `aws cloudformation describe-stacks --stack-name $STACK --region eu-west-1 --profile <admin-profile> --query 'Stacks[0].StackStatus' --output text` returns `CREATE_COMPLETE` or `UPDATE_COMPLETE`, and the deploy run is green. If a different `AccessDenied` appears, repeat from 18.1. Stop after three relaxations in one deploy and ask `aws-iam-security-engineer` to review the design.

### 18.5 Record the change

1. Add a row to the changelog table at the end of [`iam/README.md`](../../iam/README.md), with the date, the feature `000 (T077 AccessDenied)`, the Sid and the file, the change, and the denied action and stack as the reason.
2. Prod: change the **prod** file only if the prod deploy failed, with the same Sid in `iam/cdk/cfn-execution-policy-prod-<part>-*.json`, then re-run `apply-iam.sh`. Check the dev and prod difference with the command in `iam/README.md` "Keeping dev and prod in sync".
3. Commit the IAM and README change through a pull request, with the requirement IDs (for example `fix(iam): relax <Sid> for <action> [PFR-025]`).

**Verify**: the changelog row exists, and the PR that carries the change passed `ci.yml`.

## 19. Identity (feature 001)

Requirements: FR-003, FR-004, FR-008, FR-009, FR-012, FR-013, FR-015, NFR-014 (spec 001, ADR-0010 amendment 2, architecture section 6.1). Last updated 2026-12-20.

Names used below: pool `truffe-pet-health-<env>-users`, main table `truffe-pet-health-<env>-main`, Lambda log groups `/aws/lambda/truffe-pet-health-<env>-<function>`. Functions: `api-identity` and `cognito-{pre-signup,pre-auth,post-auth,post-confirmation,custom-message,pre-token}`.

### 19.1 Before the first deploy of feature 001

Do these in order. The boundary change must be live before CloudFormation creates the new roles.

1. Preview, then apply the IAM baseline. The permissions boundary now allows `cognito-idp:AdminSetUserPassword` (password change), and the CFN execution policy covers the SSM parameter `/truffe-pet-health/<env>/auth/*`, the Essentials tier and the pre-token trigger (T081).

   ```bash
   AWS_ACCOUNT_ID=<AWS_ACCOUNT_ID> bash iam/apply-iam.sh --dry-run --with-maintainer-roles --with-secrets
   bash iam/apply-iam.sh --profile <admin-profile> --with-maintainer-roles --with-secrets
   ```

2. Validate the policies with Access Analyzer. Use the commands in `iam/README.md`, section "Validation". Expected: no ERROR and no SECURITY_WARNING findings.
3. Check the size headroom printed by the script. The boundaries are close to the 6,144 character limit (`iam/README.md`).
4. Deploy dev through `main` (section 8). Do not deploy by hand unless the pipeline is down.

**Verify** (after the deploy)

```bash
POOL=$(aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-Auth --region eu-west-1 --profile <admin-profile> \
  --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text)
aws cognito-idp describe-user-pool --user-pool-id "$POOL" --region eu-west-1 --profile <admin-profile> \
  --query 'UserPool.[UserPoolTier,EmailConfiguration.EmailSendingAccount,LambdaConfig.PreTokenGenerationConfig.LambdaVersion]' --output text
# expected: ESSENTIALS  COGNITO_DEFAULT  V2_0   (COGNITO_DEFAULT while there is no domain)
aws ssm get-parameter --name /truffe-pet-health/dev/auth/server-client-id --region eu-west-1 --profile <admin-profile> \
  --query 'Parameter.Value' --output text    # the id of the server app client
```

### 19.2 Cognito plan: Essentials

The pool uses the **Essentials** plan. Reason: the pre-token-generation **V2** trigger removes the scope `aws.cognito.signin.user.admin` from access tokens of the web and mobile clients. Without it, a stolen token could change MFA or the password directly in Cognito (ASVS finding F-2). Lite cannot run that trigger.

- Cost: 10,000 monthly active users are free per account (dev and prod together). Above that, USD 0.015 per user per month. That is USD 0.0095 more than Lite. At 20,000 users the difference is about USD 95 per month.
- Revisit the plan if the user count nears 10,000 (NFR-031) or if Cognito adds the V2 trigger to Lite.
- The pre-token trigger reads the server client id from SSM `/truffe-pet-health/<env>/auth/server-client-id`. It is **fail-closed**: if the read fails, the scope is still removed. Only the `server` client keeps it.
- Symptom of a broken trigger: the web app shows no error, but the acceptance test `scope-down.acceptance.test.ts` fails. Check the logs of `cognito-pre-token`.

### 19.3 Email: Cognito default sender and the 50 per day cap

Without a domain, Cognito sends the verification and reset emails with its default sender. The cap is **50 emails per day per AWS account**. Dev and prod share it. The count resets at **09:00 UTC**.

- Sign-up and resend-code catch `LimitExceededException`. They then write the flag item `PK=SYSTEM#EMAIL_CAP`, `SK=EMAIL_CAP` in the main table. The item expires at the next 09:00 UTC.
- While the flag exists, **every** sign-up and resend request returns 503 `EMAIL_DELIVERY_UNAVAILABLE`, for any email. This keeps responses identical, so the cap does not reveal which emails exist (FR-005).
- A few requests can still pass in the 60 second window of the in-memory cache. This is a known residual risk (`docs/quality/001-identity-access-i18n-pwa/asvs-l2.md`).
- Log line when the flag cannot be written: `EMAIL_CAP_FLAG_WRITE_FAILED`.

Check the flag:

```bash
aws dynamodb get-item --table-name truffe-pet-health-dev-main --region eu-west-1 --profile <admin-profile> \
  --key '{"PK":{"S":"SYSTEM#EMAIL_CAP"},"SK":{"S":"EMAIL_CAP"}}'
```

Clear the flag early (for example after the owner moved to SES). Use the operator role.

```bash
aws dynamodb delete-item --table-name truffe-pet-health-dev-main --region eu-west-1 --profile <operator-profile> \
  --key '{"PK":{"S":"SYSTEM#EMAIL_CAP"},"SK":{"S":"EMAIL_CAP"}}'
```

Do this only if the cap really reset or the email mode changed. Otherwise the flag comes back at the next failed send.

Keep the daily use low:

- The acceptance suite creates at most 3 users per run and deletes them afterwards (plan D18). Do not run it more than a few times a day.
- Do not run load tests against sign-up.

**Email modes**

| Mode | When | Sender | Limit |
|---|---|---|---|
| Cognito default | no `domain` configured | Cognito default address | 50 per day per account |
| SES (`withSES`) | `domain` configured (section 12) | `no-reply@<mail domain>` | SES quota. Needs production access (section 11.2) |

The switch to SES needs no code change. It follows the domain switch in section 12. After the switch, clear the `EMAIL_CAP` flag.

**Security emails** (password changed or reset, MFA changed) use SES, not Cognito. Without `fallbackFromEmail` (and without a domain) they are skipped. The user flows still work. The mailer logs `SecurityEmailSkipped` and emits the metric of the same name. See OQ-1 below.

### 19.4 Open owner questions

These stay open until the owner answers. Do not invent values.

- **OQ-1, sender for security emails in dev.** TODO(owner): provide the address for `fallbackFromEmail`. Set it in `infra/config/dev.ts` or with `-c fallbackFromEmail=<address>`. Then verify it in SES (section 10.2). Until then security emails are skipped.
- **OQ-2, QA mailbox.** TODO(owner): provide the mailbox that receives test emails, and verify each QA recipient in the SES sandbox (section 10.2). Set `ACCEPTANCE_EMAIL_BASE` to it. The acceptance suite uses plus-addressed variants. Never use a domain that does not receive mail: bounces hurt the shared sender.
- **OQ-3, support contact.** TODO(owner): provide the support contact and set it under the catalogue key used by the "device lost" screen (MFA). Until then that screen has no contact. Slice 002 (FR-192) adds the reset by support.

### 19.5 Unlock a locked user

The lockout is 5 failed attempts, then 15 minutes. It is held by the pre-auth trigger. It ends by itself after 15 minutes, or after a successful sign-in. To unlock earlier:

1. Find the user `sub`:

   ```bash
   aws cognito-idp list-users --user-pool-id "$POOL" --filter 'email = "<user-email>"' --region eu-west-1 --profile <operator-profile> \
     --query 'Users[0].Username' --output text
   ```

2. Delete the `LOCKOUT` item:

   ```bash
   aws dynamodb delete-item --table-name truffe-pet-health-<env>-main --region eu-west-1 --profile <operator-profile> \
     --key '{"PK":{"S":"USER#<sub>"},"SK":{"S":"LOCKOUT"}}'
   ```

3. Ask the user to sign in again. Record the action in your support log. Do not share the user's email in tickets.

An email that has no account has a counter too (`LOCKOUT#<emailHmac>`). It expires by itself after 24 hours (TTL). It needs no manual step.

### 19.6 Reset MFA (before slice 002 exists)

Until FR-192 (support reset) ships, an operator resets MFA by hand. First confirm the identity of the user outside the app.

```bash
aws cognito-idp admin-set-user-mfa-preference --user-pool-id "$POOL" --username <sub> \
  --software-token-mfa-settings Enabled=false,PreferredMfa=false --region eu-west-1 --profile <operator-profile>
```

Then tell the user to enable MFA again in the app. Past sessions are not ended by this command. To end them too:

```bash
aws cognito-idp admin-user-global-sign-out --user-pool-id "$POOL" --username <sub> --region eu-west-1 --profile <operator-profile>
```

If the operator policy does not allow one of these actions, use the admin role and note it in the log.

### 19.7 Alarm: `truffe-pet-health-<env>-reset-signout-failed`

Meaning: after a password reset, `AdminUserGlobalSignOut` failed in the post-confirmation trigger. Old sessions of that user may still be valid. The metric is `ResetSignOutFailed`, namespace `Truffe/<env>/Identity`, dimension `service=cognito-post-confirmation`. The alarm fires on a sum of 1 or more in 5 minutes. It goes to the alarm email topic.

Response:

1. Find the user. Search the trigger logs:

   ```bash
   aws logs start-live-tail --log-group-identifiers arn:aws:logs:eu-west-1:<AWS_ACCOUNT_ID>:log-group:/aws/lambda/truffe-pet-health-<env>-cognito-post-confirmation \
     --region eu-west-1 --profile <operator-profile>
   ```

   For an event in the past, use the Logs Insights query in 19.9 (query 3).
2. Sign the user out of all devices by hand:

   ```bash
   aws cognito-idp admin-user-global-sign-out --user-pool-id "$POOL" --username <sub> --region eu-west-1 --profile <operator-profile>
   ```

3. Find the cause in the same log entry. Common causes: the trigger role lost `cognito-idp:AdminUserGlobalSignOut` (check the separate policy `PostConfirmationPoolPolicy`), or Cognito throttling.
4. If it is the policy, redeploy the Auth stack. Do not edit IAM by hand.
5. The alarm clears by itself when no new failure comes. Note the incident.

### 19.8 Consent recovery

Case: a user is confirmed in Cognito but has no profile and no consent records. This happens if the sign-up record expired or was lost before confirmation.

What the user sees: after sign-in, `GET /v1/me/session` answers `409 TERMS_ACCEPTANCE_REQUIRED`. The app shows the consent screen. When the user accepts, the app calls `POST /v1/me/consents`. It creates the profile and the 3 consent records (terms, privacy, age 15) in one transaction, with source `first-sign-in`. The route is limited to 5 calls per 15 minutes per account. The audit event is `auth.consents.recorded`.

Operator checks when a user reports being stuck:

1. Read the user in Cognito: status must be `CONFIRMED`.
2. Look for the profile in the main table (`PK=USER#<sub>`). If it is missing, the case above applies. The user only has to accept the consents. No data fix is needed.
3. If the screen loops, look for `TERMS_ACCEPTANCE_REQUIRED` and 429 answers in the `api-identity` logs. After a 429, wait 15 minutes.
4. Never create the profile by hand. Consent records must come from the user's action.

### 19.9 Logs Insights queries

Run them on the Lambda log groups. Replace `<env>`. Results show hashed or internal values only. Do not copy emails into tickets.

1. Identity errors in the last day (all identity functions):

   ```bash
   aws logs start-query --region eu-west-1 --profile <operator-profile> \
     --log-group-names /aws/lambda/truffe-pet-health-<env>-api-identity /aws/lambda/truffe-pet-health-<env>-cognito-pre-auth \
       /aws/lambda/truffe-pet-health-<env>-cognito-post-confirmation /aws/lambda/truffe-pet-health-<env>-cognito-pre-token \
     --start-time $(date -d '-1 day' +%s) --end-time $(date +%s) \
     --query-string 'fields @timestamp, @log, level, message | filter level = "ERROR" | sort @timestamp desc | limit 50'
   ```

2. Skipped security emails and email cap events:

   ```
   fields @timestamp, @message
   | filter @message like /SecurityEmailSkipped|EMAIL_CAP_FLAG_WRITE_FAILED|EMAIL_DELIVERY_UNAVAILABLE/
   | sort @timestamp desc | limit 50
   ```

3. Failed global sign-out after a reset (log group `cognito-post-confirmation`):

   ```
   fields @timestamp, @message
   | filter @message like /ResetSignOutFailed|AdminUserGlobalSignOut/
   | sort @timestamp desc | limit 50
   ```

4. Lockouts and sign-in audit (log group `cognito-pre-auth`): count of the `SignInLocked` metric per hour, or

   ```
   fields @timestamp, @message
   | filter @message like /auth.signin.locked/
   | stats count() by bin(1h)
   ```

The audit trail itself is in the table `truffe-pet-health-<env>-audit`. Event names include `auth.signup.requested`, `auth.email.verified`, `auth.signin.success`, `auth.signin.locked`, `auth.password.changed`, `auth.password.reset`, `auth.signout.all`, `auth.mfa.enabled`, `auth.mfa.disabled` and `auth.consents.recorded`.

### 19.10 Related

- Quality report with the residual risks: `docs/quality/001-identity-access-i18n-pwa/asvs-l2.md`.
- Dev verification after the merge (T061 and T085): `docs/quality/001-identity-access-i18n-pwa/deploy-dev-verification.md`.
- IAM details: [`iam/README.md`](../../iam/README.md).

## 20. Account, privacy and back office (002)

Requirements: FR-192, FR-193, FR-215, FR-029, FR-021, FR-024, FR-025, FR-027 (spec 002, ADR-0018, ADR-0003 amendment). Last updated 2026-12-22.

Names used below: functions `truffe-pet-health-<env>-{export-worker,purge-worker,account-jobs}`, state machine `truffe-pet-health-<env>-account-purge`, SQS queue `truffe-pet-health-<env>-export-failed`, alarm `truffe-pet-health-<env>-account-errors`, schedule `account-jobs-daily` (03:00 Europe/Paris), main table `truffe-pet-health-<env>-main`.

### 20.1 First admin bootstrap (OQ-7)

The back office accepts a staff user only when the token claim, the live Cognito group **and** TOTP are all present, so enable TOTP first. Otherwise every back-office route answers 404.

1. Sign in to the web app with your own account and enable the authenticator app (Settings, Security). Confirm that sign-in now asks for a code.
2. Read the pool id and your user name (the `sub`) with the admin profile.

   ```bash
   aws cloudformation describe-stacks --stack-name TruffePetHealth-Dev-Auth --region eu-west-1 --profile <admin-profile> \
     --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text
   aws cognito-idp list-users --user-pool-id <user-pool-id> --filter 'email = "<your-email>"' \
     --region eu-west-1 --profile <operator-profile>
   ```

3. Add yourself to the group, with the operator profile (group membership is allowed in both envs).

   ```bash
   aws cognito-idp admin-add-user-to-group --user-pool-id <user-pool-id> --username <username-or-sub> \
     --group-name admin --region eu-west-1 --profile <operator-profile>
   ```

4. Sign out and sign in again: the group reaches the token at the next token refresh or sign-in. Open `/admin`.

Expected outcome: `GET /v1/admin/me` returns 200 with the role `admin`. If it returns 404, check that TOTP is enabled (`aws cognito-idp admin-get-user`, `UserMFASettingList` contains `SOFTWARE_TOKEN_MFA`) and that you signed in again.

Use `--group-name support` or `rules-editor` for the other roles. Prod uses the same command with the prod pool id (`TruffePetHealth-Prod-Auth`).

### 20.2 Staff onboarding and offboarding (FR-193)

- **Onboard**: the person signs up like any user and enables TOTP. An `admin` then grants the role in the back office (user page, roles, with a reason). The change is audited (`admin.role.granted`) and takes effect at the person's next token refresh.
- **Offboard**: an `admin` removes the roles in the back office (`admin.role.removed`). Access stops at once for routes that check the live group, even before the token expires.
- **If no admin can sign in** (lost device, last admin): the owner uses the CLI with the operator profile: `aws cognito-idp admin-remove-user-from-group` or `admin-add-user-to-group` (same arguments as 20.1). There is no staff list route; read a user's roles on the user page.

### 20.3 Account purge: failed executions and redrive

The `account-purge` state machine (Step Functions Standard) deletes the identity first, then the data units, then the user partition, then completes the evidence. Each task loops on a cursor, so a long purge is normal. Expect minutes in dev because of the 8 WCU table.

List failed executions (the execution name is the `deletionId`):

```bash
aws stepfunctions list-executions --state-machine-arn <account-purge-arn> --status-filter FAILED \
  --region eu-west-1 --profile <readonly-profile>
```

The ARN is the output `AccountPurgeStateMachineArn` of `TruffePetHealth-<Env>-Workflows`.

Redrive a failed execution from the failed step (allowed 14 days after the failure). The operator role can do it in dev and in prod:

```bash
aws stepfunctions redrive-execution --execution-arn <execution-arn> --region eu-west-1 --profile <operator-profile>
```

If the execution is older than 14 days or cannot be redriven, do nothing by hand. The **reconciler** (phase `reconcile` of `account-jobs`, daily) finds deletion evidence still in `PURGEPENDING` for more than 1 hour with no live execution and starts a new execution named `<deletionId>-r<n>`. The purge units are idempotent, so a restart is safe. The evidence item loses `pendingSub` only when the purge completes (FR-027).

The failure also raises the `account-errors` alarm (20.6).

### 20.4 Export failures: the `export-failed` queue

`export-worker` is invoked asynchronously (2 retries, 6 hours maximum age). After the last failure Lambda sends the event to the SQS queue `export-failed`. **No code reads this queue** (no polling cost, ADR-0003 amendment). It keeps messages for 14 days. The user sees the export as failed, and the stuck-export sweep of `account-jobs` marks an export that stays `pending` after 24 hours as `failed`, so the user can request a new one.

Inspect it with the operator profile. `--visibility-timeout 0` leaves the message in the queue.

```bash
aws sqs get-queue-url --queue-name truffe-pet-health-dev-export-failed --region eu-west-1 --profile <operator-profile>
aws sqs get-queue-attributes --queue-url <queue-url> --attribute-names ApproximateNumberOfMessages \
  --region eu-west-1 --profile <operator-profile>
aws sqs receive-message --queue-url <queue-url> --max-number-of-messages 10 --visibility-timeout 0 \
  --message-attribute-names All --attribute-names All --region eu-west-1 --profile <operator-profile>
```

The body holds the failed payload (`exportId`, the user `sub`) and the error. The `sub` is a pseudonymous identifier: do not paste it in tickets or chats. Find the cause in the logs of `export-worker` (20.7, log lines carry the error name only).

After fixing the cause, there is nothing to redrive: ask the user to request a new export (the export gate is released on failure). Then delete the handled messages one by one with `aws sqs delete-message` (the operator policy does not grant `PurgeQueue`). A message left in the queue keeps the `account-errors` alarm in alarm.

### 20.5 Daily `account-jobs` run, and the dev clock override

`account-jobs` runs every day at 03:00 Europe/Paris from the EventBridge schedule `account-jobs-daily`. One run does four phases in order, with a time budget (about 8 minutes) and a campaign pace of about 3 users per second:

| Phase | What it does |
|---|---|
| `inactivity-warn` | warns accounts inactive for 36 months by email and schedules the deletion 30 days later (`PURGEDUE#<date>`) |
| `inactivity-purge` | starts the deletion of accounts whose `PURGEDUE#` date is reached, from the stored watermark to today |
| `reconcile` | restarts stuck purges (20.3) and marks stuck exports failed (20.4) |
| `legal-campaign` | emails users about a material legal version (20.9) |

**Inactivity deletions never start on an environment without an email sender.** The warning email is the legal precondition. When the mailer reports `SecurityEmailSkipped` (no `fallbackFromEmail` and no domain, see 19.3 and OQ-1), the notice is treated as not delivered: the account is not advanced to `PURGEDUE#` and is retried on the next run. So on dev, until OQ-1 is answered, no account is ever deleted for inactivity.

Run the jobs by hand in dev, and use the clock override. The override works only where `ALLOW_CLOCK_OVERRIDE=true` (dev; the config schema refuses it for prod, and the function answers `clock override refused` otherwise). Use the operator profile.

```bash
aws lambda invoke --function-name truffe-pet-health-dev-account-jobs --region eu-west-1 --profile <operator-profile> \
  --cli-binary-format raw-in-base64-out \
  --payload '{"phase":"inactivity-warn","asOf":"2029-12-22T03:00:00Z"}' .tmp-out.json && cat .tmp-out.json
```

- `phase` is one of `inactivity-warn`, `inactivity-purge`, `reconcile`, `legal-campaign`, or `all` (default).
- With `asOf`, the purge phase queries `asOf - 30 d ... asOf` and does **not** move its watermark.
- **Warning**: `inactivity-warn` with `asOf` about 37 months ahead warns **every** dev account. Use it only on the synthetic acceptance accounts, and check how many dev accounts exist first.
- The output is one object per phase (counts only). No address, token or name is logged.

### 20.6 Alarm `account-errors`

Alarm `truffe-pet-health-<env>-account-errors` (NFR-029) goes to the alarm topic. It sums, over 15 minutes: errors of `export-worker`, `purge-worker` and `account-jobs`, failed or timed-out `account-purge` executions, and the number of messages in `export-failed`. Errors of `api-account` and `api-admin` are covered by the `api-5xx-rate` alarm.

1. Open the alarm and look at which metric moved.
2. Function errors: run the Logs Insights queries in 20.7.
3. Failed or timed-out purge: 20.3.
4. Message in `export-failed`: 20.4. Clear the queue when handled, or the alarm stays on.

### 20.7 Logs Insights queries for the jobs

Log groups: `/aws/lambda/truffe-pet-health-<env>-account-jobs`, `...-purge-worker`, `...-export-worker`, and the state machine group (`.../states/account-purge`).

```text
# Outcome of each phase of the daily run
fields @timestamp, phase, scanned, sent, skipped, failed
| filter @message like /account-jobs phase done/
| sort @timestamp desc
| limit 50

# Phase failures and error names
fields @timestamp, phase, errorName, @message
| filter @message like /phase failed/ or @message like /reconcile failed/
| sort @timestamp desc

# Skipped notices: an email sender is missing (inactivity does not advance)
fields @timestamp, @message
| filter @message like /SecurityEmailSkipped/
| stats count() by bin(1d)
```

Field names follow the log lines of `services/api/src/account/jobs.ts`. If a field is empty, open one raw line first.

### 20.8 Emails and the 50 per day Cognito limit (OQ-1)

Two kinds of email leave the platform in 002:

- **Cognito emails** (email-change code, verification, reset): sent with the Cognito default sender while there is no domain. The cap is 50 per day per AWS account, shared by dev and prod (19.3). The email-change request is one more consumer of that cap. Keep acceptance runs low.
- **App emails** (export ready, deletion confirmation, inactivity warning, legal update, security notices): sent with SES from `fallbackFromEmail` or from the domain sender. Without a sender they are skipped and the mailer logs `SecurityEmailSkipped`. The user flows keep working, but the inactivity deletion does not start (20.5).

OQ-1 stays open: the owner provides the address for `fallbackFromEmail`, then verifies it in SES (10.2). OQ-2 (QA mailbox): the email-change code can only be read manually until it is answered. OQ-3 (support contact) and OQ-5 (publisher identity for the Legal Notice, placeholders in sequence 1) stay open as listed in the spec; OQ-6 (legal review) is needed before launch (slice 011). Do not invent values.

### 20.9 Legal documents: update procedure (ADR-0018)

Legal texts are markdown files in `packages/shared/src/legal/content/{fr,en}/` and a manifest, `packages/shared/src/legal/manifest.ts`, which holds one entry per version with its SHA-256. There is no table and no admin screen.

**Correct a version that has not been published** (no deploy yet, no user has accepted it):

1. Edit the markdown files, in both languages.
2. Recompute the hashes: `cd packages/shared && node scripts/rehash-legal.mjs`. The script rewrites the hashes of `*.v1.md` files in the manifest.
3. Run `npm test` in `packages/shared` (the manifest test checks every hash), commit, open a PR, merge. The merge deploys dev.

**Publish a new version** (published text is immutable, never edit it):

1. Add the new markdown files (`<type>.v<seq>.md`, FR and EN) and a new manifest entry with `seq + 1`, `versionLabel`, `effectiveAt` and its hashes. The `rehash-legal.mjs` script covers only the `v1` entries, so compute the new hash by hand (SHA-256 of the file with `\n` line ends) or extend the script.
2. Set `material: true` only for a change that affects users' rights. A material version has two effects: signed-in users see the acceptance gate until they accept, and the daily `account-jobs` campaign sends each active user one email (FR-029). A non-material version has neither.
3. PR, merge, deploy. The campaign starts at the next 03:00 run (or run `account-jobs` by hand with `{"phase":"legal-campaign"}` in dev).

The campaign walks the inactivity buckets and the next 30 purge-due days. It keeps a cursor in `SYS#JOBS/legal-notice#<type>#<seq>` and one marker per user, `USER#<sub>/LEGALNOTICE#<type>#<seq>`, so a user is never mailed twice. The marker is kept for the life of the account as proof of notice and goes with the account on purge. A send that is skipped or failed removes the marker, so the user is retried on the next run.

Known limit: a campaign that is still running in the next month does not visit that month's bucket, so a user who signs in during that month, before their old bucket was walked, is not mailed (code review 2, N1). The acceptance gate still applies to them.

### 20.10 Related

- Quality reports: `docs/quality/002-account-privacy-backoffice/` (reviews, ASVS, IAM reconciliation, data model review).
- Data model of the slice: `specs/002-account-privacy-backoffice/data-model.md`.
- Operator and admin console policies: [`iam/README.md`](../../iam/README.md).
