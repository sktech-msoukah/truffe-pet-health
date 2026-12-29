// [FR-152] [FR-153] [FR-155] [FR-169] [FR-170] [NFR-023] [NFR-028] Every `kind: rabies` reference case against the
// seed 2026.1 (T013 cases, T014 engine). Expectations are subset assertions: only the keys a case writes are checked.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RulesVersionContentSchema, type RuleCode } from '@truffe-pet-health/shared/rules/version';
import { versionForCase } from '../cases/apply.ts';
import { loadCatalog, loadReferenceCases } from '../cases/fixtures-loader.ts';
import type { RabiesCase } from '../cases/schema.ts';
import { evaluateRabies } from './evaluate.ts';
import type { RabiesEvaluation } from '../types.ts';

const seed = RulesVersionContentSchema.parse(
  JSON.parse(readFileSync(new URL('../../seed/eu-internal-2026.1.json', import.meta.url), 'utf8')),
);
const cases = loadReferenceCases().filter((c): c is RabiesCase => c.kind === 'rabies');

function run(c: RabiesCase): RabiesEvaluation {
  const today = c.evaluate.today ?? c.evaluate.date;
  const catalog = loadCatalog(c.catalog ?? 'single-2026.1');
  const version = versionForCase(c, catalog, seed, c.evaluate.date, today);
  return evaluateRabies(c.facts, version, { date: c.evaluate.date, today });
}

function statuses(checks: RabiesEvaluation['checks'], vaccinationId: string | undefined) {
  const map = new Map<RuleCode, RabiesEvaluation['checks'][number]>();
  for (const k of checks) {
    if (k.vaccinationId === undefined || k.vaccinationId === vaccinationId) map.set(k.ruleCode, k);
  }
  return map;
}

describe('rabies reference cases', () => {
  it('runs 48 cases', () => {
    expect(cases).toHaveLength(48);
  });

  it.each(cases.map((c) => [c.caseId, c] as const))('[NFR-028] %s', (_id, c) => {
    const r = run(c);
    const e = c.expected;
    expect(r.status).toBe(e.status);
    for (const key of [
      'validFrom',
      'validUntil',
      'daysLeft',
      'endedOn',
      'computedValidFrom',
      'vetValidFrom',
      'failedRule',
      'vaccinationId',
    ] as const) {
      if (e[key] !== undefined) expect(r[key], key).toBe(e[key]);
    }
    if (e.missing) expect(r.missing).toEqual(e.missing);
    if (e.actions) expect(r.actions).toEqual(e.actions);
    if (e.toVerify) expect(r.toVerify).toEqual(e.toVerify);

    const head = statuses(r.checks, r.decisiveVaccinationId);
    for (const [code, status] of Object.entries(e.checks ?? {})) {
      expect(head.get(code as RuleCode)?.status, `check ${code}`).toBe(status);
    }
    for (const [code, params] of Object.entries(e.params ?? {})) {
      expect(head.get(code as RuleCode)?.params, `params ${code}`).toMatchObject(params);
    }

    for (const [id, ev] of Object.entries(e.vaccinations ?? {})) {
      const v = r.vaccinations.find((x) => x.recordId === id);
      expect(v, `vaccination ${id}`).toBeDefined();
      if (ev.counts !== undefined) expect(v?.counts).toBe(ev.counts);
      if (ev.classification) {
        expect(v?.classification?.value).toBe(ev.classification.value);
        if (ev.classification.source)
          expect(v?.classification?.source).toBe(ev.classification.source);
      }
      const own = new Map(v?.checks.map((k) => [k.ruleCode, k]));
      for (const [code, status] of Object.entries(ev.checks ?? {})) {
        expect(own.get(code as RuleCode)?.status, `${id} ${code}`).toBe(status);
      }
      for (const [code, params] of Object.entries(ev.params ?? {})) {
        expect(own.get(code as RuleCode)?.params, `${id} params ${code}`).toMatchObject(params);
      }
    }

    if (e.rules) {
      if (e.missing?.includes('rules_unavailable')) expect(r.rules).toBeNull();
      else {
        expect(r.rules).not.toBeNull();
        if (e.rules.version !== undefined) expect(r.rules?.version).toBe(e.rules.version);
        if (e.rules.selection !== undefined) expect(r.rules?.selection).toBe(e.rules.selection);
        if (e.rules.stale !== undefined) expect(r.rules?.stale).toBe(e.rules.stale);
        if (e.rules.lastVerifiedOn !== undefined) {
          expect(r.rules?.lastVerifiedOn).toBe(e.rules.lastVerifiedOn);
        }
      }
    }
  });
});
