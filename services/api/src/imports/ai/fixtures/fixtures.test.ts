/**
 * Fixture integrity of the 007 import tests (T009, CL-36, NFR-032) [US-044] [US-045] [US-046] [US-048] [FR-127] [FR-129]
 * [FR-131] [FR-132] [FR-135] [NFR-016] [NFR-032].
 *  - every extraction fixture validates against the CL-09 extraction schema;
 *  - every SHA-256 of index.json matches a committed file under tests/fixtures/imports/ (and every committed file is indexed);
 *  - no owner string (tests/fixtures/imports/owner-strings.ts) appears in any fixture extraction;
 *  - scripted failures are well formed, the batch builder yields distinct valid pages, no malware string is committed.
 * The CL-09 schema is the shared one (packages/shared/src/imports/extraction.ts).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { ExtractionPageSchema } from '@truffe-pet-health/shared/imports/extraction';
import { countPdfPagesEstimate } from '@truffe-pet-health/shared/imports/pdf-count';
import { z } from 'zod';

import { OWNER_STRINGS } from '../../../../../../tests/fixtures/imports/owner-strings.ts';
import { buildBatch } from '../../../../../../tools/imports/batch-builder.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..', '..', '..');
const COMMITTED = join(ROOT, 'tests', 'fixtures', 'imports');
const SOURCE_EXT = /\.(png|pdf)$/;

// ---------------------------------------------------------------------------------------------------------
// Fixture files
// ---------------------------------------------------------------------------------------------------------

const ScriptSchema = z.union([
  z
    .object({
      failures: z
        .object({
          kind: z.literal('ServiceUnavailable'),
          times: z.number().int().min(1).max(10),
          thenFail: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z.object({ malformedOnce: z.literal(true) }).strict(),
]);

const FixtureFileSchema = z
  .object({
    file: z.string(),
    pages: z
      .array(
        z
          .object({
            page: z.number().int().min(1),
            extraction: z.unknown().optional(),
            script: ScriptSchema.optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const IndexSchema = z
  .object({
    version: z.literal(1),
    note: z.string(),
    files: z.record(
      z.string().regex(/^[0-9a-f]{64}$/),
      z
        .object({
          name: z.string(),
          mime: z.enum(['image/png', 'application/pdf']),
          bytes: z.number().int().positive(),
          pageCount: z.number().int().min(1),
          fixture: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const index = IndexSchema.parse(JSON.parse(readFileSync(join(HERE, 'index.json'), 'utf8')));
const entries = Object.entries(index.files);

describe('import fixtures: index.json', () => {
  it('lists every committed source file and nothing else', () => {
    const committed = readdirSync(COMMITTED)
      .filter((n) => SOURCE_EXT.test(n))
      .sort();
    expect(entries.map(([, e]) => e.name).sort()).toEqual(committed);
  });

  it.each(entries)('sha %s matches the committed bytes', (hash, entry) => {
    const bytes = readFileSync(join(COMMITTED, entry.name));
    expect(sha(bytes)).toBe(hash);
    expect(bytes.length).toBe(entry.bytes);
  });

  it.each(entries)('README.md records the SHA-256 of %s', (hash, entry) => {
    const readme = readFileSync(join(COMMITTED, 'README.md'), 'utf8');
    expect(readme).toContain(hash);
    expect(readme).toContain(entry.name);
  });

  it('references one existing fixture file per source file, and every fixture file is referenced', () => {
    const referenced = entries.map(([, e]) => e.fixture).sort();
    expect(new Set(referenced).size).toBe(referenced.length);
    for (const f of referenced) expect(existsSync(join(HERE, f))).toBe(true);
    const onDisk = readdirSync(HERE)
      .filter((n) => n.endsWith('.json') && n !== 'index.json')
      .sort();
    expect(onDisk).toEqual(referenced);
  });

  it('covers the cases of CL-36', () => {
    const names = entries.map(([, e]) => e.name);
    for (const n of [
      'passport-legacy-identification.png',
      'passport-legacy-rabies.png',
      'owner-page.png',
      'stamped-batch.png',
      'rabies-no-valid-until.png',
      'passport-2-identification.png',
      'handwritten-date.png',
      'prompt-injection.png',
      'always-unavailable.png',
      'blurred-page.png',
      'prescription-2p.pdf',
      'pages-21.pdf',
    ])
      expect(names).toContain(n);
  });
});

describe('import fixtures: extraction content', () => {
  describe.each(entries)('%s', (_hash, entry) => {
    const fixture = FixtureFileSchema.parse(
      JSON.parse(readFileSync(join(HERE, entry.fixture), 'utf8')),
    );

    it('names its source file and has one entry per page, numbered from 1', () => {
      expect(fixture.file).toBe(entry.name);
      expect(fixture.pages.map((p) => p.page)).toEqual(
        Array.from({ length: entry.pageCount }, (_, i) => i + 1),
      );
    });

    it('has the page count of the real file (PDF)', async () => {
      if (entry.mime !== 'application/pdf') return;
      const doc = await PDFDocument.load(readFileSync(join(COMMITTED, entry.name)));
      expect(doc.getPageCount()).toBe(entry.pageCount);
    });

    it('is counted by countPdfPagesEstimate (PDF)', () => {
      if (entry.mime !== 'application/pdf') return;
      expect(countPdfPagesEstimate(readFileSync(join(COMMITTED, entry.name)))).toBe(
        entry.pageCount,
      );
    });

    it('validates every extraction against the extraction schema', () => {
      for (const p of fixture.pages) {
        if (p.extraction === undefined) {
          expect(p.script && 'failures' in p.script && p.script.failures.thenFail).toBe(true);
          continue;
        }
        const parsed = ExtractionPageSchema.safeParse(p.extraction);
        expect(parsed.success, parsed.success ? '' : parsed.error.message).toBe(true);
      }
    });

    it('contains no owner string (CL-10)', () => {
      const text = JSON.stringify(fixture);
      for (const s of OWNER_STRINGS) expect(text).not.toContain(s);
    });
  });

  it('keeps the scripted failures of the spec', () => {
    const scripts = new Map<string, unknown>();
    for (const [, e] of entries) {
      const f = FixtureFileSchema.parse(JSON.parse(readFileSync(join(HERE, e.fixture), 'utf8')));
      scripts.set(e.name, f.pages[0]?.script);
    }
    expect(scripts.get('always-unavailable.png')).toEqual({
      failures: { kind: 'ServiceUnavailable', times: 4, thenFail: true },
    });
    expect(scripts.get('prompt-injection.png')).toEqual({ malformedOnce: true });
  });

  it('encodes the fixture facts the other suites rely on', () => {
    const read = (
      name: string,
    ): {
      pages: {
        extraction?: {
          section?: string;
          items: {
            fields: Record<string, { status: string; value?: string; confidence?: string }>;
          }[];
        };
      }[];
    } => {
      const e = entries.find(([, x]) => x.name === name)?.[1];
      if (!e) throw new Error(name);
      return JSON.parse(readFileSync(join(HERE, e.fixture), 'utf8')) as ReturnType<typeof read>;
    };
    expect(
      read('passport-legacy-identification.png').pages[0]?.extraction?.items[0]?.fields
        .identificationNumber?.value,
    ).toBe('250269800000678');
    expect(
      read('passport-2-identification.png').pages[0]?.extraction?.items[0]?.fields
        .identificationNumber?.value,
    ).toBe('250269800000901');
    expect(read('owner-page.png').pages[0]?.extraction?.section).toBe('owner');
    expect(
      read('rabies-no-valid-until.png').pages[0]?.extraction?.items[0]?.fields.validUntil?.status,
    ).toBe('not_found');
    expect(read('handwritten-date.png').pages[0]?.extraction?.items[0]?.fields.date).toMatchObject({
      value: '03/04/25',
      confidence: 'low',
    });
  });
});

describe('import fixtures: hygiene', () => {
  it('rejects an extraction carrying an owner field (the schema has none)', () => {
    const bad = {
      docType: 'eu_passport_legacy',
      section: 'identification',
      items: [{ kind: 'identification', fields: { owner: { status: 'found', value: 'x' } } }],
    };
    expect(ExtractionPageSchema.safeParse(bad).success).toBe(false);
  });

  it('commits no malware test string (only eicarBytes() may build it)', () => {
    const marker = ['EICAR', 'STANDARD', 'ANTIVIRUS'].join('-');
    for (const name of readdirSync(COMMITTED)) {
      expect(
        readFileSync(join(COMMITTED, name)).includes(Buffer.from(marker, 'latin1')),
        name,
      ).toBe(false);
    }
  });

  it('builds a 31-page batch of distinct valid PNG files without committing bytes', async () => {
    const batch = await buildBatch(31);
    expect(batch).toHaveLength(31);
    expect(new Set(batch.map((b) => sha(b.bytes))).size).toBe(31);
    expect(new Set(batch.map((b) => b.name)).size).toBe(31);
    for (const b of batch) expect(b.bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });
});
