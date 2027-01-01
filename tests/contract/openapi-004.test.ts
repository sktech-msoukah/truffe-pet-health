// Contract test OpenAPI <-> Zod for slice 004 [NFR-010] [NFR-032] [US-031] [US-032] [US-033] [US-034] [US-035] [FR-103].
// Parses specs/004-reminders-calendar-email/contracts/openapi.yaml and checks it against the Zod mirrors of
// @truffe-pet-health/shared, the Lambda router (19 operations: 18 authenticated + the public unsubscribe),
// the API stack route table, PUBLIC_ROUTES and the refine issue codes.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ApiErrorSchema,
  CalendarFilterInputSchema,
  CalendarFilterSchema,
  CalendarItemSchema,
  CalendarPetSchema,
  CalendarResponseSchema,
  DoneInputSchema,
  DoneResultSchema,
  MarkReadInputSchema,
  NotificationPageSchema,
  NotificationSchema,
  OccurrenceActionResultSchema,
  OccurrenceDetailSchema,
  OccurrenceEditSchema,
  OccurrenceSchema,
  RecordPrefillSchema,
  RecurrenceEndSchema,
  RecurrenceSchema,
  REMINDER_ISSUE_CODES,
  ReminderCreateSchema,
  ReminderSeriesDetailSchema,
  ReminderSeriesSchema,
  RescheduleInputSchema,
  SkipInputSchema,
  SnoozeInputSchema,
} from '@truffe-pet-health/shared';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { REMINDERS_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { routes as reminderRoutes } from '../../services/api/src/reminders/handler.ts';

type Json = Record<string, unknown>;

const contractPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/004-reminders-calendar-email/contracts/openapi.yaml',
);
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown, what: string): Json => {
  if (!isObj(v)) throw new Error(`${what} is not an object`);
  return v;
};

const contract005Path = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../specs/005-health-records-dashboard/contracts/openapi.yaml',
);

const openapi = parse(readFileSync(contractPath, 'utf8')) as Json;
const schemas = asObj(asObj(openapi.components, 'components').schemas, 'schemas');
const paths = asObj(openapi.paths, 'paths');
const openapi005 = parse(readFileSync(contract005Path, 'utf8')) as Json;
const paths005 = asObj(openapi005.paths, 'paths (005)');

/**
 * Additive optional fields that 005 adds to 004 object schemas. The source of truth is the 005 contract's
 * `components.schemas.ChangesTo004Schemas` (documentation block, mirrored in packages/shared/src/api/reminders.ts).
 * The check below is exact in both directions: a 005 field missing from the mirror, or a new undocumented
 * field, fails. Required keys, strictness and every other field stay checked as before.
 */
const FIELDS_ADDED_BY_005: Record<string, readonly string[]> = {
  ReminderSeries: ['courseEnd', 'courseStart', 'dosageText', 'doseSchedule', 'managed'],
  Occurrence: ['completedAt'],
  OccurrenceDetail: ['record'],
  CalendarItem: ['dosageText', 'recordId'],
};

/**
 * Optional fields that 010 (travel readiness) adds to the 004 schemas: `sourceTripId` on the series and the calendar
 * item (trip reminders, FR-171) and the `trips` layer of the calendar response (FR-172). The source of truth is the 010
 * contract (specs/010-travel-readiness/contracts/openapi.yaml), checked by tests/contract/openapi-010.test.ts.
 */
const FIELDS_ADDED_BY_010: Record<string, readonly string[]> = {
  ReminderSeries: ['sourceTripId'],
  CalendarItem: ['sourceTripId'],
  CalendarResponse: ['trips'],
};

/** Operations that 005 assigns to the `api-reminders` Lambda (summary "Lambda api-reminders"). */
const operations005ForReminders = (): string[] =>
  Object.entries(paths005)
    .flatMap(([p, item]) =>
      Object.entries(asObj(item, p))
        .filter(([m, op]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m) && isObj(op))
        .filter(([, op]) => {
          const summary = (op as Json).summary;
          return typeof summary === 'string' && summary.includes('Lambda api-reminders');
        })
        .map(([m]) => `${m.toUpperCase()} /v1${p}`),
    )
    .sort();

