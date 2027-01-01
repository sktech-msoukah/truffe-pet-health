# Restore drill, dev (011 T043, LA-07, CL-21, NFR-007, CD-4)

Date: 2027-01-01 (about 15:30 UTC). Account 704031302855, eu-west-1, dev only. Script: `tools/drill/restore-drill.ts` (unit test `tools/drill/restore-drill.test.ts`, 17 tests pass). Run once, profile `AdministratorAccess-704031302855`.

**Verdict: DynamoDB part PASS. S3 version-restore part NOT DONE (blocked by a KMS explicit deny). The drill overall is PARTIAL: T043 needs a follow-up decision for the S3 step.**

## Method

CreateBackup of `truffe-pet-health-dev-main`, RestoreTableFromBackup to `truffe-pet-health-dev-restore-drill-<yyyymmddHHMMSS>` with `BillingModeOverride: PAY_PER_REQUEST`, item count and sample comparison, then deletion of the restored table and the backup. PITR is disabled on the dev main table (checked first), so the on-demand backup path of runbook section 4.1 is the only one. PITR was not enabled.

## Timings

| Step | Time |
|---|---|
| CreateBackup call plus wait for AVAILABLE | 0.3 s |
| RestoreTableFromBackup to ACTIVE | 212.0 s (3 min 32 s) |
| Compare (2 full consistent scans, 12 samples) | 0.7 s |
| S3 drill | 0.8 s (failed at the first put, see below) |
| Cleanup (delete table, wait for gone, delete backup, S3 versions) | 10.5 s |

Backup to usable restored table: 212 s for 405 items. The time is dominated by fixed restore overhead, not data size; it will grow with table size but the dev figure is far inside the RTO of 8 h.

## Item counts

| Table | Items |
|---|---|
| Source `truffe-pet-health-dev-main` at compare time | 398 |
| Restored table | 405 |

The restored table (snapshot at backup time) holds 7 more items than the live source 4 minutes later. The dev table is live (TTL expiry and test cleanup delete items), so this drift is expected, not a restore defect. All 12 sampled keys exist in both.

## Sample checksums (SHA-256 of canonical attributes, first 16 hex chars; identifiers and values not shown)

| Key family | Source | Restored | Match |
|---|---|---|---|
| USER / PROFILE | bbcf739d85f6566c | bbcf739d85f6566c | yes |
| IMPORT / META | 96fcf7dc5a11fcc2 | 96fcf7dc5a11fcc2 | yes |
| AISPEND / TOTAL | d47c98fc069939fe | d47c98fc069939fe | yes |
| IMPORT / PAGE | a9e206701ccdefa6 | a9e206701ccdefa6 | yes |
| IMPORT / PAGE | f40d94398c164d86 | f40d94398c164d86 | yes |
| IMPORT / META | c00d8ad2c678b22f | c00d8ad2c678b22f | yes |
| IMPORT / PROP | 2ff31c63bfa4ba0d | 2ff31c63bfa4ba0d | yes |
| IMPORT / PROP | d374f140428911af | d374f140428911af | yes |
| PET / META | 8ee83618589e1719 | 8ee83618589e1719 | yes |
| PET / REC | 1bd2dde59138a149 | 1bd2dde59138a149 | yes |
| RULES / VERIFY | 4e42bb27e4b15cf7 | 4e42bb27e4b15cf7 | yes |
| USER / CONSENT | b10c8b96a663a388 | b10c8b96a663a388 | yes |

12 of 12 match (PROFILE and a pet META included, as CL-21 asks).

## S3 version restore: not performed

The first `PutObject` to `drill/` in `truffe-pet-health-dev-documents-704031302855` failed:

`AccessDenied: ... assumed-role/AWSReservedSSO_AdministratorAccess_.../msoukah is not authorized to perform: kms:GenerateDataKey on resource: arn:aws:kms:eu-west-1:704031302855:key/91fdc27f-... with an explicit deny in a resource-based policy.`

The documents key policy explicitly denies the AdministratorAccess SSO role (a deliberate control, so the maintainer cannot read or write user documents). No workaround was tried (no policy or key change, by rule). Consequence: the delete-marker and noncurrent-version restore steps (runbook section 6) were not exercised, so they remain untested. Options for the owner: accept (the mechanism is standard S3 versioning and the bucket has versioning on), or run the S3 steps with an identity the key policy allows, or decide which role should do documents restores. Nothing was written to the bucket.

## Cleanup proof

- `aws dynamodb describe-table` on the drill table: `ResourceNotFoundException` (the script also waited for this before reporting `tableDeleted: true`).
- `aws dynamodb list-tables`: only `truffe-pet-health-dev-audit` and `truffe-pet-health-dev-main` remain.
- `aws dynamodb list-backups --table-name truffe-pet-health-dev-main`: empty.
- `aws s3api list-object-versions --bucket ...-dev-documents-704031302855 --prefix drill/`: no versions, no delete markers.
- Source table was only read and snapshotted; the backup was deleted.

## RPO and RTO

- **RTO (dev, measured)**: 212 s from backup AVAILABLE to an ACTIVE restored table, plus minutes to compare and swap by the owner; well inside the 8 h target (NFR-007). Prod will be larger; the section 4.1/4.2 timing should be re-measured at the prod drill (OA-12).
- **RPO**: dev has no PITR and no scheduled backup, so the RPO is "since the last manual backup". Prod has PITR (35 days, about 5 minutes RPO, per runbook section 2); that was not exercised here (dev PITR is off and CD-9 keeps settings unchanged).

## Runbook `docs/runbooks/restore.md` corrections

1. Section 6 says "the admin policy has it" for `kms:Decrypt` and `kms:GenerateDataKey`. Wrong for the documents key: its resource policy explicitly denies the AdministratorAccess SSO role, so S3 version restores in the documents bucket fail for it. Fixed in the runbook (warning added); the right restoring identity is still to be decided by the owner.
2. Section 8 says the drill takes a backup, restores, checks and deletes, "section 6 on one test object". Add that the S3 step cannot be done with the admin SSO role (same cause).
3. Section 4.1 is otherwise accurate: the restore command, PAY_PER_REQUEST override, and delete worked as written. The restore of 405 items took about 3.5 min, useful as a reference.
