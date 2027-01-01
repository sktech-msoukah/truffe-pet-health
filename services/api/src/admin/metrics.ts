// Admin operations metrics [US-070] [FR-206] [NFR-021] (spec 011 CL-13 to CL-18, data-model §3.1, plan D9).
//   GET /v1/admin/metrics?month=YYYY-MM   staff: support, rules-editor, admin (read only, MFA by the staff guard)
// Reads 2 `Query METRICS#<month>` (AP-43) + `Query METRICS#ALL` (AP-89) + `GetItem METRICS#META/COLLECTION` (AP-90), the
// live AI spend gauge of 008 and the AI configuration (cap, benchmark record). No write, no audit entry (no personal
// data); the access is logged `MetricsViewed { role }`. The response holds aggregates only.
import { QueryCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { microToUsd } from '@truffe-pet-health/shared/ai/config';
import {
  MetricsQuerySchema,
  MetricsResponseSchema,
  MetricsBenchmarkSchema,
  type Goal,
  type MetricsQuery,
  type MetricsResponse,
  type MonthMetrics,
  type StockMetrics,
} from '@truffe-pet-health/shared/api/metrics';
import {
  GOAL_DEFINITIONS,
  GOAL_IDS,
  IMPORT_SECONDS_BUCKETS,
  countGoalStatus,
  goalStatus,
  percentileFromHistogram,
  ratio as computeRatio,
  type GoalId,
  type ImportSecondsBucket,
} from '@truffe-pet-health/shared/metrics/catalogue';
import { keys, pk } from '@truffe-pet-health/shared/model/keys';
import { readAiRuntimeConfig } from '../ai-config/read.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ValidationError } from '../platform/errors.ts';
import { ok, parseResponseBody } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import { readSpend } from './ai-config.ts';

export const metricsRouteOptions = {
  staff: { roles: ['support', 'rules-editor', 'admin'] as const },
};

/** The contract allows the current month and the 12 months before it. */
export const METRICS_MONTHS_BACK = 12;
const DAY_MS = 86_400_000;

type Reason = 'not_collected' | 'email_disabled' | 'collection_disabled';
type RatioReason = Reason | 'window_not_complete';
interface Value {
  value: number | null;
  reason?: Reason;
}
interface Ratio {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  reason?: RatioReason;
}

/** `yyyy-mm` shifted by `delta` months. */
export const shiftMonth = (month: string, delta: number): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
};

/** First instant (ms) of the month after `month`. */
const monthEndMs = (month: string): number =>
  Date.parse(`${shiftMonth(month, 1)}-01T00:00:00.000Z`);

/** Counters of one partition by sort key (`<metric>#<dimension>`). */
type Counters = Map<string, number>;

async function readPartition(partition: string): Promise<Counters> {
  const counters: Counters = new Map();
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': partition },
        ProjectionExpression: 'SK, #v',
        ExpressionAttributeNames: { '#v': 'value' },
        ConsistentRead: false,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const raw of out.Items ?? []) {
      const item: Record<string, unknown> = raw;
      if (typeof item.SK === 'string' && typeof item.value === 'number') {
        counters.set(item.SK, Math.max(0, item.value));
      }
    }
    startKey = out.LastEvaluatedKey;
  } while (startKey !== undefined);
  return counters;
}

async function readCollectedFrom(): Promise<string | null> {
  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: keys.metricsCollection() }),
  );
  const v: unknown = out.Item?.collectedFrom;
  return typeof v === 'string' ? v : null;
}

interface Ctx {
  /** `null` reason = the month (or stock) was collected. */
  unavailable: Reason | null;
  emailEnabled: boolean;
  counters: Counters;
}

/** A counter: `null` + reason when not collected, 0 when collected and absent. */
const val = (ctx: Ctx, name: string, dim = '_'): Value =>
  ctx.unavailable !== null
    ? { value: null, reason: ctx.unavailable }
    : { value: ctx.counters.get(`${name}#${dim}`) ?? 0 };

