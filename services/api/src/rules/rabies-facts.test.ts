// Tests of the rabies facts readers (009 CL-04, data-model 009 AP-12, AP-61, AP-62, T002 F-11) [FR-152] [FR-157]
// [NFR-004].
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  batchGetIdentifications,
  birthDateFact,
  buildRabiesFacts,
  getIdentification,
  loadRabiesFacts,
  queryRabiesVaccinations,
} from './rabies-facts.ts';
import { PET, addPet, addVaccination, installDb, newDb, type FakeDb } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: FakeDb;
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('birthDateFact', () => {
  it('[CL-04] a date, an approximate month, or null', () => {
    expect(birthDateFact({ birthDate: '2025-01-01', birthDateApproximate: false })).toBe(
      '2025-01-01',
    );
    expect(birthDateFact({ birthDate: '2025-01', birthDateApproximate: true })).toEqual({
      month: '2025-01',
      approximate: true,
    });
    expect(birthDateFact({})).toBeNull();
  });
});

describe('queryRabiesVaccinations (AP-12)', () => {
  it('[FR-157] queries LSI2 strongly consistent with the extended projection', async () => {
    addVaccination(db, PET, 'rec1', '2026-05-01', {
      validFrom: '2026-05-22',
      validUntil: '2027-05-01',
      rabiesClassification: 'booster',
    });
    const rows = await queryRabiesVaccinations(PET);
    expect(rows).toEqual([
      {
        recordId: 'rec1',
        date: '2026-05-01',
        validFrom: '2026-05-22',
        validUntil: '2027-05-01',
        rabiesClassification: 'booster',
      },
    ]);
    const input = ddb.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(input?.IndexName).toBe('LSI2');
    expect(input?.ConsistentRead).toBe(true);
    expect(Object.values(input?.ExpressionAttributeNames ?? {}).sort()).toEqual(
      ['date', 'isRabies', 'rabiesClassification', 'recordId', 'validFrom', 'validUntil'].sort(),
    );
  });

  it('follows the pagination and fails after 5 pages', async () => {
    ddb.reset();
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [{ recordId: 'a', date: '2026-01-01' }], LastEvaluatedKey: { k: 1 } })
      .resolves({ Items: [{ recordId: 'b', date: '2026-02-01' }] });
    expect((await queryRabiesVaccinations(PET)).map((r) => r.recordId)).toEqual(['a', 'b']);
    ddb.reset();
    ddb.on(QueryCommand).resolves({ Items: [], LastEvaluatedKey: { k: 1 } });
    await expect(queryRabiesVaccinations(PET)).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('drops an unknown owner classification', async () => {
    addVaccination(db, PET, 'rec1', '2026-05-01', { rabiesClassification: 'weird' });
    expect((await queryRabiesVaccinations(PET))[0]?.rabiesClassification).toBeUndefined();
  });
});

describe('identifications', () => {
  it('[AP-62] reads one IDENT strongly consistent; none gives null', async () => {
    addPet(db, PET);
    expect(await getIdentification(PET)).toEqual({ type: 'microchip', date: '2025-02-01' });
    expect(await getIdentification('other')).toBeNull();
  });

  it('[AP-62] BatchGetItem is strongly consistent, chunked, and retries UnprocessedKeys', async () => {
    addPet(db, 'p1');
    addPet(db, 'p2', {}, null);
    ddb.reset();
    const table = 'main';
    ddb
      .on(BatchGetCommand)
      .resolvesOnce({
        Responses: { [table]: [{ PK: 'PET#p1', type: 'microchip', date: '2025-02-01' }] },
        UnprocessedKeys: { [table]: { Keys: [{ PK: 'PET#p3', SK: 'IDENT' }] } },
      })
      .resolves({ Responses: { [table]: [{ PK: 'PET#p3', type: 'tattoo' }] } });
    const map = await batchGetIdentifications(['p1', 'p2', 'p3']);
    expect(map.get('p1')).toEqual({ type: 'microchip', date: '2025-02-01' });
    expect(map.get('p2')).toBeNull();
    expect(map.get('p3')).toEqual({ type: 'tattoo', date: null });
    const calls = ddb.commandCalls(BatchGetCommand);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args[0].input.RequestItems?.[table]?.ConsistentRead).toBe(true);
  });

  it('fails with 503 when keys stay unprocessed', async () => {
    ddb.reset();
    ddb.on(BatchGetCommand).resolves({
      Responses: { main: [] },
      UnprocessedKeys: { main: { Keys: [{ PK: 'PET#p1', SK: 'IDENT' }] } },
    });
    await expect(batchGetIdentifications(['p1'])).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('issues no write command', async () => {
    addPet(db, PET);
    await loadRabiesFacts(PET, { species: 'dog' });
    await batchGetIdentifications([PET]);
    expect(
      ddb
        .calls()
        .map((c) => c.args[0].constructor.name)
        .every((n) => /^(Get|Query|BatchGet)/.test(n)),
    ).toBe(true);
  });
});

describe('loadRabiesFacts / buildRabiesFacts', () => {
  it('[CL-04] assembles species, birth date, identification and vaccinations', async () => {
    addPet(db, PET);
    addVaccination(db, PET, 'rec1', '2026-05-01');
    const facts = await loadRabiesFacts(PET, { species: 'cat', birthDate: '2025-01-01' });
    expect(facts).toMatchObject({
      species: 'cat',
      birthDate: '2025-01-01',
      identification: { type: 'microchip', date: '2025-02-01' },
    });
    expect(facts.vaccinations).toHaveLength(1);
  });

  it('a given identification skips the IDENT read', async () => {
    await loadRabiesFacts(PET, { species: 'dog' }, null);
    expect(db.idents.size).toBe(0);
    expect(ddb.calls().filter((c) => c.args[0].constructor.name === 'GetCommand')).toHaveLength(0);
  });

  it('[AP-49] keeps only the isRabies items of a shared vaccination query', () => {
    const facts = buildRabiesFacts({ species: 'dog' }, { type: 'microchip', date: '2025-02-01' }, [
      { recordId: 'a', date: '2026-01-01', isRabies: true },
      { recordId: 'b', date: '2026-01-02', isRabies: false },
    ]);
    expect(facts.vaccinations.map((v) => v.recordId)).toEqual(['a']);
  });

  it('[FR-152] [CR-06] an item without isRabies is not a rabies vaccination, as on the route and the dashboard', () => {
    const facts = buildRabiesFacts({ species: 'dog' }, { type: 'microchip', date: '2025-02-01' }, [
      { recordId: 'a', date: '2026-01-01', isRabies: true },
      { recordId: 'b', date: '2026-01-02' },
      { recordId: 'c', date: '2026-01-03', isRabies: null },
    ]);
    expect(facts.vaccinations.map((v) => v.recordId)).toEqual(['a']);
  });
});
