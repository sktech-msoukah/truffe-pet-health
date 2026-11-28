// EdgeCert stack assertions (T064, domain mode only; the absence of the stack in fallback mode is
// covered by test/app-builder.test.ts). [PLT-09] [PFR-005] [NFR-009] [NFR-017]
import { App, CfnOutput } from 'aws-cdk-lib';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../../config/index.ts';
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
    expect(Object.keys(template.findOutputs('*'))).toEqual(['WebCertificateArn']);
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

  it('[PFR-005] Web consumes the certificate through an SSM cross-region export, not a CFN export', () => {
    const edge = result.template('EdgeCert');
    edge.resourceCountIs('Custom::CrossRegionExportWriter', 1);
    edge.hasResourceProperties('Custom::CrossRegionExportWriter', {
      WriterProps: {
        region: 'eu-west-1',
        exports: Match.objectLike({}),
      },
    });
    const writer = Object.values(edge.findResources('Custom::CrossRegionExportWriter'))[0] as {
      Properties: { WriterProps: { exports: Record<string, unknown> } };
    };
    const names = Object.keys(writer.Properties.WriterProps.exports);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^\/cdk\/exports\/TruffePetHealth-Dev-Web\//);
    expect(Object.values(writer.Properties.WriterProps.exports)[0]).toEqual({
      Ref: expect.stringMatching(/^WebCertificate/) as unknown,
    });

    const web = result.template('Web');
    web.hasOutput('ProbeEdgeCertificateArn', {
      Value: { 'Fn::GetAtt': [Match.stringLikeRegexp('^ExportsReader'), names[0]] },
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
    const config = resolveConfig(app, { processEnv: {} });
    expect(
      () =>
        new EdgeCertStack(app, 'Edge', {
          config,
          env: { account: config.account, region: 'eu-west-1' },
        }),
    ).toThrow(/us-east-1/);
  });
});
