import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DocFileError } from './errors';
import { sniffDocument } from './sniff';
import { fixture, makeJpegWithGps, makePdf, makeZip } from './test-docs';

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof DocFileError ? e.code : 'other';
  }
  return 'none';
};

const px = { create: { width: 8, height: 8, channels: 3 as const, background: '#336699' } };

describe('sniffDocument (real type by content)', () => {
  it('[FR-114] accepts JPEG, PNG, WebP, HEIC and PDF', async () => {
    expect(await sniffDocument(await sharp(px).jpeg().toBuffer())).toEqual({
      kind: 'image',
      mime: 'image/jpeg',
    });
    expect((await sniffDocument(await sharp(px).png().toBuffer())).mime).toBe('image/png');
    expect((await sniffDocument(await sharp(px).webp().toBuffer())).mime).toBe('image/webp');
    expect(await sniffDocument(fixture('sample.heic'))).toMatchObject({ kind: 'image' });
    expect(await sniffDocument(await makePdf(1))).toEqual({
      kind: 'pdf',
      mime: 'application/pdf',
    });
  });

  it('[FR-119] a zip (docx) named .pdf is unsupported_format', async () => {
    expect(await code(sniffDocument(makeZip()))).toBe('unsupported_format');
  });

  it('[FR-119] plain text and random bytes are unsupported_format', async () => {
    expect(await code(sniffDocument(Buffer.from('hello world, just text')))).toBe(
      'unsupported_format',
    );
    expect(await code(sniffDocument(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])))).toBe(
      'unsupported_format',
    );
  });

  it('[FR-119] an empty file is empty_file', async () => {
    expect(await code(sniffDocument(Buffer.alloc(0)))).toBe('empty_file');
  });

  it('[FR-119] a PNG named .jpg is accepted as a PNG (the name is never used)', async () => {
    const png = await sharp(px).png().toBuffer();
    expect((await sniffDocument(png)).mime).toBe('image/png');
  });

  it('[NFR-021] a JPEG with EXIF is still just a JPEG', async () => {
    expect((await sniffDocument(await makeJpegWithGps())).mime).toBe('image/jpeg');
  });
});
