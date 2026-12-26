import { fileTypeFromBuffer } from 'file-type';
import { DocFileError } from './errors.ts';

/** Vault content sniffing (FR-119, CL-05): the real type comes from the first bytes, never from the name or declared type. */

export type DocKind = 'pdf' | 'image';

export interface SniffedDocument {
  kind: DocKind;
  /** Real MIME type (`image/heic` and `image/heif` are kept apart). */
  mime: string;
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

/** file-type only needs the first bytes; 4 KB is enough for every accepted format. */
const HEAD_BYTES = 4100;

/**
 * Accepted: JPEG, PNG, WebP, HEIC/HEIF, PDF.
 * @throws DocFileError `empty_file` (0 bytes) or `unsupported_format` (anything else, including docx/zip renamed `.pdf`).
 */
export async function sniffDocument(bytes: Uint8Array): Promise<SniffedDocument> {
  if (bytes.length === 0) throw new DocFileError('empty_file');
  const type = await fileTypeFromBuffer(bytes.subarray(0, HEAD_BYTES));
  if (!type) throw new DocFileError('unsupported_format');
  if (type.mime === 'application/pdf') return { kind: 'pdf', mime: type.mime };
  if (IMAGE_MIMES.has(type.mime)) return { kind: 'image', mime: type.mime };
  throw new DocFileError('unsupported_format');
}
