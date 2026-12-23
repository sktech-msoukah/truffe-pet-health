// Tests of the photo URLs [FR-056] [NFR-012] (T017, D11).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { petPhoto, petPhotoUrls, setPhotoUrlsClock, signingDate } from './photo-urls.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = '8JDX5K8Q2N3V4W5X6Y7Z8A9BCD';
const meta = {
  PK: `PET#${PET}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active' as const,
  photoId: '01JFA0P6M3Q8R2S4T6V8W0X2Y4',
  photoRev: 2,
  photoCrop: { left: 0.1, top: 0, size: 0.9 },
  photoWidth: 2048,
  photoHeight: 1536,
};

beforeEach(() => {
  process.env.DOCUMENTS_BUCKET = 'truffe-pet-health-dev-documents-123456789012';
  process.env.AWS_REGION = 'eu-west-1';
  process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE';
  process.env.AWS_SECRET_ACCESS_KEY = 'secret';
});
afterEach(() => setPhotoUrlsClock(undefined));

describe('[FR-056] photo URLs', () => {
  it('signing date is rounded down to the quarter hour', () => {
    expect(signingDate(new Date('2026-12-23T10:14:59.999Z')).toISOString()).toBe(
      '2026-12-23T10:00:00.000Z',
    );
  });

  it('the URL is identical within a quarter hour and changes in the next', async () => {
    setPhotoUrlsClock(() => new Date('2026-12-23T10:01:00Z'));
    const a = await petPhoto(SUB, meta);
    setPhotoUrlsClock(() => new Date('2026-12-23T10:14:30Z'));
    const b = await petPhoto(SUB, meta);
    setPhotoUrlsClock(() => new Date('2026-12-23T10:15:01Z'));
    const c = await petPhoto(SUB, meta);
    expect(b?.thumbUrl).toBe(a?.thumbUrl);
    expect(b?.displayUrl).toBe(a?.displayUrl);
    expect(c?.thumbUrl).not.toBe(a?.thumbUrl);
  });

  it('pins the keys, the cache control and at least 15 minutes of validity', async () => {
    setPhotoUrlsClock(() => new Date('2026-12-23T10:14:59Z'));
    const p = await petPhoto(SUB, meta);
    expect(p?.thumbUrl).toContain(`photos/${SUB}/${PET}/${meta.photoId}/thumb-2.webp`);
    expect(p?.displayUrl).toContain('display-2.webp');
    expect(p?.sourceUrl).toContain('source.webp');
    expect(decodeURIComponent(p!.thumbUrl)).toContain(
      'response-cache-control=private, max-age=900',
    );
    expect(
      new Date(p!.urlsExpireAt).getTime() - new Date('2026-12-23T10:14:59Z').getTime(),
    ).toBeGreaterThanOrEqual(900_000);
    expect(p).toMatchObject({ rev: 2, sourceWidth: 2048, crop: meta.photoCrop });
  });

  it('no photo gives undefined', async () => {
    const { photoId: _p, photoRev: _r, ...bare } = meta;
    expect(await petPhoto(SUB, bare)).toBeUndefined();
    expect(await petPhotoUrls.thumbUrl(SUB, bare)).toBeUndefined();
  });
});
