// Tests of the travel facts loader (010 CL-06 to CL-08, T002 F-16, F-18) [FR-160] [FR-167] [NFR-010].
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  FACTS_CONCURRENCY,
  loadOwnedPets,
  loadTravelFacts,
  mapLimit,
  queryEchinococcusTreatments,
  resolveLocalInstant,
  toZInstant,
} from './facts.ts';
import {
  PET,
  SUB,
  addPet,
  addTreatment,
  installTravelDb,
  newTravelDb,
  type TravelDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: TravelDb;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newTravelDb();
  installTravelDb(ddb, db);
});
afterEach(() => expectAllCommandsSafe(ddb));

const OPTIONS = {
  entryDate: '2026-12-20',
  profileZone: 'Europe/Paris',
  maxHours: 120,
  today: '2026-12-01',
};

describe('resolveLocalInstant (CL-06)', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it.each(['America/New_York', 'UTC'])(
    '[FR-167] nonexistent, ambiguous and plain local times with TZ=%s',
    (tz) => {
      process.env.TZ = tz;
      // Spring forward: 2027-03-28 01:30 does not exist in Europe/Dublin.
      expect(resolveLocalInstant('2027-03-28', '01:30', 'Europe/Dublin').nonexistent).toBe(true);
      // Fall back: 2027-10-31 01:30 happens twice; the earlier instant (still summer time) wins.
      const ambiguous = resolveLocalInstant('2027-10-31', '01:30', 'Europe/Dublin');
      expect(ambiguous.ambiguous).toBe(true);
      expect(toZInstant(ambiguous.ms)).toBe('2027-10-31T00:30:00Z');
      // Paris: 02:30 is ambiguous on the last Sunday of October, earlier = +02:00.
      expect(toZInstant(resolveLocalInstant('2026-10-25', '02:30', 'Europe/Paris').ms)).toBe(
        '2026-10-25T00:30:00Z',
      );
      const plain = resolveLocalInstant('2026-12-20', '10:00', 'Europe/Dublin');
      expect(plain).toMatchObject({ nonexistent: false, ambiguous: false });
      expect(toZInstant(plain.ms)).toBe('2026-12-20T10:00:00Z');
      expect(toZInstant(resolveLocalInstant('2026-07-01', '10:00', 'Europe/Paris').ms)).toBe(
        '2026-07-01T08:00:00Z',
      );
    },
  );
});

describe('loadOwnedPets (AP-74, F-16)', () => {
  it('[NFR-010] reads META and IDENT of every pet in one strongly consistent BatchGetItem', async () => {
    addPet(db, PET);
    const out = await loadOwnedPets(SUB, [PET]);
    expect(out.status).toBe('ok');
    const calls = ddb.commandCalls(BatchGetCommand);
    expect(calls).toHaveLength(1);
    const req = calls[0]!.args[0].input.RequestItems!.main!;
    expect(req.ConsistentRead).toBe(true);
    expect(req.Keys).toHaveLength(2);
  });

  it('[F-16] a missing pet gives a typed pet_unavailable, not an exception', async () => {
    expect(await loadOwnedPets(SUB, [PET])).toEqual({
      status: 'pet_unavailable',
      petId: PET,
      reason: 'missing',
    });
  });

  it('[NFR-010] another owner gives pet_unavailable (the API answers 404 for the whole request)', async () => {
    addPet(db, PET, { ownerId: 'someone-else' });
    expect(await loadOwnedPets(SUB, [PET])).toMatchObject({
      status: 'pet_unavailable',
      reason: 'not_owner',
    });
  });

  it('[F-16] a deleting pet gives pet_unavailable', async () => {
    addPet(db, PET, { status: 'deleting' });
    expect(await loadOwnedPets(SUB, [PET])).toMatchObject({ reason: 'deleting' });
  });

  it('[NFR-010] one foreign pet among several gives no partial answer', async () => {
    const other = '01HZZZZZZZZZZZZZZZZZZZZZ02';
    addPet(db, PET);
    addPet(db, other, { ownerId: 'someone-else' });
    const out = await loadOwnedPets(SUB, [PET, other]);
    expect(out).toMatchObject({ status: 'pet_unavailable', petId: other });
  });
});

