// Page cost from usage and the pinned model prices (R-05, CL-31) [NFR-027] [NFR-031].
// Prices are integer micro-USD per 1M tokens, so cost in micro-USD = tokens * price / 1,000,000, rounded up.
import type { TokenUsage } from './extractor.ts';

export interface ModelPrices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One entry of the deploy config `ai.allowedModels`. */
export interface AllowedModel {
  /** `eu.` inference profile id (the pinned `META.modelId`). */
  modelId: string;
  foundationModelId: string;
  prices: ModelPrices;
  supportsCachePoint: boolean;
  toolChoice: 'tool' | 'any';
}

export function findModel(
  models: readonly AllowedModel[],
  modelId: string,
): AllowedModel | undefined {
  return models.find((m) => m.modelId === modelId);
}

const tokens = (n: number | undefined): number =>
  Number.isFinite(n) && (n ?? 0) > 0 ? Math.floor(n ?? 0) : 0;

/** Cost of one page in integer micro-USD. 0 for zero usage. */
export function computeCostMicroUsd(usage: TokenUsage, prices: ModelPrices): number {
  const total =
    tokens(usage.inputTokens) * prices.input +
    tokens(usage.outputTokens) * prices.output +
    tokens(usage.cacheReadTokens) * prices.cacheRead +
    tokens(usage.cacheWriteTokens) * prices.cacheWrite;
  return Math.ceil(total / 1_000_000);
}

/** Cost for a pinned model id; throws when the id is not in the allow-list. */
export function costForModel(
  models: readonly AllowedModel[],
  modelId: string,
  usage: TokenUsage,
): number {
  const model = findModel(models, modelId);
  if (model === undefined) throw new Error('Model is not in ai.allowedModels');
  return computeCostMicroUsd(usage, model.prices);
}
