import { describe, expect, it } from 'vitest';
import seed from '../../seed/eu-internal-2026.1.json';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { evaluateTravel } from '../travel/evaluate.ts';
import { versionForCase } from './apply.ts';
import { rabiesEvaluatorFor } from '../rabies/travel-adapter.ts';
import type { TravelResult } from '../travel/types.ts';
import { loadCatalog, loadReferenceCases, readReferenceCaseFiles } from './fixtures-loader.ts';
import {
  CATALOG_NAMES,
  PARAM_NAMES,
  ReferenceCaseSchema,
  type ReferenceCase,
  type TravelCase,
} from './schema.ts';

// Plan "Reference case catalogue": the 64 case ids that must exist (T013). Extra cases are allowed.
const PLAN_CASE_IDS = [
  // US-051 values (12)
  'rab-us051-not-yet-valid-2026-03-21',
  'rab-us051-valid-92-days-2026-11-28',
  'rab-us051-checks-explanation',
  'rab-before-chip',
  'rab-too-young',
  'rab-approx-birth-to-verify',
  'rab-booster-on-time',
  'rab-late-booster-expired-2027-03-04',
  'rab-late-booster-not-yet-valid-2027-03-25',
  'rab-vet-valid-from-later',
  'rab-missing-valid-until',
  'rab-invalid-then-valid',
  // boundaries (14)
  'rab-day-20-not-yet-valid',
  'rab-day-21-valid',
  'rab-age-83-days-fail',
  'rab-age-84-days-pass',
  'rab-chip-same-day-pass',
  'rab-valid-until-inclusive',
  'rab-day-after-valid-until-expired',
  'rab-leap-year-valid-from-0229',
  'rab-leap-birth-0229-age-84',
  'rab-approx-birth-certain-fail',
  'rab-vet-valid-from-earlier-ignored',
  'rab-two-same-date-by-id',
  'rab-future-record-ignored',
  'rab-month-end-31',
  // data and classification (12)
  'rab-no-identification',
  'rab-no-ident-date',
  'rab-no-birth-date',
  'rab-no-vaccination',
  'rab-tattoo-before-cutoff-to-verify',
  'rab-tattoo-after-cutoff-invalid',
  'rab-dose1-without-dose2',
  'rab-dose2-two-dose-protocol',
  'rab-user-booster-no-previous',
  'rab-user-booster-after-expiry-primary',
  'rab-booster-during-wait',
  'rab-previous-without-valid-until-unknown',
  // version selection (4) and staleness (3)
  'ver-2027-07-10-uses-2027.1',
  'ver-2027-01-10-uses-2026.1',
  'ver-before-all-current-fallback',
  'ver-same-effective-date-latest-published',
  'stale-13-months-warning',
  'stale-11-months-no-warning',
  'stale-missing-date',
  // travel kinds for 010 (19)
  'trv-spain-ready-no-ech',
  'ech-ireland-window-15-to-19-dec',
  'ech-22h-before-fail',
  'ech-24h-exact-pass',
  'ech-120h-exact-pass',
  'ech-121h-fail',
  'ech-owner-administered-action',
  'ech-direct-fi-to-no-exempt',
  'ech-cat-not-applicable',
  'ech-dst-dublin-2027-03-29',
  'psp-legacy-before-2028-pass',
  'psp-legacy-2028-02-01-fail',
  'psp-unknown-model-cannot-determine',
  'nb-6-animals-warning',
  'nb-5-animals-ok',
  'yng-10-weeks-cannot-determine',
  'trv-not-covered-us',
  'trv-rabies-expires-during-stay',
  'nat-fr-category-1-note',
];

const cases = loadReferenceCases();
const byId = new Map(cases.map((c) => [c.caseId, c]));

function* paramKeys(c: ReferenceCase): Generator<string> {
  const maps: (Record<string, unknown> | undefined)[] = [];
  if (c.kind === 'rabies') {
    maps.push(c.expected.params);
    for (const v of Object.values(c.expected.vaccinations ?? {})) maps.push(v.params);
  } else {
    for (const p of Object.values(c.expected.pets ?? {})) maps.push(p.params);
  }
  for (const m of maps)
    for (const rule of Object.values(m ?? {})) yield* Object.keys(rule as object);
}

