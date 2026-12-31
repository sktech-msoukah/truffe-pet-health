// Depth suite T033 [US-054] [US-056] [FR-164] [FR-172] [NFR-004] [NFR-034] [FR-204]: the REAL travel domain (`storeEvaluation`,
// `reevaluateTrip`, the stream handler and the publication fan-out of `trip-reevaluator`, `reminders`, the `trips` purge unit,
// the `api-travel` routes) over ONE in-memory table (007 `MemTable`, 009 transaction evaluator) and the 010 fake pets and
// rules catalogue. The Lambda client is captured and its payloads are replayed in-process (the continuation of the
// fan-out), the clocks are injected. Never AWS, never Bedrock, never SES.
//   US-054 pet change -> `action_needed` to `pass` notified exactly once (duplicates, retries, crash after commit, two pets);
//          publication fan-out over 250 trips in 3 months + past trips with a forced continuation (SC-010-004);
//          the trip half of 009 US-068 "Re-evaluation" with the `two-versions` catalogue;
//          past trips: listed, not re-evaluated, not notified, read-only.
//   US-056 the default reminder moves when the trip moves; pet purge with a shared trip; a 10-pet trip view under 1 s.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped table rows and response bodies of the scenario helpers */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SEED } from '../rules/test-helpers.ts';
import { BUNDLED_CATALOGS } from '@truffe-pet-health/rules-engine';
import { mockClient } from 'aws-sdk-client-mock';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idFromKey } from '../platform/deterministic-id.ts';
import type { PurgeCtx } from '../platform/partition-purge.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { setFanoutDeps, type FanoutEvent, type FanoutResult } from '../travel/fanout.ts';
import { computeResultHash, type ResultCore } from '../travel/hash.ts';
import { setReevaluateDeps } from '../travel/notify.ts';
import { purgeTripsUnit } from '../travel/purge-unit.ts';
import { handler as reevaluator } from '../travel/reevaluator.ts';
import * as T from './travel-world.ts';

// The 004 series module: an in-memory store (the series code itself is 004's, covered there).
const series = vi.hoisted(() => ({ store: new Map<string, any>(), calls: [] as string[] }));
vi.mock('../reminders/series.ts', () => ({
  createSeries: (input: any) => {
    const seriesId: string = idFromKey(input.sub, 'reminder', input.idempotencyKey);
    const key = `${input.body.petId}|${seriesId}`;
    const replay = series.store.has(key);
    if (!replay) {
      series.store.set(key, {
        seriesId,
        ownerId: input.sub,
        petId: input.body.petId,
        kind: input.kind,
        sourceTripId: input.sourceTripId,
        dueDate: input.body.dueDate,
        leadDays: input.body.leadDays,
        state: 'active',
        version: 1,
      });
      series.calls.push(`create:${input.idempotencyKey}`);
    }
    return Promise.resolve({ seriesId, replay, series: series.store.get(key) });
  },
  getSeriesItem: (petId: string, seriesId: string) =>
    Promise.resolve(series.store.get(`${petId}|${seriesId}`)),
  cancelSeriesByKey: (i: { sub: string; petId: string; seriesId: string }) => {
    const s = series.store.get(`${i.petId}|${i.seriesId}`);
    if (s?.ownerId !== i.sub || s.state !== 'active') return Promise.resolve('skipped');
    s.state = 'cancelled';
    s.cancelReason = 'user';
    series.calls.push(`cancel:${i.seriesId}`);
    return Promise.resolve('cancelled');
  },
  cancelSeries: () => Promise.resolve(),
  cancelTripSeries: () => Promise.resolve(),
}));

const ddb = mockClient(DynamoDBDocumentClient);
let world: T.TravelWorld;

beforeEach(() => {
  world = T.createTravelWorld(ddb);
  series.store.clear();
  series.calls.length = 0;
  T.addVersions(world.db, [T.makeVersion('2026.1', '2026-04-22')]);
  T.seedUser(world, T.OWNER);
});
afterEach(() => {
  T.disposeTravelWorld();
  expectAllCommandsSafe(ddb);
});

/** A dog of the owner with a valid rabies vaccination and a passport (the setup of the evaluation tests). */
function addDog(petId: string, over: Record<string, unknown> = {}): void {
  T.addPet(world.db, petId, { ownerId: T.OWNER, ...over });
  world.table.put({
    PK: `PET#${petId}`,
    SK: 'META',
    entityType: 'Pet',
    ownerId: T.OWNER,
    status: 'active',
    species: 'dog',
    name: `Pet ${petId.slice(-2)}`,
  });
  world.db.vaccinations.set(petId, [
    {
      recordId: `rec-${petId}`,
      date: '2026-05-01',
      isRabies: true,
      validFrom: '2026-05-22',
      validUntil: '2027-06-01',
    },
  ]);
  world.db.passports.set(petId, { SK: 'PASSPORT#p1', number: 'X', issueDate: '2026-05-10' });
}

const treatmentRow = (date = '2027-01-18') => ({
  recordId: 't1',
  type: 'echinococcus',
  date,
  time: '12:00',
  zone: 'Europe/Dublin',
  administeredBy: 'vet',
});
const treatmentImage = (petId: string, date = '2027-01-18') => ({
  PK: `PET#${petId}`,
  SK: `REC#antiparasitic#${date}#t1`,
  entityType: 'HealthRecord',
  category: 'antiparasitic',
  ...treatmentRow(date),
});

const unreadOf = T.unread;
const sequences = (event: { Records: any[] }): string[] =>
  event.Records.map((r) => r.dynamodb.SequenceNumber as string);

// ---------------------------------------------------------------------------
// US-054: a pet data change
// ---------------------------------------------------------------------------

