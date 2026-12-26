// `doc-processor` entry point (plan D5) [US-020] [FR-056] [NFR-012] [NFR-021] [NFR-029].
// Two kinds of invocation: an EventBridge `ScanCompleted` event of a photo staging key (async, retried by Lambda) and a
// synchronous `{ kind: 'photo-crop' }` invoke from `api-pets`. Anything else (foreign env, bucket or key) is ignored
// with a log: the EventBridge rule is a coarse filter, this is the real one. Keys are never logged.
import { ScanCompletedEventSchema } from '@truffe-pet-health/shared/events/scan-completed';
import { parseDocumentStagingKey } from '@truffe-pet-health/shared/model/keys';
import { CropSchema, parseStagingKey } from '@truffe-pet-health/shared/pets/photo';
import { z } from 'zod';
import { logger } from '../platform/logger.ts';
import { cropPhoto, processScanned, type CropResult, type PhotoOutcome } from './photo.ts';
import { processDocumentScanned, type VaultOutcome } from './vault.ts';

const CropInvokeSchema = z.strictObject({
  kind: z.literal('photo-crop'),
  sub: z.guid(),
  petId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  photoId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  crop: CropSchema,
});

export type DocProcessorResult =
  { ignored: string } | { outcome: PhotoOutcome | VaultOutcome } | CropResult;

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
    return { outcome: await processScanned(photo, detail.status, detail.versionId) };
  }
  const document = parseDocumentStagingKey(detail.key);
  if (document !== undefined) {
    return { outcome: await processDocumentScanned(document, detail.status, detail.versionId) };
  }
  logger.warn('PhotoEventIgnored', { reason: 'foreign_key' });
  return { ignored: 'foreign_key' };
};
