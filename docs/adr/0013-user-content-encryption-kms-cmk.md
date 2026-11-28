# 0013. User documents and exports encrypted with a customer-managed KMS key

- **Status**: Accepted (SSE-KMS is an allowed default of the skill)
- **Date**: 2026-11-28
- **Requirements**: NFR-009, NFR-013, FR-121, FR-191 (staff never see documents), NFR-031

## Context

Documents contain owner personal data, signatures and stamps (A-11). The roles matrix says support, rules editors and admins must **never** read users' pets, records or documents. Maintainer console policies grant S3 read on project buckets for operations. With SSE-S3, any principal with `s3:GetObject` can read the documents.

## Options considered

| Option | Separation of duties | Cost per month per env |
|---|---|---|
| SSE-S3 | none beyond the S3 permissions | $0 |
| **SSE-KMS with one customer-managed key per env for user content (documents + exports buckets), S3 Bucket Keys on** | `Decrypt` only for the listed app roles (documents, imports, reports, export, purge, ClamAV scanner). Maintainer roles get no `Decrypt` | $1/key + negligible requests (bucket keys) |
| One key per user (crypto-shredding) | strongest erasure | $1 per user per month: rejected |

## Decision

One CMK per env, `alias/truffe-pet-health-<env>-user-content`, with automatic rotation on and a key policy that grants usage only through S3 to the named roles, plus the ClamAV scanner role `truffe-pet-health-<env>-av-scanner` (ADR-0009). dev and prod share one account (ADR-0016), so each env's key policy names only that env's roles. Prod: `RETAIN` and a deletion guard in the maintainer admin policy. DynamoDB keeps the AWS owned key (no health content readable by staff through the console in practice, because the maintainer read-only policy limits prod item reads; see architecture §17).

## Consequences

- Every new role that reads user files needs an explicit key grant (an IAM review point).
- The boundary already allows KMS via S3. Nothing to add there.
