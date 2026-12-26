import { describe, expect, it } from 'vitest';
import {
  contentDispositionAttachment,
  downloadFileName,
  encodeRfc5987,
  extensionForMime,
  sanitiseDownloadTitle,
} from './filename.ts';

describe('download file name', () => {
  it('[FR-116] removes control characters, quotes, slashes and backslashes', () => {
    expect(sanitiseDownloadTitle('a"b/c\\d\u0000e\n f\'g')).toBe('abcde fg');
  });
  it('[FR-116] caps at 100 characters (code points) and falls back to "document"', () => {
    expect(Array.from(sanitiseDownloadTitle('é'.repeat(300))).length).toBe(100);
    expect(sanitiseDownloadTitle('"/\\')).toBe('document');
  });
  it('[FR-116] extension comes from the stored type', () => {
    expect(extensionForMime('application/pdf')).toBe('pdf');
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('image/webp')).toBe('webp');
    expect(downloadFileName('Passeport', 'application/pdf')).toBe('Passeport.pdf');
  });
  it('[FR-116] Content-Disposition is an attachment with an RFC 5987 name', () => {
    expect(contentDispositionAttachment("Attestation d'assurance é", 'image/jpeg')).toBe(
      "attachment; filename*=UTF-8''Attestation%20dassurance%20%C3%A9.jpg",
    );
    expect(encodeRfc5987("a'b(c)*")).toBe('a%27b%28c%29%2A');
  });
  it('[FR-116] cannot inject header characters', () => {
    const v = contentDispositionAttachment('x\r\nSet-Cookie: a=b', 'application/pdf');
    expect(v).not.toMatch(/[\r\n]/);
  });
});
