// cdk-nag acknowledgement registry (T019, plan D19). [PLT-01] [PFR-022] [NFR-013]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Validations } from 'aws-cdk-lib';
import { ManagedPolicy, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { describe, expect, it } from 'vitest';
import {
  applyStackSuppressions,
  compilePathGlob,
  MIN_REASON_LENGTH,
  NAG_SUPPRESSIONS,
  nagEntryProblems,
  NagRegistryError,
  nagSuppressionReport,
  validateNagRegistry,
  type NagSuppressionEntry,
} from '../lib/nag-suppressions.ts';
import { STACK_IDS } from '../lib/naming.ts';
import { synth } from './helpers/synth.ts';

const REFERENCE = /^(ADR-\d{4}|NFR-\d{3}|PFR-\d{3}|FR-\d{3}|CF-\d+)$/;

function entry(overrides: Partial<NagSuppressionEntry>): NagSuppressionEntry {
  return {
    key: 'probe',
    stack: 'Data',
    path: 'Probe',
    rules: ['AwsSolutions-S1'],
    reason: 'Probe entry used by the registry unit tests only.',
    references: ['NFR-013'],
    ...overrides,
  };
}

function acknowledgedIds(construct: {
  node: { metadata: { type: string; data: unknown }[] };
}): string[] {
  return construct.node.metadata
    .filter((m) => m.type === Validations.ACKNOWLEDGED_RULES_METADATA_KEY)
    .flatMap((m) => Object.keys(m.data as Record<string, string>));
}

describe('nag registry: data quality (plan D19)', () => {
  it('[PFR-022] [NFR-013] every entry has a reason of >= 20 characters and an ADR/NFR reference', () => {
    expect(NAG_SUPPRESSIONS.length).toBeGreaterThan(0);
    for (const e of NAG_SUPPRESSIONS) {
      expect(e.reason.trim().length, e.key).toBeGreaterThanOrEqual(MIN_REASON_LENGTH);
      expect(
        e.references.some((ref) => REFERENCE.test(ref)),
        e.key,
      ).toBe(true);
      expect(STACK_IDS).toContain(e.stack);
      expect(nagEntryProblems(e), e.key).toEqual([]);
    }
    expect(() => validateNagRegistry(NAG_SUPPRESSIONS)).not.toThrow();
  });

  it('[PFR-022] keys are unique', () => {
    const keys = NAG_SUPPRESSIONS.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(() => validateNagRegistry([entry({}), entry({})])).toThrow(/duplicate key/);
  });

  it('[PFR-022] rejects a short reason, a missing reference and a malformed rule id', () => {
    expect(nagEntryProblems(entry({ reason: 'too short' }))).toContain(
      `reason shorter than ${MIN_REASON_LENGTH} characters`,
    );
    expect(nagEntryProblems(entry({ references: ['plan D19'] }))).toContain(
      'no ADR/NFR/PFR/FR/CF reference',
    );
    expect(nagEntryProblems(entry({ rules: ['AwsSolutions-'] }))).toContain(
      'malformed rule id "AwsSolutions-"',
    );
    expect(() => validateNagRegistry([entry({ reason: 'x' })])).toThrow(NagRegistryError);
  });

  it('[PFR-022] [NFR-013] never stack-wide: IAM5 needs a literal path and an IAM cfnType', () => {
    expect(nagEntryProblems(entry({ path: '**' }))).toContain(
      'stack-wide path: add a literal segment or a cfnType',
    );
    expect(nagEntryProblems(entry({ path: '' })).length).toBeGreaterThan(0);
    const iam5 = { rules: ['AwsSolutions-IAM5'] as const };
    expect(nagEntryProblems(entry({ ...iam5, path: '**', cfnType: 'AWS::IAM::Policy' }))).toContain(
      'IAM5 needs a literal path segment and cfnType AWS::IAM::Policy or AWS::IAM::Role',
    );
    expect(nagEntryProblems(entry({ ...iam5, path: 'Fn/ServiceRole' })).length).toBe(1);
    expect(
      nagEntryProblems(
        entry({ ...iam5, path: '**/DefaultPolicy/Resource', cfnType: 'AWS::IAM::Policy' }),
      ),
    ).toEqual([]);
    for (const e of NAG_SUPPRESSIONS.filter((x) =>
      x.rules.some((r) => r.startsWith('AwsSolutions-IAM5')),
    )) {
      expect(e.cfnType, e.key).toMatch(/^AWS::IAM::(Policy|Role)$/);
      expect(
        e.path.split('/').some((s) => /[^*]/.test(s)),
        e.key,
      ).toBe(true);
    }
  });

  it('[PFR-022] path globs: `*` stays in one segment, `**` spans segments', () => {
    expect(compilePathGlob('Tables/*/Resource').test('Tables/Main/Resource')).toBe(true);
    expect(compilePathGlob('Tables/*/Resource').test('Tables/Main/X/Resource')).toBe(false);
    expect(compilePathGlob('**/*Dlq/Resource').test('Jobs/JobsDlq/Resource')).toBe(true);
    expect(compilePathGlob('**/*Dlq/Resource').test('JobsDlq/Resource')).toBe(true);
    expect(compilePathGlob('**/ServiceRole/Resource').test('A/B/ServiceRole/Resource')).toBe(true);
    expect(compilePathGlob('Buckets/**').test('Buckets/Documents/Resource')).toBe(true);
    expect(compilePathGlob('Probe').test('ProbeX')).toBe(false);
  });
});

describe('nag registry: applying entries', () => {
  it('[PFR-022] an entry whose target is missing does nothing and is reported as missing', () => {
    const { stacks, config } = synth({ env: 'dev' });
    const before = stacks.data.node.findAll().map((c) => acknowledgedIds(c).length);
    const report = applyStackSuppressions('Data', stacks.data, config, [
      entry({ key: 'stale-entry', path: 'DoesNotExist/Resource' }),
    ]);
    expect(report.applied).toEqual([]);
    expect(report.missing.map((e) => e.key)).toEqual(['stale-entry']);
    expect(stacks.data.node.findAll().map((c) => acknowledgedIds(c).length)).toEqual(before);
  });

  it('[PFR-022] the app report lists the stale (missing) registry entries of the current tree', () => {
    const { app, config } = synth({ env: 'dev' });
    const report = nagSuppressionReport(app);
    expect(report).toBeDefined();
    const total = report!.applied.length + report!.missing.length + report!.skipped.length;
    expect(total).toBe(NAG_SUPPRESSIONS.length);
    // EdgeCert entries and entries excluded by `when` are skipped, never reported missing.
    for (const e of report!.missing) {
      expect(e.stack).not.toBe('EdgeCert');
      expect(e.when?.envs === undefined || e.when.envs.includes(config.envName)).toBe(true);
    }
  });

  it('[PFR-022] an entry acknowledges only matching constructs, scoped by cfnType and env', () => {
    const { stacks, config } = synth({ env: 'dev' });
    const dlq = new Queue(stacks.messaging, 'JobsDlq');
    const other = new Queue(stacks.messaging, 'Jobs');
    const report = applyStackSuppressions('Messaging', stacks.messaging, config, [
      entry({
        stack: 'Messaging',
        path: '**/*Dlq/Resource',
        cfnType: 'AWS::SQS::Queue',
        rules: ['AwsSolutions-SQS3'],
      }),
      entry({ key: 'prod-only', stack: 'Messaging', path: 'Jobs', when: { envs: ['prod'] } }),
    ]);
    expect(report.applied[0]?.paths).toEqual([`${dlq.node.path}/Resource`]);
    expect(report.skipped.map((e) => e.key)).toEqual(['prod-only']);
    expect(acknowledgedIds(dlq.node.defaultChild!)).toEqual(['Annotation::AwsSolutions-SQS3']);
    expect(other.node.findAll().flatMap(acknowledgedIds)).toEqual([]);
  });

  it('[PFR-022] [NFR-013] an applied entry clears the cdk-nag finding at synth', () => {
    // Without the acknowledgement this bucket fails the synth (see app-builder.test.ts).
    expect(() =>
      synth({
        env: 'dev',
        beforeSynth: ({ stacks, config }) => {
          new Bucket(stacks.data, 'Probe');
          applyStackSuppressions('Data', stacks.data, config, [
            entry({ rules: ['AwsSolutions-S1', 'AwsSolutions-S10'] }),
          ]);
        },
      }),
    ).not.toThrow();
  });

  it('[PFR-022] [NFR-013] a granular IAM4 acknowledgement on one role covers only that role', () => {
    let message = '';
    try {
      synth({
        env: 'dev',
        beforeSynth: ({ stacks, config }) => {
          const role = new Role(stacks.api, 'Probe', {
            assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
          });
          role.addManagedPolicy(
            ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
          );
          new Role(stacks.api, 'Unacknowledged', {
            assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
          }).addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('ReadOnlyAccess'));
          applyStackSuppressions('Api', stacks.api, config, [
            entry({
              stack: 'Api',
              path: 'Probe/Resource',
              cfnType: 'AWS::IAM::Role',
              rules: ['AwsSolutions-IAM4'],
            }),
          ]);
        },
      });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('TruffePetHealth-Dev-Api/Unacknowledged/Resource');
    expect(message).toContain(
      'AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/ReadOnlyAccess]',
    );
    expect(message).not.toContain('TruffePetHealth-Dev-Api/Probe/Resource');
  });
});

describe('nag registry: lazy application at synth (Aspect)', () => {
  it('[PFR-022] [NFR-013] constructs added after buildApp are covered by the registry', () => {
    // A Lambda-style role created after buildApp, with no explicit apply call.
    expect(() =>
      synth({
        env: 'dev',
        beforeSynth: ({ stacks }) => {
          new Role(stacks.api, 'LateFn', {
            assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
          });
          const late = stacks.api.node.findChild('LateFn');
          new Role(late, 'ServiceRole', {
            assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
            managedPolicies: [
              ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
            ],
          });
        },
      }),
    ).not.toThrow();
  });

  it('[PFR-022] [NFR-031] dev tables get DDB3 from the registry; prod skips the dev-only entry', () => {
    const dev = synth({ env: 'dev' });
    const applied = nagSuppressionReport(dev.app)?.applied.find(
      (a) => a.entry.key === 'data-tables-dev-pitr-off',
    );
    expect(applied?.paths).toEqual([
      'TruffePetHealth-Dev-Data/Tables/Main/Resource',
      'TruffePetHealth-Dev-Data/Tables/Audit/Resource',
    ]);
    const prod = synth({ env: 'prod', allowNoDomain: true });
    expect(nagSuppressionReport(prod.app)?.skipped.map((e) => e.key)).toContain(
      'data-tables-dev-pitr-off',
    );
  });

  it('[PFR-022] no acknowledge call outside the registry (plan D19)', () => {
    const root = fileURLToPath(new URL('../lib', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('nag-suppressions.ts'),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text, file).not.toMatch(/\.acknowledge\(/);
    }
  });
});

describe('nag registry: synth (PFR-022)', () => {
  it.each([
    ['dev', { env: 'dev' }],
    ['prod (allowNoDomain)', { env: 'prod', allowNoDomain: true }],
    ['dev domain mode', { env: 'dev', domain: true }],
  ] as const)('[PFR-022] [NFR-013] %s synthesises with the registry applied', (_label, options) => {
    expect(() => synth(options)).not.toThrow();
  });
});

describe('nag registry: identity functions (001 T043)', () => {
  it.each([
    ['dev', { env: 'dev' }],
    ['prod (allowNoDomain)', { env: 'prod', allowNoDomain: true }],
  ] as const)(
    '[NFR-013] [NFR-014] %s: no missing entry and the 6 identity roles/functions are covered',
    (_l, options) => {
      const result = synth(options);
      const report = nagSuppressionReport(result.app);
      // Entries of stacks without any function (Messaging, Workflows...) stay missing by design.
      expect(
        (report?.missing ?? [])
          .filter((e) => e.stack === 'Auth' || e.stack === 'Api')
          .map((e) => e.key),
      ).toEqual([]);
      const paths = (key: string): string[] => [
        ...(report?.applied.find((a) => a.entry.key === key)?.paths ?? []),
      ];
      const auth = paths('auth-lambda-grant-wildcards').join(' ');
      for (const n of [
        'pre-signup',
        'pre-auth',
        'post-auth',
        'post-confirmation',
        'custom-message',
      ]) {
        expect(auth, n).toContain(`Fn-${n}`);
      }
      expect(paths('api-lambda-grant-wildcards').join(' ')).toContain('IdentityFunction');
      expect(paths('auth-lambda-runtime').join(' ')).toContain('Fn-pre-auth');
    },
  );
});