describe('[US-054] [FR-164] [NFR-034] [SC-010-003] pet data change: one notification, whatever the delivery', () => {
  const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M2';

  /** Rex and Mia on a trip to Ireland in 20 days: no treatment yet, "action needed". */
  async function ireland(extra: Record<string, unknown> = {}): Promise<void> {
    addDog(T.REX);
    addDog(T.MIA);
    await T.seedEvaluatedTrip(world, {
      tripId: TRIP,
      petIds: [T.REX, T.MIA],
      entryDate: '2027-01-20',
    });
    // A later instant than the first result: two results of one trip never share a sort key.
    world.clock.advance(60_000);
    void extra;
  }

  it('the trip is action_needed without a treatment, and a re-evaluation without a change writes nothing', async () => {
    await ireland();
    expect(T.tripOf(world, TRIP)!.latest.overall).toBe('action_needed');
    expect(T.resultsOf(world, TRIP)).toHaveLength(1);
    const out: any = await reevaluator(
      T.batch(T.record('INSERT', undefined, treatmentImage(T.REX))),
    );
    expect(out.batchItemFailures).toEqual([]);
    expect(world.commits).toBe(0);
    expect(T.resultsOf(world, TRIP)).toHaveLength(1);
    expect(T.notifications(world)).toHaveLength(0);
  });

  it('[FR-164] action_needed -> pass: ONE notification and ONE email entry for duplicates and a replayed batch', async () => {
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    const event = T.batch(
      T.record('INSERT', undefined, treatmentImage(T.REX)),
      T.record('INSERT', undefined, treatmentImage(T.REX)), // the same change delivered twice
      T.record('INSERT', undefined, treatmentImage(T.MIA)), // the other pet of the same trip
    );
    const first: any = await reevaluator(event);
    expect(first.batchItemFailures).toEqual([]);
    expect(T.tripOf(world, TRIP)!.latest.overall).toBe('pass');
    expect(world.commits).toBe(1); // one trip, one evaluation, whatever the number of pets and records
    const [notif] = T.notifications(world);
    expect(T.notifications(world)).toHaveLength(1);
    expect(notif).toMatchObject({
      type: 'trip_result_changed',
      titleKey: 'notifications.tripResultChanged.title',
      link: `/app/trips/${TRIP}`,
      params: { tripId: TRIP, destination: 'IE', from: 'action_needed', to: 'pass' },
    });
    expect(unreadOf(world)).toBe(1);
    expect(T.emailEntries(world)).toHaveLength(1);
    expect(T.emailEntries(world)[0]).toMatchObject({ kind: 'trip_change', status: 'pending' });
    // Codes only: no pet name, no trip name (CL-29).
    expect(JSON.stringify(notif)).not.toMatch(/Pet \d\d|Trip"/);

    // Retry of the whole batch, then the same records again in a new batch: nothing more.
    for (const again of [event, T.batch(T.record('INSERT', undefined, treatmentImage(T.MIA)))]) {
      const out: any = await reevaluator(again);
      expect(out.batchItemFailures).toEqual([]);
    }
    expect(world.commits).toBe(1);
    expect(T.notifications(world)).toHaveLength(1);
    expect(unreadOf(world)).toBe(1);
    expect(T.emailEntries(world)).toHaveLength(1);
    expect(T.resultsOf(world, TRIP)).toHaveLength(2);
  });

  it('[FR-164] two pets, two deliveries: the first change (one pet ready) does not flip the overall, the second does, once', async () => {
    await ireland();
    world.db.treatments.set(T.REX, [treatmentRow()]);
    const a: any = await reevaluator(T.batch(T.record('INSERT', undefined, treatmentImage(T.REX))));
    expect(a.batchItemFailures).toEqual([]);
    // Rex is ready, Mia is not: a new result is stored, the overall stays and nobody is notified.
    expect(T.tripOf(world, TRIP)!.latest.overall).toBe('action_needed');
    expect(T.resultsOf(world, TRIP)).toHaveLength(2);
    expect(T.notifications(world)).toHaveLength(0);

    world.clock.advance(60_000);
    world.db.treatments.set(T.MIA, [treatmentRow()]);
    const b: any = await reevaluator(T.batch(T.record('INSERT', undefined, treatmentImage(T.MIA))));
    expect(b.batchItemFailures).toEqual([]);
    expect(T.tripOf(world, TRIP)!.latest.overall).toBe('pass');
    expect(T.notifications(world)).toHaveLength(1);
    expect(T.notifications(world)[0]!.params).toMatchObject({ from: 'action_needed', to: 'pass' });
    // The reason is the first item whose status changed (CL-16): the echinococcus item of Mia.
    expect(T.notifications(world)[0]!.params.reasonItem).toBe('echinococcus');
    expect(unreadOf(world)).toBe(1);
  });

  it('[NFR-034] a crash AFTER the commit is reported as a failure, and the redelivery finds it stored: still one notification', async () => {
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    const event = T.batch(T.record('INSERT', undefined, treatmentImage(T.REX)));
    world.faults.push('after');
    const crashed: any = await reevaluator(event);
    expect(crashed.batchItemFailures).toEqual(
      sequences(event).map((itemIdentifier) => ({ itemIdentifier })),
    );
    expect(world.commits).toBe(1);

    world.clock.advance(5_000);
    const redelivered: any = await reevaluator(event);
    expect(redelivered.batchItemFailures).toEqual([]);
    expect(world.commits).toBe(1); // the stored hash equals: nothing written
    expect(T.notifications(world)).toHaveLength(1);
    expect(unreadOf(world)).toBe(1);
    expect(T.resultsOf(world, TRIP)).toHaveLength(2);
  });

  it('[NFR-034] a crash BEFORE the commit is retried and stores once', async () => {
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    const event = T.batch(T.record('INSERT', undefined, treatmentImage(T.MIA)));
    world.faults.push('before');
    const crashed: any = await reevaluator(event);
    expect(crashed.batchItemFailures).toHaveLength(1);
    expect(world.commits).toBe(0);
    expect(T.notifications(world)).toHaveLength(0);

    const retried: any = await reevaluator(event);
    expect(retried.batchItemFailures).toEqual([]);
    expect(world.commits).toBe(1);
    expect(T.notifications(world)).toHaveLength(1);
  });

  it('[NFR-034] two evaluators racing on the same trip (the view and the stream): the version condition lets one store, one notification', async () => {
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    const event = T.batch(T.record('INSERT', undefined, treatmentImage(T.REX)));
    const [a, b]: any[] = await Promise.all([reevaluator(event), reevaluator(event)]);
    expect(a.batchItemFailures).toEqual([]);
    expect(b.batchItemFailures).toEqual([]);
    expect(T.notifications(world)).toHaveLength(1);
    expect(unreadOf(world)).toBe(1);
    expect(T.resultsOf(world, TRIP)).toHaveLength(2);
    expect(Number(T.tripOf(world, TRIP)!.version)).toBe(2);
  });

  it('[FR-164] the email preference off writes the notification and no email entry', async () => {
    T.seedUser(world, T.OWNER, { notify: { emailReminders: false } });
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    await reevaluator(T.batch(T.record('INSERT', undefined, treatmentImage(T.REX))));
    expect(T.notifications(world)).toHaveLength(1);
    expect(T.emailEntries(world)).toHaveLength(0);
  });

  it('[FR-164] the user deleting the treatment flips it back: a second, distinct notification', async () => {
    await ireland();
    for (const petId of [T.REX, T.MIA]) world.db.treatments.set(petId, [treatmentRow()]);
    await reevaluator(T.batch(T.record('INSERT', undefined, treatmentImage(T.REX))));
    expect(T.notifications(world)).toHaveLength(1);

    world.clock.advance(3_600_000);
    world.db.treatments.set(T.REX, []);
    // A deletion by the user has no `userIdentity` (a TTL removal has one and is ignored below).
    await reevaluator(T.batch(T.record('REMOVE', treatmentImage(T.REX), undefined)));
    expect(T.tripOf(world, TRIP)!.latest.overall).toBe('action_needed');
    const all = T.notifications(world);
    expect(all).toHaveLength(2);
    expect(new Set(all.map((n) => n.SK)).size).toBe(2);
    expect(all.map((n) => n.params.to).sort()).toEqual(['action_needed', 'pass']);
    expect(unreadOf(world)).toBe(2);
  });

  it('[FR-164] changes that cannot change a result never re-evaluate (weight, TTL removal, other category, deleting pet)', async () => {
    await ireland();
    const pet = (over: Record<string, unknown>) => ({
      PK: `PET#${T.REX}`,
      SK: 'META',
      entityType: 'Pet',
      species: 'dog',
      status: 'active',
      weightKg: 20,
      ...over,
    });
    world.db.queries.length = 0; // the seed evaluation read the facts
    const event = T.batch(
      T.record('MODIFY', pet({}), pet({ weightKg: 21 })),
      T.record('REMOVE', treatmentImage(T.REX), undefined, { ttl: true }),
      T.record('INSERT', undefined, {
        PK: `PET#${T.REX}`,
        SK: 'REC#weight#1',
        entityType: 'HealthRecord',
        category: 'weight',
      }),
      T.record('MODIFY', pet({}), pet({ status: 'deleting' })),
    );
    const out: any = await reevaluator(event);
    expect(out.batchItemFailures).toEqual([]);
    expect(world.db.queries).toEqual([]); // no fact was read: nothing was evaluated
    expect(world.commits).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// US-054 / FR-204: the publication fan-out
// ---------------------------------------------------------------------------

const baseCore = (petId: string, overall: ResultCore['overall']): ResultCore => ({
  engineVersion: '1.1.0',
  rules: null,
  overall,
  reason: null,
  entry: null,
  tripItems: [],
  pets: [{ petId, overall, items: [] }],
  nationalNoteIds: [],
});

const catalogRecord = (before: string[], after: string[]) =>
  T.record(
    'MODIFY',
    {
      PK: 'RULES#eu-internal',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published: before.map((versionId) => ({ versionId })),
    },
    {
      PK: 'RULES#eu-internal',
      SK: 'CATALOG',
      entityType: 'RulesCatalog',
      published: after.map((versionId) => ({ versionId })),
    },
  );

/** Follows the self-invocations like the asynchronous invoke does, through the real Lambda entry. */
async function runChain(max = 400): Promise<FanoutResult[]> {
  const runs: FanoutResult[] = [];
  const pending = T.drain(world);
  while (pending.length > 0) {
    const payload = pending.shift()!;
    runs.push((await reevaluator(payload)) as FanoutResult);
    pending.push(...T.drain(world));
    if (runs.length > max) throw new Error('the chain does not end');
  }
  return runs;
}

describe('[US-054] [FR-204] [FR-164] [SC-010-004] publication fan-out over 250 trips in 3 months', () => {
  const NEW_VERSION = '2027.1';
  const FLIP_EVERY = 4;
  const upcoming: {
    sub: string;
    tripId: string;
    petId: string;
    entryDate: string;
    flips: boolean;
    email: boolean;
  }[] = [];
  const past: { sub: string; tripId: string }[] = [];
  let published = false;
  let evaluatedSubs: string[] = [];
  let advanceMsPerEvaluation = 0;

  /** The engine stub of the publication: the new version flips every 4th user from `action_needed` to `pass`. */
  function installEngine(): void {
    setReevaluateDeps({
      now: () => world.clock.now,
      evaluate: ((args: { sub: string; petIds: string[]; trip: { entryDate: string } }) => {
        evaluatedSubs.push(args.sub);
        world.clock.advance(advanceMsPerEvaluation);
        const me = upcoming.find((u) => u.sub === args.sub)!;
        const core = baseCore(me.petId, published && me.flips ? 'pass' : 'action_needed');
        return Promise.resolve({
          status: 'ok',
          evaluation: {
            core,
            resultHash: computeResultHash(core),
            entryPoint: {
              zone: 'Europe/Dublin',
              at: `${args.trip.entryDate}T10:00:00Z`,
              localDate: args.trip.entryDate,
              time: '10:00',
              ambiguous: false,
            },
            today: '2026-12-31',
            content: null,
            pets: [],
            versionId: published ? NEW_VERSION : null,
          },
        });
      }) as never,
    });
  }

  function seed250(): void {
    upcoming.length = 0;
    past.length = 0;
    const months = [
      ...Array<string>(10).fill('2026-12-31'), // today: not past
      ...Array<string>(80).fill('2027-01-15'),
      ...Array<string>(80).fill('2027-02-15'),
      ...Array<string>(80).fill('2027-03-15'),
    ];
    months.forEach((entryDate, i) => {
      const n = String(i).padStart(4, '0');
      upcoming.push({
        sub: `user-${n}`,
        tripId: `TRIPUP${n}`,
        petId: `PETUP${n}`,
        entryDate,
        flips: i % FLIP_EVERY === 0,
        email: i % 5 !== 0,
      });
    });
    // Past trips: well before the horizon (never read), and the day before today (read by the bucket, refused by the zone test).
    for (let i = 0; i < 6; i += 1) past.push({ sub: `past-${i}`, tripId: `TRIPPA${i}` });
    for (let i = 6; i < 9; i += 1) past.push({ sub: `past-${i}`, tripId: `TRIPPA${i}` });

    for (const u of upcoming) {
      T.seedUser(world, u.sub, u.email ? {} : { notify: { emailReminders: false } });
      T.putTrip(
        world,
        { sub: u.sub, tripId: u.tripId, petIds: [u.petId], entryDate: u.entryDate },
        baseCore(u.petId, 'action_needed'),
      );
    }
    past.forEach((p, i) => {
      T.seedUser(world, p.sub);
      T.putTrip(
        world,
        {
          sub: p.sub,
          tripId: p.tripId,
          petIds: [`PETPA${i}`],
          entryDate: i < 6 ? '2026-12-20' : '2026-12-30',
        },
        baseCore(`PETPA${i}`, 'action_needed'),
      );
    });
    world.clock.advance(60_000); // no re-evaluation shares the sort key of the first result
  }

  function fanoutOver(over: Parameters<typeof setFanoutDeps>[0] = {}): void {
    setFanoutDeps({
      now: () => world.clock.now,
      sleep: () => Promise.resolve(),
      lambda: {
        send: (command: any) => {
          world.invoked.push(
            JSON.parse(Buffer.from(command.input.Payload).toString('utf8')) as FanoutEvent,
          );
          return Promise.resolve({});
        },
      },
      ...over,
    });
  }

  beforeEach(() => {
    published = false;
    evaluatedSubs = [];
    advanceMsPerEvaluation = 0;
    seed250();
    installEngine();
    T.addVersions(world.db, [
      T.makeVersion('2026.1', '2026-04-22'),
      T.makeVersion(NEW_VERSION, '2027-01-01'),
    ]);
  });

  /** The publication reaches the stream; the self-invocations are replayed until the chain ends. */
  async function publishAndRun(): Promise<FanoutResult[]> {
    published = true;
    const out: any = await reevaluator(T.batch(catalogRecord(['2026.1'], ['2026.1', NEW_VERSION])));
    expect(out.batchItemFailures).toEqual([]);
    expect(world.invoked).toEqual([
      {
        kind: 'fanout',
        versionId: NEW_VERSION,
        anchorMonth: expect.stringMatching(/^\d{4}-\d{2}$/),
        monthIndex: -1,
        lastEvaluatedKey: null,
      },
    ]);
    return runChain();
  }

  const flipped = () => upcoming.filter((u) => u.flips);

  it('[SC-010-004] every upcoming trip once, no past trip, exactly the flipped users notified once (chunks of 100)', async () => {
    const runs = await publishAndRun();

    // 250 upcoming evaluated exactly once each; the 9 past ones never.
    expect(evaluatedSubs).toHaveLength(250);
    expect(new Set(evaluatedSubs).size).toBe(250);
    expect(evaluatedSubs.some((s) => s.startsWith('past-'))).toBe(false);
    // The chain continued itself: >= 3 runs of at most 100 keys, each but the last invoked its continuation.
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(runs.slice(0, -1).every((r) => r.continued)).toBe(true);
    expect(runs.at(-1)!.continued).toBe(false);
    const sum = (k: keyof FanoutResult): number => runs.reduce((n, r) => n + Number(r[k]), 0);
    expect(sum('evaluated')).toBe(250);
    expect(sum('changed')).toBe(flipped().length);
    expect(sum('notified')).toBe(flipped().length);
    expect(sum('failed')).toBe(0);
    // The 9 past trips of the current month bucket are all read: 6 are cut by the date horizon, the 3 of the day before
    // are refused by the owner-zone test of `reevaluateTrip`. None reaches the engine (asserted above).
    expect(sum('skipped')).toBe(9);

    // Exactly the users whose overall changed hold ONE notification; the others none.
    for (const u of upcoming) {
      const n = T.notifications(world, u.sub);
      expect(n, u.sub).toHaveLength(u.flips ? 1 : 0);
      if (u.flips) {
        expect(n[0]!.params).toMatchObject({
          from: 'action_needed',
          to: 'pass',
          destination: 'IE',
        });
        expect(T.unread(world, u.sub)).toBe(1);
        expect(T.emailEntries(world, u.sub)).toHaveLength(u.email ? 1 : 0);
        expect(T.tripOf(world, u.tripId, u.sub)!.latest.overall).toBe('pass');
        expect(T.resultsOf(world, u.tripId, u.sub)).toHaveLength(2);
      } else {
        expect(T.tripOf(world, u.tripId, u.sub)!.latest.overall).toBe('action_needed');
        expect(T.resultsOf(world, u.tripId, u.sub)).toHaveLength(1);
      }
    }
    // The past trips are untouched.
    for (const p of past) {
      expect(T.notifications(world, p.sub)).toHaveLength(0);
      expect(T.resultsOf(world, p.tripId, p.sub)).toHaveLength(1);
      expect(Number(T.tripOf(world, p.tripId, p.sub)!.version)).toBe(1);
    }
    expect(world.commits).toBe(flipped().length);
  });

  it('[SC-010-004] [CR-06] a redelivered publication record starts no second chain: nothing re-evaluated, nothing written', async () => {
    await publishAndRun();
    const commits = world.commits;
    const notifs = upcoming.flatMap((u) => T.notifications(world, u.sub)).length;
    evaluatedSubs = [];
    published = true;
    const out: any = await reevaluator(T.batch(catalogRecord(['2026.1'], ['2026.1', NEW_VERSION])));
    expect(out.batchItemFailures).toEqual([]);
    expect(world.invoked).toHaveLength(0);
    expect(evaluatedSubs).toHaveLength(0);
    expect(world.commits).toBe(commits);
    expect(upcoming.flatMap((u) => T.notifications(world, u.sub))).toHaveLength(notifs);
  });

  it('[SC-010-004] a duplicate chain run directly (same event twice) writes nothing more', async () => {
    await publishAndRun();
    const commits = world.commits;
    const notifs = upcoming.flatMap((u) => T.notifications(world, u.sub)).length;
    evaluatedSubs = [];
    world.invoked.push({
      kind: 'fanout',
      versionId: NEW_VERSION,
      anchorMonth: new Date(world.clock.now).toISOString().slice(0, 7),
      monthIndex: -1,
      lastEvaluatedKey: null,
    });
    const runs = await runChain();
    expect(runs.reduce((n, r) => n + r.notified, 0)).toBe(0);
    expect(runs.reduce((n, r) => n + r.changed, 0)).toBe(0);
    expect(evaluatedSubs).toHaveLength(250); // re-evaluated, all hashes equal
    expect(world.commits).toBe(commits);
    expect(upcoming.flatMap((u) => T.notifications(world, u.sub))).toHaveLength(notifs);
  });

  it('[SC-010-004] a FORCED continuation on the time budget, mid page, resumes after the last processed trip: none lost, none twice', async () => {
    advanceMsPerEvaluation = 400; // the clock moves while trips are evaluated
    fanoutOver({ budgetMs: 1_000 });
    const runs = await publishAndRun();
    expect(runs.length).toBeGreaterThan(10); // the budget stops each run after one sub-batch of 10 trips
    expect(runs.slice(0, -1).every((r) => r.continued)).toBe(true);
    expect(evaluatedSubs).toHaveLength(250);
    expect(new Set(evaluatedSubs).size).toBe(250);
    const notified = upcoming.filter((u) => T.notifications(world, u.sub).length === 1);
    expect(notified.map((u) => u.sub).sort()).toEqual(
      flipped()
        .map((u) => u.sub)
        .sort(),
    );
    expect(upcoming.some((u) => T.notifications(world, u.sub).length > 1)).toBe(false);
    for (const p of past) expect(T.resultsOf(world, p.tripId, p.sub)).toHaveLength(1);
  });

  it('[FR-164] a draft save or a verification (the published list did not grow) starts no fan-out', async () => {
    const out: any = await reevaluator(
      T.batch(
        catalogRecord(['2026.1'], ['2026.1']),
        // a verification changes another attribute, not the list
        T.record(
          'MODIFY',
          {
            PK: 'RULES#eu-internal',
            SK: 'CATALOG',
            entityType: 'RulesCatalog',
            published: [{ versionId: '2026.1' }],
            verification: {},
          },
          {
            PK: 'RULES#eu-internal',
            SK: 'CATALOG',
            entityType: 'RulesCatalog',
            published: [{ versionId: '2026.1' }],
            verification: { 'RULE-RAB-3': '2026-12-31' },
          },
        ),
        T.record('INSERT', undefined, {
          PK: 'RULES#eu-internal',
          SK: 'VER#2027.0001',
          entityType: 'RulesVersion',
          status: 'draft',
        }),
      ),
    );
    expect(out.batchItemFailures).toEqual([]);
    expect(world.invoked).toEqual([]);
    expect(evaluatedSubs).toEqual([]);
    expect(world.commits).toBe(0);
  });

  it('[FR-204] a start that cannot invoke its own function is reported to the stream (the batch is retried)', async () => {
    fanoutOver({ lambda: { send: () => Promise.reject(new Error('TooManyRequestsException')) } });
    const event = T.batch(catalogRecord(['2026.1'], ['2026.1', NEW_VERSION]));
    const out: any = await reevaluator(event);
    expect(out.batchItemFailures).toEqual(
      sequences(event).map((itemIdentifier) => ({ itemIdentifier })),
    );
  });
});

// ---------------------------------------------------------------------------
// 009 US-068 "Re-evaluation", trip half, with the `two-versions` catalogue and the REAL engine
// ---------------------------------------------------------------------------

describe('[US-068] [FR-204] [FR-164] [H-1] trip half of "Re-evaluation" on the two-versions catalogue (real engine)', () => {
  const [FIRST, SECOND] = BUNDLED_CATALOGS['two-versions'] as unknown as [
    { version: string; effectiveFrom: string },
    { version: string; effectiveFrom: string },
  ];
  /** 2027.1: the waiting period after a primary vaccination goes from 21 to 30 days (the 009 depth scenario). */
  const secondContent = () => {
    const c = structuredClone(SEED) as any;
    c.rules['RULE-RAB-3'].params.waitingDays = 30;
    return c;
  };
  const v1 = () => T.makeVersion(FIRST.version, FIRST.effectiveFrom);
  const v2 = () => T.makeVersion(SECOND.version, SECOND.effectiveFrom, secondContent());
  const latest = (u: string, trip: string) => T.tripOf(world, trip, u)!.latest;

  function owner(sub: string, petId: string, vaccination: Record<string, unknown>): void {
    T.seedUser(world, sub);
    T.addPet(world.db, petId, { ownerId: sub, birthDate: '2025-01-01' });
    world.db.vaccinations.set(petId, [
      { recordId: `rec-${petId}`, isRabies: true, ...vaccination },
    ]);
    world.db.passports.set(petId, { SK: 'PASSPORT#p1', number: 'X', issueDate: '2026-05-10' });
    world.db.treatments.set(petId, [
      {
        recordId: 't1',
        type: 'echinococcus',
        date: '2027-05-30',
        time: '08:00',
        zone: 'Europe/Dublin',
        administeredBy: 'vet',
      },
    ]);
  }

  it('the fixture names 2026.1 (effective 2026-04-22) then 2027.1 (effective 2027-06-01)', () => {
    expect(FIRST).toMatchObject({ version: '2026.1', effectiveFrom: '2026-04-22' });
    expect(SECOND).toMatchObject({ version: '2027.1', effectiveFrom: '2027-06-01' });
  });

  it('publishing 2027.1 re-evaluates the upcoming trips, notifies the one whose overall changed, leaves the past trip alone', async () => {
    world.clock.set('2027-05-30T09:00:00.000Z');
    T.addVersions(world.db, [v1()]);
    // A: primary vaccination of 2027-05-10: valid from 05-31 with 21 days, from 06-09 with 30 days; entry 06-03 (2027.1 applies).
    owner('user-a', 'PETA', {
      date: '2027-05-10',
      validFrom: '2027-05-31',
      validUntil: '2028-05-09',
    });
    // B: vaccinated long ago: ready under both versions, but the version used changes the stored result.
    owner('user-b', 'PETB', {
      date: '2027-02-01',
      validFrom: '2027-02-22',
      validUntil: '2028-01-31',
    });
    // C: entry 05-31, before 2027-06-01: 2026.1 applies under both catalogues, so nothing changes.
    owner('user-c', 'PETC', {
      date: '2027-02-01',
      validFrom: '2027-02-22',
      validUntil: '2028-01-31',
    });
    // P: a trip that already took place.
    owner('user-p', 'PETP', {
      date: '2027-02-01',
      validFrom: '2027-02-22',
      validUntil: '2028-01-31',
    });
    const trips = [
      { sub: 'user-a', tripId: 'TRIPA', petIds: ['PETA'], entryDate: '2027-06-03' },
      { sub: 'user-b', tripId: 'TRIPB', petIds: ['PETB'], entryDate: '2027-06-03' },
      { sub: 'user-c', tripId: 'TRIPC', petIds: ['PETC'], entryDate: '2027-05-31' },
      { sub: 'user-p', tripId: 'TRIPP', petIds: ['PETP'], entryDate: '2027-05-20' },
    ];
    for (const t of trips) await T.seedEvaluatedTrip(world, t);
    world.clock.advance(60_000);

    // Before: A and B are ready under 2026.1 (the only published version).
    expect(latest('user-a', 'TRIPA')).toMatchObject({ overall: 'pass', rulesVersion: '2026.1' });
    expect(latest('user-b', 'TRIPB')).toMatchObject({ overall: 'pass', rulesVersion: '2026.1' });
    expect(latest('user-c', 'TRIPC')).toMatchObject({ rulesVersion: '2026.1' });

    // The publication of 2027.1 (the catalogue grows), through the stream, then the fan-out chain.
    T.addVersions(world.db, [v1(), v2()]);
    const out: any = await reevaluator(T.batch(catalogRecord(['2026.1'], ['2026.1', '2027.1'])));
    expect(out.batchItemFailures).toEqual([]);
    const runs = await runChain();
    const sum = (k: keyof FanoutResult): number => runs.reduce((n, r) => n + Number(r[k]), 0);
    expect({
      evaluated: sum('evaluated'),
      changed: sum('changed'),
      notified: sum('notified'),
      skipped: sum('skipped'),
      failed: sum('failed'),
    }).toEqual({
      evaluated: 3,
      changed: 2,
      notified: 1,
      skipped: 1,
      failed: 0,
    });

    // A: the new waiting period moves it out of "ready": notified once, with the reason.
    const a = latest('user-a', 'TRIPA');
    expect(a).toMatchObject({ rulesVersion: '2027.1', selection: 'effective' });
    expect(a.overall).not.toBe('pass');
    const notifs = T.notifications(world, 'user-a');
    expect(notifs).toHaveLength(1);
    expect(notifs[0]!.params).toMatchObject({ from: 'pass', to: a.overall, destination: 'IE' });
    expect(notifs[0]!.params.reasonItem).toBe('rabies_entry');
    expect(T.resultsOf(world, 'TRIPA', 'user-a')).toHaveLength(2);
    // B: stored under the new version, same overall: no notification.
    expect(latest('user-b', 'TRIPB')).toMatchObject({ overall: 'pass', rulesVersion: '2027.1' });
    expect(T.resultsOf(world, 'TRIPB', 'user-b')).toHaveLength(2);
    expect(T.notifications(world, 'user-b')).toHaveLength(0);
    // C: the same result: nothing written.
    expect(latest('user-c', 'TRIPC').rulesVersion).toBe('2026.1');
    expect(T.resultsOf(world, 'TRIPC', 'user-c')).toHaveLength(1);
    expect(Number(T.tripOf(world, 'TRIPC', 'user-c')!.version)).toBe(1);
    // P: past, untouched.
    expect(T.resultsOf(world, 'TRIPP', 'user-p')).toHaveLength(1);
    expect(Number(T.tripOf(world, 'TRIPP', 'user-p')!.version)).toBe(1);
    expect(T.notifications(world, 'user-p')).toHaveLength(0);
    expect(world.commits).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Past trips
// ---------------------------------------------------------------------------

describe('[US-054] [FR-164] past trips: listed, not re-evaluated, not notified, read-only', () => {
  const UP = '01JDZ2B3C4D5E6F7G8H9J0K1M3';
  const YESTERDAY = '01JDZ2B3C4D5E6F7G8H9J0K1M4';
  const OLD = '01JDZ2B3C4D5E6F7G8H9J0K1M5';

  async function seedThree(): Promise<void> {
    addDog(T.REX);
    await T.seedEvaluatedTrip(world, { tripId: UP, petIds: [T.REX], entryDate: '2027-01-20' });
    await T.seedEvaluatedTrip(world, {
      tripId: YESTERDAY,
      petIds: [T.REX],
      entryDate: '2026-12-28',
      returnDate: '2026-12-30',
    });
    await T.seedEvaluatedTrip(world, {
      tripId: OLD,
      petIds: [T.REX],
      entryDate: '2026-11-08',
      returnDate: '2026-11-10',
    });
    world.clock.advance(60_000);
  }
  const ids = (res: T.Reply): string[] => res.body.items.map((i: any) => i.tripId);

  it('the lists split by scope, newest last day first for the past', async () => {
    await seedThree();
    const past = await T.call('GET', '/v1/travel-plans', { query: { scope: 'past' } });
    expect(past.statusCode).toBe(200);
    expect(ids(past)).toEqual([YESTERDAY, OLD]);
    const upcoming = await T.call('GET', '/v1/travel-plans', { query: { scope: 'upcoming' } });
    expect(ids(upcoming)).toEqual([UP]);
  });

  it('a pet change re-evaluates the upcoming trip only: the past trip is not stored, not notified', async () => {
    await seedThree();
    world.db.treatments.set(T.REX, [treatmentRow()]);
    const out: any = await reevaluator(
      T.batch(T.record('INSERT', undefined, treatmentImage(T.REX))),
    );
    expect(out.batchItemFailures).toEqual([]);
    // The link of the trip that ended yesterday IS read (links from yesterday UTC), and refused by the owner-zone test.
    expect(T.notifications(world)).toHaveLength(1);
    expect(T.notifications(world)[0]!.params.tripId).toBe(UP);
    for (const id of [YESTERDAY, OLD]) {
      expect(T.resultsOf(world, id)).toHaveLength(1);
      expect(Number(T.tripOf(world, id)!.version)).toBe(1);
    }
    expect(T.resultsOf(world, UP)).toHaveLength(2);
    expect(world.commits).toBe(1);
  });

  it('opening a past trip shows the stored result and writes nothing; editing it is 409 trip_past', async () => {
    await seedThree();
    world.db.treatments.set(T.REX, [treatmentRow()]); // would change the result of an upcoming trip
    const before = JSON.stringify(T.tripOf(world, YESTERDAY));
    const view = await T.call('GET', `/v1/travel-plans/${YESTERDAY}`);
    expect(view.statusCode).toBe(200);
    expect(view.body.latest.overall).toBe('action_needed');
    expect(world.commits).toBe(0);
    expect(JSON.stringify(T.tripOf(world, YESTERDAY))).toBe(before);

    const edit = await T.call('PUT', `/v1/travel-plans/${YESTERDAY}`, {
      headers: { 'if-match': '"v1"' },
      body: {
        name: 'Renamed',
        petIds: [T.REX],
        origin: 'FR',
        destination: 'IE',
        entryDate: '2026-12-28',
        entryTime: '10:00',
        returnDate: '2026-12-30',
      },
    });
    expect(edit.statusCode).toBe(409);
    expect(edit.body).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'trip_past' },
    });
    expect(world.commits).toBe(0);
    expect(T.tripOf(world, YESTERDAY)!.name).toBe('Trip');
  });
});

// ---------------------------------------------------------------------------
// US-056: the default reminder follows the trip
// ---------------------------------------------------------------------------

describe('[US-056] [FR-172] [CL-20] the default reminder moves when the trip moves', () => {
  const KEY = 'key-0123456789abcdef';
  const body = (entryDate: string, over: Record<string, unknown> = {}) => ({
    name: 'Irlande',
    petIds: [T.REX],
    origin: 'FR',
    destination: 'IE',
    entryDate,
    entryTime: '10:00',
    returnDate: null,
    ...over,
  });
  const tripIdOf = (res: T.Reply): string => res.body.tripId;
  const active = () => [...series.store.values()].filter((s) => s.state === 'active');

  async function created(entryDate = '2027-03-01') {
    addDog(T.REX);
    const res = await T.call('POST', '/v1/travel-plans', {
      headers: { 'idempotency-key': KEY },
      body: body(entryDate),
    });
    expect(res.statusCode).toBe(201);
    return res;
  }
  const move = (res: T.Reply, entryDate: string) => {
    world.clock.advance(60_000); // two writes of one trip never share an instant
    return T.call('PUT', `/v1/travel-plans/${tripIdOf(res)}`, {
      headers: { 'if-match': res.headers.etag },
      body: body(entryDate),
    });
  };

  it('create makes one series (30 and 7 days before), moving the entry cancels it and creates the new one, once', async () => {
    const res = await created('2027-03-01');
    const tripId = tripIdOf(res);
    expect(active()).toHaveLength(1);
    expect(active()[0]).toMatchObject({
      kind: 'trip',
      sourceTripId: tripId,
      dueDate: '2027-03-01',
      leadDays: [30, 7],
    });
    expect(res.body.defaultReminder).toMatchObject({
      petId: T.REX,
      matchesEntry: true,
      deleted: false,
    });
    const first = active()[0]!.seriesId;

    const moved = await move(res, '2027-03-08');
    expect(moved.statusCode).toBe(200);
    expect(series.store.get(`${T.REX}|${first}`)).toMatchObject({ state: 'cancelled' });
    expect(active()).toHaveLength(1);
    expect(active()[0]).toMatchObject({ dueDate: '2027-03-08', sourceTripId: tripId });
    expect(active()[0]!.seriesId).not.toBe(first);
    expect(moved.body.defaultReminder).toMatchObject({ matchesEntry: true, deleted: false });
    expect(T.tripOf(world, tripId)!.defaultReminder).toMatchObject({
      seriesId: active()[0]!.seriesId,
      entryDate: '2027-03-08',
    });
    expect(Number(T.tripOf(world, tripId)!.version)).toBe(2);
  });

  it('a rename without a move leaves the series alone', async () => {
    const res = await created();
    const before = series.calls.length;
    const out = await T.call('PUT', `/v1/travel-plans/${tripIdOf(res)}`, {
      headers: { 'if-match': res.headers.etag },
      body: body('2027-03-01', { name: 'Dublin' }),
    });
    expect(out.statusCode).toBe(200);
    expect(series.calls).toHaveLength(before);
    expect(active()).toHaveLength(1);
  });

  it('a series the user changed is kept as set and flagged: the trip view says it no longer matches', async () => {
    const res = await created();
    series.store.get(`${T.REX}|${active()[0]!.seriesId}`).version = 2; // the user edited it with the 004 routes
    const moved = await move(res, '2027-03-08');
    expect(moved.statusCode).toBe(200);
    expect(active()).toHaveLength(1);
    expect(active()[0]).toMatchObject({ dueDate: '2027-03-01', version: 2 });
    expect(moved.body.defaultReminder).toMatchObject({ matchesEntry: false, deleted: false });
  });

  it('a series the user deleted is never recreated by a later move', async () => {
    const res = await created();
    const s = series.store.get(`${T.REX}|${active()[0]!.seriesId}`);
    s.state = 'cancelled';
    s.cancelReason = 'user';
    const moved = await move(res, '2027-03-08');
    expect(moved.statusCode).toBe(200);
    expect(moved.body.defaultReminder).toMatchObject({ deleted: true });
    expect(T.tripOf(world, tripIdOf(res))!.defaultReminder).toMatchObject({ deleted: true });
    const again = await move(moved, '2027-03-15');
    expect(again.statusCode).toBe(200);
    expect(active()).toHaveLength(0);
    expect(series.store.size).toBe(1);
  });

  it('a retried create (same Idempotency-Key) never duplicates the series', async () => {
    const res = await created();
    const replay = await T.call('POST', '/v1/travel-plans', {
      headers: { 'idempotency-key': KEY },
      body: body('2027-03-01'),
    });
    expect(replay.statusCode).toBe(200);
    expect(tripIdOf(replay)).toBe(tripIdOf(res));
    expect(series.store.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Pet purge with a shared trip
// ---------------------------------------------------------------------------

describe('[US-054] [NFR-019] [NFR-020] pet purge with a shared trip (CL-26, F-11)', () => {
  const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M2';
  const purge = (petId: string) =>
    purgeTripsUnit(purgeCtx(), { sub: T.OWNER, petId, unit: 'trips' });
  const links = (petId: string) => T.rowsWith(world, `PET#${petId}`, 'TRIPREF#');

  async function shared(): Promise<void> {
    addDog(T.REX);
    addDog(T.MIA);
    const trip = await T.seedEvaluatedTrip(world, {
      tripId: TRIP,
      petIds: [T.REX, T.MIA],
      entryDate: '2027-03-01',
    });
    world.table.put({
      ...trip,
      defaultReminder: { petId: T.REX, seriesId: 'S'.repeat(26), entryDate: '2027-03-01' },
    });
    world.clock.advance(60_000);
  }

  it('the first pet leaves the trip (links, per-pet result and reminder anchor go), the last pet removes it with its results', async () => {
    await shared();
    expect(T.resultsOf(world, TRIP)).toHaveLength(1);
    expect(links(T.REX)).toHaveLength(1);
    expect(Number(world.table.get(`USER#${T.OWNER}`, 'COUNTERS')!.tripCount)).toBe(1);

    expect(await purge(T.REX)).toEqual({ done: true });
    const trip = T.tripOf(world, TRIP)!;
    expect(trip.petIds).toEqual([T.MIA]);
    expect(trip.latest.petOverall).not.toHaveProperty(T.REX);
    expect(trip.latest.petOverall).toHaveProperty(T.MIA);
    expect(trip.defaultReminder).toBeUndefined();
    expect(Number(trip.version)).toBe(2);
    expect(links(T.REX)).toHaveLength(0);
    expect(links(T.MIA)).toHaveLength(1);
    expect(T.resultsOf(world, TRIP)).toHaveLength(1);
    expect(Number(world.table.get(`USER#${T.OWNER}`, 'COUNTERS')!.tripCount)).toBe(1);

    // A second run of the same unit finds no link: nothing is written (idempotent).
    const commits = world.commits;
    expect(await purge(T.REX)).toEqual({ done: true });
    expect(world.commits).toBe(commits);

    expect(await purge(T.MIA)).toEqual({ done: true });
    expect(T.tripOf(world, TRIP)).toBeUndefined();
    expect(T.resultsOf(world, TRIP)).toHaveLength(0);
    expect(links(T.MIA)).toHaveLength(0);
    expect(Number(world.table.get(`USER#${T.OWNER}`, 'COUNTERS')!.tripCount)).toBe(0);
    expect(world.commits).toBe(commits + 1);
  });

  it('a link whose trip is already gone, or no longer holds the pet, is only removed', async () => {
    await shared();
    // An account purge ran: the trip and its results are gone, the links of the pets remain.
    world.table.rows.delete(`USER#${T.OWNER}|TRIP#${TRIP}`);
    world.table.rows.delete([...world.table.rows.keys()].find((k) => k.includes('#RES#'))!);
    expect(await purge(T.REX)).toEqual({ done: true });
    expect(links(T.REX)).toHaveLength(0);
    expect(links(T.MIA)).toHaveLength(1); // Mia's own purge handles hers
    expect(Number(world.table.get(`USER#${T.OWNER}`, 'COUNTERS')!.tripCount)).toBe(1); // no double decrement
  });
});

// ---------------------------------------------------------------------------
// 10 pets
// ---------------------------------------------------------------------------

describe('[NFR-004] a 10-pet trip view answers in under 1 s in-process', () => {
  it('evaluates 10 pets against the live facts and stores the changed result (the count item flags the trip)', async () => {
    const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M6';
    const petIds = 'ABCDEFGHJK'.split('').map((c) => `01JDX5K8Q2N3V4W5X6Y7Z8A9B${c}`);
    for (const id of petIds) addDog(id);
    await T.seedEvaluatedTrip(world, { tripId: TRIP, petIds, entryDate: '2027-01-20' });
    world.clock.advance(60_000);
    for (const id of petIds) world.db.treatments.set(id, [treatmentRow()]); // the facts moved since the stored result
    world.db.queries.length = 0;

    const started = performance.now();
    const res = await T.call('GET', `/v1/travel-plans/${TRIP}`);
    const elapsed = performance.now() - started;
    expect(res.statusCode).toBe(200);
    expect(res.body.pets).toHaveLength(10);
    // Every pet is ready; the trip itself is not: more than 5 pets is a trip-level item (RULE-TRV).
    expect(res.body.result.pets.every((p: any) => p.overall === 'pass')).toBe(true);
    expect(res.body.result.tripItems).toMatchObject([
      { item: 'count', status: 'action_needed', reasonKey: 'too_many' },
    ]);
    expect(res.body.latest.petOverall).toEqual(
      Object.fromEntries(petIds.map((id) => [id, 'pass'])),
    );
    expect(elapsed).toBeLessThan(1000);
    // One read of the facts per pet and kind, at most 5 pets at a time (CL-08).
    expect(world.db.queries.filter((q) => q.kind === 'treatment')).toHaveLength(10);
    expect(world.db.maxInFlight).toBeLessThanOrEqual(5);
    expect(T.resultsOf(world, TRIP)).toHaveLength(2);
    expect(T.notifications(world)).toHaveLength(0); // the owner's own view never notifies (OQ-13)
  });
});

const purgeCtx = (): PurgeCtx => ({
  deadline: world.clock.now.getTime() + 60_000,
  nowMs: () => world.clock.now.getTime(),
  sleep: () => Promise.resolve(),
  s3: { send: () => Promise.resolve({}) } as never,
  deleted: 0,
});
