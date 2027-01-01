// Tests of the travel evaluation (010 CL-04 to CL-11, CL-14, D2, D14) [FR-160] [FR-162] [FR-166] [FR-167] [FR-169]
// [FR-170] [NFR-004]. The engine and the 009 loaders are real; DynamoDB is the in-memory fake.
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRulesCaches } from '../rules/catalog.ts';
import { setRulesClock } from '../rules/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { evaluateTrip, type Evaluation, type TripInput } from './evaluate.ts';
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
let db: TravelDb;

beforeEach(() => {
  ddb.reset();
  resetRulesCaches();
  process.env.MAIN_TABLE_NAME = 'main';
  setRulesClock(() => new Date('2026-12-01T10:00:00Z'));
  db = newTravelDb();
  installTravelDb(ddb, db);
  addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
  addPet(db, PET);
  db.vaccinations.set(PET, [
    {
      recordId: 'rec1',
      date: '2026-05-01',
      isRabies: true,
      validFrom: '2026-05-22',
      validUntil: '2027-06-01',
    },
  ]);
  db.passports.set(PET, { SK: 'PASSPORT#p1', number: 'X', issueDate: '2026-05-10' });
});
afterEach(() => {
  setRulesClock(undefined);
  expectAllCommandsSafe(ddb);
});

const IRELAND: TripInput = {
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  returnDate: null,
};

async function evaluate(trip: TripInput, profileZone = 'Europe/Paris'): Promise<Evaluation> {
  const out = await evaluateTrip({ sub: SUB, petIds: [PET], trip, profileZone });
  if (out.status !== 'ok') throw new Error(`unexpected ${out.status}`);
  return out.evaluation;
}

const echinococcus = (e: Evaluation) =>
  e.core.pets[0]!.items.find((i) => i.item === 'echinococcus')!;

describe('treatment time zone (CL-07, F-18)', () => {
  it('[FR-167] a record zone of Europe/Dublin counts, not the profile zone', async () => {
    // 10:30 Irish time is 24 h minus 30 min before the entry at 10:00: outside the minimum.
    addTreatment(db, PET, '2026-12-19', '10:30', { zone: 'Europe/Dublin', administeredBy: 'vet' });
    const e = await evaluate(IRELAND);
    expect(echinococcus(e).status).toBe('action_needed');
  });

  it('[FR-167] a record without a zone is read in the profile zone', async () => {
    // Same wall clock in Paris is 09:30Z: 24.5 h before the entry, inside the window.
    addTreatment(db, PET, '2026-12-19', '10:30', { administeredBy: 'vet' });
    const e = await evaluate(IRELAND);
    expect(echinococcus(e)).toMatchObject({ status: 'pass', reasonKey: 'pass' });
  });

  it('[FR-167] a record zone of Europe/Dublin inside the window passes whatever the profile zone', async () => {
    addTreatment(db, PET, '2026-12-17', '12:00', { zone: 'Europe/Dublin', administeredBy: 'vet' });
    const e = await evaluate(IRELAND, 'America/New_York');
    expect(echinococcus(e).status).toBe('pass');
  });
});

describe('entry time (CL-06)', () => {
  it('[FR-167] a nonexistent local time in the destination zone is refused', async () => {
    const out = await evaluateTrip({
      sub: SUB,
      petIds: [PET],
      trip: { ...IRELAND, entryDate: '2027-03-28', entryTime: '01:30' },
      profileZone: 'Europe/Paris',
    });
    expect(out).toEqual({ status: 'invalid', field: 'entryTime', code: 'nonexistent_local_time' });
  });

  it('[FR-167] an ambiguous local time takes the earlier instant, in the result and the windows', async () => {
    const e = await evaluate({ ...IRELAND, entryDate: '2027-10-31', entryTime: '01:30' });
    expect(e.core.entry).toEqual({
      at: '2027-10-31T00:30:00Z',
      localDate: '2027-10-31',
      zone: 'Europe/Dublin',
    });
    expect(e.entryPoint).toMatchObject({ at: '2027-10-31T00:30:00Z', ambiguous: true });
    expect(echinococcus(e).params.entryAt).toBe('2027-10-31T00:30:00Z');
  });

  it('[FR-158] the time is required for a dog entering a RULE-ECH-1 territory', async () => {
    const out = await evaluateTrip({
      sub: SUB,
      petIds: [PET],
      trip: { ...IRELAND, entryTime: null },
      profileZone: 'Europe/Paris',
    });
    expect(out).toEqual({ status: 'invalid', field: 'entryTime', code: 'entry_time_required' });
  });

  it('[FR-158] the time is optional for a cat: 12:00 local time is used', async () => {
    addPet(db, PET, { species: 'cat' });
    const e = await evaluate({ ...IRELAND, entryTime: null });
    expect(e.entryPoint).toMatchObject({
      time: '12:00',
      at: '2026-12-20T12:00:00Z',
      zone: 'Europe/Dublin',
    });
    expect(e.core.pets[0]!.items.some((i) => i.item === 'echinococcus')).toBe(false);
  });

  it('[FR-158] the time is optional outside the RULE-ECH-1 territories', async () => {
    const e = await evaluate({ ...IRELAND, destination: 'ES', entryTime: null });
    expect(e.core.overall).not.toBe('not_covered');
    expect(e.entryPoint.zone).toBe('Europe/Madrid');
  });

  it('[FR-158] the time is optional under the direct-movement exemption', async () => {
    const e = await evaluate({ ...IRELAND, origin: 'FI', entryTime: null });
    expect(echinococcus(e).status).toBe('not_required');
  });
});

