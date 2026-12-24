// Configuration resolution for the CDK app (plan D3, D4, D5; ADR-0014, ADR-0016).
// [PLT-01] [PLT-09] [PFR-002] [PFR-004] [NFR-031]
import type { IConstruct } from 'constructs';
import type { z } from 'zod';
import { devConfig } from './dev.ts';
import { prodConfig } from './prod.ts';
import {
  awsAccountSchema,
  dockerCacheSchema,
  domainNameSchema,
  envConfigSchema,
  envNameSchema,
  hostedZoneIdSchema,
  sharedConfigSchema,
} from './schema.ts';
import { sharedConfig } from './shared.ts';
import type {
  AccountSource,
  DomainConfig,
  EnvConfig,
  EnvName,
  ResolvedConfig,
  SharedConfig,
} from './types.ts';

export type * from './types.ts';
export { devConfig, prodConfig, sharedConfig };

/** Placeholder account for credential-free synth; the CDK CLI refuses to deploy it (plan D4). */
export const DUMMY_ACCOUNT = '000000000000';
export const DEFAULT_APP_VERSION = 'local';

/** Context keys accepted as overrides (plan "Configuration"). */
export const CONTEXT_KEYS = [
  'env',
  'account',
  'qualifier',
  'domainName',
  'hostedZoneId',
  'allowNoDomain',
  'alarmEmail',
  'fallbackFromEmail',
  'emailAllowList',
  'appVersion',
  'dockerCache',
] as const;
export type ContextKey = (typeof CONTEXT_KEYS)[number];

export interface ResolveConfigOptions {
  /** Process environment (CDK_DEFAULT_ACCOUNT, CDK_QUALIFIER). Defaults to `process.env`. */
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  /** Shared config override, for tests. Defaults to `shared.ts`. */
  readonly shared?: SharedConfig;
  /** Per-env config override, for tests. Defaults to `dev.ts` / `prod.ts`. */
  readonly envConfigs?: Readonly<Record<EnvName, EnvConfig>>;
}

export class ConfigError extends Error {
  public override readonly name = 'ConfigError';
}

const DEFAULT_ENV_CONFIGS: Readonly<Record<EnvName, EnvConfig>> = {
  dev: devConfig,
  prod: prodConfig,
};

/** Reads a context value as a trimmed string; undefined, null and '' mean "not set". */
function contextString(scope: IConstruct, key: ContextKey): string | undefined {
  const raw: unknown = scope.node.tryGetContext(key);
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const value = raw.trim();
    return value === '' ? undefined : value;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  throw new ConfigError(`Context "${key}" must be a string, got ${typeof raw}.`);
}

function contextBoolean(scope: IConstruct, key: ContextKey): boolean {
  const value = contextString(scope, key);
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new ConfigError(`Context "${key}" must be "true" or "false", got "${value}".`);
}

function envString(
  processEnv: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = processEnv[key]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function parseWith<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') + ': ' : ''}${issue.message}`)
    .join('; ');
  throw new ConfigError(`Invalid ${label}: ${details}`);
}

function resolveEnvName(scope: IConstruct): EnvName {
  const value = contextString(scope, 'env');
  const parsed = envNameSchema.safeParse(value);
  if (!parsed.success) {
    throw new ConfigError(
      `Missing or invalid context "env" (got ${value === undefined ? 'nothing' : `"${value}"`}): ` +
        'synthesise exactly one env per invocation with -c env=dev or -c env=prod (plan D3).',
    );
  }
  return parsed.data;
}

/** Plan D4: `-c account` > shared.ts `account` > CDK_DEFAULT_ACCOUNT > dummy. */
function resolveAccount(
  scope: IConstruct,
  shared: SharedConfig,
  processEnv: Readonly<Record<string, string | undefined>>,
): { account: string; accountSource: AccountSource } {
  const fromContext = contextString(scope, 'account');
  if (fromContext !== undefined) {
    return {
      account: parseWith(awsAccountSchema, fromContext, 'context "account"'),
      accountSource: 'context',
    };
  }
  if (shared.account !== undefined) return { account: shared.account, accountSource: 'shared' };
  const fromEnv = envString(processEnv, 'CDK_DEFAULT_ACCOUNT');
  if (fromEnv !== undefined) {
    return {
      account: parseWith(awsAccountSchema, fromEnv, 'CDK_DEFAULT_ACCOUNT'),
      accountSource: 'environment',
    };
  }
  return { account: DUMMY_ACCOUNT, accountSource: 'dummy' };
}

