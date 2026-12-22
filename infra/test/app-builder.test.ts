import { App, DefaultStackSynthesizer, type Stack } from 'aws-cdk-lib';
import { Annotations, Match } from 'aws-cdk-lib/assertions';
import { Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../config/index.ts';
import { appTags, buildApp, CONFIG_WARNING_ID, type BuiltApp } from '../lib/app-builder.ts';
import {
  bucketName,
  lambdaLogGroupName,
  logGroupName,
  NamingError,
  permissionsBoundaryName,
  resourceName,
  roleArn,
  ssmPath,
  stackName,
  STACK_IDS,
  type NamingConfig,
} from '../lib/naming.ts';
import { synth, type SynthOptions } from './helpers/synth.ts';

const DEV: SynthOptions = { env: 'dev' };
const PROD: SynthOptions = { env: 'prod', allowNoDomain: true };
const DEV_DOMAIN: SynthOptions = { env: 'dev', domain: true };

/** Expected direct dependencies of each stack (plan D7), by stack id. */
const EXPECTED_DEPS: Record<string, string[]> = {
  EdgeCert: [],
  Foundation: [],
  Web: [],
  Data: ['Foundation', 'Web'],
  Messaging: ['Foundation'],
  Auth: ['Data', 'Messaging', 'Web'],
  // 002: user pool (Auth), SES identity (Messaging), user-content CMK grants (Foundation), web origin in the
  // APP_BASE_URL env (Web, fallback mode only: see the domain-mode rule below).
  Workflows: ['Auth', 'Data', 'Foundation', 'Messaging'],
  Api: ['Auth', 'Data', 'Web'],
  Observability: ['Foundation', 'Data', 'Api', 'Auth', 'Workflows'], // Auth: identity-errors alarm on the 5 Cognito triggers (001 T043)
};

function suffix(name: string, prefix: string): string {
  return name.slice(prefix.length + 1);
}

/** Adds a probe role to every stack, to check the boundary and the tags on real resources. */
function addProbeRoles(built: BuiltApp): void {
  const { edgeCert, ...regional } = built.stacks;
  const stacks: Stack[] = [...(edgeCert ? [edgeCert] : []), ...Object.values(regional)];
  for (const stack of stacks) {
    new Role(stack, 'ProbeRole', { assumedBy: new ServicePrincipal('lambda.amazonaws.com') });
  }
}

describe('buildApp: stacks, names, order and dependencies (plan D7)', () => {
  it.each([
    ['dev', DEV, 'TruffePetHealth-Dev', false],
    ['prod (allowNoDomain)', PROD, 'TruffePetHealth-Prod', false],
    ['dev domain mode', DEV_DOMAIN, 'TruffePetHealth-Dev', true],
  ] as const)(
    '[PFR-002] [PFR-005] %s: TruffePetHealth-<Env>-<Stack> names, D7 order and dependencies',
    (_label, options, prefix, domainMode) => {
      const { stackList, app } = synth(options);
      const expectedIds = STACK_IDS.filter((id) => domainMode || id !== 'EdgeCert');

      expect(stackList.map((s) => s.stackName)).toEqual(expectedIds.map((id) => `${prefix}-${id}`));
      for (const stack of stackList) {
        expect(stack.artifactId).toBe(stack.stackName);
        const id = suffix(stack.stackName, prefix);
        const expected = [...(EXPECTED_DEPS[id] ?? [])];
        if (id === 'Web' && domainMode) expected.push('EdgeCert');
        // Domain mode: api-identity's ses:SendEmail grant references the SES identity of Messaging (001 T042).
        if (id === 'Api' && domainMode) expected.push('Messaging');
        // 002: api-account presigns exports, so kms:Decrypt references the user-content CMK (Foundation).
        if (id === 'Api') expected.push('Foundation');
        if (id === 'Workflows' && !domainMode) expected.push('Web');
        expect(stack.dependencies.map((d) => suffix(d.stackName, prefix)).sort()).toEqual(
          expected.sort(),
        );
      }

      // The cloud assembly lists stacks in a valid deploy order: every dependency comes first.
      const order = app.synth().stacks.map((artifact) => suffix(artifact.stackName, prefix));
      for (const [index, id] of order.entries()) {
        for (const dep of EXPECTED_DEPS[id] ?? []) expect(order.indexOf(dep)).toBeLessThan(index);
      }
    },
  );

  it('[PFR-002] fails without -c env (one env per synth, plan D3)', () => {
    expect(() => buildApp(new App(), { processEnv: {} })).toThrow(ConfigError);
  });

  it('[PFR-002] fails for prod without a domain unless allowNoDomain (ADR-0014)', () => {
    expect(() => synth({ env: 'prod' })).toThrow(/ADR-0014/);
  });
});

describe('buildApp: regions and EdgeCert (PFR-005, NFR-017)', () => {
  it('[PFR-005] [NFR-017] EdgeCert exists only in domain mode, in us-east-1', () => {
    expect(synth(DEV).stacks.edgeCert).toBeUndefined();
    expect(synth(PROD).stacks.edgeCert).toBeUndefined();
    const { stacks } = synth(DEV_DOMAIN);
    expect(stacks.edgeCert?.region).toBe('us-east-1');
    expect(synth({ env: 'prod', domain: true }).stacks.edgeCert?.stackName).toBe(
      'TruffePetHealth-Prod-EdgeCert',
    );
  });

  it.each([DEV, PROD, DEV_DOMAIN])(
    '[PFR-005] [NFR-017] every other stack is in eu-west-1 with the resolved account (%o)',
    (options) => {
      for (const stack of synth(options).stackList) {
        if (stack.stackName.endsWith('-EdgeCert')) continue;
        expect(stack.region).toBe('eu-west-1');
        expect(stack.account).toBe('000000000000');
      }
    },
  );

  it('[PFR-005] crossRegionReferences only on EdgeCert and Web, only in domain mode', () => {
    for (const options of [DEV, PROD]) {
      for (const stack of synth(options).stackList)
        expect(stack._crossRegionReferences).toBe(false);
    }
    for (const stack of synth(DEV_DOMAIN).stackList) {
      const expected = /-(EdgeCert|Web)$/.test(stack.stackName);
      expect(stack._crossRegionReferences).toBe(expected);
    }
  });
});

describe('buildApp: bootstrap qualifier (plan D5, ADR-0016)', () => {
  it.each([
    [DEV, 'tphdev'],
    [PROD, 'tphprod'],
    [DEV_DOMAIN, 'tphdev'],
  ] as const)('[PFR-002] every stack uses DefaultStackSynthesizer with %o -> %s', (options, q) => {
    const result = synth(options);
    const assembly = result.app.synth();
    for (const stack of result.stackList) {
      expect(stack.synthesizer).toBeInstanceOf(DefaultStackSynthesizer);
      result.templates[suffixId(stack)]?.hasParameter('BootstrapVersion', {
        Default: `/cdk-bootstrap/${q}/version`,
      });
      const artifact = assembly.getStackArtifact(stack.artifactId);
      expect(artifact.assumeRoleArn).toContain(`cdk-${q}-deploy-role`);
      expect(artifact.cloudFormationExecutionRoleArn).toContain(`cdk-${q}-cfn-exec-role`);
      expect(artifact.assumeRoleArn).not.toContain('hnb659fds');
    }
  });

  it('[PFR-002] a CDK_QUALIFIER that differs from the env qualifier fails the build', () => {
    expect(() => synth({ ...DEV, processEnv: { CDK_QUALIFIER: 'tphprod' } })).toThrow(
      /Qualifier mismatch/,
    );
  });
});

function suffixId(stack: Stack): (typeof STACK_IDS)[number] {
  const id = stack.stackName.split('-').pop();
  const match = STACK_IDS.find((s) => s === id);
  if (match === undefined) throw new Error(`Unknown stack ${stack.stackName}`);
  return match;
}

describe('buildApp: tags (PFR-002, iam/README.md §2)', () => {
  it.each([
    [DEV, 'dev'],
    [PROD, 'prod'],
    [DEV_DOMAIN, 'dev'],
  ] as const)('[PFR-002] [NFR-013] the 4 tags on every stack and resource (%o)', (options, env) => {
    const expected = {
      Project: 'truffe-pet-health',
      Environment: env,
      ManagedBy: 'cdk',
      Repository: 'sktech-msoukah/truffe-pet-health',
    };
    const result = synth({ ...options, beforeSynth: addProbeRoles });
    expect(appTags(result.config)).toEqual(expected);
    const assembly = result.app.synth();
    for (const stack of result.stackList) {
      expect(stack.tags.tagValues()).toEqual(expected);
      expect(assembly.getStackArtifact(stack.artifactId).tags).toEqual(expected);
      result.template(suffixId(stack)).hasResourceProperties('AWS::IAM::Role', {
        Tags: Match.arrayWith(
          Object.entries(expected)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([Key, Value]) => ({ Key, Value })),
        ),
      });
    }
  });
});

