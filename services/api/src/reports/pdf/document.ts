// Health summary PDF renderer (011, T013) [US-059] [FR-177] [FR-178] [FR-179] [NFR-022] [CL-07].
// PDFKit, tagged (PDF/UA-1 XMP identifier, structure tree Document/H1/H2/Table/TH/L/LI), embedded Noto Sans subsets,
// DISC-6 and "Page n of N" on every page. Pure rendering of a `SummaryModel`: no data access, no interpretation.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { resources } from '@truffe-pet-health/shared/i18n';
import { sanitiseFeedbackText } from '@truffe-pet-health/shared/feedback/limits';

import type { SummaryModel, SummarySectionModel } from '../model.ts';

const REGULAR_FILE = 'NotoSans_400Regular.ttf';
const BOLD_FILE = 'NotoSans_700Bold.ttf';

const MARGIN = 50;
const BOTTOM_MARGIN = 78; // room for the footer (DISC-6 + page line)
const BODY = 9;
const LABEL_WIDTH = 150;

/**
 * Font directory lookup order (first directory holding both TTF files wins):
 * 1. `SUMMARY_FONTS_DIR` (environment override);
 * 2. `fonts/` next to this module (Lambda bundle: T030 copies `assets/fonts` next to the handler as `fonts/`);
 * 3. `services/api/assets/fonts` of the source tree (vitest).
 */
export function fontsDirCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const fromEnv = process.env.SUMMARY_FONTS_DIR;
  return [
    ...(fromEnv ? [fromEnv] : []),
    join(here, 'fonts'),
    join(here, '..', '..', '..', 'assets', 'fonts'),
  ];
}

let fontCache: { regular: Buffer; bold: Buffer } | undefined;
function loadFonts(): { regular: Buffer; bold: Buffer } {
  if (fontCache) return fontCache;
  const dir = fontsDirCandidates().find(
    (d) => existsSync(join(d, REGULAR_FILE)) && existsSync(join(d, BOLD_FILE)),
  );
  if (!dir) throw new Error('Summary PDF fonts not found');
  fontCache = {
    regular: readFileSync(join(dir, REGULAR_FILE)),
    bold: readFileSync(join(dir, BOLD_FILE)),
  };
  return fontCache;
}

/** Second sanitising pass (CL-07): control, bidi, zero-width and format characters, whatever the model holds. */
function clean(value: string): string {
  return (
    sanitiseFeedbackText(value)
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\u061C\uFEFF]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
  );
}

const fillPage = (template: string, n: number, total: number): string =>
  template.replace(/\{(n|total)(?:,[^}]*)?\}/g, (_m, k: string) => String(k === 'n' ? n : total));

// PDFKit's structure API is only partly typed.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
export class RenderBudgetError extends Error {
  constructor() {
    super('render budget exceeded');
  }
}

