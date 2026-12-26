// Normalisation of extracted values: dates (CL-13), times, identification numbers, text keys (CL-12) [FR-131] [FR-135].
import {
  DATE_FIELDS,
  EU_PASSPORT_DOC_TYPES,
  type ExtractionPage,
} from '@truffe-pet-health/shared/imports/extraction';
import {
  combineConfidence,
  parseWrittenDate,
  parseWrittenTime,
} from '@truffe-pet-health/shared/imports/dates';

import type { FieldValue, PageItem, PageInput } from './types.ts';

const NUMBER_FORMAT = /^\d{8,15}$/;

/** Lower case, no diacritics, letters and digits only: the comparison key of names, products and batches. */
export function foldText(value: string | undefined): string {
  if (value === undefined) return '';
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Normalised identification number: spaces, dots and dashes removed; digits only (CL-12), else undefined. */
export function normaliseNumber(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const n = value.toUpperCase().replace(/[\s.-]/g, '');
  return NUMBER_FORMAT.test(n) ? n : undefined;
}

const NOT_READABLE: FieldValue = { status: 'not_readable' };

function normaliseField(
  kind: string,
  name: string,
  field: FieldValue,
  ctx: { now: Date; euPassport: boolean },
): FieldValue {
  if (field.status !== 'found' || field.value === undefined) {
    return { status: field.status };
  }
  const keep = (value: string, confidence = field.confidence): FieldValue => {
    const out: FieldValue = { status: 'found', value };
    if (confidence !== undefined) out.confidence = confidence;
    if (field.box !== undefined) out.box = field.box;
    return out;
  };
  const dateFields = (DATE_FIELDS as Record<string, readonly string[]>)[kind] ?? [];
  if (dateFields.includes(name)) {
    const parsed = parseWrittenDate(field.value, ctx);
    if (parsed.date === undefined) return { ...NOT_READABLE };
    return keep(parsed.date, combineConfidence(field.confidence, parsed.lowConfidence));
  }
  if (name === 'time') {
    const t = parseWrittenTime(field.value);
    return t === undefined ? { ...NOT_READABLE } : keep(t);
  }
  if (name === 'identificationNumber') {
    const n = normaliseNumber(field.value);
    return n === undefined ? { ...NOT_READABLE } : keep(n);
  }
  return keep(field.value);
}

/** Normalises every field of the items of one validated page (dates to `YYYY-MM-DD`, times to `HH:MM`, numbers). */
export function normalisePage(input: PageInput, page: ExtractionPage, now: Date): PageItem[] {
  const euPassport = EU_PASSPORT_DOC_TYPES.includes(page.docType);
  return page.items.map((item) => {
    const fields: Record<string, FieldValue> = {};
    for (const [name, raw] of Object.entries(
      item.fields as Record<string, FieldValue | undefined>,
    )) {
      if (raw === undefined) continue;
      const base: FieldValue = { status: raw.status };
      if (raw.value !== undefined) base.value = raw.value;
      if (raw.confidence !== undefined) base.confidence = raw.confidence;
      if (raw.box !== undefined) base.box = raw.box;
      fields[name] = normaliseField(item.kind, name, base, { now, euPassport });
    }
    return {
      fileId: input.fileId,
      fileOrder: input.fileOrder,
      page: input.page,
      docType: page.docType,
      kind: item.kind,
      fields,
    };
  });
}
