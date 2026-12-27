// Data stack buckets (T022): names, privacy, TLS, encryption, lifecycle, versioning, CORS and
// removal per env. [PLT-06] [PFR-007] [NFR-009] [NFR-020]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { BUCKET_LIFECYCLE_DAYS, documentsCorsRule } from '../../lib/constructs/buckets.ts';
import { synth } from '../helpers/synth.ts';

const ACCOUNT = '000000000000';

interface CfnResource {
  readonly Type: string;
  readonly Properties: Record<string, unknown>;
  readonly DeletionPolicy?: string;
  readonly UpdateReplacePolicy?: string;
}

interface Statement {
  readonly Effect: string;
  readonly Action: unknown;
  readonly Principal?: unknown;
  readonly Condition?: Record<string, Record<string, unknown>>;
  readonly Resource: unknown;
}

const names = (env: string): Record<'documents' | 'exports' | 'avDefinitions', string> => ({
  documents: `truffe-pet-health-${env}-documents-${ACCOUNT}`,
  exports: `truffe-pet-health-${env}-exports-${ACCOUNT}`,
  avDefinitions: `truffe-pet-health-${env}-av-definitions-${ACCOUNT}`,
});

function buckets(template: Template): Record<string, CfnResource> {
  return template.findResources('AWS::S3::Bucket') as Record<string, CfnResource>;
}

function bucketEntry(template: Template, name: string): [string, CfnResource] {
  const found = Object.entries(buckets(template)).find(([, b]) => b.Properties.BucketName === name);
  if (!found) throw new Error(`Bucket ${name} not found`);
  return found;
}

const bucket = (template: Template, name: string): CfnResource => bucketEntry(template, name)[1];

function policyStatements(template: Template, name: string): Statement[] {
  const [logicalId] = bucketEntry(template, name);
  const policies = Object.values(
    template.findResources('AWS::S3::BucketPolicy') as Record<string, CfnResource>,
  ).filter((p) => JSON.stringify(p.Properties.Bucket) === JSON.stringify({ Ref: logicalId }));
  expect(policies).toHaveLength(1);
  const doc = policies[0]?.Properties.PolicyDocument as { Statement: Statement[] };
  return doc.Statement;
}

function corsOrigins(template: Template, name: string): unknown[] {
  const cors = bucket(template, name).Properties.CorsConfiguration as {
    CorsRules: { AllowedOrigins: unknown[] }[];
  };
  expect(cors.CorsRules).toHaveLength(1);
  return cors.CorsRules[0]?.AllowedOrigins ?? [];
}

