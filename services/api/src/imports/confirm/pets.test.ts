// Confirm steps on pets [FR-142] [FR-143] [FR-214] [NFR-034] (CL-15, CL-23): the new pet of a group, the identification
// of an existing pet (fill empty, confirmed correction), the passport. Idempotent writes over the mocked DocumentClient.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/restrict-template-expressions -- untyped mock inputs */
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LimitReachedError, NotFoundError } from '../../platform/errors.ts';
import { canceled, petMeta, PET_ID, SUB } from '../../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

vi.mock('../../platform/app-config.ts', () => ({
  getAppLimits: vi.fn(() => Promise.resolve({ maxActivePets: 10 })),
}));

import { applyIdentification, applyPassport, createPetFromProposal, importPetId } from './pets.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const IMPORT = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const ok = (value: string) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
});
const ident = (fields: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  PK: `IMPORT#${IMPORT}`,
  SK: `PROP#g1#identification#P1`,
  groupId: 'g1',
  recordType: 'identification',
  fields,
  decision: 'accepted',
  edited: {},
  ...over,
});
const LUNA = ident({
  name: ok('Luna'),
  species: ok('chat'),
  sex: ok('femelle'),
  dateOfBirth: ok('2024-01-02'),
  identificationNumber: ok('250269800000678'),
});

