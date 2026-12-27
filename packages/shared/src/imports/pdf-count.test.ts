import { describe, expect, it } from 'vitest';
import { PDF_SCAN_WINDOW_BYTES, countPdfPagesEstimate } from './pdf-count.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function pdfWithTree(pages: number): string {
  let out = '%PDF-1.4\n';
  out += `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  out += `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count ${pages} >>\nendobj\n`;
  out += `3 0 obj\n<< /Type /Pages /Parent 2 0 R /Kids [] /Count ${Math.max(1, pages - 1)} >>\nendobj\n`;
  return out;
}

describe('[FR-123] PDF page estimate (D25)', () => {
  it('[FR-123] a 21-page PDF tree gives 21 (the root, not the inner node)', () => {
    expect(countPdfPagesEstimate(enc(pdfWithTree(21)))).toBe(21);
  });
  it('[FR-123] no /Count gives unknown', () => {
    expect(countPdfPagesEstimate(enc('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'))).toBe(
      'unknown',
    );
    expect(countPdfPagesEstimate(new Uint8Array())).toBe('unknown');
  });
  it('[FR-123] a /Pages object without /Parent is the root even when listed last', () => {
    const inner = '3 0 obj\n<< /Type /Pages /Parent 2 0 R /Count 5 >>\nendobj\n';
    const root = '2 0 obj\n<< /Type /Pages /Count 7 >>\nendobj\n';
    expect(countPdfPagesEstimate(enc(inner + root))).toBe(7);
  });
  it('[FR-123] with only child nodes the largest count is used', () => {
    expect(
      countPdfPagesEstimate(enc('3 0 obj\n<< /Type /Pages /Parent 2 0 R /Count 5 >>\nendobj\n')),
    ).toBe(5);
  });
  it('[FR-123] a zero count is unknown', () => {
    expect(countPdfPagesEstimate(enc('2 0 obj\n<< /Type /Pages /Count 0 >>\nendobj\n'))).toBe(
      'unknown',
    );
  });
  it('[FR-123] large files are scanned at both ends only', () => {
    const filler = new Uint8Array(PDF_SCAN_WINDOW_BYTES + 10).fill(32);
    const head = enc(pdfWithTree(4));
    const tail = enc('2 0 obj\n<< /Type /Pages /Count 9 >>\nendobj\n');
    const buf = new Uint8Array(head.length + filler.length * 2 + tail.length);
    buf.set(head, 0);
    buf.set(filler, head.length);
    buf.set(filler, head.length + filler.length);
    buf.set(tail, head.length + filler.length * 2);
    expect(countPdfPagesEstimate(buf)).toBe(9);
    // a tree hidden in the middle is not seen
    const mid = enc('2 0 obj\n<< /Type /Pages /Count 3 >>\nendobj\n');
    const buf2 = new Uint8Array(filler.length * 3).fill(32);
    buf2.set(mid, filler.length + 100);
    expect(countPdfPagesEstimate(buf2)).toBe('unknown');
  });
});
