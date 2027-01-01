import { App, RemovalPolicy } from 'aws-cdk-lib';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DUMMY_ACCOUNT,
  devConfig,
  prodConfig,
  resolveConfig,
  sharedConfig,
  type ResolveConfigOptions,
  type ResolvedConfig,
  type SharedConfig,
} from '../config/index.ts';
import {
  classifyRegion,
  envConfigSchema,
  FREE_TIER_PROVISIONED_UNITS,
  LAUNCH_ALARM_NAMES,
} from '../config/schema.ts';
import { synth, synthContext, TEST_DOMAIN } from './helpers/synth.ts';

const DOMAIN = { domainName: 'example.org', hostedZoneId: 'Z0000000000000000TEST' };
// dev needs an allow list as soon as it has an SES identity ([S-2]); the shipped dev config has none.
const NO_PROCESS_ENV: ResolveConfigOptions = {
  processEnv: {},
  envConfigs: { dev: { ...devConfig, emailAllowList: ['qa@example.org'] }, prod: prodConfig },
};

function resolve(
  context: Record<string, unknown>,
  options: ResolveConfigOptions = NO_PROCESS_ENV,
): ResolvedConfig {
  return resolveConfig(new App({ context }), options);
}

function withShared(overrides: Partial<SharedConfig>): ResolveConfigOptions {
  return { ...NO_PROCESS_ENV, shared: { ...sharedConfig, ...overrides } };
}

describe('resolveConfig: env selection and static values', () => {
  it('[PFR-002] requires -c env=dev|prod (one env per synth)', () => {
    expect(() => resolve({})).toThrow(ConfigError);
    expect(() => resolve({})).toThrow(/-c env=dev or -c env=prod/);
    expect(() => resolve({ env: 'staging' })).toThrow(/"staging"/);
  });

  it('[PFR-002] resolves dev with qualifier tphdev, stack prefix and shared settings', () => {
    const config = resolve({ env: 'dev' });
    expect(config).toMatchObject({
      envName: 'dev',
      cdkQualifier: 'tphdev',
      stackPrefix: 'TruffePetHealth-Dev',
      project: 'truffe-pet-health',
      region: 'eu-west-1',
      githubOwner: 'sktech-msoukah',
      repo: 'truffe-pet-health',
      repository: 'sktech-msoukah/truffe-pet-health',
      requireDomain: false,
      removalPolicy: RemovalPolicy.DESTROY,
      pitr: { enabled: false },
      deletionProtection: false,
      autoDeleteObjects: true,
      logRetentionDays: 30,
      apiThrottle: { rateLimit: 10, burstLimit: 20 },
      budgetUsd: 20,
      appVersion: 'local',
      dockerCache: undefined,
    });
    expect(config.accountBudgetUsd).toBeUndefined();
    expect(config.malwareScan).toMatchObject({ maxConcurrency: 2, selftest: true });
  });

  it('[PFR-002] resolves prod with qualifier tphprod and RETAIN/PITR 35 d/deletion protection', () => {
    const config = resolve({ env: 'prod', allowNoDomain: 'true' });
    expect(config).toMatchObject({
      envName: 'prod',
      cdkQualifier: 'tphprod',
      stackPrefix: 'TruffePetHealth-Prod',
      removalPolicy: RemovalPolicy.RETAIN,
      pitr: { enabled: true, recoveryPeriodInDays: 35 },
      deletionProtection: true,
      autoDeleteObjects: false,
      apiThrottle: { rateLimit: 50, burstLimit: 100 },
      budgetUsd: 60,
      accountBudgetUsd: 80,
    });
    expect(config.malwareScan).toMatchObject({ maxConcurrency: 5, selftest: false });
    expect(config.dynamo.billing).toBe('onDemand');
  });

  it('[NFR-031] dev provisioned DynamoDB capacity totals exactly the 25/25 free tier', () => {
    const { dynamo } = devConfig;
    if (dynamo.billing !== 'provisioned') throw new Error('dev must be provisioned');
    const total = (kind: 'read' | 'write'): number =>
      [dynamo.main, dynamo.audit].reduce(
        (sum, t) => sum + t.base[kind] + t.gsi1[kind] + t.gsi2[kind],
        0,
      );
    expect(total('read')).toBe(FREE_TIER_PROVISIONED_UNITS);
    expect(total('write')).toBe(FREE_TIER_PROVISIONED_UNITS);
  });

  it('[NFR-031] rejects a dev config above the provisioned free tier', () => {
    const tooBig = {
      ...devConfig,
      dynamo: {
        billing: 'provisioned',
        main: {
          base: { read: 20, write: 8 },
          gsi1: { read: 6, write: 5 },
          gsi2: { read: 3, write: 3 },
        },
        audit: {
          base: { read: 2, write: 3 },
          gsi1: { read: 1, write: 3 },
          gsi2: { read: 2, write: 3 },
        },
      },
    };
    expect(envConfigSchema.safeParse(tooBig).success).toBe(false);
    expect(() =>
      resolve(
        { env: 'dev' },
        { processEnv: {}, envConfigs: { dev: tooBig as never, prod: prodConfig } },
      ),
    ).toThrow(/free tier/);
  });
});