/** Plan D5: `-c qualifier` and CDK_QUALIFIER, when set, must equal the env's `cdkQualifier`. */
function checkQualifier(
  scope: IConstruct,
  env: EnvConfig,
  processEnv: Readonly<Record<string, string | undefined>>,
): void {
  const candidates: [string, string | undefined][] = [
    ['-c qualifier', contextString(scope, 'qualifier')],
    ['CDK_QUALIFIER', envString(processEnv, 'CDK_QUALIFIER')],
  ];
  for (const [source, value] of candidates) {
    if (value !== undefined && value !== env.cdkQualifier) {
      throw new ConfigError(
        `Qualifier mismatch: ${source}="${value}" but env "${env.envName}" uses cdkQualifier ` +
          `"${env.cdkQualifier}" (ADR-0016). Each env has its own CDK bootstrap; fix the ` +
          'qualifier or the env.',
      );
    }
  }
}

/** Context `domainName` + `hostedZoneId` (both or neither) override shared.ts `domain`. */
function resolveDomain(scope: IConstruct, shared: SharedConfig): DomainConfig | undefined {
  const name = contextString(scope, 'domainName');
  const hostedZoneId = contextString(scope, 'hostedZoneId');
  if (name === undefined && hostedZoneId === undefined) return shared.domain;
  if (name === undefined || hostedZoneId === undefined) {
    throw new ConfigError(
      'Context "domainName" and "hostedZoneId" must be set together ' +
        '(-c domainName=<name> -c hostedZoneId=<zone id>, ADR-0014).',
    );
  }
  return {
    name: parseWith(domainNameSchema, name.toLowerCase(), 'context "domainName"'),
    hostedZoneId: parseWith(hostedZoneIdSchema, hostedZoneId, 'context "hostedZoneId"'),
  };
}

function hostOf(subdomain: string, domain: string): string {
  return subdomain === '' ? domain : `${subdomain}.${domain}`;
}

function optionalEmail(
  scope: IConstruct,
  key: 'alarmEmail' | 'fallbackFromEmail',
): string | undefined {
  const value = contextString(scope, key);
  if (value === undefined) return undefined;
  return parseWith(envConfigSchema.shape[key], value, `context "${key}"`);
}

const allowListEntrySchema = envConfigSchema.shape.fallbackFromEmail.unwrap();

/**
 * Optional `-c emailAllowList=a@x.org,b@y.org`: parsed, trimmed, each entry validated as an email.
 * Returns undefined when not set. A local override only (deploy.yml never passes it).
 */
function contextEmailAllowList(scope: IConstruct): readonly string[] | undefined {
  const raw = contextString(scope, 'emailAllowList');
  if (raw === undefined) return undefined;
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) return undefined;
  return entries.map((entry) => parseWith(allowListEntrySchema, entry, 'context "emailAllowList"'));
}

/**
 * Builds the configuration of the env selected by `-c env`, from `shared.ts`, `<env>.ts`, the
 * context overrides and the process environment. Throws `ConfigError` on any invalid or
 * contradictory input; returns non-fatal findings in `warnings`.
 */
