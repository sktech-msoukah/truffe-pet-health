import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, resetCursorKeyCache } from './cursor.ts';
import { InvalidCursorError } from './errors.ts';

const ssm = mockClient(SSMClient);
const SUB = '4225a474-1091-7070-d53c-2952ad3366ca';
const Q = 'admin-users|status=active';
const KEY = { PK: 'ADMINUSERS', SK: `USER#${SUB}` };
const EXPECT = { q: Q, partitionKey: 'ADMINUSERS' };

beforeEach(() => {
  process.env.APP_ENV = 'dev';
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
});

const reject = async (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (e: unknown) => e,
  );

describe('cursor', () => {
  it('[FR-194] round-trips a LastEvaluatedKey and reads the env-scoped SecureString', async () => {
    const cursor = await encodeCursor({ q: Q, k: KEY });
    expect(cursor).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(await decodeCursor(cursor, EXPECT)).toEqual(KEY);
    const input = ssm.commandCalls(GetParameterCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      Name: '/truffe-pet-health/dev/api/cursor-hmac-key',
      WithDecryption: true,
    });
  });

  it('[NFR-010] accepts a GSI1PK or GSI2PK partition', async () => {
    const k = { PK: 'X', GSI1PK: 'G1', GSI2PK: 'G2' };
    const cursor = await encodeCursor({ q: Q, k });
    expect(await decodeCursor(cursor, { q: Q, partitionKey: 'G1' })).toEqual(k);
    expect(await decodeCursor(cursor, { q: Q, partitionKey: 'G2' })).toEqual(k);
  });

  it('[NFR-010] rejects a tampered payload', async () => {
    const cursor = await encodeCursor({ q: Q, k: KEY });
    const sig = cursor.split('.')[1] ?? '';
    const forged = Buffer.from(
      JSON.stringify({ v: 1, q: Q, k: { PK: 'ADMINUSERS', SK: 'USER#other' } }),
    ).toString('base64url');
    const err = await reject(decodeCursor(`${forged}.${sig}`, EXPECT));
    expect(err).toBeInstanceOf(InvalidCursorError);
    expect((err as InvalidCursorError).statusCode).toBe(400);
    expect((err as InvalidCursorError).code).toBe('INVALID_CURSOR');
  });

  it('[NFR-010] rejects a tampered signature and a cursor signed with another key', async () => {
    const cursor = await encodeCursor({ q: Q, k: KEY });
    const [payload = ''] = cursor.split('.');
    expect(await reject(decodeCursor(`${payload}.AAAA`, EXPECT))).toBeInstanceOf(
      InvalidCursorError,
    );
    ssm.reset();
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'another-key' } });
    resetCursorKeyCache();
    expect(await reject(decodeCursor(cursor, EXPECT))).toBeInstanceOf(InvalidCursorError);
  });

  it('[NFR-010] rejects another query fingerprint', async () => {
    const cursor = await encodeCursor({ q: Q, k: KEY });
    expect(await reject(decodeCursor(cursor, { ...EXPECT, q: 'other' }))).toBeInstanceOf(
      InvalidCursorError,
    );
  });

  it('[NFR-010] rejects a foreign partition even when correctly signed', async () => {
    const cursor = await encodeCursor({ q: Q, k: { PK: 'USER#someone-else', SK: 'PROFILE' } });
    expect(await reject(decodeCursor(cursor, EXPECT))).toBeInstanceOf(InvalidCursorError);
  });

  it('[NFR-010] rejects an unknown version and malformed input', async () => {
    const key = 'a-very-secret-cursor-key';
    const { createHmac } = await import('node:crypto');
    const payload = Buffer.from(JSON.stringify({ v: 2, q: Q, k: KEY })).toString('base64url');
    const sig = createHmac('sha256', key).update(payload).digest('base64url');
    expect(await reject(decodeCursor(`${payload}.${sig}`, EXPECT))).toBeInstanceOf(
      InvalidCursorError,
    );
    for (const bad of ['', 'abc', 'a.b.c', '.']) {
      expect(await reject(decodeCursor(bad, EXPECT))).toBeInstanceOf(InvalidCursorError);
    }
  });

  it('[NFR-010] never puts the key or the payload in the error response', async () => {
    const err = (await reject(decodeCursor('x.y', EXPECT))) as InvalidCursorError;
    expect(JSON.stringify(err.toApiError())).not.toContain('secret');
    expect(err.toApiError()).toEqual({ code: 'INVALID_CURSOR', message: 'errors.invalidCursor' });
  });

  it('[NFR-010] caches the SSM key between calls', async () => {
    const cursor = await encodeCursor({ q: Q, k: KEY });
    await decodeCursor(cursor, EXPECT);
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
  });
});
