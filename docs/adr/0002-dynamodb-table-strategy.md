# 0002. DynamoDB table strategy: one main single table plus one append-only audit table

- **Status**: Accepted (within the default stack; the prod on-demand capacity choice is recorded here as the skill requires)
- **Date**: 2026-11-28
- **Requirements**: FR-194, NFR-001, NFR-007, NFR-008, NFR-010, NFR-020, NFR-031, NFR-034

## Context

Truffe has about 30 entity types (see the product definition's "Business data entities"). Almost all are owned by a user or a pet and are read by key: the pet timeline, the calendar range, the dashboard, the notification slots. The audit log must be immutable and kept for 1 year (FR-194). v1.1 adds read-only sharing of pets (F-037), so the pet data must be reachable by a viewer without re-keying. The always-free tier gives 25 GB of storage plus 25 provisioned RCU/WCU per account. On-demand requests are billed.

## Options considered

| Option | Pros | Cons | Cost (prod, month 12) |
|---|---|---|---|
| A. One table per entity (about 20 tables) | simple mental model | many tables to provision, joins in code, the free-tier capacity spread across tables, more IAM ARNs | about the same per request. Provisioned in dev would exceed 25 units |
| **B. One main single table + one audit table** | access-pattern driven, few GSIs, transactions within one table (record + reminder, occurrence + next occurrence), IAM can make the audit table append-only | needs careful key design (handled by dynamodb-data-modeler) | on-demand ≈ $2-4 including PITR |
| C. One single table including the audit log | fewest resources | immutability only by convention (the app roles need `UpdateItem` on the table); different retention mixed in | same |
| D. RDS PostgreSQL | ad-hoc queries | always-on cost (≥ $15/month), VPC, against the default stack | ≥ $15-30 |

## Decision

Option **B**.
- `truffe-pet-health-<env>-main`: single table, `PK`/`SK`, GSIs designed from the access patterns AP-01 to AP-47 (architecture §8.2), TTL on `expiresAt`, Streams `NEW_AND_OLD_IMAGES`. Pet data is partitioned by pet (`PET#<petId>`), and user-level data by user (`USER#<sub>`).
- `truffe-pet-health-<env>-audit`: append-only. The app roles have `PutItem` (condition `attribute_not_exists`) and `Query` only, plus an explicit Deny on `UpdateItem`, `DeleteItem` and `BatchWriteItem`. TTL is 1 year.
- **Capacity**: **dev uses provisioned capacity** with auto scaling capped so the account total stays at or below 25 RCU/WCU (free). **prod uses on-demand**: the traffic is spiky (09:00 sweep peaks, import confirmations writing tens of items, purge batches), the volume is unknown at launch, and the cost at month-12 volume is a few dollars. Revisit when the steady prod traffic is known (switch to provisioned with auto scaling if it saves more than $5/month).
- Prod: PITR (35 days), deletion protection, `RETAIN`. Dev: no PITR, `DESTROY`.

## Consequences

- Every feature's `data-model.md` adds items to the main table design owned by dynamodb-data-modeler. No new table without an ADR.
- Access patterns that would require `Scan` are refused at design time (metrics use counters and rollups, not scans).
- dev and prod share one AWS account (ADR-0016): the 25 RCU / 25 WCU free tier is consumed by dev alone (all dev tables and GSIs together), and prod is on-demand, which the free tier does not cover.

## Orchestrator note (2026-11-28): dev capacity mode

Dev tables use **fixed provisioned capacity** (25 RCU / 25 WCU in total across both tables and their GSIs, per data-model.md), **without auto scaling**. At free-tier size auto scaling saves nothing, and its target-tracking alarms (about 4 per scalable target, roughly 24 alarms) would cost more than the 10 free CloudWatch alarms. This is a deliberate refinement of the skill's "capped auto scaling" guidance, not a stack deviation. Use the classic `dynamodb.Table` construct in dev, because `TableV2` provisioned mode requires auto scaled writes.

