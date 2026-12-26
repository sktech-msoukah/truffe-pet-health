import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import sharp from 'sharp';

/** Test-only builders for the documents vault pipeline (never imported by production code). */

const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/documents',
);
export const fixture = (name: string): Buffer => readFileSync(join(fixtureDir, name));
export const fixturePath = (name: string): string => join(fixtureDir, name);

/** A PDF of `pages` A4-ish pages, each with a title and a filled rectangle (so a render is never blank). */
export async function makePdf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawRectangle({ x: 50, y: 600, width: 300, height: 120, color: rgb(0.1, 0.3, 0.8) });
    page.drawText(`Synthetic page ${i} of ${pages}`, { x: 60, y: 760, size: 24, font });
  }
  return Buffer.from(await doc.save());
}

/** JPEG with Orientation 6 and fake GPS EXIF (public city-centre coordinates). */
export function makeJpegWithGps(width = 64, height = 48): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
    .jpeg()
    .withExif({
      IFD0: { Make: 'SyntheticCam' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '48/1 51/1 24/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '2/1 21/1 7/1',
      },
    })
    .withMetadata({ orientation: 6 })
    .toBuffer();
}

/** A minimal zip (what a .docx is): local file header + end of central directory, no real content. */
export function makeZip(): Buffer {
  const name = Buffer.from('[Content_Types].xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(name.length, 26);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  return Buffer.concat([local, name, end]);
}
