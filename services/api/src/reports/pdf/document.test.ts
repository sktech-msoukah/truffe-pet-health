// [T011] [US-059] [FR-177] [FR-178] [FR-179] [NFR-022]: the rendered PDF, parsed with pdfjs-dist.
// Red until T012 (`../model.ts`) and T013 (`./document.ts`: `renderSummaryPdf`) exist.
import { beforeAll, describe, expect, it } from 'vitest';
import { resources } from '@truffe-pet-health/shared/i18n';
import { SUMMARY_SECTIONS, type SummaryRequest } from '@truffe-pet-health/shared/api/reports';
import type * as PdfJs from 'pdfjs-dist/legacy/build/pdf.mjs';

import { buildSummaryModel, type SummaryModel } from '../model.ts';
import { renderSummaryPdf } from './document.ts';
import {
  NOW,
  OWNER_NAME,
  OWNER_PHONE,
  PROPOSAL_PRODUCT,
  fullData,
  BEL,
  RLO,
  hasHostileChars,
  hostileData,
  manyVisitsData,
} from '../fixtures/summary-data.ts';

// Value of SUMMARY_LIMITS.maxPdfBytes (the shared package has no `./reports/*` export yet).
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const ALL = [...SUMMARY_SECTIONS];

let pdfjs: typeof PdfJs;
beforeAll(async () => {
  pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
}, 60_000); // heavy import on a loaded runner

function model(
  data = fullData(),
  request: Partial<SummaryRequest> = {},
  language: 'fr' | 'en' = 'en',
): SummaryModel {
  return buildSummaryModel(data, { language, sections: ALL, ...request }, { now: NOW });
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

interface Parsed {
  bytes: Uint8Array;
  raw: string;
  pages: string[];
  text: string;
  roles: Set<string>;
  title: string | undefined;
}

interface StructNode {
  role?: string;
  children?: StructNode[];
}

function collectRoles(node: StructNode | null | undefined, into: Set<string>): void {
  if (!node) return;
  if (node.role) into.add(node.role);
  for (const c of node.children ?? []) collectRoles(c, into);
}

async function parse(m: SummaryModel): Promise<Parsed> {
  const bytes = await renderSummaryPdf(m);
  // pdfjs-dist 6 no longer has `isEvalSupported` (no eval path left); the loading task owns `destroy()`.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  const doc = await task.promise;
  const pages: string[] = [];
  const roles = new Set<string>();
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(squash(content.items.map((it) => ('str' in it ? it.str : '')).join(' ')));
    collectRoles((await page.getStructTree()) as StructNode | null, roles);
  }
  const meta = await doc.getMetadata();
  const info = meta.info as { Title?: string };
  const out: Parsed = {
    bytes: new Uint8Array(bytes),
    raw: Buffer.from(bytes).toString('latin1'),
    pages,
    text: pages.join(' '),
    roles,
    title: info.Title,
  };
  await task.destroy();
  return out;
}