describe('buildApp: permissions boundary (PFR-002, iam/README.md §3)', () => {
  it.each([
    [DEV, 'dev'],
    [PROD, 'prod'],
    [DEV_DOMAIN, 'dev'],
  ] as const)(
    '[PFR-002] [NFR-013] every role in every stack (EdgeCert included) gets the env boundary (%o)',
    (options, env) => {
      const result = synth({ ...options, beforeSynth: addProbeRoles });
      // Literal account and name; only the partition pseudo parameter of the role's own stack,
      // so no cross-stack or cross-region reference to the stack that imports the policy.
      const arn = {
        'Fn::Join': [
          '',
          [
            'arn:',
            { Ref: 'AWS::Partition' },
            `:iam::000000000000:policy/truffe-pet-health-${env}-app-permissions-boundary`,
          ],
        ],
      };
      for (const stack of result.stackList) {
        const template = result.template(suffixId(stack));
        const roles = template.findResources('AWS::IAM::Role');
        expect(Object.keys(roles).length).toBeGreaterThan(0);
        for (const role of Object.values(roles)) {
          expect(role).toMatchObject({ Properties: { PermissionsBoundary: arn } });
          expect(JSON.stringify(role)).not.toMatch(/Fn::ImportValue|Fn::GetAtt|ExportsReader/);
        }
      }
    },
  );
});

