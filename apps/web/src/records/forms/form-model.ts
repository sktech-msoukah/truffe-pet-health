// Model of the record forms [US-024..US-029] [FR-062..FR-078]: field values, the request built from them, validation
// with the shared Zod schemas (same refines and wire codes as the server) and the mapping of an issue path to a field.
// FR-079: condition fields are only captured, never interpreted. `dosageText` is never trimmed or changed (FR-073).
import {
  CourseEndSchema,
  RECORD_ISSUE_CODES,
  RecordCreateSchema,
  RecordPatchSchema,
  type RecordCategoryValue,
  type RecordView,
} from '@truffe-pet-health/shared/api/records';
import { DoseScheduleSchema } from '@truffe-pet-health/shared/api/reminders';
import { defaultBoosterLeadDays } from '@truffe-pet-health/shared/records/valences';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';

export const LEAD_OPTIONS: readonly number[] = REMINDER_FIELD_LIMITS.leadDays;
export const RECURRENCE_UNIT_DAYS = { days: 1, weeks: 7, months: 31 } as const;
export type RecurrenceUnit = keyof typeof RECURRENCE_UNIT_DAYS;
export type ScheduleKind = 'times' | 'every_hours' | 'weekdays';
export type EndKind = 'until' | 'days' | 'ongoing';

export interface FormValues {
  category: RecordCategoryValue;
  date: string;
  time: string;
  notes: string;
  // Vaccination
  valences: string[];
  otherLabel: string;
  product: string;
  manufacturer: string;
  batch: string;
  vetName: string;
  clinic: string;
  /** Id of the saved vet contact ('' = none; 006 FR-176). Sent with the text copies `vetName`/`clinic`/`prescriber`. */
  vetContactId: string;
  validFrom: string;
  validUntil: string;
  /** '' lets the server compute it (CL-04). */
  rabiesClassification: string;
  /** `null` = the user has not touched it: the proposal follows the defaults of CL-05. */
  boosterEnabled: boolean | null;
  boosterTitle: string | null;
  boosterDueDate: string | null;
  boosterLeadDays: number[] | null;
  // Antiparasitic
  type: string;
  /** IANA zone of the echinococcus time; '' = the profile zone. */
  timeZone: string;
  administeredBy: string;
  repeats: boolean;
  every: string;
  unit: RecurrenceUnit;
  reminderTitle: string | null;
  reminderLeadDays: number[] | null;
  // Medication
  medication: string;
  dosageText: string;
  route: string;
  prescriber: string;
  doseEmails: boolean;
  scheduleKind: ScheduleKind;
  times: string[];
  everyHours: string;
  firstTime: string;
  weekdays: number[];
  start: string;
  endKind: EndKind;
  endDate: string;
  endCount: string;
  // Visit
  visitStatus: 'completed' | 'planned';
  visitType: string;
  reason: string;
  appointmentLeadDays: number[];
  // Condition
  name: string;
  conditionType: string;
  conditionStatus: 'active' | 'resolved';
  since: string;
  resolvedOn: string;
}

export const EMPTY_VALUES: FormValues = {
  category: 'vaccination',
  date: '',
  time: '',
  notes: '',
  valences: [],
  otherLabel: '',
  product: '',
  manufacturer: '',
  batch: '',
  vetName: '',
  clinic: '',
  vetContactId: '',
  validFrom: '',
  validUntil: '',
  rabiesClassification: '',
  boosterEnabled: null,
  boosterTitle: null,
  boosterDueDate: null,
  boosterLeadDays: null,
  type: '',
  timeZone: '',
  administeredBy: '',
  repeats: false,
  every: '',
  unit: 'months',
  reminderTitle: null,
  reminderLeadDays: null,
  medication: '',
  dosageText: '',
  route: '',
  prescriber: '',
  doseEmails: false,
  scheduleKind: 'times',
  times: ['08:00'],
  everyHours: '8',
  firstTime: '08:00',
  weekdays: [],
  start: '',
  endKind: 'days',
  endDate: '',
  endCount: '',
  visitStatus: 'completed',
  visitType: '',
  reason: '',
  appointmentLeadDays: [1],
  name: '',
  conditionType: '',
  conditionStatus: 'active',
  since: '',
  resolvedOn: '',
};