describe('resolveConfig: context overrides', () => {
  it('[PFR-002] [PFR-004] applies every context override', () => {
    const config = resolve({
      env: 'dev',
      account: '123456789012',
      qualifier: 'tphdev',
      ...DOMAIN,
      alarmEmail: 'ops@example.org',
      fallbackFromEmail: 'noreply@example.org',
      appVersion: '1.2.3',
      dockerCache: 'gha',
      allowNoDomain: 'true',
    });
    expect(config).toMatchObject({
      account: '123456789012',
      accountSource: 'context',
      domain: { name: 'example.org', hostedZoneId: 'Z0000000000000000TEST' },
      alarmEmail: 'ops@example.org',
      fallbackFromEmail: 'noreply@example.org',
      appVersion: '1.2.3',
      dockerCache: 'gha',
      allowNoDomain: true,
    });
    expect(config.warnings).toEqual([]);
  });

  it('[PFR-004] context domain overrides the shared.ts domain', () => {
    const options = withShared({ domain: { name: 'shared.org', hostedZoneId: 'ZSHARED' } });
    expect(resolve({ env: 'dev' }, options).domain?.name).toBe('shared.org');
    expect(resolve({ env: 'dev', ...DOMAIN }, options).domain).toEqual({
      name: 'example.org',
      hostedZoneId: 'Z0000000000000000TEST',
    });
  });

  it('[PFR-004] requires domainName and hostedZoneId together', () => {
    expect(() => resolve({ env: 'dev', domainName: 'example.org' })).toThrow(/set together/);
    expect(() => resolve({ env: 'dev', hostedZoneId: 'Z123' })).toThrow(/set together/);
  });

  it('[PFR-002] rejects invalid override values', () => {
    expect(() => resolve({ env: 'dev', account: '1234' })).toThrow(/12-digit/);
    expect(() => resolve({ env: 'dev', alarmEmail: 'not-an-email' })).toThrow(/alarmEmail/);
    expect(() => resolve({ env: 'dev', dockerCache: 'registry' })).toThrow(/dockerCache/);
    expect(() => resolve({ env: 'dev', allowNoDomain: 'yes' })).toThrow(/"true" or "false"/);
    expect(() => resolve({ env: 'dev', domainName: 'bad_domain', hostedZoneId: 'Z1' })).toThrow(
      /domainName/,
    );
  });

  it('[PFR-002] treats empty context strings as unset and accepts boolean context', () => {
    const config = resolve({ env: 'prod', alarmEmail: '', account: ' ', allowNoDomain: true });
    expect(config.alarmEmail).toBeUndefined();
    expect(config.accountSource).toBe('dummy');
    expect(config.allowNoDomain).toBe(true);
  });
});

describe('resolveConfig: account resolution (plan D4)', () => {
  const ENV_ACCOUNT = { processEnv: { CDK_DEFAULT_ACCOUNT: '222222222222' } };

  it('[PFR-002] step 1: -c account wins over shared.ts and CDK_DEFAULT_ACCOUNT', () => {
    const config = resolve(
      { env: 'dev', account: '111111111111' },
      { ...ENV_ACCOUNT, shared: { ...sharedConfig, account: '333333333333' } },
    );
    expect(config.account).toBe('111111111111');
    expect(config.accountSource).toBe('context');
  });

  it('[PFR-002] step 2: shared.ts account wins over CDK_DEFAULT_ACCOUNT', () => {
    const config = resolve(
      { env: 'dev' },
      { ...ENV_ACCOUNT, shared: { ...sharedConfig, account: '333333333333' } },
    );
    expect(config.account).toBe('333333333333');
    expect(config.accountSource).toBe('shared');
  });

  it('[PFR-002] step 3: CDK_DEFAULT_ACCOUNT when nothing else is set', () => {
    const config = resolve({ env: 'dev' }, ENV_ACCOUNT);
    expect(config.account).toBe('222222222222');
    expect(config.accountSource).toBe('environment');
    expect(config.warnings.some((w) => w.includes(DUMMY_ACCOUNT))).toBe(false);
  });

  it('[PFR-002] step 4: dummy 000000000000 with a warning', () => {
    const config = resolve({ env: 'dev' });
    expect(config.account).toBe(DUMMY_ACCOUNT);
    expect(config.accountSource).toBe('dummy');
    expect(config.warnings.some((w) => w.includes(DUMMY_ACCOUNT) && w.includes('D4'))).toBe(true);
  });

  it('[PFR-002] defaults to process.env when no processEnv is given', () => {
    const previous = process.env.CDK_DEFAULT_ACCOUNT;
    process.env.CDK_DEFAULT_ACCOUNT = '444444444444';
    try {
      expect(resolveConfig(new App({ context: { env: 'dev' } })).account).toBe('444444444444');
    } finally {
      if (previous === undefined) delete process.env.CDK_DEFAULT_ACCOUNT;
      else process.env.CDK_DEFAULT_ACCOUNT = previous;
    }
  });
});

