# Data model: 000-platform-foundation

> Source of truth: `docs/architecture/data-model.md` v1.1 (global model) and `packages/shared/src/model/keys.ts`. This file lists **only what slice 000 creates**. 000 writes **no business item** and no seed item (plan D14).

## 1. DynamoDB tables

Both tables are created with the classic `aws-dynamodb.Table` construct (plan D9). Attribute and index names come from `ATTR`, `MAIN_INDEX` and `AUDIT_INDEX` in `keys.ts` (the infra code imports them; no string duplication).

### 1.1 `truffe-pet-health-<env>-main`

| Element | Definition |
|---|---|
| Partition / sort key | `PK` (S) / `SK` (S) |
| LSI1 | sort key `LSI1SK` (S), projection ALL (created with the table; cannot be added later) |
| LSI2 | sort key `LSI2SK` (S), projection ALL |
| GSI1 | `GSI1PK` (S) / `GSI1SK` (S), projection ALL |
| GSI2 | `GSI2PK` (S) / `GSI2SK` (S), projection KEYS_ONLY |
| TTL | `expiresAt` (Number, epoch seconds) |
| Stream | `NEW_AND_OLD_IMAGES` (no consumer in 000) |
| Encryption | AWS owned key (default, data-model §2.1) |

### 1.2 `truffe-pet-health-<env>-audit`

| Element | Definition |
|---|---|
| Partition / sort key | `PK` (S) / `SK` (S) |
| GSI1 (by actor) | `GSI1PK` / `GSI1SK`, projection ALL |
| GSI2 (by target) | `GSI2PK` / `GSI2SK`, projection ALL |
| TTL | `expiresAt` |
| Stream | none |

App roles may only `PutItem` (with `attribute_not_exists(PK)`) and `Query` on it; the boundary denies Update/Delete/BatchWrite (no app role uses it in 000).

### 1.3 Capacity and protection per env

| | dev | prod |
|---|---|---|
| Billing | `PROVISIONED`, fixed, **no auto scaling** | `PAY_PER_REQUEST` |
| main base (shared by LSI1, LSI2) | R 11 / W 8 | max R 2000 / W 1000 |
| main GSI1 | R 6 / W 5 | max R 2000 / W 1000 |
| main GSI2 | R 3 / W 3 | max R 2000 / W 1000 |
| audit base | R 2 / W 3 | max R 500 / W 500 |
| audit GSI1 | R 1 / W 3 | max R 500 / W 500 |
| audit GSI2 | R 2 / W 3 | max R 500 / W 500 |
| **Total provisioned** | **R 25 / W 25** (always-free tier, shared account) | n/a |
| PITR | off | on, `recoveryPeriodInDays: 35` |
| Deletion protection | off | on |
| Removal policy | DESTROY | RETAIN |

### 1.4 Outputs and parameters

| Output (CfnOutput id) | SSM String parameter |
|---|---|
| `MainTableName` | `/truffe-pet-health/<env>/data/main-table-name` |
| `MainTableArn` | `/truffe-pet-health/<env>/data/main-table-arn` |
| `MainTableStreamArn` | `/truffe-pet-health/<env>/data/main-table-stream-arn` |
| `AuditTableName` | `/truffe-pet-health/<env>/data/audit-table-name` |

SecureStrings `/truffe-pet-health/<env>/api/cursor-hmac-key` and `/truffe-pet-health/<env>/api/email-hmac-key` are created by `iam/apply-iam.sh --with-secrets` (CloudFormation cannot create SecureStrings). 000 does not read them.

### 1.5 Access patterns

None is served in 000 (no business route). `GET /v1/health` and `GET /v1/platform/whoami` read no table (plan D17, D18). AP-01 to AP-47 are delivered by their slices.

## 2. S3 objects relevant to 000

### 2.1 Scan tags (contract for 003, 006, 007)

| Tag key | Values | Writer |
|---|---|---|
| `scan-status` | `clean` \| `infected` \| `error` | scanner; `doc-processor` (003+) writes `clean` on renditions it creates from clean sources |
| `scan-engine` | `clamav-<engine version>` | scanner |
| `scan-db` | `daily-<version>` | scanner |

