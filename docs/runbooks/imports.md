# Runbook: AI document import (feature 007)

Requirements: US-045, US-047, US-050, US-067, FR-123, FR-126, FR-133, FR-148, FR-149, FR-196 to FR-199, NFR-003, NFR-008, NFR-012, NFR-016, NFR-017, NFR-026, NFR-027, NFR-029, NFR-031, NFR-034, CL-31, CL-32 (ADR-0019, ADR-0004). Sections 6 and 10 were extended for feature 008 (task T036). Executor: technical-writer (T040, T036).

This runbook covers the operator tasks for the import pipeline:

1. Open and close the dev Bedrock window (section 1).
2. Read the `ImportFinished` and `ImportPageExtracted` outcomes (section 2).
3. Inspect the `imports-failed` queue (section 3).
4. Re-invoke a stuck import (section 4).
5. Release a stuck quota reservation (section 5).
6. Switch the active model (section 6).
7. Check that Bedrock model invocation logging is off (section 7).
8. Check Bedrock model access, including the Anthropic first-use form (section 8).
9. Check the Lambda concurrency quota (section 9).
10. Check the cost (section 10).

Commands use the AWS CLI with region `eu-west-1`. Replace the placeholders: `<profile>` (your AWS profile; use the maintainer profile for reads and the owner profile for writes), `<importId>` (26-character id of the import), `<sub>` (the owner's Cognito id), `<yyyy-mm>` (month, for example `2026-12`). Never paste a real user id, import id, email, file name or key into a ticket, chat or log. Use the placeholders in your notes.

**Commands in this runbook are read-only unless marked `WRITE`.** Every `WRITE` command targets the dev environment. Prod changes follow the owner approval steps in sections 5, 6 and 11.

## Resource names

`<env>` is `dev` or `prod`. The name prefix is `truffe-pet-health-<env>`.

| Item | Name pattern |
|---|---|
| Main table | `truffe-pet-health-<env>-main` |
| Import worker Lambda | `truffe-pet-health-<env>-import-worker` (512 MB, 900 s timeout) |
| Import worker log group | `/aws/lambda/truffe-pet-health-<env>-import-worker` |
| Import API Lambda | `truffe-pet-health-<env>-api-imports` |
| Doc processor Lambda (imports branch) | `truffe-pet-health-<env>-doc-processor` |
| Failed-invocations queue | `truffe-pet-health-<env>-imports-failed` (SQS, no consumer, 14 days retention) |
| Dev extractor-mode parameter | `/truffe-pet-health/dev/imports/extractor-mode` (dev only) |

Key layout in the main table:

| Item | Key | Notes |
|---|---|---|
| Import header | `PK = IMPORT#<importId>`, `SK = META` | `status`, `ownerId`, `quotaMonth`, `quotaReleased`, `quotaCommitted`, `modelId`, `lastProgressAt` |
| Import file | `PK = IMPORT#<importId>`, `SK = FILE#<fileId>` | Per-file state |
| Page checkpoint | `PK = IMPORT#<importId>`, `SK = PAGE#<fileId>#<page3>` | One per extracted page |
| Monthly quota | `PK = USER#<sub>`, `SK = QUOTA#<yyyy-mm>` | `importsCounted` (reserved), `importsCommitted`, `pages` |
| Monthly AI spend | `PK = AISPEND#<yyyy-mm>`, `SK = TOTAL` | `spentMicroUsd`, `pages`, `usd:<modelId>`, `pages:<modelId>` (UTC month) |

Import statuses (`IMPORT_STATUS_VALUES` in `packages/shared/src/api/imports.ts`): `draft`, `queued`, `processing`, `ready_for_review`, `partially_completed`, `failed`, `confirming`, `confirmed`. A discard first sets `status = discarded` (internal, outside the API enum) while its children are deleted (see `repository.ts`, discard step 10). Files inside an import have their own statuses (`uploading`, `checking`, ...). The app also shows `processing_timeout`. That state is derived when the read happens (an import still `queued` or `processing` 20 minutes after its last progress). It is never stored.

## 1. Open and close the dev Bedrock window

### 1.1 What the window does

Dev imports use the fake extractor by default. The extractor mode is the SSM String parameter `/truffe-pet-health/dev/imports/extractor-mode`:

| Value | Meaning |
|---|---|
| `fake` | Default. No Bedrock call, no cost. |
| `bedrock-until:<ISO instant>` | While the instant is in the future, and at most 2 hours ahead when read, new dev imports pin the `amazon-bedrock` processor. Anything else (missing, expired, malformed, too far ahead, read error) means `fake`. |

The API caches the mode for 30 seconds. The worker reads the processor that the import pinned at submit. Prod always uses Bedrock and has no parameter.

**Owner only.** An agent, a test or CI never runs these scripts. Real Bedrock calls cost money. Run the window only for an approved run (CD-2 in `specs/007-ai-import-review/plan.md`).

### 1.2 Open the window

Run from the repository root. The script takes the AWS profile, the duration in minutes (1 to 120, default 60) and the environment (`dev` only).

```bash
tools/imports/open-bedrock-window.sh <profile> 60 dev
```

**Expected**: `Bedrock window OPEN for dev until <ISO instant> (UTC), 60 min from now.`

The caller needs `ssm:PutParameter` on the parameter (the maintainer operator policy `DevBedrockWindowSwitch`, or the admin profile). Git Bash needs no extra setting: the script sets `MSYS_NO_PATHCONV=1` itself.

### 1.3 Close the window early

```bash
tools/imports/close-bedrock-window.sh <profile> dev
```

**Expected**: `Bedrock window CLOSED for dev (/truffe-pet-health/dev/imports/extractor-mode = fake).`

Close the window as soon as the approved run ends. Do not leave it open.

### 1.4 Read the current mode (read-only)

```bash
aws ssm get-parameter --profile <profile> --region eu-west-1 \
  --name /truffe-pet-health/dev/imports/extractor-mode \
  --query 'Parameter.Value' --output text
```

**Expected**: `fake`, or `bedrock-until:<ISO instant>` with an instant in the future.

### 1.5 Verify

1. Run section 1.4. The value must match the state you want.
2. Wait 30 seconds before you start a dev import, because of the API cache.
3. After the run, check section 2 for `processor` and `ImportPageExtracted` lines. A line from a Bedrock page carries the pinned model id.

## 2. Read the `ImportFinished` and `ImportPageExtracted` outcomes

### 2.1 Where the log lines are

Both lines come from the import worker. Log group: `/aws/lambda/truffe-pet-health-<env>-import-worker`.

| Message | Written when | Fields |
|---|---|---|
| `ImportFinished` | The worker finalises an import | `importId`, `status` (`ready_for_review`, `partially_completed` or `failed`), `reason` (when set), `files`, `filesFailed`, `pagesDone`, `pagesFailed`, `proposals`, `continuation`, `durationMs` |
| `ImportPageExtracted` | The worker finishes one page | `importId`, `fileId`, `page`, `outcome` (`done` or `failed`), `attempts`, `failReason` (when failed), `durationMs`, `guard` (true when the spend guard stopped the page) |

The logs never hold extracted values, labels, pet names, S3 keys, presigned URLs, prompts or model output (CL-32, NFR-014).

### 2.2 Logs Insights: import outcomes (read-only)

Find the last hour of finished imports in dev:

```bash
START=$(date -u -d "-1 hour" +%s)
END=$(date -u +%s)
QID=$(aws logs start-query --profile <profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-import-worker \
  --start-time "$START" --end-time "$END" \
  --query-string 'fields @timestamp, importId, status, reason, filesFailed, pagesDone, pagesFailed, proposals, continuation, durationMs | filter message = "ImportFinished" | sort @timestamp desc | limit 50' \
  --query queryId --output text)
aws logs get-query-results --profile <profile> --region eu-west-1 --query-id "$QID"
```

Logs Insights queries are asynchronous. If `get-query-results` returns `"status": "Running"`, run it again after a few seconds.

### 2.3 Logs Insights: page outcomes by reason (read-only)

Use the same `START` and `END`, and replace the query string:

```bash
QID=$(aws logs start-query --profile <profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-import-worker \
  --start-time "$START" --end-time "$END" \
  --query-string 'filter message = "ImportPageExtracted" | stats count(*) as pages by outcome, failReason, guard' \
  --query queryId --output text)
aws logs get-query-results --profile <profile> --region eu-west-1 --query-id "$QID"
```

### 2.4 Outcome values

| Field | Value | Meaning | What to do |
|---|---|---|---|
| `ImportFinished.status` | `ready_for_review` | The user can review the proposals. | Nothing. |
| `ImportFinished.status` | `partially_completed` | Some pages failed. The user can retry or decide. | Nothing, unless many appear (section 2.5). |
| `ImportFinished.status` | `failed` | No page succeeded, or the import failed as a whole. Read `reason`. | Check `reason` and section 2.5. |
| `ImportPageExtracted.outcome` | `done` | The page was read and checkpointed. | Nothing. |
| `ImportPageExtracted.failReason` | `ai_unavailable` | Either the spend guard was reached (`guard = true`) or the model call failed. | If `guard = true`, see section 10. Otherwise see section 9 (throttling) and check the model (section 8). |
| `ImportPageExtracted.failReason` | `ai_invalid_output` | The model answer did not match the schema, or it was too large. | If many appear, check the active model (section 6). |

### 2.5 When many pages fail

1. Check the mode: section 1.4. A `fake` import never calls Bedrock.
2. Check throttling in the free `AWS/Bedrock` metrics (section 10.2) and the concurrency quota (section 9).
3. Check the model access (section 8) and invocation logging (section 7).
4. Open the worker log group (section 2.1) and search one `importId` for the lines around the failure. Use the placeholder in your notes.

## 3. Inspect the `imports-failed` queue

### 3.1 What lands in the queue

The queue has no consumer and no alarm. It receives the asynchronous invocations that Lambda could not complete after the retries:

- `import-worker` (on-failure destination, retry 2, maximum event age 6 hours).
- The `scan-completed-imports` rule (its dead-letter queue, retry 2 for one hour).

The `doc-processor` function keeps its single on-failure destination `pets-failed`. An import invocation of `doc-processor` therefore fails over to `pets-failed`, not to `imports-failed` (ruling R-22, ADR-0019 amendment). Check `pets-failed` for those (see `docs/runbooks/documents.md`).

### 3.2 Count the messages (read-only)

```bash
QURL=$(aws sqs get-queue-url --profile <profile> --region eu-west-1 \
  --queue-name truffe-pet-health-dev-imports-failed --query QueueUrl --output text)
aws sqs get-queue-attributes --profile <profile> --region eu-west-1 --queue-url "$QURL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible \
  --query 'Attributes' --output table
```

**Expected**: `0` for both values when no import is stuck.

### 3.3 Read a message without removing it (read-only)

A visibility timeout of 0 keeps the message visible for the next reader:

```bash
aws sqs receive-message --profile <profile> --region eu-west-1 --queue-url "$QURL" \
  --max-number-of-messages 5 --visibility-timeout 0 --message-attribute-names All \
  --query 'Messages[].Body' --output text
```

The body is the Lambda failure record. Its payload holds the event, `{ "importId": "<importId>", "continuation": <n> }`. Use that `importId` for section 4. Do not paste the body into a ticket: it contains the request context.

### 3.4 Remove messages

Messages expire after 14 days. Do not delete them by hand unless the owner asks for it (permanent deletion is an owner decision). Record the `importId` values first, then leave the messages in place.

## 4. Re-invoke a stuck import

### 4.1 Check that the import is stuck

Read the header (read-only):

```bash
aws dynamodb get-item --profile <profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"IMPORT#<importId>"},"SK":{"S":"META"}}' \
  --consistent-read --query 'Item.{status:status.S,lastProgressAt:lastProgressAt.S,continuation:continuation.N,version:version.N}'
```

An import is stuck when `status` is `queued` or `processing` and `lastProgressAt` is more than 20 minutes old. The app already shows it as `processing_timeout`. A `queued` import with no worker run is stuck too.

Do not re-invoke an import that is `ready_for_review`, `partially_completed`, `failed`, `confirming`, `confirmed` or `discarded`. The worker refuses those.

### 4.2 Re-invoke (WRITE to the import, dev only)

The worker event takes `importId` and an optional `continuation` (default 0, maximum 3). The event schema is strict: send no other key.

```bash
aws lambda invoke --profile <profile> --region eu-west-1 \
  --function-name truffe-pet-health-dev-import-worker \
  --invocation-type Event \
  --cli-binary-format raw-in-base64-out \
  --payload '{"importId":"<importId>"}' \
  .tmp/invoke-import-worker.json
```

**Expected**: `"StatusCode": 202` in the output. The response file `.tmp/invoke-import-worker.json` stays empty for an `Event` invocation.

The claim is a conditional update. A second invocation for the same run is refused (`not_claimed`, reason `lease`) and nothing is written twice, so a repeat invoke is safe.

### 4.3 Verify

1. Wait 1 minute, then run section 4.1 again. `lastProgressAt` must move, and `status` must go to `processing` or to a finished value.
2. Check the worker log group for `ImportWorkerStarted` and then `ImportFinished` (section 2.2).
3. If the status does not move, check the import's `ImportWorkerStopped` or `ImportContinuationFailed` log lines. Do not loop: one manual re-invoke per import is the limit. Then open a ticket for the owner.

### 4.4 Let the user retry

The user can press **Retry** in the app. That calls `POST /v1/imports/{importId}/retry`. It turns a `processing_timeout` or `failed` import into a stored `failed`, releases the reservation and re-queues it. Prefer this path. It needs no operator access.

## 5. Release a stuck quota reservation

### 5.1 How the reservation works

Submitting an import reserves one import in the owner's monthly quota (`importsCounted` on `USER#<sub>` / `QUOTA#<yyyy-mm>`). The worker commits it when the import is finalised as `ready_for_review` or `partially_completed` (`importsCommitted`). When the import is finalised as `failed`, the worker releases it (`importsCounted` minus 1) and sets `quotaReleased = true` on the import header. The release is idempotent through `quotaReleased`.

The month is the owner's time zone month (`quotaMonth` on the header).

### 5.2 Check the header first (read-only)

```bash
aws dynamodb get-item --profile <profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"IMPORT#<importId>"},"SK":{"S":"META"}}' \
  --consistent-read --query 'Item.{status:status.S,quotaMonth:quotaMonth.S,quotaReleased:quotaReleased.BOOL,quotaCommitted:quotaCommitted.BOOL,ownerId:ownerId.S}'
```

A reservation is stuck when the status is `failed` (or derived `processing_timeout`), `quotaReleased` is absent or false, and `quotaCommitted` is absent or false. Use the `ownerId` value as `<sub>`.

Read the counter (read-only):

```bash
aws dynamodb get-item --profile <profile> --region eu-west-1 \
  --table-name truffe-pet-health-dev-main \
  --key '{"PK":{"S":"USER#<sub>"},"SK":{"S":"QUOTA#<yyyy-mm>"}}' \
  --consistent-read --query 'Item.{importsCounted:importsCounted.N,importsCommitted:importsCommitted.N}'
```

### 5.3 Preferred fix: the user retries

Ask the owner of the import to press **Retry** (section 4.4). The retry releases the reservation and re-queues the import through the app. No operator write is needed.

### 5.4 Manual release (WRITE, dev only, owner approval for prod)

Use this only when the user cannot retry and the owner agrees. It decrements the counter by one and marks the header, in one transaction. A failed condition writes nothing.

```bash
aws dynamodb transact-write-items --profile <profile> --region eu-west-1 --transact-items '[
  {"Update":{"TableName":"truffe-pet-health-dev-main",
    "Key":{"PK":{"S":"USER#<sub>"},"SK":{"S":"QUOTA#<yyyy-mm>"}},
    "UpdateExpression":"ADD importsCounted :minus1",
    "ConditionExpression":"importsCounted >= :one",
    "ExpressionAttributeValues":{":minus1":{"N":"-1"},":one":{"N":"1"}}}},
  {"Update":{"TableName":"truffe-pet-health-dev-main",
    "Key":{"PK":{"S":"IMPORT#<importId>"},"SK":{"S":"META"}},
    "UpdateExpression":"SET quotaReleased = :t",
    "ConditionExpression":"#s = :failed AND attribute_not_exists(quotaReleased)",
    "ExpressionAttributeNames":{"#s":"status"},
    "ExpressionAttributeValues":{":t":{"BOOL":true},":failed":{"S":"failed"}}}}
]'
```

**Verify**: run section 5.2 again. `importsCounted` must be one lower, and `quotaReleased` must be `true`. If the transaction is cancelled, do nothing and re-check section 5.2 first.

Never run this command for an import that is still `queued`, `processing` or `ready_for_review`: it would release a reservation that is still in use.

### 5.5 Prod

Prod quota writes need the owner's written approval. Record the import id (placeholder only), the old counter value, the new value, the time and who made the change. Prod limits are in `infra/config/prod.ts` (`monthlyImportQuota: 20`, pending owner confirmation, ruling R-22).

## 6. Switch the active model

### 6.1 Rules

- The active model is `ai.defaultModelId` in `infra/config/dev.ts` (dev) and `infra/config/prod.ts` (prod). The value must also be listed in `AI_ALLOWED_MODELS` in `infra/config/shared.ts`. A model that is not in the list has no IAM permission and is refused.
- A model change is a deploy-config change (NFR-027). It needs no code change.
- **Approval is a repository change, not a button (008, CL-10).** A model is offered in the back office only when `ai.allowedModels` lists it **and** it carries a `benchmark: { reportRef, passedOn }` record in the deploy config. The back office has no "approve" control. Adding the record is a reviewed pull request plus a deploy. `reportRef` is the repository path of the NFR-026 report. A `synthetic: true` record is accepted in dev only; the prod config validator refuses it.
- **Activating** an approved model is a runtime admin action (section 6.5). The deploy default `ai.defaultModelId` stays active until someone saves the AI configuration once.
- **Run the benchmark first** and keep the report with the change. A model must pass every gate in `tools/ai-benchmark/README.md` (NFR-026) before it is added to or activated in `ai.allowedModels`.
- Each import pins its model at submit (`META.modelId`). A change affects new submits only. Imports in progress keep their model.
- Haiku needs the one-time Anthropic first-use form first (section 8).

### 6.2 Run the benchmark

The benchmark uses the real model only with the dev window open (section 1). Build the set and the ground truth as described in `tools/ai-benchmark/README.md`, then:

```bash
# 1. Dry run: fake extractor, no network, cost 0. Checks the set and the ground truth.
npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --dry-run

# 2. Real run (owner only). Open the window first (section 1.2).
npx tsx tools/ai-benchmark/run.ts --docs .tmp/benchmark-set --confirm-cost --max-usd 0.50 --out .tmp/benchmark-report.json

# 3. Close the window (section 1.3).
```

The harness refuses the real run unless `--confirm-cost` is set, the worst-case estimate fits `--max-usd`, and the dev window is open. Attach the report to `docs/quality/<feature>/`. Never commit `.tmp/`.

### 6.3 Change the model

1. **Check the EEA regions first (read-only, SEC-007-01, NFR-017).** Before you activate a model or add it to `AI_ALLOWED_MODELS`, list the destination regions of its `eu.` inference profile:

   ```bash
   MSYS_NO_PATHCONV=1 aws bedrock get-inference-profile --profile <admin> --region eu-west-1 \
     --inference-profile-identifier eu.amazon.nova-lite-v1:0 \
     --query 'models[].modelArn' --output text | tr '\t' '\n' | cut -d: -f4 | sort -u
   ```

   - Every region printed must be in `ai.eeaRegions` (`AI_EEA_REGIONS` in `infra/config/shared.ts`). Today that is `eu-west-1`, `eu-west-3`, `eu-central-1`, `eu-north-1`, `eu-south-1` and `eu-south-2`.
   - If a region is missing, **stop**. A region outside the EEA, such as `eu-west-2` (London) or `eu-central-2` (Zurich), means the model cannot be used. Do not add that region.
   - An EEA region that is not yet in the list needs a change in 4 places, in one pull request: `AI_EEA_REGIONS`, the schema enum `EEA_BEDROCK_REGIONS` (`infra/config/schema.ts`), and the `BedrockEea` statement of both `iam/cdk/app-permissions-boundary-{dev,prod}.json`. After the merge, the owner runs `apply-iam.sh`.
   - Without that change, a request routed to the missing region fails with `AccessDenied`. The role and the boundary allow only the listed regions.
   - Run this check again from time to time: AWS can add destinations to a profile.
2. Edit `ai.defaultModelId` in `infra/config/dev.ts` and, when the owner approves, in `infra/config/prod.ts`. Example value: `eu.amazon.nova-lite-v1:0`, the default for both envs (CD-1).
3. Run `npm run typecheck` and the config tests in the repository. Open a pull request.
4. Merge to `main`. The dev deploy runs automatically (OIDC).
5. Verify on dev: submit one fake import, then check that the new `META.modelId` is the new value (`aws dynamodb get-item` on `IMPORT#<importId>` / `META`, read-only).
6. Prod: the owner runs the prod deploy with `workflow_dispatch` only (the `guard-prod` job, see `docs/runbooks/platform-foundation.md`, section 14). No agent starts a prod deploy.

### 6.4 Roll back

Put the previous `ai.defaultModelId` back in the same file, deploy the same way, and verify `META.modelId` on a new dev submit. Imports already pinned to the new model keep it.

### 6.5 Change the active model, limits and spend cap in the back office (008)

Only an admin (role `admin`, with MFA) can do this. Other staff get 404. Open **Admin > AI configuration**.

1. Read the current state: the approved models table (price per 1M tokens, benchmark reference or "Not approved"), the month's spend gauge and the pause state.
2. To switch the model, choose a model marked approved and select **Active**. A non-approved model cannot be selected (the API answers 400 `model_not_approved`, nothing is written).
3. To change the quota, the spend cap (USD), the file limits or a model's settings, edit the fields. Bounds come from the deploy config (dev: cap maximum USD 0.20; prod: cap maximum USD 20, quota 20).
4. Enter a **reason** (3 to 500 characters). Save. If the page shows a conflict, someone else saved first: reload and check the values before saving again.
5. Verify: the change is in the history (last 20 entries) and the audit log has an `ai_config.updated` entry. The next import uses the new values (`META.modelId`, `META.modelSettings`, `META.limits`, `META.configVersion`). Imports already in progress keep their pinned values.

Rules:

- Saving with no change answers `no_changes`. Nothing is written.
- Prod changes to the cap or quota need the owner's written approval (section 5.5 style: record the time, old and new values, and the reason).
- Prod model switches still follow section 6.2 (benchmark report attached).
- Roll back by saving the previous values with a reason. Do not edit DynamoDB by hand.

### 6.6 Cap versus engineering guard

These are two different limits and must not be confused:

| Limit | Where | Effect |
|---|---|---|
| **Spend cap** (FR-149) | Back office, bounded by deploy keys `ai.spendCapDefaultMicroUsd` and `ai.spendCapMaxMicroUsd` | New imports are paused for all users when the month's spend reaches the cap. Imports already in progress complete. |
| **Engineering guard** | Deploy config `ai.spendGuardMicroUsd` (worker) | Hard stop for pages above the limit (`ai_unavailable`, `guard = true`). Not shown to users as a cap. |

The config validator requires `spendGuardMicroUsd ≥ 1.25 × spendCapMaxMicroUsd`, so an import that passed submit at the cap completes. Current values: dev cap default and maximum USD 0.20, guard USD 0.25; prod cap default USD 10, maximum USD 20, guard USD 25 (CD-3, pending owner confirmation). Raising the guard is a deploy change with owner approval (section 10.3). Raising the cap is a back-office action (section 6.5).

### 6.7 Read the 008 events in Logs Insights (read-only)

Both events are written as log messages. Use the function's log group (`api-imports` for submit, `import-worker` for the spend threshold).

```bash
# Spend threshold crossed (80 % or 100 % of the cap, once per month, written by import-worker)
QID=$(aws logs start-query --profile <profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-import-worker \
  --start-time "$(date -u -d '-7 days' +%s)" --end-time "$(date -u +%s)" \
  --query-string 'fields @timestamp, month, threshold, totalMicroUsd, capMicroUsd | filter message = "AiSpendThresholdCrossed" | sort @timestamp desc | limit 20' \
  --query queryId --output text)
aws logs get-query-results --profile <profile> --region eu-west-1 --query-id "$QID"

# Active model removed from the approved list (submit fell back to the default model, written by api-imports)
QID=$(aws logs start-query --profile <profile> --region eu-west-1 \
  --log-group-name /aws/lambda/truffe-pet-health-dev-api-imports \
  --start-time "$(date -u -d '-7 days' +%s)" --end-time "$(date -u +%s)" \
  --query-string 'fields @timestamp, activeModelId, fallbackModelId, version | filter message = "AiConfigActiveModelInvalid" | sort @timestamp desc | limit 20' \
  --query queryId --output text)
aws logs get-query-results --profile <profile> --region eu-west-1 --query-id "$QID"
```

What to do:

- `AiSpendThresholdCrossed` with `threshold: 80`: check the spend (section 10.1) and decide whether to raise the cap (section 6.5). With `threshold: 100`: imports are paused until the next UTC month or until the cap is raised.
- `AiConfigActiveModelInvalid`: the saved active model is no longer in the deployed approved list. Imports fall back to `ai.defaultModelId`, and the admin page shows a warning. Fix it by choosing an approved model in the back office (section 6.5), or by restoring the model in the deploy config (section 6.3). The event is logged once per Lambda container and per (config version, active model), so a count is a number of occurrences per container, not a number of requests.

Logs Insights queries are asynchronous (see section 2.2). Never paste the log content with user data into a ticket.

### 6.8 Imports are paused

Users see "AI import is paused until {date}" (or "AI import is paused" with no date). Manual entry keeps working for everyone.

- **Cap reached** (spend ≥ cap): the pause ends by itself at the start of the next UTC month, or as soon as the cap is raised in the back office. No job or schedule is needed.
- **Cap set to 0**: the admin paused AI on purpose. The banner has no date. It ends only when the admin sets a cap above 0.
- **Imports already processing** complete normally. Failed imports stay failed while paused and users see the same banner on retry.
- Do not raise the cap to clear a backlog without the cost check in section 10. In dev, the cap cannot go above the dev maximum (USD 0.20).

Verify a pause with the allowance read in the back office (month spend against cap). Do not change `AISPEND#` items by hand.

## 7. Check that Bedrock model invocation logging is off

Model invocation logging would store prompts and model output (CL-32, NFR-017). It must stay off in eu-west-1.

```bash
aws bedrock get-model-invocation-logging-configuration --profile <profile> --region eu-west-1 \
  --query 'loggingConfig' --output json
```

**Expected**: `null`, or an empty object. Any `cloudWatchConfig` or `s3Config` value means logging is on. Report it to the owner and turn it off in the Bedrock console (Settings, Model invocation logging). Do not change it from a script.

## 8. Bedrock model access

### 8.1 Amazon Nova models (the default)

Amazon Nova models need no request in eu-west-1 once the account has accepted the Bedrock terms. Check the inference profile of the active model:

```bash
aws bedrock list-inference-profiles --profile <profile> --region eu-west-1 \
  --query "inferenceProfileSummaries[?inferenceProfileId=='eu.amazon.nova-lite-v1:0'].[inferenceProfileId,status]" --output table
```

**Expected**: one row with status `ACTIVE`. Use the id of the model you activate.

### 8.2 Anthropic models (Haiku): first-use form

Anthropic models need a one-time first-use form before the first call. This is an owner action in the console, not an app action:

1. In the console, region **Europe (Ireland)** (`eu-west-1`), open Amazon Bedrock, then **Model catalog** or **Model access**.
2. Open the Anthropic Claude Haiku 4.5 entry and submit the first-use form. Use the account's own contact details. Do not enter them into any document here.
3. Wait until the entry shows access granted. Then run the list command in section 8.1 for `eu.anthropic.claude-haiku-4-5-20251001-v1:0`.

Do not activate Haiku (section 6) before this is done. The first call otherwise fails with an access error, which appears as `ai_unavailable` in section 2.4.

## 9. Lambda concurrency quota (FU6-05)

New accounts have an account concurrency quota of 10, shared by dev, prod and the other functions. The pipeline uses no reserved concurrency (ADR-0019). An import runs one `import-worker`. The asynchronous queue absorbs throttling, so a low quota delays imports and does not lose them.

```bash
aws lambda get-account-settings --profile <profile> --region eu-west-1 \
  --query 'AccountLimit.[ConcurrentExecutions,UnreservedConcurrentExecutions]' --output text
```

**Expected**: `10 ...` for dev-only use. Before the first prod release, request an increase to the NFR-008 peak (50 concurrent imports) in Service Quotas (Lambda, "Concurrent executions"). This is free and is an owner action (FU6-05, CD-5). Dev can run with 10.

## 10. Cost check

### 10.1 Spend counter (read-only)

Each worker run adds its billed cost to the month's spend item (UTC month):

```bash
aws dynamodb get-item --profile <profile> --region eu-west-1 \
  --table-name truffe-pet-health-<env>-main \
  --key '{"PK":{"S":"AISPEND#<yyyy-mm>"},"SK":{"S":"TOTAL"}}' \
  --consistent-read --query 'Item.{spentMicroUsd:spentMicroUsd.N,pages:pages.N}'
```

`spentMicroUsd` is in micro-USD: divide by 1,000,000 for USD. The per-model attributes `usd:<modelId>` and `pages:<modelId>` show the split. An absent item means nothing was billed this month.

### 10.2 Free metrics (read-only)

The `AWS/Bedrock` metrics are free and need no alarm. Read the invocation count and tokens for the month (replace the model id and the time window):

```bash
aws cloudwatch get-metric-statistics --profile <profile> --region eu-west-1 \
  --namespace AWS/Bedrock --metric-name Invocations \
  --dimensions Name=ModelId,Value=eu.amazon.nova-lite-v1:0 \
  --start-time 2026-12-01T00:00:00Z --end-time 2026-12-31T23:59:59Z \
  --period 2592000 --statistics Sum
```

Use `InputTokenCount` and `OutputTokenCount` the same way. A large `Invocations` value with a small `AISPEND` total means the model id changed, or the spend guard missed a run. Check section 2.

### 10.3 Spend guard

The guard stops Bedrock calls for the month once the spend reaches the limit. Pages then fail with `ai_unavailable` and `guard = true` (section 2.4).

| Environment | Limit | Source |
|---|---|---|
| dev | 250,000 micro-USD (USD 0.25) | `infra/config/dev.ts`, `spendGuardMicroUsd` |
| prod | 25,000,000 micro-USD (USD 25) | `infra/config/prod.ts`, `spendGuardMicroUsd`. Raised from USD 10 by 008 CD-3 so it stays above 1.25 × the cap maximum (USD 20). Pending owner confirmation before the first prod deploy of 008. |

Raising the limit is a config change and a deploy, with owner approval. Do not raise it to clear a backlog without a cost check.

### 10.4 AI spend alarm and import failure alarm (CD-1, CD-2: off)

Both alarms are **off** by default (no new custom metric or alarm without owner approval). The free substitutes are the threshold event (section 6.7) and the `ImportFinished` widget in Logs Insights.

If the owner approves:

- **CD-1** (spend at 80 % of the cap, NFR-029, about USD 0.40 per month per environment): add one metric filter on the message `AiSpendThresholdCrossed` in the observability stack, one alarm, and the existing alarm topic. Open a pull request, merge, and let the dev deploy run. Prod follows the owner-triggered prod deploy.
- **CD-2** (import failure rate above 10 % over 1 hour, NFR-029, about USD 0.80 to 0.90 per month per environment): add two metric filters on `ImportFinished` by `outcome`, and one metric-math alarm over them. Same deploy path.

Both changes are CDK code changes. This runbook does not switch them on. The owner records the decision and the date in the release notes.

## 11. Owner rules and prod deploys

- Dev deploys run on merge to `main` through GitHub Actions with OIDC. There are no long-lived AWS keys.
- Prod deploys run only through the owner's `workflow_dispatch` (the `guard-prod` job and the approval gate). No agent, test or CI job starts one.
- Before the first prod release of feature 007, the owner confirms: the prod spend guard (USD 10 per month), the prod quota (20 imports per month), the concurrency increase (section 9) and the model choice (section 6). These values are config defaults until then.
- Opening the Bedrock window, changing a quota value, and any `WRITE` in this runbook are owner actions. Record the time, the value and the reason.

## Related

- `docs/adr/0019-import-pipeline-async-lambda-chain.md` (the pipeline, the amendment of 2026-12-27)
- `docs/adr/0004-ai-provider-abstraction-bedrock-eu-default.md` (Bedrock in the EU only)
- `docs/runbooks/documents.md` (the document vault, `pets-failed` triage)
- `docs/runbooks/platform-foundation.md` (accounts, prod deploy procedure, Bedrock access)
- `tools/ai-benchmark/README.md` (model gates, NFR-026)
