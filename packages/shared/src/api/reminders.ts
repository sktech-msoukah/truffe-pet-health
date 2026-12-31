// Reminders, occurrences and calendar of 004 [US-031] to [US-035] [FR-083] [FR-085] [FR-086] [FR-087] [FR-088]
// [FR-090] [FR-091] [FR-093] [FR-094] [FR-095] [FR-096].
// Mirrors components.schemas of specs/004-reminders-calendar-email/contracts/openapi.yaml.
// Every custom refine sets `params.code` (plan D19): the platform validator sends it on the wire. The codes are the
// `ValidationIssue.code` list of the contract (see REMINDER_ISSUE_CODES). Checks that need "today" in the owner's
// zone (dueDate window, completedOn, snooze until) are made by the service with the helpers of reminders/limits.ts.
import { z } from 'zod';
import { IdempotencyKeyHeaderSchema } from './idempotency.ts';
import { isValidLocalDate } from '../pets/dates.ts';
import { REMINDER_FIELD_LIMITS as L, localDaysBetween } from '../reminders/limits.ts';
import {
  MAX_DOSES_PER_DAY,
  MIN_DOSE_SPACING_MINUTES,
  type DoseSchedule as DoseScheduleType,
} from '../time/doses.ts';
import { Id26Schema, InstantSchema } from './pets.ts';
import {
  CountryOrTerritorySchema,
  OverallSchema,
  TripLocalDateSchema,
  TripLocalTimeSchema,
} from './travel.ts';

/** Contract issue codes of 004 (ValidationIssue.code) plus the codes reused from 003. */
export const REMINDER_ISSUE_CODES = [
  'required',
  'too_long',
  'invalid_characters',
  'out_of_range',
  'duplicate_lead',
  'duplicate_channel',
  'lead_exceeds_interval',
  'ends_before_start',
  'inapp_required',
  'date_in_future',
  'range_too_large',
  'range_inverted',
  'no_changes',
  'field_not_allowed_for_scope',
  'invalid_token',
  'invalid_date',
  'duplicate_id',
  'too_many_overrides',
] as const;
export type ReminderIssueCode = (typeof REMINDER_ISSUE_CODES)[number];

const code = (c: ReminderIssueCode): { error: string; params: { code: string } } => ({
  error: c,
  params: { code: c },
});

const addIssue = (
  ctx: z.RefinementCtx,
  c: ReminderIssueCode,
  path: (string | number)[] = [],
): void => {
  ctx.addIssue({ code: 'custom', message: c, path, params: { code: c } });
};

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

export const ReminderIdSchema = Id26Schema;
export const OccurrenceIdSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}\.[0-9A-HJKMNP-TV-Z]{26}\.[0-9]{6}$/);

/** 'YYYY-MM-DD', a real calendar date. Issue `invalid_date` (shape or calendar). */
export const ReminderLocalDateSchema = z
  .string()
  .refine(
    (v) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) && isValidLocalDate(v),
    code('invalid_date'),
  );
export const ReminderLocalTimeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

export const REMINDER_CATEGORIES = [
  'vaccination',
  'antiparasitic',
  'medication',
  'appointment',
  'travel',
  'weight',
  'other',
] as const;
export const ReminderCategorySchema = z.enum(REMINDER_CATEGORIES);
export type ReminderCategoryValue = z.infer<typeof ReminderCategorySchema>;

export const ReminderLeadDaysSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(3),
  z.literal(7),
  z.literal(14),
  z.literal(30),
  z.literal(60),
]);
export const REMINDER_CHANNELS = ['inapp', 'email'] as const;
export const ReminderChannelSchema = z.enum(REMINDER_CHANNELS);
export const REPEAT_FROM = ['completion', 'due'] as const;
export const RepeatFromSchema = z.enum(REPEAT_FROM);
export const OCCURRENCE_STATES = [
  'scheduled',
  'due_soon',
  'due_today',
  'overdue',
  'done',
  'skipped',
  'cancelled',
] as const;
export const OccurrenceStateSchema = z.enum(OCCURRENCE_STATES);
/** 004 emitted `reminder` only; 005 adds the managed kinds `dose` and `appointment`. */
export const SERIES_KINDS = ['reminder', 'dose', 'appointment', 'trip', 'trip_deadline'] as const;
export const SERIES_STATES = ['active', 'ended', 'cancelled'] as const;
export const SeriesStateSchema = z.enum(SERIES_STATES);

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;

