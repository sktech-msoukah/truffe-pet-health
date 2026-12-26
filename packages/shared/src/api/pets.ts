// Pet profile, identification, passport, status, deletion, photo and weight routes of 003
// [US-020] [US-021] [US-022] [US-023] [FR-048] to [FR-061] [NFR-023] [NFR-034].
// Mirrors components.schemas of specs/003-pet-profiles-weight/contracts/openapi.yaml.
// Issue codes are the Zod issue messages (as in 001/002): `required`, `not_applicable`, `confirm_name_mismatch`,
// `date_in_future`, `one_decimal_max`, ...
import { z } from 'zod';
import { isCountryCode } from '../reference/countries.ts';
import { PETS_FIELD_LIMITS } from '../pets/limits.ts';
import { PHOTO_CONTENT_TYPES, MAX_PHOTO_BYTES, CropSchema } from '../pets/photo.ts';
import { SPECIES } from '../pets/species.ts';
import {
  isAfterToday,
  isMonthAfterToday,
  isValidLocalDate,
  isValidYearMonth,
} from '../pets/dates.ts';
import { REQUIRED_ISSUE } from './auth.ts';

export const NOT_APPLICABLE_ISSUE = 'not_applicable';
export const CONFIRM_NAME_MISMATCH_ISSUE = 'confirm_name_mismatch';
export const DATE_IN_FUTURE_ISSUE = 'date_in_future';
export const ONE_DECIMAL_MAX_ISSUE = 'one_decimal_max';
export const INVALID_DATE_ISSUE = 'invalid_date';

const L = PETS_FIELD_LIMITS;

// ---------------------------------------------------------------------------
// Headers, path and query parameters
// ---------------------------------------------------------------------------

export const Id26Schema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const PetIdParamsSchema = z.strictObject({ petId: Id26Schema });
export const PhotoParamsSchema = z.strictObject({ petId: Id26Schema, photoId: Id26Schema });
export const WeightParamsSchema = z.strictObject({ petId: Id26Schema, weightId: Id26Schema });

/** `Idempotency-Key` header (CL-02). */
export const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

// `If-Match` is parsed by IfMatchSchema of api/account.ts (`"v3"`, `v3`, `3` -> 3).

/** ETag value of a version. */
export function etagOf(version: number): string {
  return `"v${version}"`;
}

export const PET_LIST_VIEWS = ['active', 'archived'] as const;
export const ListPetsQuerySchema = z.strictObject({
  view: z.enum(PET_LIST_VIEWS).default('active'),
  limit: z.coerce.number().int().min(1).max(L.archivedPageMax).optional(),
  cursor: z.string().max(2048).optional(),
});
export type ListPetsQuery = z.infer<typeof ListPetsQuerySchema>;

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

const requiredIssue = (iss: { input?: unknown }): string | undefined =>
  iss.input === undefined ? REQUIRED_ISSUE : undefined;

export const LocalDateSchema = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, { error: INVALID_DATE_ISSUE })
  .refine(isValidLocalDate, { error: INVALID_DATE_ISSUE });
export const YearMonthSchema = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}$/, { error: INVALID_DATE_ISSUE })
  .refine(isValidYearMonth, { error: INVALID_DATE_ISSUE });
export const InstantSchema = z.iso.datetime({ offset: true });

export const SpeciesSchema = z.enum(SPECIES, { error: requiredIssue });
export const SexSchema = z.enum(['male', 'female', 'unknown']);
export const FRENCH_CATEGORIES = ['none', 'cat1', 'cat2'] as const;
export const FrenchCategorySchema = z.enum(FRENCH_CATEGORIES);
/** Statuses a client can set or see (`deleting` is never visible, CL-01). */
export const PetVisibleStatusSchema = z.enum(['active', 'deceased', 'rehomed']);
export type PetVisibleStatus = z.infer<typeof PetVisibleStatusSchema>;

/** No control characters (CL-04). */
// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;

export const PetNameSchema = z
  .string({ error: requiredIssue })
  .trim()
  .min(1, { error: REQUIRED_ISSUE })
  .max(L.nameMax)
  .regex(NO_CONTROL);

