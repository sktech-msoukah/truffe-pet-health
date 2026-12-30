// Reference case schema of the rules engine (spec 009 CL-20, T013) [NFR-028] [FR-201] [FR-152] [FR-153]
// [FR-155] [FR-169] [FR-170]. A case is `{ caseId, title, kind, facts, evaluate, expected }` with synthetic data
// only. Expectations are SUBSET assertions: the runner compares exactly the keys a case writes, nothing more.
//
// Conventions (the engine and the runner must follow them):
// - dates are `YYYY-MM-DD` local dates, instants are ISO 8601 with `Z` or an offset, `entryLocal` is the wall
//   clock in the destination zone (`countryZones[destination]` of the version content);
// - `catalog` names a file of `fixtures/catalogs/` (published versions seen by `selectVersion`); the content of
//   every version in a catalogue is the content under test (the seed, or the draft in a back office run);
// - `lastVerified` overrides the `lastVerified.date` of rules before evaluation (`default` = every rule not
//   listed, `null` = no date). A case without `lastVerified` must not assert `rules.stale` or
//   `rules.lastVerifiedOn` (the seed has no date, so the result is stale);
// - `evaluate.today` (Europe/Paris today, CL-08, CL-09) defaults to `evaluate.date` (rabies) and to the date of
//   `trip.entryLocal` (travel);
// - check `params` use the i18n parameter names of `PARAM_NAMES` (dates as `YYYY-MM-DD`).
import { z } from 'zod';
import { SPECIES } from '@truffe-pet-health/shared/pets/species';
import { isValidLocalDate, isValidYearMonth } from '@truffe-pet-health/shared/pets/dates';
import { RULE_CODES, RuleCodeSchema } from '@truffe-pet-health/shared/rules/version';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const CASE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9.]+)*$/;

export const LocalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isValidLocalDate, 'not a calendar date');
export const YearMonthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .refine(isValidYearMonth, 'not a year-month');
/** ISO 8601 instant with `Z` or a numeric offset. */
export const InstantSchema = z.iso.datetime({ offset: true });
/** Wall-clock `YYYY-MM-DDTHH:mm` in the destination zone. */
export const LocalDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine((v) => isValidLocalDate(v.slice(0, 10)), 'not a calendar date');
export const VersionIdSchema = z.string().regex(/^\d{4}\.\d{1,4}$/);
export const CountrySchema = z.string().regex(/^([A-Z]{2}|GB-NIR)$/);
export const SpeciesSchema = z.enum(SPECIES);

// ---------------------------------------------------------------------------
// Enumerations of the expected outputs
// ---------------------------------------------------------------------------

export const RABIES_STATUS_VALUES = [
  'valid',
  'not_yet_valid',
  'expired',
  'invalid',
  'unknown',
] as const;
export type RabiesStatusValue = (typeof RABIES_STATUS_VALUES)[number];

/** `RuleCheck.status` of a rabies rule (CL-01). */
export const CHECK_STATUS_VALUES = [
  'pass',
  'fail',
  'to_verify',
  'not_applicable',
  'unknown',
] as const;
export type CheckStatusValue = (typeof CHECK_STATUS_VALUES)[number];

/** Per-pet item status of the travel kinds (T015). */
export const TRAVEL_ITEM_STATUS_VALUES = [
  'pass',
  'action_needed',
  'fail',
  'cannot_determine',
  'not_required',
  'not_applicable',
] as const;
export type TravelItemStatusValue = (typeof TRAVEL_ITEM_STATUS_VALUES)[number];

/** Overall travel result. Worst item wins: fail > cannot_determine > action_needed > pass (items
 *  `not_required` and `not_applicable` are ignored); a destination outside the pack gives `not_covered`. */
export const TRAVEL_OVERALL_VALUES = [
  'pass',
  'action_needed',
  'fail',
  'cannot_determine',
  'not_covered',
] as const;
export type TravelOverallValue = (typeof TRAVEL_OVERALL_VALUES)[number];

export const MISSING_VALUES = [
  'rules_unavailable',
  'identification',
  'identification_date',
  'birth_date',
  'rabies_vaccination',
  'valid_until',
  'previous_valid_until',
  'primary_dose_2',
] as const;
export type MissingValue = (typeof MISSING_VALUES)[number];

