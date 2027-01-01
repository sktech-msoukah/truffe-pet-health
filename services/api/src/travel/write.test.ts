// Tests of the trip transactions (010 CL-12, CL-15, CL-16, CL-19; data-model 3; T002 F-04 to F-12) [FR-164] [NFR-034].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs */
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canceled } from '../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  CORE,
  HASH_A,
  HASH_B,
  MIA,
  NOW,
  REX,
  SUB,
  TRIP,
  kindOf,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
  petItem,
} from './plan-test-helpers.ts';
import {
  TripWriteError,
  buildResultItem,
  buildTripItem,
  createTripTx,
  deleteTripTx,
  fieldsOf,
  latestOf,
  storeEvaluation,
  updateTripTx,
  type TripFields,
} from './write.ts';

const ddb = mockClient(DynamoDBDocumentClient);
beforeEach(() => setupPlanTest(ddb));
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

const fields = (over: Partial<TripFields> = {}): TripFields => ({
  ...fieldsOf(tripItem()),
  ...over,
});
const evaluatedAt = NOW.toISOString();
const newResult = (hash = HASH_B) =>
  buildResultItem({
    sub: SUB,
    tripId: TRIP,
    evaluatedAt,
    trigger: 'update',
    core: CORE,
    resultHash: hash,
  });
const resultsAt = (n: number) =>
  Array.from({ length: n }, (_v, i) =>
    resultItem(`2026-12-${String(i + 1).padStart(2, '0')}T08:00:00.000Z`, `h${i}`.padEnd(64, '0')),
  );

