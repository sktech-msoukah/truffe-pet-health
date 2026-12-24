// Messaging stack: SES configuration set and identity (T065). Depends on Foundation (plan D7).
// [PLT-09] [PFR-018] [NFR-030]
//
// Domain mode (ADR-0014 §3): domain identity `<mailDomain>` in the imported public hosted zone with
// Easy DKIM 2048-bit (3 CNAMEs written by CDK), custom MAIL FROM `bounce.<mailDomain>` (MX + SPF TXT
// written by CDK, `USE_DEFAULT_VALUE` on MX failure) and the DMARC TXT `_dmarc.<mailDomain>`.
// Fallback mode (ADR-0014 §6): an email-address identity for `fallbackFromEmail`, only when set,
// and no Route 53 record at all.
// The configuration set is the default set of the identity; its event destinations (EventBridge,
// through `EnvScopedRule` with an `envField` on the `ses:configuration-set` tag) are added by 004.
import { CfnOutput } from 'aws-cdk-lib';
import { EventBus } from 'aws-cdk-lib/aws-events';
import { PublicHostedZone, TxtRecord, type IPublicHostedZone } from 'aws-cdk-lib/aws-route53';
import {
  ConfigurationSet,
  ConfigurationSetTlsPolicy,
  DkimIdentity,
  EmailSendingEvent,
  EventDestination,
  EasyDkimSigningKeyLength,
  EmailIdentity,
  Identity,
  MailFromBehaviorOnMxFailure,
  SuppressionReasons,
} from 'aws-cdk-lib/aws-ses';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import type { EnvName, ResolvedConfig } from '../../config/index.ts';
import { resourceName, ssmPath } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';

export interface MessagingStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
}

/** Short name of the configuration set (`truffe-pet-health-<env>-default`, PFR-018). */
export const CONFIGURATION_SET_NAME = 'default';
/** Local part of the sender address in domain mode (`no-reply@<mailDomain>`, ADR-0014 §1). */
export const NO_REPLY_LOCAL_PART = 'no-reply';

export type DmarcPolicy = 'none' | 'quarantine' | 'reject';

/**
 * DMARC policy per env (ADR-0014 §3, PFR-018): `quarantine` until 4 clean weeks of reports, then
 * `reject`. Kept here until the config schema gets a `dmarcPolicy` key.
 */
export const DMARC_POLICY: Readonly<Record<EnvName, DmarcPolicy>> = {
  dev: 'quarantine',
  prod: 'quarantine',
};

/** `v=DMARC1; p=<policy>; rua=mailto:<address>; adkim=s; aspf=s` (`rua` omitted without address). */
export function dmarcRecordValue(policy: DmarcPolicy, reportAddress: string | undefined): string {
  const tags = [
    'v=DMARC1',
    `p=${policy}`,
    ...(reportAddress === undefined ? [] : [`rua=mailto:${reportAddress}`]),
    'adkim=s',
    'aspf=s',
  ];
  return tags.join('; ');
}

/** Display name of the sender (`Truffe` in prod, `Truffe dev` in dev, ADR-0014 §1). */
export function senderName(envName: EnvName): string {
  return envName === 'prod' ? 'Truffe' : `Truffe ${envName}`;
}

/**
 * SES identity for a mail domain that is a SUBDOMAIN of the hosted zone (dev: `dev.<domain>` in
 * the `<domain>` zone). `Identity.publicHostedZone(zone)` would use the zone apex as the identity;
 * this keeps the zone for the DKIM/MAIL FROM records but names the identity `mailDomain`.
 */
class ZoneSubdomainIdentity extends Identity {
  public readonly value: string;
  public readonly hostedZone: IPublicHostedZone;

  public constructor(value: string, hostedZone: IPublicHostedZone) {
    super();
    this.value = value;
    this.hostedZone = hostedZone;
  }
}

/** What the Auth stack needs for `UserPoolEmail.withSES` (literal values, no cross-stack token). */
export interface MessagingSender {
  /** `no-reply@<mailDomain>` in domain mode, `fallbackFromEmail` in fallback mode. */
  readonly fromEmail: string;
  readonly fromName: string;
  /** `sesVerifiedDomain` of `withSES`; only in domain mode. */
  readonly verifiedDomain: string | undefined;
  /** Name of the SES identity (`<mailDomain>` or the fallback address). */
  readonly identityName: string;
}

/**
 * `TruffePetHealth-<Env>-Messaging`: configuration set `truffe-pet-health-<env>-default` and the
 * env's SES identity (domain identity in domain mode, email-address identity in fallback mode when
 * `fallbackFromEmail` is set).
 */
export class MessagingStack extends AppStack {
  public readonly foundation: FoundationStack;
  public readonly configurationSet: ConfigurationSet;
  /** Literal name of the configuration set (explicit physical name). */
  public readonly configurationSetName: string;
  /** Undefined in fallback mode without `fallbackFromEmail`. */
  public readonly emailIdentity: EmailIdentity | undefined;
  /** Sender settings for Auth; undefined when there is no identity. */
  public readonly sender: MessagingSender | undefined;
  /** DMARC TXT record (domain mode only). */
  public readonly dmarcRecord: TxtRecord | undefined;