export const BirthDateSchema = z.union([
  z.strictObject({ date: LocalDateSchema }),
  z.strictObject({ month: YearMonthSchema, approximate: z.literal(true) }),
]);
export type BirthDate = z.infer<typeof BirthDateSchema>;

// ---------------------------------------------------------------------------
// Identification and passport
// ---------------------------------------------------------------------------

export const IDENTIFICATION_TYPES = ['microchip', 'tattoo'] as const;
export const IdentificationTypeSchema = z.enum(IDENTIFICATION_TYPES, { error: requiredIssue });

const IdentificationNumber = z
  .string({ error: requiredIssue })
  .trim()
  .min(1, { error: REQUIRED_ISSUE })
  .max(L.identificationNumberMax);

export const IdentificationInputSchema = z.strictObject({
  type: IdentificationTypeSchema,
  number: IdentificationNumber,
  date: LocalDateSchema.nullable().optional(),
  location: z.string().trim().max(L.identificationLocationMax).nullable().optional(),
  legible: z.boolean().nullable().optional(),
});
export type IdentificationInput = z.infer<typeof IdentificationInputSchema>;

export const IdentificationSchema = IdentificationInputSchema.extend({
  normalisedNumber: z.string(),
  version: z.number().int().min(1),
  updatedAt: InstantSchema,
});
export type Identification = z.infer<typeof IdentificationSchema>;

export const TATTOO_EU_STATUSES = [
  'accepted',
  'accepted_if_legible',
  'not_accepted',
  'date_needed',
] as const;
export const IdentificationStatusSchema = z.strictObject({
  isoCompliant: z.boolean(),
  tattooEu: z.enum(TATTOO_EU_STATUSES).optional(),
  provisional: z.boolean().optional(),
});

export const PET_WARNING_CODES = [
  'identification_not_iso',
  'identification_duplicate',
  'tattoo_not_eu_accepted',
] as const;
export const PetRefSchema = z.strictObject({ petId: Id26Schema, name: z.string() });
export const PetWarningSchema = z.strictObject({
  code: z.enum(PET_WARNING_CODES),
  pets: z.array(PetRefSchema).max(20).optional(),
});
export type PetWarning = z.infer<typeof PetWarningSchema>;

export const IdentificationSavedSchema = z.strictObject({
  identification: IdentificationSchema,
  status: IdentificationStatusSchema,
  warnings: z.array(PetWarningSchema),
});

export const IdentificationCheckRequestSchema = z.strictObject({
  type: IdentificationTypeSchema,
  number: IdentificationNumber,
  excludePetId: Id26Schema.optional(),
});
export const IdentificationCheckResponseSchema = z.strictObject({
  normalised: z.string(),
  isoCompliant: z.boolean(),
  duplicates: z.array(PetRefSchema).max(20),
});

export const PASSPORT_MODELS = [
  'legacy-577-2013',
  'reg-2026-705',
  'older-unknown',
  'unknown',
] as const;
export const PASSPORT_ACCEPTANCES = [
  'accepted',
  'accepted_transitional',
  'transition_ended',
  'undetermined',
] as const;

export const PassportInputSchema = z.strictObject({
  number: z
    .string({ error: requiredIssue })
    .trim()
    .min(1, { error: REQUIRED_ISSUE })
    .max(L.passportNumberMax),
  issueDate: LocalDateSchema.nullable().optional(),
  issuingVet: z.string().trim().max(L.issuingVetMax).nullable().optional(),
  country: z.string().refine(isCountryCode, { error: 'invalid_country' }).nullable().optional(),
  modelOverride: z.literal('older-unknown').nullable().optional(),
});
export type PassportInput = z.infer<typeof PassportInputSchema>;

export const PassportStatusSchema = z.strictObject({
  model: z.enum(PASSPORT_MODELS),
  modelDerived: z.boolean(),
  acceptance: z.enum(PASSPORT_ACCEPTANCES),
  until: LocalDateSchema.optional(),
  provisional: z.boolean(),
});

export const PassportSchema = PassportInputSchema.extend({
  passportId: Id26Schema,
  version: z.number().int().min(1),
  updatedAt: InstantSchema,
});
export const PassportViewSchema = z.strictObject({
  passport: PassportSchema,
  status: PassportStatusSchema,
});

