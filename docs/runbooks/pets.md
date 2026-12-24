# Runbook: pets (feature 003)

Requirements: US-020, US-022, FR-055, FR-057, FR-060, NFR-010, NFR-012, NFR-013 (plan D5, D9, D3). Executor: technical-writer (T041). Open question OQ-3 (support contact) is still open, see section 6.

This runbook covers three operator tasks on the pets stack:

1. Redrive or restart a `pet-purge` execution (section 2).
2. Triage `pets-failed` messages (section 3).
3. Change the pet limits `maxActivePets` and `maxWeightEntriesPerPet` (section 4).

Commands use the AWS CLI with region `eu-west-1`. Replace the placeholders: `<AWS_ACCOUNT_ID>` (12 digits), `<env>` (`dev` or `prod`), `<maintainer-profile>` (your profile that assumes `truffe-pet-health-maintainer-operator`, with MFA), `<petId>`, `<sub>`. Role and policy details: [`iam/README.md`](../../iam/README.md) and `iam/maintainers/maintainer-operator-policy.json`.

## Resource names

| Item | Name pattern (`<env>` = `dev` or `prod`) |
|---|---|
| Main table | `truffe-pet-health-<env>-main` |
| Pet purge state machine | `truffe-pet-health-<env>-pet-purge` |
| Pet purge worker Lambda | `truffe-pet-health-<env>-pet-purge-worker` |
| Doc processor Lambda | `truffe-pet-health-<env>-doc-processor` |
| Failed-messages queue | `truffe-pet-health-<env>-pets-failed` (SQS, no consumer, 14 days retention) |
| Photo rule (EventBridge) | `truffe-pet-health-<env>-scan-completed-photos` |
| Purge failure rule (EventBridge) | `truffe-pet-health-<env>-pet-purge-failed` |
| Purge log group | `/truffe-pet-health/<env>/states/pet-purge` |
| Daily reconciler | `account-jobs` (Lambda, scheduled daily at 03:00 Europe/Paris) |

Operator permissions (from the operator policy): dev allows `states:StartExecution`, `StopExecution` and `RedriveExecution` on the dev state machines. Prod allows only `states:RedriveExecution` on `truffe-pet-health-prod-pet-purge:*` executions. In prod, the operator is denied `StartExecution`, so a prod purge can be restarted only by redrive (or by the daily reconciler). The operator can triage `pets-failed` (`ReceiveMessage`, `DeleteMessage`, `GetQueueAttributes`) in both envs. There is no move task on `pets-failed` (section 3.4).

## 2. Redrive or restart a `pet-purge` execution

### 2.1 How the purge runs

A deletion request (`POST /v1/pets/{petId}/deletion`, US-022) sets the pet to `deleting` and starts the execution with **name = `<petId>`**. Step Functions refuses a second start with the same name (`ExecutionAlreadyExists`), so a start is exactly-once. The state machine runs the units of `PET_PURGE_UNITS` in order. Each unit loops on a cursor (at most 200 iterations per unit). The execution fails after 1 hour (timeout).

A restart uses a new name: **`<petId>-r<n>`** (`-r1`, `-r2`, ...). Step Functions keeps the old execution history, so the old name stays taken.

The daily reconciler (`account-jobs`, `reconcilePetPurges`) runs after 03:00 Europe/Paris. It looks at pets in `deleting` for **more than 1 hour** (GSI2 `PETPURGE`) and restarts those without a running execution, using `<petId>` if none exists, otherwise the next free `<petId>-r<n>`. It stops after 20 restarts per pet. You do not need to act on a pet that the reconciler will pick up within a day.

### 2.2 Check the execution

```bash
aws stepfunctions describe-execution --profile <maintainer-profile> --region eu-west-1 \
  --execution-arn arn:aws:states:eu-west-1:<AWS_ACCOUNT_ID>:execution:truffe-pet-health-<env>-pet-purge:<petId>
```

**Expected**: a `status` of `SUCCEEDED`, `FAILED`, `TIMED_OUT` or `ABORTED` (a finished run), or `RUNNING`. If the name does not exist, the command returns `ExecutionDoesNotExist`. Then the pet has no purge and the reconciler will start one.

The log group `/truffe-pet-health/<env>/states/pet-purge` holds the state transitions at log level ERROR, with no execution data. Use it to see which unit failed.

### 2.3 Redrive a failed execution (preferred, works in prod)

A redrive re-runs a failed, timed-out or aborted execution from the failed step. Redrive is available for 14 days after the execution ends.

```bash
aws stepfunctions redrive-execution --profile <maintainer-profile> --region eu-west-1 \
  --execution-arn arn:aws:states:eu-west-1:<AWS_ACCOUNT_ID>:execution:truffe-pet-health-<env>-pet-purge:<petId>
```

