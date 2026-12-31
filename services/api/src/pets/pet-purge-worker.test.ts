// Tests of the pet purge worker [US-022] [FR-055] [FR-099] [NFR-014] [NFR-020] [NFR-029] (CL-12, plan D9, F-04).
import { DeleteObjectsCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getDocClient } from '../platform/ddb.ts';
import { setDocumentsClock } from '../documents/clock.ts';
import { documentsS3 } from '../documents/storage.ts';
import { docItem, profile, serve } from '../documents/test-helpers.ts';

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

  describe('[FR-055] [FR-099] reminder notifications of the pet (T002, F-14)', () => {
    const notif = (id: string, read: boolean, createdAt: string) => ({
      PK: `USER#${SUB}`,
      SK: `NOTIF#${id}`,
      read,
      createdAt,
    });
    const notifQueries = () =>
      ddb
        .commandCalls(QueryCommand)
        .map((c) => c.args[0].input)
        .filter((i) => i.FilterExpression === '#petId = :petId');
    const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input);

    it('queries the owner NOTIF# items by the top-level petId, never Scan, and deletes them with the counter in one transaction', async () => {
      ddb.on(GetCommand).resolves({ Item: { notificationsReadBefore: '2026-11-24T08:00:00Z' } });
      ddb.on(QueryCommand).callsFake((input: { FilterExpression?: string }) =>
        input.FilterExpression === '#petId = :petId'
          ? {
              Items: [
                notif('N1', false, '2026-11-24T09:00:00Z'), // unread, after "mark all": counted
                notif('N2', false, '2026-11-23T09:00:00Z'), // shown as read through notificationsReadBefore
                notif('N3', true, '2026-11-25T09:00:00Z'), // read
              ],
            }
          : { Items: [] },
      );
      await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
      const q = notifQueries()[0]!;
      expect(q.KeyConditionExpression).toBe('#pk = :pk AND begins_with(#sk, :p)');
      expect(q.ExpressionAttributeValues).toEqual({
        ':pk': `USER#${SUB}`,
        ':p': 'NOTIF#',
        ':petId': PET,
      });
      expect(q.ExpressionAttributeNames).toMatchObject({ '#petId': 'petId', '#read': 'read' });
      const [tx] = txs();
      expect(tx!.TransactItems).toHaveLength(4);
      expect(tx!.TransactItems!.slice(0, 3).map((i) => String(i.Delete!.Key?.SK))).toEqual([
        'NOTIF#N1',
        'NOTIF#N2',
        'NOTIF#N3',
      ]);
      expect(tx!.TransactItems![3]!.Update).toMatchObject({
        Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
        ExpressionAttributeValues: { ':minus': -1 },
      });
      expect(tx!.TransactItems![3]!.Update!.UpdateExpression).toContain('ADD #un :minus');
    });

    it('counts every unread hit when "mark all read" was never used (no notificationsReadBefore)', async () => {
      ddb.on(GetCommand).resolves({ Item: {} });
      ddb
        .on(QueryCommand)
        .callsFake((input: { FilterExpression?: string }) =>
          input.FilterExpression === '#petId = :petId'
            ? { Items: [notif('N1', false, 'a'), notif('N2', false, 'b')] }
            : { Items: [] },
        );
      await purgePetUnit(ev('notifications'), deps());
      expect(txs()[0]!.TransactItems!.at(-1)!.Update!.ExpressionAttributeValues).toMatchObject({
        ':minus': -2,
      });
    });

    it('leaves the counter alone when nothing deleted was unread (and does not read COUNTERS)', async () => {
      ddb
        .on(QueryCommand)
        .callsFake((input: { FilterExpression?: string }) =>
          input.FilterExpression === '#petId = :petId'
            ? { Items: [notif('N1', true, 'a')] }
            : { Items: [] },
        );
      await purgePetUnit(ev('notifications'), deps());
      const items = txs()[0]!.TransactItems!;
      expect(items).toHaveLength(1);
      expect(items[0]!.Delete).toBeDefined();
      expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
    });

    it('does nothing for a pet without reminder notifications (no transaction)', async () => {
      await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
      expect(txs()).toHaveLength(0);
    });

    it('chunks 25 deletes per transaction and follows LastEvaluatedKey', async () => {
      const many = Array.from({ length: 30 }, (_, i) => notif(`N${i}`, true, 'a'));
      ddb
        .on(QueryCommand)
        .callsFake((input: { FilterExpression?: string; ExclusiveStartKey?: unknown }) => {
          if (input.FilterExpression !== '#petId = :petId') return { Items: [] };
          return input.ExclusiveStartKey === undefined
            ? { Items: many.slice(0, 20), LastEvaluatedKey: { PK: 'p', SK: 'k' } }
            : { Items: many.slice(20) };
        });
      await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
      expect(notifQueries()[1]!.ExclusiveStartKey).toEqual({ PK: 'p', SK: 'k' });
      expect(txs().map((t) => t.TransactItems!.length)).toEqual([20, 10]);
    });

    it('returns a continuation cursor when the budget is spent, and resumes from it without redoing the NE# phase', async () => {
      const spent = await purgePetUnit(ev('notifications', 'notif:'), deps({ budgetMs: 0 }));
      expect(spent).toEqual({ done: false, cursor: 'notif:' });
      expect(notifQueries()).toHaveLength(0);
      ddb.resetHistory();
      ddb.on(QueryCommand).resolves({ Items: [notif('N1', true, 'a')] });
      const cursor = `notif:${Buffer.from(JSON.stringify({ PK: 'p', SK: 'k' })).toString('base64url')}`;
      await expect(purgePetUnit(ev('notifications', cursor), deps())).resolves.toEqual({
        done: true,
      });
      const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
      expect(queries).toHaveLength(1);
      expect(queries[0]!.ExclusiveStartKey).toEqual({ PK: 'p', SK: 'k' });
    });

    it('a retried unit is idempotent: nothing left means no write and no counter change', async () => {
      await purgePetUnit(ev('notifications'), deps());
      await purgePetUnit(ev('notifications'), deps());
      expect(txs()).toHaveLength(0);
    });
  });

  it('[FR-055] the documents unit is registered by 006 at module load, trips by 010', async () => {
    // 006: the default `documents` unit queries the PDOC# prefix of the pet (strongly consistent), then the owner's deleting
    // documents of the pet (fix R-13), nothing else.
    await expect(purgePetUnit(ev('documents'), deps())).resolves.toEqual({ done: true });
    const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toMatchObject({
      ConsistentRead: true,
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':prefix': 'PDOC#' },
    });
    expect(queries[1]).toMatchObject({
      ConsistentRead: true,
      ExpressionAttributeValues: { ':pk': `USER#${SUB}`, ':prefix': 'DOC#' },
    });
    expect(s3.calls()).toHaveLength(0);
    ddb.reset();
    ddb.on(QueryCommand).resolves({ Items: [] });
    await expect(purgePetUnit(ev('trips'), deps())).resolves.toEqual({ done: true });
    // 010: the default `trips` unit only queries the TRIPREF# links of the pet (strongly consistent).
    expect(ddb.commandCalls(QueryCommand).map((c) => c.args[0].input)).toMatchObject([
      {
        ConsistentRead: true,
        ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':prefix': 'TRIPREF#' },
      },
    ]);
    const fn = vi.fn().mockResolvedValue({ done: false, cursor: 'c' });
    const off = registerPetPurgeUnit('trips', fn);
    await expect(purgePetUnit(ev('trips'), deps())).resolves.toEqual({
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

  it('[FR-055] [FR-099] [NFR-020] 004: the full pet purge removes entries, notifications, series and occurrences, leaving META last', async () => {
    const SERIES = '01JFA2B3C4D5E6F7G8H9J0K1S1';
    const entry = { PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#00000001#7` };
    const seriesKey = key(`RSER#${SERIES}`);
    const occKeys = [1, 2].map((n) => key(`OCC#${SERIES}#0000000${String(n)}`));
    const deletedKeys: { PK: string; SK: string }[] = [];
    ddb.on(BatchWriteCommand).callsFake((i: { RequestItems: Record<string, unknown[]> }) => {
      for (const r of i.RequestItems['main-table']! as {
        DeleteRequest: { Key: { PK: string; SK: string } };
      }[])
        deletedKeys.push(r.DeleteRequest.Key);
      return {};
    });

    // notifications: the NE# entries by prefix, then the pet NOTIF# items (none left here)
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [entry] })
      .resolves({ Items: [] });
    await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
    expect(deletedKeys).toEqual([entry]);

    // partition: series and occurrences go in the child batch, META last in the transaction
    ddb.reset();
    ddb.on(BatchWriteCommand).callsFake((i: { RequestItems: Record<string, unknown[]> }) => {
      for (const r of i.RequestItems['main-table']! as {
        DeleteRequest: { Key: { PK: string; SK: string } };
      }[])
        deletedKeys.push(r.DeleteRequest.Key);
      return {};
    });
    ddb.on(TransactWriteCommand).resolves({});
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [key('META'), seriesKey, ...occKeys] })
      .resolvesOnce({ Items: [key('META')] })
      .resolves({ Items: [] });
    await expect(purgePetUnit(ev('partition'), deps())).resolves.toEqual({ done: true });
    expect(deletedKeys.slice(1)).toEqual([seriesKey, ...occKeys]);
    expect(deletedKeys.some((k) => k.SK === 'META')).toBe(false);
    const [del] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(del!.Delete).toMatchObject({ Key: key('META') });
  });

  it('[FR-024] [FR-055] [FR-099] [NFR-020] 005: the pet purge removes records, a dose series with its occurrences and dose entries, and a planned appointment, leaving META last', async () => {
    const DOSE = '01JFA2B3C4D5E6F7G8H9J0K1D1';
    const APPT = '01JFA2B3C4D5E6F7G8H9J0K1A1';
    const recKeys = ['REC#01JFA2B3C4D5E6F7G8H9J0K1R1', 'REC#01JFA2B3C4D5E6F7G8H9J0K1R2'].map(key);
    const doseKeys = [
      key(`RSER#${DOSE}`),
      ...[1, 2, 3].map((n) => key(`OCC#${DOSE}#0000000${String(n)}`)),
    ];
    const apptKeys = [key(`RSER#${APPT}`), key(`OCC#${APPT}#00000001`)];
    const doseEntries = [1, 2].map((n) => ({
      PK: `USER#${SUB}`,
      SK: `NE#${PET}#${DOSE}#0000000${String(n)}#L000`,
    }));
    const deletedKeys: { PK: string; SK: string }[] = [];
    const record = () =>
      ddb.on(BatchWriteCommand).callsFake((i: { RequestItems: Record<string, unknown[]> }) => {
        for (const r of i.RequestItems['main-table']! as {
          DeleteRequest: { Key: { PK: string; SK: string } };
        }[])
          deletedKeys.push(r.DeleteRequest.Key);
        return {};
      });
    record();
    ddb.on(QueryCommand).resolvesOnce({ Items: doseEntries }).resolves({ Items: [] });
    await expect(purgePetUnit(ev('notifications'), deps())).resolves.toEqual({ done: true });
    expect(deletedKeys).toEqual(doseEntries);
    // the entry query is by prefix on the owner partition (no Scan)
    expect(
      ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExpressionAttributeValues,
    ).toMatchObject({
      ':pk': `USER#${SUB}`,
      ':p': `NE#${PET}#`,
    });

    deletedKeys.length = 0;
    ddb.reset();
    record();
    ddb.on(TransactWriteCommand).resolves({});
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [key('META'), ...recKeys, ...doseKeys, ...apptKeys] })
      .resolvesOnce({ Items: [key('META')] })
      .resolves({ Items: [] });
    await expect(purgePetUnit(ev('partition'), deps())).resolves.toEqual({ done: true });
    expect(deletedKeys).toEqual([...recKeys, ...doseKeys, ...apptKeys]);
    expect(deletedKeys.some((k) => k.SK === 'META')).toBe(false);
    const pkQuery = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(pkQuery.KeyConditionExpression).toBe('#pk = :pk');
    expect(pkQuery.ExpressionAttributeValues).toEqual({ ':pk': `PET#${PET}` });
    const [del] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(del!.Delete).toMatchObject({ Key: key('META') });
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