// ---------------------------------------------------------------------------
// Pet profile
// ---------------------------------------------------------------------------

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

const profileShape = {
  name: PetNameSchema.optional(),
  species: SpeciesSchema.optional(),
  sex: SexSchema.nullable().optional(),
  neutered: z.boolean().nullable().optional(),
  birthDate: BirthDateSchema.nullable().optional(),
  breed: optionalText(L.breedMax),
  colour: optionalText(L.colourMax),
  notes: optionalText(L.notesMax),
  frenchCategory: FrenchCategorySchema.nullable().optional(),
};

/** Profile fields of a response (name and species are always present). */
export const PetProfileFieldsSchema = z.strictObject(profileShape);

export const PetCreateSchema = z.strictObject({
  ...profileShape,
  name: PetNameSchema,
  species: SpeciesSchema,
  identification: IdentificationInputSchema.optional(),
  passport: PassportInputSchema.optional(),
});
export type PetCreate = z.infer<typeof PetCreateSchema>;

export const PetUpdateSchema = z
  .strictObject(profileShape)
  .refine((v) => Object.keys(v).length > 0, { error: REQUIRED_ISSUE });
export type PetUpdate = z.infer<typeof PetUpdateSchema>;

/** Date issues that need "today" in the owner's time zone (CL-04, CL-05, CL-07, CL-14). Returns `{ path, code }[]`. */
export interface DateIssue {
  path: string;
  code: typeof DATE_IN_FUTURE_ISSUE;
}

export function futureDateIssues(
  input: {
    birthDate?: BirthDate | null | undefined;
    date?: string | null | undefined;
    issueDate?: string | null | undefined;
  },
  today: string,
): DateIssue[] {
  const out: DateIssue[] = [];
  const b = input.birthDate;
  if (b !== null && b !== undefined) {
    if ('date' in b ? isAfterToday(b.date, today) : isMonthAfterToday(b.month, today)) {
      out.push({ path: 'birthDate', code: DATE_IN_FUTURE_ISSUE });
    }
  }
  if (typeof input.date === 'string' && isAfterToday(input.date, today)) {
    out.push({ path: 'date', code: DATE_IN_FUTURE_ISSUE });
  }
  if (typeof input.issueDate === 'string' && isAfterToday(input.issueDate, today)) {
    out.push({ path: 'issueDate', code: DATE_IN_FUTURE_ISSUE });
  }
  return out;
}

export const PetPhotoSchema = z.strictObject({
  photoId: Id26Schema,
  rev: z.number().int().min(1),
  crop: CropSchema.optional(),
  thumbUrl: z.url(),
  displayUrl: z.url(),
  sourceUrl: z.url().optional(),
  sourceWidth: z.number().int().optional(),
  sourceHeight: z.number().int().optional(),
  urlsExpireAt: InstantSchema,
});
export type PetPhoto = z.infer<typeof PetPhotoSchema>;

export const PetSummarySchema = z.strictObject({
  petId: Id26Schema,
  name: z.string(),
  species: z.enum(SPECIES),
  status: PetVisibleStatusSchema,
  statusChangedAt: InstantSchema.optional(),
  thumbUrl: z.url().optional(),
  updatedAt: InstantSchema,
});
export type PetSummary = z.infer<typeof PetSummarySchema>;

export const PetPageSchema = z.strictObject({
  items: z.array(PetSummarySchema),
  nextCursor: z.string().optional(),
  limits: z.strictObject({
    activePets: z.number().int().min(0),
    maxActivePets: z.number().int().min(1),
  }),
});

