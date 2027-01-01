// Admin AI configuration [US-067] [FR-196] [FR-197] [FR-198] [FR-194] (spec 008 CL-11, plan D4).
//   GET /v1/admin/ai-config   the view: models, approvals, bounds, month spend and pause, history (20), warnings; `ETag` = version
//   PUT /v1/admin/ai-config   `If-Match` + the whole editable document + `reason`; one transaction (config, history, audit)
// Role `admin` only (CL-11: a support-only caller gets 404 from the staff guard). The configuration is read strongly
// consistent and never cached. The history list is eventually consistent: the PUT response puts the item it just wrote
// first without re-reading it. `AiConfigVersionConflict` answers 409 with a fresh `AiConfigView` in `details.current`;
// an audit failure answers 503 (nothing changed or nothing left the service).
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { AI_PROCESSOR } from '@truffe-pet-health/shared/ai/processor';
import { AI_CONFIG_BOUNDS, microToUsd } from '@truffe-pet-health/shared/ai/config';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import {
  ADMIN_AI_CONFIG_RATE_LIMIT,
  ADMIN_AI_CONFIG_RATE_SCOPE,
} from '@truffe-pet-health/shared/feedback/limits';
import {
  AiConfigHistoryEntrySchema,
  AiConfigViewSchema,
  type AiConfigHistoryEntry,
  type AiConfigView,
  type AllowedModelView,
} from '@truffe-pet-health/shared/api/ai-config';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { readAiRuntimeConfig, settingsFor, type AiRuntimeConfig } from '../ai-config/read.ts';
import { validateAiConfigUpdate } from '../ai-config/validate.ts';
import { AiConfigVersionConflict, writeAiConfig } from '../ai-config/write.ts';
import { unavailableResponse } from '../imports/routes/common.ts';
import { AuditWriteError } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { ConflictError, ServiceUnavailableError } from '../platform/errors.ts';
import { ok, parseResponseBody } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { logAuditWriteFailed } from '../feedback/common.ts';
import { parseJsonBody, route } from '../platform/middleware/index.ts';
import { etagHeaders, expectedVersion } from '../pets/common.ts';

export const aiConfigRouteOptions = {
  staff: { roles: ['admin'] as const },
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const MICRO = 1_000_000;

/** Prices of the deploy list are integer micro-USD per 1M tokens; the view shows USD per 1M tokens. */
const pricesOf = (raw: unknown): AllowedModelView['pricesUsdPer1M'] => {
  const p = isRecord(raw) ? raw : {};
  const usd = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v / MICRO : undefined;
  const cacheRead = usd(p.cacheRead);
  const cacheWrite = usd(p.cacheWrite);
  return {
    input: usd(p.input) ?? 0,
    output: usd(p.output) ?? 0,
    ...(cacheRead !== undefined && { cacheRead }),
    ...(cacheWrite !== undefined && { cacheWrite }),
  };
};

const modelsView = (config: AiRuntimeConfig): AllowedModelView[] =>
  config.allowedModels.map((m) => ({
    modelId: m.modelId,
    label: (m.label ?? m.modelId).slice(0, 80),
    pricesUsdPer1M: pricesOf(m.prices),
    approval:
      m.benchmark === undefined
        ? null
        : {
            reportRef: m.benchmark.reportRef,
            passedOn: m.benchmark.passedOn,
            synthetic: m.benchmark.synthetic,
          },
    active: m.modelId === config.activeModelId,
    ...(m.modelId === config.deployDefaultModelId && { isDeployDefault: true }),
    settings: settingsFor(config, m.modelId),
  }));

const warningsOf = (config: AiRuntimeConfig): AiConfigView['warnings'] => {
  const warnings: NonNullable<AiConfigView['warnings']> = [];
  if (config.activeModelId !== config.effectiveModelId) {
    warnings.push('active_model_not_deployed');
  } else if (!config.approvedModelIds.includes(config.activeModelId)) {
    warnings.push('active_model_not_benchmarked');
  }
  return warnings.length > 0 ? warnings : undefined;
};

/** `AISPEND#<utc-month>/TOTAL`, strongly consistent (CL-05): the gauge and the thresholds of the view. */
export async function readSpend(
  month: string,
): Promise<{ spent: number; alert80At?: string; alert100At?: string }> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.aiSpend(month),
      ConsistentRead: true,
    }),
  );
  const item = isRecord(out.Item) ? out.Item : {};
  const spent =
    typeof item.spentMicroUsd === 'number' && Number.isFinite(item.spentMicroUsd)
      ? Math.max(0, item.spentMicroUsd)
      : 0;
  return {
    spent,
    ...(typeof item.alert80At === 'string' && { alert80At: item.alert80At }),
    ...(typeof item.alert100At === 'string' && { alert100At: item.alert100At }),
  };
}

/** First day of the month after `month` (`yyyy-mm`), as `yyyy-mm-01`. */
const nextMonthStart = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12
    ? `${y + 1}-01-01`
    : `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}-01`;
};

