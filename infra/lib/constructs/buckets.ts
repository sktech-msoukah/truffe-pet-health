// S3 buckets of the Data stack: `documents`, `exports` and `av-definitions`
// (spec PFR-007, architecture §8.3, data-model §2, ADR-0009, ADR-0013). Every bucket is private
// (Block Public Access, `BucketOwnerEnforced`), denies non-TLS and TLS < 1.2 requests, and is
// named `truffe-pet-health-<env>-<name>-<account>` so the IAM policies can scope by prefix.
// Documents and exports use the env's user-content CMK with an S3 Bucket Key; the definitions
// bucket (ClamAV databases, no user data) uses SSE-S3. Only dev destroys and empties buckets.
//
// Extension points for later tasks:
// - T036 adds the scan-gate statements (PFR-011) with `documents.addToResourcePolicy(...)` and the
//   S3 notifications for `uploads/` and `vault/` (`DOCUMENT_PREFIXES`).
// - Grants use `grantRead`/`grantPut`/... on the public bucket properties.
// [PLT-06] [PFR-007] [NFR-009] [NFR-020]
import { Duration, type RemovalPolicy } from 'aws-cdk-lib';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  HttpMethods,
  ObjectOwnership,
  StorageClass,
  type BucketProps,
  type CorsRule,
  type LifecycleRule,
} from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { bucketName } from '../naming.ts';

/** Short names of the buckets (`truffe-pet-health-<env>-<name>-<account>`). */
export const BUCKET_NAMES = {
  documents: 'documents',
  exports: 'exports',
  avDefinitions: 'av-definitions',
} as const;
export type BucketKey = keyof typeof BUCKET_NAMES;

/** Key prefixes of the documents bucket (architecture §8.3). `uploads/` and `vault/` are scanned. */
export const DOCUMENT_PREFIXES = {
  uploads: 'uploads/',
  vault: 'vault/',
  photos: 'photos/',
  /** 007 import outputs (originals, page renditions): written by `doc-processor` only, never scanned (CL-33). */
  imports: 'imports/',
} as const;

/** Key prefixes of the exports bucket (architecture §8.3). */
export const EXPORT_PREFIXES = {
  exports: 'exports/',
  summaries: 'summaries/',
} as const;

/** Lifecycle durations in days (PFR-007, NFR-020, FR-021, FR-134, NFR-035). */
export const BUCKET_LIFECYCLE_DAYS = {
  uploadsExpiration: 31,
  /** Uploads are transient staging: the noncurrent copy goes 1 day after the delete marker (32 d total, NFR-020). */
  uploadsNoncurrentVersionExpiration: 1,
  /** 007 `imports/` outputs: 30 days, noncurrent copy 1 day after (FR-134, NFR-035). */
  importsExpiration: 30,
  importsNoncurrentVersionExpiration: 1,
  vaultToInfrequentAccess: 30,
  noncurrentVersionExpiration: 30,
  abortIncompleteMultipartUpload: 1,
  exportsExpiration: 7,
  summariesExpiration: 1,
} as const;

/** Methods allowed by the documents CORS rule (presigned POST upload, presigned GET download). */
export const DOCUMENTS_CORS_METHODS = [HttpMethods.GET, HttpMethods.POST] as const;

/** Minimum TLS version accepted by every bucket (NFR-009). */
export const BUCKET_MINIMUM_TLS_VERSION = 1.2;

export interface BucketsProps {
  readonly config: ResolvedConfig;
  /** User-content CMK of the Foundation stack (PFR-008, ADR-0013). */
  readonly userContentKey: IKey;
  /**
   * Browser origins allowed by the documents CORS rule (the env's web origin, plus
   * `http://localhost:5173` in dev). Must not be empty.
   */
  readonly corsOrigins: readonly string[];
}

