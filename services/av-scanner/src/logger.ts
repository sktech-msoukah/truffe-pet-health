// Powertools Logger of the AV scanner images [PLT-05] [PFR-009] [NFR-029].
// Created once per execution environment. Object keys contain the Cognito `sub` of the owner
// (data-model §4): they are NEVER logged in clear, only as `keyHash` (see `objectLogRef`).
import { createHash } from 'node:crypto';
import { Logger } from '@aws-lambda-powertools/logger';

export const APP_NAME = 'truffe-pet-health';

export const logger: Logger = new Logger({
  serviceName: process.env.POWERTOOLS_SERVICE_NAME ?? 'av-scanner',
  persistentKeys: {
    app: APP_NAME,
    env: process.env.APP_ENV ?? 'dev',
    version: process.env.APP_VERSION ?? 'local',
  },
});

/** Length of the hex prefix of the SHA-256 kept in logs (64 bits: enough to correlate). */
export const KEY_HASH_LENGTH = 16;

/** Stable, non-reversible reference of an S3 object key for logs. */
export function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, KEY_HASH_LENGTH);
}

export interface ObjectLogRef {
  readonly bucket: string;
  readonly keyHash: string;
  readonly hasVersionId: boolean;
}

/** Log-safe view of an object: bucket name (no personal data), hashed key, no version id. */
export function objectLogRef(ref: {
  readonly bucket: string;
  readonly key: string;
  readonly versionId?: string | undefined;
}): ObjectLogRef {
  return {
    bucket: ref.bucket,
    keyHash: hashKey(ref.key),
    hasVersionId: ref.versionId !== undefined,
  };
}
