// Tests of the metrics aggregator: batch reduce, markers, idempotency, failures [US-070] [FR-206] [NFR-021].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- untyped mock inputs */
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  AGGREGATOR_REGISTERED_MARKER,
  handler,
  handleStreamEvent,
  registerMetricsAggregator,
  resetAggregatorCache,
  setAggregatorClock,
} from './aggregator.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const NOW = new Date('2027-02-14T09:12:00.000Z');
const SUB = 'sub-abc-123';
const condFailed = () =>
  Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' });

let seq = 0;
const rec = (
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE',
  oldImage: Record<string, unknown> | undefined,
  newImage: Record<string, unknown> | undefined,
  extra: Record<string, unknown> = {},
): any => {
  seq += 1;
  return {
    eventName,
    ...extra,
    dynamodb: {
      SequenceNumber: String(seq),
      ApproximateCreationDateTime: Math.floor(NOW.getTime() / 1000),
      ...(oldImage === undefined
        ? {}
        : { OldImage: marshall(oldImage, { removeUndefinedValues: true }) }),
      ...(newImage === undefined
        ? {}
        : { NewImage: marshall(newImage, { removeUndefinedValues: true }) }),
    },
  };
};
const batch = (...records: any[]) => ({ Records: records }) as any;
const profile = (o: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  entityType: 'UserProfile',
  createdAt: '2027-02-10T08:00:00.000Z',
  ...o,
});
const pet = (o: Record<string, unknown> = {}) => ({
  PK: 'PET#p1',
  SK: 'META',
  entityType: 'Pet',
  ownerId: SUB,
  species: 'dog',
  createdAt: '2027-02-12T00:00:00.000Z',
  ...o,
});
const activity = (lastSignInAt: string) => ({
  PK: `USER#${SUB}`,
  SK: 'ACTIVITY',
  entityType: 'UserActivity',
  lastSignInAt,
});

let counters: Record<string, any>; // COUNTERS item of SUB (undefined = purged)
let collection: string | undefined;
let profileExists: boolean;
let sentCounter: Record<string, number>;

const adds = () =>
  ddb
    .commandCalls(UpdateCommand)
    .filter((c) => String(c.args[0].input.Key?.PK).startsWith('METRICS#'))
    .map(
      (c) =>
        `${c.args[0].input.Key!.PK}/${c.args[0].input.Key!.SK}=${c.args[0].input.ExpressionAttributeValues![':d']}`,
    );

beforeEach(() => {
  seq = 0;
  ddb.reset();
  resetDocClient();
  resetAggregatorCache();
  process.env.MAIN_TABLE_NAME = 'main';
  setAggregatorClock(() => NOW);
  counters = {};
  collection = '2027-01-10T00:00:00.000Z';
  profileExists = true;
  sentCounter = {};
  ddb.on(GetCommand).callsFake((input: any) => {
    if (input.Key.PK === 'METRICS#META')
      return { Item: collection === undefined ? undefined : { collectedFrom: collection } };
    return { Item: Object.keys(counters).length === 0 ? undefined : { ...counters } };
  });
  ddb.on(PutCommand).callsFake((input: any) => {
    if (input.Item.PK === 'METRICS#META') {
      if (collection !== undefined) throw condFailed();
      collection = input.Item.collectedFrom;
    }
    return {};
  });
  ddb.on(TransactWriteCommand).callsFake(() => {
    const reasons = [
      { Code: profileExists ? 'None' : 'ConditionalCheckFailed' },
      { Code: counters.mVerifiedAt === undefined ? 'None' : 'ConditionalCheckFailed' },
    ];
    if (reasons.some((r) => r.Code === 'ConditionalCheckFailed')) {
      throw Object.assign(new Error('cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: reasons,
      });
    }
    counters.mVerifiedAt = '2027-02-10T08:00:00.000Z';
    return {};
  });
  ddb.on(UpdateCommand).callsFake((input: any) => {
    if (String(input.Key.PK).startsWith('METRICS#')) {
      sentCounter[`${input.Key.PK}/${input.Key.SK}`] =
        (sentCounter[`${input.Key.PK}/${input.Key.SK}`] ?? 0) +
        input.ExpressionAttributeValues[':d'];
      return {};
    }
    // COUNTERS marker update, conditions as data-model 2.2
    const attr = input.ExpressionAttributeNames['#m'];
    const exists = counters.mVerifiedAt !== undefined;
    const cond = input.ConditionExpression as string;
    let ok = exists && counters[attr] === undefined;
    if (cond.includes('<>'))
      ok =
        exists &&
        (counters[attr] === undefined || counters[attr] !== input.ExpressionAttributeValues[':v']);
    if (!ok) throw condFailed();
    counters[attr] = input.ExpressionAttributeValues[':v'];
    return { Attributes: { ...counters } };
  });
});

