// FR-169 travel acceptance through the service path (010 T034; H-3, H-4, SC-010-001) [US-052] [US-053] [FR-160]
// [FR-161] [FR-162] [FR-163] [FR-167] [FR-169] [NFR-028]. Every `kind: travel` reference case of the rules engine is
// converted into in-memory pets and records behind the 009 fake table plus a published catalogue, then run through
// the real service path `loadOwnedPets / loadFactsFor -> evaluateTrip -> buildChecklist -> toCheckResultView`.
// The clock is injected from the case's `today` (default: the entry date). Assertions are written from the case, not
// copied from the engine runner: statuses, the exact ordered checklist, the rules version recorded, staleness,
// worst-item-wins, ECH-1 and NB-1. A case the service path cannot express is listed in `UNEXPRESSIBLE`, never weakened.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BUNDLED_CATALOGS,
  applyLastVerified,
  type TravelCase,
} from '@truffe-pet-health/rules-engine';
import { deriveModel } from '@truffe-pet-health/shared/pets/passport';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { resetRulesCaches } from '../rules/catalog.ts';
import { setRulesClock } from '../rules/common.ts';
import { bundledReferenceCases } from '../rules/reference-cases.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { evaluateTrip, type Evaluation } from './evaluate.ts';
import type { ResultCore, StoredItem } from './hash.ts';
import { toCheckResultView } from './view.ts';
import {
  PET,
  SEED,
  SUB,
  addPet,
  addTreatment,
  addVersions,
  installTravelDb,
  makeVersion,
  newTravelDb,
  type TravelDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);

const CASES = bundledReferenceCases().filter((c): c is TravelCase => c.kind === 'travel');

/** Cases the service path cannot express, with the reason (filled from `problems`; must stay in sync). */
const UNEXPRESSIBLE: Record<string, string> = {};

// ---------------------------------------------------------------------------
// Conversion of a case into stored data
// ---------------------------------------------------------------------------

type Facts = TravelCase['facts']['pets'][number];
type Item = Record<string, unknown>;

const ECH_INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):00Z$/;
const idOf = (index: number): string => `${PET.slice(0, 24)}${String(index + 1).padStart(2, '0')}`;

/** Why a case cannot go through the loader and the trip input (empty = expressible). */
function problems(c: TravelCase): string[] {
  const out: string[] = [];
  const { directMovementFrom, originCountry } = c.evaluate.trip;
  if (directMovementFrom !== null && directMovementFrom !== originCountry) {
    out.push('directMovementFrom differs from the origin (the trip input only has a boolean)');
  }
  for (const p of c.facts.pets) {
    const passport = p.passport;
    if (passport !== null && passport.model !== 'older-unknown') {
      if (deriveModel(passport.issuedOn) !== passport.model) {
        out.push(`${p.petId}: passport model ${passport.model} is not derived from its issue date`);
      }
    }
    for (const t of p.echinococcusTreatments) {
      if (!ECH_INSTANT.test(t.administeredAt)) {
        out.push(`${p.petId}: treatment instant ${t.administeredAt} is not a whole UTC minute`);
      }
    }
  }
  return out;
}

function storePet(db: TravelDb, p: Facts, id: string): void {
  const birth = p.birthDate;
  const meta: Item = { species: p.species };
  if (birth === null) meta.birthDate = undefined;
  else if (typeof birth === 'string') meta.birthDate = birth;
  else Object.assign(meta, { birthDate: birth.month, birthDateApproximate: true });
  if (p.frenchCategory === 1 || p.frenchCategory === 2) meta.frenchCategory = p.frenchCategory;
  const ident =
    p.identification === null
      ? null
      : {
          type: p.identification.type,
          ...(p.identification.date === null ? {} : { date: p.identification.date }),
        };
  addPet(db, id, meta, ident);

  db.vaccinations.set(
    id,
    p.vaccinations.map((v) => ({ ...v, isRabies: true })),
  );
  if (p.passport !== null) {
    db.passports.set(id, {
      SK: 'PASSPORT#p1',
      number: 'X',
      ...(p.passport.issuedOn === undefined ? {} : { issueDate: p.passport.issuedOn }),
      ...(p.passport.model === 'older-unknown' ? { modelOverride: 'older-unknown' } : {}),
    });
  }
  for (const t of p.echinococcusTreatments) {
    const [, date, time] = ECH_INSTANT.exec(t.administeredAt)!;
    addTreatment(db, id, date!, time!, { zone: 'UTC', administeredBy: t.byVet ? 'vet' : 'owner' });
  }
}

