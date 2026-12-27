// Owner and personal-data scrub (CL-10) [FR-129] [NFR-021].
import { DATE_FIELDS, type ItemKind } from '@truffe-pet-health/shared/imports/extraction';
import type { FieldValue, PageItem } from './types.ts';

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// International (+33 6 12 34 56 78, 0033 ...) and national (06 12 34 56 78, 020 7946 0958, (555) 123-4567) phones.
const PHONE_INTL = /(?:\+|\b00)\s?\d[\d\s.()-]{6,}\d/;
const PHONE_NATIONAL = /(?:\(\d{2,4}\)|\b0\d{1,3})[\s.-]?\d{2,4}(?:[\s.-]?\d{2,4}){2,}/;
/** Fields that hold only digits by design: the phone pattern is not applied (the email one is). */
const NUMERIC_FIELDS: ReadonlySet<string> = new Set(['identificationNumber', 'batch']);

/** True when the value looks like an email address or a phone number. */
export function looksPersonal(name: string, value: string, kind?: string): boolean {
  if (EMAIL.test(value)) return true;
  if (NUMERIC_FIELDS.has(name) || name === 'time') return false;
  // Raw dates (09.05.2027, 01-02-2026) look like national phone numbers: date fields skip the phone patterns.
  if (kind !== undefined && (DATE_FIELDS[kind as ItemKind] ?? []).includes(name)) return false;
  return PHONE_INTL.test(value) || PHONE_NATIONAL.test(value);
}

/** Clears (to `not_found`, no value) any field that matches an email or a phone pattern. */
export function scrubField(name: string, field: FieldValue, kind?: string): FieldValue {
  if (
    field.status === 'found' &&
    field.value !== undefined &&
    looksPersonal(name, field.value, kind)
  ) {
    return { status: 'not_found' };
  }
  return field;
}

/**
 * Drops every item of a page whose section is `owner` (the page keeps only its `docType` and `section`) and clears
 * email and phone looking values elsewhere.
 */
export function scrubItems(section: string | undefined, items: readonly PageItem[]): PageItem[] {
  if (section === 'owner') return [];
  return items.map((item) => {
    const fields: Record<string, FieldValue> = {};
    for (const [name, field] of Object.entries(item.fields))
      fields[name] = scrubField(name, field, item.kind);
    return { ...item, fields };
  });
}
