// Browser-side PDF page estimate of 007 (D25, CL-02): a bounded byte scan of the page tree, no PDF engine.
// The server decides after preparation when the estimate is `unknown` (encrypted or compressed object streams).

export type PdfPageEstimate = number | 'unknown';

/** Bytes scanned at each end of a large file. */
export const PDF_SCAN_WINDOW_BYTES = 1_048_576;

const decoder = new TextDecoder('latin1');

function scanObjects(text: string): { count: number; hasParent: boolean }[] {
  const found: { count: number; hasParent: boolean }[] = [];
  const objects = text.split(/\bendobj\b/);
  for (const body of objects) {
    if (!/\/Type\s*\/Pages\b/.test(body)) continue;
    const m = /\/Count\s+(\d{1,6})\b/.exec(body);
    if (m === null) continue;
    found.push({ count: Number(m[1]), hasParent: /\/Parent\b/.test(body) });
  }
  return found;
}

/**
 * Estimates the page count of a PDF from the `/Count` of its page-tree root (the `/Type /Pages` object without a
 * `/Parent`). Only the first and last 1 MB are scanned. Returns `'unknown'` when no `/Count` is found.
 */
export function countPdfPagesEstimate(bytes: Uint8Array): PdfPageEstimate {
  const w = PDF_SCAN_WINDOW_BYTES;
  const parts =
    bytes.length <= 2 * w ? [bytes] : [bytes.subarray(0, w), bytes.subarray(bytes.length - w)];
  const found = parts.flatMap((p) => scanObjects(decoder.decode(p)));
  if (found.length === 0) return 'unknown';
  const roots = found.filter((f) => !f.hasParent);
  const pool = roots.length > 0 ? roots : found;
  const best = Math.max(...pool.map((f) => f.count));
  return best >= 1 ? best : 'unknown';
}
