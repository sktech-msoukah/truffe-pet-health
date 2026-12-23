import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LARGE_FILE_BYTES, makeLargeFile } from './large-file';

const dir = dirname(fileURLToPath(import.meta.url));
const read = (n: string) => readFileSync(join(dir, n));

describe('photo fixtures carry the metadata they claim', () => {
  it('gps-orientation-6.jpg has EXIF Orientation 6 and GPS tags', () => {
    const b = read('gps-orientation-6.jpg');
    expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
    const app1 = b.indexOf(Buffer.from([0xff, 0xe1]));
    expect(b.subarray(app1 + 4, app1 + 10).toString('latin1')).toBe('Exif\0\0');
    const t = app1 + 10; // TIFF start, big-endian
    expect(b.subarray(t, t + 2).toString()).toBe('MM');
    const ifd0 = t + b.readUInt32BE(t + 4);
    const n = b.readUInt16BE(ifd0);
    const tags = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const e = ifd0 + 2 + i * 12;
      tags.set(
        b.readUInt16BE(e),
        b.readUInt16BE(e + 8) === 0 ? b.readUInt32BE(e + 8) : b.readUInt16BE(e + 8),
      );
    }
    expect(tags.get(0x0112)).toBe(6);
    expect(tags.has(0x8825)).toBe(true);
    const gps = t + (tags.get(0x8825)!);
    expect(b.readUInt16BE(gps)).toBe(4);
    expect(b.readUInt16BE(gps + 2)).toBe(1); // GPSLatitudeRef
    expect(b.subarray(b.length - 2).equals(Buffer.from([0xff, 0xd9]))).toBe(true);
  });

  it('plain.png is a 64x48 PNG without EXIF/GPS', () => {
    const b = read('plain.png');
    expect(b.subarray(1, 4).toString()).toBe('PNG');
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([64, 48]);
    expect(b.includes(Buffer.from('eXIf'))).toBe(false);
  });

  it('plain.webp is a RIFF/WEBP file', () => {
    const b = read('plain.webp');
    expect(b.subarray(0, 4).toString()).toBe('RIFF');
    expect(b.subarray(8, 12).toString()).toBe('WEBP');
  });

  it('pdf-renamed.jpg is a PDF, not a JPEG', () => {
    const b = read('pdf-renamed.jpg');
    expect(b.subarray(0, 5).toString()).toBe('%PDF-');
    expect(b[0]).not.toBe(0xff);
  });

  it('pixel-bomb.png declares 30,000 x 30,000 and stays tiny', () => {
    const b = read('pixel-bomb.png');
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([30000, 30000]);
    expect(b.length).toBeLessThan(1024);
  });

  const heic = join(dir, 'gps.heic');
  it.skipIf(!existsSync(heic))('gps.heic is a HEIC with GPS (generated in CI, see README)', () => {
    const b = readFileSync(heic);
    expect(b.subarray(4, 8).toString()).toBe('ftyp');
    expect(['heic', 'heix', 'mif1']).toContain(b.subarray(8, 12).toString());
    expect(b.includes(Buffer.from('Exif'))).toBe(true);
  });

  it('makeLargeFile builds 11 MB in memory', () => {
    const b = makeLargeFile();
    expect(b.length).toBe(LARGE_FILE_BYTES);
    expect(LARGE_FILE_BYTES).toBeGreaterThan(10 * 1024 * 1024);
  });

  it('committed fixtures stay under 600 KB', () => {
    const total = [
      'gps-orientation-6.jpg',
      'plain.png',
      'plain.webp',
      'pdf-renamed.jpg',
      'pixel-bomb.png',
      ...(existsSync(heic) ? ['gps.heic'] : []),
    ].reduce((s, f) => s + read(f).length, 0);
    expect(total).toBeLessThan(600 * 1024);
  });
});
