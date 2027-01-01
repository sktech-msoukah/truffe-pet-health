/**
 * Synthetic benchmark set generator (011 T040, CL-19) [NFR-026]. Fictitious data only, deterministic, no network.
 *
 *   npx tsx tools/ai-benchmark/make-set.ts [--out .tmp/benchmark-set] [--font <handwriting.ttf>]
 *
 * Writes >= 30 documents (PDF with pdfkit, PNG through sharp from SVG) and `ground-truth.json` (make-truth.ts).
 * Handwriting: an OFL handwriting font is NOT bundled. Pass `--font <file>` with an OFL-licensed font (for example Caveat
 * from Google Fonts, SIL OFL 1.1) to use it in the PDFs. Without it, the generator imitates handwriting with an italic
 * serif font and per-character jitter (slant, baseline, size), in PDF and PNG. No font file is committed.
 * Stamps: a tilted, semi-transparent ring with the fictitious clinic name, drawn over the page margin next to the values.
 */
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { finished } from 'node:stream/promises';

import PDFDocument from 'pdfkit';
import sharp from 'sharp';

import { outDirFromArgs, writeTruth } from './make-truth.ts';
import { buildSpecs, prng, type DocSpec } from './set-spec.ts';

const W = 420;
const H = 595;
const ROW = 40;
const TOP = 90;

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface Jitter {
  dy: number;
  rot: number;
  size: number;
}
const jitterFor = (text: string, rnd: () => number): Jitter[] =>
  Array.from(text).map(() => ({
    dy: (rnd() - 0.5) * 3,
    rot: (rnd() - 0.5) * 12,
    size: 15 + (rnd() - 0.5) * 2.5,
  }));

function rowY(i: number): number {
  return TOP + i * ROW;
}