  public constructor(scope: Construct, id: string, props: MessagingStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
    const { config } = this;

    // --- Configuration set (PFR-018, NFR-030) ---------------------------------------------
    this.configurationSetName = resourceName(config, CONFIGURATION_SET_NAME);
    this.configurationSet = new ConfigurationSet(this, 'DefaultConfigurationSet', {
      configurationSetName: this.configurationSetName,
      reputationMetrics: true,
      suppressionReasons: SuppressionReasons.BOUNCES_AND_COMPLAINTS,
      tlsPolicy: ConfigurationSetTlsPolicy.REQUIRE,
      sendingEnabled: true,
    });

    // Bounce and complaint events go to the default event bus (free, no SNS). The `ses-events` rule of
    // the Workflows stack filters on this configuration-set tag (004 plan D13). Nothing is enabled.
    this.configurationSet.addEventDestination('BounceComplaintToEventBus', {
      configurationSetEventDestinationName: 'bounce-complaint-eventbridge',
      destination: EventDestination.eventBus(
        EventBus.fromEventBusName(this, 'DefaultBus', 'default'),
      ),
      events: [EmailSendingEvent.BOUNCE, EmailSendingEvent.COMPLAINT],
    });

    // --- Identity ----------------------------------------------------------------------------
    const built = config.domainMode ? this.domainIdentity(config) : this.fallbackIdentity(config);
    this.emailIdentity = built?.identity;
    this.sender = built?.sender;
    this.dmarcRecord = built?.dmarc;

    // --- Outputs + SSM parameters (`/truffe-pet-health/<env>/messaging/*`) --------------------
    this.publishValue(
      'ConfigurationSetName',
      'configuration-set-name',
      this.configurationSetName,
      'SES configuration set of the env (PFR-018).',
    );
    if (this.sender !== undefined) {
      this.publishValue(
        'EmailIdentityName',
        'email-identity-name',
        this.sender.identityName,
        'SES identity used to send the env mail (ADR-0014).',
      );
      this.publishValue(
        'FromEmail',
        'from-email',
        this.sender.fromEmail,
        'Sender address of the env (Cognito withSES and email-sender).',
      );
    }
  }

  private domainIdentity(config: ResolvedConfig): BuiltIdentity {
    const { domain, mailDomain, mailFromDomain } = config;
    if (domain === undefined || mailDomain === undefined || mailFromDomain === undefined) {
      throw new Error('Domain mode needs domain, mailDomain and mailFromDomain (ADR-0014).');
    }
    // Imported by attributes: no lookup, credential-free synth (ADR-0014 §1).
    const zone = PublicHostedZone.fromPublicHostedZoneAttributes(this, 'HostedZone', {
      hostedZoneId: domain.hostedZoneId,
      zoneName: domain.name,
    });
    const identity = new EmailIdentity(this, 'DomainIdentity', {
      identity: new ZoneSubdomainIdentity(mailDomain, zone),
      configurationSet: this.configurationSet,
      dkimIdentity: DkimIdentity.easyDkim(EasyDkimSigningKeyLength.RSA_2048_BIT),
      dkimSigning: true,
      mailFromDomain,
      mailFromBehaviorOnMxFailure: MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE,
    });
    const dmarc = new TxtRecord(this, 'DmarcRecord', {
      zone,
      recordName: `_dmarc.${mailDomain}`,
      values: [dmarcRecordValue(DMARC_POLICY[config.envName], config.dmarcReportAddress)],
    });
    return {
      identity,
      dmarc,
      sender: {
        fromEmail: `${NO_REPLY_LOCAL_PART}@${mailDomain}`,
        fromName: senderName(config.envName),
        verifiedDomain: mailDomain,
        identityName: mailDomain,
      },
    };
  }

  private fallbackIdentity(config: ResolvedConfig): BuiltIdentity | undefined {
    const address = config.fallbackFromEmail;
    if (address === undefined) return undefined;
    const identity = new EmailIdentity(this, 'FallbackEmailIdentity', {
      identity: Identity.email(address),
      configurationSet: this.configurationSet,
    });
    return {
      identity,
      dmarc: undefined,
      sender: {
        fromEmail: address,
        fromName: senderName(config.envName),
        verifiedDomain: undefined,
        identityName: address,
      },
    };
  }

  /** Stack output (exact id) + SSM String parameter under `/truffe-pet-health/<env>/messaging/`. */
  private publishValue(
    outputId: string,
    ssmName: string,
    value: string,
    description: string,
  ): void {
    new CfnOutput(this, outputId, { value, description });
    new StringParameter(this, `${outputId}Parameter`, {
      parameterName: ssmPath(this.config, 'messaging', ssmName),
      stringValue: value,
      description,
    });
  }
}

interface BuiltIdentity {
  readonly identity: EmailIdentity;
  readonly dmarc: TxtRecord | undefined;
  readonly sender: MessagingSender;
}