export function resolveConfig(
  scope: IConstruct,
  options: ResolveConfigOptions = {},
): ResolvedConfig {
  const processEnv = options.processEnv ?? process.env;
  const shared = parseWith(sharedConfigSchema, options.shared ?? sharedConfig, 'shared config');
  const envName = resolveEnvName(scope);
  const env = parseWith(
    envConfigSchema,
    (options.envConfigs ?? DEFAULT_ENV_CONFIGS)[envName],
    `${envName} config`,
  );
  if (env.envName !== envName) {
    throw new ConfigError(`The config for "${envName}" declares envName "${env.envName}".`);
  }

  checkQualifier(scope, env, processEnv);
  const { account, accountSource } = resolveAccount(scope, shared, processEnv);
  const domain = resolveDomain(scope, shared);
  const allowNoDomain = contextBoolean(scope, 'allowNoDomain');
  const warnings: string[] = [];

  if (domain === undefined && env.requireDomain) {
    if (!allowNoDomain) {
      throw new ConfigError(
        `${env.stackPrefix} requires a domain (requireDomain: true, ADR-0014): set "domain" in ` +
          'infra/config/shared.ts or pass -c domainName=<name> -c hostedZoneId=<zone id>. ' +
          'For an early, non-public smoke synth, pass -c allowNoDomain=true.',
      );
    }
    warnings.push(
      `${env.stackPrefix} is synthesised without a domain (-c allowNoDomain=true): default AWS ` +
        'hostnames and Cognito default email (ADR-0014 §6). Not fit for launch.',
    );
  }

  const contextAllowList = contextEmailAllowList(scope);
  const emailAllowList = contextAllowList ?? env.emailAllowList;
  const alarmEmail = optionalEmail(scope, 'alarmEmail') ?? env.alarmEmail;
  const fallbackFromEmail = optionalEmail(scope, 'fallbackFromEmail') ?? env.fallbackFromEmail;
  // [S-2] A non-prod env with an SES identity must restrict recipients: an empty allow list would
  // let the dev stack mail real addresses (and risk the SES reputation).
  if (
    env.envName !== 'prod' &&
    (domain !== undefined || fallbackFromEmail !== undefined) &&
    (emailAllowList ?? []).length === 0
  ) {
    throw new ConfigError(
      `${env.stackPrefix} has an SES identity (domain or fallbackFromEmail) but an empty ` +
        'emailAllowList: set emailAllowList in infra/config/' +
        `${env.envName}.ts (or pass -c emailAllowList=<address>[,<address>] for a local synth) so ` +
        'non-prod mail only reaches approved recipients [NFR-014] (ADR-0016: one shared SES account).',
    );
  }
  const dockerCacheRaw = contextString(scope, 'dockerCache');
  const dockerCache =
    dockerCacheRaw === undefined
      ? undefined
      : parseWith(dockerCacheSchema, dockerCacheRaw, 'context "dockerCache"');

  if (accountSource === 'dummy') {
    warnings.push(
      `No AWS account id (-c account, shared.ts account and CDK_DEFAULT_ACCOUNT are unset): ` +
        `using the dummy ${DUMMY_ACCOUNT}. This assembly is for synth only and cannot be deployed (plan D4).`,
    );
  }
  if (alarmEmail === undefined) {
    warnings.push(
      'alarmEmail is not set: the alarm topic gets no email subscription, so alarms and budget ' +
        'alerts reach nobody (set -c alarmEmail=<address> or alarmEmail in the env config).',
    );
  }
  if (domain === undefined && fallbackFromEmail === undefined) {
    warnings.push(
      'fallbackFromEmail is not set and no domain is configured: no SES identity is created, so ' +
        'the app cannot send email (set -c fallbackFromEmail=<address>, ADR-0014 §6).',
    );
  }

  const webHost = domain && hostOf(env.subdomains.web, domain.name);
  const apiHost = domain && hostOf(env.subdomains.api, domain.name);
  const mailDomain = domain && hostOf(env.subdomains.mail, domain.name);

  return {
    ...env,
    emailAllowList,
    project: shared.project,
    region: shared.region,
    account,
    accountSource,
    githubOwner: shared.githubOwner,
    repo: shared.repo,
    repository: `${shared.githubOwner}/${shared.repo}`,
    dmarcReportAddress: shared.dmarcReportAddress,
    domain,
    domainMode: domain !== undefined,
    webHost,
    apiHost,
    mailDomain,
    mailFromDomain: mailDomain && `bounce.${mailDomain}`,
    webOrigin: webHost && `https://${webHost}`,
    alarmEmail,
    fallbackFromEmail,
    hstsPreload: env.hstsPreload && domain !== undefined,
    allowNoDomain,
    appVersion: contextString(scope, 'appVersion') ?? DEFAULT_APP_VERSION,
    dockerCache,
    warnings,
  };
}
