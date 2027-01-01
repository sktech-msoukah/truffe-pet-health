# Runbook: restore DynamoDB and S3 data (LA-07)

Requirements: NFR-007, NFR-020 (35-day purge window), CD-4, CD-9. Executor: technical-writer (011 T053). Every command names its env. `<env>` is `dev` or `prod`. Prod steps are **owner-only** and marked so.

Region: `eu-west-1`. Profiles: `<maintainer-profile>` (operator: on-demand backups) and `<admin-profile>` (break-glass, for restore and delete). Account: shared by both envs (ADR-0016); isolation is by the `truffe-pet-health-<env>-` prefix.

## 1. What is in scope

| Data | Resource (`<env>`) | Recovery means |
|---|---|---|
| Main table (users, pets, records, reminders, rules, metrics) | `truffe-pet-health-<env>-main` | On-demand backup (always possible); point in time only if PITR is on (section 2) |
| Audit table | `truffe-pet-health-<env>-audit` | Same |
| User documents (versioned) | bucket `truffe-pet-health-<env>-documents-<AWS_ACCOUNT_ID>` | S3 noncurrent versions (section 6) |
| Exports and summaries | `truffe-pet-health-<env>-exports-<AWS_ACCOUNT_ID>` | Not versioned, short-lived, regenerated on request. Not restored |
| AV definitions | `truffe-pet-health-<env>-av-definitions-<AWS_ACCOUNT_ID>` | Not restored: the `av-definitions-updater` Lambda rebuilds it (platform-foundation runbook, section 17) |

Never restore over a live table. Always restore to a **new** table name, check, then decide (section 5).

## 2. PITR and AWS Backup: what is possible (CD-9)

CD-9 keeps **AWS Backup plans, cross-region copy and any new PITR setting OFF** (no change to what the code already does). Read the real state before you plan a restore, because it differs by env:

```bash
aws dynamodb describe-continuous-backups --table-name truffe-pet-health-<env>-main --region eu-west-1 \
  --profile <maintainer-profile> \
  --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription'
```

| Env | Config (`infra/config/<env>.ts`) | Meaning |
|---|---|---|
| dev | `pitr: { enabled: false }` | No point-in-time restore. Only on-demand backups |
| prod | `pitr: { enabled: true, recoveryPeriodInDays: 35 }` | Point-in-time restore inside 35 days, as the platform-foundation runbook section 15 states |

If the command shows `PointInTimeRecoveryStatus: DISABLED` in prod, or the owner has turned PITR off, treat prod like dev.

**Without PITR (always true in dev): on-demand backup only.**

