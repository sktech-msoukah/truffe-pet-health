// Real S3 seams of the export (CL-09) [FR-020] [FR-021] [NFR-029]: presigned download, streaming ZIP upload,
// source file reads. Encryption: the buckets' default SSE-KMS (CMK) applies, no key is set here.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import archiver from 'archiver';
import { PassThrough, type Readable } from 'node:stream';
import type { OpenFile, ZipTarget, ZipWriter } from './export-worker.ts';
import type { PresignGet } from './exports.ts';

let s3: S3Client | undefined;
const client = (): S3Client => (s3 ??= new S3Client({}));

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};
const bucketName = (bucket: 'documents' | 'exports'): string =>
  requireEnv(bucket === 'exports' ? 'EXPORTS_BUCKET_NAME' : 'DOCUMENTS_BUCKET_NAME');

/** Presigned GET with an `attachment` disposition. */
export const s3PresignGet: PresignGet = ({ bucket, key, filename, expiresInSeconds }) =>
  getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: bucketName(bucket),
      Key: key,
      ResponseContentDisposition: `attachment; filename="${filename}"`,
    }),
    { expiresIn: expiresInSeconds },
  );

/** Reads an object as a stream. */
export const s3OpenFile: OpenFile = async (bucket, key) => {
  const out = await client().send(new GetObjectCommand({ Bucket: bucketName(bucket), Key: key }));
  if (out.Body === undefined) throw new Error('empty S3 body');
  return out.Body as Readable;
};

/** `archiver` piped into a multipart `Upload`; each entry is fully written before the next is pulled. */
export const s3ZipWriter: ZipWriter = async (target: ZipTarget, entries) => {
  const archive = archiver('zip', { zlib: { level: 6 } });
  // archiver streams come from readable-stream: a native PassThrough is what lib-storage accepts.
  const body = new PassThrough();
  archive.pipe(body);
  const upload = new Upload({
    client: client(),
    params: { Bucket: bucketName(target.bucket), Key: target.key, Body: body },
  });
  const uploaded = upload.done();
  // Surfaces archive errors through the upload too (a rejected `done()` is awaited below).
  const failed = new Promise<never>((_, reject) => {
    archive.once('error', reject);
    body.once('error', reject);
  });
  const build = async (): Promise<void> => {
    for await (const entry of entries) {
      const written = new Promise<void>((resolve, reject) => {
        archive.once('entry', () => resolve());
        // archiver does not forward the error of a source stream.
        if (!Buffer.isBuffer(entry.data)) entry.data.once('error', reject);
      });
      archive.append(entry.data, { name: entry.name });
      await written;
    }
    await archive.finalize();
  };
  try {
    await Promise.race([Promise.all([build(), uploaded]), failed]);
  } catch (error) {
    archive.destroy();
    await upload.abort().catch(() => undefined);
    uploaded.catch(() => undefined);
    throw error;
  }
  return { sizeBytes: archive.pointer() };
};
