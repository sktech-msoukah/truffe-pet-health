// Download file names (CL-07): sanitised title + extension, encoded per RFC 5987 [FR-116] [NFR-009].
// This module must not import ../model/keys.ts (keys.ts imports it).

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

export const MAX_DOWNLOAD_TITLE_CHARS = 100;

/** Extension from the stored type (HEIC is stored as JPEG, so it never appears here). Unknown type: `bin`. */
export function extensionForMime(mime: string): string {
  return EXT_BY_MIME[mime] ?? 'bin';
}

/** Removes control characters, quotes, `/` and `\`, collapses spaces, trims, caps at 100 characters. */
export function sanitiseDownloadTitle(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f"'`/\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const capped = Array.from(cleaned).slice(0, MAX_DOWNLOAD_TITLE_CHARS).join('').trim();
  return capped.length > 0 ? capped : 'document';
}

/** `<sanitised title>.<ext>` */
export function downloadFileName(title: string, mime: string): string {
  return `${sanitiseDownloadTitle(title)}.${extensionForMime(mime)}`;
}

/** RFC 5987 `value-chars` encoding (attr-char stays, everything else is percent-encoded UTF-8). */
export function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** `Content-Disposition` value for the download route: `attachment; filename*=UTF-8''<name>`. */
export function contentDispositionAttachment(title: string, mime: string): string {
  return `attachment; filename*=UTF-8''${encodeRfc5987(downloadFileName(title, mime))}`;
}