export interface RenderOptions {
  /** Absolute deadline (epoch ms): checked between sections; exceeded -> `RenderBudgetError` (CL-08). */
  deadlineMs?: number;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export async function renderSummaryPdf(
  model: SummaryModel,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const checkDeadline = (): void => {
    if (options.deadlineMs !== undefined && Date.now() > options.deadlineMs) {
      throw new RenderBudgetError();
    }
  };
  const fonts = loadFonts();
  const title = clean(model.title);
  // Document metadata title: plain spaces (the French typographic no-break space is kept in the visible heading).
  const metaTitle = title.replace(/[\u00A0\u202F]/g, ' ');
  const doc: any = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: BOTTOM_MARGIN },
    autoFirstPage: false,
    bufferPages: true,
    pdfVersion: '1.7',
    subset: 'PDF/UA' as never, // typed as PDF/A only in @types/pdfkit
    tagged: true,
    lang: model.language,
    displayTitle: true,
    info: { Title: metaTitle, Producer: 'Truffe', Creator: 'Truffe' },
  });
  // PDFKit writes /MarkInfo as an indirect object; write it inline so that simple readers find `/Marked true` in the
  // catalog (the unused indirect object is still emitted, harmlessly).
  doc._root.data.MarkInfo.toString = (): string => '<< /Marked true >>';
  const chunks: Buffer[] = [];
  const done = new Promise<Uint8Array>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });

  doc.registerFont('Regular', fonts.regular);
  doc.registerFont('Bold', fonts.bold);
  doc.addPage();

  const root = doc.struct('Document');
  doc.addStructure(root);
  const width = doc.page.width - 2 * MARGIN;

  const para = (
    text: string,
    type: string,
    font: 'Regular' | 'Bold',
    size: number,
    gap = 4,
  ): void => {
    doc.font(font).fontSize(size).text(clean(text), MARGIN, doc.y, {
      width,
      structParent: root,
      structType: type,
    });
    doc.moveDown(gap / size);
  };

  const fieldList = (fields: { label: string; value: string }[]): void => {
    const list = doc.struct('L');
    root.add(list);
    for (const f of fields) {
      const label = clean(f.label);
      const value = clean(f.value);
      const valueWidth = width - LABEL_WIDTH;
      doc.font('Regular').fontSize(BODY);
      const h = Math.max(
        doc.heightOfString(value, { width: valueWidth }),
        doc.font('Bold').heightOfString(label, { width: LABEL_WIDTH - 8 }),
      );
      if (doc.y + h > doc.page.height - BOTTOM_MARGIN) doc.addPage();
      const y = doc.y;
      const li = doc.struct('LI');
      list.add(li);
      doc
        .font('Bold')
        .fontSize(BODY)
        .text(label, MARGIN, y, {
          width: LABEL_WIDTH - 8,
          structParent: li,
          structType: 'Lbl',
        });
      doc
        .font('Regular')
        .fontSize(BODY)
        .text(value, MARGIN + LABEL_WIDTH, y, {
          width: valueWidth,
          structParent: li,
          structType: 'LBody',
        });
      li.end();
      doc.x = MARGIN;
      doc.y = y + h + 3;
    }
    list.end();
    doc.moveDown(0.5);
  };

  const dataTable = (columns: string[], rows: string[][]): void => {
    const head = columns.map((c) => ({
      text: clean(c),
      type: 'th',
      scope: 'column',
      font: { src: 'Bold', size: BODY },
      backgroundColor: '#EDEDED',
    }));
    const body = rows.map((r) =>
      r.map((c) => ({ text: clean(c), font: { src: 'Regular', size: BODY } })),
    );
    doc.x = MARGIN;
    doc.table({
      structParent: root,
      headerRows: 1,
      data: [head, ...body],
      defaultStyle: { padding: 3, border: 0.5, borderColor: '#777777' },
    });
    doc.x = MARGIN;
    doc.moveDown(0.6);
  };

  const section = (s: SummarySectionModel): void => {
    if (doc.y > doc.page.height - BOTTOM_MARGIN - 60) doc.addPage();
    para(s.title, 'H2', 'Bold', 13, 4);
    if (s.fields && s.fields.length > 0) fieldList(s.fields);
    if (s.columns && s.rows && s.rows.length > 0) dataTable(s.columns, s.rows);
    if (s.emptyText) para(s.emptyText, 'P', 'Regular', BODY, 6);
    if (s.moreNotShown) para(s.moreNotShown, 'P', 'Regular', BODY, 6);
    if (s.disclaimer) para(s.disclaimer, 'P', 'Regular', 8.5, 8);
    doc.moveDown(0.5);
  };

  para(title, 'H1', 'Bold', 18, 6);
  para(model.generatedLine, 'P', 'Regular', BODY);
  para(model.includedLine, 'P', 'Regular', BODY);
  if (model.header.statusNote) para(model.header.statusNote, 'P', 'Bold', BODY);
  if (model.header.owner) {
    const o = model.header.owner;
    para(`${o.label}: ${o.name}, ${o.phone}`, 'P', 'Regular', BODY, 8);
  }
  doc.moveDown(0.5);
  for (const s of model.sections) {
    checkDeadline();
    await yieldToEventLoop(); // lets the handler's timer fire between sections
    section(s);
  }
  checkDeadline();
  root.end();

  // Footer on every page (artifact): DISC-6 and "Page n of N".
  const pageOf = resources[model.language].reports.pdf.pageOf;
  const { start, count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(start + i);
    const page = doc.page;
    const savedBottom = page.margins.bottom;
    page.margins.bottom = 0;
    doc.markContent('Artifact', { type: 'Pagination' });
    const top = page.height - BOTTOM_MARGIN + 10;
    doc.font('Regular').fontSize(7.5).fillColor('#333333');
    doc.text(clean(model.disc6), MARGIN, top, { width, lineBreak: true });
    doc.text(clean(fillPage(pageOf, i + 1, count)), MARGIN, doc.y + 2, { width, align: 'right' });
    doc.fillColor('black');
    doc.endMarkedContent();
    page.margins.bottom = savedBottom;
  }

  checkDeadline();
  doc.flushPages();
  doc.end();
  return done;
}
