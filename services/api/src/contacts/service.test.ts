import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
  ValidationError,
} from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { createContact, deleteContact, getContact, listContacts, patchContact } from './service.ts';
import {
  CONTACT_ID,
  FAILED,
  KEY,
  NOW,
  OK,
  OTHER_SUB,
  PET_A,
  PET_B,
  SUB,
  cancelled,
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

const items = (n = 0) =>
  ddb.commandCalls(TransactWriteCommand)[n]?.args[0].input.TransactItems ?? [];
const opts = { idempotencyKey: KEY, now: NOW };

describe('createContact', () => {
  it('[FR-174] creates with the owner home-country phone and primary pets in one transaction', async () => {
    const r = await createContact(
      SUB,
      {
        clinicName: ' Clinique du Parc ',
        phone: '04 78 00 00 00',
        primaryForPetIds: [PET_B, PET_A],
      },
      opts,
    );
    expect(r.replay).toBe(false);
    expect(r.contact).toMatchObject({
      contactId: CONTACT_ID,
      clinicName: 'Clinique du Parc',
      phoneE164: '+33478000000',
      emergency: false,
      primaryForPetIds: [PET_A, PET_B],
      version: 1,
    });
    const t = items();
    expect(t).toHaveLength(4);
    expect(t[0]?.Put?.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(t[1]?.Update?.ExpressionAttributeValues).toMatchObject({ ':max': 100 });
    expect(t[2]?.Update?.UpdateExpression).not.toContain('version');
  });

  it.each(['a@b.com?subject=x&body=y', 'a@b.com#frag', 'a%40b@c.com', 'a&b@c.com'])(
    '[FR-175] refuses an email that would alter a mailto: URL (%s)',
    async (email) => {
      await expect(createContact(SUB, { clinicName: 'C', email }, opts)).rejects.toMatchObject({
        details: { issues: [{ path: ['body', 'email'], code: 'invalid_email' }] },
      });
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    },
  );

  it('[FR-174] uses the owner home country as the phone region', async () => {
    db.profile = { ...db.profile, homeCountry: 'BE' };
    const r = await createContact(SUB, { vetName: 'Dr Janssens', phone: '02 123 45 67' }, opts);
    expect(r.contact.phoneE164).toBe('+3221234567');
  });

  it('[FR-174] accepts a BE-local number (valid only in BE) with home country BE, refuses it with FR (R-07)', async () => {
    db.profile = { ...db.profile, homeCountry: 'BE' };
    const r = await createContact(SUB, { vetName: 'Dr Janssens', phone: '2 123 45 67' }, opts);
    expect(r.contact.phoneE164).toBe('+3221234567');
    db.profile = { ...db.profile, homeCountry: 'FR' };
    await expect(
      createContact(
        SUB,
        { vetName: 'Dr Janssens', phone: '2 123 45 67' },
        { ...opts, idempotencyKey: 'key-other-0123456789' },
      ),
    ).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'phone'], code: 'invalid_phone' }] },
    });
  });

  it('[FR-174] requires a name and a valid phone (400)', async () => {
    await expect(createContact(SUB, { phone: '0478000000' }, opts)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(createContact(SUB, { vetName: 'X', phone: 'abc' }, opts)).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'phone'], code: 'invalid_phone' }] },
    });
    expect(items()).toHaveLength(0);
  });

  it('[FR-176] is idempotent: the same key answers the stored contact as a replay', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    ddb.on(TransactWriteCommand).rejects(cancelled([{ ...FAILED, Item: makeContact() }, FAILED]));
    const r = await createContact(SUB, { clinicName: 'Clinique du Parc' }, opts);
    expect(r.replay).toBe(true);
    expect(r.contact.primaryForPetIds).toEqual([PET_A]);
  });

  it('[FR-174] 409 LIMIT_REACHED contacts at 100', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED]));
    await expect(createContact(SUB, { vetName: 'X' }, opts)).rejects.toMatchObject({
      constructor: LimitReachedError,
      details: { limit: 'contacts', max: 100 },
    });
  });

  it('[NFR-010] a pet of another owner is 404, an archived pet 409', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, OK, { ...FAILED, Item: makePet(PET_A, { ownerId: OTHER_SUB }) }]));
    await expect(
      createContact(SUB, { vetName: 'X', primaryForPetIds: [PET_A] }, opts),
    ).rejects.toBeInstanceOf(NotFoundError);
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, OK, { ...FAILED, Item: makePet(PET_A, { status: 'deceased' }) }]));
    await expect(
      createContact(SUB, { vetName: 'X', primaryForPetIds: [PET_A] }, opts),
    ).rejects.toBeInstanceOf(ResourceReadOnlyError);
  });
});

