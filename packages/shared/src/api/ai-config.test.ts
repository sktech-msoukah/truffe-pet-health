import { describe, expect, it } from 'vitest';
import {
  AiConfigUpdateSchema,
  AiConfigViewSchema,
  aiConfigUpdateToDocument,
  createAiConfigUpdateSchema,
} from './ai-config.ts';

const MODEL = 'eu.amazon.nova-2-lite-v1:0';
const body = () => ({
  activeModelId: MODEL,
  modelSettings: { [MODEL]: { maxOutputTokens: 3000, temperature: 0, timeoutSeconds: 60 } },
  monthlyImportQuota: 30,
  spendCapUsd: 15,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  reason: 'Better handwriting results in the December benchmark',
});
const issueCodes = (r: { success: boolean; error?: { issues: unknown[] } }) =>
  (r.error?.issues ?? []).map(
    (i) => (i as { params?: { code?: string } }).params?.code ?? (i as { code: string }).code,
  );

describe('[FR-196] [FR-197] AiConfigUpdateSchema', () => {
  it('[FR-196] accepts the contract example and maps it to the stored document', () => {
    const r = AiConfigUpdateSchema.safeParse(body());
    expect(r.success).toBe(true);
    expect(aiConfigUpdateToDocument(r.data!)).toEqual({
      activeModelId: MODEL,
      modelSettings: body().modelSettings,
      monthlyImportQuota: 30,
      spendCapMicroUsd: 15_000_000,
      fileLimits: { maxFiles: 10, maxPages: 30 },
    });
  });
  it('[FR-197] spendCapUsd 0.015 is refused, 0.01 accepted', () => {
    expect(issueCodes(AiConfigUpdateSchema.safeParse({ ...body(), spendCapUsd: 0.015 }))).toEqual([
      'out_of_bounds',
    ]);
    expect(AiConfigUpdateSchema.safeParse({ ...body(), spendCapUsd: 0.01 }).success).toBe(true);
    expect(AiConfigUpdateSchema.safeParse({ ...body(), spendCapUsd: 0 }).success).toBe(true);
  });
  it('[FR-197] spendCapUsd above the deploy maximum gives out_of_bounds with max', () => {
    const s = createAiConfigUpdateSchema({ spendCapMaxUsd: 0.2 });
    const r = s.safeParse({ ...body(), spendCapUsd: 0.21 });
    expect(r.success).toBe(false);
    expect((r.error!.issues[0] as { params?: unknown }).params).toEqual({
      code: 'out_of_bounds',
      min: 0,
      max: 0.2,
    });
    expect(s.safeParse({ ...body(), spendCapUsd: 0.2 }).success).toBe(true);
  });
  it('[FR-197] quota 0 and 1,001, maxFiles 11 are refused', () => {
    expect(AiConfigUpdateSchema.safeParse({ ...body(), monthlyImportQuota: 0 }).success).toBe(
      false,
    );
    expect(AiConfigUpdateSchema.safeParse({ ...body(), monthlyImportQuota: 1001 }).success).toBe(
      false,
    );
    expect(
      AiConfigUpdateSchema.safeParse({ ...body(), fileLimits: { maxFiles: 11, maxPages: 30 } })
        .success,
    ).toBe(false);
  });
  it('[FR-196] reason 3-500 characters, trimmed', () => {
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: ' ab ' }).success).toBe(false);
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: 'a'.repeat(501) }).success).toBe(
      false,
    );
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: 'abc' }).success).toBe(true);
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: undefined }).success).toBe(false);
  });
  it('[NFR-020] reason is normalised and counted in code points', () => {
    const r = AiConfigUpdateSchema.safeParse({ ...body(), reason: 'ab\u202Ec\u200B ' });
    expect(r.success && r.data.reason).toBe('abc');
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: '😀'.repeat(500) }).success).toBe(
      true,
    );
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: '😀'.repeat(501) }).success).toBe(
      false,
    );
    expect(AiConfigUpdateSchema.safeParse({ ...body(), reason: 'a\u202E\u200Bb' }).success).toBe(
      false,
    );
  });
  it('[FR-199] processor and region keys are refused', () => {
    expect(AiConfigUpdateSchema.safeParse({ ...body(), processor: { region: 'us' } }).success).toBe(
      false,
    );
    expect(AiConfigUpdateSchema.safeParse({ ...body(), region: 'us-east-1' }).success).toBe(false);
  });
});

describe('[FR-196] AiConfigViewSchema', () => {
  it('[FR-198] parses a view with history, warnings and spend', () => {
    const view = {
      version: 5,
      processor: { displayName: 'Amazon Bedrock (Amazon Web Services)', region: 'eu' },
      activeModelId: MODEL,
      effectiveModelId: MODEL,
      monthlyImportQuota: 30,
      spendCapUsd: 0.15,
      fileLimits: { maxFiles: 10, maxPages: 30 },
      models: [
        {
          modelId: MODEL,
          label: 'Nova 2 Lite',
          pricesUsdPer1M: { input: 0.3, output: 2.5 },
          approval: { reportRef: 'docs/quality/x.md', passedOn: '2026-12-01', synthetic: true },
          active: true,
          isDeployDefault: true,
          settings: { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 },
        },
      ],
      bounds: { spendCapMaxUsd: 0.2 },
      spend: { month: '2026-12', spentUsd: 0.12, percentOfCap: 80, aiPaused: false },
      history: [
        {
          changedAt: '2026-12-28T10:00:00.000Z',
          by: '5f0c4c7e-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
          fromVersion: 4,
          toVersion: 5,
          changed: ['activeModelId', 'spendCapUsd'],
          reason: 'Switch',
        },
      ],
      warnings: ['active_model_not_benchmarked'],
    };
    expect(AiConfigViewSchema.safeParse(view).success).toBe(true);
    expect(AiConfigViewSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
  });
});