afterEach(() => {
  expectAllCommandsSafe(ddb);
  setAggregatorClock();
  vi.restoreAllMocks();
});

describe('aggregator: batch', () => {
  it('[FR-206] registers explicitly and exposes a handler', () => {
    expect(registerMetricsAggregator()).toBe(AGGREGATOR_REGISTERED_MARKER);
    expect(typeof handler).toBe('function');
  });

  it('[FR-206] reduces a batch to one UpdateItem ADD per key', async () => {
    const res = await handleStreamEvent(
      batch(
        rec('INSERT', undefined, { PK: 'USER#a', SK: 'EXPORT#1', entityType: 'DataExport' }),
        rec('INSERT', undefined, { PK: 'USER#b', SK: 'EXPORT#2', entityType: 'DataExport' }),
        rec('INSERT', undefined, { PK: 'USER#b', SK: 'X', entityType: 'DeletionEvidence' }),
      ),
    );
    expect(res).toEqual({ batchItemFailures: [] });
    expect(adds().sort()).toEqual([
      'METRICS#2027-02/deletionRequests#_=1',
      'METRICS#2027-02/exportRequests#_=2',
    ]);
    const call = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(call.UpdateExpression).toContain('ADD #v :d');
    expect(call.ExpressionAttributeValues![':et']).toBe('MetricAggregate');
    expect(call.ExpressionAttributeValues![':now']).toBe(NOW.toISOString());
  });

  it('[FR-206] logs MetricsBatchAggregated with records and writes', async () => {
    const { logger } = await import('../platform/logger.ts');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await handleStreamEvent(
      batch(
        rec('INSERT', undefined, { PK: 'USER#a', SK: 'E', entityType: 'DataExport' }),
        rec('INSERT', undefined, { PK: 'USER#a', SK: 'E2', entityType: 'Unknown' }),
      ),
    );
    expect(info).toHaveBeenCalledWith('MetricsBatchAggregated', {
      event: 'MetricsBatchAggregated',
      records: 2,
      writes: 1,
    });
  });

  it('[FR-206] skips Service identities (TTL removals)', async () => {
    const res = await handleStreamEvent(
      batch(
        rec('REMOVE', pet(), undefined, {
          userIdentity: { type: 'Service', principalId: 'dynamodb.amazonaws.com' },
        }),
      ),
    );
    expect(res.batchItemFailures).toEqual([]);
    expect(adds()).toEqual([]);
  });

  it('[FR-206] an empty batch writes nothing and does not set collectedFrom', async () => {
    collection = undefined;
    await handleStreamEvent(batch());
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-206] [NFR-021] unknown metrics are skipped and logged MetricUnknown without an id', async () => {
    const { logger } = await import('../platform/logger.ts');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await handleStreamEvent(batch(rec('INSERT', undefined, pet({ species: 'Rex the dog' }))));
    expect(warn).toHaveBeenCalledWith(
      'MetricUnknown',
      expect.objectContaining({ metric: 'petsCreated#invalid' }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Rex');
    expect(adds()).toEqual([]);
  });

  it('[FR-206] a record that cannot be read is skipped, not retried', async () => {
    const bad = rec('INSERT', undefined, { PK: 'USER#a', entityType: 'DataExport' });
    bad.dynamodb.NewImage = { PK: { Z: 'bad' } };
    const res = await handleStreamEvent(batch(bad));
    expect(res.batchItemFailures).toEqual([]);
  });
});

describe('aggregator: failures', () => {
  it('[FR-206] a failed write reports the sequence numbers behind that key only', async () => {
    ddb.on(UpdateCommand).callsFake((input: any) => {
      if (input.Key.SK === 'deletionRequests#_') throw new Error('boom');
      return {};
    });
    const a = rec('INSERT', undefined, { PK: 'USER#a', SK: 'E', entityType: 'DataExport' });
    const b = rec('INSERT', undefined, { PK: 'USER#a', SK: 'D', entityType: 'DeletionEvidence' });
    const res = await handleStreamEvent(batch(a, b));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: b.dynamodb.SequenceNumber }]);
  });

  it('[FR-206] a marker error (not a condition failure) reports its record and writes none of its counters', async () => {
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('conflict'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }],
      }),
    );
    const r = rec('INSERT', undefined, profile());
    const res = await handleStreamEvent(batch(r));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: r.dynamodb.SequenceNumber }]);
    expect(adds()).toEqual([]);
  });

  it('[FR-206] an unreadable collectedFrom fails the whole batch for retry', async () => {
    ddb
      .on(GetCommand, { Key: { PK: 'METRICS#META', SK: 'COLLECTION' } } as any)
      .rejects(new Error('down'));
    const a = rec('INSERT', undefined, { PK: 'USER#a', SK: 'E', entityType: 'DataExport' });
    const res = await handleStreamEvent(batch(a));
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: a.dynamodb.SequenceNumber }]);
    expect(adds()).toEqual([]);
  });
});

