import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  cropRect,
  decode,
  heicDimensions,
  ImageError,
  renderPhoto,
  sniffImage,
  type Renditions,
} from './image';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../test-fixtures/photos');
const read = (n: string) => readFileSync(join(dir, n));

async function expectClean(out: Renditions) {
  for (const b of [out.source, out.display, out.thumb]) {
    const m = await sharp(b).metadata();
    expect(m.format).toBe('webp');
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect(b.includes(Buffer.from('Exif'))).toBe(false);
    expect(b.includes(Buffer.from('GPS'))).toBe(false);
  }
}

describe('[FR-056] sniffImage', () => {
  it('accepts JPEG, PNG and WebP by content', async () => {
    expect((await sniffImage(read('gps-orientation-6.jpg')))?.mime).toBe('image/jpeg');
    expect((await sniffImage(read('plain.png')))?.mime).toBe('image/png');
    expect((await sniffImage(read('plain.webp')))?.mime).toBe('image/webp');
  });
  it('[NFR-009] rejects a PDF renamed .jpg', async () => {
    expect(await sniffImage(read('pdf-renamed.jpg'))).toBeNull();
    await expect(decode(read('pdf-renamed.jpg'))).rejects.toMatchObject({
      code: 'unsupported_type',
    });
  });
  it('rejects an oversized non-image file', async () => {
    const big = await import('../../test-fixtures/photos/large-file').then((m) =>
      m.makeLargeFile(),
    );
    expect(await sniffImage(big)).toBeNull();
  });
});

describe('[NFR-009] decode', () => {
  it('rejects the pixel bomb on declared dimensions', async () => {
    await expect(decode(read('pixel-bomb.png'))).rejects.toBeInstanceOf(ImageError);
    await expect(decode(read('pixel-bomb.png'))).rejects.toMatchObject({ code: 'too_many_pixels' });
  });
  it('rejects a truncated image as decode_failed', async () => {
    await expect(decode(read('plain.png').subarray(0, 40))).rejects.toBeInstanceOf(ImageError);
  });
  it('applies EXIF orientation 6 (swaps the sides)', async () => {
    const src = read('gps-orientation-6.jpg');
    const raw = await sharp(src).metadata();
    const d = await decode(src);
    expect([d.width, d.height]).toEqual([raw.height, raw.width]);
    expect(d.data.length).toBe(d.width * d.height * 4);
  });
});

describe('[NFR-021] renderPhoto', () => {
  it('JPEG with GPS: no EXIF/GPS in any output, sizes respected', async () => {
    const out = await renderPhoto(await decode(read('gps-orientation-6.jpg')));
    await expectClean(out);
    const [d, t] = await Promise.all([sharp(out.display).metadata(), sharp(out.thumb).metadata()]);
    expect(d.width).toBeLessThanOrEqual(640);
    expect(d.width).toBe(d.height);
    expect(t.width).toBe(t.height);
    expect(t.width).toBeLessThanOrEqual(192);
  });
  it('PNG and WebP are re-encoded without metadata', async () => {
    await expectClean(await renderPhoto(await decode(read('plain.png'))));
    await expectClean(await renderPhoto(await decode(read('plain.webp'))));
  });
  it('source keeps the full frame with the longest edge ≤ 2048', async () => {
    const big = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: '#f00' },
    })
      .jpeg()
      .toBuffer();
    const out = await renderPhoto(await decode(big));
    const m = await sharp(out.source).metadata();
    expect([m.width, m.height]).toEqual([2048, 683]);
    expect((await sharp(out.display).metadata()).width).toBe(640);
  });
  it('[CL-13] crop uses fractions of width/height and of the shorter side', async () => {
    // 200x100: left half red, right half blue
    const left = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#f00' },
    })
      .png()
      .toBuffer();
    const img = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#00f' },
    })
      .composite([{ input: left, left: 0, top: 0 }])
      .png()
      .toBuffer();
    const dec = await decode(img);
    const px = async (b: Buffer) => (await sharp(b).raw().toBuffer()).subarray(0, 3);
    const red = await renderPhoto(dec, { left: 0, top: 0, size: 0.5 });
    expect([...(await px(red.thumb))]).toEqual(expect.arrayContaining([expect.any(Number)]));
    const r = await px(red.thumb);
    expect(r[0]).toBeGreaterThan(200);
    expect(r[2]).toBeLessThan(60);
    const blue = await renderPhoto(dec, { left: 0.5, top: 0, size: 1 });
    const b = await px(blue.thumb);
    expect(b[2]).toBeGreaterThan(200);
    expect(b[0]).toBeLessThan(60);
  });
});

describe('cropRect', () => {
  it('centres when absent', () => {
    expect(cropRect(200, 100)).toEqual({ left: 50, top: 0, side: 100 });
    expect(cropRect(100, 300)).toEqual({ left: 0, top: 100, side: 100 });
  });
  it('maps fractions: left of width, top of height, size of the shorter side', () => {
    expect(cropRect(200, 100, { left: 0.25, top: 0.1, size: 0.5 })).toEqual({
      left: 50,
      top: 10,
      side: 50,
    });
  });
  it('clamps to the image', () => {
    expect(cropRect(200, 100, { left: 0.9, top: 0.9, size: 0.5 })).toEqual({
      left: 150,
      top: 50,
      side: 50,
    });
    expect(cropRect(200, 100, { left: -1, top: -1, size: 5 })).toEqual({
      left: 0,
      top: 0,
      side: 100,
    });
    expect(cropRect(200, 100, { left: NaN, top: 0, size: 0.5 })).toEqual({
      left: 50,
      top: 0,
      side: 100,
    });
  });
});

// Skipped only outside CI: in CI ci.yml generates gps.heic, a missing file must fail, not skip.
describe.skipIf(!existsSync(join(dir, 'gps.heic')) && !process.env.CI)('[FR-056] HEIC', () => {
  it('decodes, strips GPS from every output', async () => {
    const buf = read('gps.heic');
    expect((await sniffImage(buf))?.heic).toBe(true);
    await expectClean(await renderPhoto(await decode(buf)));
  });
});

describe('[NFR-009] heicDimensions walks the box tree', () => {
  const box = (type: string, ...children: Buffer[]): Buffer => {
    const body = Buffer.concat(children);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body]);
  };
  const ispe = (w: number, h: number): Buffer => {
    const b = Buffer.alloc(12);
    b.writeUInt32BE(w, 4);
    b.writeUInt32BE(h, 8);
    return box('ispe', b);
  };
  it('reads ispe in meta/iprp/ipco and ignores an ispe tag in other boxes', () => {
    const real = box('meta', Buffer.alloc(4), box('iprp', box('ipco', ispe(4000, 3000))));
    const decoy = box('free', ispe(9, 9));
    expect(heicDimensions(Buffer.concat([box('ftyp', Buffer.from('heic')), decoy, real]))).toEqual({
      width: 4000,
      height: 3000,
    });
  });
  it('returns null for a truncated or ispe-less file', () => {
    expect(heicDimensions(box('ftyp', Buffer.from('heic')))).toBeNull();
    expect(heicDimensions(Buffer.from('....ispe'))).toBeNull();
  });
});