**Expected**: a `redriveDate` in the output. Then `describe-execution` shows `RUNNING`, and then `SUCCEEDED`. Check the unit history in the log group before you assume the redrive is safe.

### 2.4 Start a new execution (dev only)

Use this only in dev, when the reconciler will not act (for example, the pet is stuck and the reconciler has hit its 20-restart cap). The input is the `{sub, petId}` object that the API sends.

```bash
aws stepfunctions start-execution --profile <maintainer-profile> --region eu-west-1 \
  --state-machine-arn arn:aws:states:eu-west-1:<AWS_ACCOUNT_ID>:stateMachine:truffe-pet-health-dev-pet-purge \
  --name <petId>-r<n> \
  --input '{"sub":"<sub>","petId":"<petId>"}'
```

Pick `<n>` one above the highest restart already in the history (`list-executions` with a `--name-prefix <petId>` filter shows them). **Do not run this in prod**: the operator role is denied `StartExecution` on prod, and the prod purge must be fixed by redrive or by the owner.

### 2.5 Verify the outcome

- The pet row is gone or anonymised, and no `PET#<petId>` item remains in `truffe-pet-health-<env>-main`:

  ```bash
  aws dynamodb query --profile <maintainer-profile> --region eu-west-1 \
    --table-name truffe-pet-health-<env>-main \
    --key-condition-expression "PK = :pk" \
    --expression-attribute-values '{":pk":{"S":"PET#<petId>"}}' \
    --select COUNT
  ```

  **Expected**: `"Count": 0` once the purge has succeeded. A non-zero count means units are still pending.

- The execution status is `SUCCEEDED`.

## 3. Triage `pets-failed` messages

### 3.1 Where the messages come from

`pets-failed` is an SQS queue with **no consumer**. Messages arrive from two sources:

| Source | When | Message content |
|---|---|---|
| EventBridge rule `scan-completed-photos`: its retry-exhausted events go to the DLQ `pets-failed`, and the `doc-processor` Lambda's async destination (2 retries) also sends here | A photo of a pet fails processing after the scan completed (crop, metadata) | Ids of the photo (staging key and pet id), no image data |
| EventBridge rule `pet-purge-failed` (matches `FAILED`, `TIMED_OUT`, `ABORTED` executions of `pet-purge`) | A purge execution ended in a failure status, which the `Catch` cannot see | `kind: "pet-purge"` and `executionArn` (one message per failed execution) |

Messages carry ids only. No personal data and no photo content are in the body. Retention is 14 days, so triage within that time.

### 3.2 Read the queue without losing messages

```bash
QUEUE_URL=$(aws sqs get-queue-url --profile <maintainer-profile> --region eu-west-1 \
  --queue-name truffe-pet-health-<env>-pets-failed --query QueueUrl --output text)

aws sqs get-queue-attributes --profile <maintainer-profile> --region eu-west-1 \
  --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages
```

**Expected**: a number. Zero means nothing to triage.

To read the messages, use a visibility timeout so they reappear if you do not delete them:

```bash
aws sqs receive-message --profile <maintainer-profile> --region eu-west-1 \
  --queue-url "$QUEUE_URL" --max-number-of-messages 10 --visibility-timeout 300 \
  --attribute-names All --message-attribute-names All
```

Write the ids into your incident note, then decide per message.

### 3.3 Decide per source

**Pet purge message (`kind: "pet-purge"`)**

1. Take `executionArn` from the body and run section 2.2.
2. If the status is `FAILED`, `TIMED_OUT` or `ABORTED`, redrive it (section 2.3, prod) or start `<petId>-r<n>` (section 2.4, dev).
3. After the execution reaches `SUCCEEDED` (section 2.5), delete the message:

   ```bash
   aws sqs delete-message --profile <maintainer-profile> --region eu-west-1 \
     --queue-url "$QUEUE_URL" --receipt-handle "<ReceiptHandle>"
   ```

**Photo message (scan-completed)**

1. Check the pet and the photo ids in the body. Look for the pet in the main table (`PK = PET#<petId>`).
2. The photo was not processed, so the pet has no usable photo. Do not edit the item by hand in prod. Report it to the developer with the message ids. Re-running processing is a code path (the crop invoke of `api-pets` or a new scan), decided by the owner.
3. Delete the message only after the pet has been handled or the owner has accepted the loss. The queue has no replay tool, so keep the message until then.

**Unknown or malformed message**: keep it, note its id, and escalate. Do not delete messages you do not understand.

### 3.4 No move task: triage is receive, read, delete

