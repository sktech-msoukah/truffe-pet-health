// Client checks of an upload action [FR-114] [FR-119] (CL-02, CL-03): the same limits as the server, before any request.
import {
  DOCUMENT_DECLARED_MIMES,
  DOCUMENT_LIMITS,
  type DocumentDeclaredMime,
} from '@truffe-pet-health/shared/documents/limits';

export type FileIssue = 'empty_file' | 'file_too_large' | 'unsupported_format';

const EXTENSION_MIMES: Record<string, DocumentDeclaredMime> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
};

/** Declared type of a file: the browser type, else inferred from the extension (HEIC/HEIF have no browser type). */
export function declaredMime(file: Pick<File, 'name' | 'type'>): DocumentDeclaredMime | null {
  const type = file.type.toLowerCase();
  if ((DOCUMENT_DECLARED_MIMES as readonly string[]).includes(type)) {
    return type as DocumentDeclaredMime;
  }
  if (type !== '' && type !== 'application/octet-stream') return null;
  const dot = file.name.lastIndexOf('.');
  const extension = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase();
  return EXTENSION_MIMES[extension] ?? null;
}

export type FileCheck = { ok: true; mime: DocumentDeclaredMime } | { ok: false; issue: FileIssue };

/** Order of the server checks: empty, too large (type is checked for real after the scan, CL-06). */
export function checkFile(file: Pick<File, 'name' | 'type' | 'size'>): FileCheck {
  if (file.size < DOCUMENT_LIMITS.minFileBytes) return { ok: false, issue: 'empty_file' };
  if (file.size > DOCUMENT_LIMITS.maxFileBytes) return { ok: false, issue: 'file_too_large' };
  const mime = declaredMime(file);
  return mime ? { ok: true, mime } : { ok: false, issue: 'unsupported_format' };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** Proposed title: the file name without its extension, no control character, at most 120 characters. */
export function titleFromFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base.replace(CONTROL, ' ').trim().slice(0, DOCUMENT_LIMITS.titleMax);
}

/** Bytes in "MB" as the spec writes them: 1 MB = 1,048,576 bytes (10 MB = 10,485,760; 500 MB = 524,288,000). */
export const bytesToMegabytes = (bytes: number): number => bytes / 1_048_576;