export function renderSvg(spec: DocSpec, seed: number): string {
  const rnd = prng(seed);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(W * 2)}" height="${String(H * 2)}" viewBox="0 0 ${String(W)} ${String(H)}">`,
    `<rect width="${String(W)}" height="${String(H)}" fill="#fdfcf7"/>`,
    `<rect x="0" y="0" width="${String(W)}" height="56" fill="${spec.layout === 'passport_2' ? '#1d3f72' : '#7a1f2b'}"/>`,
    `<text x="24" y="34" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="bold" fill="#ffffff">${esc(spec.title)}</text>`,
  ];
  spec.rows.forEach((r, i) => {
    const y = rowY(i);
    parts.push(
      `<text x="24" y="${String(y)}" font-family="Arial, Helvetica, sans-serif" font-size="8" fill="#666666">${esc(r.label)}</text>`,
      `<line x1="24" y1="${String(y + 22)}" x2="${String(W - 24)}" y2="${String(y + 22)}" stroke="#bbbbbb" stroke-width="0.5"/>`,
    );
    if (r.value === '') return;
    if (r.hand) {
      const js = jitterFor(r.value, rnd);
      const dy = js.map((j) => j.dy.toFixed(2)).join(' ');
      const rot = js.map((j) => j.rot.toFixed(1)).join(' ');
      parts.push(
        `<text x="26" y="${String(y + 16)}" dy="${dy}" rotate="${rot}" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="15" fill="#1c2a6b">${esc(r.value)}</text>`,
      );
    } else {
      parts.push(
        `<text x="26" y="${String(y + 16)}" font-family="Arial, Helvetica, sans-serif" font-size="13" fill="#111111">${esc(r.value)}</text>`,
      );
    }
  });
  if (spec.stamp !== undefined) {
    const cx = W - 90;
    const cy = rowY(Math.min(spec.rows.length, 7)) + 30;
    parts.push(
      `<g transform="rotate(-14 ${String(cx)} ${String(cy)})" opacity="0.7" fill="none" stroke="#7a1fa2" stroke-width="2">`,
      `<circle cx="${String(cx)}" cy="${String(cy)}" r="52"/><circle cx="${String(cx)}" cy="${String(cy)}" r="46" stroke-width="0.8"/>`,
      `<text x="${String(cx)}" y="${String(cy + 3)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" font-weight="bold" stroke="none" fill="#7a1fa2">${esc(spec.stamp)}</text></g>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

async function renderPdf(spec: DocSpec, path: string, seed: number, font?: string): Promise<void> {
  const rnd = prng(seed);
  const doc = new PDFDocument({
    size: [W, H],
    margin: 0,
    info: { Title: spec.title, Author: 'synthetic' },
  });
  const stream = createWriteStream(path);
  doc.pipe(stream);
  doc.rect(0, 0, W, H).fill('#fdfcf7');
  doc.rect(0, 0, W, 56).fill(spec.layout === 'passport_2' ? '#1d3f72' : '#7a1f2b');
  doc
    .fillColor('#ffffff')
    .font('Helvetica-Bold')
    .fontSize(14)
    .text(spec.title, 24, 24, { lineBreak: false });
  if (font !== undefined) doc.registerFont('Hand', font);
  spec.rows.forEach((r, i) => {
    const y = rowY(i);
    doc
      .fillColor('#666666')
      .font('Helvetica')
      .fontSize(8)
      .text(r.label, 24, y - 7, { lineBreak: false });
    doc
      .moveTo(24, y + 22)
      .lineTo(W - 24, y + 22)
      .lineWidth(0.5)
      .strokeColor('#bbbbbb')
      .stroke();
    if (r.value === '') return;
    if (r.hand) {
      doc.fillColor('#1c2a6b').font(font !== undefined ? 'Hand' : 'Times-Italic');
      let x = 26;
      for (const ch of Array.from(r.value)) {
        const j = jitterFor(ch, rnd)[0] as Jitter;
        doc.fontSize(j.size);
        doc.save();
        doc.rotate(j.rot, { origin: [x, y + 8] });
        doc.text(ch, x, y + 1 + j.dy, { lineBreak: false });
        doc.restore();
        x += doc.widthOfString(ch);
      }
    } else {
      doc
        .fillColor('#111111')
        .font('Helvetica')
        .fontSize(13)
        .text(r.value, 26, y + 3, { lineBreak: false });
    }
  });
  if (spec.stamp !== undefined) {
    const cx = W - 90;
    const cy = rowY(Math.min(spec.rows.length, 7)) + 30;
    doc.save();
    doc.opacity(0.7);
    doc.rotate(-14, { origin: [cx, cy] });
    doc.lineWidth(2).strokeColor('#7a1fa2').circle(cx, cy, 52).stroke();
    doc.lineWidth(0.8).circle(cx, cy, 46).stroke();
    doc.fillColor('#7a1fa2').font('Helvetica-Bold').fontSize(9);
    const tw = doc.widthOfString(spec.stamp);
    doc.text(spec.stamp, cx - tw / 2, cy - 4, { lineBreak: false });
    doc.restore();
  }
  doc.end();
  await finished(stream);
}

export interface Coverage {
  documents: number;
  byLanguage: Record<string, number>;
  byTag: Record<string, number>;
  byFormat: Record<string, number>;
  withOwnerSection: number;
}

export function coverageOf(specs: readonly DocSpec[]): Coverage {
  const c: Coverage = {
    documents: specs.length,
    byLanguage: {},
    byTag: {},
    byFormat: {},
    withOwnerSection: 0,
  };
  for (const s of specs) {
    c.byLanguage[s.language] = (c.byLanguage[s.language] ?? 0) + 1;
    c.byFormat[s.format] = (c.byFormat[s.format] ?? 0) + 1;
    for (const t of s.tags) c.byTag[t] = (c.byTag[t] ?? 0) + 1;
    if (s.ownerStrings.length > 0) c.withOwnerSection += 1;
  }
  return c;
}

export async function makeSet(
  outDir: string,
  font?: string,
): Promise<{ specs: DocSpec[]; coverage: Coverage }> {
  await mkdir(outDir, { recursive: true });
  const specs = buildSpecs();
  for (const [i, spec] of specs.entries()) {
    const path = join(outDir, spec.file);
    if (spec.format === 'pdf') await renderPdf(spec, path, 1000 + i, font);
    else
      await sharp(Buffer.from(renderSvg(spec, 1000 + i)))
        .png()
        .toFile(path);
  }
  await writeTruth(outDir, specs);
  return { specs, coverage: coverageOf(specs) };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const fi = argv.indexOf('--font');
  const font = fi >= 0 ? argv[fi + 1] : undefined;
  const out = outDirFromArgs(argv);
  void makeSet(out, font).then(({ coverage }) => {
    console.log('set written: ' + out);
    console.log(JSON.stringify(coverage, null, 2));
  });
}
