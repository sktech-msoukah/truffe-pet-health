// Cross-stack view of fallback mode vs domain mode (T066): what exists, what is absent and how
// the hosts line up across EdgeCert, Web, Api, Messaging and Auth. Per-stack details live in
// test/stacks/*.test.ts; this file only adds the consistency between stacks.
// [PLT-09] [PFR-004] [PFR-005] [PFR-018] [NFR-030]
import type { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EDGE_REGION } from '../lib/naming.ts';
import { synth, TEST_DOMAIN, type SynthOptions, type SynthResult } from './helpers/synth.ts';

type Json = Record<string, unknown>;

/** Resource types CDK adds for a cross-region reference (writer custom resource + provider). */
const CROSS_REGION_TYPES = [
  'Custom::CrossRegionExportWriter',
  'AWS::IAM::Role',
  'AWS::Lambda::Function',
];

function allTemplates(result: SynthResult): [string, Template][] {
  const entries: [string, Template][] = [];
  for (const [id, template] of Object.entries(result.templates)) {
    if (template !== undefined) entries.push([id, template]);
  }
  return entries;
}

/** Every resource of `type` across all stacks, tagged with the stack id. */
function resourcesOfType(result: SynthResult, type: string): { stack: string; props: Json }[] {
  const found: { stack: string; props: Json }[] = [];
  for (const [stack, template] of allTemplates(result)) {
    for (const resource of Object.values(template.findResources(type))) {
      found.push({ stack, props: (resource.Properties ?? {}) as Json });
    }
  }
  return found;
}

function stackIdsWith(result: SynthResult, type: string): string[] {
  return [...new Set(resourcesOfType(result, type).map((r) => r.stack))].sort();
}

function text(value: unknown): string {
  return JSON.stringify(value);
}

const FALLBACK_CASES: { name: string; options: SynthOptions; fromEmail?: string }[] = [
  { name: 'dev', options: { env: 'dev' } },
  {
    name: 'dev + fallbackFromEmail',
    options: { env: 'dev', context: { fallbackFromEmail: 'sender@example.com' } },
    fromEmail: 'sender@example.com',
  },
  { name: 'prod (allowNoDomain)', options: { env: 'prod', allowNoDomain: true } },
];

describe.each(FALLBACK_CASES)('Fallback mode across stacks, $name', ({ options, fromEmail }) => {
  const result = synth(options);

  it('[PLT-09] [PFR-005] has no EdgeCert stack and no custom host in the config', () => {
    expect(result.config.domainMode).toBe(false);
    expect(result.stacks.edgeCert).toBeUndefined();
    expect(result.templates.EdgeCert).toBeUndefined();
    expect(result.stackList.map((s) => s.region)).not.toContain(EDGE_REGION);
    expect(result.config.webHost).toBeUndefined();
    expect(result.config.apiHost).toBeUndefined();
    expect(result.config.mailDomain).toBeUndefined();
  });

  it('[PLT-09] [PFR-004] [PFR-005] no stack has a certificate, a Route 53 record/zone or an API domain', () => {
    for (const type of [
      'AWS::CertificateManager::Certificate',
      'AWS::Route53::RecordSet',
      'AWS::Route53::HostedZone',
      'AWS::ApiGatewayV2::DomainName',
      'AWS::ApiGatewayV2::ApiMapping',
      'Custom::CrossRegionExportWriter',
      'Custom::CrossRegionExportReader',
    ]) {
      expect(resourcesOfType(result, type), type).toEqual([]);
    }
  });

  it('[PLT-09] [PFR-005] no template mentions the test domain or the hosted zone', () => {
    for (const [stack, template] of allTemplates(result)) {
      const body = text(template.toJSON());
      expect(body, stack).not.toContain(TEST_DOMAIN.name);
      expect(body, stack).not.toContain(TEST_DOMAIN.hostedZoneId);
    }
  });

  it('[PLT-09] [PFR-018] Cognito sends with COGNITO_DEFAULT and the only SES identity is the fallback address', () => {
    const pools = resourcesOfType(result, 'AWS::Cognito::UserPool');
    expect(pools).toHaveLength(1);
    expect(pools[0]?.props.EmailConfiguration).toEqual({ EmailSendingAccount: 'COGNITO_DEFAULT' });
    expect(result.stacks.auth.sendsWithSes).toBe(false);

    const identities = resourcesOfType(result, 'AWS::SES::EmailIdentity');
    if (fromEmail === undefined) {
      expect(identities).toEqual([]);
    } else {
      expect(identities.map((i) => i.props.EmailIdentity)).toEqual([fromEmail]);
    }
    // The configuration set exists either way, in Messaging only.
    expect(stackIdsWith(result, 'AWS::SES::ConfigurationSet')).toEqual(['Messaging']);
  });

  it('[PLT-09] [PFR-005] CloudFront keeps its default domain (no alias, no custom certificate)', () => {
    const [distribution] = resourcesOfType(result, 'AWS::CloudFront::Distribution');
    const config = (distribution?.props.DistributionConfig ?? {}) as Json;
    expect(config.Aliases).toBeUndefined();
    expect(config.ViewerCertificate).toBeUndefined();
  });
});

