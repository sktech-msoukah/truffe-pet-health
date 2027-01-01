// Tests of the trip change notification and the shared re-evaluation step (010 CL-16; data-model 2.5, F-02, F-03) [FR-164] [NFR-034].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped mock inputs */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { notificationIdAt } from '@truffe-pet-health/shared/model/keys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canceled } from '../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  CORE,
  HASH_A,
  HASH_B,
  NOW,
  REX,
  SUB,
  TRIP,
  okEvaluation,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
} from './plan-test-helpers.ts';
import type { ResultCore } from './hash.ts';
import { buildNotify, changeReason, reevaluateTrip, setReevaluateDeps } from './notify.ts';
import { storeEvaluation } from './write.ts';

const ddb = mockClient(DynamoDBDocumentClient);
beforeEach(() => setupPlanTest(ddb));
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setReevaluateDeps();
  teardownPlanTest();
});

const item = (status: string, reasonKey = 'ok') =>
  ({ item: 'rabies_entry', status, reasonKey }) as any;
const failCore = (): ResultCore => ({
  ...CORE,
  overall: 'fail',
  pets: [{ petId: REX, overall: 'fail', items: [item('fail', 'valid_until_missing')] }],
});
const previous = (hash = HASH_A) => ({
  ...resultItem('2026-12-09T08:00:00.000Z', hash),
  pets: [{ petId: REX, overall: 'action_needed', items: [item('action_needed')] }],
});
const profile = { timeZone: 'Europe/Paris', sendTime: '09:00', emailReminders: true };
const args = (over: Record<string, unknown> = {}) => ({
  sub: SUB,
  tripId: TRIP,
  destination: 'IE',
  core: failCore(),
  resultHash: HASH_B,
  evaluatedAt: NOW,
  previous: previous(),
  profile,
  now: NOW,
  ...over,
});
const createdAt = new Date('2026-12-10T10:02:30.000Z');

