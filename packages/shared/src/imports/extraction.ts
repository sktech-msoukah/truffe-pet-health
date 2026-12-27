// Extraction schema of 007 (CL-09, CL-10, CL-11, CL-12): the single source of the Bedrock tool input schema, the Zod
// validator and the fake fixtures [FR-127] [FR-128] [FR-129] [FR-130] [FR-131] [NFR-016].
// No field exists for the owner or any person other than the vet and the clinic (CL-10).
import { z } from 'zod';

/** Version of the fixed system prompt and tool schema, stored on every PAGE# (CL-31, D9). */
export const PROMPT_VERSION = 'p1';
/** Name of the one forced tool of the Bedrock call (D7). */
export const EXTRACTION_TOOL_NAME = 'extract_page';

export const EXTRACTION_LIMITS = {
  maxItemsPerPage: 12,
  maxValueChars: 120,
  maxDosageTextChars: 500,
} as const;

export const FIELD_STATUSES = ['found', 'not_found', 'not_readable'] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];
export const CONFIDENCES = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

/** Page classification (CL-08). */
export const PAGE_DOC_TYPES = [
  'eu_passport_legacy',
  'eu_passport_2026',
  'passport_other',
  'vaccination_record',
  'prescription',
  'other_or_unreadable',
] as const;
export type PageDocType = (typeof PAGE_DOC_TYPES)[number];

export const PASSPORT_SECTIONS = [
  'identification',
  'rabies_vaccination',
  'other_vaccinations',
  'antiparasitic',
  'clinical_examination',
  'issuing_vet',
  'owner',
  'other',
] as const;
export type PassportSection = (typeof PASSPORT_SECTIONS)[number];

/** Passport models, whose printed dates are DD/MM/YYYY boxes (CL-13). */
export const EU_PASSPORT_DOC_TYPES: readonly PageDocType[] = [
  'eu_passport_legacy',
  'eu_passport_2026',
];

// ---------------------------------------------------------------------------
// Value rules: printable allow-list, no newline except in dosageText, length caps
// ---------------------------------------------------------------------------

