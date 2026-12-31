// Reference case runner (spec 009 CL-20, CL-01, D7) [FR-201] [NFR-028]: runs the reference cases against a rules
// content and, when given, against the content it is compared with. Pure and Node-free (the cases and the content
// are passed in), so CI, the back office run and the unit tests share it.
//
// - `passed` / `failed`: the actual result of the case under `content` equals / does not equal what the case writes.
//   Expectations are SUBSET assertions: exactly the keys a case writes are compared (see `schema.ts`).
// - `differs`: the full actual result under `content` is not equal to the one under `previousContent` (false without
//   `previousContent`). "Result" means the outcome: statuses, validity dates, missing data, actions, deadlines and
//   notes. Explanation parameters and the `rules` block (versions, verification dates) are left out of it.
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { evaluateRabies } from '../rabies/evaluate.ts';
import { rabiesEvaluatorFor } from '../rabies/travel-adapter.ts';
import { buildChecklist } from '../travel/checklist.ts';
import { evaluateTravel } from '../travel/evaluate.ts';
import type { ChecklistItem, TravelChecklist, TravelResult } from '../travel/types.ts';
import type { EngineVersion, RabiesEvaluation } from '../types.ts';
import { applyLastVerified, versionForCase } from './apply.ts';
import { BUNDLED_CATALOGS } from './catalogs.ts';
import type { CatalogEntry, CatalogName, RabiesCase, ReferenceCase, TravelCase } from './schema.ts';

export interface CaseResult {
  caseId: string;
  title: string;
  kind: ReferenceCase['kind'];
  status: 'passed' | 'failed';
  differs: boolean;
  /** What the case writes, in the shape of `actual`. */
  expected: unknown;
  /** The same keys of the actual result (summary). */
  actual: unknown;
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  differs: number;
  results: CaseResult[];
}

export interface RunOptions {
  /** Defaults to the bundled catalogue fixtures. */
  catalogs?: Readonly<Record<CatalogName, readonly CatalogEntry[]>> | undefined;
}

type Catalogs = NonNullable<RunOptions['catalogs']>;
type Json = Record<string, unknown>;

function pick(source: object | undefined, keys: readonly string[]): Json {
  const out: Json = {};
  for (const k of keys) out[k] = (source as Json | undefined)?.[k];
  return out;
}

/** Key-sorted JSON: equal values give equal strings (`undefined` properties are dropped). */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

function evaluateRabiesCase(c: RabiesCase, content: RulesVersionContent, catalogs: Catalogs) {
  const today = c.evaluate.today ?? c.evaluate.date;
  const version = versionForCase(
    c,
    catalogs[c.catalog ?? 'single-2026.1'],
    content,
    c.evaluate.date,
    today,
  );
  return evaluateRabies(c.facts, version, { date: c.evaluate.date, today });
}

function evaluateTravelCase(c: TravelCase, content: RulesVersionContent, catalogs: Catalogs) {
  const entryDate = c.evaluate.trip.entryLocal.slice(0, 10);
  const today = c.evaluate.today ?? entryDate;
  const version = versionForCase(
    c,
    catalogs[c.catalog ?? 'single-2026.1'],
    content,
    entryDate,
    today,
  );
  const facts = { pets: c.facts.pets, trip: c.evaluate.trip };
  const applied = applyLastVerified(content, c.lastVerified);
  const result = evaluateTravel(facts, applied, {
    today,
    rabies: rabiesEvaluatorFor(version, today),
  });
  return { result, checklist: buildChecklist(result, facts, applied), version };
}

interface TravelRun {
  result: TravelResult;
  checklist: TravelChecklist;
  version: EngineVersion | null;
}

// ---------------------------------------------------------------------------
// Projections: the keys a case writes, for the expected and the actual side
// ---------------------------------------------------------------------------

const RABIES_SCALARS = [
  'validFrom',
  'validUntil',
  'daysLeft',
  'endedOn',
  'computedValidFrom',
  'vetValidFrom',
  'failedRule',
  'vaccinationId',
] as const;

function rabiesExpected(c: RabiesCase): Json {
  const e = c.expected;
  const out: Json = { status: e.status };
  for (const k of RABIES_SCALARS) if (e[k] !== undefined) out[k] = e[k];
  if (e.missing) out.missing = e.missing;
  if (e.actions) out.actions = e.actions;
  if (e.toVerify) out.toVerify = e.toVerify;
  if (e.checks) out.checks = e.checks;
  if (e.params) out.params = e.params;
  if (e.vaccinations) out.vaccinations = e.vaccinations;
  if (e.rules) out.rules = e.missing?.includes('rules_unavailable') ? null : e.rules;
  return out;
}

