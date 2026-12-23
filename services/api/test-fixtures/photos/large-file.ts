import { randomBytes } from 'node:crypto';

/** Size of the "too large" upload fixture (11 MB, above the 10 MB limit). Never committed. */
export const LARGE_FILE_BYTES = 11 * 1024 * 1024;

/**
 * Builds an 11 MB buffer at test time: a valid PNG signature followed by random bytes.
 * Pass `path` to also write it to disk (use a temp dir, never this folder).
 */
export function makeLargeFile(bytes: number = LARGE_FILE_BYTES): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, randomBytes(bytes - sig.length)]);
}
