import { createRequire } from 'node:module';
import path from 'node:path';
import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { DocFileError, isMemoryFault } from './errors.ts';

/**
 * PDF rendering for the vault viewer (plan D4, R-1, R-2; FR-116, FR-119): `pdfjs-dist` legacy build,
 * pages drawn with `@napi-rs/canvas`, re-encoded by `sharp` as WebP. No AWS access, no browser PDF engine.
 *
 * Hardening (R-2): scripting is never enabled (v6 has no `isEvalSupported` switch: it never evaluates
 * generated code, the option is still passed as `false`), XFA off, no worker thread (fake worker in the
 * same process), no network (`url` is never used, only bytes), fonts/CMaps/ICC/wasm read from the
 * installed package directory.
 *
 * Deployment (T022): `pdfjs-dist` and `@napi-rs/canvas` are `nodeModules` of the function (externals with
 * the linux-arm64 binary), not bundled by esbuild: pdfjs loads its worker, fonts and wasm by path and
 * `@napi-rs/canvas` is a native addon.
 */

export const MAX_PDF_PAGES = 20;
export const PAGE_MAX_EDGE = 1600;
const WEBP_QUALITY = 80;

type PdfJs = typeof PdfJsModule;

let pdfjsPromise: Promise<PdfJs> | undefined;
let assets: { fonts: string; cmaps: string; icc: string; wasm: string } | undefined;

function assetDirs() {
  if (!assets) {
    const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
    // pdfjs concatenates `<dir>/<file>`: the trailing slash is required.
    const dir = (name: string) => `${root.split(path.sep).join('/')}/${name}/`;
    assets = {
      fonts: dir('standard_fonts'),
      cmaps: dir('cmaps'),
      icc: dir('iccs'),
      wasm: dir('wasm'),
    };
  }
  return assets;
}

function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

export interface PdfDocument {
  pageCount: number;
  /** One page as WebP q80 (white background, longest edge = `maxEdge`, default 1,600 px). `page` is 1-based. */
  renderPage(page: number, maxEdge?: number): Promise<Buffer>;
  destroy(): Promise<void>;
}

/**
 * @throws DocFileError `password_protected`, `corrupted`, `too_many_pages` (> 20).
 */
export async function openPdf(bytes: Uint8Array): Promise<PdfDocument> {
  const pdfjs = await loadPdfJs();
  const { createCanvas } = await import('@napi-rs/canvas');
  const dirs = assetDirs();

  // pdfjs takes ownership of the array (it may detach it): always hand it a copy.
  const params = {
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    enableXfa: false,
    useWorkerFetch: false,
    standardFontDataUrl: dirs.fonts,
    cMapUrl: dirs.cmaps,
    cMapPacked: true,
    iccUrl: dirs.icc,
    wasmUrl: dirs.wasm,
    maxImageSize: 50_000_000,
    verbosity: 0,
  };
  const task = pdfjs.getDocument(params);
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => undefined);
    if ((err as { name?: string }).name === 'PasswordException') {
      throw new DocFileError('password_protected');
    }
    throw new DocFileError('corrupted');
  }
  if (doc.numPages < 1) {
    await task.destroy();
    throw new DocFileError('corrupted');
  }
  if (doc.numPages > MAX_PDF_PAGES) {
    await task.destroy();
    throw new DocFileError('too_many_pages');
  }

  return {
    pageCount: doc.numPages,
    async renderPage(pageNumber, maxEdge = PAGE_MAX_EDGE) {
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
        throw new RangeError('page out of range');
      }
      // Only the steps that interpret the user's bytes (page tree, content stream) map to `corrupted`. Our own canvas
      // and WebP encoding, and memory pressure, are infrastructure faults: they propagate (async retry).
      const fileFault = (err: unknown): unknown =>
        isMemoryFault(err) ? err : new DocFileError('corrupted');
      let page: Awaited<ReturnType<typeof doc.getPage>>;
      let viewport: ReturnType<typeof page.getViewport>;
      try {
        page = await doc.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const scale = maxEdge / Math.max(base.width, base.height);
        viewport = page.getViewport({ scale });
      } catch (err) {
        throw fileFault(err);
      }
      const canvas = createCanvas(
        Math.max(1, Math.round(viewport.width)),
        Math.max(1, Math.round(viewport.height)),
      );
      try {
        await page.render({
          // @napi-rs/canvas is a DOM-compatible canvas; the DOM lib is not loaded in this package.
          canvas: canvas as never,
          viewport,
          background: '#ffffff',
        }).promise;
      } catch (err) {
        throw fileFault(err);
      }
      const png = canvas.toBuffer('image/png');
      page.cleanup();
      return sharp(png).webp({ quality: WEBP_QUALITY }).toBuffer();
    },
    async destroy() {
      await task.destroy();
    },
  };
}
