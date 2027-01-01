// Web Share API with files for the summary PDF [FR-180] (CL-09). Feature-detected: no "Share" button when unsupported.

export type ShareOutcome = 'shared' | 'cancelled' | 'failed';

export function summaryFile(blob: Blob, fileName: string): File {
  return new File([blob], fileName, { type: 'application/pdf' });
}

/** True only when the browser can share this file (navigator.canShare({ files })). */
export function canShareFile(file: File): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * Must be called synchronously from the click handler (user activation). A dismissed share sheet
 * (`AbortError`) is not an error.
 */
export async function shareFile(file: File, title: string): Promise<ShareOutcome> {
  try {
    await navigator.share({ files: [file], title });
    return 'shared';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    if (error instanceof Error && error.name === 'AbortError') return 'cancelled';
    return 'failed';
  }
}
