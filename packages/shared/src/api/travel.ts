// Travel readiness of 010 [FR-046] [FR-158] [FR-159] [FR-160] [FR-161] [FR-162] [FR-163] [FR-164] [FR-165] [FR-166]
// [FR-171] [FR-172]. Mirrors components.schemas of specs/010-travel-readiness/contracts/openapi.yaml.
// Every custom refine sets `params.code` (a contract ValidationIssue code). Input instants use `OffsetInstantSchema`
// (offset required); every output instant is UTC `...Z` (`UtcInstantSchema`).
// Checks that need the clock (`date_in_past`, horizon) live in `refineTravelDatesAgainstToday`, called with the
// caller's local date; `entry_time_required` and `nonexistent_local_time` are server-side (they need the rules).
import { DateTime } from 'luxon';
import { z } from 'zod';
import { countCodePoints, sanitiseFeedbackText } from '../feedback/limits.ts';
import { RULE_CODES } from '../rules/version.ts';
import { OffsetInstantSchema } from '../time/instant.ts';
import { TRAVEL_LIMITS as TL } from '../travel/limits.ts';
import { Id26Schema, LocalDateSchema } from './pets.ts';

type Ctx = z.RefinementCtx;

function fail(
  ctx: Ctx,
  code: string,
  path: (string | number)[],
  extra: Record<string, unknown> = {},
): void {
  ctx.addIssue({ code: 'custom', message: code, path, params: { code, ...extra } });
}

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

export { OffsetInstantSchema };
/** Output instant: UTC with `Z`. */
export const UtcInstantSchema = z.iso.datetime();
export const TripLocalDateSchema = LocalDateSchema;
export const TripLocalTimeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
export const TripIdSchema = Id26Schema;
export const TripIdParamsSchema = z.strictObject({ tripId: Id26Schema });
export const ProposalIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{16}$/);
export const RulesVersionIdSchema = z.string().regex(/^[0-9]{4}\.[0-9]{1,4}$/);
export const TravelRuleCodeSchema = z.enum(RULE_CODES);
/** ISO 3166-1 alpha-2 code or `GB-NIR`. Coverage is checked by the server against the rules version. */
export const CountryOrTerritorySchema = z.string().regex(/^([A-Z]{2}|GB-NIR)$/);
export const OriginCountrySchema = z.string().regex(/^[A-Z]{2}$/);

export const ITEM_STATUSES = [
  'pass',
  'action_needed',
  'fail',
  'cannot_determine',
  'not_required',
] as const;
export const ItemStatusSchema = z.enum(ITEM_STATUSES);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;
export const OVERALL_STATUSES = [
  'pass',
  'action_needed',
  'fail',
  'cannot_determine',
  'not_covered',
] as const;
export const OverallSchema = z.enum(OVERALL_STATUSES);
export type Overall = z.infer<typeof OverallSchema>;
export const CHECKLIST_ITEM_KINDS = [
  'species',
  'identification',
  'rabies_entry',
  'rabies_return',
  'passport',
  'echinococcus',
  'young',
  'count',
] as const;
export const ChecklistItemKindSchema = z.enum(CHECKLIST_ITEM_KINDS);
export type ChecklistItemKind = z.infer<typeof ChecklistItemKindSchema>;
export const ReasonKeySchema = z.string().regex(/^[a-z_]{1,40}$/);
export const CHECKLIST_ACTIONS = [
  'add_identification',
  'add_birth_date',
  'add_vaccination',
  'import_passport',
  'enter_valid_until',
  'add_passport',
  'record_treatment',
  'discuss_with_vet',
] as const;
export const ChecklistActionSchema = z.enum(CHECKLIST_ACTIONS);
export const DEADLINE_KINDS = [
  'window_start',
  'window_end',
  'vaccinate_by',
  'passport_before',
] as const;
export const PROPOSAL_KINDS = [
  'ech_window_opens',
  'ech_window_closes_soon',
  'vaccinate_by',
  'passport_before',
] as const;
export const TRIP_SERIES_KINDS = ['trip', 'trip_deadline'] as const;
export const TRIGGERS = ['create', 'update', 'view', 'pet_change', 'rules_published'] as const;
export const TRAVEL_PET_SPECIES = ['dog', 'cat', 'ferret'] as const;

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Trip name: sanitised (`sanitiseFeedbackText`: control and format characters removed, trimmed), then 1 to 80 code points
 * (`required`, `too_long`); a remaining line break or tab is `invalid_characters`.
 */