describe('aggregator: collectedFrom', () => {
  it('[FR-206] the first successful batch writes collectedFrom once, later batches read it once per container', async () => {
    collection = undefined;
    const e = () => rec('INSERT', undefined, { PK: 'USER#a', SK: 'E', entityType: 'DataExport' });
    await handleStreamEvent(batch(e()));
    expect(collection).toBe(NOW.toISOString());
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.ConditionExpression).toBe('attribute_not_exists(PK)');
    await handleStreamEvent(batch(e()));
    await handleStreamEvent(batch(e()));
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
    const metaReads = ddb
      .commandCalls(GetCommand)
      .filter((c) => (c.args[0].input.Key as any).PK === 'METRICS#META');
    expect(metaReads).toHaveLength(1); // the first batch only, then cached from the write
  });

  it('[FR-206] [F-13] items created before collectedFrom never decrement a stock', async () => {
    await handleStreamEvent(
      batch(
        rec('REMOVE', pet({ createdAt: '2026-12-01T00:00:00.000Z' }), undefined),
        rec('REMOVE', profile({ createdAt: '2026-12-01T00:00:00.000Z' }), undefined),
      ),
    );
    expect(adds()).toEqual([]);
    await handleStreamEvent(
      batch(rec('REMOVE', pet(), undefined), rec('REMOVE', profile(), undefined)),
    );
    expect(adds().sort()).toEqual(['METRICS#ALL/pets#dog=-1', 'METRICS#ALL/verifiedUsers#_=-1']);
  });
});

