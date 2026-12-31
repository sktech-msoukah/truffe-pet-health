// Fixtures of the travel core tests (not a test file): the 009 fake table plus passports, echinococcus treatments and
// the owner profile, behind the mocked DocumentClient.
import { BatchGetCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import {
  PET,
  SEED,
  SUB,
  addPet,
  addVersions,
  installDb,
  makeVersion,
  newDb,
  type FakeDb,
} from '../rules/test-helpers.ts';

export { PET, SEED, SUB, addPet, addVersions, makeVersion };

type Item = Record<string, unknown>;

export interface TravelDb extends FakeDb {
  passports: Map<string, Item>;
  treatments: Map<string, Item[]>;
  profile: Item | undefined;
  queries: { petId: string; kind: 'vaccination' | 'treatment' | 'passport' }[];
  inFlight: number;
  maxInFlight: number;
  treatmentInputs: Record<string, unknown>[];
}

export function newTravelDb(): TravelDb {
  return {
    ...newDb(),
    passports: new Map(),
    treatments: new Map(),
    profile: { timeZone: 'Europe/Paris', homeCountry: 'FR' },
    queries: [],
    inFlight: 0,
    maxInFlight: 0,
    treatmentInputs: [],
  };
}

export function addTreatment(
  db: TravelDb,
  petId: string,
  date: string,
  time: string,
  extra: Item = {},
): void {
  const list = db.treatments.get(petId) ?? [];
  list.push({ recordId: `t${list.length}`, type: 'echinococcus', date, time, ...extra });
  db.treatments.set(petId, list);
}

const petOf = (pk: unknown): string => String(pk).replace(/^PET#/, '');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Installs the fake table. Extra `GetCommand` keys of the profile are served from `db.profile`. */
export function installTravelDb(ddb: AwsClientStub<DynamoDBDocumentClient>, db: TravelDb): void {
  installDb(ddb, db);
  const base = ddb.on(GetCommand);
  base.callsFake((input: { Key: { PK: string; SK: string }; ConsistentRead?: boolean }) => {
    const { PK, SK } = input.Key;
    if (SK === 'CATALOG') {
      db.catalogReads += 1;
      return { Item: db.catalog };
    }
    if (SK.startsWith('VER#')) {
      db.versionReads.push({ sk: SK, consistent: input.ConsistentRead === true });
      return { Item: db.versions.get(SK) };
    }
    if (SK === 'META') return { Item: db.pets.get(petOf(PK)) };
    if (SK === 'IDENT') return { Item: db.idents.get(petOf(PK)) };
    if (SK === 'PROFILE') return { Item: db.profile };
    return {};
  });
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => {
        const [table, req] = Object.entries(input.RequestItems)[0]!;
        const found = req.Keys.map((k) =>
          k.SK === 'META' ? db.pets.get(petOf(k.PK)) : db.idents.get(petOf(k.PK)),
        ).filter((i) => i !== undefined);
        return { Responses: { [table]: found } };
      },
    );
  ddb.on(QueryCommand).callsFake(async (input: Record<string, unknown>) => {
    const values = input.ExpressionAttributeValues as Record<string, string>;
    const petId = petOf(values[':pk']);
    if (values[':ech'] !== undefined) {
      db.queries.push({ petId, kind: 'treatment' });
      db.treatmentInputs.push(input);
      return { Items: db.treatments.get(petId) ?? [] };
    }
    if (values[':p'] === 'PASSPORT#') {
      db.queries.push({ petId, kind: 'passport' });
      const p = db.passports.get(petId);
      return { Items: p === undefined ? [] : [p] };
    }
    db.queries.push({ petId, kind: 'vaccination' });
    db.inFlight += 1;
    db.maxInFlight = Math.max(db.maxInFlight, db.inFlight);
    await sleep(3);
    db.inFlight -= 1;
    if (db.failQueryFor.has(petId)) throw new Error('boom');
    return { Items: db.vaccinations.get(petId) ?? [] };
  });
}