/** Lifecycle rules of the documents bucket (architecture §8.3). */
export function documentsLifecycleRules(): LifecycleRule[] {
  const days = BUCKET_LIFECYCLE_DAYS;
  return [
    {
      id: 'uploads-expire',
      prefix: DOCUMENT_PREFIXES.uploads,
      expiration: Duration.days(days.uploadsExpiration),
      noncurrentVersionExpiration: Duration.days(days.uploadsNoncurrentVersionExpiration),
    },
    {
      // 007 (plan "S3"): import originals and page renditions live at most 30 days (FR-134, NFR-035).
      id: 'imports-expire',
      prefix: DOCUMENT_PREFIXES.imports,
      expiration: Duration.days(days.importsExpiration),
      noncurrentVersionExpiration: Duration.days(days.importsNoncurrentVersionExpiration),
      abortIncompleteMultipartUploadAfter: Duration.days(days.abortIncompleteMultipartUpload),
    },
    {
      // A prefix filter cannot select only `vault/<sub>/<docId>/original`; renditions below the
      // S3 default 128 KB minimum transition size stay in Standard anyway.
      id: 'vault-to-standard-ia',
      prefix: DOCUMENT_PREFIXES.vault,
      transitions: [
        {
          storageClass: StorageClass.INFREQUENT_ACCESS,
          transitionAfter: Duration.days(days.vaultToInfrequentAccess),
        },
      ],
    },
    {
      // Accidental-delete safety net; deleted data disappears within 35 days (NFR-020).
      id: 'noncurrent-versions-expire',
      noncurrentVersionExpiration: Duration.days(days.noncurrentVersionExpiration),
    },
    {
      // Removes the delete markers left once every version of an expired object is gone. A marker
      // rule cannot carry another action, hence a rule of its own.
      id: 'expired-delete-markers',
      expiredObjectDeleteMarker: true,
    },
    {
      id: 'abort-incomplete-multipart',
      abortIncompleteMultipartUploadAfter: Duration.days(days.abortIncompleteMultipartUpload),
    },
  ];
}

/** Lifecycle rules of the exports bucket (architecture §8.3, FR-021). */
export function exportsLifecycleRules(): LifecycleRule[] {
  const days = BUCKET_LIFECYCLE_DAYS;
  return [
    {
      id: 'exports-expire',
      prefix: EXPORT_PREFIXES.exports,
      expiration: Duration.days(days.exportsExpiration),
    },
    {
      id: 'summaries-expire',
      prefix: EXPORT_PREFIXES.summaries,
      expiration: Duration.days(days.summariesExpiration),
    },
    {
      id: 'abort-incomplete-multipart',
      abortIncompleteMultipartUploadAfter: Duration.days(days.abortIncompleteMultipartUpload),
    },
  ];
}

/** CORS rule of the documents bucket: app origins only, `GET` and `POST` (PFR-007). */
export function documentsCorsRule(origins: readonly string[]): CorsRule {
  if (origins.length === 0) {
    throw new Error('The documents bucket CORS rule needs at least one origin (PFR-007).');
  }
  return {
    id: 'app-origins',
    allowedOrigins: [...origins],
    allowedMethods: [...DOCUMENTS_CORS_METHODS],
    allowedHeaders: ['*'],
    exposedHeaders: ['ETag'],
    maxAge: 3000,
  };
}

/** Settings shared by every bucket of the app (PFR-007, NFR-009). */
export function privateBucketProps(
  config: ResolvedConfig,
  name: string,
): BucketProps & { removalPolicy: RemovalPolicy } {
  return {
    bucketName: bucketName(config, name),
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
    enforceSSL: true,
    minimumTLSVersion: BUCKET_MINIMUM_TLS_VERSION,
    removalPolicy: config.removalPolicy,
    // CDK rejects autoDeleteObjects without DESTROY; the config sets both in dev only.
    autoDeleteObjects: config.autoDeleteObjects,
  };
}

/** The three Data-stack buckets of PFR-007. */
export class Buckets extends Construct {
  /** User documents: `uploads/`, `vault/`, `photos/` (versioned, CMK, CORS, scan gate in T036). */
  public readonly documents: Bucket;
  /** Generated exports and summaries: `exports/`, `summaries/` (CMK, short-lived). */
  public readonly exports: Bucket;
  /** ClamAV databases and `manifest.json` (SSE-S3, written by the updater only). */
  public readonly avDefinitions: Bucket;

  public constructor(scope: Construct, id: string, props: BucketsProps) {
    super(scope, id);
    const { config, userContentKey } = props;
    const cmk = {
      encryption: BucketEncryption.KMS,
      encryptionKey: userContentKey,
      bucketKeyEnabled: true,
    } as const;

    this.documents = new Bucket(this, 'Documents', {
      ...privateBucketProps(config, BUCKET_NAMES.documents),
      ...cmk,
      versioned: true,
      lifecycleRules: documentsLifecycleRules(),
      cors: [documentsCorsRule(props.corsOrigins)],
    });

    this.exports = new Bucket(this, 'Exports', {
      ...privateBucketProps(config, BUCKET_NAMES.exports),
      ...cmk,
      versioned: false,
      lifecycleRules: exportsLifecycleRules(),
    });

    this.avDefinitions = new Bucket(this, 'AvDefinitions', {
      ...privateBucketProps(config, BUCKET_NAMES.avDefinitions),
      encryption: BucketEncryption.S3_MANAGED,
      versioned: false,
    });
  }
}