describe('resolveConfig: qualifier check (plan D5)', () => {
  it('[PFR-002] accepts an equal -c qualifier or CDK_QUALIFIER', () => {
    expect(resolve({ env: 'dev', qualifier: 'tphdev' }).cdkQualifier).toBe('tphdev');
    expect(
      resolve({ env: 'prod', allowNoDomain: 'true' }, { processEnv: { CDK_QUALIFIER: 'tphprod' } })
        .cdkQualifier,
    ).toBe('tphprod');
  });

  it('[PFR-002] fails on a -c qualifier mismatch', () => {
    expect(() => resolve({ env: 'dev', qualifier: 'tphprod' })).toThrow(
      /Qualifier mismatch: -c qualifier="tphprod".*"tphdev"/,
    );
    expect(() => resolve({ env: 'dev', qualifier: 'hnb659fds' })).toThrow(ConfigError);
  });

  it('[PFR-002] fails on a CDK_QUALIFIER mismatch', () => {
    expect(() =>
      resolve({ env: 'prod', allowNoDomain: 'true' }, { processEnv: { CDK_QUALIFIER: 'tphdev' } }),
    ).toThrow(/Qualifier mismatch: CDK_QUALIFIER="tphdev".*"tphprod"/);
  });

  it('[PFR-002] checks both sources: an equal -c qualifier does not hide a CDK_QUALIFIER mismatch', () => {
    expect(() =>
      resolve({ env: 'dev', qualifier: 'tphdev' }, { processEnv: { CDK_QUALIFIER: 'tphprod' } }),
    ).toThrow(/Qualifier mismatch: CDK_QUALIFIER="tphprod".*"tphdev"/);
    expect(() =>
      resolve({ env: 'dev', qualifier: 'tphprod' }, { processEnv: { CDK_QUALIFIER: 'tphdev' } }),
    ).toThrow(/Qualifier mismatch: -c qualifier="tphprod".*"tphdev"/);
    expect(
      resolve({ env: 'dev', qualifier: 'tphdev' }, { processEnv: { CDK_QUALIFIER: 'tphdev' } })
        .cdkQualifier,
    ).toBe('tphdev');
  });

  it('[PLT-01] [PFR-002] a -c qualifier mismatch fails the whole synth', () => {
    expect(() => synth({ env: 'dev', context: { qualifier: 'tphprod' } })).toThrow(
      /Qualifier mismatch: -c qualifier="tphprod"/,
    );
    expect(() =>
      synth({ env: 'prod', allowNoDomain: true, context: { qualifier: 'tphdev' } }),
    ).toThrow(/Qualifier mismatch: -c qualifier="tphdev"/);
  });
});

describe('resolveConfig: requireDomain (ADR-0014)', () => {
  it('[PFR-004] [PLT-09] prod without a domain fails naming ADR-0014 and -c allowNoDomain=true', () => {
    expect(() => resolve({ env: 'prod' })).toThrow(ConfigError);
    expect(() => resolve({ env: 'prod' })).toThrow(/ADR-0014/);
    expect(() => resolve({ env: 'prod' })).toThrow(/-c allowNoDomain=true/);
    expect(() => resolve({ env: 'prod', allowNoDomain: 'false' })).toThrow(/ADR-0014/);
  });

  it('[PFR-004] [PLT-09] -c allowNoDomain=true lets prod synthesise without a domain, with a warning', () => {
    const config = resolve({ env: 'prod', allowNoDomain: 'true' });
    expect(config.domainMode).toBe(false);
    expect(config.allowNoDomain).toBe(true);
    expect(config.warnings.some((w) => w.includes('allowNoDomain'))).toBe(true);
  });

  it('[PFR-004] prod with a domain needs no allowNoDomain', () => {
    expect(resolve({ env: 'prod', ...DOMAIN }).domainMode).toBe(true);
  });

  it('[PFR-004] dev without a domain is allowed (requireDomain false)', () => {
    expect(resolve({ env: 'dev' }).domainMode).toBe(false);
  });
});

