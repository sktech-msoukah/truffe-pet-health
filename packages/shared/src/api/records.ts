// Health records of 005 [FR-042] [FR-043] [FR-044] [FR-062] [FR-063] [FR-065] [FR-067] [FR-068] [FR-070] [FR-074]
// [FR-075] [FR-076] [FR-077] [FR-078] [FR-080] [FR-082] [FR-213].
// Mirrors components.schemas of specs/005-health-records-dashboard/contracts/openapi.yaml.
// Every custom refine sets `params.code` (plan D19). Checks that need "today", the pet species or the stored record
// (date_in_future, date_in_past, valence_not_for_species, type_not_for_species, stop_before_recorded_dose, use_stop,
// course_has_recorded_doses) are made by the service. `dosageText` is never trimmed or normalised (D19, FR-073).
import { IANAZone } from 'luxon';
import { z } from 'zod';
import { isValidLocalDate } from '../pets/dates.ts';
import { HEALTH_RECORD_CATEGORIES, type HealthRecordCategory } from '../model/keys.ts';
import { RECORD_LIMITS, RECORD_TEXT_MAX } from '../records/limits.ts';
import { ALL_VACCINE_VALENCES } from '../records/valences.ts';
import { localDaysBetween } from '../reminders/limits.ts';
import { courseLastDay, type CourseEnd as CourseEndType } from '../time/doses.ts';
import { Id26Schema, InstantSchema, LocalDateSchema } from './pets.ts';
import { RabiesMissingSchema, RabiesStatusValueSchema } from './rules.ts';
import { RuleCodeSchema, RulesVersionIdSchema } from '../rules/version.ts';
import { RecordVetContactSchema } from './contacts.ts';
import { RecordDocumentSummarySchema } from './documents.ts';
import {
  DoseScheduleSchema,
  OccurrenceIdSchema,
  ReminderLeadDaysListSchema,
  ReminderLocalDateSchema,
  ReminderLocalTimeSchema,
  ReminderTitleSchema,
} from './reminders.ts';

export { DoseScheduleSchema } from './reminders.ts';

/** Contract issue codes used by 005 record schemas (ValidationIssue.code). */
export const RECORD_ISSUE_CODES = [
  'valence_not_for_species',
  'duplicate_valence',
  'valid_from_before_date',
  'valid_until_not_after_date',
  'valid_until_not_after_valid_from',
  'classification_not_rabies',
  'booster_without_valid_until',
  'type_not_for_species',
  'date_in_past',
  'end_before_start',
  'times_too_close',
  'too_many_doses_per_day',
  'stop_before_recorded_dose',
  'use_stop',
  'reminders_choice_required',
  'invalid_category',
  'duplicate_category',
  'required',
  'too_long',
  'invalid_characters',
  'out_of_range',
  'date_in_future',
  'lead_exceeds_interval',
  'duplicate_lead',
  'range_inverted',
  'range_too_large',
  'no_changes',
  'invalid_date',
] as const;
export type RecordIssueCode = (typeof RECORD_ISSUE_CODES)[number];

