// Sending a rules transaction (009 data-model section 3, F-07, F-10): the request is built once and every retry resends the
// identical command with the same `ClientRequestToken`, a digest of the built request, so a retry after a lost response is
// a success and a rebuilt request (new items) never reuses a token. Conflict, throttle and capacity reasons are retried
// (bounded) and never mapped to 404/409; condition failures are rethrown untouched for the caller (`ddb-errors.ts`).
import { createHash } from 'node:crypto';
import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { retryBackoff, TRANSACTION_ATTEMPTS } from '../pets/common.ts';
import { getDocClient } from '../platform/ddb.ts';
import { hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';

export type TransactItems = NonNullable<TransactWriteCommandInput['TransactItems']>;

/** The API limit of a `ClientRequestToken` is 36 characters. */
const TOKEN_LENGTH = 36;

/** First 36 hex characters of the SHA-256 over the serialised items (binary values by their base64 form). */
export function requestToken(items: TransactItems): string {
  const text = JSON.stringify(items, (_k, v: unknown) =>
    v instanceof Uint8Array ? `b64:${Buffer.from(v).toString('base64')}` : v,
  );
  return createHash('sha256').update(text).digest('hex').slice(0, TOKEN_LENGTH);
}

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : undefined;

/**
 * Sends the transaction. Retries retryable cancellations up to `TRANSACTION_ATTEMPTS`, then `ServiceUnavailableError`.
 * Any other error (condition failures included) is rethrown for the caller to map.
 */
export async function sendTransaction(items: TransactItems): Promise<void> {
  const command = new TransactWriteCommand({
    ClientRequestToken: requestToken(items),
    TransactItems: items,
  });
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(command);
      return;
    } catch (err) {
      if (errorName(err) === 'IdempotentParameterMismatchException') {
        throw new ServiceUnavailableError({ cause: err });
      }
      if (errorName(err) !== 'TransactionCanceledException' || !hasRetryableCancellation(err)) {
        throw err;
      }
      if (attempt >= TRANSACTION_ATTEMPTS) throw new ServiceUnavailableError({ cause: err });
      await retryBackoff(attempt);
    }
  }
}
