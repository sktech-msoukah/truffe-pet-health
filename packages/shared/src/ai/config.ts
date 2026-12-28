// Runtime AI configuration `CONFIG#ai/CURRENT`: bounds, defaults and document schema (spec 008 CL-09, CL-10, CL-12)
// [FR-148] [FR-149] [FR-196] [FR-197]. Pure TypeScript (no Node API). The document never holds the processor, the
// region, the allowed-model list or prices (those are deploy config, CL-09, CL-16).
import { z } from 'zod';

export const AI_CONFIG_BOUNDS = {
  monthlyImportQuota: { min: 1, max: 1000 },
  maxFiles: { min: 1, max: 10 },
  maxPages: { min: 1, max: 30 },
  maxOutputTokens: { min: 500, max: 4000 },
  /** Step 0.1. */
  temperature: { min: 0, max: 1 },
  timeoutSeconds: { min: 15, max: 60 },
  /** Stored cap step: USD 0.01 in micro-USD. */
  spendCapStepMicroUsd: 10_000,
  reasonMin: 3,
  reasonMax: 500,
  maxModelSettings: 20,
  historyPage: 20,
} as const;

export const AI_CONFIG_DEFAULT_MODEL_SETTINGS = {
  maxOutputTokens: 2000,
  temperature: 0,
  timeoutSeconds: 60,
} as const;

export const AI_CONFIG_DEFAULT_FILE_LIMITS = { maxFiles: 10, maxPages: 30 } as const;

/** Editable keys, in the order of the contract (`AiConfigHistoryEntry.changed`). */
export const AI_CONFIG_EDITABLE_KEYS = [
  'activeModelId',
  'modelSettings',
  'monthlyImportQuota',
  'spendCapMicroUsd',
  'fileLimits',
] as const;
export type AiConfigEditableKey = (typeof AI_CONFIG_EDITABLE_KEYS)[number];

/** Wire names of the same keys (`spendCapUsd` on the wire, micro-USD in storage). */
export const AI_CONFIG_WIRE_KEYS = [
  'activeModelId',
  'modelSettings',
  'monthlyImportQuota',
  'spendCapUsd',
  'fileLimits',
] as const;

/** `eu.` Bedrock inference-profile id (contract `ModelId`). */
export const MODEL_ID_PATTERN = /^eu\.[a-z0-9.-]+(:[0-9]+)?$/;
export const ModelIdSchema = z.string().max(120).regex(MODEL_ID_PATTERN);

const MICRO_PER_CENT = 10_000;

/** USD with at most 2 decimals to integer micro-USD. Throws RangeError for a negative, non-finite or finer value. */
export function usdToMicro(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) throw new RangeError('usd must be a non-negative number');
  const cents = Math.round(usd * 100);
  if (Math.abs(usd * 100 - cents) > 1e-6) throw new RangeError('usd must be a multiple of 0.01');
  return cents * MICRO_PER_CENT;
}

/** Integer micro-USD to USD rounded to 2 decimals (cents). */
export function microToUsd(micro: number): number {
  if (!Number.isFinite(micro) || micro < 0)
    throw new RangeError('micro must be a non-negative number');
  return Math.round(micro / MICRO_PER_CENT) / 100;
}

export function isUsdStep(usd: number): boolean {
  return Number.isFinite(usd) && usd >= 0 && Math.abs(usd * 100 - Math.round(usd * 100)) <= 1e-6;
}

export type AiEnvName = 'dev' | 'prod';

export interface AllowedModelApproval {
  readonly modelId: string;
  readonly benchmark?: { readonly synthetic?: boolean } | undefined;
}

/**
 * Ids of the allowed models that carry a benchmark record (CL-10). A synthetic record counts in dev only; prod needs a
 * real NFR-026 pass.
 */
export function approvedModelIds(
  allowed: readonly AllowedModelApproval[],
  env: AiEnvName,
): string[] {
  return allowed
    .filter((m) => m.benchmark !== undefined && (m.benchmark.synthetic !== true || env === 'dev'))
    .map((m) => m.modelId);
}

