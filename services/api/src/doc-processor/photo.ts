// Pet photo processing of `doc-processor` (plan D5, CL-13, data-model.md sections 2.1, 2.5 and 3) [US-020] [FR-056]
// [NFR-012] [NFR-021] [NFR-029] [NFR-035]. Two entry points: `processScanned` (a `ScanCompleted` event of a staging
// key) and `cropPhoto` (synchronous invoke of `api-pets`). Never logs names, keys or photo metadata: ids, statuses and
// durations only (CL-20).
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ScanStatus } from '@truffe-pet-health/shared/events/scan-completed';
import { isExpired, keys } from '@truffe-pet-health/shared/model/keys';
import {
  PHOTO_TIMING,
  photoKeys,
  type Crop as SharedCrop,
  type PhotoRejectReason,
} from '@truffe-pet-health/shared/pets/photo';
import sharp from 'sharp';
import { conditionFailedItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { decode, ImageError, renderPhoto } from './image.ts';

export interface PhotoRef {
  sub: string;
  petId: string;
  photoId: string;
}

export type PhotoOutcome =
  | 'ready'
  | 'infected'
  | 'scan_error'
  | 'unsupported'
  | 'pet_not_active'
  | 'superseded'
  | 'duplicate'
  | 'gone'
  | 'cropped';

/** A fresh `processing` item belongs to another running attempt: Lambda's async retry tries again later. */
export class PhotoInProgressError extends Error {
  constructor() {
    super('photo upload is being processed by another attempt');
    this.name = 'PhotoInProgressError';
  }
}

export interface PhotoDeps {
  now: () => Date;
}
let deps: PhotoDeps = { now: () => new Date() };
/** Tests only. */
export const setPhotoDeps = (next: Partial<PhotoDeps>): void => {
  deps = { now: () => new Date(), ...next };
};

let s3: S3Client | undefined;
const s3Client = (): S3Client => (s3 ??= new S3Client({}));

const bucket = (): string => {
  const value = process.env.DOCUMENTS_BUCKET;
  if (!value) throw new Error('Missing environment variable DOCUMENTS_BUCKET');
  return value;
};

const WEBP = 'image/webp';
const CLEAN_TAG = 'scan-status=clean';

const putRendition = (Key: string, Body: Buffer): Promise<unknown> =>
  s3Client().send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key,
      Body,
      ContentType: WEBP,
      Tagging: CLEAN_TAG,
    }),
  );

const deleteObject = (Key: string, versionId?: string): Promise<unknown> =>
  s3Client().send(
    new DeleteObjectCommand({
      Bucket: bucket(),
      Key,
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );

/** Best effort: a failed delete is logged with ids only and left to the pet or account purge (data-model section 3). */
async function deleteQuietly(label: string, ref: PhotoRef, objectKeys: string[]): Promise<void> {
  const results = await Promise.allSettled(objectKeys.map((key) => deleteObject(key)));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    logger.warn('PhotoCleanupFailed', { label, petId: ref.petId, photoId: ref.photoId, failed });
  }
}

const photoFolderKeys = (sub: string, petId: string, photoId: string, rev: number): string[] => [
  photoKeys.source(sub, petId, photoId),
  photoKeys.display(sub, petId, photoId, rev),
  photoKeys.thumb(sub, petId, photoId, rev),
];

const iso = (d: Date): string => d.toISOString();

interface UploadItem {
  status?: string;
  expiresAt?: number;
  crop?: SharedCrop | null;
  ownerId?: string;
  requestedAt?: string;
  previousPhotoId?: string;
  previousPhotoRev?: number;
}

async function loadUpload(ref: PhotoRef): Promise<UploadItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.petPhotoUpload(ref.petId, ref.photoId),
      ConsistentRead: true,
    }),
  );
  return out.Item as UploadItem | undefined;
}

const isConditionFailure = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { name?: string }).name === 'ConditionalCheckFailedException';

