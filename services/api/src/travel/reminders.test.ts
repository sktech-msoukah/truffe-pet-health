// Tests of the trip reminders (010 CL-20, CL-21, D10; AP-80) [US-056] [FR-171] [FR-172] [NFR-034].
// The 004 `createSeries` / `cancelSeries` / `getSeriesItem` are stubbed: the tests assert what is sent to them.
import { BatchGetCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  cancelSeriesByKey: vi.fn(),
  getSeriesItem: vi.fn(),
}));
vi.mock('../reminders/series.ts', () => series);

import {
  applyDefaultReminderChange,
  createDeadlineReminders,
  defaultReminderKey,
  defaultReminderView,
  deriveProposals,
  ownerEntry,
  planDefaultReminder,
  resolveDefaultReminderUpdate,
  withCreatedFlags,
  type ReminderPet,
  type TripReminderSource,
} from './reminders.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = 'sub-owner-0001';
const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1L2';
const REX = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const MAX = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const OWNER = { timeZone: 'Europe/Paris', lang: 'en' as const };
const PETS: ReminderPet[] = [
  { petId: REX, status: 'active', name: 'Rex' },
  { petId: MAX, status: 'active', name: 'Max' },
];
const trip = (over: Partial<TripReminderSource> = {}): TripReminderSource => ({
  tripId: TRIP,
  destination: 'DE',
  entryDate: '2026-12-20',
  entryTime: null,
  entryAtUtc: '2026-12-20T11:00:00Z',
  petIds: [REX, MAX],
  ...over,
});
const at = (iso: string) => new Date(iso);

