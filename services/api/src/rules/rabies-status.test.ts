// Tests of the rabies status service (009 D3, CL-04, CL-08, CL-10, CL-11, CL-14) [FR-152] [FR-154] [FR-157] [FR-169]
// [NFR-004].
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { RabiesStatusSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError } from '../platform/errors.ts';
import type { PetMetaItem } from '../platform/ownership.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetRulesCaches, setCatalogClock } from './catalog.ts';
import { computeRabiesSlots, computeRabiesStatus, evaluateFacts } from './rabies-status.ts';
import {
  PET,
  SEED,
  SUB,
  addPet,
  addVaccination,
  addVersions,
  installDb,
  makeVersion,
  newDb,
  type FakeDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: FakeDb;
const owner = { sub: SUB, timeZone: 'Europe/Paris' };
const now = () => new Date('2026-06-15T10:00:00.000Z');

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  resetRulesCaches();
  setCatalogClock(() => 5_000_000);
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => expectAllCommandsSafe(ddb));

const WRITES = new Set([
  'PutCommand',
  'UpdateCommand',
  'DeleteCommand',
  'TransactWriteCommand',
  'BatchWriteCommand',
]);
const expectNoWrite = (): void => {
  expect(ddb.calls().filter((c) => WRITES.has(c.args[0].constructor.name))).toEqual([]);
};

function seedPet(): void {
  addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
  addPet(db, PET);
  addVaccination(db, PET, '01HZZZZZZZZZZZZZZZZZZZZR01', '2026-05-01', { validUntil: '2027-05-01' });
}

describe('computeRabiesStatus', () => {
  it('[FR-152] valid after the waiting period, with the rules used and no write', async () => {
    seedPet();
    const status = await computeRabiesStatus(owner, PET, '2026-06-01', { now });
    expect(RabiesStatusSchema.safeParse(status).success).toBe(true);
    expect(status).toMatchObject({
      petId: PET,
      date: '2026-06-01',
      status: 'valid',
      validUntil: '2027-05-01',
      computedAt: '2026-06-15T10:00:00.000Z',
      rules: { version: '2026.1', selection: 'effective', packId: 'eu-internal' },
    });
    expect(status.rules?.legalBasis.length).toBeGreaterThan(0);
    expectNoWrite();
  });

  it('[FR-152] not yet valid inside the waiting period', async () => {
    seedPet();
    const status = await computeRabiesStatus(owner, PET, '2026-05-10', { now });
    expect(status.status).toBe('not_yet_valid');
    expect(status.validFrom).toBeDefined();
  });

  it('[CL-10] the date defaults to today in the owner zone', async () => {
    seedPet();
    const status = await computeRabiesStatus(
      { ...owner, timeZone: 'Pacific/Auckland' },
      PET,
      undefined,
      {
        now: () => new Date('2026-06-15T20:00:00.000Z'),
      },
    );
    expect(status.date).toBe('2026-06-16');
  });

  it("[CL-10] another owner's pet is a NotFoundError (strongly consistent owner check)", async () => {
    seedPet();
    await expect(
      computeRabiesStatus({ sub: 'intruder', timeZone: 'UTC' }, PET, '2026-06-01'),
    ).rejects.toBeInstanceOf(NotFoundError);
    const get = ddb.calls()[0]?.args[0] as { input: { ConsistentRead?: boolean } };
    expect(get.input.ConsistentRead).toBe(true);
  });

  it('[CL-04] a provided META skips the ownership read', async () => {
    seedPet();
    const pet = db.pets.get(PET) as PetMetaItem;
    await computeRabiesStatus(owner, PET, '2026-06-01', { now, pet });
    expect(
      ddb
        .calls()
        .some((c) => (c.args[0] as { input: { Key?: { SK?: string } } }).input.Key?.SK === 'META'),
    ).toBe(false);
  });

  it('[FR-170] the language selects the legal-basis citations', async () => {
    seedPet();
    const fr = await computeRabiesStatus(owner, PET, '2026-06-01', { now, lang: 'fr' });
    const en = await computeRabiesStatus(owner, PET, '2026-06-01', { now, lang: 'en' });
    expect(fr.rules?.legalBasis[0]?.citations[0]).not.toEqual(
      en.rules?.legalBasis[0]?.citations[0],
    );
  });

  it('[FR-169] an old date uses the version in force then, a date before all falls back (current_fallback)', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22'), makeVersion('2027.1', '2027-06-01')]);
    addPet(db, PET);
    const early = await computeRabiesStatus(owner, PET, '2026-05-01', { now });
    expect(early.rules).toMatchObject({ version: '2026.1', selection: 'effective' });
    const before = await computeRabiesStatus(owner, PET, '2026-01-01', { now });
    expect(before.rules).toMatchObject({ version: '2026.1', selection: 'current_fallback' });
  });

  it('[CL-14] a corrupt checksum gives unknown / rules_unavailable', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22', SEED, { sha: 'a'.repeat(64) })]);
    // the catalogue entry carries the real checksum: make the stored item disagree
    const sk = 'VER#2026.0001';
    db.versions.set(sk, { ...db.versions.get(sk), contentSha256: 'b'.repeat(64) });
    addPet(db, PET);
    const status = await computeRabiesStatus(owner, PET, '2026-06-01', { now });
    expect(status).toMatchObject({
      status: 'unknown',
      missing: ['rules_unavailable'],
      rules: null,
    });
  });

  it('[CL-14] no published version gives unknown / rules_unavailable', async () => {
    addPet(db, PET);
    const status = await computeRabiesStatus(owner, PET, '2026-06-01', { now });
    expect(status).toMatchObject({
      status: 'unknown',
      missing: ['rules_unavailable'],
      rules: null,
    });
  });

  it('[FR-157] a changed identification date changes the next read', async () => {
    seedPet();
    const ok = await computeRabiesStatus(owner, PET, '2026-06-01', { now });
    expect(ok.status).toBe('valid');
    db.idents.set(PET, { PK: `PET#${PET}`, SK: 'IDENT', type: 'microchip', date: '2026-05-15' });
    const after = await computeRabiesStatus(owner, PET, '2026-06-01', { now });
    expect(after.status).not.toBe('valid');
  });

  it('[OQ-13] the owner view carries neither publishedBy nor verification names', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')], {
      verification: {
        '2026.1': {
          'RULE-RAB-3': { date: '2026-05-01', by: 'staff-sub-secret', byName: 'Staff Secret Name' },
        },
      },
    });
    addPet(db, PET);
    addVaccination(db, PET, '01HZZZZZZZZZZZZZZZZZZZZR01', '2026-05-01');
    const json = JSON.stringify(await computeRabiesStatus(owner, PET, '2026-06-01', { now }));
    expect(json).not.toMatch(/publishedBy|staff-sub-secret|Staff Secret Name|byName/);
  });
});

