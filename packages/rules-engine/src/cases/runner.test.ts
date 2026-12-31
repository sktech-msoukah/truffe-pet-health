// [FR-201] [NFR-028] [FR-152] [FR-169] The reference case runner (spec 009 CL-20, T016).
import { describe, expect, it } from 'vitest';
import seed from '../../seed/eu-internal-2026.1.json';
import {
  RulesVersionContentSchema,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { loadReferenceCases } from './fixtures-loader.ts';
import { runReferenceCases } from './runner.ts';
import { TRAVEL_OVERALL_VALUES, type ReferenceCase } from './schema.ts';

const content = RulesVersionContentSchema.parse(seed);
const all = loadReferenceCases();

/** Same content with a changed parameter (a draft compared with the version in force). */
function changed(edit: (c: RulesVersionContent) => void): RulesVersionContent {
  const next = structuredClone(content);
  edit(next);
  return next;
}

describe('runReferenceCases', () => {
  it('[FR-201] [NFR-028] passes every fixture case against the bundled seed (49 rabies + 30 travel)', () => {
    const r = runReferenceCases(content, all);
    expect(r.total).toBe(79);
    expect(r.results.filter((x) => x.status === 'failed').map((x) => x.caseId)).toEqual([]);
    expect(r.passed).toBe(79);
    expect(r.failed).toBe(0);
    expect(r.differs).toBe(0);
  });

  describe('the 50-case set of CL-20', () => {
    // 48 rabies cases and 2 travel cases; two expectations are wrong on purpose, and the compared version differs
    // by two parameters (minimum age 85 days: two boundary cases; at most 4 animals: the 5-animal case).
    const rabies = all.filter(
      (c) => c.kind === 'rabies' && c.caseId !== 'rab-leap-birth-2024-0229-age-84',
    );
    const travel = all.filter(
      (c) => c.caseId === 'nb-5-animals-ok' || c.caseId === 'nb-6-animals-warning',
    );
    const set: ReferenceCase[] = structuredClone([...rabies, ...travel]);
    const wrong = (id: string): ReferenceCase => {
      const c = set.find((x) => x.caseId === id)!;
      if (c.kind === 'rabies') c.expected.status = 'expired';
      else c.expected.overall = TRAVEL_OVERALL_VALUES.find((v) => v !== c.expected.overall)!;
      return c;
    };
    wrong('rab-day-21-valid');
    wrong('nb-6-animals-warning');
    const previous = changed((c) => {
      c.rules['RULE-RAB-2'].params.minAgeDays = 85;
      c.rules['RULE-NB-1'].params.maxAnimals = 4;
    });

    it('[FR-201] gives exactly 48 passed, 2 failed and 3 differ', () => {
      expect(set).toHaveLength(50);
      const r = runReferenceCases(content, set, previous);
      expect({ total: r.total, passed: r.passed, failed: r.failed, differs: r.differs }).toEqual({
        total: 50,
        passed: 48,
        failed: 2,
        differs: 3,
      });
      expect(r.results.filter((x) => x.status === 'failed').map((x) => x.caseId)).toEqual([
        'rab-day-21-valid',
        'nb-6-animals-warning',
      ]);
      expect(r.results.filter((x) => x.differs).map((x) => x.caseId)).toEqual([
        'rab-age-84-days-pass',
        'rab-leap-birth-0229-age-84',
        'nb-5-animals-ok',
      ]);
    });

    it('[FR-201] reports the expected and the actual summary of a failed case on the same keys', () => {
      const r = runReferenceCases(content, set);
      const failed = r.results.find((x) => x.caseId === 'rab-day-21-valid')!;
      expect(failed).toMatchObject({ kind: 'rabies', status: 'failed', differs: false });
      expect(failed.expected).toMatchObject({ status: 'expired' });
      expect(failed.actual).toMatchObject({ status: 'valid' });
      expect(Object.keys(failed.actual as object)).toEqual(Object.keys(failed.expected as object));
    });

    it('[FR-201] never marks a case as differing without a version to compare with', () => {
      expect(runReferenceCases(content, set).differs).toBe(0);
    });
  });

  it('[FR-201] keeps the order of the cases and carries id, title and kind', () => {
    const r = runReferenceCases(content, all.slice(0, 5));
    expect(r.results.map((x) => x.caseId)).toEqual(all.slice(0, 5).map((c) => c.caseId));
    expect(r.results[0]).toMatchObject({ title: all[0]!.title, kind: all[0]!.kind });
  });

  it('[FR-201] [FR-169] counts a case as failed when its content breaks the engine (no exception)', () => {
    const broken = structuredClone(content) as unknown as { rules: Record<string, unknown> };
    broken.rules['RULE-RAB-3'] = null;
    const r = runReferenceCases(broken as unknown as RulesVersionContent, all.slice(0, 3));
    expect(r.failed).toBe(3);
    expect(r.results[0]!.actual).toEqual({ error: 'engine_error' });
  });

  it('[FR-152] [FR-201] a parameter change shows up as failed and differs on the boundary case', () => {
    const draft = changed((c) => {
      c.rules['RULE-RAB-3'].params.waitingDays = 22;
    });
    const day21 = all.filter((c) => c.caseId === 'rab-day-21-valid');
    const r = runReferenceCases(draft, day21, content);
    expect(r).toMatchObject({ total: 1, passed: 0, failed: 1, differs: 1 });
  });
});