describe('resolveConfig: derived hosts', () => {
  it('[PLT-09] [PFR-004] dev domain mode: dev.<d>, api.dev.<d>, dev.<d>', () => {
    const config = resolve({ env: 'dev', ...DOMAIN });
    expect(config).toMatchObject({
      domainMode: true,
      webHost: 'dev.example.org',
      apiHost: 'api.dev.example.org',
      mailDomain: 'dev.example.org',
      mailFromDomain: 'bounce.dev.example.org',
      webOrigin: 'https://dev.example.org',
      hstsPreload: false,
    });
    expect(config.extraCorsOrigins).toEqual(['http://localhost:5173']);
  });

  it('[PLT-09] [PFR-004] prod domain mode: app.<d>, api.<d>, <d>, HSTS preload on', () => {
    const config = resolve({ env: 'prod', ...DOMAIN });
    expect(config).toMatchObject({
      webHost: 'app.example.org',
      apiHost: 'api.example.org',
      mailDomain: 'example.org',
      mailFromDomain: 'bounce.example.org',
      webOrigin: 'https://app.example.org',
      hstsPreload: true,
    });
    expect(config.extraCorsOrigins).toEqual([]);
  });

  it('[PLT-09] [PFR-004] fallback mode: every derived host undefined, no HSTS preload', () => {
    for (const config of [
      resolve({ env: 'dev' }),
      resolve({ env: 'prod', allowNoDomain: 'true' }),
    ]) {
      expect(config).toMatchObject({
        domain: undefined,
        domainMode: false,
        webHost: undefined,
        apiHost: undefined,
        mailDomain: undefined,
        mailFromDomain: undefined,
        webOrigin: undefined,
        hstsPreload: false,
      });
    }
  });

  it('[PFR-004] lower-cases the context domain name', () => {
    expect(resolve({ env: 'dev', domainName: 'Example.ORG', hostedZoneId: 'Z1' }).webHost).toBe(
      'dev.example.org',
    );
  });
});

