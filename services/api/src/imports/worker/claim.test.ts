// Tests of the worker claim (D2, D4) [US-044] [FR-126] [NFR-008] [NFR-034]: the event, the conditional claim through the
// real repository on a mocked DocumentClient, and the files it loads.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and vi.mock factories */
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conditionFailedError } from '../../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { claimImport, MAX_CONTINUATIONS, WorkerEventSchema } from './claim.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const SUB = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-12-26T10:00:00.000Z');
const META = {
  PK: `IMPORT#${IMPORT}`,
  SK: 'META',
  entityType: 'Import',
  ownerId: SUB,
  status: 'processing',
};
const FILES = [
  { PK: `IMPORT#${IMPORT}`, SK: 'FILE#B', index: 1 },
  { PK: `IMPORT#${IMPORT}`, SK: 'FILE#A', index: 0 },
];

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('[NFR-008] worker event', () => {
  it('[NFR-008] accepts an import id and a continuation of 0 to 3 (default 0) and nothing else', () => {
    expect(WorkerEventSchema.parse({ importId: IMPORT })).toEqual({
      importId: IMPORT,
      continuation: 0,
    });
    expect(
      WorkerEventSchema.safeParse({ importId: IMPORT, continuation: MAX_CONTINUATIONS + 1 })
        .success,
    ).toBe(false);
    expect(WorkerEventSchema.safeParse({ importId: IMPORT, extra: 1 }).success).toBe(false);
    expect(WorkerEventSchema.safeParse({ importId: 'x' }).success).toBe(false);
  });
});

describe('[NFR-008] claim', () => {
  it('[NFR-008] [FR-126] claims with the lease, the request id and the continuation clause, then loads the files in order', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: META });
    ddb.on(QueryCommand).resolves({ Items: [...FILES, META] });
    const out = await claimImport({ importId: IMPORT, continuation: 0 }, 'rid-1', NOW);
    expect(out.outcome).toBe('claimed');
    if (out.outcome !== 'claimed') return;
    expect(out.run.sub).toBe(SUB);
    expect(out.run.files.map((f) => f.SK)).toEqual(['FILE#A', 'FILE#B']);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input as any;
    expect(input.ConditionExpression).toContain('#cont <= :c');
    expect(input.ExpressionAttributeValues[':rid']).toBe('rid-1');
    expect(input.UpdateExpression).not.toContain('version');
  });

  it('[NFR-008] a lost claim (lease held by another request id) ends quietly', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(META));
    expect(await claimImport({ importId: IMPORT, continuation: 0 }, 'rid-2', NOW)).toEqual({
      outcome: 'not_claimed',
      reason: 'lease',
    });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[NFR-003] a continuation claims one millisecond after the previous run released its lease', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: META });
    ddb.on(QueryCommand).resolves({ Items: [META] });
    await claimImport({ importId: IMPORT, continuation: 2 }, 'rid-3', NOW);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input as any;
    expect(input.ExpressionAttributeValues[':now']).toBe('2026-12-26T10:00:00.001Z');
    expect(input.ExpressionAttributeValues[':c']).toBe(2);
  });

  it('[NFR-008] an expired or foreign partition after the claim is reported gone', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: META });
    ddb.on(QueryCommand).resolves({ Items: [{ ...META, ownerId: 'someone-else' }] });
    expect(await claimImport({ importId: IMPORT, continuation: 0 }, 'rid-1', NOW)).toEqual({
      outcome: 'not_claimed',
      reason: 'gone',
    });
  });

  it('[NFR-008] an invalid event never reaches DynamoDB', async () => {
    expect(await claimImport({ nope: true }, 'rid-1', NOW)).toEqual({
      outcome: 'not_claimed',
      reason: 'invalid_event',
    });
    expect(ddb.calls()).toHaveLength(0);
  });
});
