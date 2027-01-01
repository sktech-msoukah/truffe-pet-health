import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DashboardResponseSchema, DashboardTripSchema } from './dashboard.ts';
import { LIMIT_REACHED_LIMITS, TRAVEL_ERROR_REASONS, ApiErrorReasonSchema } from './errors.ts';
import { NOTIFICATION_TYPES } from './notifications.ts';
import { AntiparasiticCreateSchema, AntiparasiticPatchSchema } from './records.ts';
import { CalendarResponseSchema, ReminderSeriesSchema } from './reminders.ts';
import {
  DeadlineRemindersRequestSchema,
  StoredCheckResultSchema,
  TravelCheckInputSchema,
  TravelCheckResultSchema,
  TravelCoverageSchema,
  TravelPlanInputSchema,
  TravelPlanListSchema,
  TravelPlanViewSchema,
  TripReminderRefSchema,
  TripResultChangedParamsSchema,
  refineTravelDatesAgainstToday,
} from './travel.ts';
import { ID_SCOPES, COUNTERS, keys } from '../model/keys.ts';
import {
  TRIP_FANOUT_MARGIN_MONTHS,
  TRIP_FANOUT_MONTHS,
  TRIP_MAX_STAY_DAYS,
} from '../travel/limits.ts';
import { z as zod } from 'zod';

const PET = '01J99999999999999999999999';
const TRIP = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';

const codes = (r: z.ZodSafeParseResult<unknown>): string[] =>
  r.success
    ? []
    : r.error.issues.map((i) => {
        const c = (i as { params?: { code?: string } }).params?.code;
        return c ?? i.code;
      });

const base = {
  petIds: [PET],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  returnDate: null,
};

const result = {
  evaluatedAt: '2026-11-28T08:00:00.000Z',
  overall: 'action_needed',
  reason: null,
  entry: { at: '2026-12-20T10:00:00Z', localDate: '2026-12-20', zone: 'Europe/Dublin' },
  rules: {
    packId: 'eu-internal',
    version: '2026.1',
    selection: 'effective',
    effectiveFrom: '2026-04-22',
    lastVerifiedOn: '2026-11-10',
    stale: false,
    staleRules: [],
  },
  tripItems: [],
  pets: [
    {
      petId: PET,
      overall: 'action_needed',
      items: [
        {
          item: 'echinococcus',
          ruleCode: 'RULE-ECH-1',
          status: 'action_needed',
          reasonKey: 'missing',
          params: { windowStart: '2026-12-15T10:00:00Z', minHours: 24 },
          deadlines: [{ kind: 'window_start', at: '2026-12-15T10:00:00Z' }],
          actions: [],
          rule: {
            code: 'RULE-ECH-1',
            version: '2026.1',
            lastVerifiedOn: '2026-11-10',
            stale: false,
            citations: ['c'],
            links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/' }],
          },
        },
      ],
    },
  ],
  nationalNotes: [],
  notCoveredLink: null,
};

const summary = {
  tripId: TRIP,
  name: 'Dublin',
  petIds: [PET],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  entryZone: 'Europe/Dublin',
  entryAt: '2026-12-20T10:00:00Z',
  returnDate: null,
  latest: {
    evaluatedAt: '2026-11-28T08:00:00.000Z',
    overall: 'action_needed',
    rulesVersion: '2026.1',
    stale: false,
  },
  version: 1,
};

