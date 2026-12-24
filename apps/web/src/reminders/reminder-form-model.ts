// Model of the reminder forms [US-032] [US-033] [FR-087] [FR-090] [FR-091]: field values, building the request from
// them, validation with the shared schemas (same rules as the server) and the mapping of an issue path (client or
// server wire code) to the field it belongs to.
import {
  OccurrenceEditSchema,
  ReminderCreateSchema,
  REMINDER_ISSUE_CODES,
  type OccurrenceEdit,
  type ReminderCategoryValue,
  type ReminderCreateInput,
  type ReminderRecurrence,
  type ReminderSeriesView,
  type OccurrenceView,
} from '@truffe-pet-health/shared/api/reminders';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';

export const LEAD_OPTIONS = REMINDER_FIELD_LIMITS.leadDays;
export type RecurrenceUnitValue = 'day' | 'week' | 'month' | 'year';

export interface ReminderFormValues {
  petId: string;
  title: string;
  category: ReminderCategoryValue;
  dueDate: string;
  dueTime: string;
  repeats: 'none' | 'every';
  every: string;
  unit: RecurrenceUnitValue;
  endType: 'never' | 'after' | 'on';
  endCount: string;
  endDate: string;
  repeatFrom: 'completion' | 'due';
  leadDays: number[];
  email: boolean;
  notes: string;
}

export const EMPTY_REMINDER_VALUES: ReminderFormValues = {
  petId: '',
  title: '',
  category: 'other',
  dueDate: '',
  dueTime: '',
  repeats: 'none',
  every: '1',
  unit: 'month',
  endType: 'never',
  endCount: '',
  endDate: '',
  repeatFrom: 'completion',
  leadDays: [],
  email: true,
  notes: '',
};

export type FieldKey =
  | 'petId'
  | 'title'
  | 'category'
  | 'dueDate'
  | 'dueTime'
  | 'every'
  | 'endCount'
  | 'endDate'
  | 'leadDays'
  | 'channels'
  | 'notes'
  | 'form';

/** Ids of the controls, for the error summary links. */
export const FIELD_IDS: Record<Exclude<FieldKey, 'form'>, string> = {
  petId: 'reminder-pet',
  title: 'reminder-title',
  category: 'reminder-category',
  dueDate: 'reminder-due-date',
  dueTime: 'reminder-due-time',
  every: 'reminder-every',
  endCount: 'reminder-end-count',
  endDate: 'reminder-end-date',
  leadDays: 'reminder-lead-0',
  channels: 'reminder-channel-email',
  notes: 'reminder-notes',
};

export interface FieldIssue {
  field: FieldKey;
  code: string;
}

/** Maps an issue path (`recurrence.ends.date`, `changes.leadDays.2`, array form) to a field of the form. */
export function fieldOfPath(path: readonly (string | number)[] | string): FieldKey {
  const parts = (typeof path === 'string' ? path.split('.') : path.map(String)).filter(
    (p) => p !== '' && !/^[0-9]+$/.test(p),
  );
  if (parts[0] === 'changes') parts.shift();
  const [head, second, third] = parts;
  switch (head) {
    case 'petId':
    case 'title':
    case 'category':
    case 'dueDate':
    case 'dueTime':
    case 'notes':
    case 'leadDays':
    case 'channels':
      return head;
    case 'recurrence':
      if (second === 'ends') return third === 'date' ? 'endDate' : 'endCount';
      return 'every';
    default:
      return 'form';
  }
}

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const KNOWN = new Set<string>(REMINDER_ISSUE_CODES);

function fallbackCode(field: FieldKey, empty: boolean): string {
  if (empty) return 'required';
  if (field === 'every' || field === 'endCount') return 'out_of_range';
  if (field === 'dueTime') return 'invalid_time';
  if (field === 'dueDate' || field === 'endDate') return 'invalid_date';
  return 'required';
}

function valueOf(values: ReminderFormValues, field: FieldKey): string {
  switch (field) {
    case 'petId':
    case 'title':
    case 'dueDate':
    case 'dueTime':
    case 'notes':
    case 'every':
    case 'endCount':
    case 'endDate':
      return values[field].trim();
    default:
      return 'x';
  }
}

export function recurrenceOf(values: ReminderFormValues): ReminderRecurrence {
  if (values.repeats === 'none') return { type: 'none' };
  const ends =
    values.endType === 'after'
      ? ({ type: 'after', count: Number(values.endCount) } as const)
      : values.endType === 'on'
        ? ({ type: 'on', date: values.endDate } as const)
        : ({ type: 'never' } as const);
  return { type: 'every', every: Number(values.every), unit: values.unit, ends };
}

export function channelsOf(values: ReminderFormValues): ('inapp' | 'email')[] {
  return values.email ? ['inapp', 'email'] : ['inapp'];
}

