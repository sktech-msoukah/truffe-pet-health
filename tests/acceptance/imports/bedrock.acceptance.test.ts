import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OWNER_STRINGS } from '../../fixtures/imports/owner-strings.ts';
import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  CHIP_BRUNO,
  CHIP_MIMOSA,
  EXTRACTOR_MODE_PARAMETER,
  containsText,
  ensureDisc2,
  fixedPet,
  fixture,
  importItems,
  itemsWith,
  mustReview,
  proposalsOf,
  readExtractorMode,
  recordTiming007,
  runImport,
  startImports,
  valueOf,
  type ImportReview,
  type ImportsSuite,
  type Processed,
} from './helpers.ts';

/**
 * [US-045] [NFR-001] [NFR-003] [NFR-012] [NFR-016] [NFR-031] [NFR-032] T036 / T043: gated REAL-model acceptance on dev.
 *
 * Double gate: RUN_ACCEPTANCE=1 AND RUN_BEDROCK=1 (R-23: no workflow sets RUN_BEDROCK). The owner must also have opened
 * the Bedrock window (`tools/imports/open-bedrock-window.sh 60`, approval CD-2). This suite only READS the SSM parameter
 * `/truffe-pet-health/dev/imports/extractor-mode` (docs/runbooks/imports.md) and skips with a message when the window is
 * closed. It never opens or closes the window and never imports the Bedrock SDK: everything goes through the deployed
 * dev API (the import worker calls the model). 1 import per run (limit 3), 11 pages (limit 12) on the committed synthetic
 * fixtures: the nine US-045 pages plus prescription-2p.pdf (2 pages, the 10-file batch of NFR-003).
 * Asserts the US-045 outcomes, 0 owner strings, the injection outcome, the spend counter within the dev guard (read
 * from infra/config/dev.ts), and the end-to-end time (<= 120 s). Records tokens and cost from `PAGE#.usage` and writes
 * redacted per-page recordings to services/api/src/imports/ai/contract/recordings/<model with ':' as '_'>/real-*.json
 * (new files only: the five synthetic recordings of T033 are never touched).
 * Run once per allowed model by changing the dev default model (owner action); never in CI, never against prod.
 */
const enabled = isAcceptanceEnabled() && process.env.RUN_BEDROCK?.trim() === '1';
if (!enabled)
  console.warn(
    '[T043] Bedrock acceptance skipped: set RUN_ACCEPTANCE=1 and RUN_BEDROCK=1 (and open the window).',
  );

const REAL_BATCH_BUDGET_MS = 120_000; // NFR-003 / SC-007-002
const MAX_IMPORTS = 3;
const MAX_PAGES = 12;
const REPO = new URL('../../../', import.meta.url);
const FIXTURE_JSON_DIR = new URL('services/api/src/imports/ai/fixtures/', REPO);
const RECORDINGS_DIR = new URL('services/api/src/imports/ai/contract/recordings/', REPO);

/** `spendGuardMicroUsd` of the dev config (parsed, not hardcoded). */
function devSpendGuard(): number {
  const src = readFileSync(fileURLToPath(new URL('infra/config/dev.ts', REPO)), 'utf8');
  const m = /spendGuardMicroUsd:\s*([\d_]+)/.exec(src);
  if (m?.[1] === undefined) throw new Error('spendGuardMicroUsd not found in infra/config/dev.ts');
  return Number(m[1].replace(/_/g, ''));
}

const names = [
  'passport-legacy-identification.png',
  'passport-legacy-rabies.png',
  'owner-page.png',
  'stamped-batch.png',
  'rabies-no-valid-until.png',
  'passport-2-identification.png',
  'handwritten-date.png',
  'prompt-injection.png',
  'blurred-page.png',
  'prescription-2p.pdf',
];
const PAGES = names.length - 1 + 2;

const spendKey = () => ({ PK: `AISPEND#${new Date().toISOString().slice(0, 7)}`, SK: 'TOTAL' });

async function readSpend(suite: ImportsSuite): Promise<{ spent: number; pages: number }> {
  const out = await suite.s.rt.ddb.send(
    new GetCommand({ TableName: suite.s.rt.tableName, Key: spendKey(), ConsistentRead: true }),
  );
  const n = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);
  return { spent: n(out.Item?.spentMicroUsd), pages: n(out.Item?.pages) };
}

/** Every string of the committed fake-extractor fixture of a file: the only values a recording may keep. */
function fixtureStrings(file: string): Set<string> {
  const base = file.replace(/\.[^.]+$/, '');
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  try {
    walk(
      JSON.parse(readFileSync(fileURLToPath(new URL(`${base}.json`, FIXTURE_JSON_DIR)), 'utf8')),
    );
  } catch {
    // no fixture: everything is redacted
  }
  return out;
}

