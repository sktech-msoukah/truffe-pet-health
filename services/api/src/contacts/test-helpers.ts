// Fixtures of the contacts tests (not a test file): a small fake table behind the mocked DocumentClient.
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { setTransactSleep } from '../pets/common.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { buildContactItem } from './repository.ts';

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const OTHER_SUB = '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f';
export const PET_A = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const PET_B = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
export const KEY = 'key-0123456789abcdef';
export const CONTACT_ID = idFromKey(SUB, 'contact', KEY);
export const NOW = new Date('2026-12-26T10:00:00.000Z');
export const NOW_ISO = NOW.toISOString();

export const makeContact = (over: Record<string, unknown> = {}): PlainItem => ({
  ...buildContactItem({
    sub: SUB,
    contactId: CONTACT_ID,
    fields: {
      clinicName: 'Clinique du Parc',
      vetName: 'Dr Martin',
      phone: '04 78 00 00 00',
      phoneE164: '+33478000000',
      email: 'accueil@clinique-du-parc.example',
      emergency: false,
    },
    now: '2026-12-01T08:00:00.000Z',
  }),
  ...over,
});

export const makePet = (petId: string, over: Record<string, unknown> = {}): PlainItem => ({
  PK: `PET#${petId}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  version: 3,
  ...over,
});

export interface Db {
  profile: PlainItem;
  pets: Record<string, PlainItem>;
  contacts: PlainItem[];
}

export const newDb = (): Db => ({
  profile: { PK: `USER#${SUB}`, SK: 'PROFILE', homeCountry: 'FR', language: 'fr' },
  pets: { [PET_A]: makePet(PET_A), [PET_B]: makePet(PET_B) },
  contacts: [],
});

/** Get (profile, pet META, contacts), LSI1 and GSI1 queries from `db`; writes resolve empty. */
export const installDb = (ddb: AwsClientStub<DynamoDBDocumentClient>, db: Db): void => {
  setTransactSleep(() => Promise.resolve());
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const { PK, SK } = input.Key;
    if (SK === 'PROFILE') return { Item: db.profile };
    if (SK === 'META') return { Item: db.pets[PK.slice('PET#'.length)] };
    return { Item: db.contacts.find((c) => c.PK === PK && c.SK === SK) };
  });
  ddb.on(QueryCommand).callsFake((input: { IndexName?: string }) => {
    if (input.IndexName === 'LSI1') {
      return {
        Items: [...db.contacts].sort((a, b) => String(a.LSI1SK).localeCompare(String(b.LSI1SK))),
      };
    }
    return {
      Items: Object.values(db.pets).map((p) => ({
        PK: p.PK,
        status: p.status,
        primaryVetContactId: p.primaryVetContactId,
      })),
    };
  });
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
};

export const cancelled = (reasons: PlainItem[]): Error =>
  Object.assign(new Error('canceled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: reasons,
  });
export const conditionFailed = (): Error =>
  Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' });
export const OK = { Code: 'None' };
export const FAILED = { Code: 'ConditionalCheckFailed' };
