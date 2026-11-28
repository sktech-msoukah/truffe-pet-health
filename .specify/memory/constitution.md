<!--
Sync Impact Report
==================
Version Change: 2.0.0 → 3.0.0 (Software Dev Factory: AWS serverless defaults, traceability, OIDC/IAM-as-code)
Previous: 1.0.0 → 2.0.0
Modified Principles: Restructured all principles for clarity and brevity
Added Sections: Single Source of Truth, Library-First, Code Reuse, Accessibility, Error Handling, Observability
Removed Sections: Detailed tech stack (now parameterized)

Templates Requiring Updates:
- plan-template.md - Review Constitution Check section
- spec-template.md - Aligned with new principles
- tasks-template.md - No changes needed
- CLAUDE.md - Operational procedures, not affected

Follow-up TODOs: Replace {{PLACEHOLDER}} values for each project
-->

# Truffe Constitution

> Software Dev Factory edition: AWS serverless + SDD. The se-architect fills the remaining `{{PLACEHOLDERS}}` during the ARCHITECTURE phase.

> **Authority**: This constitution supersedes all other development practices. Runtime guidance in `CLAUDE.md` implements these principles operationally.

## Core Principles

### I. Context-First Development (NON-NEGOTIABLE)

Before any implementation or delegation, gather comprehensive context:
- Read existing code in related files
- Search for similar patterns and implementations
- Review specs, ADRs, and recent commits
- Understand dependencies and integration points

**Rationale**: Prevents duplicate work, ensures consistency, avoids conflicting approaches.

### II. Single Source of Truth

Types, constants, enums, schemas, and shared logic MUST be defined in designated central locations (`packages/shared/src`). Duplication is forbidden — consumers must import from the source.

**Rationale**: Eliminates drift between duplicate definitions, simplifies refactoring.

### III. Library-First Development

Before implementing custom solutions (>20 lines):
1. Search for existing libraries (npm, PyPI, etc.)
2. Evaluate: maintenance status, security, bundle size, TypeScript support
3. Use library if it covers >70% of requirements

**Context7 Rule**: Before writing code that uses ANY library, MUST fetch up-to-date documentation via `mcp__context7__get-library-docs`. This ensures correct API usage and avoids deprecated patterns.

**Rationale**: Reduces maintenance burden, leverages community standards and security fixes.

### IV. Code Reuse & DRY

Before creating new components, utilities, or logic:
1. Search existing codebase for reusable implementations
2. Prefer adapting and extending over duplicating
3. Document why reuse was not possible if creating new

**Rationale**: Reduces codebase size, ensures consistent behavior, lowers cognitive load.

### V. Strict Type Safety (NON-NEGOTIABLE)

- TypeScript `strict` mode enforced
- `any` is prohibited — use `unknown` or proper types
- Explicit return types for exported functions
- Type-check must pass before commit

**Rationale**: Catches errors at compile time, enables safe refactoring, improves IDE support.

### VI. Atomic Task Execution

Each task must be independently completable, testable, and committable:
- Mark task `in_progress` before starting
- Verify implementation (read files + run checks)
- Mark `completed` after validation only
- Commit after EACH task, not in batches

**Atomic Delegation Rule**: One agent invocation = one task. Never batch multiple tasks into a single agent call.
- Parallel work: Launch N agents in single message, each with exactly one task
- Sequential work: Complete one agent call, then start next
- Same agent type can run multiple times in parallel — each instance handles one task

**Rationale**: Enables easy rollback, clear progress tracking, better code review. Atomic delegation ensures predictable agent behavior and simplifies error handling.

### VII. Quality Gates (NON-NEGOTIABLE)

Before any commit:
- [ ] Type-check passes
- [ ] Build succeeds
- [ ] No hardcoded credentials
- [ ] No `TODO` without issue reference

**Rationale**: Prevents broken code in main branch, maintains codebase health.

### VIII. Progressive Specification

Features progress through mandatory phases:
1. **Spec** → User stories and requirements
2. **Plan** → Technical approach and decisions
3. **Tasks** → Atomic, ordered implementation steps
4. **Implement** → Execute with validation

No phase can be skipped. Each output validated before proceeding.

**Rationale**: Reduces rework, validates approach before expensive implementation.

### IX. Requirements Traceability (NON-NEGOTIABLE)

Every requirement has a stable ID (F-xxx feature, FR-xxx functional, US-xxx user story, NFR-xxx non-functional) defined in `docs/product/02-product-definition.md`.
- Each `specs/NNN-*/spec.md` reuses the original IDs. Each task in `tasks.md` cites the IDs it satisfies.
- Tests are named with the IDs they verify (`[FR-012] rejects duplicates`).
- A feature is done only when `docs/quality/traceability-matrix.md` shows all of its requirements as IMPLEMENTED+TESTED and both the code review and the spec-compliance review are APPROVED.

**Rationale**: SDD only works if what was asked can be proven to be what was built.

### X. AWS Serverless by Default

