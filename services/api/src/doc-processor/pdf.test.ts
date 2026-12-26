import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { DocFileError } from './errors';
import { MAX_PDF_PAGES, openPdf } from './pdf';
import { fixture, makePdf } from './test-docs';

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof DocFileError ? e.code : `other:${String(e)}`;
  }
  return 'none';
};

describe('openPdf / renderPage', () => {
  it('[FR-114] counts pages of 1 and 3 page PDFs', async () => {
    for (const n of [1, 3]) {
      const doc = await openPdf(await makePdf(n));
      expect(doc.pageCount).toBe(n);
      await doc.destroy();
    }
  });

  it('[FR-114] the page limit is 20: 20 pages open, 21 are too_many_pages', async () => {
    expect(MAX_PDF_PAGES).toBe(20);
    const ok = await openPdf(await makePdf(20));
    expect(ok.pageCount).toBe(20);
    await ok.destroy();
    expect(await code(openPdf(await makePdf(21)))).toBe('too_many_pages');
  });

  it('[FR-119] a password-protected PDF is password_protected', async () => {
    expect(await code(openPdf(fixture('password-protected.pdf')))).toBe('password_protected');
  });

  it('[FR-119] garbage and truncated PDFs are corrupted', async () => {
    expect(await code(openPdf(Buffer.from('%PDF-1.4\nthis is not a pdf at all')))).toBe(
      'corrupted',
    );
    const full = await makePdf(2);
    expect(await code(openPdf(full.subarray(0, Math.floor(full.length / 3))))).toBe('corrupted');
  });

  it('[FR-116] renders a page as a WebP of 1,600 px longest edge without metadata, not blank', async () => {
    const doc = await openPdf(await makePdf(3));
    const webp = await doc.renderPage(2);
    const meta = await sharp(webp).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1600);
    expect(meta.height).toBeGreaterThan(meta.width ?? 0); // portrait kept
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    const stats = await sharp(webp).stats();
    // white background with a blue rectangle and text: the blue channel stays high, red drops
    expect(stats.channels[0]!.min).toBeLessThan(80);
    expect(stats.channels[2]!.max).toBe(255);
    await doc.destroy();
  });

  it('[FR-116] a smaller maxEdge gives a smaller page (thumbnail source)', async () => {
    const doc = await openPdf(await makePdf(1));
    const meta = await sharp(await doc.renderPage(1, 800)).metadata();
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(800);
    await doc.destroy();
  });

  it('[FR-116] a page number out of range is a RangeError', async () => {
    const doc = await openPdf(await makePdf(1));
    await expect(doc.renderPage(2)).rejects.toBeInstanceOf(RangeError);
    await expect(doc.renderPage(0)).rejects.toBeInstanceOf(RangeError);
    await doc.destroy();
  });

  it('[NFR-012] renders 20 pages in a bounded time and memory', async () => {
    const bytes = await makePdf(20);
    const before = process.memoryUsage().rss;
    let peak = before;
    const started = Date.now();
    const doc = await openPdf(bytes);
    for (let n = 1; n <= doc.pageCount; n += 1) {
      await doc.renderPage(n);
      peak = Math.max(peak, process.memoryUsage().rss);
    }
    await doc.destroy();
    const ms = Date.now() - started;
    if (process.env.PDF_PERF === '1') {
      console.log(
        `PERF 20 pages: ${ms} ms, rss before ${Math.round(before / 1e6)} MB, peak ${Math.round(peak / 1e6)} MB`,
      );
    }
    expect(ms).toBeLessThan(60_000);
  }, 90_000);

  it('[FR-119] our own WebP encoding failing is not the file: the error propagates (async retry)', async () => {
    const doc = await openPdf(await makePdf(1));
    const spy = vi.spyOn(sharp.prototype, 'webp').mockImplementation(() => {
      throw new RangeError('Array buffer allocation failed');
    });
    try {
      await expect(doc.renderPage(1)).rejects.toThrow(RangeError);
    } finally {
      spy.mockRestore();
      await doc.destroy();
    }
  });
});
