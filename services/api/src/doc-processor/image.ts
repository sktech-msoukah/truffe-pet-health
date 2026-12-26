import { fileTypeFromBuffer } from 'file-type';
import decodeHeic from 'heic-decode';
import sharp from 'sharp';
import { isMemoryFault } from './errors.ts';

/**
 * Pure image pipeline (plan D5/D6, CL-13): sniff, decode, orient, crop, re-encode.
 * No AWS access. No metadata is ever kept: sharp drops EXIF/GPS/ICC unless asked
 * (`withMetadata`/`keepExif` are deliberately never called), and HEIC goes through raw RGBA.
 *
 * Deployment note (T030): the Lambda is arm64 Linux. Bundle sharp with the
 * `@img/sharp-linux-arm64` and `@img/sharp-libvips-linux-arm64` binaries (install with
 * `--os=linux --cpu=arm64` or `npm install --cpu=arm64 --os=linux sharp`), external in esbuild.
 */

export const MAX_INPUT_PIXELS = 50_000_000;
export const SOURCE_MAX_EDGE = 2048;
export const DISPLAY_SIZE = 640;
export const THUMB_SIZE = 192;

const ACCEPTED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);
const HEIC_MIMES = new Set(['image/heic', 'image/heif']);

export type ImageErrorCode = 'unsupported_type' | 'too_many_pixels' | 'decode_failed';

export class ImageError extends Error {
  constructor(
    readonly code: ImageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ImageError';
  }
}

/** `left` of the image width, `top` of the image height, `size` of the shorter side (after auto-orientation). */
export interface Crop {
  left: number;
  top: number;
  size: number;
}

export interface Decoded {
  /** Raw RGBA, auto-oriented, sRGB, no metadata. */
  data: Buffer;
  width: number;
  height: number;
}

export interface Renditions {
  source: Buffer;
  display: Buffer;
  thumb: Buffer;
}

export interface SniffResult {
  mime: string;
  heic: boolean;
}

/** Content sniffing by magic bytes (never the extension or declared type). Returns null when not accepted. */
export async function sniffImage(buffer: Buffer): Promise<SniffResult | null> {
  const t = await fileTypeFromBuffer(buffer);
  if (!t || !ACCEPTED_MIMES.has(t.mime)) return null;
  return { mime: t.mime, heic: HEIC_MIMES.has(t.mime) };
}

interface Box {
  type: string;
  start: number; // first content byte
  end: number;
}

/** Child boxes of an ISO-BMFF range. Stops at the first malformed header (bounds-checked, never throws). */
function childBoxes(buffer: Buffer, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      const big = buffer.readBigUInt64BE(at + 8);
      if (big > BigInt(to - at)) break;
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) break;
    boxes.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

/** Largest `ispe` (image spatial extents) in `meta/iprp/ipco`, read by walking the box tree: header-only check. */
export function heicDimensions(buffer: Buffer): { width: number; height: number } | null {
  let best: { width: number; height: number } | null = null;
  for (const meta of childBoxes(buffer, 0, buffer.length).filter((b) => b.type === 'meta')) {
    // `meta` is a full box: 4 bytes of version and flags before its children.
    for (const iprp of childBoxes(buffer, meta.start + 4, meta.end).filter(
      (b) => b.type === 'iprp',
    )) {
      for (const ipco of childBoxes(buffer, iprp.start, iprp.end).filter(
        (b) => b.type === 'ipco',
      )) {
        for (const ispe of childBoxes(buffer, ipco.start, ipco.end).filter(
          (b) => b.type === 'ispe',
        )) {
          if (ispe.end - ispe.start < 12) continue; // version/flags + width + height
          const width = buffer.readUInt32BE(ispe.start + 4);
          const height = buffer.readUInt32BE(ispe.start + 8);
          if (!best || width * height > best.width * best.height) best = { width, height };
        }
      }
    }
  }
  return best;
}

function assertPixels(width: number, height: number): void {
  if (!(width > 0) || !(height > 0) || width * height > MAX_INPUT_PIXELS) {
    throw new ImageError('too_many_pixels', 'image dimensions exceed the limit');
  }
}

/** Sniff, check dimensions BEFORE decoding, then decode to oriented raw RGBA. */
export async function decode(buffer: Buffer): Promise<Decoded> {
  const sniffed = await sniffImage(buffer);
  if (!sniffed) throw new ImageError('unsupported_type', 'unsupported image type');
  try {
    if (sniffed.heic) {
      const dims = heicDimensions(buffer);
      if (!dims) throw new ImageError('decode_failed', 'cannot read image dimensions');
      assertPixels(dims.width, dims.height);
      // libheif applies the container rotation/mirroring transforms itself.
      const img = await decodeHeic({ buffer });
      assertPixels(img.width, img.height);
      return {
        data: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength),
        width: img.width,
        height: img.height,
      };
    }
    const meta = await sharp(buffer, { limitInputPixels: false }).metadata(); // header only
    assertPixels(meta.width ?? 0, meta.height ?? 0);
    const { data, info } = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .toColorspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    if (isMemoryFault(e)) throw e; // infrastructure fault: not the file's fault (async retry)
    // sharp's own pixel limit (a header that understated the size) is a size problem, not a corrupt file
    if (e instanceof Error && /exceeds pixel limit/i.test(e.message)) {
      throw new ImageError('too_many_pixels', 'image dimensions exceed the limit');
    }
    throw new ImageError('decode_failed', 'image could not be decoded');
  }
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Crop rectangle in pixels. Absent or non-finite crop gives a centred square. Fractions are clamped to the image. */
export function cropRect(
  width: number,
  height: number,
  crop?: Crop,
): { left: number; top: number; side: number } {
  const shorter = Math.min(width, height);
  const valid = crop && [crop.left, crop.top, crop.size].every(Number.isFinite);
  const size = valid ? clamp(crop.size, 1 / shorter, 1) : 1;
  const side = Math.max(1, Math.round(size * shorter));
  const left = valid ? Math.round(clamp(crop.left, 0, 1) * width) : Math.round((width - side) / 2);
  const top = valid ? Math.round(clamp(crop.top, 0, 1) * height) : Math.round((height - side) / 2);
  return {
    left: clamp(left, 0, width - side),
    top: clamp(top, 0, height - side),
    side,
  };
}

/** Sanitised renditions, all WebP without metadata: `source` (uncropped, longest edge ≤ 2048), `display` 640 and `thumb` 192 (square crops). */
export async function renderPhoto(decoded: Decoded, crop?: Crop): Promise<Renditions> {
  const { data, width, height } = decoded;
  const raw = { raw: { width, height, channels: 4 as const } };
  const rect = cropRect(width, height, crop);

  const source = await sharp(data, raw)
    .resize({
      width: SOURCE_MAX_EDGE,
      height: SOURCE_MAX_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 85 })
    .toBuffer();

  const square = (edge: number, quality: number) =>
    sharp(data, raw)
      .extract({ left: rect.left, top: rect.top, width: rect.side, height: rect.side })
      .resize({ width: edge, height: edge, fit: 'fill', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();

  const [display, thumb] = await Promise.all([square(DISPLAY_SIZE, 82), square(THUMB_SIZE, 80)]);
  return { source, display, thumb };
}
