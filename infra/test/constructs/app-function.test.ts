// T013 AppFunction construct tests [PLT-04] [PFR-014] [NFR-020] [NFR-029]. Built through the real
// app (`synth` helper, bundling disabled, plan D6) so the app-wide permissions boundary applies.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Duration } from 'aws-cdk-lib';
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
  });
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