describe('queryEchinococcusTreatments (AP-74, F-18)', () => {
  it('[FR-167] builds the instant from the stored zone, else the profile zone', async () => {
    addTreatment(db, PET, '2026-12-19', '10:30', { zone: 'Europe/Dublin', administeredBy: 'vet' });
    addTreatment(db, PET, '2026-12-18', '10:30', { administeredBy: 'owner' });
    const rows = await queryEchinococcusTreatments(PET, '2026-12-20', 120, 'Europe/Paris');
    expect(rows).toEqual([
      { administeredAt: '2026-12-19T10:30:00Z', byVet: true },
      { administeredAt: '2026-12-18T09:30:00Z', byVet: false },
    ]);
  });

  it('[FR-167] skips a record without a time and ignores an invalid stored zone', async () => {
    addTreatment(db, PET, '2026-12-19', '10:30', { zone: 'Not/AZone', administeredBy: 'vet' });
    db.treatments.get(PET)!.push({ type: 'echinococcus', date: '2026-12-18' });
    const rows = await queryEchinococcusTreatments(PET, '2026-12-20', 120, 'Europe/Paris');
    expect(rows).toEqual([{ administeredAt: '2026-12-19T09:30:00Z', byVet: true }]);
  });

  it('[CL-08] queries LSI2 SC over [entry - ceil(max/24) - 2 days, entry + 1 day] filtered on the type', async () => {
    await queryEchinococcusTreatments(PET, '2026-12-20', 120, 'Europe/Paris');
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input.IndexName).toBe('LSI2');
    expect(input.ConsistentRead).toBe(true);
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':from': 'REC#antiparasitic#2026-12-13',
      ':to': 'REC#antiparasitic#2026-12-21#~',
      ':ech': 'echinococcus',
    });
  });
});

describe('loadTravelFacts (AP-74)', () => {
  it('[FR-160] builds the engine facts: birth date, identification, passport model, vaccinations, treatments', async () => {
    addPet(db, PET, { frenchCategory: 1 });
    db.passports.set(PET, { SK: 'PASSPORT#p1', number: 'X', issueDate: '2024-03-01' });
    db.vaccinations.set(PET, [
      { recordId: 'rec1', date: '2026-05-01', isRabies: true, validUntil: '2027-05-01' },
    ]);
    addTreatment(db, PET, '2026-12-17', '12:00', { administeredBy: 'vet' });
    const out = await loadTravelFacts(SUB, [PET], OPTIONS);
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(out.pets[0]).toMatchObject({
      petId: PET,
      species: 'dog',
      birthDate: '2025-01-01',
      identification: { type: 'microchip', date: '2025-02-01' },
      passport: { model: 'legacy-577-2013', issuedOn: '2024-03-01' },
      vaccinations: [{ recordId: 'rec1', validUntil: '2027-05-01' }],
      echinococcusTreatments: [{ administeredAt: '2026-12-17T11:00:00Z', byVet: true }],
      frenchCategory: 1,
    });
    expect(out.summaries).toEqual([{ petId: PET, name: '', species: 'dog', status: 'active' }]);
  });

  it('[FR-050] a passport with the user override reads as older-unknown; none gives null', async () => {
    addPet(db, PET);
    db.passports.set(PET, {
      SK: 'PASSPORT#p1',
      number: 'X',
      issueDate: '2027-01-01',
      modelOverride: 'older-unknown',
    });
    const out = await loadTravelFacts(SUB, [PET], OPTIONS);
    expect(out.status === 'ok' && out.pets[0]?.passport).toEqual({
      model: 'older-unknown',
      issuedOn: '2027-01-01',
    });
    db.passports.clear();
    const none = await loadTravelFacts(SUB, [PET], OPTIONS);
    expect(none.status === 'ok' && none.pets[0]?.passport).toBeNull();
  });

  it('[NFR-004] reads ten pets with at most five in flight', async () => {
    const ids = Array.from(
      { length: 10 },
      (_, i) => `01HZZZZZZZZZZZZZZZZZZZZZ${String(i).padStart(2, '0')}`,
    );
    for (const id of ids) addPet(db, id);
    const out = await loadTravelFacts(SUB, ids, OPTIONS);
    expect(out.status).toBe('ok');
    expect(db.maxInFlight).toBeLessThanOrEqual(FACTS_CONCURRENCY);
    expect(db.maxInFlight).toBeGreaterThan(1);
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(1);
  });

  it('[F-16] a deleting pet reads no per-pet data', async () => {
    addPet(db, PET, { status: 'deleting' });
    const out = await loadTravelFacts(SUB, [PET], OPTIONS);
    expect(out).toMatchObject({ status: 'pet_unavailable' });
    expect(db.queries).toEqual([]);
  });
});

describe('mapLimit', () => {
  it('keeps the order of the items', async () => {
    const out = await mapLimit([3, 1, 2], 2, async (n) => {
      await new Promise((r) => setTimeout(r, n));
      return n * 2;
    });
    expect(out).toEqual([6, 2, 4]);
  });
});