Constants: `SCAN_TAG.STATUS = 'scan-status'`, `SCAN_TAG.ENGINE = 'scan-engine'`, `SCAN_TAG.DB = 'scan-db'`, `ScanStatus = 'clean' | 'infected' | 'error'` in `packages/shared/src/events/scan-completed.ts`.

Mapping of `clamd` results: `OK` → `clean`; `FOUND` with a signature → `infected` (signature in the event, e.g. `Eicar-Signature`, `Heuristics.Encrypted.PDF`); `FOUND` with `Heuristics.Limits.Exceeded*` → `error`; `ERROR` or timeout after the retries of the message → no tag, message to DLQ (alarm). A missing definitions set → no tag, message retried. (updated after dev run, 2026-12-26, 006 R-17) `Heuristics.Encrypted.*` stays `infected` in the tag and the event (the gate stays closed); consumers name the case from `signature` with `scanRejectionKind` (`packages/shared/src/events/scan-completed.ts`): documents reject it as `password_protected` (PDF) or `unsupported_format`. The scanner emits no scan metric for it (FU6-10), not `ScanResult{status=infected}`.

An object larger than 25 MiB (`AV_MAX_OBJECT_BYTES`, in `packages/shared/src/events/av-metrics.ts`) is not scanned. It is tagged `scan-status=error`, and `ScanCompleted` is published with status `error` and signature `Heuristics.Limits.ExceededObjectSize` (code review CR-03).

### 2.2 Scanned prefixes

`uploads/` and `vault/` of `truffe-pet-health-<env>-documents-<acct>` (prefix filters on the S3 notification). The self-test writes under `uploads/selftest/<runId>/` (dev only), deleted after each run. Scans of these self-test objects (prefix `uploads/selftest/`, `SELFTEST_PREFIX`) emit `SelftestScanResult{status}` instead of `ScanResult`, which has no alarm and is not on the dashboard, so the dev self-test no longer fires `av-infected-detected` (code review CR-04; metric names from `packages/shared/src/events/av-metrics.ts`).

### 2.3 AV definitions bucket `truffe-pet-health-<env>-av-definitions-<acct>`

| Key | Content |
|---|---|
| `db/main.cvd`, `db/daily.cvd` or `db/daily.cld`, `db/bytecode.cvd` | ClamAV databases (no user data) |
| `manifest.json` | `{ "version": "<engine>", "daily": <int>, "builtAt": "<ISO daily build time>", "updatedAt": "<ISO>" }` |

Writer: updater role only. Readers: the scanner role (`db/*`, `manifest.json`, ListBucket) and, in dev only, the AV self-test role (`manifest.json` + ListBucket, to report PENDING_DEFINITIONS).

## 3. Event: `ScanCompleted`

| Field | Value |
|---|---|
| `source` | `truffe.av` |
| `detail-type` | `ScanCompleted` |
| bus | default (shared by dev and prod, CF-1) |
| `detail` | `{ env, bucket, key, versionId?, status, signature?, engine, dbVersion, scannedAt }`, see `contracts/events/scan-completed.schema.json` |

Example:

```json
{
  "source": "truffe.av",
  "detail-type": "ScanCompleted",
  "detail": {
    "env": "dev",
    "bucket": "truffe-pet-health-dev-documents-000000000000",
    "key": "uploads/selftest/01JDZ0000000000000000000AA/eicar.txt",
    "versionId": "3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY",
    "status": "infected",
    "signature": "Eicar-Test-Signature",
    "engine": "clamav-1.4.3",
    "dbVersion": "daily-27480",
    "scannedAt": "2026-11-28T10:00:05Z"
  }
}
```

Every rule on it MUST match `detail.env` and the env's `detail.bucket` (PFR-012).

## 4. Export and purge registry

No new entity type: `DATA_REGISTRY` in `keys.ts` is unchanged. The scan tags and the `ScanCompleted` event hold no personal data beyond the object key (which contains the Cognito `sub`, a pseudonymous id); the diagnostic log group keeps them 30 days (NFR-020).

## 5. Changes to the global data model (applied by T017, dynamodb-data-modeler)

1. §15: the classic `Table` is the chosen construct (remove the `TableV2` alternative); open point 5 closed: fixed provisioned capacity, 0 auto-scaling alarms.
2. §15 "Seeds": moved to the owning slices (plan D14).
3. §2 note: scan tags and the `ScanCompleted` event are documented in `specs/000-platform-foundation/data-model.md`.
