// Rabies status, public rules and rules administration routes (009) [FR-152] [FR-154] [FR-168] [FR-200] [FR-201]
// [FR-203]. Mirrors components.schemas of specs/009-rabies-rules-engine/contracts/openapi.yaml.
// Every refine sets `params.code`.
import { z } from 'zod';
import { countCodePoints, sanitiseFeedbackText } from '../feedback/limits.ts';
import { RULES_LIMITS } from '../rules/limits.ts';
import {
  RuleCodeSchema,
  RulesVersionContentSchema,
  RulesVersionIdSchema,
} from '../rules/version.ts';
import { shiftDate } from '../time/zone.ts';
import { Id26Schema, InstantSchema, LocalDateSchema } from './pets.ts';

const L = RULES_LIMITS;

// ---------------------------------------------------------------------------
// Rabies status
// ---------------------------------------------------------------------------

export const RABIES_STATUS_VALUES = [
  'valid',
  'not_yet_valid',
  'expired',
  'invalid',
  'unknown',
] as const;
export const RabiesStatusValueSchema = z.enum(RABIES_STATUS_VALUES);
export type RabiesStatusValue = z.infer<typeof RabiesStatusValueSchema>;

export const RABIES_MISSING_VALUES = [
  'rules_unavailable',
  'identification',
  'identification_date',
  'birth_date',
  'rabies_vaccination',
  'valid_until',
  'previous_valid_until',
  'primary_dose_2',
] as const;
export const RabiesMissingSchema = z.enum(RABIES_MISSING_VALUES);
export type RabiesMissing = z.infer<typeof RabiesMissingSchema>;

export const RABIES_ACTION_VALUES = [
  'add_identification',
  'add_birth_date',
  'add_vaccination',
  'import_passport',
  'enter_valid_until',
  'discuss_with_vet',
] as const;
export const RabiesActionSchema = z.enum(RABIES_ACTION_VALUES);
export type RabiesAction = z.infer<typeof RabiesActionSchema>;

export const RULE_CHECK_STATUSES = [
  'pass',
  'fail',
  'to_verify',
  'not_applicable',
  'unknown',
] as const;
export const RuleCheckStatusSchema = z.enum(RULE_CHECK_STATUSES);

export const RuleCheckSchema = z.strictObject({
  ruleCode: RuleCodeSchema,
  status: RuleCheckStatusSchema,
  /** i18n key, namespace `rules`. */
  explanationKey: z.string().max(120),
  /** Dates as YYYY-MM-DD, instants as ISO, numbers; no free text. */
  params: z.record(z.string(), z.union([z.string().max(40), z.number(), z.boolean()])),
  vaccinationId: Id26Schema.optional(),
  /** False when this vaccination does not count for validity (RULE-RAB-1 or RULE-RAB-2 failed). */
  counts: z.boolean().optional(),
});
export type RuleCheck = z.infer<typeof RuleCheckSchema>;

export const RULES_SELECTIONS = ['effective', 'current_fallback'] as const;

export const RulesUsedSchema = z.strictObject({
  packId: z.string(),
  version: RulesVersionIdSchema,
  selection: z.enum(RULES_SELECTIONS),
  effectiveFrom: LocalDateSchema,
  /** Oldest effective last-verified date of the rules used (DISC-4); null when a rule has none. */
  lastVerifiedOn: LocalDateSchema.nullable(),
  stale: z.boolean(),
  staleRules: z.array(RuleCodeSchema).optional(),
  legalBasis: z.array(
    z.strictObject({
      ruleCode: RuleCodeSchema,
      citations: z.array(z.string()),
      links: z.array(z.strictObject({ label: z.string(), url: z.url() })),
    }),
  ),
});
export type RulesUsed = z.infer<typeof RulesUsedSchema>;

export const RABIES_CLASSIFICATION_VIEW_VALUES = [
  'primary_single',
  'primary_dose_1',
  'primary_dose_2',
  'booster',
  'primary',
  'unknown',
] as const;

export const RabiesStatusSchema = z.strictObject({
  petId: Id26Schema,
  date: LocalDateSchema,
  status: RabiesStatusValueSchema,
  validFrom: LocalDateSchema.optional(),
  validUntil: LocalDateSchema.optional(),
  daysLeft: z.number().int().min(0).optional(),
  endedOn: LocalDateSchema.optional(),
  computedValidFrom: LocalDateSchema.optional(),
  vetValidFrom: LocalDateSchema.optional(),
  failedRule: RuleCodeSchema.optional(),
  missing: z.array(RabiesMissingSchema),
  actions: z.array(RabiesActionSchema),
  toVerify: z.array(RuleCodeSchema),
  vaccinationId: Id26Schema.optional(),
  classification: z
    .strictObject({
      value: z.enum(RABIES_CLASSIFICATION_VIEW_VALUES),
      source: z.enum(['user', 'computed']),
      /** The owner said booster but RULE-RAB-4 counts it as a new primary (CL-07). */
      overriddenByRule: z.boolean().optional(),
    })
    .optional(),
  checks: z.array(RuleCheckSchema).max(1000),
  rules: RulesUsedSchema.nullable(),
  computedAt: InstantSchema,
});
export type RabiesStatus = z.infer<typeof RabiesStatusSchema>;

