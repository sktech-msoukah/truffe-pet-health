// Messaging stack assertions (T065): configuration set, SES identity in domain and fallback mode,
// DMARC record, outputs/SSM for the Auth stack. [PLT-09] [PFR-018] [NFR-030]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  DMARC_POLICY,
  dmarcRecordValue,
  senderName,
  type MessagingStack,
} from '../../lib/stacks/messaging-stack.ts';
import { synth, TEST_DOMAIN } from '../helpers/synth.ts';

const FALLBACK_FROM = 'sender@example.com';

function configurationSetName(env: 'dev' | 'prod'): string {
  return `truffe-pet-health-${env}-default`;
}

function expectConfigurationSet(template: Template, env: 'dev' | 'prod'): void {
  template.resourceCountIs('AWS::SES::ConfigurationSet', 1);
  template.hasResourceProperties('AWS::SES::ConfigurationSet', {
    Name: configurationSetName(env),
    ReputationOptions: { ReputationMetricsEnabled: true },
    SuppressionOptions: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
    DeliveryOptions: { TlsPolicy: 'REQUIRE' },
    SendingOptions: { SendingEnabled: true },
  });
}

function expectSsm(template: Template, env: 'dev' | 'prod', name: string, value: string): void {
  template.hasResourceProperties('AWS::SSM::Parameter', {
    Name: `/truffe-pet-health/${env}/messaging/${name}`,
    Type: 'String',
    Value: value,
  });
}

function outputValue(template: Template, id: string): unknown {
  const outputs = template.findOutputs(id);
  const keys = Object.keys(outputs);
  expect(keys).toHaveLength(1);
  return (outputs[keys[0]!] as { Value: unknown }).Value;
}

describe('Messaging stack, dev fallback without fallbackFromEmail', () => {
  const result = synth({ env: 'dev' });
  const template = result.template('Messaging');
  const stack: MessagingStack = result.stacks.messaging;

  it('[PLT-09] [PFR-018] [NFR-030] has the configuration set truffe-pet-health-dev-default with its settings', () => {
    expectConfigurationSet(template, 'dev');
    expect(stack.configurationSetName).toBe(configurationSetName('dev'));
  });

  it('[PLT-09] [PFR-018] creates no SES identity without fallbackFromEmail', () => {
    template.resourceCountIs('AWS::SES::EmailIdentity', 0);
    expect(stack.emailIdentity).toBeUndefined();
    expect(stack.sender).toBeUndefined();
  });

  it('[PLT-09] [PFR-018] writes no Route 53 record in fallback mode', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
    expect(stack.dmarcRecord).toBeUndefined();
  });

  it('[PLT-09] [PFR-018] exports only the configuration set name (output + SSM)', () => {
    expect(outputValue(template, 'ConfigurationSetName')).toBe(configurationSetName('dev'));
    expect(Object.keys(template.findOutputs('FromEmail'))).toHaveLength(0);
    template.resourceCountIs('AWS::SSM::Parameter', 1);
    expectSsm(template, 'dev', 'configuration-set-name', configurationSetName('dev'));
  });
});

describe('Messaging stack, dev fallback with fallbackFromEmail', () => {
  const result = synth({ env: 'dev', context: { fallbackFromEmail: FALLBACK_FROM } });
  const template = result.template('Messaging');
  const stack = result.stacks.messaging;

  it('[PLT-09] [PFR-018] [NFR-030] has the configuration set with its settings', () => {
    expectConfigurationSet(template, 'dev');
  });

  it('[PLT-09] [PFR-018] creates one email-address identity for fallbackFromEmail, with the configuration set', () => {
    template.resourceCountIs('AWS::SES::EmailIdentity', 1);
    template.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: FALLBACK_FROM,
      ConfigurationSetAttributes: { ConfigurationSetName: Match.anyValue() },
      MailFromAttributes: Match.absent(),
    });
  });

  it('[PLT-09] [PFR-018] writes no Route 53 record in fallback mode', () => {
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
  });

  it('[PLT-09] [PFR-018] exposes the sender to Auth and exports it (outputs + SSM)', () => {
    expect(stack.sender).toEqual({
      fromEmail: FALLBACK_FROM,
      fromName: 'Truffe dev',
      verifiedDomain: undefined,
      identityName: FALLBACK_FROM,
    });
    expect(outputValue(template, 'FromEmail')).toBe(FALLBACK_FROM);
    expect(outputValue(template, 'EmailIdentityName')).toBe(FALLBACK_FROM);
    template.resourceCountIs('AWS::SSM::Parameter', 3);
    expectSsm(template, 'dev', 'configuration-set-name', configurationSetName('dev'));
    expectSsm(template, 'dev', 'from-email', FALLBACK_FROM);
    expectSsm(template, 'dev', 'email-identity-name', FALLBACK_FROM);
  });
});