/** Title: trimmed, 1-120 characters, no control characters. Issues `required`, `too_long`, `invalid_characters`. */
export const ReminderTitleSchema = z
  .custom<string>((v) => typeof v === 'string', code('required'))
  .pipe(
    z.string().superRefine((raw, ctx) => {
      const v = raw.trim();
      if (v.length === 0) addIssue(ctx, 'required');
      else if (v.length > L.titleMax) addIssue(ctx, 'too_long');
      else if (HAS_CONTROL.test(v)) addIssue(ctx, 'invalid_characters');
    }),
  )
  .transform((v) => v.trim());

/** Notes: at most 2,000 characters (line breaks allowed). Issue `too_long`. */
const NotesString = z.string().refine((v) => v.length <= L.notesMax, code('too_long'));

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

export const RECURRENCE_UNITS = ['day', 'week', 'month', 'year'] as const;
export const RecurrenceUnitSchema = z.enum(RECURRENCE_UNITS);

export const RecurrenceEndSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('never') }),
  z.strictObject({
    type: z.literal('after'),
    count: z
      .number()
      .int()
      .refine((n) => n >= 1 && n <= L.endsAfterMax, code('out_of_range')),
  }),
  z.strictObject({ type: z.literal('on'), date: ReminderLocalDateSchema }),
]);
export type ReminderRecurrenceEnd = z.infer<typeof RecurrenceEndSchema>;

export const RecurrenceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({
    type: z.literal('every'),
    every: z.number().int(),
    unit: RecurrenceUnitSchema,
    ends: RecurrenceEndSchema,
  }),
]);
export type ReminderRecurrence = z.infer<typeof RecurrenceSchema>;

/** Checks `every` against the range of its unit (issue `out_of_range` on `every`). */
const refineRecurrenceRange = (
  rec: ReminderRecurrence,
  ctx: z.RefinementCtx,
  base: (string | number)[],
): void => {
  if (rec.type === 'every' && (rec.every < 1 || rec.every > L.everyMax[rec.unit])) {
    addIssue(ctx, 'out_of_range', [...base, 'every']);
  }
};

/** Interval length in days used by the lead-time rule (OQ-2). */
function recurrenceIntervalDays(rec: ReminderRecurrence): number | undefined {
  return rec.type === 'every' ? rec.every * L.everyUnitDays[rec.unit] : undefined;
}

/** Issue `lead_exceeds_interval`: every lead day must be shorter than the interval. */
function leadsFitInterval(rec: ReminderRecurrence, leadDays: readonly number[]): boolean {
  const interval = recurrenceIntervalDays(rec);
  return interval === undefined || leadDays.every((d) => d < interval);
}

const uniqueNumbers = (a: readonly number[]): boolean => new Set(a).size === a.length;

/** Lead days: at most 7 unique values among the FR-090 set. Issue `duplicate_lead`. */
export const ReminderLeadDaysListSchema = z
  .array(ReminderLeadDaysSchema)
  .max(L.leadDaysMax)
  .refine(uniqueNumbers, code('duplicate_lead'));

/** Channels: 1 to 2 unique values, `inapp` always present. Issues `duplicate_channel`, `inapp_required`. */
export const ReminderChannelsSchema = z
  .array(ReminderChannelSchema)
  .min(1)
  .max(L.channelsMax)
  .superRefine((a, ctx) => {
    if (new Set(a).size !== a.length) addIssue(ctx, 'duplicate_channel');
    else if (!a.includes('inapp')) addIssue(ctx, 'inapp_required');
  });

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export const ReminderCreateSchema = z
  .strictObject({
    petId: Id26Schema,
    title: ReminderTitleSchema,
    category: ReminderCategorySchema,
    dueDate: ReminderLocalDateSchema,
    dueTime: ReminderLocalTimeSchema.optional(),
    recurrence: RecurrenceSchema,
    repeatFrom: RepeatFromSchema.default('completion'),
    leadDays: ReminderLeadDaysListSchema,
    channels: ReminderChannelsSchema.default(['inapp', 'email']),
    notes: NotesString.optional(),
    sourceRecordId: Id26Schema.optional(),
  })
  .superRefine((v, ctx) => {
    refineRecurrenceRange(v.recurrence, ctx, ['recurrence']);
    if (v.recurrence.type === 'every') {
      const ends = v.recurrence.ends;
      if (
        ends.type === 'on' &&
        isValidLocalDate(ends.date) &&
        isValidLocalDate(v.dueDate) &&
        ends.date < v.dueDate
      ) {
        addIssue(ctx, 'ends_before_start', ['recurrence', 'ends', 'date']);
      }
      if (!leadsFitInterval(v.recurrence, v.leadDays))
        addIssue(ctx, 'lead_exceeds_interval', ['leadDays']);
    }
  });