describe('reference case fixtures [NFR-028] [FR-201]', () => {
  it('loads every case and counts at least 48 (CI floor; NFR-028 asks 40)', () => {
    expect(cases.length).toBeGreaterThanOrEqual(48);
    expect(PLAN_CASE_IDS).toHaveLength(64);
  });

  it('holds every case of the plan catalogue', () => {
    const missing = PLAN_CASE_IDS.filter((id) => !byId.has(id));
    expect(missing).toEqual([]);
  });

  it('names each file after its caseId, with unique ids', () => {
    const files = readReferenceCaseFiles().map(([f]) => f);
    expect(files).toEqual(cases.map((c) => `${c.caseId}.json`));
    expect(new Set(cases.map((c) => c.caseId)).size).toBe(cases.length);
  });

  it('validates each case against the Zod schema', () => {
    for (const [file, json] of readReferenceCaseFiles()) {
      const r = ReferenceCaseSchema.safeParse(json);
      expect(r.success, `${file}: ${r.success ? '' : r.error.message}`).toBe(true);
    }
  });

  it('rejects an unknown check parameter name and an unknown rule code', () => {
    const base = structuredClone(byId.get('rab-before-chip')) as unknown as Record<string, unknown>;
    const bad = structuredClone(base) as { expected: { params: Record<string, unknown> } };
    bad.expected.params = { 'RULE-RAB-1': { identification_date: '2026-03-05' } };
    expect(ReferenceCaseSchema.safeParse(bad).success).toBe(false);
    const bad2 = structuredClone(base) as { expected: { checks: Record<string, unknown> } };
    bad2.expected.checks = { 'RULE-XXX-1': 'fail' };
    expect(ReferenceCaseSchema.safeParse(bad2).success).toBe(false);
  });

  it('uses only the i18n parameter names in expected check params', () => {
    const allowed = new Set<string>(PARAM_NAMES);
    for (const c of cases)
      for (const k of paramKeys(c)) expect(allowed.has(k), `${c.caseId}: ${k}`).toBe(true);
  });

  it('references existing catalogue fixtures, each well formed', () => {
    for (const name of CATALOG_NAMES) expect(() => loadCatalog(name)).not.toThrow();
    for (const c of cases) if (c.catalog) expect(CATALOG_NAMES).toContain(c.catalog);
    expect(loadCatalog('two-versions').map((e) => e.version)).toEqual(['2026.1', '2027.1']);
    expect(loadCatalog('none')).toEqual([]);
  });

  it('covers every NFR-028 boundary', () => {
    const need = [
      'rab-day-21-valid',
      'rab-age-84-days-pass',
      'ech-24h-exact-pass',
      'ech-120h-exact-pass',
      'ech-direct-fi-to-no-exempt',
      'psp-legacy-2028-02-01-fail',
      'ech-dst-dublin-2027-03-29',
      'rab-leap-year-valid-from-0229',
      'rab-approx-birth-to-verify',
    ];
    for (const id of need) expect(byId.has(id), id).toBe(true);
  });

  it('keeps the seed parameters the cases rely on (no drift between fixtures and seed)', () => {
    expect(seed.rules['RULE-RAB-3'].params.waitingDays).toBe(21);
    expect(seed.rules['RULE-RAB-2'].params.minAgeDays).toBe(84);
    expect(seed.rules['RULE-ECH-1'].params).toMatchObject({ minHours: 24, maxHours: 120 });
    expect(seed.rules['RULE-PSP-1'].params.legacyAcceptedUntil).toBe('2028-01-01');
    expect(seed.rules['RULE-NB-1'].params.maxAnimals).toBe(5);
    expect(seed.rules['RULE-ID-1'].params).toMatchObject({
      tattooCutoffDate: '2011-07-03',
      transponderTransitionDate: '2026-04-22',
    });
    expect(Object.keys(seed.rules).sort()).toEqual([...RULE_CODES].sort());
    expect(seed.nationalNotes.map((n) => n.destination)).toContain('FR');
  });

  it('counts the cases by group', () => {
    const count = (p: string) => cases.filter((c) => c.caseId.startsWith(p)).length;
    expect(cases.filter((c) => c.kind === 'rabies').length).toBe(48);
    expect(cases.filter((c) => c.kind === 'travel').length).toBe(20);
    expect(count('ver-')).toBe(5);
    expect(count('stale-')).toBe(5);
  });

  // Rabies cases run in `rabies/cases.test.ts`; the whole set runs in `runner.test.ts` (T016).

  describe('travel cases against evaluateTravel with the real rabies engine (T015, T016)', () => {
    const version = RulesVersionContentSchema.parse(seed);
    const travelCases = cases.filter((c): c is TravelCase => c.kind === 'travel');
    // Subset comparison of exactly the keys a case writes.
    const subset = (r: TravelResult, c: TravelCase) => {
      const e = c.expected;
      const out: Record<string, unknown> = { overall: r.overall };
      if (e.tripChecks)
        out.tripChecks = Object.fromEntries(
          Object.keys(e.tripChecks).map((k) => [
            k,
            r.tripItems.find((i) => i.ruleCode === k)?.status,
          ]),
        );
      if (e.nationalNotes)
        out.nationalNotes = [...new Set(r.nationalNotes.map((n) => n.destination))];
      if (e.pets) {
        out.pets = Object.fromEntries(
          Object.entries(e.pets).map(([id, ep]) => {
            const p = r.pets.find((x) => x.petId === id);
            const o: Record<string, unknown> = {};
            if (ep.rabies) o.rabies = p?.rabies.status;
            if (ep.checks)
              o.checks = Object.fromEntries(
                Object.keys(ep.checks).map((k) => [
                  k,
                  p?.items.find((i) => i.ruleCode === k)?.status,
                ]),
              );
            if (ep.params)
              o.params = Object.fromEntries(
                Object.entries(ep.params).map(([k, want]) => {
                  const got = p?.items.find((i) => i.ruleCode === k)?.params ?? {};
                  return [
                    k,
                    Object.fromEntries(
                      Object.keys(want).map((n) => [n, (got as Record<string, unknown>)[n]]),
                    ),
                  ];
                }),
              );
            if (ep.deadlines)
              o.deadlines = (p?.items ?? []).flatMap((i) => i.deadlines).map((d) => ({ ...d }));
            if (ep.notes) o.notes = p?.notes;
            return [id, o];
          }),
        );
      }
      return out;
    };

    it('covers the 20 travel cases', () => expect(travelCases).toHaveLength(20));

    it.each(travelCases.map((c) => [c.caseId, c] as const))('[NFR-028] [FR-169] %s', (_id, c) => {
      const entryDate = c.evaluate.trip.entryLocal.slice(0, 10);
      const today = c.evaluate.today ?? entryDate;
      const engineVersion = versionForCase(
        c,
        loadCatalog(c.catalog ?? 'single-2026.1'),
        version,
        entryDate,
        today,
      );
      const result = evaluateTravel({ pets: c.facts.pets, trip: c.evaluate.trip }, version, {
        today,
        rabies: rabiesEvaluatorFor(engineVersion, today),
      });
      expect(subset(result, c)).toEqual(subset2(c));
    });

    // The expected side, in the same shape (fields the case writes only).
    function subset2(c: TravelCase) {
      const e = c.expected;
      const out: Record<string, unknown> = { overall: e.overall };
      if (e.tripChecks) out.tripChecks = e.tripChecks;
      if (e.nationalNotes) out.nationalNotes = e.nationalNotes;
      if (e.pets)
        out.pets = Object.fromEntries(
          Object.entries(e.pets).map(([id, ep]) => {
            const o: Record<string, unknown> = {};
            if (ep.rabies) o.rabies = ep.rabies;
            if (ep.checks) o.checks = ep.checks;
            if (ep.params) o.params = ep.params;
            if (ep.deadlines) o.deadlines = ep.deadlines;
            if (ep.notes) o.notes = ep.notes;
            return [id, o];
          }),
        );
      return out;
    }
  });
});
