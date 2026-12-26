import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { setPrimaryVet } from './primary-vet.ts';
import {
  CONTACT_ID,
  FAILED,
  NOW,
  OK,
  OTHER_SUB,
  PET_A,
  SUB,
  cancelled,
  conditionFailed,
  installDb,
  makeContact,
  makePet,
  newDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
let db = newDb();
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  db.contacts.push(makeContact());
  installDb(ddb, db);
});

describe('setPrimaryVet', () => {
  it('[FR-174] sets in a 2-item transaction [ConditionCheck CONTACT#, Update META] without a version bump', async () => {
    const out = await setPrimaryVet(SUB, PET_A, CONTACT_ID, { now: NOW });
    expect(out).toEqual({ petId: PET_A, primaryVetContactId: CONTACT_ID });
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.ConditionCheck?.Key).toEqual({
      PK: `USER#${SUB}`,
      SK: `CONTACT#${CONTACT_ID}`,
    });
    expect(items[1]?.Update?.UpdateExpression).toBe('SET #pvc = :cid, #updatedAt = :now');
    expect(items[1]?.Update?.UpdateExpression).not.toContain('version');
  });

  it('[NFR-010] 404 on a pet of another owner, with no write', async () => {
    db.pets[PET_A] = makePet(PET_A, { ownerId: OTHER_SUB });
    await expect(setPrimaryVet(SUB, PET_A, CONTACT_ID)).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-174] refuses to set on an archived pet (409 pet_not_active)', async () => {
    db.pets[PET_A] = makePet(PET_A, { status: 'deceased' });
    await expect(setPrimaryVet(SUB, PET_A, CONTACT_ID)).rejects.toBeInstanceOf(
      ResourceReadOnlyError,
    );
  });

  it('[FR-174] a contact deleted in between gives 404 contact_not_found', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK]));
    await expect(setPrimaryVet(SUB, PET_A, CONTACT_ID)).rejects.toMatchObject({
      details: { reason: 'contact_not_found' },
    });
  });

  it('[FR-174] a pet archived in between gives 409 pet_not_active', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: makePet(PET_A, { status: 'rehomed' }) }]));
    await expect(setPrimaryVet(SUB, PET_A, CONTACT_ID)).rejects.toBeInstanceOf(
      ResourceReadOnlyError,
    );
  });
});

describe('clearing', () => {
  it('[FR-174] clears on an archived pet, conditioned on the current contact', async () => {
    db.pets[PET_A] = makePet(PET_A, { status: 'deceased', primaryVetContactId: CONTACT_ID });
    const out = await setPrimaryVet(SUB, PET_A, null, { now: NOW });
    expect(out).toEqual({ petId: PET_A });
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.ConditionExpression).toContain(
      '#pvc = :cid',
    );
  });

  it('[FR-174] clearing a pet without a primary vet writes nothing', async () => {
    expect(await setPrimaryVet(SUB, PET_A, null)).toEqual({ petId: PET_A });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-174] a concurrent replace during the clear is ignored', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    ddb.on(UpdateCommand).rejects(conditionFailed());
    expect(await setPrimaryVet(SUB, PET_A, null)).toEqual({ petId: PET_A });
  });
});