const code = (c: RecordIssueCode): { error: string; params: { code: string } } => ({
  error: c,
  params: { code: c },
});
const addIssue = (
  ctx: z.RefinementCtx,
  c: RecordIssueCode,
  path: (string | number)[] = [],
): void => {
  ctx.addIssue({ code: 'custom', message: c, path, params: { code: c } });
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Categories: `HEALTH_RECORD_CATEGORIES` (model/keys.ts) is the single source. */
export const RecordCategorySchema = z.enum(HEALTH_RECORD_CATEGORIES);
export type RecordCategoryValue = HealthRecordCategory;

/** Valences: `ALL_VACCINE_VALENCES` (records/valences.ts, built from the 003 species map) is the single source. */
export const ValenceSchema = z.enum(ALL_VACCINE_VALENCES);
export type Valence = z.infer<typeof ValenceSchema>;

export const RABIES_CLASSIFICATION_VALUES = [
  'primary_single',
  'primary_dose_1',
  'primary_dose_2',
  'booster',
] as const;
export const RabiesClassificationValueSchema = z.enum(RABIES_CLASSIFICATION_VALUES);

export const ANTIPARASITIC_RECORD_TYPES = [
  'internal',
  'external',
  'combined',
  'echinococcus',
] as const;
export const ADMINISTERED_BY = ['owner', 'vet'] as const;
export const MEDICATION_ROUTES = ['oral', 'topical', 'injection', 'eye', 'ear', 'other'] as const;
export const VISIT_TYPES = [
  'check_up',
  'consultation',
  'emergency',
  'surgery',
  'dental',
  'test',
  'other',
] as const;
export const VISIT_STATUSES = ['completed', 'planned'] as const;
export const CONDITION_TYPES = ['allergy', 'intolerance', 'chronic', 'other'] as const;
export const CONDITION_STATUSES = ['active', 'resolved'] as const;
export const RECURRENCE_INPUT_UNITS = ['days', 'weeks', 'months'] as const;

/** Field limits come from records/limits.ts (single source). */
const RL = {
  shortTextMax: RECORD_TEXT_MAX.shortText,
  otherLabelMax: RECORD_TEXT_MAX.otherLabel,
  batchMax: RECORD_TEXT_MAX.batch,
  notesMax: RECORD_TEXT_MAX.notes,
  dosageTextMax: RECORD_TEXT_MAX.dosageText,
  reasonMax: RECORD_TEXT_MAX.reason,
  stopReasonMax: RECORD_TEXT_MAX.stopReason,
  valencesMax: RECORD_LIMITS.valencesMax,
  recurrenceEveryMax: RECORD_LIMITS.recurrenceEveryMax,
  recurrenceUnitDays: RECORD_LIMITS.recurrenceUnitDays,
  courseDaysMax: RECORD_LIMITS.courseDaysMax,
  searchMax: RECORD_LIMITS.searchMax,
  timelinePageMax: RECORD_LIMITS.timelineMaxLimit,
  timelinePageDefault: RECORD_LIMITS.timelineDefaultLimit,
  dosesRangeMaxDays: RECORD_LIMITS.dosesRangeMaxDays,
  dosesMaxItems: RECORD_LIMITS.dosesMaxItems,
  cursorMax: RECORD_LIMITS.cursorMax,
} as const;

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;
/** Control characters other than `\n`, `\r` and `\t` (free texts, CL-02 / CL-08; S-2). */
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_EXCEPT_BREAKS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** Dosage (CL-08): every control character but line breaks, tab included; same rule as the course service. */
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_DOSAGE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

/** A required field: a missing or null value gives issue `required`, then `schema` applies. */
const required = <T extends z.ZodType>(schema: T) =>
  z
    .custom<unknown>((v) => v !== undefined && v !== null, code('required'))
    .pipe(schema as z.ZodType<z.output<T>, unknown>);

/** Single line text of at most `max` characters (not trimmed). Issues `too_long`, `invalid_characters`. */
const lineText = (max: number) =>
  z.string().superRefine((v, ctx) => {
    if (v.length > max) addIssue(ctx, 'too_long');
    else if (HAS_CONTROL.test(v)) addIssue(ctx, 'invalid_characters');
  });
/** Required line text: not blank after trimming (issue `required`) but returned untouched. */
const requiredLine = (max: number) =>
  required(
    lineText(max).superRefine((v, ctx) => {
      if (v.trim().length === 0) addIssue(ctx, 'required');
    }),
  );
const ShortText = lineText(RL.shortTextMax);
/** Free text (line breaks allowed) of at most `max` characters. Issues `too_long`, `invalid_characters`. */
const freeText = (max: number) =>
  z.string().superRefine((v, ctx) => {
    if (v.length > max) addIssue(ctx, 'too_long');
    else if (HAS_CONTROL_EXCEPT_BREAKS.test(v)) addIssue(ctx, 'invalid_characters');
  });
const NotesText = freeText(RL.notesMax);

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` (condition "since", CL-11). */
export const PartialDateSchema = z.string().refine((v) => {
  if (/^[0-9]{4}$/.test(v)) return Number(v) >= 1;
  const m = /^([0-9]{4})-([0-9]{2})$/.exec(v);
  if (m) return Number(m[1]) >= 1 && Number(m[2]) >= 1 && Number(m[2]) <= 12;
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) && isValidLocalDate(v);
}, code('invalid_date'));

/** Patch only (R-16): an optional field accepts `null` to clear it; `undefined` leaves it untouched. */
const clearable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

const intIn = (min: number, max: number) =>
  z
    .number()
    .int()
    .refine((n) => n >= min && n <= max, code('out_of_range'));

export const RecordIdSchema = Id26Schema;
export const RecordIdParamsSchema = z.strictObject({ petId: Id26Schema, recordId: Id26Schema });

// ---------------------------------------------------------------------------
// Booster, recurrence, reminder inputs
// ---------------------------------------------------------------------------

export const BoosterInputSchema = z.strictObject({
  title: ReminderTitleSchema,
  dueDate: required(ReminderLocalDateSchema),
  leadDays: required(ReminderLeadDaysListSchema),
});
export type BoosterInput = z.infer<typeof BoosterInputSchema>;

export const RecurrenceInputSchema = z
  .strictObject({
    every: required(z.number().int()),
    unit: required(z.enum(RECURRENCE_INPUT_UNITS)),
  })
  .superRefine((v, ctx) => {
    const max = RL.recurrenceEveryMax[v.unit];
    if (v.every < 1 || v.every > max) addIssue(ctx, 'out_of_range', ['every']);
  });
export type RecurrenceInput = z.infer<typeof RecurrenceInputSchema>;

export const RecurrenceReminderInputSchema = z.strictObject({
  title: ReminderTitleSchema,
  leadDays: required(ReminderLeadDaysListSchema),
});
export type RecurrenceReminderInput = z.infer<typeof RecurrenceReminderInputSchema>;

export const AppointmentReminderInputSchema = z.strictObject({
  leadDays: required(ReminderLeadDaysListSchema),
});
export type AppointmentReminderInput = z.infer<typeof AppointmentReminderInputSchema>;

// ---------------------------------------------------------------------------
// Course end
// ---------------------------------------------------------------------------

export const CourseEndSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('until'), date: required(ReminderLocalDateSchema) }),
  z.strictObject({ type: z.literal('days'), count: required(intIn(1, RL.courseDaysMax)) }),
  z.strictObject({ type: z.literal('ongoing') }),
]);
// The type lives in time/doses.ts (single source); compile-time check that the schema output is exactly it.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _courseEndMatchesSchema: Equal<z.infer<typeof CourseEndSchema>, CourseEndType> = true;
void _courseEndMatchesSchema;

// ---------------------------------------------------------------------------
// Create and patch, per category
// ---------------------------------------------------------------------------

const ValencesSchema = z
  .array(ValenceSchema)
  .min(1)
  .max(RL.valencesMax)
  .refine((a) => new Set(a).size === a.length, code('duplicate_valence'));

const vaccinationShape = {
  otherLabel: lineText(RL.otherLabelMax).optional(),
  product: ShortText.optional(),
  manufacturer: ShortText.optional(),
  batch: lineText(RL.batchMax).optional(),
  vetName: ShortText.optional(),
  clinic: ShortText.optional(),
  validFrom: ReminderLocalDateSchema.optional(),
  validUntil: ReminderLocalDateSchema.optional(),
  rabiesClassification: RabiesClassificationValueSchema.nullable().optional(),
  vetContactId: Id26Schema.optional(),
  notes: NotesText.optional(),
};

interface VaccinationLike {
  date?: string | undefined;
  valences?: readonly string[] | undefined;
  validFrom?: string | null | undefined;
  validUntil?: string | null | undefined;
  rabiesClassification?: string | null | undefined;
}
const okDate = (v: string | null | undefined): v is string =>
  v !== undefined && v !== null && isValidLocalDate(v);

function refineVaccination(v: VaccinationLike, ctx: z.RefinementCtx): void {
  if (okDate(v.validFrom) && okDate(v.date) && v.validFrom < v.date) {
    addIssue(ctx, 'valid_from_before_date', ['validFrom']);
  }
  if (okDate(v.validUntil)) {
    if (okDate(v.date) && v.validUntil <= v.date) {
      addIssue(ctx, 'valid_until_not_after_date', ['validUntil']);
    } else if (okDate(v.validFrom) && v.validUntil <= v.validFrom) {
      addIssue(ctx, 'valid_until_not_after_valid_from', ['validUntil']);
    }
  }
  if (
    v.rabiesClassification !== undefined &&
    v.rabiesClassification !== null &&
    v.valences !== undefined &&
    !v.valences.includes('rabies')
  ) {
    addIssue(ctx, 'classification_not_rabies', ['rabiesClassification']);
  }
}

export const VaccinationCreateSchema = z
  .strictObject({
    category: z.literal('vaccination'),
    date: required(ReminderLocalDateSchema),
    valences: required(ValencesSchema),
    ...vaccinationShape,
    booster: BoosterInputSchema.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    refineVaccination(v, ctx);
    if (v.booster && v.validUntil === undefined) {
      addIssue(ctx, 'booster_without_valid_until', ['booster']);
    }
  });

/** 010 (CL-07, OQ-2): IANA zone of the treatment time. Issue `invalid_zone`. */
export const AntiparasiticTimeZoneSchema = z
  .string()
  .max(64)
  .refine((z) => IANAZone.isValidZone(z), {
    error: 'invalid_zone',
    params: { code: 'invalid_zone' },
  });

const antiparasiticShape = {
  product: ShortText.optional(),
  time: ReminderLocalTimeSchema.optional(),
  timeZone: AntiparasiticTimeZoneSchema.optional(),
  vetName: ShortText.optional(),
  clinic: ShortText.optional(),
  vetContactId: Id26Schema.optional(),
  notes: NotesText.optional(),
};

export const AntiparasiticCreateSchema = z
  .strictObject({
    category: z.literal('antiparasitic'),
    date: required(ReminderLocalDateSchema),
    type: required(z.enum(ANTIPARASITIC_RECORD_TYPES)),
    administeredBy: required(z.enum(ADMINISTERED_BY)),
    ...antiparasiticShape,
    recurrence: RecurrenceInputSchema.optional(),
    reminder: RecurrenceReminderInputSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'echinococcus') {
      if (v.time === undefined) addIssue(ctx, 'required', ['time']);
      if (v.vetName === undefined) addIssue(ctx, 'required', ['vetName']);
      if (v.clinic === undefined) addIssue(ctx, 'required', ['clinic']);
    }
    if (v.recurrence !== undefined) {
      if (v.reminder === undefined) addIssue(ctx, 'required', ['reminder']);
      else {
        const interval = v.recurrence.every * RL.recurrenceUnitDays[v.recurrence.unit];
        if (v.reminder.leadDays.some((d) => d >= interval)) {
          addIssue(ctx, 'lead_exceeds_interval', ['reminder', 'leadDays']);
        }
      }
    }
  });

const medicationShape = {
  route: z.enum(MEDICATION_ROUTES).optional(),
  prescriber: ShortText.optional(),
  vetContactId: Id26Schema.optional(),
  doseEmails: z.boolean().optional(),
  notes: NotesText.optional(),
};

/** `dosageText` is kept byte for byte (no trim, no normalisation, never parsed; FR-073). */
const DosageTextSchema = required(
  z.string().superRefine((v, ctx) => {
    if (v.length < 1) addIssue(ctx, 'required');
    else if (v.length > RL.dosageTextMax) addIssue(ctx, 'too_long');
    else if (HAS_CONTROL_DOSAGE.test(v)) addIssue(ctx, 'invalid_characters');
  }),
);

function refineCourseEnd(
  v: { start?: string | undefined; end?: CourseEndType | undefined },
  ctx: z.RefinementCtx,
): void {
  if (v.end?.type !== 'until' || !okDate(v.start) || !okDate(v.end.date)) return;
  if (v.end.date < v.start) addIssue(ctx, 'end_before_start', ['end', 'date']);
  else if (
    localDaysBetween(v.start, courseLastDay(v.start, v.end) ?? v.start) >= RL.courseDaysMax
  ) {
    // T002 A2: a bounded course lasts at most 365 days (`lastDay - start <= 364`), on create and on an `end` edit
    // that carries `start` too. The service checks an `end`-only patch against the stored start.
    addIssue(ctx, 'out_of_range', ['end', 'date']);
  }
}

export const MedicationCreateSchema = z
  .strictObject({
    category: z.literal('medication'),
    medication: requiredLine(RL.shortTextMax),
    dosageText: DosageTextSchema,
    schedule: required(DoseScheduleSchema),
    start: required(ReminderLocalDateSchema),
    end: required(CourseEndSchema),
    ...medicationShape,
  })
  .superRefine(refineCourseEnd);

const visitShape = {
  time: ReminderLocalTimeSchema.optional(),
  reason: freeText(RL.reasonMax).optional(),
  vetName: ShortText.optional(),
  clinic: ShortText.optional(),
  vetContactId: Id26Schema.optional(),
  notes: NotesText.optional(),
};

export const VisitCreateSchema = z
  .strictObject({
    category: z.literal('visit'),
    status: required(z.enum(VISIT_STATUSES)),
    date: required(ReminderLocalDateSchema),
    visitType: required(z.enum(VISIT_TYPES)),
    ...visitShape,
    reminder: AppointmentReminderInputSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'planned' && v.time === undefined) addIssue(ctx, 'required', ['time']);
  });

const conditionShape = {
  since: PartialDateSchema.optional(),
  resolvedOn: ReminderLocalDateSchema.optional(),
  notes: NotesText.optional(),
};

export const ConditionCreateSchema = z.strictObject({
  category: z.literal('condition'),
  name: requiredLine(RL.shortTextMax),
  conditionType: required(z.enum(CONDITION_TYPES)),
  status: z.enum(CONDITION_STATUSES).default('active'),
  ...conditionShape,
});

export const RecordCreateSchema = z.discriminatedUnion('category', [
  VaccinationCreateSchema,
  AntiparasiticCreateSchema,
  MedicationCreateSchema,
  VisitCreateSchema,
  ConditionCreateSchema,
]);
export type RecordCreate = z.infer<typeof RecordCreateSchema>;
export type RecordCreateInput = z.input<typeof RecordCreateSchema>;

/** At least one field besides `category` (issue `no_changes`). Returns false when the patch is empty. */
function refineNotEmpty(v: Record<string, unknown>, ctx: z.RefinementCtx): boolean {
  const n = Object.keys(v).filter((k) => k !== 'category' && v[k] !== undefined).length;
  if (n === 0) {
    addIssue(ctx, 'no_changes');
    return false;
  }
  return true;
}

export const VaccinationPatchSchema = z
  .strictObject({
    category: z.literal('vaccination'),
    date: ReminderLocalDateSchema.optional(),
    valences: ValencesSchema.optional(),
    ...vaccinationShape,
    otherLabel: clearable(vaccinationShape.otherLabel),
    product: clearable(vaccinationShape.product),
    manufacturer: clearable(vaccinationShape.manufacturer),
    batch: clearable(vaccinationShape.batch),
    vetName: clearable(vaccinationShape.vetName),
    clinic: clearable(vaccinationShape.clinic),
    vetContactId: clearable(Id26Schema),
    validFrom: clearable(ReminderLocalDateSchema),
    validUntil: clearable(ReminderLocalDateSchema),
    notes: clearable(NotesText),
  })
  .superRefine((v, ctx) => {
    if (refineNotEmpty(v, ctx)) refineVaccination(v, ctx);
  });

export const AntiparasiticPatchSchema = z
  .strictObject({
    category: z.literal('antiparasitic'),
    date: ReminderLocalDateSchema.optional(),
    type: z.enum(ANTIPARASITIC_RECORD_TYPES).optional(),
    administeredBy: z.enum(ADMINISTERED_BY).optional(),
    ...antiparasiticShape,
    product: clearable(ShortText),
    time: clearable(ReminderLocalTimeSchema),
    timeZone: clearable(AntiparasiticTimeZoneSchema),
    vetName: clearable(ShortText),
    clinic: clearable(ShortText),
    vetContactId: clearable(Id26Schema),
    notes: clearable(NotesText),
  })
  .superRefine((v, ctx) => {
    refineNotEmpty(v, ctx);
  });

export const MedicationPatchSchema = z
  .strictObject({
    category: z.literal('medication'),
    medication: requiredLine(RL.shortTextMax).optional(),
    dosageText: DosageTextSchema.optional(),
    schedule: DoseScheduleSchema.optional(),
    start: ReminderLocalDateSchema.optional(),
    end: CourseEndSchema.optional(),
    ...medicationShape,
    route: clearable(z.enum(MEDICATION_ROUTES)),
    prescriber: clearable(ShortText),
    vetContactId: clearable(Id26Schema),
    notes: clearable(NotesText),
  })
  .superRefine((v, ctx) => {
    if (refineNotEmpty(v, ctx)) refineCourseEnd(v, ctx);
  });

export const VisitPatchSchema = z
  .strictObject({
    category: z.literal('visit'),
    date: ReminderLocalDateSchema.optional(),
    visitType: z.enum(VISIT_TYPES).optional(),
    ...visitShape,
    time: clearable(ReminderLocalTimeSchema),
    reason: clearable(freeText(RL.reasonMax)),
    vetName: clearable(ShortText),
    clinic: clearable(ShortText),
    vetContactId: clearable(Id26Schema),
    notes: clearable(NotesText),
  })
  .superRefine((v, ctx) => {
    refineNotEmpty(v, ctx);
  });

export const ConditionPatchSchema = z
  .strictObject({
    category: z.literal('condition'),
    name: requiredLine(RL.shortTextMax).optional(),
    conditionType: z.enum(CONDITION_TYPES).optional(),
    status: z.enum(CONDITION_STATUSES).optional(),
    ...conditionShape,
    since: clearable(PartialDateSchema),
    resolvedOn: clearable(ReminderLocalDateSchema),
    notes: clearable(NotesText),
  })
  .superRefine((v, ctx) => {
    refineNotEmpty(v, ctx);
  });

export const RecordPatchSchema = z.discriminatedUnion('category', [
  VaccinationPatchSchema,
  AntiparasiticPatchSchema,
  MedicationPatchSchema,
  VisitPatchSchema,
  ConditionPatchSchema,
]);
export type RecordPatch = z.infer<typeof RecordPatchSchema>;

// ---------------------------------------------------------------------------
// Course stop, appointment actions, delete query
// ---------------------------------------------------------------------------

export const StopCourseInputSchema = z.strictObject({
  stoppedOn: required(ReminderLocalDateSchema),
  reason: freeText(RL.stopReasonMax).optional(),
});
export type StopCourseInput = z.infer<typeof StopCourseInputSchema>;

export const CompleteAppointmentInputSchema = z.strictObject({
  date: required(ReminderLocalDateSchema),
  time: ReminderLocalTimeSchema.optional(),
  visitType: required(z.enum(VISIT_TYPES)),
  reason: freeText(RL.reasonMax).optional(),
  vetName: ShortText.optional(),
  clinic: ShortText.optional(),
  notes: NotesText.optional(),
});
export type CompleteAppointmentInput = z.infer<typeof CompleteAppointmentInputSchema>;

/** POST cancel: no body field. */
export const CancelAppointmentInputSchema = z.strictObject({});

export const REMINDERS_CHOICES = ['cancel', 'keep'] as const;
export const DeleteRecordQuerySchema = z.strictObject({
  reminders: z.enum(REMINDERS_CHOICES).optional(),
});
export type DeleteRecordQuery = z.infer<typeof DeleteRecordQuerySchema>;

// ---------------------------------------------------------------------------
// Queries: timeline and doses
// ---------------------------------------------------------------------------

/** Comma-separated subset of the categories. Issues `invalid_category`, `duplicate_category`. */
const CategoriesCsvSchema = z
  .string()
  .max(80)
  .transform((s) => (s === '' ? [] : s.split(',')))
  .pipe(
    z.array(z.string()).superRefine((a, ctx) => {
      if (a.some((c) => !(HEALTH_RECORD_CATEGORIES as readonly string[]).includes(c))) {
        addIssue(ctx, 'invalid_category');
      } else if (new Set(a).size !== a.length) addIssue(ctx, 'duplicate_category');
    }),
  )
  .transform((a) => a as RecordCategoryValue[]);

export const TimelineQuerySchema = z
  .strictObject({
    categories: CategoriesCsvSchema.optional(),
    from: ReminderLocalDateSchema.optional(),
    to: ReminderLocalDateSchema.optional(),
    q: z.string().min(1).max(RL.searchMax).optional(),
    limit: z.coerce.number().int().min(1).max(RL.timelinePageMax).default(RL.timelinePageDefault),
    cursor: z.string().min(1).max(RL.cursorMax).optional(),
  })
  .superRefine((v, ctx) => {
    if (okDate(v.from) && okDate(v.to) && v.to < v.from) addIssue(ctx, 'range_inverted', ['to']);
  });
export type TimelineQuery = z.infer<typeof TimelineQuerySchema>;

export const DosesQuerySchema = z
  .strictObject({ from: ReminderLocalDateSchema, to: ReminderLocalDateSchema })
  .superRefine((v, ctx) => {
    if (!isValidLocalDate(v.from) || !isValidLocalDate(v.to)) return;
    const days = localDaysBetween(v.from, v.to);
    if (days < 0) addIssue(ctx, 'range_inverted', ['to']);
    else if (days > RL.dosesRangeMaxDays) addIssue(ctx, 'range_too_large', ['to']);
  });
export type DosesQuery = z.infer<typeof DosesQuerySchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const OriginSchema = z.strictObject({
  type: z.enum(['manual', 'ai-import']),
  importId: Id26Schema.optional(),
  confirmedAt: InstantSchema.optional(),
  sourceDocumentId: Id26Schema.optional(),
  /** 007 (CL-23), optional: the confirming user (owner's sub), the fields the user edited, the source page. */
  confirmedBy: z.string().min(1).max(128).optional(),
  editedFields: z.array(z.string().max(40)).max(30).optional(),
  sourcePage: z.number().int().min(1).max(20).optional(),
});
export type RecordOrigin = z.infer<typeof OriginSchema>;

export const RabiesClassificationViewSchema = z.strictObject({
  value: z.enum([...RABIES_CLASSIFICATION_VALUES, 'primary', 'unknown']),
  source: z.enum(['user', 'computed']),
  provisional: z.boolean(),
});

export const LinkedReminderSchema = z.strictObject({
  seriesId: Id26Schema,
  kind: z.enum(['reminder', 'dose', 'appointment']),
  state: z.enum(['active', 'ended', 'cancelled']),
  managed: z.boolean(),
  nextDueDate: ReminderLocalDateSchema.optional(),
});

/** 005 `DocumentLink`, replaced in 006 by `RecordDocumentSummary` (only `docId` required). */
export { RecordDocumentSummarySchema };
export const DocumentLinkSchema = RecordDocumentSummarySchema;

export const CourseStatusSchema = z.strictObject({
  state: z.enum(['active', 'ended', 'stopped']),
  stoppedOn: ReminderLocalDateSchema.optional(),
  stopReason: z.string().optional(),
  lastDay: ReminderLocalDateSchema.optional(),
  nextDose: z
    .strictObject({
      occurrenceId: OccurrenceIdSchema,
      dueDate: ReminderLocalDateSchema,
      dueTime: ReminderLocalTimeSchema,
    })
    .optional(),
  hasRecordedDoses: z.boolean().optional(),
  doseSeriesId: Id26Schema.optional(),
});
export type CourseStatus = z.infer<typeof CourseStatusSchema>;

export const RECORD_WARNINGS = ['echinococcus_owner_not_counted'] as const;

/** Stored fields of the category plus the common and computed fields (unknown keys pass through). */
export const RecordViewSchema = z.looseObject({
  recordId: Id26Schema,
  petId: Id26Schema,
  category: RecordCategorySchema,
  date: ReminderLocalDateSchema,
  origin: OriginSchema,
  documents: z.array(RecordDocumentSummarySchema),
  vetContact: RecordVetContactSchema.optional(),
  vetContactId: Id26Schema.optional(),
  linkedReminders: z.array(LinkedReminderSchema).max(3),
  warnings: z.array(z.enum(RECORD_WARNINGS)),
  rabiesClassification: RabiesClassificationViewSchema.optional(),
  countsForTravel: z.boolean().optional(),
  course: CourseStatusSchema.optional(),
  status: z.string().optional(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
  version: z.number().int().min(1),
});
export type RecordView = z.infer<typeof RecordViewSchema>;

export const TimelineItemSchema = z.strictObject({
  recordId: Id26Schema,
  category: RecordCategorySchema,
  date: ReminderLocalDateSchema,
  time: ReminderLocalTimeSchema.optional(),
  title: z.string(),
  subtitle: z.string().optional(),
  status: z.string().optional(),
  origin: z.enum(['manual', 'ai-import']),
  hasReminder: z.boolean(),
  updatedAt: InstantSchema,
  version: z.number().int().min(1),
});
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const TimelinePageSchema = z.strictObject({
  items: z.array(TimelineItemSchema).max(RL.timelinePageMax),
  nextCursor: z.string().optional(),
});
export type TimelinePage = z.infer<typeof TimelinePageSchema>;

export const DOSE_STATES = [
  'given',
  'skipped',
  'due',
  'upcoming',
  'not_recorded',
  'cancelled',
] as const;
export const DoseSchema = z.strictObject({
  occurrenceId: OccurrenceIdSchema,
  seq: z.number().int().min(1),
  dueDate: ReminderLocalDateSchema,
  dueTime: ReminderLocalTimeSchema,
  state: z.enum(DOSE_STATES),
  completedAt: InstantSchema.optional(),
  skipReason: z.string().optional(),
  current: z.boolean().optional(),
  projected: z.boolean(),
  version: z.number().int().min(0).optional(),
});
export type Dose = z.infer<typeof DoseSchema>;

export const DoseListSchema = z.strictObject({
  recordId: Id26Schema,
  medication: z.string(),
  dosageText: z.string(),
  today: ReminderLocalDateSchema,
  items: z.array(DoseSchema).max(RL.dosesMaxItems),
});
export type DoseList = z.infer<typeof DoseListSchema>;

export const VALENCE_STATUSES = ['up_to_date', 'expiring', 'expired', 'no_end_date'] as const;
export const ValenceStatusSchema = z.strictObject({
  valence: ValenceSchema,
  otherLabel: z.string().optional(),
  status: z.enum(VALENCE_STATUSES),
  validUntil: ReminderLocalDateSchema.optional(),
  daysLeft: z.number().int().optional(),
  recordId: Id26Schema,
});

export const ActiveConditionSchema = z.strictObject({
  recordId: Id26Schema,
  name: z.string(),
  conditionType: z.enum(CONDITION_TYPES),
  since: PartialDateSchema.optional(),
});

export const ActiveCourseSchema = z.strictObject({
  recordId: Id26Schema,
  medication: z.string(),
  dosageText: z.string(),
  course: CourseStatusSchema,
});

/**
 * Status slot of FR-042 / FR-154. 005 sent `{ status: 'unknown' }`; 009 (CL-11) widens `status` to the 5 values and adds
 * optional fields (additive: the 005 payload still parses, unknown keys are kept).
 */
export const RabiesSlotSchema = z.looseObject({
  status: RabiesStatusValueSchema,
  validFrom: LocalDateSchema.optional(),
  validUntil: LocalDateSchema.optional(),
  daysLeft: z.number().int().min(0).optional(),
  endedOn: LocalDateSchema.optional(),
  failedRule: RuleCodeSchema.optional(),
  missing: z.array(RabiesMissingSchema).optional(),
  rulesVersion: RulesVersionIdSchema.optional(),
  stale: z.boolean().optional(),
});
export type RabiesSlot = z.infer<typeof RabiesSlotSchema>;

export const HealthStatusSchema = z.strictObject({
  today: ReminderLocalDateSchema,
  vaccinations: z.array(ValenceStatusSchema),
  conditions: z.array(ActiveConditionSchema),
  courses: z.array(ActiveCourseSchema),
  rabies: RabiesSlotSchema,
});
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const RecordDeletingSchema = z.strictObject({ status: z.literal('deleting') });
