// One-shot worker trigger (plan D1, data-model 007 section 4.1 step 4, access pattern 007-Q) [FR-123] [NFR-003] [NFR-034].
// Every writer that may have made `filesPending = 0` (submit, each preparation) calls `triggerIfReady` after its own commit.
// The conditional `UpdateItem SET triggeredAt` runs directly on the committed item (no prior `GetItem`): the later of the
// two committed writers always passes, the earlier one fails harmlessly, so exactly one invoker fires per queued phase.
// The invoker is injected (tests); the default is an asynchronous `InvokeCommand` of `import-worker`. Nothing but ids
// and counts is logged.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { isConditionFailed } from '../pets/common.ts';

/** Payload of the `import-worker` Lambda (`continuation` 0 for the first run, then 1 to 3). */
export interface ImportWorkerEvent {
  importId: string;
  continuation: number;
}

export type ImportWorkerInvoker = (event: ImportWorkerEvent) => Promise<void>;

let lambda: LambdaClient | undefined;

const defaultInvoker: ImportWorkerInvoker = async (event) => {
  const functionName = process.env.IMPORT_WORKER_FUNCTION_NAME;
  if (!functionName) throw new Error('Missing environment variable IMPORT_WORKER_FUNCTION_NAME');
  lambda ??= new LambdaClient({});
  await lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(event)),
    }),
  );
};

let invoker: ImportWorkerInvoker = defaultInvoker;

/** Test hook: replaces the invoker; call without an argument to restore the Lambda one. */
export const setImportWorkerInvoker = (fn?: ImportWorkerInvoker): void => {
  invoker = fn ?? defaultInvoker;
};

/** Asynchronous invoke of the worker (also used by the worker for its continuations and by retry). */
export const invokeImportWorker = (event: ImportWorkerEvent): Promise<void> => invoker(event);

export type TriggerOutcome =
  /** This writer won `triggeredAt` and the worker was invoked. */
  | 'invoked'
  /** This writer won `triggeredAt` but the invoke failed: the import goes stale (D20) and is recoverable by retry. */
  | 'invoke_failed'
  /** Not ready (files pending, not queued) or already triggered: harmless no-op. */
  | 'not_triggered';

/** `SET triggeredAt` with `attribute_not_exists(triggeredAt) AND status = queued AND filesPending = 0`. */
export async function claimTrigger(importId: string, now: Date): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(importId),
        UpdateExpression: 'SET #triggeredAt = :now',
        ConditionExpression:
          'attribute_exists(PK) AND attribute_not_exists(#triggeredAt) AND #status = :queued AND #filesPending = :zero',
        ExpressionAttributeNames: {
          '#triggeredAt': 'triggeredAt',
          '#status': 'status',
          '#filesPending': 'filesPending',
        },
        ExpressionAttributeValues: { ':now': now.toISOString(), ':queued': 'queued', ':zero': 0 },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/** D1: claims the trigger and, when this call won it, invokes the worker once. */
export async function triggerIfReady(importId: string, now: Date): Promise<TriggerOutcome> {
  if (!(await claimTrigger(importId, now))) return 'not_triggered';
  try {
    await invoker({ importId, continuation: 0 });
    return 'invoked';
  } catch {
    logger.error('ImportTriggerFailed', { importId });
    return 'invoke_failed';
  }
}