/**
 * Query of `GET /v1/pets/{petId}/rabies-status`: `date` optional, from 2000-01-01 to `today` + 5 years
 * (`out_of_range`). `today` is the owner's local date.
 */
export function createRabiesStatusQuerySchema(
  today: string,
): z.ZodObject<{ date: z.ZodOptional<z.ZodString> }, z.core.$strict> {
  const max = shiftDate(today, { years: L.statusDateMaxYears });
  return z.strictObject({
    date: LocalDateSchema.superRefine((v, ctx) => {
      if (v < L.statusDateMin || v > max) {
        ctx.addIssue({
          code: 'custom',
          message: 'out_of_range',
          params: { code: 'out_of_range', min: L.statusDateMin, max },
        });
      }
    }).optional(),
  });
}
/** Format-only variant (no upper bound), for clients. */
export const RabiesStatusQuerySchema = z.strictObject({ date: LocalDateSchema.optional() });

// ---------------------------------------------------------------------------
// Public "Rules and sources"
// ---------------------------------------------------------------------------

export const PUBLIC_RULES_LANGS = ['fr', 'en'] as const;
export const PublicRulesQuerySchema = z.strictObject({
  lang: z.enum(PUBLIC_RULES_LANGS).default('fr'),
});

const CountryOrTerritoryWireSchema = z.string().regex(/^([A-Z]{2}|GB-NIR)$/);

export const PublicRuleSchema = z.strictObject({
  ruleCode: RuleCodeSchema,
  title: z.string(),
  text: z.string(),
  params: z.array(
    z.strictObject({
      /** i18n label key `rules:param.<key>`. */
      key: z.string(),
      value: z.union([z.number().int(), z.string(), z.array(z.string())]),
    }),
  ),
  legalBasis: z.array(z.string()),
  links: z.array(z.strictObject({ label: z.string(), url: z.url() })),
  lastVerifiedOn: LocalDateSchema.nullable(),
  stale: z.boolean().optional(),
});
export type PublicRule = z.infer<typeof PublicRuleSchema>;

export const PublicRulesVersionSchema = z.strictObject({
  version: RulesVersionIdSchema,
  effectiveFrom: LocalDateSchema,
  publishedAt: InstantSchema,
  coverage: z.strictObject({ destinations: z.array(CountryOrTerritoryWireSchema) }),
  rules: z.array(PublicRuleSchema),
  nationalNotes: z.array(
    z.strictObject({
      destination: CountryOrTerritoryWireSchema,
      text: z.string(),
      legalBasis: z.string(),
      link: z.strictObject({ label: z.string().optional(), url: z.url().optional() }).optional(),
    }),
  ),
});
export type PublicRulesVersion = z.infer<typeof PublicRulesVersionSchema>;

export const PublicRulesPublishedSchema = z.strictObject({
  status: z.literal('published'),
  packId: z.string(),
  lang: z.enum(PUBLIC_RULES_LANGS),
  current: PublicRulesVersionSchema,
  upcoming: PublicRulesVersionSchema.optional(),
});
export const PublicRulesNotPublishedSchema = z.strictObject({
  status: z.literal('not_published'),
  packId: z.string(),
});
export const PublicRulesSchema = z.discriminatedUnion('status', [
  PublicRulesPublishedSchema,
  PublicRulesNotPublishedSchema,
]);
export type PublicRules = z.infer<typeof PublicRulesSchema>;

// ---------------------------------------------------------------------------
// Administration views
// ---------------------------------------------------------------------------

export const RulesVersionParamsSchema = z.strictObject({ version: RulesVersionIdSchema });

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const BasedOnSchema = z.union([RulesVersionIdSchema, z.literal('seed')]);

export const RULE_VERSION_STATES = ['in_force', 'scheduled', 'superseded'] as const;

export const VersionSummarySchema = z.strictObject({
  version: RulesVersionIdSchema,
  effectiveFrom: LocalDateSchema,
  publishedAt: InstantSchema,
  publishedByName: z.string(),
  withFailures: z.boolean(),
  state: z.enum(RULE_VERSION_STATES),
});
export type VersionSummary = z.infer<typeof VersionSummarySchema>;