describe('Data stack buckets', () => {
  let dev: Template;
  let prod: Template;
  let devDomain: Template;
  let prodDomain: Template;

  beforeAll(() => {
    dev = synth({ env: 'dev' }).template('Data');
    prod = synth({ env: 'prod', allowNoDomain: true }).template('Data');
    devDomain = synth({ env: 'dev', domain: true }).template('Data');
    prodDomain = synth({ env: 'prod', domain: true }).template('Data');
  });

  const envs = (): [string, Template][] => [
    ['dev', dev],
    ['prod', prod],
  ];

  it('[PLT-06] [PFR-007] creates exactly the documents, exports and av-definitions buckets with the account suffix', () => {
    for (const [env, template] of envs()) {
      template.resourceCountIs('AWS::S3::Bucket', 3);
      const actual = Object.values(buckets(template))
        .map((b) => b.Properties.BucketName)
        .sort();
      expect(actual).toEqual(Object.values(names(env)).sort());
    }
  });

  it('[PFR-007] [NFR-009] every bucket blocks public access and enforces BucketOwnerEnforced', () => {
    for (const [, template] of envs()) {
      for (const b of Object.values(buckets(template))) {
        expect(b.Properties.PublicAccessBlockConfiguration).toEqual({
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        });
        expect(b.Properties.OwnershipControls).toEqual({
          Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }],
        });
      }
    }
  });

  it('[PFR-007] [NFR-009] every bucket policy denies non-TLS and TLS < 1.2 requests (enforceSSL)', () => {
    for (const [env, template] of envs()) {
      for (const name of Object.values(names(env))) {
        const statements = policyStatements(template, name);
        expect(statements).toContainEqual(
          expect.objectContaining({
            Effect: 'Deny',
            Action: 's3:*',
            Principal: { AWS: '*' },
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        );
        expect(statements).toContainEqual(
          expect.objectContaining({
            Effect: 'Deny',
            Action: 's3:*',
            Condition: { NumericLessThan: { 's3:TlsVersion': 1.2 } },
          }),
        );
      }
    }
  });

  it('[PFR-007] [PFR-008] [NFR-009] documents and exports use the user-content CMK with an S3 Bucket Key', () => {
    for (const [env, template] of envs()) {
      for (const name of [names(env).documents, names(env).exports]) {
        template.hasResourceProperties('AWS::S3::Bucket', {
          BucketName: name,
          BucketEncryption: {
            ServerSideEncryptionConfiguration: [
              {
                BucketKeyEnabled: true,
                ServerSideEncryptionByDefault: {
                  SSEAlgorithm: 'aws:kms',
                  // Cross-stack reference to the Foundation CMK (never an AWS managed key); weak
                  // reference (cdk.json `defaultCrossStackReferences: weak`): Fn::GetStackOutput.
                  KMSMasterKeyID: {
                    'Fn::GetStackOutput': Match.objectLike({
                      StackName: Match.stringLikeRegexp('Foundation'),
                    }),
                  },
                },
              },
            ],
          },
        });
      }
    }
  });

  it('[PFR-007] [NFR-009] av-definitions uses SSE-S3', () => {
    for (const [env, template] of envs()) {
      expect(bucket(template, names(env).avDefinitions).Properties.BucketEncryption).toEqual({
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
        ],
      });
    }
  });

  it('[PFR-007] [NFR-020] [NFR-035] documents lifecycle: uploads/ 31 d + noncurrent 1 d, imports/ 30 d + noncurrent 1 d (007), vault/ Standard-IA 30 d, noncurrent 30 d, delete-marker cleanup, multipart 1 d', () => {
    for (const [env, template] of envs()) {
      const rules = (
        bucket(template, names(env).documents).Properties.LifecycleConfiguration as {
          Rules: unknown[];
        }
      ).Rules;
      expect(rules).toEqual([
        {
          Id: 'uploads-expire',
          Prefix: 'uploads/',
          ExpirationInDays: 31,
          NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          Status: 'Enabled',
        },
        {
          Id: 'imports-expire',
          Prefix: 'imports/',
          ExpirationInDays: 30,
          NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          Status: 'Enabled',
        },
        {
          Id: 'vault-to-standard-ia',
          Prefix: 'vault/',
          Transitions: [{ StorageClass: 'STANDARD_IA', TransitionInDays: 30 }],
          Status: 'Enabled',
        },
        {
          Id: 'noncurrent-versions-expire',
          NoncurrentVersionExpiration: { NoncurrentDays: 30 },
          Status: 'Enabled',
        },
        { Id: 'expired-delete-markers', ExpiredObjectDeleteMarker: true, Status: 'Enabled' },
        {
          Id: 'abort-incomplete-multipart',
          AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          Status: 'Enabled',
        },
      ]);
    }
    // Expired uploads vanish within 35 days (NFR-020): delete marker + noncurrent expiry.
    expect(
      BUCKET_LIFECYCLE_DAYS.uploadsExpiration +
        BUCKET_LIFECYCLE_DAYS.uploadsNoncurrentVersionExpiration,
    ).toBeLessThanOrEqual(35);
    // 007 import outputs vanish within 31 days (FR-134, NFR-035).
    expect(
      BUCKET_LIFECYCLE_DAYS.importsExpiration +
        BUCKET_LIFECYCLE_DAYS.importsNoncurrentVersionExpiration,
    ).toBeLessThanOrEqual(35);
    // Deleted data disappears within 35 days (NFR-020).
    expect(BUCKET_LIFECYCLE_DAYS.noncurrentVersionExpiration).toBeLessThanOrEqual(35);
  });

  it('[PFR-007] [NFR-020] exports lifecycle: exports/ 7 d, summaries/ 1 d, multipart 1 d; no lifecycle on av-definitions', () => {
    for (const [env, template] of envs()) {
      const rules = (
        bucket(template, names(env).exports).Properties.LifecycleConfiguration as {
          Rules: unknown[];
        }
      ).Rules;
      expect(rules).toEqual([
        { Id: 'exports-expire', Prefix: 'exports/', ExpirationInDays: 7, Status: 'Enabled' },
        { Id: 'summaries-expire', Prefix: 'summaries/', ExpirationInDays: 1, Status: 'Enabled' },
        {
          Id: 'abort-incomplete-multipart',
          AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          Status: 'Enabled',
        },
      ]);
      expect(
        bucket(template, names(env).avDefinitions).Properties.LifecycleConfiguration,
      ).toBeUndefined();
    }
  });

  it('[PFR-007] versioning is on for documents only', () => {
    for (const [env, template] of envs()) {
      const n = names(env);
      expect(bucket(template, n.documents).Properties.VersioningConfiguration).toEqual({
        Status: 'Enabled',
      });
      expect(bucket(template, n.exports).Properties.VersioningConfiguration).toBeUndefined();
      expect(bucket(template, n.avDefinitions).Properties.VersioningConfiguration).toBeUndefined();
    }
  });

  it('[PFR-007] [NFR-009] CORS on documents only, GET and POST', () => {
    for (const [env, template] of envs()) {
      const n = names(env);
      const cors = bucket(template, n.documents).Properties.CorsConfiguration as {
        CorsRules: { AllowedMethods: string[] }[];
      };
      expect(cors.CorsRules).toHaveLength(1);
      expect(cors.CorsRules[0]?.AllowedMethods).toEqual(['GET', 'POST']);
      expect(bucket(template, n.exports).Properties.CorsConfiguration).toBeUndefined();
      expect(bucket(template, n.avDefinitions).Properties.CorsConfiguration).toBeUndefined();
    }
  });

  it('[PFR-007] [NFR-009] CORS origins in domain mode: web origin, plus localhost in dev only', () => {
    expect(corsOrigins(devDomain, names('dev').documents)).toEqual([
      'https://dev.example.org',
      'http://localhost:5173',
    ]);
    expect(corsOrigins(prodDomain, names('prod').documents)).toEqual(['https://app.example.org']);
  });

  it('[PFR-007] [NFR-009] CORS origins in fallback mode: the CloudFront domain of the Web stack, plus localhost in dev only', () => {
    const devOrigins = corsOrigins(dev, names('dev').documents);
    const prodOrigins = corsOrigins(prod, names('prod').documents);
    expect(devOrigins).toHaveLength(2);
    expect(devOrigins[1]).toBe('http://localhost:5173');
    expect(prodOrigins).toHaveLength(1);
    for (const origin of [devOrigins[0], prodOrigins[0]]) {
      // `https://` + a weak reference (Fn::GetStackOutput, cdk.json) to the Web stack
      // distribution domain (a token, plan D7).
      const json = JSON.stringify(origin);
      expect(json).toContain('https://');
      expect(json).toContain('Fn::GetStackOutput');
      expect(json).toMatch(/Web/);
    }
    expect(JSON.stringify(prodOrigins)).not.toContain('localhost');
  });

  it('[PFR-007] [NFR-009] documents CORS rule: single app-origins rule, ETag exposed, max age 3000, no wildcard origin', () => {
    for (const [env, template] of envs()) {
      const cors = bucket(template, names(env).documents).Properties.CorsConfiguration as {
        CorsRules: Record<string, unknown>[];
      };
      expect(cors.CorsRules).toHaveLength(1);
      expect(cors.CorsRules[0]).toMatchObject({
        Id: 'app-origins',
        AllowedMethods: ['GET', 'POST'],
        AllowedHeaders: ['*'],
        ExposedHeaders: ['ETag'],
        MaxAge: 3000,
      });
      expect(cors.CorsRules[0]?.AllowedOrigins).not.toContain('*');
      expect(cors.CorsRules[0]?.AllowedMethods).not.toContain('PUT');
      expect(cors.CorsRules[0]?.AllowedMethods).not.toContain('DELETE');
    }
  });

  it('[PFR-007] [NFR-009] only the documents and exports buckets carry BucketKeyEnabled; no bucket uses an AWS managed key', () => {
    for (const [env, template] of envs()) {
      const n = names(env);
      for (const name of [n.documents, n.exports]) {
        const enc = bucket(template, name).Properties.BucketEncryption as {
          ServerSideEncryptionConfiguration: { BucketKeyEnabled?: boolean }[];
        };
        expect(enc.ServerSideEncryptionConfiguration).toHaveLength(1);
        expect(enc.ServerSideEncryptionConfiguration[0]?.BucketKeyEnabled).toBe(true);
      }
      expect(
        JSON.stringify(bucket(template, n.avDefinitions).Properties.BucketEncryption),
      ).not.toContain('BucketKeyEnabled');
    }
  });

  it('[PFR-007] documentsCorsRule rejects an empty origin list', () => {
    expect(() => documentsCorsRule([])).toThrow(/at least one origin/);
  });

  it('[PFR-007] [NFR-020] dev: DESTROY and autoDeleteObjects on every bucket', () => {
    for (const b of Object.values(buckets(dev))) {
      expect(b.DeletionPolicy).toBe('Delete');
      expect(b.UpdateReplacePolicy).toBe('Delete');
    }
    dev.resourceCountIs('Custom::S3AutoDeleteObjects', 3);
  });

  it('[PFR-007] [NFR-007] prod: RETAIN and no autoDeleteObjects', () => {
    for (const b of Object.values(buckets(prod))) {
      expect(b.DeletionPolicy).toBe('Retain');
      expect(b.UpdateReplacePolicy).toBe('Retain');
    }
    prod.resourceCountIs('Custom::S3AutoDeleteObjects', 0);
    expect(JSON.stringify(prod.toJSON())).not.toContain('AutoDeleteObjects');
  });

  it('[PFR-007] outputs and SSM String parameters of the bucket names', () => {
    for (const [env, template] of envs()) {
      const n = names(env);
      const expected: [string, string, string][] = [
        ['DocumentsBucketName', 'documents-bucket-name', n.documents],
        ['ExportsBucketName', 'exports-bucket-name', n.exports],
        ['AvDefinitionsBucketName', 'av-definitions-bucket-name', n.avDefinitions],
      ];
      for (const [outputId, ssmName, name] of expected) {
        // `Ref` of the bucket named `name` (keeps the dependency on the bucket).
        const ref = { Ref: bucketEntry(template, name)[0] };
        template.hasOutput(outputId, { Value: ref });
        template.hasResourceProperties('AWS::SSM::Parameter', {
          Name: `/truffe-pet-health/${env}/data/${ssmName}`,
          Type: 'String',
          Value: ref,
        });
      }
    }
  });
});
