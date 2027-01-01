// Tests of the trip-reevaluator stream handler (010 CL-16 to CL-18, data-model 5, F-14, F-15) [US-054] [FR-164] [FR-204] [NFR-034].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped mock inputs */
import {
  GetCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { setFanoutDeps } from './fanout.ts';
import { setReevaluateDeps } from './notify.ts';
import {
  REEVALUATOR_REGISTERED_MARKER,
  classifyRecord,
  handler,
  handleStreamEvent,
  registerReevaluator,
  setReevaluatorClock,
} from './reevaluator.ts';
import {
  HASH_A,
  HASH_B,
  MIA,
  NOW,
  REX,
  SUB,
  TRIP,
  TRIP2,
  captureLogs,
  okEvaluation,
  tripItem,
} from './plan-test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);

let seq = 0;
const rec = (
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE',
  oldImage: Record<string, unknown> | undefined,
  newImage: Record<string, unknown> | undefined,
  extra: Record<string, unknown> = {},
) => {
  seq += 1;
  return {
    eventID: String(seq),
    eventName,
    ...extra,
    dynamodb: {
      SequenceNumber: String(1000 + seq),
      ...(oldImage === undefined
        ? {}
        : { OldImage: marshall(oldImage, { removeUndefinedValues: true }) }),
      ...(newImage === undefined
        ? {}
        : { NewImage: marshall(newImage, { removeUndefinedValues: true }) }),
    },
  } as any;
};
const pet = (petId: string, over: Record<string, unknown> = {}) => ({
  PK: `PET#${petId}`,
  SK: 'META',
  entityType: 'Pet',
  species: 'dog',
  status: 'active',
  weightKg: 10,
  ...over,
});
const health = (petId: string, over: Record<string, unknown> = {}) => ({
  PK: `PET#${petId}`,
  SK: 'REC#1',
  entityType: 'HealthRecord',
  category: 'vaccination',
  type: 'rabies',
  date: '2026-01-01',
  ...over,
});
const batch = (...records: any[]) => ({ Records: records });

let links: Record<string, { ownerId: string; tripId: string }[]>;
let trips: Record<string, any>;
const invoked: any[] = [];
const evaluate = vi.fn();
const store = vi.fn();

beforeEach(() => {
  seq = 0;
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.TRIP_REEVALUATOR_FUNCTION_NAME = 'trip-reevaluator-dev';
  links = {};
  trips = {};
  invoked.length = 0;
  evaluate.mockReset().mockResolvedValue(okEvaluation({ resultHash: HASH_B }));
  store.mockReset().mockResolvedValue({ status: 'stored', trip: {}, notified: false });
  ddb.on(QueryCommand).callsFake((input: any) => {
    const petId = String(input.ExpressionAttributeValues[':pk']).replace('PET#', '');
    return { Items: links[petId] ?? [] };
  });
  ddb.on(GetCommand).callsFake((input: any) => ({ Item: trips[input.Key.SK] }));
  setReevaluatorClock(() => NOW);
  setReevaluateDeps({
    now: () => NOW,
    evaluate: evaluate as any,
    store: store as any,
    readProfile: () =>
      Promise.resolve({ timeZone: 'Europe/Paris', sendTime: '09:00', emailReminders: true }),
    readLatestResult: () => Promise.resolve(undefined),
  });
  setFanoutDeps({
    lambda: {
      send: (command: any) => {
        invoked.push({
          name: command.input.FunctionName,
          type: command.input.InvocationType,
          payload: JSON.parse(Buffer.from(command.input.Payload).toString('utf8')),
        });
        return Promise.resolve({});
      },
    },
  });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setReevaluateDeps();
  setFanoutDeps();
  setReevaluatorClock();
});

const linkTrip = (petId: string, tripId = TRIP) => {
  links[petId] = [...(links[petId] ?? []), { ownerId: SUB, tripId }];
  trips[`TRIP#${tripId}`] ??= tripItem({ tripId, petIds: [petId] });
};

describe('registration', () => {
  it('[NFR-034] explicit registration returns the bundle marker', () => {
    expect(registerReevaluator()).toBe(REEVALUATOR_REGISTERED_MARKER);
  });
});

describe('classifyRecord (code filters, data-model 5)', () => {
  it('[FR-164] a Pet weight MODIFY is ignored; an evaluated field is not', () => {
    expect(classifyRecord(rec('MODIFY', pet(REX), pet(REX, { weightKg: 11 })))).toBeUndefined();
    expect(classifyRecord(rec('MODIFY', pet(REX), pet(REX, { species: 'cat' })))).toEqual({
      kind: 'pet',
      petId: REX,
    });
    expect(classifyRecord(rec('MODIFY', pet(REX), pet(REX, { frenchCategory: 1 })))).toEqual({
      kind: 'pet',
      petId: REX,
    });
    expect(classifyRecord(rec('MODIFY', pet(REX), pet(REX, { status: 'archived' })))).toEqual({
      kind: 'pet',
      petId: REX,
    });
  });

  it('[FR-164] a pet with status deleting is skipped; a Pet INSERT is ignored', () => {
    expect(
      classifyRecord(rec('MODIFY', pet(REX), pet(REX, { status: 'deleting' }))),
    ).toBeUndefined();
    expect(classifyRecord(rec('INSERT', undefined, pet(REX)))).toBeUndefined();
  });

  it('[FR-164] identification and passport changes are evaluated', () => {
    expect(
      classifyRecord(
        rec(
          'MODIFY',
          { ...pet(REX), entityType: 'PetIdentification' },
          { ...pet(REX), entityType: 'PetIdentification', chip: '1' },
        ),
      ),
    ).toEqual({ kind: 'pet', petId: REX });
    expect(
      classifyRecord(rec('INSERT', undefined, { ...pet(REX), entityType: 'Passport' })),
    ).toEqual({ kind: 'pet', petId: REX });
  });

  it('[F-15] HealthRecord MODIFY is evaluated only when a fact field differs', () => {
    expect(
      classifyRecord(
        rec('MODIFY', health(REX), health(REX, { notes: 'x', docLinkCount: 2, searchText: 'y' })),
      ),
    ).toBeUndefined();
    expect(
      classifyRecord(rec('MODIFY', health(REX), health(REX, { validUntil: '2027-01-01' }))),
    ).toEqual({ kind: 'pet', petId: REX });
    expect(classifyRecord(rec('INSERT', undefined, health(REX)))).toEqual({
      kind: 'pet',
      petId: REX,
    });
  });

  it('[FR-164] antiparasitic only for echinococcus; other categories never', () => {
    const ap = (type: string) => health(REX, { category: 'antiparasitic', type });
    expect(classifyRecord(rec('INSERT', undefined, ap('flea')))).toBeUndefined();
    expect(classifyRecord(rec('INSERT', undefined, ap('echinococcus')))).toEqual({
      kind: 'pet',
      petId: REX,
    });
    expect(classifyRecord(rec('MODIFY', ap('echinococcus'), ap('flea')))).toEqual({
      kind: 'pet',
      petId: REX,
    });
    expect(
      classifyRecord(rec('INSERT', undefined, health(REX, { category: 'visit' }))),
    ).toBeUndefined();
  });

  it('[F-14] a REMOVE by the service (TTL) is ignored; a user REMOVE is evaluated', () => {
    const ttl = { userIdentity: { type: 'Service', principalId: 'dynamodb.amazonaws.com' } };
    expect(classifyRecord(rec('REMOVE', health(REX), undefined, ttl))).toBeUndefined();
    expect(classifyRecord(rec('REMOVE', health(REX), undefined))).toEqual({
      kind: 'pet',
      petId: REX,
    });
  });

  it('[FR-204] RulesCatalog: only a published list that grew starts a publication', () => {
    const cat = (published: unknown[], extra: Record<string, unknown> = {}) => ({
      PK: 'RULES#pack',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published,
      ...extra,
    });
    const v1 = { versionId: '2026.0001' };
    const v2 = { versionId: '2026.0002' };
    expect(classifyRecord(rec('MODIFY', cat([v1]), cat([v1, v2])))).toEqual({
      kind: 'publication',
      versionId: '2026.0002',
    });
    expect(
      classifyRecord(rec('MODIFY', cat([v1]), cat([v1], { draft: { versionId: 'd' } }))),
    ).toBeUndefined();
    expect(classifyRecord(rec('MODIFY', cat([v1, v2]), cat([v1])))).toBeUndefined();
    expect(classifyRecord(rec('MODIFY', undefined, cat([v1])))).toEqual({
      kind: 'publication',
      versionId: '2026.0001',
    });
    expect(classifyRecord(rec('INSERT', undefined, cat([v1])))).toBeUndefined();
  });
});

describe('handleStreamEvent', () => {
  it('[FR-164] a Pet weight MODIFY makes no read and no evaluation', async () => {
    linkTrip(REX);
    const out = await handleStreamEvent(batch(rec('MODIFY', pet(REX), pet(REX, { weightKg: 12 }))));
    expect(out).toEqual({ batchItemFailures: [] });
    expect(ddb.calls()).toHaveLength(0);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('[FR-164] [NFR-034] two pets of the same trip and a duplicate record re-evaluate the trip once', async () => {
    linkTrip(REX);
    linkTrip(MIA);
    trips[`TRIP#${TRIP}`] = tripItem({ petIds: [REX, MIA] });
    const change = rec('MODIFY', pet(REX), pet(REX, { species: 'cat' }));
    const out = await handleStreamEvent(
      batch(change, { ...change }, rec('MODIFY', pet(MIA), pet(MIA, { birthDate: '2020-01-01' }))),
    );
    expect(out.batchItemFailures).toEqual([]);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledTimes(1);
    expect(store.mock.calls[0]![0]).toMatchObject({
      sub: SUB,
      trigger: 'pet_change',
      resultHash: HASH_B,
    });
    expect(typeof store.mock.calls[0]![0].notify).toBe('function');
  });

  it('[FR-164] a record delivered again finds the stored hash and stores no second result', async () => {
    linkTrip(REX);
    trips[`TRIP#${TRIP}`] = tripItem({
      petIds: [REX],
      latest: { ...(tripItem().latest as object), resultHash: HASH_B },
    });
    const out = await handleStreamEvent(
      batch(rec('MODIFY', pet(REX), pet(REX, { species: 'cat' }))),
    );
    expect(out.batchItemFailures).toEqual([]);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
  });

  it('[FR-164] a past trip is skipped before any evaluation', async () => {
    linkTrip(REX);
    trips[`TRIP#${TRIP}`] = tripItem({
      petIds: [REX],
      lastDay: '2026-12-01',
      returnDate: '2026-12-01',
    });
    await handleStreamEvent(batch(rec('MODIFY', pet(REX), pet(REX, { species: 'cat' }))));
    expect(evaluate).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });

  it('[NFR-034] a failing trip reports the sequence numbers of its records, the others succeed', async () => {
    linkTrip(REX, TRIP);
    linkTrip(MIA, TRIP2);
    evaluate.mockImplementation((args: any) =>
      args.petIds.includes(MIA)
        ? Promise.reject(new Error('boom'))
        : Promise.resolve(okEvaluation({ resultHash: HASH_B })),
    );
    const a = rec('MODIFY', pet(REX), pet(REX, { species: 'cat' }));
    const b = rec('MODIFY', pet(MIA), pet(MIA, { species: 'cat' }));
    const out = await handleStreamEvent(batch(a, b));
    expect(out.batchItemFailures).toEqual([{ itemIdentifier: b.dynamodb.SequenceNumber }]);
    expect(store).toHaveBeenCalledTimes(1);
  });

  it('[NFR-014] [SC-m5] the worker logs ids and codes only: no trip name, pet name or rule text', async () => {
    linkTrip(REX, TRIP);
    trips[`TRIP#${TRIP}`] = tripItem({ tripId: TRIP, petIds: [REX], name: 'Trip-Secret-Name' });
    linkTrip(MIA, TRIP2);
    evaluate.mockImplementation((args: any) =>
      args.petIds.includes(MIA)
        ? Promise.reject(new Error('boom Trip-Secret-Name'))
        : Promise.resolve(okEvaluation({ resultHash: HASH_B })),
    );
    const logs = await captureLogs();
    await handleStreamEvent(
      batch(
        rec('MODIFY', pet(REX), pet(REX, { species: 'cat', name: 'Rex-Secret-Name' })),
        rec('MODIFY', pet(MIA), pet(MIA, { species: 'cat' })),
      ),
    );
    expect(logs.text()).toContain('TripReevaluationFailed');
    logs.expectClean('Trip-Secret-Name', 'Rex-Secret-Name', '2026-12-30');
  });

  it('[NFR-034] a failing link read reports the records of that pet', async () => {
    ddb.on(QueryCommand).rejects(new Error('throttled'));
    const a = rec('MODIFY', pet(REX), pet(REX, { species: 'cat' }));
    const out = await handleStreamEvent(batch(a));
    expect(out.batchItemFailures).toEqual([{ itemIdentifier: a.dynamodb.SequenceNumber }]);
  });

  it('[FR-204] a publication starts one fan-out chain (twice in a batch: once); the pet path is not touched', async () => {
    const cat = (published: unknown[]) => ({
      PK: 'RULES#pack',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published,
    });
    const v1 = { versionId: '2026.0001' };
    const v2 = { versionId: '2026.0002' };
    const out = await handleStreamEvent(
      batch(rec('MODIFY', cat([v1]), cat([v1, v2])), rec('MODIFY', cat([v1]), cat([v1, v2]))),
    );
    expect(out.batchItemFailures).toEqual([]);
    expect(invoked).toEqual([
      {
        name: 'trip-reevaluator-dev',
        type: 'Event',
        payload: {
          kind: 'fanout',
          versionId: '2026.0002',
          anchorMonth: expect.stringMatching(/^\d{4}-\d{2}$/),
          monthIndex: -1,
          lastEvaluatedKey: null,
        },
      },
    ]);
    // Only the CR-06 marker is written (no pet or trip read).
    expect(ddb.calls().map((c) => c.args[0].constructor.name)).toEqual(['PutCommand']);
  });

  it('[NFR-034] [CR-06] a redelivered publication record does not start a second chain', async () => {
    ddb
      .on(PutCommand)
      .resolvesOnce({})
      .rejects(Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' }));
    const cat = (published: unknown[]) => ({
      PK: 'RULES#pack',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published,
    });
    const r = () => rec('MODIFY', cat([]), cat([{ versionId: '2026.0003' }]));
    expect((await handleStreamEvent(batch(r()))).batchItemFailures).toEqual([]);
    expect((await handleStreamEvent(batch(r()))).batchItemFailures).toEqual([]);
    expect(invoked).toHaveLength(1);
  });

  it('[NFR-034] a fan-out start that fails reports the catalogue record for a retry', async () => {
    setFanoutDeps({ lambda: { send: () => Promise.reject(new Error('denied')) } });
    const cat = (published: unknown[]) => ({
      PK: 'RULES#pack',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published,
    });
    const r = rec('MODIFY', cat([]), cat([{ versionId: '2026.0001' }]));
    const out = await handleStreamEvent(batch(r));
    expect(out.batchItemFailures).toEqual([{ itemIdentifier: r.dynamodb.SequenceNumber }]);
  });

  it('[NFR-034] an unreadable record is skipped, not retried forever', async () => {
    const bad = {
      eventName: 'MODIFY',
      dynamodb: { SequenceNumber: '1', NewImage: { PK: { Z: 'x' } } },
    } as any;
    const out = await handleStreamEvent(batch(bad));
    expect(out.batchItemFailures).toEqual([]);
  });
});

describe('handler', () => {
  it('[FR-204] routes a stream batch and a fan-out payload', async () => {
    expect(await handler(batch())).toEqual({ batchItemFailures: [] });
    setFanoutDeps({
      readCatalog: () => Promise.resolve({ published: [{ versionId: 'v' }] } as any),
      lambda: { send: () => Promise.resolve({}) },
    });
    ddb.on(QueryCommand).resolves({ Items: [] });
    const out: any = await handler({
      kind: 'fanout',
      versionId: 'v',
      anchorMonth: '2026-12',
      monthIndex: 0,
      lastEvaluatedKey: null,
    });
    expect(out).toMatchObject({ evaluated: 0, continued: false });
    await expect(handler({ nope: 1 })).rejects.toThrow();
    expect(HASH_A).toHaveLength(64);
  });
});
