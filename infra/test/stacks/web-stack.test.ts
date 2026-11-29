// Web stack assertions (T054): dev fallback, prod fallback (`allowNoDomain`), dev and prod domain
// mode; unit test of the spa-rewrite CloudFront Function in Node; the permissions boundary on
// every IAM role of every stack in every mode. [PLT-03] [PLT-09] [PFR-017] [NFR-009] [NFR-013]
import { readFileSync } from 'node:fs';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { SPA_REWRITE_FUNCTION_FILE } from '../../lib/stacks/web-stack.ts';
import { synth, TEST_DOMAIN, type SynthOptions, type SynthResult } from '../helpers/synth.ts';

const ACCOUNT = '000000000000';
/** AWS managed cache policies (fixed ids). */
const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6';
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';

interface WebCase {
  readonly name: string;
  readonly options: SynthOptions;
  readonly env: 'dev' | 'prod';
  readonly webHost: string | undefined;
  readonly apiOrigin: string;
  readonly preload: boolean;
}

const CASES: readonly WebCase[] = [
  {
    name: 'dev fallback',
    options: { env: 'dev' },
    env: 'dev',
    webHost: undefined,
    apiOrigin: 'https://*.execute-api.eu-west-1.amazonaws.com',
    preload: false,
  },
  {
    name: 'prod fallback (allowNoDomain)',
    options: { env: 'prod', allowNoDomain: true },
    env: 'prod',
    webHost: undefined,
    apiOrigin: 'https://*.execute-api.eu-west-1.amazonaws.com',
    preload: false,
  },
  {
    name: 'dev domain mode',
    options: { env: 'dev', domain: true },
    env: 'dev',
    webHost: `dev.${TEST_DOMAIN.name}`,
    apiOrigin: `https://api.dev.${TEST_DOMAIN.name}`,
    preload: false,
  },
  {
    name: 'prod domain mode',
    options: { env: 'prod', domain: true },
    env: 'prod',
    webHost: `app.${TEST_DOMAIN.name}`,
    apiOrigin: `https://api.${TEST_DOMAIN.name}`,
    preload: true,
  },
];

function expectedCsp(c: WebCase): string {
  const docs = `https://truffe-pet-health-${c.env}-documents-${ACCOUNT}.s3.eu-west-1.amazonaws.com`;
  return (
    "default-src 'self'; script-src 'self'; style-src 'self'; " +
    `img-src 'self' data: blob: ${docs}; font-src 'self'; ` +
    `connect-src 'self' ${c.apiOrigin} https://cognito-idp.eu-west-1.amazonaws.com ${docs}; ` +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; " +
    "form-action 'self'; object-src 'none'; upgrade-insecure-requests"
  );
}

interface CfnResourceJson {
  readonly Type: string;
  readonly Properties?: Record<string, unknown>;
}

function resources(template: Template, type: string): CfnResourceJson[] {
  return Object.values(template.findResources(type)) as CfnResourceJson[];
}

interface BehaviorJson {
  readonly PathPattern?: string;
  readonly ViewerProtocolPolicy: string;
  readonly CachePolicyId: string;
  readonly ResponseHeadersPolicyId: { readonly Ref: string };
  readonly FunctionAssociations?: readonly { EventType: string; FunctionARN: unknown }[];
}

interface DistributionConfigJson {
  readonly DefaultCacheBehavior: BehaviorJson;
  readonly CacheBehaviors: readonly BehaviorJson[];
  readonly Origins: readonly Record<string, unknown>[];
}

function distributionConfig(template: Template): DistributionConfigJson {
  const [distribution] = resources(template, 'AWS::CloudFront::Distribution');
  return distribution?.Properties?.DistributionConfig as DistributionConfigJson;
}

/** Logical id of the response headers policy with this name. */
function headersPolicyId(template: Template, name: string): string {
  const found = Object.entries(
    template.findResources('AWS::CloudFront::ResponseHeadersPolicy', {
      Properties: { ResponseHeadersPolicyConfig: { Name: name } },
    }),
  );
  expect(found).toHaveLength(1);
  return found[0]?.[0] ?? '';
}