/** Integer in [min, max] or a custom issue `out_of_bounds { min, max }` (never Zod's `too_small`). */
export function boundedInt(min: number, max: number): z.ZodType<number> {
  return z.number().superRefine((v, ctx) => {
    if (!Number.isInteger(v) || v < min || v > max) {
      ctx.addIssue({
        code: 'custom',
        message: 'out_of_bounds',
        params: { code: 'out_of_bounds', min, max },
      });
    }
  });
}

const B = AI_CONFIG_BOUNDS;

export const ModelSettingsSchema = z.strictObject({
  maxOutputTokens: boundedInt(B.maxOutputTokens.min, B.maxOutputTokens.max),
  temperature: z.number().superRefine((v, ctx) => {
    if (
      v < B.temperature.min ||
      v > B.temperature.max ||
      Math.abs(v * 10 - Math.round(v * 10)) > 1e-9
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'out_of_bounds',
        params: { code: 'out_of_bounds', min: B.temperature.min, max: B.temperature.max },
      });
    }
  }),
  timeoutSeconds: boundedInt(B.timeoutSeconds.min, B.timeoutSeconds.max),
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;

export const FileLimitsSchema = z.strictObject({
  maxFiles: boundedInt(B.maxFiles.min, B.maxFiles.max),
  maxPages: boundedInt(B.maxPages.min, B.maxPages.max),
});
export type FileLimits = z.infer<typeof FileLimitsSchema>;

/** Model settings keyed by allowed model id (at most 20; absent key = defaults). */
export const ModelSettingsMapSchema = z
  .record(ModelIdSchema, ModelSettingsSchema)
  .superRefine((v, ctx) => {
    if (Object.keys(v).length > B.maxModelSettings) {
      ctx.addIssue({
        code: 'custom',
        message: 'out_of_bounds',
        params: { code: 'out_of_bounds', min: 0, max: B.maxModelSettings },
      });
    }
  });

/** Spend cap in micro-USD: 0 to `spendCapMaxMicroUsd`, multiple of USD 0.01. */
export function spendCapMicroSchema(spendCapMaxMicroUsd?: number): z.ZodType<number> {
  const max = spendCapMaxMicroUsd ?? Number.MAX_SAFE_INTEGER;
  return z.number().superRefine((v, ctx) => {
    if (!Number.isInteger(v) || v < 0 || v > max || v % B.spendCapStepMicroUsd !== 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'out_of_bounds',
        params: { code: 'out_of_bounds', min: 0, max },
      });
    }
  });
}

export interface AiConfigSchemaOptions {
  /** Deploy `ai.spendCapMaxMicroUsd`; absent = no upper bound here (the handler re-checks). */
  readonly spendCapMaxMicroUsd?: number;
}

/**
 * Strict editable document stored in `CONFIG#ai/CURRENT` (without `version`, `updatedAt`, `updatedBy`). No `processor`
 * or `region` key is accepted (CL-16 (5)).
 */
export function createAiConfigDocumentSchema(
  options: AiConfigSchemaOptions = {},
): z.ZodType<AiConfigDocument> {
  return z.strictObject({
    activeModelId: ModelIdSchema,
    modelSettings: ModelSettingsMapSchema,
    monthlyImportQuota: boundedInt(B.monthlyImportQuota.min, B.monthlyImportQuota.max),
    spendCapMicroUsd: spendCapMicroSchema(options.spendCapMaxMicroUsd),
    fileLimits: FileLimitsSchema,
  });
}

export const AiConfigDocumentSchema = createAiConfigDocumentSchema();

export interface AiConfigDocument {
  activeModelId: string;
  modelSettings: Record<string, ModelSettings>;
  monthlyImportQuota: number;
  spendCapMicroUsd: number;
  fileLimits: FileLimits;
}
