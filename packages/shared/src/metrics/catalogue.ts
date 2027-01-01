// Metric catalogue, goals G1 to G8 and pure helpers (011, CL-13, CL-14, data-model §3) [FR-206] [NFR-021].
// Single source for the aggregator, the admin read and the back office page. No id or text is ever a key.

export const METRIC_SPECIES = ['dog', 'cat', 'ferret'] as const;
export const METRIC_OUTCOMES = ['inapp', 'email'] as const;
export const METRIC_SUPPRESSION_REASONS = ['bounce', 'complaint'] as const;
export const METRIC_TRAVEL_KINDS = ['quick', 'trip'] as const;

/** Histogram buckets of `importSeconds`, upper bound in seconds (`null` = more than 600 s). */
export const IMPORT_SECONDS_BUCKETS = [
  { dim: 'le15', upper: 15 },
  { dim: 'le30', upper: 30 },
  { dim: 'le45', upper: 45 },
  { dim: 'le60', upper: 60 },
  { dim: 'le90', upper: 90 },
  { dim: 'le120', upper: 120 },
  { dim: 'le180', upper: 180 },
  { dim: 'le300', upper: 300 },
  { dim: 'le600', upper: 600 },
  { dim: 'gt600', upper: null },
] as const;
export type ImportSecondsBucket = (typeof IMPORT_SECONDS_BUCKETS)[number]['dim'];
export const IMPORT_SECONDS_DIMS = IMPORT_SECONDS_BUCKETS.map((b) => b.dim) as [
  ImportSecondsBucket,
  ...ImportSecondsBucket[],
];

/** Bucket of a duration in seconds. */
export function importSecondsBucket(seconds: number): ImportSecondsBucket {
  const s = Math.max(0, seconds);
  for (const b of IMPORT_SECONDS_BUCKETS) {
    if (b.upper !== null && s <= b.upper) return b.dim;
  }
  return 'gt600';
}

/** `none` = dimension `_`; `cohort` and `dueMonth` = `yyyy-mm`, written in that month's partition. */
export type MetricDimension =
  'none' | 'species' | 'outcome' | 'reason' | 'bucket' | 'cohort' | 'dueMonth' | 'travelKind';
/** `month` = `METRICS#<yyyy-mm>`, `stock` = `METRICS#ALL`. */
export type MetricScope = 'month' | 'stock';

export interface MetricDefinition {
  scope: MetricScope;
  dimension: MetricDimension;
}

export const METRIC_CATALOGUE = {
  signups: { scope: 'month', dimension: 'none' },
  verified: { scope: 'month', dimension: 'none' },
  verifiedUsers: { scope: 'stock', dimension: 'none' },
  mau: { scope: 'month', dimension: 'none' },
  petsCreated: { scope: 'month', dimension: 'species' },
  pets: { scope: 'stock', dimension: 'species' },
  importsSubmitted: { scope: 'month', dimension: 'none' },
  importsReady: { scope: 'month', dimension: 'none' },
  importsFailed: { scope: 'month', dimension: 'none' },
  importsConfirmed: { scope: 'month', dimension: 'none' },
  importSeconds: { scope: 'month', dimension: 'bucket' },
  fieldsFound: { scope: 'month', dimension: 'none' },
  fieldsEdited: { scope: 'month', dimension: 'none' },
  remindersSent: { scope: 'month', dimension: 'outcome' },
  emailsSent: { scope: 'month', dimension: 'none' },
  emailSuppressed: { scope: 'month', dimension: 'reason' },
  exportRequests: { scope: 'month', dimension: 'none' },
  deletionRequests: { scope: 'month', dimension: 'none' },
  travelChecks: { scope: 'month', dimension: 'travelKind' },
  usersWithTrip: { scope: 'stock', dimension: 'none' },
  firstPetUsers: { scope: 'stock', dimension: 'none' },
  g1Activated: { scope: 'month', dimension: 'cohort' },
  g2Users: { scope: 'month', dimension: 'none' },
  g4Due: { scope: 'month', dimension: 'dueMonth' },
  g4Resolved7: { scope: 'month', dimension: 'dueMonth' },
  g6Retained: { scope: 'month', dimension: 'cohort' },
  g7Unconfirmed: { scope: 'month', dimension: 'none' },
} as const satisfies Record<string, MetricDefinition>;
export type MetricName = keyof typeof METRIC_CATALOGUE;
export const METRIC_NAMES = Object.keys(METRIC_CATALOGUE) as MetricName[];

const MONTH_DIM_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

const DIMENSION_VALUES: Record<MetricDimension, readonly string[] | RegExp> = {
  none: ['_'],
  species: METRIC_SPECIES,
  outcome: METRIC_OUTCOMES,
  reason: METRIC_SUPPRESSION_REASONS,
  bucket: IMPORT_SECONDS_DIMS,
  cohort: MONTH_DIM_RE,
  dueMonth: MONTH_DIM_RE,
  travelKind: METRIC_TRAVEL_KINDS,
};

