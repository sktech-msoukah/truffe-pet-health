import { describe, expect, it } from 'vitest';
import {
  CropSchema,
  MAX_PHOTO_BYTES,
  PHOTO_CONTENT_TYPES,
  parseStagingKey,
  photoKeys,
} from './photo.ts';

const SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d'; // non-RFC GUID on purpose
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const PHOTO = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';

describe('[FR-056] photo constants, crop and keys', () => {
  it('[FR-056] limits and allowed types', () => {
    expect(MAX_PHOTO_BYTES).toBe(10_485_760);
    expect(PHOTO_CONTENT_TYPES).toEqual([
      'image/jpeg',
      'image/png',
      'image/heic',
      'image/heif',
      'image/webp',
    ]);
  });
  it('[FR-056] crop fractions', () => {
    expect(CropSchema.safeParse({ left: 0.12, top: 0.05, size: 0.8 }).success).toBe(true);
    expect(CropSchema.safeParse({ left: 0, top: 0, size: 0 }).success).toBe(false);
    expect(CropSchema.safeParse({ left: 1.1, top: 0, size: 1 }).success).toBe(false);
    expect(CropSchema.safeParse({ left: 0, top: 0, size: 1, extra: 1 }).success).toBe(false);
  });
  it('[FR-056] [NFR-009] key builders', () => {
    expect(photoKeys.staging(SUB, PET, PHOTO)).toBe(`uploads/${SUB}/photos/${PET}/${PHOTO}`);
    expect(photoKeys.source(SUB, PET, PHOTO)).toBe(`photos/${SUB}/${PET}/${PHOTO}/source.webp`);
    expect(photoKeys.display(SUB, PET, PHOTO, 2)).toBe(
      `photos/${SUB}/${PET}/${PHOTO}/display-2.webp`,
    );
    expect(photoKeys.thumb(SUB, PET, PHOTO, 2)).toBe(`photos/${SUB}/${PET}/${PHOTO}/thumb-2.webp`);
    expect(photoKeys.petPrefixes(SUB, PET)).toEqual([
      `photos/${SUB}/${PET}/`,
      `uploads/${SUB}/photos/${PET}/`,
    ]);
  });
  it('[FR-056] deterministic pet ids starting with 8-Z are valid (not ULID-only)', () => {
    const detPet = 'ZQ7Z2M9C1K8T3N6V0B5X2R7W1H';
    expect(photoKeys.staging(SUB, detPet, PHOTO)).toBe(`uploads/${SUB}/photos/${detPet}/${PHOTO}`);
    expect(parseStagingKey(`uploads/${SUB}/photos/${detPet}/${PHOTO}`)).toEqual({
      sub: SUB,
      petId: detPet,
      photoId: PHOTO,
    });
    expect(photoKeys.petPrefixes(SUB, detPet)[0]).toBe(`photos/${SUB}/${detPet}/`);
  });
  it('[NFR-009] builders refuse malformed segments', () => {
    expect(() => photoKeys.staging('../x', PET, PHOTO)).toThrow();
    expect(() => photoKeys.staging(SUB, 'pet/1', PHOTO)).toThrow();
    expect(() => photoKeys.source(SUB, PET, 'short')).toThrow();
    expect(() => photoKeys.display(SUB, PET, PHOTO, 0)).toThrow();
  });
  it('[FR-056] [NFR-009] parseStagingKey accepts only the exact staging key', () => {
    expect(parseStagingKey(photoKeys.staging(SUB, PET, PHOTO))).toEqual({
      sub: SUB,
      petId: PET,
      photoId: PHOTO,
    });
    expect(parseStagingKey(`photos/${SUB}/${PET}/${PHOTO}/source.webp`)).toBeUndefined();
    expect(parseStagingKey(`uploads/${SUB}/photos/${PET}/${PHOTO}/extra`)).toBeUndefined();
    expect(parseStagingKey(`uploads/${SUB}/photos/${PET}`)).toBeUndefined();
    expect(parseStagingKey(`uploads/not-a-guid/photos/${PET}/${PHOTO}`)).toBeUndefined();
    expect(
      parseStagingKey(`uploads/${SUB}/photos/${PET}/lowercaseid0000000000000`),
    ).toBeUndefined();
    expect(parseStagingKey(`uploads/${SUB}/documents/${PET}/${PHOTO}`)).toBeUndefined();
  });
});
