// Photo routes of `api-pets` (CL-13, plan D5/D11) [US-020] [FR-056] [NFR-011] [NFR-012]:
//   POST   /v1/pets/{petId}/photo/uploads          presigned POST (exact key, pinned Content-Type, size range, no tagging)
//   GET    /v1/pets/{petId}/photo/uploads/{photoId} processing status
//   PUT    /v1/pets/{petId}/photo/crop              synchronous crop through `doc-processor` (8 s client timeout)
//   DELETE /v1/pets/{petId}/photo                   removes the attributes, then the renditions
// The registration in the router (`pets/handler.ts`, T027) uses `photoRoutes`. No name, key or crop is logged (CL-20).
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  CropRequestSchema,
  PetIdParamsSchema,
  PhotoParamsSchema,
  PhotoUploadRequestSchema,
  isPhotoSizeAllowed,
  type PhotoUploadRequest,
} from '@truffe-pet-health/shared/api/pets';
import { isExpired, keys, TTL_SECONDS, ttlFrom } from '@truffe-pet-health/shared/model/keys';
import { PETS_LIMITS, PETS_RATE_SCOPES } from '@truffe-pet-health/shared/pets/limits';
import {
  MAX_PHOTO_BYTES,
  PHOTO_TIMING,
  photoKeys,
  type Crop,
} from '@truffe-pet-health/shared/pets/photo';
import { ulid } from 'ulid';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  ConflictError,
  NotFoundError,
  PayloadTooLargeError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { created, noContent, ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import type { HttpRoute } from '../platform/router.ts';
import { petPhoto } from './photo-urls.ts';

/** Client timeout of the synchronous crop invoke (the Lambda budget of the route is 10 s). */
export const CROP_INVOKE_TIMEOUT_MS = 8000;

export const PHOTO_UPLOAD_RATE_LIMITS: readonly RateLimitOptions[] = [
  {
    scope: PETS_RATE_SCOPES.photoPerAccount,
    key: 'sub',
    ...PETS_LIMITS.photoPerAccount,
    failOpen: false,
  },
  { scope: PETS_RATE_SCOPES.photoPerIp, key: 'ip', ...PETS_LIMITS.photoPerIp, failOpen: false },
];

export interface PhotoRouteDeps {
  now: () => Date;
  newId: (at: Date) => string;
}

let s3: S3Client | undefined;
const s3Client = (): S3Client => (s3 ??= new S3Client({}));
let lambda: LambdaClient | undefined;

const defaultDeps: PhotoRouteDeps = {
  now: () => new Date(),
  newId: (at) => ulid(at.getTime()),
};
let deps: PhotoRouteDeps = defaultDeps;
/** Tests only. */
export const setPhotoRouteDeps = (next: Partial<PhotoRouteDeps> | undefined): void => {
  deps = { ...defaultDeps, ...next };
};
/** Tests only. */
export const setPhotoLambdaClient = (client: LambdaClient | undefined): void => {
  lambda = client;
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

export interface PresignedPost {
  url: string;
  fields: Record<string, string>;
}

/**
 * Presigned POST through `@aws-sdk/s3-presigned-post`. Conditions: exact bucket and key, pinned Content-Type,
 * `content-length-range` 1..10 MB (plus the signing fields added by the library). No tagging field and no ACL: tags
 * are written by the scanner only. The documents bucket applies its default SSE-KMS encryption.
 */
export const presignUploadPost = (input: {
  bucket: string;
  key: string;
  contentType: string;
}): Promise<PresignedPost> =>
  createPresignedPost(s3Client(), {
    Bucket: input.bucket,
    Key: input.key,
    Fields: { 'Content-Type': input.contentType },
    Conditions: [
      ['content-length-range', 1, MAX_PHOTO_BYTES],
      ['eq', '$Content-Type', input.contentType],
    ],
    Expires: PHOTO_TIMING.postExpirySeconds,
  });

export const postPhotoUpload = route<{ petId: string }, undefined, PhotoUploadRequest>(
  {
    schemas: { path: PetIdParamsSchema, body: PhotoUploadRequestSchema },
    rateLimit: PHOTO_UPLOAD_RATE_LIMITS,
  },
  async ({ auth, path, body, correlationId }) => {
    const { sub } = auth;
    await loadOwnedPet(sub, path.petId, { requireActive: true });
    if (!isPhotoSizeAllowed(body.sizeBytes)) {
      throw new PayloadTooLargeError({ details: { maxBytes: MAX_PHOTO_BYTES } });
    }
    const now = deps.now();
    const photoId = deps.newId(now);
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: {
          ...keys.petPhotoUpload(path.petId, photoId),
          entityType: 'PetPhotoUpload',
          ownerId: sub,
          petId: path.petId,
          photoId,
          status: 'pending',
          contentType: body.contentType,
          sizeBytes: body.sizeBytes,
          ...(body.crop !== undefined && { crop: body.crop }),
          requestedAt: now.toISOString(),
          expiresAt: ttlFrom(now, TTL_SECONDS.petPhotoUpload),
          version: 1,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    const post = await presignUploadPost({
      bucket: requireEnv('DOCUMENTS_BUCKET'),
      key: photoKeys.staging(sub, path.petId, photoId),
      contentType: body.contentType,
    });
    return created(
      {
        photoId,
        upload: { url: post.url, fields: post.fields },
        expiresAt: new Date(now.getTime() + PHOTO_TIMING.postExpirySeconds * 1000).toISOString(),
      },
      { correlationId },
    );
  },
);

export const getPhotoUpload = route<{ petId: string; photoId: string }>(
  { schemas: { path: PhotoParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const { sub } = auth;
    const pet = await loadOwnedPet(sub, path.petId);
    const out = await getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.petPhotoUpload(path.petId, path.photoId),
        ConsistentRead: true,
      }),
    );
    const item = out.Item as
      { ownerId?: string; status?: string; reason?: string; expiresAt?: number } | undefined;
    if (item?.ownerId !== sub || isExpired(item.expiresAt, deps.now())) throw new NotFoundError();
    const photo =
      item.status === 'ready' && pet.photoId === path.photoId
        ? await petPhoto(sub, pet)
        : undefined;
    return ok(
      {
        photoId: path.photoId,
        status: item.status,
        ...(item.status === 'rejected' && item.reason !== undefined && { reason: item.reason }),
        ...(photo !== undefined && { photo }),
      },
      { correlationId },
    );
  },
);

interface CropInvokeResult {
  ok: boolean;
  rev?: number;
  reason?: string;
}

async function invokeCrop(payload: Record<string, unknown>): Promise<CropInvokeResult> {
  const FunctionName = requireEnv('DOC_PROCESSOR_FUNCTION_NAME');
  lambda ??= new LambdaClient({});
  try {
    const out = await lambda.send(
      new InvokeCommand({
        FunctionName,
        InvocationType: 'RequestResponse',
        Payload: Buffer.from(JSON.stringify(payload)),
      }),
      { abortSignal: AbortSignal.timeout(CROP_INVOKE_TIMEOUT_MS) },
    );
    if (out.FunctionError !== undefined || out.Payload === undefined) {
      throw new Error('doc-processor failed');
    }
    return JSON.parse(Buffer.from(out.Payload).toString('utf8')) as CropInvokeResult;
  } catch (err) {
    logger.warn('PhotoCropInvokeFailed', { name: (err as { name?: string }).name });
    throw new ServiceUnavailableError({ cause: err });
  }
}

export const putPhotoCrop = route<{ petId: string }, undefined, { photoId: string; crop: Crop }>(
  {
    schemas: { path: PetIdParamsSchema, body: CropRequestSchema },
    rateLimit: PHOTO_UPLOAD_RATE_LIMITS, // each call is a synchronous 1.5 GB render (CR-02)
  },
  async ({ auth, path, body, correlationId }) => {
    const { sub } = auth;
    const pet = await loadOwnedPet(sub, path.petId, { requireActive: true });
    if (pet.photoId !== body.photoId) throw new ConflictError();
    const result = await invokeCrop({
      kind: 'photo-crop',
      sub,
      petId: path.petId,
      photoId: body.photoId,
      crop: body.crop,
    });
    if (!result.ok) {
      if (result.reason === 'pet_not_active') {
        await loadOwnedPet(sub, path.petId, { requireActive: true }); // throws the proper 404 / 409
      }
      throw new ConflictError();
    }
    const fresh = await loadOwnedPet(sub, path.petId);
    const photo = await petPhoto(sub, fresh);
    if (photo === undefined) throw new ConflictError();
    return ok(photo, { correlationId });
  },
);

export const deletePhoto = route<{ petId: string }>(
  { schemas: { path: PetIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const { sub } = auth;
    const pet = await loadOwnedPet(sub, path.petId, { requireActive: true });
    if (typeof pet.photoId !== 'string') return noContent({ correlationId });
    const now = deps.now().toISOString();
    let previous: { photoId?: string; photoRev?: number } | undefined;
    try {
      const out = await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.pet(path.petId),
          UpdateExpression:
            'REMOVE photoId, photoKey, photoRev, photoCrop, photoWidth, photoHeight, photoUpdatedAt ' +
            'SET photoRequestedAt = :now, updatedAt = :now',
          ConditionExpression: 'attribute_exists(PK) AND ownerId = :sub AND #status = :active',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':now': now, ':sub': sub, ':active': 'active' },
          ReturnValues: 'UPDATED_OLD',
        }),
      );
      previous = out.Attributes as typeof previous;
    } catch (err) {
      if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err;
      await loadOwnedPet(sub, path.petId, { requireActive: true }); // 404 / 409 read-only
      throw new ConflictError();
    }
    if (previous?.photoId !== undefined && typeof previous.photoRev === 'number') {
      const objectKeys = [
        photoKeys.source(sub, path.petId, previous.photoId),
        photoKeys.display(sub, path.petId, previous.photoId, previous.photoRev),
        photoKeys.thumb(sub, path.petId, previous.photoId, previous.photoRev),
      ];
      const results = await Promise.allSettled(
        objectKeys.map((Key) =>
          s3Client().send(new DeleteObjectCommand({ Bucket: requireEnv('DOCUMENTS_BUCKET'), Key })),
        ),
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) logger.warn('PhotoCleanupFailed', { petId: path.petId, failed });
    }
    return noContent({ correlationId });
  },
);

/** Routes for the `pets/handler.ts` router (T027). */
export const photoRoutes: HttpRoute[] = [
  { method: 'POST', path: '/v1/pets/{petId}/photo/uploads', handler: postPhotoUpload },
  { method: 'GET', path: '/v1/pets/{petId}/photo/uploads/{photoId}', handler: getPhotoUpload },
  { method: 'PUT', path: '/v1/pets/{petId}/photo/crop', handler: putPhotoCrop },
  { method: 'DELETE', path: '/v1/pets/{petId}/photo', handler: deletePhoto },
];
