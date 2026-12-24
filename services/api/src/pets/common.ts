// Helpers shared by the pet routes (T015, T016) [FR-053] [NFR-034].
// `If-Match` parsing, the bounded retry of transactions (data-model.md section 5, F-10) and the owner's "today".
import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { IfMatchSchema } from '@truffe-pet-health/shared/api/account';
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { getDocClient } from '../platform/ddb.ts';
import { hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { readOwnerContext, type OwnerContext } from '../platform/owner-context.ts';

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : undefined;

export const isConditionFailed = (err: unknown): boolean =>
  errorName(err) === 'ConditionalCheckFailedException';

export const isTransactionCanceled = (err: unknown): boolean =>
  errorName(err) === 'TransactionCanceledException';

const header = (headers: Record<string, string | undefined>, name: string): string | undefined =>
  headers[name] ?? headers[name.toLowerCase()];

/** `If-Match` of an update: required (missing → 400 on the header, as in 002). */
export const expectedVersion = (headers: Record<string, string | undefined>): number => {
  const raw = header(headers, 'if-match');
  if (raw === undefined || raw.trim() === '') {
    throw validationFailed([{ path: ['header', 'If-Match'], code: 'required' }]);
  }
  const parsed = IfMatchSchema.safeParse(raw.trim());
  if (!parsed.success)
    throw validationFailed([{ path: ['header', 'If-Match'], code: 'invalid_format' }]);
  return parsed.data;
};

/** `If-Match` of a create-or-replace: absent means create. */
export const optionalVersion = (
  headers: Record<string, string | undefined>,
): number | undefined => {
  const raw = header(headers, 'if-match');
  return raw === undefined || raw.trim() === '' ? undefined : expectedVersion(headers);
};

export const etagHeaders = (version: number): Record<string, string> => ({ etag: etagOf(version) });

export interface OwnerToday extends OwnerContext {
  today: string;
}

/** Owner's zone and country (uncached) and today's local date in that zone. */
export const readOwnerToday = async (
  sub: string,
  options: { consistent: boolean } = { consistent: true },
): Promise<OwnerToday> => {
  const ctx = await readOwnerContext(sub, options);
  return { ...ctx, today: todayInZone(ctx.timeZone) };
};

export const TRANSACTION_ATTEMPTS = 3;

let sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Test hook. */
export const setTransactSleep = (fn: (ms: number) => Promise<void>): void => {
  sleep = fn;
};

/** Jittered exponential backoff between retries (50-150 ms, then 100-300 ms, ...). Uses the test-hookable sleep. */
export const retryBackoff = (attempt: number): Promise<void> =>
  sleep(50 * 2 ** attempt * (0.5 + Math.random()));

/**
 * `TransactWriteItems` with the bounded retry of F-10: a conflict, throttle or capacity reason is retried (3 attempts,
 * jittered backoff) then becomes 503. Any other error, condition failures included, is rethrown untouched for the
 * caller to map with `cancellationReasons`.
 */
export const transact = async (
  items: TransactWriteCommandInput['TransactItems'],
): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(new TransactWriteCommand({ TransactItems: items }));
      return;
    } catch (err) {
      if (!isTransactionCanceled(err) || !hasRetryableCancellation(err)) throw err;
      if (attempt >= TRANSACTION_ATTEMPTS) {
        throw new ServiceUnavailableError({ cause: err });
      }
      await retryBackoff(attempt);
    }
  }
};