const emailVal = (ctx: Ctx, name: string, dim = '_'): Value =>
  !ctx.emailEnabled ? { value: null, reason: 'email_disabled' } : val(ctx, name, dim);

const numOf = (v: Value): number | null => v.value;

/** A ratio of two counters; value clamped to [0, 1] (dev residue of data-model §3 F-13). */
const toRatio = (
  numerator: number | null,
  denominator: number | null,
  reason?: RatioReason,
): Ratio => {
  const n =
    numerator === null || denominator === null
      ? numerator
      : Math.min(Math.max(0, numerator), Math.max(0, denominator));
  const r = computeRatio(n, denominator);
  return { ...r, ...(reason !== undefined && { reason }) };
};

const ratioOf = (ctx: Ctx, numerator: Value, denominator: Value, emailMetric = false): Ratio => {
  if (emailMetric && !ctx.emailEnabled) return toRatio(null, null, 'email_disabled');
  if (ctx.unavailable !== null) return toRatio(null, null, ctx.unavailable);
  return toRatio(numerator.value, denominator.value);
};

const minus = (a: Value, b: Value): Value =>
  a.value === null || b.value === null
    ? { ...a, value: null }
    : { value: Math.max(0, a.value - b.value) };

const plus = (...values: Value[]): Value => {
  const missing = values.find((v) => v.value === null);
  return missing !== undefined
    ? { value: null, ...(missing.reason !== undefined && { reason: missing.reason }) }
    : { value: values.reduce((s, v) => s + (v.value ?? 0), 0) };
};

const speciesCounts = (ctx: Ctx, name: string) => ({
  dog: val(ctx, name, 'dog'),
  cat: val(ctx, name, 'cat'),
  ferret: val(ctx, name, 'ferret'),
});

const percentile = (ctx: Ctx, p: number) => {
  if (ctx.unavailable !== null) return { upperBoundSeconds: null };
  const counts: Partial<Record<ImportSecondsBucket, number>> = {};
  for (const b of IMPORT_SECONDS_BUCKETS)
    counts[b.dim] = ctx.counters.get(`importSeconds#${b.dim}`) ?? 0;
  const r = percentileFromHistogram(counts, p);
  return { upperBoundSeconds: r.upperBoundSeconds, ...(r.overMax && { overMax: true }) };
};

const monthMetrics = (month: string, ctx: Ctx): MonthMetrics => {
  const ready = val(ctx, 'importsReady');
  const failed = val(ctx, 'importsFailed');
  const sent = emailVal(ctx, 'emailsSent');
  const bounces = emailVal(ctx, 'emailSuppressed', 'bounce');
  const quick = val(ctx, 'travelChecks', 'quick');
  const trip = val(ctx, 'travelChecks', 'trip');
  const finished = plus(ready, failed);
  return {
    month,
    signups: val(ctx, 'signups'),
    verifiedUsers: val(ctx, 'verified'),
    monthlyActiveUsers: val(ctx, 'mau'),
    petsCreated: speciesCounts(ctx, 'petsCreated'),
    imports: {
      submitted: val(ctx, 'importsSubmitted'),
      ready,
      failed,
      confirmed: val(ctx, 'importsConfirmed'),
      successRate: ratioOf(ctx, ready, finished),
      failureRate: ratioOf(ctx, failed, finished),
      medianSeconds: percentile(ctx, 0.5),
      p95Seconds: percentile(ctx, 0.95),
    },
    fieldEditRate: ratioOf(ctx, val(ctx, 'fieldsEdited'), val(ctx, 'fieldsFound')),
    remindersSent: {
      inapp: val(ctx, 'remindersSent', 'inapp'),
      email: emailVal(ctx, 'remindersSent', 'email'),
    },
    email: {
      sent,
      bounces,
      complaints: emailVal(ctx, 'emailSuppressed', 'complaint'),
      bounceRate: ratioOf(ctx, bounces, sent, true),
      complaintRate: ratioOf(ctx, emailVal(ctx, 'emailSuppressed', 'complaint'), sent, true),
    },
    exportRequests: val(ctx, 'exportRequests'),
    deletionRequests: val(ctx, 'deletionRequests'),
    travelChecks: { quick, trip, total: plus(quick, trip) },
  };
};