describe('Messaging stack, prod with allowNoDomain', () => {
  const result = synth({ env: 'prod', allowNoDomain: true });
  const template = result.template('Messaging');

  it('[PLT-09] [PFR-018] [NFR-030] has the configuration set truffe-pet-health-prod-default with its settings', () => {
    expectConfigurationSet(template, 'prod');
    expectSsm(template, 'prod', 'configuration-set-name', configurationSetName('prod'));
  });

  it('[PLT-09] [PFR-018] has no identity and no Route 53 record (prod has no fallbackFromEmail)', () => {
    template.resourceCountIs('AWS::SES::EmailIdentity', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
    expect(result.stacks.messaging.sender).toBeUndefined();
  });
});

const DOMAIN_CASES = [
  { env: 'dev', mailDomain: `dev.${TEST_DOMAIN.name}`, fromName: 'Truffe dev' },
  { env: 'prod', mailDomain: TEST_DOMAIN.name, fromName: 'Truffe' },
] as const;

describe.each(DOMAIN_CASES)(
  'Messaging stack, $env domain mode',
  ({ env, mailDomain, fromName }) => {
    const result = synth({ env, domain: true });
    const template = result.template('Messaging');
    const stack = result.stacks.messaging;
    const mailFrom = `bounce.${mailDomain}`;

    it('[PLT-09] [PFR-018] [NFR-030] has the configuration set with its settings', () => {
      expectConfigurationSet(template, env);
    });

    it('[PLT-09] [PFR-018] [NFR-030] has the domain identity with Easy DKIM 2048, MAIL FROM and USE_DEFAULT_VALUE', () => {
      template.resourceCountIs('AWS::SES::EmailIdentity', 1);
      template.hasResourceProperties('AWS::SES::EmailIdentity', {
        EmailIdentity: mailDomain,
        DkimAttributes: { SigningEnabled: true },
        DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' },
        MailFromAttributes: { MailFromDomain: mailFrom, BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' },
        ConfigurationSetAttributes: { ConfigurationSetName: Match.anyValue() },
      });
    });

    it('[PLT-09] [PFR-018] [NFR-030] writes the 3 DKIM CNAMEs, the MAIL FROM MX + SPF and the DMARC TXT in the imported zone', () => {
      template.resourceCountIs('AWS::Route53::RecordSet', 6);
      template.resourcePropertiesCountIs(
        'AWS::Route53::RecordSet',
        { Type: 'CNAME', HostedZoneId: TEST_DOMAIN.hostedZoneId },
        3,
      );
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: 'MX',
        Name: `${mailFrom}.`,
        HostedZoneId: TEST_DOMAIN.hostedZoneId,
        ResourceRecords: ['10 feedback-smtp.eu-west-1.amazonses.com'],
      });
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: 'TXT',
        Name: `${mailFrom}.`,
        ResourceRecords: ['"v=spf1 include:amazonses.com ~all"'],
      });
    });

    it('[PLT-09] [PFR-018] [NFR-030] writes _dmarc.<mailDomain> with the env policy, strict alignment and no rua without report address', () => {
      expect(result.config.dmarcReportAddress).toBeUndefined();
      const value = dmarcRecordValue(DMARC_POLICY[env], undefined);
      expect(value).toBe('v=DMARC1; p=quarantine; adkim=s; aspf=s');
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: 'TXT',
        Name: `_dmarc.${mailDomain}.`,
        HostedZoneId: TEST_DOMAIN.hostedZoneId,
        ResourceRecords: [`"${value}"`],
      });
    });

    it('[PLT-09] [PFR-018] writes no record at the apex and no apex TXT', () => {
      const records = Object.values(template.findResources('AWS::Route53::RecordSet')) as {
        Properties: { Name: unknown; Type: string };
      }[];
      for (const record of records) {
        if (typeof record.Properties.Name !== 'string') continue; // DKIM token names (GetAtt)
        expect(record.Properties.Name).not.toBe(`${TEST_DOMAIN.name}.`);
      }
    });

    it('[PLT-09] [PFR-018] exposes the sender to Auth (withSES) and exports it (outputs + SSM)', () => {
      expect(stack.sender).toEqual({
        fromEmail: `no-reply@${mailDomain}`,
        fromName,
        verifiedDomain: mailDomain,
        identityName: mailDomain,
      });
      expect(stack.configurationSetName).toBe(configurationSetName(env));
      expect(outputValue(template, 'FromEmail')).toBe(`no-reply@${mailDomain}`);
      expect(outputValue(template, 'EmailIdentityName')).toBe(mailDomain);
      expect(outputValue(template, 'ConfigurationSetName')).toBe(configurationSetName(env));
      expectSsm(template, env, 'from-email', `no-reply@${mailDomain}`);
      expectSsm(template, env, 'email-identity-name', mailDomain);
      expectSsm(template, env, 'configuration-set-name', configurationSetName(env));
    });
  },
);

describe('Messaging helpers', () => {
  it('[PFR-018] [NFR-030] DMARC value adds rua=mailto: when a report address is set', () => {
    expect(dmarcRecordValue('quarantine', 'dmarc@example.org')).toBe(
      'v=DMARC1; p=quarantine; rua=mailto:dmarc@example.org; adkim=s; aspf=s',
    );
    expect(dmarcRecordValue('reject', undefined)).toBe('v=DMARC1; p=reject; adkim=s; aspf=s');
  });

  it('[PFR-018] sender names follow ADR-0014', () => {
    expect(senderName('prod')).toBe('Truffe');
    expect(senderName('dev')).toBe('Truffe dev');
  });
});

describe('Messaging stack: bounce and complaint events to the default bus (004 T029) [FR-105]', () => {
  for (const env of ['dev', 'prod'] as const) {
    it(`${env}: one EventBridge event destination on the default bus, BOUNCE + COMPLAINT only`, () => {
      const template = synth({ env, allowNoDomain: env === 'prod' }).template('Messaging');
      template.resourceCountIs('AWS::SES::ConfigurationSetEventDestination', 1);
      template.hasResourceProperties('AWS::SES::ConfigurationSetEventDestination', {
        EventDestination: {
          Enabled: true,
          MatchingEventTypes: ['bounce', 'complaint'],
          EventBridgeDestination: {
            EventBusArn: Match.objectLike({ 'Fn::Join': Match.anyValue() }),
          },
        },
      });
      expect(JSON.stringify(template.toJSON())).toContain('event-bus/default');
    });
  }
});