function rabiesActual(c: RabiesCase, r: RabiesEvaluation): Json {
  const e = c.expected;
  const out: Json = { status: r.status };
  for (const k of RABIES_SCALARS) if (e[k] !== undefined) out[k] = r[k];
  if (e.missing) out.missing = r.missing;
  if (e.actions) out.actions = r.actions;
  if (e.toVerify) out.toVerify = r.toVerify;
  // The headline checks: RULE-ID-1 and the rules of the decisive vaccination.
  const head = r.checks.filter(
    (k) => k.vaccinationId === undefined || k.vaccinationId === r.decisiveVaccinationId,
  );
  const headOf = (code: string) => head.find((k) => k.ruleCode === code);
  if (e.checks) {
    out.checks = Object.fromEntries(Object.keys(e.checks).map((k) => [k, headOf(k)?.status]));
  }
  if (e.params) {
    out.params = Object.fromEntries(
      Object.entries(e.params).map(([k, want]) => [k, pick(headOf(k)?.params, Object.keys(want))]),
    );
  }
  if (e.vaccinations) {
    out.vaccinations = Object.fromEntries(
      Object.entries(e.vaccinations).map(([id, ev]) => {
        const v = r.vaccinations.find((x) => x.recordId === id);
        const own = (code: string) => v?.checks.find((k) => k.ruleCode === code);
        const o: Json = {};
        if (ev.counts !== undefined) o.counts = v?.counts;
        if (ev.classification) {
          const want: Json = { value: v?.classification?.value };
          if (ev.classification.source) want.source = v?.classification?.source;
          o.classification = want;
        }
        if (ev.checks) {
          o.checks = Object.fromEntries(Object.keys(ev.checks).map((k) => [k, own(k)?.status]));
        }
        if (ev.params) {
          o.params = Object.fromEntries(
            Object.entries(ev.params).map(([k, want]) => [
              k,
              pick(own(k)?.params, Object.keys(want)),
            ]),
          );
        }
        return [id, o];
      }),
    );
  }
  if (e.rules) {
    out.rules =
      r.rules === null
        ? null
        : pick(
            r.rules,
            Object.keys(e.rules).filter((k) => k in e.rules!),
          );
  }
  return out;
}

function travelExpected(c: TravelCase): Json {
  const e = c.expected;
  const out: Json = { overall: e.overall };
  if (e.tripChecks) out.tripChecks = e.tripChecks;
  if (e.nationalNotes) out.nationalNotes = e.nationalNotes;
  if (e.pets) {
    out.pets = Object.fromEntries(
      Object.entries(e.pets).map(([id, ep]) => {
        const o: Json = {};
        for (const k of ['rabies', 'checks', 'params', 'deadlines', 'notes'] as const) {
          if (ep[k] !== undefined) o[k] = ep[k];
        }
        return [id, o];
      }),
    );
  }
  if (e.rules) {
    const rules: Json = {};
    if (e.rules.version !== undefined) rules.version = e.rules.version;
    if (e.rules.selection !== undefined) rules.selection = e.rules.selection;
    out.rules = rules;
  }
  if (e.checklist) {
    const item = (i: ExpectedItem): Json => ({ ...i });
    out.checklist = {
      overall: e.checklist.overall,
      trip: e.checklist.trip.map(item),
      pets: Object.fromEntries(
        Object.entries(e.checklist.pets).map(([id, list]) => [id, list.map(item)]),
      ),
    };
  }
  return out;
}

type Checklist = NonNullable<TravelCase['expected']['checklist']>;
type ExpectedItem = Checklist['trip'][number] | Checklist['pets'][string][number];

/** The keys the expected item writes, taken from the actual item (the list stays exact and ordered). */
function projectItem(a: ChecklistItem, want: ExpectedItem | undefined): Json {
  const out: Json = { item: a.item, status: a.status, reasonKey: a.reasonKey };
  if (want?.warning !== undefined || a.warning !== undefined) out.warning = a.warning;
  if (want?.params) out.params = pick(a.params, Object.keys(want.params));
  if (want?.actions) out.actions = a.actions;
  return out;
}

function projectList(actual: readonly ChecklistItem[], want: readonly ExpectedItem[]): Json[] {
  return actual.map((a, i) => projectItem(a, want[i]));
}

