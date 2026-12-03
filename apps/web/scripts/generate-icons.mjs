#!/usr/bin/env node
// Placeholder PWA icons [PLT-03] [PFR-020] (T060): a plain truffle-brown square with a
// light "T". Hand-built PNG bytes (node:zlib only, no dependency, deterministic output).
// Usage: node apps/web/scripts/generate-icons.mjs
// Outputs apps/web/public/icons/*.png; commit the PNGs. Replace with real artwork later
// (same file names and sizes, see src/pwa/manifest.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

/** Keep in sync with THEME_COLOR / BACKGROUND_COLOR in src/pwa/manifest.ts. */
const BACKGROUND = [0x6b, 0x42, 0x26]; // #6b4226
const GLYPH = [0xfd, 0xf8, 0xf3]; // #fdf8f3

/**
 * Icons to generate. `glyph` is the side of the "T" box as a fraction of the icon size.
 * Maskable: the glyph box (0.4) has a half-diagonal of about 0.28, inside the 0.4 radius
 * safe zone of the maskable icon spec.
 */
const ICONS = [
  { file: 'icon-192.png', size: 192, glyph: 0.6 },
  { file: 'icon-512.png', size: 512, glyph: 0.6 },
  { file: 'icon-maskable-512.png', size: 512, glyph: 0.4 },
  { file: 'apple-touch-icon-180.png', size: 180, glyph: 0.6 },
];

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData) >>> 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function isGlyph(x, y, size, glyph) {
  const box = size * glyph;
  const x0 = (size - box) / 2;
  const y0 = (size - box) / 2;
  const u = (x + 0.5 - x0) / box;
  const v = (y + 0.5 - y0) / box;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const crossbar = v <= 0.22;
  const stem = u >= 0.39 && u <= 0.61;
  return crossbar || stem;
}

function png(size, glyph) {
  const rowLength = 1 + size * 3; // filter byte + RGB
  const raw = Buffer.alloc(rowLength * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * rowLength;
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x += 1) {
      const colour = isGlyph(x, y, size, glyph) ? GLYPH : BACKGROUND;
      raw.set(colour, row + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour (RGB)
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const icon of ICONS) {
  const target = path.join(outDir, icon.file);
  writeFileSync(target, png(icon.size, icon.glyph));
  console.log(`wrote ${path.relative(process.cwd(), target)} (${icon.size}x${icon.size})`);
}
