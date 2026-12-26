/**
 * Batch builder of the 007 import tests (CL-36, T009): a list of N small, distinct, valid PNG pages built in memory.
 * Nothing is committed for it: the 31-file limit tests (CL-02) call `buildBatch(31)` and upload or feed the result.
 * Every file differs from the others (distinct colour and text), so no deduplication applies.
 * `sharp` is a devDependency of services/api and is resolved from there (the tools folder gets no dependency).
 */
import { createRequire } from 'node:module';

type SharpFn = (input: Buffer) => { png: () => { toBuffer: () => Promise<Buffer> } };

const apiRequire = createRequire(new URL('../../services/api/package.json', import.meta.url));

export interface BatchFile {
  readonly name: string;
  readonly mime: 'image/png';
  readonly bytes: Buffer;
}

function svgPage(index: number): string {
  const r = (index * 37) % 200;
  const g = (index * 71) % 200;
  const b = (index * 113) % 200;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">` +
    `<rect width="100%" height="100%" fill="rgb(${String(255 - r)},${String(255 - g)},${String(255 - b)})"/>` +
    `<text x="16" y="110" font-family="sans-serif" font-size="28" fill="#000">Synthetic page ${String(index + 1)}</text>` +
    `</svg>`
  );
}

/** `count` distinct PNG files named `batch-01.png`, `batch-02.png`, ... */
export async function buildBatch(count: number): Promise<BatchFile[]> {
  const sharp = apiRequire('sharp') as SharpFn;
  const files: BatchFile[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = await sharp(Buffer.from(svgPage(i)))
      .png()
      .toBuffer();
    files.push({ name: `batch-${String(i + 1).padStart(2, '0')}.png`, mime: 'image/png', bytes });
  }
  return files;
}
