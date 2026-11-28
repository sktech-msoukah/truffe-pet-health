# 0011. Application log retention of 30 days in prod; security events kept 1 year in the audit table

- **Status**: Accepted (owner decision 2026-11-28)
- **Date**: 2026-11-28
- **Requirements**: NFR-014, NFR-020, NFR-029, aws-stack-standards §5

## Context

The aws-stack-standards baseline says CloudWatch log retention is 30 days in dev and 90 to 365 days in prod. The product definition's NFR-020 says "application logs MUST be kept 30 days" (privacy-driven data minimisation), while NFR-014 requires the security events to be kept 1 year. Application logs can contain pseudonymous identifiers (user `sub`, IP addresses in the API access logs), which are personal data under GDPR.

## Options considered

| Option | Compliance with the product | Compliance with the skill | Cost |
|---|---|---|---|
| **A. 30 days for all Lambda/API logs in both envs; security events in the immutable audit table (1-year TTL)** | yes (NFR-014 and NFR-020) | no (prod below 90 days) | lowest |
| B. 90 days in prod | breaks NFR-020 (minimisation) | yes | slightly higher |
| C. 30 days for application logs + a separate 1-year CloudWatch log group for security events | yes | partially | similar to A; duplicates the audit table |

## Decision

Option **A** (accepted). The security trail lives in the `audit` DynamoDB table (immutable, 1 year, queryable by the admin, FR-194). CloudWatch metrics and alarms are retained by CloudWatch independently of log retention (15 months), so operational history is preserved. `logRetentionDays: 30` in both `infra/config/dev.ts` and `prod.ts`, applied to every CDK-created log group (Lambda, Step Functions, API access logs).

## Consequences

- Investigations older than 30 days rely on the audit table, the metrics and the X-Ray traces (30 days).
- The aws-iam-security-engineer and the code-reviewer must not flag the 30-day prod retention once this ADR is Accepted.

## Owner decision (2026-11-28)

Prod application logs are retained 30 days. Security events stay 1 year in the audit table.