export const TripNameSchema = z
  .string()
  .transform(sanitiseFeedbackText)
  .pipe(
    z
      .string()
      .min(1, { error: 'required' })
      .refine((s) => countCodePoints(s) <= TL.nameMax, { error: 'too_long' })
      .refine((s) => !HAS_CONTROL.test(s), {
        error: 'invalid_characters',
        params: { code: 'invalid_characters' },
      }),
  );

const checkShape = {
  petIds: z.array(Id26Schema).min(1).max(TL.petsPerTrip),
  origin: OriginCountrySchema,
  destination: CountryOrTerritorySchema,
  directFromOrigin: z.boolean().optional(),
  entryDate: LocalDateSchema,
  entryTime: TripLocalTimeSchema.nullable().optional(),
  returnDate: LocalDateSchema.nullable().optional(),
};

const daysBetween = (from: string, to: string): number =>
  Math.round(
    DateTime.fromISO(to, { zone: 'utc' }).diff(DateTime.fromISO(from, { zone: 'utc' }), 'days')
      .days,
  );

interface TripDates {
  petIds: string[];
  entryDate: string;
  returnDate?: string | null | undefined;
}

/** Static refines: `duplicate_id`, `date_order`, `out_of_range` (stay above 365 days). */
function refineTravelInput(v: TripDates, ctx: Ctx): void {
  if (new Set(v.petIds).size !== v.petIds.length) fail(ctx, 'duplicate_id', ['petIds']);
  if (v.returnDate === undefined || v.returnDate === null) return;
  if (v.returnDate < v.entryDate) {
    fail(ctx, 'date_order', ['returnDate']);
  } else if (daysBetween(v.entryDate, v.returnDate) > TL.stayMaxDays) {
    fail(ctx, 'out_of_range', ['returnDate'], { max: TL.stayMaxDays });
  }
}

export const TravelCheckInputSchema = z.strictObject(checkShape).superRefine(refineTravelInput);
export type TravelCheckInput = z.infer<typeof TravelCheckInputSchema>;

export const TravelPlanInputSchema = z
  .strictObject({ ...checkShape, name: TripNameSchema })
  .superRefine(refineTravelInput);
export type TravelPlanInput = z.infer<typeof TravelPlanInputSchema>;

/**
 * Refines that need today's date in the destination zone (the server) or the profile zone (a client form):
 * `date_in_past` (entry before today) and `out_of_range` (entry after today + 24 months). Dates are `YYYY-MM-DD`.
 */
export function refineTravelDatesAgainstToday(
  v: { entryDate: string },
  today: string,
  ctx: Ctx,
): void {
  if (v.entryDate < today) {
    fail(ctx, 'date_in_past', ['entryDate']);
    return;
  }
  const last = DateTime.fromISO(today, { zone: 'utc' })
    .plus({ months: TL.horizonMonths })
    .toISODate();
  if (last !== null && v.entryDate > last) {
    fail(ctx, 'out_of_range', ['entryDate'], { maxMonths: TL.horizonMonths });
  }
}

export const TravelCoverageQuerySchema = z.strictObject({ date: LocalDateSchema.optional() });
export const TravelPlanListQuerySchema = z.strictObject({
  scope: z.enum(['upcoming', 'past']).default('upcoming'),
  cursor: z.string().max(512).optional(),
});
export const TravelPlanGetQuerySchema = z.strictObject({ lang: z.enum(['fr', 'en']).optional() });
/** `before`: an instant with an offset (CR-10). */
export const TravelResultsQuerySchema = z.strictObject({ before: OffsetInstantSchema.optional() });

export const DeadlineRemindersRequestSchema = z.strictObject({
  proposalIds: z
    .array(ProposalIdSchema)
    .min(1)
    .max(TL.proposalIdsMax)
    .refine((a) => new Set(a).size === a.length, {
      error: 'duplicate_id',
      params: { code: 'duplicate_id' },
    }),
});
export type DeadlineRemindersRequest = z.infer<typeof DeadlineRemindersRequestSchema>;

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