export type ReminderCreate = z.infer<typeof ReminderCreateSchema>;
export type ReminderCreateInput = z.input<typeof ReminderCreateSchema>;

// ---------------------------------------------------------------------------
// Dose schedule of 005 (CL-08). Lives here so that ReminderSeries can carry it without an import cycle.
// ---------------------------------------------------------------------------

export const DOSE_ISSUE_CODES = [
  'times_too_close',
  'too_many_doses_per_day',
  'out_of_range',
] as const;

const issueCode = (ctx: z.RefinementCtx, c: string, path: (string | number)[] = []): void => {
  ctx.addIssue({ code: 'custom', message: c, path, params: { code: c } });
};

const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Times of one day: at most 12 (`too_many_doses_per_day`), at least 30 minutes apart, also across midnight (`times_too_close`). */
const DoseTimesSchema = z
  .array(ReminderLocalTimeSchema)
  .min(1)
  .superRefine((times, ctx) => {
    if (times.length > MAX_DOSES_PER_DAY) {
      issueCode(ctx, 'too_many_doses_per_day');
      return;
    }
    const m = times.map(minutesOf).sort((a, b) => a - b);
    if (m.length < 2) return;
    for (let i = 0; i < m.length; i += 1) {
      const next = i === m.length - 1 ? m[0]! + 1440 : m[i + 1]!;
      if (next - m[i]! < MIN_DOSE_SPACING_MINUTES) {
        issueCode(ctx, 'times_too_close');
        return;
      }
    }
  });

export const DOSE_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export const DoseScheduleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('times'), times: DoseTimesSchema }),
  z.strictObject({
    kind: z.literal('every_hours'),
    every: z
      .number()
      .int()
      .refine((n) => n >= 2 && n <= 72, code('out_of_range')),
    firstTime: ReminderLocalTimeSchema,
  }),
  z.strictObject({
    kind: z.literal('weekdays'),
    days: z
      .array(z.number().int())
      .min(1)
      .max(7)
      .refine(
        (a) => a.every((d) => d >= 1 && d <= 7) && new Set(a).size === a.length,
        code('out_of_range'),
      ),
    times: DoseTimesSchema,
  }),
]);
// The type of a dose schedule lives in time/doses.ts (single source); this checks, at compile time, that the schema
// output is exactly that type.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _doseScheduleMatchesSchema: Equal<
  z.infer<typeof DoseScheduleSchema>,
  DoseScheduleType
> = true;
void _doseScheduleMatchesSchema;

// ---------------------------------------------------------------------------
// Headers, path and query parameters
// ---------------------------------------------------------------------------

/** `Idempotency-Key` of 004 (contract: 16 to 64 characters). */
/** Alias of the neutral `IdempotencyKeyHeaderSchema` (`api/idempotency`), kept for the 004/005 callers. */
export const ReminderIdempotencyKeySchema = IdempotencyKeyHeaderSchema;
export const SeriesIdParamsSchema = z.strictObject({ seriesId: Id26Schema });
export const OccurrenceIdParamsSchema = z.strictObject({ occurrenceId: OccurrenceIdSchema });

export const LIST_REMINDER_STATES = ['active', 'ended', 'cancelled', 'all'] as const;
export const ListRemindersQuerySchema = z.strictObject({
  petId: Id26Schema.optional(),
  state: z.enum(LIST_REMINDER_STATES).default('active'),
});
export type ListRemindersQuery = z.infer<typeof ListRemindersQuerySchema>;

// ---------------------------------------------------------------------------
// Responses: series and occurrences
// ---------------------------------------------------------------------------

const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable();

