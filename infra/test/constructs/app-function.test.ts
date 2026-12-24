// T013 AppFunction construct tests [PLT-04] [PFR-014] [NFR-020] [NFR-029]. Built through the real
// app (`synth` helper, bundling disabled, plan D6) so the app-wide permissions boundary applies.
import { existsSync, readdirSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, Duration, Stack } from 'aws-cdk-lib';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { DockerImageCode, DockerImageFunction } from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { avNamespace } from '@truffe-pet-health/shared/events/av-metrics';
import {
  AppFunction,
  appFunctionEnvironment,
  appImageFunctionDefaults,
  ESM_REQUIRE_BANNER,
  lockedVersion,
  nativeModulesCommands,
  NATIVE_MODULES_SCRIPT,
  REPO_ROOT,
  ROOT_LOCKFILE,
} from '../../lib/constructs/app-function.ts';
import { NamingError } from '../../lib/naming.ts';
import { synth, type SynthOptions } from '../helpers/synth.ts';

const ENTRY = fileURLToPath(new URL('./fixtures/noop-handler.ts', import.meta.url));
const DEV_NAME = 'truffe-pet-health-dev-probe-fn';

interface Probe {
  readonly template: Template;
  readonly fn: AppFunction;
}

function probe(
  options: SynthOptions = { env: 'dev' },
  extra: Partial<ConstructorParameters<typeof AppFunction>[2]> = {},
): Probe {
  let fn: AppFunction | undefined;
  const result = synth({
    ...options,
    beforeSynth: (built) => {
      fn = new AppFunction(built.stacks.api, 'ProbeFn', {
        config: built.config,
        name: 'probe-fn',
        metricsContext: 'Platform',
        entry: ENTRY,
        ...extra,
      });
    },
  });
  if (fn === undefined) throw new Error('probe function not created');
  return { template: result.template('Api'), fn };
}