export const LinkSchema = z.strictObject({ label: z.string(), url: z.url() });
export type TravelLink = z.infer<typeof LinkSchema>;

export const RulesSummarySchema = z.strictObject({
  packId: z.string(),
  version: RulesVersionIdSchema,
  selection: z.enum(['effective', 'current_fallback']),
  effectiveFrom: LocalDateSchema,
  lastVerifiedOn: LocalDateSchema.nullable(),
  stale: z.boolean(),
  staleRules: z.array(TravelRuleCodeSchema),
});
export type RulesSummary = z.infer<typeof RulesSummarySchema>;

export const TravelCoverageAvailableSchema = z.strictObject({
  status: z.literal('available'),
  rules: RulesSummarySchema,
  origins: z.array(CountryOrTerritorySchema),
  destinations: z.array(
    z.strictObject({
      code: CountryOrTerritorySchema,
      zone: z.string(),
      echinococcus: z.boolean(),
      nationalNotes: z.number().int().min(0),
    }),
  ),
  echinococcusSpecies: z.array(z.enum(TRAVEL_PET_SPECIES)),
  maxAnimals: z.number().int().min(1),
  notCoveredLink: LinkSchema,
});
export const RulesUnavailableSchema = z.strictObject({ status: z.literal('rules_unavailable') });
export const TravelCoverageSchema = z.discriminatedUnion('status', [
  TravelCoverageAvailableSchema,
  RulesUnavailableSchema,
]);
export type TravelCoverage = z.infer<typeof TravelCoverageSchema>;

// ---------------------------------------------------------------------------
// Checklist and results
// ---------------------------------------------------------------------------

export const ItemRuleSchema = z.strictObject({
  code: TravelRuleCodeSchema,
  version: RulesVersionIdSchema,
  lastVerifiedOn: LocalDateSchema.nullable(),
  stale: z.boolean(),
  citations: z.array(z.string()),
  links: z.array(LinkSchema),
});

export const DeadlineSchema = z.strictObject({
  kind: z.enum(DEADLINE_KINDS),
  at: UtcInstantSchema.optional(),
  date: LocalDateSchema.optional(),
});

