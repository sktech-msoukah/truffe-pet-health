# Restore drill (011 T043, LA-07, CL-21, NFR-007)

Dev only. Run once per 6 months by the orchestrator, after owner approval (CD-4). Runbook: `docs/runbooks/restore.md`.

## What it does

1. `CreateBackup` of `truffe-pet-health-dev-main`, waits for `AVAILABLE`.
2. `RestoreTableFromBackup` to `truffe-pet-health-dev-restore-drill-<yyyymmddHHMMSS>` with `BillingModeOverride: PAY_PER_REQUEST`, waits for `ACTIVE`.
3. Compares item counts (consistent scans) and up to 12 sampled items (PROFILE and META first) by SHA-256 of the canonical attributes. Only truncated hashes and key families are printed, never values.
4. Documents bucket `truffe-pet-health-dev-documents-704031302855`: put, delete (marker), remove the marker, overwrite, copy the old version back, under `drill/` only.
5. `finally`: deletes the restored table (and waits for `ResourceNotFoundException`), the backup, and every version and delete marker of the test object.

## Guards

- Refuses without `--confirm`, outside `eu-west-1`, for any source other than `truffe-pet-health-dev-main`, any name containing `-prod-` or not containing `-dev-`, and a source ARN outside account 704031302855.
- Every wait is bounded to 30 minutes.
- Never writes to the source table (only `CreateBackup`, a non-destructive snapshot).

## Run

```bash
export AWS_PROFILE=AdministratorAccess-704031302855
npx tsx tools/drill/restore-drill.ts --confirm
```

Exit code 0 = pass, 1 = drill failed (cleanup still attempted), 2 = guard refusal. Test: `npx vitest run --root . tools/drill`.