const ALLOWED_VALUE = /^[\p{L}\p{M}\p{N} .,:;/\-'()+°%#&]*$/u;
const ALLOWED_DOSAGE = /^[\p{L}\p{M}\p{N} .,:;/\-'()+°%#&\n]*$/u;

/** A URL: contains `://` or starts with `www.` (no CL-09 field holds one; SEC-007-03, NFR-016). */
const URL_LIKE = /:\/\/|^\s*www\./i;

/**
 * True when `value` passes the CL-09 allow-list and length cap (`dosage` allows newlines and 500 characters) and is not
 * a URL. A rejected value is stored as empty `not_readable` by `sanitiseExtraction`.
 */
export function isAllowedValue(value: string, dosage = false): boolean {
  const max = dosage ? EXTRACTION_LIMITS.maxDosageTextChars : EXTRACTION_LIMITS.maxValueChars;
  if (Array.from(value).length > max) return false;
  if (URL_LIKE.test(value)) return false;
  return (dosage ? ALLOWED_DOSAGE : ALLOWED_VALUE).test(value);
}

const code = (c: string): { error: string; params: { code: string } } => ({
  error: c,
  params: { code: c },
});

const BoxSchema = z.array(z.number()).length(4);

function fieldSchema(dosage = false) {
  const max = dosage ? EXTRACTION_LIMITS.maxDosageTextChars : EXTRACTION_LIMITS.maxValueChars;
  return z
    .strictObject({
      status: z.enum(FIELD_STATUSES),
      value: z
        .string()
        .refine((v) => Array.from(v).length <= max, code('too_long'))
        .refine(
          (v) => isAllowedValue(v, dosage) || Array.from(v).length > max,
          code('invalid_characters'),
        )
        .optional(),
      confidence: z.enum(CONFIDENCES).optional(),
      box: BoxSchema.optional(),
    })
    .refine(
      (f) => f.status !== 'found' || (f.value !== undefined && f.value.length > 0),
      code('required'),
    )
    .refine((f) => f.status === 'found' || f.value === undefined, code('invalid_characters'));
}

const F = fieldSchema();
const FD = fieldSchema(true);
export type ExtractedField = z.infer<typeof F>;

const IdentificationFields = z.strictObject({
  name: F.optional(),
  species: F.optional(),
  breed: F.optional(),
  sex: F.optional(),
  dateOfBirth: F.optional(),
  colour: F.optional(),
  identificationType: F.optional(),
  identificationNumber: F.optional(),
  implantationDate: F.optional(),
  implantationLocation: F.optional(),
});
const PassportFields = z.strictObject({
  passportNumber: F.optional(),
  issueDate: F.optional(),
  issuingVet: F.optional(),
  country: F.optional(),
});
const RabiesFields = z.strictObject({
  product: F.optional(),
  manufacturer: F.optional(),
  batch: F.optional(),
  date: F.optional(),
  validFrom: F.optional(),
  validUntil: F.optional(),
  vetName: F.optional(),
  clinicName: F.optional(),
});
const VaccinationFields = z.strictObject({
  valencesText: F.optional(),
  product: F.optional(),
  batch: F.optional(),
  date: F.optional(),
  validUntil: F.optional(),
  vetName: F.optional(),
  clinicName: F.optional(),
});
const AntiparasiticFields = z.strictObject({
  treatmentKind: F.optional(),
  product: F.optional(),
  date: F.optional(),
  time: F.optional(),
  intervalText: F.optional(),
  vetName: F.optional(),
  clinicName: F.optional(),
});
const PrescriptionFields = z.strictObject({
  date: F.optional(),
  prescriber: F.optional(),
  clinicName: F.optional(),
  medication: F.optional(),
  dosageText: FD.optional(),
  frequencyText: F.optional(),
  durationText: F.optional(),
});
const ClinicalExaminationFields = z.strictObject({
  date: F.optional(),
  vetName: F.optional(),
  clinicName: F.optional(),
});

/** Item kinds of a page (CL-09). They are also the record types of a proposal (CL-16). */
export const ITEM_KINDS = [
  'identification',
  'passport',
  'rabies_vaccination',
  'vaccination',
  'antiparasitic',
  'prescription',
  'clinical_examination',
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const ExtractionItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('identification'), fields: IdentificationFields }),
  z.strictObject({ kind: z.literal('passport'), fields: PassportFields }),
  z.strictObject({ kind: z.literal('rabies_vaccination'), fields: RabiesFields }),
  z.strictObject({ kind: z.literal('vaccination'), fields: VaccinationFields }),
  z.strictObject({ kind: z.literal('antiparasitic'), fields: AntiparasiticFields }),
  z.strictObject({ kind: z.literal('prescription'), fields: PrescriptionFields }),
  z.strictObject({ kind: z.literal('clinical_examination'), fields: ClinicalExaminationFields }),
]);
export type ExtractionItem = z.infer<typeof ExtractionItemSchema>;

export const ExtractionPageSchema = z.strictObject({
  docType: z.enum(PAGE_DOC_TYPES),
  section: z.enum(PASSPORT_SECTIONS).optional(),
  items: z.array(ExtractionItemSchema).max(EXTRACTION_LIMITS.maxItemsPerPage),
});
export type ExtractionPage = z.infer<typeof ExtractionPageSchema>;

const FIELD_SHAPES = {
  identification: IdentificationFields,
  passport: PassportFields,
  rabies_vaccination: RabiesFields,
  vaccination: VaccinationFields,
  antiparasitic: AntiparasiticFields,
  prescription: PrescriptionFields,
  clinical_examination: ClinicalExaminationFields,
} as const;

/** Field names of each item kind, derived from the schema (the allow-list of the aggregation). */
export const EXTRACTION_FIELDS: Readonly<Record<ItemKind, readonly string[]>> = Object.fromEntries(
  ITEM_KINDS.map((k) => [k, Object.keys(FIELD_SHAPES[k].shape)]),
) as unknown as Record<ItemKind, readonly string[]>;

/** Date-typed fields per kind (normalised by CL-13). */
export const DATE_FIELDS: Readonly<Record<ItemKind, readonly string[]>> = {
  identification: ['dateOfBirth', 'implantationDate'],
  passport: ['issueDate'],
  rabies_vaccination: ['date', 'validFrom', 'validUntil'],
  vaccination: ['date', 'validUntil'],
  antiparasitic: ['date'],
  prescription: ['date'],
  clinical_examination: ['date'],
};

