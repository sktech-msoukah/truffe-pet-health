// EdgeCert stack (us-east-1, domain mode only): the DNS-validated ACM certificate of the web host
// and nothing else (T064, ADR-0014 §2). [PLT-09] [PFR-005] [NFR-009] [NFR-017]
import { CfnOutput } from 'aws-cdk-lib';
import {
  Certificate,
  CertificateValidation,
  type ICertificate,
} from 'aws-cdk-lib/aws-certificatemanager';
import { PublicHostedZone } from 'aws-cdk-lib/aws-route53';
import type { Construct } from 'constructs';
import { EDGE_REGION, resourceName } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';

export type EdgeCertStackProps = AppStackProps;

/**
 * `TruffePetHealth-<Env>-EdgeCert`: one ACM certificate for `config.webHost` (`dev.<domain>` /
 * `app.<domain>`), DNS-validated in the existing public hosted zone, imported by attributes (no
 * lookup). CloudFront only accepts certificates from us-east-1, so this is the one stack outside
 * eu-west-1; it holds no personal data (NFR-017).
 *
 * The Web stack consumes `certificate` directly (`props.edgeCert.certificate`): the app builder
 * sets `crossRegionReferences` on EdgeCert and Web in domain mode, so CDK turns the ARN token into
 * a weak cross-region reference (`Fn::GetStackOutput` on a published output of this stack), not a
 * CloudFormation export and not an SSM parameter.
 */
export class EdgeCertStack extends AppStack {
  /** Certificate of the CloudFront alias, for the Web stack (cross-region reference). */
  public readonly certificate: ICertificate;
  /** The host the certificate covers (`config.webHost`). */
  public readonly webHost: string;

  public constructor(scope: Construct, id: string, props: EdgeCertStackProps) {
    super(scope, id, props);
    const { config } = props;
    const { domain, webHost } = config;

    if (!config.domainMode || domain === undefined || webHost === undefined) {
      throw new Error(
        'EdgeCertStack is only valid in domain mode (PFR-005): set domainName and hostedZoneId.',
      );
    }
    if (this.region !== EDGE_REGION) {
      throw new Error(
        `EdgeCertStack must be deployed in ${EDGE_REGION} (CloudFront), got ${this.region}.`,
      );
    }
    this.webHost = webHost;

    const zone = PublicHostedZone.fromPublicHostedZoneAttributes(this, 'HostedZone', {
      hostedZoneId: domain.hostedZoneId,
      zoneName: domain.name,
    });

    this.certificate = new Certificate(this, 'WebCertificate', {
      domainName: webHost,
      certificateName: resourceName(config, 'web-certificate'),
      validation: CertificateValidation.fromDns(zone),
    });

    new CfnOutput(this, 'WebCertificateArn', {
      description: `ACM certificate (us-east-1) of ${webHost}, used by the CloudFront distribution.`,
      value: this.certificate.certificateArn,
    });
  }
}