describe('evaluateFacts', () => {
  it('[FR-169] evaluates given facts against a given catalogue', async () => {
    seedPet();
    const { evaluation, content, version } = await evaluateFacts(
      {
        species: 'dog',
        birthDate: '2025-01-01',
        identification: { type: 'microchip', date: '2025-02-01' },
        vaccinations: [{ recordId: 'r1', date: '2026-05-01', validUntil: '2027-05-01' }],
      },
      '2026-06-01',
      { now },
    );
    expect(evaluation.status).toBe('valid');
    expect(content).not.toBeNull();
    expect(version?.version).toBe('2026.1');
  });
});

describe('computeRabiesSlots', () => {
  const ids = Array.from(
    { length: 20 },
    (_, i) => `01HZZZZZZZZZZZZZZZZZZZZ${String(i).padStart(3, '0')}`,
  );

  it('[FR-154] 20 pets with one failing: 19 computed and 1 unknown, no write, one catalogue and one content read', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    for (const id of ids) {
      addPet(db, id);
      addVaccination(db, id, `rec-${id}`, '2026-05-01', { validUntil: '2027-05-01' });
    }
    db.failQueryFor.add(ids[7]!);
    const slots = await computeRabiesSlots(
      owner,
      ids.map((petId) => ({
        petId,
        species: 'dog',
        birthDate: '2025-01-01',
        birthDateApproximate: false,
      })),
      '2026-06-01',
      { now },
    );
    expect(slots.size).toBe(20);
    expect(slots.get(ids[7]!)).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
    expect([...slots.values()].filter((s) => s.status === 'valid')).toHaveLength(19);
    expect(slots.get(ids[0]!)).toMatchObject({
      status: 'valid',
      rulesVersion: '2026.1',
    });
    expect(typeof slots.get(ids[0]!)?.stale).toBe('boolean');
    expect(db.catalogReads).toBe(1);
    expect(db.versionReads).toHaveLength(1);
    expectNoWrite();
  });

  it('[CL-11] valid, not yet valid and unknown slots', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    addPet(db, 'a');
    addVaccination(db, 'a', 'r-a', '2026-05-01', { validUntil: '2027-05-01' });
    addPet(db, 'b');
    addVaccination(db, 'b', 'r-b', '2026-05-30', { validUntil: '2027-05-30' });
    addPet(db, 'c', {}, null);
    const metas = ['a', 'b', 'c'].map((petId) => ({
      petId,
      species: 'dog',
      birthDate: '2025-01-01',
    }));
    const slots = await computeRabiesSlots(owner, metas, '2026-06-01', { now });
    expect(slots.get('a')?.status).toBe('valid');
    expect(slots.get('b')?.status).toBe('not_yet_valid');
    expect(slots.get('c')).toMatchObject({ status: 'unknown', missing: ['identification'] });
  });

  it('[CL-14] rules unavailable: every slot unknown / rules_unavailable', async () => {
    addPet(db, 'a');
    const slots = await computeRabiesSlots(owner, [{ petId: 'a', species: 'dog' }], '2026-06-01', {
      now,
    });
    expect(slots.get('a')).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
  });

  it('a failed IDENT batch isolates every pet as unknown without failing the call', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    addPet(db, 'a');
    ddb.reset();
    installDb(ddb, db);
    const { BatchGetCommand } = await import('@aws-sdk/lib-dynamodb');
    ddb.on(BatchGetCommand).rejects(new Error('boom'));
    const slots = await computeRabiesSlots(owner, [{ petId: 'a', species: 'dog' }], '2026-06-01', {
      now,
    });
    expect(slots.get('a')).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
  });

  it('[FR-154] evaluates at most 5 pets at a time', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    for (const id of ids) addPet(db, id);
    let inFlight = 0;
    let peak = 0;
    ddb.on(QueryCommand).callsFake(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { Items: [] };
    });
    await computeRabiesSlots(
      owner,
      ids.map((petId) => ({ petId, species: 'dog' })),
      '2026-06-01',
      { now },
    );
    expect(peak).toBe(5);
  });

  it('no pets: no read at all', async () => {
    expect((await computeRabiesSlots(owner, [], '2026-06-01', { now })).size).toBe(0);
    expect(ddb.calls()).toHaveLength(0);
  });
});