export function isMetricName(name: string): name is MetricName {
  return Object.hasOwn(METRIC_CATALOGUE, name);
}

/** True when `dimension` is allowed for `name` (`_` when none). Anything else is skipped and logged `MetricUnknown`. */
export function isValidMetricDimension(name: string, dimension: string): boolean {
  if (!isMetricName(name)) return false;
  const allowed = DIMENSION_VALUES[METRIC_CATALOGUE[name].dimension];
  return allowed instanceof RegExp ? allowed.test(dimension) : allowed.includes(dimension);
}

// ---------------------------------------------------------------------------
// Ratios, percentiles
// ---------------------------------------------------------------------------

export interface RatioValue {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
}

/** numerator / denominator in [0, 1]; `value` is null when the denominator is 0 or either is null. */
export function ratio(numerator: number | null, denominator: number | null): RatioValue {
  if (numerator === null || denominator === null || denominator <= 0) {
    return { numerator, denominator, value: null };
  }
  return { numerator, denominator, value: Math.round((numerator / denominator) * 1000) / 1000 };
}

export interface DurationPercentileValue {
  upperBoundSeconds: number | null;
  overMax: boolean;
}

/**
 * Percentile (p in (0, 1]) from the histogram counts by bucket dimension: the upper bound of the bucket holding
 * the ceil(p * total)-th observation. `overMax` is true when it falls in `gt600`; no data gives `null`.
 */
export function percentileFromHistogram(
  counts: Partial<Record<ImportSecondsBucket, number>>,
  p: number,
): DurationPercentileValue {
  const total = IMPORT_SECONDS_BUCKETS.reduce((s, b) => s + Math.max(0, counts[b.dim] ?? 0), 0);
  if (total <= 0) return { upperBoundSeconds: null, overMax: false };
  const rank = Math.max(1, Math.ceil(Math.min(1, Math.max(0, p)) * total));
  let cumulative = 0;
  for (const b of IMPORT_SECONDS_BUCKETS) {
    cumulative += Math.max(0, counts[b.dim] ?? 0);
    if (cumulative >= rank) return { upperBoundSeconds: b.upper, overMax: b.upper === null };
  }
  return { upperBoundSeconds: null, overMax: true };
}

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

export const GOAL_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'] as const;
export type GoalId = (typeof GOAL_IDS)[number];
export type GoalKind = 'ratio' | 'count' | 'trend';
export type GoalComparator = 'gte' | 'lte' | 'eq';
export type GoalStatus = 'met' | 'not_met' | 'not_enough_data';

export interface GoalDefinition {
  kind: GoalKind;
  target: { comparator: GoalComparator; value: number };
}

/** Targets of CL-14 (example of the contract). */
export const GOAL_DEFINITIONS: Record<GoalId, GoalDefinition> = {
  G1: { kind: 'ratio', target: { comparator: 'gte', value: 0.6 } },
  G2: { kind: 'ratio', target: { comparator: 'gte', value: 0.4 } },
  G3: { kind: 'ratio', target: { comparator: 'gte', value: 0.85 } },
  G4: { kind: 'ratio', target: { comparator: 'gte', value: 0.7 } },
  G5: { kind: 'ratio', target: { comparator: 'gte', value: 0.2 } },
  G6: { kind: 'ratio', target: { comparator: 'gte', value: 0.3 } },
  G7: { kind: 'count', target: { comparator: 'eq', value: 0 } },
  G8: { kind: 'ratio', target: { comparator: 'gte', value: 0.98 } },
};

/** Minimum denominator for a ratio goal to be judged. */
export const GOAL_MIN_DENOMINATOR = 10;

export function meetsTarget(value: number, target: GoalDefinition['target']): boolean {
  switch (target.comparator) {
    case 'gte':
      return value >= target.value;
    case 'lte':
      return value <= target.value;
    case 'eq':
      return value === target.value;
  }
}

/**
 * Status of a ratio goal: `not_enough_data` when the value is missing, the denominator is below 10 or the
 * window is incomplete.
 */
export function goalStatus(input: {
  goal: GoalId;
  value: number | null;
  denominator: number | null;
  windowComplete: boolean;
}): GoalStatus {
  const { value, denominator } = input;
  if (
    !input.windowComplete ||
    value === null ||
    denominator === null ||
    denominator < GOAL_MIN_DENOMINATOR
  ) {
    return 'not_enough_data';
  }
  return meetsTarget(value, GOAL_DEFINITIONS[input.goal].target) ? 'met' : 'not_met';
}

/** Status of a count goal (G7): a null count is `not_enough_data`, no denominator rule. */
export function countGoalStatus(goal: GoalId, count: number | null): GoalStatus {
  if (count === null) return 'not_enough_data';
  return meetsTarget(count, GOAL_DEFINITIONS[goal].target) ? 'met' : 'not_met';
}