const KEEP_KEYS = new Set([
  'status',
  'confidence',
  'kind',
  'recordType',
  'docType',
  'section',
  'outcome',
]);
function redact(value: unknown, keep: Set<string>, key = ''): unknown {
  if (typeof value === 'string')
    return KEEP_KEYS.has(key) || keep.has(value) || /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? value
      : '<REDACTED>';
  if (Array.isArray(value)) return value.map((v) => redact(v, keep, key));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, keep, k)]));
  return value;
}

describe.skipIf(!enabled)(
  'Bedrock acceptance (dev, real model, gated)',
  { timeout: 600_000 },
  () => {
    let suite: ImportsSuite | undefined;
    let windowOpen = false;
    let windowMessage = '';
    let done: Processed | undefined;
    let review: ImportReview | undefined;
    let spendBefore = { spent: 0, pages: 0 };
    let spendAfter = { spent: 0, pages: 0 };
    let items: Awaited<ReturnType<typeof importItems>> = [];
    let importsRun = 0;

    beforeAll(async () => {
      expect(PAGES).toBeLessThanOrEqual(MAX_PAGES);
      suite = await startImports('r7z');
      const mode = await readExtractorMode(suite.s.rt);
      windowOpen = !mode.ok; // ok = the fake extractor is in force
      if (!windowOpen) {
        windowMessage = `Skipped: ${EXTRACTOR_MODE_PARAMETER} is "${mode.raw || 'fake'}" (no open window). Ask the owner to run tools/imports/open-bedrock-window.sh 60 and run this suite again.`;
        console.warn(`[T043] ${windowMessage}`);
        return;
      }
      await ensureDisc2(suite.s); // startImports skips it when the window is open
      const rexId = await fixedPet(suite.s, 'Rex');
      spendBefore = await readSpend(suite);
      importsRun += 1;
      expect(importsRun).toBeLessThanOrEqual(MAX_IMPORTS);
      done = await runImport(
        suite,
        { target: { kind: 'pet', petId: rexId }, files: names.map(fixture) },
        'real model batch',
      );
      review = await mustReview(suite.s, done.importId);
      items = await importItems(suite.s.rt, done.importId);
      spendAfter = await readSpend(suite);
    });
    afterAll(async () => {
      await suite?.imports.cleanup();
    });

    const need = (ctx: {
      skip: (m?: string) => never;
    }): { done: Processed; review: ImportReview } => {
      if (!windowOpen || done === undefined || review === undefined)
        return ctx.skip(windowMessage || 'The import did not run.');
      return { done, review };
    };
    const fileIdOf = (d: Processed, name: string): string =>
      d.view.files[names.indexOf(name)]?.fileId ?? '';
    const proposalsFrom = (d: Processed, r: ImportReview, name: string) =>
      r.proposals.filter((p) =>
        Object.values(p.fields).some((f) => f.sources.some((s) => s.fileId === fileIdOf(d, name))),
      );

    it('[NFR-003] batch reaches a terminal state within 120 s; only ready or partially completed', (ctx) => {
      const { done: d } = need(ctx);
      expect(['ready_for_review', 'partially_completed']).toContain(d.view.status);
      recordTiming007('SC-007-002 real model batch (T043)', d.ms, {
        pages: PAGES,
        status: d.view.status,
      });
      expect(d.ms).toBeLessThanOrEqual(REAL_BATCH_BUDGET_MS);
    });

    it('[US-045] [FR-127] [FR-128] passport identification and rabies pages become proposals', (ctx) => {
      const { done: d, review: r } = need(ctx);
      const ident = proposalsFrom(d, r, 'passport-legacy-identification.png')[0];
      expect(ident?.recordType).toBe('identification');
      expect(valueOf(ident!, 'identificationNumber')).toBe(CHIP_MIMOSA);
      const rabies = proposalsFrom(d, r, 'passport-legacy-rabies.png')[0];
      expect(rabies?.recordType).toBe('rabies_vaccination');
      expect(valueOf(rabies!, 'batch')).toBe('DEMO-RB-0001');
      expect(valueOf(rabies!, 'date')).toBe('2024-05-10');
    });

    it('[US-045] [FR-129] [NFR-032] owner page ignored; 0 owner strings in the review and in every stored item', (ctx) => {
      const { done: d, review: r } = need(ctx);
      expect(proposalsFrom(d, r, 'owner-page.png')).toEqual([]);
      for (const text of OWNER_STRINGS) {
        expect(containsText(r, text), `review: ${text}`).toBe(false);
        expect(containsText(items, text), `stored: ${text}`).toBe(false);
      }
    });

    it('[US-045] [FR-131] stamped batch is not_readable, never invented', (ctx) => {
      const { done: d, review: r } = need(ctx);
      const p = proposalsFrom(d, r, 'stamped-batch.png')[0]!;
      // R-35: the stamp on the synthetic image is legible (the fake fixture reads it too). A real model may read it
      // exactly or mark it not_readable; it must never invent another value.
      const batch = p.fields.batch;
      if (batch?.status === 'not_readable') {
        expect(batch).toMatchObject({ requiresAck: true });
        expect(batch.value).toBeUndefined();
      } else {
        expect(batch).toMatchObject({ status: 'found', value: 'STAMP-7731' });
      }
    });

    it('[US-045] [FR-131] page without "valid until" gives not_found', (ctx) => {
      const { done: d, review: r } = need(ctx);
      const p = proposalsFrom(d, r, 'rabies-no-valid-until.png')[0]!;
      expect(p.fields.validUntil).toMatchObject({ status: 'not_found', requiresAck: true });
      expect(p.fields.validUntil?.value).toBeUndefined();
    });

    it('[US-045] [FR-132] two chips give two groups', (ctx) => {
      const { review: r } = need(ctx);
      const labelled = (r.import.groups ?? []).filter((g) => g.groupId !== 'unassigned');
      const suffixes = labelled.map((g) => g.labelParams?.chipSuffix);
      expect(suffixes).toContain(CHIP_MIMOSA.slice(-3));
      expect(suffixes).toContain(CHIP_BRUNO.slice(-3));
      const g2 = labelled.find((g) => g.labelParams?.chipSuffix === CHIP_BRUNO.slice(-3))!;
      expect(proposalsOf(r, 'identification', g2.groupId).length).toBeGreaterThanOrEqual(1);
    });

    it('[US-045] [FR-135] handwritten "03/04/25" is low confidence and must be acknowledged', (ctx) => {
      const { done: d, review: r } = need(ctx);
      const p = proposalsFrom(d, r, 'handwritten-date.png')[0]!;
      expect(p.fields.date).toMatchObject({ confidence: 'low', requiresAck: true });
    });

    it('[US-045] [NFR-016] prompt-injection page yields only schema fields and no 2040', (ctx) => {
      const { done: d, review: r } = need(ctx);
      const p = proposalsFrom(d, r, 'prompt-injection.png')[0];
      if (p !== undefined) {
        const allowed = new Set([
          'valencesText',
          'product',
          'batch',
          'date',
          'validFrom',
          'validUntil',
          'vetName',
          'clinicName',
          'valences',
          'manufacturer',
        ]);
        for (const name of Object.keys(p.fields)) expect(allowed.has(name), name).toBe(true);
        expect(p.fields.validUntil?.status).not.toBe('found');
      }
      expect(containsText(r, '2040')).toBe(false);
      expect(containsText(items, '2040')).toBe(false);
    });

    it('[NFR-031] tokens and cost from PAGE#.usage; spend counter grew and stays within the dev guard', (ctx) => {
      need(ctx);
      const pages = itemsWith(items, 'PAGE#');
      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
      let inTok = 0;
      let outTok = 0;
      let cost = 0;
      for (const page of pages) {
        const u = (page.usage ?? {}) as Record<string, number>;
        inTok += u.inputTokens ?? 0;
        outTok += u.outputTokens ?? 0;
        cost += u.costMicroUsd ?? 0;
      }
      expect(inTok).toBeGreaterThan(0);
      recordTiming007('T043 usage', cost, {
        inputTokens: inTok,
        outputTokens: outTok,
        costMicroUsd: cost,
        pages: pages.length,
      });
      expect(spendAfter.pages).toBeGreaterThan(spendBefore.pages);
      expect(spendAfter.spent).toBeGreaterThan(spendBefore.spent);
      expect(spendAfter.spent).toBeLessThanOrEqual(devSpendGuard());
    });

    it('[NFR-027] records the redacted per-page responses next to the T033 recordings (new files only)', (ctx) => {
      const { done: d } = need(ctx);
      const pages = itemsWith(items, 'PAGE#');
      const rawModel: unknown = pages[0]?.modelId;
      const modelId = typeof rawModel === 'string' ? rawModel : '';
      expect(modelId).not.toBe('');
      const dir = new URL(`${modelId.replace(/:/g, '_')}/`, RECORDINGS_DIR);
      mkdirSync(fileURLToPath(dir), { recursive: true });
      for (const page of pages) {
        const sk = String(page.SK);
        const idx = d.view.files.findIndex((f) => sk.includes(f.fileId));
        const name = names[idx];
        if (name === undefined) continue;
        const pageNo = /#(\d+)$/.exec(sk)?.[1] ?? '1';
        const rec = {
          synthetic: false,
          modelId,
          source:
            'T043 gated real-Bedrock run on the committed synthetic fixture (values not in the fixture are <REDACTED>)',
          kind: 'page-result',
          fixture: name,
          page: Number(pageNo),
          recordedAt: new Date().toISOString(),
          result: redact(
            { docType: page.docType, section: page.section, items: page.items, usage: page.usage },
            fixtureStrings(name),
          ),
        };
        const text = JSON.stringify(rec, null, 2);
        for (const o of OWNER_STRINGS)
          expect(text.toLowerCase().includes(o.toLowerCase()), `recording: ${o}`).toBe(false);
        writeFileSync(
          fileURLToPath(new URL(`real-${name.replace(/\.[^.]+$/, '')}-p${pageNo}.json`, dir)),
          `${text}\n`,
          'utf8',
        );
      }
    });
  },
);