export const ChecklistItemSchema = z.strictObject({
  item: ChecklistItemKindSchema,
  ruleCode: TravelRuleCodeSchema,
  status: ItemStatusSchema,
  reasonKey: ReasonKeySchema,
  params: z.record(z.string(), z.union([z.string().max(40), z.number(), z.boolean()])),
  deadlines: z.array(DeadlineSchema),
  actions: z.array(ChecklistActionSchema),
  warning: z.enum(['rabies_expires_during_stay']).optional(),
  rule: ItemRuleSchema.optional(),
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const PetResultSchema = z.strictObject({
  petId: Id26Schema,
  overall: OverallSchema,
  items: z.array(ChecklistItemSchema),
  nationalNoteIds: z.array(z.string()).optional(),
});
export type PetResult = z.infer<typeof PetResultSchema>;

export const NationalNoteSchema = z.strictObject({
  noteId: z.string(),
  destination: CountryOrTerritorySchema,
  text: z.string(),
  legalBasis: z.string(),
  link: LinkSchema.optional(),
});

export const TravelCheckResultSchema = z.strictObject({
  evaluatedAt: UtcInstantSchema,
  overall: OverallSchema,
  reason: z.literal('rules_unavailable').nullable(),
  entry: z
    .strictObject({ at: UtcInstantSchema, localDate: LocalDateSchema, zone: z.string() })
    .nullable(),
  rules: RulesSummarySchema.nullable(),
  tripItems: z.array(ChecklistItemSchema),
  pets: z.array(PetResultSchema).max(TL.petsPerTrip),
  nationalNotes: z.array(NationalNoteSchema),
  notCoveredLink: LinkSchema.nullable(),
});
export type TravelCheckResult = z.infer<typeof TravelCheckResultSchema>;

export const StoredCheckResultSchema = TravelCheckResultSchema.extend({
  trigger: z.enum(TRIGGERS),
  resultHash: z.string().regex(/^[0-9a-f]{64}$/),
  engineVersion: z.string(),
});
export type StoredCheckResult = z.infer<typeof StoredCheckResultSchema>;

export const TravelResultsListSchema = z.strictObject({
  items: z.array(StoredCheckResultSchema).max(TL.resultsKept),
});

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

export const LatestSummarySchema = z.strictObject({
  evaluatedAt: UtcInstantSchema,
  overall: OverallSchema,
  reason: z.literal('rules_unavailable').nullable().optional(),
  rulesVersion: RulesVersionIdSchema.nullable(),
  stale: z.boolean(),
  petOverall: z.record(z.string(), OverallSchema).optional(),
});
export type LatestSummary = z.infer<typeof LatestSummarySchema>;

export const TravelPlanSummarySchema = z.strictObject({
  tripId: Id26Schema,
  name: z.string(),
  petIds: z.array(Id26Schema),
  origin: z.string(),
  destination: CountryOrTerritorySchema,
  directFromOrigin: z.boolean().optional(),
  entryDate: LocalDateSchema,
  entryTime: TripLocalTimeSchema.nullable(),
  entryZone: z.string(),
  entryAt: UtcInstantSchema,
  returnDate: LocalDateSchema.nullable(),
  past: z.boolean().optional(),
  latest: LatestSummarySchema,
  version: z.number().int().min(1),
});
export type TravelPlanSummary = z.infer<typeof TravelPlanSummarySchema>;

export const TravelPlanListSchema = z.strictObject({
  items: z.array(TravelPlanSummarySchema).max(TL.listPageSize),
  nextCursor: z.string().nullable(),
});
export type TravelPlanList = z.infer<typeof TravelPlanListSchema>;

export const DeadlineProposalSchema = z.strictObject({
  proposalId: ProposalIdSchema,
  kind: z.enum(PROPOSAL_KINDS),
  petId: Id26Schema,
  title: z.string().max(120),
  dueDate: LocalDateSchema,
  dueTime: TripLocalTimeSchema.nullable(),
  at: UtcInstantSchema.optional(),
  leadDays: z.array(z.number().int().min(0).max(60)),
  created: z.boolean(),
  seriesId: Id26Schema.optional(),
});
export type DeadlineProposal = z.infer<typeof DeadlineProposalSchema>;

export const TripReminderRefSchema = z.strictObject({
  seriesId: Id26Schema,
  petId: Id26Schema,
  kind: z.enum(TRIP_SERIES_KINDS),
  proposalId: ProposalIdSchema.optional(),
  dueDate: LocalDateSchema,
  dueTime: TripLocalTimeSchema.nullable().optional(),
  state: z.string().optional(),
  matchesChecklist: z.boolean().optional(),
});
export type TripReminderRef = z.infer<typeof TripReminderRefSchema>;

export const DeadlineRemindersResponseSchema = z.strictObject({
  created: z.array(TripReminderRefSchema),
  existing: z.array(TripReminderRefSchema),
  proposals: z.array(DeadlineProposalSchema),
});

export const TravelPlanViewSchema = TravelPlanSummarySchema.extend({
  result: TravelCheckResultSchema,
  deadlineProposals: z.array(DeadlineProposalSchema).max(TL.proposalsMax),
  reminders: z.array(TripReminderRefSchema),
  defaultReminder: z
    .strictObject({
      seriesId: Id26Schema,
      petId: Id26Schema,
      matchesEntry: z.boolean(),
      deleted: z.boolean(),
    })
    .optional(),
  pets: z.array(
    z.strictObject({
      petId: Id26Schema,
      name: z.string(),
      species: z.enum(TRAVEL_PET_SPECIES),
      status: z.enum(['active', 'archived']),
    }),
  ),
});
export type TravelPlanView = z.infer<typeof TravelPlanViewSchema>;

// ---------------------------------------------------------------------------
// Notification
// ---------------------------------------------------------------------------

/** `params` of a `trip_result_changed` notification (codes only, CL-16). */
export const TripResultChangedParamsSchema = z.strictObject({
  tripId: Id26Schema,
  destination: CountryOrTerritorySchema,
  from: OverallSchema,
  to: OverallSchema,
  reasonItem: ChecklistItemKindSchema.optional(),
  reasonKey: ReasonKeySchema.optional(),
});
export type TripResultChangedParams = z.infer<typeof TripResultChangedParamsSchema>;
