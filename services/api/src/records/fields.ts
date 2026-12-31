// Stored fields and service-side rules per category (CL-02, CL-03, CL-07, CL-10; data-model 2.1) [FR-062] [FR-064]
// [FR-067] [FR-075]. The Zod schemas of packages/shared check what needs no context; the checks that need "today", the
// pet species or the stored record are made here, on the MERGED record (stored + changes), for create and patch alike.
import { addLocalYears } from '@truffe-pet-health/shared/reminders/limits';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import { isValenceAllowed } from '@truffe-pet-health/shared/records/valences';
import { SPECIES_CAPABILITIES, type Species } from '@truffe-pet-health/shared/pets/species';
import type { HealthRecordCategory } from '@truffe-pet-health/shared/model/keys';
import type { PlainItem } from '../platform/ddb-errors.ts';
import type { ValidationIssue } from '../platform/middleware/validate.ts';
import { searchTextOf } from './repository.ts';

export interface FieldContext {
  species: Species;
  /** The owner's local date. */
  today: string;
  /** The owner's zone, stored as `zone` next to a `time`. */
  timeZone: string;
}

/** Attributes copied as they are from a create or patch body (derived ones are added by the functions below). */
export const STORED_FIELDS = {
  vaccination: [
    'valences',
    'otherLabel',
    'product',
    'manufacturer',
    'batch',
    'vetName',
    'clinic',
    'vetContactId',
    'validFrom',
    'validUntil',
    'rabiesClassification',
    'notes',
  ],
  antiparasitic: [
    'type',
    'product',
    'time',
    'administeredBy',
    'vetName',
    'clinic',
    'vetContactId',
    'notes',
  ],
  visit: ['visitType', 'time', 'reason', 'vetName', 'clinic', 'vetContactId', 'notes'],
} as const satisfies Partial<Record<HealthRecordCategory, readonly string[]>>;

type FieldCategory = keyof typeof STORED_FIELDS;
export const isFieldCategory = (c: string): c is FieldCategory => c in STORED_FIELDS;

export interface Changes {
  set: Record<string, unknown>;
  remove: string[];
}

const isEmpty = (v: unknown): boolean => v === undefined || v === null || v === '';

/** Create: the attributes to store (empty texts and nulls are not stored) plus `isRabies`, `zone`, `status`. */
export function createAttributes(
  category: FieldCategory,
  body: Record<string, unknown>,
  ctx: FieldContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of STORED_FIELDS[category]) {
    if (!isEmpty(body[field])) out[field] = body[field];
  }
  return withDerived(category, out, ctx, { timeChanged: true, zone: zoneChoice(category, body) });
}

/**
 * 010 (CL-07, OQ-2, F-18): the API `timeZone` of an antiparasitic record is stored as the existing `zone` (no second
 * attribute). A string overrides the profile zone; `null` or `''` (patch) reverts to the profile zone; absent: no choice.
 */
function zoneChoice(category: FieldCategory, body: Record<string, unknown>): string | undefined {
  if (category !== 'antiparasitic' || body.timeZone === undefined) return undefined;
  if (isEmpty(body.timeZone)) return 'profile';
  return typeof body.timeZone === 'string' ? body.timeZone : undefined;
}

/** Patch: a field set to `null` or `''` is removed, any other defined value is set; derived fields follow. */
export function patchChanges(
  category: FieldCategory,
  stored: PlainItem,
  body: Record<string, unknown>,
  ctx: FieldContext,
): Changes {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const field of STORED_FIELDS[category]) {
    const value = body[field];
    if (value === undefined) continue;
    if (isEmpty(value)) remove.push(field);
    else set[field] = value;
  }
  const merged = mergeChanges(stored, { set, remove });
  const derived = withDerived(category, merged, ctx, {
    timeChanged: set.time !== undefined,
    zone: zoneChoice(category, body),
  });
  for (const key of ['isRabies', 'zone', 'otherLabel'] as const) {
    if (derived[key] === undefined) {
      if (stored[key] !== undefined && !remove.includes(key)) remove.push(key);
      delete set[key];
    } else if (derived[key] !== stored[key]) set[key] = derived[key];
  }
  return { set, remove };
}