describe('version by entry date (CL-09, D2)', () => {
  beforeEach(() => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22'), makeVersion('2027.1', '2027-06-01')]);
  });

  it('[FR-169] the version in force on the entry date is used, selection effective', async () => {
    const early = await evaluate(IRELAND);
    expect(early.core.rules).toMatchObject({ version: '2026.1', selection: 'effective' });
    const late = await evaluate({ ...IRELAND, entryDate: '2027-07-01' });
    expect(late.core.rules).toMatchObject({ version: '2027.1', selection: 'effective' });
    expect(late.versionId).toBe('2027.1');
  });

  it('[FR-169] a version effective after the entry date never applies; none in force gives the current one', async () => {
    const e = await evaluate({ ...IRELAND, entryDate: '2026-01-10' });
    expect(e.core.rules).toMatchObject({ version: '2026.1', selection: 'current_fallback' });
  });
});

describe('stale rules per item (CL-10, FR-170)', () => {
  it('[FR-170] only the item whose rule was verified long ago is stale', async () => {
    const content = structuredClone(SEED) as { rules: Record<string, Record<string, unknown>> };
    for (const rule of Object.values(content.rules)) {
      rule.lastVerified = { date: '2026-11-01', source: 'Official journal' };
    }
    content.rules['RULE-ECH-1']!.lastVerified = { date: '2025-01-01', source: 'Official journal' };
    addVersions(db, [makeVersion('2026.1', '2026-04-22', content)]);
    const e = await evaluate(IRELAND);
    const items = e.core.pets[0]!.items;
    expect(items.find((i) => i.item === 'echinococcus')).toMatchObject({
      stale: true,
      lastVerifiedOn: '2025-01-01',
    });
    expect(items.find((i) => i.item === 'passport')).toMatchObject({
      stale: false,
      lastVerifiedOn: '2026-11-01',
    });
    expect(e.core.rules).toMatchObject({
      stale: true,
      staleRules: ['RULE-ECH-1'],
      lastVerifiedOn: '2025-01-01',
    });
  });

  it('[FR-170] a rule never verified is stale', async () => {
    const e = await evaluate(IRELAND);
    expect(e.core.rules?.stale).toBe(true);
    expect(e.core.rules?.lastVerifiedOn).toBeNull();
  });

  it('[FR-170] rabies items carry the oldest date of the rabies rules', async () => {
    const content = structuredClone(SEED) as { rules: Record<string, Record<string, unknown>> };
    for (const rule of Object.values(content.rules)) {
      rule.lastVerified = { date: '2026-11-01', source: 'Official journal' };
    }
    content.rules['RULE-RAB-1']!.lastVerified = { date: '2025-02-02', source: 'Official journal' };
    addVersions(db, [makeVersion('2026.1', '2026-04-22', content)]);
    const e = await evaluate(IRELAND);
    expect(e.core.pets[0]!.items.find((i) => i.item === 'rabies_entry')).toMatchObject({
      stale: true,
      lastVerifiedOn: '2025-02-02',
    });
    expect(e.core.rules?.staleRules).toContain('RULE-RAB-1');
  });
});

describe('not covered (D14, FR-159)', () => {
  it('[FR-159] a destination outside the pack: no checklist, no per-pet reads', async () => {
    const e = await evaluate({ ...IRELAND, destination: 'CH' });
    expect(e.core).toMatchObject({ overall: 'not_covered', tripItems: [], pets: [], entry: null });
    expect(db.queries).toEqual([]);
    expect(e.entryPoint.zone).toBe('Europe/Paris');
  });

  it('[FR-159] an origin outside the pack is not covered', async () => {
    const e = await evaluate({ ...IRELAND, origin: 'CH' });
    expect(e.core.overall).toBe('not_covered');
  });

  it('[FR-159] a species outside RULE-TRV-1 is not covered', async () => {
    addPet(db, PET, { species: 'rabbit' });
    const e = await evaluate(IRELAND);
    expect(e.core.overall).toBe('not_covered');
  });
});

