import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  buildContactItem,
  clearPetPrimary,
  contactExists,
  contactLsi1,
  listContactItems,
  listPetPrimaries,
  petsNaming,
  readContactOwner,
} from './repository.ts';
import {
  CONTACT_ID,
  PET_A,
  PET_B,
  SUB,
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
  installDb(ddb, db);
});

describe('contact items', () => {
  it('[FR-174] keys the LSI1 on clinicName ?? vetName and stores no primaryForPetIds', () => {
    const item = makeContact();
    expect(item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: `CONTACT#${CONTACT_ID}`,
      entityType: 'VetContact',
      LSI1SK: `CONTACT#clinique du parc#${CONTACT_ID}`,
      version: 1,
    });
    expect('primaryForPetIds' in item).toBe(false);
    expect(contactLsi1({ vetName: 'Dr Éloïse' }, CONTACT_ID)).toBe(
      `CONTACT#dr eloise#${CONTACT_ID}`,
    );
  });

  it('[FR-174] omits undefined attributes', () => {
    const item = buildContactItem({
      sub: SUB,
      contactId: CONTACT_ID,
      fields: { vetName: 'X', emergency: true },
      now: 'n',
    });
    expect('clinicName' in item).toBe(false);
  });
});

describe('reads', () => {
  it('[NFR-010] reads the profile consistently and defaults the country', async () => {
    db.profile = { PK: 'x', SK: 'PROFILE' };
    expect(await readContactOwner(SUB)).toEqual({ homeCountry: 'FR', language: 'fr' });
  });

  it('[NFR-010] a contact of another owner does not exist', async () => {
    db.contacts.push(makeContact({ ownerId: 'other' }));
    expect(await contactExists(SUB, CONTACT_ID)).toBe(false);
  });

  it('[FR-174] lists the LSI1 contacts and queries without Scan', async () => {
    db.contacts.push(makeContact());
    expect(await listContactItems(SUB)).toHaveLength(1);
    expect(ddb.commandCalls(QueryCommand)[0]?.args[0].input).toMatchObject({
      IndexName: 'LSI1',
      ConsistentRead: true,
    });
  });

  it('[FR-174] derives the pets naming a contact and drops deleting pets', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    db.pets[PET_B] = makePet(PET_B, { primaryVetContactId: CONTACT_ID, status: 'deleting' });
    const rows = await listPetPrimaries(SUB);
    expect(petsNaming(rows, CONTACT_ID)).toEqual([PET_A]);
  });
});

describe('clearPetPrimary', () => {
  it('[FR-174] conditions on the current id and does not touch the version', async () => {
    expect(await clearPetPrimary(SUB, PET_A, CONTACT_ID, 'now')).toBe(true);
    const input = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(input?.UpdateExpression).toBe('SET #updatedAt = :now REMOVE #pvc');
    expect(input?.ConditionExpression).toContain('#pvc = :cid');
  });

  it('[FR-174] a failed condition means already cleared or replaced', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailed());
    expect(await clearPetPrimary(SUB, PET_A, CONTACT_ID, 'now')).toBe(false);
  });
});
