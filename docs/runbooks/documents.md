# Runbook: documents vault (feature 006)

Requirements: US-042, US-043, FR-114, FR-115, FR-116, FR-117, FR-118, FR-120, FR-055, CL-04, CL-08, NFR-009, NFR-012, NFR-034 (plan D3, D5, D9, D25). Executor: technical-writer (T033). Security findings cited: M-1, M-2, R-3, R-13, R-16.

This runbook covers the operator tasks for the document vault:

1. Change the storage quota (section 1).
2. Read the `DocumentProcessed` outcomes (section 2).
3. Handle a document stuck in `processing` (section 3).
4. Resume or finish a deletion (section 4).
5. Recount a user's usage (section 5).
6. Know when the scanner skips a vault write (section 6).
7. Handle rendition failures and the 75 s render budget (section 7).
8. Handle the account Lambda concurrency limit (section 8).
9. Patch the document-parsing packages (section 9).

Commands use the AWS CLI with region `eu-west-1`. Replace the placeholders: `<maintainer-profile>` (your profile that assumes the maintainer role, with MFA), `<sub>` (the user's id), `<docId>` (the document id), `<petId>`. Never paste a real user id, document id, email or key into a ticket, chat or log. Use the placeholders in the commands below.

**Commands in this runbook are read-only unless marked `WRITE`.** Every `WRITE` command targets the dev table only. Prod changes follow the owner approval steps in the sections below.

## Resource names

| Item | Name pattern (`<env>` = `dev` or `prod`) |
|---|---|
| Main table | `truffe-pet-health-<env>-main` |
| Doc processor Lambda | `truffe-pet-health-<env>-doc-processor` |
| Doc processor log group | `/aws/lambda/truffe-pet-health-<env>-doc-processor` |
| Malware scanner Lambda | `truffe-pet-health-<env>-av-scanner` |
| Scanner log group | `/aws/lambda/truffe-pet-health-<env>-av-scanner` |
| Documents bucket | `truffe-pet-health-<env>-documents` (versioned, prefixes `uploads/`, `vault/`, `photos/`) |
| Failed-messages queue | `truffe-pet-health-<env>-pets-failed` (SQS, no consumer, 14 days retention) |
| Pet purge state machine | `truffe-pet-health-<env>-pet-purge` |

Key layout in the main table (all under the user partition `USER#<sub>`):

| Item | Key | Notes |
|---|---|---|
| Document | `PK = USER#<sub>`, `SK = DOC#<docId>` | Status, size, pages, `processingStartedAt`, `deleteStep`, `petIds` |
| Usage counters | `PK = USER#<sub>`, `SK = COUNTERS` | `storageBytesUsed` and `documents` |
| App limits | `PK = CONFIG#app`, `SK = CURRENT` | `storageQuotaBytes` and the pet limits |

Document statuses: `pending_upload`, `processing`, `available`, `rejected`, `deleting`. The app also shows `processing_failed`. That state is derived when the read happens. It is never stored.

## 1. Change the storage quota

### 1.1 What the quota is

The quota is the per-account limit on document storage, in bytes. It lives on `CONFIG#app` / `CURRENT` as `storageQuotaBytes`. The default is **524,288,000 bytes** (500 MiB, CL-08). The code uses the default when the attribute is missing or is not a positive whole number. A bad value falls back to the default without an error, so check the value after you write it.

The quota check runs in two places:

- **Upload request** (`api-documents`): refuses an upload when used bytes plus the new file would pass the quota.
- **Doc processor commit**: refuses a file when the stored size would pass the quota. The document then becomes `rejected` with reason `quota_exceeded`.

The app caches the value for **60 seconds** per Lambda container. A refusal always reads the value again without the cache first. So a raised quota works for a user who was just refused, and a lowered quota blocks new files at once.

Lowering the quota does **not** delete files. It only blocks new uploads.

### 1.2 Read the current value (read-only)

```bash
aws dynamodb get-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"CONFIG#app"},"SK":{"S":"CURRENT"}}' \
  --consistent-read --query 'Item.{storageQuotaBytes:storageQuotaBytes.N}'
```

**Expected**: the value in bytes, or an empty output when the attribute is missing (the default 524288000 applies). Use the same command with `prod` to read prod. Reading prod is read-only and allowed.

### 1.3 Change the quota (WRITE, dev only)

`WRITE`: this changes the dev table. The example sets 1 GiB in dev.

```bash
aws dynamodb update-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"CONFIG#app"},"SK":{"S":"CURRENT"}}' \
  --update-expression "SET storageQuotaBytes = :v" \
  --expression-attribute-values '{":v":{"N":"1073741824"}}'
```

Write one attribute at a time. Only positive whole numbers are valid. Do not write a decimal or a negative value.

For prod, the operator role may update `CONFIG#app` keys (the same rule as the pet limits in the pets runbook, section 4.2). Get the owner's written approval first. Record the old value, the new value, the time and who made the change.

### 1.4 Verify

1. Run section 1.2 again. The new number must show.
2. Wait at least **60 seconds**. Then check the upload path in dev as a test user, or check the `DocumentProcessed` logs (section 2) for `quota_exceeded`.

### 1.5 Roll back

Run section 1.3 again with the old value. The change takes effect within 60 seconds.

## 2. Read the `DocumentProcessed` outcomes

### 2.1 Where the log lines are

Every document the doc processor handles writes one log line with the message `DocumentProcessed`. The log group is `/aws/lambda/truffe-pet-health-<env>-doc-processor`.

The line carries these fields: `outcome`, `docId`, `pages` (when known), `sizeBytes` (when known) and `durationMs`. The logs never hold a title, a note, a file name, a key or a URL (CL-21).

### 2.2 Find the lines (read-only)

This command reads the last hour of log lines in dev. Change `--start-time` to widen the window.

```bash
START=$(( ($(date +%s) - 3600) * 1000 ))
aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-doc-processor \
  --start-time "$START" \
  --filter-pattern '"DocumentProcessed"' \
  --query 'events[].message' --output text
```

To look at one document, add its id to the filter, for example `--filter-pattern '"<docId>"'`. The id is in the log line, so use only the placeholder in your notes.

### 2.3 Outcome values

| Outcome | Meaning | What to do |
|---|---|---|
| `available` | The document is stored and shown to the user. | Nothing. |
| `infected` | The scanner found malware. The user is told. | Nothing. The file is removed. |
| `scan_error` | The scanner could not finish. The user is told. | Ask the user to upload again. If many appear, check the scanner logs (section 6). |
| `unsupported_format` | The bytes are not a supported type. | Nothing. Normal rejection. |
| `empty_file` | The file has no bytes. | Nothing. Normal rejection. |
| `corrupted` | The file could not be read. This includes the 75 s render budget (section 7). | Check section 7 if many appear. |
| `password_protected` | The PDF needs a password. | Nothing. Normal rejection. |
| `too_many_pages` | The PDF has more than 20 pages. | Nothing. Normal rejection. |
| `image_too_large` | The image has more than 50 million pixels. | Nothing. Normal rejection. |
| `quota_exceeded` | The file would pass the user's quota. | Check the quota (section 1) only if many users hit it. |
| `pet_unavailable` | The pet was deleted or is being deleted before the commit. | Nothing. |
| `gone` | The document was removed before processing finished. | Nothing. |
| `duplicate` | The same scan event came twice. The first result stands. | Nothing. |

Other log lines in the same group help with failures:

- `DocProcessorFailed` (errors, with the error name and code only). An infrastructure fault. Lambda retries it.
- `DocumentInProgress` (warning). Another attempt owns the document. Lambda retries it later.
- `DocumentCleanupFailed` (warning, with a count only). A vault delete failed. The account purge removes the leftovers.
- `DocumentStagingVersionMissing` (warning). The scan event had no version id.

## 3. A document stuck in `processing`

### 3.1 How processing takes over

A document in `processing` belongs to one attempt. Each attempt sets `processingStartedAt`. Every write of that attempt checks that value (a fence), so an old attempt cannot write over a newer one.

The timings are:

| Time since `processingStartedAt` | What happens |
|---|---|
| Under **150 s** | A retry waits. The first attempt may still be running (the function limit is 120 s). |
| After **150 s** | The next attempt takes the document over (`PROCESSING_TAKEOVER_AFTER_MS`). |
| About **+1 min** and **+3 min** after a fast failure | Lambda's async retries run (2 retries). |
| After the last retry | The event goes to `pets-failed` (section 3.4). |
| After **15 min** | The app shows the document as `processing_failed`. This is derived at read time, never stored. |

A `processing_failed` document can be deleted at once. The user does that from the app.

### 3.2 Check the document (read-only)

```bash
aws dynamodb get-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"USER#<sub>"},"SK":{"S":"DOC#<docId>"}}' \
  --consistent-read \
  --projection-expression "#s, #v, processingStartedAt, #u" \
  --expression-attribute-names '{"#s":"status","#v":"version","#u":"updatedAt"}'
```

**Read the result:**

- `status` is `processing` and `processingStartedAt` is less than 150 s old: wait. Do nothing.
- `status` is `processing` and `processingStartedAt` is more than 150 s old, and the doc processor logs show no new attempt: Lambda may have stopped retrying. Check the logs (section 2.2) and the `pets-failed` queue (section 3.4).
- `status` is `processing` and `processingStartedAt` is more than 15 min old: the app shows `processing_failed`. The user deletes the document from the app and uploads it again.

### 3.3 What you must not do

- **Do not edit `status` by hand**, in dev or prod. A hand edit skips the fence and the counters, and it can leave vault files that no item points to.
- **Do not delete the `DOC#` item by hand.** The usage counters would drift (section 5).
- Ask the user to delete the document from the app. That path also clears the vault files and the counters.

### 3.4 Triage the `pets-failed` messages

Document failures reach `pets-failed` after the Lambda retries run out. The queue has no consumer. Use the read steps in the pets runbook, section 3.2 (receive with a visibility timeout, then read). Do not delete a message until you have written down its id and decided what to do.

A document message holds the document ids and the failure. The body can hold the event with the staging key, and the key includes the user's id. Treat the body as personal data. Do not copy it into a ticket.

There is no replay for these messages. The fix is for the user to upload the file again. Keep the message for the owner's review until then. Delete it only after the user has been told or the owner accepts the loss.

## 4. Resume or finish a deletion

### 4.1 How a deletion runs

A user delete (`DELETE` on the document from the app) runs in four steps:

1. The document moves to `deleting`. Its pet links are removed in the same write. The `deleteStep` attribute is `links`.
2. Every link pair is removed. `deleteStep` becomes `objects`.
3. Every vault file and staging file of the document is deleted. `deleteStep` becomes `item`.
4. The `DOC#` item is deleted and the usage counters go down by its size and by one document.

The API stops starting new steps after about **20 seconds**. It then answers `503` with `retry-after: 2`. A retry resumes at `deleteStep`. A retry on a `deleting` document does not need an `If-Match` header.

### 4.2 Check the state (read-only)

```bash
aws dynamodb get-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"USER#<sub>"},"SK":{"S":"DOC#<docId>"}}' \
  --consistent-read \
  --projection-expression "#s, deleteStep, #v" \
  --expression-attribute-names '{"#s":"status","#v":"version"}'
```

**Expected**: `status` `deleting` with `deleteStep` `links`, `objects` or `item`, or an empty output when the delete finished (the item is gone).

### 4.3 Resume a stuck user delete

The user (or support, through the app) sends the delete again for the same document. The API resumes at `deleteStep`. No operator write is needed. If the answer stays `503`, wait and retry. A repeated `503` for more than a few minutes is a bug: check the API logs and report it to the developer with the time, not the document id.

### 4.4 Finish a deletion that belongs to a pet purge (R-13)

When a pet is deleted, the `documents` unit of the purge removes the pet's documents. It has a second pass (R-13). The second pass finds documents that are `deleting` and whose `petIds` include the pet, and finishes them. So a user delete that stopped after step 1 is finished by the pet purge.

To run that second pass, check the pet purge first. Use section 2 of the pets runbook:

```bash
aws stepfunctions describe-execution --profile <maintainer-profile> --region eu-west-1 \
  --execution-arn arn:aws:states:eu-west-1:<AWS_ACCOUNT_ID>:execution:truffe-pet-health-dev-pet-purge:<petId>
```

If the execution failed, a redrive re-runs the step. The redrive is a write:

`WRITE` (dev only):

```bash
aws stepfunctions redrive-execution --profile <maintainer-profile> --region eu-west-1 \
  --execution-arn arn:aws:states:eu-west-1:<AWS_ACCOUNT_ID>:execution:truffe-pet-health-dev-pet-purge:<petId>
```

Redrive is available for 14 days after the execution ends. Check the outcome with section 4.2 again. The `DOC#` item should be gone. For prod, the same redrive is an owner decision, run through the pets runbook, section 2.3.

### 4.5 What not to do

- Do not delete `DOC#`, `PDOC#` or `LINK#` items by hand. The counters and the vault files would drift.
- Do not start a new pet purge in prod (the operator role is denied it). Use the redrive in section 4.4.

## 5. Recount a user's usage

### 5.1 The rule

A user's usage is the sum of `sizeBytes` over the user's **`available`** documents. The `COUNTERS` item keeps a running total in `storageBytesUsed`, and a count in `documents`. Both values should match the sum and the count of the `available` items.

The counter is eventually consistent. A small, short-lived difference is normal while a commit or a delete finishes. Recheck after 30 seconds with a consistent read. A difference that stays is drift. Report drift to the developer. Do not change the counter by hand.

### 5.2 Sum the available documents (read-only)

Query the user's documents with the `DOC#` prefix, keep the `available` ones, and read their sizes:

```bash
aws dynamodb query --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key-condition-expression "PK = :pk AND begins_with(SK, :doc)" \
  --filter-expression "#s = :av" \
  --expression-attribute-names '{"#s":"status"}' \
  --expression-attribute-values '{":pk":{"S":"USER#<sub>"},":doc":{"S":"DOC#"},":av":{"S":"available"}}' \
  --projection-expression "sizeBytes" \
  --query 'Items[].sizeBytes.N' --output text
```

The output is a list of sizes in bytes, separated by tabs. Add them up and count the list. In Git Bash, this adds them in one step:

```bash
... --output text | tr '\t' '\n' | awk 'NF { total += $1; n += 1 } END { print "documents=" n, "bytes=" total }'
```

The CLI pages through the results by default. If the vault is large, check the count with `--select COUNT` on the same key condition.

### 5.3 Read the counters (read-only)

```bash
aws dynamodb get-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"USER#<sub>"},"SK":{"S":"COUNTERS"}}' \
  --consistent-read \
  --projection-expression "#b, #d" \
  --expression-attribute-names '{"#b":"storageBytesUsed","#d":"documents"}'
```

### 5.4 Compare

| Check | Good | Bad |
|---|---|---|
| `storageBytesUsed` equals the sum in 5.2 | Equal | Different after 30 s and a consistent read |
| `documents` equals the count in 5.2 | Equal | Different after 30 s and a consistent read |

If the numbers differ, collect the user's id (placeholder in notes), the two numbers and the time. Send them to the developer. The fix is a code path or a one-off script decided by the owner. Do not write the counter by hand in prod.

## 6. The scanner skips its own vault writes (R-3)

### 6.1 Why the scanner skips some objects

The malware scanner runs on every object created in `uploads/` and `vault/`. The doc processor writes vault files (originals, page renditions and thumbnails) in one `PutObject` each. The same call tags them `scan-status=clean`.

When the scanner sees an object that already has a `scan-status` tag, it skips it. It logs `AV scan skipped: object already has scan-status`. This stops a loop, where the scanner would scan its own output again. The skip is part of the design (R-3).

The bucket policy allows the doc processor to write `scan-status` tags only under `photos/` and `vault/`. The doc processor cannot write a clean tag under `uploads/`. This is the `DOC_PROCESSOR_WRITE_PREFIXES` list in `infra/lib/constructs/malware-scan.ts`.

### 6.2 What is normal

- Many `AV scan skipped` lines for `vault/` and `photos/` keys. This is expected. Each vault write creates one skipped event.
- A few `AV scan skipped` lines for `uploads/` keys. This happens when an upload is already tagged.

### 6.3 Check the scanner (read-only)

```bash
START=$(( ($(date +%s) - 3600) * 1000 ))
aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-av-scanner \
  --start-time "$START" \
  --filter-pattern '"AV scan skipped"' \
  --query 'events[].message' --output text
```

### 6.4 When to escalate

Escalate to the developer if:

- The scanner scans an object under `vault/` (a `clean` or `infected` result for a vault key). That means the skip rule is broken, or the bucket policy changed.
- The doc processor gets an `AccessDenied` while writing a vault object. Check the bucket policy and the write prefixes first, then report.

Do not change the bucket policy or the scanner from this runbook. Those changes go through the infrastructure owner (IAM and CDK).

## 7. Rendition failures and the 75 s render budget

### 7.1 What the doc processor does

For a PDF, the doc processor renders each page to an image. The longest edge is 1,600 px. It also makes a 256 px thumbnail from page 1. For an image, it removes metadata and makes a page and a thumbnail. The function has 2,048 MB of memory and a 120 s timeout.

Limits (the user sees a clear rejection):

| Limit | Value | Outcome when exceeded |
|---|---|---|
| File size | 10 MiB | Refused at upload |
| PDF pages | 20 | `too_many_pages` |
| Image pixels | 50 million | `image_too_large` |
| Render time | 75 s | `corrupted` (see 7.2) |

### 7.2 The 75 s render budget (M-2)

A crafted PDF within the size limits can still be expensive to render. The render checks the time before each page. When more than **75 seconds** have passed, it stops and rejects the document as `corrupted`. It does not retry. Without the budget, the function would hit the 120 s timeout and then retry twice.

The log line is `DocumentRenderBudgetExceeded`, with the document id only.

The rejection uses the existing reason `corrupted`. A separate "too complex" reason is still open (FU6-02). So the user sees the same text as for a broken file.

### 7.3 Check the rejections (read-only)

```bash
START=$(( ($(date +%s) - 86400) * 1000 ))
aws logs filter-log-events --profile <maintainer-profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-doc-processor \
  --start-time "$START" \
  --filter-pattern '"DocumentRenderBudgetExceeded"' \
  --query 'events[].message' --output text
```

**Read the result.** One or two lines is normal for a damaged file. Many lines in a day means heavy files are being sent. Tell the owner. Ask whether the 75 s budget or the 20-page limit should change.

### 7.4 Other rendition failures

Check `DocProcessorFailed` (section 2.3). Its error code is an AWS or runtime code, never a file name. A rise in these lines after a deploy is a bug. Report it with the time and the code. Do not retry the document by hand. Ask the user to upload it again.

### 7.5 Change the budget

The 75 s budget is a constant in `services/api/src/doc-processor/vault.ts`. It must stay below the 120 s function timeout. A change needs a code change, a review and a deploy. It is not a runbook action.

## 8. The account Lambda concurrency limit (FU6-05)

### 8.1 The problem

The AWS account allows **10 concurrent Lambda executions**. Dev and prod share it, and about 53 functions run in it. AWS keeps at least 10 executions unreserved. So with a limit of 10, nothing can be reserved for the doc processor. A burst of document work can slow down the other functions, and the other way round (review M-2, R-16).

### 8.2 Read the limit (read-only)

```bash
aws lambda get-account-settings --profile <maintainer-profile> --region eu-west-1 \
  --query 'AccountLimit.{ConcurrentExecutions:ConcurrentExecutions,UnreservedConcurrentExecutions:UnreservedConcurrentExecutions}'
```

**Expected**: `ConcurrentExecutions` of `10` until the quota is raised.

Read the quota value (read-only):

```bash
aws service-quotas get-service-quota --profile <maintainer-profile> --region eu-west-1 \
  --service-code lambda --quota-code L-B99A9384 --query 'Quota.Value'
```

If the quota code is rejected, list the Lambda quotas with `aws service-quotas list-service-quotas --service-code lambda` and look for "Concurrent executions".

### 8.3 Steps (owner action)

1. **Owner**: request a quota increase for **Concurrent executions** in the AWS Service Quotas console, in `eu-west-1`. Use the value in the plan (dev 5 and prod 20 are reserved for the doc processor, so the limit must be higher than 10 plus those values).
2. **Owner**: wait for the approval. Run section 8.2 to confirm the new value.
3. **Developer**: add reserved concurrency to the `doc-processor` function in CDK (`infra/lib/constructs/pets.ts`), with dev 5 and prod 20. This is a code change and a normal deploy. Do not reserve it with the CLI in prod.

Until step 3 is done, the doc processor shares the account pool with everything else.

### 8.4 What is not added yet

No throttle alarm exists yet (FU6-06). A throttle alarm costs about USD 0.10 a month. The owner decides on it.

## 9. Patch the document-parsing packages (M-1)

### 9.1 The rule

**Patch `pdfjs-dist`, `@napi-rs/canvas`, `sharp` and `heic-decode` within 7 days of a security advisory (Dependabot group `document-parsing-security`).**

These packages parse files that users upload. A flaw in them can be reached by any user. So they get their own Dependabot group, which opens security-update pull requests as they come in (`.github/dependabot.yml`).

### 9.2 How to act on it

1. Find the pull request. Filter the pull requests by the Dependabot author and the title with the package name.
2. Read the advisory and the changelog of the new version. Check that the change does not affect the doc processor. Check the native bundle note below.
3. Wait for CI to pass. The `ci.yml` checks include the bundle check for the doc processor. The native `@napi-rs/canvas` binary for linux-arm64 and the `pdfjs-dist` files must stay in the bundle.
4. Merge to `main`. The dev deploy runs on its own (OIDC).
5. Test one PDF and one image in dev. Upload a small PDF and a small photo, and check that both reach `available`.
6. Ask the owner to approve the prod deploy. Prod deploys by tag with approval.
7. Record the advisory id, the package, the version, the dates and the pull request in the change log.

### 9.3 Deadline

Count 7 days from the date the advisory is published, or from the date the Dependabot alert opened, whichever is earlier. If the patch cannot land in 7 days, tell the owner in writing. Give the reason and the date for the patch.

## 10. Common pitfalls

- **The quota change does not show up at once.** The cache is 60 seconds per container. Wait, then read again.
- **A bad quota value is ignored.** Only positive whole numbers are used. Read the value back after each write.
- **A user says "processing" for many minutes.** Check section 3.2 first. Under 15 minutes is normal for a slow file.
- **`corrupted` appears for a valid large PDF.** It may be the 75 s budget. Check section 7.3.
- **The scanner logs many skipped lines.** That is expected for `vault/` and `photos/` (section 6.2).
- **A counter is off by one file.** Wait 30 seconds and recheck with a consistent read. Report drift that stays.
- **A redrive or a restart runs in prod.** Redrive is allowed in prod with owner approval. A new start is dev only.
- **`pets-failed` empties itself.** It does not. Messages stay for 14 days unless you delete them.

## 11. Open items

- **FU6-02:** a dedicated "too complex" rejection reason for the 75 s budget. Until it exists, the user sees `corrupted`.
- **FU6-05:** the Lambda concurrency quota and reserved concurrency (section 8). Owner action first.
- **FU6-06:** a throttle alarm (cost gate, about USD 0.10 a month). Owner decision.
- **FU6-08:** a reconciler for documents stuck in `deleting` outside a pet purge. Until it exists, the user resumes the delete from the app (section 4.3).
- **FU6-09:** the `document_rejected` notification title is kept for 13 months. Owner decision.
- **M-1 design risk:** the untrusted-file parser holds the "write clean" right on `vault/`. An ADR for the doc processor isolation is planned (FU6-04, slice 011). Until then, section 9 is the control.

## Related

- [`docs/runbooks/pets.md`](pets.md): the pet purge, the `pets-failed` triage and the pet limits.
- [`docs/runbooks/platform-foundation.md`](platform-foundation.md): the account setup, the first deploy and the rollback procedure.
- [`iam/README.md`](../../iam/README.md): the operator role and its policy.
- [`specs/006-documents-vet-contacts/plan.md`](../../specs/006-documents-vet-contacts/plan.md) and [`data-model.md`](../../specs/006-documents-vet-contacts/data-model.md): the design this runbook follows.