describe('aggregator: markers (data-model 2.2)', () => {
  it('[FR-206] [F-03] verification: PROFILE ConditionCheck + COUNTERS update in one transaction, then the counters', async () => {
    await handleStreamEvent(batch(rec('INSERT', undefined, profile())));
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.ConditionCheck!.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(tx[0]!.ConditionCheck!.ConditionExpression).toBe('attribute_exists(PK)');
    expect(tx[1]!.Update!.Key).toEqual({ PK: `USER#${SUB}`, SK: 'COUNTERS' });
    expect(tx[1]!.Update!.ConditionExpression).toBe('attribute_not_exists(#m)');
    expect(tx[1]!.Update!.ExpressionAttributeValues![':v']).toBe('2027-02-10T08:00:00.000Z');
    expect(adds().sort()).toEqual([
      'METRICS#2027-02/verified#_=1',
      'METRICS#ALL/verifiedUsers#_=1',
    ]);
  });

  it('[FR-206] [F-03] a redelivered verification counts once (marker idempotency)', async () => {
    const r = rec('INSERT', undefined, profile());
    await handleStreamEvent(batch(r));
    const res = await handleStreamEvent(batch(r));
    expect(res.batchItemFailures).toEqual([]);
    expect(sentCounter['METRICS#2027-02/verified#_']).toBe(1);
    expect(sentCounter['METRICS#ALL/verifiedUsers#_']).toBe(1);
  });

  it('[FR-206] [F-03] a purged user (PROFILE gone) is skipped: no COUNTERS item is recreated, no count', async () => {
    profileExists = false;
    const res = await handleStreamEvent(batch(rec('INSERT', undefined, profile())));
    expect(res.batchItemFailures).toEqual([]);
    expect(counters.mVerifiedAt).toBeUndefined();
    expect(adds()).toEqual([]);
  });

  it('[FR-206] [F-03] the first pet within 7 days counts firstPetUsers and g1Activated in the cohort month; the second pet counts neither', async () => {
    counters.mVerifiedAt = '2027-02-10T08:00:00.000Z';
    await handleStreamEvent(batch(rec('INSERT', undefined, pet())));
    expect(adds().sort()).toEqual([
      'METRICS#2027-02/g1Activated#2027-02=1',
      'METRICS#2027-02/petsCreated#dog=1',
      'METRICS#ALL/firstPetUsers#_=1',
      'METRICS#ALL/pets#dog=1',
    ]);
    const cond = ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ConditionExpression;
    expect(cond).toBe('attribute_exists(#verified) AND attribute_not_exists(#m)');
    ddb.resetHistory();
    await handleStreamEvent(batch(rec('INSERT', undefined, pet({ PK: 'PET#p2' }))));
    expect(adds().sort()).toEqual(['METRICS#2027-02/petsCreated#dog=1', 'METRICS#ALL/pets#dog=1']);
  });

  it('[FR-206] [F-03] a first pet after 7 days counts firstPetUsers but not g1Activated', async () => {
    counters.mVerifiedAt = '2027-01-20T08:00:00.000Z';
    await handleStreamEvent(batch(rec('INSERT', undefined, pet())));
    expect(adds()).toContain('METRICS#ALL/firstPetUsers#_=1');
    expect(adds().some((a) => a.includes('g1Activated'))).toBe(false);
  });

  it('[FR-206] [F-03] a user verified before collection (no mVerifiedAt) gets no marker and no G counters', async () => {
    await handleStreamEvent(
      batch(
        rec('INSERT', undefined, pet()),
        rec('INSERT', undefined, {
          PK: `USER#${SUB}`,
          SK: 'TRIP#1',
          entityType: 'TravelPlan',
          ownerId: SUB,
          version: 1,
        }),
      ),
    );
    expect(adds().sort()).toEqual([
      'METRICS#2027-02/petsCreated#dog=1',
      'METRICS#2027-02/travelChecks#trip=1',
      'METRICS#ALL/pets#dog=1',
    ]);
    expect(counters).toEqual({});
  });

  it('[FR-206] [F-03] first trip counts usersWithTrip once', async () => {
    counters.mVerifiedAt = '2027-02-10T08:00:00.000Z';
    const trip = (id: string) => ({
      PK: `USER#${SUB}`,
      SK: `TRIP#${id}`,
      entityType: 'TravelPlan',
      ownerId: SUB,
      version: 1,
    });
    await handleStreamEvent(
      batch(rec('INSERT', undefined, trip('1')), rec('INSERT', undefined, trip('2'))),
    );
    expect(sentCounter['METRICS#ALL/usersWithTrip#_']).toBe(1);
    expect(sentCounter['METRICS#2027-02/travelChecks#trip']).toBe(2);
  });

  it('[FR-206] [F-03] G2: one g2Users per user and month; a new month counts again', async () => {
    counters.mVerifiedAt = '2027-01-05T08:00:00.000Z';
    const confirm = () =>
      rec(
        'MODIFY',
        { PK: 'IMPORT#i', SK: 'META', entityType: 'Import', ownerId: SUB, status: 'confirming' },
        { PK: 'IMPORT#i', SK: 'META', entityType: 'Import', ownerId: SUB, status: 'confirmed' },
      );
    await handleStreamEvent(batch(confirm()));
    await handleStreamEvent(batch(confirm()));
    expect(sentCounter['METRICS#2027-02/g2Users#_']).toBe(1);
    expect(sentCounter['METRICS#2027-02/importsConfirmed#_']).toBe(2);
    expect(counters.mImportMonth).toBe('2027-02');
    setAggregatorClock(() => new Date('2027-03-02T10:00:00.000Z'));
    const r = confirm();
    r.dynamodb.ApproximateCreationDateTime = Math.floor(
      Date.parse('2027-03-02T10:00:00.000Z') / 1000,
    );
    await handleStreamEvent(batch(r));
    expect(sentCounter['METRICS#2027-03/g2Users#_']).toBe(1);
  });

  it('[FR-206] [F-03] G6: a sign-in on day 23 to 37 sets mRetained30At once and counts g6Retained in the cohort month', async () => {
    counters.mVerifiedAt = '2027-01-20T08:00:00.000Z';
    const signIn = (iso: string, before: string) => rec('MODIFY', activity(before), activity(iso));
    await handleStreamEvent(batch(signIn('2027-02-14T09:00:00.000Z', '2027-02-01T00:00:00.000Z')));
    expect(sentCounter['METRICS#2027-01/g6Retained#2027-01']).toBe(1);
    expect(counters.mRetained30At).toBe('2027-02-14T09:00:00.000Z');
    await handleStreamEvent(batch(signIn('2027-02-15T09:00:00.000Z', '2027-02-14T09:00:00.000Z')));
    expect(sentCounter['METRICS#2027-01/g6Retained#2027-01']).toBe(1);
    // reads COUNTERS with a projection before writing the marker
    const read = ddb
      .commandCalls(GetCommand)
      .find((c) => (c.args[0].input.Key as any).SK === 'COUNTERS')!;
    expect(read.args[0].input.ProjectionExpression).toBe('#v, #r');
  });

  it('[FR-206] [F-03] G6: a sign-in outside days 23-37 or without mVerifiedAt writes no marker', async () => {
    counters.mVerifiedAt = '2027-02-01T08:00:00.000Z'; // day 13 at NOW
    await handleStreamEvent(
      batch(
        rec('MODIFY', activity('2027-01-31T00:00:00.000Z'), activity('2027-02-14T09:00:00.000Z')),
      ),
    );
    expect(counters.mRetained30At).toBeUndefined();
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .filter((c) => !String(c.args[0].input.Key!.PK).startsWith('METRICS#')),
    ).toHaveLength(0);
    counters = {};
    await handleStreamEvent(batch(rec('INSERT', undefined, activity('2027-02-14T09:00:00.000Z'))));
    expect(counters).toEqual({});
  });

  it('[FR-206] [F-01] mau counts once per user and month from UserActivity', async () => {
    await handleStreamEvent(
      batch(
        rec('INSERT', undefined, activity('2027-02-03T00:00:00.000Z')),
        rec('MODIFY', activity('2027-02-03T00:00:00.000Z'), activity('2027-02-09T00:00:00.000Z')),
        rec('MODIFY', activity('2027-02-09T00:00:00.000Z'), activity('2027-03-01T00:00:00.000Z')),
      ),
    );
    expect(sentCounter['METRICS#2027-02/mau#_']).toBe(2); // INSERT + month change (event month of both records)
  });
});

