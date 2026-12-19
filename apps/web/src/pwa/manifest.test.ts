// [PLT-03] [PFR-020] [NFR-024] Web app manifest and placeholder icons (T060).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APPLE_TOUCH_ICON, BACKGROUND_COLOR, THEME_COLOR, webManifest } from './manifest.ts';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

/** Reads width and height from the IHDR chunk of a PNG file. */
function pngSize(src: string): { width: number; height: number } {
  const bytes = readFileSync(path.join(publicDir, src));
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('[PLT-03] [PFR-020] [NFR-024] web app manifest', () => {
  it('[PLT-03] [PFR-020] has the installability fields (name, FR lang, standalone, /app start)', () => {
    expect(webManifest).toMatchObject({
      name: 'Truffe',
      short_name: 'Truffe',
      lang: 'fr',
      display: 'standalone',
      id: '/app',
      start_url: '/app',
      display_override: ['standalone'],
      scope: '/',
      theme_color: THEME_COLOR,
      background_color: BACKGROUND_COLOR,
    });
    expect(THEME_COLOR).toMatch(/^#[0-9a-f]{6}$/);
    expect(BACKGROUND_COLOR).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('[PLT-03] [PFR-020] lists 192 and 512 "any" icons and a 512 maskable icon', () => {
    const summary = webManifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`);
    expect(summary).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
    for (const icon of webManifest.icons) {
      expect(icon.type).toBe('image/png');
      expect(icon.src).toMatch(/^\/icons\/[\w-]+\.png$/);
    }
  });

  it('[PLT-03] [PFR-020] [NFR-024] icon files exist as PNGs with the declared sizes (incl. apple-touch 180)', () => {
    const icons = [...webManifest.icons, APPLE_TOUCH_ICON];
    for (const icon of icons) {
      const [width, height] = icon.sizes.split('x').map(Number);
      expect(pngSize(icon.src)).toEqual({ width, height });
    }
  });
});
