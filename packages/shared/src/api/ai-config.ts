// Admin AI configuration routes (008) [FR-196] [FR-197] [FR-198] [FR-199].
// Mirrors components.schemas of specs/008-ai-governance-feedback/contracts/openapi.yaml. Every refine sets `params.code`.
import { z } from 'zod';
import {
  AI_CONFIG_BOUNDS,
  FileLimitsSchema,
  ModelIdSchema,
  ModelSettingsMapSchema,
  ModelSettingsSchema,
  boundedInt,
  isUsdStep,
  usdToMicro,
  type AiConfigDocument,
  type FileLimits,
  type ModelSettings,
} from '../ai/config.ts';
import { countCodePoints, sanitiseFeedbackText } from '../feedback/limits.ts';
import { InstantSchema, LocalDateSchema } from './pets.ts';

const B = AI_CONFIG_BOUNDS;

/** USD with at most 2 decimals (contract `spendCapUsd`, `multipleOf: 0.01`), from 0 to `maxUsd`. */
function spendCapUsdSchema(maxUsd?: number): z.ZodType<number> {
  return z.number().superRefine((v, ctx) => {
    if (!isUsdStep(v) || (maxUsd !== undefined && v > maxUsd)) {
      ctx.addIssue({
        code: 'custom',
        message: 'out_of_bounds',
        params: { code: 'out_of_bounds', min: 0, ...(maxUsd !== undefined ? { max: maxUsd } : {}) },
      });
    }
  });
}

/** Staff reason: same normaliser as feedback text, 3 to 500 code points (`too_small` / `too_big`). */
const ReasonSchema = z
  .string()
  .transform(sanitiseFeedbackText)
  .pipe(
    z.string().superRefine((v, ctx) => {
      const n = countCodePoints(v);
      if (n < B.reasonMin) {
        ctx.addIssue({
          code: 'custom',
          message: 'too_small',
          params: { code: 'too_small', minimum: B.reasonMin },
        });
      } else if (n > B.reasonMax) {
        ctx.addIssue({
          code: 'custom',
          message: 'too_big',
          params: { code: 'too_big', maximum: B.reasonMax },
        });
      }
    }),
  );

export interface AiConfigUpdateOptions {
  /** Deploy `ai.spendCapMaxMicroUsd` in USD; above it the issue is `out_of_bounds { min, max }`. */
  readonly spendCapMaxUsd?: number;
}

export interface AiConfigUpdate {
  activeModelId: string;
  modelSettings: Record<string, ModelSettings>;
  monthlyImportQuota: number;
  spendCapUsd: number;
  fileLimits: FileLimits;
  reason: string;
}

export function createAiConfigUpdateSchema(
  options: AiConfigUpdateOptions = {},
): z.ZodType<AiConfigUpdate> {
  return z.strictObject({
    activeModelId: ModelIdSchema,
    modelSettings: ModelSettingsMapSchema,
    monthlyImportQuota: boundedInt(B.monthlyImportQuota.min, B.monthlyImportQuota.max),
    spendCapUsd: spendCapUsdSchema(options.spendCapMaxUsd),
    fileLimits: FileLimitsSchema,
    reason: ReasonSchema,
  });
}

/** Body of `PUT /v1/admin/ai-config`: the whole editable document plus the reason (3-500 characters). */
export const AiConfigUpdateSchema = createAiConfigUpdateSchema();

/** Wire body to the stored editable document (`spendCapUsd` to integer micro-USD). */
export function aiConfigUpdateToDocument(update: AiConfigUpdate): AiConfigDocument {
  return {
    activeModelId: update.activeModelId,
    modelSettings: update.modelSettings,
    monthlyImportQuota: update.monthlyImportQuota,
    spendCapMicroUsd: usdToMicro(update.spendCapUsd),
    fileLimits: update.fileLimits,
  };
}

export const ApprovalRecordSchema = z.strictObject({
  reportRef: z.string().max(200),
  passedOn: LocalDateSchema,
  synthetic: z.boolean(),
});
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;

const usd = z.number().min(0);

export const AllowedModelViewSchema = z.strictObject({
  modelId: ModelIdSchema,
  label: z.string().max(80),
  pricesUsdPer1M: z.strictObject({
    input: usd,
    output: usd,
    cacheRead: usd.optional(),
    cacheWrite: usd.optional(),
  }),
  approval: ApprovalRecordSchema.nullable(),
  active: z.boolean(),
  isDeployDefault: z.boolean().optional(),
  settings: ModelSettingsSchema,
});
export type AllowedModelView = z.infer<typeof AllowedModelViewSchema>;

export const AI_CONFIG_HISTORY_CHANGED_KEYS = [
  'activeModelId',
  'modelSettings',
  'monthlyImportQuota',
  'spendCapUsd',
  'fileLimits',
] as const;

export const AiConfigHistoryEntrySchema = z.strictObject({
  changedAt: InstantSchema,
  by: z.guid(),
  fromVersion: z.number().int().min(0),
  toVersion: z.number().int().min(1),
  changed: z.array(z.enum(AI_CONFIG_HISTORY_CHANGED_KEYS)),
  reason: z.string().max(B.reasonMax),
});
export type AiConfigHistoryEntry = z.infer<typeof AiConfigHistoryEntrySchema>;

export const AI_CONFIG_WARNINGS = [
  'active_model_not_deployed',
  'active_model_not_benchmarked',
] as const;

export const AiConfigViewSchema = z.strictObject({
  version: z.number().int().min(0),
  processor: z.strictObject({ displayName: z.string(), region: z.enum(['eu']) }),
  activeModelId: ModelIdSchema,
  effectiveModelId: ModelIdSchema,
  monthlyImportQuota: boundedInt(B.monthlyImportQuota.min, B.monthlyImportQuota.max),
  spendCapUsd: usd,
  fileLimits: FileLimitsSchema,
  models: z.array(AllowedModelViewSchema).max(B.maxModelSettings),
  bounds: z.strictObject({ spendCapMaxUsd: usd }),
  spend: z.strictObject({
    month: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
    spentUsd: usd,
    percentOfCap: z.number().int().min(0),
    aiPaused: z.boolean(),
    resumesOn: LocalDateSchema.optional(),
    threshold80At: InstantSchema.optional(),
    threshold100At: InstantSchema.optional(),
  }),
  history: z.array(AiConfigHistoryEntrySchema).max(B.historyPage),
  warnings: z.array(z.enum(AI_CONFIG_WARNINGS)).optional(),
});
export type AiConfigView = z.infer<typeof AiConfigViewSchema>;