describe('TravelCheckInputSchema', () => {
  it('[FR-165] accepts the contract example', () => {
    expect(TravelCheckInputSchema.safeParse(base).success).toBe(true);
  });
  it('[FR-158] refuses unknown keys, no pet, more than 10 pets, bad countries', () => {
    expect(TravelCheckInputSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...base, petIds: [] }).success).toBe(false);
    const eleven = Array.from(
      { length: 11 },
      (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A9B${'CDEFGHJKMNP'[i]}`,
    );
    expect(TravelCheckInputSchema.safeParse({ ...base, petIds: eleven }).success).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...base, origin: 'fr' }).success).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...base, destination: 'GB-NIR' }).success).toBe(true);
  });
  it('[FR-158] duplicate_id on repeated pets', () => {
    expect(codes(TravelCheckInputSchema.safeParse({ ...base, petIds: [PET, PET] }))).toEqual([
      'duplicate_id',
    ]);
  });
  it('[FR-158] date_order when the return precedes the entry', () => {
    expect(codes(TravelCheckInputSchema.safeParse({ ...base, returnDate: '2026-12-19' }))).toEqual([
      'date_order',
    ]);
  });
  it('[FR-158] out_of_range above 365 days, accepted at 365', () => {
    expect(codes(TravelCheckInputSchema.safeParse({ ...base, returnDate: '2027-12-21' }))).toEqual([
      'out_of_range',
    ]);
    expect(TravelCheckInputSchema.safeParse({ ...base, returnDate: '2027-12-20' }).success).toBe(
      true,
    );
  });
  it('[FR-158] entryTime and returnDate are optional and nullable', () => {
    const { entryTime: _t, returnDate: _r, ...rest } = base;
    expect(TravelCheckInputSchema.safeParse(rest).success).toBe(true);
    expect(TravelCheckInputSchema.safeParse({ ...base, entryTime: null }).success).toBe(true);
    expect(TravelCheckInputSchema.safeParse({ ...base, entryTime: '24:00' }).success).toBe(false);
  });
});

describe('TravelPlanInputSchema', () => {
  it('[FR-164] trims and requires a name of 1 to 80 characters', () => {
    const ok = TravelPlanInputSchema.safeParse({ ...base, name: '  Dublin  ' });
    expect(ok.success && ok.data.name).toBe('Dublin');
    expect(TravelPlanInputSchema.safeParse({ ...base, name: '   ' }).success).toBe(false);
    expect(TravelPlanInputSchema.safeParse({ ...base }).success).toBe(false);
    expect(TravelPlanInputSchema.safeParse({ ...base, name: 'x'.repeat(81) }).success).toBe(false);
    expect(TravelPlanInputSchema.safeParse({ ...base, name: 'x'.repeat(80) }).success).toBe(true);
  });
  it('[FR-164] [NFR-013] [L-1] control, bidi and zero-width characters are removed, not stored', () => {
    const r = TravelPlanInputSchema.safeParse({ ...base, name: 'a\u0007b\u202Ec\u200Bd\u0000' });
    expect(r.success && r.data.name).toBe('abcd');
  });
  it('[FR-164] [L-1] invalid_characters on a line break or tab inside the name', () => {
    expect(codes(TravelPlanInputSchema.safeParse({ ...base, name: 'a\nb' }))).toEqual([
      'invalid_characters',
    ]);
    expect(codes(TravelPlanInputSchema.safeParse({ ...base, name: 'a\tb' }))).toEqual([
      'invalid_characters',
    ]);
  });
  it('[FR-164] [L-1] the 80 limit counts code points, not UTF-16 units', () => {
    const dog = '\u{1F415}';
    expect(TravelPlanInputSchema.safeParse({ ...base, name: dog.repeat(80) }).success).toBe(true);
    expect(TravelPlanInputSchema.safeParse({ ...base, name: dog.repeat(81) }).success).toBe(false);
    expect(TravelPlanInputSchema.safeParse({ ...base, name: '\u200B\u202E ' }).success).toBe(false);
  });
  it('[FR-158] applies the static date refines', () => {
    expect(
      codes(TravelPlanInputSchema.safeParse({ ...base, name: 'n', returnDate: '2026-01-01' })),
    ).toEqual(['date_order']);
  });
});

describe('refineTravelDatesAgainstToday', () => {
  const run = (entryDate: string, today = '2026-11-28'): string[] => {
    const s = zod
      .object({ entryDate: zod.string() })
      .superRefine((v, ctx) => refineTravelDatesAgainstToday(v, today, ctx));
    return codes(s.safeParse({ entryDate }));
  };
  it('[FR-158] date_in_past, today accepted', () => {
    expect(run('2026-11-27')).toEqual(['date_in_past']);
    expect(run('2026-11-28')).toEqual([]);
  });
  it('[FR-158] out_of_range after today + 24 months', () => {
    expect(run('2028-11-28')).toEqual([]);
    expect(run('2028-11-29')).toEqual(['out_of_range']);
  });
});

describe('results and views', () => {
  it('[FR-160] [FR-162] parses the contract result and the stored form', () => {
    expect(TravelCheckResultSchema.safeParse(result).success).toBe(true);
    const stored = { ...result, trigger: 'view', resultHash: 'a'.repeat(64), engineVersion: '1' };
    expect(StoredCheckResultSchema.safeParse(stored).success).toBe(true);
    expect(StoredCheckResultSchema.safeParse({ ...stored, trigger: 'x' }).success).toBe(false);
    expect(StoredCheckResultSchema.safeParse({ ...stored, resultHash: 'A' }).success).toBe(false);
  });
  it('[FR-159] a not covered or rules_unavailable result has no entry or rules', () => {
    const r = {
      ...result,
      overall: 'not_covered',
      reason: 'rules_unavailable',
      entry: null,
      rules: null,
      pets: [],
      notCoveredLink: { label: 'EU', url: 'https://eur-lex.europa.eu/' },
    };
    expect(TravelCheckResultSchema.safeParse(r).success).toBe(true);
  });
  it('[FR-163] refuses an unknown overall status and non UTC output instants', () => {
    expect(TravelCheckResultSchema.safeParse({ ...result, overall: 'ok' }).success).toBe(false);
    expect(
      TravelCheckResultSchema.safeParse({ ...result, evaluatedAt: '2026-11-28T09:00:00+01:00' })
        .success,
    ).toBe(false);
    expect(TravelCheckResultSchema.safeParse({ ...result, overall: 'not_required' }).success).toBe(
      false,
    );
  });
  it('[FR-164] parses a summary list and a view', () => {
    expect(TravelPlanListSchema.safeParse({ items: [summary], nextCursor: null }).success).toBe(
      true,
    );
    const view = {
      ...summary,
      result,
      deadlineProposals: [
        {
          proposalId: '0123456789ABCDEF',
          kind: 'ech_window_opens',
          petId: PET,
          title: 't',
          dueDate: '2026-12-15',
          dueTime: null,
          leadDays: [1],
          created: false,
        },
      ],
      reminders: [{ seriesId: TRIP, petId: PET, kind: 'trip', dueDate: '2026-12-13' }],
      defaultReminder: { seriesId: TRIP, petId: PET, matchesEntry: true, deleted: false },
      pets: [{ petId: PET, name: 'Truffe', species: 'dog', status: 'active' }],
    };
    expect(TravelPlanViewSchema.safeParse(view).success).toBe(true);
    expect(TravelPlanViewSchema.safeParse({ ...view, version: 0 }).success).toBe(false);
  });
  it('[FR-171] coverage union and reminder refs', () => {
    expect(TravelCoverageSchema.safeParse({ status: 'rules_unavailable' }).success).toBe(true);
    expect(
      TravelCoverageSchema.safeParse({
        status: 'available',
        rules: result.rules,
        origins: ['FR'],
        destinations: [{ code: 'IE', zone: 'Europe/Dublin', echinococcus: true, nationalNotes: 0 }],
        echinococcusSpecies: ['dog'],
        maxAnimals: 5,
        notCoveredLink: { label: 'EU', url: 'https://eur-lex.europa.eu/' },
      }).success,
    ).toBe(true);
    expect(TravelCoverageSchema.safeParse({ status: 'other' }).success).toBe(false);
    expect(
      TripReminderRefSchema.safeParse({
        seriesId: TRIP,
        petId: PET,
        kind: 'reminder',
        dueDate: '2026-12-01',
      }).success,
    ).toBe(false);
  });
  it('[FR-171] deadline reminders request: 1 to 20 unique proposal ids', () => {
    const id = '0123456789ABCDEF';
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [id] }).success).toBe(true);
    expect(codes(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [id, id] }))).toEqual([
      'duplicate_id',
    ]);
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [] }).success).toBe(false);
  });
  it('[FR-172] trip_result_changed params are codes only', () => {
    const p = {
      tripId: TRIP,
      destination: 'IE',
      from: 'pass',
      to: 'fail',
      reasonItem: 'echinococcus',
      reasonKey: 'missing',
    };
    expect(TripResultChangedParamsSchema.safeParse(p).success).toBe(true);
    expect(TripResultChangedParamsSchema.safeParse({ ...p, petName: 'x' }).success).toBe(false);
    expect(NOTIFICATION_TYPES).toContain('trip_result_changed');
  });
});

describe('additive changes', () => {
  const today = '2026-11-28';
  const dashboard = {
    today,
    pets: [],
    hasArchivedPets: false,
    needsAttention: [],
    upcoming: [],
  };
  it('[FR-046] a 005 dashboard payload still parses, and trips parse', () => {
    expect(DashboardResponseSchema.safeParse(dashboard).success).toBe(true);
    const trip = {
      tripId: TRIP,
      name: 'n',
      destination: 'IE',
      entryDate: '2026-12-20',
      entryTime: null,
      returnDate: null,
      overall: 'pass',
      evaluatedAt: '2026-11-28T08:00:00.000Z',
      petIds: [PET],
      stale: false,
    };
    expect(DashboardTripSchema.safeParse(trip).success).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({ ...dashboard, trips: [trip], tripsTotal: 1 }).success,
    ).toBe(true);
    expect(
      DashboardResponseSchema.safeParse({ ...dashboard, trips: [trip, trip, trip, trip] }).success,
    ).toBe(false);
  });
  it('[FR-172] a 004 calendar payload still parses, with an optional trips layer', () => {
    const cal = {
      from: today,
      to: today,
      today,
      timeZone: 'Europe/Paris',
      items: [],
      pets: [],
      truncated: false,
    };
    expect(CalendarResponseSchema.safeParse(cal).success).toBe(true);
    const trips = [
      {
        tripId: TRIP,
        name: 'n',
        destination: 'IE',
        entryDate: today,
        entryTime: '10:00',
        returnDate: null,
        overall: 'fail',
        petIds: [PET],
      },
    ];
    expect(CalendarResponseSchema.safeParse({ ...cal, trips }).success).toBe(true);
  });
  it('[FR-172] series kinds trip and trip_deadline with sourceTripId', () => {
    const series = {
      seriesId: TRIP,
      petId: PET,
      kind: 'trip_deadline',
      sourceTripId: TRIP,
      title: 't',
      category: 'travel',
      anchorDate: today,
      recurrence: { type: 'none' },
      repeatFrom: 'due',
      leadDays: [],
      channels: ['inapp'],
      state: 'active',
      recurring: false,
      version: 1,
      createdAt: '2026-11-28T08:00:00Z',
      updatedAt: '2026-11-28T08:00:00Z',
    };
    const r = ReminderSeriesSchema.safeParse(series);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(ReminderSeriesSchema.safeParse({ ...series, kind: 'other' }).success).toBe(false);
  });
  it('[FR-167] antiparasitic timeZone is optional and an IANA zone', () => {
    const rec = {
      category: 'antiparasitic',
      date: today,
      type: 'echinococcus',
      administeredBy: 'vet',
      time: '10:00',
      vetName: 'v',
      clinic: 'c',
    };
    expect(AntiparasiticCreateSchema.safeParse(rec).success).toBe(true);
    expect(AntiparasiticCreateSchema.safeParse({ ...rec, timeZone: 'Europe/Dublin' }).success).toBe(
      true,
    );
    expect(codes(AntiparasiticCreateSchema.safeParse({ ...rec, timeZone: 'Mars/Base' }))).toEqual([
      'invalid_zone',
    ]);
    expect(
      AntiparasiticPatchSchema.safeParse({ category: 'antiparasitic', timeZone: null }).success,
    ).toBe(true);
    expect(
      codes(AntiparasiticPatchSchema.safeParse({ category: 'antiparasitic', timeZone: 'x' })),
    ).toEqual(['invalid_zone']);
  });
  it('[FR-164] errors: reasons, limit trips, id scope and counter', () => {
    for (const r of TRAVEL_ERROR_REASONS)
      expect(ApiErrorReasonSchema.safeParse(r).success).toBe(true);
    expect(ApiErrorReasonSchema.safeParse('idempotency_key_reused').success).toBe(true);
    expect(LIMIT_REACHED_LIMITS).toContain('trips');
    expect(keys.tripChangeEntry('sub', TRIP, PET).SK).toBe(`NE#TRIPCHG#${TRIP}#${PET}`);
    expect(TRIP_FANOUT_MONTHS).toBe(36);
    expect(TRIP_FANOUT_MARGIN_MONTHS).toBe(1);
    expect(TRIP_MAX_STAY_DAYS).toBe(365);
    expect(ID_SCOPES.trip).toBe('trip');
    expect(COUNTERS.tripCount).toBe('tripCount');
  });
});