/**
 * JSON Schema of one page result, used as the `inputSchema` of the Bedrock tool (D7). Custom refinements (the
 * allow-list, the value rules) are enforced by the Zod validator on the output, not by the model. The `$schema`
 * keyword is removed (the Converse tool schema does not need it).
 */
export function extractionToolSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ExtractionPageSchema, {
    target: 'draft-7',
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

// ---------------------------------------------------------------------------
// Box (CL-11)
// ---------------------------------------------------------------------------

/** Keeps a box only when it is 4 numbers in [0, 1] with x0 < x1 and y0 < y1 (3 decimals); else undefined. */
export function normaliseBox(
  box: readonly number[] | undefined,
): [number, number, number, number] | undefined {
  if (box?.length !== 4) return undefined;
  if (!box.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1))
    return undefined;
  const [x0, y0, x1, y1] = box.map((n) => Math.round(n * 1000) / 1000) as [
    number,
    number,
    number,
    number,
  ];
  if (!(x0 < x1 && y0 < y1)) return undefined;
  return [x0, y0, x1, y1];
}

// ---------------------------------------------------------------------------
// Lenient cleaning of raw model output (D8: extra field dropped, over-long value cleared)
// ---------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanValue(raw: string): string {
  // Typographic apostrophes and dashes are common in documents; fold them to the allow-listed characters.
  return raw
    .normalize('NFC')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\r\n?/g, '\n')
    .replace(/\p{Cc}/gu, (c) => (c === '\n' ? c : ' '))
    .trim();
}

function cleanField(raw: unknown, dosage: boolean): ExtractedField | undefined {
  if (!isRecord(raw)) return undefined;
  const status = raw.status;
  if (typeof status !== 'string' || !(FIELD_STATUSES as readonly string[]).includes(status))
    return undefined;
  if (status !== 'found') return { status: status as FieldStatus };
  const value = typeof raw.value === 'string' ? cleanValue(raw.value) : '';
  const finalValue = dosage ? value : value.replace(/\n/g, ' ').replace(/ {2,}/g, ' ');
  if (finalValue.length === 0 || !isAllowedValue(finalValue, dosage))
    return { status: 'not_readable' };
  const out: ExtractedField = { status: 'found', value: finalValue };
  if (
    typeof raw.confidence === 'string' &&
    (CONFIDENCES as readonly string[]).includes(raw.confidence)
  ) {
    out.confidence = raw.confidence as Confidence;
  }
  if (Array.isArray(raw.box)) {
    const box = normaliseBox(raw.box as number[]);
    if (box !== undefined) out.box = box;
  }
  return out;
}

/**
 * Cleans a raw tool input into a valid `ExtractionPage`: unknown fields and kinds are dropped, a value that breaks the
 * allow-list or a cap is cleared to `not_readable`, items beyond the cap are dropped. Returns undefined when the
 * page itself is unusable (no valid `docType`), which the extractor maps to `ai_invalid_output`.
 */
export function sanitiseExtraction(raw: unknown): ExtractionPage | undefined {
  if (!isRecord(raw)) return undefined;
  const docType = raw.docType;
  if (typeof docType !== 'string' || !(PAGE_DOC_TYPES as readonly string[]).includes(docType))
    return undefined;
  const page: Record<string, unknown> = { docType, items: [] };
  if (
    typeof raw.section === 'string' &&
    (PASSPORT_SECTIONS as readonly string[]).includes(raw.section)
  ) {
    page.section = raw.section;
  }
  const items: unknown[] = [];
  for (const rawItem of Array.isArray(raw.items) ? raw.items : []) {
    if (items.length >= EXTRACTION_LIMITS.maxItemsPerPage) break;
    if (!isRecord(rawItem) || typeof rawItem.kind !== 'string') continue;
    const kind = rawItem.kind as ItemKind;
    if (!(ITEM_KINDS as readonly string[]).includes(kind)) continue;
    const rawFields = isRecord(rawItem.fields) ? rawItem.fields : {};
    const fields: Record<string, ExtractedField> = {};
    for (const name of EXTRACTION_FIELDS[kind]) {
      const cleaned = cleanField(rawFields[name], kind === 'prescription' && name === 'dosageText');
      if (cleaned !== undefined) fields[name] = cleaned;
    }
    items.push({ kind, fields });
  }
  page.items = items;
  const parsed = ExtractionPageSchema.safeParse(page);
  return parsed.success ? parsed.data : undefined;
}