export function buildCreateInput(values: ReminderFormValues): ReminderCreateInput {
  const time = values.dueTime.trim();
  return {
    petId: values.petId,
    title: values.title,
    category: values.category,
    dueDate: values.dueDate,
    ...(time === '' ? {} : { dueTime: time }),
    recurrence: recurrenceOf(values),
    repeatFrom: values.repeatFrom,
    leadDays: values.leadDays as ReminderCreateInput['leadDays'],
    channels: channelsOf(values),
    ...(values.notes === '' ? {} : { notes: values.notes }),
  };
}

function toIssues(
  values: ReminderFormValues,
  raw: readonly { path: readonly PropertyKey[]; message: string }[],
): FieldIssue[] {
  const seen = new Set<FieldKey>();
  const out: FieldIssue[] = [];
  for (const issue of raw) {
    const field = fieldOfPath(
      issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
    );
    if (seen.has(field)) continue;
    seen.add(field);
    out.push({
      field,
      code: KNOWN.has(issue.message)
        ? issue.message
        : fallbackCode(field, valueOf(values, field) === ''),
    });
  }
  return out;
}

export type CreateValidation =
  { ok: true; input: ReminderCreateInput } | { ok: false; issues: FieldIssue[] };

/** Validates with the shared `ReminderCreateSchema`: the same refines (and codes) as the server. */
export function validateCreate(values: ReminderFormValues): CreateValidation {
  const input = buildCreateInput(values);
  const result = ReminderCreateSchema.safeParse(input);
  const issues = result.success ? [] : toIssues(values, result.error.issues);
  if (values.dueTime.trim() !== '' && !TIME.test(values.dueTime.trim())) {
    if (!issues.some((i) => i.field === 'dueTime')) {
      issues.push({ field: 'dueTime', code: 'invalid_time' });
    }
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, input };
}

/** Values of an existing series, taking the due date, time, title and notes of its current occurrence. */
export function valuesFromSeries(
  series: ReminderSeriesView,
  current: OccurrenceView | null,
): ReminderFormValues {
  const rec = series.recurrence;
  const base: ReminderFormValues = {
    ...EMPTY_REMINDER_VALUES,
    petId: series.petId,
    title: current?.title ?? series.title,
    category: series.category,
    dueDate: current?.dueDate ?? series.anchorDate,
    dueTime: (current ? current.dueTime : series.dueTime) ?? '',
    repeatFrom: series.repeatFrom,
    leadDays: [...series.leadDays],
    email: series.channels.includes('email'),
    notes: (current ? current.notes : series.notes) ?? '',
  };
  if (rec.type === 'none') return base;
  return {
    ...base,
    repeats: 'every',
    every: String(rec.every),
    unit: rec.unit,
    endType: rec.ends.type,
    endCount: rec.ends.type === 'after' ? String(rec.ends.count) : '',
    endDate: rec.ends.type === 'on' ? rec.ends.date : '',
  };
}

export type EditScope = 'this' | 'following';

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export type EditBuild = { ok: true; edit: OccurrenceEdit } | { ok: false; issues: FieldIssue[] };

/**
 * Builds the PATCH body from the fields that changed. `scope: 'this'` only carries the four fields it accepts
 * (CL-09). The whole form is validated first with the create schema so every field error shows at once.
 */
export function buildEdit(
  values: ReminderFormValues,
  initial: ReminderFormValues,
  scope: EditScope,
): EditBuild {
  const full = validateCreate(values);
  if (!full.ok) return full;
  const changes: Record<string, unknown> = {};
  const title = values.title.trim();
  if (title !== initial.title.trim()) changes.title = title;
  if (values.dueDate !== initial.dueDate) changes.dueDate = values.dueDate;
  const time = values.dueTime.trim();
  if (time !== initial.dueTime.trim()) changes.dueTime = time === '' ? null : time;
  if (values.notes !== initial.notes) changes.notes = values.notes === '' ? null : values.notes;
  if (scope === 'following') {
    if (values.category !== initial.category) changes.category = values.category;
    const recurrence = recurrenceOf(values);
    if (!sameJson(recurrence, recurrenceOf(initial))) changes.recurrence = recurrence;
    if (values.repeatFrom !== initial.repeatFrom) changes.repeatFrom = values.repeatFrom;
    if (!sameJson([...values.leadDays].sort(), [...initial.leadDays].sort())) {
      changes.leadDays = values.leadDays;
    }
    if (values.email !== initial.email) changes.channels = channelsOf(values);
  }
  const parsed = OccurrenceEditSchema.safeParse({ scope, changes });
  if (!parsed.success) return { ok: false, issues: toIssues(values, parsed.error.issues) };
  return { ok: true, edit: parsed.data };
}
