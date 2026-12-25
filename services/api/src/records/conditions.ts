// Condition records (CL-11) [FR-078] [FR-079]. The ONLY module of the record domain (with the view and the health
// status) that reads or writes the condition fields. FR-079: no code reads conditions together with medications or
// vaccinations, so this module imports nothing about them (`no-interpretation.test.ts` checks it).
import { isValidLocalDate } from '@truffe-pet-health/shared/pets/dates';
import type { PlainItem } from '../platform/ddb-errors.ts';

/** Attributes copied from a create or patch body. */
export const CONDITION_FIELDS = [
  'name',
  'conditionType',
  'since',
  'status',
  'resolvedOn',
  'notes',
] as const;

/** `since` expanded to its first day (`YYYY` -> `YYYY-01-01`, `YYYY-MM` -> `YYYY-MM-01`); undefined when not usable. */
export function sinceToDate(since: string | undefined): string | undefined {
  if (since === undefined) return undefined;
  const full = /^[0-9]{4}$/.test(since)
    ? `${since}-01-01`
    : /^[0-9]{4}-[0-9]{2}$/.test(since)
      ? `${since}-01`
      : since;
  return isValidLocalDate(full) ? full : undefined;
}

const isText = (v: unknown): v is string => typeof v === 'string';

/** Attributes and `date` of a new condition (`date` = `since` expanded, else the creation local date). */
export function conditionCreateAttributes(
  body: Record<string, unknown>,
  today: string,
): { date: string; attributes: Record<string, unknown> } {
  const attributes: Record<string, unknown> = {};
  for (const field of CONDITION_FIELDS) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    attributes[field] = value;
  }
  attributes.status ??= 'active';
  // "Set when resolved": a resolved condition without a date resolves today.
  if (attributes.status === 'resolved') attributes.resolvedOn ??= today;
  else delete attributes.resolvedOn;
  const date = sinceToDate(isText(attributes.since) ? attributes.since : undefined) ?? today;
  return { date, attributes };
}

export interface ConditionChanges {
  set: Record<string, unknown>;
  remove: string[];
  /** New `date` when `since` changed (LSI keys follow). */
  date?: string;
}

/** Changes of a patch: `since` rewrites the sort date, `resolved` sets `resolvedOn`, `active` clears it. */
export function conditionPatchChanges(
  stored: PlainItem,
  body: Record<string, unknown>,
  today: string,
): ConditionChanges {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const field of CONDITION_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    if (value === null || value === '') remove.push(field);
    else set[field] = value;
  }
  const status = (set.status ?? stored.status) as string | undefined;
  if (status === 'resolved') {
    if (set.resolvedOn === undefined && stored.resolvedOn === undefined) set.resolvedOn = today;
  } else if (stored.resolvedOn !== undefined || set.resolvedOn !== undefined) {
    delete set.resolvedOn;
    if (!remove.includes('resolvedOn')) remove.push('resolvedOn');
  }
  const changes: ConditionChanges = { set, remove };
  if (isText(set.since)) {
    const date = sinceToDate(set.since);
    if (date !== undefined) changes.date = date;
  }
  return changes;
}