/** Object component schemas -> Zod mirror (property names, required keys, strictness). */
const OBJECT_MIRRORS: Record<string, z.ZodType> = {
  ReminderCreate: ReminderCreateSchema,
  ReminderSeries: ReminderSeriesSchema,
  ReminderSeriesDetail: ReminderSeriesDetailSchema,
  Occurrence: OccurrenceSchema,
  OccurrenceDetail: OccurrenceDetailSchema,
  OccurrenceEdit: OccurrenceEditSchema,
  OccurrenceActionResult: OccurrenceActionResultSchema,
  DoneInput: DoneInputSchema,
  SkipInput: SkipInputSchema,
  RescheduleInput: RescheduleInputSchema,
  RecordPrefill: RecordPrefillSchema,
  DoneResult: DoneResultSchema,
  CalendarItem: CalendarItemSchema,
  CalendarPet: CalendarPetSchema,
  CalendarResponse: CalendarResponseSchema,
  CalendarFilterInput: CalendarFilterInputSchema,
  CalendarFilter: CalendarFilterSchema,
  Notification: NotificationSchema,
  NotificationPage: NotificationPageSchema,
  ApiError: ApiErrorSchema,
};
/**
 * Known drift, reported to the orchestrator (not fixed here: shared code is out of T034's scope): the contract lists
 * `CalendarItem.kind` as required (the handler always emits it) but `CalendarItemSchema.kind` is optional.
 * The required-keys comparison skips exactly these keys; remove the entry once the Zod mirror is aligned.
 */
const KNOWN_REQUIRED_DRIFT: Record<string, string[]> = {};

/** `oneOf` unions and scalars/enums, checked by sample values in the tests below. */
const OTHERS = [
  'Id26',
  'OccurrenceId',
  'LocalDate',
  'LocalTime',
  'Instant',
  'Category',
  'LeadDays',
  'Channel',
  'OccurrenceState',
  'Recurrence',
  'RecurrenceEnd',
  'SnoozeInput',
  'MarkReadInput',
  'NotificationType',
  'ErrorCode',
  'ValidationIssue',
  'GatewayError',
];

/** Resolves `$ref`s and merges `allOf` branches: properties, required keys, additionalProperties. */
function flatten(node: unknown): { props: string[]; required: string[]; strict: boolean } {
  const n = asObj(node, 'schema');
  if (typeof n.$ref === 'string') {
    return flatten(schemas[n.$ref.replace('#/components/schemas/', '')]);
  }
  const props = new Set<string>();
  const required = new Set<string>();
  let strict = n.additionalProperties === false;
  for (const branch of (n.allOf as unknown[] | undefined) ?? []) {
    const f = flatten(branch);
    f.props.forEach((p) => props.add(p));
    f.required.forEach((r) => required.add(r));
    strict = strict || f.strict;
  }
  Object.keys((n.properties as Json | undefined) ?? {}).forEach((p) => props.add(p));
  ((n.required as string[] | undefined) ?? []).forEach((r) => required.add(r));
  return { props: [...props].sort(), required: [...required].sort(), strict };
}

const ID = '0'.repeat(26);
const ID2 = '1'.repeat(26);
const OCC = `${ID}.${ID2}.000001`;
const NOW = '2026-01-01T00:00:00.000Z';