describe('createTripTx', () => {
  const build = (petIds: string[]) => {
    const f = fields({ petIds });
    return {
      sub: SUB,
      trip: buildTripItem({
        sub: SUB,
        tripId: TRIP,
        fields: f,
        latest: latestOf(CORE, HASH_A, evaluatedAt),
        requestHash: 'rh',
        defaultReminder: { petId: REX, seriesId: 'S'.repeat(26), entryDate: '2026-12-30' },
        now: NOW,
      }),
      result: newResult(HASH_A),
      now: NOW,
    };
  };

  it('[FR-164] [F-12] one transaction: trip with defaultReminder, link, result, counter, META check', async () => {
    const out = await createTripTx(build([REX]));
    expect(out.status).toBe('created');
    const items = txItems();
    expect(items.map(kindOf)).toEqual(['Put', 'Put', 'Put', 'Update', 'ConditionCheck']);
    expect((world.txs[0] as any).ClientRequestToken).toMatch(/^[0-9a-f]{36}$/);
    const trip = (items[0] as any).Put;
    expect(trip.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(trip.Item).toMatchObject({
      version: 1,
      requestHash: 'rh',
      lastDay: '2026-12-30',
      defaultReminder: { petId: REX },
      LSI1SK: `TRIP#2026-12-30#${TRIP}`,
    });
    expect((items[1] as any).Put.Item).toMatchObject({
      PK: `PET#${REX}`,
      SK: `TRIPREF#2026-12-30#${TRIP}`,
      entityType: 'PetTripLink',
    });
    expect((items[1] as any).Put.Item.entryAtUtc).toBeUndefined();
    const counters = (items[3] as any).Update;
    expect(counters.ConditionExpression).toBe('attribute_not_exists(#tc) OR #tc < :max');
    expect(counters.ExpressionAttributeValues[':max']).toBe(100);
    const check = (items[4] as any).ConditionCheck;
    expect(check.ConditionExpression).toBe('#ownerId = :sub AND #status <> :deleting');
    expect(check.Key).toEqual({ PK: `PET#${REX}`, SK: 'META' });
  });

  it('[NFR-034] a 10 pet trip is 23 items (limit 100)', async () => {
    const ids = Array.from({ length: 10 }, (_v, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A9B${i}`);
    await createTripTx(build(ids));
    expect(txItems()).toHaveLength(23);
  });

  it('[FR-164] the key exists: status exists with the stored item (replay or key reuse)', async () => {
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed', item: { requestHash: 'rh', version: 1 } }]),
    );
    const out = await createTripTx(build([REX]));
    expect(out).toMatchObject({ status: 'exists', item: { requestHash: 'rh' } });
  });

  it('[FR-158] the 101st trip: LIMIT_REACHED { limit: trips, max: 100 }', async () => {
    world.txErrors.push(
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { tripCount: 100 } },
        { code: 'None' },
      ]),
    );
    await expect(createTripTx(build([REX]))).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'trips', max: 100 },
    });
  });

  it('[F-07] a pet being deleted (META condition) is a NotFoundError', async () => {
    world.txErrors.push(
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
      ]),
    );
    await expect(createTripTx(build([REX]))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('updateTripTx', () => {
  const stored = tripItem();
  const run = (over: Partial<TripFields>, extra: Record<string, unknown> = {}) =>
    updateTripTx({
      sub: SUB,
      stored,
      fields: fields(over),
      today: '2026-12-10',
      now: NOW,
      ...extra,
    });

  it('[F-08] same pet, same last day: no link operation at all', async () => {
    await run({ name: 'Autre nom' });
    expect(txItems().map(kindOf)).toEqual(['Update']);
    const u = (txItems()[0] as any).Update;
    expect(u.ConditionExpression).toBe('#version = :v AND #lastDay >= :today');
    expect(u.ExpressionAttributeValues[':next']).toBe(4);
    expect(u.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
  });

  it('[CL-19] a changed last day moves the link (delete old, put new) and rewrites LSI1 and GSI2', async () => {
    const out = await run({ returnDate: '2027-01-05' });
    expect(txItems().map(kindOf)).toEqual(['Update', 'Delete', 'Put']);
    expect((txItems()[1] as any).Delete.Key).toEqual({
      PK: `PET#${REX}`,
      SK: `TRIPREF#2026-12-30#${TRIP}`,
    });
    expect((txItems()[2] as any).Put.Item.SK).toBe(`TRIPREF#2027-01-05#${TRIP}`);
    expect(out).toMatchObject({
      lastDay: '2027-01-05',
      LSI1SK: `TRIP#2027-01-05#${TRIP}`,
      GSI2PK: 'TRIPMONTH#2027-01',
      version: 4,
    });
  });

  it('[F-07] an added pet gets a link and a META ConditionCheck, a removed one only a delete', async () => {
    await run({ petIds: [REX, MIA] });
    expect(txItems().map(kindOf)).toEqual(['Update', 'Put', 'ConditionCheck']);
    expect((txItems()[2] as any).ConditionCheck.Key.PK).toBe(`PET#${MIA}`);
    world.txs = [];
    await run({ petIds: [MIA] });
    expect(txItems().map(kindOf)).toEqual(['Update', 'Delete', 'Put', 'ConditionCheck']);
  });

  it('[F-10] a new result deletes everything beyond the newest 9 (3 per transaction, the rest in a batch)', async () => {
    world.results = resultsAt(10);
    await run(
      { name: 'x' },
      { result: { item: newResult(), latest: latestOf(CORE, HASH_B, evaluatedAt) } },
    );
    // 10 stored: keep 9 -> 1 deleted
    expect(txItems().map(kindOf)).toEqual(['Update', 'Put', 'Delete']);
    world.txs = [];
    world.results = resultsAt(14);
    await run(
      { name: 'y' },
      { result: { item: newResult(), latest: latestOf(CORE, HASH_B, evaluatedAt) } },
    );
    expect(txItems().filter((i) => kindOf(i) === 'Delete')).toHaveLength(3);
    const batch = ddb.commandCalls(BatchWriteCommand);
    expect(batch).toHaveLength(1);
  });

  it('[NFR-034] a stale version is a TripWriteError version with the current item', async () => {
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed', item: { ...stored, version: 5 } }]),
    );
    await expect(run({ name: 'z' })).rejects.toMatchObject({ kind: 'version' });
  });

  it('[CL-19] a trip that became past is kind past; an absent one is gone', async () => {
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed', item: { ...stored } }]));
    await expect(run({ name: 'z' })).rejects.toMatchObject({ kind: 'past' });
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }]));
    await expect(run({ name: 'z' })).rejects.toBeInstanceOf(TripWriteError);
  });

  it('[CR-04] [FR-164] the RES# put that collides is retried 1 ms later: neither 404 nor 500', async () => {
    world.txErrors.push(canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }]), null);
    await run(
      { name: 'x' },
      { result: { item: newResult(), latest: latestOf(CORE, HASH_B, evaluatedAt) } },
    );
    expect(world.txs).toHaveLength(2);
    expect((txItems(1)[1] as any).Put.Item.SK).toBe(`TRIP#${TRIP}#RES#2026-12-10T10:00:00.001Z`);
  });

  it('[CR-04] a link put failure is not mistaken for a missing pet (rethrown as is)', async () => {
    world.txErrors.push(
      canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }, { code: 'None' }]),
    );
    const err = await run({ petIds: [REX, MIA] }).catch((e: unknown) => e);
    expect((err as any).code).not.toBe('NOT_FOUND');
  });

  it('[F-07] a pet condition failure is 404', async () => {
    world.txErrors.push(
      canceled([{ code: 'None' }, { code: 'None' }, { code: 'ConditionalCheckFailed' }]),
    );
    await expect(run({ petIds: [REX, MIA] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('deleteTripTx', () => {
  it('[CL-19] trip, links, results and counter in one transaction (<= 23 items)', async () => {
    world.results = resultsAt(10);
    await deleteTripTx({ sub: SUB, stored: tripItem({ petIds: [REX, MIA] }) });
    const items = txItems();
    expect(items.map(kindOf).filter((k) => k === 'Delete')).toHaveLength(1 + 2 + 10);
    expect(items.at(-1)).toHaveProperty('Update');
    expect(items.length).toBe(14);
    expect((items[0] as any).Delete.ConditionExpression).toBe('#version = :v');
    expect((items.at(-1) as any).Update.ExpressionAttributeValues[':minus']).toBe(-1);
  });

  it('[NFR-034] a stale version is kind version', async () => {
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed', item: { ...tripItem(), version: 9 } }]),
    );
    await expect(deleteTripTx({ sub: SUB, stored: tripItem() })).rejects.toMatchObject({
      kind: 'version',
    });
  });
});

describe('storeEvaluation', () => {
  const base = (over: Record<string, unknown> = {}) => ({
    sub: SUB,
    trip: tripItem(),
    core: CORE,
    resultHash: HASH_B,
    entry: { zone: 'Europe/Dublin', at: '2026-12-30T10:00:00Z' },
    trigger: 'view' as const,
    now: NOW,
    ...over,
  });
  const notifyItems = () => ({
    notification: { Put: { TableName: 'main', Item: { PK: 'n', SK: 'n' } } },
    counters: { Update: { TableName: 'main', Key: { PK: 'c', SK: 'c' }, UpdateExpression: 'x' } },
    entry: { Put: { TableName: 'main', Item: { PK: 'e', SK: 'e' } } },
  });

  it('[F-04] [F-05] condition on the nested hash, PROFILE active check, result put, <= 10 items', async () => {
    world.results = resultsAt(10);
    const out = await storeEvaluation(base({ notify: () => notifyItems() }));
    expect(out).toMatchObject({ status: 'stored', notified: true });
    const items = txItems();
    expect(items.length).toBeLessThanOrEqual(10);
    expect(items.map(kindOf)).toEqual([
      'Update',
      'ConditionCheck',
      'Put',
      'Delete',
      'Put',
      'Update',
      'Put',
    ]);
    const u = (items[0] as any).Update;
    expect(u.ConditionExpression).toBe(
      '#version = :v AND (attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)',
    );
    expect(u.ExpressionAttributeNames).toMatchObject({
      '#latest': 'latest',
      '#hash': 'resultHash',
    });
    expect(u.ExpressionAttributeValues[':latest']).toMatchObject({ resultHash: HASH_B });
    const check = (items[1] as any).ConditionCheck;
    expect(check.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(check.ConditionExpression).toBe('#status = :active');
    expect((items[2] as any).Put.Item).toMatchObject({ trigger: 'view', resultHash: HASH_B });
    expect((world.txs[0] as any).ClientRequestToken).toMatch(/^[0-9a-f]{36}$/);
  });

  it('[FR-164] the same hash writes nothing', async () => {
    const out = await storeEvaluation(base({ resultHash: HASH_A }));
    expect(out.status).toBe('unchanged');
    expect(world.txs).toHaveLength(0);
  });

  it('[F-05] the account is closing (PROFILE check fails): closed, nothing retried', async () => {
    world.txErrors.push(canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }]));
    expect((await storeEvaluation(base())).status).toBe('closed');
    expect(world.txs).toHaveLength(1);
  });

  it('[CL-15] the trip was deleted meanwhile: gone', async () => {
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect((await storeEvaluation(base())).status).toBe('gone');
  });

  it('[CL-15] a lost version race with the same stored hash: unchanged', async () => {
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    world.trips = [
      tripItem({ version: 4, latest: { ...(tripItem().latest as object), resultHash: HASH_B } }),
    ];
    expect((await storeEvaluation(base())).status).toBe('unchanged');
  });

  it('[CL-15] a lost version race with another hash: one retry with the new version, then conflict', async () => {
    world.trips = [tripItem({ version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]), null);
    const out = await storeEvaluation(base());
    expect(out).toMatchObject({ status: 'stored' });
    expect(world.txs).toHaveLength(2);
    expect((txItems(1)[0] as any).Update.ExpressionAttributeValues[':v']).toBe(4);

    world.txs = [];
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]),
      canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]),
    );
    expect((await storeEvaluation(base())).status).toBe('conflict');
    expect(world.txs).toHaveLength(2);
  });

  it('[CR-01] [FR-164] a PUT racing a fan-out store (destination changed): conflict, nothing written, no notification', async () => {
    const stale = tripItem({ destination: 'ES' });
    world.trips = [tripItem({ destination: 'IE', version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    let notified = 0;
    const out = await storeEvaluation(
      base({
        trip: stale,
        trigger: 'rules_published',
        notify: () => {
          notified += 1;
          return notifyItems();
        },
      }),
    );
    expect(out.status).toBe('conflict');
    expect(world.txs).toHaveLength(1); // the failed attempt only: no retry write of the stale result
    expect(notified).toBe(1); // built for the first attempt only, never for a retry
  });

  it('[CR2-01] [FR-164] a stream result stored between the read and the write (same trip fields): conflict, no retry write, no notification', async () => {
    const stale = tripItem();
    world.trips = [
      tripItem({
        version: 4,
        latest: {
          ...(tripItem().latest as object),
          resultHash: 'c'.repeat(64),
          evaluatedAt: '2026-06-02T00:00:00.000Z',
        },
      }),
    ];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    let notified = 0;
    const out = await storeEvaluation(
      base({
        trip: stale,
        trigger: 'rules_published',
        notify: () => {
          notified += 1;
          return notifyItems();
        },
      }),
    );
    expect(out.status).toBe('conflict');
    expect(world.txs).toHaveLength(1);
    expect(notified).toBe(1);
  });

  it('[CR2-01] [FR-164] a version-only bump with an unchanged latest (a rename): the store still retries', async () => {
    world.trips = [tripItem({ version: 4, name: 'Renamed' })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]), null);
    const out = await storeEvaluation(base());
    expect(out.status).toBe('stored');
    expect(world.txs).toHaveLength(2);
  });

  it('[CR-01] [FR-164] a PUT racing a GET view store (entry date changed): conflict, the entry is not rewritten', async () => {
    world.trips = [tripItem({ entryDate: '2026-12-31', version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    const out = await storeEvaluation(
      base({ entry: { zone: 'Europe/Madrid', at: '2026-12-30T09:00:00Z' } }),
    );
    expect(out.status).toBe('conflict');
    expect(world.txs).toHaveLength(1);
  });

  it('[CR-01] [FR-164] pets or return date changed: conflict as well', async () => {
    world.trips = [tripItem({ petIds: [REX, MIA], version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect((await storeEvaluation(base())).status).toBe('conflict');
    world.trips = [tripItem({ returnDate: '2027-01-02', version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect((await storeEvaluation(base())).status).toBe('conflict');
  });

  it('[CR-01] [CL-15] only the version (and the name) changed: the store still retries once with the new version', async () => {
    world.trips = [tripItem({ name: 'Renamed', version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]), null);
    const out = await storeEvaluation(base());
    expect(out.status).toBe('stored');
    expect((txItems(1)[0] as any).Update.ExpressionAttributeValues[':v']).toBe(4);
  });

  it('[CR-04] [FR-164] a RES# key that exists (same millisecond): retried 1 ms later, never a 404 or a 500', async () => {
    world.txErrors.push(
      canceled([{ code: 'None' }, { code: 'None' }, { code: 'ConditionalCheckFailed' }]),
      null,
    );
    const out = await storeEvaluation(base());
    expect(out.status).toBe('stored');
    const first = (txItems(0)[2] as any).Put.Item;
    const second = (txItems(1)[2] as any).Put.Item;
    expect(first.evaluatedAt).toBe('2026-12-10T10:00:00.000Z');
    expect(second.evaluatedAt).toBe('2026-12-10T10:00:00.001Z');
    expect(second.SK).toBe(`TRIP#${TRIP}#RES#2026-12-10T10:00:00.001Z`);
    expect((txItems(1)[0] as any).Update.ExpressionAttributeValues[':latest'].evaluatedAt).toBe(
      '2026-12-10T10:00:00.001Z',
    );
  });

  it('[CR-04] a RES# key that keeps colliding ends in conflict, not in an error', async () => {
    const collide = () =>
      canceled([{ code: 'None' }, { code: 'None' }, { code: 'ConditionalCheckFailed' }]);
    world.txErrors.push(collide(), collide(), collide(), collide());
    expect((await storeEvaluation(base())).status).toBe('conflict');
  });

  it('[CL-16] a COUNTERS-only failure retries once with createdAt after notificationsReadBefore', async () => {
    const seen: string[] = [];
    world.txErrors.push(
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        {
          code: 'ConditionalCheckFailed',
          item: { notificationsReadBefore: '2026-12-10T11:00:00.000Z' },
        },
        { code: 'None' },
      ]),
      null,
    );
    const out = await storeEvaluation(
      base({
        notify: (_t: unknown, createdAt: Date) => {
          seen.push(createdAt.toISOString());
          return notifyItems();
        },
      }),
    );
    expect(out.status).toBe('stored');
    expect(seen).toEqual(['2026-12-10T10:00:00.000Z', '2026-12-10T11:00:00.001Z']);
  });

  it('[CL-12] an entry zone that changed rewrites entryZone, entryAtUtc and the GSI2 key', async () => {
    const out = await storeEvaluation(
      base({ entry: { zone: 'Europe/Madrid', at: '2026-12-30T09:00:00Z' } }),
    );
    expect(out).toMatchObject({ status: 'stored' });
    const u = (txItems()[0] as any).Update;
    expect(u.UpdateExpression).toContain('#zone = :zone');
    expect(u.ExpressionAttributeValues[':g2sk']).toBe(`2026-12-30T09:00:00Z#${SUB}#${TRIP}`);
  });

  it('[NFR-006] no bare reserved word; pets of a store need no META read', async () => {
    await storeEvaluation(base());
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
    world.pets.set(REX, petItem(REX));
  });
});