describe('buildNotify', () => {
  it('[FR-164] notification: type, title key, codes-only params, link, id from the result hash', () => {
    const out = buildNotify(args())(tripItem(), createdAt)!;
    const put = (out.notification as any).Put;
    const id = notificationIdAt(NOW.toISOString(), `trip#${TRIP}#${HASH_B}`);
    expect(put.Item).toMatchObject({
      SK: `NOTIF#${id}`,
      type: 'trip_result_changed',
      titleKey: 'notifications.tripResultChanged.title',
      link: `/app/trips/${TRIP}`,
      params: {
        tripId: TRIP,
        destination: 'IE',
        from: 'action_needed',
        to: 'fail',
        reasonItem: 'rabies_entry',
        reasonKey: 'valid_until_missing',
      },
    });
    expect(put.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect((out.counters as any).Update.ExpressionAttributeNames['#un']).toBe(
      'unreadNotifications',
    );
  });

  it('[FR-164] [F-03] email entry: String Set channels, 004 attributes, key from the notification id (F-02)', () => {
    const out = buildNotify(args())(tripItem(), createdAt)!;
    const id = notificationIdAt(NOW.toISOString(), `trip#${TRIP}#${HASH_B}`);
    const e = (out.entry as any).Put.Item;
    expect(e.SK).toBe(`NE#TRIPCHG#${TRIP}#${id}`);
    expect(e.channels).toBeInstanceOf(Set);
    expect([...e.channels]).toEqual(['email']);
    expect(e).toMatchObject({
      entityType: 'NotificationEntry',
      kind: 'trip_change',
      status: 'pending',
      slot: '2026-12-10T10:05',
      sendAtUtc: '2026-12-10T10:05:00.000Z',
      localDate: '2026-12-10',
      localTime: '11:05',
      computedWith: { timeZone: 'Europe/Paris', sendTime: '09:00' },
      attempts: 0,
      tripId: TRIP,
      version: 1,
    });
    expect(e.GSI2PK).toMatch(/^SLOT#2026-12-10T10:05#\d+$/);
    expect(e.GSI2SK).toBe(`${SUB}#${e.SK}`);
    expect(e.params.destination).toBe('IE');
    expect(typeof e.expiresAt).toBe('number');
    expect((out.entry as any).Put.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('[FR-164] no email entry when the 004 email preference is off', () => {
    const out = buildNotify(args({ profile: { ...profile, emailReminders: false } }))(
      tripItem(),
      createdAt,
    )!;
    expect(out.entry).toBeUndefined();
    expect(out.notification).toBeDefined();
  });

  it('[FR-164] [NFR-034] no notification when the overall is unchanged, the trip has no latest, or the trip is past', () => {
    const build = buildNotify(args());
    expect(
      build(tripItem({ latest: { ...(tripItem().latest as object), overall: 'fail' } }), createdAt),
    ).toBeUndefined();
    expect(build(tripItem({ latest: undefined }), createdAt)).toBeUndefined();
    expect(
      build(tripItem({ lastDay: '2026-12-01', returnDate: '2026-12-01' }), createdAt),
    ).toBeUndefined();
  });

  it('[FR-164] the reason is left out when the read result is not the trip latest (a newer store happened)', () => {
    const out = buildNotify(args({ previous: previous('c'.repeat(64)) }))(tripItem(), createdAt)!;
    const params = (out.notification as any).Put.Item.params;
    expect(params.reasonItem).toBeUndefined();
    expect(params.from).toBe('action_needed');
  });
});

describe('changeReason', () => {
  it('[FR-164] first changed item in pet order, then trip items; rules_unavailable as a key', () => {
    expect(changeReason(previous(), failCore())).toEqual({
      reasonItem: 'rabies_entry',
      reasonKey: 'valid_until_missing',
    });
    expect(changeReason(undefined, failCore())).toEqual({});
    const unavailable: ResultCore = {
      ...CORE,
      overall: 'cannot_determine',
      reason: 'rules_unavailable',
      pets: [],
    };
    expect(changeReason(previous(), unavailable)).toEqual({ reasonKey: 'rules_unavailable' });
  });
});

describe('reevaluateTrip', () => {
  const useDeps = (over: Record<string, unknown> = {}) =>
    setReevaluateDeps({
      now: () => NOW,
      evaluate: vi.fn().mockResolvedValue({
        ...okEvaluation({ resultHash: HASH_B }),
        evaluation: { ...okEvaluation({ resultHash: HASH_B }).evaluation, core: failCore() },
      }),
      readLatestResult: vi.fn().mockResolvedValue(previous()),
      ...over,
    });

  it('[FR-164] [NFR-034] a changed overall stores the result with the notification and the email entry in one transaction (<= 10 items)', async () => {
    useDeps();
    world.results = [previous()];
    const out = await reevaluateTrip(tripItem(), 'pet_change');
    expect(out).toEqual({ status: 'stored', notified: true });
    expect(world.txs).toHaveLength(1);
    const items = txItems();
    expect(items.length).toBeLessThanOrEqual(10);
    const puts = items.filter((i) => 'Put' in i).map((i) => (i as any).Put.Item.SK as string);
    expect(puts.some((sk) => sk.startsWith('NOTIF#'))).toBe(true);
    expect(puts.some((sk) => sk.startsWith('NE#TRIPCHG#'))).toBe(true);
    expect(puts.some((sk) => sk.includes('#RES#'))).toBe(true);
    const params = (items.find((i) => (i as any).Put?.Item?.SK?.startsWith('NOTIF#')) as any).Put
      .Item.params;
    expect(Object.keys(params).sort()).toEqual([
      'destination',
      'from',
      'reasonItem',
      'reasonKey',
      'to',
      'tripId',
    ]);
  });

  it('[I-4] [NFR-010] a trip whose PK is not the owner partition is not evaluated, stored or notified', async () => {
    const evaluate = vi.fn();
    useDeps({ evaluate });
    const out = await reevaluateTrip(tripItem({ PK: 'USER#someone-else' }), 'pet_change');
    expect(out).toEqual({ status: 'invalid' });
    expect(evaluate).not.toHaveBeenCalled();
    expect(world.txs).toHaveLength(0);
  });

  it('[CR-01] [FR-164] a PUT racing a stream re-evaluation (destination changed): conflict, no second write, no notification written', async () => {
    useDeps();
    world.results = [previous()];
    world.trips = [tripItem({ destination: 'ES', version: 4 })];
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    const out = await reevaluateTrip(tripItem(), 'pet_change');
    expect(out).toEqual({ status: 'conflict' });
    expect(world.txs).toHaveLength(1);
  });

  it('[FR-164] an unchanged overall stores the result without a notification', async () => {
    useDeps({
      evaluate: vi.fn().mockResolvedValue(okEvaluation({ resultHash: HASH_B })),
    });
    const out = await reevaluateTrip(tripItem(), 'rules_published');
    expect(out).toEqual({ status: 'stored', notified: false });
    expect(txItems().map((i) => Object.keys(i)[0])).not.toContain('Delete');
    expect(txItems().some((i) => (i as any).Put?.Item?.SK?.startsWith('NOTIF#'))).toBe(false);
  });

  it('[FR-164] the same stored hash writes nothing (duplicate record, duplicate chain)', async () => {
    useDeps({ evaluate: vi.fn().mockResolvedValue(okEvaluation({ resultHash: HASH_A })) });
    expect(await reevaluateTrip(tripItem(), 'pet_change')).toEqual({ status: 'unchanged' });
    expect(world.txs).toHaveLength(0);
  });

  it('[FR-164] a past trip is skipped before any evaluation', async () => {
    const evaluate = vi.fn();
    useDeps({ evaluate });
    const out = await reevaluateTrip(
      tripItem({ lastDay: '2026-12-01', returnDate: '2026-12-01' }),
      'pet_change',
    );
    expect(out).toEqual({ status: 'past' });
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('[FR-164] an unavailable pet and an invalid entry store nothing', async () => {
    useDeps({
      evaluate: vi
        .fn()
        .mockResolvedValue({ status: 'pet_unavailable', petId: REX, reason: 'deleting' }),
    });
    expect(await reevaluateTrip(tripItem(), 'pet_change')).toEqual({ status: 'pet_unavailable' });
    useDeps({
      evaluate: vi.fn().mockResolvedValue({
        status: 'invalid',
        field: 'entryTime',
        code: 'nonexistent_local_time',
      }),
    });
    expect(await reevaluateTrip(tripItem(), 'pet_change')).toEqual({ status: 'invalid' });
    expect(world.txs).toHaveLength(0);
  });

  it('[FR-164] uses the shared store (typed outcome passes through)', async () => {
    useDeps({ store: vi.fn().mockResolvedValue({ status: 'gone' }) });
    expect(await reevaluateTrip(tripItem(), 'pet_change')).toEqual({ status: 'gone' });
    expect(storeEvaluation).toBeTypeOf('function');
  });
});