beforeEach(() => {
  ddb.reset();
  vi.resetAllMocks();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('default reminder plan (CL-20)', () => {
  it('[FR-172] [US-056] entry 2026-12-20, both leads in the future: 30 and 7 days, key trip#<id>#default#<date>', () => {
    const plan = planDefaultReminder({
      sub: SUB,
      trip: trip(),
      pets: PETS,
      owner: OWNER,
      now: at('2026-11-10T10:00:00Z'),
    })!;
    expect(plan.input.body.leadDays).toEqual([30, 7]);
    expect(plan.input.idempotencyKey).toBe(`trip#${TRIP}#default#2026-12-20`);
    expect(plan.input.kind).toBe('trip');
    expect(plan.input.sourceTripId).toBe(TRIP);
    expect(plan.input.body).toMatchObject({
      petId: REX,
      category: 'travel',
      dueDate: '2026-12-20',
      recurrence: { type: 'none' },
    });
    expect(plan.input.body.title).toBe('Trip to Germany: 20/12/2026');
    expect(plan.field).toMatchObject({ petId: REX, entryDate: '2026-12-20' });
    expect(defaultReminderKey(TRIP, '2026-12-20')).toBe(plan.input.idempotencyKey);
  });

  it('[FR-172] [US-056] 2026-11-20 already past: only the 2026-12-13 reminder (7-day lead)', () => {
    const plan = planDefaultReminder({
      sub: SUB,
      trip: trip(),
      pets: PETS,
      owner: OWNER,
      now: at('2026-11-25T10:00:00Z'),
    })!;
    expect(plan.input.body.leadDays).toEqual([7]);
  });

  it('[FR-172] an entry 20 days ahead keeps only the 7-day lead', () => {
    const plan = planDefaultReminder({
      sub: SUB,
      trip: trip(),
      pets: PETS,
      owner: OWNER,
      now: at('2026-11-30T10:00:00Z'),
    })!;
    expect(plan.input.body.leadDays).toEqual([7]);
  });

  it('[FR-172] an entry 5 days ahead creates no default reminder', () => {
    expect(
      planDefaultReminder({
        sub: SUB,
        trip: trip(),
        pets: PETS,
        owner: OWNER,
        now: at('2026-12-15T10:00:00Z'),
      }),
    ).toBeUndefined();
  });

  it('[FR-172] the anchor is the first active pet in the trip order', () => {
    const pets: ReminderPet[] = [{ ...PETS[0]!, status: 'archived' }, PETS[1]!];
    const plan = planDefaultReminder({
      sub: SUB,
      trip: trip(),
      pets,
      owner: OWNER,
      now: at('2026-11-10T10:00:00Z'),
    })!;
    expect(plan.field.petId).toBe(MAX);
    expect(
      planDefaultReminder({
        sub: SUB,
        trip: trip(),
        pets: pets.map((p) => ({ ...p, status: 'archived' as const })),
        owner: OWNER,
        now: at('2026-11-10T10:00:00Z'),
      }),
    ).toBeUndefined();
  });

  it('[FR-172] date and time are read in the owner zone, the time only when the trip has one', () => {
    expect(ownerEntry('2026-12-20T23:30:00Z', '10:00', 'Europe/Paris')).toEqual({
      date: '2026-12-21',
      time: '00:30',
    });
    expect(ownerEntry('2026-12-20T23:30:00Z', null, 'Europe/Paris')).toEqual({
      date: '2026-12-21',
    });
  });

  it('[FR-172] the title is in the owner language and clipped', () => {
    const plan = planDefaultReminder({
      sub: SUB,
      trip: trip(),
      pets: PETS,
      owner: { timeZone: 'Europe/Paris', lang: 'fr' },
      now: at('2026-11-10T10:00:00Z'),
    })!;
    expect(plan.input.body.title.replace(/[\u00a0\u202f]/g, ' ')).toBe(
      'Voyage vers Allemagne : 20/12/2026',
    );
  });
});

describe('default reminder update (CL-20)', () => {
  const now = at('2026-11-10T10:00:00Z');
  const OLD = { petId: REX, seriesId: 'S1', entryDate: '2026-12-20' };
  const moved = trip({
    entryDate: '2026-12-22',
    entryAtUtc: '2026-12-22T11:00:00Z',
    defaultReminder: OLD,
  });
  const resolve = (t: TripReminderSource, pets = PETS) =>
    resolveDefaultReminderUpdate({ sub: SUB, trip: t, pets, owner: OWNER, now });

  it('[FR-172] an unchanged pending series follows the entry date: cancelled and recreated', async () => {
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 1 });
    const change = await resolve(moved);
    expect(change.cancel).toEqual({ petId: REX, seriesId: 'S1' });
    expect(change.create?.input.idempotencyKey).toBe(`trip#${TRIP}#default#2026-12-22`);
    expect(change.field).toMatchObject({ entryDate: '2026-12-22' });
    expect(change.changed).toBe(true);
  });

  it('[FR-172] a user-edited series (version > 1) is not moved', async () => {
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 2 });
    const change = await resolve(moved);
    expect(change).toEqual({ field: OLD, changed: false });
  });

  it('[FR-172] a deleted series is never recreated: the field is flagged deleted', async () => {
    series.getSeriesItem.mockResolvedValue(undefined);
    const change = await resolve(moved);
    expect(change.create).toBeUndefined();
    expect(change.field).toEqual({ ...OLD, deleted: true });
    const again = await resolve(trip({ ...moved, defaultReminder: { ...OLD, deleted: true } }));
    expect(again).toEqual({ field: { ...OLD, deleted: true }, changed: false });
    expect(series.getSeriesItem).toHaveBeenCalledTimes(1);
  });

  it('[FR-172] a series cancelled by the user is treated as deleted', async () => {
    series.getSeriesItem.mockResolvedValue({
      state: 'cancelled',
      cancelReason: 'user',
      version: 2,
    });
    expect((await resolve(moved)).create).toBeUndefined();
  });

  it('[FR-172] a series cancelled with its archived anchor pet is re-anchored on the next save', async () => {
    series.getSeriesItem.mockResolvedValue({
      state: 'cancelled',
      cancelReason: 'pet_inactive',
      version: 1,
    });
    const t = trip({ defaultReminder: OLD });
    const change = await resolve(t, [{ ...PETS[0]!, status: 'archived' }, PETS[1]!]);
    expect(change.create?.field.petId).toBe(MAX);
    expect(change.cancel).toBeUndefined();
  });

  it('[FR-172] same date and same active anchor: nothing to do', async () => {
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 1 });
    expect(await resolve(trip({ defaultReminder: OLD }))).toEqual({ field: OLD, changed: false });
  });

  it('[FR-172] the new date has no future lead: the series is cancelled and the field removed', async () => {
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 1 });
    const change = await resolveDefaultReminderUpdate({
      sub: SUB,
      trip: moved,
      pets: PETS,
      owner: OWNER,
      now: at('2026-12-21T10:00:00Z'),
    });
    expect(change).toMatchObject({ field: undefined, changed: true, cancel: { seriesId: 'S1' } });
    expect(change.create).toBeUndefined();
  });

  it('[FR-172] no stored field: a new plan is made, none when no lead is in the future', async () => {
    const change = await resolve(trip());
    expect(change.create?.field.entryDate).toBe('2026-12-20');
    expect(series.getSeriesItem).not.toHaveBeenCalled();
  });

  it('[FR-172] apply: cancel by key (an already gone series is a no-op) then createSeries', async () => {
    series.cancelSeriesByKey.mockResolvedValue('skipped');
    series.createSeries.mockResolvedValue({ replay: false });
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 1 });
    const change = await resolve(moved);
    await applyDefaultReminderChange(SUB, change);
    expect(series.cancelSeriesByKey).toHaveBeenCalledWith({ sub: SUB, petId: REX, seriesId: 'S1' });
    expect(series.createSeries).toHaveBeenCalledTimes(1);
    const createInput = series.createSeries.mock.calls[0]![0] as { idempotencyKey: string };
    expect(createInput.idempotencyKey).toBe(`trip#${TRIP}#default#2026-12-22`);
  });

  it('[FR-172] the view flags a moved entry and a deleted series', async () => {
    series.getSeriesItem.mockResolvedValue({ state: 'active', version: 2 });
    expect(await defaultReminderView(moved, 'Europe/Paris')).toEqual({
      seriesId: 'S1',
      petId: REX,
      matchesEntry: false,
      deleted: false,
    });
    series.getSeriesItem.mockResolvedValue(undefined);
    expect(
      (await defaultReminderView(trip({ defaultReminder: OLD }), 'Europe/Paris'))?.deleted,
    ).toBe(true);
    expect(await defaultReminderView(trip(), 'Europe/Paris')).toBeUndefined();
  });
});

