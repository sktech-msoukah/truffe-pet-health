import { describe, expect, it } from 'vitest';
import { computeCostMicroUsd, costForModel, type AllowedModel } from './pricing.ts';

const nova: AllowedModel = {
  modelId: 'eu.amazon.nova-lite-v1:0',
  foundationModelId: 'amazon.nova-lite-v1:0',
  prices: { input: 69_000, output: 276_000, cacheRead: 17_250, cacheWrite: 0 },
  supportsCachePoint: false,
  toolChoice: 'tool',
};
const haiku: AllowedModel = {
  modelId: 'eu.anthropic.claude-haiku-4-5-20251001-v1:0',
  foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
  prices: { input: 1_100_000, output: 5_500_000, cacheRead: 110_000, cacheWrite: 1_375_000 },
  supportsCachePoint: true,
  toolChoice: 'tool',
};

describe('[NFR-031] pricing', () => {
  it('computes integer micro-USD from tokens and per-1M prices', () => {
    expect(computeCostMicroUsd({ inputTokens: 1_000_000, outputTokens: 0 }, nova.prices)).toBe(
      69_000,
    );
    expect(computeCostMicroUsd({ inputTokens: 2_000, outputTokens: 500 }, nova.prices)).toBe(276);
  });
  it('rounds up and is 0 for zero usage', () => {
    expect(computeCostMicroUsd({ inputTokens: 1, outputTokens: 0 }, nova.prices)).toBe(1);
    expect(computeCostMicroUsd({ inputTokens: 0, outputTokens: 0 }, nova.prices)).toBe(0);
  });
  it('bills cache reads and cache writes at their own prices', () => {
    expect(
      computeCostMicroUsd(
        {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 1_000_000,
          cacheWriteTokens: 1_000_000,
        },
        haiku.prices,
      ),
    ).toBe(1_485_000);
  });
  it('refuses a model outside the allow-list', () => {
    expect(() => costForModel([nova], 'eu.other', { inputTokens: 1, outputTokens: 1 })).toThrow();
    expect(
      costForModel([nova, haiku], haiku.modelId, { inputTokens: 1_000_000, outputTokens: 0 }),
    ).toBe(1_100_000);
  });
});