export const ACTION_VALUES = [
  'add_identification',
  'add_birth_date',
  'add_vaccination',
  'import_passport',
  'enter_valid_until',
  'discuss_with_vet',
] as const;
export type ActionValue = (typeof ACTION_VALUES)[number];

export const RABIES_CLASSIFICATIONS = [
  'primary_single',
  'primary_dose_1',
  'primary_dose_2',
  'booster',
] as const;
export type RabiesClassification = (typeof RABIES_CLASSIFICATIONS)[number];

export const SELECTION_VALUES = ['effective', 'current_fallback'] as const;

/**
 * i18n parameter names allowed in expected check `params` (`rules:check.<ruleCode>.<status>` placeholders).
 * The rabies set is fixed by the owner brief; the travel set (T015) is the minimum for the 010 kinds.
 */
export const PARAM_NAMES = [
  'identificationDate',
  'vaccinationDate',
  'ageWeeks',
  'ageDays',
  'minAgeDays',
  'waitingDays',
  'validFrom',
  'validUntil',
  'transitionDate',
  'cutoffDate',
  'birthMonth',
  'computedValidFrom',
  'vetValidFrom',
  'previousValidUntil',
  // travel kinds (010)
  'entryAt',
  'administeredAt',
  'hoursBefore',
  'minHours',
  'maxHours',
  'windowStart',
  'windowEnd',
  'count',
  'maxAnimals',
  'legacyAcceptedUntil',
  'issuedOn',
] as const;
export const ParamsSchema = z.partialRecord(
  z.enum(PARAM_NAMES),
  z.union([z.string(), z.number(), z.boolean()]),
);
export type CheckParams = z.infer<typeof ParamsSchema>;

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

/** Exact date or an approximate month (CL-04). */
export const BirthDateFactSchema = z.union([
  LocalDateSchema,
  z.strictObject({ month: YearMonthSchema, approximate: z.literal(true) }),
]);

export const IdentificationFactSchema = z.strictObject({
  type: z.enum(['microchip', 'tattoo']),
  date: LocalDateSchema.nullable(),
});

export const VaccinationFactSchema = z.strictObject({
  recordId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  date: LocalDateSchema,
  validFrom: LocalDateSchema.optional(),
  validUntil: LocalDateSchema.optional(),
  rabiesClassification: z.enum(RABIES_CLASSIFICATIONS).optional(),
});

/** What `rabies-facts.ts` loads for a pet (CL-04). */
export const RabiesFactsSchema = z
  .strictObject({
    species: SpeciesSchema,
    birthDate: BirthDateFactSchema.nullable(),
    identification: IdentificationFactSchema.nullable(),
    vaccinations: z.array(VaccinationFactSchema).max(50),
  })
  .refine((f) => new Set(f.vaccinations.map((v) => v.recordId)).size === f.vaccinations.length, {
    message: 'duplicate recordId',
    path: ['vaccinations'],
  });
export type RabiesFacts = z.infer<typeof RabiesFactsSchema>;

export const PASSPORT_MODELS = [
  'legacy-577-2013',
  'reg-2026-705',
  'older-unknown',
  'unknown',
] as const;

export const TravelPetFactsSchema = z
  .strictObject({
    petId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    species: SpeciesSchema,
    birthDate: BirthDateFactSchema.nullable(),
    identification: IdentificationFactSchema.nullable(),
    vaccinations: z.array(VaccinationFactSchema).max(50),
    /** `null` = no passport recorded. */
    passport: z
      .strictObject({ model: z.enum(PASSPORT_MODELS), issuedOn: LocalDateSchema.optional() })
      .nullable(),
    /** Echinococcus treatments recorded in the passport (RULE-ECH-1). `byVet: false` = given by the owner. */
    echinococcusTreatments: z
      .array(z.strictObject({ administeredAt: InstantSchema, byVet: z.boolean() }))
      .max(20),
    /** French dangerous-dog category when known (information for RULE-NAT-x). */
    frenchCategory: z
      .union([z.literal(1), z.literal(2)])
      .nullable()
      .optional(),
  })
  .refine((f) => new Set(f.vaccinations.map((v) => v.recordId)).size === f.vaccinations.length, {
    message: 'duplicate recordId',
    path: ['vaccinations'],
  });