/** Derived attributes: `isRabies` (valences), `otherLabel` only with `other`, `zone` with a `time`, visit `status`. */
function withDerived(
  category: FieldCategory,
  attrs: Record<string, unknown>,
  ctx: FieldContext,
  options: { timeChanged: boolean; zone?: string | undefined },
): Record<string, unknown> {
  const out = { ...attrs };
  if (category === 'vaccination') {
    const valences = Array.isArray(out.valences) ? (out.valences as string[]) : [];
    out.isRabies = valences.includes('rabies');
    if (!valences.includes('other')) delete out.otherLabel;
  }
  if (category === 'visit') out.status ??= 'completed';
  if (typeof out.time === 'string') {
    if (options.zone !== undefined)
      out.zone = options.zone === 'profile' ? ctx.timeZone : options.zone;
    else if (options.timeChanged || out.zone === undefined) out.zone = ctx.timeZone;
  } else delete out.zone;
  return out;
}

/** Stored item with the changes applied (`set` then `remove`). */
export function mergeChanges(stored: PlainItem, changes: Changes): PlainItem {
  const merged: PlainItem = { ...stored, ...changes.set };
  for (const field of changes.remove) delete merged[field];
  return merged;
}

/** Search text rewrite: `set` or `remove` when the merged record's text differs from the stored one. */
export function searchTextChange(
  stored: PlainItem,
  merged: PlainItem,
): { set?: string; remove?: true } {
  const next = searchTextOf(merged);
  if (next === stored.searchText) return {};
  return next === undefined ? { remove: true } : { set: next };
}

const issue = (field: string, code: string): ValidationIssue => ({ path: ['body', field], code });

/**
 * Checks of the merged record that need context (CL-02, CL-03, CL-07, CL-10). Dates compare as `YYYY-MM-DD` strings.
 * A planned visit and a medication are checked by their own modules (T014).
 */
export function collectIssues(merged: PlainItem, ctx: FieldContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const date = String(merged.date);
  const max = addLocalYears(ctx.today, RECORD_LIMITS.maxYearsAhead);
  if (date < RECORD_LIMITS.minDate || date > max) issues.push(issue('date', 'out_of_range'));
  else if (merged.category === 'vaccination') vaccinationIssues(merged, date, ctx, issues);
  else if (merged.category === 'antiparasitic') antiparasiticIssues(merged, date, ctx, issues);
  else if (merged.category === 'visit' && merged.status === 'completed' && date > ctx.today) {
    issues.push(issue('date', 'date_in_future'));
  }
  return issues;
}

function vaccinationIssues(
  m: PlainItem,
  date: string,
  ctx: FieldContext,
  issues: ValidationIssue[],
): void {
  if (date > ctx.today) issues.push(issue('date', 'date_in_future'));
  const valences = Array.isArray(m.valences) ? (m.valences as string[]) : [];
  if (valences.some((v) => !isValenceAllowed(ctx.species, v))) {
    issues.push(issue('valences', 'valence_not_for_species'));
  }
  const validFrom = typeof m.validFrom === 'string' ? m.validFrom : undefined;
  const validUntil = typeof m.validUntil === 'string' ? m.validUntil : undefined;
  if (validFrom !== undefined && validFrom < date) {
    issues.push(issue('validFrom', 'valid_from_before_date'));
  }
  if (validUntil !== undefined) {
    if (validUntil <= date) issues.push(issue('validUntil', 'valid_until_not_after_date'));
    else if (validFrom !== undefined && validUntil <= validFrom) {
      issues.push(issue('validUntil', 'valid_until_not_after_valid_from'));
    }
  }
  if (m.rabiesClassification !== undefined && !valences.includes('rabies')) {
    issues.push(issue('rabiesClassification', 'classification_not_rabies'));
  }
}

function antiparasiticIssues(
  m: PlainItem,
  date: string,
  ctx: FieldContext,
  issues: ValidationIssue[],
): void {
  if (date > ctx.today) issues.push(issue('date', 'date_in_future'));
  const type = String(m.type);
  if (!(SPECIES_CAPABILITIES[ctx.species].antiparasiticTypes as readonly string[]).includes(type)) {
    issues.push(issue('type', 'type_not_for_species'));
  }
  if (type === 'echinococcus') {
    for (const field of ['time', 'vetName', 'clinic'] as const) {
      if (isEmpty(m[field])) issues.push(issue(field, 'required'));
    }
  }
}