- You can recover only to the moment an on-demand backup was taken. Everything written after it is lost on restore.
- Take a backup **before** any risky change (a migration, a bulk fix, a rules publication you doubt). The operator policy allows `CreateBackup` (iam/README.md, file `maintainer-operator-policy.json`).
- There is no scheduled backup: nobody takes one unless you do. The RPO is "since the last backup you made".
- Backups are not purged by the app. Delete old ones yourself, and within the 35-day erasure window of NFR-020 (a backup that outlives an account deletion keeps that user's data; see section 7).

**What would change if PITR and AWS Backup were turned on** (not planned; CD-9 is an owner decision):

| Change | Effect |
|---|---|
| Dev PITR on (about USD 0.01-0.02 a month) | Dev could restore to any second in 35 days; the dev drill could use `restore-table-to-point-in-time` |
| Prod PITR on (already the prod default) | RPO about 5 minutes, recovery window 35 days, matches the NFR-020 purge |
| AWS Backup plan for prod (about USD 0.10-0.50 a month at month 12) | Scheduled backups with a retention. A retention above 35 days **breaks NFR-020** (deleted users' data would survive); keep it at or below 35 days |
| Cross-region copy | Adds transfer and storage cost and a second region for personal data. It needs a data-location review (primary region is `eu-west-1`) |

Code change needed for any of these: `pitr` in `infra/config/<env>.ts` (read by `infra/lib/constructs/tables.ts`), or a new backup construct. Nothing in 011 does it.

## 3. Take an on-demand backup

Dev or prod. Prod: owner or operator, and record why.

```bash
aws dynamodb create-backup --table-name truffe-pet-health-<env>-main \
  --backup-name truffe-pet-health-<env>-main-manual-<YYYYMMDD> \
  --region eu-west-1 --profile <maintainer-profile>
aws dynamodb create-backup --table-name truffe-pet-health-<env>-audit \
  --backup-name truffe-pet-health-<env>-audit-manual-<YYYYMMDD> \
  --region eu-west-1 --profile <maintainer-profile>
```

**Expected**: `BackupDetails.BackupStatus` is `CREATING`, then `AVAILABLE`.

```bash
aws dynamodb list-backups --table-name truffe-pet-health-<env>-main --region eu-west-1 \
  --profile <maintainer-profile> \
  --query 'BackupSummaries[].[BackupName,BackupStatus,BackupArn]' --output table
```

## 4. Restore a table to a new table

### 4.1 From an on-demand backup (dev drill and prod, no PITR)

```bash
aws dynamodb restore-table-from-backup \
  --target-table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --backup-arn <BACKUP_ARN> --region eu-west-1 --profile <admin-profile>
aws dynamodb wait table-exists --table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --region eu-west-1 --profile <admin-profile>
```

The restored table gets the data and the key schema with its indexes, but **not** TTL, stream settings, alarms, IAM or PITR. It is a copy for checks, not a drop-in replacement (section 5).

Drill naming in prod: use `truffe-pet-health-prod-main-restore-drill-<YYYYMMDD>` (OA-12).

### 4.2 From a point in time (only when PITR is on, prod default)

```bash
aws dynamodb restore-table-to-point-in-time \
  --source-table-name truffe-pet-health-<env>-main \
  --target-table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --restore-date-time <ISO-8601-UTC> --region eu-west-1 --profile <admin-profile>
```

`<ISO-8601-UTC>` must be inside the recovery window (`EarliestRestorableDateTime` to `LatestRestorableDateTime` from `describe-continuous-backups`, at most 35 days back). Wait with `aws dynamodb wait table-exists` as above.

### 4.3 Check the restored table

```bash
aws dynamodb describe-table --table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --region eu-west-1 --profile <admin-profile> \
  --query 'Table.[TableStatus,ItemCount,TableSizeBytes]'
aws dynamodb get-item --table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --key '{"PK":{"S":"METRICS#META"},"SK":{"S":"COLLECTION"}}' --region eu-west-1 --profile <admin-profile>
```

Compare `ItemCount` with the source (it lags by up to about 6 hours), read one known item, and check a few key families (`USER#...`, `CONFIG#app`). **Do not copy item bodies out of the table into tickets or chat**: they hold personal data.

## 5. Swap (only for a real incident, owner decision)

The app reads `truffe-pet-health-<env>-main` by the name set in CDK, and the table has a stream, TTL and deletion protection in prod. A swap is a reviewed change, not a rename (DynamoDB cannot rename):

1. Stop writers: pause the notification sweep (notifications runbook, section 3.2) and tell the owner the app is in maintenance.
2. Decide between (a) copying the missing or corrected items from the restore table back into the live table, with a script reviewed first (preferred: the live table keeps its stream, TTL, IAM and alarms), or (b) pointing the stacks at the restored table: this needs a CDK change to the table name and a redeploy, and re-enabling TTL, the stream and PITR on the new table. Choose (a) unless the live table is unusable.
3. Re-check with the smoke tests of the platform-foundation runbook, section 14.
4. Resume the sweep (section 3.2 of the notifications runbook).

After a restore, **user erasure must be replayed**: any account deleted after the backup time exists again in the restored data. Re-run deletions from the audit trail (`DeletionEvidence` items) before going live, otherwise NFR-020 is broken.

## 6. Restore an S3 object version (documents bucket)

Versioning is on for the documents bucket only. Noncurrent versions expire by lifecycle (for example `uploads/` 1 day after the delete marker; `vault/` 30 days; see `documentsLifecycleRules` in `infra/lib/constructs/buckets.ts`), so act early.

```bash
B=truffe-pet-health-<env>-documents-<AWS_ACCOUNT_ID>
aws s3api list-object-versions --bucket "$B" --prefix "<KEY_PREFIX>" --region eu-west-1 \
  --profile <admin-profile> \
  --query '{Versions:Versions[].[Key,VersionId,LastModified,IsLatest],Markers:DeleteMarkers[].[Key,VersionId,IsLatest]}'
```

- **Deleted object** (a delete marker is latest): remove the marker.

  ```bash
  aws s3api delete-object --bucket "$B" --key "<KEY>" --version-id "<DELETE_MARKER_VERSION_ID>" \
    --region eu-west-1 --profile <admin-profile>
  ```

- **Overwritten object**: copy the old version over the current one (creates a new current version).

  ```bash
  aws s3api copy-object --bucket "$B" --key "<KEY>" \
    --copy-source "$B/<KEY>?versionId=<OLD_VERSION_ID>" --region eu-west-1 --profile <admin-profile>
  ```

The bucket uses a customer managed key; the profile needs `kms:Decrypt` and `kms:GenerateDataKey` on it (the admin policy has it; the operator policy does not). A restored `uploads/` or `vault/` object is scanned again by the malware gate.

**Verify**: `aws s3api head-object --bucket "$B" --key "<KEY>"` returns the expected `ContentLength` and `VersionId`.

## 7. Clean up (always)

Restored tables and backups cost money and hold personal data. Delete them the same day, and within the hour for the dev drill.

```bash
aws dynamodb delete-table --table-name truffe-pet-health-<env>-main-restore-<YYYYMMDD> \
  --region eu-west-1 --profile <admin-profile>
aws dynamodb delete-backup --backup-arn <BACKUP_ARN> --region eu-west-1 --profile <admin-profile>
```

In **prod** the admin and operator maintainer policies cannot delete prod tables or backups (iam/README.md, "Maintainer access to the AWS Console"). Deleting the drill table and backup is an **owner-only** break-glass step: sign in with the break-glass role, delete, and check with `aws dynamodb list-tables --region eu-west-1` that no `*-restore-*` table remains. `deletion protection` is off on restore tables, so `delete-table` works.

## 8. Drills, every 6 months

| Drill | Env | Who | Steps |
|---|---|---|---|
| Dev drill (CD-4, T043) | `dev` | orchestrator, once, approved | Section 3 (backup), 4.1, 4.3, section 6 on one test object, section 7 within the hour. Record timings in `docs/quality/011-launch-readiness/restore-drill.md` |
| Prod drill (OA-12, recommended before public launch) | `prod` | **owner only** | If PITR is on: 4.2 to `truffe-pet-health-prod-main-restore-drill-<YYYYMMDD>`, else 3 then 4.1. Then 4.3, section 7. Cost about USD 0.05-0.20 |

Repeat both every 6 months (NFR-007). A drill passes when the restored table is readable, a known item matches, and all drill resources are deleted.