export type TravelPetFacts = z.infer<typeof TravelPetFactsSchema>;

export const TripSchema = z.strictObject({
  originCountry: CountrySchema,
  destinationCountry: z.string().regex(/^([A-Z]{2}|GB-NIR)$/),
  /** Scheduled entry, wall clock in the destination zone. */
  entryLocal: LocalDateTimeSchema,
  /** Territory the animals come directly from, without leaving the covered territories (direct movement). */
  directMovementFrom: CountrySchema.nullable(),
  /** Last day of the stay (information check: rabies validity ends during the stay). */
  exitDate: LocalDateSchema.nullable().optional(),
});
export type Trip = z.infer<typeof TripSchema>;

// ---------------------------------------------------------------------------
// Expected outputs (subset assertions)
// ---------------------------------------------------------------------------

const CheckMapSchema = z.partialRecord(RuleCodeSchema, z.enum(CHECK_STATUS_VALUES));
const ParamMapSchema = z.partialRecord(RuleCodeSchema, ParamsSchema);

const ExpectedVaccinationSchema = z.strictObject({
  /** `false` = the vaccination fails RULE-RAB-1 or RULE-RAB-2 ("does not count"). */
  counts: z.boolean().optional(),
  checks: CheckMapSchema.optional(),
  params: ParamMapSchema.optional(),
  /** Chain classification (CL-07): `source` is `user` when the owner's value is used as written. */
  classification: z
    .strictObject({
      value: z.enum(['primary', 'booster', 'unknown']),
      source: z.enum(['user', 'computed']).optional(),
    })
    .optional(),
});

const ExpectedRulesSchema = z.strictObject({
  version: VersionIdSchema.optional(),
  selection: z.enum(SELECTION_VALUES).optional(),
  stale: z.boolean().optional(),
  /** Oldest effective last-verified date of the rules used (`null` = a rule has no date). */
  lastVerifiedOn: LocalDateSchema.nullable().optional(),
});

export const RabiesExpectedSchema = z.strictObject({
  status: z.enum(RABIES_STATUS_VALUES),
  /** RULE-ID-1 and the rules of the latest counting vaccination (the decisive one). */
  checks: CheckMapSchema.optional(),
  params: ParamMapSchema.optional(),
  /** Per vaccination, keyed by `recordId`. */
  vaccinations: z.record(z.string(), ExpectedVaccinationSchema).optional(),
  /** `recordId` of the latest counting vaccination. */
  vaccinationId: z.string().optional(),
  validFrom: LocalDateSchema.optional(),
  validUntil: LocalDateSchema.optional(),
  daysLeft: z.number().int().nonnegative().optional(),
  endedOn: LocalDateSchema.optional(),
  computedValidFrom: LocalDateSchema.optional(),
  vetValidFrom: LocalDateSchema.optional(),
  failedRule: RuleCodeSchema.optional(),
  missing: z.array(z.enum(MISSING_VALUES)).optional(),
  actions: z.array(z.enum(ACTION_VALUES)).optional(),
  /** Rule codes of the checks marked "to verify". */
  toVerify: z.array(RuleCodeSchema).optional(),
  rules: ExpectedRulesSchema.optional(),
});
export type RabiesExpected = z.infer<typeof RabiesExpectedSchema>;

const ExpectedDeadlineSchema = z.strictObject({
  ruleCode: RuleCodeSchema,
  kind: z.enum(['window_start', 'window_end']),
  /** Real instant (UTC), computed with elapsed hours in the destination zone, never wall-clock hours. */
  at: InstantSchema,
});

const ExpectedTravelPetSchema = z.strictObject({
  /** Rabies status of the pet on the entry date. */
  rabies: z.enum(RABIES_STATUS_VALUES).optional(),
  checks: z.partialRecord(RuleCodeSchema, z.enum(TRAVEL_ITEM_STATUS_VALUES)).optional(),
  params: ParamMapSchema.optional(),
  deadlines: z.array(ExpectedDeadlineSchema).optional(),
  /** Information keys (not statuses), e.g. `rabies_expires_during_stay`. */
  notes: z.array(z.string().regex(/^[a-z_]+$/)).optional(),
});