describe('aggregator: invariants', () => {
  it('[NFR-021] no id, email or text in any written key or attribute', async () => {
    counters.mVerifiedAt = '2027-02-10T08:00:00.000Z';
    await handleStreamEvent(
      batch(
        rec(
          'INSERT',
          undefined,
          pet({ name: 'Rex the dog', email: 'owner@example.com', PK: 'PET#petsecret' }),
        ),
        rec('INSERT', undefined, {
          PK: `USER#${SUB}`,
          SK: 'TRIP#1',
          entityType: 'TravelPlan',
          ownerId: SUB,
          version: 1,
          name: 'Secret trip',
        }),
        rec(
          'MODIFY',
          profile(),
          profile({
            emailSuppressedAt: NOW.toISOString(),
            emailSuppressedReason: 'bounce',
            email: 'owner@example.com',
          }),
        ),
      ),
    );
    const writes = ddb
      .commandCalls(UpdateCommand)
      .filter((c) => String(c.args[0].input.Key!.PK).startsWith('METRICS#'))
      .map((c) => c.args[0].input);
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) {
      const text = JSON.stringify(w);
      for (const secret of [SUB, 'petsecret', 'Rex', 'owner@example.com', 'Secret trip'])
        expect(text).not.toContain(secret);
      expect(Object.keys(w.ExpressionAttributeValues!).sort()).toEqual([':d', ':et', ':now']);
      expect(w.Key!.PK).toMatch(/^METRICS#(ALL|\d{4}-\d{2})$/);
    }
  });

  it('[NFR-021] the aggregator never writes a COUNTERS item without the mVerifiedAt condition', async () => {
    await handleStreamEvent(
      batch(
        rec('INSERT', undefined, pet()),
        rec('MODIFY', activity('2027-01-01T00:00:00.000Z'), activity('2027-02-14T00:00:00.000Z')),
      ),
    );
    const markerUpdates = ddb
      .commandCalls(UpdateCommand)
      .filter((c) => !String(c.args[0].input.Key!.PK).startsWith('METRICS#'));
    for (const c of markerUpdates)
      expect(c.args[0].input.ConditionExpression).toContain('attribute_exists(#verified)');
  });
});