/** Everything the derived defaults need besides the values. */
export interface FormContext {
  today: string;
  /** Time zone of the profile (default of the antiparasitic time zone). */
  profileTimeZone?: string;
  defaultLeadDays: readonly number[];
  /** Default title of the booster reminder (catalogue, "<valences> booster"). */
  boosterTitle: (values: FormValues) => string;
  /** Default title of the recurrence reminder. */
  reminderTitle: (values: FormValues) => string;
}

export const FIELDS = [
  'category',
  'date',
  'valences',
  'otherLabel',
  'product',
  'manufacturer',
  'batch',
  'vetName',
  'clinic',
  'validFrom',
  'validUntil',
  'rabiesClassification',
  'boosterEnabled',
  'boosterTitle',
  'boosterDueDate',
  'boosterLeadDays',
  'type',
  'administeredBy',
  'time',
  'timeZone',
  'every',
  'reminderTitle',
  'reminderLeadDays',
  'medication',
  'dosageText',
  'route',
  'prescriber',
  'scheduleKind',
  'times',
  'everyHours',
  'firstTime',
  'weekdays',
  'start',
  'endKind',
  'endDate',
  'endCount',
  'visitStatus',
  'visitType',
  'reason',
  'appointmentLeadDays',
  'name',
  'conditionType',
  'conditionStatus',
  'since',
  'resolvedOn',
  'notes',
] as const;
export type FieldKey = (typeof FIELDS)[number] | 'form';
export type Errors = Partial<Record<FieldKey, string>>;
export const fieldId = (field: string): string => `record-${field}`;
export const isoDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

// ---------------------------------------------------------------------------
// Derived values (booster proposal, recurrence leads)
// ---------------------------------------------------------------------------

export interface BoosterState {
  available: boolean;
  enabled: boolean;
  passed: boolean;
  title: string;
  dueDate: string;
  leadDays: number[];
}

export function boosterOf(values: FormValues, ctx: FormContext): BoosterState {
  const available =
    values.category === 'vaccination' &&
    isoDate.test(values.validUntil) &&
    values.valences.length > 0;
  const passed = available && values.validUntil < ctx.today;
  return {
    available,
    passed,
    enabled: available && (values.boosterEnabled ?? !passed),
    title: values.boosterTitle ?? ctx.boosterTitle(values),
    dueDate: values.boosterDueDate ?? values.validUntil,
    leadDays: values.boosterLeadDays ?? defaultBoosterLeadDays(values.valences),
  };
}

export function recurrenceIntervalDays(values: FormValues): number {
  const every = Number(values.every);
  return Number.isInteger(every) && every > 0 ? every * RECURRENCE_UNIT_DAYS[values.unit] : 0;
}

/** Lead times that fit the interval (004 `lead_exceeds_interval`). */
export function recurrenceLeadOptions(values: FormValues): number[] {
  const interval = recurrenceIntervalDays(values);
  return LEAD_OPTIONS.filter((d) => interval === 0 || d < interval);
}