describe('AppFunction (PFR-014)', () => {
  const dev = probe();

  it('[PFR-014] defaults: nodejs22.x, arm64, 512 MB, 10 s, JSON logs, active tracing, no VPC', () => {
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: DEV_NAME,
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      Handler: 'index.handler',
      TracingConfig: { Mode: 'Active' },
      LoggingConfig: Match.objectLike({ LogFormat: 'JSON', ApplicationLogLevel: 'INFO' }),
      VpcConfig: Match.absent(),
    });
  });

  it('[PFR-014] memory and timeout can be overridden', () => {
    const { template } = probe({ env: 'dev' }, { memorySize: 1024, timeout: Duration.seconds(29) });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: DEV_NAME,
      MemorySize: 1024,
      Timeout: 29,
    });
  });

  it('[PFR-014] [NFR-020] explicit log group /aws/lambda/<name> with 30-day retention, no Custom::LogRetention', () => {
    dev.template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/${DEV_NAME}`,
      RetentionInDays: 30,
    });
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: DEV_NAME,
      LoggingConfig: Match.objectLike({
        LogGroup: { Ref: Match.stringLikeRegexp('ProbeFnLogGroup') },
      }),
    });
    dev.template.resourceCountIs('Custom::LogRetention', 0);
  });

  it('[NFR-020] log group follows the env removal policy (dev Delete, prod Retain)', () => {
    dev.template.hasResource('AWS::Logs::LogGroup', {
      Properties: { LogGroupName: `/aws/lambda/${DEV_NAME}` },
      DeletionPolicy: 'Delete',
    });
    const prod = probe({ env: 'prod', allowNoDomain: true });
    prod.template.hasResource('AWS::Logs::LogGroup', {
      Properties: { LogGroupName: '/aws/lambda/truffe-pet-health-prod-probe-fn' },
      DeletionPolicy: 'Retain',
    });
  });

  it('[PFR-014] [NFR-029] environment: APP_ENV, APP_VERSION, POWERTOOLS_*, NODE_OPTIONS', () => {
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: DEV_NAME,
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: 'dev',
          APP_VERSION: Match.stringLikeRegexp('.+'),
          POWERTOOLS_SERVICE_NAME: 'probe-fn',
          POWERTOOLS_METRICS_NAMESPACE: 'Truffe/dev/Platform',
          POWERTOOLS_LOG_LEVEL: 'INFO',
          NODE_OPTIONS: '--enable-source-maps',
        }),
      },
    });
  });

  it('[PFR-014] APP_VERSION comes from -c appVersion; extra variables are merged', () => {
    const { template } = probe(
      { env: 'dev', context: { appVersion: 'v1.2.3' } },
      { serviceName: 'api', environment: { TABLE_NAME: 'x' } },
    );
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          APP_VERSION: 'v1.2.3',
          POWERTOOLS_SERVICE_NAME: 'api',
          TABLE_NAME: 'x',
        }),
      },
    });
  });

  it('[PFR-014] reserved variables cannot be overridden; invalid names and contexts throw', () => {
    expect(() => probe({ env: 'dev' }, { environment: { APP_ENV: 'prod' } })).toThrow(NamingError);
    expect(() => probe({ env: 'dev' }, { name: 'Bad_Name' })).toThrow(NamingError);
    expect(() => probe({ env: 'dev' }, { metricsContext: 'not/valid' })).toThrow(NamingError);
  });

  it('[PFR-014] explicit function name truffe-pet-health-<env>-<name>', () => {
    expect(dev.fn.functionName).toBe(DEV_NAME);
    const prod = probe({ env: 'prod', allowNoDomain: true });
    prod.template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-prod-probe-fn',
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: 'prod',
          POWERTOOLS_METRICS_NAMESPACE: 'Truffe/prod/Platform',
        }),
      },
    });
  });

  it('[PFR-014] [NFR-013] execution role carries the app permissions boundary', () => {
    const roles = dev.template.findResources('AWS::IAM::Role', {
      Properties: {
        AssumeRolePolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({ Principal: { Service: 'lambda.amazonaws.com' } }),
          ]),
        }),
      },
    });
    const probeRoles = Object.entries(roles).filter(([logicalId]) =>
      logicalId.startsWith('ProbeFn'),
    );
    expect(probeRoles).toHaveLength(1);
    const boundary = JSON.stringify(probeRoles[0]?.[1]);
    expect(boundary).toContain('PermissionsBoundary');
    expect(boundary).toContain('truffe-pet-health-dev-app-permissions-boundary');
  });

  it('[PFR-014] ESM bundle settings: root lockfile and project root, createRequire banner', () => {
    expect(ROOT_LOCKFILE).toBe(resolve(REPO_ROOT, 'package-lock.json'));
    expect(existsSync(ROOT_LOCKFILE)).toBe(true);
    expect(existsSync(resolve(REPO_ROOT, 'infra', 'cdk.json'))).toBe(true);
    expect(ESM_REQUIRE_BANNER).toContain('createRequire');
    expect(ESM_REQUIRE_BANNER).toContain('import.meta.url');
    // CommonJS globals some dependencies read at init (libheif-js: __dirname, T043 on dev).
    expect(ESM_REQUIRE_BANNER).toContain('const __filename =');
    expect(ESM_REQUIRE_BANNER).toContain('const __dirname =');
  });
});

describe('AppFunction roleName and nodeModules (T028, plan D5, R-1)', () => {
  it('[FR-056] [NFR-013] roleName gives the explicit role name, the managed basic policy and the boundary', () => {
    const { template } = probe({ env: 'dev' }, { roleName: 'probe-fn-role' });
    template.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'truffe-pet-health-dev-probe-fn-role',
      PermissionsBoundary: Match.anyValue(),
      ManagedPolicyArns: Match.arrayWith([
        Match.objectLike({
          'Fn::Join': Match.arrayWith([
            Match.arrayWith([Match.stringLikeRegexp('service-role/AWSLambdaBasicExecutionRole')]),
          ]),
        }),
      ]),
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: DEV_NAME,
      Role: { 'Fn::GetAtt': [Match.stringLikeRegexp('ProbeFnServiceRole'), 'Arn'] },
    });
  });

  it('[FR-056] no roleName: the CDK default role has no RoleName', () => {
    const roles = probe().template.findResources('AWS::IAM::Role');
    const probeRole = Object.entries(roles).find(([id]) => id.startsWith('ProbeFn'));
    expect(probeRole?.[1]).toBeDefined();
    expect(JSON.stringify(probeRole?.[1])).not.toContain('RoleName');
  });

  it('[FR-056] nativeModulesCommands pins the locked version, one portable node call', () => {
    expect(existsSync(NATIVE_MODULES_SCRIPT)).toBe(true);
    expect(lockedVersion('sharp')).toMatch(/^[0-9]+[.][0-9]+[.][0-9]+/);
    const [command, ...rest] = nativeModulesCommands('/out', ['sharp']);
    expect(rest).toHaveLength(0);
    expect(command).toContain(`sharp@${lockedVersion('sharp')}`);
    expect(command?.startsWith('node ')).toBe(true);
    expect(nativeModulesCommands('/out', [])).toEqual([]);
    expect(() => lockedVersion('no-such-package-xyz')).toThrow(NamingError);
  });

  it('[FR-056] [NFR-031] bundled asset holds the linux-arm64 sharp binary, no foreign binary, sharp external', () => {
    const outdir = mkdtempSync(join(tmpdir(), 'app-function-sharp-'));
    try {
      const config = synth({ env: 'dev' }).config;
      const app = new App({ outdir, context: { 'aws:cdk:bundling-stacks': ['**'] } });
      const stack = new Stack(app, 'Probe');
      new AppFunction(stack, 'Sharp', {
        config,
        name: 'probe-sharp',
        metricsContext: 'Platform',
        entry: ENTRY,
        nodeModules: ['sharp'],
      });
      app.synth();
      const asset = readdirSync(outdir).find((d) => d.startsWith('asset.'));
      expect(asset).toBeDefined();
      const img = join(outdir, asset ?? '', 'node_modules', '@img');
      const names = readdirSync(img);
      expect(names).toContain('sharp-linux-arm64');
      expect(names).toContain('sharp-libvips-linux-arm64');
      expect(names.filter((n) => /win32|darwin|linux-x64|linuxmusl/.test(n))).toEqual([]);
      expect(
        readdirSync(join(img, 'sharp-linux-arm64', 'lib')).some((f) => f.endsWith('.node')),
      ).toBe(true);
      expect(existsSync(join(outdir, asset ?? '', 'node_modules', 'sharp'))).toBe(true);
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  }, 180_000);
});

describe('appImageFunctionDefaults (PFR-014, image functions)', () => {
  it('[PFR-014] [NFR-020] image function: explicit name, arm64, active tracing, JSON logs, 30-day log group', () => {
    const result = synth({
      env: 'dev',
      beforeSynth: (built) => {
        const stack = built.stacks.api;
        new DockerImageFunction(stack, 'ProbeImage', {
          ...appImageFunctionDefaults(stack, 'ProbeImage', {
            config: built.config,
            name: 'probe-image',
            metricsContext: 'AV',
          }),
          code: DockerImageCode.fromEcr(Repository.fromRepositoryName(stack, 'ProbeRepo', 'probe')),
          memorySize: 2048,
          timeout: Duration.seconds(120),
        });
      },
    });
    const template = result.template('Api');
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-dev-probe-image',
      Architectures: ['arm64'],
      TracingConfig: { Mode: 'Active' },
      LoggingConfig: Match.objectLike({ LogFormat: 'JSON' }),
      Environment: {
        Variables: Match.objectLike({ POWERTOOLS_METRICS_NAMESPACE: 'Truffe/dev/AV' }),
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/lambda/truffe-pet-health-dev-probe-image',
      RetentionInDays: 30,
    });
  });

  it('[PFR-014] [NFR-020] the AV context namespace equals avNamespace(env) of the shared module', () => {
    const result = synth({ env: 'dev' });
    for (const env of ['dev', 'prod'] as const) {
      const environment = appFunctionEnvironment({
        config: { ...result.config, envName: env },
        name: 'probe',
        metricsContext: 'AV',
      });
      expect(environment.POWERTOOLS_METRICS_NAMESPACE).toBe(avNamespace(env));
    }
  });
});
