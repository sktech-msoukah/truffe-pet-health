# 0016. One shared AWS account for dev and prod, isolated by name prefix, stack name and IAM scoping

- **Status**: Accepted (owner decision 2026-11-28)
- **Date**: 2026-11-28
- **Requirements**: NFR-013, NFR-031, aws-stack-standards §1 ("single account per environment preferred") and §3

## Context

The skill prefers one AWS account per environment. The owner chose one account (eu-west-1) for both dev and prod, to keep the setup and billing simple. The design must keep dev mistakes from reaching prod data, and keep the free tiers useful.

## Options considered

| Option | Isolation | Cost / effort |
|---|---|---|
| Two accounts (AWS Organizations) | strongest (hard boundary) | second account setup, OIDC + bootstrap twice; free tiers twice |
| **One account, env prefixes** | IAM-enforced by resource-name prefix; account-level quotas and settings shared | simplest; one free tier shared |

## Decision

- **Names**: every resource is `truffe-pet-health-dev-*` or `truffe-pet-health-prod-*` (buckets `...-<acct>`), stacks `TruffePetHealth-Dev-*` / `TruffePetHealth-Prod-*`, SSM paths `/truffe-pet-health/<env>/...`, KMS aliases `alias/truffe-pet-health-<env>-*`, log groups `/aws/lambda/truffe-pet-health-<env>-*`. The `Environment` tag is mandatory.
- **IAM scoping by prefix**:
  - the app permissions boundary is rendered **per env** (`truffe-pet-health-<env>-app-permissions-boundary`), with resource ARNs limited to that env's prefix, so a dev Lambda can never touch a prod table, bucket, key or queue even if its own policy were wrong;
  - **one CDK bootstrap per env with its own qualifier** (`cdk bootstrap --qualifier tphdev` and `--qualifier tphprod`, in eu-west-1 and us-east-1; `DefaultStackSynthesizer({ qualifier })` set from `infra/config/<env>.ts`). Each env then has its own CDK deploy, file-publishing, image-publishing and lookup roles, its own assets bucket and ECR repository, and **its own CloudFormation execution policy scoped to `truffe-pet-health-<env>-*` resources and `TruffePetHealth-<Env>-*` stacks**. The dev GitHub deploy role may assume only `cdk-tphdev-*` roles and sync/invalidate only the dev web bucket and distribution; the prod deploy role only `cdk-tphprod-*`. This replaces the default `hnb659fds` qualifier currently referenced in `iam/github-actions/deploy-policy.json` (to be updated by aws-iam-security-engineer in 000);
  - maintainer policies distinguish dev (operator can fix data) from prod (read-only metadata, no data writes, deny deletes);
  - KMS key policies name only the roles of their own env.
- **Shared, account-wide items** (accepted trade-offs): the GitHub OIDC provider, the DynamoDB always-free tier (25 RCU/WCU: dev uses provisioned capacity within it, prod is on-demand and outside it), the Lambda free tier, Bedrock quotas, SES sending quota, sandbox status and reputation, Cognito and API Gateway account quotas, the Route 53 hosted zone, CloudTrail, the Budgets.
- **Budgets**: one account budget ($80) plus per-env cost-allocation-tag budgets on `Environment` (dev $20, prod $60), alerts at 50/80/100 %. The `Environment` and `Project` tags must be activated as cost allocation tags (manual step, once).

## Consequences

- **Blast radius**: account-level problems reach prod: quota exhaustion by a dev load test, SES reputation damage from dev emails, an account-wide setting change, or a compromised principal with account-wide rights (the maintainer admin role, the person running the bootstrap). Mitigations: per-env bootstrap qualifiers and per-env CFN execution policies scoped to the env prefix (never AdministratorAccess); dev email recipients are allow-listed (ADR-0014); dev reserved concurrency is low so dev cannot starve prod's Lambda concurrency; load tests (011) run against prod-like stacks only in a planned window; the maintainer admin policy denies deleting prod tables, the audit table and prod KMS keys.
- A later move to two accounts is mechanical (config `account` per env, the per-env bootstrap already exists, data migration for prod is not needed if prod has not launched yet).
