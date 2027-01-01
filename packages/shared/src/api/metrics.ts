// Operations metrics read (011) [FR-206] [NFR-021]. Mirrors components.schemas of
// specs/011-launch-readiness/contracts/openapi.yaml (MetricsResponse and parts, CL-15). No personal data field.
import { z } from 'zod';
import { GOAL_IDS } from '../metrics/catalogue.ts';
import { InstantSchema, YearMonthSchema } from './pets.ts';

export const MetricsQuerySchema = z.strictObject({ month: YearMonthSchema.optional() });
export type MetricsQuery = z.infer<typeof MetricsQuerySchema>;

export const METRIC_REASONS = ['not_collected', 'email_disabled', 'collection_disabled'] as const;
export const MetricReasonSchema = z.enum(METRIC_REASONS);
export const RATIO_REASONS = [...METRIC_REASONS, 'window_not_complete'] as const;
export const RatioReasonSchema = z.enum(RATIO_REASONS);

export const MetricValueSchema = z.strictObject({
  value: z.number().nullable(),
  reason: MetricReasonSchema.optional(),
});
export const RatioSchema = z.strictObject({
  numerator: z.number().nullable(),
  denominator: z.number().nullable(),
  value: z.number().min(0).max(1).nullable(),
  reason: RatioReasonSchema.optional(),
});
export const DurationPercentileSchema = z.strictObject({
  upperBoundSeconds: z.number().int().nullable(),
  overMax: z.boolean().optional(),
});
export const SpeciesCountsSchema = z.strictObject({
  dog: MetricValueSchema,
  cat: MetricValueSchema,
  ferret: MetricValueSchema,
});

export const MonthMetricsSchema = z.strictObject({
  month: YearMonthSchema,
  signups: MetricValueSchema,
  verifiedUsers: MetricValueSchema,
  monthlyActiveUsers: MetricValueSchema,
  petsCreated: SpeciesCountsSchema,
  imports: z.strictObject({
    submitted: MetricValueSchema,
    ready: MetricValueSchema,
    failed: MetricValueSchema,
    confirmed: MetricValueSchema,
    successRate: RatioSchema,
    failureRate: RatioSchema,
    medianSeconds: DurationPercentileSchema,
    p95Seconds: DurationPercentileSchema,
  }),
  fieldEditRate: RatioSchema,
  remindersSent: z.strictObject({ inapp: MetricValueSchema, email: MetricValueSchema }),
  email: z.strictObject({
    sent: MetricValueSchema,
    bounces: MetricValueSchema,
    complaints: MetricValueSchema,
    bounceRate: RatioSchema,
    complaintRate: RatioSchema,
  }),
  exportRequests: MetricValueSchema,
  deletionRequests: MetricValueSchema,
  travelChecks: z.strictObject({
    quick: MetricValueSchema,
    trip: MetricValueSchema,
    total: MetricValueSchema,
  }),
});
export type MonthMetrics = z.infer<typeof MonthMetricsSchema>;

export const StockMetricsSchema = z.strictObject({
  since: InstantSchema.nullable(),
  verifiedUsers: MetricValueSchema,
  pets: SpeciesCountsSchema,
  usersWithTrip: MetricValueSchema,
});
export type StockMetrics = z.infer<typeof StockMetricsSchema>;

export const GoalSchema = z.strictObject({
  id: z.enum(GOAL_IDS),
  kind: z.enum(['ratio', 'count', 'trend']),
  month: YearMonthSchema.optional(),
  ratio: RatioSchema.optional(),
  count: MetricValueSchema.optional(),
  trend: z
    .strictObject({
      current: z.number().nullable().optional(),
      previous: z.number().nullable().optional(),
    })
    .optional(),
  target: z.strictObject({ comparator: z.enum(['gte', 'lte', 'eq']), value: z.number() }),
  status: z.enum(['met', 'not_met', 'not_enough_data']),
  structural: z.literal(0).optional(),
});
export type Goal = z.infer<typeof GoalSchema>;

export const MetricsBenchmarkSchema = z.strictObject({
  modelId: z.string(),
  reportRef: z.string(),
  passedOn: z.iso.date(),
  synthetic: z.boolean(),
});

export const MetricsResponseSchema = z.strictObject({
  month: YearMonthSchema,
  previousMonth: YearMonthSchema,
  collectedFrom: InstantSchema.nullable(),
  collection: z.enum(['enabled', 'disabled']),
  current: MonthMetricsSchema,
  previous: MonthMetricsSchema,
  stock: StockMetricsSchema,
  aiSpend: z.strictObject({
    month: YearMonthSchema,
    spentUsd: z.number().min(0),
    capUsd: z.number().min(0),
    ratio: z.number().nullable(),
  }),
  goals: z.array(GoalSchema).length(8),
  benchmark: MetricsBenchmarkSchema.nullable(),
});
export type MetricsResponse = z.infer<typeof MetricsResponseSchema>;