export function recurrenceLeads(values: FormValues, ctx: FormContext): number[] {
  const options = recurrenceLeadOptions(values);
  return (values.reminderLeadDays ?? [...ctx.defaultLeadDays]).filter((d) => options.includes(d));
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;

/** Trimmed text, `undefined` when empty. Never used for `dosageText`. */
const text = (v: string): string | undefined => {
  const t = v.trim();
  return t === '' ? undefined : t;
};
const when = (v: string): string | undefined => (v.trim() === '' ? undefined : v.trim());
const assign = (body: Body, entries: Record<string, unknown>): void => {
  for (const [key, value] of Object.entries(entries)) if (value !== undefined) body[key] = value;
};

export function scheduleOf(values: FormValues): unknown {
  const times = [...values.times.map((x) => x.trim()).filter((x) => x !== '')].sort();
  if (values.scheduleKind === 'every_hours') {
    return {
      kind: 'every_hours',
      every: Number(values.everyHours),
      firstTime: values.firstTime.trim(),
    };
  }
  if (values.scheduleKind === 'weekdays') {
    return { kind: 'weekdays', days: [...values.weekdays].sort((a, b) => a - b), times };
  }
  return { kind: 'times', times };
}

export function courseEndOf(values: FormValues): unknown {
  if (values.endKind === 'until') return { type: 'until', date: values.endDate };
  if (values.endKind === 'days') return { type: 'days', count: Number(values.endCount) };
  return { type: 'ongoing' };
}

export interface BuildOptions {
  /** The prefill names an active recurring series: no recurrence and no booster (CL-18). */
  hideSeries: boolean;
}

/** Zone only for echinococcus with a time; on an edit, `null` reverts a custom zone to the profile zone. */
function antiparasiticZone(
  values: FormValues,
  editing: boolean,
  initial: FormValues | null,
): string | null | undefined {
  if (values.type !== 'echinococcus' || values.time.trim() === '') return undefined;
  if (values.timeZone !== '') return values.timeZone;
  return editing && initial && initial.timeZone !== '' ? null : undefined;
}

/** The editable fields of a category (the create body without the create-only parts). */
function categoryFields(values: FormValues, editing: boolean, initial: FormValues | null): Body {
  const body: Body = {};
  // R-16: on an edit an optional field the user emptied (and that had a value) is sent as `null` so it is cleared;
  // an untouched empty field is left out. On a create an empty field is left out.
  const opt = (key: keyof FormValues): string | null | undefined => {
    const value = text(String(values[key]));
    if (value !== undefined) return value;
    return editing && initial && text(String(initial[key])) !== undefined ? null : undefined;
  };
  switch (values.category) {
    case 'vaccination':
      assign(body, {
        date: values.date,
        valences: values.valences,
        otherLabel: values.valences.includes('other') ? opt('otherLabel') : undefined,
        product: opt('product'),
        manufacturer: opt('manufacturer'),
        batch: opt('batch'),
        vetName: opt('vetName'),
        clinic: opt('clinic'),
        vetContactId: opt('vetContactId'),
        validFrom: opt('validFrom'),
        validUntil: opt('validUntil'),
        rabiesClassification:
          values.valences.includes('rabies') && values.rabiesClassification !== ''
            ? values.rabiesClassification
            : editing && initial && initial.rabiesClassification !== ''
              ? null
              : undefined,
        notes: opt('notes'),
      });
      break;
    case 'antiparasitic':
      assign(body, {
        date: values.date,
        type: values.type === '' ? undefined : values.type,
        administeredBy: values.administeredBy === '' ? undefined : values.administeredBy,
        product: opt('product'),
        time: opt('time'),
        timeZone: antiparasiticZone(values, editing, initial),
        vetName: opt('vetName'),
        clinic: opt('clinic'),
        vetContactId: opt('vetContactId'),
        notes: opt('notes'),
      });
      break;
    case 'medication':
      assign(body, {
        medication: values.medication,
        // Verbatim: never trimmed, normalised or parsed (FR-073).
        dosageText: values.dosageText,
        route: opt('route'),
        prescriber: opt('prescriber'),
        vetContactId: opt('vetContactId'),
        doseEmails: values.doseEmails,
        schedule: scheduleOf(values),
        start: when(values.start),
        end: courseEndOf(values),
        notes: opt('notes'),
      });
      break;
    case 'visit':
      assign(body, {
        date: values.date,
        visitType: values.visitType === '' ? undefined : values.visitType,
        time: opt('time'),
        reason: opt('reason'),
        vetName: opt('vetName'),
        clinic: opt('clinic'),
        vetContactId: opt('vetContactId'),
        notes: opt('notes'),
      });
      break;
    case 'condition':
      assign(body, {
        name: values.name,
        conditionType: values.conditionType === '' ? undefined : values.conditionType,
        since: opt('since'),
        resolvedOn: values.conditionStatus === 'resolved' ? opt('resolvedOn') : undefined,
        notes: opt('notes'),
      });
      break;
  }
  return body;
}

export function buildCreateBody(values: FormValues, ctx: FormContext, options: BuildOptions): Body {
  const body: Body = { category: values.category, ...categoryFields(values, false, null) };
  if (values.category === 'vaccination') {
    const booster = boosterOf(values, ctx);
    if (!options.hideSeries && booster.enabled) {
      body.booster = {
        title: booster.title,
        dueDate: booster.dueDate,
        leadDays: booster.leadDays,
      };
    }
  }
  if (values.category === 'antiparasitic' && values.repeats && !options.hideSeries) {
    body.recurrence = { every: Number(values.every), unit: values.unit };
    body.reminder = {
      title: values.reminderTitle ?? ctx.reminderTitle(values),
      leadDays: recurrenceLeads(values, ctx),
    };
  }
  if (values.category === 'visit') {
    body.status = values.visitStatus;
    if (values.visitStatus === 'planned' && values.appointmentLeadDays.length > 0) {
      body.reminder = { leadDays: values.appointmentLeadDays };
    }
  }
  if (values.category === 'condition') body.status = values.conditionStatus;
  return body;
}

/** Changed editable fields only, compared with the values the form was opened with (PATCH, FR-213). */
export function buildPatchBody(values: FormValues, initial: FormValues): Body {
  const now = categoryFields(values, true, initial);
  const before = categoryFields(initial, true, initial);
  const patch: Body = { category: values.category };
  for (const key of Object.keys(now)) {
    if (JSON.stringify(now[key]) !== JSON.stringify(before[key])) patch[key] = now[key];
  }
  if (values.category === 'condition' && values.conditionStatus !== initial.conditionStatus) {
    patch.status = values.conditionStatus;
  }
  return patch;
}

// ---------------------------------------------------------------------------
// Issue mapping and validation
// ---------------------------------------------------------------------------

export interface FieldIssue {
  field: FieldKey;
  code: string;
}

const SIMPLE = new Set<string>(FIELDS);
const KNOWN = new Set<string>([...RECORD_ISSUE_CODES, 'unrecognized_keys']);

/** Maps an issue path (client or server, dotted or array) to the field of the form it belongs to. */
export function fieldOfPath(
  path: readonly (string | number)[] | string,
  category: RecordCategoryValue,
): FieldKey {
  const parts = (typeof path === 'string' ? path.split('.') : path.map(String)).filter(
    (p) => p !== '' && !/^[0-9]+$/.test(p),
  );
  const [head, second] = parts;
  switch (head) {
    case 'end':
      return second === 'date' ? 'endDate' : second === 'count' ? 'endCount' : 'endKind';
    case 'schedule':
      return second === 'every'
        ? 'everyHours'
        : second === 'firstTime'
          ? 'firstTime'
          : second === 'days'
            ? 'weekdays'
            : 'times';
    case 'booster':
      return second === 'title'
        ? 'boosterTitle'
        : second === 'dueDate'
          ? 'boosterDueDate'
          : second === 'leadDays'
            ? 'boosterLeadDays'
            : 'validUntil';
    case 'recurrence':
      return 'every';
    case 'reminder':
      if (category === 'visit') return 'appointmentLeadDays';
      return second === 'title' ? 'reminderTitle' : 'reminderLeadDays';
    case 'status':
      return category === 'condition' ? 'conditionStatus' : 'visitStatus';
    case undefined:
      return 'form';
    default:
      return SIMPLE.has(head) ? (head as FieldKey) : 'form';
  }
}

function fallbackCode(field: FieldKey, empty: boolean): string {
  if (empty) return 'required';
  if (field === 'time' || field === 'firstTime' || field === 'times') return 'invalid_time';
  if (
    [
      'date',
      'validFrom',
      'validUntil',
      'start',
      'endDate',
      'boosterDueDate',
      'resolvedOn',
      'since',
    ].includes(field)
  )
    return 'invalid_date';
  if (['every', 'endCount', 'everyHours'].includes(field)) return 'out_of_range';
  return 'required';
}

function isEmpty(values: FormValues, field: FieldKey): boolean {
  const v = (values as unknown as Record<string, unknown>)[field];
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export type Validation<T> = { ok: true; body: T } | { ok: false; issues: FieldIssue[] };

function toIssues(
  values: FormValues,
  raw: readonly { path: readonly PropertyKey[]; message: string }[],
): FieldIssue[] {
  const seen = new Set<FieldKey>();
  const out: FieldIssue[] = [];
  for (const issue of raw) {
    const field = fieldOfPath(
      issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
      values.category,
    );
    if (seen.has(field)) continue;
    seen.add(field);
    out.push({
      field,
      code: KNOWN.has(issue.message) ? issue.message : fallbackCode(field, isEmpty(values, field)),
    });
  }
  return out;
}

export function validateCreate(
  values: FormValues,
  ctx: FormContext,
  options: BuildOptions,
): Validation<Body> {
  const body = buildCreateBody(values, ctx, options);
  const result = RecordCreateSchema.safeParse(body);
  if (result.success) return { ok: true, body };
  return { ok: false, issues: toIssues(values, result.error.issues) };
}

export function validatePatch(values: FormValues, initial: FormValues): Validation<Body> {
  const body = buildPatchBody(values, initial);
  const result = RecordPatchSchema.safeParse(body);
  if (result.success) return { ok: true, body };
  return { ok: false, issues: toIssues(values, result.error.issues) };
}

// ---------------------------------------------------------------------------
// From a stored record
// ---------------------------------------------------------------------------

const str = (r: Record<string, unknown>, key: string): string =>
  typeof r[key] === 'string' ? r[key] : '';

/** Values of the edit form from a record view. Booster and recurrence are creation-only, hence left untouched. */
export function valuesFromRecord(record: RecordView): FormValues {
  const r = record as unknown as Record<string, unknown>;
  const values: FormValues = { ...EMPTY_VALUES, category: record.category, date: record.date };
  values.time = str(r, 'time');
  values.notes = str(r, 'notes');
  values.product = str(r, 'product');
  values.vetName = str(r, 'vetName');
  values.clinic = str(r, 'clinic');
  values.vetContactId = str(r, 'vetContactId');
  switch (record.category) {
    case 'vaccination': {
      values.valences = Array.isArray(r.valences) ? (r.valences as string[]) : [];
      values.otherLabel = str(r, 'otherLabel');
      values.manufacturer = str(r, 'manufacturer');
      values.batch = str(r, 'batch');
      values.validFrom = str(r, 'validFrom');
      values.validUntil = str(r, 'validUntil');
      const rabies = record.rabiesClassification;
      values.rabiesClassification = rabies?.source === 'user' ? rabies.value : '';
      break;
    }
    case 'antiparasitic':
      values.type = str(r, 'type');
      values.timeZone = str(r, 'timeZone');
      values.administeredBy = str(r, 'administeredBy');
      break;
    case 'medication': {
      values.medication = str(r, 'medication');
      values.dosageText = str(r, 'dosageText');
      values.route = str(r, 'route');
      values.prescriber = str(r, 'prescriber');
      values.doseEmails = r.doseEmails === true;
      values.start = str(r, 'start');
      const schedule = DoseScheduleSchema.safeParse(r.schedule);
      if (schedule.success) {
        const s = schedule.data;
        values.scheduleKind = s.kind;
        if (s.kind === 'every_hours') {
          values.everyHours = String(s.every);
          values.firstTime = s.firstTime;
        } else {
          values.times = [...s.times];
          if (s.kind === 'weekdays') values.weekdays = [...s.days];
        }
      }
      const end = CourseEndSchema.safeParse(r.end);
      if (end.success) {
        values.endKind = end.data.type;
        if (end.data.type === 'until') values.endDate = end.data.date;
        if (end.data.type === 'days') values.endCount = String(end.data.count);
      }
      break;
    }
    case 'visit':
      values.visitStatus = r.status === 'planned' ? 'planned' : 'completed';
      values.visitType = str(r, 'visitType');
      values.reason = str(r, 'reason');
      break;
    case 'condition':
      values.name = str(r, 'name');
      values.conditionType = str(r, 'conditionType');
      values.conditionStatus = r.status === 'resolved' ? 'resolved' : 'active';
      values.since = str(r, 'since');
      values.resolvedOn = str(r, 'resolvedOn');
      break;
  }
  return values;
}
