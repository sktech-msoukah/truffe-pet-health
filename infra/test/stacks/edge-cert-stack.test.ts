// EdgeCert stack assertions (T064, domain mode only; the absence of the stack in fallback mode is
// covered by test/app-builder.test.ts). [PLT-09] [PFR-005] [NFR-009] [NFR-017]
import { App, CfnOutput } from 'aws-cdk-lib';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { devConfig, prodConfig, resolveConfig } from '../../config/index.ts';
import { EDGE_REGION } from '../../lib/naming.ts';
import { EdgeCertStack } from '../../lib/stacks/edge-cert-stack.ts';
import { synth, synthContext, TEST_DOMAIN, type SynthResult } from '../helpers/synth.ts';

/** Resource types CDK adds for a cross-region reference (writer custom resource + provider). */
const CROSS_REGION_WRITER_TYPES = [
  'Custom::CrossRegionExportWriter',
  'AWS::IAM::Role',
  'AWS::Lambda::Function',
] as const;

const CASES = [
  { env: 'dev', stackName: 'TruffePetHealth-Dev-EdgeCert', webHost: `dev.${TEST_DOMAIN.name}` },
  { env: 'prod', stackName: 'TruffePetHealth-Prod-EdgeCert', webHost: `app.${TEST_DOMAIN.name}` },
] as const;

function resourceTypes(template: Template): string[] {
  const resources = (template.toJSON() as { Resources?: Record<string, { Type: string }> })
    .Resources;
  return Object.values(resources ?? {}).map((resource) => resource.Type);
}

describe.each(CASES)('EdgeCert stack ($env, domain mode)', ({ env, stackName, webHost }) => {
  const result: SynthResult = synth({ env, domain: true });
  const stack = result.stacks.edgeCert;
  const template = result.template('EdgeCert');

  it('[PFR-005] [NFR-017] is TruffePetHealth-<Env>-EdgeCert in us-east-1, same account', () => {
    expect(stack).toBeDefined();
    expect(stack?.stackName).toBe(stackName);
    expect(stack?.region).toBe(EDGE_REGION);
    expect(stack?.account).toBe(result.config.account);
  });

  it('[PLT-09] [PFR-005] [NFR-009] has one ACM certificate for webHost, DNS-validated in the imported zone', () => {
    expect(result.config.webHost).toBe(webHost);
    template.resourceCountIs('AWS::CertificateManager::Certificate', 1);
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: webHost,
      ValidationMethod: 'DNS',
      DomainValidationOptions: [{ DomainName: webHost, HostedZoneId: TEST_DOMAIN.hostedZoneId }],
      SubjectAlternativeNames: Match.absent(),
    });
    expect(stack?.webHost).toBe(webHost);
  });

  it('[PFR-005] imports the zone by attributes: no hosted zone or record is created, no lookup', () => {
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
    expect(result.app.synth().manifest.missing ?? []).toEqual([]);
  });

  it('[PFR-002] [PFR-005] carries the four mandatory tags and the Name tag on the certificate', () => {
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      // CDK sorts tags by key.
      Tags: [
        { Key: 'Environment', Value: env },
        { Key: 'ManagedBy', Value: 'cdk' },
        { Key: 'Name', Value: `truffe-pet-health-${env}-web-certificate` },
        { Key: 'Project', Value: 'truffe-pet-health' },
        { Key: 'Repository', Value: result.config.repository },
      ],
    });
    expect(stack?.tags.tagValues()).toMatchObject({
      Project: 'truffe-pet-health',
      Environment: env,
      ManagedBy: 'cdk',
      Repository: result.config.repository,
    });
  });

  it('[PFR-005] [NFR-017] holds nothing but the certificate (plus CDK cross-region writer resources)', () => {
    const types = resourceTypes(template);
    const extra = types.filter((type) => type !== 'AWS::CertificateManager::Certificate');
    for (const type of extra) expect(CROSS_REGION_WRITER_TYPES).toContain(type);
    // The provider role/function only ever come with a writer (i.e. once Web consumes the ARN).
    if (extra.length > 0) expect(types).toContain('Custom::CrossRegionExportWriter');
    // Plus the outputs CDK publishes for weak references (`PublishOutputRef...`, read by Web).
    const outputs = Object.keys(template.findOutputs('*'));
    expect(outputs.filter((name) => !name.startsWith('PublishOutputRef'))).toEqual([
      'WebCertificateArn',
    ]);
    template.hasOutput('WebCertificateArn', {
      Value: { Ref: Match.stringLikeRegexp('^WebCertificate') },
    });
  });
});

describe('EdgeCert -> Web cross-region reference (domain mode)', () => {
  // The Web stack (T054) reads `edgeCert.certificate`; a probe output stands in for it here.
  const result = synth({
    env: 'dev',
    domain: true,
    beforeSynth: ({ stacks }) => {
      if (!stacks.edgeCert) throw new Error('EdgeCert missing in domain mode');
      new CfnOutput(stacks.web, 'ProbeEdgeCertificateArn', {
        value: stacks.edgeCert.certificate.certificateArn,
      });
    },
  });

  // cdk.json sets `@aws-cdk/core:defaultCrossStackReferences: weak`: CDK renders the
  // cross-region reference as `Fn::GetStackOutput` on a published output of EdgeCert, with no
  // SSM export writer/reader custom resources (verified against `npm run synth:domain`).
  it('[PFR-005] Web reads the certificate ARN with Fn::GetStackOutput from EdgeCert in us-east-1 (weak reference)', () => {
    const edge = result.template('EdgeCert');
    edge.resourceCountIs('Custom::CrossRegionExportWriter', 0);
    const published = Object.entries(edge.findOutputs('*')).filter(([name]) =>
      name.startsWith('PublishOutputRef'),
    );
    expect(published).toHaveLength(1);
    const [outputName, output] = published[0] ?? ['', {}];
    expect((output as { Value: unknown }).Value).toEqual({
      Ref: expect.stringMatching(/^WebCertificate/) as unknown,
    });

    const web = result.template('Web');
    web.resourceCountIs('Custom::CrossRegionExportReader', 0);
    web.hasOutput('ProbeEdgeCertificateArn', {
      Value: {
        'Fn::GetStackOutput': {
          StackName: 'TruffePetHealth-Dev-EdgeCert',
          Region: 'us-east-1',
          OutputName: outputName,
        },
      },
    });
    expect(JSON.stringify(web.toJSON())).not.toContain('Fn::ImportValue');
  });
});

describe('EdgeCertStack guards', () => {
  it('[PFR-005] refuses to be built in fallback mode', () => {
    const app = new App({ context: synthContext({ env: 'dev' }) });
    const config = resolveConfig(app, { processEnv: {} });
    expect(
      () =>
        new EdgeCertStack(app, 'Edge', {
          config,
          env: { account: config.account, region: EDGE_REGION },
        }),
    ).toThrow(/domain mode/);
  });

  it('[PFR-005] [NFR-017] refuses any region other than us-east-1', () => {
    const app = new App({ context: synthContext({ env: 'dev', domain: true }) });
    // [S-2] dev with a domain needs an allow list; the shipped dev config has none.
    const config = resolveConfig(app, {
      processEnv: {},
      envConfigs: { dev: { ...devConfig, emailAllowList: ['qa@example.org'] }, prod: prodConfig },
    });
    expect(
      () =>
        new EdgeCertStack(app, 'Edge', {
          config,
          env: { account: config.account, region: 'eu-west-1' },
        }),
    ).toThrow(/us-east-1/);
  });
});
