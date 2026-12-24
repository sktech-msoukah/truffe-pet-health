// Tests of the pet purge worker [US-022] [FR-055] [FR-099] [NFR-014] [NFR-020] [NFR-029] (CL-12, plan D9, F-04).
import { DeleteObjectsCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { BatchWriteCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getDocClient } from '../platform/ddb.ts';

const h = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('../platform/audit.ts', () => ({ writeAudit: h.audit }));

import {
  PET_PURGE_UNITS,
  PetPurgeEventSchema,
  handler,
  purgePetUnit,
  registerPetPurgeUnit,
  type PetPurgeEvent,
} from './pet-purge-worker.ts';

const ddb = mockClient(getDocClient());

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const s3Client = new S3Client({});
const s3 = mockClient(s3Client);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const ev = (unit: PetPurgeEvent['unit'], cursor?: string): PetPurgeEvent => ({
  sub: SUB,
  petId: PET,
  unit,
  ...(cursor !== undefined && { cursor }),
});
const deps = (over: Record<string, unknown> = {}) => ({ s3: s3Client, ...over });
const key = (SK: string) => ({ PK: `PET#${PET}`, SK });

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  process.env.DOCUMENTS_BUCKET = 'docs';
  ddb.reset();
  s3.reset();
  h.audit.mockReset().mockResolvedValue(undefined);
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(BatchWriteCommand).resolves({});
  ddb.on(TransactWriteCommand).resolves({});
});

describe('[FR-055] pet purge units', () => {
  it('[FR-055] the event is validated (strict, Id26, unit list)', () => {
    expect(PetPurgeEventSchema.safeParse(ev('s3')).success).toBe(true);
    expect(PetPurgeEventSchema.safeParse({ ...ev('s3'), petId: 'x' }).success).toBe(false);
    expect(PetPurgeEventSchema.safeParse({ ...ev('s3'), unit: 'identity' }).success).toBe(false);
    expect(PetPurgeEventSchema.safeParse({ ...ev('s3'), extra: 1 }).success).toBe(false);
    expect(PET_PURGE_UNITS).toEqual([
      'notifications',
      'documents',
      'trips',
      's3',
      'partition',
      'complete',
    ]);
    return expect(handler({ nope: true })).rejects.toBeDefined();
  });

  it('[FR-055] notifications deletes only the NE#<petId># entries of the owner partition', async () => {
    const k = { PK: `USER#${SUB}`, SK: `NE#${PET}#S1#00000001#0#email` };
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [k] })
      .resolves({ Items: [] });
    await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues).toMatchObject({
      ':pk': `USER#${SUB}`,
      ':p': `NE#${PET}#`,
    });
    expect(ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems).toEqual({
      'main-table': [{ DeleteRequest: { Key: k } }],
    });
  });

  it('[FR-055] documents and trips are no-ops until a slice registers a handler', async () => {
    await expect(purgePetUnit(ev('documents'), deps())).resolves.toEqual({ done: true });
    await expect(purgePetUnit(ev('trips'), deps())).resolves.toEqual({ done: true });
    expect(ddb.calls()).toHaveLength(0);
    expect(s3.calls()).toHaveLength(0);
    const fn = vi.fn().mockResolvedValue({ done: false, cursor: 'c' });
    const off = registerPetPurgeUnit('documents', fn);
    await expect(purgePetUnit(ev('documents'), deps())).resolves.toEqual({
      done: false,
      cursor: 'c',
    });
    off();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('[FR-056] s3 empties both prefixes (every version and delete marker)', async () => {
    s3.on(ListObjectVersionsCommand, { Prefix: `photos/${SUB}/${PET}/` })
      .resolvesOnce({
        Versions: [{ Key: `photos/${SUB}/${PET}/p1/source.webp`, VersionId: 'v1' }],
        DeleteMarkers: [{ Key: `photos/${SUB}/${PET}/p1/thumb-1.webp`, VersionId: 'v2' }],
      })
      .resolves({});
    s3.on(ListObjectVersionsCommand, { Prefix: `uploads/${SUB}/photos/${PET}/` })
      .resolvesOnce({ Versions: [{ Key: `uploads/${SUB}/photos/${PET}/p2`, VersionId: 'v3' }] })
      .resolves({});
    s3.on(DeleteObjectsCommand).resolves({});
    await expect(purgePetUnit(ev('s3'), deps())).resolves.toEqual({ done: true });
    const deleted = s3
      .commandCalls(DeleteObjectsCommand)
      .flatMap((c) => c.args[0].input.Delete!.Objects!);
    expect(deleted).toHaveLength(3);
    expect(deleted).toContainEqual({
      Key: `photos/${SUB}/${PET}/p1/thumb-1.webp`,
      VersionId: 'v2',
    });
  });

  it('[FR-055] partition deletes the children first, then META with petsTotal - 1 in ONE transaction (F-04)', async () => {
    const order: string[] = [];
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [key('META'), key('WEIGHT#1'), key('IDENT')] })
      .resolvesOnce({ Items: [key('META')] })
      .resolves({ Items: [] });
    ddb.on(BatchWriteCommand).callsFake((i: { RequestItems: Record<string, unknown[]> }) => {
      order.push(`batch:${String(i.RequestItems['main-table']!.length)}`);
      return {};
    });
    ddb.on(TransactWriteCommand).callsFake(() => {
      order.push('tx');
      return {};
    });
    await expect(purgePetUnit(ev('partition'), deps())).resolves.toEqual({ done: true });
    expect(order).toEqual(['batch:2', 'tx']);
    const [del, upd] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(del!.Delete).toMatchObject({
      Key: key('META'),
      ConditionExpression: 'attribute_exists(PK) AND #status = :deleting',
    });
    expect(upd!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      UpdateExpression: 'ADD petsTotal :minusOne',
      ExpressionAttributeValues: { ':minusOne': -1 },
    });
    expect(upd!.Update!.ConditionExpression).toBeUndefined(); // no "> 0" condition (F-04)
  });

  it('[FR-055] a retried partition unit finds META gone (condition fails): done, counter not decremented twice', async () => {
    ddb.on(QueryCommand).resolves({ Items: [key('META')] });
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('x'), {
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
      }),
    );
    await expect(purgePetUnit(ev('partition'), deps())).resolves.toEqual({ done: true });
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});
    await expect(purgePetUnit(ev('partition'), deps())).resolves.toEqual({ done: true });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1); // the second run wrote nothing
  });

  it('[FR-055] partition continues with a cursor when the 45 s budget is spent', async () => {
    let t = 0;
    ddb.on(QueryCommand).resolves({ Items: [key('META'), key('WEIGHT#1')] });
    const result = await purgePetUnit(
      ev('partition'),
      deps({ nowMs: () => (t += 30_000), budgetMs: 45_000 }),
    );
    expect(result.done).toBe(false);
    expect(typeof result.cursor).toBe('string');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-014] complete writes the audit entry only (no counter write) and logs ids only', async () => {
    await expect(purgePetUnit(ev('complete'), deps())).resolves.toEqual({ done: true });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'pets.pet.deleted', targetType: 'pet', targetId: PET }),
      { bestEffort: true },
    );
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[NFR-029] a throttled final transaction is retried a bounded number of times then fails the task', async () => {
    ddb.on(QueryCommand).resolves({ Items: [key('META')] });
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('x'), {
        CancellationReasons: [{ Code: 'TransactionConflict' }, { Code: 'None' }],
      }),
    );
    await expect(purgePetUnit(ev('partition'), deps())).rejects.toBeDefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(5);
  });
});