describe('reads', () => {
  it('[FR-174] lists emergency first, then accent-insensitive by name, with primaryForPetIds', async () => {
    const mk = (id: string, name: string, emergency = false) =>
      makeContact({ contactId: id, SK: `CONTACT#${id}`, clinicName: name, emergency });
    db.contacts.push(
      mk('A'.repeat(26), 'Zoo Vet'),
      mk('B'.repeat(26), 'école vétérinaire'),
      mk('C'.repeat(26), 'Urgences 24h', true),
      mk('D'.repeat(26), 'Alpha'),
    );
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: 'D'.repeat(26) });
    const list = await listContacts(SUB);
    expect(list.map((c) => c.clinicName)).toEqual([
      'Urgences 24h',
      'Alpha',
      'école vétérinaire',
      'Zoo Vet',
    ]);
    expect(list[1]?.primaryForPetIds).toEqual([PET_A]);
  });

  it('[FR-174] a dangling primaryVetContactId is read as none', async () => {
    db.contacts.push(makeContact());
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: 'Z'.repeat(26) });
    expect((await listContacts(SUB))[0]?.primaryForPetIds).toEqual([]);
  });

  it('[NFR-010] get of a missing or foreign contact is 404', async () => {
    await expect(getContact(SUB, CONTACT_ID)).rejects.toBeInstanceOf(NotFoundError);
    db.contacts.push(makeContact({ ownerId: OTHER_SUB }));
    await expect(getContact(SUB, CONTACT_ID)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('patchContact', () => {
  beforeEach(() => {
    db.contacts.push(makeContact());
  });

  it('[FR-174] edits fields, recomputes phoneE164 and the LSI1 key, clears with null, bumps the version', async () => {
    const v = await patchContact(
      SUB,
      CONTACT_ID,
      {
        clinicName: 'Cabinet Zèbre',
        phone: '+32 2 123 45 67',
        email: null,
        emergency: true,
      } as never,
      { expectedVersion: 1, now: NOW },
    );
    expect(v).toMatchObject({
      clinicName: 'Cabinet Zèbre',
      phoneE164: '+3221234567',
      emergency: true,
      version: 2,
    });
    expect('email' in v).toBe(false);
    const u = items()[0]?.Update;
    expect(u?.UpdateExpression).toContain('REMOVE');
    expect(Object.values(u?.ExpressionAttributeNames ?? {})).toContain('LSI1SK');
    expect(u?.ConditionExpression).toContain('#version = :expected');
  });

  it('[FR-174] replaces the primary pet set: sets the new ones, clears the others conditioned on the contact', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    const v = await patchContact(SUB, CONTACT_ID, { primaryForPetIds: [PET_B] } as never, {
      expectedVersion: 1,
      now: NOW,
    });
    expect(v.primaryForPetIds).toEqual([PET_B]);
    const t = items();
    expect(t).toHaveLength(3);
    expect(t[1]?.Update?.Key).toEqual({ PK: `PET#${PET_B}`, SK: 'META' });
    expect(t[2]?.Update?.ConditionExpression).toContain('#pvc = :cid');
  });

  it('[FR-174] a clear that lost the race is dropped and the transaction retried', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED]))
      .resolves({});
    await patchContact(SUB, CONTACT_ID, { primaryForPetIds: [] } as never, { expectedVersion: 1 });
    expect(items(0)).toHaveLength(2);
    expect(items(1)).toHaveLength(1);
  });

  it('[FR-213] 409 VERSION_CONFLICT with current when If-Match is stale', async () => {
    await expect(
      patchContact(SUB, CONTACT_ID, { notes: 'x' } as never, { expectedVersion: 5 }),
    ).rejects.toMatchObject({
      constructor: ConflictError,
      details: { current: { contactId: CONTACT_ID, version: 1 } },
    });
    expect(items()).toHaveLength(0);
  });

  it('[FR-213] a version lost inside the transaction is a 409 too', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([{ ...FAILED, Item: makeContact({ version: 2 }) }]));
    await expect(
      patchContact(SUB, CONTACT_ID, { notes: 'x' } as never, { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('[FR-174] refuses to clear the last name (400 name_required)', async () => {
    db.contacts[0] = makeContact({ vetName: undefined });
    await expect(
      patchContact(SUB, CONTACT_ID, { clinicName: null } as never, { expectedVersion: 1 }),
    ).rejects.toMatchObject({
      details: { issues: [{ code: 'name_required' }] },
    });
  });

  it('[NFR-010] 404 for a missing contact; a pet of another owner is 404', async () => {
    await expect(
      patchContact(SUB, 'X'.repeat(26), { notes: 'x' } as never, { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: makePet(PET_A, { ownerId: OTHER_SUB }) }]));
    await expect(
      patchContact(SUB, CONTACT_ID, { primaryForPetIds: [PET_A] } as never, { expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('deleteContact', () => {
  beforeEach(() => {
    db.contacts.push(makeContact());
  });

  it('[FR-174] clears the primary pets, then deletes the contact and decrements the counter', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    await deleteContact(SUB, CONTACT_ID, { expectedVersion: 1, now: NOW });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(1);
    const t = items();
    expect(t[0]?.Delete?.Key).toEqual({ PK: `USER#${SUB}`, SK: `CONTACT#${CONTACT_ID}` });
    expect(t[1]?.Update?.ExpressionAttributeValues).toMatchObject({ ':minus': -1 });
  });

  it('[FR-213] a version lost at the delete transaction is 409 and no pet is touched', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([{ ...FAILED, Item: makeContact({ version: 2 }) }, OK]));
    await expect(deleteContact(SUB, CONTACT_ID, { expectedVersion: 1 })).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-174] a failure to clear a primary vet after the delete is not an error (dangling id reads as none)', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    ddb.on(UpdateCommand).rejects(new Error('boom'));
    await expect(
      deleteContact(SUB, CONTACT_ID, { expectedVersion: 1, now: NOW }),
    ).resolves.toBeUndefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[FR-213] stale If-Match is 409 and clears nothing', async () => {
    await expect(deleteContact(SUB, CONTACT_ID, { expectedVersion: 9 })).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[NFR-010] 404 for a missing contact or a lost race', async () => {
    await expect(deleteContact(SUB, 'X'.repeat(26), { expectedVersion: 1 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK]));
    await expect(deleteContact(SUB, CONTACT_ID, { expectedVersion: 1 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
