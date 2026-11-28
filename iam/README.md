# IAM for Truffe

Every IAM permission this project needs lives in this folder as **JSON**, so you can review, version and apply it.
Placeholders (`<AWS_ACCOUNT_ID>`, `eu-west-3`, ...) are replaced when you run `apply-iam.sh`, or by hand when you paste a policy into the AWS Console.

| Placeholder | Value |
|---|---|
| `truffe-pet-health` | `truffe-pet-health` (resource name prefix) |
| `TruffePetHealth` | `TruffePetHealth` (CloudFormation stack prefix, also the prefix of CDK-generated role names) |
| `sktech-msoukah/truffe-pet-health` | `sktech-msoukah/truffe-pet-health` |
| `eu-west-3` | `eu-west-3` |
| `<AWS_ACCOUNT_ID>` | your 12-digit account id |

## Files

| File | Attach to | Purpose |
|---|---|---|
| `github-actions/trust-policy-dev.json` | role `truffe-pet-health-github-deploy-dev` (trust) | Only GitHub Actions jobs running in the **dev** environment of this repo can assume it (OIDC) |
| `github-actions/trust-policy-prod.json` | role `truffe-pet-health-github-deploy-prod` (trust) | Same for **prod** (protected by required reviewers in GitHub) |
| `github-actions/deploy-policy.json` | both deploy roles | Assume the CDK bootstrap roles, read stack outputs, publish the web app, invalidate CloudFront |
| `cdk/cfn-execution-policy.json` | `cdk bootstrap --cloudformation-execution-policies` | What CloudFormation may create. Replaces the default `AdministratorAccess` |
| `cdk/app-permissions-boundary.json` | managed policy `truffe-pet-health-app-permissions-boundary`, applied by CDK to **every** role it creates | The maximum any Lambda/app role can ever do |
| `maintainers/maintainer-readonly-policy.json` | maintainers (all levels) | AWS Console read access to the project: stacks, Lambdas, logs, metrics, alarms, costs, dev data |
| `maintainers/maintainer-operator-policy.json` | operators (with readonly) | Cognito user support, cache invalidation, alarm muting, DLQ redrive, dev data fixes, prod reads, on-demand backups |
| `maintainers/maintainer-admin-policy.json` | break-glass admins (with readonly) | Full control of the project-prefixed resources, with guard rails (no IAM users/keys, no prod table deletion, region lock) |
| `maintainers/mfa-enforcement-policy.json` | IAM group of maintainers (if you use IAM users) | Denies everything until the user signs in with MFA |
| `maintainers/maintainer-role-trust-policy.json` | roles `truffe-pet-health-maintainer-*` (trust) | Lets account principals tagged `Project=truffe-pet-health` assume the maintainer roles with recent MFA |

## Apply order (one time per AWS account)

Prerequisites: AWS CLI v2 with an **admin** profile (only for this bootstrap), Node 22, and the `gh` CLI authenticated.

```bash
# 1-5. OIDC provider, managed policies, deploy roles, maintainer roles
bash iam/apply-iam.sh --profile <admin-profile> --region eu-west-3 --with-maintainer-roles

# 6. CDK bootstrap with the restricted execution policy (the command is printed by the script)
npx cdk bootstrap aws://<AWS_ACCOUNT_ID>/eu-west-3 --profile <admin-profile> \
  --cloudformation-execution-policies arn:aws:iam::<AWS_ACCOUNT_ID>:policy/truffe-pet-health-cdk-cfn-execution

# 7. GitHub environment variables (the exact commands are printed by the script)
gh variable set AWS_DEPLOY_ROLE_ARN --env dev  --body arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-github-deploy-dev
gh variable set AWS_REGION          --env dev  --body eu-west-3
gh variable set AWS_DEPLOY_ROLE_ARN --env prod --body arn:aws:iam::<AWS_ACCOUNT_ID>:role/truffe-pet-health-github-deploy-prod
gh variable set AWS_REGION          --env prod --body eu-west-3
```

Then push to `main`, and **dev** deploys automatically.

## Maintainer access to the AWS Console

**Recommended: IAM Identity Center** (SSO, no IAM users):
1. Create the permission sets `truffe-pet-health-ReadOnly`, `truffe-pet-health-Operator` and `truffe-pet-health-Admin`.
2. For each one, paste `maintainer-readonly-policy.json` as the inline policy. For Operator/Admin, add the content of `maintainer-operator-policy.json` / `maintainer-admin-policy.json` too. A permission set has a single inline policy, so merge the `Statement` arrays, or create them as customer managed policies with `apply-iam.sh --with-maintainer-roles` and reference them by name.
3. Assign groups to the account, with MFA enforced in the Identity Center settings.

**Alternative: IAM users + roles**: put the users in a group with `mfa-enforcement-policy.json`, tag them `Project=truffe-pet-health`, and let them switch role to `truffe-pet-health-maintainer-readonly|operator|admin` (created by `apply-iam.sh --with-maintainer-roles`).

## Validation

```bash
for f in $(find .tmp/iam-rendered -name '*.json' ! -name 'trust-*' ! -name '*trust-policy*'); do
  aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY --policy-document "file://$f" \
    --query 'findings[].[findingType,issueCode,learnMoreLink]' --output table
done
```

## Changelog of permission changes

| Date | Feature | Change | Why |
|---|---|---|---|
| 2026-11-28 | scaffold | Baseline policies | Factory template |