const stockMetrics = (collectedFrom: string | null, ctx: Ctx): StockMetrics => ({
  since: collectedFrom,
  verifiedUsers: val(ctx, 'verifiedUsers'),
  pets: {
    dog: val(ctx, 'pets', 'dog'),
    cat: val(ctx, 'pets', 'cat'),
    ferret: val(ctx, 'pets', 'ferret'),
  },
  usersWithTrip: val(ctx, 'usersWithTrip'),
});

interface GoalInput {
  month: string;
  now: number;
  cur: Ctx;
  prev: Ctx;
  stock: Ctx;
}

/** Goals G1 to G8 (data-model §3.1). Windows: G4 needs month end + 7 days, G6 day 37 after the last verified day. */
const goalsOf = ({ month, now, cur, prev, stock }: GoalInput): Goal[] => {
  const end = monthEndMs(month);
  const windows: Record<GoalId, boolean> = {
    G1: true,
    G2: true,
    G3: true,
    G4: now >= end + 7 * DAY_MS,
    G5: true,
    G6: now >= end - DAY_MS + 37 * DAY_MS,
    G7: true,
    G8: true,
  };
  const build = (goal: GoalId, r: Ratio, extra: Partial<Goal> = {}): Goal => {
    const def = GOAL_DEFINITIONS[goal];
    const windowComplete = windows[goal];
    const blocked = r.reason !== undefined;
    const ratio: Ratio =
      !windowComplete && !blocked ? { ...r, value: null, reason: 'window_not_complete' } : r;
    return {
      id: goal,
      kind: def.kind,
      ratio,
      target: def.target,
      status: goalStatus({
        goal,
        value: blocked || !windowComplete ? null : r.value,
        denominator: r.denominator,
        windowComplete,
      }),
      ...extra,
    };
  };
  const g7 = val(cur, 'g7Unconfirmed');
  const quickTotal = (c: Ctx): number | null =>
    numOf(plus(val(c, 'travelChecks', 'quick'), val(c, 'travelChecks', 'trip')));
  const sent = emailVal(cur, 'emailsSent');
  const found = val(cur, 'fieldsFound');
  const verified = val(cur, 'verified');
  const goals: Goal[] = [
    build('G1', ratioOf(cur, val(cur, 'g1Activated', month), verified), { month }),
    build('G2', ratioOf(cur, val(cur, 'g2Users'), val(cur, 'mau')), { month }),
    build('G3', ratioOf(cur, minus(found, val(cur, 'fieldsEdited')), found), { month }),
    build('G4', ratioOf(cur, val(cur, 'g4Resolved7', month), val(cur, 'g4Due', month)), { month }),
    build('G5', ratioOf(stock, val(stock, 'usersWithTrip'), val(stock, 'verifiedUsers')), {
      trend: { current: quickTotal(cur), previous: quickTotal(prev) },
    }),
    build('G6', ratioOf(cur, val(cur, 'g6Retained', month), verified), { month }),
    {
      id: 'G7',
      kind: 'count',
      month,
      count: g7,
      target: GOAL_DEFINITIONS.G7.target,
      status: countGoalStatus('G7', g7.value),
      structural: 0,
    },
    build('G8', ratioOf(cur, minus(sent, emailVal(cur, 'emailSuppressed', 'bounce')), sent, true), {
      month,
    }),
  ];
  return GOAL_IDS.map((id) => goals.find((g) => g.id === id)!);
};

