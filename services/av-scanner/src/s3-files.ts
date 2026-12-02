// S3 helpers shared by the scanner definitions cache and the updater [PLT-05] [PFR-010].
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';

/** True for `NoSuchKey` / `NotFound` / HTTP 404 errors. */
export function isNotFound(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

/** `JSON.parse` that returns `undefined` instead of throwing. */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Streams one object to `<file>.part`, then renames it (readers never see a partial file). */
export async function downloadAtomic(
  s3: S3Client,
  bucket: string,
  key: string,
  file: string,
): Promise<void> {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!(object.Body instanceof Readable)) throw new Error(`unexpected body type for ${key}`);
  const partial = `${file}.part`;
  try {
    await pipeline(object.Body, createWriteStream(partial));
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/** Lists `prefix` (all pages): file name without the prefix → ETag, for names matching `pattern`. */
export async function listPrefix(
  s3: S3Client,
  bucket: string,
  prefix: string,
  pattern: RegExp,
): Promise<Map<string, string | undefined>> {
  const files = new Map<string, string | undefined>();
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ...(token === undefined ? {} : { ContinuationToken: token }),
      }),
    );
    for (const object of page.Contents ?? []) {
      const name = object.Key?.slice(prefix.length) ?? '';
      if (pattern.test(name)) files.set(name, object.ETag);
    }
    token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
  } while (token !== undefined);
  return files;
}