const occurrenceSample = {
  occurrenceId: OCC,
  seriesId: ID2,
  petId: ID,
  seq: 1,
  title: 'Rabies booster',
  category: 'vaccination',
  dueDate: '2026-03-01',
  state: 'scheduled',
  snoozed: false,
  projected: false,
  version: 1,
};
const seriesSample = {
  seriesId: ID2,
  petId: ID,
  title: 'Rabies booster',
  category: 'vaccination',
  anchorDate: '2026-03-01',
  recurrence: { type: 'every', every: 1, unit: 'year', ends: { type: 'never' } },
  repeatFrom: 'completion',
  leadDays: [7, 1],
  channels: ['inapp', 'email'],
  state: 'active',
  recurring: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

describe('openapi 004 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema has a mirror or is a checked union/scalar', () => {
    expect(Object.keys(schemas).sort()).toEqual([...Object.keys(OBJECT_MIRRORS), ...OTHERS].sort());
  });

  it.each(Object.keys(OBJECT_MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: property names, required keys and strictness agree',
    (name) => {
      const generated = z.toJSONSchema(OBJECT_MIRRORS[name]!, {
        io: 'input',
        unrepresentable: 'any',
      }) as Json;
      const contract = flatten(schemas[name]);
      const expectedProps = [
        ...new Set([
          ...contract.props,
          ...(FIELDS_ADDED_BY_005[name] ?? []),
          ...(FIELDS_ADDED_BY_010[name] ?? []),
        ]),
      ].sort();
      expect(
        Object.keys((generated.properties as Json | undefined) ?? {}).sort(),
        `${name} props (004 contract + 005 additions)`,
      ).toEqual(expectedProps);
      const drift = KNOWN_REQUIRED_DRIFT[name] ?? [];
      expect(
        [...((generated.required as string[] | undefined) ?? [])].sort(),
        `${name} required`,
      ).toEqual(contract.required.filter((r) => !drift.includes(r)));
      expect(generated.additionalProperties === false, `${name} strict`).toBe(contract.strict);
    },
  );

  it('[NFR-032] samples valid for the contract parse with the Zod mirrors', () => {
    expect(OccurrenceSchema.safeParse(occurrenceSample).success).toBe(true);
    expect(ReminderSeriesSchema.safeParse(seriesSample).success).toBe(true);
    expect(
      ReminderSeriesDetailSchema.safeParse({
        series: seriesSample,
        current: occurrenceSample,
        history: [],
      }).success,
    ).toBe(true);
    expect(
      ReminderCreateSchema.safeParse({
        petId: ID,
        title: 'Rabies booster',
        category: 'vaccination',
        dueDate: '2026-03-01',
        recurrence: { type: 'none' },
        leadDays: [7],
      }).success,
    ).toBe(true);
    expect(
      NotificationSchema.safeParse({
        notificationId: ID,
        type: 'reminder',
        titleKey: 'notifications.reminder',
        params: { title: 'x', n: 1, ok: true },
        link: '/app/calendar',
        read: false,
        createdAt: NOW,
      }).success,
    ).toBe(true);
    expect(NotificationPageSchema.safeParse({ items: [], unread: 0 }).success).toBe(true);
  });

  it('[FR-084] recurrence and end unions agree with the contract', () => {
    expect(RecurrenceSchema.safeParse({ type: 'none' }).success).toBe(true);
    expect(
      RecurrenceSchema.safeParse({
        type: 'every',
        every: 366,
        unit: 'day',
        ends: { type: 'never' },
      }).success,
    ).toBe(true);
    expect(
      RecurrenceSchema.safeParse({ type: 'every', every: 1, unit: 'hour', ends: { type: 'never' } })
        .success,
    ).toBe(false);
    // The per-unit ranges (1-366 days ... 1-10 years) are a refine of ReminderCreate (issue out_of_range).
    const create = (every: number, unit: string): boolean =>
      ReminderCreateSchema.safeParse({
        petId: ID,
        title: 'x',
        category: 'other',
        dueDate: '2026-03-01',
        recurrence: { type: 'every', every, unit, ends: { type: 'never' } },
        leadDays: [],
      }).success;
    expect(create(10, 'year')).toBe(true);
    expect(create(11, 'year')).toBe(false);
    expect(create(367, 'day')).toBe(false);
    expect(RecurrenceEndSchema.safeParse({ type: 'after', count: 999 }).success).toBe(true);
    expect(RecurrenceEndSchema.safeParse({ type: 'after', count: 1000 }).success).toBe(false);
    expect(RecurrenceEndSchema.safeParse({ type: 'on', date: '2027-01-01' }).success).toBe(true);
    expect(RecurrenceEndSchema.safeParse({ type: 'forever' }).success).toBe(false);
  });

  it('[FR-094] snooze and mark-read unions agree with the contract', () => {
    for (const ok of [
      { preset: '1d' },
      { preset: '3d' },
      { preset: '1w' },
      { until: '2026-05-01' },
    ]) {
      expect(SnoozeInputSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    expect(SnoozeInputSchema.safeParse({ preset: '2d' }).success).toBe(false);
    expect(SnoozeInputSchema.safeParse({ preset: '1d', until: '2026-05-01' }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [ID] }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ all: true }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ all: false }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(MarkReadInputSchema.safeParse({ ids: [ID, ID] }).success).toBe(false);
  });

  it('[NFR-032] limits agree (title 120, notes 2000, skip reason 200, lead days enum, 7 leads)', () => {
    const base = {
      petId: ID,
      title: 'x',
      category: 'other',
      dueDate: '2026-03-01',
      recurrence: { type: 'none' },
      leadDays: [],
    };
    const props = asObj(asObj(schemas.ReminderCreate, 'rc').properties, 'p');
    expect(asObj(props.title, 'title').maxLength).toBe(120);
    expect(asObj(props.notes, 'notes').maxLength).toBe(2000);
    expect(ReminderCreateSchema.safeParse({ ...base, title: 'x'.repeat(120) }).success).toBe(true);
    expect(ReminderCreateSchema.safeParse({ ...base, title: 'x'.repeat(121) }).success).toBe(false);
    expect(ReminderCreateSchema.safeParse({ ...base, notes: 'n'.repeat(2001) }).success).toBe(
      false,
    );
    expect(asObj(schemas.LeadDays, 'ld').enum).toEqual([0, 1, 3, 7, 14, 30, 60]);
    expect(ReminderCreateSchema.safeParse({ ...base, leadDays: [5] }).success).toBe(false);
    const skip = asObj(asObj(schemas.SkipInput, 'si').properties, 'p');
    expect(asObj(skip.reason, 'reason').maxLength).toBe(200);
    expect(SkipInputSchema.safeParse({ reason: 'r'.repeat(200) }).success).toBe(true);
    expect(SkipInputSchema.safeParse({ reason: 'r'.repeat(201) }).success).toBe(false);
    expect(asObj(schemas.Channel, 'ch').enum).toEqual(['inapp', 'email']);
    expect(asObj(schemas.Category, 'cat').enum).toEqual([
      'vaccination',
      'antiparasitic',
      'medication',
      'appointment',
      'travel',
      'weight',
      'other',
    ]);
  });

  it('[NFR-032] occurrence edit: empty changes and out-of-scope fields are issues', () => {
    const empty = OccurrenceEditSchema.safeParse({ scope: 'this', changes: {} });
    expect(empty.success).toBe(false);
    const bad = OccurrenceEditSchema.safeParse({ scope: 'this', changes: { category: 'other' } });
    expect(bad.success).toBe(false);
    expect(
      OccurrenceEditSchema.safeParse({ scope: 'following', changes: { category: 'other' } })
        .success,
    ).toBe(true);
  });
});

describe('openapi 004 ValidationIssue codes [FR-090]', () => {
  const description = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );

  it('[FR-090] every refine code of the shared package is in the contract description', () => {
    for (const code of REMINDER_ISSUE_CODES) {
      expect(description, code).toMatch(new RegExp(`\\b${code}\\b`));
    }
  });

  it('[FR-090] every code listed in the contract description is a shared refine code', () => {
    const listed = description
      .split(/[\s,().]+/)
      .filter((w) => /^[a-z]+(_[a-z]+)+$/.test(w) || w === 'required');
    for (const w of listed) {
      // words from prose such as "stored occurrences" are not snake_case; snake_case words must be codes.
      expect(REMINDER_ISSUE_CODES as readonly string[], w).toContain(w);
    }
  });
});

