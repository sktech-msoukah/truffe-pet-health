# 007 – Grants and environment reported by wave 3 (input for T027 and T029)

Collected by the orchestrator from the T017–T022 hand-backs. These are the developers' claims: T027 must verify each against the code (grep the SDK commands actually sent) and grant only what is used; T029 reconciles with the boundary. Rulings R-01..R-17 in `orchestrator-notes.md` are binding.

## api-imports (new, 1,024 MB, 15 s)

- DynamoDB main table: GetItem, BatchGetItem, Query (table, GSI1, LSI1, LSI2), PutItem, UpdateItem, TransactWriteItems, BatchWriteItem (discard deletes children). Confirm runs the 003/005/006 writers in-process (PET META, IDENT, PASSPORT#, REC#, UserCounters, CONTACT#, RSER#, OCC#, NOTIF, CONFIG#app read, USER#/PROFILE read) and T020's reminder decisions (createBoosterSeries, createSeries, createDoseSeries, editOccurrence).
- S3 documents bucket: `s3:ListBucket` with prefix condition `uploads/<sub>/imports/*` (submit missing-upload listing, R-06); `s3:DeleteObject` on `uploads/*/imports/*` and `imports/*` (discard); `s3:GetObject` on `imports/*` and `vault/*/pages/*` (presigned page URLs; check the clean-only read gate lets `imports/*` through). Presigned POST for browser uploads is signed by this role on `uploads/*/imports/*` (match the 006 upload pattern: the role needs `s3:PutObject` on that prefix for the presigned POST to be valid, with the 006 tag/condition guards).
- Lambda: `lambda:InvokeFunction` on `truffe-pet-health-<env>-import-worker` (trigger) and on `truffe-pet-health-<env>-doc-processor` (`InvocationType: Event`, `{ kind: 'import-originals' }`).
- SSM: `ssm:GetParameter` on `/truffe-pet-health/dev/imports/extractor-mode` (dev only) and the cursor HMAC key `/truffe-pet-health/<env>/api/cursor-hmac-key`.
- **No `bedrock:*`.**
- Env: `MAIN_TABLE_NAME`, `DOCUMENTS_BUCKET`, `ENV_NAME`/`APP_ENV`, `IMPORT_WORKER_FUNCTION_NAME`, `DOC_PROCESSOR_FUNCTION_NAME`, `EXTRACTOR_MODE_PARAMETER` (dev), `IMPORTS_MONTHLY_QUOTA` (20; dev 500), `AI_DEFAULT_MODEL_ID` (`eu.amazon.nova-lite-v1:0`), `AI_CONFIG_VERSION` (hash of the `ai` config block), `AI_ALLOWED_MODELS` (R-10).
- Routes: 14 on the JWT authorizer; `POST /v1/imports` throttle rate 2 / burst 5.

## import-worker (new, 512 MB, 900 s)

- DynamoDB main table: GetItem, Query (table, GSI1 chip lookup, LSI1 contacts, LSI2 record candidates), PutItem, UpdateItem, BatchWriteItem, TransactWriteItems (notification writer: Put NOTIF + Update COUNTERS). Writes IMPORT# META/FILE#/PAGE#/PROP#, USER#/QUOTA#, AISPEND#. Reads PET#/META, PET#/IDENT, USER#/PROFILE.
- S3 documents bucket: `s3:GetObject` on `imports/*` and `vault/*/pages/*`. No PutObject.
- Lambda: `lambda:InvokeFunction` on itself (continuation).
- Bedrock: `bedrock:InvokeModel` on the 3 `eu.` inference profiles and the EU foundation-model ARNs with the `bedrock:InferenceProfileArn` condition, exactly as T006 (`iam-precheck.md`).
- Email only when a sender is configured (SES stays OFF, OQ-1): `cognito-idp:AdminGetUser`, `ses:SendEmail`, `ssm:GetParameters` on the messaging parameters. Do not add these while no sender is set.
- Async config: retry 2, max event age 6 h, on-failure `imports-failed`.
- Env: `MAIN_TABLE_NAME`, `DOCUMENTS_BUCKET`, `IMPORT_WORKER_FUNCTION_NAME`, `AI_ALLOWED_MODELS`, `AI_SPEND_GUARD_MICRO_USD` (250000 dev), `IMPORT_PAGE_CONCURRENCY` (2 dev, 3 prod), `ENV_NAME`, `EXTRACTOR_MODE_PARAMETER` (dev, read via SSM → `ssm:GetParameter`), POWERTOOLS_*; `WEB_BASE_URL`. No reserved concurrency (account limit 10).

## doc-processor (changed)

- Imports branch (T014): writes `imports/*` (only doc-processor may `PutObject` there, R-06), invokes import-worker (Event).
- Originals branch (T021): DynamoDB GetItem (META, FILE#, DOC#, PROFILE, CONFIG#app), Query (`IMPORT#` partition), UpdateItem (META originalsJob, COUNTERS, REC# docLinkCount, DOC#), PutItem (DOC#, PetDocumentLink, RecordDocumentLink), ConditionCheck (pet META), TransactWriteItems; notification writes. S3: GetObject + DeleteObject on `imports/*`; PutObject + PutObjectTagging (`scan-status=clean`) on `vault/*`; DeleteObject on `uploads/*/imports/*` and `vault/*`.
- Invocable by api-imports (Event): async config retry 2, max event age 6 h, on-failure `imports-failed`.

## Other roles

- `api-reminders` (dashboard, T022): Query on GSI1 for the `IMPORT#` prefix (likely already granted; assert it).
- `account-purge` worker: `s3:ListBucketVersions` / `s3:DeleteObjectVersion` on `imports/*` and `uploads/*/imports/*` (new prefixes), DynamoDB Query GSI1 + BatchWrite on `IMPORT#` (existing unit).
- `export-worker`: nothing new.
- Rule `scan-completed-imports` → doc-processor (retry 2 / 1 h, DLQ `imports-failed`).
