// Shared test fixtures of the ai-config tests (deploy env JSON as the CDK sets it).
export const NOVA_LITE = 'eu.amazon.nova-lite-v1:0';
export const NOVA_2 = 'eu.amazon.nova-2-lite-v1:0';
export const HAIKU = 'eu.anthropic.claude-haiku-4-5-20251001-v1:0';

const bench = { reportRef: 'docs/quality/x.md', passedOn: '2026-12-28', synthetic: true };

export const testEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  APP_ENV: 'dev',
  AI_ALLOWED_MODELS: JSON.stringify([
    { modelId: NOVA_LITE, benchmark: bench },
    { modelId: NOVA_2, benchmark: bench },
    { modelId: HAIKU },
  ]),
  AI_DEFAULTS: JSON.stringify({
    defaultModelId: NOVA_LITE,
    monthlyImportQuota: 20,
    spendCapMicroUsd: 200_000,
    spendCapMaxMicroUsd: 200_000,
    fileLimits: { maxFiles: 10, maxPages: 30 },
  }),
  ...extra,
});

export const STAFF = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