const emailEnabled = (): boolean => (process.env.MESSAGING_FROM_EMAIL_PARAM ?? '') !== '';
const collectionEnabled = (): boolean => process.env.METRICS_AGGREGATOR_ENABLED !== 'false';

const unavailableFor = (
  month: string | null,
  collectedFrom: string | null,
  enabled: boolean,
): Reason | null => {
  if (collectedFrom === null) return enabled ? 'not_collected' : 'collection_disabled';
  return month !== null && month < collectedFrom.slice(0, 7) ? 'not_collected' : null;
};

/** The requested month must be the current UTC month or one of the 12 before it. */
export const resolveMonth = (query: MetricsQuery, now: Date): string => {
  const current = now.toISOString().slice(0, 7);
  const month = query.month ?? current;
  if (month > current || month < shiftMonth(current, -METRICS_MONTHS_BACK)) {
    throw new ValidationError({
      details: { issues: [{ path: 'query.month', code: 'out_of_range' }] },
    });
  }
  return month;
};

/** Builds the response for `month` (pure apart from the reads). */
export async function buildMetrics(month: string, now: Date): Promise<MetricsResponse> {
  const previousMonth = shiftMonth(month, -1);
  const [curItems, prevItems, stockItems, collectedFrom, config, spend] = await Promise.all([
    readPartition(pk.metrics(month)),
    readPartition(pk.metrics(previousMonth)),
    readPartition('METRICS#ALL'),
    readCollectedFrom(),
    readAiRuntimeConfig({ consistent: false }),
    readSpend(now.toISOString().slice(0, 7)),
  ]);
  const enabled = collectionEnabled();
  const email = emailEnabled();
  const ctxOf = (m: string | null, counters: Counters): Ctx => ({
    unavailable: unavailableFor(m, collectedFrom, enabled),
    emailEnabled: email,
    counters,
  });
  const cur = ctxOf(month, curItems);
  const prev = ctxOf(previousMonth, prevItems);
  const stock = ctxOf(null, stockItems);
  const capMicro = config.spendCapMicroUsd;
  const active = config.allowedModels.find((m) => m.modelId === config.effectiveModelId);
  const benchmark =
    active?.benchmark === undefined
      ? null
      : (MetricsBenchmarkSchema.safeParse({ modelId: active.modelId, ...active.benchmark }).data ??
        null);
  return parseResponseBody(MetricsResponseSchema, {
    month,
    previousMonth,
    collectedFrom,
    collection: enabled ? 'enabled' : 'disabled',
    current: monthMetrics(month, cur),
    previous: monthMetrics(previousMonth, prev),
    stock: stockMetrics(collectedFrom, stock),
    aiSpend: {
      month: now.toISOString().slice(0, 7),
      spentUsd: microToUsd(spend.spent),
      capUsd: microToUsd(capMicro),
      ratio: capMicro > 0 ? Math.round((spend.spent / capMicro) * 1000) / 1000 : null,
    },
    goals: goalsOf({ month, now: now.getTime(), cur, prev, stock }),
    benchmark,
  });
}

const roleOf = (roles: readonly string[]): string =>
  ['admin', 'rules-editor', 'support'].find((r) => roles.includes(r)) ?? 'unknown';

/** GET /v1/admin/metrics. */
export const getAdminMetrics = route<undefined, MetricsQuery, undefined>(
  {
    ...metricsRouteOptions,
    schemas: { query: MetricsQuerySchema },
    rateLimit: [{ scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub', ...ACCOUNT_LIMITS.adminRead }],
  },
  async (req) => {
    const now = new Date();
    const month = resolveMonth(req.query, now);
    const body = await buildMetrics(month, now);
    logger.info('MetricsViewed', {
      event: 'MetricsViewed',
      role: roleOf(req.context.staffRoles ?? []),
    });
    return ok(body, { correlationId: req.correlationId });
  },
);