/** Loads the CloudFront Function source in Node and returns its global `handler`. */
function loadSpaRewrite(): (event: { request: { uri: string } }) => { uri: string } {
  const source = readFileSync(SPA_REWRITE_FUNCTION_FILE, 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- evaluates the function file.
  const factory = new Function(`${source}\nreturn handler;`) as () => (event: {
    request: { uri: string };
  }) => { uri: string };
  return factory();
}

describe('[PLT-03] [PFR-017] spa-rewrite CloudFront Function (Node unit test)', () => {
  const handler = loadSpaRewrite();
  const rewrite = (uri: string): string => handler({ request: { uri } }).uri;

  it.each([
    ['/', '/index.html'],
    ['/app/x', '/index.html'],
    ['/app/dashboard/', '/index.html'],
    ['/admin', '/index.html'],
    ['/auth/callback', '/index.html'],
  ])('[PLT-03] [PFR-017] rewrites the extension-less path %s to %s', (uri, expected) => {
    expect(rewrite(uri)).toBe(expected);
  });

  it.each(['/assets/a.js', '/config.json', '/sw.js', '/manifest.webmanifest', '/index.html'])(
    '[PLT-03] [PFR-017] leaves the file path %s unchanged',
    (uri) => {
      expect(rewrite(uri)).toBe(uri);
    },
  );

  it('[PFR-017] is a plain script for cloudfront-js-2.0: no import/export, under 10 KB', () => {
    const source = readFileSync(SPA_REWRITE_FUNCTION_FILE, 'utf8');
    expect(source).not.toMatch(/^\s*(import|export)\s/m);
    expect(Buffer.byteLength(source)).toBeLessThan(10 * 1024);
  });
});

describe.each(CASES)('Web stack ($name)', (c) => {
  const result: SynthResult = synth(c.options);
  const template = result.template('Web');
  const prefix = `truffe-pet-health-${c.env}`;

  it('[PFR-017] [NFR-009] web bucket: explicit name, SSE-S3, all public access blocked, TLS only', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1);
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: `${prefix}-web-${ACCOUNT}`,
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      WebsiteConfiguration: Match.absent(),
    });
  });

  it('[PFR-017] [NFR-009] OAC: the bucket policy allows only this distribution, denies non-TLS, nothing public', () => {
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    template.hasResourceProperties('AWS::CloudFront::OriginAccessControl', {
      OriginAccessControlConfig: {
        OriginAccessControlOriginType: 's3',
        SigningBehavior: 'always',
        SigningProtocol: 'sigv4',
      },
    });
    const [origin] = distributionConfig(template).Origins;
    expect(origin?.OriginAccessControlId).toBeDefined();
    expect(origin?.S3OriginConfig).toEqual({ OriginAccessIdentity: '' });
    template.resourceCountIs('AWS::CloudFront::CloudFrontOriginAccessIdentity', 0);

    const [policy] = resources(template, 'AWS::S3::BucketPolicy');
    const statements = (
      policy?.Properties?.PolicyDocument as { Statement: Record<string, unknown>[] }
    ).Statement;
    const allows = statements.filter((s) => s.Effect === 'Allow');
    expect(allows).toHaveLength(
      // dev also has the CDK auto-delete provider statement (dev only, autoDeleteObjects).
      result.config.autoDeleteObjects ? 2 : 1,
    );
    for (const allow of allows) expect(allow.Principal).not.toBe('*');
    expect(allows).toContainEqual(
      expect.objectContaining({
        Principal: { Service: 'cloudfront.amazonaws.com' },
        Action: 's3:GetObject',
        Condition: { StringEquals: { 'AWS:SourceArn': expect.anything() as unknown } },
      }),
    );
    expect(statements).toContainEqual(
      expect.objectContaining({
        Effect: 'Deny',
        Action: 's3:*',
        Condition: { Bool: { 'aws:SecureTransport': 'false' } },
      }),
    );
  });

  it('[PLT-03] [PFR-017] [NFR-009] security headers policy: HSTS 2 y + includeSubDomains, exact CSP, DENY, nosniff, referrer, Permissions-Policy', () => {
    template.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 3);
    for (const name of [
      'security-headers',
      'security-headers-no-store',
      'security-headers-immutable',
    ]) {
      template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
        ResponseHeadersPolicyConfig: {
          Name: `${prefix}-${name}`,
          SecurityHeadersConfig: {
            StrictTransportSecurity: {
              AccessControlMaxAgeSec: 63_072_000,
              IncludeSubdomains: true,
              Preload: c.preload,
              Override: true,
            },
            ContentSecurityPolicy: { ContentSecurityPolicy: expectedCsp(c), Override: true },
            ContentTypeOptions: { Override: true },
            FrameOptions: { FrameOption: 'DENY', Override: true },
            ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
          },
          CustomHeadersConfig: {
            Items: Match.arrayWith([
              {
                Header: 'Permissions-Policy',
                Value: 'camera=(self), geolocation=(), microphone=(), payment=()',
                Override: true,
              },
            ]),
          },
        },
      });
    }
  });

  it('[PLT-03] [NFR-009] the CSP has no unsafe-* source, no localhost, and frame-ancestors none', () => {
    const csp = expectedCsp(c);
    expect(csp).not.toMatch(/unsafe-/);
    expect(csp).not.toMatch(/localhost/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp.length).toBeLessThanOrEqual(1783);
  });

  it(`[PLT-09] [PFR-017] [NFR-009] HSTS preload is ${c.preload ? 'on (prod domain mode)' : 'off'}`, () => {
    expect(result.config.hstsPreload).toBe(c.preload);
  });

  it('[PLT-03] [PFR-017] SPA rewrite: function name, runtime 2.0, code from spa-rewrite.js, viewer-request on the default behaviour', () => {
    template.resourceCountIs('AWS::CloudFront::Function', 1);
    template.hasResourceProperties('AWS::CloudFront::Function', {
      Name: `${prefix}-spa-rewrite`,
      AutoPublish: true,
      FunctionConfig: Match.objectLike({ Runtime: 'cloudfront-js-2.0' }),
      FunctionCode: readFileSync(SPA_REWRITE_FUNCTION_FILE, 'utf8'),
    });
    const config = distributionConfig(template);
    expect(config.DefaultCacheBehavior.FunctionAssociations).toEqual([
      { EventType: 'viewer-request', FunctionARN: expect.anything() as unknown },
    ]);
    for (const behavior of config.CacheBehaviors)
      expect(behavior.FunctionAssociations).toBeUndefined();
  });

  it('[PFR-017] cache behaviours: /config.json not cached + no-store, /assets/* cached + immutable', () => {
    const config = distributionConfig(template);
    expect(config.CacheBehaviors.map((b) => b.PathPattern)).toEqual(['/config.json', '/assets/*']);
    const [configJson, assets] = config.CacheBehaviors;

    expect(configJson?.CachePolicyId).toBe(CACHING_DISABLED);
    expect(configJson?.ResponseHeadersPolicyId).toEqual({
      Ref: headersPolicyId(template, `${prefix}-security-headers-no-store`),
    });
    expect(assets?.CachePolicyId).toBe(CACHING_OPTIMIZED);
    expect(assets?.ResponseHeadersPolicyId).toEqual({
      Ref: headersPolicyId(template, `${prefix}-security-headers-immutable`),
    });
    expect(config.DefaultCacheBehavior.CachePolicyId).toBe(CACHING_OPTIMIZED);
    expect(config.DefaultCacheBehavior.ResponseHeadersPolicyId).toEqual({
      Ref: headersPolicyId(template, `${prefix}-security-headers`),
    });

    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: {
        Name: `${prefix}-security-headers-no-store`,
        CustomHeadersConfig: {
          Items: Match.arrayWith([{ Header: 'Cache-Control', Value: 'no-store', Override: true }]),
        },
      },
    });
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: {
        Name: `${prefix}-security-headers-immutable`,
        CustomHeadersConfig: {
          Items: Match.arrayWith([
            {
              Header: 'Cache-Control',
              Value: 'public, max-age=31536000, immutable',
              Override: true,
            },
          ]),
        },
      },
    });
    const defaultPolicy = resources(template, 'AWS::CloudFront::ResponseHeadersPolicy').find(
      (r) =>
        (r.Properties?.ResponseHeadersPolicyConfig as { Name: string }).Name ===
        `${prefix}-security-headers`,
    );
    expect(JSON.stringify(defaultPolicy)).not.toContain('Cache-Control');
  });

  it('[PLT-03] [PFR-017] [NFR-009] HTTP to HTTPS redirect on every behaviour; HTTP/2+3, price class 100, root index.html', () => {
    const config = distributionConfig(template);
    for (const behavior of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
      expect(behavior.ViewerProtocolPolicy).toBe('redirect-to-https');
    }
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Enabled: true,
        HttpVersion: 'http2and3',
        IPV6Enabled: true,
        PriceClass: 'PriceClass_100',
        DefaultRootObject: 'index.html',
      }),
    });
  });

  if (c.webHost !== undefined) {
    const webHost = c.webHost;
    it('[PLT-09] [PFR-017] [NFR-009] domain mode: alias, EdgeCert certificate (cross-region), TLSv1.2_2021, A/AAAA alias records', () => {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Aliases: [webHost],
          ViewerCertificate: {
            // Weak cross-region reference (cdk.json): an output of EdgeCert in us-east-1.
            AcmCertificateArn: {
              'Fn::GetStackOutput': Match.objectLike({
                StackName: `TruffePetHealth-${c.env === 'dev' ? 'Dev' : 'Prod'}-EdgeCert`,
                Region: 'us-east-1',
              }),
            },
            MinimumProtocolVersion: 'TLSv1.2_2021',
            SslSupportMethod: 'sni-only',
          },
        }),
      });
      template.resourceCountIs('Custom::CrossRegionExportReader', 0);
      template.resourceCountIs('AWS::Route53::RecordSet', 2);
      for (const type of ['A', 'AAAA']) {
        template.hasResourceProperties('AWS::Route53::RecordSet', {
          Name: `${webHost}.`,
          Type: type,
          HostedZoneId: TEST_DOMAIN.hostedZoneId,
          AliasTarget: {
            DNSName: { 'Fn::GetAtt': [Match.stringLikeRegexp('^Distribution'), 'DomainName'] },
            // CloudFrontTarget renders the CloudFront zone id through a partition mapping.
            HostedZoneId: Match.anyValue(),
          },
        });
      }
      template.resourceCountIs('AWS::Route53::HostedZone', 0);
    });
  } else {
    it('[PLT-09] [PFR-017] fallback mode: no alias, no custom certificate, no record', () => {
      const config = distributionConfig(template) as unknown as Record<string, unknown>;
      expect(config.Aliases).toBeUndefined();
      expect(config.ViewerCertificate).toBeUndefined();
      template.resourceCountIs('AWS::Route53::RecordSet', 0);
      template.resourceCountIs('Custom::CrossRegionExportReader', 0);
      expect(result.stacks.web.edgeCert).toBeUndefined();
    });
  }

  it('[PFR-017] outputs WebBucketName, DistributionId, DistributionDomainName and WebUrl (no trailing slash)', () => {
    template.hasOutput('WebBucketName', { Value: { Ref: Match.anyValue() } });
    template.hasOutput('DistributionId', { Value: { Ref: Match.anyValue() } });
    template.hasOutput('DistributionDomainName', {
      Value: { 'Fn::GetAtt': [Match.anyValue(), 'DomainName'] },
    });
    if (c.webHost !== undefined) {
      template.hasOutput('WebUrl', { Value: `https://${c.webHost}` });
      expect(result.stacks.web.webOrigin).toBe(`https://${c.webHost}`);
    } else {
      template.hasOutput('WebUrl', {
        Value: {
          'Fn::Join': ['', ['https://', { 'Fn::GetAtt': [Match.anyValue(), 'DomainName'] }]],
        },
      });
    }
  });
});