export const TravelExpectedSchema = z.strictObject({
  overall: z.enum(TRAVEL_OVERALL_VALUES),
  /** Trip-level items (RULE-TRV-1, RULE-NB-1). */
  tripChecks: z.partialRecord(RuleCodeSchema, z.enum(TRAVEL_ITEM_STATUS_VALUES)).optional(),
  pets: z.record(z.string(), ExpectedTravelPetSchema).optional(),
  /** Destinations whose national notes (RULE-NAT-x) are returned as information. */
  nationalNotes: z.array(CountrySchema).optional(),
  rules: ExpectedRulesSchema.optional(),
});
export type TravelExpected = z.infer<typeof TravelExpectedSchema>;

// ---------------------------------------------------------------------------
// Case
// ---------------------------------------------------------------------------

export const CATALOG_NAMES = [
  'single-2026.1',
  'two-versions',
  'same-effective-date',
  'none',
] as const;
export const CatalogNameSchema = z.enum(CATALOG_NAMES);
export type CatalogName = z.infer<typeof CatalogNameSchema>;

/** A published version as `selectVersion` sees it. */
export const CatalogEntrySchema = z.strictObject({
  version: VersionIdSchema,
  effectiveFrom: LocalDateSchema,
  publishedAt: InstantSchema,
});
export const CatalogFixtureSchema = z.array(CatalogEntrySchema).max(10);
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

const LastVerifiedOverridesSchema = z.partialRecord(
  z.enum(['default', ...RULE_CODES] as [string, ...string[]]),
  LocalDateSchema.nullable(),
);

const baseShape = {
  caseId: z.string().regex(CASE_ID_PATTERN).max(80),
  title: z.string().min(5).max(200),
  /** Requirement IDs the case proves (FR, US, NFR, CL). */
  requirements: z.array(z.string().regex(/^((FR|US|NFR)-\d{3}|CL-\d{2}|OQ-\d{1,2})$/)).min(1),
  catalog: CatalogNameSchema.optional(),
  lastVerified: LastVerifiedOverridesSchema.optional(),
};

export const RabiesCaseSchema = z
  .strictObject({
    ...baseShape,
    kind: z.literal('rabies'),
    facts: RabiesFactsSchema,
    evaluate: z.strictObject({ date: LocalDateSchema, today: LocalDateSchema.optional() }),
    expected: RabiesExpectedSchema,
  })
  .superRefine((c, ctx) => {
    const ids = new Set(c.facts.vaccinations.map((v) => v.recordId));
    for (const id of Object.keys(c.expected.vaccinations ?? {})) {
      if (!ids.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown recordId ${id}`,
          path: ['expected', 'vaccinations', id],
        });
      }
    }
    if (c.expected.vaccinationId !== undefined && !ids.has(c.expected.vaccinationId)) {
      ctx.addIssue({
        code: 'custom',
        message: 'unknown vaccinationId',
        path: ['expected', 'vaccinationId'],
      });
    }
  });
export type RabiesCase = z.infer<typeof RabiesCaseSchema>;

export const TravelCaseSchema = z
  .strictObject({
    ...baseShape,
    kind: z.literal('travel'),
    facts: z.strictObject({ pets: z.array(TravelPetFactsSchema).min(1).max(10) }),
    evaluate: z.strictObject({ trip: TripSchema, today: LocalDateSchema.optional() }),
    expected: TravelExpectedSchema,
  })
  .superRefine((c, ctx) => {
    const ids = new Set(c.facts.pets.map((p) => p.petId));
    if (ids.size !== c.facts.pets.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate petId', path: ['facts', 'pets'] });
    }
    for (const id of Object.keys(c.expected.pets ?? {})) {
      if (!ids.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown petId ${id}`,
          path: ['expected', 'pets', id],
        });
      }
    }
  });
export type TravelCase = z.infer<typeof TravelCaseSchema>;

export const ReferenceCaseSchema = z.discriminatedUnion('kind', [
  RabiesCaseSchema,
  TravelCaseSchema,
]);
export type ReferenceCase = z.infer<typeof ReferenceCaseSchema>;
