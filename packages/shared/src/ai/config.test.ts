import { describe, expect, it } from 'vitest';
import {
  AiConfigDocumentSchema,
  approvedModelIds,
  createAiConfigDocumentSchema,
  microToUsd,
  usdToMicro,
} from './config.ts';

const MODEL = 'eu.amazon.nova-2-lite-v1:0';
const doc = () => ({
  activeModelId: MODEL,
  modelSettings: { [MODEL]: { maxOutputTokens: 3000, temperature: 0, timeoutSeconds: 60 } },
  monthlyImportQuota: 30,
  spendCapMicroUsd: 150_000,
  fileLimits: { maxFiles: 10, maxPages: 30 },
});
const codes = (input: unknown, schema: typeof AiConfigDocumentSchema = AiConfigDocumentSchema) => {
  const r = schema.safeParse(input);
  return r.success
    ? []
    : r.error.issues.map((i) => (i as { params?: { code?: string } }).params?.code ?? i.code);
};

describe('[FR-196] [FR-197] AI configuration bounds', () => {
  it('[FR-197] accepts a valid document', () => {
    expect(AiConfigDocumentSchema.safeParse(doc()).success).toBe(true);
  });
  it('[FR-197] USD 0.01 is 10,000 micro-USD and back', () => {
    expect(usdToMicro(0.01)).toBe(10_000);
    expect(usdToMicro(15)).toBe(15_000_000);
    expect(usdToMicro(0.29)).toBe(290_000);
    expect(microToUsd(150_000)).toBe(0.15);
    expect(microToUsd(usdToMicro(0.2))).toBe(0.2);
  });
  it('[FR-197] 0.015 and negative amounts are refused', () => {
    expect(() => usdToMicro(0.015)).toThrow(RangeError);
    expect(() => usdToMicro(-0.01)).toThrow(RangeError);
  });
  it('[FR-197] quota 0 and 1,001 are refused with out_of_bounds', () => {
    expect(codes({ ...doc(), monthlyImportQuota: 0 })).toEqual(['out_of_bounds']);
    expect(codes({ ...doc(), monthlyImportQuota: 1001 })).toEqual(['out_of_bounds']);
    expect(codes({ ...doc(), monthlyImportQuota: 1000 })).toEqual([]);
    expect(codes({ ...doc(), monthlyImportQuota: 1 })).toEqual([]);
  });
  it('[FR-197] maxFiles 11 and maxPages 31 are refused', () => {
    expect(codes({ ...doc(), fileLimits: { maxFiles: 11, maxPages: 30 } })).toEqual([
      'out_of_bounds',
    ]);
    expect(codes({ ...doc(), fileLimits: { maxFiles: 10, maxPages: 31 } })).toEqual([
      'out_of_bounds',
    ]);
    expect(codes({ ...doc(), fileLimits: { maxFiles: 0, maxPages: 30 } })).toEqual([
      'out_of_bounds',
    ]);
  });
  it('[FR-197] model settings bounds and temperature step', () => {
    const set = (s: object) => ({ ...doc(), modelSettings: { [MODEL]: s } });
    const ok = { maxOutputTokens: 2000, temperature: 0.3, timeoutSeconds: 60 };
    expect(codes(set(ok))).toEqual([]);
    expect(codes(set({ ...ok, maxOutputTokens: 499 }))).toEqual(['out_of_bounds']);
    expect(codes(set({ ...ok, maxOutputTokens: 4001 }))).toEqual(['out_of_bounds']);
    expect(codes(set({ ...ok, temperature: 1.1 }))).toEqual(['out_of_bounds']);
    expect(codes(set({ ...ok, temperature: 0.25 }))).toEqual(['out_of_bounds']);
    expect(codes(set({ ...ok, timeoutSeconds: 14 }))).toEqual(['out_of_bounds']);
    expect(codes(set({ ...ok, timeoutSeconds: 61 }))).toEqual(['out_of_bounds']);
  });
  it('[FR-197] spend cap: multiple of 10,000 micro-USD and at most the deploy maximum', () => {
    expect(codes({ ...doc(), spendCapMicroUsd: 150_001 })).toEqual(['out_of_bounds']);
    expect(codes({ ...doc(), spendCapMicroUsd: 0 })).toEqual([]);
    const dev = createAiConfigDocumentSchema({ spendCapMaxMicroUsd: 200_000 });
    expect(codes({ ...doc(), spendCapMicroUsd: 200_000 }, dev)).toEqual([]);
    expect(codes({ ...doc(), spendCapMicroUsd: 210_000 }, dev)).toEqual(['out_of_bounds']);
  });
  it('[FR-199] a `processor` or `region` key in the document is refused', () => {
    expect(AiConfigDocumentSchema.safeParse({ ...doc(), processor: { id: 'other' } }).success).toBe(
      false,
    );
    expect(AiConfigDocumentSchema.safeParse({ ...doc(), region: 'us' }).success).toBe(false);
  });
  it('[FR-196] a non-eu model id is refused', () => {
    expect(AiConfigDocumentSchema.safeParse({ ...doc(), activeModelId: 'us.x.y' }).success).toBe(
      false,
    );
  });
});

describe('[FR-196] approvedModelIds', () => {
  const allowed = [
    { modelId: 'a', benchmark: { synthetic: true } },
    { modelId: 'b', benchmark: { synthetic: false } },
    { modelId: 'c' },
  ];
  it('[FR-196] dev accepts synthetic records, models without a record are never approved', () => {
    expect(approvedModelIds(allowed, 'dev')).toEqual(['a', 'b']);
  });
  it('[NFR-026] prod refuses synthetic records', () => {
    expect(approvedModelIds(allowed, 'prod')).toEqual(['b']);
  });
});
