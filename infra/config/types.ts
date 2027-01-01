// Types of the infra configuration, inferred from the Zod schemas so they never drift.
// [PFR-002] [PFR-004]
import type { z } from 'zod';
import type {
  aiConfigSchema,
  aiModelSchema,
  alarmsConfigSchema,
  apiConfigSchema,
  dockerCacheSchema,
  domainSchema,
  dynamoConfigSchema,
  envConfigSchema,
  envNameSchema,
  importsConfigSchema,
  metricsConfigSchema,
  reportsConfigSchema,
  rulesConfigSchema,
  sharedConfigSchema,
  travelConfigSchema,
} from './schema.ts';

export type EnvName = z.infer<typeof envNameSchema>;
export type DomainConfig = z.infer<typeof domainSchema>;
export type DynamoConfig = z.infer<typeof dynamoConfigSchema>;
export type AiModelConfig = z.infer<typeof aiModelSchema>;
export type AiConfig = z.infer<typeof aiConfigSchema>;
export type ImportsConfig = z.infer<typeof importsConfigSchema>;
export type RulesConfig = z.infer<typeof rulesConfigSchema>;
export type ApiConfig = z.infer<typeof apiConfigSchema>;
export type TravelConfig = z.infer<typeof travelConfigSchema>;
export type ReportsConfig = z.infer<typeof reportsConfigSchema>;
export type MetricsConfig = z.infer<typeof metricsConfigSchema>;
export type AlarmsConfig = z.infer<typeof alarmsConfigSchema>;
export type DockerCacheMode = z.infer<typeof dockerCacheSchema>;

/** Settings shared by both envs (`infra/config/shared.ts`). */
export type SharedConfig = z.infer<typeof sharedConfigSchema>;

/** Static per-env settings (`infra/config/dev.ts`, `infra/config/prod.ts`). */
export type EnvConfig = z.infer<typeof envConfigSchema>;

/** Where the account id came from (plan D4). */
export type AccountSource = 'context' | 'shared' | 'environment' | 'dummy';

/**
 * Result of `resolveConfig(app)`: env config + shared config + context overrides + derived values.
 * In fallback mode (no domain) every derived host is `undefined` (ADR-0014 §6).
 */
export interface ResolvedConfig extends Omit<
  EnvConfig,
  'alarmEmail' | 'fallbackFromEmail' | 'hstsPreload'
> {
  readonly project: SharedConfig['project'];
  readonly region: string;
  readonly account: string;
  readonly accountSource: AccountSource;
  readonly githubOwner: string;
  readonly repo: string;
  /** `<owner>/<repo>`, value of the `Repository` tag. */
  readonly repository: string;
  readonly dmarcReportAddress: string | undefined;
  readonly domain: DomainConfig | undefined;
  readonly domainMode: boolean;
  /** CloudFront alias, e.g. `dev.<domain>` / `app.<domain>`. */
  readonly webHost: string | undefined;
  /** HTTP API custom domain, e.g. `api.dev.<domain>` / `api.<domain>`. */
  readonly apiHost: string | undefined;
  /** SES domain identity, e.g. `dev.<domain>` / `<domain>`. */
  readonly mailDomain: string | undefined;
  /** Custom MAIL FROM domain `bounce.<mailDomain>`. */
  readonly mailFromDomain: string | undefined;
  /** `https://<webHost>`; in fallback mode the CloudFront domain is only known at deploy time. */
  readonly webOrigin: string | undefined;
  readonly alarmEmail: string | undefined;
  readonly fallbackFromEmail: string | undefined;
  /** Env wish AND domain mode (HSTS preload needs a stable custom host). */
  readonly hstsPreload: boolean;
  readonly allowNoDomain: boolean;
  readonly appVersion: string;
  readonly dockerCache: DockerCacheMode | undefined;
  /** Non-fatal findings; the app builder emits them as warning annotations. */
  readonly warnings: readonly string[];
}
