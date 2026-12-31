// Settings shared by dev and prod (one AWS account, ADR-0016). [PFR-002] [PFR-004]
import type { AiConfig, AiModelConfig, SharedConfig } from './types.ts';

export const sharedConfig: SharedConfig = {
  project: 'truffe-pet-health',
  // account: unknown yet. Resolution order (plan D4): `-c account` > this value >
  // CDK_DEFAULT_ACCOUNT > dummy 000000000000 (synth only, never deployable).
  region: 'eu-west-1',
  // domain: placeholder, undefined until the owner provides the Route 53 domain (ADR-0014).
  // Set `domain: { name: 'example.org', hostedZoneId: 'Z...' }` here (or pass
  // `-c domainName= -c hostedZoneId=`) following the "Add the domain" section of the runbook
  // `docs/runbooks/platform-foundation.md`. Without it, dev uses the fallback of ADR-0014 §6
  // and the prod synth fails unless `-c allowNoDomain=true`.
  // dmarcReportAddress: optional, used only in domain mode for the DMARC `rua` tag.
  githubOwner: 'sktech-msoukah',
  repo: 'truffe-pet-health',
};

/**
 * EEA destination regions of the `eu.` inference profiles (SEC-007-01, NFR-017): one foundation-model ARN per region
 * and model in the `import-worker` policy, no `eu-*` wildcard (it would match London and Zurich). Before activating a
 * model, compare `aws bedrock get-inference-profile` destinations with this list. Not listed means AccessDenied.
 */
export const AI_EEA_REGIONS: AiConfig['eeaRegions'] = [
  'eu-west-1',
  'eu-west-3',
  'eu-central-1',
  'eu-north-1',
  'eu-south-1',
  'eu-south-2',
];

/**
 * Bedrock models the import pipeline may call (007 plan "Configuration", T006 `iam-precheck.md` section 7).
 * Same list in dev and prod. Prices: integer micro-USD per 1M tokens, verified against the AWS Price List
 * (eu-west-1, `eu.` geo profiles, 2026-12-26). This list is the single source of the `import-worker` Bedrock
 * IAM statements and of its `AI_ALLOWED_MODELS` variable (R-10, NFR-027): a change regenerates both.
 */
export const AI_ALLOWED_MODELS: readonly AiModelConfig[] = [
  {
    modelId: 'eu.amazon.nova-lite-v1:0',
    foundationModelId: 'amazon.nova-lite-v1:0',
    prices: { input: 69_000, output: 276_000, cacheRead: 17_250, cacheWrite: 0 },
    supportsCachePoint: false,
    toolChoice: 'any',
  },
  {
    modelId: 'eu.amazon.nova-2-lite-v1:0',
    foundationModelId: 'amazon.nova-2-lite-v1:0',
    prices: { input: 374_000, output: 3_157_000, cacheRead: 93_500, cacheWrite: 0 },
    supportsCachePoint: true,
    toolChoice: 'any',
  },
  {
    modelId: 'eu.anthropic.claude-haiku-4-5-20251001-v1:0',
    foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
    prices: { input: 1_100_000, output: 5_500_000, cacheRead: 110_000, cacheWrite: 1_375_000 },
    supportsCachePoint: true,
    toolChoice: 'tool',
  },
];

/**
 * Dev-only synthetic approval records (CL-10): lets the governance flow be exercised in dev. Nova Lite and Nova 2 Lite
 * only; Haiku has none. Prod uses `AI_ALLOWED_MODELS` unchanged and refuses `synthetic` (schema). Slice 011 records
 * the real NFR-026 pass. See `docs/quality/008-ai-governance-feedback/dev-synthetic-approval.md`.
 */
const DEV_SYNTHETIC_BENCHMARK = {
  reportRef: 'docs/quality/008-ai-governance-feedback/dev-synthetic-approval.md',
  passedOn: '2026-12-28',
  synthetic: true,
} as const;

export const DEV_AI_ALLOWED_MODELS: readonly AiModelConfig[] = AI_ALLOWED_MODELS.map((m) =>
  m.modelId.startsWith('eu.amazon.nova-') ? { ...m, benchmark: DEV_SYNTHETIC_BENCHMARK } : m,
);

/**
 * 009 rules pack (FR-205, data-model §4.4): the partition `RULES#<packId>` of every rules item and the env
 * `RULES_PACK_ID` of `api-rules`, `api-records`, `api-reminders` and `rules-staleness-job` (plan "Configuration").
 */
export const RULES_PACK_ID = 'eu-internal' as const;

/**
 * CD-1 staleness schedule: daily at 06:00 Europe/Paris, one EventBridge Scheduler schedule per env (cost < USD 0.001
 * per month). The owner confirmed `enabled: true` in dev and prod; `false` degrades FR-205 to the back office list.
 */
export const RULES_STALENESS_CRON = '0 6 * * ? *';
export const RULES_STALENESS_TIME_ZONE = 'Europe/Paris';

/** CL-14: default TTL of the in-container `RulesCatalog` cache (10 s; validator 0 to 60,000 ms). */
export const RULES_CATALOG_CACHE_MS = 10_000;

/** CL-15: route throttle of the public `GET /v1/public/rules` (rate 5 / burst 10), same in dev and prod. */
export const PUBLIC_RULES_THROTTLE = { rateLimit: 5, burstLimit: 10 } as const;

/**
 * 010 travel tunables (plan "Configuration", CD-1, CD-2). Same in dev and prod. The per-env `travel` blocks own the
 * `enabled` flags, so the owner can switch the re-evaluator off in one env only.
 */
export const TRAVEL_BATCH_SIZE = 50;
export const TRAVEL_BATCH_WINDOW_SECONDS = 5;
export const TRAVEL_FANOUT_CHUNK_TRIPS = 100;
export const TRAVEL_FANOUT_BUDGET_SECONDS = 240;
