// One resolver of the runtime AI configuration (008 D2, CL-09, CL-14) [FR-196] [FR-197] [FR-198] [NFR-027].
// `CONFIG#ai/CURRENT` merged over the deploy defaults (`AI_DEFAULTS`) and the allowed models (`AI_ALLOWED_MODELS`),
// both JSON set by the CDK. An absent item reads as the deploy defaults with `version 0`; an absent or invalid
// attribute reads as its default; unknown attributes are ignored. `api-imports` and `api-admin` read strongly
// consistent and never cache (SC-008-002); only the worker passes `cacheMs`.
import type { Logger } from '@aws-lambda-powertools/logger';
import { GetCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  AI_CONFIG_BOUNDS,
  AI_CONFIG_DEFAULT_FILE_LIMITS,
  AI_CONFIG_DEFAULT_MODEL_SETTINGS,
  FileLimitsSchema,
  ModelIdSchema,
  ModelSettingsSchema,
  approvedModelIds,
  boundedInt,
  spendCapMicroSchema,
  type AiConfigDocument,
  type AiEnvName,
  type FileLimits,
  type ModelSettings,
} from '@truffe-pet-health/shared/ai/config';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger as defaultLogger } from '../platform/logger.js';

/** Fallbacks when `AI_DEFAULTS` is not set (tests, local): the 002/007 values. */
const FALLBACK_QUOTA = 20;
const FALLBACK_CAP_MICRO_USD = 200_000;
const FALLBACK_MODEL_ID = 'eu.amazon.nova-lite-v1:0';

export interface AllowedModelDeploy {
  modelId: string;
  label?: string;
  foundationModelId?: string;
  prices?: unknown;
  /** NFR-026 record (CL-10). Absent = the admin cannot activate the model. */
  benchmark?: { reportRef: string; passedOn: string; synthetic: boolean };
}

/** `AI_DEFAULTS` (JSON): the deploy side of the document. Every key is optional. */
export interface AiDeployDefaults {
  defaultModelId: string;
  monthlyImportQuota: number;
  spendCapMicroUsd: number;
  spendCapMaxMicroUsd: number;
  fileLimits: FileLimits;
  modelSettings: Record<string, ModelSettings>;
}

export interface AiRuntimeConfig {
  /** 0 when `CONFIG#ai/CURRENT` was never saved. */
  version: number;
  /** The stored (or default) active model, possibly no longer deployed. */
  activeModelId: string;
  /** `activeModelId` when it is an allowed model, else the deploy default (CL-14). */
  effectiveModelId: string;
  /** Stored settings by model id (absent id = defaults: use `settingsFor`). */
  modelSettings: Record<string, ModelSettings>;
  monthlyImportQuota: number;
  spendCapMicroUsd: number;
  fileLimits: FileLimits;
  /** Deploy `ai.spendCapMaxMicroUsd`. */
  spendCapMaxMicroUsd: number;
  allowedModels: readonly AllowedModelDeploy[];
  /** Allowed models with an approval record that counts in this environment (CL-10). */
  approvedModelIds: readonly string[];
  deployDefaultModelId: string;
  /** Deploy per-model settings (`AI_DEFAULTS.modelSettings`): the defaults of a model absent from the stored map. */
  deployModelSettings: Record<string, ModelSettings>;
  /** The editable document as stored or defaulted (before/after of the history, `no_changes`). */
  document: AiConfigDocument;
  updatedAt?: string;
  updatedBy?: string;
}

export interface ReadAiConfigOptions {
  /** Strongly consistent read (always in `api-imports` and `api-admin`). */
  consistent: boolean;
  /** Worker only: reuse a read younger than this many milliseconds. */
  cacheMs?: number;
}