/** The last 20 changes, newest first (eventually consistent, AP-58). Unreadable items are skipped. */
async function readHistory(): Promise<AiConfigHistoryEntry[]> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :hist)',
      ExpressionAttributeValues: { ':pk': keys.aiConfig().PK, ':hist': 'HIST#' },
      ProjectionExpression: '#ca, #by, #fv, #tv, #ch, #re',
      ExpressionAttributeNames: {
        '#ca': 'createdAt',
        '#by': 'by',
        '#fv': 'fromVersion',
        '#tv': 'toVersion',
        '#ch': 'changed',
        '#re': 'reason',
      },
      ScanIndexForward: false,
      Limit: AI_CONFIG_BOUNDS.historyPage,
      ConsistentRead: false,
    }),
  );
  const entries: AiConfigHistoryEntry[] = [];
  for (const raw of out.Items ?? []) {
    const item: Record<string, unknown> = raw;
    const parsed = AiConfigHistoryEntrySchema.safeParse({
      changedAt: item.createdAt,
      by: item.by,
      fromVersion: item.fromVersion,
      toVersion: item.toVersion,
      changed: item.changed,
      reason: item.reason,
    });
    if (parsed.success) entries.push(parsed.data);
  }
  return entries;
}

async function buildView(
  config: AiRuntimeConfig,
  history: AiConfigHistoryEntry[],
  now: Date,
): Promise<AiConfigView> {
  const month = now.toISOString().slice(0, 7);
  const spend = await readSpend(month);
  const cap = config.spendCapMicroUsd;
  const paused = cap === 0 || spend.spent >= cap;
  const warnings = warningsOf(config);
  return parseResponseBody(AiConfigViewSchema, {
    version: config.version,
    processor: { displayName: AI_PROCESSOR.displayName, region: AI_PROCESSOR.region },
    activeModelId: config.activeModelId,
    effectiveModelId: config.effectiveModelId,
    monthlyImportQuota: config.monthlyImportQuota,
    spendCapUsd: microToUsd(cap),
    fileLimits: config.fileLimits,
    models: modelsView(config),
    bounds: { spendCapMaxUsd: microToUsd(config.spendCapMaxMicroUsd) },
    spend: {
      month,
      spentUsd: microToUsd(spend.spent),
      percentOfCap: cap === 0 ? 100 : Math.floor((spend.spent * 100) / cap),
      aiPaused: paused,
      ...(paused && cap > 0 && { resumesOn: nextMonthStart(month) }),
      ...(spend.alert80At !== undefined && { threshold80At: spend.alert80At }),
      ...(spend.alert100At !== undefined && { threshold100At: spend.alert100At }),
    },
    history,
    ...(warnings !== undefined && { warnings }),
  });
}

const READ_LIMIT = [
  { scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub' as const, ...ACCOUNT_LIMITS.adminRead },
] as const;

/** GET /v1/admin/ai-config. */
export const getAiConfig = route(
  { ...aiConfigRouteOptions, rateLimit: READ_LIMIT },
  async (req) => {
    const config = await readAiRuntimeConfig({ consistent: true });
    const view = await buildView(config, await readHistory(), new Date());
    return ok(view, { correlationId: req.correlationId, headers: etagHeaders(view.version) });
  },
);

/** 409 `VERSION_CONFLICT` with the current view (a fresh strongly consistent read). */
async function conflictWithCurrent(current?: AiRuntimeConfig): Promise<ConflictError> {
  const config = current ?? (await readAiRuntimeConfig({ consistent: true }));
  const view = await buildView(config, await readHistory(), new Date());
  return new ConflictError({ details: { current: view } });
}

/** `PUT /v1/admin/ai-config` limit: fail closed when the limiter store is down (CL-26). */
export const ADMIN_AI_CONFIG_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: ADMIN_AI_CONFIG_RATE_SCOPE,
  key: 'sub',
  ...ADMIN_AI_CONFIG_RATE_LIMIT,
  failOpen: false,
};

/** PUT /v1/admin/ai-config. */
export const putAiConfig = route(
  {
    ...aiConfigRouteOptions,
    rateLimit: [ADMIN_AI_CONFIG_WRITE_RATE_LIMIT],
  },
  async (req) => {
    try {
      const expected = expectedVersion(req.event.headers ?? {});
      // The raw body: the generic validate middleware would drop `params { min, max }` of the issues.
      const body = parseJsonBody(req.event);
      const current = await readAiRuntimeConfig({ consistent: true });
      if (current.version !== expected) throw await conflictWithCurrent(current);

      const validated = validateAiConfigUpdate(body, current);
      let written;
      try {
        written = await writeAiConfig({
          staffSub: req.auth.sub,
          actorRoles: req.context.staffRoles ?? [],
          expectedVersion: expected,
          document: validated.document,
          before: current.document,
          changed: validated.changed,
          reason: validated.reason,
          correlationId: req.correlationId ?? 'unknown',
        });
      } catch (err) {
        if (err instanceof AiConfigVersionConflict) throw await conflictWithCurrent();
        throw err;
      }

      const saved = await readAiRuntimeConfig({ consistent: true });
      let previous: AiConfigHistoryEntry[] = [];
      try {
        previous = (await readHistory()).filter((h) => h.toVersion < written.version);
      } catch (err) {
        // The change is saved: a failing (eventually consistent) history read must not fail the request.
        logger.warn('AiConfigHistoryReadFailed', {
          event: 'AiConfigHistoryReadFailed',
          errorName: err instanceof Error ? err.name : 'unknown',
        });
      }
      const history = [written.history, ...previous].slice(0, AI_CONFIG_BOUNDS.historyPage);
      const view = await buildView(saved, history, new Date());
      return ok(view, { correlationId: req.correlationId, headers: etagHeaders(view.version) });
    } catch (err) {
      const unavailable = unavailableResponse(
        err instanceof AuditWriteError
          ? new ServiceUnavailableError({ details: { retryAfter: 2 }, cause: err })
          : err,
        req.correlationId,
      );
      if (unavailable !== undefined) {
        logAuditWriteFailed('ai_config.update', req.correlationId, err);
        return unavailable;
      }
      throw err;
    }
  },
);
