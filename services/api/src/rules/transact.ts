// Sending a rules transaction (009 data-model section 3, F-07, F-10): the request is built once and every retry resends the
// identical command with the same `ClientRequestToken`, a digest of the built request, so a retry after a lost response is
// a success and a rebuilt request (new items) never reuses a token. Conflict, throttle and capacity reasons are retried
// (bounded) and never mapped to 404/409; condition failures are rethrown untouched for the caller (`ddb-errors.ts`).
import { createHash } from 'node:crypto';
import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { retryBackoff, TRANSACTION_ATTEMPTS } from '../pets/common.ts';
import { getDocClient } from '../platform/ddb.ts';
import {
  cancellationReasons,
  hasRetryableCancellation,
  type CancellationReason,
} from '../platform/ddb-errors.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';

export type TransactItems = NonNullable<TransactWriteCommandInput['TransactItems']>;

/** The API limit of a `ClientRequestToken` is 36 characters. */
const TOKEN_LENGTH = 36;

/**
 * `JSON.stringify` calls `Buffer#toJSON` before any replacer, so binary values (the gzip of a run, a version) would be
 * serialised as number arrays. Walk the value first and replace every `Uint8Array` by its base64 form.
 */
function plain(value: unknown): unknown {
  if (value instanceof Uint8Array) return `b64:${Buffer.from(value).toString('base64')}`;
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

/** First 36 hex characters of the SHA-256 over the serialised items (binary values by their base64 form). */
export function requestToken(items: TransactItems): string {
  return createHash('sha256')
    .update(JSON.stringify(plain(items)))
    .digest('hex')
    .slice(0, TOKEN_LENGTH);
}

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : undefined;

/** Every 503 of a rules transaction carries the same hint. */
const unavailable = (cause: unknown): ServiceUnavailableError =>
  new ServiceUnavailableError({ details: { retryAfter: 2 }, cause });

export type SendOutcome =
  { ok: true } | { ok: false; reasons: CancellationReason[]; error: unknown };

/**
 * The only sender of a rules transaction. The command is built once with `ClientRequestToken = requestToken(items)`
 * and every resend reuses it. Retryable cancellations (conflict, throttle, capacity) are retried up to
 * `TRANSACTION_ATTEMPTS` with the jittered backoff, then 503 `retryAfter: 2`; an `IdempotentParameterMismatchException`
 * is a 503 too. A condition failure is returned with its reasons for the caller to map; any other error is rethrown.
 */
export async function trySendTransaction(items: TransactItems): Promise<SendOutcome> {
  const command = new TransactWriteCommand({
    ClientRequestToken: requestToken(items),
    TransactItems: items,
  });
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(command);
      return { ok: true };
    } catch (err) {
      if (errorName(err) === 'IdempotentParameterMismatchException') throw unavailable(err);
      if (errorName(err) !== 'TransactionCanceledException') throw err;
      if (!hasRetryableCancellation(err)) {
        return { ok: false, reasons: cancellationReasons(err), error: err };
      }
      if (attempt >= TRANSACTION_ATTEMPTS) throw unavailable(err);
      await retryBackoff(attempt);
    }
  }
}

/** `trySendTransaction` for callers that map a condition failure from the original error (`ddb-errors.ts`). */
export async function sendTransaction(items: TransactItems): Promise<void> {
  const outcome = await trySendTransaction(items);
  if (!outcome.ok) throw outcome.error;
}