describe('openapi 004 routes vs router, API stack and PUBLIC_ROUTES [NFR-032] [NFR-010]', () => {
  const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
  // `/me/session` and `/me/preferences` only document the 004 additions to 001/002 routes served by other Lambdas.
  const EXTENSION_PATHS = ['/me/session', '/me/preferences'];
  const contractOps = Object.entries(paths)
    .filter(([p]) => !EXTENSION_PATHS.includes(p))
    .flatMap(([p, item]) =>
      Object.keys(asObj(item, p))
        .filter((m) => METHODS.includes(m))
        .map((m) => `${m.toUpperCase()} /v1${p}`),
    )
    .sort();
  const operation = (key: string): Json => {
    const [m, p] = key.split(' ') as [string, string];
    return asObj(asObj(paths[p.replace(/^\/v1/, '')], p)[m.toLowerCase()], key);
  };
  const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));
  const PUBLIC_004 = 'POST /v1/email/unsubscribe';
  const authenticated = contractOps.filter((k) => k !== PUBLIC_004);

  it('[NFR-032] the contract has 19 operations and the Lambda router serves exactly them (+ 005 api-reminders routes)', () => {
    expect(contractOps).toHaveLength(19);
    const expectedRouter = [...contractOps, ...operations005ForReminders()].sort();
    expect(expectedRouter).toEqual([...contractOps, 'GET /v1/dashboard'].sort());
    expect(reminderRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(expectedRouter);
  });

  it('[NFR-032] the 005 contract documents every field allowed by FIELDS_ADDED_BY_005', () => {
    const changes = asObj(
      asObj(asObj(openapi005.components, 'components (005)').schemas, 'schemas (005)')
        .ChangesTo004Schemas,
      'ChangesTo004Schemas',
    );
    const doc = typeof changes.description === 'string' ? changes.description : '';
    for (const [name, fields] of Object.entries(FIELDS_ADDED_BY_005)) {
      for (const f of fields) expect(doc, `${name}.${f} documented in 005`).toContain(f);
    }
  });

  it('[NFR-032] the API stack route table equals the contract', () => {
    expect(REMINDERS_ROUTES.map((r) => `${String(r.method)} ${r.path}`).sort()).toEqual(
      contractOps,
    );
  });

  it('[NFR-010] 18 routes are authenticated and only the unsubscribe is public', () => {
    expect(authenticated).toHaveLength(18);
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    expect(operation(PUBLIC_004).security).toEqual([]);
    for (const key of authenticated) {
      expect(PUBLIC_ROUTES as readonly string[], key).not.toContain(key);
      const op = operation(key);
      if ('security' in op) expect(op.security, key).not.toEqual([]);
      expect(statuses(key), key).toEqual(expect.arrayContaining(['401', '500']));
    }
  });

  it('[NFR-010] PUBLIC_ROUTES holds exactly the 5 public routes', () => {
    expect([...PUBLIC_ROUTES].sort()).toEqual(
      [
        'GET /v1/health',
        // 009 (CL-15): the public rules page; checked by openapi-009.test.ts.
        'GET /v1/public/rules',
        'POST /v1/auth/resend-code',
        'POST /v1/auth/sign-up',
        'POST /v1/email/unsubscribe',
      ].sort(),
    );
    expect(PUBLIC_ROUTES).toHaveLength(5);
    expect(PUBLIC_ROUTES as readonly string[]).toContain(PUBLIC_004);
  });

  it('[FR-103] the unsubscribe is POST only (GET is not routed) and documents 200, 400, 429, 500', () => {
    expect(
      reminderRoutes.some((r) => r.path === '/v1/email/unsubscribe' && r.method !== 'POST'),
    ).toBe(false);
    expect(statuses(PUBLIC_004)).toEqual(expect.arrayContaining(['200', '400', '429', '500']));
    expect(statuses(PUBLIC_004)).not.toContain('401');
  });

  it('[NFR-010] every authenticated route with a path parameter documents 404 (foreign id looks missing)', () => {
    for (const key of authenticated.filter((k) => k.includes('{'))) {
      expect(statuses(key), key).toContain('404');
    }
  });

  it('[NFR-034] mutations require If-Match, creates and done require Idempotency-Key', () => {
    const paramRefs = (key: string): string[] => {
      const path = key.split(' ')[1]!.replace(/^\/v1/, '');
      const pathLevel = (asObj(paths[path], path).parameters as Json[] | undefined) ?? [];
      const opLevel = (operation(key).parameters as Json[] | undefined) ?? [];
      return [...pathLevel, ...opLevel].map((p) => String(p.$ref ?? p.name));
    };
    for (const key of [
      'DELETE /v1/reminders/{seriesId}',
      'POST /v1/reminders/{seriesId}/cancel',
      'PATCH /v1/occurrences/{occurrenceId}',
      'POST /v1/occurrences/{occurrenceId}/snooze',
      'DELETE /v1/occurrences/{occurrenceId}/snooze',
      'POST /v1/occurrences/{occurrenceId}/skip',
      'POST /v1/occurrences/{occurrenceId}/reschedule',
    ]) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IfMatch')),
        key,
      ).toBe(true);
      expect(statuses(key), key).toContain('409');
    }
    for (const key of ['POST /v1/reminders', 'POST /v1/occurrences/{occurrenceId}/done']) {
      expect(
        paramRefs(key).some((r) => r.endsWith('/IdempotencyKey')),
        key,
      ).toBe(true);
    }
  });

  it('[NFR-032] every operation documents one success status and every status is a known HTTP code', () => {
    for (const key of contractOps) {
      const s = statuses(key);
      expect(
        s.some((c) => c.startsWith('2')),
        `${key} success`,
      ).toBe(true);
      for (const code of s) expect(code, key).toMatch(/^[1-5]\d\d$/);
    }
  });
});