function travelActual(c: TravelCase, { result: r, checklist, version }: TravelRun): Json {
  const e = c.expected;
  const out: Json = { overall: r.overall };
  const tripStatus = (code: string) => r.tripItems.find((i) => i.ruleCode === code)?.status;
  if (e.tripChecks) {
    out.tripChecks = Object.fromEntries(Object.keys(e.tripChecks).map((k) => [k, tripStatus(k)]));
  }
  if (e.nationalNotes) out.nationalNotes = [...new Set(r.nationalNotes.map((n) => n.destination))];
  if (e.pets) {
    out.pets = Object.fromEntries(
      Object.entries(e.pets).map(([id, ep]) => {
        const p = r.pets.find((x) => x.petId === id);
        const item = (code: string) => p?.items.find((i) => i.ruleCode === code);
        const o: Json = {};
        if (ep.rabies) o.rabies = p?.rabies.status;
        if (ep.checks)
          o.checks = Object.fromEntries(Object.keys(ep.checks).map((k) => [k, item(k)?.status]));
        if (ep.params) {
          o.params = Object.fromEntries(
            Object.entries(ep.params).map(([k, want]) => [
              k,
              pick(item(k)?.params, Object.keys(want)),
            ]),
          );
        }
        if (ep.deadlines) o.deadlines = (p?.items ?? []).flatMap((i) => i.deadlines);
        if (ep.notes) o.notes = p?.notes;
        return [id, o];
      }),
    );
  }
  if (e.rules) {
    const rules: Json = {};
    if (e.rules.version !== undefined) rules.version = version?.version;
    if (e.rules.selection !== undefined) rules.selection = version?.selection;
    out.rules = rules;
  }
  if (e.checklist) {
    const want = e.checklist;
    out.checklist = {
      overall: checklist.overall,
      trip: projectList(checklist.trip, want.trip),
      pets: Object.fromEntries(
        Object.keys(want.pets).map((id) => [
          id,
          projectList(checklist.pets.find((p) => p.petId === id)?.items ?? [], want.pets[id]!),
        ]),
      ),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

/** The outcome of a rabies evaluation: what an owner would see change (no explanation params, no `rules`). */
function rabiesOutcome(r: RabiesEvaluation): Json {
  const statuses = (checks: RabiesEvaluation['checks']) =>
    checks.map((k) => [k.ruleCode, k.vaccinationId ?? null, k.status, k.counts ?? null]);
  return {
    status: r.status,
    validFrom: r.validFrom,
    validUntil: r.validUntil,
    daysLeft: r.daysLeft,
    endedOn: r.endedOn,
    computedValidFrom: r.computedValidFrom,
    vetValidFrom: r.vetValidFrom,
    failedRule: r.failedRule,
    missing: r.missing,
    actions: r.actions,
    toVerify: r.toVerify,
    vaccinationId: r.vaccinationId,
    decisiveVaccinationId: r.decisiveVaccinationId,
    classification: r.classification,
    checks: statuses(r.checks),
    vaccinations: r.vaccinations.map((v) => [
      v.recordId,
      v.counts,
      v.failedRule,
      v.validFrom,
      v.validUntil,
      v.classification,
    ]),
  };
}

function travelOutcome(r: TravelResult): Json {
  const items = (list: TravelResult['tripItems']) =>
    list.map((i) => [i.ruleCode, i.status, i.explanationKey, i.deadlines]);
  return {
    overall: r.overall,
    tripItems: items(r.tripItems),
    pets: r.pets.map((p) => [p.petId, p.rabies, items(p.items), p.notes]),
    nationalNotes: r.nationalNotes.map((n) => [n.noteId, n.destination]),
    entry: r.entry,
  };
}

interface Evaluated {
  /** Actual summary on the keys the case writes. */
  actual: Json;
  /** The outcome, for the `differs` comparison. */
  full: unknown;
}

function evaluateCase(
  c: ReferenceCase,
  content: RulesVersionContent,
  catalogs: Catalogs,
): Evaluated {
  if (c.kind === 'rabies') {
    const r = evaluateRabiesCase(c, content, catalogs);
    return { actual: rabiesActual(c, r), full: rabiesOutcome(r) };
  }
  const run = evaluateTravelCase(c, content, catalogs);
  return { actual: travelActual(c, run), full: travelOutcome(run.result) };
}

/**
 * Runs `cases` against `content`; with `previousContent` also counts the cases whose result changed
 * (`differs`). Results keep the order of `cases`.
 */
export function runReferenceCases(
  content: RulesVersionContent,
  cases: readonly ReferenceCase[],
  previousContent?: RulesVersionContent,
  options: RunOptions = {},
): RunSummary {
  const catalogs = options.catalogs ?? BUNDLED_CATALOGS;
  const results = cases.map((c): CaseResult => {
    const expected = c.kind === 'rabies' ? rabiesExpected(c) : travelExpected(c);
    let evaluated: Evaluated;
    try {
      evaluated = evaluateCase(c, content, catalogs);
    } catch {
      return {
        caseId: c.caseId,
        title: c.title,
        kind: c.kind,
        status: 'failed',
        differs: false,
        expected,
        actual: { error: 'engine_error' },
      };
    }
    let differs = false;
    if (previousContent !== undefined) {
      try {
        differs =
          stable(evaluated.full) !== stable(evaluateCase(c, previousContent, catalogs).full);
      } catch {
        differs = true;
      }
    }
    return {
      caseId: c.caseId,
      title: c.title,
      kind: c.kind,
      status: stable(evaluated.actual) === stable(expected) ? 'passed' : 'failed',
      differs,
      expected,
      actual: evaluated.actual,
    };
  });
  const passed = results.filter((r) => r.status === 'passed').length;
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    differs: results.filter((r) => r.differs).length,
    results,
  };
}
