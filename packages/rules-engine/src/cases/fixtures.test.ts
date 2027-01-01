import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import seed from '../../seed/eu-internal-2026.1.json';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { selectVersion } from '../select.ts';
import { loadCatalog, loadReferenceCases, readReferenceCaseFiles } from './fixtures-loader.ts';
import { runReferenceCases } from './runner.ts';
import {
  CATALOG_NAMES,
  PARAM_NAMES,
  ReferenceCaseSchema,
  type ReferenceCase,
  type TravelCase,
} from './schema.ts';

// The 10 cases added by spec 010 T011 (engine 1.1.0, T012).
const NEW_010_IDS: readonly string[] = [
  'us052-spain-ready-legacy-passport',
  'us052-rabies-expires-during-stay-2027-02-20',
  'us052-missing-rabies-cannot-determine',
  'us053-vaccinate-by-2026-12-25',
  'us053-passport-before-2028-01-01',
  'ver-trip-2027-07-10-uses-2027.1',
  'ver-trip-2027-01-10-uses-2026.1',
  'ech-dst-dublin-2027-03-29-0800',
  'nb-6-animals-checklist-count-item',
  'ech-no-treatment-after-window-action-needed',
  'trv-rabies-expired-vaccinate-by-2026-12-25',
  'trv-rabies-missing-valid-until-enter-first',
  'trv-rabies-invalid-vaccinate-by-2026-12-25',
];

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
  it('loads every case and counts at least 79 (CI floor; NFR-028 asks 40)', () => {
    expect(cases.length).toBeGreaterThanOrEqual(79);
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
    expect(cases.filter((c) => c.kind === 'rabies').length).toBe(49);
    expect(cases.filter((c) => c.kind === 'travel').length).toBeGreaterThanOrEqual(30);
    expect(cases.length).toBeGreaterThanOrEqual(79);
    expect(count('ver-')).toBe(7);
    expect(count('stale-')).toBe(5);
  });

  describe('cases added by spec 010 (T011)', () => {
    it('holds the 10 new cases, all of kind travel', () => {
      for (const id of NEW_010_IDS) expect(byId.get(id)?.kind, id).toBe('travel');
    });

    it('writes a checklist on every travel case except not_covered, equal to the overall', () => {
      for (const c of cases) {
        if (c.kind !== 'travel') continue;
        if (c.expected.overall === 'not_covered') {
          expect(c.expected.checklist, c.caseId).toBeUndefined();
        } else {
          expect(c.expected.checklist?.overall, c.caseId).toBe(c.expected.overall);
        }
      }
    });

    it('recomputes the Dublin DST window of 2027-03-29 08:00 in real elapsed hours (Luxon)', () => {
      const c = byId.get('ech-dst-dublin-2027-03-29-0800') as TravelCase;
      const entry = DateTime.fromISO(c.evaluate.trip.entryLocal, { zone: 'Europe/Dublin' });
      expect(entry.toUTC().toISO({ suppressMilliseconds: true })).toBe('2027-03-29T07:00:00Z');
      const start = entry.minus({ hours: 120 });
      const end = entry.minus({ hours: 24 });
      const utc = (d: DateTime) => d.toUTC().toISO({ suppressMilliseconds: true });
      const want = c.expected.pets!.p1!.deadlines!;
      expect(want).toEqual([
        { ruleCode: 'RULE-ECH-1', kind: 'window_start', at: utc(start) },
        { ruleCode: 'RULE-ECH-1', kind: 'window_end', at: utc(end) },
      ]);
      // The clocks change at 2027-03-28T01:00Z: the local start (07:00 GMT) and end (08:00 IST) differ by one hour.
      expect(start.offset).toBe(0);
      expect(end.offset).toBe(60);
      // The recorded treatment is 119.5 elapsed hours before entry: inside the window.
      const given = DateTime.fromISO('2027-03-24T07:30:00Z');
      expect(entry.diff(given, 'hours').hours).toBe(119.5);
    });

    it('expects the version of the entry date for the two version cases', () => {
      for (const [id, version] of [
        ['ver-trip-2027-07-10-uses-2027.1', '2027.1'],
        ['ver-trip-2027-01-10-uses-2026.1', '2026.1'],
      ] as const) {
        const c = byId.get(id) as TravelCase;
        const entryDate = c.evaluate.trip.entryLocal.slice(0, 10);
        const sel = selectVersion(loadCatalog('two-versions'), entryDate, c.evaluate.today);
        expect(sel?.entry.version, id).toBe(version);
        expect(c.expected.rules).toEqual({ version, selection: 'effective' });
      }
    });

    it('derives the FR-161 date deadlines from the facts (Luxon)', () => {
      const vac = byId.get('us053-vaccinate-by-2026-12-25') as TravelCase;
      const entry = DateTime.fromISO(vac.evaluate.trip.entryLocal.slice(0, 10), { zone: 'utc' });
      expect(entry.minus({ days: seed.rules['RULE-RAB-3'].params.waitingDays }).toISODate()).toBe(
        '2026-12-25',
      );
      const missing = byId.get('us052-missing-rabies-cannot-determine') as TravelCase;
      expect(missing.expected.pets!.max!.deadlines).toEqual([
        { ruleCode: 'RULE-TRV-2', kind: 'vaccinate_by', date: '2026-11-29' },
      ]);
    });

    it('rejects a date deadline carrying an instant and an instant deadline carrying a date', () => {
      const bad = structuredClone(byId.get('us053-vaccinate-by-2026-12-25')) as unknown as {
        expected: { pets: { max: { deadlines: Record<string, unknown>[] } } };
      };
      bad.expected.pets.max.deadlines = [
        { ruleCode: 'RULE-TRV-2', kind: 'vaccinate_by', at: '2026-12-25T00:00:00Z' },
      ];
      expect(ReferenceCaseSchema.safeParse(bad).success).toBe(false);
    });

    it('rejects a checklist whose overall differs from the overall or names an unknown pet', () => {
      const base = structuredClone(byId.get('us052-spain-ready-legacy-passport')) as unknown as {
        expected: { checklist: { overall: string; pets: Record<string, unknown> } };
      };
      const a = structuredClone(base);
      a.expected.checklist.overall = 'fail';
      expect(ReferenceCaseSchema.safeParse(a).success).toBe(false);
      const b = structuredClone(base);
      b.expected.checklist.pets.ghost = [];
      expect(ReferenceCaseSchema.safeParse(b).success).toBe(false);
    });
  });

  // Rabies cases run in `rabies/cases.test.ts`; the whole set runs in `runner.test.ts` (T016).

  describe('travel cases against the engine 1.1.0 with the real rabies engine (T012, T015, T016)', () => {
    const version = RulesVersionContentSchema.parse(seed);
    const travelCases = cases.filter((c): c is TravelCase => c.kind === 'travel');

    it('covers the 33 travel cases: 20 of 009 and 13 of 010', () => {
      expect(travelCases).toHaveLength(33);
      expect(travelCases.filter((c) => NEW_010_IDS.includes(c.caseId))).toHaveLength(13);
    });

    // The runner compares exactly the keys a case writes: rules, per-rule results, deadlines, notes and the checklist.
    it.each(travelCases.map((c) => [c.caseId, c] as const))('[NFR-028] [FR-169] %s', (_id, c) => {
      const r = runReferenceCases(version, [c]);
      expect(r.results[0]!.actual).toEqual(r.results[0]!.expected);
      expect(r.results[0]!.status).toBe('passed');
    });
  });
});
