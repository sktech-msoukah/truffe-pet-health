// S3 scan tags [PLT-05] [PFR-009] [NFR-012] (data-model §2.1): `scan-status`, `scan-engine`, `scan-db`.
// PutObjectTagging replaces the whole tag set, so the non-scan tags read before are preserved.
import {
  GetObjectTaggingCommand,
  PutObjectTaggingCommand,
  type S3Client,
  type Tag,
} from '@aws-sdk/client-s3';
import {
  SCAN_DB_VERSION_PATTERN,
  SCAN_ENGINE_PATTERN,
  SCAN_TAG,
  ScanStatusSchema,
  type ScanStatus,
} from '@truffe-pet-health/shared/events/scan-completed';
import { z } from 'zod';
import { s3 as defaultS3 } from './clients.ts';
import { InvalidScanTagsError } from './errors.ts';

/** S3 limit on the value of a tag. */
export const TAG_VALUE_MAX_LENGTH = 256;
/** S3 limit on the number of tags of an object. */
export const MAX_OBJECT_TAGS = 10;

export interface ObjectRef {
  readonly bucket: string;
  readonly key: string;
  readonly versionId?: string | undefined;
}

export const ScanTagsSchema = z.object({
  status: ScanStatusSchema,
  engine: z.string().max(TAG_VALUE_MAX_LENGTH).regex(SCAN_ENGINE_PATTERN),
  dbVersion: z.string().max(TAG_VALUE_MAX_LENGTH).regex(SCAN_DB_VERSION_PATTERN),
});

export type ScanTags = z.infer<typeof ScanTagsSchema>;

export interface ObjectTags {
  /** The scan tags present on the object (each may be absent). */
  readonly scan: {
    readonly status?: ScanStatus;
    readonly engine?: string;
    readonly dbVersion?: string;
  };
  /** `scan-status` exists (any value, even an unknown one): the scanner skips the object. */
  readonly hasScanStatus: boolean;
  /** Full tag set, as returned by S3. */
  readonly tagSet: readonly Tag[];
}

const SCAN_TAG_KEYS: readonly string[] = Object.values(SCAN_TAG);

function versionParam(ref: ObjectRef): { VersionId?: string } {
  return ref.versionId === undefined ? {} : { VersionId: ref.versionId };
}

/** Reads the tags of an object version. */
export async function readScanTags(
  ref: ObjectRef,
  client: S3Client = defaultS3,
): Promise<ObjectTags> {
  const output = await client.send(
    new GetObjectTaggingCommand({ Bucket: ref.bucket, Key: ref.key, ...versionParam(ref) }),
  );
  const tagSet = output.TagSet ?? [];
  const value = (key: string): string | undefined => tagSet.find((tag) => tag.Key === key)?.Value;
  const rawStatus = value(SCAN_TAG.STATUS);
  const status = ScanStatusSchema.safeParse(rawStatus);
  const engine = value(SCAN_TAG.ENGINE);
  const dbVersion = value(SCAN_TAG.DB);
  return {
    scan: {
      ...(status.success ? { status: status.data } : {}),
      ...(engine === undefined ? {} : { engine }),
      ...(dbVersion === undefined ? {} : { dbVersion }),
    },
    hasScanStatus: rawStatus !== undefined,
    tagSet,
  };
}

/** Builds the tag set to write: the other tags first (kept), then the three scan tags. */
export function buildTagSet(tags: ScanTags, existing: readonly Tag[] = []): Tag[] {
  const parsed = ScanTagsSchema.safeParse(tags);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join('.'));
    throw new InvalidScanTagsError(`invalid scan tags: ${paths.join(', ')}`);
  }
  const kept = existing.filter((tag) => tag.Key !== undefined && !SCAN_TAG_KEYS.includes(tag.Key));
  const tagSet: Tag[] = [
    ...kept,
    { Key: SCAN_TAG.STATUS, Value: parsed.data.status },
    { Key: SCAN_TAG.ENGINE, Value: parsed.data.engine },
    { Key: SCAN_TAG.DB, Value: parsed.data.dbVersion },
  ];
  if (tagSet.length > MAX_OBJECT_TAGS) {
    throw new InvalidScanTagsError(
      `object would carry ${String(tagSet.length)} tags (max ${String(MAX_OBJECT_TAGS)})`,
    );
  }
  return tagSet;
}

/** Writes `scan-status`, `scan-engine`, `scan-db` on the object version, keeping its other tags. */
export async function writeScanTags(
  ref: ObjectRef,
  tags: ScanTags,
  existing: readonly Tag[] = [],
  client: S3Client = defaultS3,
): Promise<void> {
  await client.send(
    new PutObjectTaggingCommand({
      Bucket: ref.bucket,
      Key: ref.key,
      ...versionParam(ref),
      Tagging: { TagSet: buildTagSet(tags, existing) },
    }),
  );
}