describe('resolveConfig: warnings', () => {
  it('[NFR-031] [PFR-004] warns about missing alarmEmail, fallbackFromEmail and the dummy account', () => {
    const { warnings } = resolve({ env: 'dev' });
    expect(warnings).toHaveLength(3);
    expect(warnings.some((w) => w.startsWith('alarmEmail is not set'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('fallbackFromEmail is not set'))).toBe(true);
    expect(warnings.some((w) => w.includes(DUMMY_ACCOUNT))).toBe(true);
  });

  it('[NFR-031] no alarmEmail warning once it is set', () => {
    const { warnings } = resolve({ env: 'dev', alarmEmail: 'ops@example.org' });
    expect(warnings.some((w) => w.includes('alarmEmail'))).toBe(false);
  });

  it('[PFR-004] no fallbackFromEmail warning when set, or in domain mode', () => {
    const set = resolve({ env: 'dev', fallbackFromEmail: 'noreply@example.org' });
    expect(set.warnings.some((w) => w.includes('fallbackFromEmail'))).toBe(false);
    const domainMode = resolve({ env: 'dev', ...DOMAIN });
    expect(domainMode.warnings.some((w) => w.includes('fallbackFromEmail'))).toBe(false);
  });

  it('[PFR-002] no warning at all when account, alarmEmail and domain are set', () => {
    const { warnings } = resolve({
      env: 'prod',
      account: '123456789012',
      alarmEmail: 'ops@example.org',
      ...DOMAIN,
    });
    expect(warnings).toEqual([]);
  });

  it('[PFR-002] the shipped shared config leaves account and domain unset', () => {
    expect(sharedConfig.account).toBeUndefined();
    expect(sharedConfig.domain).toBeUndefined();
    expect(devConfig.alarmEmail).toBeUndefined();
    expect(prodConfig.alarmEmail).toBeUndefined();
  });
});

describe('test helper synth() (tasks.md "Format", PFR-003)', () => {
  it('[PFR-003] builds the context: env, bundling disabled, domain and allowNoDomain, extra context last', () => {
    // The cross-stack reference strength comes from cdk.json, like in the CLI.
    const strength = { '@aws-cdk/core:defaultCrossStackReferences': 'weak' };
    expect(synthContext({ env: 'dev' })).toEqual({
      env: 'dev',
      'aws:cdk:bundling-stacks': [],
      ...strength,
    });
    expect(
      synthContext({ env: 'prod', domain: true, allowNoDomain: true, context: { env: 'dev' } }),
    ).toEqual({
      env: 'dev',
      'aws:cdk:bundling-stacks': [],
      ...strength,
      domainName: TEST_DOMAIN.name,
      hostedZoneId: TEST_DOMAIN.hostedZoneId,
      allowNoDomain: 'true',
    });
    expect(synthContext({ env: 'dev', domain: false })).not.toHaveProperty('domainName');
  });

  it('[PFR-003] pins the account to 000000000000 and ignores the host CDK_DEFAULT_ACCOUNT/CDK_QUALIFIER', () => {
    const previous = {
      CDK_DEFAULT_ACCOUNT: process.env.CDK_DEFAULT_ACCOUNT,
      CDK_QUALIFIER: process.env.CDK_QUALIFIER,
    };
    process.env.CDK_DEFAULT_ACCOUNT = '999999999999';
    process.env.CDK_QUALIFIER = 'tphprod';
    try {
      const result = synth({ env: 'dev' });
      expect(result.config.account).toBe(DUMMY_ACCOUNT);
      expect(result.config.cdkQualifier).toBe('tphdev');
      for (const stack of result.stackList) expect(stack.account).toBe('000000000000');
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it.each([
    { env: 'dev' },
    { env: 'prod', allowNoDomain: true },
    { env: 'dev', domain: true },
  ] as const)(
    '[PFR-003] [PLT-01] %o synthesises with no context lookup left to resolve',
    (options) => {
      const result = synth(options);
      expect(result.app.synth().manifest.missing ?? []).toEqual([]);
      expect(Object.keys(result.templates).length).toBe(result.stackList.length);
      if ('domain' in options) expect(() => result.template('EdgeCert')).not.toThrow();
      else expect(() => result.template('EdgeCert')).toThrow(/not synthesised/);
    },
  );
});

describe('resolveConfig: [S-2] non-prod SES identity requires an email allow list', () => {
  const withList = (list: readonly string[]): ResolveConfigOptions => ({
    processEnv: {},
    envConfigs: { dev: { ...devConfig, emailAllowList: list }, prod: prodConfig },
  });
  const domainCtx = { env: 'dev', ...DOMAIN };

  it('fails for dev with a domain and an empty list', () => {
    expect(() => resolve(domainCtx, withList([]))).toThrow(/empty emailAllowList/);
  });
  it('fails for dev with fallbackFromEmail and an empty list', () => {
    expect(() =>
      resolve({ env: 'dev', fallbackFromEmail: 'noreply@example.org' }, withList([])),
    ).toThrow(ConfigError);
  });
  it('passes for dev with a domain and a non-empty list', () => {
    expect(() => resolve(domainCtx, withList(['qa@example.org']))).not.toThrow();
  });
  it('passes for dev without an identity and an empty list', () => {
    expect(() => resolve({ env: 'dev' }, withList([]))).not.toThrow();
  });
  it('does not apply to prod', () => {
    expect(() => resolve({ env: 'prod', ...DOMAIN }, withList([]))).not.toThrow();
  });
  it('names NFR-014 and ADR-0016 and the context override in the error', () => {
    expect(() => resolve(domainCtx, withList([]))).toThrow(/NFR-014.*ADR-0016/s);
    expect(() => resolve(domainCtx, withList([]))).toThrow(/-c emailAllowList/);
  });

  describe('-c emailAllowList override', () => {
    it('parses, trims and replaces the config value', () => {
      const config = resolve(
        { ...domainCtx, emailAllowList: ' a@allowlist.test , b@allowlist.test ,' },
        withList(['other@allowlist.test']),
      );
      expect(config.emailAllowList).toEqual(['a@allowlist.test', 'b@allowlist.test']);
    });
    it('makes the guard pass with an empty config list', () => {
      const config = resolve({ ...domainCtx, emailAllowList: 'qa@allowlist.test' }, withList([]));
      expect(config.emailAllowList).toEqual(['qa@allowlist.test']);
    });
    it('fails on an invalid entry', () => {
      expect(() =>
        resolve({ ...domainCtx, emailAllowList: 'ok@allowlist.test,not-an-email' }, withList([])),
      ).toThrow(/context "emailAllowList"/);
    });
    it('an empty override keeps the config value', () => {
      const config = resolve(
        { ...domainCtx, emailAllowList: ' , ' },
        withList(['k@allowlist.test']),
      );
      expect(config.emailAllowList).toEqual(['k@allowlist.test']);
    });
  });
});

describe('008 AI governance deploy config (CL-05, CL-10, CD-3)', () => {
  const withAi = (base: typeof devConfig, ai: Partial<typeof devConfig.ai>) =>
    envConfigSchema.safeParse({ ...base, ai: { ...base.ai, ...ai } });

  it('[NFR-031] cap defaults, maxima and guards per env', () => {
    expect(devConfig.ai).toMatchObject({
      spendCapDefaultMicroUsd: 200_000,
      spendCapMaxMicroUsd: 200_000,
      spendGuardMicroUsd: 250_000,
    });
    expect(prodConfig.ai).toMatchObject({
      spendCapDefaultMicroUsd: 10_000_000,
      spendCapMaxMicroUsd: 20_000_000,
      spendGuardMicroUsd: 25_000_000,
    });
    expect(envConfigSchema.safeParse(devConfig).success).toBe(true);
    expect(envConfigSchema.safeParse(prodConfig).success).toBe(true);
  });

  it('[CL-05] refuses a guard of 1.2 x the cap maximum, accepts exactly 1.25 x', () => {
    expect(withAi(prodConfig, { spendGuardMicroUsd: 24_000_000 }).success).toBe(false);
    expect(withAi(prodConfig, { spendGuardMicroUsd: 25_000_000 }).success).toBe(true);
  });

  it('[CL-05] refuses a default cap above the maximum', () => {
    expect(withAi(devConfig, { spendCapDefaultMicroUsd: 200_001 }).success).toBe(false);
  });

  it('[CL-10] dev has synthetic records for Nova Lite and Nova 2 Lite only; prod has none', () => {
    const synthetic = devConfig.ai.allowedModels
      .filter((m) => m.benchmark?.synthetic === true)
      .map((m) => m.modelId);
    expect(synthetic).toEqual(['eu.amazon.nova-lite-v1:0', 'eu.amazon.nova-2-lite-v1:0']);
    expect(devConfig.ai.allowedModels.at(2)?.benchmark).toBeUndefined();
    expect(prodConfig.ai.allowedModels.every((m) => m.benchmark === undefined)).toBe(true);
  });

  it('[NFR-026] prod refuses a synthetic benchmark record', () => {
    const models = prodConfig.ai.allowedModels.map((m, i) =>
      i === 0
        ? {
            ...m,
            benchmark: { reportRef: 'docs/x.md', passedOn: '2026-12-28', synthetic: true },
          }
        : m,
    );
    expect(withAi(prodConfig, { allowedModels: models }).success).toBe(false);
    const real = models.map((m) =>
      m.benchmark === undefined ? m : { ...m, benchmark: { ...m.benchmark, synthetic: false } },
    );
    expect(withAi(prodConfig, { allowedModels: real }).success).toBe(true);
  });

  it('[NFR-017] [CL-10] every eeaRegions entry classifies eu; a default model outside the list is refused', () => {
    expect(devConfig.ai.eeaRegions.every((r) => classifyRegion(r) === 'eu')).toBe(true);
    expect(classifyRegion('eu-west-2')).toBe('other');
    expect(withAi(devConfig, { defaultModelId: 'eu.other:0' }).success).toBe(false);
  });

  it('[PFR-002] dev and prod synth with the new keys', () => {
    expect(() => synth({ env: 'dev' })).not.toThrow();
    expect(() => synth({ env: 'prod', allowNoDomain: true })).not.toThrow();
  });
});

describe('009 rules engine and public rules deploy config (FR-205, NFR-031, CD-1, CD-2, CL-14, CL-15)', () => {
  const withRules = (base: typeof devConfig, rules: Partial<typeof devConfig.rules>) =>
    envConfigSchema.safeParse({ ...base, rules: { ...base.rules, ...rules } });
  const withApi = (base: typeof devConfig, api: Partial<typeof devConfig.api>) =>
    envConfigSchema.safeParse({ ...base, api: { ...base.api, ...api } });

  it('[FR-205] rules pack, staleness schedule on in dev and prod, cache 10,000 ms', () => {
    for (const config of [devConfig, prodConfig]) {
      expect(config.rules).toEqual({
        packId: 'eu-internal',
        stalenessSchedule: { enabled: true, cron: '0 6 * * ? *', timeZone: 'Europe/Paris' },
        catalogCacheMs: 10_000,
      });
    }
  });

  it('[CL-15] public rules route throttle is rate 5 / burst 10 in dev and prod', () => {
    expect(devConfig.api.publicRulesThrottle).toEqual({ rateLimit: 5, burstLimit: 10 });
    expect(prodConfig.api.publicRulesThrottle).toEqual({ rateLimit: 5, burstLimit: 10 });
  });

  it('[CL-14] refuses a catalogue cache of 70,000 ms; accepts the 0 and 60,000 bounds', () => {
    expect(withRules(devConfig, { catalogCacheMs: 70_000 }).success).toBe(false);
    expect(withRules(devConfig, { catalogCacheMs: 60_001 }).success).toBe(false);
    expect(withRules(devConfig, { catalogCacheMs: -1 }).success).toBe(false);
    expect(withRules(devConfig, { catalogCacheMs: 0 }).success).toBe(true);
    expect(withRules(devConfig, { catalogCacheMs: 60_000 }).success).toBe(true);
  });

  it('[CD-1] accepts the staleness schedule switched off (degraded FR-205) and refuses a malformed cron', () => {
    expect(
      withRules(prodConfig, {
        stalenessSchedule: { enabled: false, cron: '0 6 * * ? *', timeZone: 'Europe/Paris' },
      }).success,
    ).toBe(true);
    expect(
      withRules(devConfig, {
        stalenessSchedule: { enabled: true, cron: 'daily at six', timeZone: 'Europe/Paris' },
      }).success,
    ).toBe(false);
  });

  it('[NFR-011] refuses a non-positive public rules throttle', () => {
    expect(
      withApi(devConfig, { publicRulesThrottle: { rateLimit: 0, burstLimit: 10 } }).success,
    ).toBe(false);
    expect(
      withApi(prodConfig, { publicRulesThrottle: { rateLimit: 5, burstLimit: 0 } }).success,
    ).toBe(false);
  });

  it('[PFR-002] dev and prod synth with the 009 keys', () => {
    expect(() => synth({ env: 'dev' })).not.toThrow();
    expect(() => synth({ env: 'prod', allowNoDomain: true })).not.toThrow();
  });
});

describe('010 travel deploy config (NFR-031, CD-1, CD-2, CD-3, CD-4)', () => {
  const withTravel = (base: typeof devConfig, travel: unknown) =>
    envConfigSchema.safeParse({ ...base, travel });
  const travelOf = (base: typeof devConfig) => structuredClone(base.travel);

  it('[NFR-031] shipped values per env: re-evaluator on (CD-1), self-invoke fan-out, alarms and daily refresh off', () => {
    for (const config of [devConfig, prodConfig]) {
      expect(config.travel).toEqual({
        reevaluator: { enabled: true, batchSize: 50, batchWindowSeconds: 5 },
        fanout: { mode: 'self-invoke', chunkTrips: 100, budgetSeconds: 240 },
        alarms: { enabled: false },
        dailyRefresh: { enabled: false },
      });
    }
    expect(envConfigSchema.safeParse(devConfig).success).toBe(true);
    expect(envConfigSchema.safeParse(prodConfig).success).toBe(true);
  });

  it('[CD-1] accepts the re-evaluator switched off, and the batch bounds 1 and 100', () => {
    const off = travelOf(devConfig);
    off.reevaluator.enabled = false;
    expect(withTravel(devConfig, off).success).toBe(true);
    for (const batchSize of [1, 100]) {
      const t = travelOf(devConfig);
      t.reevaluator.batchSize = batchSize;
      expect(withTravel(devConfig, t).success).toBe(true);
    }
  });

  it('[CD-1] refuses a batch of 0 or 101 and a batch window of 61 s or -1 s', () => {
    for (const batchSize of [0, 101]) {
      const t = travelOf(devConfig);
      t.reevaluator.batchSize = batchSize;
      expect(withTravel(devConfig, t).success).toBe(false);
    }
    const window = travelOf(prodConfig);
    window.reevaluator.batchWindowSeconds = 61;
    expect(withTravel(prodConfig, window).success).toBe(false);
    window.reevaluator.batchWindowSeconds = -1;
    expect(withTravel(prodConfig, window).success).toBe(false);
  });

  it('[CD-2] refuses a budget of 280 s, and accepts the 30 and 270 s bounds', () => {
    const over = travelOf(devConfig);
    over.fanout.budgetSeconds = 280;
    expect(withTravel(devConfig, over).success).toBe(false);
    for (const budgetSeconds of [30, 270]) {
      const t = travelOf(devConfig);
      t.fanout.budgetSeconds = budgetSeconds;
      expect(withTravel(devConfig, t).success).toBe(true);
    }
  });

  it('[CD-2] refuses chunkTrips outside 10 to 500', () => {
    for (const chunkTrips of [9, 501]) {
      const t = travelOf(prodConfig);
      t.fanout.chunkTrips = chunkTrips;
      expect(withTravel(prodConfig, t).success).toBe(false);
    }
  });

  it('[CD-2] refuses fanout.mode sqs (self-invoke only in 010)', () => {
    const t = { ...travelOf(devConfig), fanout: { ...devConfig.travel.fanout, mode: 'sqs' } };
    expect(withTravel(devConfig, t).success).toBe(false);
  });

  it('[CD-3] refuses alarms.enabled true', () => {
    const t = { ...travelOf(devConfig), alarms: { enabled: true } };
    expect(withTravel(devConfig, t).success).toBe(false);
  });

  it('[CD-4] refuses dailyRefresh.enabled true', () => {
    const t = { ...travelOf(prodConfig), dailyRefresh: { enabled: true } };
    expect(withTravel(prodConfig, t).success).toBe(false);
  });

  it('[NFR-031] dev and prod synth with the 010 travel keys', () => {
    expect(() => synth({ env: 'dev' })).not.toThrow();
    expect(() => synth({ env: 'prod', allowNoDomain: true })).not.toThrow();
  });
});

describe('011 launch readiness deploy config (FR-177, FR-206, NFR-029, CD-1, CD-2, CD-6, CL-26)', () => {
  const parse = (base: typeof devConfig, patch: Record<string, unknown>) =>
    envConfigSchema.safeParse({ ...structuredClone(base), ...patch });
  const RT = { rateLimit: 0.25, burstLimit: 2 };

  it('[CD-2] shipped reports values: enabled, 20 an hour, valid in dev and prod', () => {
    for (const config of [devConfig, prodConfig]) {
      expect(config.reports).toEqual({
        enabled: true,
        rateLimitPerHour: 20,
        routeThrottle: { rateLimit: 0.25, burstLimit: 2 },
      });
      expect(envConfigSchema.safeParse(config).success).toBe(true);
    }
  });

  it('[CL-26] reports.rateLimitPerHour accepts 1 and 100, refuses 0, 101 and a fraction', () => {
    for (const rateLimitPerHour of [1, 100]) {
      expect(
        parse(devConfig, { reports: { enabled: true, rateLimitPerHour, routeThrottle: RT } })
          .success,
      ).toBe(true);
    }
    for (const rateLimitPerHour of [0, 101, 2.5]) {
      expect(
        parse(prodConfig, { reports: { enabled: true, rateLimitPerHour, routeThrottle: RT } })
          .success,
      ).toBe(false);
    }
  });

  it('[S-1] reports.routeThrottle accepts rate 0.1 to 0.5 and burst 1 to 5, refuses beyond', () => {
    const ok = [
      { rateLimit: 0.1, burstLimit: 1 },
      { rateLimit: 0.5, burstLimit: 5 },
    ];
    for (const routeThrottle of ok) {
      expect(
        parse(devConfig, { reports: { enabled: true, rateLimitPerHour: 20, routeThrottle } })
          .success,
      ).toBe(true);
    }
    const bad = [
      { rateLimit: 0.05, burstLimit: 2 },
      { rateLimit: 1, burstLimit: 2 },
      { rateLimit: 0.25, burstLimit: 0 },
      { rateLimit: 0.25, burstLimit: 6 },
    ];
    for (const routeThrottle of bad) {
      expect(
        parse(prodConfig, { reports: { enabled: true, rateLimitPerHour: 20, routeThrottle } })
          .success,
      ).toBe(false);
    }
  });

  it('[CD-1] shipped metrics values: aggregator on, batch 100, window 60 s', () => {
    for (const config of [devConfig, prodConfig]) {
      expect(config.metrics).toEqual({
        aggregator: { enabled: true, batchSize: 100, batchWindowSeconds: 60 },
      });
    }
  });

  it('[CD-1] metrics.aggregator batch bounds 1 to 1000, window bounds 0 to 300', () => {
    const metrics = (batchSize: number, batchWindowSeconds: number) => ({
      aggregator: { enabled: true, batchSize, batchWindowSeconds },
    });
    for (const [b, w] of [
      [1, 0],
      [1000, 300],
    ] as const) {
      expect(parse(devConfig, { metrics: metrics(b, w) }).success, `${b}/${w}`).toBe(true);
    }
    for (const [b, w] of [
      [0, 60],
      [1001, 60],
      [100, -1],
      [100, 301],
    ] as const) {
      expect(parse(prodConfig, { metrics: metrics(b, w) }).success, `${b}/${w}`).toBe(false);
    }
  });

  it('[CD-6] every launch alarm flag is false in dev and prod (owner decides at the end of the project)', () => {
    for (const config of [devConfig, prodConfig]) {
      const flags = Object.entries(config.alarms);
      expect(flags.map(([name]) => name).sort()).toEqual([...LAUNCH_ALARM_NAMES].sort());
      for (const [name, flag] of flags) expect(flag, name).toEqual({ enabled: false });
    }
    const resolved = resolve({ env: 'dev' });
    for (const flag of Object.values(resolved.alarms)) expect(flag.enabled).toBe(false);
  });

  it('[CD-6] an unknown alarm name is refused (strict object)', () => {
    expect(
      parse(devConfig, { alarms: { ...devConfig.alarms, surprise: { enabled: false } } }).success,
    ).toBe(false);
  });
});