/** `pending -> processing`, or a retake of a `processing` item older than the takeover delay. */
async function startProcessing(ref: PhotoRef, now: Date): Promise<'started' | 'finished'> {
  const stale = new Date(now.getTime() - PHOTO_TIMING.processingTakeoverSeconds * 1000);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.petPhotoUpload(ref.petId, ref.photoId),
        UpdateExpression: 'SET #status = :processing, processingStartedAt = :now ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND ownerId = :sub AND (#status = :pending OR (#status = :processing AND processingStartedAt < :stale))',
        ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
        ExpressionAttributeValues: {
          ':processing': 'processing',
          ':pending': 'pending',
          ':now': iso(now),
          ':stale': iso(stale),
          ':sub': ref.sub,
          ':one': 1,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return 'started';
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const item = conditionFailedItem(err);
    if (item?.status === 'processing') throw new PhotoInProgressError();
    return 'finished'; // ready, rejected (duplicate event) or item gone
  }
}

async function finishUpload(
  ref: PhotoRef,
  status: 'ready' | 'rejected',
  now: Date,
  reason?: PhotoRejectReason,
): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.petPhotoUpload(ref.petId, ref.photoId),
        UpdateExpression:
          reason === undefined
            ? 'SET #status = :status, finishedAt = :now ADD #version :one'
            : 'SET #status = :status, finishedAt = :now, reason = :reason ADD #version :one',
        ConditionExpression: 'attribute_exists(PK) AND #status = :processing',
        ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
        ExpressionAttributeValues: {
          ':status': status,
          ':processing': 'processing',
          ':now': iso(now),
          ':one': 1,
          ...(reason !== undefined && { ':reason': reason }),
        },
      }),
    );
  } catch (err) {
    if (!isConditionFailure(err)) throw err; // item expired or already finished: nothing to record
  }
}

async function reject(
  ref: PhotoRef,
  reason: PhotoRejectReason,
  now: Date,
  deleteStaging = true,
  versionId?: string,
): Promise<void> {
  if (deleteStaging) {
    await deleteObject(photoKeys.staging(ref.sub, ref.petId, ref.photoId), versionId);
  }
  await finishUpload(ref, 'rejected', now, reason);
}

async function readObject(Key: string, versionId?: string): Promise<Buffer> {
  const out = await s3Client().send(
    new GetObjectCommand({
      Bucket: bucket(),
      Key,
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );
  if (out.Body === undefined) throw new Error('empty S3 body');
  return Buffer.from(await out.Body.transformToByteArray());
}

function logOutcome(outcome: PhotoOutcome, startedAt: number, ref: PhotoRef): void {
  logger.info('PhotoProcessed', {
    outcome,
    durationMs: Date.now() - startedAt,
    petId: ref.petId,
    photoId: ref.photoId,
  });
}

/** Stores the pet's current photo folder on the upload item before the switch (first attempt only). */
async function recordPreviousPhoto(ref: PhotoRef): Promise<void> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.pet(ref.petId),
      ConsistentRead: true,
      ProjectionExpression: 'photoId, photoRev',
    }),
  );
  const cur = out.Item as { photoId?: string; photoRev?: number } | undefined;
  if (cur?.photoId === undefined || typeof cur.photoRev !== 'number') return;
  if (cur.photoId === ref.photoId) return; // already switched: keep what was recorded
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.petPhotoUpload(ref.petId, ref.photoId),
        UpdateExpression: 'SET previousPhotoId = :p, previousPhotoRev = :r',
        ConditionExpression: 'attribute_exists(PK) AND #status = :processing',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':p': cur.photoId,
          ':r': cur.photoRev,
          ':processing': 'processing',
        },
      }),
    );
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
  }
}

/** Switches `META` to the new photo when the pet is the owner's, active, and this upload is the newest. */
async function applyToPet(
  ref: PhotoRef,
  upload: UploadItem,
  dims: { width: number; height: number },
  requestedAt: string,
  now: Date,
): Promise<
  | { applied: true; previous?: { photoId: string; photoRev: number } }
  | { applied: false; reason: 'pet_not_active' | 'superseded'; alreadyApplied?: boolean }
