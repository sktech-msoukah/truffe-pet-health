// `doc-processor` entry point (plan D5) [US-020] [FR-056] [NFR-012] [NFR-021] [NFR-029].
// Two kinds of invocation: an EventBridge `ScanCompleted` event of a photo staging key (async, retried by Lambda) and a
// synchronous `{ kind: 'photo-crop' }` invoke from `api-pets`. Anything else (foreign env, bucket or key) is ignored
// with a log: the EventBridge rule is a coarse filter, this is the real one. Keys are never logged.
import { ScanCompletedEventSchema } from '@truffe-pet-health/shared/events/scan-completed';
import {
  parseDocumentStagingKey,
  parseImportStagingKey,
} from '@truffe-pet-health/shared/model/keys';
import { CropSchema, parseStagingKey } from '@truffe-pet-health/shared/pets/photo';
import { Id26Schema } from '@truffe-pet-health/shared/api/pets';
import { z } from 'zod';
import { logger } from '../platform/logger.ts';
import {
  processImportScanned,
  registerDocProcessorBranches,
  type ImportFileOutcome,
} from './imports.ts';
import { processImportOriginals, type OriginalsOutcome } from './import-originals.ts';
import { cropPhoto, processScanned, type CropResult, type PhotoOutcome } from './photo.ts';
import { processDocumentScanned, type VaultOutcome } from './vault.ts';

const CropInvokeSchema = z.strictObject({
  kind: z.literal('photo-crop'),
  sub: z.guid(),
  petId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  photoId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  crop: CropSchema,
});

const OriginalsInvokeSchema = z.strictObject({
  kind: z.literal('import-originals'),
  sub: z.guid(),
  importId: Id26Schema,
});

export type DocProcessorResult =
  | { ignored: string }
  | { outcome: PhotoOutcome | VaultOutcome | ImportFileOutcome | OriginalsOutcome }
  | CropResult;

registerDocProcessorBranches();

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Errors that escape the async scan-reaction path are logged by the Lambda runtime with their raw message (an S3
 * `AccessDenied` carries the object ARN) and copied into the on-failure queue message. Log name, HTTP status and AWS
 * code only, then rethrow a neutral error so the async retry and the DLQ still work (CL-21, NFR-014) [L-3].
 */
async function sanitisedFailures<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const errName = (err as { name?: unknown }).name;
    if (errName === 'DocumentInProgressError' || errName === 'ImportFileInProgressError') {
      logger.warn('DocumentInProgress');
      throw err;
    }
    const e = err as { name?: unknown; Code?: unknown; $metadata?: { httpStatusCode?: unknown } };
    const pick = (v: unknown): string | undefined =>
      typeof v === 'string' && SAFE_CODE.test(v) ? v : undefined;
    const code = pick(e.Code) ?? pick(e.name) ?? 'Error';
    const httpStatusCode =
      typeof e.$metadata?.httpStatusCode === 'number' ? e.$metadata.httpStatusCode : undefined;
    logger.error('DocProcessorFailed', {
      errorName: pick(e.name) ?? 'Error',
      errorCode: code,
      ...(httpStatusCode !== undefined && { httpStatusCode }),
    });
    throw new Error(`DocumentProcessingFailed:${code}`);
  }
}

export const handler = async (event: unknown): Promise<DocProcessorResult> => {
  if (
    typeof event === 'object' &&
    event !== null &&
    (event as { kind?: unknown }).kind === 'photo-crop'
  ) {
    const parsed = CropInvokeSchema.safeParse(event);
    if (!parsed.success) {
      logger.warn('PhotoEventIgnored', { reason: 'invalid_crop_request' });
      return { ignored: 'invalid_crop_request' };
    }
    return cropPhoto(parsed.data);
  }

  if (
    typeof event === 'object' &&
    event !== null &&
    (event as { kind?: unknown }).kind === 'import-originals'
  ) {
    const originals = OriginalsInvokeSchema.safeParse(event);
    if (!originals.success) {
      logger.warn('PhotoEventIgnored', { reason: 'invalid_originals_request' });
      return { ignored: 'invalid_originals_request' };
    }
    return sanitisedFailures(async () => ({
      outcome: await processImportOriginals(originals.data),
    }));
  }

  const parsed = ScanCompletedEventSchema.safeParse(event);
  if (!parsed.success) {
    logger.warn('PhotoEventIgnored', { reason: 'invalid_event' });
    return { ignored: 'invalid_event' };
  }
  const { detail } = parsed.data;
  if (detail.env !== process.env.APP_ENV) {
    logger.warn('PhotoEventIgnored', { reason: 'foreign_env' });
    return { ignored: 'foreign_env' };
  }
  if (detail.bucket !== process.env.DOCUMENTS_BUCKET) {
    logger.warn('PhotoEventIgnored', { reason: 'foreign_bucket' });
    return { ignored: 'foreign_bucket' };
  }
  // Key-family dispatch (plan D2): photo staging keys and document staging keys; anything else is ignored.
  const photo = parseStagingKey(detail.key);
  if (photo !== undefined) {
    return sanitisedFailures(async () => ({
      outcome: await processScanned(photo, detail.status, detail.versionId),
    }));
  }
  const document = parseDocumentStagingKey(detail.key);
  if (document !== undefined) {
    return sanitisedFailures(async () => ({
      outcome: await processDocumentScanned(
        document,
        detail.status,
        detail.versionId,
        detail.signature,
      ),
    }));
  }
  const importFile = parseImportStagingKey(detail.key);
  if (importFile !== undefined) {
    return sanitisedFailures(async () => ({
      outcome: await processImportScanned(
        importFile,
        detail.status,
        detail.versionId,
        detail.signature,
      ),
    }));
  }
  logger.warn('PhotoEventIgnored', { reason: 'foreign_key' });
  return { ignored: 'foreign_key' };
};
