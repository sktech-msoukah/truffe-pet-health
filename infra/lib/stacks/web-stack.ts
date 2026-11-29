// Web stack: private web bucket, CloudFront distribution with OAC, SPA rewrite function and the
// security headers policy; domain mode adds the EdgeCert certificate, the alias and the Route 53
// records (T054). [PLT-03] [PLT-09] [PFR-017] [NFR-009]
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration } from 'aws-cdk-lib';
import {
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  PriceClass,
  ResponseHeadersPolicy,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
  type BehaviorOptions,
  type ICachePolicy,
  type ResponseCustomHeader,
  type ResponseSecurityHeadersBehavior,
} from 'aws-cdk-lib/aws-cloudfront';
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AaaaRecord, ARecord, PublicHostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  ObjectOwnership,
  type IBucket,
} from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { bucketName, resourceName } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { EdgeCertStack } from './edge-cert-stack.ts';

/** Source of the viewer-request CloudFront Function (plain JS, tested in Node). */
export const SPA_REWRITE_FUNCTION_FILE: string = fileURLToPath(
  new URL('../functions/spa-rewrite.js', import.meta.url),
);

/** HSTS max-age: 2 years (PFR-017), above the 1-year minimum of PLT-03 scenario 2. */
export const HSTS_MAX_AGE_SECONDS = 63_072_000;

/** `Permissions-Policy` value of PFR-017 (camera kept for the future document capture). */
export const PERMISSIONS_POLICY = 'camera=(self), geolocation=(), microphone=(), payment=()';

/** `Cache-Control` of `/config.json` (runtime config, D15): never stored by any cache. */
export const CONFIG_CACHE_CONTROL = 'no-store';

/** `Cache-Control` of `/assets/*` (content-hashed Vite output): cached for a year, immutable. */
export const ASSETS_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** Path patterns of the extra cache behaviours. */
export const CONFIG_PATH = '/config.json';
export const ASSETS_PATH = '/assets/*';

/**
 * The CSP of plan D8, built only from literal strings (plan D7: Web depends on nothing but
 * EdgeCert, so no API or bucket token can appear here):
 * - API origin: `https://<apiHost>` in domain mode, any `execute-api` host of the region in
 *   fallback mode (the API id is only known after the Api stack is deployed);
 * - documents bucket host: deterministic `truffe-pet-health-<env>-documents-<acct>.s3.<region>...`.
 * No `unsafe-inline` / `unsafe-eval`, no localhost source (the CSP does not apply to `vite dev`).
 */