> {
  const crop = upload.crop ?? undefined;
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.pet(ref.petId),
        UpdateExpression:
          'SET photoId = :photoId, photoKey = :photoKey, photoRev = :rev, photoWidth = :w, photoHeight = :h, ' +
          'photoRequestedAt = :req, photoUpdatedAt = :now, updatedAt = :now' +
          (crop ? ', photoCrop = :crop' : '') +
          (crop ? '' : ' REMOVE photoCrop'),
        ConditionExpression:
          'attribute_exists(PK) AND ownerId = :sub AND #status = :active AND ' +
          '(attribute_not_exists(photoRequestedAt) OR photoRequestedAt < :req)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':photoId': ref.photoId,
          ':photoKey': photoKeys.source(ref.sub, ref.petId, ref.photoId),
          ':rev': 1,
          ':w': dims.width,
          ':h': dims.height,
          ':req': requestedAt,
          ':now': iso(now),
          ':sub': ref.sub,
          ':active': 'active',
          ...(crop && { ':crop': { left: crop.left, top: crop.top, size: crop.size } }),
        },
        ReturnValues: 'UPDATED_OLD',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    const old = out.Attributes as { photoId?: string; photoRev?: number } | undefined;
    return old?.photoId !== undefined && typeof old.photoRev === 'number'
      ? { applied: true, previous: { photoId: old.photoId, photoRev: old.photoRev } }
      : { applied: true };
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const item = conditionFailedItem(err);
    if (item?.photoId === ref.photoId) {
      return { applied: false, reason: 'superseded', alreadyApplied: true }; // crash after the switch: already current
    }
    const active = item?.ownerId === ref.sub && item.status === 'active';
    return { applied: false, reason: active ? 'superseded' : 'pet_not_active' };
  }
}

/** Handles the scan verdict of one staging object. Throws `PhotoInProgressError` when another attempt is running. */
export async function processScanned(
  ref: PhotoRef,
  scanStatus: ScanStatus,
  versionId?: string,
): Promise<PhotoOutcome> {
  if (versionId === undefined) {
    logger.warn('PhotoStagingVersionMissing', { petId: ref.petId, photoId: ref.photoId });
  }
  const startedAt = Date.now();
  const now = deps.now();
  const stagingKey = photoKeys.staging(ref.sub, ref.petId, ref.photoId);

  const upload = await loadUpload(ref);
  if (upload?.ownerId !== ref.sub || isExpired(upload.expiresAt, now)) {
    await deleteObject(stagingKey, versionId); // the request is gone: write nothing
    logOutcome('gone', startedAt, ref);
    return 'gone';
  }
  if ((await startProcessing(ref, now)) === 'finished') {
    logOutcome('duplicate', startedAt, ref);
    return 'duplicate';
  }

  if (scanStatus !== ScanStatus.CLEAN) {
    const reason: PhotoRejectReason =
      scanStatus === ScanStatus.INFECTED ? 'infected' : 'scan_error';
    await reject(ref, reason, now, true, versionId);
    logOutcome(reason, startedAt, ref);
    return reason;
  }

  const input = await readObject(stagingKey, versionId);
  let renditions;
  try {
    renditions = await renderPhoto(await decode(input), upload.crop ?? undefined);
  } catch (err) {
    if (!(err instanceof ImageError)) throw err;
    await reject(ref, 'unsupported', now, true, versionId);
    logOutcome('unsupported', startedAt, ref);
    return 'unsupported';
  }
  const meta = await sharp(renditions.source).metadata();
  const dims = { width: meta.width ?? 0, height: meta.height ?? 0 };

  const written = photoFolderKeys(ref.sub, ref.petId, ref.photoId, 1);
  await Promise.all([
    putRendition(written[0]!, renditions.source),
    putRendition(written[1]!, renditions.display),
    putRendition(written[2]!, renditions.thumb),
  ]);

  const requestedAt = upload.requestedAt;
  if (typeof requestedAt !== 'string') throw new Error('upload item without requestedAt');
  await recordPreviousPhoto(ref); // crash recovery (CR-03): the retry still knows which folder to delete
  const result = await applyToPet(ref, upload, dims, requestedAt, now);
  if (!result.applied) {
    if (result.alreadyApplied !== true) {
      await deleteQuietly('rollback', ref, written);
      await reject(ref, result.reason, now, true, versionId);
      logOutcome(result.reason, startedAt, ref);
      return result.reason;
    }
    const recorded = await loadUpload(ref);
    if (
      recorded?.previousPhotoId !== undefined &&
      typeof recorded.previousPhotoRev === 'number' &&
      recorded.previousPhotoId !== ref.photoId
    ) {
      await deleteQuietly(
        'previous-photo',
        ref,
        photoFolderKeys(ref.sub, ref.petId, recorded.previousPhotoId, recorded.previousPhotoRev),
      );
    }
  } else if (result.previous !== undefined && result.previous.photoId !== ref.photoId) {
    await deleteQuietly(
      'previous-photo',
      ref,
      photoFolderKeys(ref.sub, ref.petId, result.previous.photoId, result.previous.photoRev),
    );
  }
  await deleteObject(stagingKey, versionId);
  await finishUpload(ref, 'ready', now);
  logOutcome('ready', startedAt, ref);
  return 'ready';
}