describe('renderSummaryPdf: content [US-059]', () => {
  let en: Parsed;
  beforeAll(async () => {
    en = await parse(model());
  }, 60_000);

  it('is a PDF under the 4 MB guard', () => {
    expect(Buffer.from(en.bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    expect(en.bytes.byteLength).toBeLessThan(MAX_PDF_BYTES);
  });

  it('prints the sections in the FR-177 order [FR-177]', () => {
    const positions = SUMMARY_SECTIONS.map((id) =>
      en.text.indexOf(resources.en.reports.sections[id]),
    );
    for (const p of positions) expect(p).toBeGreaterThan(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('prints the header title, generation date with zone, and the identification values', () => {
    expect(en.text).toContain('Health summary: Rex');
    expect(en.text).toContain('10:04');
    expect(en.text).toContain('Europe/Paris');
    for (const v of ['Border Collie', '250269604000001', 'FR-PASS-0042']) {
      expect(en.text).toContain(v);
    }
  });

  it('prints DISC-5 after the courses and before the next section [FR-177]', () => {
    const disc5 = squash(resources.en.reports.pdf.disc5);
    const at = en.text.indexOf(disc5);
    expect(at).toBeGreaterThan(en.text.indexOf('Metacam 1.5 mg/ml'));
    expect(at).toBeLessThan(en.text.lastIndexOf(resources.en.reports.sections.vaccinations));
    expect(en.text.split(disc5)).toHaveLength(2);
  });

  it('prints every cell of the listed rows', () => {
    for (const v of [
      'Rabisin',
      'Nobivac DHP',
      'LOT-RAB-77',
      'Bravecto',
      'Annual check-up',
      'Chicken allergy',
      'Urgences Vétérinaires 24h',
    ]) {
      expect(en.text).toContain(v);
    }
    expect(en.text).not.toContain('Limping');
  });

  it('has no owner block unless requested [FR-177]', async () => {
    expect(en.text).not.toContain(OWNER_NAME);
    const withOwner = await parse(
      model(fullData(), { owner: { name: OWNER_NAME, phone: OWNER_PHONE } }),
    );
    expect(withOwner.text).toContain(OWNER_NAME);
    expect(withOwner.text).toContain(OWNER_PHONE);
  });

  it('contains no value of the unconfirmed proposal [FR-179]', () => {
    expect(en.text).not.toContain(PROPOSAL_PRODUCT);
    expect(en.raw).not.toContain(PROPOSAL_PRODUCT);
  });

  it('is entirely in French when asked, with French footer [FR-178]', async () => {
    const fr = await parse(model(fullData(), {}, 'fr'));
    expect(fr.text).toContain('Résumé de santé : Rex');
    expect(fr.text).toContain(squash(resources.fr.reports.pdf.disc6));
    expect(fr.text).toMatch(/Page 1 sur \d+/);
    expect(fr.text).not.toContain('Health summary');
    expect(fr.text).not.toContain('Page 1 of');
  });
});

describe('renderSummaryPdf: footer on every page [FR-179]', () => {
  it('has DISC-6 and "Page n of N" on every page of a long document', async () => {
    const m = model(manyVisitsData(250), {
      sections: ['identification', 'visits'],
      visitsPeriodMonths: 'all',
    });
    const p = await parse(m);
    expect(p.pages.length).toBeGreaterThan(2);
    const disc6 = squash(resources.en.reports.pdf.disc6);
    p.pages.forEach((text, i) => {
      expect(text, `page ${i + 1}`).toContain(disc6);
      expect(text, `page ${i + 1}`).toContain(`Page ${i + 1} of ${p.pages.length}`);
    });
    expect(p.text).toContain('and 50 more not shown');
    expect(p.bytes.byteLength).toBeLessThan(MAX_PDF_BYTES);
  });

  it('has DISC-6 and the page number on a one-page document', async () => {
    const p = await parse(model(fullData(), { sections: ['identification'] }));
    expect(p.pages).toHaveLength(1);
    expect(p.pages[0]).toContain('Page 1 of 1');
    expect(p.pages[0]).toContain(squash(resources.en.reports.pdf.disc6));
  });
});

describe('renderSummaryPdf: accessibility [NFR-022]', () => {
  let p: Parsed;
  beforeAll(async () => {
    p = await parse(model());
  });

  it('has a structure tree with Document, H1, H2, Table, TH, L and LI', () => {
    for (const role of ['Document', 'H1', 'H2', 'Table', 'TH', 'L', 'LI']) {
      expect(p.roles, `role ${role}`).toContain(role);
    }
  });

  it('is marked as tagged, declares the language and the document title', async () => {
    expect(p.raw).toMatch(/\/MarkInfo\s*<<\s*\/Marked true/);
    expect(p.raw).toMatch(/\/Lang\s*(\(en|<(feff)?0*650*6e)/i);
    expect(p.title).toBe('Health summary: Rex');
    expect(p.raw).toMatch(/\/DisplayDocTitle\s+true/);
    const fr = await parse(model(fullData(), {}, 'fr'));
    expect(fr.raw).toMatch(/\/Lang\s*(\(fr|<(feff)?0*660*72)/i);
    expect(fr.title).toBe('Résumé de santé : Rex');
  });

  it('embeds every font (TrueType file, no standard font)', () => {
    expect(p.raw).toContain('/FontFile2');
    expect(p.raw).not.toMatch(/\/BaseFont\s*\/(Helvetica|Times|Courier|Symbol|ZapfDingbats)/);
    expect(p.raw).toMatch(/\/BaseFont\s*\/[A-Z]{6}\+NotoSans/);
  });

  it('declares PDF/UA (identifier in the XMP metadata)', () => {
    expect(p.raw).toMatch(/pdfuaid/i);
  });
});

describe('renderSummaryPdf: text handling [CL-07]', () => {
  it('renders a hostile model (bidi, control, long text) without those characters', async () => {
    const m = model(hostileData(), { visitsPeriodMonths: 'all' });
    const p = await parse(m);
    expect(hasHostileChars(p.text)).toBe(false);
    expect(p.text).toContain('Bark');
  }, 60_000);

  it('sanitises control and bidi characters of a model handed to the renderer directly', async () => {
    const m = model();
    m.sections[0]!.fields!.push({ label: 'Note', value: `safe${RLO}text${BEL}end` });
    const p = await parse(m);
    expect(hasHostileChars(p.text)).toBe(false);
    expect(p.text).toContain('safe');
  });

  it('renders Latin Extended, Greek and Cyrillic text', async () => {
    const d = fullData();
    d.pet.name = 'Пушок Ωmega Łódź';
    const p = await parse(model(d));
    expect(p.text).toContain('Пушок');
    expect(p.text).toContain('Ωmega');
    expect(p.text).toContain('Łódź');
  });

  it('does not crash on glyphs outside the font', async () => {
    const d = fullData();
    d.pet.name = 'Rex 猫';
    const p = await parse(model(d));
    expect(p.pages.length).toBeGreaterThan(0);
    expect(p.text).toContain('Rex');
  });
});