describe('rules unavailable (CL-11)', () => {
  it('[FR-160] nothing published: cannot_determine, no checklist', async () => {
    db.catalog = undefined;
    const e = await evaluate(IRELAND);
    expect(e.core).toMatchObject({
      overall: 'cannot_determine',
      reason: 'rules_unavailable',
      rules: null,
      pets: [],
      tripItems: [],
    });
    expect(e.content).toBeNull();
    expect(db.queries).toEqual([]);
  });

  it('[FR-160] corrupt content gives the same result', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22', SEED, { sha: 'f'.repeat(64) })]);
    const e = await evaluate(IRELAND);
    expect(e.core.reason).toBe('rules_unavailable');
  });

  it('[FR-160] the ownership check still applies', async () => {
    db.catalog = undefined;
    addPet(db, PET, { ownerId: 'someone-else' });
    const out = await evaluateTrip({
      sub: SUB,
      petIds: [PET],
      trip: IRELAND,
      profileZone: 'Europe/Paris',
    });
    expect(out).toMatchObject({ status: 'pet_unavailable', reason: 'not_owner' });
  });
});

describe('result content (CL-05, CL-12, CL-14)', () => {
  it('[FR-161] items carry the reason suffix, deadlines as {kind, at} and the freshness', async () => {
    const e = await evaluate(IRELAND);
    expect(echinococcus(e)).toMatchObject({
      status: 'action_needed',
      reasonKey: 'missing',
      deadlines: [
        { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
        { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
      ],
    });
    expect(e.core.engineVersion).toBe('1.1.0');
    expect(e.resultHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[FR-166] the national notes of the destination only, and a category 1 dog gets the note under the pet', async () => {
    addPet(db, PET, { frenchCategory: 1 });
    const fr = await evaluate({ ...IRELAND, origin: 'DE', destination: 'FR', entryTime: null });
    expect(fr.core.nationalNoteIds).toEqual(['fr-category-1-dogs']);
    expect(fr.core.pets[0]!.nationalNoteIds).toEqual(['fr-category-1-dogs']);
    const ie = await evaluate(IRELAND);
    expect(ie.core.nationalNoteIds).toEqual([]);
    expect(ie.core.pets[0]!.nationalNoteIds).toBeUndefined();
  });

  it('[NFR-004] reads the profile zone when none is given', async () => {
    db.profile = { timeZone: 'Europe/Madrid', homeCountry: 'FR' };
    addPet(db, PET, { species: 'cat' });
    const out = await evaluateTrip({
      sub: SUB,
      petIds: [PET],
      trip: { ...IRELAND, destination: 'CH', entryTime: null },
    });
    expect(out.status === 'ok' && out.evaluation.entryPoint.zone).toBe('Europe/Madrid');
    expect(ddb.commandCalls(GetCommand).some((c) => c.args[0].input.Key?.SK === 'PROFILE')).toBe(
      true,
    );
  });

  it('[NFR-004] reads nothing but the facts: no write command', async () => {
    await evaluate(IRELAND);
    const names = ddb.calls().map((c) => c.args[0].constructor.name);
    expect(names.filter((n) => /Put|Update|Delete|Transact/.test(n))).toEqual([]);
    expect(ddb.commandCalls(QueryCommand).length).toBeGreaterThan(0);
  });

  it('[NFR-014] logs carry ids and codes only: no pet name, no trip data', async () => {
    addPet(db, PET, { name: 'Rex-Secret-Name' });
    const logs: string[] = [];
    const { logger } = await import('../platform/logger.ts');
    const spies = (['info', 'warn', 'error'] as const).map((level) =>
      vi
        .spyOn(logger, level)
        .mockImplementation((...a: unknown[]) => void logs.push(JSON.stringify(a))),
    );
    try {
      await evaluate(IRELAND);
      await evaluateTrip({
        sub: SUB,
        petIds: ['01HZZZZZZZZZZZZZZZZZZZZZ09'],
        trip: IRELAND,
        profileZone: 'Europe/Paris',
      });
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const all = logs.join('\n');
    expect(all).toContain('TravelEvaluated');
    expect(all).not.toContain('Rex-Secret-Name');
    expect(all).not.toContain('2026-12-20');
    expect(all).not.toContain('10:00');
  });
});