const DOMAIN_CASES = [
  {
    env: 'dev',
    webHost: `dev.${TEST_DOMAIN.name}`,
    apiHost: `api.dev.${TEST_DOMAIN.name}`,
    mailDomain: `dev.${TEST_DOMAIN.name}`,
  },
  {
    env: 'prod',
    webHost: `app.${TEST_DOMAIN.name}`,
    apiHost: `api.${TEST_DOMAIN.name}`,
    mailDomain: TEST_DOMAIN.name,
  },
] as const;

describe.each(DOMAIN_CASES)(
  'Domain mode across stacks, $env',
  ({ env, webHost, apiHost, mailDomain }) => {
    const result = synth({ env, domain: true });

    it('[PLT-09] [PFR-005] derives the three hosts from the config used by every stack', () => {
      expect(result.config.domainMode).toBe(true);
      expect(result.config.webHost).toBe(webHost);
      expect(result.config.apiHost).toBe(apiHost);
      expect(result.config.mailDomain).toBe(mailDomain);
    });

    it('[PLT-09] [PFR-005] only EdgeCert is outside the main region, and it holds only the certificate', () => {
      const outside = result.stackList.filter((s) => s.region !== result.config.region);
      expect(outside.map((s) => s.stackName)).toEqual([result.stacks.edgeCert?.stackName]);
      expect(outside[0]?.region).toBe(EDGE_REGION);

      const edgeTypes = Object.values(
        (result.template('EdgeCert').toJSON() as { Resources: Record<string, { Type: string }> })
          .Resources,
      ).map((r) => r.Type);
      expect(edgeTypes).toContain('AWS::CertificateManager::Certificate');
      for (const type of edgeTypes) {
        expect([...CROSS_REGION_TYPES, 'AWS::CertificateManager::Certificate']).toContain(type);
      }
    });

    it('[PLT-09] [PFR-005] ACM certificates are exactly two: web (EdgeCert) and api (Api), no SAN, no wildcard', () => {
      const certs = resourcesOfType(result, 'AWS::CertificateManager::Certificate');
      expect(certs.map((c) => `${c.stack}:${String(c.props.DomainName)}`).sort()).toEqual([
        `Api:${apiHost}`,
        `EdgeCert:${webHost}`,
      ]);
      for (const cert of certs) {
        expect(cert.props.SubjectAlternativeNames).toBeUndefined();
        expect(String(cert.props.DomainName)).not.toContain('*');
      }
    });

    it('[PLT-09] [PFR-005] [PFR-018] one imported hosted zone serves every record of every stack', () => {
      expect(resourcesOfType(result, 'AWS::Route53::HostedZone')).toEqual([]);
      expect(result.app.synth().manifest.missing ?? []).toEqual([]);
      const records = resourcesOfType(result, 'AWS::Route53::RecordSet');
      expect(records.length).toBeGreaterThan(0);
      for (const record of records) {
        expect(record.props.HostedZoneId, record.stack).toBe(TEST_DOMAIN.hostedZoneId);
      }
      // Web (A/AAAA), Api (alias) and Messaging (DKIM, MAIL FROM, DMARC) are the only writers.
      expect(stackIdsWith(result, 'AWS::Route53::RecordSet')).toEqual(['Api', 'Messaging', 'Web']);
    });

    it('[PLT-09] [PFR-005] [PFR-018] the literal record names are the web, api, MAIL FROM and DMARC hosts, never the apex', () => {
      const names = resourcesOfType(result, 'AWS::Route53::RecordSet')
        .map((r) => r.props.Name)
        .filter((name): name is string => typeof name === 'string');
      expect(names).not.toContain(`${TEST_DOMAIN.name}.`);
      expect([...new Set(names)].sort()).toEqual(
        [`${webHost}.`, `${apiHost}.`, `bounce.${mailDomain}.`, `_dmarc.${mailDomain}.`].sort(),
      );
    });

    it('[PLT-09] [PFR-005] the web host is the CloudFront alias, the Auth callback/logout origin and an API CORS origin', () => {
      const [distribution] = resourcesOfType(result, 'AWS::CloudFront::Distribution');
      expect((distribution?.props.DistributionConfig as Json).Aliases).toEqual([webHost]);

      const [client] = resourcesOfType(result, 'AWS::Cognito::UserPoolClient');
      expect(text(client?.props.CallbackURLs)).toContain(`https://${webHost}/auth/callback`);
      expect(text(client?.props.LogoutURLs)).toContain(`https://${webHost}/`);

      const [api] = resourcesOfType(result, 'AWS::ApiGatewayV2::Api');
      const cors = api?.props.CorsConfiguration as { AllowOrigins: string[] };
      expect(cors.AllowOrigins).toContain(`https://${webHost}`);
    });

    it('[PLT-09] [PFR-005] the CSP of every headers policy allows the API custom domain, not execute-api', () => {
      const policies = resourcesOfType(result, 'AWS::CloudFront::ResponseHeadersPolicy');
      expect(policies.length).toBeGreaterThan(0);
      for (const policy of policies) {
        const csp = text(policy.props.ResponseHeadersPolicyConfig);
        expect(csp).toContain(`connect-src 'self' https://${apiHost} `);
        expect(csp).not.toContain('execute-api');
      }
    });

    it('[PLT-09] [PFR-005] the API host is the same in the domain name, the mapping and the alias records', () => {
      const domains = resourcesOfType(result, 'AWS::ApiGatewayV2::DomainName');
      expect(domains.map((d) => d.props.DomainName)).toEqual([apiHost]);
      expect(resourcesOfType(result, 'AWS::ApiGatewayV2::ApiMapping')).toHaveLength(1);
      const aliasNames = resourcesOfType(result, 'AWS::Route53::RecordSet')
        .filter((r) => r.stack === 'Api')
        .map((r) => r.props.Name);
      expect(aliasNames.length).toBeGreaterThan(0);
      for (const name of aliasNames) expect(name).toBe(`${apiHost}.`);
    });

    it('[PLT-09] [PFR-018] [NFR-030] Cognito sends through the Messaging identity and configuration set (DEVELOPER)', () => {
      const identities = resourcesOfType(result, 'AWS::SES::EmailIdentity');
      expect(identities).toHaveLength(1);
      expect(identities[0]?.stack).toBe('Messaging');
      expect(identities[0]?.props.EmailIdentity).toBe(mailDomain);

      const sets = resourcesOfType(result, 'AWS::SES::ConfigurationSet');
      expect(sets).toHaveLength(1);
      const setName = sets[0]?.props.Name;
      expect(setName).toBe(`truffe-pet-health-${env}-default`);

      const [pool] = resourcesOfType(result, 'AWS::Cognito::UserPool');
      const email = pool?.props.EmailConfiguration as Json;
      expect(email.EmailSendingAccount).toBe('DEVELOPER');
      expect(email.ConfigurationSet).toBe(setName);
      expect(text(email.From)).toContain(`no-reply@${mailDomain}`);
      expect(text(email.SourceArn)).toContain(`identity/${mailDomain}`);
      expect(result.stacks.auth.sendsWithSes).toBe(true);
      expect(result.stacks.messaging.sender?.verifiedDomain).toBe(mailDomain);
    });
  },
);

describe('DMARC record across the domain stacks', () => {
  // dmarcReportAddress is read from config/shared.ts only (no context or env override), so the
  // rua= variant is covered by the dmarcRecordValue unit test in test/stacks/messaging-stack.test.ts.
  it.each(['dev', 'prod'] as const)(
    '[PFR-018] [NFR-030] %s: exactly one _dmarc TXT, without rua= while no report address is configured',
    (env) => {
      const result = synth({ env, domain: true });
      expect(result.config.dmarcReportAddress).toBeUndefined();
      const dmarc = resourcesOfType(result, 'AWS::Route53::RecordSet').filter(
        (r) => r.props.Type === 'TXT' && String(r.props.Name).startsWith('_dmarc.'),
      );
      expect(dmarc).toHaveLength(1);
      expect(text(dmarc[0]?.props.ResourceRecords)).not.toContain('rua=');
    },
  );
});