const entryDateOf = (c: TravelCase): string => c.evaluate.trip.entryLocal.slice(0, 10);
const todayOf = (c: TravelCase): string => c.evaluate.today ?? entryDateOf(c);

function seedDb(db: TravelDb, c: TravelCase): void {
  const content = applyLastVerified(
    SEED as unknown as RulesVersionContent,
    c.lastVerified,
  ) as unknown as Record<string, unknown>;
  const entries = BUNDLED_CATALOGS[c.catalog ?? 'single-2026.1'];
  addVersions(
    db,
    entries.map((e) =>
      makeVersion(e.version, e.effectiveFrom, content, { publishedAt: e.publishedAt }),
    ),
  );
  c.facts.pets.forEach((p, i) => storePet(db, p, idOf(i)));
}

async function run(c: TravelCase): Promise<Evaluation> {
  const trip = c.evaluate.trip;
  const out = await evaluateTrip({
    sub: SUB,
    petIds: c.facts.pets.map((_, i) => idOf(i)),
    profileZone: 'Europe/Paris',
    trip: {
      origin: trip.originCountry,
      destination: trip.destinationCountry,
      directFromOrigin: trip.directMovementFrom !== null,
      entryDate: entryDateOf(c),
      entryTime: trip.entryLocal.slice(11, 16),
      returnDate: trip.exitDate ?? null,
    },
  });
  if (out.status !== 'ok') throw new Error(`unexpected outcome ${out.status}`);
  return out.evaluation;
}

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

const suffix = (key: string): string => key.slice(key.lastIndexOf('.') + 1);
const HIDDEN_WHEN_ABSENT = new Set(['not_applicable', 'not_required']);
const TRIP_RULES = new Set(['RULE-TRV-1', 'RULE-NB-1']);

const pick = (source: object | undefined, keys: readonly string[]): Item =>
  Object.fromEntries(keys.map((k) => [k, (source as Item | undefined)?.[k]]));

/** Worst item wins: fail > cannot_determine > action_needed > pass; not_required and not_applicable are ignored. */
function worst(statuses: readonly string[]): string {
  for (const s of ['fail', 'cannot_determine', 'action_needed']) if (statuses.includes(s)) return s;
  return 'pass';
}

/** One rule can feed several items (RULE-TRV-2: species, identification, rabies): its status is the worst of them. */
const RULE_ORDER = [
  'fail',
  'cannot_determine',
  'action_needed',
  'pass',
  'not_required',
  'not_applicable',
];
const ruleStatus = (found: readonly StoredItem[]): string | undefined =>
  RULE_ORDER.find((s) => found.some((i) => i.status === s));

type ExpectedChecklist = NonNullable<TravelCase['expected']['checklist']>;
type ExpectedItem = ExpectedChecklist['trip'][number] | ExpectedChecklist['pets'][string][number];

/** The keys the expected item writes, taken from the actual stored item (the list stays exact and ordered). */
function project(actual: StoredItem, want: ExpectedItem | undefined): Item {
  const out: Item = {
    item: actual.item,
    status: actual.status,
    reasonKey: actual.reasonKey,
    warning: actual.warning,
  };
  if (want?.params) out.params = pick(actual.params, Object.keys(want.params));
  if (want?.actions) out.actions = actual.actions;
  return out;
}

function expectedItem(item: ExpectedItem): Item {
  expect(item.reasonKey.startsWith(`travel:item.${item.item}.`)).toBe(true);
  return { ...item, reasonKey: suffix(item.reasonKey) };
}

