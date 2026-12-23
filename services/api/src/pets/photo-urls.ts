// Presigned GET URLs of the pet photo renditions (plan D11) [US-020] [FR-056] [NFR-002] [NFR-012].
// The signing time is rounded DOWN to the quarter hour, so the URL of a rendition is identical for every request in
// the window and the browser HTTP cache reuses it (`ResponseCacheControl: private, max-age=900`). Because of the
// rounding the validity is 30 minutes from the rounded time: at least 15 minutes remain at any moment. No CloudFront
// path for user content. Implements the `PetPhotoUrls` port of `view.ts` (register with `setPetPhotoUrls`).
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { PetPhoto } from '@truffe-pet-health/shared/api/pets';
import { PHOTO_TIMING, photoKeys, type Crop } from '@truffe-pet-health/shared/pets/photo';
import type { PetMetaItem } from '../platform/ownership.ts';
import { setPetPhotoUrls, type PetPhotoUrls } from './view.ts';

const QUARTER_MS = 900_000;
/** Validity counted from the rounded signing time: rounding loses up to one quarter hour. */
export const URL_VALIDITY_SECONDS = PHOTO_TIMING.getUrlSeconds * 2;
export const RESPONSE_CACHE_CONTROL = `private, max-age=${PHOTO_TIMING.getUrlSeconds}`;

let s3: S3Client | undefined;
const client = (): S3Client => (s3 ??= new S3Client({}));

const bucket = (): string => {
  const value = process.env.DOCUMENTS_BUCKET;
  if (!value) throw new Error('Missing environment variable DOCUMENTS_BUCKET');
  return value;
};

/** Signing date: `now` rounded down to the quarter hour. */
export const signingDate = (now: Date): Date =>
  new Date(Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS);

let clock: () => Date = () => new Date();
/** Tests only. */
export const setPhotoUrlsClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};

const sign = (Key: string, signedAt: Date): Promise<string> =>
  getSignedUrl(
    client(),
    new GetObjectCommand({ Bucket: bucket(), Key, ResponseCacheControl: RESPONSE_CACHE_CONTROL }),
    { expiresIn: URL_VALIDITY_SECONDS, signingDate: signedAt },
  );

const hasPhoto = (meta: PetMetaItem): boolean =>
  typeof meta.photoId === 'string' && typeof meta.photoRev === 'number';

export async function petPhoto(
  sub: string,
  meta: PetMetaItem,
  options: { includeSource?: boolean } = {},
): Promise<PetPhoto | undefined> {
  if (!hasPhoto(meta)) return undefined;
  const petId = meta.PK.replace(/^PET#/, '');
  const photoId = meta.photoId as string;
  const rev = meta.photoRev as number;
  const signedAt = signingDate(clock());
  const [thumbUrl, displayUrl, sourceUrl] = await Promise.all([
    sign(photoKeys.thumb(sub, petId, photoId, rev), signedAt),
    sign(photoKeys.display(sub, petId, photoId, rev), signedAt),
    options.includeSource === false
      ? Promise.resolve(undefined)
      : sign(photoKeys.source(sub, petId, photoId), signedAt),
  ]);
  const crop = meta.photoCrop as Crop | undefined;
  return {
    photoId,
    rev,
    ...(crop !== undefined && { crop }),
    thumbUrl,
    displayUrl,
    ...(sourceUrl !== undefined && { sourceUrl }),
    ...(typeof meta.photoWidth === 'number' && { sourceWidth: meta.photoWidth }),
    ...(typeof meta.photoHeight === 'number' && { sourceHeight: meta.photoHeight }),
    urlsExpireAt: new Date(signedAt.getTime() + URL_VALIDITY_SECONDS * 1000).toISOString(),
  };
}

export const petPhotoUrls: PetPhotoUrls = {
  photo: (sub, meta) => petPhoto(sub, meta),
  thumbUrl: async (sub, meta) => {
    if (!hasPhoto(meta)) return undefined;
    const petId = meta.PK.replace(/^PET#/, '');
    return sign(
      photoKeys.thumb(sub, petId, meta.photoId as string, meta.photoRev as number),
      signingDate(clock()),
    );
  },
};

/** Wires the presigned URLs into the pet views; `pets/handler.ts` calls it once at module load (T027). */
export const registerPetPhotoUrls = (): void => {
  setPetPhotoUrls(petPhotoUrls);
};
