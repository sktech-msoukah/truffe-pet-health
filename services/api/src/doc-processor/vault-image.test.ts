import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { DocFileError } from './errors';
import { sanitiseImage, thumbnailOf } from './vault-image';
import { fixture, fixturePath, makeJpegWithGps, makePdf, makeZip } from './test-docs';

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof DocFileError ? e.code : `other:${String(e)}`;
  }
  return 'none';
};

const bomb = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../test-fixtures/photos/pixel-bomb.png'),
);

async function expectNoMetadata(buf: Buffer) {
  const m = await sharp(buf).metadata();
  expect(m.exif).toBeUndefined();
  expect(m.xmp).toBeUndefined();
  expect(m.icc).toBeUndefined();
  expect(buf.includes(Buffer.from('Exif'))).toBe(false);
  expect(buf.includes(Buffer.from('SyntheticCam'))).toBe(false);
}

describe('sanitiseImage', () => {
  it('[NFR-021] strips EXIF and GPS from every output and applies the orientation', async () => {
    const input = await makeJpegWithGps(64, 48);
    const inMeta = await sharp(input).metadata();
    expect(inMeta.exif).toBeDefined(); // the fixture really carries EXIF
    const out = await sanitiseImage(input);
    expect(out.mime).toBe('image/jpeg');
    expect(out.extension).toBe('jpg');
    // Orientation 6 (rotate 90): 64x48 becomes 48x64
    expect([out.width, out.height]).toEqual([48, 64]);
    for (const b of [out.original, out.page, out.thumb]) await expectNoMetadata(b);
    const orig = await sharp(out.original).metadata();
    expect(orig.format).toBe('jpeg');
    expect(orig.orientation).toBeUndefined();
  });

  it('[FR-114] a PNG stays a PNG and a WebP stays a WebP', async () => {
    const spec = {
      create: { width: 40, height: 30, channels: 4 as const, background: '#ff000080' },
    };
    const png = await sanitiseImage(await sharp(spec).png().toBuffer());
    expect([png.mime, png.extension]).toEqual(['image/png', 'png']);
    expect((await sharp(png.original).metadata()).format).toBe('png');
    const webp = await sanitiseImage(await sharp(spec).webp().toBuffer());
    expect([webp.mime, webp.extension]).toEqual(['image/webp', 'webp']);
  });

  it('[FR-114] a PNG named .jpg is processed as a PNG', async () => {
    const png = await sharp({
      create: { width: 10, height: 10, channels: 3, background: '#00ff00' },
    })
      .png()
      .toBuffer();
    expect((await sanitiseImage(png)).mime).toBe('image/png');
  });

  it('[FR-116] page rendition <= 2,048 px and thumbnail <= 256 px, both WebP, never enlarged', async () => {
    const big = await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: '#224488' },
    })
      .jpeg()
      .toBuffer();
    const out = await sanitiseImage(big);
    const page = await sharp(out.page).metadata();
    const thumb = await sharp(out.thumb).metadata();
    expect([page.format, page.width, page.height]).toEqual(['webp', 2048, 1365]);
    expect([thumb.format, thumb.width, thumb.height]).toEqual(['webp', 256, 171]);
    const small = await sanitiseImage(await makeJpegWithGps(64, 48));
    expect((await sharp(small.page).metadata()).width).toBe(48); // not enlarged
  });

  it('[FR-119] HEIC is converted to a JPEG without metadata', async () => {
    if (!existsSync(fixturePath('sample.heic'))) throw new Error('sample.heic fixture missing');
    const heic = fixture('sample.heic');
    expect(heic.includes(Buffer.from('Exif'))).toBe(true); // the fixture carries GPS EXIF
    const out = await sanitiseImage(heic);
    expect(out.mime).toBe('image/jpeg');
    expect([out.width, out.height]).toEqual([96, 64]);
    expect((await sharp(out.original).metadata()).format).toBe('jpeg');
    for (const b of [out.original, out.page, out.thumb]) await expectNoMetadata(b);
  });

  it('[FR-119] a truncated JPEG is corrupted', async () => {
    const full = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#abcdef' },
    })
      .jpeg()
      .toBuffer();
    expect(await code(sanitiseImage(full.subarray(0, Math.floor(full.length / 2))))).toBe(
      'corrupted',
    );
  });

  it('[FR-119] a pixel bomb (> 50 MP) is image_too_large before decoding', async () => {
    expect(await code(sanitiseImage(bomb))).toBe('image_too_large');
  });

  it('[FR-119] a sharp pixel-limit error while decoding is image_too_large, not corrupted', async () => {
    const jpeg = await makeJpegWithGps(32, 32);
    const spy = vi
      .spyOn(sharp.prototype, 'toBuffer')
      .mockRejectedValue(new Error('Input image exceeds pixel limit'));
    try {
      expect(await code(sanitiseImage(jpeg))).toBe('image_too_large');
    } finally {
      spy.mockRestore();
    }
  });

  it('[FR-119] an allocation-style RangeError while decoding is rethrown, never corrupted', async () => {
    const jpeg = await makeJpegWithGps(32, 32);
    const spy = vi
      .spyOn(sharp.prototype, 'toBuffer')
      .mockRejectedValue(new RangeError('Array buffer allocation failed'));
    try {
      expect(await code(sanitiseImage(jpeg))).toContain('other:RangeError');
    } finally {
      spy.mockRestore();
    }
  });

  it('[FR-119] non-images (zip, PDF) are unsupported_format', async () => {
    expect(await code(sanitiseImage(makeZip()))).toBe('unsupported_format');
    expect(await code(sanitiseImage(await makePdf(1)))).toBe('unsupported_format');
  });
});

describe('thumbnailOf', () => {
  it('[FR-116] makes a 256 px WebP thumbnail from a rendered PDF page', async () => {
    const page = await sharp({
      create: { width: 1200, height: 1600, channels: 3, background: '#ffffff' },
    })
      .webp()
      .toBuffer();
    const m = await sharp(await thumbnailOf(page)).metadata();
    expect([m.format, m.width, m.height]).toEqual(['webp', 192, 256]);
  });
});