const PetResourceSchema = PetProfileFieldsSchema.extend({
  petId: Id26Schema,
  name: z.string(),
  species: z.enum(SPECIES),
  status: PetVisibleStatusSchema,
  statusChangedAt: InstantSchema.optional(),
  primaryVetContactId: Id26Schema.optional(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
  version: z.number().int().min(1),
});

export const PetDetailSchema = z.strictObject({
  pet: PetResourceSchema,
  identification: IdentificationSchema.optional(),
  passport: PassportSchema.optional(),
  photo: PetPhotoSchema.optional(),
  derived: z.strictObject({
    frenchCategoryApplicable: z.boolean(),
    readOnly: z.boolean(),
    identification: IdentificationStatusSchema.optional(),
    passport: PassportStatusSchema.optional(),
  }),
  warnings: z.array(PetWarningSchema),
});
export type PetDetail = z.infer<typeof PetDetailSchema>;

export const StatusChangeRequestSchema = z.strictObject({ status: PetVisibleStatusSchema });

export const PetDeletionRequestSchema = z.strictObject({
  confirmName: z.string({ error: requiredIssue }).min(1, { error: REQUIRED_ISSUE }).max(L.nameMax),
});
export const PetDeletionAcceptedSchema = z.strictObject({
  petId: Id26Schema,
  status: z.literal('deleting'),
});

/** Compares the typed name with the stored name: trim and NFC, case-sensitive (CL-12). */
export function confirmNameMatches(typed: string, storedName: string): boolean {
  return typed.trim().normalize('NFC') === storedName.trim().normalize('NFC');
}

// ---------------------------------------------------------------------------
// Photo
// ---------------------------------------------------------------------------

export const PhotoUploadRequestSchema = z.strictObject({
  contentType: z.enum(PHOTO_CONTENT_TYPES, { error: requiredIssue }),
  /** Above MAX_PHOTO_BYTES the handler answers 413 PAYLOAD_TOO_LARGE (not a validation error). */
  sizeBytes: z.number({ error: requiredIssue }).int().min(1),
  crop: CropSchema.optional(),
});
export type PhotoUploadRequest = z.infer<typeof PhotoUploadRequestSchema>;

/** True when the declared size is accepted (CL-13). */
export function isPhotoSizeAllowed(sizeBytes: number): boolean {
  return sizeBytes >= 1 && sizeBytes <= MAX_PHOTO_BYTES;
}

export const PhotoUploadSlotSchema = z.strictObject({
  photoId: Id26Schema,
  upload: z.strictObject({ url: z.url(), fields: z.record(z.string(), z.string()) }),
  expiresAt: InstantSchema,
});

export const PhotoUploadStatusSchema = z.strictObject({
  photoId: Id26Schema,
  status: z.enum(['pending', 'processing', 'ready', 'rejected']),
  reason: z
    .enum(['infected', 'scan_error', 'unsupported', 'pet_not_active', 'superseded'])
    .optional(),
  photo: PetPhotoSchema.optional(),
});

export const CropRequestSchema = z.strictObject({ photoId: Id26Schema, crop: CropSchema });

// ---------------------------------------------------------------------------
// Weights
// ---------------------------------------------------------------------------

/** True when `kg` has at most one decimal (23.4, 23, 0.1; not 23.45). Tolerates binary float noise. */
export function hasAtMostOneDecimal(kg: number): boolean {
  return Number.isFinite(kg) && Math.abs(kg * 10 - Math.round(kg * 10)) < 1e-9;
}

export const WeightInputSchema = z.strictObject({
  date: LocalDateSchema,
  kg: z
    .number({ error: requiredIssue })
    .min(L.weightMinKg)
    .max(L.weightMaxKg)
    .refine(hasAtMostOneDecimal, {
      error: ONE_DECIMAL_MAX_ISSUE,
      params: { code: ONE_DECIMAL_MAX_ISSUE },
    }),
  note: z.string().max(L.weightNoteMax).nullable().optional(),
});
export type WeightInput = z.infer<typeof WeightInputSchema>;

export const WeightEntrySchema = WeightInputSchema.extend({
  weightId: Id26Schema,
  version: z.number().int().min(1),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export type WeightEntry = z.infer<typeof WeightEntrySchema>;

export const ListWeightsQuerySchema = z
  .strictObject({ from: LocalDateSchema.optional(), to: LocalDateSchema.optional() })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    error: INVALID_DATE_ISSUE,
    path: ['to'],
  });

export const WeightListSchema = z.strictObject({
  items: z.array(WeightEntrySchema),
  count: z.number().int().min(0),
  max: z.number().int().min(1),
  readOnly: z.boolean(),
});
