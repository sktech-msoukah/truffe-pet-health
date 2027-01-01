// FR-079 static check (CL-11): no code reads conditions together with medications or vaccinations. The condition
// fields live in `conditions.ts`, in the record view (`view.ts`) and in the health status (`health-status.ts`) only;
// `conditions.ts` knows nothing about the other categories; no course, appointment, timeline or vaccination code
// imports it. The web half of the rule is checked in the web tests (T022, T023).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'test-helpers.ts')
  .map((file) => ({
    file,
    code: readFileSync(join(dir, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s\/\/.*$/gm, ''),
  }));

/** Modules that may name the condition fields. */
const CONDITION_READERS = new Set([
  'conditions.ts',
  'view.ts',
  'title-text.ts',
  'health-status.ts',
]);
/** Modules that may import `conditions.ts` (dispatch by category, and the health status list). */
const CONDITION_IMPORTERS = new Set(['create.ts', 'update.ts', 'health-status.ts']);
const CONDITION_FIELDS =
  /\b(conditionType|resolvedOn|ConditionCreate\w*|ConditionPatch\w*|CONDITION_TYPES|CONDITION_STATUSES|ActiveCondition\w*|since)\b/;
const OTHER_CATEGORIES =
  /\b(vaccination|medication|antiparasitic|dosage\w*|valences?|booster|isRabies|doseSeriesId|echinococcus\w*)\b/i;

describe('[FR-079] no interpretation of conditions next to treatments (CL-11)', () => {
  it('only the condition module, the view and the health status name the condition fields', () => {
    const offenders = sources
      .filter((s) => !CONDITION_READERS.has(s.file) && CONDITION_FIELDS.test(s.code))
      .map((s) => s.file);
    expect(offenders).toEqual([]);
  });

  it('the condition module names no other category, dosage, valence or rabies field', () => {
    const conditions = sources.find((s) => s.file === 'conditions.ts');
    expect(conditions).toBeDefined();
    expect(OTHER_CATEGORIES.exec(conditions!.code)?.[0]).toBeUndefined();
  });

  it('only the dispatching modules import the condition module', () => {
    const importers = sources
      .filter((s) => s.code.includes("from './conditions.ts'"))
      .map((s) => s.file);
    expect(importers.filter((f) => !CONDITION_IMPORTERS.has(f))).toEqual([]);
    expect(importers).toEqual(expect.arrayContaining(['create.ts', 'update.ts']));
  });

  it('course, appointment, timeline and vaccination code never touches a condition', () => {
    for (const name of ['courses.ts', 'appointments.ts', 'timeline.ts', 'vaccination.ts']) {
      const source = sources.find((s) => s.file === name);
      if (source === undefined) continue; // written by a later task: checked as soon as it exists
      expect(source.code).not.toMatch(/conditions\.ts|'condition'|CONDITION_/);
    }
  });
});