export const ReminderSeriesSchema = z.strictObject({
  seriesId: Id26Schema,
  petId: Id26Schema,
  kind: z.enum(SERIES_KINDS).optional(),
  managed: z.boolean().optional(),
  doseSchedule: DoseScheduleSchema.optional(),
  courseStart: ReminderLocalDateSchema.optional(),
  courseEnd: Nullable(ReminderLocalDateSchema).optional(),
  dosageText: z.string().optional(),
  title: z.string(),
  category: ReminderCategorySchema,
  anchorDate: ReminderLocalDateSchema,
  dueTime: Nullable(ReminderLocalTimeSchema).optional(),
  recurrence: RecurrenceSchema,
  repeatFrom: RepeatFromSchema,
  leadDays: z.array(ReminderLeadDaysSchema),
  channels: z.array(ReminderChannelSchema),
  notes: Nullable(z.string()).optional(),
  sourceRecordId: Nullable(Id26Schema).optional(),
  /** 010: the trip a `trip` or `trip_deadline` series belongs to. */
  sourceTripId: Nullable(Id26Schema).optional(),
  state: SeriesStateSchema,
  recurring: z.boolean(),
  splitFrom: z
    .strictObject({ seriesId: Id26Schema, seq: z.number().int().min(1) })
    .nullable()
    .optional(),
  version: z.number().int().min(1),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export type ReminderSeriesView = z.infer<typeof ReminderSeriesSchema>;

export const OCCURRENCE_OVERRIDES = ['dueDate', 'dueTime', 'title', 'notes'] as const;

export const OccurrenceSchema = z.strictObject({
  occurrenceId: OccurrenceIdSchema,
  seriesId: Id26Schema,
  petId: Id26Schema,
  seq: z.number().int().min(1),
  title: z.string(),
  category: ReminderCategorySchema,
  dueDate: ReminderLocalDateSchema,
  dueTime: Nullable(ReminderLocalTimeSchema).optional(),
  state: OccurrenceStateSchema,
  snoozed: z.boolean(),
  snoozedUntil: Nullable(ReminderLocalDateSchema).optional(),
  completedOn: Nullable(ReminderLocalDateSchema).optional(),
  completedAt: InstantSchema.optional(),
  skipReason: Nullable(z.string().max(L.skipReasonMax)).optional(),
  notes: Nullable(z.string()).optional(),
  overrides: z.array(z.enum(OCCURRENCE_OVERRIDES)).optional(),
  projected: z.boolean(),
  version: z.number().int().min(0),
});
export type OccurrenceView = z.infer<typeof OccurrenceSchema>;

export const ReminderSeriesDetailSchema = z.strictObject({
  series: ReminderSeriesSchema,
  current: Nullable(OccurrenceSchema),
  history: z.array(OccurrenceSchema).max(L.seriesHistoryMax),
});
export type ReminderSeriesDetail = z.infer<typeof ReminderSeriesDetailSchema>;

export const ReminderListSchema = z.strictObject({
  items: z.array(ReminderSeriesSchema).max(L.seriesListMax),
});
export const ReminderDeletingSchema = z.strictObject({ status: z.literal('deleting') });

export const OCCURRENCE_ACTIONS = [
  'done',
  'snooze',
  'unsnooze',
  'skip',
  'reschedule',
  'edit',
  'open_record',
  'cancel_series',
  'delete_series',
  'complete_appointment',
  'cancel_appointment',
  'open_course',
] as const;

export const OccurrenceDetailSchema = z.strictObject({
  occurrence: OccurrenceSchema,
  series: ReminderSeriesSchema,
  current: z.boolean(),
  actions: z.array(z.enum(OCCURRENCE_ACTIONS)),
  record: z
    .strictObject({
      recordId: Id26Schema,
      category: z.string(),
      title: z.string(),
      dosageText: z.string().optional(),
      status: z.string().optional(),
    })
    .optional(),
});
export type OccurrenceDetail = z.infer<typeof OccurrenceDetailSchema>;

export const OccurrenceActionResultSchema = z.strictObject({
  occurrence: OccurrenceSchema,
  series: ReminderSeriesSchema,
});
export type OccurrenceActionResult = z.infer<typeof OccurrenceActionResultSchema>;

export const RecordPrefillSchema = z.strictObject({
  petId: Id26Schema,
  category: z.enum(['vaccination', 'antiparasitic']),
  date: ReminderLocalDateSchema,
  title: z.string(),
  reminderSeriesId: Id26Schema.optional(),
});
export type RecordPrefill = z.infer<typeof RecordPrefillSchema>;

export const DoneResultSchema = z.strictObject({
  occurrence: OccurrenceSchema,
  series: ReminderSeriesSchema,
  next: Nullable(OccurrenceSchema),
  recordPrefill: Nullable(RecordPrefillSchema).optional(),
});
export type DoneResult = z.infer<typeof DoneResultSchema>;

// ---------------------------------------------------------------------------
// Occurrence actions: edit, done, skip, snooze, reschedule
// ---------------------------------------------------------------------------

export const EDIT_SCOPES = ['this', 'following'] as const;
/** Fields of `changes` that `scope: 'this'` accepts (CL-09). */
export const EDIT_THIS_FIELDS = ['dueDate', 'dueTime', 'title', 'notes'] as const;

const OccurrenceChangesSchema = z.strictObject({
  title: ReminderTitleSchema.optional(),
  category: ReminderCategorySchema.optional(),
  dueDate: ReminderLocalDateSchema.optional(),
  dueTime: Nullable(ReminderLocalTimeSchema).optional(),
  recurrence: RecurrenceSchema.optional(),
  repeatFrom: RepeatFromSchema.optional(),
  leadDays: ReminderLeadDaysListSchema.optional(),
  channels: ReminderChannelsSchema.optional(),
  notes: Nullable(NotesString).optional(),
});

export const OccurrenceEditSchema = z
  .strictObject({
    scope: z.enum(EDIT_SCOPES),
    changes: OccurrenceChangesSchema,
  })
  .superRefine((v, ctx) => {
    const keys = Object.keys(v.changes).filter(
      (k) => (v.changes as Record<string, unknown>)[k] !== undefined,
    );
    if (keys.length === 0) {
      addIssue(ctx, 'no_changes', ['changes']);
      return;
    }
    if (v.scope === 'this') {
      for (const k of keys) {
        if (!(EDIT_THIS_FIELDS as readonly string[]).includes(k)) {
          addIssue(ctx, 'field_not_allowed_for_scope', ['changes', k]);
        }
      }
      return;
    }
    // `following`: the cross-field rules that the request alone can decide (the service re-checks on the merged series).
    const { recurrence, leadDays, dueDate } = v.changes;
    if (recurrence !== undefined) {
      refineRecurrenceRange(recurrence, ctx, ['changes', 'recurrence']);
      if (
        recurrence.type === 'every' &&
        recurrence.ends.type === 'on' &&
        dueDate !== undefined &&
        isValidLocalDate(recurrence.ends.date) &&
        isValidLocalDate(dueDate) &&
        recurrence.ends.date < dueDate
      ) {
        addIssue(ctx, 'ends_before_start', ['changes', 'recurrence', 'ends', 'date']);
      }
      if (leadDays !== undefined && !leadsFitInterval(recurrence, leadDays)) {
        addIssue(ctx, 'lead_exceeds_interval', ['changes', 'leadDays']);
      }
    }
  });
export type OccurrenceEdit = z.infer<typeof OccurrenceEditSchema>;

/** POST done: `completedOn` defaults to today. `date_in_future` and `out_of_range` come from `completedOnIssue`. */
export const DoneInputSchema = z.strictObject({ completedOn: ReminderLocalDateSchema.optional() });
export type DoneInput = z.infer<typeof DoneInputSchema>;

export const SkipInputSchema = z.strictObject({
  reason: z
    .string()
    .refine((v) => v.length <= L.skipReasonMax, code('too_long'))
    .optional(),
});
export type SkipInput = z.infer<typeof SkipInputSchema>;

export const SNOOZE_PRESETS = ['1d', '3d', '1w'] as const;
export const SnoozeInputSchema = z.union([
  z.strictObject({ preset: z.enum(SNOOZE_PRESETS) }),
  z.strictObject({ until: ReminderLocalDateSchema }),
]);
export type SnoozeInput = z.infer<typeof SnoozeInputSchema>;

export const RescheduleInputSchema = z.strictObject({
  dueDate: ReminderLocalDateSchema,
  dueTime: Nullable(ReminderLocalTimeSchema).optional(),
});
export type RescheduleInput = z.infer<typeof RescheduleInputSchema>;

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

/**
 * GET /v1/calendar query. `petIds` and `categories` are comma-separated (>= 0 values); empty or unknown values are
 * dropped by the service, malformed ids are rejected. `to` is inclusive.
 * Issues: `range_inverted` (to < from), `range_too_large` (to - from > 92 days), both on `to`.
 */
export const CalendarQuerySchema = z
  .strictObject({
    from: ReminderLocalDateSchema,
    to: ReminderLocalDateSchema,
    petIds: z
      .string()
      .max(L.calendarQueryPetIdsMaxLength)
      .transform((s) => (s === '' ? [] : s.split(',')))
      .pipe(z.array(Id26Schema).max(L.calendarFilterMaxPets))
      .optional(),
    categories: z
      .string()
      .max(L.calendarQueryCategoriesMaxLength)
      .transform((s) => (s === '' ? [] : s.split(',')))
      .pipe(z.array(ReminderCategorySchema).max(REMINDER_CATEGORIES.length))
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (!isValidLocalDate(v.from) || !isValidLocalDate(v.to)) return;
    const days = localDaysBetween(v.from, v.to);
    if (days < 0) addIssue(ctx, 'range_inverted', ['to']);
    else if (days > L.calendarMaxDays) addIssue(ctx, 'range_too_large', ['to']);
  });
export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;

export const CalendarItemSchema = z.strictObject({
  id: z.string(),
  /** Open enum: 004 emits `reminder`; 005 and 010 add kinds. */
  kind: z.string(),
  occurrenceId: OccurrenceIdSchema.optional(),
  seriesId: Id26Schema.optional(),
  petId: Id26Schema,
  petName: z.string(),
  petColour: z
    .number()
    .int()
    .min(0)
    .max(L.petPaletteSize - 1),
  category: ReminderCategorySchema,
  title: z.string(),
  dueDate: ReminderLocalDateSchema,
  dueTime: Nullable(ReminderLocalTimeSchema).optional(),
  state: OccurrenceStateSchema,
  snoozedUntil: Nullable(ReminderLocalDateSchema).optional(),
  projected: z.boolean(),
  recurring: z.boolean(),
  sourceRecordId: Nullable(Id26Schema).optional(),
  sourceTripId: Nullable(Id26Schema).optional(),
  recordId: Id26Schema.optional(),
  dosageText: z.string().optional(),
  version: z.number().int().min(0).optional(),
});
export type CalendarItem = z.infer<typeof CalendarItemSchema>;

/** 010 trip layer item of `GET /v1/calendar` (FR-172, CL-22). */
export const CalendarTripSchema = z.strictObject({
  tripId: Id26Schema,
  name: z.string(),
  destination: CountryOrTerritorySchema,
  entryDate: TripLocalDateSchema,
  entryTime: Nullable(TripLocalTimeSchema),
  returnDate: Nullable(TripLocalDateSchema),
  overall: OverallSchema,
  petIds: z.array(Id26Schema),
});
export type CalendarTrip = z.infer<typeof CalendarTripSchema>;

export const CalendarPetSchema = z.strictObject({
  petId: Id26Schema,
  name: z.string(),
  colour: z
    .number()
    .int()
    .min(0)
    .max(L.petPaletteSize - 1),
});

export const CalendarResponseSchema = z.strictObject({
  from: ReminderLocalDateSchema,
  to: ReminderLocalDateSchema,
  today: ReminderLocalDateSchema,
  timeZone: z.string(),
  items: z.array(CalendarItemSchema).max(L.calendarMaxItems),
  pets: z.array(CalendarPetSchema),
  truncated: z.boolean(),
  /** 010 (FR-172, CL-22): trips of the range, from their latest stored result. */
  trips: z.array(CalendarTripSchema).optional(),
});
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;

const unique = (a: readonly unknown[]): boolean => new Set(a).size === a.length;

/** PUT /v1/calendar/filter body: last write wins (CL-14). Unique ids, at most 20 pets and 7 categories. */
export const CalendarFilterInputSchema = z.strictObject({
  petIds: z.array(Id26Schema).max(L.calendarFilterMaxPets).refine(unique, code('duplicate_id')),
  categories: z
    .array(ReminderCategorySchema)
    .max(REMINDER_CATEGORIES.length)
    .refine(unique, code('duplicate_id')),
});
export type CalendarFilterInput = z.infer<typeof CalendarFilterInputSchema>;

export const CalendarFilterSchema = CalendarFilterInputSchema.extend({
  updatedAt: Nullable(InstantSchema).optional(),
});
export type CalendarFilter = z.infer<typeof CalendarFilterSchema>;
