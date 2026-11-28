# 0001. Record architecture decisions

- **Status**: Accepted
- **Date**: 2026-11-28

## Context

We need to record the significant architectural decisions of Truffe, especially every departure from the factory default stack (Cognito, API Gateway, Lambda, DynamoDB, S3 + CloudFront, CDK, GitHub Actions OIDC).

## Decision

We use ADRs in `docs/adr/NNNN-title.md` with: Status (Proposed / Accepted / Rejected / Superseded), Context, Options considered (with monthly cost estimates), Decision, Consequences.
A stack deviation stays **Proposed** until the project owner explicitly approves it.

## Consequences

Decisions are traceable and reviewable. Agents and humans can see why the architecture looks the way it does.
