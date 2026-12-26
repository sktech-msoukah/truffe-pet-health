// S3 access of the documents domain [FR-118] [FR-121] [NFR-020]: one client per execution environment and the deletes of
// the delete flow (006-N step 3) and of the never-available clean-ups. Keys are never logged (CL-21).
import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';

let client: S3Client | undefined;

/** The shared S3 client (also used by the presigner). */
export const documentsS3 = (): S3Client => (client ??= new S3Client({}));

/** Tests only. */
export const resetDocumentsS3 = (): void => {
  client = undefined;
};

/** Documents bucket (env `DOCUMENTS_BUCKET`, set by the CDK). */
export const documentsBucket = (): string => {
  const value = process.env.DOCUMENTS_BUCKET;
  if (!value) throw new Error('Missing environment variable DOCUMENTS_BUCKET');
  return value;
};

const DELETE_BATCH = 1000;

/**
 * Deletes the keys (no `VersionId`: the versioned bucket keeps a noncurrent copy for at most 30 days, CL-11).
 * Throws when S3 reports an error for any key, so the delete step stays unfinished and a retry resumes it.
 */
export async function deleteObjects(
  keysToDelete: readonly string[],
  s3: Pick<S3Client, 'send'> = documentsS3(),
): Promise<void> {
  for (let i = 0; i < keysToDelete.length; i += DELETE_BATCH) {
    const chunk = keysToDelete.slice(i, i + DELETE_BATCH);
    const out = await s3.send(
      new DeleteObjectsCommand({
        Bucket: documentsBucket(),
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    if ((out.Errors?.length ?? 0) > 0) {
      throw new Error(`S3 DeleteObjects failed for ${String(out.Errors?.length)} objects`);
    }
  }
}

/** Same as `deleteObjects` but never throws (leftovers are removed by lifecycle rules or by a later delete). */
export async function deleteObjectsBestEffort(
  keysToDelete: readonly string[],
  s3: Pick<S3Client, 'send'> = documentsS3(),
): Promise<boolean> {
  try {
    await deleteObjects(keysToDelete, s3);
    return true;
  } catch {
    return false;
  }
}