`pets-failed` **cannot be redriven** with an SQS message move task. A move task (`StartMessageMoveTask`) only works when the source queue is the dead-letter queue of another SQS queue's redrive policy. `pets-failed` is an EventBridge target DLQ, a Lambda on-failure destination and a Step Functions `Catch` target, so a move task fails on it. The operator policy grants the move-task actions only on `truffe-pet-health-*-dlq` queues (security review 004, S-3, R-15).

Triage is **receive, read and delete** (sections 3.2 and 3.3). The fix for a failed message has its own path: a redrive or a restart of the purge execution (section 2), or, for a photo, the owner's decision in section 3.3. Replaying events from this queue is not an operator action.

## 4. Change `maxActivePets` or `maxWeightEntriesPerPet`

### 4.1 What the limits are

The limits live on one item: `PK = CONFIG#app`, `SK = CURRENT` in the main table. There is no seed item in 003, so an absent item or attribute means the code defaults (`packages/shared/src/pets/limits.ts`): **`maxActivePets` = 20** and **`maxWeightEntriesPerPet` = 1000**. The API (`services/api/src/platform/app-config.ts`) reads the item with a consistent read and caches it **60 seconds** per Lambda container. A refusal (limit reached) is always re-read uncached first, so a limit you raise takes effect at the next request after the cache expires, and no user is refused on a stale value.

Only positive integers are used. Any other value silently falls back to the default, so check the value after writing.

### 4.2 Permissions

- **Prod**: the operator role may `UpdateItem` on `truffe-pet-health-prod-main` only for keys starting with `CONFIG#app` (`ProdAppConfigLimits`). It may not `PutItem` or `DeleteItem` anything in prod.
- **Dev**: the operator role may `PutItem`, `UpdateItem` and `DeleteItem` on `truffe-pet-health-dev-main` (`DevMainTableDataFixes`).

### 4.3 Read the current value

```bash
aws dynamodb get-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-<env>-main \
  --key '{"PK":{"S":"CONFIG#app"},"SK":{"S":"CURRENT"}}' \
  --consistent-read --query 'Item.{maxActivePets:maxActivePets.N,maxWeightEntriesPerPet:maxWeightEntriesPerPet.N}'
```

**Expected**: the two values, or an empty output when the item does not exist yet (the defaults apply).

### 4.4 Change a limit

Change one attribute at a time. This example sets `maxActivePets` to 50 in prod:

```bash
aws dynamodb update-item --profile <maintainer-profile> --region eu-west-1 \
  --table-name truffe-pet-health-prod-main \
  --key '{"PK":{"S":"CONFIG#app"},"SK":{"S":"CURRENT"}}' \
  --update-expression "SET maxActivePets = :v" \
  --expression-attribute-values '{":v":{"N":"50"}}'
```

Replace `maxActivePets` and the value in `:v` for `maxWeightEntriesPerPet`. Lowering a limit below the number of pets users already have does not remove pets; it only blocks new creations. Confirm the intent with the owner first.

Creating the item with `update-item` is allowed (it writes only the attribute you name). The other attribute keeps its default.

### 4.5 Verify

1. Read the value back with section 4.3 (consistent read). It must show the new number.
2. Wait at least **60 seconds**, then create or read through the app as a test user in dev. In prod, check the API metrics or logs for the limit refusal, not a test user's data.
3. Record the change (old value, new value, time, who) in the incident or change log, with the requirement ID FR-057 (active pets) or FR-060 (weight entries).

### 4.6 Roll back

Run section 4.4 again with the previous value. The rollback takes effect within 60 seconds too.

## 5. Common pitfalls

- **The restart name is taken.** `ExecutionAlreadyExists` means an execution with that name exists (possibly still running). Check it with section 2.2, and use a new `-r<n>` only when the earlier one has ended.
- **`StartExecution` in prod is denied.** This is intended. Use redrive (section 2.3), or let the reconciler act.
- **A limit change does not show up immediately.** The cache is 60 seconds per container. Wait, then retest.
- **`pets-failed` empties itself.** It does not. Messages stay for 14 days unless you delete them. Deleting a message you did not triage loses the id.

## 6. Open items

- **OQ-3 (support contact):** still open. Any screen that shows a support contact has no contact until the owner provides one. Do not invent an address in this runbook or in the app. Owner action: provide the mailbox and set it in the i18n catalogue (no code change).
- **OQ-7 (dog-category link):** `SERVICE_PUBLIC_DOG_CATEGORY_URL` in `packages/shared/src/pets/rule-params.ts` now points to the Service-Public page F1839 (dog categories and the permit). The previous URL (F32351) returned 404. The owner still confirms the rule text (see the rule parameters `provisional: true` flag).

## Related

- [`docs/runbooks/platform-foundation.md`](platform-foundation.md): the account setup, the first deploy and the rollback procedure.
- [`iam/README.md`](../../iam/README.md): the operator role and its policy.
