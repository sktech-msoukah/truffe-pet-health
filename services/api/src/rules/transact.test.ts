// The single sender of a rules transaction (009 data-model section 3, F-07, F-10; review CR-04) [FR-200] [FR-201] [FR-203]
// [NFR-013].
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canceled } from '../imports/routes/test-helpers.ts';
import { setTransactSleep, TRANSACTION_ATTEMPTS } from '../pets/common.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import {
  requestToken,
  sendTransaction,
  trySendTransaction,
  type TransactItems,
} from './transact.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const items = (gz: Uint8Array = Buffer.from([1, 2, 3])): TransactItems => [
  { Put: { TableName: 'main', Item: { PK: 'a', contentGz: gz } } },
  {
    Put: { TableName: 'audit', Item: { PK: 'b' }, ConditionExpression: 'attribute_not_exists(PK)' },
  },
];
const tokenOf = (n: number): string | undefined =>
  ddb.commandCalls(TransactWriteCommand)[n]?.args[0].input.ClientRequestToken;

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
});
afterEach(() => ddb.reset());

describe('requestToken', () => {
  it('[F-07] is 36 hex characters and deterministic for the same items', () => {
    expect(requestToken(items())).toMatch(/^[0-9a-f]{36}$/);
    expect(requestToken(items())).toBe(requestToken(items()));
  });

  it('[F-07] binary values count by content, as Buffer and as Uint8Array', () => {
    expect(requestToken(items(Buffer.from([1, 2, 3])))).toBe(
      requestToken(items(new Uint8Array([1, 2, 3]))),
    );
    expect(requestToken(items(Buffer.from([1, 2, 3])))).not.toBe(
      requestToken(items(Buffer.from([1, 2, 4]))),
    );
    // a binary value never collides with the text or the number array that looks like it
    expect(requestToken(items(Buffer.from([1, 2, 3])))).not.toBe(
      requestToken(items([1, 2, 3] as unknown as Uint8Array)),
    );
  });

  it('[F-07] a rebuilt request (another audit id) gets another token', () => {
    const a = items();
    const b = items();
    (b[1] as { Put: { Item: Record<string, unknown> } }).Put.Item.auditId = 'new';
    expect(requestToken(a)).not.toBe(requestToken(b));
  });
});

describe('trySendTransaction / sendTransaction', () => {
  it('[F-07] sends the digest of the items as ClientRequestToken', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await trySendTransaction(items())).toEqual({ ok: true });
    expect(tokenOf(0)).toBe(requestToken(items()));
  });

  it('[F-10] a conflict is resent with the identical token, then succeeds', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(canceled([{ code: 'TransactionConflict' }]))
      .resolves({});
    expect(await trySendTransaction(items())).toEqual({ ok: true });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    expect(tokenOf(0)).toBe(tokenOf(1));
  });

  it('[F-10] a conflict that never clears is 503 with retryAfter after the shared attempt limit', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([{ code: 'ThrottlingError' }]));
    const err = await trySendTransaction(items()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect((err as ServiceUnavailableError).details).toMatchObject({ retryAfter: 2 });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(TRANSACTION_ATTEMPTS);
  });

  it('[F-07] IdempotentParameterMismatchException is 503 with retryAfter, never retried', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        Object.assign(new Error('mismatch'), { name: 'IdempotentParameterMismatchException' }),
      );
    const err = await trySendTransaction(items()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect((err as ServiceUnavailableError).details).toMatchObject({ retryAfter: 2 });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[NFR-013] a condition failure comes back with its reasons; sendTransaction rethrows the original error', async () => {
    const error = canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }]);
    ddb.on(TransactWriteCommand).rejects(error);
    const out = await trySendTransaction(items());
    expect(out).toMatchObject({
      ok: false,
      reasons: [{ code: 'None' }, { code: 'ConditionalCheckFailed' }],
    });
    await expect(sendTransaction(items())).rejects.toBe(error);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });

  it('[NFR-013] any other error is rethrown untouched', async () => {
    const boom = new Error('boom');
    ddb.on(TransactWriteCommand).rejects(boom);
    await expect(trySendTransaction(items())).rejects.toBe(boom);
  });
});