export function contentSecurityPolicy(config: ResolvedConfig): string {
  const apiOrigin =
    config.domainMode && config.apiHost !== undefined
      ? `https://${config.apiHost}`
      : `https://*.execute-api.${config.region}.amazonaws.com`;
  const documentsOrigin = `https://${bucketName(config, 'documents')}.s3.${config.region}.amazonaws.com`;
  const cognitoOrigin = `https://cognito-idp.${config.region}.amazonaws.com`;
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob: ${documentsOrigin}`,
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin} ${cognitoOrigin} ${documentsOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

export interface WebStackProps extends AppStackProps {
  /** Certificate stack, present only in domain mode (plan D7: Web needs only EdgeCert). */
  readonly edgeCert?: EdgeCertStack | undefined;
}

/**
 * `TruffePetHealth-<Env>-Web` (PFR-017):
 * - web bucket `truffe-pet-health-<env>-web-<acct>`: SSE-S3, all public access blocked, TLS
 *   only, bucket-owner-enforced; read only by the distribution through OAC;
 * - distribution: redirect to HTTPS, HTTP/2 + HTTP/3, price class 100, root `index.html`, the
 *   `spa-rewrite` viewer-request function on the default behaviour;
 * - response headers policies: `security-headers` (default behaviour) and two variants with the
 *   same security headers plus a `Cache-Control` override, because a behaviour takes exactly one
 *   policy: `security-headers-no-store` for `/config.json` (caching disabled at the edge too) and
 *   `security-headers-immutable` for the content-hashed `/assets/*`;
 * - domain mode: alias `config.webHost`, the EdgeCert certificate (cross-region reference),
 *   `TLSv1.2_2021`, A and AAAA alias records in the imported zone.
 *
 * `config.json`, the build and the invalidations are handled by `deploy.yml` (plan D15).
 */
export class WebStack extends AppStack {
  public readonly edgeCert: EdgeCertStack | undefined;
  public readonly webBucket: Bucket;
  public readonly distribution: Distribution;
  public readonly securityHeadersPolicy: ResponseHeadersPolicy;
  /**
   * `https://<webHost>` in domain mode, `https://<id>.cloudfront.net` (a token) in fallback mode:
   * the origin used by the Auth callback URLs and the API CORS configuration.
   */
  public readonly webOrigin: string;

  public constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);
    const { config } = this;
    this.edgeCert = props.edgeCert;

    const domain = config.domainMode ? this.domainSettings(props.edgeCert) : undefined;

    this.webBucket = new Bucket(this, 'WebBucket', {
      bucketName: bucketName(config, 'web'),
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      removalPolicy: config.removalPolicy,
      autoDeleteObjects: config.autoDeleteObjects,
    });

    const securityHeaders = securityHeadersBehavior(config);
    const permissionsPolicy: ResponseCustomHeader = {
      header: 'Permissions-Policy',
      value: PERMISSIONS_POLICY,
      override: true,
    };
    const headersPolicy = (
      policyId: string,
      name: string,
      comment: string,
      cacheControl?: string,
    ): ResponseHeadersPolicy =>
      new ResponseHeadersPolicy(this, policyId, {
        responseHeadersPolicyName: resourceName(config, name),
        comment,
        securityHeadersBehavior: securityHeaders,
        customHeadersBehavior: {
          customHeaders: [
            permissionsPolicy,
            ...(cacheControl === undefined
              ? []
              : [{ header: 'Cache-Control', value: cacheControl, override: true }]),
          ],
        },
      });

    this.securityHeadersPolicy = headersPolicy(
      'SecurityHeadersPolicy',
      'security-headers',
      'Truffe security headers: HSTS, strict CSP, nosniff, DENY framing (PFR-017).',
    );
    const noStorePolicy = headersPolicy(
      'NoStoreHeadersPolicy',
      'security-headers-no-store',
      'Truffe security headers + Cache-Control no-store, for /config.json (PFR-017).',
      CONFIG_CACHE_CONTROL,
    );
    const immutablePolicy = headersPolicy(
      'ImmutableHeadersPolicy',
      'security-headers-immutable',
      'Truffe security headers + immutable Cache-Control, for /assets/* (PFR-017).',
      ASSETS_CACHE_CONTROL,
    );

    const spaRewrite = new CloudFrontFunction(this, 'SpaRewriteFunction', {
      functionName: resourceName(config, 'spa-rewrite'),
      comment: 'Rewrites extension-less SPA paths to /index.html (PFR-017).',
      code: FunctionCode.fromFile({ filePath: SPA_REWRITE_FUNCTION_FILE }),
      runtime: FunctionRuntime.JS_2_0,
    });

    const origin = S3BucketOrigin.withOriginAccessControl(this.webBucket as IBucket);
    const fileBehavior = (
      cachePolicy: ICachePolicy,
      responseHeadersPolicy: ResponseHeadersPolicy,
    ): BehaviorOptions => ({
      origin,
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy,
      responseHeadersPolicy,
      compress: true,
    });

    this.distribution = new Distribution(this, 'Distribution', {
      comment: `${resourceName(config, 'web')}: Truffe web shell (PFR-017)`,
      defaultRootObject: 'index.html',
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      enableIpv6: true,
      defaultBehavior: {
        ...fileBehavior(CachePolicy.CACHING_OPTIMIZED, this.securityHeadersPolicy),
        functionAssociations: [
          { function: spaRewrite, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        [CONFIG_PATH]: fileBehavior(CachePolicy.CACHING_DISABLED, noStorePolicy),
        [ASSETS_PATH]: fileBehavior(CachePolicy.CACHING_OPTIMIZED, immutablePolicy),
      },
      ...(domain && {
        domainNames: [domain.webHost],
        certificate: domain.edgeCert.certificate,
        minimumProtocolVersion: SecurityPolicyProtocol.TLS_V1_2_2021,
      }),
    });

    if (domain) {
      const zone = PublicHostedZone.fromPublicHostedZoneAttributes(this, 'HostedZone', {
        hostedZoneId: domain.hostedZoneId,
        zoneName: domain.zoneName,
      });
      const target = RecordTarget.fromAlias(new CloudFrontTarget(this.distribution));
      new ARecord(this, 'WebAliasRecord', { zone, recordName: domain.webHost, target });
      new AaaaRecord(this, 'WebAliasRecordIpv6', { zone, recordName: domain.webHost, target });
    }

    this.webOrigin = domain
      ? `https://${domain.webHost}`
      : `https://${this.distribution.distributionDomainName}`;

    new CfnOutput(this, 'WebBucketName', {
      description: 'Private web bucket; deploy.yml syncs the build into it.',
      value: this.webBucket.bucketName,
    });
    new CfnOutput(this, 'DistributionId', {
      description: 'CloudFront distribution id; deploy.yml invalidates it after the sync.',
      value: this.distribution.distributionId,
    });
    new CfnOutput(this, 'DistributionDomainName', {
      description: 'CloudFront domain name (<id>.cloudfront.net).',
      value: this.distribution.distributionDomainName,
    });
    new CfnOutput(this, 'WebUrl', {
      description: 'Public URL of the web app (no trailing slash).',
      value: this.webOrigin,
    });
  }

  private domainSettings(edgeCert: EdgeCertStack | undefined): {
    readonly edgeCert: EdgeCertStack;
    readonly webHost: string;
    readonly hostedZoneId: string;
    readonly zoneName: string;
  } {
    const { domain, webHost } = this.config;
    if (edgeCert === undefined || domain === undefined || webHost === undefined) {
      throw new Error(
        'WebStack in domain mode needs the EdgeCert stack, domainName and hostedZoneId (PFR-005).',
      );
    }
    return { edgeCert, webHost, hostedZoneId: domain.hostedZoneId, zoneName: domain.name };
  }
}

/** Security headers shared by the three response headers policies (PFR-017, plan D8). */
function securityHeadersBehavior(config: ResolvedConfig): ResponseSecurityHeadersBehavior {
  return {
    strictTransportSecurity: {
      accessControlMaxAge: Duration.seconds(HSTS_MAX_AGE_SECONDS),
      includeSubdomains: true,
      // `config.hstsPreload` = env wish AND domain mode: true only in prod domain mode.
      preload: config.hstsPreload,
      override: true,
    },
    contentSecurityPolicy: { contentSecurityPolicy: contentSecurityPolicy(config), override: true },
    contentTypeOptions: { override: true },
    frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
    referrerPolicy: {
      referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
      override: true,
    },
  };
}
