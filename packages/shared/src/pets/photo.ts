// Pet photo pipeline constants, schemas and S3 key builders (CL-13, data-model.md section 3) [FR-056] [NFR-009] [NFR-021].
import { z } from 'zod';
import { seg } from '../model/keys.ts';

export const PHOTO_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/heic',
  'image/heif',
  'image/webp',
] as const;
export type PhotoContentType = (typeof PHOTO_CONTENT_TYPES)[number];

/** 10 MB, enforced by the presigned POST policy (content-length-range) and by the request schema. */
export const MAX_PHOTO_BYTES = 10_485_760;

/** Rendition sizes in pixels: `source` is the uncropped sanitised image (longest edge), the others are squares. */
export const PHOTO_RENDITIONS = {
  sourceMaxEdge: 2048,
  display: 640,
  thumb: 192,
} as const;

export const PHOTO_UPLOAD_STATES = ['pending', 'processing', 'ready', 'rejected'] as const;
export type PhotoUploadState = (typeof PHOTO_UPLOAD_STATES)[number];

export const PHOTO_REJECT_REASONS = [
  'infected',
  'scan_error',
  'unsupported',
  'pet_not_active',
  'superseded',
] as const;
export type PhotoRejectReason = (typeof PHOTO_REJECT_REASONS)[number];

export const PHOTO_TIMING = {
  /** Presigned POST validity. */
  postExpirySeconds: 600,
  /** Presigned GET validity; the signing time is rounded to the quarter hour so URLs stay cacheable. */
  getUrlSeconds: 900,
  /** Client polling of the upload status: every 2 s, for at most 120 s. */
  pollIntervalMs: 2000,
  pollMaxMs: 120_000,
  /** A `processing` upload older than this is taken over by a retry. */
  processingTakeoverSeconds: 120,
} as const;

/** Square crop as fractions of the auto-oriented image. Left, top and size are clamped by the server. */
export const CropSchema = z.strictObject({
  left: z.number().min(0).max(1),
  top: z.number().min(0).max(1),
  size: z.number().gt(0).max(1),
});
export type Crop = z.infer<typeof CropSchema>;

/** Contract `Id26` pattern: server ULIDs and deterministic Crockford ids (petId, weightId, CL-02) alike. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const guid = z.guid();

function checkSub(sub: string): string {
  if (!guid.safeParse(sub).success) throw new Error('invalid sub');
  return seg(sub, 'sub');
}
function checkId(value: string, name: string): string {
  if (!ULID.test(value)) throw new Error(`invalid ${name}`);
  return seg(value, name);
}

/** Keys of the documents bucket. Every segment is validated before a key is built. */
export const photoKeys = {
  staging: (sub: string, petId: string, photoId: string): string =>
    `uploads/${checkSub(sub)}/photos/${checkId(petId, 'petId')}/${checkId(photoId, 'photoId')}`,
  source: (sub: string, petId: string, photoId: string): string =>
    `photos/${checkSub(sub)}/${checkId(petId, 'petId')}/${checkId(photoId, 'photoId')}/source.webp`,
  display: (sub: string, petId: string, photoId: string, rev: number): string =>
    `photos/${checkSub(sub)}/${checkId(petId, 'petId')}/${checkId(photoId, 'photoId')}/display-${checkRev(rev)}.webp`,
  thumb: (sub: string, petId: string, photoId: string, rev: number): string =>
    `photos/${checkSub(sub)}/${checkId(petId, 'petId')}/${checkId(photoId, 'photoId')}/thumb-${checkRev(rev)}.webp`,
  /** Both prefixes holding the files of a pet (the pet purge deletes every version under them). */
  petPrefixes: (sub: string, petId: string): readonly [string, string] => [
    `photos/${checkSub(sub)}/${checkId(petId, 'petId')}/`,
    `uploads/${checkSub(sub)}/photos/${checkId(petId, 'petId')}/`,
  ],
};

function checkRev(rev: number): number {
  if (!Number.isInteger(rev) || rev < 1) throw new Error('invalid rev');
  return rev;
}

const STAGING_KEY = /^uploads\/([^/]+)\/photos\/([^/]+)\/([^/]+)$/;

export interface StagingKey {
  sub: string;
  petId: string;
  photoId: string;
}

/** Parses an exact staging key; anything else (extra segments, bad ids, other prefixes) returns undefined. */
export function parseStagingKey(key: string): StagingKey | undefined {
  const m = STAGING_KEY.exec(key);
  const [, sub, petId, photoId] = m ?? [];
  if (sub === undefined || petId === undefined || photoId === undefined) return undefined;
  if (!guid.safeParse(sub).success || !ULID.test(petId) || !ULID.test(photoId)) return undefined;
  return { sub, petId, photoId };
}