const item = (deadlines: unknown[]) => ({ item: 'x', deadlines });
const result = (petId: string, deadlines: unknown[]) =>
  ({ pets: [{ petId, overall: 'action_needed', items: [item(deadlines)] }] }) as never;

describe('deadline proposals (CL-21)', () => {
  const now = at('2026-12-10T10:00:00Z');
  const derive = (r: never, when = now) =>
    deriveProposals({
      sub: SUB,
      trip: { tripId: TRIP, destination: 'IE' },
      result: r,
      pets: PETS,
      owner: OWNER,
      now: when,
    });

  it('[FR-171] [US-056] window 15/12/2026 10:00Z to 19/12/2026 10:00Z: opening and 24 hours before closing', () => {
    const p = derive(
      result(REX, [
        { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
        { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
      ]),
    );
    expect(p.map((x) => [x.kind, x.dueDate, x.dueTime, x.at, x.leadDays])).toEqual([
      ['ech_window_opens', '2026-12-15', '11:00', '2026-12-15T10:00:00Z', [0]],
      ['ech_window_closes_soon', '2026-12-18', '11:00', '2026-12-18T10:00:00Z', [0]],
    ]);
    expect(p[0]!.proposalId).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(p[0]!.proposalId).not.toBe(p[1]!.proposalId);
    expect(p[0]!.title).toBe('Echinococcus treatment window opens: Rex, Ireland trip');
    expect(p.every((x) => !x.created && x.petId === REX)).toBe(true);
  });

  it('[FR-171] [CL-13] [SC-m1] a passed item (done echinococcus treatment, legacy passport that passes) gets no proposal', () => {
    const passed = (deadlines: unknown[]) =>
      ({
        pets: [{ petId: REX, overall: 'pass', items: [{ item: 'x', status: 'pass', deadlines }] }],
      }) as never;
    expect(
      derive(
        passed([
          { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
          { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
          { kind: 'passport_before', date: '2027-03-01' },
        ]),
      ),
    ).toEqual([]);
    const open = {
      pets: [
        {
          petId: REX,
          overall: 'action_needed',
          items: [
            {
              item: 'a',
              status: 'pass',
              deadlines: [{ kind: 'window_start', at: '2026-12-15T10:00:00Z' }],
            },
            {
              item: 'b',
              status: 'action_needed',
              deadlines: [{ kind: 'vaccinate_by', date: '2026-12-25' }],
            },
          ],
        },
      ],
    } as never;
    expect(derive(open).map((x) => x.kind)).toEqual(['vaccinate_by']);
  });

  it('[FR-171] ids are deterministic and depend on trip, pet, kind and value', () => {
    const r = result(REX, [{ kind: 'window_start', at: '2026-12-15T10:00:00Z' }]);
    expect(derive(r)[0]!.proposalId).toBe(derive(r)[0]!.proposalId);
    const other = derive(result(REX, [{ kind: 'window_start', at: '2026-12-15T11:00:00Z' }]));
    expect(other[0]!.proposalId).not.toBe(derive(r)[0]!.proposalId);
  });

  it('[FR-171] vaccinate_by 25/12/2026 (leads 7 and 0) and passport_before due the day before the cut-off (leads 30, 7)', () => {
    const p = derive(
      result(MAX, [
        { kind: 'vaccinate_by', date: '2026-12-25' },
        { kind: 'passport_before', date: '2027-03-01' },
      ]),
    );
    expect(p.map((x) => [x.kind, x.dueDate, x.dueTime, x.leadDays])).toEqual([
      ['vaccinate_by', '2026-12-25', null, [7, 0]],
      ['passport_before', '2027-02-28', null, [30, 7]],
    ]);
    expect(p[0]!.title).toBe('Rabies vaccination deadline: Max, Ireland trip');
  });

  it('[FR-171] only proposals due today or later with a future lead are listed', () => {
    const r = result(REX, [
      { kind: 'window_start', at: '2026-12-09T10:00:00Z' },
      { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
      { kind: 'vaccinate_by', date: '2026-12-10' },
      { kind: 'passport_before', date: '2026-12-12' },
    ]);
    const kinds = derive(r).map((x) => [x.kind, x.leadDays]);
    expect(kinds).toEqual([
      ['ech_window_closes_soon', [0]],
      ['vaccinate_by', [0]],
    ]);
  });

  it('[FR-171] "closing soon" is not proposed before the window opens', () => {
    const p = derive(
      result(REX, [
        { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
        { kind: 'window_end', at: '2026-12-15T20:00:00Z' },
      ]),
    );
    expect(p.map((x) => x.kind)).toEqual(['ech_window_opens']);
  });

  it('[FR-171] [NFR-010] created = the series exists and is active (BatchGetItem, SC)', async () => {
    const proposals = derive(
      result(REX, [
        { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
        { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
      ]),
    );
    const first = proposals[0]!;
    const sid = (await import('./reminders.ts')).deadlineSeriesId(SUB, TRIP, first.proposalId);
    ddb.on(BatchGetCommand).resolves({
      Responses: { main: [{ PK: `PET#${REX}`, SK: `RSER#${sid}`, ownerId: SUB, state: 'active' }] },
    });
    const flagged = await withCreatedFlags(SUB, TRIP, proposals);
    expect(flagged.map((x) => x.created)).toEqual([true, false]);
    expect(flagged[0]!.seriesId).toBe(sid);
    const input = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input;
    expect(input.RequestItems!.main!.ConsistentRead).toBe(true);
    expect(await withCreatedFlags(SUB, TRIP, [])).toEqual([]);
  });

  it('[FR-171] a cancelled series is not "created"', async () => {
    const proposals = derive(result(REX, [{ kind: 'window_start', at: '2026-12-15T10:00:00Z' }]));
    const sid = (await import('./reminders.ts')).deadlineSeriesId(
      SUB,
      TRIP,
      proposals[0]!.proposalId,
    );
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        main: [{ PK: `PET#${REX}`, SK: `RSER#${sid}`, ownerId: SUB, state: 'cancelled' }],
      },
    });
    expect((await withCreatedFlags(SUB, TRIP, proposals))[0]!.created).toBe(false);
  });
});

describe('create deadline reminders (CL-21)', () => {
  const proposals = deriveProposals({
    sub: SUB,
    trip: { tripId: TRIP, destination: 'IE' },
    result: result(REX, [
      { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
      { kind: 'vaccinate_by', date: '2026-12-25' },
    ]),
    pets: PETS,
    owner: OWNER,
    now: at('2026-12-10T10:00:00Z'),
  });
  const now = at('2026-12-10T10:00:00Z');

  it('[FR-171] goes through createSeries with kind trip_deadline, sourceTripId and the deterministic key', async () => {
    series.createSeries.mockImplementation((i: { idempotencyKey: string }) =>
      Promise.resolve({
        seriesId: `S-${i.idempotencyKey}`,
        replay: false,
        series: { state: 'active' },
      }),
    );
    const out = await createDeadlineReminders({
      sub: SUB,
      tripId: TRIP,
      chosen: [proposals[0]!],
      now,
    });
    expect(out.created).toHaveLength(1);
    const call = series.createSeries.mock.calls[0]![0] as Record<string, unknown>;
    expect(call).toMatchObject({
      sub: SUB,
      kind: 'trip_deadline',
      sourceTripId: TRIP,
      idempotencyKey: `trip#${TRIP}#${proposals[0]!.proposalId}`,
      body: {
        petId: REX,
        category: 'travel',
        dueDate: '2026-12-15',
        dueTime: '11:00',
        leadDays: [0],
      },
    });
  });

  it('[FR-171] [NFR-034] "create all" after one by one: the first is not duplicated', async () => {
    series.createSeries.mockResolvedValue({
      seriesId: 'S2',
      replay: false,
      series: { state: 'active' },
    });
    const withFirstCreated = [{ ...proposals[0]!, created: true }, proposals[1]!];
    const out = await createDeadlineReminders({
      sub: SUB,
      tripId: TRIP,
      chosen: withFirstCreated,
      now,
    });
    expect(out.created.map((r) => r.proposalId)).toEqual([proposals[1]!.proposalId]);
    expect(out.existing.map((r) => r.proposalId)).toEqual([proposals[0]!.proposalId]);
    expect(series.createSeries).toHaveBeenCalledTimes(1);
  });

  it('[FR-171] [NFR-034] a replay of the same key is reported as existing', async () => {
    series.createSeries.mockResolvedValue({
      seriesId: 'S1',
      replay: true,
      series: { state: 'active' },
    });
    const out = await createDeadlineReminders({ sub: SUB, tripId: TRIP, chosen: proposals, now });
    expect(out.created).toEqual([]);
    expect(out.existing).toHaveLength(2);
  });
});