export interface ReadAiConfigDeps {
  client?: Pick<DynamoDBDocumentClient, 'send'>;
  tableName?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  logger?: Pick<Logger, 'warn'>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const parseJson = (raw: string | undefined): unknown => {
  if (raw === undefined || raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
};

export function parseAllowedModels(env: NodeJS.ProcessEnv = process.env): AllowedModelDeploy[] {
  const parsed = parseJson(env.AI_ALLOWED_MODELS);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (m): m is AllowedModelDeploy => isRecord(m) && ModelIdSchema.safeParse(m.modelId).success,
  );
}

const intOr = (raw: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback;

/** Deploy defaults from `AI_DEFAULTS` (falls back to `AI_DEFAULT_MODEL_ID` and `IMPORTS_MONTHLY_QUOTA`, then constants). */
export function parseDeployDefaults(
  env: NodeJS.ProcessEnv = process.env,
  allowed: readonly AllowedModelDeploy[] = parseAllowedModels(env),
): AiDeployDefaults {
  const raw = parseJson(env.AI_DEFAULTS);
  const o = isRecord(raw) ? raw : {};
  const defaultModelId =
    typeof o.defaultModelId === 'string' && o.defaultModelId !== ''
      ? o.defaultModelId
      : (env.AI_DEFAULT_MODEL_ID ?? allowed[0]?.modelId ?? FALLBACK_MODEL_ID);
  const envQuota = Number(env.IMPORTS_MONTHLY_QUOTA);
  const quota = intOr(
    o.monthlyImportQuota,
    Number.isInteger(envQuota) && envQuota > 0 ? envQuota : FALLBACK_QUOTA,
    1,
  );
  const cap = intOr(o.spendCapMicroUsd, FALLBACK_CAP_MICRO_USD, 0);
  const capMax = Math.max(intOr(o.spendCapMaxMicroUsd, cap, 0), cap);
  const limits = FileLimitsSchema.safeParse(o.fileLimits);
  return {
    defaultModelId,
    monthlyImportQuota: quota,
    spendCapMicroUsd: cap,
    spendCapMaxMicroUsd: capMax,
    fileLimits: limits.success ? limits.data : { ...AI_CONFIG_DEFAULT_FILE_LIMITS },
    modelSettings: validSettingsMap(o.modelSettings),
  };
}

function validSettingsMap(raw: unknown): Record<string, ModelSettings> {
  const out: Record<string, ModelSettings> = {};
  if (!isRecord(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    const parsed = ModelSettingsSchema.safeParse(value);
    if (ModelIdSchema.safeParse(id).success && parsed.success) out[id] = parsed.data;
  }
  return out;
}

/** Settings of a model: the stored ones, else the defaults (CL-12). */
export function settingsFor(
  config: Pick<AiRuntimeConfig, 'modelSettings'>,
  modelId: string,
): ModelSettings {
  return config.modelSettings[modelId] ?? { ...AI_CONFIG_DEFAULT_MODEL_SETTINGS };
}

/** `cfg-v<version>` pin of an import when the item exists (CL-14); undefined at version 0 (use the 007 deploy hash). */
export const configVersionPin = (config: Pick<AiRuntimeConfig, 'version'>): string | undefined =>
  config.version > 0 ? `cfg-v${config.version}` : undefined;

export const deployEnvName = (env: NodeJS.ProcessEnv = process.env): AiEnvName =>
  env.APP_ENV === 'dev' ? 'dev' : 'prod';

/** Merges a stored item (or none) over the deploy values. Pure. */
export function resolveAiConfig(
  item: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  log: ReadAiConfigDeps['logger'] = defaultLogger,
): AiRuntimeConfig {
  const allowed = parseAllowedModels(env);
  const d = parseDeployDefaults(env, allowed);
  const s = item ?? {};
  const stored = (key: string) => (item === undefined ? undefined : s[key]);

  const activeParsed = ModelIdSchema.safeParse(stored('activeModelId'));
  const activeModelId = activeParsed.success ? activeParsed.data : d.defaultModelId;
  const quota = boundedInt(
    AI_CONFIG_BOUNDS.monthlyImportQuota.min,
    AI_CONFIG_BOUNDS.monthlyImportQuota.max,
  ).safeParse(stored('monthlyImportQuota'));
  const cap = spendCapMicroSchema(d.spendCapMaxMicroUsd).safeParse(stored('spendCapMicroUsd'));
  const limits = FileLimitsSchema.safeParse(stored('fileLimits'));
  const modelSettings = { ...d.modelSettings, ...validSettingsMap(stored('modelSettings')) };
  const version = intOr(stored('version'), 0, 0);

  const monthlyImportQuota = quota.success ? quota.data : d.monthlyImportQuota;
  // A stored cap above the current deploy maximum is still honoured (a later deploy may lower the maximum).
  const storedCap = stored('spendCapMicroUsd');
  const spendCapMicroUsd = cap.success
    ? cap.data
    : typeof storedCap === 'number' && Number.isInteger(storedCap) && storedCap >= 0
      ? storedCap
      : d.spendCapMicroUsd;
  const fileLimits = limits.success ? limits.data : d.fileLimits;

  const deployed = new Set(allowed.map((m) => m.modelId));
  let effectiveModelId = activeModelId;
  if (allowed.length > 0 && !deployed.has(activeModelId)) {
    effectiveModelId = d.defaultModelId;
    // Once per container and (version, activeModelId): the counts of the runbook and the widget are occurrences, not requests.
    const memoKey = `${version}|${activeModelId}`;
    if (!invalidModelLogged.has(memoKey)) {
      invalidModelLogged.add(memoKey);
      (log ?? defaultLogger).warn('AiConfigActiveModelInvalid', {
        event: 'AiConfigActiveModelInvalid',
        activeModelId,
        fallbackModelId: d.defaultModelId,
        version,
      });
    }
  }

  return {
    version,
    activeModelId,
    effectiveModelId,
    modelSettings,
    monthlyImportQuota,
    spendCapMicroUsd,
    fileLimits,
    spendCapMaxMicroUsd: d.spendCapMaxMicroUsd,
    allowedModels: allowed,
    approvedModelIds: approvedModelIds(allowed, deployEnvName(env)),
    deployDefaultModelId: d.defaultModelId,
    deployModelSettings: d.modelSettings,
    document: { activeModelId, modelSettings, monthlyImportQuota, spendCapMicroUsd, fileLimits },
    ...(typeof stored('updatedAt') === 'string' && { updatedAt: s.updatedAt as string }),
    ...(typeof stored('updatedBy') === 'string' && { updatedBy: s.updatedBy as string }),
  };
}

const invalidModelLogged = new Set<string>();

let cache: { at: number; value: AiRuntimeConfig } | undefined;

/** Test helper. */
export const resetAiConfigCache = (): void => {
  cache = undefined;
  invalidModelLogged.clear();
};

/** `GetItem CONFIG#ai/CURRENT` merged over the deploy defaults (D2). */
export async function readAiRuntimeConfig(
  options: ReadAiConfigOptions,
  deps: ReadAiConfigDeps = {},
): Promise<AiRuntimeConfig> {
  const now = (deps.now ?? Date.now)();
  if (options.cacheMs !== undefined && options.cacheMs > 0 && cache !== undefined) {
    if (now - cache.at < options.cacheMs) return cache.value;
  }
  const out = await (deps.client ?? getDocClient()).send(
    new GetCommand({
      TableName: deps.tableName ?? mainTableName(),
      Key: keys.aiConfig(),
      ConsistentRead: options.consistent,
    }),
  );
  const value = resolveAiConfig(
    isRecord(out.Item) ? out.Item : undefined,
    deps.env ?? process.env,
    deps.logger,
  );
  if (options.cacheMs !== undefined && options.cacheMs > 0) cache = { at: now, value };
  return value;
}