The infrastructure is AWS: Cognito (identity), API Gateway HTTP API with a JWT authorizer, Lambda (Node.js 22 / TypeScript / arm64), DynamoDB, S3 + CloudFront, all defined with AWS CDK v2 (TypeScript).
- EC2/ECS/EKS, RDS PostgreSQL or any other service only through an **ADR approved by the project owner** (see the `aws-stack-standards` skill, Deviation Protocol).
- Pay-per-use first. No idle fixed-cost resources (NAT Gateway, always-on instances) without an ADR. An AWS Budgets alarm per environment.
- Naming: `truffe-pet-health-<env>-<name>`. Mandatory tags: Project, Environment, ManagedBy, Repository.

**Rationale**: Low operational burden, near-zero cost at low traffic, one consistent platform across all factory projects.

### XI. Secure Delivery: OIDC and IAM as Code (NON-NEGOTIABLE)

- Deployments run **only** from GitHub Actions, authenticated with **OIDC** (`id-token: write`, role per GitHub Environment). No long-lived AWS access keys anywhere.
- `main` deploys dev. Prod deploys from a version tag through a protected GitHub Environment.
- Every IAM permission is a reviewed JSON file in `iam/` (deploy roles, CDK execution policy, app permissions boundary, maintainer console policies), updated in the same PR as the infrastructure change.
- Least privilege: one role per Lambda, CDK `grant*` methods, and the permissions boundary on every role.

**Rationale**: Reproducible, auditable and revocable access to production.

## Operational Excellence

### XII. Error Handling

- All errors must be typed (custom Error classes or union types)
- User-facing errors: localized, actionable, no stack traces
- Internal errors: structured logging with context
- Never swallow errors silently

### XIII. Observability

- Structured logging (JSON) in production
- Correlation IDs for distributed operations
- Performance metrics for critical paths
- Audit logs for sensitive operations

### XIV. Accessibility ({{A11Y_LEVEL}})

<!-- Set {{A11Y_LEVEL}} to: MANDATORY, RECOMMENDED, or N/A -->
- WCAG 2.1 AA compliance minimum
- Keyboard navigation support
- Screen reader compatibility
- Color contrast requirements met
- Visual changes verified in Light and Dark themes

## Security Requirements

### Data Protection

- No hardcoded credentials — use environment variables
- Amazon Cognito User Pool for authentication. Cognito groups for roles. JWT authorizer on every non-public API route
- Data isolation enforced in the handlers (ownership / tenant checks on every DynamoDB key access). The partition key design includes the owner or tenant when relevant
- Input validation via Zod (shared schemas in `packages/shared`) at every handler boundary
- Encryption at rest (DynamoDB, S3) and in transit (HTTPS only, `enforceSSL`)
- Secrets in SSM Parameter Store SecureString / Secrets Manager, never in code or env files committed to git
- PITR + deletion protection on prod tables
- No PII or tokens in logs
- Audit logs for sensitive operations

### Compliance

<!-- Specify applicable regulations -->
- {{COMPLIANCE_REQUIREMENTS}}

## Technology Standards

### Core Stack

<!-- Replace placeholders with project-specific values -->
| Layer | Technology |
|-------|------------|
| Language | TypeScript (strict), Node.js 22 LTS |
| Frontend | React + Vite (SPA) on S3 + CloudFront (OAC) |
| API | Amazon API Gateway HTTP API + JWT authorizer (Cognito) |
| Compute | AWS Lambda (arm64, Powertools) |
| Database | Amazon DynamoDB (single-table, access-pattern driven) |
| Auth | Amazon Cognito User Pool |
| IaC | AWS CDK v2 (TypeScript) + cdk-nag |
| CI/CD | GitHub Actions + AWS OIDC |
| Tests | Vitest, aws-sdk-client-mock, Testing Library, Playwright |
| Region | eu-west-3 |

Deviations: see `docs/adr/` (only ADRs with `Status: Accepted` are in force).

### File Organization

```
apps/web/             # Frontend
services/api/         # Lambda handlers
packages/shared/      # Shared types + Zod schemas (single source of truth)
infra/                # CDK app
iam/                  # IAM JSON policies + apply script
specs/NNN-feature/    # SDD artifacts (spec, plan, data-model, contracts, tasks)
docs/product/         # Idea assessment, product definition
docs/architecture/    # Architecture, feature map
docs/adr/             # Architecture decision records
docs/quality/         # Reviews, traceability matrix
.specify/             # SDD templates, scripts, constitution
.tmp/                 # Temporary files (git ignored)
```

## Governance

### Amendment Procedure

Constitution changes require:
1. Documented rationale
2. Impact analysis on templates/workflows
3. Version bump (MAJOR: breaking, MINOR: additive, PATCH: clarification)
4. Sync Impact Report in header
5. Update dependent documentation

### Exception Process

Principle violations require justification in plan.md:
- Why violation is necessary
- Alternatives considered and rejected
- Mitigation strategies

### Document Hierarchy

1. **Constitution** (this file) — Principles and laws
2. **CLAUDE.md** — Operational procedures implementing principles
3. **Spec/Plan/Tasks** — Feature-specific guidance

---

**Version**: 3.0.0 | **Ratified**: 2026-11-28 | **Last Amended**: 2026-11-28