const sortDeadlines = <T extends { ruleCode: string; kind: string }>(list: T[]): T[] =>
  [...list].sort((a, b) => `${a.ruleCode}/${a.kind}`.localeCompare(`${b.ruleCode}/${b.kind}`));

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

beforeEach(() => {
  ddb.reset();
  resetRulesCaches();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => {
  setRulesClock(undefined);
  expectAllCommandsSafe(ddb);
});

describe('travel reference cases: coverage of the conversion (H-3)', () => {
  it('[FR-169] every travel reference case goes through the service path, except the listed ones', () => {
    expect(CASES.length).toBe(33);
    const unexpressible: Record<string, string> = Object.fromEntries<string>(
      CASES.map((c): [string, string] => [c.caseId, problems(c).join('; ')]).filter(
        ([, why]) => why !== '',
      ),
    );
    expect(unexpressible).toEqual(UNEXPRESSIBLE);
  });
});

describe.each(CASES.filter((c) => !(c.caseId in UNEXPRESSIBLE)).map((c) => [c.caseId, c] as const))(
  'travel reference case %s',
  (_id, c) => {
    let db: TravelDb;
    let ev: Evaluation;
    const core = (): ResultCore => ev.core;
    const ids = c.facts.pets.map((p, i) => [p.petId, idOf(i)] as const);
    const petResult = (petId: string) =>
      core().pets.find((p) => p.petId === ids.find(([f]) => f === petId)![1]);
    const items = (petId: string): StoredItem[] => petResult(petId)?.items ?? [];
    const view = () => toCheckResultView(core(), `${todayOf(c)}T10:00:00Z`, ev.content, 'en');

    beforeEach(async () => {
      setRulesClock(() => new Date(`${todayOf(c)}T10:00:00Z`));
      db = newTravelDb();
      installTravelDb(ddb, db);
      seedDb(db, c);
      ev = await run(c);
    });

    it('[FR-169] overall result equals the case, in the stored core and in the view', () => {
      expect(core().overall).toBe(c.expected.overall);
      expect(view().overall).toBe(c.expected.overall);
      expect(core().reason).toBeNull();
      expect(ev.resultHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('[FR-160] [FR-169] per-rule statuses, params, deadlines and notes equal the case', () => {
      const e = c.expected;
      for (const [code, status] of Object.entries(e.tripChecks ?? {})) {
        const found = core().tripItems.filter((i) => i.ruleCode === code);
        if (found.length > 0) {
          expect(ruleStatus(found), code).toBe(status);
        } else {
          // The checklist hides what is fine: a passing trip rule or a rule that does not apply.
          expect(
            (TRIP_RULES.has(code) && status === 'pass') || HIDDEN_WHEN_ABSENT.has(status),
            `${code} absent from the checklist but expected ${status}`,
          ).toBe(true);
        }
      }
      for (const [petId, ep] of Object.entries(e.pets ?? {})) {
        const list = items(petId);
        for (const [code, status] of Object.entries(ep.checks ?? {})) {
          const found = list.filter((i) => i.ruleCode === code);
          if (found.length > 0) {
            expect(ruleStatus(found), `${petId} ${code}`).toBe(status);
          } else {
            expect(
              HIDDEN_WHEN_ABSENT.has(status),
              `${petId} ${code} absent from the checklist but expected ${status}`,
            ).toBe(true);
          }
        }
        for (const [code, want] of Object.entries(ep.params ?? {})) {
          // Several items can share a rule (RULE-TRV-2): the params are those of the item that carries them.
          const same = list.filter((i) => i.ruleCode === code);
          const item = same.find((i) => Object.keys(want).every((k) => k in i.params)) ?? same[0];
          expect(pick(item?.params, Object.keys(want)), `${petId} ${code} params`).toEqual(want);
        }
        if (ep.deadlines) {
          const actual = list.flatMap((i) =>
            i.deadlines.map((d) => ({ ruleCode: i.ruleCode, ...d })),
          );
          expect(sortDeadlines(actual), `${petId} deadlines`).toEqual(sortDeadlines(ep.deadlines));
        }
        if (ep.notes) {
          const notes = [
            ...new Set(list.flatMap((i) => (i.warning === undefined ? [] : [i.warning]))),
          ];
          expect(notes.sort(), `${petId} notes`).toEqual([...ep.notes].sort());
        }
      }
      if (e.nationalNotes) {
        const destinations = [...new Set(view().nationalNotes.map((n) => n.destination))];
        expect(destinations.sort()).toEqual([...e.nationalNotes].sort());
      }
    });

    it('[FR-160] [FR-161] [FR-163] checklist: items, statuses, reasons, warnings, deadlines, in order', () => {
      const want = c.expected.checklist;
      if (want === undefined) {
        expect(c.expected.overall).toBe('not_covered');
        expect(core().tripItems).toEqual([]);
        expect(core().pets).toEqual([]);
        expect(view().notCoveredLink).not.toBeNull();
        return;
      }
      expect(core().overall).toBe(want.overall);
      expect(core().tripItems.map((i, n) => project(i, want.trip[n]))).toEqual(
        want.trip.map(expectedItem),
      );
      for (const [petId, list] of Object.entries(want.pets)) {
        expect(
          items(petId).map((i, n) => project(i, list[n])),
          `${petId} checklist`,
        ).toEqual(list.map(expectedItem));
      }
      // Every pet of the case has a result, even without expectations.
      expect(core().pets.map((p) => p.petId)).toEqual(ids.map(([, id]) => id));
      // The wire view carries the same items, with the reason suffix only.
      const wire = view();
      expect(wire.tripItems.map((i) => [i.item, i.status, i.reasonKey])).toEqual(
        want.trip.map((i) => [i.item, i.status, suffix(i.reasonKey)]),
      );
      for (const [petId, list] of Object.entries(want.pets)) {
        const wirePet = wire.pets.find((p) => p.petId === ids.find(([f]) => f === petId)![1]);
        expect(wirePet?.items.map((i) => [i.item, i.status, i.reasonKey])).toEqual(
          list.map((i) => [i.item, i.status, suffix(i.reasonKey)]),
        );
      }
    });

    it('[FR-169] [US-055] the rules version and the selection are recorded', () => {
      const rules = core().rules;
      expect(rules).not.toBeNull();
      expect(rules!.version).toBe(c.expected.rules?.version ?? '2026.1');
      expect(rules!.selection).toBe(c.expected.rules?.selection ?? 'effective');
      expect(ev.versionId).toBe(rules!.version);
      expect(view().rules).toEqual(rules);
    });

    it('[FR-162] stale flags follow the case', () => {
      const rules = core().rules!;
      if (c.expected.rules?.stale !== undefined) {
        expect(rules.stale).toBe(c.expected.rules.stale);
      }
      if (c.expected.rules?.lastVerifiedOn !== undefined) {
        expect(rules.lastVerifiedOn).toBe(c.expected.rules.lastVerifiedOn);
      }
      if (c.caseId === 'stale-ech-1-13-months-travel') {
        const pet = view().pets[0]!;
        const ech = pet.items.find((i) => i.item === 'echinococcus')!;
        expect(ech.rule).toMatchObject({
          code: 'RULE-ECH-1',
          lastVerifiedOn: '2025-11-20',
          stale: true,
          version: '2026.1',
        });
        expect(rules.staleRules).toEqual(['RULE-ECH-1']);
        // The other items were verified on the default date: fresh.
        for (const i of pet.items.filter((x) => x.item !== 'echinococcus')) {
          expect(i.rule?.stale, i.item).toBe(false);
        }
        // The overall is not changed by staleness.
        expect(core().overall).toBe('pass');
      }
    });

    it('[FR-160] worst item wins, for each pet and for the trip', () => {
      if (c.expected.overall === 'not_covered') return;
      const all = [...core().tripItems, ...core().pets.flatMap((p) => p.items)];
      expect(core().overall).toBe(worst(all.map((i) => i.status)));
      for (const p of core().pets) expect(p.overall).toBe(worst(p.items.map((i) => i.status)));
      expect(view().pets.map((p) => p.overall)).toEqual(core().pets.map((p) => p.overall));
    });

    it('[FR-169] the result hash is stable for the same facts', async () => {
      const again = await run(c);
      expect(again.resultHash).toBe(ev.resultHash);
    });
  },
);

// ---------------------------------------------------------------------------
// Named proofs: ECH-1, NB-1, worst-item-wins, stale (H-3, H-4)
// ---------------------------------------------------------------------------

describe('travel reference cases: named proofs', () => {
  const byId = (id: string): TravelCase => CASES.find((c) => c.caseId === id)!;

  async function evaluateCase(id: string): Promise<{ c: TravelCase; ev: Evaluation }> {
    const c = byId(id);
    setRulesClock(() => new Date(`${todayOf(c)}T10:00:00Z`));
    const db = newTravelDb();
    installTravelDb(ddb, db);
    seedDb(db, c);
    return { c, ev: await run(c) };
  }

  it('[FR-167] ECH-1 window is exact at 120 h and 24 h, and fails one hour outside', async () => {
    const status = async (id: string) =>
      (await evaluateCase(id)).ev.core.pets[0]!.items.find((i) => i.item === 'echinococcus')!
        .status;
    ddb.reset();
    expect(await status('ech-120h-exact-pass')).toBe('pass');
    ddb.reset();
    expect(await status('ech-24h-exact-pass')).toBe('pass');
    ddb.reset();
    expect(await status('ech-121h-fail')).toBe('fail');
    ddb.reset();
    expect(await status('ech-22h-before-fail')).toBe('fail');
  });

  it('[FR-167] [NFR-023] ECH-1 across the Dublin DST change counts elapsed hours', async () => {
    const { ev } = await evaluateCase('ech-dst-dublin-2027-03-29-0800');
    const ech = ev.core.pets[0]!.items.find((i) => i.item === 'echinococcus')!;
    expect(ech.status).toBe('pass');
    expect(ev.core.entry).toEqual({
      at: '2027-03-29T07:00:00Z',
      localDate: '2027-03-29',
      zone: 'Europe/Dublin',
    });
    expect(ech.params).toMatchObject({
      windowStart: '2027-03-24T07:00:00Z',
      windowEnd: '2027-03-28T07:00:00Z',
    });
  });

  it('[FR-160] NB-1: five animals pass silently, six give the count item and action_needed', async () => {
    const five = await evaluateCase('nb-5-animals-ok');
    expect(five.ev.core.tripItems).toEqual([]);
    expect(five.ev.core.overall).toBe('pass');
    ddb.reset();
    const six = await evaluateCase('nb-6-animals-checklist-count-item');
    expect(six.ev.core.tripItems).toHaveLength(1);
    expect(six.ev.core.tripItems[0]).toMatchObject({
      item: 'count',
      ruleCode: 'RULE-NB-1',
      status: 'action_needed',
      reasonKey: 'too_many',
      params: { count: 6, maxAnimals: 5 },
    });
    expect(six.ev.core.overall).toBe('action_needed');
  });

  it('[FR-162] [H-4] a RULE-ECH-1 verified 13 months ago marks the result stale without changing it', async () => {
    const { ev } = await evaluateCase('stale-ech-1-13-months-travel');
    expect(ev.core.rules).toMatchObject({
      stale: true,
      lastVerifiedOn: '2025-11-20',
      staleRules: ['RULE-ECH-1'],
    });
    expect(ev.core.overall).toBe('pass');
    const echItem = ev.core.pets[0]!.items.find((i) => i.item === 'echinococcus')!;
    expect(echItem).toMatchObject({ lastVerifiedOn: '2025-11-20', stale: true });
  });
});