export const RunSummarySchema = z.strictObject({
  runId: Id26Schema,
  runAt: InstantSchema,
  contentSha256: Sha256Schema,
  passed: z.number().int().min(0),
  failed: z.number().int().min(0),
  differs: z.number().int().min(0),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;

const StaleRuleSchema = z.strictObject({
  ruleCode: RuleCodeSchema,
  lastVerifiedOn: LocalDateSchema.nullable(),
});

export const RulesOverviewSchema = z.strictObject({
  packId: z.string(),
  engine: z.strictObject({ version: z.string(), major: z.number().int() }),
  current: RulesVersionIdSchema.nullable(),
  versions: z.array(VersionSummarySchema),
  draft: z
    .strictObject({
      version: RulesVersionIdSchema,
      basedOn: BasedOnSchema,
      updatedAt: InstantSchema,
      updatedByName: z.string(),
      latestRun: RunSummarySchema.optional(),
    })
    .nullable(),
  staleness: z.strictObject({
    sixMonths: z.array(StaleRuleSchema),
    twelveMonths: z.array(StaleRuleSchema),
  }),
});
export type RulesOverview = z.infer<typeof RulesOverviewSchema>;

export const RuleVerificationViewSchema = z.strictObject({
  date: LocalDateSchema.nullable(),
  byName: z.string().optional(),
  source: z.string().optional(),
  origin: z.enum(['content', 'reverification']).optional(),
});

export const RulesVersionViewSchema = z.strictObject({
  version: RulesVersionIdSchema,
  status: z.enum(['draft', 'published']),
  state: z.enum(['draft', 'in_force', 'scheduled', 'superseded']).optional(),
  basedOn: BasedOnSchema.optional(),
  content: RulesVersionContentSchema,
  contentSha256: Sha256Schema.optional(),
  /** Effective last-verified state per rule (content date or later re-verification). */
  verification: z.partialRecord(RuleCodeSchema, RuleVerificationViewSchema),
  latestRun: RunSummarySchema.optional(),
  publishedAt: InstantSchema.optional(),
  publishedByName: z.string().optional(),
  withFailures: z.boolean().optional(),
  /** Only for staff; only when `withFailures`. */
  justification: z.string().optional(),
  /** The `If-Match` value of a draft. */
  rowVersion: z.number().int().min(1),
});
export type RulesVersionView = z.infer<typeof RulesVersionViewSchema>;

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

/** Staff free text: sanitised, then length in code points (`too_small` / `too_big`). */
function staffText(min: number, max: number) {
  return z
    .string()
    .transform(sanitiseFeedbackText)
    .pipe(
      z.string().superRefine((v, ctx) => {
        const n = countCodePoints(v);
        if (n < min) {
          ctx.addIssue({
            code: 'custom',
            message: 'too_small',
            params: { code: 'too_small', minimum: min },
          });
        } else if (n > max) {
          ctx.addIssue({
            code: 'custom',
            message: 'too_big',
            params: { code: 'too_big', maximum: max },
          });
        }
      }),
    );
}

export const DraftCreateSchema = z.strictObject({ basedOn: RulesVersionIdSchema.optional() });
export type DraftCreate = z.infer<typeof DraftCreateSchema>;

export const DraftUpdateSchema = z.strictObject({
  content: RulesVersionContentSchema,
  reason: staffText(0, L.reasonMax).optional(),
});
export type DraftUpdate = z.infer<typeof DraftUpdateSchema>;

export const PublishRequestSchema = z.strictObject({
  runId: Id26Schema,
  justification: staffText(L.justificationMin, L.justificationMax).optional(),
});
export type PublishRequest = z.infer<typeof PublishRequestSchema>;

export const VerificationRequestSchema = z.strictObject({
  ruleCodes: z
    .array(RuleCodeSchema)
    .min(1)
    .max(L.verificationRulesMax)
    .superRefine((v, ctx) => {
      if (new Set(v).size !== v.length) {
        ctx.addIssue({ code: 'custom', message: 'duplicate_id', params: { code: 'duplicate_id' } });
      }
    }),
  source: z.string().trim().min(L.sourceMin).max(L.sourceMax),
  note: staffText(0, L.noteMax).optional(),
});
export type VerificationRequest = z.infer<typeof VerificationRequestSchema>;

export const RunResultSchema = z.strictObject({
  runId: Id26Schema,
  runAt: InstantSchema,
  contentSha256: Sha256Schema,
  engineVersion: z.string(),
  comparedWith: BasedOnSchema.nullable(),
  total: z.number().int().min(0),
  passed: z.number().int().min(0),
  failed: z.number().int().min(0),
  differs: z.number().int().min(0),
  results: z.array(
    z.strictObject({
      caseId: z.string().regex(/^[a-z0-9.-]{3,80}$/),
      title: z.string(),
      kind: z.enum(['rabies', 'travel']),
      status: z.enum(['passed', 'failed']),
      differs: z.boolean(),
      expected: z.record(z.string(), z.unknown()).optional(),
      actual: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});
export type RunResult = z.infer<typeof RunResultSchema>;
