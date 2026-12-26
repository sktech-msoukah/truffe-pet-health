import sharp from 'sharp';
import { decode, ImageError, MAX_INPUT_PIXELS, sniffImage, type Decoded } from './image.ts';
import { DocFileError } from './errors.ts';

/**
 * Vault image pipeline (FR-114, FR-116, NFR-021). Pure, no AWS. sharp never keeps EXIF, XMP, ICC or GPS unless
 * asked (`withMetadata`/`keepExif` are deliberately never called), and decoding goes through auto-oriented raw RGBA
 * (reuse of `image.ts`: HEIC via `heic-decode`, 50 MP limit checked on the header before decoding).
 */

export const PAGE_IMAGE_EDGE = 2048;
export const THUMB_EDGE = 256;
export { MAX_INPUT_PIXELS };

export interface SanitisedImage {
  /** Re-encoded original without metadata, oriented: same format, HEIC/HEIF becomes JPEG q90. */
  original: Buffer;
  /** MIME type of `original`. */
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
  width: number;
  height: number;
  /** Page 1: WebP q80, longest edge <= 2,048 px. */
  page: Buffer;
  /** Thumbnail: WebP q75, longest edge <= 256 px. */
  thumb: Buffer;
}

async function decodeOrThrow(bytes: Buffer): Promise<{ decoded: Decoded; mime: string }> {
  const sniffed = await sniffImage(bytes);
  if (!sniffed) throw new DocFileError('unsupported_format');
  try {
    return { decoded: await decode(bytes), mime: sniffed.mime };
  } catch (err) {
    if (err instanceof ImageError) {
      throw new DocFileError(err.code === 'too_many_pixels' ? 'image_too_large' : 'corrupted');
    }
    throw err; // memory pressure or another infrastructure fault: the async retry decides
  }
}

const rawOf = (d: Decoded) => ({ raw: { width: d.width, height: d.height, channels: 4 as const } });

/** WebP longest-edge rendition of a raw RGBA image. */
const webpEdge = (d: Decoded, edge: number, quality: number): Promise<Buffer> =>
  sharp(d.data, rawOf(d))
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .webp({ quality })
    .toBuffer();

/** Thumbnail (256 px) of any rendered page image (also used for PDF page 1). */
export function thumbnailOf(image: Buffer): Promise<Buffer> {
  return sharp(image)
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 75 })
    .toBuffer();
}

/**
 * @throws DocFileError `unsupported_format`, `image_too_large` (> 50 MP), `corrupted`.
 */
export async function sanitiseImage(bytes: Buffer): Promise<SanitisedImage> {
  const { decoded, mime } = await decodeOrThrow(bytes);
  const src = sharp(decoded.data, rawOf(decoded));
  let original: Buffer;
  let outMime: SanitisedImage['mime'];
  let extension: SanitisedImage['extension'];
  // From here on sharp only sees our own raw RGBA: a failure is an infrastructure fault (rethrown, async retry).
  if (mime === 'image/png') {
    original = await src.png({ compressionLevel: 9 }).toBuffer();
    outMime = 'image/png';
    extension = 'png';
  } else if (mime === 'image/webp') {
    original = await src.webp({ quality: 90 }).toBuffer();
    outMime = 'image/webp';
    extension = 'webp';
  } else {
    // JPEG, and HEIC/HEIF converted to JPEG (browsers cannot show HEIC). No alpha in JPEG.
    original = await src.flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
    outMime = 'image/jpeg';
    extension = 'jpg';
  }
  const [page, thumb] = await Promise.all([
    webpEdge(decoded, PAGE_IMAGE_EDGE, 80),
    webpEdge(decoded, THUMB_EDGE, 75),
  ]);
  return {
    original,
    mime: outMime,
    extension,
    width: decoded.width,
    height: decoded.height,
    page,
    thumb,
  };
}