describe('006: documents unit through the worker [FR-055] [FR-118] [NFR-020] [NFR-034]', () => {
  const DOC = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
  const DOC2 = '9Z8Y7X6W5V4T3S2R1Q0P9N8M7K';
  const REC = '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z';
  const OTHER_PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
  const NOW = new Date('2026-12-26T09:00:00.000Z');
  const docS3 = mockClient(documentsS3());
  const pdoc = (docId: string) => ({ PK: `PET#${PET}`, SK: `PDOC#${docId}` });
  const txs = () =>
    ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
  const unit = () => purgePetUnit(ev('documents'), deps({ nowMs: () => NOW.getTime() }));

  beforeEach(() => {
    docS3.reset();
    docS3.on(DeleteObjectsCommand).resolves({});
    setDocumentsClock(() => NOW);
    serve(ddb, [profile()]);
    ddb.on(QueryCommand).resolves({ Items: [] });
  });
  afterEach(() => setDocumentsClock(undefined));

  it('[FR-055] [FR-118] a document only on this pet is deleted with its vault objects and its usage released', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET] })]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC)] });
    await expect(unit()).resolves.toEqual({ done: true });

    const all = txs();
    expect(all).toHaveLength(2);
    expect(all[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':deleting': 'deleting',
      ':objects': 'objects',
      ':now': NOW.toISOString(),
    });
    const deleted = docS3
      .commandCalls(DeleteObjectsCommand)
      .flatMap((c) => c.args[0].input.Delete!.Objects!.map((o) => o.Key));
    expect(deleted).toContain(`vault/${SUB}/${DOC}/original`);
    expect(deleted).toContain(`vault/${SUB}/${DOC}/thumb.webp`);
    expect(all[1]![0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `DOC#${DOC}` });
    expect(all[1]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':bytes': -1500,
      ':docs': -1,
    });
  });

  it('[FR-055] a document shared with another pet keeps the other pet, lowers linkCount and keeps its files', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET, OTHER_PET], linkCount: 3 })]);
    ddb
      .on(QueryCommand)
      .callsFake((i: { ExpressionAttributeValues: Record<string, string> }) =>
        i.ExpressionAttributeValues[':prefix'] === 'PDOC#'
          ? { Items: [pdoc(DOC)] }
          : { Items: [{ SK: `LINK#DOC#${DOC}#REC#${REC}` }] },
      );
    await expect(unit()).resolves.toEqual({ done: true });

    const all = txs();
    expect(all).toHaveLength(1);
    expect(all[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':remaining': [OTHER_PET],
      ':minusN': -1,
      ':now': NOW.toISOString(),
    });
    expect(all[0]![1]!.Delete!.Key).toEqual({ PK: `PET#${PET}`, SK: `PDOC#${DOC}` });
    expect(docS3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it('[FR-118] [NFR-020] a deleting document is finished by the purge from its step, without a new status change', async () => {
    serve(ddb, [profile(), docItem({ status: 'deleting', deleteStep: 'objects', petIds: [PET] })]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC)] });
    await expect(unit()).resolves.toEqual({ done: true });

    expect(docS3.commandCalls(DeleteObjectsCommand)).toHaveLength(1);
    const all = txs();
    expect(all).toHaveLength(1);
    expect(all[0]![0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `DOC#${DOC}` });
    expect(all[0]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':bytes': -1500,
      ':docs': -1,
    });
  });

  it('[FR-055] mixed pet: the sole-pet document is deleted and the shared one detached in one pass', async () => {
    serve(ddb, [
      profile(),
      docItem({ petIds: [PET] }),
      docItem({ SK: `DOC#${DOC2}`, docId: DOC2, petIds: [PET, OTHER_PET], linkCount: 0 }),
    ]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC), pdoc(DOC2)] });
    await expect(unit()).resolves.toEqual({ done: true });
    expect(docS3.commandCalls(DeleteObjectsCommand)).toHaveLength(1);
    const deletedDocs = txs()
      .map((t) => t[0]!.Delete?.Key)
      .filter((k) => k !== undefined);
    expect(deletedDocs).toEqual([{ PK: `USER#${SUB}`, SK: `DOC#${DOC}` }]);
    expect(txs().some((t) => t[1]?.Delete?.Key?.SK === `PDOC#${DOC2}`)).toBe(true);
  });
});