const storeOf = (items: Record<string, unknown>[]) => {
  const store = new Map(items.map((i) => [`${i.PK}|${i.SK}`, i]));
  ddb.on(GetCommand).callsFake((i: any) => ({ Item: store.get(`${i.Key.PK}|${i.Key.SK}`) }));
  return store;
};
const updates = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input as any);

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('createPetFromProposal (CL-15)', () => {
  it('[FR-142] creates the pet only at confirm: META + identification + counters in one transaction, with a deterministic id', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const petId = await createPetFromProposal({
      sub: SUB,
      importId: IMPORT,
      groupId: 'g1',
      proposal: LUNA,
      now: NOW,
    });
    expect(petId).toBe(importPetId(SUB, IMPORT, 'g1'));
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(3);
    expect(items[0]!.Put!.Item).toMatchObject({
      PK: `PET#${petId}`,
      SK: 'META',
      ownerId: SUB,
      status: 'active',
      name: 'Luna',
      species: 'cat',
      sex: 'female',
      birthDate: '2024-01-02',
      version: 1,
    });
    expect(items[1]!.Put!.Item).toMatchObject({
      SK: 'IDENT',
      normalisedNumber: '250269800000678',
      type: 'microchip',
    });
    expect(items[2]!.Update!.ConditionExpression).toContain('#active < :max');
  });

  it('[NFR-034] a replay (the pet of this group exists for this owner) returns the same id; a foreign item is 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: petMeta({ ownerId: SUB }) },
          { code: 'None' },
          { code: 'None' },
        ]),
      );
    const id = await createPetFromProposal({
      sub: SUB,
      importId: IMPORT,
      groupId: 'g1',
      proposal: LUNA,
      now: NOW,
    });
    expect(id).toBe(importPetId(SUB, IMPORT, 'g1'));
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: petMeta({ ownerId: 'other' }) },
          { code: 'None' },
          { code: 'None' },
        ]),
      );
    await expect(
      createPetFromProposal({
        sub: SUB,
        importId: IMPORT,
        groupId: 'g1',
        proposal: LUNA,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-142] the active-pets limit lost to a race is 409 LIMIT_REACHED active_pets', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'None' }, { code: 'None' }, { code: 'ConditionalCheckFailed' }]));
    await expect(
      createPetFromProposal({
        sub: SUB,
        importId: IMPORT,
        groupId: 'g1',
        proposal: LUNA,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(LimitReachedError);
  });

  it('[FR-142] a proposal without a name or species cannot create a pet', async () => {
    await expect(
      createPetFromProposal({
        sub: SUB,
        importId: IMPORT,
        groupId: 'g1',
        proposal: ident({ name: ok('Luna') }),
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

describe('applyIdentification (CL-15)', () => {
  const REX_IDENT = {
    PK: `PET#${PET_ID}`,
    SK: 'IDENT',
    ownerId: SUB,
    type: 'microchip',
    number: '250269800000111',
    normalisedNumber: '250269800000111',
    version: 2,
  };

  it('[FR-142] fills only the empty profile fields and keeps the existing values', async () => {
    storeOf([petMeta({ breed: undefined, sex: 'male' })]);
    ddb.on(UpdateCommand).resolves({});
    await applyIdentification({
      sub: SUB,
      petId: PET_ID,
      proposal: ident({
        name: ok('Rexy'),
        species: ok('chien'),
        sex: ok('femelle'),
        breed: ok('Labrador'),
      }),
      correction: false,
      now: NOW,
    });
    const u = updates();
    expect(u).toHaveLength(1);
    expect(Object.values(u[0].ExpressionAttributeValues)).toContain('Labrador');
    expect(Object.values(u[0].ExpressionAttributeValues)).not.toContain('Rexy');
    expect(Object.values(u[0].ExpressionAttributeValues)).not.toContain('female');
    expect(u[0].ConditionExpression).toContain('#v = :v');
  });

  it('[FR-142] "use the document value" replaces the value the pet already has', async () => {
    storeOf([petMeta()]);
    ddb.on(UpdateCommand).resolves({});
    await applyIdentification({
      sub: SUB,
      petId: PET_ID,
      proposal: ident({ name: ok('Rexy') }, { useDocumentValue: ['name'] }),
      correction: false,
      now: NOW,
    });
    expect(Object.values(updates()[0].ExpressionAttributeValues)).toContain('Rexy');
  });

  it("[FR-142] [US-048] confirming the correction replaces Rex's identification number and its GSI1 key", async () => {
    storeOf([petMeta(), REX_IDENT]);
    ddb.on(UpdateCommand).resolves({});
    await applyIdentification({
      sub: SUB,
      petId: PET_ID,
      proposal: ident({ identificationNumber: ok('250269800000678') }),
      correction: true,
      now: NOW,
    });
    const u = updates().find((x) => x.Key.SK === 'IDENT')!;
    const values = Object.values(u.ExpressionAttributeValues);
    expect(values).toContain('250269800000678');
    expect(
      values.some(
        (v) => typeof v === 'string' && v.includes('250269800000678') && v !== '250269800000678',
      ),
    ).toBe(true);
    expect(u.ConditionExpression).toContain('#v = :v');
  });

  it('[FR-142] without the confirmation a different number is never written', async () => {
    storeOf([petMeta(), REX_IDENT]);
    await applyIdentification({
      sub: SUB,
      petId: PET_ID,
      proposal: ident({ identificationNumber: ok('250269800000678') }),
      correction: false,
      now: NOW,
    });
    expect(updates().filter((x) => x.Key.SK === 'IDENT')).toEqual([]);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-142] a pet without identification gets it created once (condition attribute_not_exists)', async () => {
    storeOf([petMeta()]);
    ddb.on(PutCommand).resolves({});
    await applyIdentification({
      sub: SUB,
      petId: PET_ID,
      proposal: ident({ identificationNumber: ok('250269800000678') }),
      correction: false,
      now: NOW,
    });
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(put.Item).toMatchObject({
      SK: 'IDENT',
      ownerId: SUB,
      normalisedNumber: '250269800000678',
    });
  });

  it('[NFR-010] a pet of another owner is 404 and nothing is written', async () => {
    storeOf([petMeta({ ownerId: 'other' })]);
    await expect(
      applyIdentification({ sub: SUB, petId: PET_ID, proposal: LUNA, correction: false, now: NOW }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(updates()).toEqual([]);
  });
});

describe('applyPassport (CL-15)', () => {
  const proposal = ident({
    passportNumber: ok('FR123'),
    issueDate: ok('2026-01-01'),
    country: ok('fr'),
  });

  it('[FR-143] creates the passport when the pet has none', async () => {
    storeOf([petMeta()]);
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(PutCommand).resolves({});
    await applyPassport({ sub: SUB, petId: PET_ID, proposal, now: NOW });
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({
      entityType: 'Passport',
      number: 'FR123',
      issueDate: '2026-01-01',
      country: 'FR',
      current: true,
    });
  });

  it('[FR-143] fills the empty fields of an existing passport and never replaces its number', async () => {
    storeOf([petMeta()]);
    ddb.on(QueryCommand).resolves({
      Items: [
        {
          PK: `PET#${PET_ID}`,
          SK: 'PASSPORT#P1',
          number: 'FR999',
          issueDate: '2025-05-05',
          version: 3,
        },
      ],
    });
    ddb.on(UpdateCommand).resolves({});
    await applyPassport({ sub: SUB, petId: PET_ID, proposal, now: NOW });
    const values = Object.values(updates()[0].ExpressionAttributeValues);
    expect(values).toContain('FR');
    expect(values).not.toContain('FR123');
    expect(values).not.toContain('2026-01-01');
  });
});