/**
 * Every role of every stack, in every mode, carries the env boundary. The last case forces strong
 * cross-stack references: CDK then creates the SSM cross-region export writer/reader providers
 * (roles created in `prepare`, after the aspects), covered by `applyBoundaryToLateRoles`.
 */
const BOUNDARY_CASES: readonly { name: string; env: 'dev' | 'prod'; options: SynthOptions }[] = [
  { name: 'dev fallback', env: 'dev', options: { env: 'dev' } },
  { name: 'prod fallback', env: 'prod', options: { env: 'prod', allowNoDomain: true } },
  { name: 'dev domain mode', env: 'dev', options: { env: 'dev', domain: true } },
  {
    name: 'dev domain mode, strong references',
    env: 'dev',
    options: {
      env: 'dev',
      domain: true,
      context: { '@aws-cdk/core:defaultCrossStackReferences': 'strong' },
    },
  },
];

describe.each(BOUNDARY_CASES)(
  'permissions boundary on every role ($name)',
  ({ name, env, options }) => {
    const result = synth(options);

    it('[NFR-013] [PFR-002] every AWS::IAM::Role of every stack has the env permissions boundary (incl. CDK custom-resource roles)', () => {
      const boundary = `:iam::${ACCOUNT}:policy/truffe-pet-health-${env}-app-permissions-boundary`;
      const checked: string[] = [];
      for (const [stackId, stackTemplate] of Object.entries(result.templates)) {
        for (const [logicalId, role] of Object.entries(
          stackTemplate.findResources('AWS::IAM::Role'),
        )) {
          checked.push(`${stackId}/${logicalId}`);
          const value = JSON.stringify(
            (role as CfnResourceJson).Properties?.PermissionsBoundary ?? null,
          );
          expect(value, `${stackId}/${logicalId}`).toContain(boundary);
        }
      }
      // dev always has the CDK auto-delete provider roles (Web, Data).
      if (env === 'dev')
        expect(checked).toContain(
          'Web/CustomS3AutoDeleteObjectsCustomResourceProviderRole3B1BD092',
        );
      if (name.endsWith('strong references')) {
        expect(
          checked.filter((id) => id.startsWith('EdgeCert/CustomCrossRegionExportWriter')),
        ).toHaveLength(1);
        expect(
          checked.filter((id) => id.startsWith('Web/CustomCrossRegionExportReader')),
        ).toHaveLength(1);
      }
    });
  },
);
