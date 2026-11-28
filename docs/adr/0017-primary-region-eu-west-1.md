# 0017. Primary AWS region: eu-west-1 (Ireland)

- **Status**: Accepted (owner decision 2026-11-28)
- **Supersedes**: the eu-west-3 (Paris) region assumed in the idea assessment and in the first architecture version

## Context

The factory default was eu-west-3 (Paris). The owner asked to use **eu-west-1 (Ireland)**, "the cheapest in EU".

## Decision

All regional resources (DynamoDB, Lambda, API Gateway, Cognito, S3, SES, Step Functions, SQS, EventBridge, KMS, Bedrock calls through `eu.` inference profiles) live in **eu-west-1**. **us-east-1** remains only for the CloudFront ACM certificate (EdgeCert stack). Users' default time zone stays `Europe/Paris` (product setting, unrelated to the AWS region).

## Consequences

- Data stays in the EU/EEA (NFR-017 unchanged). The privacy policy names Ireland as the hosting region.
- eu-west-1 list prices are equal to or lower than eu-west-3 for the services used. It is also one of the EU regions with the widest Bedrock model availability (more model choices for the NFR-026 benchmark).
- Slightly higher latency from France (around 10-20 ms) is irrelevant for this app (NFR-001 budgets are in the hundreds of ms).
- The CDK bootstrap, the IAM ARNs, `aws:RequestedRegion` conditions and the GitHub variable `AWS_REGION` (already set to eu-west-1 for both environments) use eu-west-1.
