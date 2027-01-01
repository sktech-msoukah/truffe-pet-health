import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { coverageOf, makeSet, renderSvg } from './make-set.ts';
import { buildTruth } from './make-truth.ts';
import { GATES, GroundTruthSchema } from './score.ts';
import { buildSpecs } from './set-spec.ts';

const dir = mkdtempSync(join(tmpdir(), 'bench-set-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('[NFR-026] synthetic benchmark set generator', () => {
  const specs = buildSpecs();

  it('covers the gates: >= 30 documents, French plus 3 other languages, every tag', () => {
    const c = coverageOf(specs);
    expect(c.documents).toBeGreaterThanOrEqual(GATES.minDocuments);
    expect(Object.keys(c.byLanguage).length).toBeGreaterThanOrEqual(GATES.minLanguages);
    expect(c.byLanguage['fr']).toBeGreaterThan(0);
    for (const tag of [
      'passport_legacy',
      'passport_2',
      'vaccination_booklet',
      'prescription',
      'handwriting',
      'stamp',
    ])
      expect(c.byTag[tag] ?? 0).toBeGreaterThan(0);
    expect(c.withOwnerSection).toBeGreaterThan(0);
  });

  it('is deterministic and uses only fictitious identifiers', () => {
    expect(buildSpecs()).toEqual(specs);
    for (const s of specs) {
      for (const r of s.records)
        if (r.recordType === 'identification')
          expect(r.fields['identificationNumber']).toMatch(/^99900\d{10}$/);
      for (const o of s.ownerStrings)
        if (o.includes('@')) expect(o.endsWith('@example.invalid')).toBe(true);
    }
  });

  it('builds a ground truth valid against the schema, with owner strings never in the fields', () => {
    const truth = buildTruth(specs);
    expect(GroundTruthSchema.safeParse(truth).success).toBe(true);
    for (const d of truth.documents) {
      const values = d.records.flatMap((r) => Object.values(r.fields)).join('|');
      for (const o of d.ownerStrings ?? []) expect(values).not.toContain(o);
    }
  });

  it('renders every document and the ground truth', async () => {
    const svg = renderSvg(specs[0]!, 1);
    expect(svg.startsWith('<svg')).toBe(true);
    const { specs: made } = await makeSet(dir);
    const files = readdirSync(dir);
    for (const s of made) expect(files).toContain(s.file);
    const truth = JSON.parse(readFileSync(join(dir, 'ground-truth.json'), 'utf8')) as unknown;
    expect(GroundTruthSchema.safeParse(truth).success).toBe(true);
  });
});