describe('buildApp: cdk-nag (plan D19)', () => {
  it('[NFR-013] AwsSolutionsChecks runs and an unacknowledged finding fails the synth', () => {
    expect(() =>
      synth({
        ...DEV,
        beforeSynth: ({ stacks }) => {
          new Bucket(stacks.data, 'NonCompliantProbe');
        },
      }),
    ).toThrow(/AwsSolutions-S10/);
  });

  it('[NFR-013] the empty skeleton stacks synthesise without findings', () => {
    expect(() => synth(DEV_DOMAIN)).not.toThrow();
  });
});

describe('buildApp: config warnings (orchestrator amendment, plan D4)', () => {
  function warningsOf(result: ReturnType<typeof synth>): { stack: string; text: string }[] {
    return result.stackList.flatMap((stack) =>
      Annotations.fromStack(stack)
        .findWarning('*', Match.anyValue())
        .filter((m) => m.id === `/${stack.stackName}`)
        .map((m) => ({
          stack: stack.stackName,
          text: typeof m.entry.data === 'string' ? m.entry.data : JSON.stringify(m.entry.data),
        })),
    );
  }

  it('[PFR-002] [PFR-004] each config warning is emitted once, on the Foundation stack', () => {
    const result = synth(DEV);
    expect(result.config.warnings).toHaveLength(3);
    const emitted = warningsOf(result);
    for (const warning of result.config.warnings) {
      const matches = emitted.filter((e) => e.text.startsWith(warning));
      expect(matches).toHaveLength(1);
      expect(matches[0]?.stack).toBe('TruffePetHealth-Dev-Foundation');
    }
    expect(emitted).toHaveLength(3);
    Annotations.fromStack(result.stacks.foundation).hasWarning(
      '/TruffePetHealth-Dev-Foundation',
      Match.stringLikeRegexp('000000000000'),
    );
  });

  it('[PFR-004] prod without a domain warns about allowNoDomain', () => {
    const emitted = warningsOf(synth(PROD));
    expect(emitted.filter((e) => e.text.includes('allowNoDomain'))).toHaveLength(1);
  });

  it('[PFR-002] no config warning when account, alarmEmail and domain are set', () => {
    const result = synth({
      ...DEV_DOMAIN,
      context: { account: '123456789012', alarmEmail: 'ops@example.org' },
    });
    expect(result.config.warnings).toEqual([]);
    expect(warningsOf(result)).toEqual([]);
    expect(CONFIG_WARNING_ID).toBe('truffe:config-warning');
  });
});

describe('naming helpers (iam/README.md §1)', () => {
  const config: NamingConfig = {
    project: 'truffe-pet-health',
    envName: 'dev',
    account: '123456789012',
    stackPrefix: 'TruffePetHealth-Dev',
  };

  it('[PFR-002] [NFR-013] build the prefixed physical names the IAM policies rely on', () => {
    expect(resourceName(config, 'av-scan-dlq')).toBe('truffe-pet-health-dev-av-scan-dlq');
    expect(bucketName(config, 'documents')).toBe('truffe-pet-health-dev-documents-123456789012');
    expect(lambdaLogGroupName(config, 'api-platform')).toBe(
      '/aws/lambda/truffe-pet-health-dev-api-platform',
    );
    expect(logGroupName(config, 'api', 'access')).toBe('/truffe-pet-health/dev/api/access');
    expect(ssmPath(config, 'data', 'main-table-name')).toBe(
      '/truffe-pet-health/dev/data/main-table-name',
    );
    expect(stackName(config, 'Foundation')).toBe('TruffePetHealth-Dev-Foundation');
    expect(roleArn(config, 'av-scanner-role')).toBe(
      'arn:aws:iam::123456789012:role/truffe-pet-health-dev-av-scanner-role',
    );
    expect(permissionsBoundaryName(config)).toBe('truffe-pet-health-dev-app-permissions-boundary');
  });

  it('[NFR-013] reject names that would escape the prefix scoping or exceed S3 limits', () => {
    expect(() => resourceName(config, 'Bad_Name')).toThrow(NamingError);
    expect(() => resourceName(config, '')).toThrow(NamingError);
    expect(() => ssmPath(config)).toThrow(NamingError);
    expect(() => ssmPath(config, 'data/../prod')).toThrow(NamingError);
    expect(() => bucketName(config, 'a-very-long-bucket-name-that-overflows')).toThrow(/63/);
  });
});