export interface CropRequestEvent {
  kind: 'photo-crop';
  sub: string;
  petId: string;
  photoId: string;
  crop: SharedCrop;
}

export type CropResult =
  { ok: true; rev: number } | { ok: false; reason: 'pet_not_active' | 'superseded' };

/** Re-renders `display` and `thumb` from the stored `source` with a new crop; `photoRev + 1`, previous rev deleted. */
export async function cropPhoto(request: CropRequestEvent): Promise<CropResult> {
  const startedAt = Date.now();
  const now = deps.now();
  const ref: PhotoRef = { sub: request.sub, petId: request.petId, photoId: request.photoId };

  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: keys.pet(ref.petId), ConsistentRead: true }),
  );
  const pet = out.Item as
    { ownerId?: string; status?: string; photoId?: string; photoRev?: number } | undefined;
  if (pet?.ownerId !== ref.sub || pet.status !== 'active') {
    logOutcome('pet_not_active', startedAt, ref);
    return { ok: false, reason: 'pet_not_active' };
  }
  if (pet.photoId !== ref.photoId || typeof pet.photoRev !== 'number') {
    logOutcome('superseded', startedAt, ref);
    return { ok: false, reason: 'superseded' };
  }
  const oldRev = pet.photoRev;
  const newRev = oldRev + 1;

  const source = await readObject(photoKeys.source(ref.sub, ref.petId, ref.photoId));
  const renditions = await renderPhoto(await decode(source), request.crop);
  const displayKey = photoKeys.display(ref.sub, ref.petId, ref.photoId, newRev);
  const thumbKey = photoKeys.thumb(ref.sub, ref.petId, ref.photoId, newRev);
  await Promise.all([
    putRendition(displayKey, renditions.display),
    putRendition(thumbKey, renditions.thumb),
  ]);

  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.pet(ref.petId),
        UpdateExpression:
          'SET photoRev = :new, photoCrop = :crop, photoUpdatedAt = :now, updatedAt = :now',
        ConditionExpression:
          'attribute_exists(PK) AND ownerId = :sub AND #status = :active AND photoId = :photoId AND photoRev = :old',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':new': newRev,
          ':old': oldRev,
          ':crop': {
            left: request.crop.left,
            top: request.crop.top,
            size: request.crop.size,
          },
          ':now': iso(now),
          ':sub': ref.sub,
          ':active': 'active',
          ':photoId': ref.photoId,
        },
      }),
    );
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    await deleteQuietly('crop-rollback', ref, [displayKey, thumbKey]);
    logOutcome('superseded', startedAt, ref);
    return { ok: false, reason: 'superseded' };
  }
  await deleteQuietly('previous-rev', ref, [
    photoKeys.display(ref.sub, ref.petId, ref.photoId, oldRev),
    photoKeys.thumb(ref.sub, ref.petId, ref.photoId, oldRev),
  ]);
  logOutcome('cropped', startedAt, ref);
  return { ok: true, rev: newRev };
}
